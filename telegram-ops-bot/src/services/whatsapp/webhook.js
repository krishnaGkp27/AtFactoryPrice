'use strict';

/**
 * WA-1 — reading what Meta sends the bot. Pure: no network, no database.
 *
 *   verifyHandshake(query, verifyToken)        the GET Meta makes once, when
 *                                              the address is typed into its
 *                                              dashboard
 *   verifySignature(rawBody, header, secret)   proof that a POST came from
 *                                              Meta: HMAC-SHA256 of the RAW
 *                                              bytes, keyed with the app secret
 *   parse(body)                                one POST (up to 3 MB, up to
 *                                              1,000 updates) → a flat list
 *                                              of events
 *
 * Both checks FAIL CLOSED: with no verify token or no app secret configured
 * (an empty value, or one that is only white space) nothing is accepted, so a
 * half-finished set-up cannot be talked to by a stranger.
 *
 * `parse` never throws on a body it does not understand, whatever sits where
 * text or a number was expected, and one unreadable update never costs the
 * others in the same POST. Meta retries a request that is not answered 200
 * for up to seven days, so an odd body must be answered and skipped, not
 * bounced for a week.
 *
 * Meta's own advice, followed here: identify a person by `user_id` (its
 * business-scoped id), not by the phone number, which is left out for a
 * person who took a WhatsApp username. Wherever an event says `phone` it is
 * Meta's own digits, country code included: hand it to the message builders
 * as `waId`, never as a number somebody typed. Shapes as read on Meta's pages on
 * 29-Nov-2026 (webhooks/reference/messages/*, business-scoped-user-ids).
 */

const crypto = require('crypto');

/** Text, or '' for anything that is not plainly text or a number. A yes/no is never the word "true". */
function str(v) {
  if (typeof v === 'string') return v;
  if (typeof v === 'number') return Number.isFinite(v) ? String(v) : '';
  return '';
}
/** A number, or NaN for anything that is not plainly one. */
function num(v) {
  if (typeof v === 'number') return v;
  if (typeof v === 'string' && v.trim() !== '') return Number(v);
  return NaN;
}
/** One of Meta's ids: text, as Meta sends it. A number or a yes/no in its place is no id. */
const idText = (v) => (typeof v === 'string' ? v : '');
const arr = (v) => (Array.isArray(v) ? v : []);
const obj = (v) => (v && typeof v === 'object' && !Array.isArray(v) ? v : {});
/**
 * The digits of a phone number as Meta writes one (`16505551234`, also shown
 * as `+16505551234`; spaces, hyphens and brackets allowed for). Text that is
 * not a number at all (a group's id, one of Meta's user ids) has no digits
 * to give: taking the digits out of it would invent a number.
 */
function digits(v) {
  const s = str(v).trim();
  return /^\+?[0-9][0-9 ()-]*$/.test(s) ? s.replace(/[^0-9]/g, '') : '';
}

/**
 * No more events than this are read from one POST. Meta: a batch holds "a
 * maximum of 1000 updates". The ceiling keeps one odd body from holding the
 * whole process (the Telegram bot runs in it too).
 */
const MAX_EVENTS = 2000;

/** No more than this many errors are read from one message, report or update. Meta sends one. */
const MAX_ERRORS = 20;

/**
 * Equal or not, every byte compared, in a time that does not depend on where
 * two values of one length differ. (That two values differ in LENGTH is not
 * hidden: a signature has one length, and the verify token guards nothing
 * once the address is saved.)
 */
function safeEqual(a, b) {
  const x = Buffer.from(str(a), 'utf8');
  const y = Buffer.from(str(b), 'utf8');
  if (x.length !== y.length) {
    crypto.timingSafeEqual(x, x);
    return false;
  }
  return crypto.timingSafeEqual(x, y);
}

/**
 * A secret as typed into Railway: white space and characters that do not
 * show, at either end, do not count (a pasted value often ends in one). A
 * value with nothing else in it is no secret at all.
 */
const EDGES = /^[\s\p{Default_Ignorable_Code_Point}]+|[\s\p{Default_Ignorable_Code_Point}]+$/gu;
const secretOf = (v) => (typeof v === 'string' ? v.replace(EDGES, '') : '');

/**
 * Meta's address check: `GET ?hub.mode=subscribe&hub.challenge=…
 * &hub.verify_token=…`. Answer 200 with the challenge when the token is the
 * one typed into Railway; anything else is refused.
 *
 * @param {object} query        the request's query (`'hub.mode'` keys, or a
 *                              nested `hub` object, whichever the server made)
 * @param {string} verifyToken  `WHATSAPP_META_VERIFY_TOKEN`
 * @returns {{ok:true, challenge:string}|{ok:false, reason:string}}
 *   The challenge is whatever the caller sent: answer it as plain text,
 *   never as a web page.
 */
function verifyHandshake(query, verifyToken) {
  const q = obj(query);
  const hub = obj(q.hub);
  // A key sent twice arrives as a list: only a plain string is ever accepted.
  const one = (v) => (typeof v === 'string' ? v : '');
  const mode = one(q['hub.mode'] ?? hub.mode);
  const token = secretOf(one(q['hub.verify_token'] ?? hub.verify_token));
  const challenge = one(q['hub.challenge'] ?? hub.challenge);
  const expected = secretOf(verifyToken);
  if (!expected) return { ok: false, reason: 'not_configured' };
  if (mode !== 'subscribe') return { ok: false, reason: 'wrong_mode' };
  if (!token || !safeEqual(token, expected)) return { ok: false, reason: 'wrong_token' };
  if (!challenge) return { ok: false, reason: 'no_challenge' };
  return { ok: true, challenge };
}

/** The value Meta puts in `X-Hub-Signature-256` for these bytes. */
function sign(rawBody, appSecret) {
  const bytes = Buffer.isBuffer(rawBody) ? rawBody : Buffer.from(str(rawBody), 'utf8');
  return `sha256=${crypto.createHmac('sha256', str(appSecret)).update(bytes).digest('hex')}`;
}

/**
 * Did Meta send these exact bytes? The body must be the RAW request body:
 * a body that was parsed and written out again is a different string and
 * will not match.
 *
 * @param {Buffer|string} rawBody
 * @param {string} header    the `X-Hub-Signature-256` header
 * @param {string} appSecret `WHATSAPP_META_APP_SECRET`
 * @returns {boolean}
 */
function verifySignature(rawBody, header, appSecret) {
  const secret = secretOf(appSecret);
  if (!secret) return false;
  if (!Buffer.isBuffer(rawBody) && typeof rawBody !== 'string') return false;
  if (typeof header !== 'string') return false;
  const given = header.trim();
  if (!/^sha256=[0-9a-f]{64}$/i.test(given)) return false;
  return safeEqual(given.toLowerCase(), sign(rawBody, secret));
}

// ─── parse ──────────────────────────────────────────────────────────────────

// 1 January 2001 and 1 January 2100, in seconds since 1970.
const EARLIEST = 978307200;
const LATEST = 4102444800;

/**
 * Seconds since 1970 (as Meta sends them) → milliseconds, or null for a
 * value that is no plausible time: whoever stores an event writes this as a
 * date, and a date that cannot be written must not sink the update.
 */
function atOf(v) {
  const n = num(v);
  return Number.isFinite(n) && n >= EARLIEST && n < LATEST ? Math.round(n * 1000) : null;
}

function errorsOf(v) {
  return arr(v).slice(0, MAX_ERRORS).map((e) => {
    const o = obj(e);
    const code = num(o.code);
    return {
      code: Number.isFinite(code) ? code : null,
      title: str(o.title) || str(o.message),
      details: str(obj(o.error_data).details),
    };
  });
}

/**
 * Is this message of a kind Meta bills? Read from `pricing.type` (`regular`
 * = billable; `free_customer_service`, `free_entry_point`, … = free).
 * `billable` is being retired by Meta and is only the fallback. null = this
 * report carried no price.
 *
 * It is NOT "was charged". Meta charges a message only when it is DELIVERED,
 * and puts the price block on the `sent` report or on the delivered / read
 * one ("the object can only appear in one or the other"). So a count of
 * charged messages is kept per message id: billable on any of its reports,
 * and delivered or read.
 */
function billableOf(pricing) {
  const p = obj(pricing);
  const type = str(p.type).toLowerCase();
  if (type === 'regular') return true;
  if (type.startsWith('free_')) return false;
  if (typeof p.billable === 'boolean') return p.billable;
  return null;
}

const MEDIA_TYPES = ['image', 'video', 'audio', 'document', 'sticker'];

/** The people Meta lists beside the messages of one update, looked up once. */
function indexContacts(contacts) {
  const list = [];
  const byUser = new Map();
  const byPhone = new Map();
  // Meta lists one contact per message of the update; nothing past the event ceiling is of use.
  for (const raw of arr(contacts).slice(0, MAX_EVENTS)) {
    const c = obj(raw);
    list.push(c);
    const userId = idText(c.user_id);
    const phone = digits(c.wa_id);
    if (userId && !byUser.has(userId)) byUser.set(userId, c);
    if (phone && !byPhone.has(phone)) byPhone.set(phone, c);
  }
  return { list, byUser, byPhone };
}

/**
 * Who wrote this message. The message's own ids always win. A contact from
 * the same update adds the name, and the id the message itself did not
 * carry, ONLY when it is the same person: matched on Meta's id, or on the
 * phone number with no other id standing against it. A contact is never
 * lent to a message that names somebody else.
 *
 * `lone`: a message that names nobody may take the update's only contact,
 * but only when it is the update's only message and not one of Meta's own
 * notices (those come without a contact, about a person named inside them).
 */
function personOf(message, index, lone) {
  const m = obj(message);
  const phone = digits(m.from);
  const userId = idText(m.from_user_id);
  let c = null;
  if (userId && index.byUser.has(userId)) {
    c = index.byUser.get(userId);
  } else if (phone && index.byPhone.has(phone)) {
    const candidate = index.byPhone.get(phone);
    const theirs = idText(candidate.user_id);
    if (!userId || !theirs || theirs === userId) c = candidate;
  } else if (lone && !userId && !phone && index.list.length === 1) {
    c = index.list[0];
  }
  const contact = obj(c);
  const profile = obj(contact.profile);
  return {
    phone: phone || digits(contact.wa_id),
    userId: userId || idText(contact.user_id),
    name: str(profile.name),
    username: str(profile.username),
  };
}

/**
 * One part of a key, as it stands when it is short and plain. A part that is
 * long, or holds the separator, goes in as a short hash of itself, so a key
 * is never long and two different pairs never join into the same text.
 */
function keyPart(text) {
  if (text.length <= 200 && !text.includes(':')) return text;
  return `h${crypto.createHash('sha256').update(text).digest('hex').slice(0, 40)}`;
}

/** A once-only key from one of Meta's ids; '' when the update had no usable id. */
function keyOf(prefix, id, suffix) {
  if (!id) return '';
  return suffix ? `${prefix}:${keyPart(id)}:${keyPart(suffix)}` : `${prefix}:${keyPart(id)}`;
}

function messageEvent(base, m, index, lone) {
  const type = str(m.type) || 'unknown';
  const ev = {
    kind: 'message',
    id: idText(m.id),
    at: atOf(m.timestamp),
    ...base,
    from: personOf(m, index, lone && type !== 'system'),
    type,
    text: '',
    reply: null,
    media: null,
    contactRequest: null,
    sharedContacts: 0,
    system: null,
    contextId: idText(obj(m.context).id),
    errors: errorsOf(m.errors),
  };
  if (type === 'text') {
    ev.text = str(obj(m.text).body);
  } else if (type === 'interactive') {
    const i = obj(m.interactive);
    const sub = str(i.type);
    if (sub === 'button_reply') {
      const r = obj(i.button_reply);
      ev.reply = { via: 'button', id: idText(r.id), title: str(r.title) };
    } else if (sub === 'list_reply') {
      const r = obj(i.list_reply);
      ev.reply = { via: 'list', id: idText(r.id), title: str(r.title) };
    } else {
      ev.type = `interactive:${sub || 'unknown'}`;
    }
  } else if (type === 'button') {
    // A quick-reply button on a TEMPLATE message answers in this shape.
    const b = obj(m.button);
    ev.reply = { via: 'template_button', id: idText(b.payload), title: str(b.text) };
  } else if (MEDIA_TYPES.includes(type)) {
    // Named, never read: a caption is carried under `media`, not as the
    // person's typed words.
    const x = obj(m[type]);
    ev.media = {
      kind: type === 'audio' && x.voice === true ? 'voice' : type,
      id: idText(x.id),
      mime: str(x.mime_type),
      caption: str(x.caption),
      filename: str(x.filename),
    };
  } else if (type === 'contacts') {
    const cards = arr(m.contacts);
    ev.sharedContacts = cards.length;
    // Only Meta's own "share your contact" button counts, and only as the
    // one card of its message. A card shared by hand can be anybody's number
    // and is never taken as the person's own.
    const only = cards.length === 1 ? obj(cards[0]) : null;
    const own = only && str(only.origin) === 'contact_request' ? only : null;
    if (own) {
      // Two different things: Meta's own digits for the number (`wa_id`,
      // country code included) and the number as the card shows it.
      const ph = obj(arr(own.phones)[0]);
      const waId = digits(ph.wa_id);
      const written = str(ph.phone).trim();
      if (waId || written) ev.contactRequest = { phone: waId, written };
    }
  } else if (type === 'system') {
    // Meta sends no contact with these: `from` is the OLD number (absent
    // when no number can be shared) and the new identity is under `system`.
    const s = obj(m.system);
    ev.system = {
      type: str(s.type),
      phone: digits(s.wa_id),
      userId: idText(s.user_id),
      previousUserId: idText(s.previous_user_id),
    };
  } else if (type === 'unsupported') {
    ev.type = `unsupported:${str(obj(m.unsupported).type) || 'unknown'}`;
  }
  ev.dedupeKey = keyOf('m', ev.id);
  return ev;
}

function statusEvent(base, s) {
  const p = obj(s.pricing);
  const pricing = s.pricing && typeof s.pricing === 'object' && !Array.isArray(s.pricing) ? {
    type: str(p.type),
    category: str(p.category),
    subtype: str(p.subtype),
    model: str(p.pricing_model),
  } : null;
  const id = idText(s.id);
  const status = str(s.status).toLowerCase();
  return {
    kind: 'status',
    id,
    status,
    at: atOf(s.timestamp),
    ...base,
    // For a group Meta puts the group's id where a person's number stands.
    to: { phone: str(s.recipient_type) === 'group' ? '' : digits(s.recipient_id), userId: idText(s.recipient_user_id) },
    group: str(s.recipient_type) === 'group',
    pricing,
    billable: billableOf(s.pricing),
    errors: errorsOf(s.errors),
    opaque: idText(s.biz_opaque_callback_data),
    dedupeKey: status ? keyOf('s', id, status) : '',
  };
}

/** A short hash of a value, or '' when it cannot be written out. */
function hashOf(value) {
  let json;
  try { json = JSON.stringify(value); } catch (_) { return ''; }
  if (typeof json !== 'string') return '';
  return crypto.createHash('sha256').update(json).digest('hex').slice(0, 24);
}

/**
 * The plain facts of an account-level event, for the admins' one line:
 * every top-level value that is a string, a number or a yes/no.
 */
function scalarsOf(value) {
  const out = {};
  for (const [k, v] of Object.entries(obj(value))) {
    if (typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean') out[k] = v;
  }
  return out;
}

/**
 * One POST from Meta → a flat list of events, in the order Meta gave them.
 *
 * Event kinds:
 *   message     a person wrote, tapped, sent a picture, shared a contact …
 *               `{ id, at, from:{phone,userId,name,username}, type, text,
 *                  reply:{via,id,title}|null, media,
 *                  contactRequest:{phone,written}|null, system,
 *                  contextId, errors }`
 *   status      a delivery report for a message the bot sent
 *               `{ id, status: sent|delivered|read|failed|played, at,
 *                  to:{phone,userId}, pricing, billable, errors, opaque }`
 *   preference  a person stopped or resumed MARKETING messages in WhatsApp
 *   account     anything else Meta reports about the account, a template or
 *               the number: `{ field, value, facts }`
 *
 * Every event carries `phoneNumberId`, `wabaId` and a `dedupeKey`: Meta may
 * deliver the same update twice. The key is empty when the update had no id
 * to tell it from another, and for an error Meta reports about the account
 * as a whole, which may rightly occur again.
 *
 * @param {object|Buffer|string} input the parsed body, or its raw bytes
 * @returns {{ok:boolean, reason?:string, foreign?:boolean, truncated?:boolean,
 *   skipped?:number, events:object[]}}
 */
function parse(input) {
  let body = input;
  if (Buffer.isBuffer(input) || typeof input === 'string') {
    try { body = JSON.parse(input.toString('utf8')); } catch (_) {
      return { ok: false, reason: 'not_json', events: [] };
    }
  }
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return { ok: false, reason: 'not_an_object', events: [] };
  }
  if (body.object !== 'whatsapp_business_account') {
    return { ok: true, foreign: true, events: [] };
  }
  const events = [];
  let skipped = 0;
  let truncated = false;
  /** Read one update; an update that cannot be read is skipped alone. */
  const take = (make) => {
    if (events.length >= MAX_EVENTS) { truncated = true; return; }
    try { events.push(make()); } catch (_) { skipped += 1; }
  };

  for (const entryRaw of arr(body.entry)) {
    if (truncated) break;
    const entry = obj(entryRaw);
    const wabaId = str(entry.id);
    for (const changeRaw of arr(entry.changes)) {
      if (truncated) break;
      const change = obj(changeRaw);
      const field = str(change.field);
      const value = obj(change.value);
      const meta = obj(value.metadata);
      const base = { phoneNumberId: str(meta.phone_number_id), wabaId };
      if (field === 'messages') {
        const index = indexContacts(value.contacts);
        const lone = arr(value.messages).length === 1;
        for (const m of arr(value.messages)) {
          if (truncated) break;
          take(() => messageEvent(base, obj(m), index, lone));
        }
        for (const s of arr(value.statuses)) {
          if (truncated) break;
          take(() => statusEvent(base, obj(s)));
        }
        // Meta: "System-, app-, and account-level errors appear as a value
        // object property". Reported whatever else the update carries.
        if (arr(value.errors).length) {
          take(() => ({
            kind: 'account', field: 'messages.errors', ...base,
            value: { errors: errorsOf(value.errors) }, facts: {},
            dedupeKey: '',
          }));
        }
      } else if (field === 'user_preferences') {
        for (const pRaw of arr(value.user_preferences)) {
          if (truncated) break;
          take(() => {
            const p = obj(pRaw);
            const hash = hashOf(p);
            return {
              kind: 'preference', ...base,
              who: { phone: digits(p.wa_id), userId: idText(p.user_id) },
              category: str(p.category),
              value: str(p.value).toLowerCase(),
              at: atOf(p.timestamp),
              dedupeKey: hash ? `p:${hash}` : '',
            };
          });
        }
      } else if (field) {
        take(() => {
          const hash = hashOf({ t: entry.time, value });
          return {
            kind: 'account', field, ...base, value, facts: scalarsOf(value),
            dedupeKey: hash ? `a:${field.slice(0, 64)}:${hash}` : '',
          };
        });
      }
    }
  }
  const out = { ok: true, events };
  if (truncated) out.truncated = true;
  if (skipped) out.skipped = skipped;
  return out;
}

module.exports = {
  verifyHandshake, verifySignature, sign, parse,
  billableOf, scalarsOf, MAX_EVENTS, MAX_ERRORS,
};
