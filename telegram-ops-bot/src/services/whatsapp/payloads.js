'use strict';

/**
 * WA-1 — the bodies the bot POSTs to Meta's WhatsApp Cloud API
 * (`/<PHONE_NUMBER_ID>/messages`). Pure functions: no network, no config, no
 * clock. `graphClient.send(payload)` sends what these build.
 *
 * Two rules every builder keeps:
 *
 *   1. DISPLAY TEXT IS CUT, never refused. A title, a button, a row line, a
 *      body or a caption that is too long is cut to Meta's limit by the one
 *      helper (`limits.cut`), because Meta refuses the whole message for one
 *      long field and a cut label beats a customer who gets no answer. Pass
 *      `opts.cuts = []` to learn what was cut (the sender logs it).
 *
 *   2. STRUCTURE IS REFUSED, never repaired. A fourth button, an eleventh
 *      row, an empty body, an id over its limit, two buttons that read the
 *      same after cutting: those throw `WaPayloadError`. Cutting an id would
 *      route a tap to the wrong thing, and dropping a row would hide a design
 *      from its owner, so the screen that asked is told instead.
 *
 * Field names and shapes follow Meta's pages as read on 29-Nov-2026; the
 * limits live in `limits.js`.
 */

const { LIMITS, cut, oneLine } = require('./limits');

class WaPayloadError extends Error {
  /**
   * @param {string} field   which part of the message is wrong
   * @param {string} message plain words, never a phone number or a name
   */
  constructor(field, message) {
    super(`WhatsApp message not built: ${message}`);
    this.name = 'WaPayloadError';
    this.code = 'WA_PAYLOAD';
    this.field = field;
  }
}

const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);

/**
 * Who a message goes to: `{ to: '+2348062562752' }` or `{ recipient: <id> }`.
 *
 * The phone number wins when it is known (Meta: "If you include both `to` and
 * `recipient`, `to` is used"). It always carries the plus sign and the
 * country code: Meta prepends the BUSINESS number's country code to a number
 * sent without them, which can deliver to a stranger. A person who took a
 * WhatsApp username may be reachable only by Meta's business-scoped id.
 *
 * @param {string|{phone?:string, userId?:string}} to
 */
function recipientOf(to) {
  const src = isObj(to) ? to : { phone: to };
  const rawPhone = src.phone == null ? '' : String(src.phone).trim();
  const digits = rawPhone.replace(/\D/g, '');
  if (digits) {
    if (digits.startsWith('0')) {
      throw new WaPayloadError('to', 'the phone number has no country code');
    }
    if (digits.length < 8 || digits.length > 15) {
      throw new WaPayloadError('to', 'the phone number is not 8 to 15 digits');
    }
    return { to: `+${digits}` };
  }
  const userId = src.userId == null ? '' : String(src.userId).trim();
  if (userId) return { recipient: userId };
  throw new WaPayloadError('to', 'no phone number and no user id to send to');
}

/** Cut display text to `max`; note the cut in `opts.cuts` when asked. */
function fit(opts, field, value, max, { single = true, required = false } = {}) {
  const raw = value == null ? '' : String(value);
  const base = single ? oneLine(raw) : raw.trim();
  if (!base) {
    if (required) throw new WaPayloadError(field, `the ${field} is empty`);
    return '';
  }
  const out = cut(base, max);
  if (out !== base && opts && Array.isArray(opts.cuts)) {
    opts.cuts.push({ field, max, was: base.length });
  }
  return out;
}

/** An id is never cut: a cut id would answer the wrong tap. */
function idOf(field, value, max) {
  const id = value == null ? '' : String(value);
  if (!id) throw new WaPayloadError(field, `the ${field} is empty`);
  if (id.length > max) {
    throw new WaPayloadError(field, `the ${field} is ${id.length} characters, over Meta's ${max}`);
  }
  return id;
}

function httpsUrl(field, value) {
  const s = value == null ? '' : String(value).trim();
  // The URL reader quietly drops tabs and new lines; an address is one unbroken run.
  // eslint-disable-next-line no-control-regex
  if (!s || /[\s\u0000-\u001f\u007f]/.test(s)) throw new WaPayloadError(field, `the ${field} is not a web address`);
  let u;
  try { u = new URL(s); } catch (_) { throw new WaPayloadError(field, `the ${field} is not a web address`); }
  if (u.protocol !== 'https:') throw new WaPayloadError(field, `the ${field} must start with https://`);
  if (!u.hostname || u.username || u.password) throw new WaPayloadError(field, `the ${field} is not a plain https address`);
  if (u.href.length > 2000) throw new WaPayloadError(field, `the ${field} is over 2,000 characters`);
  return u.href;
}

/** `{id}` (uploaded to Meta) or `{link}` (a public https address): exactly one. */
function mediaRef(field, src) {
  const s = isObj(src) ? src : {};
  const id = s.id == null ? '' : String(s.id).trim();
  const link = s.link == null ? '' : String(s.link).trim();
  if (id && link) throw new WaPayloadError(field, `the ${field} names both a media id and a link`);
  if (id) return { id };
  if (link) return { link: httpsUrl(`${field} link`, link) };
  throw new WaPayloadError(field, `the ${field} has no media id and no link`);
}

function envelope(to, type, content, opts) {
  const out = {
    messaging_product: 'whatsapp',
    recipient_type: 'individual',
    ...recipientOf(to),
    type,
    [type]: content,
  };
  const opaque = opts && opts.opaque != null ? String(opts.opaque) : '';
  if (opaque) {
    if (opaque.length > LIMITS.OPAQUE_DATA) {
      throw new WaPayloadError('opaque', `the callback data is over ${LIMITS.OPAQUE_DATA} characters`);
    }
    out.biz_opaque_callback_data = opaque;
  }
  return out;
}

/** The optional header of a buttons or link message: text, or one picture. */
function headerOf(opts, header, { textOnly = false } = {}) {
  if (header == null || header === '') return null;
  if (typeof header === 'string') {
    const text = fit(opts, 'header', header, LIMITS.HEADER_TEXT);
    return text ? { type: 'text', text } : null;
  }
  if (!isObj(header)) throw new WaPayloadError('header', 'the header is neither text nor a picture');
  if (header.text != null && header.image == null) {
    const text = fit(opts, 'header', header.text, LIMITS.HEADER_TEXT);
    return text ? { type: 'text', text } : null;
  }
  if (header.image != null) {
    if (textOnly) throw new WaPayloadError('header', 'a list takes a text header only');
    return { type: 'image', image: mediaRef('header picture', header.image) };
  }
  throw new WaPayloadError('header', 'the header is neither text nor a picture');
}

function footerOf(opts, footer) {
  const text = fit(opts, 'footer', footer, LIMITS.FOOTER);
  return text ? { text } : null;
}

// ─── the message kinds ──────────────────────────────────────────────────────

/** A plain text message (up to 4,096 characters, new lines kept). */
function text(to, body, opts = {}) {
  const content = { body: fit(opts, 'body', body, LIMITS.TEXT_BODY, { single: false, required: true }) };
  if (opts.previewUrl) content.preview_url = true;
  return envelope(to, 'text', content, opts);
}

/** One picture, with an optional caption (1,024). One picture per message. */
function image(to, src, opts = {}) {
  const content = mediaRef('picture', src);
  const caption = fit(opts, 'caption', isObj(src) ? src.caption : '', LIMITS.CAPTION, { single: false });
  if (caption) content.caption = caption;
  return envelope(to, 'image', content, opts);
}

/**
 * One file. Meta supports PDF, Office and plain text only (`limits
 * .DOCUMENT_MIME`); the caller is responsible for what the file is.
 */
function document(to, src, opts = {}) {
  const content = mediaRef('file', src);
  const s = isObj(src) ? src : {};
  const filename = oneLine(s.filename);
  if (filename) content.filename = cut(filename, 240);
  const caption = fit(opts, 'caption', s.caption, LIMITS.CAPTION, { single: false });
  if (caption) content.caption = caption;
  return envelope(to, 'document', content, opts);
}

/**
 * Up to three reply buttons under a body (1,024), with an optional header
 * (text or one picture) and footer.
 *
 * @param {object} spec `{ body, buttons: [{id, title}], header?, footer? }`
 */
function buttons(to, spec, opts = {}) {
  const s = isObj(spec) ? spec : {};
  const list = Array.isArray(s.buttons) ? s.buttons : [];
  if (!list.length) throw new WaPayloadError('buttons', 'a buttons message needs at least one button');
  if (list.length > LIMITS.BUTTONS_MAX) {
    throw new WaPayloadError('buttons', `${list.length} buttons, over Meta's ${LIMITS.BUTTONS_MAX}`);
  }
  const ids = new Set();
  const titles = new Set();
  const built = list.map((b, i) => {
    const n = i + 1;
    const src = isObj(b) ? b : {};
    const id = idOf(`button ${n} id`, src.id, LIMITS.BUTTON_ID);
    const title = fit(opts, `button ${n}`, src.title, LIMITS.BUTTON_TITLE, { required: true });
    if (ids.has(id)) throw new WaPayloadError('buttons', `two buttons carry the same id (button ${n})`);
    if (titles.has(title)) {
      throw new WaPayloadError('buttons', `two buttons read the same once cut to ${LIMITS.BUTTON_TITLE} characters (button ${n})`);
    }
    ids.add(id); titles.add(title);
    return { type: 'reply', reply: { id, title } };
  });
  const interactive = { type: 'button' };
  const header = headerOf(opts, s.header);
  if (header) interactive.header = header;
  interactive.body = { text: fit(opts, 'body', s.body, LIMITS.BUTTONS_BODY, { single: false, required: true }) };
  const footer = footerOf(opts, s.footer);
  if (footer) interactive.footer = footer;
  interactive.action = { buttons: built };
  return envelope(to, 'interactive', interactive, opts);
}

/**
 * A list: one button that opens up to TEN rows in all. A list carries no
 * picture (text header only).
 *
 * @param {object} spec `{ body, button, rows: [{id, title, description?}],
 *   sectionTitle?, header?, footer? }` or, for several headings,
 *   `{ body, button, sections: [{title, rows}], … }`
 */
function list(to, spec, opts = {}) {
  const s = isObj(spec) ? spec : {};
  const button = fit(opts, 'list button', s.button, LIMITS.LIST_BUTTON, { required: true });
  const sectionsIn = Array.isArray(s.sections) && s.sections.length
    ? s.sections
    : [{ title: s.sectionTitle || button, rows: s.rows }];
  if (sectionsIn.length > LIMITS.LIST_SECTIONS_MAX) {
    throw new WaPayloadError('sections', `${sectionsIn.length} sections, over Meta's ${LIMITS.LIST_SECTIONS_MAX}`);
  }
  const ids = new Set();
  let total = 0;
  const sections = sectionsIn.map((sec, si) => {
    const src = isObj(sec) ? sec : {};
    const rowsIn = Array.isArray(src.rows) ? src.rows : [];
    if (!rowsIn.length) throw new WaPayloadError('rows', `section ${si + 1} of the list has no rows`);
    const rows = rowsIn.map((r) => {
      total += 1;
      const row = isObj(r) ? r : {};
      const id = idOf(`row ${total} id`, row.id, LIMITS.ROW_ID);
      if (ids.has(id)) throw new WaPayloadError('rows', `two rows carry the same id (row ${total})`);
      ids.add(id);
      const out = { id, title: fit(opts, `row ${total}`, row.title, LIMITS.ROW_TITLE, { required: true }) };
      const description = fit(opts, `row ${total} second line`, row.description, LIMITS.ROW_DESCRIPTION);
      if (description) out.description = description;
      return out;
    });
    return {
      title: fit(opts, `section ${si + 1} title`, src.title || button, LIMITS.SECTION_TITLE, { required: true }),
      rows,
    };
  });
  if (total > LIMITS.LIST_ROWS_MAX) {
    throw new WaPayloadError('rows', `${total} rows, over Meta's ${LIMITS.LIST_ROWS_MAX} for a whole list`);
  }
  const interactive = { type: 'list' };
  const header = headerOf(opts, s.header, { textOnly: true });
  if (header) interactive.header = header;
  interactive.body = { text: fit(opts, 'body', s.body, LIMITS.LIST_BODY, { single: false, required: true }) };
  const footer = footerOf(opts, s.footer);
  if (footer) interactive.footer = footer;
  interactive.action = { button, sections };
  return envelope(to, 'interactive', interactive, opts);
}

/**
 * One button that opens a web page in the phone's browser (Meta's "CTA URL"
 * message). Used for the full-quality picture.
 *
 * @param {object} spec `{ body, label, url, header?, footer? }`
 */
function linkButton(to, spec, opts = {}) {
  const s = isObj(spec) ? spec : {};
  const interactive = { type: 'cta_url' };
  const header = headerOf(opts, s.header);
  if (header) interactive.header = header;
  interactive.body = { text: fit(opts, 'body', s.body, LIMITS.CTA_BODY, { single: false, required: true }) };
  interactive.action = {
    name: 'cta_url',
    parameters: {
      display_text: fit(opts, 'link button', s.label, LIMITS.CTA_LABEL, { required: true }),
      url: httpsUrl('link', s.url),
    },
  };
  const footer = footerOf(opts, s.footer);
  if (footer) interactive.footer = footer;
  return envelope(to, 'interactive', interactive, opts);
}

/**
 * Meta's own "share your contact" button. Its label cannot be changed. The
 * answer arrives as a contacts message whose `origin` is `contact_request`,
 * which is the only way the bot accepts a phone number for an account.
 */
function contactRequest(to, spec, opts = {}) {
  const s = isObj(spec) ? spec : { body: spec };
  return envelope(to, 'interactive', {
    type: 'request_contact_info',
    body: { text: fit(opts, 'body', s.body, LIMITS.CONTACT_REQUEST_BODY, { single: false, required: true }) },
    action: { name: 'request_contact_info' },
  }, opts);
}

/**
 * A pre-approved template, the only message Meta delivers more than 24 hours
 * after the person last wrote. Positional values ({{1}}, {{2}} …) in order.
 *
 * A value is one line and never empty. Each is cut at 120 characters: that
 * is the bot's own number (Meta limits the finished body, which this builder
 * cannot see), chosen so three values and the template's words stay inside
 * the body's 1,024.
 *
 * @param {object} spec `{ name, language?, values?: string[] }`
 */
function template(to, spec, opts = {}) {
  const s = isObj(spec) ? spec : {};
  const name = s.name == null ? '' : String(s.name).trim();
  if (!/^[a-z0-9_]{1,512}$/.test(name)) {
    throw new WaPayloadError('template', 'the template name must be lower-case letters, digits and underscores');
  }
  const language = s.language == null || s.language === '' ? 'en' : String(s.language).trim();
  if (!/^[a-z]{2,3}(_[A-Z]{2})?$/.test(language)) {
    throw new WaPayloadError('template', 'the template language is not a code such as en or en_US');
  }
  const values = Array.isArray(s.values) ? s.values : [];
  const parameters = values.map((v, i) => ({
    type: 'text',
    text: fit(opts, `template value ${i + 1}`, v, 120, { required: true }),
  }));
  const content = { name, language: { code: language } };
  if (parameters.length) content.components = [{ type: 'body', parameters }];
  return envelope(to, 'template', content, opts);
}

/**
 * Mark a received message as read (two blue ticks); with `typing`, also show
 * "typing…" for up to 25 seconds. Meta: show it only when an answer follows.
 */
function markRead(messageId, { typing = false } = {}) {
  const id = messageId == null ? '' : String(messageId).trim();
  if (!id) throw new WaPayloadError('message id', 'no message id to mark as read');
  const out = { messaging_product: 'whatsapp', status: 'read', message_id: id };
  if (typing) out.typing_indicator = { type: 'text' };
  return out;
}

/**
 * What a built payload is, for the queue and the logs. `template` matters
 * most: only a template may be sent outside the 24-hour window.
 *
 * @returns {{kind:string, template:boolean, name?:string}}
 */
function describe(payload) {
  const p = isObj(payload) ? payload : {};
  if (p.status === 'read') return { kind: 'read', template: false };
  if (p.type === 'template') {
    return { kind: 'template', template: true, name: String((p.template && p.template.name) || '') };
  }
  if (p.type === 'interactive') {
    const t = p.interactive && p.interactive.type;
    const kind = { button: 'buttons', list: 'list', cta_url: 'link', request_contact_info: 'contact_request' }[t] || 'interactive';
    return { kind, template: false };
  }
  if (p.type === 'image') return { kind: 'picture', template: false };
  if (p.type === 'document') return { kind: 'file', template: false };
  if (p.type === 'text') return { kind: 'text', template: false };
  return { kind: 'unknown', template: false };
}

module.exports = {
  WaPayloadError,
  recipientOf,
  text, image, document, buttons, list, linkButton, contactRequest, template, markRead,
  describe,
};
