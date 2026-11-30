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
 *      row, an empty body, an id over its limit, two choices that read the
 *      same, a recipient that is not plainly a phone number with its plus
 *      sign, Meta's own digits or one of Meta's ids: those throw
 *      `WaPayloadError`. Cutting an id would route a tap to
 *      the wrong thing, dropping a row would hide a design from its owner,
 *      and repairing an address would write to a stranger, so the screen
 *      that asked is told instead.
 *
 * Field names and shapes follow Meta's pages as read on 29-Nov-2026; the
 * limits live in `limits.js`.
 */

const { LIMITS, cut, oneLine, lookKey, distinct } = require('./limits');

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

/** "Nothing was given": null, undefined, `false`, or a string with nothing but white space in it. */
const absent = (v) => v == null || v === false || (typeof v === 'string' && v.trim() === '');

/** Text a screen may hand over: a string or a number. Anything else is nothing. */
const textOf = (v) => (typeof v === 'string' ? v : (typeof v === 'number' && Number.isFinite(v) ? String(v) : ''));

/**
 * Meta's business-scoped user id: a two-letter country code, a period, and
 * up to 128 letters and digits (`US.13491208655302741918`); a parent id has
 * `ENT.` after the country code. Meta: "Omitting or changing the country
 * code, period, or alphanumeric characters will cause your request to fail."
 */
const USER_ID = /^[A-Z]{2}\.(?:ENT\.)?[A-Za-z0-9]{1,128}$/;

/**
 * A number as a person wrote it. It must carry its plus sign and country
 * code: `+234 800 000 0001`, `+1 (631) 555-1234`. Meta takes spaces, hyphens
 * and brackets; without the plus sign it puts the BUSINESS number's country
 * code in front, which can deliver to a stranger.
 */
function phoneOf(raw) {
  if (typeof raw !== 'string') throw new WaPayloadError('to', 'the phone number is not text');
  const s = raw.trim();
  // Meta's own list of what a number may be written with. Anything else (a
  // letter, a period, a slash, a digit from another script) means this is
  // not a phone number, and its digits must not be taken for one.
  if (/[^0-9 ()+-]/.test(s)) throw new WaPayloadError('to', 'the phone number holds a character that is not a digit');
  if (!s.startsWith('+')) {
    throw new WaPayloadError('to', "the phone number has no plus sign: write it with its country code, or name it as Meta's own digits");
  }
  if (s.indexOf('+', 1) !== -1) throw new WaPayloadError('to', 'the phone number has a plus sign in the wrong place');
  // After the plus sign comes the country code: a digit, or a bracket that opens on one.
  if (!/^\+ *\(? *[0-9]/.test(s)) throw new WaPayloadError('to', 'the phone number has no country code after its plus sign');
  // Brackets hold digits and close again; a hyphen joins two digits.
  if (/\([^0-9)]*\)/.test(s) || /\([^)]*(\(|$)/.test(s) || /^[^(]*\)/.test(s.replace(/\([^()]*\)/g, ''))) {
    throw new WaPayloadError('to', 'the phone number has brackets that hold nothing or do not close');
  }
  // "+234 (0) 800 …": the 0 in brackets is dialled inside the country only.
  if (/\(\s*0\s*\)/.test(s)) throw new WaPayloadError('to', 'the phone number has a (0) in it: write it without that 0');
  const digits = s.replace(/[^0-9]/g, '');
  if (!digits || digits.startsWith('0')) throw new WaPayloadError('to', 'the phone number has no country code');
  if (digits.length < 8 || digits.length > 15) throw new WaPayloadError('to', 'the phone number is not 8 to 15 digits');
  return `+${digits}`;
}

/**
 * The bare digits Meta itself hands over as `wa_id` (on a message, a report,
 * a shared contact, a send answer): country code included, by Meta's word.
 * Digits and nothing else.
 */
function waIdOf(raw) {
  const s = typeof raw === 'number' && Number.isSafeInteger(raw) && raw > 0 ? String(raw) : (typeof raw === 'string' ? raw.trim() : null);
  if (s === null) throw new WaPayloadError('to', "Meta's digits for the person are not text");
  if (!/^[1-9][0-9]{7,14}$/.test(s)) throw new WaPayloadError('to', "Meta's digits for the person are not 8 to 15 digits");
  return `+${s}`;
}

/**
 * Who a message goes to: `{ to: '+2348000000001' }` or `{ recipient: <id> }`.
 *
 * The caller says what it holds, because bare digits do not say where they
 * came from (Meta's own example: `(631) 555-1234` sent from an Indian number
 * goes to `+91 631…`, "potentially wrong number"):
 *
 *   waId    the digits Meta handed over (`wa_id`): taken as they are
 *   phone   a number as a person wrote it: only with its plus sign
 *   userId  Meta's business-scoped id, for a person whose number is not shared
 *
 * A number wins over the id when both are known (Meta: "If you include both
 * `to` and `recipient`, `to` is used"). A plain string is read as an id when
 * it has Meta's form, else as a `phone`. Everything else is refused: a
 * malformed address is never repaired into a different one.
 *
 * @param {string|{waId?:string|number, phone?:string, userId?:string}} to
 */
function recipientOf(to) {
  let src;
  if (isObj(to)) src = to;
  else if (typeof to === 'string' && USER_ID.test(to.trim())) src = { userId: to };
  else src = { phone: to };

  // A cell that holds only white space holds nothing: what stands beside it
  // is used. Any other value that is not what it claims to be is refused.
  if (!absent(src.waId)) return { to: waIdOf(src.waId) };
  if (!absent(src.phone)) return { to: phoneOf(src.phone) };
  if (!absent(src.userId)) {
    const id = typeof src.userId === 'string' ? src.userId.trim() : '';
    if (!USER_ID.test(id)) throw new WaPayloadError('to', "the user id is not in Meta's form");
    return { recipient: id };
  }
  throw new WaPayloadError('to', 'no phone number and no user id to send to');
}

/** Cut display text to `max`; note the cut in `opts.cuts` when asked. */
function fit(opts, field, value, max, { single = true, required = false } = {}) {
  const raw = textOf(value);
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

/** Note in `opts.cuts` which of a set of labels were cut. */
function noteCuts(opts, names, originals, labels, max) {
  if (!opts || !Array.isArray(opts.cuts)) return;
  labels.forEach((text, i) => {
    const base = oneLine(originals[i]);
    if (text !== base) opts.cuts.push({ field: names[i], max, was: base.length });
  });
}

/**
 * Refuse two choices that READ the same. `parts` is everything a person sees
 * of one choice (a button: its title; a row: its heading, its title and its
 * second line). Compared by `lookKey`, so a character nobody can see does
 * not make two choices different.
 */
function sameLook(seen, parts) {
  const key = parts.map(lookKey).join('\n');
  if (seen.has(key)) return true;
  seen.add(key);
  return false;
}

/** An id is never cut or trimmed: a changed id would answer the wrong tap. */
function idOf(field, value, max) {
  const id = textOf(value);
  if (!id.trim()) throw new WaPayloadError(field, `the ${field} is empty`);
  if (id.length > max) {
    throw new WaPayloadError(field, `the ${field} is ${id.length} characters, over Meta's ${max}`);
  }
  return id;
}

function httpsUrl(field, value) {
  const s = textOf(value).trim();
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
function mediaRef(field, src, { linkOnly = false } = {}) {
  const s = isObj(src) ? src : {};
  const id = textOf(s.id).trim();
  const link = textOf(s.link).trim();
  if (id && link) throw new WaPayloadError(field, `the ${field} names both a media id and a link`);
  if (id) {
    if (linkOnly) throw new WaPayloadError(field, `the ${field} must be a link here: Meta documents no media id for it`);
    return { id };
  }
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
  // The queue's own id rides here, to find the delivery report by. Given in
  // a form that cannot be sent it is refused: dropped, it would be missed
  // only on the day an answer is lost.
  if (opts && !absent(opts.opaque) && !textOf(opts.opaque)) {
    throw new WaPayloadError('opaque', 'the callback data is not text');
  }
  const opaque = opts && !absent(opts.opaque) ? textOf(opts.opaque) : '';
  if (opaque) {
    if (opaque.length > LIMITS.OPAQUE_DATA) {
      throw new WaPayloadError('opaque', `the callback data is over ${LIMITS.OPAQUE_DATA} characters`);
    }
    out.biz_opaque_callback_data = opaque;
  }
  return out;
}

/**
 * The optional header of a buttons or link message: text, or one picture.
 * `textOnly`: a list takes no picture. `linkOnly`: Meta's page for the link
 * button shows a picture header by link only.
 */
function headerOf(opts, header, { textOnly = false, linkOnly = false } = {}) {
  if (absent(header)) return null;
  if (typeof header === 'string' || typeof header === 'number') {
    const text = fit(opts, 'header', header, LIMITS.HEADER_TEXT);
    return text ? { type: 'text', text } : null;
  }
  if (!isObj(header)) throw new WaPayloadError('header', 'the header is neither text nor a picture');
  if (!absent(header.image) && !absent(header.text)) {
    throw new WaPayloadError('header', 'the header names both text and a picture: it takes one');
  }
  if (!absent(header.image)) {
    if (textOnly) throw new WaPayloadError('header', 'a list takes a text header only');
    return { type: 'image', image: mediaRef('header picture', header.image, { linkOnly }) };
  }
  if ('text' in header) {
    const text = fit(opts, 'header', header.text, LIMITS.HEADER_TEXT);
    return text ? { type: 'text', text } : null;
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
  if (opts && opts.previewUrl) content.preview_url = true;
  return envelope(to, 'text', content, opts);
}

/** One picture, with an optional caption (1,024). One picture per message. */
function image(to, src, opts = {}) {
  const content = mediaRef('picture', src);
  const caption = fit(opts, 'caption', isObj(src) ? src.caption : '', LIMITS.CAPTION, { single: false });
  if (caption) content.caption = caption;
  return envelope(to, 'image', content, opts);
}

const PICTURE_FILE = /\.(jpe?g|jpe|jfif|png|webp|gif|bmp|heic|heif|avif|svg|tiff?)$/i;
/** Does this name (or the file part of a link) end like a picture? Dots and spaces after the ending do not hide it. */
const isPictureName = (name) => PICTURE_FILE.test(String(name || '').replace(/[.\s]+$/, ''));

/** The file part of a link, without what follows a `?` or a `#`, as a person would read it. */
function linkPath(link) {
  if (!link) return '';
  let path;
  try { path = new URL(link).pathname; } catch (_) { return ''; }
  try { return decodeURIComponent(path); } catch (_) { return path; }
}

/** A file name of at most 240 characters (the bot's own number) that keeps its ending. */
function fileName(value) {
  const name = oneLine(textOf(value));
  if (name.length <= 240) return name;
  const dot = name.lastIndexOf('.');
  const ending = dot > 0 && name.length - dot <= 10 ? name.slice(dot) : '';
  return `${cut(name.slice(0, name.length - ending.length), 240 - ending.length)}${ending}`;
}

/**
 * One file: a PDF, an Office file or plain text (`limits.DOCUMENT_MIME`).
 *
 * A picture is never sent as a file. Meta takes such a call and then says of
 * it "not supported and may not be handled as expected", so the refusal is
 * made here, on the file's name and on the file part of a link (a `?v=2`
 * after it changes nothing). The full-quality picture goes out as a link.
 * What an uploaded id holds cannot be seen here: `graphClient.uploadMedia`
 * knows the type, and the sender never asks for a picture as a file.
 */
function document(to, src, opts = {}) {
  const s = isObj(src) ? src : {};
  const content = mediaRef('file', s);
  const asked = oneLine(textOf(s.filename));
  const name = fileName(asked);
  if (name !== asked && opts && Array.isArray(opts.cuts)) opts.cuts.push({ field: 'file name', max: 240, was: asked.length });
  if (isPictureName(name) || isPictureName(linkPath(content.link))) {
    throw new WaPayloadError('file', 'a picture is not sent as a file: Meta does not support it');
  }
  if (name) content.filename = name;
  const caption = fit(opts, 'caption', s.caption, LIMITS.CAPTION, { single: false });
  if (caption) content.caption = caption;
  return envelope(to, 'document', content, opts);
}

/**
 * Up to three reply buttons under a body (1,024), with an optional header
 * (text or one picture) and footer. Two long labels that read the same when
 * cut at the end are cut from the middle; two that still read the same are
 * refused (a button shows nothing but its label).
 *
 * @param {object} spec `{ body, buttons: [{id, title}], header?, footer? }`
 */
function buttons(to, spec, opts = {}) {
  const s = isObj(spec) ? spec : {};
  const list = (Array.isArray(s.buttons) ? s.buttons : []).map((b) => (isObj(b) ? b : {}));
  if (!list.length) throw new WaPayloadError('buttons', 'a buttons message needs at least one button');
  if (list.length > LIMITS.BUTTONS_MAX) {
    throw new WaPayloadError('buttons', `${list.length} buttons, over Meta's ${LIMITS.BUTTONS_MAX}`);
  }
  const names = list.map((_, i) => `button ${i + 1}`);
  const asked = list.map((b) => textOf(b.title));
  const titles = distinct(asked, LIMITS.BUTTON_TITLE);
  noteCuts(opts, names, asked, titles, LIMITS.BUTTON_TITLE);
  const ids = new Set();
  const seen = new Set();
  const built = list.map((b, i) => {
    const id = idOf(`${names[i]} id`, b.id, LIMITS.BUTTON_ID);
    const title = titles[i];
    if (!title) throw new WaPayloadError(names[i], `the ${names[i]} is empty`);
    if (ids.has(id)) throw new WaPayloadError('buttons', `two buttons carry the same id (${names[i]})`);
    ids.add(id);
    if (sameLook(seen, [title])) throw new WaPayloadError('buttons', `two buttons read the same (${names[i]})`);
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
 * picture (text header only). Two rows must not read the same: long titles
 * that agree at the start are cut from the middle so their endings show, and
 * two rows that still read the same in ALL a person sees of them (the
 * heading they stand under, the title, the second line) are refused. Meta
 * itself asks only for different ids; a person choosing needs more.
 *
 * @param {object} spec `{ body, button, rows: [{id, title, description?}],
 *   sectionTitle?, header?, footer? }` or, for several headings,
 *   `{ body, button, sections: [{title, rows}], … }` (not both)
 */
function list(to, spec, opts = {}) {
  const s = isObj(spec) ? spec : {};
  const button = fit(opts, 'list button', s.button, LIMITS.LIST_BUTTON, { required: true });
  const hasSections = Array.isArray(s.sections) && s.sections.length > 0;
  if (hasSections && Array.isArray(s.rows) && s.rows.length) {
    throw new WaPayloadError('rows', 'a list takes rows or sections, not both');
  }
  const sectionsIn = (hasSections ? s.sections : [{ title: s.sectionTitle, rows: s.rows }])
    .map((sec) => (isObj(sec) ? sec : {}));
  if (sectionsIn.length > LIMITS.LIST_SECTIONS_MAX) {
    throw new WaPayloadError('sections', `${sectionsIn.length} sections, over Meta's ${LIMITS.LIST_SECTIONS_MAX}`);
  }
  const flat = [];
  sectionsIn.forEach((sec, si) => {
    const rowsIn = Array.isArray(sec.rows) ? sec.rows : [];
    if (!rowsIn.length) throw new WaPayloadError('rows', `section ${si + 1} of the list has no rows`);
    for (const r of rowsIn) flat.push({ si, row: isObj(r) ? r : {} });
  });
  if (flat.length > LIMITS.LIST_ROWS_MAX) {
    throw new WaPayloadError('rows', `${flat.length} rows, over Meta's ${LIMITS.LIST_ROWS_MAX} for a whole list`);
  }
  const names = flat.map((_, i) => `row ${i + 1}`);
  const asked = flat.map((f) => textOf(f.row.title));
  const titles = distinct(asked, LIMITS.ROW_TITLE);
  noteCuts(opts, names, asked, titles, LIMITS.ROW_TITLE);
  const ids = new Set();
  const seen = new Set();
  const sections = sectionsIn.map((sec, si) => ({
    title: fit(opts, `section ${si + 1} title`, absent(sec.title) ? button : sec.title, LIMITS.SECTION_TITLE, { required: true }),
    rows: [],
  }));
  flat.forEach((f, i) => {
    const id = idOf(`${names[i]} id`, f.row.id, LIMITS.ROW_ID);
    const title = titles[i];
    if (!title) throw new WaPayloadError(names[i], `the ${names[i]} is empty`);
    if (ids.has(id)) throw new WaPayloadError('rows', `two rows carry the same id (${names[i]})`);
    ids.add(id);
    const out = { id, title };
    const description = fit(opts, `${names[i]} second line`, f.row.description, LIMITS.ROW_DESCRIPTION);
    if (description) out.description = description;
    if (sameLook(seen, [sections[f.si].title, title, description])) {
      throw new WaPayloadError('rows', `two rows read the same (${names[i]})`);
    }
    sections[f.si].rows.push(out);
  });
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
 * message). Used for the full-quality picture. Its header, if any, is text or
 * a picture by link: Meta's page shows no media id for this message.
 *
 * @param {object} spec `{ body, label, url, header?, footer? }`
 */
function linkButton(to, spec, opts = {}) {
  const s = isObj(spec) ? spec : {};
  const interactive = { type: 'cta_url' };
  const header = headerOf(opts, s.header, { linkOnly: true });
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
 * A value is one line, never empty, and cut at `LIMITS.TEMPLATE_VALUE`.
 *
 * @param {object} spec `{ name, language?, values?: string[] }`
 */
function template(to, spec, opts = {}) {
  const s = isObj(spec) ? spec : {};
  const name = textOf(s.name).trim();
  if (!/^[a-z0-9_]{1,512}$/.test(name)) {
    throw new WaPayloadError('template', 'the template name must be lower-case letters, digits and underscores');
  }
  const language = textOf(s.language).trim() || 'en';
  if (!/^[a-z]{2,3}(_[A-Z]{2})?$/.test(language)) {
    throw new WaPayloadError('template', 'the template language is not a code such as en or en_US');
  }
  if (s.values != null && !Array.isArray(s.values)) {
    throw new WaPayloadError('template', 'the template values must be a list, in order');
  }
  const values = s.values || [];
  const parameters = values.map((v, i) => ({
    type: 'text',
    text: fit(opts, `template value ${i + 1}`, v, LIMITS.TEMPLATE_VALUE, { required: true }),
  }));
  const content = { name, language: { code: language } };
  if (parameters.length) content.components = [{ type: 'body', parameters }];
  return envelope(to, 'template', content, opts);
}

/**
 * Mark a received message as read (two blue ticks); with `typing`, also show
 * "typing…" for up to 25 seconds. Meta: show it only when an answer follows.
 */
function markRead(messageId, opts) {
  const id = typeof messageId === 'string' ? messageId.trim() : '';
  if (!id) throw new WaPayloadError('message id', 'no message id to mark as read');
  const out = { messaging_product: 'whatsapp', status: 'read', message_id: id };
  if (opts && opts.typing) out.typing_indicator = { type: 'text' };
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
  WaPayloadError, USER_ID,
  recipientOf,
  text, image, document, buttons, list, linkButton, contactRequest, template, markRead,
  describe,
};
