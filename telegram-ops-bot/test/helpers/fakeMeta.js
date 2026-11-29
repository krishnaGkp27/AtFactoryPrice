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
 * on 29-Nov-2026.
 *
 * It also models what the live platform does around a send:
 *   - a message is ACCEPTED at once; its delivery reports come later
 *     (`deliveryReports()`), as webhook bodies
 *   - a free-form message to a person whose 24-hour window is closed is
 *     accepted and then reported `failed` with 131047 (`enforceWindow`)
 *   - a number that was added but never registered answers 133010
 *   - an uploaded picture's id stops working after 30 days
 * and it builds signed incoming webhooks in Meta's exact shapes
 * (`inbound.*`, `signed()`).
 */

const crypto = require('crypto');

const M = Object.freeze({
  TEXT: 4096, BTN_BODY: 1024, BTN_TITLE: 20, BTN_ID: 256, BTN_MAX: 3,
  LIST_BODY: 4096, LIST_BUTTON: 20, ROWS_MAX: 10, SECTIONS_MAX: 10,
  ROW_TITLE: 24, ROW_DESC: 72, ROW_ID: 200, SECTION_TITLE: 24,
  CTA_BODY: 1024, CTA_LABEL: 20, HEADER: 60, FOOTER: 60, CAPTION: 1024,
  IMAGE_BYTES: 5 * 1024 * 1024, DOC_BYTES: 100 * 1024 * 1024,
  MEDIA_DAYS: 30,
});
const IMAGE_TYPES = ['image/jpeg', 'image/png', 'image/webp'];
const DOC_TYPES = [
  'text/plain', 'application/pdf', 'application/vnd.ms-excel',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  'application/msword', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'application/vnd.ms-powerpoint',
  'application/vnd.openxmlformats-officedocument.presentationml.presentation',
];

const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);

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
    /** When true, a free-form message outside an open window is reported failed (131047). */
    enforceWindow: !!opts.enforceWindow,
    /** name → { language, values, status } for templates Meta "approved". */
    templates: new Map(),

    /** Every request the fake received: { method, path, authorized }. */
    calls: [],
    /** Accepted messages, in order: { id, to, payload, at, window }. */
    sent: [],
    /** media id → { mime, size, filename, at }. */
    media: new Map(),
    /** Ids of messages a person "sent" (so a read receipt has a real target). */
    receivedIds: new Set(),
  };

  let seq = 0;
  const nextId = (prefix) => `${prefix}${String(++seq).padStart(4, '0')}`;
  const windows = new Map(); // person key → window end (ms)
  const queued = []; // injected failures for the next sends
  let unreported = [];

  const keyOf = (to) => String(to || '').replace(/^\+/, '');

  /** A person wrote: their 24-hour window is open from the fake's "now". */
  fake.openWindow = (person) => { windows.set(keyOf(person), fake.now + 24 * 3600 * 1000); };
  fake.closeWindow = (person) => { windows.delete(keyOf(person)); };
  fake.windowOpen = (person) => (windows.get(keyOf(person)) || 0) > fake.now;

  /** Make the next `times` message sends fail with Meta's `code`. */
  fake.failNext = ({ code, status = 400, times = 1, details = '' }) => {
    for (let i = 0; i < times; i++) queued.push({ code, status, details });
  };
  /** Make the next call throw like a dead network or a timeout. */
  fake.breakNetworkOnce = (name = 'TypeError') => { fake._break = name; };

  fake.addTemplate = (name, def = {}) => {
    fake.templates.set(name, { language: def.language || 'en', values: def.values || 0, status: def.status || 'APPROVED' });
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

  function checkMediaRef(field, ref, types) {
    if (!isObj(ref)) throw missing(`${field} is required`);
    const hasId = typeof ref.id === 'string' && ref.id.length > 0;
    const hasLink = typeof ref.link === 'string' && ref.link.length > 0;
    if (hasId === hasLink) throw bad(`${field} needs exactly one of id and link`);
    if (hasLink) {
      if (!/^https:\/\//.test(ref.link)) throw bad(`${field}.link must be an https address`);
      return;
    }
    const m = fake.media.get(ref.id);
    if (!m) throw new Refusal(131053, `${field}: media id not found`, 400, '(#131053) Media upload error');
    if (fake.now - m.at > M.MEDIA_DAYS * 24 * 3600 * 1000) {
      throw new Refusal(131053, `${field}: media id has expired`, 400, '(#131053) Media upload error');
    }
    if (!types.includes(m.mime)) throw bad(`${field}: ${m.mime} cannot be sent as this message type`);
  }

  function checkHeader(header, { textOnly }) {
    if (header === undefined) return;
    if (!isObj(header)) throw bad('header must be an object');
    if (header.type === 'text') { checkText('header.text', header.text, M.HEADER); return; }
    if (header.type === 'image' && !textOnly) { checkMediaRef('header.image', header.image, IMAGE_TYPES); return; }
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
      checkHeader(i.header, { textOnly: false });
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
      checkHeader(i.header, { textOnly: false });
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
    if (!def || def.language !== code || def.status === 'PENDING' || def.status === 'REJECTED') {
      throw new Refusal(132001, 'template name does not exist in the translation', 404, '(#132001) Template name does not exist in the translation');
    }
    if (def.status === 'PAUSED') throw new Refusal(132015, 'template is paused', 400, '(#132015) Template is paused');
    if (def.status === 'DISABLED') throw new Refusal(132016, 'template is disabled', 400, '(#132016) Template is disabled');
    const body = (Array.isArray(t.components) ? t.components : []).find((c) => isObj(c) && c.type === 'body');
    const given = body && Array.isArray(body.parameters) ? body.parameters : [];
    if (given.length !== def.values) {
      throw new Refusal(132000, `expected ${def.values} body values, got ${given.length}`, 400, '(#132000) Number of parameters does not match the expected number of params');
    }
    for (const p of given) {
      if (!isObj(p) || p.type !== 'text' || typeof p.text !== 'string' || !p.text.length) throw bad('a template value must be non-empty text');
      if (/[\n\t]/.test(p.text)) throw new Refusal(132012, 'a template value cannot hold a new line or a tab', 400, '(#132012) Parameter format does not match format in the created template');
    }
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
    if (!hasTo && !hasRecipient) throw missing('to or recipient is required');
    // Meta accepts a number without "+" and then prepends the BUSINESS number's
    // country code. The bot must never rely on that, so the stand-in refuses it.
    if (hasTo && !/^\+[1-9]\d{7,14}$/.test(p.to)) throw bad('to must be +<country code><number>');
    if (p.biz_opaque_callback_data !== undefined && typeof p.biz_opaque_callback_data !== 'string') throw bad('biz_opaque_callback_data must be a string');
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
        checkMediaRef('document', p.document, DOC_TYPES);
        checkText('document.caption', p.document.caption, M.CAPTION, { required: false });
        break;
      case 'interactive':
        checkInteractive(p.interactive);
        break;
      case 'template':
        checkTemplate(p.template);
        break;
      default:
        throw new Refusal(131051, `message type ${p.type} is not supported`, 400, '(#131051) Unsupported message type');
    }
    return { read: false, to: hasTo ? p.to : p.recipient, template: p.type === 'template' };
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

  async function readBody(init) {
    const b = init && init.body;
    if (b == null) return { kind: 'none' };
    if (typeof b === 'string') {
      try { return { kind: 'json', value: JSON.parse(b) }; } catch (_) { return { kind: 'garbage' }; }
    }
    if (typeof b.get === 'function') return { kind: 'form', value: b };
    return { kind: 'garbage' };
  }

  fake.fetch = async (url, init = {}) => {
    const u = new URL(String(url));
    const method = String(init.method || 'GET').toUpperCase();
    const headers = init.headers || {};
    const auth = headers.Authorization || headers.authorization || '';
    const authorized = auth === `Bearer ${fake.accessToken}`;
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
      const body = await readBody(init);

      if (method === 'POST' && parts[2] === 'messages') {
        if (body.kind !== 'json') throw bad('the body is not JSON');
        if (queued.length) {
          const q = queued.shift();
          throw new Refusal(q.code, q.details || `simulated ${q.code}`, q.status, `(#${q.code}) simulated`);
        }
        if (!fake.registered) throw new Refusal(133010, 'Phone number not registered', 400, '(#133010) Phone number not registered');
        const checked = checkMessage(body.value);
        if (checked.read) return jsonResponse(200, { success: true });
        const id = nextId('wamid.FAKE');
        const record = {
          id, to: checked.to, payload: body.value, at: fake.now,
          template: checked.template, window: fake.windowOpen(checked.to),
        };
        fake.sent.push(record);
        unreported.push(record);
        const contact = body.value.to
          ? { input: body.value.to, wa_id: keyOf(body.value.to) }
          : { input: body.value.recipient, user_id: body.value.recipient };
        return jsonResponse(200, { messaging_product: 'whatsapp', contacts: [contact], messages: [{ id }] });
      }

      if (method === 'POST' && parts[2] === 'media') {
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

      if (method === 'POST' && parts[2] === 'register') {
        if (body.kind !== 'json' || !isObj(body.value)) throw bad('the body is not JSON');
        if (body.value.messaging_product !== 'whatsapp') throw missing('messaging_product must be "whatsapp"');
        if (!/^\d{6}$/.test(String(body.value.pin || ''))) throw bad('pin must be 6 digits');
        if (fake.pin && fake.pin !== body.value.pin) throw new Refusal(133005, 'Two-step verification PIN incorrect', 400, '(#133005) Two step verification PIN Mismatch');
        fake.pin = body.value.pin;
        fake.registered = true;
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
   * A person, as Meta describes them. `phone` may be absent (a person with a
   * WhatsApp username); `userId` is Meta's business-scoped id, always there.
   */
  function contactOf(person) {
    const c = { profile: { name: person.name || 'Test Person' }, user_id: person.userId || `NG.${keyOf(person.phone)}` };
    if (person.username) c.profile.username = person.username;
    if (person.phone) c.wa_id = keyOf(person.phone);
    return c;
  }
  function incoming(person, fields) {
    const id = nextId('wamid.IN');
    fake.receivedIds.add(id);
    if (person.phone) fake.openWindow(person.phone);
    if (person.userId) fake.openWindow(person.userId);
    const contact = contactOf(person);
    const message = { id, timestamp: String(Math.floor(fake.now / 1000)), from_user_id: contact.user_id, ...fields };
    if (person.phone) message.from = keyOf(person.phone);
    return wrap('messages', messagesValue({ contacts: [contact], messages: [message] }));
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
    templateButton: (person, payload, text) => incoming(person, { type: 'button', button: { payload, text } }),
    image: (person, caption) => incoming(person, {
      type: 'image', image: { id: nextId('7000000'), mime_type: 'image/jpeg', sha256: 'abc', ...(caption ? { caption } : {}) },
    }),
    voice: (person) => incoming(person, { type: 'audio', audio: { id: nextId('7000000'), mime_type: 'audio/ogg; codecs=opus', voice: true } }),
    /** The answer to Meta's own "share your contact" button. */
    contactShared: (person, number) => incoming(person, {
      type: 'contacts',
      contacts: [{ origin: 'contact_request', phones: [{ phone: `+${keyOf(number)}`, wa_id: keyOf(number), type: 'CELL' }] }],
    }),
    /** A contact card picked by hand from the phone book: anybody's number. */
    contactCard: (person, number) => incoming(person, {
      type: 'contacts',
      contacts: [{ origin: 'other', vcard: 'BEGIN:VCARD\nEND:VCARD', phones: [{ phone: `+${keyOf(number)}`, wa_id: keyOf(number), type: 'CELL' }] }],
    }),
    changedNumber: (person, newNumber, newUserId) => incoming(person, {
      type: 'system',
      system: {
        body: 'User A changed from one number to another', wa_id: keyOf(newNumber), user_id: newUserId,
        previous_user_id: person.userId || `NG.${keyOf(person.phone)}`, type: 'user_changed_number',
      },
    }),
    unsupported: (person) => incoming(person, {
      type: 'unsupported', unsupported: { type: 'poll' },
      errors: [{ code: 131051, title: 'Message type unknown', message: 'Message type unknown', error_data: { details: 'Message type is currently not supported.' } }],
    }),
  };

  /** One delivery report, in Meta's shape. */
  fake.status = (messageId, status, extra = {}) => {
    const rec = fake.sent.find((s) => s.id === messageId) || { to: extra.to || '+2348000000000', payload: {} };
    const phone = /^\+?\d+$/.test(String(rec.to)) ? keyOf(rec.to) : '';
    const s = { id: messageId, status, timestamp: String(Math.floor(fake.now / 1000)) };
    if (phone) s.recipient_id = phone;
    if (status !== 'failed' || !phone) s.recipient_user_id = phone ? `NG.${phone}` : String(rec.to);
    if (rec.payload && rec.payload.biz_opaque_callback_data) s.biz_opaque_callback_data = rec.payload.biz_opaque_callback_data;
    if (extra.pricing) s.pricing = extra.pricing;
    if (extra.errors) s.errors = extra.errors;
    const value = messagesValue({ statuses: [s] });
    if (status !== 'failed' && phone) value.contacts = [{ profile: { name: 'Test Person' }, wa_id: phone, user_id: `NG.${phone}` }];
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
   * the last call: `sent` then `delivered`, or `failed` (131047) for a
   * free-form message that went to a closed window while `enforceWindow` is on.
   */
  fake.deliveryReports = ({ pricing } = {}) => {
    const out = [];
    for (const rec of unreported) {
      if (fake.enforceWindow && !rec.template && !rec.window) {
        out.push(fake.status(rec.id, 'failed', {
          errors: [{
            code: 131047, title: 'Re-engagement message', message: 'Re-engagement message',
            error_data: { details: 'Message failed to send because more than 24 hours have passed since the customer last replied to this number.' },
          }],
        }));
      } else {
        const p = pricing || (rec.template ? fake.pricing.utility : fake.pricing.freeTier);
        out.push(fake.status(rec.id, 'sent', { pricing: p }));
        out.push(fake.status(rec.id, 'delivered', { pricing: p }));
      }
    }
    unreported = [];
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
