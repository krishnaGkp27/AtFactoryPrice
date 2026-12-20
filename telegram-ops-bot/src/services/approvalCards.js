/**
 * APU-1 — the single place approval-card content is built and request
 * attachments are forwarded to admins.
 *
 * Owner directive (18-Jul-2026): every approval rides one channel with the
 * same stages, and the approving admin must see the SAME detail level the
 * classic sale card established (customer + phone/address, salesperson,
 * canonical date, per-item lines with warehouse, totals, attached document
 * forwarded before the decision). See docs/AUDIT_APPROVALS_2026-07-18.md.
 *
 * Rules for builders here:
 *   - PLAIN TEXT ONLY. notifyAdminsApprovalRequest MarkdownV2-escapes the
 *     whole summary, so any '*'/'`' written here renders literally.
 *   - Render from the queued actionJSON wherever possible so the reminder
 *     sweep and the morning digest can rebuild the SAME card later from the
 *     sheet row alone (no session required).
 *   - Missing lookups (CRM, users) degrade silently to fewer lines — a card
 *     must never fail to render.
 */

'use strict';

const config = require('../config');
const logger = require('../utils/logger');
const usersRepository = require('../repositories/usersRepository');
const { fmtQty } = require('../utils/format');
const fmtDate = require('../utils/formatDate');
const { isNoShade, MIXED } = require('../utils/shadeWords');
const { fitLines } = require('../utils/textBudget');
// CUR-1 — every money figure on a card states its side (BUSINESS_RULES §17).
// This file is SIDE B throughout: the sale, return-credit, customer-payment-IN,
// credit-limit and "Owes" lines are the printed output of approvals that
// write the Inventory sheet or the customer ledger — bare, no symbol. The
// one side-A row that reaches this file (PAY-1 `request_payment`, money
// LEAVING the office) is delegated to paymentCards, which prints its own ₦.
const money = require('../utils/money');

/**
 * Resolve a Telegram user id to a human-readable display name.
 *
 * Sources, in order (owner 19-Jul: "everything human-readable"):
 *   1. Users sheet (user_id → name) — staff added via the bot.
 *   2. PendingUsers sheet — people who /start-ed but were never onboarded.
 *   3. Telegram itself via bot.getChat — works for ANYONE who has messaged
 *      the bot, including env-ADMIN_IDS admins who predate the Users sheet
 *      and therefore have no row in it (the exact case behind raw ids
 *      appearing on digest cards). Pass `bot` whenever you have one.
 *   4. The raw id, only when every source comes up empty.
 * Results are cached ~10 min so list renders don't hammer Sheets/Telegram.
 *
 * APR-NAME (19-Dec-2026). The cache keeps HOW a name was found, and whether
 * Telegram was asked. Before this it kept only the text: the approval
 * executor stamps the Approver cell through this lookup with no bot, so the
 * bare id of an admin who has no Users row was cached as their "name" for ten
 * minutes, and the card built a moment later WITH the bot never reached
 * Telegram: an admin with no row on the Users sheet was printed, and stored,
 * as a ten-digit number.
 */
const _nameCache = new Map(); // id → { name, source, triedBot, at }
const _nameAsks = new Map(); // `${id}|bot` / `${id}|nobot` → the lookup under way
let _pendingMemo = null; // { at, rows: Promise } — the PendingUsers rows, kept a few seconds
const PENDING_MEMO_MS = 5 * 1000;
const NAME_CACHE_TTL_MS = 10 * 60 * 1000;
/** "No name" from a lookup that DID ask Telegram is believed only this long. */
const NAME_MISS_TTL_MS = 60 * 1000;
/** Only an id made of digits is put to Telegram (a script's `drive-import` is not a chat). */
const TELEGRAM_ID_RE = /^\d{1,16}$/;
/**
 * How long a name lookup waits for Telegram. The approval executor stamps the
 * Approver cell through this lookup: a slow Telegram answer must never hold
 * up the write that closes a request. Past it the lookup answers "no name"
 * (the number is printed) and the next reader asks again within a minute.
 */
const NAME_ASK_MS = 3000;
let _nameAskMs = NAME_ASK_MS;

/**
 * The promise's answer, or a rejection once `ms` have passed. The timer is
 * cleared either way; it is not unref'd, so a wait that is the only thing
 * left still ends with its rejection.
 */
function withinMs(promise, ms) {
  let timer = null;
  const late = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(`no answer within ${ms} ms`)), ms);
  });
  return Promise.race([Promise.resolve(promise), late]).finally(() => clearTimeout(timer));
}

/**
 * LBL-1 (owner, 07-Aug-2026) — the owner's vocabulary for action codes, in
 * ONE place. "Sale bundle is not actually a bundle. It is a bale. A bale
 * means a package." The queue keeps the internal codes (they are stamped on
 * every pending row and locked into the approval policy — renaming them
 * would orphan history); only the words humans read change. Every surface
 * that shows an action name (inbox chips, generic cards, the reminder
 * sweep, the morning digest, the dual-admin notice) must come through here.
 */
const ACTION_LABELS = {
  // TRM-1 — the card must say what is being signed: arming a task's
  // automatic reminders, not "task reminder enable".
  task_reminder_enable: '🔁 arm task reminders',
  // BKP-3 — what the second admin signs: the release of the backup files.
  release_backup: '💾 backup on demand',
  // CAT-E1 — counts and customer lines entered by an employee.
  catalog_entry: '📥 catalogue entry',
  // EDB-3 — the numbers of two bales exchanged on the stock sheet.
  switch_bales: 'bale switch',
  // EDB-4 — the sales entered on one bale moved to the bale they left from.
  move_bale_sales: 'sale correction',
  sale_bundle: 'sale bale',
  revert_sale_bundle: 'revert sale bale',
  sell_package: 'sell bale',
  return_package: 'return bale',
  // RET-4 — the multi-than return card; the tile says ↩️ Return goods.
  return_thans: 'return goods',
  return_bundle: 'return goods',
  transfer_package: 'transfer bale',
  // WH-R1 — a warehouse taken out of new work, and brought back.
  remove_warehouse: '➖ remove warehouse',
  restore_warehouse: '↩️ restore warehouse',
};

/** Human words for an internal action code. */
function actionLabel(action) {
  const a = String(action || 'action');
  return ACTION_LABELS[a] || a.replace(/_/g, ' ');
}

/**
 * APR-NAME — who a Telegram id is, and where the name comes from.
 * `source` is 'users' (the Users sheet: the company's own record), 'pending'
 * (PendingUsers: what the person's Telegram profile said when they pressed
 * Start), 'telegram' (the profile name, asked now) or 'none'.
 * Never throws; a source that cannot be read is passed over.
 * @param {string|number} userId
 * @param {object} [bot] pass it whenever there is one: without it Telegram is not asked
 * @returns {Promise<{id:string, name:string, source:'users'|'pending'|'telegram'|'none'}>}
 */
async function lookupUser(userId, bot) {
  const key = String(userId || '').trim();
  if (!key) return { id: '', name: '', source: 'none' };
  const canAsk = !!bot && typeof bot.getChat === 'function' && TELEGRAM_ID_RE.test(key);
  const hit = _nameCache.get(key);
  if (hit) {
    const miss = hit.source === 'none';
    const ttl = miss && hit.triedBot ? NAME_MISS_TTL_MS : NAME_CACHE_TTL_MS;
    const fresh = Date.now() - hit.at < ttl;
    // A "no name" answer found WITHOUT Telegram is no answer for a caller
    // who can ask Telegram.
    if (fresh && !(miss && !hit.triedBot && canAsk)) return { id: key, name: hit.name, source: hit.source };
  }
  // One lookup per id at a time: a list that names the same person on eight
  // rows asks the sheets and Telegram once.
  const flight = `${key}|${canAsk ? 'bot' : 'nobot'}`;
  const underWay = _nameAsks.get(flight);
  if (underWay) return underWay;
  const asking = lookupUserNow(key, bot, canAsk).finally(() => { _nameAsks.delete(flight); });
  _nameAsks.set(flight, asking);
  return asking;
}

/** The lookup itself (lookupUser has answered from the cache where it could). Never throws. */
async function lookupUserNow(key, bot, canAsk) {
  let name = '';
  let source = 'none';
  let triedBot = false;
  try {
    const u = await usersRepository.findByUserId(key);
    if (u && u.name) { name = String(u.name); source = 'users'; }
  } catch (_) { /* next source */ }
  if (!name) {
    try {
      const rows = await pendingRowsSoon();
      const p = (rows || []).find((r) => String(r.telegram_id) === key);
      if (p) name = [p.first_name, p.last_name].filter(Boolean).join(' ') || (p.username ? `@${p.username}` : '');
      if (name) source = 'pending';
    } catch (_) { /* next source */ }
  }
  if (!name && canAsk) {
    triedBot = true;
    try {
      const c = await withinMs(bot.getChat(key), _nameAskMs);
      name = (c && ([c.first_name, c.last_name].filter(Boolean).join(' ') || (c.username ? `@${c.username}` : ''))) || '';
      if (name) source = 'telegram';
    } catch (_) { /* never messaged the bot, or Telegram did not answer in time */ }
  }
  // Two lookups of one id can be under way together, one with a bot and one
  // without. A "no name" found WITHOUT asking Telegram never replaces what
  // the other found meanwhile (a name, or a "no name" that did ask Telegram):
  // it would hide that answer from every caller without a bot.
  const now = Date.now();
  const held = _nameCache.get(key);
  if (!name && !triedBot && held) {
    const ttl = held.source === 'none' ? (held.triedBot ? NAME_MISS_TTL_MS : 0) : NAME_CACHE_TTL_MS;
    if (now - held.at < ttl) return { id: key, name: held.name, source: held.source };
  }
  _nameCache.set(key, { name, source, triedBot, at: now });
  return { id: key, name, source };
}

/**
 * The PendingUsers rows, read at most once in PENDING_MEMO_MS. That sheet
 * has no cache of its own, and a screen that names several people who are
 * not on the Users sheet would otherwise read it once for each of them.
 */
function pendingRowsSoon() {
  const now = Date.now();
  if (_pendingMemo && now - _pendingMemo.at < PENDING_MEMO_MS) return _pendingMemo.rows;
  const rows = Promise.resolve().then(() => require('../repositories/pendingUsersRepository').getAll());
  const memo = { at: now, rows };
  _pendingMemo = memo;
  rows.catch(() => { if (_pendingMemo === memo) _pendingMemo = null; }); // a failed read is not kept
  return rows;
}

/**
 * APR-NAME — an APPROVER as cards and records print them: the Users-sheet
 * name alone; else the name the person gave Telegram WITH the number beside
 * it (a profile name is chosen by its holder, so it never stands alone on a
 * record of who approved); else the number.
 * @param {{id:string, name:string, source:string}} who from lookupUser
 * @returns {string}
 */
function approverText(who) {
  if (!who || !who.id) return '';
  if (!who.name) return who.id;
  return who.source === 'users' ? who.name : `${who.name} (${who.id})`;
}

/**
 * A person's name for a card. `opts.approver` asks for the approver form
 * (approverText); without it the text is what it always was: the name, else
 * the id, and 'Unknown' for no id at all.
 * @param {string|number} userId
 * @param {object} [bot]
 * @param {{approver?:boolean}} [opts]
 */
async function resolveUserLabel(userId, bot, opts) {
  const key = String(userId || '').trim();
  if (!key) return 'Unknown';
  const who = await lookupUser(key, bot);
  if (opts && opts.approver) return approverText(who);
  return who.name || key;
}

/** Test hook — clear the name cache. */
function _resetNameCacheForTests() { _nameCache.clear(); _nameAsks.clear(); _pendingMemo = null; }

/** Test hook: how long a lookup waits for Telegram (no argument = the real wait). Returns the wait now in force. */
function _setNameAskMsForTests(ms) { _nameAskMs = Number(ms) > 0 ? Number(ms) : NAME_ASK_MS; return _nameAskMs; }

/** Best-effort CRM enrichment — returns { phone, address } or {}. */
async function customerContact(customerName) {
  try {
    const crmService = require('./crmService');
    const cust = await crmService.getCustomer(customerName);
    if (cust) return { phone: cust.phone || '', address: cust.address || '' };
  } catch (_) { /* CRM down ≠ no card */ }
  return {};
}

/**
 * Gold-standard sale card (shape of the classic Sell Bale card,
 * telegramController ~6140-6220).
 *
 * @param {object} p
 * @param {string} p.headline       e.g. 'Sale · Snap'
 * @param {string} p.customer
 * @param {string} [p.salesPerson]
 * @param {string} [p.paymentMode]
 * @param {string} [p.salesDate]    raw; canonicalized via fmtDate
 * @param {Array<{packageNo:string,design:string,shade?:string,thans?:number,yards?:number,warehouse?:string}>} p.items
 * @param {boolean} [p.docAttached]
 * @param {string}  [p.docLabel]    default 'Sales bill'
 */
/**
 * CARD-2 (owner 22-Jul): canonical item order for every sale card —
 * design first, then shade, then bale number (all numeric-aware), so
 * mixed batches read grouped instead of pick order.
 */
function sortSaleItems(items) {
  const cmp = (a, b) => String(a ?? '').localeCompare(String(b ?? ''), 'en', { numeric: true });
  return [...(items || [])].sort((a, b) =>
    cmp(a.design, b.design) || cmp(a.shade, b.shade) || cmp(a.packageNo, b.packageNo));
}

/**
 * CARD-3 (owner, 10-Aug-2026) — "I cannot see the details properly … there
 * is repetition of words like 'shade', 'bale', 'than'. Make it elegant and
 * short."
 *
 * The old card wrote the three nouns once per LINE. A five-than Kano sale
 * printed "Bale" five times, "Than" five times and "thans" six times, and
 * the numbers that matter drowned in them. CARD-3 states each noun exactly
 * once — in a key line at the foot — and writes the goods in the same
 * grammar Abdul already types (`bale/than`, `#shade`):
 *
 *   🧾 Sale · Kano office
 *   👤 set at approval
 *   🧑 Abdul · 📅 09-Aug-2026
 *   📎 Sales bill
 *
 *   🧵 77014 · Cashmere — 3t · 90 yd
 *     #11 → 1100/1 · 1091/2
 *     #14 → 1082/1
 *   🧵 77020 — 2t · 60 yd
 *     #03 → 1122/1 · 1113/1
 *
 *   Σ 5t · 150 yd
 *   (bale/than · #shade)
 *
 * CARD-5 (owner, 29-Aug-2026: a Kano than sale read "Σ 28 than · 842 yd ·
 * 7 bale" — "it doesn't make sense here since the bale gets already open
 * and we supply in thans") — the tallies speak each item's OWN packaging,
 * in the rule-6c grammar (unitDisplayService.formatCounts): a than item
 * counts thans, a whole-bale item counts its printed number as one B.
 * "Σ 28t · 842 yd" than-only · "Σ 7B · 1,470 yd" whole-bale ·
 * "Σ 4B + 8t · 962 yd" mixed. A whole bale's internal than count is the
 * bale's business, not the tally's; bale NUMBERS stay in the shade lines.
 *
 * Nothing is dropped: every fact the SAB-1/APF-1/CARD-2 card carried is
 * still here (design, category, shade, bale, than, yards, warehouse,
 * salesperson, date, payment, doc, no-stock warnings) — only the words
 * around them are gone. Warnings stay in full sentences: an exception is
 * the one thing that must never be terse.
 */

/**
 * CARD-6 (owner, 09/10-Oct-2026, from a screenshot of the inbox card: "I
 * cannot see it in a proper format … reframe the layout in a more elegant
 * manner"; then "the shade … doesn't show the colour"; "no need to mention
 * the label, like cashmira"; "remove this button chips"; and the two
 * redundancies he asked me to find — the bill announced twice, the
 * salesperson named twice).
 *
 * The CARD-3 grammar above packed three bales on a line, so a phone wrapped
 * them mid-number, and its `@Lagos` / `#1` tokens were rendered by Telegram
 * as blue tappable links — most of why the card looked broken. CARD-6 keeps
 * every fact and lays them out one per line, in words:
 *
 *   🧾 Sale · 5B · 718 yd
 *   📅 07-Oct-2026
 *
 *   9045
 *    1 - Dark Brown
 *     1148 · 150 yd · IDUMOTA
 *     6487 · 150 yd · Lagos
 *    Shade 3
 *     6495 · 150 yd · Lagos
 *
 *  - the tally ONCE, on the first line (a design line carries its own only
 *    when the sale has several designs); the Σ line and the legend are gone;
 *  - one bale per line: number (a than item as `1100/1`, the owner's own
 *    typed grammar), its yards, and its store only when the sale ships
 *    from more than one place; never `×N` and never `@`; since SELL-T3e a
 *    bale the seller loaded whole (`p.wholeBales`) is one line and one B
 *    even though the request carries its thans (`foldWholeBales`);
 *  - the shade heading carries the catalogue COLOUR — `1 - Dark Brown`, the
 *    form the cart block and Check Stock use — from the design's active
 *    DesignAssets entry (the sale's container first, else the newest);
 *    no name on file reads `Shade 3`, never a guess; no `#`;
 *  - no category label (`· Cashmere`) — the design number is enough;
 *  - no `👤 set at approval` — the customer line appears once there IS a
 *    customer; no `📎` line — the 📄 button (inbox) or the forwarded file
 *    (DM) already says a bill is attached;
 *  - `🧑 <salesperson>` only when it is NOT the requester the footer already
 *    names (`p.requester`, passed by the inbox); without a requester to
 *    compare against the line prints as before.
 *
 * Warnings keep their full sentences at the foot; a sold-already bale keeps
 * its ⚠️ on its own line. CARD-5's tally rule (each item's OWN packaging:
 * a than item counts t, a whole-bale item counts its printed number as B)
 * is unchanged — only the words around the numbers moved.
 */

/** One item as a token: `1100/1` for a than, the bare number for a bale. */
function itemToken(it) {
  const pkg = String(it.packageNo ?? '?');
  return it.type === 'than' && it.thanNo ? `${pkg}/${it.thanNo}` : pkg;
}

/**
 * CARD-6 — the catalogue colour of each shade of a design, keyed by shade
 * number as a string. The sale's container picks the entry when known (the
 * shade picker's rule, CAT-C1), else the newest active, else the latest of
 * any status. Every failure is an empty map: the heading then reads
 * `Shade N` — a missing name is never guessed.
 */
async function shadeNamesFor(design, arrivalBatch) {
  try {
    const repo = require('../repositories/designAssetsRepository');
    const asset = (arrivalBatch ? await repo.findActive(design, arrivalBatch) : null)
      || await repo.findActive(design)
      || await repo.findLatest(design);
    return require('../utils/shadeButtons').buildShadeNameMap(asset);
  } catch (_) { return new Map(); }
}

/** `01 - Black` when the catalogue names it (shade `01` matches entry 1), else `Shade 01`. */
function shadeHeading(sh, names) {
  const n = Number(sh);
  const name = names.get(sh) || (Number.isFinite(n) ? names.get(String(n)) : '');
  return name ? `${sh} - ${name}` : `Shade ${sh}`;
}

/**
 * SELL-T3e (owner's go, 04-Nov-2026 — Abdul's 10-bale line came back as
 * 50 than lines and `50t`): a bale the seller loaded WHOLE — a bare typed
 * number (SELL-T3c/d) or 📦 Take whole bale — prints as ONE line and counts
 * as a bale, the way the Sell Bale door always printed it. The request
 * still carries every than (the executor sells row by row); this folds
 * them for the eye only. A bale with any than flagged (no stock, its own
 * half-done run) or with no resolved design stays than by than, so the ⚠️
 * sits on the exact than. The folded line keeps the bale's number, so the
 * VRF-5 ✅ / 🔴 marks land on it as before.
 * @param {Array<object>} items  card items (enriched)
 * @param {Array<string>} [wholeBales]  bale numbers loaded whole, still whole at submit
 */
function foldWholeBales(items, wholeBales) {
  const whole = new Set((Array.isArray(wholeBales) ? wholeBales : []).map((n) => String(n ?? '').trim()).filter(Boolean));
  if (!whole.size) return items;
  const byPkg = new Map();
  for (const it of items || []) {
    const pkg = String(it.packageNo ?? '').trim();
    if (!whole.has(pkg)) continue;
    if (!byPkg.has(pkg)) byPkg.set(pkg, []);
    byPkg.get(pkg).push(it);
  }
  const foldable = new Set();
  for (const [pkg, group] of byPkg) {
    if (group.every((it) => it.type === 'than' && it.design && !it.noStock)) foldable.add(pkg);
  }
  if (!foldable.size) return items;
  const out = [];
  const done = new Set();
  for (const it of items) {
    const pkg = String(it.packageNo ?? '').trim();
    if (!foldable.has(pkg)) { out.push(it); continue; }
    if (done.has(pkg)) continue;
    done.add(pkg);
    const group = byPkg.get(pkg);
    out.push({
      ...it, type: 'bale', thanNo: undefined, thans: group.length,
      yards: group.reduce((s, x) => s + (Number(x.yards) || 0), 0),
    });
  }
  return out;
}

async function buildSaleCard(p) {
  const items = sortSaleItems(foldWholeBales(p.items, p.wholeBales));
  // The store is a header fact when the whole request ships from one place;
  // a mixed request keeps it per line so no bale is mis-attributed.
  const stores = [...new Set(items.map((it) => String(it.warehouse || '')).filter(Boolean))];
  const oneStore = stores.length === 1 ? stores[0] : '';

  const { formatCounts } = require('./unitDisplayService');
  // CARD-5 — an item's own packaging decides its unit: type 'than' counts
  // thans (a thin, unenriched than item still counts as 1); anything else
  // is a whole bale and counts DISTINCT printed numbers, so a five-than
  // sale out of three bales can never read "5 bale".
  const thanCount = (arr) => arr.reduce(
    (s, x) => s + (x.type === 'than' ? (Number(x.thans) || 1) : 0), 0);
  const baleCount = (arr) => new Set(arr.filter((x) => x.type !== 'than')
    .map((x) => String(x.packageNo ?? ''))).size;
  const yardsOf = (arr) => arr.reduce((s, x) => s + (Number(x.yards) || 0), 0);
  const tallyOf = (arr) => {
    const y = yardsOf(arr);
    return [formatCounts({ bales: baleCount(arr), thans: thanCount(arr) }), y ? `${fmtQty(y)} yd` : '']
      .filter(Boolean).join(' · ');
  };

  let text = [`🧾 ${p.headline || 'Sale'}`, oneStore, tallyOf(items)].filter(Boolean).join(' · ');
  if (p.customer) {
    text += `\n👤 ${p.customer}`;
    const contact = await customerContact(p.customer);
    const who = [contact.phone, contact.address].filter(Boolean).join(' · ');
    if (who) text += `\n   ${who}`;
  }
  const norm = (v) => String(v || '').trim().toLowerCase();
  const meta = [];
  if (p.salesPerson && !(p.requester && norm(p.requester) === norm(p.salesPerson))) meta.push(`🧑 ${p.salesPerson}`);
  if (p.salesDate) meta.push(`📅 ${fmtDate(p.salesDate)}`);
  if (p.paymentMode) meta.push(`💳 ${p.paymentMode}`);
  if (meta.length) text += `\n${meta.join(' · ')}`;

  // APF-1 / §2 — an item with no design heads no design group, and the
  // two causes are DIFFERENT facts that must not share a heading: "no live
  // rows at all" is sold-already / unknown-number (a warning), while "one
  // number living under two designs" is merely unknown — never guessed.
  const groupKey = (it) => (it.design ? `d:${it.design}` : (it.noStock ? 'gone' : 'unknown'));
  const groupKeys = [...new Set(items.map(groupKey))];
  const several = groupKeys.length > 1;
  // VRF-5 — the bill's order and the per-line ✅ / 🔴 from the saved check.
  const marks = billMarks(p.docVerify, p.marksOffAbovePct);
  // CARD-7 (owner, 19-Oct-2026: "I also want a serial number") — one running
  // count down the card across every group, single digits padded with a
  // figure space so the dots line up under a two-digit count.
  const width = String(items.length).length;
  let serial = 0;
  const serialOf = () => `${String(++serial).padStart(width, '\u2007')}. `;
  let first = true;
  for (const gk of groupKeys) {
    const dKey = gk.startsWith('d:') ? gk.slice(2) : '';
    const group = items.filter((x) => groupKey(x) === gk);
    let head;
    if (dKey) {
      const tally = several ? tallyOf(group) : '';
      head = tally ? `${dKey} · ${tally}` : dKey;
    } else if (p.decided) {
      // FIX-INBOX — a record judges nothing: a number it cannot describe
      // stands bare, under no heading that claims something about stock.
      head = '';
    } else if (gk === 'gone') {
      head = '⚠️ no available stock (sold already, or unknown number)';
    } else {
      head = 'not resolved — this number lives under more than one design';
    }
    text += head ? `${first ? '\n\n' : '\n'}${head}` : '\n';
    first = false;
    const batches = [...new Set(group.map((x) => String(x.arrivalBatch || '')).filter(Boolean))];
    const names = dKey ? await shadeNamesFor(dKey, batches.length === 1 ? batches[0] : '') : new Map();
    const shades = [...new Set(group.map((x) => String(x.shade ?? '')))];
    for (const sh of shades) {
      if (sh) text += `\n ${shadeHeading(sh, names)}`;
      // VRF-5 — matched bales as the bill lists them; the rest (a bale the
      // bill does not carry, a loose than) after, in their existing order.
      const ordered = group.filter((x) => String(x.shade ?? '') === sh)
        .map((it, i) => ({ it, i, pos: marks.posOf(it.packageNo) }))
        .sort((a, b) => (a.pos - b.pos) || (a.i - b.i))
        .map((x) => x.it);
      for (const it of ordered) {
        const parts = [itemToken(it)];
        if (Number(it.yards) > 0) parts.push(`${fmtQty(it.yards)} yd`);
        if (!oneStore && it.warehouse) parts.push(String(it.warehouse));
        text += `\n  ${serialOf()}${parts.join(' · ')}${it.noStock ? ' ⚠️' : ''}${marks.markOf(it.packageNo)}`;
      }
    }
  }

  const foot = [];
  const noStock = items.filter((it) => it.noStock).length;
  const ownSale = items.filter((it) => it.noStock && it.ownSale).length;
  if (noStock && ownSale === noStock) {
    // QTA-2 — every ⚠️ item is this request's own earlier, half-done run.
    foot.push(`⚠️ ${noStock} of ${items.length} item(s) marked ⚠️ are sold to ${p.customer || 'this customer'}`
      + `${p.salesDate ? ` on ${fmtDate(p.salesDate)}` : ''} — this request's own half-done run. Approve restarts it: they are put back and the whole request is sold afresh; nothing is charged twice (a than another approved sale covers is refused as a duplicate).`);
  } else if (noStock && noStock === items.length) {
    foot.push('🚨 NOTHING in this request is available — it may already be executed, or duplicate another sale. Approving will NOT sell or charge anything.');
  } else if (noStock) {
    foot.push(`⚠️ ${noStock} of ${items.length} item(s) marked ⚠️ have no available stock — check before approving.`
      + (ownSale ? ` ${ownSale} of them are this request's own half-done run: put back and sold afresh on Approve.` : ''));
  }
  // CARD-4 (owner 23-Aug) — the backdated banner belongs to the SHARED
  // builder, not to each door. Every sale path used to word it its own way
  // (or prepend it), so the same fact read three different ways depending
  // on which tile the seller used.
  if (p.backdated) {
    const d = Number(p.daysBack) || 0;
    foot.push(`⚠️ BACKDATED sale — ${d ? `${d} day(s)` : 'dated'} in the past. Check the date before approving.`);
  }
  if (foot.length) text += `\n\n${foot.join('\n')}`;
  return text;
}

/**
 * CNET-2 (owner, 13-Aug-2026) — the add-contact TRIAGE card.
 *
 * "Even after approving a contact requested by Abdul, I am not able to see
 * this customer when approving the sales bill." The old card approved a
 * phonebook row and nothing else, and the admin had no way to say WHERE the
 * person belongs. This card shows everything the requester's message parsed
 * into, and the keyboard routes the approval to one of three destinations:
 *
 *   🛒 Customer — CRM entity (sale-assignable) + a bound network buyer node
 *   📒 Contact  — phonebook row, exactly the old behaviour
 *   🕸 Network  — phonebook row + a subordinate_of edge under a buyer
 *
 * A plain `approve:` from any old/generic surface (inbox delegate, stale
 * card) executes as 📒 Contact — the pre-CNET-2 behaviour, never a surprise
 * registration.
 */
/** CON-2 — what a paused flow is called on the admin's contact card. */
const HELD_FLOW_LINES = {
  sample_flow: '🧪 Raised from a sample request',
  order_flow: '📋 Raised from an order',
  receipt_flow: '🧾 Raised from a receipt upload',
};

function buildAddContactCard(aj, opts = {}) {
  let text = `📇 New contact — ${aj.name || '?'}`;
  const bits = [`🏷 typed as: ${aj.type || 'other'}`];
  if (aj.phone) bits.push(`📞 ${aj.phone}`);
  text += `\n${bits.join(' · ')}`;
  // PRS-1 — raised from the prospect door: a buyer who has not bought yet,
  // and whether their business card rides with the request.
  if (aj.prospect) text += `\n🆕 Prospect · no sale yet${aj.card_file_id ? ' · 📇 business card attached' : ''}`;
  if (aj.address) text += `\n🏠 ${aj.address}`;
  // CON-1 — the customer-only answers, shown only when the flow collected
  // them (CARD-3: a line appears when it has something to say).
  const trade = [];
  if (aj.category) trade.push(`🏷 ${aj.category}`);
  if (aj.credit_limit !== undefined && aj.credit_limit !== null && aj.credit_limit !== '') {
    trade.push(`💳 limit ${money.sale(aj.credit_limit)}`);
  }
  if (aj.payment_terms) trade.push(`📄 ${aj.payment_terms}`);
  if (trade.length) text += `\n${trade.join(' · ')}`;
  if (aj.notes) text += `\n📝 ${aj.notes}`;
  // CRM-R1 — the provisional store the prospect is tagged with.
  if (Array.isArray(aj.stores) && aj.stores.length) text += `\n🏙 ${aj.stores.join(' · ')} · provisional`;
  // CON-2 — raised from inside a flow that is paused on this decision.
  const held = aj.resume && HELD_FLOW_LINES[aj.resume.flow];
  if (held) text += `\n${held} · on hold until approved`;
  // TRF-25 — raised from inside a transfer, which carries on by itself.
  if (aj.forTransfer) text += '\n🚚 Raised while preparing a transfer';
  if (aj.destination) {
    // A second admin's reminder copy after a choice was already persisted.
    text += `\n\n➡️ Destination chosen: ${aj.destination}${aj.boss_name ? ` (under ${aj.boss_name})` : ''}`;
  }
  text += '\n\nWhere does this person belong?'
    + '\n🛒 Customer — registered for sales bills, and joins the network as a buyer'
    + '\n📒 Contact — phonebook only'
    + "\n🕸 Network — phonebook + placed under a buyer's people";
  // CON-1 — silence is no longer "phonebook": a plain Approve now honours
  // the kind the requester picked, so the card says so rather than
  // leaving an admin to guess what not choosing will do.
  if (aj.type === 'customer') {
    text += '\n\n_Approving without choosing registers them as a CUSTOMER, as requested._';
  }
  // ACA-1 — while the owner's switch says two admins stand behind a new
  // customer, the card says it before the first tap.
  // A decided record states no present-tense rule.
  if (!opts.decided && require('./customerApprovals').countNow() >= 2) {
    text += '\n\n🔏 A customer needs two admins. Contact and Network need one.';
  }
  return text;
}

/**
 * CAT-L1 (05-Dec-2026) — a catalogue supply, loan or return as an admin
 * reads it: the first message, 🛂 Approvals and the reminder. Size,
 * quantity, recipient and the LOAD each copy comes from (before, the inbox
 * copy read only the design and the place, and a return only "catalog
 * return"). Plain text, one fact per line.
 *
 * A request raised before loads names no load: it says so, and the
 * approval serves it from the only load with catalogues in the office.
 * @param {object} aj catalog_supply / catalog_loan / catalog_return
 * @returns {string}
 */
function buildCatalogueMoveCard(aj) {
  const catalogueLoad = require('../utils/catalogueLoad');
  const t = (v) => String(v == null ? '' : v).trim();
  const icon = (size) => (t(size).toLowerCase() === 'big' ? '📘' : '📗');
  const loadName = (v) => catalogueLoad.label(v, { withRef: true });
  if (aj.action === 'catalog_return') {
    const items = Array.isArray(aj.returnItems) ? aj.returnItems : [];
    const lines = [
      actionLabel(aj.action),
      `From: ${t(aj.recipientName) || '—'}${t(aj.recipientType) ? ` (${t(aj.recipientType)})` : ''}`,
      `Back to: ${t(aj.returnWarehouse) || '—'}`,
      `Items (${items.length}):`,
    ];
    for (const it of items.slice(0, 15)) {
      const parts = [`• ${t(it.design) || t(it.ledgerId)} ${icon(it.catalogSize)} ${t(it.catalogSize) || '—'} ×${it.quantity || '?'}`];
      if (t(it.warehouse)) parts.push(`from ${t(it.warehouse)}`);
      // The executor reads the load from the ledger row itself; this copy is for the eye.
      if (typeof it.load === 'string') parts.push(t(it.load) ? `load ${loadName(it.load)}` : catalogueLoad.EARLIER);
      lines.push(parts.join(' · '));
    }
    if (items.length > 15) lines.push(`…and ${items.length - 15} more`);
    return lines.join('\n');
  }
  const who = aj.action === 'catalog_loan' ? 'Marketer' : 'Customer';
  const load = typeof aj.load === 'string'
    ? (t(aj.load) ? loadName(aj.load) : catalogueLoad.EARLIER)
    : 'not chosen (raised before loads)';
  return [
    actionLabel(aj.action),
    `Design: ${t(aj.design) || '—'}`,
    `Size: ${icon(aj.catalogSize)} ${t(aj.catalogSize) || '—'}`,
    `Quantity: ${parseInt(aj.quantity, 10) || 1}`,
    `${who}: ${t(aj.recipientName) || '—'}`,
    `Place: ${t(aj.warehouse) || '—'}`,
    `Load: ${load}`,
  ].join('\n');
}

/**
 * BKP-3 (owner, 19-Nov-2026) — the card a second admin signs to release a
 * backup on demand. It says exactly what leaves and where it lands: the
 * whole workbook and the database records, to the two admins who signed.
 */
function buildBackupReleaseCard(aj, opts = {}) {
  const who = (aj && aj.requester_name) || 'An admin';
  const lines = [
    '💾 Backup on demand',
    `${who} asks for the full backup: the workbook and the database records.`,
  ];
  if (opts.decided) return lines.join('\n');
  lines.push(`Approving sends both files to you and to ${who}, and to nobody else.`);
  lines.push('🔐 A backup never goes to one admin alone. Every admin is told when it is released.');
  return lines.join('\n');
}

/**
 * CNET-2 — the keyboard a pending request should carry. Returns null for
 * every action that keeps the standard Approve/Reject pair, so callers can
 * fall through unchanged.
 */
function keyboardForRequest(requestId, aj) {
  if (!aj || aj.action !== 'add_contact') return null;
  return {
    inline_keyboard: [
      [
        { text: '🛒 Customer', callback_data: `ctg:${requestId}:c` },
        { text: '📒 Contact', callback_data: `ctg:${requestId}:p` },
      ],
      [
        { text: '🕸 Network', callback_data: `ctg:${requestId}:n` },
        { text: '❌ Reject', callback_data: `reject:${requestId}` },
      ],
    ],
  };
}

/** Card for a queued snap-sale sell_package actionJSON. */
async function buildSellPackageCard(aj, opts = {}) {
  const pct = await marksOffAbovePct();
  let text = await buildSaleCard({
    headline: aj.source === 'snap_sale' ? 'Sale · Snap' : 'Sale',
    customer: aj.customer,
    salesPerson: aj.salesPerson,
    salesDate: aj.salesDate,
    items: [{ packageNo: aj.packageNo, design: aj.design, shade: aj.shade, thans: aj.thans, yards: aj.yards, warehouse: aj.warehouse, arrivalBatch: aj.arrivalBatch }],
    requester: opts.requester, // CARD-6
    docVerify: aj.docVerify, marksOffAbovePct: pct, // VRF-5
  });
  // VRF-4 — this door's bill IS checked (SALE_ACTIONS) and its verdict
  // persisted, yet only the bundle card ever showed the 🔬 line. Same line,
  // same place, so a single-bale sale reads like every other sale.
  text += docVerifyLine(aj, { marksOff: billMarks(aj.docVerify, pct).marksOff });
  return text;
}

/**
 * Card for a return (sale reversal) — the approving admins were previously
 * shown ONLY the bale number for one of the riskiest dual-admin actions.
 * Enriched best-effort from Inventory; degrades to the bare line.
 */
async function buildReturnCard({ packageNo, thanNo, warehouse }) {
  // TRF-INT4 — when the request pinned a warehouse, every lookup on this
  // card is scoped to it, so the admins judge the SAME physical bale the
  // executor will flip (not a same-numbered duplicate elsewhere).
  let text = thanNo
    ? `Return Request\nBale ${packageNo} — Than ${thanNo}`
    : `Return Request\nBale ${packageNo} (whole bale)`;
  try {
    const inventoryService = require('./inventoryService');
    const info = await inventoryService.getPackageSummary(packageNo, { warehouse });
    if (info) {
      text += `\nDesign: ${info.design}${info.shade ? ` Shade ${info.shade}` : ''}`;
      if (info.warehouse) text += `\nWarehouse: ${info.warehouse}`;
      text += `\nCurrently available there: ${info.availableThans || 0} thans, ${fmtQty(info.availableYards || 0)} yds`;
    }
  } catch (_) { /* lookup failure must not block the card */ }
  // RET-1 — the signing admins are the safety net against a wrong bale
  // number: show exactly what is being reversed and WHOSE account gets
  // the credit, straight from the Inventory rows.
  try {
    const inventoryRepository = require('../repositories/inventoryRepository');
    const rows = await inventoryRepository.findByPackage(packageNo, { warehouse });
    const sold = rows.filter((r) => r.status === 'sold'
      && (!thanNo || String(r.thanNo) === String(thanNo)));
    if (sold.length) {
      const names = [...new Set(sold.map((r) => String(r.soldTo || '').trim()).filter(Boolean))];
      const yds = sold.reduce((s, r) => s + (r.yards || 0), 0);
      text += `\nReturning: ${sold.length} sold than${sold.length === 1 ? '' : 's'}, ${fmtQty(yds)} yds`;
      if (names.length > 1) {
        text += `\n⚠️ Sold to MULTIPLE buyers (${names.join(', ')}) — the ledger credits only ONE account. Reject and have it returned than by than.`;
      } else {
        text += `\nSold to: ${names.length ? names[0] : '(no customer recorded)'} — the return credits this account`;
      }
    } else {
      text += '\n⚠️ No sold thans found on this bale — the executor will refuse.';
    }
  } catch (_) { /* lookup failure must not block the card */ }
  text += '\n⚠️ Reverses a completed sale — verify the goods physically came back.';
  return text;
}

/**
 * RET-4 — the multi-than return card (`return_thans`).
 *
 * Built entirely from the queued actionJSON, so the request-time DM, the
 * reminder sweep and the approvals inbox all rebuild the SAME card from the
 * sheet row alone (CARD-3). Plain text: notifyAdminsApprovalRequest
 * MarkdownV2-escapes the whole summary and adds the frame + buttons.
 *
 * @param {object} aj queued actionJSON (specs/RET-3_RETURN_CREDIT.md Part B)
 * @returns {Promise<string>}
 */
async function buildReturnThansCard(aj, opts = {}) {
  const { formatCounts } = require('./unitDisplayService');
  const thans = (Array.isArray(aj.thanNos) ? aj.thanNos : []).map(String);
  const yards = Number(aj.yards) || 0;
  let whole = false;
  let roster = 0;
  try {
    // §6c — packaging wins: a whole bale reads "1B", never "8t".
    let rows = await require('../repositories/inventoryRepository')
      .findByPackage(aj.packageNo, { warehouse: aj.warehouse, includeSold: true });
    // §5 — a SOLD 9037 may sit beside a LIVE 9037 in one store and
    // findByPackage does not separate containers. Scope the roster when the
    // payload carries the container; without it the count is best-effort and
    // can only OVER-count, which merely makes `whole` false — the safe
    // direction (counted in thans, never a wrong "1B").
    if (aj.arrivalBatch) rows = rows.filter((r) => String(r.arrivalBatch || '') === String(aj.arrivalBatch));
    roster = rows.length;
    whole = roster > 0 && thans.length === roster;
  } catch (_) { /* count in thans */ }
  const counts = formatCounts({ bales: whole ? 1 : 0, thans: whole ? 0 : thans.length });
  let text = `↩️ Return${aj.warehouse ? ` · ${aj.warehouse}` : ''}`;
  text += `\n👤 ${aj.customer || '(no customer recorded)'}`;
  if (aj.returnedOn) text += `\n📅 ${fmtDate(aj.returnedOn)}`;
  if (aj.return_photo_file_id) text += '\n📎 Photo attached';
  text += '\n';
  let cat = '';
  try { cat = require('../repositories/designCategoriesRepository').categoryOfSync(aj.design) || ''; } catch (_) { /* bare */ }
  text += `\n🧵 ${aj.packageNo}${aj.design ? ` · ${aj.design}` : ''}${cat ? ` · ${cat}` : ''} — ${counts} · ${fmtQty(yards)} yd`;
  const toks = whole ? `${aj.packageNo} ×${roster}` : thans.map((t) => `${aj.packageNo}/${t}`).join(' · ');
  text += `\n  ${aj.shade ? `#${aj.shade} → ` : ''}${toks}`;
  text += `\n\nΣ ${counts} · ${fmtQty(yards)} yd`;
  text += '\n(bale/than · #shade)';
  const rate = Number(aj.pricePerYard) || 0;
  const signedSoFar = Array.isArray(aj.approvals) ? aj.approvals.length : 0;
  const rr = require('./returnRate');
  const gaps = rr.gapsOf(aj);
  if (gaps.length && (rr.fillsOf(aj).length || !signedSoFar)) {
    // RET-8 — a than with no rate on the sale record: the first approving
    // admin is asked for it; once entered the card shows the credit that
    // will post and who entered the rate.
    text += await returnRateLines(aj, aj.customer, gaps, `\n💰 Credits ${aj.customer || 'the buyer'} `, undefined, { decided: !!opts.decided });
  } else if (rate > 0 && yards > 0) {
    const amount = Math.round(rate * yards);
    // CUR-1 C3 — a sale reversed at the booked Inventory rate: side B, bare.
    text += `\n💰 Credits ${aj.customer || 'the buyer'} ${money.sale(amount)}`
      + ` (${fmtQty(yards)} yd × ${money.saleRate(Math.round(rate))})`;
    // Final review — a decided record never projects the live balance: the
    // ledger already holds the credit, so the arrow would subtract it twice.
    if (!opts.decided) try {
      const { outstandingAsOfToday } = await require('./accountingService').getCustomerLedger(aj.customer);
      const now = Number(outstandingAsOfToday);
      // Omitted rather than degraded when the ledger read fails or hands back
      // nothing usable — never a fabricated number on a money card.
      if (Number.isFinite(now)) {
        text += `\nOutstanding ${money.sale(now)} → ${money.sale(now - amount)}`;
      }
    } catch (_) { /* the line is omitted, never guessed */ }
  } else {
    text += '\n⚠️ No rate on record — the stock comes back, but NO credit will post.';
  }
  // §6d — the condition is SHOWN; it never changes the stock status. `good`
  // prints nothing: silence means normal (CARD-3).
  const COND = { damaged: '⚠️ Damaged', cut: '⚠️ Cut / short', other: '⚠️ Condition noted' };
  if (aj.condition && aj.condition !== 'good') {
    text += `\n${COND[aj.condition] || '⚠️ Condition noted'}${aj.conditionNote ? ` — ${aj.conditionNote}` : ''}`;
  }
  // No "of 2": requiredAdminApprovals returns 1 when the requester is an
  // admin, so a static "two admins sign this" would be a lie on exactly the
  // cards an admin raises. Print only what the row can be counted for.
  const signed = Array.isArray(aj.approvals) ? aj.approvals.length : 0;
  text += `\n🔏 Dual-admin return — ${signed} signed so far.`;
  text += '\n⚠️ Reverses a completed sale — verify the goods physically came back.';
  return text;
}

/* ── RET-5 — the typed multi-bale return (`return_bundle`) ─────────────────
 *
 * ONE goods block shared by the flow's review / confirm cards and the admin
 * card (the CART-PEEK principle: the seller and the signer read the same
 * lines). Grouped by the BUYER the sale record names (a line may return
 * several customers' goods — owner, 20-Oct-2026: "don't make it bound to
 * return from single customer only"), then design → shade heading with its
 * catalogue colour (CARD-6) → one line per whole bale or per than, every
 * line serial-numbered across the card (CARD-7).
 */
const uniqInOrder = (arr) => [...new Set(arr)];
const buyerKey = (it) => String(it.customerId || '').trim()
  || String(it.customer || it.soldTo || '').trim().toUpperCase();

/** CARD-8 — `· sold 02-Nov-2026` / `· sold 02-Nov-2026 to 09-Nov-2026`; nothing when no day is known. */
function soldOnSuffix(list) {
  const days = [...new Set((list || []).map((it) => String((it && it.soldOn) || '').slice(0, 10))
    .filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d)))].sort();
  if (!days.length) return '';
  const first = days[0];
  const last = days[days.length - 1];
  return first === last ? ` · sold ${fmtDate(first)}` : ` · sold ${fmtDate(first)} to ${fmtDate(last)}`;
}

/**
 * @param {object} aj the `return_bundle` actionJSON (`items`, `groups`, `wholeBales`)
 * @param {(s:string)=>string} [esc] escaper for the caller's parse mode (plain by default)
 * @returns {Promise<string[]>} the goods lines, no trailing newline
 */
async function returnBundleLines(aj, esc = (s) => String(s)) {
  const items = Array.isArray(aj && aj.items) ? aj.items : [];
  if (!items.length) return [];
  const groups = Array.isArray(aj.groups) && aj.groups.length
    ? aj.groups
    : uniqInOrder(items.map(buyerKey)).map((k) => {
      const first = items.find((it) => buyerKey(it) === k) || {};
      return { customer: first.customer || first.soldTo || '', customerId: first.customerId || '' };
    });
  const whole = new Set((Array.isArray(aj.wholeBales) ? aj.wholeBales : []).map(String));
  const names = new Map();
  for (const design of uniqInOrder(items.map((it) => String(it.design || '')))) {
    const first = items.find((it) => String(it.design || '') === design) || {};
    names.set(design, await shadeNamesFor(design, first.arrivalBatch));
  }
  const yardsOf = (list) => list.reduce((s, it) => s + (Number(it.yards) || 0), 0);
  // Built first, numbered after: the serial is padded to the widest one
  // actually printed (CARD-7), and a whole bale prints fewer lines than thans.
  const out = [];     // { text } or { goods } (a numbered line)
  for (const g of groups) {
    const gKey = buyerKey(g);
    const mine = items.filter((it) => buyerKey(it) === gKey);
    if (!mine.length) continue;
    out.push({ text: `👤 ${esc(g.customer || '(no customer recorded)')}${g.qty ? ` · ${g.qty}` : ''} · ${fmtQty(yardsOf(mine))} yd${soldOnSuffix(mine)}` });
    for (const design of uniqInOrder(mine.map((it) => String(it.design || '')))) {
      out.push({ text: esc(design || '—') });
      const dm = mine.filter((it) => String(it.design || '') === design);
      const printed = new Set();   // a whole bale is ONE line, even across two shade spellings
      for (const sh of uniqInOrder(dm.map((it) => String(it.shade || '')))) {
        const goods = [];
        const sm = dm.filter((it) => String(it.shade || '') === sh);
        for (const pkg of uniqInOrder(sm.map((it) => String(it.packageNo)))) {
          const allOfBale = items.filter((it) => String(it.packageNo) === pkg);
          const isWhole = whole.has(pkg) && allOfBale.every((it) => buyerKey(it) === gKey);
          if (isWhole) {
            if (printed.has(pkg)) continue;
            printed.add(pkg);
            const pm = dm.filter((it) => String(it.packageNo) === pkg);
            goods.push(`${esc(pkg)} · ${pm.length} than${pm.length === 1 ? '' : 's'} · ${fmtQty(yardsOf(pm))} yd`);
          } else {
            for (const it of sm.filter((x) => String(x.packageNo) === pkg)) goods.push(`${esc(pkg)}/${esc(it.thanNo)} · ${fmtQty(it.yards)} yd`);
          }
        }
        if (!goods.length) continue;
        // MIX-1 — a bale with no shade reads `Mixed` under a known design
        // (an unknown design's blank group keeps its old heading).
        const heading = design && isNoShade(sh) ? MIXED : shadeHeading(sh, names.get(design) || new Map());
        out.push({ text: ` ${esc(heading)}` });
        for (const line of goods) out.push({ goods: line });
      }
    }
  }
  const width = String(out.filter((o) => o.goods != null).length).length;
  let serial = 0;
  return out.map((o) => (o.goods != null
    ? `  ${String(++serial).padStart(width, ' ')}. ${o.goods}`
    : o.text));
}

/**
 * CARD-8 — a return raised before CARD-8 stored its whole bales by the old
 * rule (typed bare only) and no sale day. While it is still WAITING its card
 * may fill both in from the live sheet: one cached read, the same labeller
 * rule as the header. Any failure — or a row already carrying the stored
 * facts — returns the row as it is. Never used for a decided record.
 */
async function withLiveReturnFacts(aj) {
  if (!aj || aj.storedFacts) return aj;
  const items = Array.isArray(aj.items) ? aj.items : [];
  if (!items.length) return aj;
  try {
    const rows = await require('../repositories/inventoryRepository').getAll();
    if (!Array.isArray(rows) || !rows.length) return aj;
    const uds = require('./unitDisplayService');
    const label = await uds.createQtyLabeller(rows);
    const up = (v) => String(v == null ? '' : v).trim().toUpperCase();
    const rowKey = (r) => `${up(r.design)}|${up(r.packageNo)}|${up(r.arrivalBatch)}|${up(r.thanNo)}`;
    const dayOf = new Map();
    for (const r of rows) {
      const d = String((r && r.soldDate) || '').slice(0, 10);
      if (d) dayOf.set(rowKey(r), d);
    }
    const filled = items.map((it) => (it.soldOn ? it : { ...it, soldOn: dayOf.get(rowKey(it)) || '' }));
    const wholeBales = [];
    for (const pkg of uniqInOrder(filled.map((it) => String(it.packageNo)))) {
      const pm = filled.filter((it) => String(it.packageNo) === pkg);
      if (new Set(pm.map(buyerKey)).size !== 1) continue;
      if (label(pm) === uds.formatCounts({ bales: 1 })) wholeBales.push(pkg);
    }
    // Review 1 (R1-7) — the header counts what the lines print, as
    // returnBundleFlow.buildActionJSON does for a new row: each whole bale a
    // B, every other than a t. The stored count was the old rule's.
    const wholeSet = new Set(wholeBales.map(String));
    const loose = filled.filter((it) => !wholeSet.has(String(it.packageNo))).length;
    const qty = aj.qty ? uds.formatCounts({ bales: wholeBales.length, thans: loose }) : aj.qty;
    return { ...aj, items: filled, wholeBales, qty };
  } catch (e) {
    logger.warn(`approvalCards: return facts not filled in — ${e.message}`);
    return aj;
  }
}

/**
 * RET-8 — the money lines for one buyer whose return has a gap (a than with
 * no rate on the sale record):
 *   no fill yet   → the credit of the thans that do carry a rate (if any),
 *                   then `⚠️ No rate on the sale record: who · design · n
 *                   thans. The admin who approves first is asked for it.`
 *   filled        → the credit that will post (rated + entered), then
 *                   `   44200 at 1,450/yd — entered by Musa`, or
 *                   `⚠️ who · 44200 · 6 thans: no credit — chosen by Musa`
 * @param {object} aj the request
 * @param {string} customer the buyer's name as the card prints it
 * @param {Array<object>} gaps this buyer's gaps (returnRate.gapsOf)
 * @param {string} lead the money line's opening (`\n💰 ABBA `)
 * @param {string} [outstandingJoin] how the outstanding follows the amount
 *   (` · outstanding ` on the bundle card; a new line on the one-bale card)
 */
async function returnRateLines(aj, customer, gaps, lead, outstandingJoin = '\nOutstanding ', opts = {}) {
  const rr = require('./returnRate');
  // Review 1 (R1-4/9/16) — a DECIDED record states what the row holds: no
  // instruction to an approver who will never come, no projection of
  // today's ledger (which already holds whatever the decision posted).
  const decided = !!(opts && opts.decided);
  const who = customer || 'the buyer';
  const buyer = rr.creditByBuyer(aj).find((b) => gaps.length && b.key === rr.buyerKey(gaps[0])) || { rated: 0, total: 0 };
  const filled = rr.fillsOf(aj).length > 0;
  const signedAmount = filled ? buyer.total : buyer.rated;
  // Review 2 (R2-4) — a decided record of an executed return prints the
  // credit that POSTED (stored on the row at execution); when it is not the
  // figure the approvals were given for, both are named. A record without
  // the stored figure prints what was signed for, as before.
  const booked = decided && filled && gaps.length ? rr.bookedFor(aj, rr.buyerKey(gaps[0])) : null;
  const amount = booked !== null ? booked : signedAmount;
  const by = (aj.rateFillBy && (aj.rateFillBy.name || aj.rateFillBy.id)) || 'an admin';
  let text = '';
  if (booked !== null && rr.bookFailedFor(aj, rr.buyerKey(gaps[0]))) {
    // Review 3 (R3-6) — the ledger refused the credit: nothing posted.
    text += `${lead}credit not posted — the ledger entry failed (approved for ${rr.amountText(signedAmount)})`;
  } else if (booked !== null && Math.abs(booked - signedAmount) >= 0.01) {
    text += `${lead}${rr.amountText(booked)} credited (approved for ${rr.amountText(signedAmount)})`;
  } else if (amount > 0) {
    text += `${lead}${rr.amountText(amount)}`;
    if (!decided) {
      try {
        const { outstandingAsOfToday } = await require('./accountingService').getCustomerLedger(customer);
        const now = Number(outstandingAsOfToday);
        if (Number.isFinite(now)) text += `${outstandingJoin}${rr.amountText(now)} → ${rr.amountText(now - amount)}`;
      } catch (_) { /* the balance is omitted, never guessed */ }
    }
  }
  const thansWord = (n) => `${n} than${n === 1 ? '' : 's'}`;
  for (const g of gaps) {
    const fill = rr.fillFor(aj, g.key);
    const r = rr.fillRate(fill);
    if (!filled) {
      text += `\n⚠️ No rate on the sale record: ${who} · ${g.design || '—'} · ${thansWord(g.thans)}.${decided ? '' : ' The admin who approves first is asked for it.'}`;
    } else if (r > 0) {
      text += `\n   ${g.design || '—'} at ${money.saleRate(r, { fraction: Number.isInteger(r) ? 0 : 2 })} — entered by ${by}`;
    } else {
      text += `\n⚠️ ${who} · ${g.design || '—'} · ${thansWord(g.thans)}: no credit — chosen by ${by}`;
    }
  }
  return text;
}

const RETURN_COND_SHORT = { good: '✅ Good', damaged: '⚠️ Damaged', cut: '⚠️ Cut / short', other: '⚠️ Condition noted' };

/**
 * The admin card for a `return_bundle` request (DM, inbox, hourly reminder).
 * @param {object} aj the queued actionJSON
 * @param {{decided?: boolean}} [opts] CARD-8 — a decided record prints only
 *   what the row stores; a waiting row from before CARD-8 is filled in live
 */
async function buildReturnBundleCard(aj, opts = {}) {
  if (!opts.decided) aj = await withLiveReturnFacts(aj);
  const items = Array.isArray(aj.items) ? aj.items : [];
  const groups = Array.isArray(aj.groups) ? aj.groups : [];
  const stores = (Array.isArray(aj.stores) && aj.stores.length
    ? aj.stores : uniqInOrder(items.map((it) => String(it.warehouse || '')))).filter(Boolean);
  const yards = Number(aj.yards) || items.reduce((s, it) => s + (Number(it.yards) || 0), 0);
  let text = `↩️ Return${stores.length ? ` · ${stores.join(' + ')}` : ''}${aj.qty ? ` · ${aj.qty}` : ''}`
    + ` · ${fmtQty(yards)} yd${groups.length > 1 ? ` · ${groups.length} customers` : ''}`;
  const facts = [
    aj.returnedOn ? `📅 ${fmtDate(aj.returnedOn)}` : '',
    RETURN_COND_SHORT[aj.condition] || '',
    aj.return_photo_file_id ? '📎 Photo attached' : '',
  ].filter(Boolean);
  if (facts.length) text += `\n${facts.join(' · ')}`;
  const lines = await returnBundleLines(aj);
  if (lines.length) text += `\n\n${lines.join('\n')}`;
  text += '\n';
  const rr = require('./returnRate');
  const gapsAll = rr.gapsOf(aj);
  const filledAny = rr.fillsOf(aj).length > 0;
  const signedSoFar = Array.isArray(aj.approvals) ? aj.approvals.length : 0;
  for (const g of groups) {
    const amount = Math.round(Number(g.amount) || 0);
    const who = g.customer || 'the buyer';
    const myGaps = gapsAll.filter((x) => rr.buyerKey(x) === buyerKey(g));
    if (myGaps.length && (filledAny || !signedSoFar)) {
      // RET-8 — the gap is asked of the first approving admin; once
      // entered, the buyer's line is the credit that will post.
      text += await returnRateLines(aj, g.customer, myGaps, `\n💰 ${who} `, ' · outstanding ', { decided: !!opts.decided });
      continue;
    }
    if (amount > 0) {
      let line = `\n💰 ${who} ${money.sale(amount)}`;
      // Final review — no live-balance projection on a decided record (the
      // ledger already holds the credit; returnRateLines does the same).
      if (!opts.decided) try {
        const { outstandingAsOfToday } = await require('./accountingService').getCustomerLedger(g.customer);
        const now = Number(outstandingAsOfToday);
        if (Number.isFinite(now)) line += ` · outstanding ${money.sale(now)} → ${money.sale(now - amount)}`;
      } catch (_) { /* the balance is omitted, never guessed */ }
      if (Number(g.noRateThans) > 0) line += ` · ⚠️ ${g.noRateThans} than(s) without a rate — no credit for them`;
      text += line;
    } else {
      text += `\n⚠️ ${who}: no rate on record — the stock comes back, but NO credit will post.`;
    }
  }
  if (aj.condition && aj.condition !== 'good') {
    text += `\n${RETURN_COND_SHORT[aj.condition] || '⚠️ Condition noted'}${aj.conditionNote ? ` — ${aj.conditionNote}` : ''}`;
  }
  const signed = Array.isArray(aj.approvals) ? aj.approvals.length : 0;
  text += `\n🔏 Dual-admin return — ${signed} signed so far.`;
  text += '\n⚠️ Reverses completed sales — verify the goods physically came back.';
  return text;
}

/**
 * Card for a payment approval (dual-admin finance action) — shows the
 * customer's live outstanding balance and the before→after picture so the
 * signing admins have monetary context, not just the amount.
 *
 * CUR-1 C2 (R6 as recommended) — a customer payment IN credits the same
 * ledger the invoice feeds and moves no cash book: side B, bare. PAY-1's
 * outgoing `request_payment` card is a different feature (side A, ₦) and
 * lives in paymentCards.js.
 */
async function buildPaymentCard(req, opts = {}) {
  const { customer, amount, method } = req || {};
  // PRC-2 (owner, 16-Nov-2026) — one card for every admin surface (the DM,
  // the 🛂 inbox, the hourly reminder, the nudge, the second admin's card).
  // An employee may leave the amount blank: the first approving admin types
  // it, and the card says who did. A request asked of one named admin says
  // so. An un-asked request with an amount prints exactly as before.
  const blank = !(Number(amount) > 0);
  const by = req && req.amountBy && (req.amountBy.name || req.amountBy.id);
  // PRC-2 review 2 — a DECIDED record (🛂 ✅❌ Decided, the revert card)
  // prints no "Date:": on a pending card it is the day the payment would be
  // booked (the executor books at approval), but on a record "today" is just
  // the day it was opened — the record line above the card carries the
  // decision date. A blank amount on a record will never be typed.
  const amountText = blank
    ? (opts.decided ? 'not entered' : 'not entered — typed at the first approval')
    : `${money.sale(amount || 0)}${by ? ` · entered by ${by}` : ''}`;
  let text = `Record Payment Request\nCustomer: ${customer}\nAmount: ${amountText}\nMethod: ${method || '—'}`;
  if (!opts.decided) text += `\nDate: ${fmtDate(require('../utils/dates').todayInLagos())  /* TIME-1 */}`;
  try {
    const askedApprover = require('./askedApprover');
    const asked = askedApprover.askedOf(req, config.access.adminIds);
    if (asked) {
      const aud = opts.createdAt
        ? askedApprover.audience({ aj: req, requesterId: opts.requesterId, createdAt: opts.createdAt, adminIds: config.access.adminIds, widenHours: await askedApprover.widenHours() })
        : null;
      text += `\n${askedApprover.askedLine(asked, aud)}`;
    }
  } catch (_) { /* the asked line is a convenience; the card stands without it */ }
  // A decided record (🛂 ✅❌ Decided) has no "after this payment": the
  // payment is already in today's figure, so the live balance is left out.
  if (opts.decided) return text;
  try {
    const accountingService = require('./accountingService');
    const { outstandingAsOfToday } = await accountingService.getCustomerLedger(customer);
    text += `\nOutstanding today: ${money.sale(outstandingAsOfToday)}`;
    if (!blank) {
      const after = Number(outstandingAsOfToday) - Number(amount || 0);
      text += `\nAfter this payment: ${money.sale(after)}`;
      if (after < 0) text += `\n⚠️ Payment EXCEEDS the outstanding balance.`;
    }
  } catch (_) { text += '\n(Outstanding balance unavailable right now.)'; }
  return text;
}

/**
 * Card for removing a bank — previously the thinnest card in the system
 * for a destructive finance action. Adds how much history points at the
 * bank so the approver can judge the blast radius.
 */
async function buildRemoveBankCard({ bankName }) {
  let text = `Remove Bank Request\nBank: ${bankName}`;
  try {
    const receiptsRepository = require('../repositories/receiptsRepository');
    const receipts = (await receiptsRepository.getAll()).filter(
      (r) => String(r.bank_account || '').toLowerCase() === String(bankName).toLowerCase());
    text += `\nReceipts recorded against it: ${receipts.length}`;
    const latest = receipts.map((r) => String(r.created_at || r.uploaded_at || '')).sort().pop();
    if (latest) text += `\nMost recent: ${fmtDate(latest.slice(0, 10))}`;
  } catch (_) { /* context is best-effort */ }
  text += '\n⚠️ Removal only hides it from pickers — recorded history keeps the name.';
  return text;
}

/**
 * SAB-1 (owner, 06-Aug-2026: "I cannot see complete details in this
 * approval") — resolve a bundle's bare bale numbers to design / shade /
 * warehouse / quantities from Inventory, so the approver judges goods, not
 * numbers.
 *
 * BUSINESS_RULES §2 caveat: a printed number can live twice. A number whose
 * LIVE rows span two designs stays bare rather than being guessed onto one.
 * Everything here is best-effort — a Sheets hiccup degrades to the old thin
 * card (reminders rebuild these cards and must never fail on a read).
 */
async function enrichBundleItems(rawItems, aj = null, opts = {}) {
  const inventoryRepository = require('../repositories/inventoryRepository');
  const inv = await inventoryRepository.getAll();
  // FIX-INBOX — a decided request is a record, not a decision still to make.
  if (opts.decided) return describeDecidedItems(rawItems, aj, inv);
  const live = inv.filter((r) => r.status === 'available' || r.status === 'in_transit');
  const byPkg = new Map();
  for (const r of live) {
    const k = String(r.packageNo);
    if (!byPkg.has(k)) byPkg.set(k, []);
    byPkg.get(k).push(r);
  }
  return rawItems.map((it) => {
    let rows = byPkg.get(String(it.packageNo)) || [];
    // TRF-INT4 parity — when the item names its own store, resolve inside
    // THAT store so a same-numbered bale elsewhere can never describe it.
    // (Falls back to the unscoped rows when the store holds none.)
    if (it.warehouse) {
      // CARD-4a — NO fallback to the unscoped rows. Falling back described
      // a pinned request using a same-numbered bale in ANOTHER store —
      // different design, shade and yardage — with no warning at all. The
      // pinned store holding nothing live is a FACT the approver must see,
      // so it degrades to noStock ("sold already, or unknown number").
      rows = rows.filter((r) => String(r.warehouse || '').trim().toLowerCase()
        === String(it.warehouse).trim().toLowerCase());
    }
    const designs = [...new Set(rows.map((r) => r.design))];
    // APF-1 — the three bare-item causes are DIFFERENT facts and the card
    // must not conflate them: no live rows at all = sold/unknown (warn
    // loudly — the R-9CEB executed-but-pending case); two designs under
    // one number = ambiguous (stay bare, §2: never guess); an Inventory
    // outage throws before this map and claims nothing.
    if (!rows.length) {
      // QTA-2 — no live rows because THIS sale already took them (sold to
      // the request's customer on its date): say so, the approver must
      // know Approve restarts the sale rather than duplicating it.
      let ownSale = false;
      if (aj && aj.customer) {
        try { ownSale = require('./saleRestart').hasOwnRows(it, aj, inv); } catch (_) { ownSale = false; }
      }
      return { ...it, noStock: true, ownSale };
    }
    if (designs.length !== 1) return { ...it }; // ambiguous — never guess
    if (it.type === 'than') {
      const row = rows.find((r) => String(r.thanNo) === String(it.thanNo));
      if (!row) {
        // SELL-T3e — the bale is live but THIS than is not (sold since the
        // request was raised): flag the than, keep the bale's design so it
        // sits under the right heading. Before, it borrowed a sibling's
        // row and read as available — which the whole-bale fold would then
        // have hidden inside one clean line.
        let ownSale = false;
        if (aj && aj.customer) {
          try { ownSale = require('./saleRestart').hasOwnRows(it, aj, inv); } catch (_) { ownSale = false; }
        }
        return { ...it, design: rows[0].design, shade: rows[0].shade, warehouse: rows[0].warehouse, thans: 1, noStock: true, ownSale };
      }
      return {
        ...it, design: row.design, shade: row.shade, warehouse: row.warehouse,
        thans: 1, yards: Number(row.yards) || 0,
      };
    }
    const avail = rows.filter((r) => r.status === 'available');
    return {
      ...it, design: rows[0].design, shade: rows[0].shade, warehouse: rows[0].warehouse,
      thans: avail.length, yards: avail.reduce((s, r) => s + (Number(r.yards) || 0), 0),
    };
  });
}

/**
 * FIX-INBOX (11-Nov-2026) — the goods of a DECIDED sale, for the record card
 * (🛂 Approvals → ✅❌ Decided, and the "Revert this sale?" card built from
 * it). `enrichBundleItems` asks "can this still be sold?". On a decided row
 * that question is over, and asking it listed every bale of a COMPLETED sale
 * under the no-stock warning with the QTA-2 restart line — its own sold rows
 * were read as stock that had gone missing.
 *
 * Nothing is judged here. An item keeps what the request recorded and
 * borrows the rest from its bale's Inventory rows of ANY status, in the
 * store the sale writer would look in (saleRestart.itemRows: the item's own
 * store, else the request's). A whole bale counts its thans less the ones
 * another sale took (sold to a different buyer, or on a different day) —
 * so a part-opened bale reads as what this sale sold, and a than a later
 * return put back still counts. A number on no row, or living under two
 * designs (§2), stays bare — never guessed, never flagged.
 */
function describeDecidedItems(rawItems, aj, inv) {
  const saleRestart = require('./saleRestart');
  const given = (v) => v !== undefined && v !== null && v !== '';
  return rawItems.map((it) => {
    let rows = saleRestart.itemRows({ ...it, type: 'package' }, aj || {}, inv);
    if (it.design) {
      const sameDesign = rows.filter((r) => String(r.design) === String(it.design));
      if (sameDesign.length) rows = sameDesign;
    }
    if (new Set(rows.map((r) => r.design)).size !== 1) return { ...it };
    const out = {
      ...it,
      design: it.design || rows[0].design,
      shade: given(it.shade) ? it.shade : rows[0].shade,
      warehouse: it.warehouse || rows[0].warehouse,
    };
    if (it.type === 'than') {
      // Its own row gives the yards; a sibling's are never borrowed.
      const row = rows.find((r) => String(r.thanNo) === String(it.thanNo));
      return {
        ...out, shade: given(it.shade) ? it.shade : (row || rows[0]).shade,
        thans: 1, yards: Number(it.yards) || Number(row && row.yards) || 0,
      };
    }
    // The bale, less the thans another sale took (sold to someone else, or
    // on another day). A than this sale took and a later return put back
    // still counts; when every row belongs elsewhere, the bale as it stands.
    const mine = rows.filter((r) => r.status !== 'sold' || saleRestart.rowSoldForThisSale(r, aj));
    const basis = mine.length ? mine : rows;
    return { ...out, thans: basis.length, yards: basis.reduce((s, r) => s + (Number(r.yards) || 0), 0) };
  });
}

// VRF-4 — how many bale numbers one flagged-row line names before "+N more".
// Eight fits a phone width at the card's font; the chip carries the rest.
const VERIFY_LINE_CAP = 8;

/** "qty: bill ~150 yds, request 120 yds" → "qty". */
function diffKind(s) {
  const m = /^([a-z][a-z ]*?)\s*:/i.exec(String(s || ''));
  return m ? m[1].trim() : '';
}

/** VRF-4 — a matched-by-details row: the bill carries the OTHER number. */
const BILL_READS = /^bale no: bill reads "([^"]*)"/;

/** One flagged bale as a token: `4412 (qty)`, `847 (bill reads 2522)`. */
function differToken(r) {
  const kinds = [];
  for (const d of (r && Array.isArray(r.diffs)) ? r.diffs : []) {
    const m = BILL_READS.exec(d);
    if (m) kinds.push(`bill reads ${m[1] || '?'}`);
    else { const k = diffKind(d); if (k) kinds.push(k); }
  }
  const uniq = [...new Set(kinds)];
  return uniq.length ? `${r.no} (${uniq.join(', ')})` : String(r.no);
}

/**
 * @param {number} [total] the persisted COUNT for this kind. The row list
 *        can be shorter than the count (the record sheds rows to fit its
 *        cell budget), and "+N more" must state what the check found, not
 *        what the row list happened to keep.
 */
function capTokens(tokens, total) {
  const shown = tokens.slice(0, VERIFY_LINE_CAP);
  const all = Math.max(Number(total) || 0, tokens.length);
  const more = all - shown.length;
  return shown.join(' · ') + (more > 0 ? ` +${more} more` : '');
}

/**
 * The persisted bill-check verdict as card lines (SAB-1, VRF-3, VRF-4).
 *
 * VRF-4 (owner 08-Sep-2026, on a card reading "2 differ · 1 missing · 1
 * extra": "I cannot precisely see the exact bill number where I need to
 * find the ambiguity"). The counts said HOW MANY; the bale numbers lived in
 * a follow-up message that had scrolled away. The flagged rows now ride the
 * card itself — number plus the one-word reason the checker already names —
 * so the approver goes straight to the right bill row. Confirmed bales stay
 * a count: they need no eye. A row checked before VRF-4 carries counts and
 * no rows, and renders exactly as it always did.
 */
/**
 * VRF-5 (owner, 18-Oct-2026) — what the saved bill check lets the sale card
 * say per bale line, and in which order. `✅` a bale the bill confirmed,
 * `🔴` one that differs or is missing, nothing for one that was never
 * checked (a loose than, no record). Above `marksOffAbovePct` of flagged
 * bales among the checked ones the marks go off — twenty red dots say
 * nothing a line of counts does not (owner's 75% rule).
 */
function billMarks(v, marksOffAbovePct) {
  const none = { posOf: () => Infinity, markOf: () => '', marksOff: false, checked: 0 };
  if (!v || !Array.isArray(v.differRows)) return none;
  const key = (n) => String(n == null ? '' : n).trim().toUpperCase();
  const flagged = new Set([...(v.differRows || []).map((r) => key(r && r.no)), ...(v.missingNos || []).map(key)]);
  const confirmed = new Set([...(v.okNos || []).map(key), ...(v.okNoted || []).map((r) => key(r && r.no))]);
  const checked = (Number(v.ok) || 0) + (Number(v.differs) || 0) + (Number(v.missing) || 0);
  const bad = (Number(v.differs) || 0) + (Number(v.missing) || 0);
  const pct = Number.isFinite(Number(marksOffAbovePct)) ? Number(marksOffAbovePct) : 75;
  const marksOff = checked > 0 && (bad / checked) * 100 > pct;
  const seq = new Map();
  (Array.isArray(v.billSeq) ? v.billSeq : []).forEach((n, i) => { if (!seq.has(key(n))) seq.set(key(n), i); });
  return {
    checked,
    marksOff,
    posOf: (no) => (seq.has(key(no)) ? seq.get(key(no)) : Infinity),
    markOf: (no) => {
      if (marksOff) return '';
      if (flagged.has(key(no))) return ' 🔴';
      if (confirmed.has(key(no))) return ' ✅';
      return '';
    },
  };
}

/** VRF-5 — the owner's threshold, a Settings cell (`BILL_MARKS_OFF_ABOVE_PCT`, default 75). */
async function marksOffAbovePct() {
  try {
    const s = await require('../repositories/settingsRepository').getAll();
    const n = Number(s.BILL_MARKS_OFF_ABOVE_PCT);
    return Number.isFinite(n) ? n : 75;
  } catch (_) { return 75; }
}

function docVerifyLine(aj, opts = {}) {
  const v = aj && aj.docVerify;
  if (!v) return '';
  // VRF-5 — a re-check that could not read the bill, with no verdict to fall back on.
  if (v.readFailed && !Array.isArray(v.differRows) && !((v.ok || 0) + (v.differs || 0) + (v.missing || 0) + (v.extra || 0))) {
    return '\n🔬 Bill check: could not read the bill — compare by hand';
  }
  const bad = (v.differs || 0) + (v.missing || 0) + (v.extra || 0);
  // VRF-3 — a MIXED sale's thans are never compared (a than has no bale
  // number on the bill). Without saying so the line renders a clean ✅ for
  // a request that was only partly checked, which is a worse lie than the
  // false ❌s this feature removed: the approver reads it as "all good".
  const unchecked = Number(v.thanUnchecked) || 0;
  const tail = unchecked ? ` · ${unchecked} than not checked` : '';
  const who = v.provider === 'local' ? ' (local)' : ''; // VRF-6 — the free reader names itself
  let text = `\n🔬 Bill check${who}: ${v.ok || 0} confirmed · ${v.differs || 0} differ · `
    + `${v.missing || 0} missing · ${v.extra || 0} extra${tail}`
    + `${bad ? ' ⚠️' : (unchecked ? ' ◍' : ' ✅')}`
    + (opts.marksOff ? ' · marks off, compare by hand' : '');
  const differRows = Array.isArray(v.differRows) ? v.differRows : [];
  const missingNos = Array.isArray(v.missingNos) ? v.missingNos : [];
  const extraRows = Array.isArray(v.extraRows) ? v.extraRows : [];
  if (differRows.length) text += `\n  ⚠️ ${capTokens(differRows.map(differToken), v.differs)}`;
  if (missingNos.length) text += `\n  ❌ ${capTokens(missingNos.map(String), v.missing)} not on bill`;
  if (extraRows.length) {
    text += `\n  ➕ ${capTokens(extraRows.map((e) => (e && e.no) || '(no number)'), v.extra)} on bill, not in request`;
  }
  return text;
}

/** Card for a queued classic sale_bundle actionJSON. SAB-1: enriched from
 *  Inventory best-effort; degrades to the bare item list on any failure. */
async function buildSaleBundleCard(aj, opts = {}) {
  let items = (Array.isArray(aj.items) ? aj.items : []).map((it) => ({ ...it }));
  // FIX-INBOX — `opts.decided`: the row is already approved or rejected, so
  // the goods are described for the record and nothing is checked against
  // live stock (no ⚠️, no "half-done run"). Pending rows pass nothing.
  try { items = await enrichBundleItems(items, aj, { decided: !!opts.decided }); } catch (_) { /* thin items still render */ }
  const pct = await marksOffAbovePct();
  let text = await buildSaleCard({
    headline: 'Sale',
    decided: !!opts.decided,
    customer: aj.customer,
    salesPerson: aj.salesPerson,
    paymentMode: aj.paymentMode,
    salesDate: aj.salesDate,
    items,
    wholeBales: aj.wholeBales, // SELL-T3e — bales loaded whole print as one line
    backdated: !!aj.backdated,
    daysBack: aj.daysBack,
    requester: opts.requester, // CARD-6
    docVerify: aj.docVerify, marksOffAbovePct: pct, // VRF-5
  });
  // When enrichment could not price a single item (Sheets down, or every
  // number ambiguous), the computed total reads 0 — the queue row's own
  // total is the honest figure the requester submitted.
  if (!items.some((i) => Number(i.yards)) && aj.totalYards) {
    text += `\nQueued total: ${fmtQty(aj.totalYards)} yards`;
  }
  text += docVerifyLine(aj, { marksOff: billMarks(aj.docVerify, pct).marksOff });
  return text;
}

/**
 * Plain-text supply-request card rebuilt from the queue row — the goods
 * live only in aj.cart, which the generic field list can't render. Without
 * this, a reminder's approve button asked admins to decide a multi-bale
 * request without seeing what is being requested.
 */
function buildSupplyRequestCard(aj, opts = {}) {
  // UX-2 — label-less fact lines and the shared cart block (utils/cartFormat);
  // the approver keeps the category name. "container(s)" is gone (§6b).
  const cartFormat = require('../utils/cartFormat');
  const productTypesRepo = require('../repositories/productTypesRepository');
  let text = `Supply Request · 🏭 ${aj.warehouse || '—'}\n👤 ${aj.customer || '—'}`;
  if (aj.salesperson) text += `\n🧑 ${aj.salesperson}`;
  // SRF-6 — who will supply it (the requester's choice, an admin's change, or
  // the assignment once made). Admin-eyes only: this builder feeds the inbox,
  // the admin DM and the hourly reminder; the Dispatch-review card is separate.
  const supplyAssign = require('./supplyAssign');
  text += `\n${supplyAssign.supplierLine(aj)}`;
  if (aj.paymentMode) text += `\n💳 ${aj.paymentMode}`;
  if (aj.salesDate) text += `\n📅 ${fmtDate(aj.salesDate)}`;
  const cart = Array.isArray(aj.cart) ? aj.cart : [];
  if (cart.length) {
    const rows = cart.map((c) => {
      const m = productTypesRepo.getMaterialInfo(c.design);
      const shadeName = c.shadeName || '';
      return { icon: m.icon, design: c.design, name: m.name, shadeRef: shadeName ? `${c.shade} - ${shadeName}` : String(c.shade || ''), quantity: c.quantity };
    });
    text += `\n\n${cartFormat.formatCart(rows)}`;
  }
  if (aj.sale_doc_file_id) text += '\n📎 Bill attached';
  // SRF-6 (R4) — where it sits and with whom (STS-1 gap G5).
  // FIX-INBOX — a DECIDED request waits on nobody. An admin's reject leaves
  // the stage where it stood, so its record kept "Waiting on an admin to
  // approve"; only the two closing lines (✅ Accepted by … / ❌ Rejected by
  // … at Dispatch) are still true once the row is decided.
  const closed = ['completed', 'rejected_by_dispatch'].includes(String(aj.stage || ''));
  const waiting = (opts.decided && !closed) ? '' : supplyAssign.waitingLine(aj);
  if (waiting) text += `\n\n${waiting}`;
  return text;
}

/**
 * Detail block for bulk/photo receive approvals (dual-admin container
 * uploads) — per-design breakdown + provenance, rendered from actionJSON.
 * Returns '' when there is nothing beyond the caller's headline.
 */
function buildReceiveDetail(aj) {
  const lines = [];
  const bales = Array.isArray(aj.bales) ? aj.bales : [];
  if (bales.length) {
    const byDesign = new Map();
    for (const b of bales) {
      const key = b.design || '?';
      const d = byDesign.get(key) || { pkgs: new Set(), yards: 0 };
      if (b.packageNo) d.pkgs.add(String(b.packageNo));
      d.yards += Number(b.yards) || 0;
      byDesign.set(key, d);
    }
    lines.push('Designs:');
    // PGN-1 — every design, within the card's room (textBudget.fitLines).
    const per = [...byDesign].map(([design, d]) => `  • ${design}: ${d.pkgs.size} bale${d.pkgs.size === 1 ? '' : 's'}, ${fmtQty(d.yards)} yds`);
    lines.push(...fitLines(per, [...byDesign.keys()]));
  } else if (aj.stagedCount) {
    // PL-3c — a whole container's rows wait in a staged file, so the card
    // had nothing to show and told the approver to "review the source file"
    // he was given no link to. The request now carries what the file holds
    // per design (written at Submit, from the very rows that are staged).
    const staged = Array.isArray(aj.stagedByDesign) ? aj.stagedByDesign : [];
    if (staged.length) {
      lines.push('Designs:');
      const per = staged.map((d) => `  • ${d.design}: ${fmtQty(d.bales)} bale${Number(d.bales) === 1 ? '' : 's'}, ${fmtQty(d.thans)} thans, ${fmtQty(d.yards)} yds`);
      lines.push(...fitLines(per, staged.map((d) => String(d.design))));
      lines.push(`ℹ️ ${fmtQty(aj.stagedCount)} rows wait in a staged file (too many for this card). Check the store, the container and these totals against the packing list before approving.`);
    } else {
      lines.push(`⚠️ ${aj.stagedCount} rows staged locally (too large for the queue row) — review the source file before approving.`);
    }
  }
  if (aj.supplier) lines.push(`Supplier: ${aj.supplier}`);
  if (aj.arrivalBatch) lines.push(`Container: ${aj.arrivalBatch}`);
  if (aj.ocrConfidence !== undefined && aj.ocrConfidence !== '') lines.push(`OCR confidence: ${Math.round(Number(aj.ocrConfidence) * 100)}%`);
  if (aj.fileHash) lines.push(`File hash: ${String(aj.fileHash).slice(0, 12)}…`);
  if (aj.sourceUrl || aj.driveLink) lines.push(`Source file: ${aj.sourceUrl || aj.driveLink}`);
  return lines.length ? `\n${lines.join('\n')}` : '';
}

/**
 * Best card we can rebuild for ANY queued actionJSON — used by the
 * reminder sweep (and anywhere else that only has the sheet row). Sale
 * actions get their full card; everything else gets a generic card that
 * surfaces every recognisable business field instead of dropping them.
 */
/**
 * APX-4 (owner 31-Jul) — human-readable request reference. Approval ids
 * are UUIDs (idempotency keys); nobody should have to read one. The ref
 * is STABLE (first 4 id characters, not a list position — "R-9DDC" means
 * the same request on every admin's screen forever) and display-only:
 * buttons and sheet rows keep the full id underneath.
 */
function shortRequestRef(requestId) {
  const clean = String(requestId || '').replace(/[^A-Za-z0-9]/g, '').toUpperCase();
  return clean ? `R-${clean.slice(0, 4)}` : 'R-????';
}

/**
 * APX-4b — human-readable transfer reference: TR-20260724-003 → "24Jul·03".
 * Anything that doesn't match the TR date format (legacy UUID transfers)
 * falls back to the stable R-XXXX ref — a raw UUID must never reach a
 * screen. Display-only; callbacks and sheet rows keep the full id.
 */
function shortTransferRef(requestId) {
  const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const m = String(requestId || '').match(/^TR-(\d{4})(\d{2})(\d{2})-(\d+)$/);
  if (!m) return shortRequestRef(requestId);
  const seq = m[4].replace(/^0+/, '') || '0';
  return `${m[3]}${MON[Number(m[2]) - 1]}·${seq.padStart(2, '0')}`;
}

/**
 * APX-4 — Add Warehouse card with CONTEXT: the existing warehouses ride
 * on the card, so a duplicate or a mix-up (a design category typed as a
 * warehouse) is caught at a glance instead of after approval.
 */
async function buildAddWarehouseCard(aj) {
  const name = String(aj.name || aj.warehouse || '').trim();
  let text = `🏭 Add Warehouse — "${name || '?'}"`;
  try {
    const inventoryRepository = require('../repositories/inventoryRepository');
    const existing = (await inventoryRepository.getWarehouses()).filter(Boolean);
    text += `\nExisting (${existing.length}): ${existing.join(' · ') || '—'}`;
    if (name && existing.some((w) => String(w).trim().toLowerCase() === name.toLowerCase())) {
      text += `\n⚠️ "${name}" ALREADY EXISTS — approving would duplicate it.`;
    }
  } catch (_) { /* context is best-effort; the card still renders */ }
  try {
    const designCategoriesRepository = require('../repositories/designCategoriesRepository');
    const cats = new Set((designCategoriesRepository.DEFAULT_CATEGORIES || []).map((c) => String(c).toLowerCase()));
    if (name && cats.has(name.toLowerCase())) {
      text += `\n⚠️ "${name}" is also a design category — check this isn't a mix-up.`;
    }
  } catch (_) { /* best-effort */ }
  return text;
}

/**
 * RMV-1 — the removal card. Two admins decide with the consequences in
 * view, so this card's job is disclosure, not persuasion.
 *
 * CARD-3 grammar: a line only when it has something to say. The
 * outstanding balance is BADGED, never a gate — the owner's decision 4,
 * mirroring §13 where a threshold badges and does not block.
 */
/**
 * REV-1 — the revert of an approved sale. Two reverts must never read the
 * same (D-4): the card names the customer, the goods and the sale it undoes.
 */
function buildRevertSaleCard(aj) {
  const lines = ['↩️ Revert sale'];
  if (aj.customer) lines.push(`Customer: ${aj.customer}`);
  if (aj.goods) lines.push(`Goods: ${aj.goods}`);
  lines.push(`Sale: ${[aj.saleDate ? fmtDate(aj.saleDate) : '', aj.saleRef ? `Ref ${aj.saleRef}` : ''].filter(Boolean).join(' · ')}`);
  lines.push('Every bale and than of this sale goes back to available.');
  lines.push('The customer\'s ledger entry for it is reversed.');
  return lines.join('\n');
}

function buildRemoveCustomerCard(aj) {
  const removing = aj.action === 'remove_customer';
  let text = removing
    ? `🚪 Remove customer — ${aj.name || '?'}`
    : `↩️ Restore customer — ${aj.name || '?'}`;

  const bits = [];
  if (aj.customer_id) bits.push(`🆔 ${aj.customer_id}`);
  if (aj.phone) bits.push(`📞 ${aj.phone}`);
  if (aj.category) bits.push(`🏷 ${aj.category}`);
  if (bits.length) text += `\n${bits.join(' · ')}`;

  const owed = Number(aj.outstanding_balance || 0);
  if (owed > 0) {
    // CUR-1 C6 — a customer-master balance on a sales-side card: side B, bare.
    text += `\n\n⚠️ *Owes ${money.sale(owed)}* — removing them does not clear it, and their ledger stays on record.`;
  }

  if (aj.supply_count) {
    text += `\n📦 ${aj.supply_count} supply record${aj.supply_count === 1 ? '' : 's'}`
      + (aj.last_supply_date ? ` · last ${aj.last_supply_date}` : '')
      + `\n_History is never rewritten — every sale stays exactly as recorded._`;
  }
  if (aj.network_children) {
    text += `\n🕸 ${aj.network_children} person(s) sit under them in the network and will be left without a parent.`;
  }

  if (aj.reason) text += `\n\n📝 Reason: ${aj.reason}`;

  text += removing
    ? `\n\n_Two admins must approve. They keep their row and full history; they stop appearing in pickers, search and the network._`
    : `\n\n_Two admins must approve. They return to pickers, search and the network._`;
  return text;
}

/**
 * SHP-1 — a batch of per-shade garment photos. Without this the reminder
 * sweep and the inbox rebuilt it as the bare generic "design photo upload"
 * card and two batches for two designs read identically (the D-4 danger).
 */
function buildShadePhotoCard(aj) {
  const shades = Array.isArray(aj.shades) ? aj.shades : [];
  let text = `🎨 Shade photos — ${aj.design || '?'}${aj.arrivalBatch ? ` · ${aj.arrivalBatch}` : ''}`;
  text += `\n${shades.length} shade(s): ${shades.map((s) => `#${s.number}${s.name ? ` ${s.name}` : ''}`).join(' · ') || '—'}`;
  text += '\nEach replaces the earlier photo for the same shade on approval.';
  return text;
}

/**
 * EDB-1 — a bale edit: before → after, row by row, from the SAME plan the
 * executor will apply. Two edits of two bales can never read identically
 * (D-4), and the approver sees exactly what the sheet will become.
 */
function buildEditBaleCard(aj) {
  const baleEdit = require('./baleEditService');
  const plan = baleEdit.buildPlan(aj.snapshot || [], aj.edits || {}, aj.numberRows);
  let text = `✏️ Edit bale ${aj.packageNo || '?'} · ${aj.design || '?'}${aj.shade ? ` · #${aj.shade}` : ''} · ${aj.warehouse || '?'}`;
  if (aj.arrivalBatch) text += ` · 📦 ${aj.arrivalBatch}`;
  // EDB-2 — the bale number itself, and every row it is written on.
  if (plan.number) {
    text += `\nBale number: ${plan.number.from} → ${plan.number.to}`;
    const all = [...(aj.snapshot || []), ...(Array.isArray(aj.numberRows) ? aj.numberRows : [])];
    const stores = new Set(all.map((r) => String(r.warehouse || '').trim().toUpperCase()).filter(Boolean));
    text += `\nevery than of the bale: ${all.length} rows${stores.size > 1 ? ` in ${stores.size} stores` : ''}`;
    const left = Array.isArray(aj.numberLeftStores) ? aj.numberLeftStores.filter(Boolean) : [];
    if (left.length) text += `\n⚠️ Another bale ${plan.number.from} at ${left.join(', ')} keeps its number.`;
  }
  const first = (aj.snapshot || [])[0] || {};
  for (const [f, v] of Object.entries(plan.header)) text += `\n${f}: ${first[f] || '—'} → ${v}`;
  for (const c of plan.yardChanges) {
    text += `\n#${c.thanNo}: ${c.from} → ${c.to} yd${c.status === 'sold' ? ` (sold → ${c.soldTo || '?'}${c.soldDate ? ` ${fmtDate(c.soldDate)}` : ''})` : ''}`;
  }
  for (const a of plan.adds) text += `\n🆕 #${a.thanNo}: ${a.yards} yd (new, available)`;
  text += `\n${plan.before.thans} thans · ${fmtQty(plan.before.yards)} yd → ${plan.after.thans} thans · ${fmtQty(plan.after.yards)} yd`;
  text += aj.label_file_id ? '\n📎 Label photo attached' : '\n⚠️ No label photo';
  if (plan.soldYardsChanged) text += '\n⚠️ Sold yardage changes — customer billed for the old figure; reconcile later (not part of this approval).';
  text += plan.number
    ? `\nRe-checked at approval: refused if the bale moved, is on the road, a waiting request names it, or ${plan.number.to} is on any row of the sheet by then.`
    : '\nRe-checked against the live sheet at approval; refused if the bale moved.';
  return text;
}

/**
 * @param {object} aj the queued actionJSON
 * @param {{requester?: string, decided?: boolean}} [opts] CARD-6 — `requester`:
 *   the requester's display name when the surface already prints it (the
 *   inbox footer), so a sale card can drop a `🧑` line that would only repeat
 *   it. FIX-INBOX — `decided`: the row is already approved or rejected (the
 *   🛂 Decided record), so a sale lists its goods as recorded with no
 *   live-stock warning and a supply request shows no waiting line
 */
async function buildCardFromActionJSON(aj, opts = {}) {
  if (!aj || typeof aj !== 'object') return 'pending action';
  try {
    if (aj.action === 'sell_package') return await buildSellPackageCard(aj, opts);
    // RET-4 — the second signer's inbox and the reminder sweep rebuild the
    // SAME card from the sheet row, than numbers and buyer included.
    if (aj.action === 'return_thans') return await buildReturnThansCard(aj, opts);
    if (aj.action === 'return_bundle') return await buildReturnBundleCard(aj, opts); // RET-5 · CARD-8
    if (aj.action === 'sale_bundle') return await buildSaleBundleCard(aj, opts);
    if (aj.action === 'supply_request') return buildSupplyRequestCard(aj, opts);
    if (aj.action === 'add_contact') {
      // ACA-1 — the inbox and the reminder draw from a reading of the
      // one-admin / two-admin switch at most one window (30 s) old; the
      // builder below is synchronous. One read attempt per window.
      if (!opts.decided) await require('./customerApprovals').settled();
      return buildAddContactCard(aj, opts);
    }
    if (aj.action === 'remove_customer' || aj.action === 'restore_customer') return buildRemoveCustomerCard(aj);
    if (aj.action === 'add_warehouse') return await buildAddWarehouseCard(aj);
    // WH-R1 — a warehouse removal / restore: what was checked, and that nothing is deleted.
    if (aj.action === 'remove_warehouse' || aj.action === 'restore_warehouse') return require('./warehouseRemovalCards').adminCard(aj, { decided: !!opts.decided });
    if (aj.action === 'design_asset_upload' && aj.kind === 'shade') return buildShadePhotoCard(aj);
    if (aj.action === 'edit_bale') return buildEditBaleCard(aj);
    // EDB-3 — a bale switch: both bales now and after, the same card the
    // other admin was sent (🛂 Approvals and the reminder rebuild it here).
    // (The inbox passes who raised it: there the two photos open from the chips under the card.)
    if (aj.action === 'switch_bales') {
      return require('./baleSwitch').approvalSummary(aj, { decided: opts.decided, chips: Object.prototype.hasOwnProperty.call(opts, 'requester') });
    }
    // EDB-4 — a sale entered on the wrong bale: the same card the other
    // admin was sent (in the inbox the photo opens from the chip under it).
    if (aj.action === 'move_bale_sales') {
      return require('./baleSaleMove').approvalSummary(aj, { decided: opts.decided, chips: Object.prototype.hasOwnProperty.call(opts, 'requester') });
    }
    // REV-1 — a revert raised from the tap door says WHICH sale it undoes.
    // A row raised by the old typed line carries only an id and falls
    // through to the generic card, as before.
    if (aj.action === 'revert_sale_bundle' && aj.saleRef) return buildRevertSaleCard(aj);
    // CUR-1 S-CUR rule 5 — PAY-1 money LEAVING the office is SIDE A. The
    // inbox and the reminder sweep rebuild it from the queue row through the
    // side-A builder (₦ printed there, never here), instead of the generic
    // field list below, which knows no `amount_ngn` and used to print the
    // bare action label — two payment requests read identically (D-4).
    if (aj.action === 'request_payment') {
      return require('./paymentCards').buildApprovalSummary({ ...aj, payee_type: aj.payee_type || '?' });
    }
    // FIX-INBOX — two more side-A rows the generic list below knows no field
    // of, so the inbox card and the hourly reminder read only "register
    // payment account" / "record office expense" and the second admin signed
    // without seeing the holder, number and bank, or the items and total.
    // Both go to the builder of their first chat card, fed from the queue row.
    if (aj.action === 'register_payment_account') {
      return require('./paymentCards').buildAccountSummary({ ...aj, owner_name: aj.owner_name || '?', owner_type: aj.owner_type || '?' });
    }
    if (aj.action === 'record_office_expense' && Array.isArray(aj.items) && aj.items.length) {
      return require('./branchOpsService').buildExpenseApprovalSummary(aj);
    }
    // PRC-2 (owner, 16-Nov-2026) — a customer's payment IN is rebuilt from
    // the row through the card its first DM used, so the inbox, the reminder,
    // the nudge and the second admin all read the same card (outstanding,
    // the asked admin, who entered the amount). Every caller of this
    // function is admin-facing (inbox, reminder, nudge, the admin API).
    if (aj.action === 'record_payment' && aj.customer) {
      return await buildPaymentCard(aj, { createdAt: opts.createdAt, requesterId: opts.requesterId, decided: opts.decided });
    }
    // BKP-3 — the release of a backup: what is handed over, and to whom.
    if (aj.action === 'release_backup') return buildBackupReleaseCard(aj, { decided: opts.decided });
    // CAT-E1 — a catalogue entry: every line with the number it changes, the
    // card the admins were sent (🛂 Approvals and the reminder rebuild it from
    // the row). The record of a decided one also lists what was left as it was.
    if (aj.action === 'catalog_entry') return require('./catalogueEntry').approvalSummary(aj, { decided: opts.decided });
    // CAT-L1 — a catalogue supply, loan or return: size, quantity, recipient and load.
    if (['catalog_supply', 'catalog_loan', 'catalog_return'].includes(aj.action)) return buildCatalogueMoveCard(aj);
    // PL-3c — a bulk receive. The card an admin is SENT lists the totals and
    // the designs; this copy (🛂 Approvals, the hourly reminder) showed the
    // store, the container and the supplier only, and it is the one an admin
    // approves from after a failed attempt.
    if (aj.action === 'bulk_receive_goods') {
      const total = aj.totalBales
        ? `\nTotal: ${fmtQty(aj.totalBales)} bales / ${fmtQty(aj.totalThans)} thans · ${fmtQty(aj.totalYards, { maxFraction: 2 })} yds`
        : '';
      return `${actionLabel(aj.action)}\nWarehouse: ${aj.warehouse || '—'}${total}${buildReceiveDetail(aj)}`;
    }
  } catch (_) { /* fall through to generic */ }
  const parts = [actionLabel(aj.action)];
  // CUR-1 S-CUR rule 5 — `price` / `amount` print RAW (bare) here, which is
  // right for every side-B row (price updates, sale figures). Never add a
  // side-A money key (`amount_ngn`, an expense amount) to this list: an
  // outgoing payment must reach a side-A builder, as `request_payment` does
  // above.
  const fields = [
    ['customer', 'Customer'], ['customer_name', 'Customer'], ['name', 'Name'],
    ['design', 'Design'], ['shade', 'Shade'], ['packageNo', 'Bale'],
    ['warehouse', 'Warehouse'], ['toWarehouse', 'To'], ['arrivalBatch', 'Container'],
    ['price', 'Price'], ['amount', 'Amount'], ['bank_name', 'Bank'],
    ['phone', 'Phone'], ['grnId', 'GRN'], ['supplier', 'Supplier'],
    // TRM-1 — without these the arming card said only "🔁 arm task
    // reminders", so a second admin arming two people's tasks the same day
    // saw two identical chips and signed blind.
    ['title', 'Task'], ['doer_name', 'Doer'],
  ];
  const seen = new Set();
  for (const [key, label] of fields) {
    if (aj[key] === undefined || aj[key] === null || aj[key] === '' || seen.has(label)) continue;
    seen.add(label);
    parts.push(`${label}: ${aj[key]}`);
  }
  return parts.join('\n');
}

/**
 * CARD-3 (owner, 10-Aug-2026): "No need to write a big reason stating
 * everything explicitly like 'requires admin approval' — just write sent
 * for approval. It will not always be approved by an admin."
 *
 * Every queued row carries a riskReason, and most of them are boilerplate
 * that repeats what the card's own header already says — and names the
 * approver's ROLE, which is wrong now that approval rights are moving to
 * other roles. Strip the boilerplate sentences; keep anything that is a
 * real fact about THIS request (a backdated sale, a threshold breach).
 *
 * @param {string} reason
 * @returns {string}
 */
const BOILERPLATE_REASON = /\b(requires?|require)\s+(a\s+|an\s+)?(admin|second admin|dual[- ]admin|manager)?\s*approval\b/i;
// CARD-9 (owner, 20-Nov-2026) — the "two-admin" / "2-admin" sentence is
// boilerplate ONLY on a card that says so itself: the two return cards print
// "🔏 Dual-admin return — n signed so far." (review 1, R1-6: a payment, an
// office-expense batch, a goods receipt … have no such line, so on them the
// sentence is the only place the admin learns their tap will not complete
// the request — it stays). "2nd admin" is not matched either (as before).
const TWO_ADMIN_REASON = /\b(requires?|require)\s+(two[- ]admin|2[- ]admin)\s*approval\b/i;
/** The request types whose card carries its own signed-so-far line. */
const OWN_SIGNATURE_LINE_ACTIONS = new Set(['return_thans', 'return_bundle']);
function printsOwnSignatureLine(action) {
  return OWN_SIGNATURE_LINE_ACTIONS.has(String(action || ''));
}
/**
 * CARD-9 — the part of a riskReason that is a fact about THIS request, or
 * '' when every sentence was boilerplate. The approval message prints a
 * reason line only when this is non-empty.
 *
 * @param {string} reason
 * @param {{ownSignatureLine?: boolean}} [opts] true when the card itself says
 *   how many admins signed (printsOwnSignatureLine) — then the two-admin
 *   sentence repeats it and is dropped too
 * @returns {string}
 */
function reasonFact(reason, opts = {}) {
  const dropTwoAdmin = !!(opts && opts.ownSignatureLine);
  return String(reason || '')
    .split(/(?<=\.)\s+|\n+/)
    .map((s) => s.trim())
    .filter((s) => s && !BOILERPLATE_REASON.test(s) && !(dropTwoAdmin && TWO_ADMIN_REASON.test(s)))
    .join(' ');
}
function shortReason(reason) {
  return reasonFact(reason) || 'Sent for approval';
}

/**
 * Forward a request's attachments (bill photo, receipt, …) to every admin
 * except excludeId — the same loop the classic sale card runs at
 * telegramController 6205-6216, shared. Best-effort per admin; returns how
 * many sends succeeded so callers can surface total failure.
 *
 * @param {object} bot
 * @param {string} requestId
 * @param {Array<{fileId:string,kind?:'photo'|'document',caption?:string}>} attachments
 * @param {string|undefined} excludeId
 * @param {{only?:Array<string|number>}} [opts] `only`: send to these admins alone (a reminder's audience)
 */
async function forwardAttachmentsToAdmins(bot, requestId, attachments, excludeId, opts = {}) {
  let sent = 0;
  const only = Array.isArray(opts && opts.only) ? new Set(opts.only.map(String)) : null;
  for (const att of attachments || []) {
    if (!att || !att.fileId) continue;
    const caption = att.caption || `📷 Sales bill for request ${requestId}`;
    for (const adminId of config.access.adminIds) {
      if (excludeId && String(adminId) === String(excludeId)) continue;
      if (only && !only.has(String(adminId))) continue;
      const asDoc = att.kind === 'document';
      try {
        if (asDoc) await bot.sendDocument(adminId, att.fileId, { caption });
        else await bot.sendPhoto(adminId, att.fileId, { caption });
        sent += 1;
      } catch (e) {
        // Telegram will not re-send a file as a different type, and a stored
        // kind can be wrong (old rows, a picture sent as a File). The other
        // sender is the fallback — the same swap the approvals inbox does,
        // without which a File-sent photo reaches no admin at all.
        try {
          if (asDoc) await bot.sendPhoto(adminId, att.fileId, { caption });
          else await bot.sendDocument(adminId, att.fileId, { caption });
          sent += 1;
        } catch (e2) {
          logger.warn(`approvalCards: attachment to admin ${adminId} failed for ${requestId}: ${e.message} / ${e2.message}`);
        }
      }
    }
  }
  return sent;
}

module.exports = {
  billMarks, // VRF-5
  resolveUserLabel,
  lookupUser,
  approverText,
  actionLabel,
  _resetNameCacheForTests,
  _setNameAskMsForTests,
  sortSaleItems,
  // CARD-4 — the one enrichment every sale door resolves goods through.
  enrichBundleItems,
  shortReason,
  reasonFact, // CARD-9
  printsOwnSignatureLine, // CARD-9 review 1
  shortRequestRef,
  shortTransferRef,
  buildAddWarehouseCard,
  buildSaleCard,
  foldWholeBales, // SELL-T3e
  buildSellPackageCard,
  buildReturnCard,
  buildReturnThansCard,
  returnBundleLines, // RET-5
  shadeNamesFor,
  shadeHeading,
  buildReturnBundleCard,
  buildSaleBundleCard,
  buildAddContactCard,
  buildBackupReleaseCard,
  buildCatalogueMoveCard, // CAT-L1
  buildRemoveCustomerCard,
  buildRevertSaleCard,
  keyboardForRequest,
  buildSupplyRequestCard,
  buildPaymentCard,
  buildRemoveBankCard,
  customerContact,
  buildReceiveDetail,
  buildCardFromActionJSON,
  forwardAttachmentsToAdmins,
};
