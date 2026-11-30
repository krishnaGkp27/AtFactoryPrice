'use strict';

/**
 * WA-1 — a stand-in for Meta's WhatsApp Cloud API, for tests. No network, no
 * real key. Pass `fake.fetch` as the client's `fetchImpl`.
 *
 * It REFUSES what Meta refuses. A message with a field over Meta's limit is
 * answered with Meta's own error shape (`#131009`), exactly as the live API
 * answers it, so a screen that forgot to cut a label is a failing test and
 * not a customer who got nothing.
 *
 * The limits are written out again here ON PURPOSE and are not imported from
 * `src/services/whatsapp/limits.js`: a wrong number in that file must not be
 * able to agree with itself. Both lists were taken from Meta's pages as read
 * on 29-Nov-2026. `fakeMeta.test.js` compares the two lists once.
 *
 * By default it behaves as the live platform does around a send:
 *   - a message is ACCEPTED at once; its delivery reports come later
 *     (`deliveryReports()`), as webhook bodies
 *   - a free-form message to a person whose 24-hour window is closed is
 *     accepted and then reported `failed` with 131047; a template goes
 *     through (`enforceWindow: false` switches the rule off)
 *   - more than Meta allows to ONE person in a short time is refused with
 *     131056: after a burst nothing more goes to that person until the burst
 *     is paid back at one message per 6 seconds (`pairModel`, below)
 *   - a number that was added but never registered answers 133010
 *   - an uploaded picture's id stops working after 30 days
 * and it builds signed incoming webhooks in Meta's exact shapes
 * (`inbound.*`, `signed()`).
 *
 * One person is ONE record here (phone number and Meta's id together), as on
 * the live platform: the id on an incoming message, on a delivery report and
 * on the window is the same id.
 *
 * Where it is stricter than Meta's pages, it says so:
 *   - `to` must carry its plus sign (Meta takes a bare number and prepends
 *     the business's own country code; the bot must never rely on that);
 *   - a template value holding a new line or a tab is refused (no saved page
 *     states the rule; the builders never produce one);
 *   - a PARENT id (`XX.ENT.…`) as the recipient is refused as not modelled:
 *     Meta hands those out only to a business enrolled for them, which this
 *     one is not, and answers such a send in a shape of its own;
 *   - a send to an id Meta has retired (after a changed number, a changed
 *     id, a SIM that changed hands) is refused with 131026: no saved page
 *     says how the live platform answers one.
 * Where Meta ACCEPTS something it calls unsupported (a picture sent as a
 * document, by id or by link), the stand-in accepts it too and marks the
 * record `unsupported`.
 */

const crypto = require('crypto');

const M = Object.freeze({
  TEXT: 4096, BTN_BODY: 1024, BTN_TITLE: 20, BTN_ID: 256, BTN_MAX: 3,
  LIST_BODY: 4096, LIST_BUTTON: 20, ROWS_MAX: 10, SECTIONS_MAX: 10,
  ROW_TITLE: 24, ROW_DESC: 72, ROW_ID: 200, SECTION_TITLE: 24,
  CTA_BODY: 1024, CTA_LABEL: 20, HEADER: 60, FOOTER: 60, CAPTION: 1024,
  IMAGE_BYTES: 5 * 1024 * 1024, DOC_BYTES: 100 * 1024 * 1024,
  OPAQUE: 512, MEDIA_DAYS: 30,
  PAIR_BURST: 45, PAIR_EVERY_MS: 6000, WINDOW_MS: 24 * 3600 * 1000,
});
const IMAGE_TYPES = ['image/jpeg', 'image/png', 'image/webp'];
const DOC_TYPES = [
  'text/plain', 'application/pdf', 'application/vnd.ms-excel',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  'application/msword', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'application/vnd.ms-powerpoint',
  'application/vnd.openxmlformats-officedocument.presentationml.presentation',
];
// Meta: a two-letter country code, a period, up to 128 letters and digits;
// a parent id has ENT. after the country code.
const BSUID = /^[A-Z]{2}\.(?:ENT\.)?[A-Za-z0-9]{1,128}$/;
const PARENT_BSUID = /^[A-Z]{2}\.ENT\./;
// The stand-in's own list, written out again like its limits.
const PICTURE_PATH = /\.(jpe?g|png|webp|gif|bmp|heic|heif|tiff?)$/i;
function pathOfLink(link) {
  try { return decodeURIComponent(new URL(link).pathname); } catch (_) { return ''; }
}

const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
const digitsOf = (v) => String(v == null ? '' : v).replace(/[^0-9]/g, '');

class Refusal extends Error {
  constructor(code, details, status = 400, message) {
    super(details);
    this.code = code; this.details = details; this.status = status;
    this.metaMessage = message || `(#${code}) ${code === 131009 ? 'Parameter value is not valid' : 'Error'}`;
  }
}
const bad = (details) => new Refusal(131009, details);
const missing = (details) => new Refusal(131008, details, 400, '(#131008) Required parameter is missing');

function jsonResponse(status, body) {
  const text = JSON.stringify(body);
  return {
    ok: status >= 200 && status < 300,
    status,
    async text() { return text; },
    async json() { return JSON.parse(text); },
  };
}

function createFakeMeta(opts = {}) {
  const fake = {
    accessToken: opts.accessToken || 'TEST_TOKEN',
    appSecret: opts.appSecret || 'test-app-secret',
    phoneNumberId: opts.phoneNumberId || '106540352242922',
    wabaId: opts.wabaId || '102290129340398',
    displayNumber: opts.displayNumber || '15550783881',
    version: opts.version || 'v27.0',

    /** Fake clock, in milliseconds. Tests move it; nothing reads the real time. */
    now: opts.now || Date.UTC(2026, 10, 29, 9, 0, 0),

    registered: opts.registered !== false,
    pin: opts.pin || '',
    /** A free-form message outside an open window is reported failed (131047). Meta's rule; on by default. */
    enforceWindow: opts.enforceWindow !== false,
    /**
     * Meta's per-person limit, 131056. Its page: one message every 6 seconds
     * to one person; "up to 45 messages in a 6-second burst, but this
     * 'borrows' from your future quota. After a burst, you must wait the
     * equivalent time it would take to send those messages at the normal rate
     * (for example, a burst of 20 requires a ~2-minute wait before sending
     * more to that user)".
     *   'strict' (default)  as the page's example: after a burst nothing
     *                       more goes until the whole burst has been paid
     *                       back at one per 6 seconds
     *   'off'               no limit, for a test that is not about it
     * Any other value is a mistake and is refused.
     */
    pairModel: opts.pairModel || 'strict',
    /** name → { language, values, status, hold } for the account's templates. */
    templates: new Map(),

    /** Every request the fake received: { method, path, authorized }. */
    calls: [],
    /** Accepted messages, in order: { id, to, person, payload, at, template, window, held, unsupported }. */
    sent: [],
    /** media id → { mime, size, filename, at }. */
    media: new Map(),
    /** Ids of messages a person "sent" (so a read receipt has a real target). */
    receivedIds: new Set(),
  };

  if (fake.pairModel !== 'strict' && fake.pairModel !== 'off') {
    throw new Error(`fakeMeta: pairModel is 'strict' or 'off', not ${JSON.stringify(opts.pairModel)}`);
  }

  let seq = 0;
  const nextId = (prefix) => `${prefix}${String(++seq).padStart(4, '0')}`;
  const queued = []; // injected failures for the next message sends
  let unreported = [];
  let held = [];

  // ── people: one record per person ─────────────────────────────────────────

  const people = [];
  /** Ids Meta no longer uses: after a changed number, a changed id, or a SIM that changed hands. */
  const retired = new Set();
  const mintUserId = () => `NG.Fk${String(people.length + retired.size + 1).padStart(4, '0')}x9Qz`;
  /** A test asked the register for something that cannot be: said loudly, never papered over. */
  const clash = (words) => new Error(`fakeMeta: ${words}`);

  function findPerson(address) {
    if (isObj(address)) {
      if (address.userId && retired.has(address.userId)) throw clash(`${address.userId} is an id Meta has retired`);
      const byId = address.userId ? people.find((p) => p.userId === address.userId) || null : null;
      const d = digitsOf(address.phone);
      const byPhone = d ? people.find((p) => p.phone === d) || null : null;
      if (byId && byPhone && byId !== byPhone) throw clash('that id and that number belong to two different people here');
      if (byPhone && !byId && address.userId && !byPhone.minted) {
        throw clash('that number is already known under another id: for a SIM that changed hands use fake.simChanged(number, newUserId)');
      }
      if (byId && !byPhone && d && byId.phone && byId.phone !== d) {
        throw clash('that id is already known at another number: for a changed number use fake.inbound.changedNumber(person, newNumber, newUserId)');
      }
      return byId || byPhone;
    }
    const s = String(address == null ? '' : address);
    if (BSUID.test(s)) {
      if (retired.has(s)) throw clash(`${s} is an id Meta has retired`);
      return people.find((p) => p.userId === s) || null;
    }
    const d = digitsOf(s);
    return d ? people.find((p) => p.phone === d) || null : null;
  }

  /**
   * The record of a person, made on first sight. `address` is a phone number
   * (`+234…` or `234…`), one of Meta's ids, or `{phone?, userId?, name?,
   * username?}`. A person given without an id is minted one that is NOT
   * their phone number, as on the live platform; when the same person is
   * later given WITH their id, the minted one makes way for it.
   *
   * What cannot be is refused with an Error, never smoothed over: an id and
   * a number that belong to two people, a second id for a known number
   * (`simChanged` stages that), a second number for a known id
   * (`inbound.changedNumber`), an id Meta has retired.
   */
  fake.person = (address) => {
    let p = findPerson(address);
    if (!p) {
      const src = isObj(address) ? address : (BSUID.test(String(address)) ? { userId: String(address) } : { phone: address });
      p = {
        phone: digitsOf(src.phone),
        userId: src.userId || mintUserId(),
        minted: !src.userId,
        name: src.name || 'Test Person',
        username: src.username || '',
        windowUntil: 0,
        nextFree: 0, burstStart: 0, burstCount: 0,
      };
      people.push(p);
    } else if (isObj(address)) {
      if (address.userId && p.minted) { p.userId = address.userId; p.minted = false; }
      if (address.name) p.name = address.name;
      if (address.username) p.username = address.username;
      if (!p.phone && address.phone) p.phone = digitsOf(address.phone);
    }
    return p;
  };

  /**
   * The SIM changed hands (spec section 7): the same number is now another
   * WhatsApp account, under another id. The person who had the number is
   * gone from it and their id is retired; the new holder has written nothing
   * yet, so their window is closed.
   */
  fake.simChanged = (number, newUserId, name) => {
    const d = digitsOf(number);
    if (!d) throw clash('simChanged needs the number');
    if (newUserId && (retired.has(newUserId) || people.some((p) => p.userId === newUserId))) throw clash('simChanged needs an id nobody has had');
    const at = people.findIndex((p) => p.phone === d);
    if (at !== -1) { retired.add(people[at].userId); people.splice(at, 1); }
    return fake.person({ phone: d, userId: newUserId, name });
  };

  /** A person wrote: their 24-hour window is open from the fake's "now". */
  fake.openWindow = (address) => { fake.person(address).windowUntil = fake.now + M.WINDOW_MS; };
  fake.closeWindow = (address) => { fake.person(address).windowUntil = 0; };
  fake.windowOpen = (address) => { const p = findPerson(address); return !!p && p.windowUntil > fake.now; };

  function pairAllows(p) {
    const now = fake.now;
    if (fake.pairModel === 'off') return true;
    if (now >= p.nextFree) { p.burstStart = now; p.burstCount = 1; p.nextFree = now + M.PAIR_EVERY_MS; return true; }
    if (now - p.burstStart < M.PAIR_EVERY_MS && p.burstCount < M.PAIR_BURST) {
      p.burstCount += 1; p.nextFree += M.PAIR_EVERY_MS; return true;
    }
    return false;
  }

  /** Make the next `times` MESSAGE sends fail with Meta's `code`. A read receipt does not use one up. */
  fake.failNext = ({ code, status = 400, times = 1, details = '' }) => {
    for (let i = 0; i < times; i++) queued.push({ code, status, details });
  };
  /** Make the next call throw like a dead network or a timeout, BEFORE Meta saw it. */
  fake.breakNetworkOnce = (name = 'TypeError') => { fake._break = name; };
  /**
   * Make the next message send be ACCEPTED by Meta and its answer lost on the
   * way back: the call throws like a timeout, yet the message is on record
   * and its delivery reports will come.
   */
  fake.loseAnswerOnce = (name = 'TimeoutError') => { fake._lose = name; };

  fake.addTemplate = (name, def = {}) => {
    fake.templates.set(name, {
      language: def.language || 'en', values: def.values || 0, status: def.status || 'APPROVED', hold: !!def.hold,
    });
  };

  // ── validation, in Meta's terms ───────────────────────────────────────────

  function checkText(field, value, max, { required = true } = {}) {
    if (value === undefined || value === null) {
      if (required) throw missing(`${field} is required`);
      return;
    }
    if (typeof value !== 'string') throw bad(`${field} must be a string`);
    if (required && !value.length) throw bad(`${field} must not be empty`);
    if (value.length > max) throw bad(`${field} is ${value.length} characters; the maximum is ${max}`);
  }

  /** `types`: what Meta supports here. Returns a note when the file is of another type. */
  function checkMediaRef(field, ref, types, { linkOnly = false, strictType = true } = {}) {
    if (!isObj(ref)) throw missing(`${field} is required`);
    const hasId = typeof ref.id === 'string' && ref.id.length > 0;
    const hasLink = typeof ref.link === 'string' && ref.link.length > 0;
    if (hasId === hasLink) throw bad(`${field} needs exactly one of id and link`);
    if (hasLink) {
      if (!/^https:\/\//.test(ref.link)) throw bad(`${field}.link must be an https address`);
      // The link's file, whatever follows a ? or a #, tells what is being sent.
      if (!strictType && PICTURE_PATH.test(pathOfLink(ref.link))) return `a picture link sent as ${field}`;
      return '';
    }
    if (linkOnly) throw bad(`${field} takes a link; this message type documents no media id`);
    const m = fake.media.get(ref.id);
    if (!m) throw new Refusal(131053, `${field}: media id not found`, 400, '(#131053) Media upload error');
    if (fake.now - m.at > M.MEDIA_DAYS * 24 * 3600 * 1000) {
      throw new Refusal(131053, `${field}: media id has expired`, 400, '(#131053) Media upload error');
    }
    if (!types.includes(m.mime)) {
      if (strictType) throw bad(`${field}: ${m.mime} cannot be sent as this message type`);
      return `${m.mime} sent as ${field}`;
    }
    return '';
  }

  function checkHeader(header, { textOnly = false, linkOnly = false } = {}) {
    if (header === undefined) return;
    if (!isObj(header)) throw bad('header must be an object');
    if (header.type === 'text') { checkText('header.text', header.text, M.HEADER); return; }
    if (textOnly) throw bad(`header type ${header.type} is not supported on a list`);
    if (header.type === 'image') { checkMediaRef('header.image', header.image, IMAGE_TYPES, { linkOnly }); return; }
    // Meta's reply-buttons and link-button pages also list these two.
    if (header.type === 'document') { checkMediaRef('header.document', header.document, DOC_TYPES, { linkOnly }); return; }
    if (header.type === 'video') { checkMediaRef('header.video', header.video, ['video/mp4', 'video/3gpp'], { linkOnly }); return; }
    throw bad(`header type ${header.type} is not supported here`);
  }

  function checkFooter(footer) {
    if (footer === undefined) return;
    if (!isObj(footer)) throw bad('footer must be an object');
    checkText('footer.text', footer.text, M.FOOTER);
  }

  function checkInteractive(i) {
    if (!isObj(i)) throw missing('interactive is required');
    if (i.type === 'button') {
      checkHeader(i.header);
      checkText('body.text', isObj(i.body) ? i.body.text : undefined, M.BTN_BODY);
      checkFooter(i.footer);
      const list = isObj(i.action) && Array.isArray(i.action.buttons) ? i.action.buttons : null;
      if (!list || !list.length) throw missing('action.buttons is required');
      if (list.length > M.BTN_MAX) throw bad(`${list.length} buttons; the maximum is ${M.BTN_MAX}`);
      const ids = new Set(); const titles = new Set();
      for (const b of list) {
        if (!isObj(b) || b.type !== 'reply' || !isObj(b.reply)) throw bad('a button must be {type:"reply", reply:{id,title}}');
        checkText('button id', b.reply.id, M.BTN_ID);
        checkText('button title', b.reply.title, M.BTN_TITLE);
        if (ids.has(b.reply.id)) throw bad('button ids must be unique');
        if (titles.has(b.reply.title)) throw bad('button titles must be unique');
        ids.add(b.reply.id); titles.add(b.reply.title);
      }
      return;
    }
    if (i.type === 'list') {
      checkHeader(i.header, { textOnly: true });
      checkText('body.text', isObj(i.body) ? i.body.text : undefined, M.LIST_BODY);
      checkFooter(i.footer);
      const a = isObj(i.action) ? i.action : {};
      checkText('action.button', a.button, M.LIST_BUTTON);
      const sections = Array.isArray(a.sections) ? a.sections : null;
      if (!sections || !sections.length) throw missing('action.sections is required');
      if (sections.length > M.SECTIONS_MAX) throw bad(`${sections.length} sections; the maximum is ${M.SECTIONS_MAX}`);
      const ids = new Set(); let rows = 0;
      for (const s of sections) {
        if (!isObj(s)) throw bad('a section must be an object');
        checkText('section title', s.title, M.SECTION_TITLE);
        if (!Array.isArray(s.rows) || !s.rows.length) throw bad('a section needs at least one row');
        for (const r of s.rows) {
          rows += 1;
          if (!isObj(r)) throw bad('a row must be an object');
          checkText('row id', r.id, M.ROW_ID);
          checkText('row title', r.title, M.ROW_TITLE);
          checkText('row description', r.description, M.ROW_DESC, { required: false });
          if (ids.has(r.id)) throw bad('row ids must be unique');
          ids.add(r.id);
        }
      }
      if (rows > M.ROWS_MAX) throw bad(`${rows} rows; the maximum is ${M.ROWS_MAX} for all sections combined`);
      return;
    }
    if (i.type === 'cta_url') {
      // Meta's page shows this message's media header by link only.
      checkHeader(i.header, { linkOnly: true });
      checkText('body.text', isObj(i.body) ? i.body.text : undefined, M.CTA_BODY);
      checkFooter(i.footer);
      const a = isObj(i.action) ? i.action : {};
      if (a.name !== 'cta_url' || !isObj(a.parameters)) throw bad('action must be {name:"cta_url", parameters:{display_text,url}}');
      checkText('display_text', a.parameters.display_text, M.CTA_LABEL);
      if (typeof a.parameters.url !== 'string' || !/^https?:\/\//.test(a.parameters.url)) throw bad('url must be a web address');
      return;
    }
    if (i.type === 'request_contact_info') {
      checkText('body.text', isObj(i.body) ? i.body.text : undefined, M.CTA_BODY);
      if (!isObj(i.action) || i.action.name !== 'request_contact_info') throw bad('action.name must be request_contact_info');
      return;
    }
    throw bad(`interactive type ${i.type} is not supported by this stand-in`);
  }

  function checkTemplate(t) {
    if (!isObj(t)) throw missing('template is required');
    const def = fake.templates.get(t.name);
    const code = isObj(t.language) ? t.language.code : undefined;
    // Meta: a template "must have a status of APPROVED before [it] can be
    // sent"; "if its status changes to any other value, it cannot be sent".
    if (def && def.language === code && def.status === 'PAUSED') throw new Refusal(132015, 'template is paused', 400, '(#132015) Template is paused');
    if (def && def.language === code && def.status === 'DISABLED') throw new Refusal(132016, 'template is disabled', 400, '(#132016) Template is disabled');
    if (!def || def.language !== code || def.status !== 'APPROVED') {
      throw new Refusal(132001, 'template name does not exist in the translation', 404, '(#132001) Template name does not exist in the translation');
    }
    const body = (Array.isArray(t.components) ? t.components : []).find((c) => isObj(c) && c.type === 'body');
    const given = body && Array.isArray(body.parameters) ? body.parameters : [];
    if (given.length !== def.values) {
      throw new Refusal(132000, `expected ${def.values} body values, got ${given.length}`, 400, '(#132000) Number of parameters does not match the expected number of params');
    }
    for (const p of given) {
      if (!isObj(p) || p.type !== 'text' || typeof p.text !== 'string' || !p.text.length) throw bad('a template value must be non-empty text');
      // The stand-in's own strictness: no saved page of Meta's states it.
      if (/[\n\t]/.test(p.text)) throw new Refusal(132012, 'a template value cannot hold a new line or a tab', 400, '(#132012) Parameter format does not match format in the created template');
    }
    return def;
  }

  function checkMessage(p) {
    if (!isObj(p)) throw bad('the body must be a JSON object');
    if (p.messaging_product !== 'whatsapp') throw missing('messaging_product must be "whatsapp"');
    if (p.status === 'read') {
      if (typeof p.message_id !== 'string' || !fake.receivedIds.has(p.message_id)) throw bad('message_id is not a received message');
      return { read: true };
    }
    const hasTo = typeof p.to === 'string' && p.to.length > 0;
    const hasRecipient = typeof p.recipient === 'string' && p.recipient.length > 0;
    // Meta: "If you omit both `to` and `recipient`, the request fails with
    // error code 100 (The parameter to is required.)".
    if (!hasTo && !hasRecipient) throw new Refusal(100, 'The parameter to is required.', 400, '(#100) The parameter to is required.');
    // Stricter than Meta on purpose: see the file header.
    if (hasTo && !/^\+[1-9]\d{7,14}$/.test(p.to)) throw bad('to must be +<country code><number>');
    if (!hasTo && !BSUID.test(p.recipient)) throw bad('recipient is not a business-scoped user id');
    // The stand-in's own refusal: see the file header.
    if (!hasTo && PARENT_BSUID.test(p.recipient)) throw bad('recipient is a parent id, which this stand-in does not model');
    if (p.biz_opaque_callback_data !== undefined) {
      if (typeof p.biz_opaque_callback_data !== 'string') throw bad('biz_opaque_callback_data must be a string');
      if (p.biz_opaque_callback_data.length > M.OPAQUE) throw bad(`biz_opaque_callback_data is over ${M.OPAQUE} characters`);
    }
    let unsupported = '';
    let def = null;
    switch (p.type) {
      case 'text':
        if (!isObj(p.text)) throw missing('text is required');
        checkText('text.body', p.text.body, M.TEXT);
        break;
      case 'image':
        checkMediaRef('image', p.image, IMAGE_TYPES);
        checkText('image.caption', p.image.caption, M.CAPTION, { required: false });
        break;
      case 'document':
        // Meta: other file types "may be sent via the API, but they are not
        // supported and may not be handled as expected". Accepted, and marked.
        unsupported = checkMediaRef('document', p.document, DOC_TYPES, { strictType: false });
        checkText('document.caption', p.document.caption, M.CAPTION, { required: false });
        break;
      case 'interactive':
        checkInteractive(p.interactive);
        break;
      case 'template':
        def = checkTemplate(p.template);
        break;
      default:
        throw new Refusal(131051, `message type ${p.type} is not supported`, 400, '(#131051) Unsupported message type');
    }
    return { read: false, to: hasTo ? p.to : p.recipient, template: p.type === 'template', def, unsupported };
  }

  // ── the HTTP surface ──────────────────────────────────────────────────────

  function errorResponse(r) {
    return jsonResponse(r.status || 400, {
      error: {
        message: r.metaMessage,
        type: 'OAuthException',
        code: r.code,
        error_data: { messaging_product: 'whatsapp', details: r.details },
        fbtrace_id: 'FAKE_TRACE',
      },
    });
  }

  function headerOf(init, name) {
    const h = (init && init.headers) || {};
    if (typeof h.get === 'function') return h.get(name) || '';
    const key = Object.keys(h).find((k) => k.toLowerCase() === name.toLowerCase());
    return key ? String(h[key]) : '';
  }

  function readBody(init) {
    const b = init && init.body;
    if (b == null) return { kind: 'none' };
    if (typeof b === 'string') {
      // Meta's reference marks Content-Type as required.
      if (!/^application\/json\b/i.test(headerOf(init, 'Content-Type'))) return { kind: 'untyped' };
      try { return { kind: 'json', value: JSON.parse(b) }; } catch (_) { return { kind: 'garbage' }; }
    }
    if (typeof b.get === 'function') return { kind: 'form', value: b };
    return { kind: 'garbage' };
  }

  fake.fetch = async (url, init = {}) => {
    const u = new URL(String(url));
    const method = String(init.method || 'GET').toUpperCase();
    const authorized = headerOf(init, 'Authorization') === `Bearer ${fake.accessToken}`;
    const path = u.pathname.replace(/^\/+/, '');
    fake.calls.push({ method, path: `${path}${u.search}`, authorized });

    if (fake._break) {
      const name = fake._break; fake._break = null;
      const e = new Error('simulated network failure'); e.name = name;
      throw e;
    }
    try {
      if (!authorized) throw new Refusal(190, 'Invalid OAuth access token', 401, 'Invalid OAuth access token - Cannot parse access token');
      const parts = path.split('/');
      if (parts[0] !== fake.version) throw new Refusal(100, `version ${parts[0]} is not available on this stand-in`, 400, '(#100) Unsupported request');
      if (parts[1] !== fake.phoneNumberId) throw new Refusal(100, 'Unsupported request: object does not exist', 400, '(#100) Unsupported request');
      const body = readBody(init);
      if (body.kind === 'untyped') throw new Refusal(100, 'the request has a body and no JSON content type', 400, '(#100) Invalid parameter');

      if (method === 'POST' && parts.length === 3 && parts[2] === 'messages') {
        if (body.kind !== 'json') throw bad('the body is not JSON');
        const isRead = isObj(body.value) && body.value.status === 'read';
        if (!isRead && queued.length) {
          const q = queued.shift();
          throw new Refusal(q.code, q.details || `simulated ${q.code}`, q.status, `(#${q.code}) simulated`);
        }
        if (!fake.registered) throw new Refusal(133010, 'Phone number not registered', 400, '(#133010) Phone number not registered');
        const checked = checkMessage(body.value);
        if (checked.read) return jsonResponse(200, { success: true });
        // The stand-in's own choice of code: no saved page says how Meta answers a retired id.
        if (retired.has(checked.to)) throw new Refusal(131026, 'the recipient id is no longer in use', 400, '(#131026) Message undeliverable');
        const person = fake.person(checked.to);
        if (!pairAllows(person)) {
          throw new Refusal(131056, 'Too many messages sent from the sender phone number to the same recipient phone number in a short period of time.', 400, '(#131056) (Business Account, Consumer Account) pair rate limit hit');
        }
        const id = nextId('wamid.FAKE');
        const isHeld = !!(checked.def && checked.def.hold);
        const record = {
          id, to: checked.to, person, payload: body.value, at: fake.now,
          template: checked.template, window: person.windowUntil > fake.now,
          held: isHeld, unsupported: checked.unsupported || '',
        };
        fake.sent.push(record);
        (isHeld ? held : unreported).push(record);
        if (fake._lose) {
          const name = fake._lose; fake._lose = null;
          const e = new Error('simulated lost answer'); e.name = name;
          throw e;
        }
        const contact = body.value.to
          ? { input: body.value.to, wa_id: digitsOf(body.value.to) }
          : { input: body.value.recipient, user_id: body.value.recipient };
        // Meta: `message_status` is "only included if sending a template".
        const accepted = { id };
        if (checked.template) accepted.message_status = isHeld ? 'held_for_quality_assessment' : 'accepted';
        return jsonResponse(200, { messaging_product: 'whatsapp', contacts: [contact], messages: [accepted] });
      }

      if (method === 'POST' && parts.length === 3 && parts[2] === 'media') {
        if (body.kind !== 'form') throw bad('media upload must be multipart form data');
        const form = body.value;
        if (form.get('messaging_product') !== 'whatsapp') throw missing('messaging_product must be "whatsapp"');
        const file = form.get('file');
        const mime = String(form.get('type') || '');
        if (!file || typeof file.size !== 'number') throw missing('file is required');
        const isImage = IMAGE_TYPES.includes(mime);
        if (!isImage && !DOC_TYPES.includes(mime)) throw new Refusal(131053, `unsupported media type ${mime}`, 400, '(#131053) Media upload error');
        if (file.size > (isImage ? M.IMAGE_BYTES : M.DOC_BYTES)) throw new Refusal(131053, 'file is too large', 400, '(#131053) Media upload error');
        const id = nextId('9000000');
        fake.media.set(id, { mime, size: file.size, filename: file.name || '', at: fake.now });
        return jsonResponse(200, { id });
      }

      if (method === 'POST' && parts.length === 3 && parts[2] === 'register') {
        if (body.kind !== 'json' || !isObj(body.value)) throw bad('the body is not JSON');
        if (body.value.messaging_product !== 'whatsapp') throw missing('messaging_product must be "whatsapp"');
        if (!/^\d{6}$/.test(String(body.value.pin || ''))) throw bad('pin must be 6 digits');
        if (fake.pin && fake.pin !== body.value.pin) throw new Refusal(133005, 'Two-step verification PIN incorrect', 400, '(#133005) Two step verification PIN Mismatch');
        fake.pin = body.value.pin;
        fake.registered = true;
        if (fake._lose) {
          const name = fake._lose; fake._lose = null;
          const e = new Error('simulated lost answer'); e.name = name;
          throw e;
        }
        return jsonResponse(200, { success: true });
      }

      if (method === 'GET' && parts.length === 2) {
        const fields = String(u.searchParams.get('fields') || '').split(',').filter(Boolean);
        if (fields.includes('name_status') && fake.nameStatusUnavailable) throw new Refusal(100, 'Tried accessing nonexisting field (name_status)', 400, '(#100) Tried accessing nonexisting field');
        const all = {
          display_phone_number: fake.displayNumber,
          verified_name: fake.verifiedName || 'AtFactoryPrice',
          status: fake.registered ? 'CONNECTED' : 'PENDING',
          code_verification_status: 'VERIFIED',
          quality_rating: 'GREEN',
          name_status: fake.nameStatus || 'AVAILABLE_WITHOUT_REVIEW',
        };
        const out = { id: fake.phoneNumberId };
        for (const f of fields) if (f in all) out[f] = all[f];
        return jsonResponse(200, out);
      }

      throw new Refusal(100, `Unsupported ${method} request`, 400, '(#100) Unsupported request');
    } catch (e) {
      if (e instanceof Refusal) return errorResponse(e);
      throw e;
    }
  };

  // ── webhooks, in Meta's shapes ────────────────────────────────────────────

  function wrap(field, value) {
    return { object: 'whatsapp_business_account', entry: [{ id: fake.wabaId, changes: [{ value, field }] }] };
  }
  function messagesValue(extra) {
    return {
      messaging_product: 'whatsapp',
      metadata: { display_phone_number: fake.displayNumber, phone_number_id: fake.phoneNumberId },
      ...extra,
    };
  }
  /**
   * A person as Meta describes them beside a message or a report. On a
   * report the username comes "only … with delivered or read status".
   */
  function contactOf(p, { username = true } = {}) {
    const c = { profile: { name: p.name }, user_id: p.userId };
    if (username && p.username) c.profile.username = p.username;
    if (p.phone) c.wa_id = p.phone;
    return c;
  }
  const stamp = () => String(Math.floor(fake.now / 1000));

  /** A message from a person: opens their window, as writing does. */
  function incoming(address, fields) {
    const p = fake.person(address);
    const id = nextId('wamid.IN');
    fake.receivedIds.add(id);
    p.windowUntil = fake.now + M.WINDOW_MS;
    const message = { id, timestamp: stamp(), from_user_id: p.userId, ...fields };
    if (p.phone) message.from = p.phone;
    return wrap('messages', messagesValue({ contacts: [contactOf(p)], messages: [message] }));
  }

  fake.inbound = {
    text: (person, body) => incoming(person, { type: 'text', text: { body } }),
    button: (person, id, title, contextId) => incoming(person, {
      type: 'interactive', interactive: { type: 'button_reply', button_reply: { id, title } },
      context: { from: fake.displayNumber, id: contextId || 'wamid.FAKE0000' },
    }),
    list: (person, id, title, description, contextId) => incoming(person, {
      type: 'interactive',
      interactive: { type: 'list_reply', list_reply: { id, title, ...(description ? { description } : {}) } },
      context: { from: fake.displayNumber, id: contextId || 'wamid.FAKE0000' },
    }),
    /** A quick-reply button on a template. Meta's page shows the label in both fields, and the template's id as context. */
    templateButton: (person, text, payload, contextId) => incoming(person, {
      context: { from: fake.displayNumber, id: contextId || 'wamid.FAKE0000' },
      type: 'button', button: { payload: payload || text, text },
    }),
    image: (person, caption) => incoming(person, {
      type: 'image', image: { id: nextId('7000000'), mime_type: 'image/jpeg', sha256: 'abc', ...(caption ? { caption } : {}) },
    }),
    voice: (person) => incoming(person, { type: 'audio', audio: { id: nextId('7000000'), mime_type: 'audio/ogg; codecs=opus', voice: true } }),
    /** The answer to Meta's own "share your contact" button. */
    contactShared: (person, number) => incoming(person, {
      type: 'contacts',
      contacts: [{ origin: 'contact_request', phones: [{ phone: `+${digitsOf(number)}`, wa_id: digitsOf(number), type: 'CELL' }] }],
    }),
    /** A contact card picked by hand from the phone book: anybody's number. */
    contactCard: (person, number) => incoming(person, {
      type: 'contacts',
      contacts: [{ origin: 'other', vcard: 'BEGIN:VCARD\nEND:VCARD', phones: [{ phone: `+${digitsOf(number)}`, wa_id: digitsOf(number), type: 'CELL' }] }],
    }),
    unsupported: (person) => incoming(person, {
      type: 'unsupported', unsupported: { type: 'poll' },
      errors: [{ code: 131051, title: 'Message type unknown', message: 'Message type unknown', error_data: { details: 'Message type is currently not supported.' } }],
    }),
    /**
     * Meta's notice that a person changed their NUMBER. As on Meta's page it
     * has no contacts and no from_user_id: `from` is the OLD number, the new
     * identity is under `system`. Nobody wrote, so no window opens. The
     * stand-in's record of the person moves to the new number and id.
     */
    changedNumber: (person, newNumber, newUserId) => {
      const p = fake.person(person);
      const id = nextId('wamid.SYS');
      const old = { phone: p.phone, userId: p.userId };
      if (newUserId !== old.userId) retired.add(old.userId);
      p.phone = digitsOf(newNumber); p.userId = newUserId; p.minted = false;
      const message = {
        from: old.phone, id, timestamp: stamp(), type: 'system',
        system: {
          body: `User A changed from ${old.phone} to ${p.phone}`, wa_id: p.phone,
          user_id: newUserId, previous_user_id: old.userId, type: 'user_changed_number',
        },
      };
      return wrap('messages', messagesValue({ messages: [message] }));
    },
    /** Meta's notice that a person's ID changed and no number can be shared: no `from`, no `wa_id`. */
    changedUserId: (person, newUserId) => {
      const p = fake.person(person);
      const id = nextId('wamid.SYS');
      const old = p.userId;
      if (newUserId !== old) retired.add(old);
      p.userId = newUserId; p.minted = false;
      const message = {
        id, timestamp: stamp(), type: 'system',
        system: { body: `User changed from ${old} to ${newUserId}`, user_id: newUserId, previous_user_id: old, type: 'user_changed_user_id' },
      };
      return wrap('messages', messagesValue({ messages: [message] }));
    },
  };

  /** Several one-person bodies folded into ONE update: two people, two messages, one value. */
  fake.together = (...bodies) => {
    const values = bodies.map((b) => b.entry[0].changes[0].value);
    return wrap('messages', messagesValue({
      contacts: values.flatMap((v) => v.contacts || []),
      messages: values.flatMap((v) => v.messages || []),
      ...(values.some((v) => v.statuses) ? { statuses: values.flatMap((v) => v.statuses || []) } : {}),
    }));
  };

  /** An error Meta reports about the account as a whole, on the messages field. */
  fake.valueErrors = (errors, withBody) => {
    const value = withBody ? { ...withBody.entry[0].changes[0].value } : messagesValue({});
    value.errors = errors;
    return wrap('messages', value);
  };

  /** One delivery report, in Meta's shape. */
  fake.status = (messageId, status, extra = {}) => {
    const rec = fake.sent.find((s) => s.id === messageId);
    const p = rec ? rec.person : fake.person(extra.to || '+2348000000099');
    const sentToPhone = rec ? typeof rec.payload.to === 'string' : true;
    const s = { id: messageId, status, timestamp: stamp() };
    if (p.phone) s.recipient_id = p.phone;
    // Meta: omitted with failed status if the message was sent to a phone number.
    if (!(status === 'failed' && sentToPhone)) s.recipient_user_id = p.userId;
    if (rec && rec.payload.biz_opaque_callback_data) s.biz_opaque_callback_data = rec.payload.biz_opaque_callback_data;
    if (extra.pricing) s.pricing = extra.pricing;
    if (extra.errors) s.errors = extra.errors;
    const value = messagesValue({ statuses: [s] });
    // Meta: contacts are omitted with a failed status.
    if (status !== 'failed') value.contacts = [contactOf(p, { username: status === 'delivered' || status === 'read' })];
    return wrap('messages', value);
  };

  /** Pricing blocks as Meta reports them since 1-Oct-2026. */
  fake.pricing = {
    freeTier: { billable: false, pricing_model: 'PMP', type: 'free_customer_service', category: 'service', subtype: 'free_tier' },
    paidService: { billable: true, pricing_model: 'PMP', type: 'regular', category: 'service' },
    utility: { billable: true, pricing_model: 'PMP', type: 'regular', category: 'utility' },
    marketing: { billable: true, pricing_model: 'PMP', type: 'regular', category: 'marketing' },
  };

  /**
   * The delivery reports Meta would now send for everything accepted since
   * the last call. A free-form message to a closed window: `failed` (131047).
   * Otherwise `sent`, then `delivered`, then `read` when asked.
   *
   * The price block rides on ONE report of a message. Meta's page says both
   * "only included with sent status, and one of either delivered or read"
   * and "the object can only appear in one or the other", so the report it
   * rides on is a choice here: `pricingOn` = 'delivered' (default), 'sent'
   * or 'both'. `skipDelivered`: Meta sends no `delivered` when a message is
   * delivered and read at the same moment; the price then rides on `read`.
   */
  fake.deliveryReports = ({ pricing, pricingOn = 'delivered', read = false, skipDelivered = false } = {}) => {
    const out = [];
    for (const rec of unreported) {
      if (fake.enforceWindow && !rec.template && !rec.window) {
        out.push(fake.status(rec.id, 'failed', {
          errors: [{
            code: 131047, title: 'Re-engagement message', message: 'Re-engagement message',
            error_data: { details: 'Message failed to send because more than 24 hours have passed since the customer last replied to this number.' },
          }],
        }));
        continue;
      }
      const price = pricing || (rec.template ? fake.pricing.utility : fake.pricing.freeTier);
      const onSent = pricingOn === 'sent' || pricingOn === 'both';
      const onLater = pricingOn === 'delivered' || pricingOn === 'both';
      out.push(fake.status(rec.id, 'sent', onSent ? { pricing: price } : {}));
      if (!skipDelivered) out.push(fake.status(rec.id, 'delivered', onLater ? { pricing: price } : {}));
      if (read || skipDelivered) out.push(fake.status(rec.id, 'read', onLater && skipDelivered ? { pricing: price } : {}));
    }
    unreported = [];
    return out;
  };

  /** Meta lets the held templates go: they are reported like any other from now on. */
  fake.releaseHeld = () => { unreported.push(...held); held = []; };
  /** Meta drops the held templates: each is reported failed with 132015. */
  fake.dropHeld = () => {
    const out = held.map((rec) => fake.status(rec.id, 'failed', {
      errors: [{ code: 132015, title: 'Template is paused', message: 'Template is paused', error_data: { details: 'Template is paused due to low quality so it cannot be sent in a template message.' } }],
    }));
    held = [];
    return out;
  };

  /** An account-level event (a template decision, a name decision …). */
  fake.accountEvent = (field, value) => {
    const body = wrap(field, value);
    body.entry[0].time = Math.floor(fake.now / 1000);
    return body;
  };

  /** Several bodies in one POST, as Meta batches them. */
  fake.batch = (...bodies) => ({
    object: 'whatsapp_business_account',
    entry: bodies.flatMap((b) => b.entry),
  });

  /** The raw bytes and the signature header Meta would send for `body`. */
  fake.signed = (body, secret = fake.appSecret) => {
    const raw = Buffer.from(JSON.stringify(body), 'utf8');
    const signature = `sha256=${crypto.createHmac('sha256', secret).update(raw).digest('hex')}`;
    return { raw, signature, headers: { 'x-hub-signature-256': signature, 'content-type': 'application/json' } };
  };

  fake.lastSent = () => fake.sent[fake.sent.length - 1] || null;
  return fake;
}

module.exports = { createFakeMeta, META_LIMITS: M };
