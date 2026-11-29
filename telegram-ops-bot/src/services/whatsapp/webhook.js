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
 * nothing is accepted, so a half-finished set-up cannot be talked to by a
 * stranger.
 *
 * `parse` never throws on a body it does not understand. Meta retries a
 * request that is not answered 200 for up to seven days, so an odd body must
 * be answered and skipped, not bounced for a week.
 *
 * Meta's own advice, followed here: identify a person by `user_id` (its
 * business-scoped id), not by the phone number, which is left out for a
 * person who took a WhatsApp username. Shapes as read on Meta's pages on
 * 29-Nov-2026 (webhooks/reference/messages/*, business-scoped-user-ids).
 */

const crypto = require('crypto');

const str = (v) => (v == null ? '' : String(v));
const arr = (v) => (Array.isArray(v) ? v : []);
const obj = (v) => (v && typeof v === 'object' && !Array.isArray(v) ? v : {});
const digits = (v) => str(v).replace(/\D/g, '');

/** Equal or not, in the same time whatever the two values are. */
function safeEqual(a, b) {
  const key = crypto.randomBytes(32);
  const x = crypto.createHmac('sha256', key).update(str(a)).digest();
  const y = crypto.createHmac('sha256', key).update(str(b)).digest();
  return crypto.timingSafeEqual(x, y);
}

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
  const token = one(q['hub.verify_token'] ?? hub.verify_token);
  const challenge = one(q['hub.challenge'] ?? hub.challenge);
  const expected = typeof verifyToken === 'string' ? verifyToken : '';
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
  const secret = typeof appSecret === 'string' ? appSecret : '';
  if (!secret) return false;
  if (!Buffer.isBuffer(rawBody) && typeof rawBody !== 'string') return false;
  if (typeof header !== 'string') return false;
  const given = header.trim();
  if (!/^sha256=[0-9a-f]{64}$/i.test(given)) return false;
  return safeEqual(given.toLowerCase(), sign(rawBody, secret));
}

// ─── parse ──────────────────────────────────────────────────────────────────

/** Seconds since 1970 (as Meta sends them) → milliseconds, or null. */
function atOf(v) {
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? Math.round(n * 1000) : null;
}

function errorsOf(v) {
  return arr(v).map((e) => {
    const o = obj(e);
    return {
      code: Number.isFinite(Number(o.code)) ? Number(o.code) : null,
      title: str(o.title || o.message),
      details: str(obj(o.error_data).details),
    };
  });
}

/**
 * Was this delivery charged? Meta: read `pricing.type` (`regular` = billed;
 * `free_customer_service`, `free_entry_point`, … = not). `billable` is being
 * retired and is only the fallback. null = Meta did not say.
 */
function chargedOf(pricing) {
  const p = obj(pricing);
  const type = str(p.type).toLowerCase();
  if (type === 'regular') return true;
  if (type.startsWith('free_')) return false;
  if (typeof p.billable === 'boolean') return p.billable;
  return null;
}

const MEDIA_TYPES = ['image', 'video', 'audio', 'document', 'sticker'];

function personOf(message, contacts) {
  const m = obj(message);
  const phone = digits(m.from);
  const userId = str(m.from_user_id);
  const list = arr(contacts).map(obj);
  const match = list.find((c) => (userId && str(c.user_id) === userId) || (phone && digits(c.wa_id) === phone))
    || (list.length === 1 ? list[0] : null);
  const c = obj(match);
  const profile = obj(c.profile);
  return {
    phone: phone || digits(c.wa_id),
    userId: userId || str(c.user_id),
    name: str(profile.name),
    username: str(profile.username),
  };
}

function messageEvent(base, m, contacts) {
  const type = str(m.type) || 'unknown';
  const ev = {
    kind: 'message',
    id: str(m.id),
    at: atOf(m.timestamp),
    ...base,
    from: personOf(m, contacts),
    type,
    text: '',
    reply: null,
    media: null,
    contactRequest: null,
    sharedContacts: 0,
    system: null,
    contextId: str(obj(m.context).id),
    errors: errorsOf(m.errors),
  };
  if (type === 'text') {
    ev.text = str(obj(m.text).body);
  } else if (type === 'interactive') {
    const i = obj(m.interactive);
    if (i.type === 'button_reply') {
      const r = obj(i.button_reply);
      ev.reply = { via: 'button', id: str(r.id), title: str(r.title) };
    } else if (i.type === 'list_reply') {
      const r = obj(i.list_reply);
      ev.reply = { via: 'list', id: str(r.id), title: str(r.title) };
    } else {
      ev.type = `interactive:${str(i.type) || 'unknown'}`;
    }
  } else if (type === 'button') {
    // A quick-reply button on a TEMPLATE message answers in this shape.
    const b = obj(m.button);
    ev.reply = { via: 'template_button', id: str(b.payload), title: str(b.text) };
  } else if (MEDIA_TYPES.includes(type)) {
    const x = obj(m[type]);
    ev.media = {
      kind: type === 'audio' && x.voice === true ? 'voice' : type,
      id: str(x.id),
      mime: str(x.mime_type),
      caption: str(x.caption),
      filename: str(x.filename),
    };
  } else if (type === 'contacts') {
    const cards = arr(m.contacts).map(obj);
    ev.sharedContacts = cards.length;
    // Only Meta's own "share your contact" button counts. A card shared by
    // hand can be anybody's number and is never taken as the person's own.
    const own = cards.length === 1 && str(cards[0].origin) === 'contact_request' ? cards[0] : null;
    if (own) {
      const ph = obj(arr(own.phones)[0]);
      const number = digits(ph.wa_id) || digits(ph.phone);
      if (number) ev.contactRequest = { phone: number };
    }
  } else if (type === 'system') {
    const s = obj(m.system);
    ev.system = {
      type: str(s.type),
      phone: digits(s.wa_id),
      userId: str(s.user_id),
      previousUserId: str(s.previous_user_id),
    };
  } else if (type === 'unsupported') {
    ev.type = `unsupported:${str(obj(m.unsupported).type) || 'unknown'}`;
  }
  ev.dedupeKey = ev.id ? `m:${ev.id}` : '';
  return ev;
}

function statusEvent(base, s) {
  const pricing = s.pricing && typeof s.pricing === 'object' ? {
    type: str(s.pricing.type),
    category: str(s.pricing.category),
    subtype: str(s.pricing.subtype),
    model: str(s.pricing.pricing_model),
  } : null;
  const id = str(s.id);
  const status = str(s.status).toLowerCase();
  return {
    kind: 'status',
    id,
    status,
    at: atOf(s.timestamp),
    ...base,
    to: { phone: digits(s.recipient_id), userId: str(s.recipient_user_id) },
    group: str(s.recipient_type) === 'group',
    pricing,
    charged: chargedOf(s.pricing),
    errors: errorsOf(s.errors),
    opaque: str(s.biz_opaque_callback_data),
    dedupeKey: id && status ? `s:${id}:${status}` : '',
  };
}

function hashOf(value) {
  let json;
  try { json = JSON.stringify(value); } catch (_) { json = ''; }
  return crypto.createHash('sha256').update(str(json)).digest('hex').slice(0, 24);
}

/**
 * The plain facts of an account-level event, for the admins' one line:
 * every top-level value that is a string, a number or a yes/no.
 */
function scalarsOf(value) {
  const out = {};
  for (const [k, v] of Object.entries(obj(value))) {
    if (k === '__proto__') continue;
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
 *                  reply:{via,id,title}|null, media, contactRequest, system,
 *                  contextId, errors }`
 *   status      a delivery report for a message the bot sent
 *               `{ id, status: sent|delivered|read|failed|played, at,
 *                  to:{phone,userId}, pricing, charged, errors, opaque }`
 *   preference  a person stopped or resumed MARKETING messages in WhatsApp
 *   account     anything else Meta reports about the account, a template or
 *               the number: `{ field, value, facts }`
 *
 * Every event carries `phoneNumberId`, `wabaId` and a `dedupeKey` (Meta may
 * deliver the same update twice; empty when the update had no id).
 *
 * @param {object|Buffer|string} input the parsed body, or its raw bytes
 * @returns {{ok:boolean, reason?:string, foreign?:boolean, events:object[]}}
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
  for (const entryRaw of arr(body.entry)) {
    const entry = obj(entryRaw);
    const wabaId = str(entry.id);
    for (const changeRaw of arr(entry.changes)) {
      const change = obj(changeRaw);
      const field = str(change.field);
      const value = obj(change.value);
      const meta = obj(value.metadata);
      const base = { phoneNumberId: str(meta.phone_number_id), wabaId };
      if (field === 'messages') {
        for (const m of arr(value.messages)) events.push(messageEvent(base, obj(m), value.contacts));
        for (const s of arr(value.statuses)) events.push(statusEvent(base, obj(s)));
        if (arr(value.errors).length && !arr(value.messages).length && !arr(value.statuses).length) {
          events.push({
            kind: 'account', field: 'messages.errors', ...base,
            value: { errors: errorsOf(value.errors) }, facts: {},
            dedupeKey: `a:messages.errors:${hashOf(value.errors)}`,
          });
        }
      } else if (field === 'user_preferences') {
        for (const pRaw of arr(value.user_preferences)) {
          const p = obj(pRaw);
          events.push({
            kind: 'preference', ...base,
            who: { phone: digits(p.wa_id), userId: str(p.user_id) },
            category: str(p.category),
            value: str(p.value).toLowerCase(),
            at: atOf(p.timestamp),
            dedupeKey: `p:${hashOf(p)}`,
          });
        }
      } else if (field) {
        events.push({
          kind: 'account', field, ...base, value, facts: scalarsOf(value),
          dedupeKey: `a:${field}:${hashOf({ t: entry.time, value })}`,
        });
      }
    }
  }
  return { ok: true, events };
}

module.exports = {
  verifyHandshake, verifySignature, sign, parse,
  chargedOf, scalarsOf,
};
