'use strict';
/**
 * TRF-25 (owner, 11/12-Dec-2026) — what a transfer is FOR, for WHOM and by
 * WHEN: "a transfer request needs to be raised from one warehouse to another
 * warehouse, citing the reason, like the customer is demanding the goods …
 * mentioning the customer who is already in the company's system (if not then
 * added), with the expected supply date."
 *
 * Every fact rides the transfer's own ApprovalQueue row (actionJSON). No
 * sheet, no column, nothing derived is stored: whether a transfer is late, on
 * time or still to come is worked out when a card is drawn.
 *
 *   purpose            { code: 'customer' } · { code: 'stock' } ·
 *                      { code: 'other', label } (a reason from Settings
 *                      TRANSFER_REASONS). ABSENT on a transfer raised before
 *                      TRF-25, with the valve off, or by Snap Sale's door:
 *                      such a row prints no line and finishes as it is.
 *   customer           the customer's name as the list had it when picked
 *   customerId         that customer's id. The id is the identity: a
 *                      customer is never matched by name.
 *   customerRequestId  the add_contact request a NEW customer waits on
 *   customerPending    { name, state: 'waiting' | 'refused' } — a new
 *                      customer an admin has not approved (yet)
 *   customerNamedBy / customerNamedAt   who named the customer after Send
 *   expectedOn         'YYYY-MM-DD': the day the customer expects the goods.
 *                      On time = every bale that was SENT has reached the
 *                      destination store by that day.
 *   (`duplicateOf`, since TRF-20, marks an order sent knowingly while the
 *   same goods were open on the same route: by an admin, or since TRF-25 by
 *   an employee for ANOTHER customer — see `secondOrder` below.)
 *
 * This module is PURE: it reads no sheet and no clock it was not handed
 * (`today` is the Lagos day, passed in or taken from dates.todayInLagos).
 * Every name it prints is escaped for Telegram's legacy Markdown — a customer
 * called `A_B Stores` must never make Telegram refuse the dispatcher's card.
 */
const fmtDate = require('../utils/formatDate');
const { todayInLagos } = require('../utils/dates');

const CUSTOMER = 'customer';
const STOCK = 'stock';
const OTHER = 'other';
const NAME_MAX = 80;
const LABEL_MAX = 40;
const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

const str = (v) => String(v == null ? '' : v).trim();
const idKey = (v) => str(v).toUpperCase();
/**
 * Telegram's legacy Markdown knows four special characters ( _ * ` [ ) and
 * honours a backslash before one of them only OUTSIDE an entity. Inside
 * *bold* or _italic_ every character is copied as it stands up to the
 * entity's own end mark: an escaped name inside bold shows its backslashes,
 * and a name that holds the end mark closes the entity early, leaves a second
 * one open, and Telegram refuses the whole message. So:
 *   md(text)     a text printed plain: the four characters escaped;
 *   bold(text)   raw between the stars; a text that holds a star is printed
 *                plain and escaped instead;
 *   italic(text) the same with the underscore.
 */
const md = (s) => String(s == null ? '' : s).replace(/([_*`[])/g, '\\$1');
const bold = (s) => { const t = String(s == null ? '' : s); if (!t) return ''; return t.includes('*') ? md(t) : `*${t}*`; };
const italic = (s) => { const t = String(s == null ? '' : s); if (!t) return ''; return t.includes('_') ? md(t) : `_${t}_`; };

/* ── days ──────────────────────────────────────────────────────────────── */

/** True for a real calendar day written YYYY-MM-DD. */
function isDay(v) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(str(v));
  if (!m) return false;
  const d = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3]));
  return d.getUTCFullYear() === +m[1] && d.getUTCMonth() === +m[2] - 1 && d.getUTCDate() === +m[3];
}
function utcOf(iso) { return Date.UTC(+iso.slice(0, 4), +iso.slice(5, 7) - 1, +iso.slice(8, 10)); }
/** Whole days since the epoch for a YYYY-MM-DD day (a difference of two is a count of days). */
function dayNo(iso) { return Math.round(utcOf(iso) / 86400000); }
function addDays(iso, n) { return new Date(utcOf(iso) + n * 86400000).toISOString().slice(0, 10); }
/** `14-Dec` of `2026-12-14`. */
function dayMonth(iso) { return fmtDate(iso).slice(0, 6); }
function weekday(iso) { return WEEKDAYS[new Date(utcOf(iso)).getUTCDay()]; }
/** The Lagos calendar day of a stored instant; '' when it cannot be read. */
function lagosDayOf(ts) {
  const s = str(ts);
  if (!s) return '';
  if (isDay(s)) return s;
  const inst = new Date(s);
  if (Number.isNaN(inst.getTime())) return '';
  try { return fmtDate.lagosDay(inst); } catch (_) { return ''; }
}
function todayOr(today) { return isDay(today) ? str(today) : todayInLagos(); }

/* ── the facts ─────────────────────────────────────────────────────────── */

/** The reasons listed in Settings TRANSFER_REASONS: one per line (or `;`). */
function reasonsFrom(raw) {
  const seen = new Set();
  const out = [];
  for (const part of str(raw).split(/[\n;]+/)) {
    const label = part.replace(/\s+/g, ' ').trim().slice(0, LABEL_MAX);
    const k = label.toLowerCase();
    if (!label || /^(0|off|none|no)$/.test(k) || seen.has(k)) continue;
    seen.add(k);
    out.push({ code: OTHER, label });
    if (out.length >= 6) break;
  }
  return out;
}

/** A reason as a line or a chip: its own sign when the label starts with one, else 📝. */
function reasonText(label) {
  const l = str(label);
  return /^[\p{L}\p{N}]/u.test(l) ? `📝 ${l}` : l;
}

/**
 * The fields a transfer may carry, cleaned. Anything else is dropped, and a
 * request with no purpose carries nothing (the rows raised before TRF-25).
 * @param {object} input a draft (the wizard's session) or a stored row
 * @returns {{purpose?:object, customer?:string, customerId?:string,
 *   customerRequestId?:string, customerPending?:object, expectedOn?:string}}
 */
function fieldsFrom(input) {
  const src = input || {};
  const p = src.purpose && typeof src.purpose === 'object' ? src.purpose : null;
  const code = p ? str(p.code).toLowerCase() : '';
  if (!code) return {};
  const out = {};
  if (code === CUSTOMER) {
    out.purpose = { code: CUSTOMER };
    const id = str(src.customerId);
    const name = str(src.customer);
    const pend = src.customerPending && typeof src.customerPending === 'object' ? src.customerPending : null;
    const req = str(src.customerRequestId);
    if (id && name) {
      out.customer = name.slice(0, NAME_MAX);
      out.customerId = id.slice(0, 40);
      if (req) out.customerRequestId = req.slice(0, 64);
    } else if (pend && str(pend.name) && req) {
      out.customerPending = { name: str(pend.name).slice(0, NAME_MAX), state: str(pend.state) === 'refused' ? 'refused' : 'waiting' };
      out.customerRequestId = req.slice(0, 64);
    }
    // neither: for a customer who is still to be named
  } else if (code === STOCK) {
    out.purpose = { code: STOCK };
  } else {
    const label = str(p.label).replace(/\s+/g, ' ').slice(0, LABEL_MAX);
    if (!label) return {};
    out.purpose = { code: OTHER, label };
  }
  if (isDay(src.expectedOn)) out.expectedOn = str(src.expectedOn);
  return out;
}

function purposeCode(aj) {
  const p = aj && aj.purpose;
  return p && typeof p === 'object' ? str(p.code).toLowerCase() : '';
}
/** True when the transfer was raised for a customer (named or not). */
function isForCustomer(aj) { return purposeCode(aj) === CUSTOMER; }
/** True when the row carries any TRF-25 fact (it then prints its lines). */
function hasFacts(aj) { return !!purposeCode(aj); }

/**
 * Where the customer of a transfer stands.
 * @returns {null|'named'|'waiting'|'refused'|'to_name'} null = not for a customer
 */
function customerState(aj) {
  if (!isForCustomer(aj)) return null;
  if (str(aj.customerId) && str(aj.customer)) return 'named';
  const pend = aj.customerPending;
  if (pend && typeof pend === 'object' && str(pend.name)) return str(pend.state) === 'refused' ? 'refused' : 'waiting';
  return 'to_name';
}
/** A customer may be named only while none is named: not named yet, or not approved. */
function canBeNamed(aj) {
  const s = customerState(aj);
  return s === 'to_name' || s === 'refused';
}

/* ── progress, from the row's own fields ───────────────────────────────── */

/**
 * What the row says about its own progress.
 *
 *   open       the row is still pending
 *   total      bales that were DISPATCHED (0 before the goods are on the road;
 *              a dispatch that waits for an admin has moved nothing)
 *   toCome     dispatched bales neither received nor reported received (a
 *              report that waits for an admin counts as arrived; a cancelled
 *              one does not)
 *   arrivedOn  the day of arrival: the last receipt report that stood, else
 *              the last receipt, else the Lagos day the row was closed
 *   arrived    every bale that was sent is here or reported here
 *
 * @param {{status?:string, resolvedAt?:string, actionJSON?:object}} row
 */
function progressOf(row) {
  const aj = (row && row.actionJSON) || {};
  const status = str(row && row.status).toLowerCase() || 'pending';
  const open = status === 'pending';
  const stage = str(aj.stage).toLowerCase();
  // TRF-26 — a load of complete bales and loose thans is counted in receipt
  // UNITS (its complete numbers and one `t#<i>` per line of loose thans); a
  // legacy row's units are its `bales`, as before.
  const transferUnits = require('./transferUnits');
  const bales = transferUnits.unitsOf(aj);
  const reports = Array.isArray(aj.receiptReports) ? aj.receiptReports.filter((r) => r && typeof r === 'object') : [];
  const receipts = Array.isArray(aj.receipts) ? aj.receipts.filter((r) => r && typeof r === 'object') : [];
  let total = 0;
  let toCome = 0;
  let toComeText = '';
  if (stage === 'in_transit' && bales.length) {
    total = bales.length;
    const got = new Set((Array.isArray(aj.receivedBales) ? aj.receivedBales : []).map(String));
    const waiting = reports.find((r) => Number(r.n) === Number(aj.pendingReceipt) && str(r.status) === 'pending');
    const reported = new Set(((waiting && Array.isArray(waiting.bales)) ? waiting.bales : []).map(String));
    const rest = open ? bales.filter((b) => !got.has(b) && !reported.has(b)) : [];
    toCome = rest.length;
    // TRF-26 — what is still to come of a load with loose thans: `2B + 6t`.
    if (rest.length && Array.isArray(aj.units) && transferUnits.carriesLoose(aj)) {
      toComeText = transferUnits.qtyText(transferUnits.unitCounts(aj, rest), { empty: '0B' });
    }
  }
  let arrivedOn = '';
  const stood = reports.filter((r) => ['confirmed', 'pending'].includes(str(r.status)) && isDay(r.on));
  if (stood.length) arrivedOn = str(stood[stood.length - 1].on);
  else if (receipts.length && isDay(receipts[receipts.length - 1].on)) arrivedOn = str(receipts[receipts.length - 1].on);
  else if (status === 'approved') arrivedOn = lagosDayOf(row && row.resolvedAt);
  const arrived = status === 'approved' || (open && total > 0 && toCome === 0);
  const out = { open, status, stage, total, toCome, arrivedOn, arrived };
  // TRF-26 — only a load with loose thans carries the words (a legacy row's
  // progress is the object it always was).
  if (toComeText) out.toComeText = toComeText;
  return out;
}

function verdict(expectedOn, arrivedOn) {
  const late = dayNo(arrivedOn) - dayNo(expectedOn);
  return late <= 0 ? ' · ✅ on time' : ` · ⚠️ ${late}d late`;
}

/**
 * The words after the date: ` · in 3d`, ` · tomorrow`, ` · today`,
 * ` · ⚠️ 2d late`, ` · 4 of 7 still to come · ⚠️ 2d late`, and once the goods
 * are here ` · ✅ on time` or ` · ⚠️ 2d late`. Empty for a row with no date,
 * and for a transfer that closed without arriving (declined, rejected).
 * @param {string} expectedOn
 * @param {string} today Lagos day
 * @param {object} [ctx] progressOf(row); absent = a draft that is not sent yet
 */
function dueWords(expectedOn, today, ctx = {}) {
  if (!isDay(expectedOn)) return '';
  const open = ctx.open !== false;
  if (!open) {
    if (ctx.status !== 'approved' || !isDay(ctx.arrivedOn)) return '';
    return verdict(expectedOn, ctx.arrivedOn);
  }
  const d = dayNo(expectedOn) - dayNo(todayOr(today));
  if (d === 0) return ' · today';
  if (d === 1) return ' · tomorrow';
  if (d > 1) return ` · in ${d}d`;
  // The day has passed. Everything that was sent is here (or reported here):
  // the transfer is judged by the day it arrived, and no longer counts days.
  if (ctx.arrived && isDay(ctx.arrivedOn)) return verdict(expectedOn, ctx.arrivedOn);
  if (ctx.toCome > 0 && ctx.toCome < ctx.total) {
    // TRF-26 — a load with loose thans says what is still to come in B + t.
    if (ctx.toComeText) return ` · ${ctx.toComeText} still to come · ⚠️ ${-d}d late`;
    return ` · ${ctx.toCome} of ${ctx.total} still to come · ⚠️ ${-d}d late`;
  }
  return ` · ⚠️ ${-d}d late`;
}

/**
 * Is an OPEN transfer late today?
 * @returns {{late:boolean, days:number}} days = how many days past the date
 */
function lateOf(row, today) {
  const aj = (row && row.actionJSON) || {};
  if (!isDay(aj.expectedOn)) return { late: false, days: 0 };
  const ctx = progressOf(row);
  if (!ctx.open) return { late: false, days: 0 };
  const d = dayNo(todayOr(today)) - dayNo(aj.expectedOn);
  if (d <= 0) return { late: false, days: 0 };
  if (ctx.arrived) return { late: false, days: 0 };
  return { late: true, days: d };
}

/* ── the lines ─────────────────────────────────────────────────────────── */

/**
 * The lines under the route on a card: the customer (one line, two while a
 * new customer waits or was not approved) and the date. Empty for a row
 * raised before TRF-25.
 *
 * @param {object} aj the transfer's actionJSON (or the wizard's draft)
 * @param {object} [o]
 * @param {string} [o.today]     Lagos day
 * @param {object} [o.ctx]       progressOf(row); absent for a draft
 * @param {boolean} [o.seesName] false for a reader who is not on the transfer
 *   and not an admin: the name is not printed (rule 19)
 * @param {boolean} [o.other]    with seesName false, on the card that refuses
 *   a second order: "For another customer"
 * @returns {string[]} Markdown lines
 */
function lines(aj, o = {}) {
  const a = aj || {};
  const out = [];
  const code = purposeCode(a);
  if (!code) return out;
  const seesName = o.seesName !== false;
  if (code === CUSTOMER) {
    const st = customerState(a);
    if (st === 'to_name') out.push('👤 For a customer · to be named');
    else if (!seesName) out.push(o.other ? '👤 For another customer' : '👤 For a customer');
    else if (st === 'named') out.push(`👤 For customer ${bold(a.customer)}`);
    else {
      out.push(`👤 For ${bold(a.customerPending.name)}`);
      out.push(st === 'refused' ? '⚠️ Not approved as a customer' : '🆕 New customer · waiting for approval');
    }
  } else if (code === STOCK) {
    out.push('🏬 Stock for the store');
  } else {
    out.push(md(reasonText(a.purpose.label)));
  }
  if (isDay(a.expectedOn)) out.push(`📅 Needed by *${fmtDate(a.expectedOn)}*${dueWords(a.expectedOn, o.today, o.ctx)}`);
  return out;
}

/** `lines` for a stored row: its own progress decides the words after the date. */
function linesOf(row, o = {}) {
  return lines((row && row.actionJSON) || {}, { ...o, ctx: progressOf(row) });
}

/**
 * The ONE short line a notice carries under its first line:
 * `👤 Sample Buyer Ltd · 📅 14-Dec · in 3d`. '' for a row with no fact.
 */
function short(aj, o = {}) {
  const a = aj || {};
  const code = purposeCode(a);
  if (!code) return '';
  const bits = [];
  if (code === CUSTOMER) {
    const st = customerState(a);
    if (st === 'to_name') bits.push('👤 customer to be named');
    else if (o.seesName === false) bits.push('👤 a customer');
    else if (st === 'named') bits.push(`👤 ${md(a.customer)}`);
    else if (st === 'refused') bits.push(`👤 ${md(a.customerPending.name)} · ⚠️ not approved`);
    else bits.push(`👤 ${md(a.customerPending.name)} 🆕`);
  } else if (code === STOCK) {
    bits.push('🏬 Stock for the store');
  } else {
    bits.push(md(reasonText(a.purpose.label)));
  }
  if (isDay(a.expectedOn)) bits.push(`📅 ${dayMonth(a.expectedOn)}${dueWords(a.expectedOn, o.today, o.ctx)}`);
  return bits.join(' · ');
}
function shortOf(row, o = {}) {
  return short((row && row.actionJSON) || {}, { ...o, ctx: progressOf(row) });
}

/**
 * What the waiting line of a LIST row gains: ` · 👤 by 14-Dec`,
 * ` · 👤 ⚠️ 2d late`, ` · by 18-Dec` (store stock with a date), ` · 👤` (a
 * customer and no date). It never carries the name: a list is open to
 * people who are not on the transfer.
 */
function tailOf(row, today) {
  const aj = (row && row.actionJSON) || {};
  if (!hasFacts(aj)) return '';
  const who = isForCustomer(aj) ? '👤 ' : '';
  if (!isDay(aj.expectedOn)) return who ? ' · 👤' : '';
  const late = lateOf(row, today);
  return late.late ? ` · ${who}⚠️ ${late.days}d late` : ` · ${who}by ${dayMonth(aj.expectedOn)}`;
}

/** The sentence under a RECEIVED notice of a transfer that was for a customer. */
function heldSentence(aj) {
  if (!isForCustomer(aj)) return '';
  return italic(`Nothing is held: the supply can be raised at ${str(aj && aj.to) || 'the store'} now.`);
}

/** Bales asked for, over every line. */
function askedCount(aj) {
  return (Array.isArray(aj && aj.lines) ? aj.lines : []).reduce((s, l) => s + (parseInt(l && l.qty, 10) || 0), 0);
}

/**
 * TRF-26 — the difference between a load logged the new way and its order,
 * when the transfer carries loose thans: `3B + 19t of 4B + 19t ordered`, ''
 * when they agree, null when the load is not such a load (today's words).
 * @param {object} a the actionJSON
 * @param {object[]} ds the dispatched lines (the load, or the parked package's)
 * @returns {string|null}
 */
function btDiff(a, ds) {
  const transferUnits = require('./transferUnits');
  if (!ds.some((d) => d && (d.thans !== undefined || d.reqThans !== undefined))) return null;
  // TRF-26 (last check, R3) — the one rule: loose thans, or a line beyond its order.
  if (!transferUnits.loadInBt({ ...a, dispatched: ds })) return null;
  if (!ds.some((d) => transferUnits.diffWords(d))) return '';
  const intOf = (v) => Math.max(0, parseInt(v, 10) || 0);
  const sent = { bales: 0, thans: 0 };
  const asked = { bales: 0, thans: 0 };
  for (const d of ds) {
    sent.bales += intOf(d && d.sent); sent.thans += intOf(d && d.thans);
    asked.bales += intOf(d && d.requested); asked.thans += intOf(d && d.reqThans);
  }
  const q = (c) => transferUnits.qtyText(c, { empty: '0B' });
  return `${q(sent)} of ${q(asked)} ordered`;
}

/**
 * A load that left short: `⚠️ 6 of 7 bales sent · 1 not sent`. '' when the
 * load is whole, or nothing was dispatched yet.
 */
function shortSentLine(aj) {
  const a = aj || {};
  const ds = Array.isArray(a.dispatched) ? a.dispatched : [];
  if (!ds.length) return '';
  // TRF-26 — a load with loose thans logged the new way is worded from the
  // difference with its order (less, more or another mix): `⚠️ sent 3B + 19t
  // of 4B + 19t ordered`. Any other load keeps today's words (section 6).
  const bt = btDiff(a, ds);
  if (bt !== null) return bt ? `⚠️ sent ${bt}` : '';
  const asked = ds.reduce((s, d) => s + (Number(d && d.requested) || 0), 0) || askedCount(a);
  const sent = ds.reduce((s, d) => s + (Number(d && d.sent) || 0), 0);
  if (!(asked > sent) || sent <= 0) return '';
  return `⚠️ ${sent} of ${asked} bales sent · ${asked - sent} not sent`;
}

/**
 * The same fact on the admins' approval card of a LOGGED dispatch, before
 * anything has moved: `⚠️ 6 of 7 bales logged · 1 short`. Counted from the
 * bales the dispatch actually resolved (`pendingDispatch.dispatched`), not
 * from the ticks: a tick that no longer matched live stock was dropped.
 * @param {object} aj a row at stage admin_review
 */
function shortLoggedLine(aj) {
  const a = aj || {};
  const pd = a.pendingDispatch && typeof a.pendingDispatch === 'object' ? a.pendingDispatch : null;
  // EDB-3 — an admin's direct dispatch parks its bales for the moment of its
  // flip (`direct`): that is not a package logged for the admins.
  if (!pd || pd.direct) return '';
  const ds = Array.isArray(pd.dispatched) ? pd.dispatched : null;
  // TRF-26 — as shortSentLine, for the package waiting for an admin.
  const bt = ds ? btDiff(a, ds) : null;
  if (bt !== null) return bt ? `⚠️ logged ${bt}` : '';
  const asked = ds ? (ds.reduce((s, d) => s + (Number(d && d.requested) || 0), 0) || askedCount(a)) : askedCount(a);
  let logged;
  if (ds) logged = ds.reduce((s, d) => s + (Number(d && d.sent) || 0), 0);
  else if (Array.isArray(pd.bales)) logged = pd.bales.length;
  else return '';
  if (!(asked > logged) || logged <= 0) return '';
  return `⚠️ ${logged} of ${asked} bales logged · ${asked - logged} short`;
}

/* ── the date step ─────────────────────────────────────────────────────── */

/**
 * The four one-tap days of the date step, each with its date.
 * @returns {Array<{k:number, iso:string, label:string}>}
 */
function quickDays(today) {
  const t = todayOr(today);
  const at = (n) => addDays(t, n);
  return [
    { k: 0, iso: at(0), label: `📅 Today (${fmtDate(at(0))})` },
    { k: 1, iso: at(1), label: `📅 Tomorrow (${fmtDate(at(1))})` },
    { k: 3, iso: at(3), label: `📅 In 3 days (${weekday(at(3))} ${fmtDate(at(3))})` },
    { k: 7, iso: at(7), label: `📅 In 1 week (${weekday(at(7))} ${fmtDate(at(7))})` },
  ];
}

/** A day the date step may take: today or later, at most `maxDays` ahead. */
function validExpected(iso, today, maxDays = 60) {
  if (!isDay(iso)) return false;
  const d = dayNo(str(iso)) - dayNo(todayOr(today));
  const max = Number.isFinite(Number(maxDays)) && Number(maxDays) > 0 ? Number(maxDays) : 60;
  return d >= 0 && d <= max;
}

/* ── the same goods twice (decision 2 b) ───────────────────────────────── */

/**
 * May an order be sent as a marked second order ⧉ while the same goods are
 * open on the same route, WITHOUT an admin? Only when it is for a customer on
 * the list, every open order of those goods is for a customer on the list,
 * and none of them is for the same customer.
 *
 * `shown` is the open order the refusing card shows: the one for the same
 * customer when there is one, else the oldest order that refuses, else the
 * oldest.
 *
 * @param {object} mine  the new order's fields
 * @param {Array<object>} twins every OPEN transfer of the same goods and
 *   route, oldest first (ApprovalQueue rows)
 * @param {(customerId:string)=>boolean} onList true for an ACTIVE customer of
 *   the Customers sheet at this moment
 * @returns {{allowed:boolean, shown:object|null, why:string}}
 */
function secondOrder(mine, twins, onList) {
  const open = (twins || []).filter(Boolean);
  if (!open.length) return { allowed: false, shown: null, why: 'no_open_order' };
  const listed = (aj) => customerState(aj) === 'named' && !!onList(str(aj.customerId));
  const me = listed(mine || {}) ? idKey(mine.customerId) : '';
  const same = me ? open.find((t) => customerState(t.actionJSON) === 'named' && idKey(t.actionJSON.customerId) === me) : null;
  if (same) return { allowed: false, shown: same, why: 'same_customer' };
  const refusers = open.filter((t) => !listed(t.actionJSON || {}));
  if (!me) return { allowed: false, shown: refusers[0] || open[0], why: 'not_for_a_listed_customer' };
  if (refusers.length) return { allowed: false, shown: refusers[0], why: 'open_order_not_for_a_listed_customer' };
  return { allowed: true, shown: open[0], why: '' };
}

/* ── who is on a transfer ──────────────────────────────────────────────── */

/** The three seats of a transfer: who raised it, who dispatches, who receives. */
function seatsOf(row) {
  const aj = (row && row.actionJSON) || {};
  return { requester: str(row && row.user), dispatcher: str(aj.dispatcher), receiver: str(aj.receiver) };
}
/** True when `userId` raised, dispatches or receives this transfer. */
function isOnTransfer(row, userId) {
  const u = str(userId);
  if (!u) return false;
  const s = seatsOf(row);
  return s.requester === u || s.dispatcher === u || s.receiver === u;
}

const MARKS = '_*`[';
const isWordChar = (ch) => !!ch && /[\p{L}\p{N}]/u.test(ch);

/**
 * A legacy-Markdown text the way Telegram reads it: the text a person SEES.
 * Outside an entity a backslash before _ * ` [ prints that character; inside
 * an entity (*bold*, _italic_, `code`, [link](url)) nothing is escaped and
 * characters are copied until the entity's own end character. An entity that
 * never ends makes Telegram refuse the whole message.
 *
 * Strict (the default) is exactly that: `ok` is false, and `text` the raw
 * text, when Telegram would refuse it. It is what a card's LENGTH is measured
 * on: Telegram counts the text it shows, not the marks.
 *
 * Lenient is for the plain copy that goes out when Telegram did refuse a
 * card: the text is read the same way, except that a `_` or `*` inside a
 * word (a name, an address) is a character, a mark that never ends is a
 * character too, and a link is written "text: url".
 * @param {string} text
 * @param {{lenient?:boolean}} [opts]
 * @returns {{text:string, ok:boolean}}
 */
function shown(text, { lenient = false } = {}) {
  const s = String(text == null ? '' : text);
  let out = '';
  let ok = true;
  let i = 0;
  const midWord = (at) => isWordChar(s[at - 1]) && isWordChar(s[at + 1]);
  const soft = (c) => lenient && (c === '_' || c === '*');
  while (i < s.length) {
    const c = s[i];
    if (c === '\\' && i + 1 < s.length && MARKS.includes(s[i + 1])) { out += s[i + 1]; i += 2; continue; }
    if (!MARKS.includes(c)) { out += c; i += 1; continue; }
    if (soft(c) && midWord(i)) { out += c; i += 1; continue; }
    const end = c === '[' ? ']' : c;
    let from = i + 1;
    let pre = false;
    if (c === '`' && s[from] === '`' && s[from + 1] === '`') { pre = true; from += 2; }
    let k = from;
    const isEnd = (at) => {
      if (s[at] !== end) return false;
      if (pre) return s[at + 1] === '`' && s[at + 2] === '`';
      return !(soft(c) && midWord(at));
    };
    while (k < s.length && !isEnd(k)) k += 1;
    if (k >= s.length) {
      // An entity that never ends.
      if (!lenient) return { text: s, ok: false };
      ok = false; out += c; i += 1;
      continue;
    }
    out += s.slice(from, k);
    i = k + (pre ? 3 : 1);
    if (c === '[' && s[i] === '(') {
      const close = s.indexOf(')', i);
      if (close === -1) { out += s.slice(i); i = s.length; } else {
        if (lenient) out += `: ${s.slice(i + 1, close)}`;
        i = close + 1;
      }
    }
  }
  return { text: out, ok };
}

/**
 * A legacy-Markdown text as plain words, for the copy that goes out when
 * Telegram refuses the Markdown: a link becomes "text: url", the bold, italic
 * and code marks go, and an escaped character loses its backslash. A name
 * printed inside bold keeps every character, and a `_` inside a word stays.
 */
function plain(text) {
  return shown(text, { lenient: true }).text;
}

module.exports = {
  plain, shown,
  CUSTOMER, STOCK, OTHER, NAME_MAX,
  isDay, dayNo, addDays, dayMonth, weekday, lagosDayOf,
  reasonsFrom, reasonText, fieldsFrom, purposeCode, isForCustomer, hasFacts, customerState, canBeNamed,
  progressOf, dueWords, lateOf,
  lines, linesOf, short, shortOf, tailOf, heldSentence, askedCount, shortSentLine, shortLoggedLine,
  quickDays, validExpected, secondOrder, seatsOf, isOnTransfer,
  md, bold, italic,
  _internals: { md, verdict },
};
