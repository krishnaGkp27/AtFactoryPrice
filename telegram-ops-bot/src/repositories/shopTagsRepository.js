'use strict';

/**
 * TAG-1 — the shop tags: tables `shop_tags`, `shop_tag_events` and the view
 * `shop_places` (Postgres, migration 009_shop_tags). This is the ONLY file of
 * the bot that names them.
 *
 * A tag is a customer's shop at a position on the map. Its status moves along
 * one line: open → saved → waiting → approved or rejected; approved → removed.
 *
 * Three rules this file holds, each for a reason:
 *
 *   1. A POSITION NEVER LEAVES THIS FILE, except through `positionOf(id)`.
 *      No other function selects latitude or longitude; distances are worked
 *      out inside the store. PostgreSQL prints the whole refused row in an
 *      error's `detail`, and the bot's handlers log the error object — so
 *      every database error is caught HERE and a new `ShopTagError` is thrown
 *      that carries the error code and the constraint's name and nothing
 *      else of the original.
 *   2. A refused write is never reported as saved, nor a saved one as
 *      refused. Every call runs in one transaction under the SERVER's time
 *      limit; a move and its trail row are one statement; "no row moved" is
 *      an answer (false), never an error; and when nobody can know whether a
 *      write landed the error says so (`unknown`) — the caller then reads
 *      the row.
 *   3. Two stores, one API, chosen per call: Postgres when the pool is on;
 *      an in-memory twin ONLY when a test switched it on. With neither,
 *      `available()` is false and every other function throws `unavailable`:
 *      a bot with no database never keeps positions in memory.
 *
 * Conventions: a tag id is a JS integer; a Telegram id goes in as a string
 * or a number and comes out as a string of digits; a time comes out as an
 * ISO string (UTC) or null; JSON columns come out as plain copies.
 *
 * The tag view (what `get`, `mine`, `waiting`, `owed` … return):
 *   { id, status, rev, by, at, awaitingPosition, accuracy, customerId,
 *     customerName, shopName, shopKind, placeName, hint, options, categories,
 *     sentAt, namedBy, namedAt, decidedBy, decidedAt, rejectReason, ownAdmin,
 *     ui, adminCards, adminsToldAt, taggerToldAt, remindedAt, removedBy,
 *     removedAt, removeReason }
 *
 * Spec: specs/TAG-1_SHOP_TAG.md (sections 7 and 11).
 */

const pool = require('../db/postgresPool');

/* ── constants ─────────────────────────────────────────────────────── */

const STATUSES = ['open', 'saved', 'waiting', 'approved', 'rejected', 'removed'];
/** The statuses a person's list may ask for (an `open` row is not a tag yet). */
const LISTABLE = ['saved', 'waiting', 'approved', 'rejected', 'removed'];
const EVENTS = ['saved', 'position', 'sent', 'named', 'approved', 'rejected', 'removed', 'deleted', 'swept', 'merged'];
/** Keys a trail row (and a tag's `ui`) may never carry: a position by any name. */
const POSITION_KEYS = ['lat', 'lng', 'latitude', 'longitude', 'location', 'accuracy_m'];
/** The one line a status moves along (the guard trigger's). */
const LINE = { open: ['saved'], saved: ['waiting', 'approved'], waiting: ['approved', 'rejected'], approved: ['removed'] };
/** The time fields `_internals.age` may move (also the check script's whitelist). */
const TIME_FIELDS = ['tagged_at', 'await_position_at', 'sent_at', 'named_at', 'decided_at',
  'admins_told_at', 'tagger_told_at', 'reminded_at', 'removed_at'];
const CARD_KINDS = ['n', 'b', 'o', 'm'];
const SHOP_KINDS = ['new', 'later'];

const NAME_MAX = 24;
const NAMES_MAX = 24;
const SHOP_NAME_MAX = 80;
const PLACE_NAME_MAX = 60;
const REASON_MAX = 120;
const CUSTOMER_ID_MAX = 200;
const CUSTOMER_NAME_MAX = 200;
const UI_JSON_MAX = 4000;
const PAGE_MAX = 500;
const OWED_MAX = 50;
/** Minutes after "the admins are told" was marked with no message on record: it is owed again. */
const UNTOLD_MIN = 10;
const BIGINT_MAX = '9223372036854775807';

/** The server's limits (ms) and the client-side cap on one whole call. */
const DEFAULT_LIMITS = Object.freeze({ statementMs: 4000, lockMs: 2000, capMs: 9000 });
let _limits = { ...DEFAULT_LIMITS };

/** SQLSTATEs that mean "the migration has not run yet". */
const NOT_READY = ['42P01', '42703', '42883'];
/** SQLSTATEs with which the server ends the SESSION, whatever the severity word says. */
const SESSION_GONE = ['57P01', '57P02', '57P03', '57P04', '57P05', '25P03'];

/* ── the error ─────────────────────────────────────────────────────── */

/**
 * The only error this file throws.
 *
 * kind: `unavailable` (no store) · `not_ready` (the migration has not run) ·
 * `bad_input` (refused by this file's own checks, before any statement;
 * `constraint` then names the argument) · `not_saved` (CERTAIN that nothing
 * was written) · `unknown` (nobody knows whether a write landed: read the
 * row) · `read_failed` (a read could not be answered).
 *
 * Own properties: kind, code (SQLSTATE or ''), constraint (a name or ''),
 * down (the database did not answer). Nothing of a database error is ever
 * copied into it: no message, no detail, no cause.
 */
class ShopTagError extends Error {
  /**
   * @param {string} kind
   * @param {{code?: string, constraint?: string, down?: boolean}} [info]
   */
  constructor(kind, info = {}) {
    const k = String(kind || 'unknown');
    const code = /^[0-9A-Z]{5}$/.test(String(info.code || '')) ? String(info.code) : '';
    const constraint = /^[A-Za-z_][A-Za-z0-9_]{0,62}$/.test(String(info.constraint || '')) ? String(info.constraint) : '';
    super(`shop tags: ${k}${code ? ` ${code}` : ''}${constraint ? ` ${constraint}` : ''}`);
    this.kind = k;
    this.code = code;
    this.constraint = constraint;
    this.down = info.down === true;
  }
}
// On the prototype: the name is not an own property, and the stack's first
// line reads "ShopTagError: shop tags: …".
Object.defineProperty(ShopTagError.prototype, 'name', { value: 'ShopTagError', configurable: true, writable: true });

/** A `bad_input` that names the argument (a fixed word of this file, never a value). */
const bad = (what) => new ShopTagError('bad_input', { constraint: what });

/* ── values in ─────────────────────────────────────────────────────── */

/** The number of characters (an emoji is one). */
const chars = (s) => [...s].length;

/**
 * A Telegram id as the string of digits every function works with:
 * ' 777' and 777 are the person '777'. Anything that is not a whole positive
 * number a BIGINT column holds is refused before any statement.
 * @param {string|number|bigint} x
 * @param {string} [what] the argument's name, for the error
 * @returns {string}
 */
function asId(x, what = 'id') {
  const t = typeof x;
  if (t !== 'string' && t !== 'number' && t !== 'bigint') throw bad(what);
  if (t === 'number' && !Number.isSafeInteger(x)) throw bad(what);
  const s = String(x).trim();
  if (!/^[1-9]\d{0,18}$/.test(s)) throw bad(what);
  if (s.length === BIGINT_MAX.length && s > BIGINT_MAX) throw bad(what);
  return s;
}

/** A tag id: a whole positive number (digits as text are read too). */
function tagId(x, what = 'tag') {
  let n = x;
  if (typeof x === 'string' && /^\d{1,15}$/.test(x.trim())) n = Number(x.trim());
  if (typeof n !== 'number' || !Number.isSafeInteger(n) || n < 1) throw bad(what);
  return n;
}

/** A list of tag ids (may be empty). */
function tagIds(list, what = 'tags') {
  if (!Array.isArray(list) || list.length > 1000) throw bad(what);
  return [...new Set(list.map((x) => tagId(x, what)))];
}

/** A latitude or a longitude: a finite number within ±max. */
function coord(v, max, what) {
  if (typeof v !== 'number' || !Number.isFinite(v) || v < -max || v > max) throw bad(what);
  return v === 0 ? 0 : v;
}

/** The shortest decimal that is the REAL (float4) `f`: what PostgreSQL hands back for it. */
function real(f) {
  for (let p = 1; p <= 9; p += 1) {
    const n = Number(f.toPrecision(p));
    if (Math.fround(n) === f) return n;
  }
  return f;
}

/** An accuracy in metres as the REAL column keeps it: null, or a finite number >= 0. */
function accuracyOf(v) {
  if (v === null || v === undefined) return null;
  if (typeof v !== 'number' || !Number.isFinite(v) || v < 0) throw bad('accuracy');
  const f = Math.fround(v);
  if (!Number.isFinite(f)) throw bad('accuracy');
  return real(f);
}

/** A whole number within [min, max]. */
function wholeIn(v, min, max, what) {
  if (typeof v !== 'number' || !Number.isSafeInteger(v) || v < min || v > max) throw bad(what);
  return v;
}

/** A finite number within [min, max]: a window, a grace, a radius. */
function numberIn(v, min, max, what) {
  if (typeof v !== 'number' || !Number.isFinite(v) || v < min || v > max) throw bad(what);
  return v;
}

/** A Date or an ISO string → an ISO string; anything else is refused. */
function timeOf(v, what) {
  const d = v instanceof Date ? v : (typeof v === 'string' && v.trim() ? new Date(v) : null);
  if (!d || Number.isNaN(d.getTime())) throw bad(what);
  return d.toISOString();
}

/** Required text: trimmed, 1..max characters. */
function textIn(v, max, what) {
  if (typeof v !== 'string' && typeof v !== 'number') throw bad(what);
  const s = String(v).trim();
  if (!s || chars(s) > max) throw bad(what);
  return s;
}

/** A customer's name as shown: trimmed, cut at 200 characters; nothing → null. */
function displayName(v, what) {
  if (v === null || v === undefined) return null;
  if (typeof v !== 'string' && typeof v !== 'number') throw bad(what);
  const s = [...String(v).trim()].slice(0, CUSTOMER_NAME_MAX).join('');
  return s || null;
}

/** A list of category names: 1..24 distinct, non-empty, at most 24 characters each. */
function names(list, what) {
  if (!Array.isArray(list) || list.length < 1 || list.length > NAMES_MAX) throw bad(what);
  const out = [];
  for (const v of list) {
    if (typeof v !== 'string') throw bad(what);
    const s = v.trim();
    if (!s || chars(s) > NAME_MAX || out.includes(s)) throw bad(what);
    out.push(s);
  }
  return out;
}

/**
 * The categories an admin ticked: a list of names (trimmed, each once). Whether
 * it is empty, or names something outside the tag's own list, is decided by the
 * statement's WHERE (a refusal: false), not here.
 */
function picked(list, what) {
  if (!Array.isArray(list) || list.length > NAMES_MAX) throw bad(what);
  const out = [];
  for (const v of list) {
    if (typeof v !== 'string') throw bad(what);
    const s = v.trim();
    if (!out.includes(s)) out.push(s);
  }
  return out;
}

/** The paging of a list. */
function page(o, what) {
  const a = o || {};
  return {
    limit: wholeIn(a.limit === undefined ? 8 : a.limit, 1, PAGE_MAX, `${what}_limit`),
    offset: wholeIn(a.offset === undefined ? 0 : a.offset, 0, Number.MAX_SAFE_INTEGER, `${what}_offset`),
  };
}

const isPlain = (v) => v !== null && typeof v === 'object' && !Array.isArray(v)
  && (Object.getPrototypeOf(v) === Object.prototype || Object.getPrototypeOf(v) === null);

/** Does a JSON value carry one of the position keys, at any depth? */
function hasPositionKey(v) {
  if (Array.isArray(v)) return v.some(hasPositionKey);
  if (v && typeof v === 'object') {
    return Object.keys(v).some((k) => POSITION_KEYS.includes(k) || hasPositionKey(v[k]));
  }
  return false;
}

/** A `ui` patch: a small plain object of message ids; never a position. */
function uiPatch(v) {
  if (!isPlain(v)) throw bad('ui');
  let text;
  try { text = JSON.stringify(v); } catch (_) { text = ''; }
  if (!text || text.length > UI_JSON_MAX) throw bad('ui');
  const clean = JSON.parse(text);
  if (!isPlain(clean) || hasPositionKey(clean)) throw bad('ui');
  return clean;
}

/* ── values out ────────────────────────────────────────────────────── */

const iso = (v) => {
  if (v === null || v === undefined || v === '') return null;
  const d = v instanceof Date ? v : new Date(v);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
};
const idOut = (v) => (v === null || v === undefined ? null : String(v));
const txt = (v) => (v === null || v === undefined ? null : String(v));
const num = (v) => Number(v) || 0;
/** A JSON column: parsed when it arrives as text, always a fresh copy. */
const json = (v, fallback) => {
  let x = v;
  if (typeof x === 'string') { try { x = JSON.parse(x); } catch (_) { x = fallback; } }
  if (x === null || x === undefined) return fallback;
  return JSON.parse(JSON.stringify(x));
};
const list = (v) => { const x = json(v, []); return Array.isArray(x) ? x.map(String) : []; };
const obj = (v) => { const x = json(v, {}); return isPlain(x) ? x : {}; };
/** The message ids kept in a row's `ui`, whole numbers only. */
const messageIds = (v) => (Array.isArray(v) ? v.map(Number).filter((n) => Number.isInteger(n) && n > 0).slice(0, 10) : []);
const cards = (v) => {
  const x = json(v, []);
  return Array.isArray(x) ? x.filter(isPlain).map((c) => ({ a: String(c.a), m: Number(c.m), k: String(c.k) })) : [];
};

/** A row (of either store, position or not) → the tag view. Never a coordinate. */
function viewOf(r) {
  if (!r) return null;
  return {
    id: Number(r.id),
    status: String(r.status),
    rev: num(r.rev),
    by: String(r.tagged_by),
    at: iso(r.tagged_at),
    awaitingPosition: r.await_position_at !== null && r.await_position_at !== undefined,
    accuracy: r.accuracy_m === null || r.accuracy_m === undefined ? null : Number(r.accuracy_m),
    customerId: txt(r.customer_id),
    customerName: txt(r.customer_name),
    shopName: txt(r.shop_name),
    shopKind: txt(r.shop_kind),
    placeName: txt(r.place_name),
    hint: list(r.hint),
    options: list(r.category_options),
    categories: list(r.categories),
    sentAt: iso(r.sent_at),
    namedBy: idOut(r.named_by),
    namedAt: iso(r.named_at),
    decidedBy: idOut(r.decided_by),
    decidedAt: iso(r.decided_at),
    rejectReason: txt(r.reject_reason),
    ownAdmin: r.own_admin === true,
    ui: obj(r.ui),
    adminCards: cards(r.admin_cards),
    adminsToldAt: iso(r.admins_told_at),
    taggerToldAt: iso(r.tagger_told_at),
    remindedAt: iso(r.reminded_at),
    removedBy: idOut(r.removed_by),
    removedAt: iso(r.removed_at),
    removeReason: txt(r.remove_reason),
  };
}

/** A row of the view `shop_places` → a place (no coordinate). */
function placeOf(r, withCustomer) {
  const out = {
    id: Number(r.id),
    placeName: txt(r.place_name),
    categories: list(r.categories),
    by: String(r.tagged_by),
    at: iso(r.tagged_at),
    decidedBy: idOut(r.decided_by),
    decidedAt: iso(r.decided_at),
    ownAdmin: r.own_admin === true,
  };
  if (withCustomer) { out.customerId = txt(r.customer_id); out.customerName = txt(r.customer_name); }
  return out;
}

/** What the sweep and Send all say about a tag that left the saved list. */
const briefOf = (r) => ({
  id: Number(r.id),
  by: String(r.tagged_by),
  customerName: txt(r.customer_name),
  shopName: txt(r.shop_name),
  placeName: txt(r.place_name),
  at: iso(r.tagged_at),
});

/* ── Postgres: one call, one transaction, the server's time limit ──── */

/** Every column of a tag but its position and its message. */
const COLS = ['id', 'status', 'rev', 'tagged_by', 'tagged_at', 'await_position_at', 'accuracy_m',
  'customer_id', 'customer_name', 'shop_name', 'shop_kind', 'place_name', 'hint', 'category_options',
  'categories', 'sent_at', 'named_by', 'named_at', 'decided_by', 'decided_at', 'reject_reason',
  'own_admin', 'ui', 'admin_cards', 'admins_told_at', 'tagger_told_at', 'reminded_at', 'removed_by',
  'removed_at', 'remove_reason'].join(', ');
const PLACE_COLS = 'id, customer_id, customer_name, place_name, categories, tagged_by, tagged_at, decided_by, decided_at, own_admin';
/** A tag that can be sent: it names a customer, or carries a typed shop name. */
const SENDABLE = "((customer_id IS NOT NULL AND customer_id <> '') OR COALESCE(shop_name, '') <> '')";
/**
 * Names are ordered without regard to (English) capitals, then byte by byte:
 * the same on every server, whatever its locale, and the same as the twin.
 */
const BY_NAME = (col) => `lower(${col} COLLATE "C") NULLS LAST, ${col} COLLATE "C" NULLS LAST`;
/** Metres between the positions of two rows (haversine, radius 6,371,000), to the whole metre. */
const METRES = (a, b) => `round((12742000 * asin(LEAST(1, sqrt(
        power(sin(radians(${b}.lat - ${a}.lat) / 2), 2)
        + cos(radians(${a}.lat)) * cos(radians(${b}.lat)) * power(sin(radians(${b}.lng - ${a}.lng) / 2), 2)))))::numeric)::int`;

const BEGIN_WRITE = 'BEGIN';
/** A read sees ONE snapshot (rows and their count agree) and can write nothing. */
const BEGIN_READ = 'BEGIN ISOLATION LEVEL REPEATABLE READ, READ ONLY';
const SET_LIMITS = "SELECT set_config('statement_timeout', $1, true), set_config('lock_timeout', $2, true)";

const CAPPED = Symbol('capped');
const noop = () => {};

/** The SQLSTATE of an answer from the SERVER ('' for anything else: a lost connection, a Node error). */
function sqlstate(e) {
  if (!e || typeof e !== 'object') return '';
  if (e.syscall !== undefined || e.errno !== undefined) return '';
  if (typeof e.severity !== 'string') return '';
  const code = String(e.code || '');
  return /^[0-9A-Z]{5}$/.test(code) ? code : '';
}

/** Did the server end the session with this answer (FATAL / PANIC)? */
function sessionGone(e) {
  const code = sqlstate(e);
  if (!code) return false;
  if (SESSION_GONE.includes(code) || code.startsWith('08')) return true;
  return /^(FATAL|PANIC)$/i.test(String(e.severity || ''));
}

const constraintOf = (e) => (e && typeof e.constraint === 'string' ? e.constraint : '');
const isUniqueMessage = (e) => sqlstate(e) === '23505' && constraintOf(e) === 'shop_tags_one_per_message';

/** The error of a call the client-side cap ended. */
function capError(st) {
  if (st.kind === 'read') return new ShopTagError('read_failed', { down: true });
  return st.sent ? new ShopTagError('unknown', { down: true }) : new ShopTagError('not_saved', { down: true });
}

/** Hand the client back: destroyed (`release(true)`) or to the pool. Once. */
function give(st, destroy) {
  const client = st.client;
  if (!client || st.released) return;
  st.released = true;
  // A destroyed client keeps the listener: whatever its dying connection still
  // emits must not become an uncaught exception. A healthy one goes back clean.
  if (!destroy) {
    try { if (typeof client.removeListener === 'function') client.removeListener('error', noop); } catch (_) { /* a fake */ }
  }
  try { client.release(destroy ? true : undefined); } catch (_) { /* released already */ }
}

/** ROLLBACK; true when the server acknowledged it. */
async function rollback(st) {
  if (st.capped || st.released) return false;
  try { await st.client.query('ROLLBACK'); return true; } catch (_) { return false; }
}

/**
 * What a failure of the data statements or of COMMIT means. Also rolls back
 * and hands the client back. Reads nothing of the error but its SQLSTATE,
 * its constraint's name and its severity.
 */
async function failed(st, e) {
  if (e instanceof ShopTagError) {
    const ok = await rollback(st);
    give(st, !ok);
    return e;
  }
  const code = sqlstate(e);
  const constraint = constraintOf(e);
  const gone = sessionGone(e);
  const read = st.kind === 'read';

  if (code && !gone) {
    // The server refused a statement, or the COMMIT: the transaction is rolled back. Certain.
    const err = NOT_READY.includes(code) ? new ShopTagError('not_ready', { code })
      : new ShopTagError(read ? 'read_failed' : 'not_saved', { code, constraint });
    st.failure = err;
    const ok = await rollback(st);
    give(st, !ok);
    return err;
  }
  if (st.phase === 'commit') {
    // COMMIT was sent and the answer never came (or the session ended on it): nobody knows.
    give(st, true);
    if (read) return new ShopTagError('read_failed', { code, down: true });
    return st.sent ? new ShopTagError('unknown', { code, down: true }) : new ShopTagError('not_saved', { code, down: true });
  }
  if (code) {
    // The session ended during a statement, before any COMMIT was sent: nothing can be saved.
    give(st, true);
    return new ShopTagError(read ? 'read_failed' : 'not_saved', { code, down: true });
  }
  // No answer from the server for a statement. When the ROLLBACK is acknowledged the
  // connection is alive and the transaction is gone: certain. Else nobody knows.
  const ok = await rollback(st);
  give(st, !ok);
  if (read) return new ShopTagError('read_failed', { down: !ok });
  if (ok || !st.sent) return new ShopTagError('not_saved', { down: !ok });
  return new ShopTagError('unknown', { down: true });
}

/** connect → BEGIN → the server's limits → `fn` → COMMIT, on one client. */
async function transact(st, fn) {
  const pg = pool.getPool();
  if (!pg || typeof pg.connect !== 'function') throw new ShopTagError('unavailable');
  const read = st.kind === 'read';
  for (let attempt = 1; ; attempt += 1) {
    st.phase = 'connect';
    let client;
    try {
      client = await pg.connect();
    } catch (e) {
      throw new ShopTagError(read ? 'read_failed' : 'not_saved', { code: sqlstate(e), down: true });
    }
    st.client = client;
    st.released = false;
    // A checked-out client has no 'error' listener of the pool's: without one, a
    // connection lost between two statements is an uncaught exception.
    if (typeof client.on === 'function') client.on('error', noop);
    if (st.capped) { give(st, false); throw capError(st); }

    st.phase = 'begin';
    try {
      await client.query(read ? BEGIN_READ : BEGIN_WRITE);
      await client.query(SET_LIMITS, [String(_limits.statementMs), String(_limits.lockMs)]);
    } catch (e) {
      // Nothing of ours was sent. This client is never used again; a connection that
      // went stale in the pool gets ONE more try on another client.
      give(st, true);
      if (attempt === 1 && !st.capped && (!sqlstate(e) || sessionGone(e))) continue;
      throw new ShopTagError(read ? 'read_failed' : 'not_saved', { code: sqlstate(e), down: true });
    }

    st.phase = 'data';
    const q = (text, params) => {
      if (st.capped) return Promise.reject(capError(st));
      st.sent = true;
      return client.query(text, params);
    };
    let out;
    try {
      out = await fn(q);
    } catch (e) {
      throw await failed(st, e);
    }
    // A call the cap has answered never commits afterwards.
    if (st.capped) { give(st, true); throw capError(st); }
    st.phase = 'commit';
    let done;
    try {
      done = await client.query('COMMIT');
    } catch (e) {
      // What a read has read stays read: a read-only COMMIT changes nothing.
      if (read) { give(st, true); return out; }
      throw await failed(st, e);
    }
    st.phase = 'done';
    give(st, false);
    // The server answers ROLLBACK to the COMMIT of a transaction that had failed: nothing was saved.
    if (!read && done && typeof done.command === 'string' && done.command !== 'COMMIT') {
      throw new ShopTagError('not_saved');
    }
    return out;
  }
}

/**
 * Run `fn(q)` on Postgres: one transaction under the server's statement and
 * lock limits, the whole call raced against the client-side cap. Every way
 * out is a value or a `ShopTagError`; the client is always handed back, and
 * destroyed rather than returned whenever its state is not known.
 * @param {'read'|'write'} kind
 * @param {(q: (text: string, params?: Array) => Promise<object>) => Promise<*>} fn
 */
async function run(kind, fn) {
  const st = { kind, phase: 'connect', sent: false, capped: false, client: null, released: true, failure: null };
  let timer = null;
  const cap = new Promise((resolve) => {
    timer = setTimeout(() => { st.capped = true; resolve(CAPPED); }, _limits.capMs);
  });
  const work = transact(st, fn).then((value) => ({ value }));
  work.catch(noop); // when the cap answers first, the late outcome is nobody's
  try {
    const won = await Promise.race([work, cap]);
    if (won !== CAPPED) return won.value;
    // The cap: the client is destroyed at once, mid-transaction or not (a statement
    // that never answers would otherwise hold one of the pool's few clients for ever).
    give(st, true);
    throw st.failure || capError(st);
  } catch (e) {
    throw e instanceof ShopTagError ? e : new ShopTagError(kind === 'read' ? 'read_failed' : 'unknown', { down: true });
  } finally {
    clearTimeout(timer);
  }
}

const rowsOf = (r) => (r && Array.isArray(r.rows) ? r.rows : []);
const moved = (r) => rowsOf(r).length === 1;
const countOf = (r) => num(rowsOf(r)[0] && rowsOf(r)[0].n);

/**
 * What one person waits for is changed by one call at a time. Two that overlap
 * (two bot processes during a deploy) would not see each other's row, and both
 * an `open` row and an armed tag would wait: the position of a new shop would
 * then land on the old tag. So each locks the person's unsent rows first.
 */
const lockUnsent = (q, by) => q(`SELECT id, status, ui FROM shop_tags
                                  WHERE tagged_by = $1::bigint AND status IN ('open', 'saved')
                                  ORDER BY id FOR UPDATE`, [by]);

/** The statements, one function per API call. `q` is the transaction's query. */
const PG = {
  async openWait(q, by) {
    const had = rowsOf(await lockUnsent(q, by)).find((x) => x.status === 'open');
    const s1 = messageIds(obj(had && had.ui).s1);
    await q(`UPDATE shop_tags SET await_position_at = NULL
              WHERE tagged_by = $1::bigint AND status = 'saved' AND await_position_at IS NOT NULL`, [by]);
    // The row that is there is used again, and only then is one made: an INSERT takes a number also
    // when it meets a row, and every look at the tile would leave a gap in the tags' numbers.
    let r = await q(`UPDATE shop_tags SET tagged_at = now(), ui = '{}'::jsonb
                      WHERE tagged_by = $1::bigint AND status = 'open' RETURNING id`, [by]);
    if (!rowsOf(r).length) {
      r = await q(`INSERT INTO shop_tags (status, tagged_by) VALUES ('open', $1::bigint)
                   ON CONFLICT (tagged_by) WHERE status = 'open'
                   DO UPDATE SET tagged_at = now(), ui = '{}'::jsonb
                   RETURNING id`, [by]);
    }
    return { id: Number(rowsOf(r)[0].id), s1 };
  },

  async endWait(q, by, screen) {
    const had = rowsOf(await lockUnsent(q, by)).find((x) => x.status === 'open');
    const s1 = messageIds(obj(had && had.ui).s1);
    if (screen !== null && !s1.includes(screen)) return false;
    await q(`UPDATE shop_tags SET await_position_at = NULL
              WHERE tagged_by = $1::bigint AND status = 'saved' AND await_position_at IS NOT NULL`, [by]);
    await q(`UPDATE shop_tags SET ui = '{"left": true}'::jsonb
              WHERE tagged_by = $1::bigint AND status = 'open'`, [by]);
    return screen === null ? true : s1;
  },

  async armPosition(q, id, by) {
    await lockUnsent(q, by);
    const r = await q(`UPDATE shop_tags SET await_position_at = now()
                        WHERE id = $1::bigint AND tagged_by = $2::bigint AND status = 'saved'
                       RETURNING id`, [id, by]);
    if (!moved(r)) return false;
    // at most one thing waits for a position
    await q(`UPDATE shop_tags SET await_position_at = NULL
              WHERE tagged_by = $2::bigint AND status = 'saved' AND id <> $1::bigint
                AND await_position_at IS NOT NULL`, [id, by]);
    await q("DELETE FROM shop_tags WHERE tagged_by = $1::bigint AND status = 'open'", [by]);
    return true;
  },

  async positionWait(q, by, messageId, openSec, windowSec) {
    const r = await q(`
      SELECT EXISTS (SELECT 1 FROM shop_tags
                      WHERE tagged_by = $1::bigint AND status = 'open' AND NOT (ui ? 'left')
                        AND tagged_at > now() - ($3::double precision * interval '1 second')) AS open,
             (SELECT s.id FROM shop_tags s
               WHERE s.tagged_by = $1::bigint AND s.status = 'saved'
                 AND s.await_position_at > now() - ($4::double precision * interval '1 second')
               ORDER BY s.await_position_at DESC, s.id DESC LIMIT 1) AS armed_id,
             (SELECT t.id FROM shop_tags t
               WHERE t.tagged_by = $1::bigint AND t.tg_message_id = $2::bigint) AS taken_id,
             EXISTS (SELECT 1 FROM shop_tags
                      WHERE tagged_by = $1::bigint
                        AND (tagged_at > now() - interval '12 hours'
                             OR (status = 'saved' AND await_position_at IS NOT NULL)
                             OR (status = 'open' AND NOT (ui ? 'left')))) AS opened_today`,
    [by, messageId, openSec, windowSec]);
    const x = rowsOf(r)[0] || {};
    const idOr = (v) => (v === null || v === undefined ? null : Number(v));
    return { open: x.open === true, armedId: idOr(x.armed_id), takenId: idOr(x.taken_id), openedToday: x.opened_today === true };
  },

  async takePosition(q, a) {
    const seen = async () => {
      const r = await q('SELECT id, status FROM shop_tags WHERE tagged_by = $1::bigint AND tg_message_id = $2::bigint',
        [a.by, a.messageId]);
      const row = rowsOf(r)[0];
      return row ? { outcome: 'duplicate', id: Number(row.id), status: String(row.status) } : null;
    };
    let dup = await seen();
    if (dup) return dup;
    const p = [a.by, a.messageId, a.lat, a.lng, a.accuracy, a.at];
    await q('SAVEPOINT shop_tag_take');
    try {
      // 2. the newest saved tag that waits for a new position takes it
      let r = await q(`
        WITH mv AS (
          UPDATE shop_tags t
             SET lat = $3::double precision, lng = $4::double precision, accuracy_m = $5::real,
                 tg_message_id = $2::bigint, tagged_at = $6::timestamptz,
                 await_position_at = NULL, rev = t.rev + 1
           WHERE t.id = (SELECT s.id FROM shop_tags s
                          WHERE s.tagged_by = $1::bigint AND s.status = 'saved'
                            AND s.await_position_at > now() - ($7::double precision * interval '1 second')
                          ORDER BY s.await_position_at DESC, s.id DESC LIMIT 1)
             AND t.status = 'saved' AND t.await_position_at IS NOT NULL
          RETURNING t.id, t.tagged_by)
        INSERT INTO shop_tag_events (tag_id, event, actor)
        SELECT id, 'position', tagged_by::text FROM mv
        RETURNING tag_id`, [...p, a.windowSec]);
      if (moved(r)) return { outcome: 'replaced', id: Number(rowsOf(r)[0].tag_id) };
      // 3. the person's open row becomes the tag
      r = await q(`
        WITH mv AS (
          UPDATE shop_tags
             SET status = 'saved', lat = $3::double precision, lng = $4::double precision, accuracy_m = $5::real,
                 tg_message_id = $2::bigint, tagged_at = $6::timestamptz
           WHERE tagged_by = $1::bigint AND status = 'open' AND NOT (ui ? 'left')
             AND tagged_at > now() - ($7::double precision * interval '1 second')
          RETURNING id, tagged_by, ui),
        ev AS (
          INSERT INTO shop_tag_events (tag_id, event, actor)
          SELECT id, 'saved', tagged_by::text FROM mv)
        SELECT id, ui FROM mv`, [...p, a.openSec]);
      if (moved(r)) return { outcome: 'saved', id: Number(rowsOf(r)[0].id), ui: obj(rowsOf(r)[0].ui) };
    } catch (e) {
      // The same message, delivered twice at one moment: the unique index refused this one.
      if (!isUniqueMessage(e)) throw e;
      await q('ROLLBACK TO SAVEPOINT shop_tag_take');
      dup = await seen();
      if (dup) return dup;
      throw e;
    }
    // Nothing took it. Another delivery of this very message may have landed meanwhile.
    dup = await seen();
    if (dup) return dup;
    const r = await q(`SELECT EXISTS (SELECT 1 FROM shop_tags
                                       WHERE tagged_by = $1::bigint AND tagged_at > now() - interval '12 hours') AS yes`, [a.by]);
    return { outcome: 'none', openedToday: rowsOf(r)[0].yes === true };
  },

  async get(q, id) {
    const r = await q(`SELECT ${COLS} FROM shop_tags WHERE id = $1::bigint`, [id]);
    return viewOf(rowsOf(r)[0]);
  },

  async positionOf(q, id) {
    const r = await q('SELECT lat, lng, accuracy_m FROM shop_tags WHERE id = $1::bigint', [id]);
    const row = rowsOf(r)[0];
    if (!row || row.lat === null || row.lng === null) return null;
    return { lat: Number(row.lat), lng: Number(row.lng), accuracy: row.accuracy_m === null ? null : Number(row.accuracy_m) };
  },

  async near(q, id, withinM) {
    const r = await q(`
      SELECT d.id, d.status, d.tagged_by, d.tagged_at, d.place_name, d.m
        FROM (SELECT o.id, o.status, o.tagged_by, o.tagged_at, o.place_name, ${METRES('me', 'o')} AS m
                FROM shop_tags me
                JOIN shop_tags o ON o.customer_id = me.customer_id AND o.id <> me.id
               WHERE me.id = $1::bigint
                 AND me.customer_id IS NOT NULL AND me.customer_id <> ''
                 AND me.lat IS NOT NULL AND me.lng IS NOT NULL
                 AND o.status IN ('approved', 'waiting')
                 AND o.lat IS NOT NULL AND o.lng IS NOT NULL) d
       WHERE d.m <= $2::double precision
       ORDER BY d.m, d.id`, [id, withinM]);
    return rowsOf(r).map((x) => ({
      id: Number(x.id), m: Number(x.m), status: String(x.status), by: String(x.tagged_by), at: iso(x.tagged_at), placeName: txt(x.place_name),
    }));
  },

  async mine(q, by, statuses, limit, offset) {
    const r = await q(`SELECT ${COLS} FROM shop_tags
                        WHERE tagged_by = $1::bigint AND status = ANY($2::text[])
                        ORDER BY id DESC LIMIT $3::int OFFSET $4::bigint`, [by, statuses, limit, offset]);
    const n = await q('SELECT count(*) AS n FROM shop_tags WHERE tagged_by = $1::bigint AND status = ANY($2::text[])', [by, statuses]);
    return { rows: rowsOf(r).map(viewOf), total: countOf(n) };
  },

  async counts(q, by) {
    const r = await q(`
      SELECT count(*) FILTER (WHERE status = 'saved') AS saved,
             count(*) FILTER (WHERE status = 'saved' AND ${SENDABLE}) AS sendable,
             count(*) FILTER (WHERE status = 'waiting') AS waiting,
             count(*) FILTER (WHERE status = 'approved') AS approved,
             count(*) FILTER (WHERE status = 'rejected') AS rejected,
             count(*) FILTER (WHERE status = 'removed') AS removed
        FROM shop_tags WHERE tagged_by = $1::bigint`, [by]);
    const x = rowsOf(r)[0] || {};
    return { saved: num(x.saved), sendable: num(x.sendable), waiting: num(x.waiting), approved: num(x.approved), rejected: num(x.rejected), removed: num(x.removed) };
  },

  async waiting(q, limit, offset) {
    const r = await q(`SELECT ${COLS} FROM shop_tags WHERE status = 'waiting'
                        ORDER BY sent_at, id LIMIT $1::int OFFSET $2::bigint`, [limit, offset]);
    const n = await q("SELECT count(*) AS n FROM shop_tags WHERE status = 'waiting'");
    return { rows: rowsOf(r).map(viewOf), total: countOf(n) };
  },

  async waitingCount(q) {
    return countOf(await q("SELECT count(*) AS n FROM shop_tags WHERE status = 'waiting'"));
  },

  async savedCounts(q) {
    const r = await q(`SELECT tagged_by, count(*) AS n FROM shop_tags WHERE status = 'saved'
                        GROUP BY tagged_by ORDER BY n DESC, tagged_by`);
    return rowsOf(r).map((x) => ({ by: String(x.tagged_by), n: num(x.n) }));
  },

  async placeCounts(q) {
    const r = await q('SELECT customer_id, count(*) AS n FROM shop_places GROUP BY customer_id');
    return Object.fromEntries(rowsOf(r).map((x) => [String(x.customer_id), num(x.n)]));
  },

  async placesOf(q, customerId) {
    const r = await q(`SELECT ${PLACE_COLS} FROM shop_places WHERE customer_id = $1::text ORDER BY id`, [customerId]);
    return rowsOf(r).map((x) => placeOf(x, false));
  },

  async placesList(q, f) {
    const where = `($1::text IS NULL OR customer_id = $1::text)
                   AND ($2::text IS NULL OR categories ? $2::text)
                   AND ($3::bigint IS NULL OR tagged_by = $3::bigint)`;
    const p = [f.customerId, f.category, f.by];
    const r = await q(`SELECT ${PLACE_COLS} FROM shop_places WHERE ${where}
                        ORDER BY ${BY_NAME('customer_name')}, id
                        LIMIT $4::int OFFSET $5::bigint`, [...p, f.limit, f.offset]);
    const n = await q(`SELECT count(*) AS n FROM shop_places WHERE ${where}`, p);
    return { rows: rowsOf(r).map((x) => placeOf(x, true)), total: countOf(n) };
  },

  async placeSummary(q) {
    const total = await q('SELECT count(*) AS n FROM shop_places');
    const byCustomer = await q(`
      SELECT customer_id, customer_name, n
        FROM (SELECT customer_id, (array_agg(customer_name ORDER BY id DESC))[1] AS customer_name, count(*) AS n
                FROM shop_places GROUP BY customer_id) s
       ORDER BY n DESC, ${BY_NAME('customer_name')}, customer_id COLLATE "C"`);
    const byCategory = await q(`
      SELECT c.category, count(*) AS n
        FROM shop_places p CROSS JOIN LATERAL jsonb_array_elements_text(p.categories) AS c(category)
       GROUP BY c.category
       ORDER BY n DESC, ${BY_NAME('c.category')}`);
    const byPerson = await q('SELECT tagged_by, count(*) AS n FROM shop_places GROUP BY tagged_by ORDER BY n DESC, tagged_by');
    return {
      total: countOf(total),
      byCustomer: rowsOf(byCustomer).map((x) => ({ customerId: String(x.customer_id), customerName: txt(x.customer_name), n: num(x.n) })),
      byCategory: rowsOf(byCategory).map((x) => ({ category: String(x.category), n: num(x.n) })),
      byPerson: rowsOf(byPerson).map((x) => ({ by: String(x.tagged_by), n: num(x.n) })),
    };
  },

  async owed(q, graceSec) {
    const ago = "now() - ($1::double precision * interval '1 second')";
    // told, and yet no message of it on record: the bot stopped between the mark and the sending
    const waiting = await q(`SELECT ${COLS} FROM shop_tags
                              WHERE status = 'waiting' AND sent_at < ${ago}
                                AND (admins_told_at IS NULL
                                     OR (admins_told_at < now() - interval '${UNTOLD_MIN} minutes'
                                         AND NOT (admin_cards @> '[{"k":"n"}]'::jsonb OR admin_cards @> '[{"k":"b"}]'::jsonb)))
                              ORDER BY sent_at, id LIMIT ${OWED_MAX}`, [graceSec]);
    const own = await q(`SELECT ${COLS} FROM shop_tags
                          WHERE status = 'approved' AND own_admin AND admins_told_at IS NULL AND decided_at < ${ago}
                          ORDER BY decided_at, id LIMIT ${OWED_MAX}`, [graceSec]);
    const decided = await q(`SELECT ${COLS} FROM shop_tags
                              WHERE status IN ('approved', 'rejected', 'removed') AND NOT own_admin
                                AND tagger_told_at IS NULL AND decided_at < ${ago}
                              ORDER BY decided_at, id LIMIT ${OWED_MAX}`, [graceSec]);
    // decided, and messages of it still on record with the admins: they were not closed yet
    const cardsLeft = await q(`SELECT ${COLS} FROM shop_tags
                                WHERE status IN ('approved', 'rejected', 'removed') AND admin_cards <> '[]'::jsonb
                                  AND decided_at < ${ago}
                                ORDER BY decided_at, id LIMIT ${OWED_MAX}`, [graceSec]);
    // a place was removed and the other admins were not told of it
    const removed = await q(`SELECT ${COLS} FROM shop_tags
                              WHERE status = 'removed' AND admins_told_at IS NULL AND removed_at < ${ago}
                              ORDER BY removed_at, id LIMIT ${OWED_MAX}`, [graceSec]);
    return {
      waiting: rowsOf(waiting).map(viewOf), own: rowsOf(own).map(viewOf),
      decided: rowsOf(decided).map(viewOf), cardsLeft: rowsOf(cardsLeft).map(viewOf),
      removed: rowsOf(removed).map(viewOf),
    };
  },

  async unsentByPerson(q) {
    const r = await q(`SELECT tagged_by, count(*) AS n,
                              (array_agg(id ORDER BY tagged_at, id))[1] AS oldest_id,
                              min(tagged_at) AS oldest_at
                         FROM shop_tags WHERE status = 'saved'
                        GROUP BY tagged_by ORDER BY oldest_at, tagged_by`);
    return rowsOf(r).map((x) => ({ by: String(x.tagged_by), n: num(x.n), oldestId: Number(x.oldest_id), oldestAt: iso(x.oldest_at) }));
  },

  async snapshotRows(q, decidedDays, nearM) {
    const r = await q(`
      SELECT t.id, t.status, t.customer_id, t.customer_name, t.shop_name, t.place_name, t.categories, t.hint,
             t.tagged_by, t.tagged_at, t.sent_at, t.decided_by, t.decided_at, t.removed_by, t.removed_at,
             CASE t.status WHEN 'rejected' THEN t.reject_reason WHEN 'removed' THEN t.remove_reason END AS reason,
             n.m AS near_m, n.id AS near_id
        FROM shop_tags t
        LEFT JOIN LATERAL (
          SELECT d.id, d.m
            FROM (SELECT o.id, ${METRES('t', 'o')} AS m
                    FROM shop_tags o
                   WHERE o.customer_id = t.customer_id AND o.id <> t.id
                     AND o.status IN ('approved', 'waiting')
                     AND o.lat IS NOT NULL AND o.lng IS NOT NULL) d
           WHERE d.m <= $2::double precision
           ORDER BY d.m, d.id LIMIT 1) n
          ON t.lat IS NOT NULL AND t.lng IS NOT NULL AND t.customer_id IS NOT NULL AND t.customer_id <> ''
       WHERE t.status IN ('waiting', 'approved')
          OR (t.status = 'rejected' AND t.decided_at > now() - ($1::double precision * interval '1 day'))
          OR (t.status = 'removed' AND t.removed_at > now() - ($1::double precision * interval '1 day'))
       ORDER BY t.id`, [decidedDays, nearM]);
    return rowsOf(r).map((x) => ({
      id: Number(x.id),
      status: String(x.status),
      customerId: txt(x.customer_id),
      customerName: txt(x.customer_name),
      shopName: txt(x.shop_name),
      placeName: txt(x.place_name),
      categories: list(x.categories),
      hint: list(x.hint),
      by: String(x.tagged_by),
      at: iso(x.tagged_at),
      sentAt: iso(x.sent_at),
      decidedBy: idOut(x.decided_by),
      decidedAt: iso(x.decided_at),
      removedBy: idOut(x.removed_by),
      removedAt: iso(x.removed_at),
      reason: txt(x.reason),
      nearM: x.near_m === null || x.near_m === undefined ? null : Number(x.near_m),
      nearId: x.near_id === null || x.near_id === undefined ? null : Number(x.near_id),
    }));
  },

  async everSent(q) {
    return countOf(await q("SELECT count(*) AS n FROM shop_tags WHERE status NOT IN ('open', 'saved')"));
  },

  async setCustomer(q, id, by, customerId, customerName) {
    return moved(await q(`UPDATE shop_tags
                             SET customer_id = $3::text, customer_name = $4::text, shop_name = NULL, shop_kind = NULL, rev = rev + 1
                           WHERE id = $1::bigint AND tagged_by = $2::bigint AND status = 'saved'
                          RETURNING id`, [id, by, customerId, customerName]));
  },

  async setShop(q, id, by, shopName, shopKind) {
    return moved(await q(`UPDATE shop_tags
                             SET shop_name = $3::text, shop_kind = $4::text, customer_id = NULL, customer_name = NULL, rev = rev + 1
                           WHERE id = $1::bigint AND tagged_by = $2::bigint AND status = 'saved'
                          RETURNING id`, [id, by, shopName, shopKind]));
  },

  async setPlaceName(q, id, by, placeName) {
    return moved(await q(`UPDATE shop_tags SET place_name = $3::text, rev = rev + 1
                           WHERE id = $1::bigint AND tagged_by = $2::bigint AND status = 'saved'
                          RETURNING id`, [id, by, placeName]));
  },

  async setOptions(q, id, by, options) {
    return moved(await q(`UPDATE shop_tags SET category_options = $3::jsonb
                           WHERE id = $1::bigint AND tagged_by = $2::bigint AND status = 'saved'
                             AND category_options = '[]'::jsonb
                          RETURNING id`, [id, by, JSON.stringify(options)]));
  },

  async toggleHint(q, id, by, name) {
    return moved(await q(`UPDATE shop_tags
                             SET hint = CASE WHEN hint ? $3::text THEN hint - $3::text ELSE hint || to_jsonb($3::text) END,
                                 rev = rev + 1
                           WHERE id = $1::bigint AND tagged_by = $2::bigint AND status = 'saved'
                             AND category_options ? $3::text
                          RETURNING id`, [id, by, name]));
  },

  async del(q, id, by) {
    return moved(await q(`
      WITH gone AS (
        DELETE FROM shop_tags WHERE id = $1::bigint AND tagged_by = $2::bigint AND status = 'saved'
        RETURNING id, tagged_by)
      INSERT INTO shop_tag_events (tag_id, event, actor)
      SELECT id, 'deleted', tagged_by::text FROM gone
      RETURNING tag_id`, [id, by]));
  },

  async setUi(q, id, patch) {
    return moved(await q(`UPDATE shop_tags SET ui = jsonb_strip_nulls(ui || $2::jsonb)
                           WHERE id = $1::bigint RETURNING id`, [id, JSON.stringify(patch)]));
  },

  async send(q, id, by, options) {
    return moved(await q(`
      WITH mv AS (
        UPDATE shop_tags
           SET status = 'waiting', sent_at = now(), rev = rev + 1, await_position_at = NULL,
               category_options = CASE WHEN category_options = '[]'::jsonb THEN $3::jsonb ELSE category_options END
         WHERE id = $1::bigint AND tagged_by = $2::bigint AND status = 'saved' AND ${SENDABLE}
        RETURNING id, tagged_by)
      INSERT INTO shop_tag_events (tag_id, event, actor)
      SELECT id, 'sent', tagged_by::text FROM mv
      RETURNING tag_id`, [id, by, JSON.stringify(options)]));
  },

  async sendAll(q, by, options) {
    const r = await q(`
      WITH mv AS (
        UPDATE shop_tags
           SET status = 'waiting', sent_at = now(), rev = rev + 1, await_position_at = NULL,
               category_options = CASE WHEN category_options = '[]'::jsonb THEN $2::jsonb ELSE category_options END
         WHERE tagged_by = $1::bigint AND status = 'saved' AND ${SENDABLE}
        RETURNING id, tagged_by, customer_name, shop_name),
      ev AS (
        INSERT INTO shop_tag_events (tag_id, event, actor)
        SELECT id, 'sent', tagged_by::text FROM mv ORDER BY id)
      SELECT id, customer_name, shop_name FROM mv ORDER BY id`, [by, JSON.stringify(options)]);
    return rowsOf(r).map((x) => ({ id: Number(x.id), customerName: txt(x.customer_name), shopName: txt(x.shop_name) }));
  },

  async ownSave(q, id, admin, categories) {
    return moved(await q(`
      WITH mv AS (
        UPDATE shop_tags
           SET status = 'approved', own_admin = true, decided_by = tagged_by, decided_at = now(),
               categories = $3::jsonb, rev = rev + 1, await_position_at = NULL
         WHERE id = $1::bigint AND tagged_by = $2::bigint AND status = 'saved'
           AND customer_id IS NOT NULL AND customer_id <> ''
           AND jsonb_array_length($3::jsonb) >= 1 AND category_options @> $3::jsonb
        RETURNING id, tagged_by)
      INSERT INTO shop_tag_events (tag_id, event, actor, detail)
      SELECT id, 'approved', tagged_by::text, jsonb_build_object('own_admin', true, 'categories', $3::jsonb) FROM mv
      RETURNING tag_id`, [id, admin, JSON.stringify(categories)]));
  },

  async name(q, id, who, customerId, customerName, was) {
    return moved(await q(`
      WITH mv AS (
        UPDATE shop_tags
           SET customer_id = $3::text, customer_name = $4::text, named_by = $2::bigint, named_at = now(), rev = rev + 1
         WHERE id = $1::bigint AND status = 'waiting' AND customer_id IS NOT DISTINCT FROM $5::text
        RETURNING id)
      INSERT INTO shop_tag_events (tag_id, event, actor, detail)
      SELECT id, 'named', ($2::bigint)::text, jsonb_build_object('customer_id', $3::text, 'was', $5::text) FROM mv
      RETURNING tag_id`, [id, who, customerId, customerName, was]));
  },

  async approve(q, id, admin, rev, categories) {
    return moved(await q(`
      WITH mv AS (
        UPDATE shop_tags
           SET status = 'approved', decided_by = $2::bigint, decided_at = now(), categories = $4::jsonb, rev = rev + 1
         WHERE id = $1::bigint AND status = 'waiting' AND rev = $3::int AND tagged_by <> $2::bigint
           AND customer_id IS NOT NULL AND customer_id <> ''
           AND jsonb_array_length($4::jsonb) >= 1 AND category_options @> $4::jsonb
        RETURNING id, customer_id)
      INSERT INTO shop_tag_events (tag_id, event, actor, detail)
      SELECT id, 'approved', ($2::bigint)::text, jsonb_build_object('categories', $4::jsonb, 'customer_id', customer_id) FROM mv
      RETURNING tag_id`, [id, admin, rev, JSON.stringify(categories)]));
  },

  async reject(q, id, admin, reason, rev) {
    return moved(await q(`
      WITH mv AS (
        UPDATE shop_tags
           SET status = 'rejected', decided_by = $2::bigint, decided_at = now(), reject_reason = $3::text,
               lat = NULL, lng = NULL, accuracy_m = NULL
         WHERE id = $1::bigint AND status = 'waiting' AND tagged_by <> $2::bigint
           AND rev = COALESCE($4::int, rev)
        RETURNING id)
      INSERT INTO shop_tag_events (tag_id, event, actor, detail)
      SELECT id, 'rejected', ($2::bigint)::text, jsonb_build_object('reason', $3::text) FROM mv
      RETURNING tag_id`, [id, admin, reason, rev]));
  },

  async remove(q, id, admin, reason) {
    return moved(await q(`
      WITH mv AS (
        UPDATE shop_tags
           SET status = 'removed', removed_by = $2::bigint, removed_at = now(), remove_reason = $3::text,
               admins_told_at = NULL
         WHERE id = $1::bigint AND status = 'approved'
        RETURNING id)
      INSERT INTO shop_tag_events (tag_id, event, actor, detail)
      SELECT id, 'removed', ($2::bigint)::text, jsonb_build_object('reason', $3::text) FROM mv
      RETURNING tag_id`, [id, admin, reason]));
  },

  async remind(q, id, by, everySec) {
    return moved(await q(`UPDATE shop_tags SET reminded_at = now()
                           WHERE id = $1::bigint AND tagged_by = $2::bigint AND status = 'waiting'
                             AND (reminded_at IS NULL OR reminded_at < now() - ($3::double precision * interval '1 second'))
                          RETURNING id`, [id, by, everySec]));
  },

  async reassignCustomer(q, fromId, toId, toName) {
    const r = await q(`
      WITH mv AS (
        UPDATE shop_tags SET customer_id = $2::text, customer_name = $3::text
         WHERE customer_id = $1::text
        RETURNING id)
      INSERT INTO shop_tag_events (tag_id, event, actor, detail)
      SELECT id, 'merged', '', jsonb_build_object('from', $1::text, 'to', $2::text) FROM mv ORDER BY id
      RETURNING tag_id`, [fromId, toId, toName]);
    return rowsOf(r).length;
  },

  async addAdminCard(q, id, card) {
    return moved(await q(`UPDATE shop_tags SET admin_cards = admin_cards || jsonb_build_array($2::jsonb)
                           WHERE id = $1::bigint RETURNING id`, [id, JSON.stringify(card)]));
  },

  async forgetAdminCards(q, id, gone) {
    // entry by entry: a message recorded meanwhile by another admin's tap stays on record
    return moved(await q(`UPDATE shop_tags
                             SET admin_cards = (SELECT COALESCE(jsonb_agg(c.v ORDER BY c.n), '[]'::jsonb)
                                                  FROM jsonb_array_elements(admin_cards) WITH ORDINALITY AS c(v, n)
                                                 WHERE NOT ($2::jsonb @> jsonb_build_array(c.v)))
                           WHERE id = $1::bigint RETURNING id`, [id, JSON.stringify(gone)]));
  },

  async releaseRemind(q, id, by, was) {
    return moved(await q(`UPDATE shop_tags SET reminded_at = $3::timestamptz
                           WHERE id = $1::bigint AND tagged_by = $2::bigint AND status = 'waiting' AND reminded_at IS NOT NULL
                          RETURNING id`, [id, by, was]));
  },

  async claimAdminsTold(q, ids) {
    const r = await q(`UPDATE shop_tags SET admins_told_at = now()
                        WHERE id = ANY($1::bigint[]) AND admins_told_at IS NULL RETURNING id`, [ids]);
    return rowsOf(r).map((x) => Number(x.id)).sort((a, b) => a - b);
  },

  async releaseAdminsTold(q, ids) {
    const r = await q(`UPDATE shop_tags SET admins_told_at = NULL
                        WHERE id = ANY($1::bigint[]) AND admins_told_at IS NOT NULL RETURNING id`, [ids]);
    return rowsOf(r).length;
  },

  async claimTaggerTold(q, id) {
    return moved(await q(`UPDATE shop_tags SET tagger_told_at = now()
                           WHERE id = $1::bigint AND tagger_told_at IS NULL RETURNING id`, [id]));
  },

  async releaseTaggerTold(q, id) {
    return moved(await q(`UPDATE shop_tags SET tagger_told_at = NULL
                           WHERE id = $1::bigint AND tagger_told_at IS NOT NULL RETURNING id`, [id]));
  },

  async sweep(q, draftDays, openHours) {
    const gone = await q(`
      WITH gone AS (
        DELETE FROM shop_tags
         WHERE status = 'saved' AND tagged_at < now() - ($1::double precision * interval '1 day')
        RETURNING id, tagged_by, customer_name, shop_name, place_name, tagged_at),
      ev AS (
        INSERT INTO shop_tag_events (tag_id, event, actor)
        SELECT id, 'swept', '' FROM gone ORDER BY id)
      SELECT id, tagged_by, customer_name, shop_name, place_name, tagged_at FROM gone ORDER BY id`, [draftDays]);
    const opened = await q(`DELETE FROM shop_tags
                             WHERE status = 'open' AND tagged_at < now() - ($1::double precision * interval '1 hour')
                            RETURNING id`, [openHours]);
    return { deleted: rowsOf(gone).map(briefOf), opened: rowsOf(opened).length };
  },
};

/* ── the in-memory twin (tests only) ───────────────────────────────── */

let _useMemory = false;
let _rows = [];
let _events = [];
let _nextId = 1;
let _nextEventId = 1;
let _clock = null;
let _lastMs = 0;
let _fail = null;

const clone = (v) => (v === undefined ? null : JSON.parse(JSON.stringify(v)));

/** Equal as PostgreSQL's `IS NOT DISTINCT FROM` reads two values (jsonb: by content). */
function same(a, b) {
  const canon = (v) => {
    if (v === undefined || v === null) return 'null';
    if (Array.isArray(v)) return `[${v.map(canon).join(',')}]`;
    if (typeof v === 'object') return `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${canon(v[k])}`).join(',')}}`;
    return JSON.stringify(v);
  };
  return canon(a) === canon(b);
}
const sameTime = (a, b) => iso(a) === iso(b);
const inRange = (v, max) => typeof v === 'number' && v >= -max && v <= max;
const given = (v) => v !== null && v !== undefined;
const refuse = (code, constraint) => { throw new ShopTagError('not_saved', { code, constraint }); };

/** The NOT NULL columns, in the table's order. */
const NOT_NULL = ['status', 'rev', 'tagged_by', 'tagged_at', 'hint', 'category_options', 'categories', 'own_admin', 'ui', 'admin_cards'];

/** The CHECK constraints of `shop_tags`, in the order PostgreSQL applies them (by name). */
const CHECKS = [
  ['shop_tags_approved_ck', (r) => !['approved', 'removed'].includes(r.status) || (
    given(r.customer_id) && r.customer_id !== '' && Array.isArray(r.categories) && r.categories.length >= 1
    && !r.categories.includes('') && given(r.decided_by) && given(r.decided_at))],
  // NULL = NULL is unknown, and a CHECK passes on unknown: with no approver the rule says nothing.
  ['shop_tags_four_eyes_ck', (r) => !['approved', 'removed'].includes(r.status) || !given(r.decided_by)
    || r.own_admin === (String(r.decided_by) === String(r.tagged_by))],
  ['shop_tags_open_ck', (r) => r.status !== 'open'
    || (!given(r.lat) && !given(r.lng) && !given(r.accuracy_m) && !given(r.tg_message_id))],
  ['shop_tags_own_ck', (r) => r.own_admin !== true || ['approved', 'removed'].includes(r.status)],
  ['shop_tags_position_ck', (r) => ['open', 'rejected'].includes(r.status)
    || (given(r.tg_message_id) && inRange(r.lat, 90) && inRange(r.lng, 180))],
  ['shop_tags_rejected_ck', (r) => r.status !== 'rejected' || (
    !given(r.lat) && !given(r.lng) && !given(r.accuracy_m) && given(r.decided_by) && given(r.decided_at)
    && given(r.reject_reason) && r.reject_reason !== '' && String(r.decided_by) !== String(r.tagged_by))],
  ['shop_tags_removed_ck', (r) => (r.status === 'removed') === (given(r.removed_by) && given(r.removed_at))],
  ['shop_tags_sent_ck', (r) => (['open', 'saved'].includes(r.status) && !given(r.sent_at))
    || (!['open', 'saved'].includes(r.status) && (given(r.sent_at) || r.own_admin === true))],
  ['shop_tags_shop_kind_check', (r) => !given(r.shop_kind) || SHOP_KINDS.includes(r.shop_kind)],
  ['shop_tags_status_check', (r) => STATUSES.includes(r.status)],
  ['shop_tags_tagged_by_check', (r) => /^[1-9]\d*$/.test(String(r.tagged_by))],
  ['shop_tags_waiting_ck', (r) => r.status !== 'waiting' || (given(r.customer_id) && r.customer_id !== '')
    || (given(r.shop_name) && r.shop_name !== '')],
];

/**
 * The table's own rules over ONE row, as migration 009 writes them: the NOT
 * NULL columns, then every CHECK in the order PostgreSQL applies them. Throws
 * `not_saved` with the constraint's name (23502 for a missing value, 23514
 * for a CHECK); returns the row when it may be stored.
 * @param {object} row a row under its column names
 */
function checkRow(row) {
  for (const col of NOT_NULL) if (!given(row[col])) refuse('23502', '');
  for (const [name, holds] of CHECKS) if (!holds(row)) refuse('23514', name);
  return row;
}

/**
 * The guard trigger of migration 009 (`shop_tags_guard`): what an UPDATE
 * (`next` = the row after) or a DELETE (`next` = null) of the stored row
 * `old` may do. Throws `not_saved` 23514 with the name the trigger raises.
 * @param {object} old  @param {object|null} next
 */
function guardMove(old, next) {
  const unsent = ['open', 'saved'].includes(old.status);
  if (!next) {
    if (!unsent) refuse('23514', 'shop_tags_delete_guard');
    return;
  }
  const to = given(next.status) ? next.status : null;
  if (to !== old.status) {
    // SQL's three values: with no status at all the move is unknown, not refused,
    // wherever the line offers a move (the NOT NULL then refuses the row).
    const line = LINE[old.status] || [];
    const allowed = to === null ? (line.length ? null : false) : line.includes(to);
    if (allowed === false) refuse('23514', 'shop_tags_transition_guard');
  }
  if (!same(next.tagged_by === undefined ? null : String(next.tagged_by), String(old.tagged_by))) refuse('23514', 'shop_tags_origin_guard');
  if (!unsent) {
    if (!same(next.tg_message_id, old.tg_message_id) || !sameTime(next.tagged_at, old.tagged_at)) refuse('23514', 'shop_tags_origin_guard');
    const moved_ = !(same(next.lat, old.lat) && same(next.lng, old.lng) && same(next.accuracy_m, old.accuracy_m));
    const answers = !(same(next.hint, old.hint) && same(next.category_options, old.category_options)
      && same(next.shop_name, old.shop_name) && same(next.shop_kind, old.shop_kind) && same(next.place_name, old.place_name));
    if ((moved_ && to !== null && to !== 'rejected') || answers) refuse('23514', 'shop_tags_frozen_guard');
  }
  if (['approved', 'rejected', 'removed'].includes(old.status)
    && !(same(next.categories, old.categories) && same(idOut(next.decided_by), idOut(old.decided_by))
      && sameTime(next.decided_at, old.decided_at) && same(next.own_admin, old.own_admin)
      && same(next.reject_reason, old.reject_reason))) refuse('23514', 'shop_tags_decided_guard');
}

/** The rules of `shop_tag_events` over one trail row. */
function checkEvent(ev) {
  if (!given(ev.tag_id) || !given(ev.at) || !given(ev.event) || !given(ev.actor) || !given(ev.detail)) refuse('23502', '');
  const top = Array.isArray(ev.detail) ? ev.detail.filter((x) => typeof x === 'string') : (isPlain(ev.detail) ? Object.keys(ev.detail) : []);
  if (top.some((k) => POSITION_KEYS.includes(k))) refuse('23514', 'shop_tag_events_detail_check');
  if (!EVENTS.includes(ev.event)) refuse('23514', 'shop_tag_events_event_check');
}

/** The twin's clock. The default never gives one millisecond twice: statements keep their order. */
function nowMs() {
  if (_clock) {
    const v = _clock();
    const t = v instanceof Date ? v.getTime() : new Date(v).getTime();
    if (!Number.isNaN(t)) return t;
  }
  const t = Date.now();
  _lastMs = t > _lastMs ? t : _lastMs + 1;
  return _lastMs;
}
const ms = (v) => (given(v) ? new Date(v).getTime() : null);
const stamp = (t) => new Date(t).toISOString();

/** A new row with the table's defaults. */
const blank = (o) => ({
  id: 0, status: 'open', rev: 0, lat: null, lng: null, accuracy_m: null, tg_message_id: null,
  tagged_by: '', tagged_at: null, await_position_at: null,
  customer_id: null, customer_name: null, shop_name: null, shop_kind: null, place_name: null,
  hint: [], category_options: [], categories: [],
  sent_at: null, named_by: null, named_at: null, decided_by: null, decided_at: null, reject_reason: null,
  own_admin: false, ui: {}, admin_cards: [], admins_told_at: null, tagger_told_at: null, reminded_at: null,
  removed_by: null, removed_at: null, remove_reason: null,
  ...o,
});

/**
 * One statement on the twin: every change passes the guard and the table's
 * rules, then the unique indexes, then the trail's rules — and only then is
 * anything written (all of it, or none).
 * @param {Array<{old: object|null, next: object|null}>} changes
 * @param {Array<{tag: number, event: string, actor?: string, detail?: object}>} [trail]
 * @param {number} [at] the statement's time (ms)
 */
function write(changes, trail = [], at = nowMs()) {
  for (const c of changes) {
    if (c.old) guardMove(c.old, c.next);
    if (c.next) checkRow(c.next);
  }
  const gone = new Set(changes.filter((c) => c.old).map((c) => c.old));
  const after = _rows.filter((r) => !gone.has(r)).concat(changes.filter((c) => c.next).map((c) => c.next));
  const ids = new Set();
  const messages = new Set();
  const open = new Set();
  for (const r of after) {
    if (ids.has(r.id)) refuse('23505', 'shop_tags_pkey');
    ids.add(r.id);
    if (given(r.tg_message_id)) {
      const k = `${r.tagged_by}:${r.tg_message_id}`;
      if (messages.has(k)) refuse('23505', 'shop_tags_one_per_message');
      messages.add(k);
    }
    if (r.status === 'open') {
      if (open.has(String(r.tagged_by))) refuse('23505', 'shop_tags_one_open');
      open.add(String(r.tagged_by));
    }
  }
  const evs = trail.map((t) => ({ tag_id: t.tag, at: stamp(at), event: t.event, actor: t.actor === undefined ? '' : t.actor, detail: clone(t.detail || {}) }));
  evs.forEach(checkEvent);
  _rows = after.sort((a, b) => a.id - b.id);
  for (const ev of evs) { _events.push({ id: _nextEventId, ...ev }); _nextEventId += 1; }
}

const rowOf = (id) => _rows.find((r) => r.id === id) || null;
const sendable = (r) => (given(r.customer_id) && r.customer_id !== '') || (given(r.shop_name) && r.shop_name !== '');
const hasCustomer = (r) => given(r.customer_id) && r.customer_id !== '';
/** A pick of categories the WHERE accepts: at least one, every name out of the tag's stored list. */
const within = (options, picked) => picked.length >= 1 && picked.every((n) => (options || []).includes(n));
const numeric = (a, b) => { const x = BigInt(a); const y = BigInt(b); return x < y ? -1 : (x > y ? 1 : 0); };
const bytes = (a, b) => Buffer.compare(Buffer.from(a, 'utf8'), Buffer.from(b, 'utf8'));
const lowerAscii = (s) => s.replace(/[A-Z]/g, (c) => c.toLowerCase());
/** Names as the database orders them: without regard to (English) capitals, none last. */
function byName(a, b) {
  if (!given(a) || !given(b)) return (given(a) ? 0 : 1) - (given(b) ? 0 : 1);
  return bytes(lowerAscii(a), lowerAscii(b)) || bytes(a, b);
}
const RAD = 0.017453292519943295;
/** Whole metres between two rows' positions (the same haversine as the database's). */
function metres(a, b) {
  const s1 = Math.sin(((b.lat - a.lat) * RAD) / 2);
  const s2 = Math.sin(((b.lng - a.lng) * RAD) / 2);
  const h = (s1 * s1) + (Math.cos(a.lat * RAD) * Math.cos(b.lat * RAD) * s2 * s2);
  return Math.round(12742000 * Math.asin(Math.min(1, Math.sqrt(h))));
}
const placed = (r) => given(r.lat) && given(r.lng);
/** The other approved-or-waiting tags of the same customer, with their distance, nearest first. */
function neighbours(me) {
  if (!me || !hasCustomer(me) || !placed(me)) return [];
  return _rows
    .filter((o) => o.id !== me.id && o.customer_id === me.customer_id && ['approved', 'waiting'].includes(o.status) && placed(o))
    .map((o) => ({ row: o, m: metres(me, o) }))
    .sort((x, y) => (x.m - y.m) || (x.row.id - y.row.id));
}
const places = () => _rows.filter((r) => r.status === 'approved');
const paged = (rows, limit, offset) => rows.slice(offset, offset + limit);
const stripNulls = (v) => {
  if (Array.isArray(v)) return v.map(stripNulls);
  if (v && typeof v === 'object') {
    return Object.fromEntries(Object.entries(v).filter(([, x]) => x !== null).map(([k, x]) => [k, stripNulls(x)]));
  }
  return v;
};

/** The same calls as `PG`, over the twin's rows: rule for rule, WHERE for WHERE. */
const MEM = {
  openWait(by) {
    const at = nowMs();
    const changes = _rows
      .filter((r) => r.tagged_by === by && r.status === 'saved' && given(r.await_position_at))
      .map((old) => ({ old, next: { ...old, await_position_at: null } }));
    const open = _rows.find((r) => r.tagged_by === by && r.status === 'open');
    const s1 = messageIds(obj(open && open.ui).s1);
    const id = open ? open.id : _nextId;
    if (open) {
      changes.push({ old: open, next: { ...open, tagged_at: stamp(at), ui: {} } });
    } else {
      _nextId += 1; // a number is taken only when a row is made
      changes.push({ old: null, next: blank({ id, tagged_by: by, tagged_at: stamp(at) }) });
    }
    write(changes, [], at);
    return { id, s1 };
  },

  endWait(by, screen) {
    const own = _rows.filter((r) => r.tagged_by === by);
    const s1 = messageIds(((own.find((r) => r.status === 'open') || {}).ui || {}).s1);
    if (screen !== null && !s1.includes(screen)) return false;
    const changes = own
      .filter((r) => r.status === 'saved' && given(r.await_position_at))
      .map((old) => ({ old, next: { ...old, await_position_at: null } }));
    for (const old of own.filter((r) => r.status === 'open')) changes.push({ old, next: { ...old, ui: { left: true } } });
    write(changes, [], nowMs());
    return screen === null ? true : s1;
  },

  armPosition(id, by) {
    const at = nowMs();
    const old = rowOf(id);
    if (!old || old.tagged_by !== by || old.status !== 'saved') return false;
    const changes = [{ old, next: { ...old, await_position_at: stamp(at) } }];
    for (const other of _rows.filter((r) => r.tagged_by === by && r.status === 'saved' && r.id !== id && given(r.await_position_at))) {
      changes.push({ old: other, next: { ...other, await_position_at: null } });
    }
    for (const open of _rows.filter((r) => r.tagged_by === by && r.status === 'open')) changes.push({ old: open, next: null });
    write(changes, [], at);
    return true;
  },

  positionWait(by, messageId, openSec, windowSec) {
    const at = nowMs();
    const own = _rows.filter((r) => r.tagged_by === by);
    const armed = own
      .filter((r) => r.status === 'saved' && given(r.await_position_at) && ms(r.await_position_at) > at - (windowSec * 1000))
      .sort((x, y) => (ms(y.await_position_at) - ms(x.await_position_at)) || (y.id - x.id))[0];
    const taken = messageId === null ? null : own.find((r) => r.tg_message_id === messageId);
    return {
      open: own.some((r) => r.status === 'open' && !('left' in obj(r.ui)) && ms(r.tagged_at) > at - (openSec * 1000)),
      armedId: armed ? armed.id : null,
      takenId: taken ? taken.id : null,
      openedToday: own.some((r) => ms(r.tagged_at) > at - (12 * 3600 * 1000)
        || (r.status === 'saved' && given(r.await_position_at))
        || (r.status === 'open' && !('left' in obj(r.ui)))),
    };
  },

  takePosition(a) {
    const at = nowMs();
    const dup = _rows.find((r) => r.tagged_by === a.by && r.tg_message_id === a.messageId);
    if (dup) return { outcome: 'duplicate', id: dup.id, status: dup.status };
    const position = { lat: a.lat, lng: a.lng, accuracy_m: a.accuracy, tg_message_id: a.messageId, tagged_at: a.at };
    const armed = _rows
      .filter((r) => r.tagged_by === a.by && r.status === 'saved' && given(r.await_position_at)
        && ms(r.await_position_at) > at - (a.windowSec * 1000))
      .sort((x, y) => (ms(y.await_position_at) - ms(x.await_position_at)) || (y.id - x.id))[0];
    if (armed) {
      write([{ old: armed, next: { ...armed, ...position, await_position_at: null, rev: armed.rev + 1 } }],
        [{ tag: armed.id, event: 'position', actor: armed.tagged_by }], at);
      return { outcome: 'replaced', id: armed.id };
    }
    const open = _rows.find((r) => r.tagged_by === a.by && r.status === 'open' && !('left' in obj(r.ui))
      && ms(r.tagged_at) > at - (a.openSec * 1000));
    if (open) {
      write([{ old: open, next: { ...open, ...position, status: 'saved' } }],
        [{ tag: open.id, event: 'saved', actor: open.tagged_by }], at);
      return { outcome: 'saved', id: open.id, ui: obj(open.ui) };
    }
    return { outcome: 'none', openedToday: _rows.some((r) => r.tagged_by === a.by && ms(r.tagged_at) > at - (12 * 3600 * 1000)) };
  },

  get(id) { return viewOf(rowOf(id)); },

  positionOf(id) {
    const r = rowOf(id);
    if (!r || !placed(r)) return null;
    return { lat: r.lat, lng: r.lng, accuracy: given(r.accuracy_m) ? r.accuracy_m : null };
  },

  near(id, withinM) {
    return neighbours(rowOf(id)).filter((n) => n.m <= withinM).map((n) => ({
      id: n.row.id, m: n.m, status: n.row.status, by: String(n.row.tagged_by), at: iso(n.row.tagged_at), placeName: txt(n.row.place_name),
    }));
  },

  mine(by, statuses, limit, offset) {
    const rows = _rows.filter((r) => r.tagged_by === by && statuses.includes(r.status)).sort((a, b) => b.id - a.id);
    return { rows: paged(rows, limit, offset).map(viewOf), total: rows.length };
  },

  counts(by) {
    const mine = _rows.filter((r) => r.tagged_by === by);
    const n = (s) => mine.filter((r) => r.status === s).length;
    return { saved: n('saved'), sendable: mine.filter((r) => r.status === 'saved' && sendable(r)).length, waiting: n('waiting'), approved: n('approved'), rejected: n('rejected'), removed: n('removed') };
  },

  waiting(limit, offset) {
    const rows = _rows.filter((r) => r.status === 'waiting').sort((a, b) => (ms(a.sent_at) - ms(b.sent_at)) || (a.id - b.id));
    return { rows: paged(rows, limit, offset).map(viewOf), total: rows.length };
  },

  waitingCount() { return _rows.filter((r) => r.status === 'waiting').length; },

  savedCounts() {
    const n = new Map();
    for (const r of _rows) if (r.status === 'saved') n.set(r.tagged_by, (n.get(r.tagged_by) || 0) + 1);
    return [...n].map(([by, count]) => ({ by, n: count })).sort((a, b) => (b.n - a.n) || numeric(a.by, b.by));
  },

  placeCounts() {
    const n = new Map();
    for (const r of places()) n.set(r.customer_id, (n.get(r.customer_id) || 0) + 1);
    return Object.fromEntries(n);
  },

  placesOf(customerId) {
    return places().filter((r) => r.customer_id === customerId).map((r) => placeOf(r, false));
  },

  placesList(f) {
    const rows = places()
      .filter((r) => (f.customerId === null || r.customer_id === f.customerId)
        && (f.category === null || (r.categories || []).includes(f.category))
        && (f.by === null || r.tagged_by === f.by))
      .sort((a, b) => byName(a.customer_name, b.customer_name) || (a.id - b.id));
    return { rows: paged(rows, f.limit, f.offset).map((r) => placeOf(r, true)), total: rows.length };
  },

  placeSummary() {
    const all = places();
    const customers = new Map();
    const categories = new Map();
    const people = new Map();
    for (const r of all) { // ids ascending: the newest row's name is the last one seen
      const c = customers.get(r.customer_id) || { customerId: r.customer_id, customerName: null, n: 0 };
      c.customerName = txt(r.customer_name);
      c.n += 1;
      customers.set(r.customer_id, c);
      for (const name of r.categories || []) categories.set(name, (categories.get(name) || 0) + 1);
      people.set(r.tagged_by, (people.get(r.tagged_by) || 0) + 1);
    }
    return {
      total: all.length,
      byCustomer: [...customers.values()].sort((a, b) => (b.n - a.n) || byName(a.customerName, b.customerName) || bytes(a.customerId, b.customerId)),
      byCategory: [...categories].map(([category, n]) => ({ category, n })).sort((a, b) => (b.n - a.n) || byName(a.category, b.category)),
      byPerson: [...people].map(([by, n]) => ({ by, n })).sort((a, b) => (b.n - a.n) || numeric(a.by, b.by)),
    };
  },

  owed(graceSec) {
    const before = nowMs() - (graceSec * 1000);
    const oldest = (field) => (a, b) => (ms(a[field]) - ms(b[field])) || (a.id - b.id);
    const take = (rows, field) => rows.sort(oldest(field)).slice(0, OWED_MAX).map(viewOf);
    const untold = (r) => !given(r.admins_told_at)
      || (ms(r.admins_told_at) < nowMs() - (UNTOLD_MIN * 60000) && !cards(r.admin_cards).some((c) => c.k === 'n' || c.k === 'b'));
    return {
      waiting: take(_rows.filter((r) => r.status === 'waiting' && untold(r) && ms(r.sent_at) < before), 'sent_at'),
      own: take(_rows.filter((r) => r.status === 'approved' && r.own_admin && !given(r.admins_told_at) && ms(r.decided_at) < before), 'decided_at'),
      decided: take(_rows.filter((r) => ['approved', 'rejected', 'removed'].includes(r.status) && !r.own_admin
        && !given(r.tagger_told_at) && ms(r.decided_at) < before), 'decided_at'),
      cardsLeft: take(_rows.filter((r) => ['approved', 'rejected', 'removed'].includes(r.status)
        && cards(r.admin_cards).length && ms(r.decided_at) < before), 'decided_at'),
      removed: take(_rows.filter((r) => r.status === 'removed' && !given(r.admins_told_at) && ms(r.removed_at) < before), 'removed_at'),
    };
  },

  unsentByPerson() {
    const people = new Map();
    for (const r of _rows.filter((x) => x.status === 'saved').sort((a, b) => (ms(a.tagged_at) - ms(b.tagged_at)) || (a.id - b.id))) {
      const p = people.get(r.tagged_by) || { by: r.tagged_by, n: 0, oldestId: r.id, oldestAt: iso(r.tagged_at) };
      p.n += 1;
      people.set(r.tagged_by, p);
    }
    return [...people.values()].sort((a, b) => (ms(a.oldestAt) - ms(b.oldestAt)) || numeric(a.by, b.by));
  },

  snapshotRows(decidedDays, nearM) {
    const since = nowMs() - (decidedDays * 86400000);
    return _rows
      .filter((r) => ['waiting', 'approved'].includes(r.status)
        || (r.status === 'rejected' && ms(r.decided_at) > since)
        || (r.status === 'removed' && ms(r.removed_at) > since))
      .map((r) => {
        const near = neighbours(r).filter((n) => n.m <= nearM)[0] || null;
        return {
          id: r.id,
          status: r.status,
          customerId: txt(r.customer_id),
          customerName: txt(r.customer_name),
          shopName: txt(r.shop_name),
          placeName: txt(r.place_name),
          categories: list(r.categories),
          hint: list(r.hint),
          by: String(r.tagged_by),
          at: iso(r.tagged_at),
          sentAt: iso(r.sent_at),
          decidedBy: idOut(r.decided_by),
          decidedAt: iso(r.decided_at),
          removedBy: idOut(r.removed_by),
          removedAt: iso(r.removed_at),
          reason: r.status === 'rejected' ? txt(r.reject_reason) : (r.status === 'removed' ? txt(r.remove_reason) : null),
          nearM: near ? near.m : null,
          nearId: near ? near.row.id : null,
        };
      });
  },

  everSent() { return _rows.filter((r) => !['open', 'saved'].includes(r.status)).length; },

  /** A tagger's answer: `WHERE id AND tagged_by AND status = 'saved'`, then `change(old)`. */
  answer(id, by, change, bump = true) {
    const old = rowOf(id);
    if (!old || old.tagged_by !== by || old.status !== 'saved') return false;
    const patch = change(old);
    if (!patch) return false;
    write([{ old, next: { ...old, ...patch, rev: old.rev + (bump ? 1 : 0) } }]);
    return true;
  },

  setCustomer(id, by, customerId, customerName) {
    return MEM.answer(id, by, () => ({ customer_id: customerId, customer_name: customerName, shop_name: null, shop_kind: null }));
  },

  setShop(id, by, shopName, shopKind) {
    return MEM.answer(id, by, () => ({ shop_name: shopName, shop_kind: shopKind, customer_id: null, customer_name: null }));
  },

  setPlaceName(id, by, placeName) {
    return MEM.answer(id, by, () => ({ place_name: placeName }));
  },

  setOptions(id, by, options) {
    return MEM.answer(id, by, (old) => (same(old.category_options, []) ? { category_options: [...options] } : null), false);
  },

  toggleHint(id, by, name) {
    return MEM.answer(id, by, (old) => {
      if (!(old.category_options || []).includes(name)) return null;
      const hint = old.hint || [];
      return { hint: hint.includes(name) ? hint.filter((x) => x !== name) : [...hint, name] };
    });
  },

  del(id, by) {
    const old = rowOf(id);
    if (!old || old.tagged_by !== by || old.status !== 'saved') return false;
    write([{ old, next: null }], [{ tag: old.id, event: 'deleted', actor: old.tagged_by }]);
    return true;
  },

  setUi(id, patch) {
    const old = rowOf(id);
    if (!old) return false;
    write([{ old, next: { ...old, ui: stripNulls({ ...(old.ui || {}), ...clone(patch) }) } }]);
    return true;
  },

  /** What Send writes on one saved row. */
  sent(old, options, at) {
    return {
      ...old,
      status: 'waiting',
      sent_at: stamp(at),
      rev: old.rev + 1,
      await_position_at: null,
      category_options: same(old.category_options, []) ? [...options] : old.category_options,
    };
  },

  send(id, by, options) {
    const at = nowMs();
    const old = rowOf(id);
    if (!old || old.tagged_by !== by || old.status !== 'saved' || !sendable(old)) return false;
    write([{ old, next: MEM.sent(old, options, at) }], [{ tag: old.id, event: 'sent', actor: old.tagged_by }], at);
    return true;
  },

  sendAll(by, options) {
    const at = nowMs();
    const rows = _rows.filter((r) => r.tagged_by === by && r.status === 'saved' && sendable(r));
    write(rows.map((old) => ({ old, next: MEM.sent(old, options, at) })),
      rows.map((old) => ({ tag: old.id, event: 'sent', actor: old.tagged_by })), at);
    return rows.map((r) => ({ id: r.id, customerName: txt(r.customer_name), shopName: txt(r.shop_name) }));
  },

  ownSave(id, admin, categories) {
    const at = nowMs();
    const old = rowOf(id);
    if (!old || old.tagged_by !== admin || old.status !== 'saved' || !hasCustomer(old) || !within(old.category_options, categories)) return false;
    write([{ old, next: { ...old, status: 'approved', own_admin: true, decided_by: old.tagged_by, decided_at: stamp(at), categories: [...categories], rev: old.rev + 1, await_position_at: null } }],
      [{ tag: old.id, event: 'approved', actor: old.tagged_by, detail: { own_admin: true, categories } }], at);
    return true;
  },

  name(id, who, customerId, customerName, was) {
    const at = nowMs();
    const old = rowOf(id);
    if (!old || old.status !== 'waiting' || !same(old.customer_id, was)) return false;
    write([{ old, next: { ...old, customer_id: customerId, customer_name: customerName, named_by: who, named_at: stamp(at), rev: old.rev + 1 } }],
      [{ tag: old.id, event: 'named', actor: who, detail: { customer_id: customerId, was } }], at);
    return true;
  },

  approve(id, admin, rev, categories) {
    const at = nowMs();
    const old = rowOf(id);
    if (!old || old.status !== 'waiting' || old.rev !== rev || old.tagged_by === admin || !hasCustomer(old)
      || !within(old.category_options, categories)) return false;
    write([{ old, next: { ...old, status: 'approved', decided_by: admin, decided_at: stamp(at), categories: [...categories], rev: old.rev + 1 } }],
      [{ tag: old.id, event: 'approved', actor: admin, detail: { categories, customer_id: old.customer_id } }], at);
    return true;
  },

  reject(id, admin, reason, rev) {
    const at = nowMs();
    const old = rowOf(id);
    if (!old || old.status !== 'waiting' || old.tagged_by === admin) return false;
    if (rev !== null && Number(old.rev) !== rev) return false;
    write([{ old, next: { ...old, status: 'rejected', decided_by: admin, decided_at: stamp(at), reject_reason: reason, lat: null, lng: null, accuracy_m: null } }],
      [{ tag: old.id, event: 'rejected', actor: admin, detail: { reason } }], at);
    return true;
  },

  remove(id, admin, reason) {
    const at = nowMs();
    const old = rowOf(id);
    if (!old || old.status !== 'approved') return false;
    write([{ old, next: { ...old, status: 'removed', removed_by: admin, removed_at: stamp(at), remove_reason: reason, admins_told_at: null } }],
      [{ tag: old.id, event: 'removed', actor: admin, detail: { reason } }], at);
    return true;
  },

  releaseRemind(id, by, was) {
    const old = rowOf(id);
    if (!old || old.tagged_by !== by || old.status !== 'waiting' || !given(old.reminded_at)) return false;
    write([{ old, next: { ...old, reminded_at: was === null ? null : new Date(was).toISOString() } }], [], nowMs());
    return true;
  },

  remind(id, by, everySec) {
    const at = nowMs();
    const old = rowOf(id);
    if (!old || old.tagged_by !== by || old.status !== 'waiting') return false;
    if (given(old.reminded_at) && !(ms(old.reminded_at) < at - (everySec * 1000))) return false;
    write([{ old, next: { ...old, reminded_at: stamp(at) } }], [], at);
    return true;
  },

  reassignCustomer(fromId, toId, toName) {
    const rows = _rows.filter((r) => r.customer_id === fromId);
    write(rows.map((old) => ({ old, next: { ...old, customer_id: toId, customer_name: toName } })),
      rows.map((old) => ({ tag: old.id, event: 'merged', actor: '', detail: { from: fromId, to: toId } })));
    return rows.length;
  },

  addAdminCard(id, card) {
    const old = rowOf(id);
    if (!old) return false;
    write([{ old, next: { ...old, admin_cards: [...(old.admin_cards || []), { ...card }] } }]);
    return true;
  },

  forgetAdminCards(id, gone) {
    const old = rowOf(id);
    if (!old) return false;
    const same1 = (x, y) => String(x.a) === String(y.a) && Number(x.m) === Number(y.m) && x.k === y.k;
    write([{ old, next: { ...old, admin_cards: cards(old.admin_cards).filter((c) => !gone.some((g) => same1(c, g))) } }]);
    return true;
  },

  claimAdminsTold(ids) {
    const at = nowMs();
    const rows = _rows.filter((r) => ids.includes(r.id) && !given(r.admins_told_at));
    write(rows.map((old) => ({ old, next: { ...old, admins_told_at: stamp(at) } })), [], at);
    return rows.map((r) => r.id).sort((a, b) => a - b);
  },

  releaseAdminsTold(ids) {
    const rows = _rows.filter((r) => ids.includes(r.id) && given(r.admins_told_at));
    write(rows.map((old) => ({ old, next: { ...old, admins_told_at: null } })));
    return rows.length;
  },

  claimTaggerTold(id) {
    const at = nowMs();
    const old = rowOf(id);
    if (!old || given(old.tagger_told_at)) return false;
    write([{ old, next: { ...old, tagger_told_at: stamp(at) } }], [], at);
    return true;
  },

  releaseTaggerTold(id) {
    const old = rowOf(id);
    if (!old || !given(old.tagger_told_at)) return false;
    write([{ old, next: { ...old, tagger_told_at: null } }]);
    return true;
  },

  sweep(draftDays, openHours) {
    const at = nowMs();
    const drafts = _rows.filter((r) => r.status === 'saved' && ms(r.tagged_at) < at - (draftDays * 86400000));
    write(drafts.map((old) => ({ old, next: null })), drafts.map((old) => ({ tag: old.id, event: 'swept', actor: '' })), at);
    const opened = _rows.filter((r) => r.status === 'open' && ms(r.tagged_at) < at - (openHours * 3600000));
    write(opened.map((old) => ({ old, next: null })), [], at);
    return { deleted: drafts.map(briefOf), opened: opened.length };
  },
};

/** One call on the twin, with the failure a test asked for (`_internals.failNext`). */
async function viaTwin(op, args) {
  const f = _fail && (!_fail.op || _fail.op === op) ? _fail : null;
  if (f) _fail = null;
  if (f && !f.landed) throw new ShopTagError(f.kind, f);
  const out = MEM[op](...args);
  if (f) throw new ShopTagError(f.kind, f);
  return out;
}

/* ── one door to both stores ───────────────────────────────────────── */

/** @returns {boolean} is there a store at all (Postgres, or the twin a test switched on)? */
function available() {
  return Boolean(pool.isEnabled()) || _useMemory;
}

/** PostgreSQL's code for a deadlock: the whole transaction was undone. */
const DEADLOCK = '40P01';

/**
 * Validate, then run one operation on the store of this call.
 * @param {'read'|'write'} kind  @param {string} op a key of PG and MEM
 * @param {() => Array} argsOf the checked arguments (throws `bad_input`)
 */
async function call(kind, op, argsOf) {
  const onPg = Boolean(pool.isEnabled());
  if (!onPg && !_useMemory) throw new ShopTagError('unavailable');
  const args = argsOf();
  if (!onPg) return viaTwin(op, args);
  const once = () => run(kind, (q) => PG[op](q, ...args));
  try { return await once(); } catch (e) {
    // Two calls that reached for the same rows in another order (the daily deletion and a person's
    // tap, or two bot processes at a deploy): PostgreSQL ends one of them and undoes ALL of it. It is
    // simply done again, once.
    if (!e || e.code !== DEADLOCK) throw e;
    return once();
  }
}

/* ── the API ───────────────────────────────────────────────────────── */

/**
 * Open the wait for a position: the person's ONE `open` row (made, or its
 * time and `ui` started again). Every saved tag of theirs stops waiting for a
 * new position: at most one thing waits.
 * @param {string|number} by
 * @returns {Promise<{id: number, s1: number[]}>} `s1` = the messages of the screen 1 that was open before
 */
async function openWait(by) {
  return call('write', 'openWait', () => [asId(by, 'by')]);
}

/**
 * The person went on to something else (Mark Attendance asks for a position too): nothing of
 * theirs waits for one any more. The `open` row stays, marked as left, and is used again when
 * the tile is opened next.
 * @param {string|number} by
 * @param {{screen?: number}} [o] `screen` = a message: the wait ends only when it is one of the
 *   tile's own (the ids `setUi` keeps as `s1`, also from before a restart).
 * @returns {Promise<true|number[]|false>} true; with `screen` the tile's messages, or false = that
 *   message is not the tile's and nothing was changed
 */
async function endWait(by, { screen = null } = {}) {
  return call('write', 'endWait', () => [asId(by, 'by'), screen === null ? null : wholeIn(screen, 1, Number.MAX_SAFE_INTEGER, 'screen')]);
}

/**
 * `📡 Share again`: a SAVED tag of `by` waits for a new position, and the
 * person's `open` row is deleted.
 * @returns {Promise<boolean>} false = not a saved tag of this person
 */
async function armPosition(id, by) {
  return call('write', 'armPosition', () => [tagId(id), asId(by, 'by')]);
}

/**
 * What a position message of this person would meet, WITHOUT taking it (so a
 * message nobody asked for is answered, or left alone, before its position is
 * read): `open` = the tile waits for one; `armedId` = the saved tag that waits
 * for a new one; `takenId` = the tag this very message made already;
 * `openedToday` = the person used the tile in the last 12 hours, or a saved tag
 * of theirs still waits for a new position (its half hour may be over), or the
 * tile still stands as they opened it (until the sweep takes its row). The
 * windows are `takePosition`'s: give both the same numbers.
 * @param {string|number} by
 * @param {{messageId?: number, replaceWindowMin?: number, openMaxHours?: number}} [o]
 * @returns {Promise<{open: boolean, armedId: number|null, takenId: number|null, openedToday: boolean}>}
 */
async function positionWait(by, o) {
  return call('read', 'positionWait', () => {
    const a = o || {};
    return [
      asId(by, 'by'),
      a.messageId === undefined || a.messageId === null ? null : wholeIn(a.messageId, 1, Number.MAX_SAFE_INTEGER, 'messageId'),
      numberIn(a.openMaxHours === undefined ? 24 : a.openMaxHours, 0, 1e6, 'openMaxHours') * 3600,
      numberIn(a.replaceWindowMin === undefined ? 30 : a.replaceWindowMin, 0, 1e6, 'replaceWindowMin') * 60,
    ];
  });
}

/**
 * A position message arrived. Decided in one transaction, in this order:
 * the same message was taken before → `{outcome:'duplicate', id, status}`;
 * a saved tag waits for a new position → `{outcome:'replaced', id}`;
 * the open row becomes the tag → `{outcome:'saved', id, ui}` (`ui` as the
 * open row had it); else `{outcome:'none', openedToday}`.
 * @param {{by, lat: number, lng: number, accuracy?: number|null, messageId: number,
 *          at: Date|string, replaceWindowMin?: number, openMaxHours?: number}} a
 */
async function takePosition(a) {
  return call('write', 'takePosition', () => {
    const o = a || {};
    return [{
      by: asId(o.by, 'by'),
      lat: coord(o.lat, 90, 'lat'),
      lng: coord(o.lng, 180, 'lng'),
      accuracy: accuracyOf(o.accuracy),
      messageId: wholeIn(o.messageId, 1, Number.MAX_SAFE_INTEGER, 'messageId'),
      at: timeOf(o.at, 'at'),
      windowSec: numberIn(o.replaceWindowMin === undefined ? 30 : o.replaceWindowMin, 0, 1e6, 'replaceWindowMin') * 60,
      openSec: numberIn(o.openMaxHours === undefined ? 24 : o.openMaxHours, 0, 1e6, 'openMaxHours') * 3600,
    }];
  });
}

/** @returns {Promise<object|null>} the tag view, or null */
async function get(id) {
  return call('read', 'get', () => [tagId(id)]);
}

/**
 * The ONLY reader of a position (for the map message).
 * @returns {Promise<{lat: number, lng: number, accuracy: number|null}|null>} null = no row, or no position
 */
async function positionOf(id) {
  return call('read', 'positionOf', () => [tagId(id)]);
}

/**
 * The OTHER approved or waiting tags of the same customer whose distance,
 * to the whole metre, is at most `withinM`; nearest first. The distance is
 * worked out inside the store: no coordinate leaves it.
 * @returns {Promise<Array<{id, m, status, by, at, placeName}>>} [] = no customer, or no position
 */
async function near(id, withinM) {
  return call('read', 'near', () => [tagId(id), numberIn(withinM, 0, 1e9, 'withinM')]);
}

/**
 * A person's tags, newest first.
 * @param {{statuses: string[], limit?: number, offset?: number}} o statuses out of
 *   saved / waiting / approved / rejected / removed
 * @returns {Promise<{rows: object[], total: number}>}
 */
async function mine(by, o) {
  return call('read', 'mine', () => {
    const a = o || {};
    if (!Array.isArray(a.statuses) || !a.statuses.length || a.statuses.some((s) => !LISTABLE.includes(s))) throw bad('statuses');
    const p = page(a, 'mine');
    return [asId(by, 'by'), [...new Set(a.statuses)], p.limit, p.offset];
  });
}

/** @returns {Promise<{saved, sendable, waiting, approved, rejected}>} a person's tags by status */
async function counts(by) {
  return call('read', 'counts', () => [asId(by, 'by')]);
}

/**
 * The tags that wait for an admin, OLDEST sent first.
 * @param {{limit?: number, offset?: number}} [o]
 * @returns {Promise<{rows: object[], total: number}>}
 */
async function waiting(o) {
  return call('read', 'waiting', () => { const p = page(o, 'waiting'); return [p.limit, p.offset]; });
}

/** @returns {Promise<number>} how many tags wait for an admin */
async function waitingCount() {
  return call('read', 'waitingCount', () => []);
}

/** @returns {Promise<Array<{by, n}>>} people with saved (unsent) tags, most first */
async function savedCounts() {
  return call('read', 'savedCounts', () => []);
}

/** @returns {Promise<Object<string, number>>} places per customer id (the view `shop_places`) */
async function placeCounts() {
  return call('read', 'placeCounts', () => []);
}

/**
 * A customer's places, oldest first.
 * @returns {Promise<Array<{id, placeName, categories, by, at, decidedBy, decidedAt, ownAdmin}>>}
 */
async function placesOf(customerId) {
  const id = typeof customerId === 'string' || typeof customerId === 'number' ? String(customerId).trim() : '';
  if (!id) {
    if (!available()) throw new ShopTagError('unavailable');
    return []; // no customer, no places
  }
  return call('read', 'placesOf', () => [textIn(id, CUSTOMER_ID_MAX, 'customerId')]);
}

/**
 * Places, ordered by the customer's name (capitals aside), then by id.
 * @param {{customerId?: string, category?: string, by?: string|number, limit?: number, offset?: number}} [o]
 *   each filter optional; `category` = a name inside the place's categories
 * @returns {Promise<{rows: object[], total: number}>} rows as `placesOf` plus customerId, customerName
 */
async function placesList(o) {
  return call('read', 'placesList', () => {
    const a = o || {};
    const opt = (v) => v !== undefined && v !== null && v !== '';
    const p = page(a, 'places');
    return [{
      customerId: opt(a.customerId) ? textIn(a.customerId, CUSTOMER_ID_MAX, 'customerId') : null,
      category: opt(a.category) ? textIn(a.category, NAME_MAX, 'category') : null,
      by: opt(a.by) ? asId(a.by, 'by') : null,
      limit: p.limit,
      offset: p.offset,
    }];
  });
}

/**
 * The places in figures, each list most first, then by name.
 * @returns {Promise<{total: number, byCustomer: Array, byCategory: Array, byPerson: Array}>}
 */
async function placeSummary() {
  return call('read', 'placeSummary', () => []);
}

/**
 * What the tick still owes: `waiting` = a waiting tag whose admins were not
 * told (or are marked as told for ten minutes with no message on record: the
 * bot stopped in between); `own` = an admin's own save the other admins were
 * not told of; `decided` = a decision its tagger was not told; `cardsLeft` = a
 * decided tag with messages still on record that nobody closed. Each only
 * after `graceSec`, oldest first, at most 50.
 * @param {{graceSec?: number}} [o]
 * @returns {Promise<{waiting: object[], own: object[], decided: object[], cardsLeft: object[]}>}
 */
async function owed(o) {
  return call('read', 'owed', () => [numberIn(o && o.graceSec !== undefined ? o.graceSec : 120, 0, 1e9, 'graceSec')]);
}

/** @returns {Promise<Array<{by, n, oldestId, oldestAt}>>} saved tags per person, the longest-waiting person first */
async function unsentByPerson() {
  return call('read', 'unsentByPerson', () => []);
}

/**
 * The rows of the sheet snapshot, by id, with NO position: every waiting and
 * approved tag; rejected and removed ones for `decidedDays` days. `nearM` /
 * `nearId` = the nearest other approved-or-waiting tag of the same customer
 * within `nearM` metres.
 * @param {{decidedDays?: number, nearM?: number}} [o]
 * @returns {Promise<object[]>}
 */
async function snapshotRows(o) {
  return call('read', 'snapshotRows', () => {
    const a = o || {};
    return [numberIn(a.decidedDays === undefined ? 30 : a.decidedDays, 0, 1e5, 'decidedDays'),
      numberIn(a.nearM === undefined ? 50 : a.nearM, 0, 1e9, 'nearM')];
  });
}

/** @returns {Promise<number>} the tags that were ever sent or saved as a place (not open, not saved) */
async function everSent() {
  return call('read', 'everSent', () => []);
}

/**
 * The tagger names the customer of a SAVED tag (a typed shop name is dropped).
 * @param {{customerId: string, customerName?: string}} c
 * @returns {Promise<boolean>}
 */
async function setCustomer(id, by, c) {
  return call('write', 'setCustomer', () => {
    const a = c || {};
    return [tagId(id), asId(by, 'by'), textIn(a.customerId, CUSTOMER_ID_MAX, 'customerId'), displayName(a.customerName, 'customerName')];
  });
}

/**
 * The tagger types a shop name on a SAVED tag (a customer is dropped).
 * @param {{shopName: string, shopKind: 'new'|'later'}} s
 * @returns {Promise<boolean>}
 */
async function setShop(id, by, s) {
  return call('write', 'setShop', () => {
    const a = s || {};
    if (!SHOP_KINDS.includes(a.shopKind)) throw bad('shopKind');
    return [tagId(id), asId(by, 'by'), textIn(a.shopName, SHOP_NAME_MAX, 'shopName'), a.shopKind];
  });
}

/**
 * The place's own name on a SAVED tag (at most 60 characters); '' or null clears it.
 * @returns {Promise<boolean>}
 */
async function setPlaceName(id, by, name) {
  return call('write', 'setPlaceName', () => {
    const blankName = name === null || name === undefined || (typeof name === 'string' && !name.trim());
    return [tagId(id), asId(by, 'by'), blankName ? null : textIn(name, PLACE_NAME_MAX, 'placeName')];
  });
}

/**
 * Store the category list the chips were first drawn from — only while the
 * SAVED tag has none. No rev bump.
 * @param {string[]} options 1..24 distinct names
 * @returns {Promise<boolean>}
 */
async function setOptions(id, by, options) {
  return call('write', 'setOptions', () => [tagId(id), asId(by, 'by'), names(options, 'options')]);
}

/**
 * Tick or untick one category on a SAVED tag (only a name of its stored list).
 * @returns {Promise<boolean>}
 */
async function toggleHint(id, by, name) {
  return call('write', 'toggleHint', () => [tagId(id), asId(by, 'by'), textIn(name, 200, 'name')]);
}

/**
 * Delete a SAVED tag of `by` (trail `deleted`). A sent tag is never deleted.
 * @returns {Promise<boolean>}
 */
async function del(id, by) {
  return call('write', 'del', () => [tagId(id), asId(by, 'by')]);
}

/**
 * Bookkeeping of message ids on a tag of ANY status: merged into `ui`; a key
 * given as null is removed. No rev bump. Never a position.
 * @param {object} patch
 * @returns {Promise<boolean>}
 */
async function setUi(id, patch) {
  return call('write', 'setUi', () => [tagId(id), uiPatch(patch)]);
}

/**
 * Send: saved → waiting (needs a customer or a shop name). The category list
 * is stored from `options` when the tag has none yet. Trail `sent`.
 * @param {string[]} options
 * @returns {Promise<boolean>}
 */
async function send(id, by, options) {
  return call('write', 'send', () => [tagId(id), asId(by, 'by'), names(options, 'options')]);
}

/**
 * Send every sendable saved tag of `by`, in one statement.
 * @returns {Promise<Array<{id, customerName, shopName}>>} what was sent, by id
 */
async function sendAll(by, options) {
  return call('write', 'sendAll', () => [asId(by, 'by'), names(options, 'options')]);
}

/**
 * An admin's own tag is saved as a place at once: saved → approved with
 * `ownAdmin`. Needs a customer and categories out of the tag's stored list.
 * (Who is an admin is the caller's check.)
 * @param {string[]} categories
 * @returns {Promise<boolean>}
 */
async function ownSave(id, admin, categories) {
  return call('write', 'ownSave', () => [tagId(id), asId(admin, 'admin'), picked(categories, 'categories')]);
}

/**
 * Name the customer of a WAITING tag — only while its customer is still the
 * one the namer's screen showed (`was`, or null for none). Trail `named`.
 * @param {{customerId: string, customerName?: string, was?: string|null}} c
 * @returns {Promise<boolean>}
 */
async function nameCustomer(id, who, c) {
  return call('write', 'name', () => {
    const a = c || {};
    const was = a.was === null || a.was === undefined || a.was === '' ? null : textIn(a.was, CUSTOMER_ID_MAX, 'was');
    return [tagId(id), asId(who, 'who'), textIn(a.customerId, CUSTOMER_ID_MAX, 'customerId'), displayName(a.customerName, 'customerName'), was];
  });
}

/**
 * An admin approves a WAITING tag as the card showed it (`rev`): never its
 * own tagger, never without a customer, only categories of its stored list.
 * @param {{rev: number, categories: string[]}} d
 * @returns {Promise<boolean>} false = somebody else decided, or the card is out of date
 */
async function approve(id, admin, d) {
  return call('write', 'approve', () => {
    const a = d || {};
    return [tagId(id), asId(admin, 'admin'), wholeIn(a.rev, 0, 2147483647, 'rev'), picked(a.categories, 'categories')];
  });
}

/**
 * An admin rejects a WAITING tag (never its own tagger). The position is
 * cleared in the same statement.
 * @param {string} reason 1..120 characters
 * @param {{rev?: number}} [o] `rev` = the tag as the admin read it: a tag that changed since is left alone
 * @returns {Promise<boolean>}
 */
async function reject(id, admin, reason, { rev = null } = {}) {
  return call('write', 'reject', () => [tagId(id), asId(admin, 'admin'), textIn(reason, REASON_MAX, 'reason'),
    rev === null ? null : wholeIn(rev, 0, 2147483647, 'rev')]);
}

/**
 * Remove a place: approved → removed.
 * @param {string} reason 1..120 characters
 * @returns {Promise<boolean>}
 */
async function remove(id, admin, reason) {
  return call('write', 'remove', () => [tagId(id), asId(admin, 'admin'), textIn(reason, REASON_MAX, 'reason')]);
}

/**
 * The tagger reminds the admins of a WAITING tag: at most once per `everyHours`.
 * @param {{everyHours?: number}} [o]
 * @returns {Promise<boolean>} true = this reminder is the one to send
 */
async function remind(id, by, o) {
  return call('write', 'remind', () => [tagId(id), asId(by, 'by'),
    numberIn(o && o.everyHours !== undefined ? o.everyHours : 20, 0, 1e6, 'everyHours') * 3600]);
}

/**
 * Give a reminder back that reached no admin: the tag says again when it was reminded before
 * (`was`: the time read before the tap, or null), so the person may try again.
 * @returns {Promise<boolean>}
 */
async function releaseRemind(id, by, was) {
  return call('write', 'releaseRemind', () => {
    const at = was === null || was === undefined ? null : new Date(was);
    if (at && !Number.isFinite(at.getTime())) throw bad('was');
    return [tagId(id), asId(by, 'by'), at ? at.toISOString() : null];
  });
}

/**
 * A customer was merged: every tag of `fromId`, whatever its status, follows
 * to `toId`. Trail `merged` per tag.
 * @returns {Promise<number>} the tags that moved
 */
async function reassignCustomer(fromId, toId, toName) {
  return call('write', 'reassignCustomer', () => {
    const from = textIn(fromId, CUSTOMER_ID_MAX, 'fromId');
    const to = textIn(toId, CUSTOMER_ID_MAX, 'toId');
    if (from === to) throw bad('toId');
    return [from, to, displayName(toName, 'toName')];
  });
}

/**
 * Record one admin's message about a tag, in ONE statement (never read, then write).
 * @param {{a: string|number, m: number, k: 'n'|'b'|'o'|'m'}} card admin, message id, kind
 *   (`n` the notice, `b` the one message about several tags, `o` the opened card, `m` the map)
 * @returns {Promise<boolean>}
 */
async function addAdminCard(id, card) {
  return call('write', 'addAdminCard', () => {
    const c = card || {};
    if (!CARD_KINDS.includes(c.k)) throw bad('card_k');
    return [tagId(id), { a: asId(c.a, 'card_a'), m: wholeIn(c.m, 1, Number.MAX_SAFE_INTEGER, 'card_m'), k: c.k }];
  });
}

/**
 * These admin messages of a tag are dealt with (closed, or gone): they leave the record, and only
 * they (one recorded meanwhile stays).
 * @param {number} id
 * @param {Array<{a, m, k}>} gone entries as `adminCards` gives them
 * @returns {Promise<boolean>}
 */
async function forgetAdminCards(id, gone) {
  return call('write', 'forgetAdminCards', () => {
    if (!Array.isArray(gone)) throw bad('cards');
    return [tagId(id), gone.map((c) => {
      if (!c || !CARD_KINDS.includes(c.k)) throw bad('card_k');
      return { a: asId(c.a, 'card_a'), m: wholeIn(c.m, 1, Number.MAX_SAFE_INTEGER, 'card_m'), k: c.k };
    })];
  });
}

/**
 * Claim "the admins are told" for these tags.
 * @param {number[]} ids
 * @returns {Promise<number[]>} the ids this call claimed (each can be claimed once)
 */
async function claimAdminsTold(ids) {
  return call('write', 'claimAdminsTold', () => [tagIds(ids)]);
}

/** Give such claims back (the notice could not be sent). @returns {Promise<number>} how many */
async function releaseAdminsTold(ids) {
  return call('write', 'releaseAdminsTold', () => [tagIds(ids)]);
}

/** Claim "the tagger is told" for one tag. @returns {Promise<boolean>} true = this call holds the claim */
async function claimTaggerTold(id) {
  return call('write', 'claimTaggerTold', () => [tagId(id)]);
}

/** Give that claim back. @returns {Promise<boolean>} */
async function releaseTaggerTold(id) {
  return call('write', 'releaseTaggerTold', () => [tagId(id)]);
}

/**
 * The sweep: SAVED tags older than `draftDays` days are deleted (trail
 * `swept`); `open` rows older than `openHours` hours are deleted. A sent tag
 * or a place is never deleted. Both limits are above zero (else `bad_input`).
 * @param {{draftDays?: number, openHours?: number}} [o]
 * @returns {Promise<{deleted: Array<{id, by, customerName, shopName, placeName, at}>, opened: number}>}
 */
async function sweep(o) {
  return call('write', 'sweep', () => {
    const a = o || {};
    const draftDays = numberIn(a.draftDays === undefined ? 14 : a.draftDays, 0, 1e5, 'draftDays');
    const openHours = numberIn(a.openHours === undefined ? 24 : a.openHours, 0, 1e6, 'openHours');
    // A limit of nothing would delete every draft there is: never what a caller means.
    if (!(draftDays > 0)) throw bad('draftDays');
    if (!(openHours > 0)) throw bad('openHours');
    return [draftDays, openHours];
  });
}

/* ── seams (tests) ─────────────────────────────────────────────────── */

/** Switch the in-memory twin on or off. Off empties it: no position stays in memory. */
function useMemory(on) {
  _useMemory = Boolean(on);
  if (!_useMemory) reset();
}

/** The twin only: both lists empty, the ids start at 1 again, no failure waits. */
function reset() {
  _rows = [];
  _events = [];
  _nextId = 1;
  _nextEventId = 1;
  _fail = null;
}

/** The twin's clock: a function that gives a Date, or null for the real one. */
function setNow(fn) {
  _clock = typeof fn === 'function' ? fn : null;
}

/**
 * The twin's next call that reaches the store throws `ShopTagError(kind)`;
 * with `landed` the write is applied first (an `unknown` that did land).
 * With `op` (an API name: 'send', 'approve' …) it waits for the next call of
 * THAT function and lets the calls before it through.
 * @param {string} kind
 * @param {{landed?: boolean, op?: string, code?: string, constraint?: string, down?: boolean}} [o]
 */
function failNext(kind, o = {}) {
  _fail = {
    kind: String(kind), landed: o.landed === true, op: o.op ? String(o.op) : '',
    code: o.code, constraint: o.constraint, down: o.down === true,
  };
}

/**
 * The column a time field is kept in: the column itself (`sent_at`), or the
 * tag view's name for it (`sentAt`; `at` is `tagged_at`). Throws for anything else.
 * @param {string} field
 * @returns {string}
 */
function timeField(field) {
  const f = String(field);
  const col = f === 'at' ? 'tagged_at'
    : (f === 'awaitingPosition' ? 'await_position_at' : f.replace(/[A-Z]/g, (c) => `_${c.toLowerCase()}`));
  if (!TIME_FIELDS.includes(col)) throw new Error(`shop tags: not a time field: ${f}`);
  return col;
}

/**
 * Move one time field of a twin row back by `msBack` (the sweep, the grace, the reminder).
 * @returns {boolean} false = no such row, or the field is empty
 */
function age(id, field, msBack) {
  const col = timeField(field);
  const row = rowOf(Number(id));
  if (!row || !given(row[col])) return false;
  row[col] = stamp(ms(row[col]) - Number(msBack));
  return true;
}

/** The trail, oldest first, as copies: [{ id, tagId, at, event, actor, detail }] (`tag_id` too). */
function events() {
  return _events.map((e) => ({ id: e.id, tagId: e.tag_id, tag_id: e.tag_id, at: e.at, event: e.event, actor: e.actor, detail: clone(e.detail) }));
}

/** The twin's raw rows, as copies, positions included: for tests only. */
function rows() {
  return _rows.map(clone);
}

/** The limits of a Postgres call (ms); a patch changes them, null puts the defaults back. Tests only. */
function limits(patch) {
  if (patch === null) _limits = { ...DEFAULT_LIMITS };
  else if (patch && typeof patch === 'object') {
    for (const k of Object.keys(DEFAULT_LIMITS)) {
      if (Number.isFinite(patch[k]) && patch[k] > 0) _limits[k] = Math.round(patch[k]);
    }
  }
  return { ..._limits };
}

module.exports = {
  available,
  openWait, endWait, armPosition, positionWait, takePosition,
  get, positionOf, near, mine, counts, waiting, waitingCount, savedCounts,
  placeCounts, placesOf, placesList, placeSummary, owed, unsentByPerson, snapshotRows, everSent,
  setCustomer, setShop, setPlaceName, setOptions, toggleHint, del, setUi,
  send, sendAll, ownSave, name: nameCustomer, approve, reject, remove, remind, releaseRemind, reassignCustomer,
  addAdminCard, forgetAdminCards, claimAdminsTold, releaseAdminsTold, claimTaggerTold, releaseTaggerTold,
  sweep,
  ShopTagError,
  _internals: {
    useMemory, reset, setNow, failNext, age, events, rows, limits, timeField,
    ShopTagError, checkRow, guardMove, checkEvent, asId,
    STATUSES, EVENTS, TIME_FIELDS, POSITION_KEYS, DEFAULT_LIMITS,
  },
};
