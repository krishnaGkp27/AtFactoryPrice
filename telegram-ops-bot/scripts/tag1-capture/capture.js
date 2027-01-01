'use strict';

/**
 * TAG-1 GUIDE — the cards the two-page staff guide "Tag a customer's shop"
 * shows, captured from the bot's REAL code.
 *
 * Run (from telegram-ops-bot/):
 *   node scripts/tag1-capture/capture.js > shoptag.json
 *
 * Used by scripts/build-shop-tag-guide.py (docs/TAG-1_SHOP_TAG_GUIDE.pdf).
 *
 * The worked example: on Thursday 31-Dec-2026 Abdul (Sales, Kano office)
 * stands at the shop of Bello Fabrics, tags it and sends it; he tags two more
 * and saves them; he tags a shop nobody has on the list. Krishna (admin) opens
 * the first tag, sees the map and approves it under Cashmere; rejects another;
 * tags a shop of his own. Every shop is made up, and so is the position.
 *
 * Prints ONE JSON document on stdout; every log line goes to stderr. Stops
 * (exit 2) when the bot did not do what the guide says it does.
 *
 * What is real: the controller (handleMessage / handleCallbackQuery /
 * handleLocationMessage), shopTagFlow, shopPlacesFlow, shopTags, the cards, the
 * tick. What is faked, as the project's own tests fake it
 * (test/characterization/shopTagCorners.test.js): the Sheets client, the
 * Telegram bot, the intent parser (never reached), the clock, and the tags'
 * database (the repository's in-memory twin). Nothing is written anywhere.
 */

const util = require('util');
const toErr = (...a) => { process.stderr.write(`${a.map((x) => (typeof x === 'string' ? x : util.inspect(x, { depth: 3 }))).join(' ')}\n`); };
console.log = toErr; console.info = toErr; console.warn = toErr; console.error = toErr; console.debug = toErr;

/* ── a fixed clock: Thursday 31-Dec-2026, 10:40 Lagos ── */
const RealDate = Date;
let NOW = RealDate.UTC(2026, 11, 31, 9, 40, 0);
class FixedDate extends RealDate {
  constructor(...args) { if (args.length === 0) super(NOW); else super(...args); }
  static now() { return NOW; }
}
global.Date = FixedDate;
const later = (minutes) => { NOW += minutes * 60000; };

/* ── the cast, before the harness is required ── */
process.env.ADMIN_IDS = '777,888';
process.env.EMPLOYEE_IDS = '31';
const KRISHNA = '777'; const MUSA = '888'; const ABDUL = '31';

const path = require('path');
const BOT_ROOT = process.env.BOT_ROOT || path.join(__dirname, '..', '..');
const H = (p) => require(path.join(BOT_ROOT, 'test', 'helpers', p));
const { createFakeBot } = H('fakeBot');
const { createFakeSheets } = H('fakeSheets');
const { installFakeSheets, installFakeIntent, loadController, SRC } = H('controllerHarness');

const user = (id, name, role, dept, store) => [id, name, role, '', 'basic', 'active', '', dept, store, '', ''];
const SHOPS = ['Bello Fabrics', 'Danjuma Stores', 'Garba & Sons', 'Halima Textiles', 'Ibrahim Tex', 'Lawal Stores', 'Nasiru Fabrics', 'Okoro Clothing', 'Sani Textiles', 'Yusuf Stores'];
const fake = createFakeSheets({
  Users: [['user_id', 'name', 'role', 'branch', 'access_level', 'status', 'created_at', 'department', 'warehouses', 'manages', 'notification_prefs'],
    user(KRISHNA, 'Krishna', 'admin', 'Admin', ''), user(MUSA, 'Musa', 'admin', 'Admin', ''), user(ABDUL, 'Abdul', 'employee', 'Sales', 'Kano office')],
  Departments: [['dept_id', 'dept_name', 'allowed_activities', 'status', 'created_at', 'parent_department', 'warehouses'],
    ['D1', 'Sales', 'supply_request,check_stock,customer_details', 'active', '', '', '']],
  Customers: [['customer_id', 'name', 'phone', 'address', 'category', 'credit_limit', 'outstanding_balance', 'payment_terms', 'notes', 'status', 'created_at', 'updated_at', 'aliases', 'stores', 'first_sale_at'],
    ...SHOPS.map((name, i) => [`CUST-${i + 1}`, name, '', '', 'Retail', 0, 0, 'COD', '', 'Active', '', '', '[]', 'Kano office', '2026-05-01'])],
  Settings: [['Key', 'Value', 'UpdatedAt']],
});
installFakeSheets(fake);
let intentCalls = 0;
installFakeIntent(() => { intentCalls += 1; return { action: 'unknown', confidence: 0 }; });
const controller = loadController();
const src = (rel) => require(path.join(SRC, rel));
const repo = src('repositories/shopTagsRepository');
repo._internals.useMemory(true);

/* ── what stands on each phone ── */
const bot = createFakeBot();
const phones = new Map([KRISHNA, MUSA, ABDUL].map((u) => [u, new Map()]));
const on = (chat) => phones.get(String(chat)) || new Map();
const rowsOf = (o) => (o && o.reply_markup && o.reply_markup.inline_keyboard) || [];
const wrap = (m, then) => { const real = bot[m].bind(bot); bot[m] = async (...a) => { const out = await real(...a); then(out, ...a); return out; }; };
wrap('sendMessage', (m, chat, text, o) => on(chat).set(m.message_id, { id: m.message_id, text, mode: (o && o.parse_mode) || '', rows: rowsOf(o), share: !!(o && o.reply_markup && o.reply_markup.keyboard) }));
wrap('sendLocation', (m, chat, lat, lng, o) => on(chat).set(m.message_id, { id: m.message_id, text: '', map: true, protect: !!(o && o.protect_content), rows: [] }));
wrap('sendVenue', (m, chat, lat, lng, title, address, o) => on(chat).set(m.message_id, { id: m.message_id, text: `${title}\n${address}`, map: true, protect: !!(o && o.protect_content), rows: rowsOf(o) }));
wrap('editMessageText', (_, text, o) => on(o.chat_id).set(o.message_id, { ...(on(o.chat_id).get(o.message_id) || {}), id: o.message_id, text, mode: o.parse_mode || '', rows: rowsOf(o) }));
wrap('deleteMessage', (_, chat, id) => on(chat).delete(id));

let n = 0;
const all = (uid) => [...phones.get(uid).values()];
const press = (uid, data, id) => controller.handleCallbackQuery(bot, { id: `q${n += 1}`, data, from: { id: Number(uid) }, message: { chat: { id: Number(uid), type: 'private' }, message_id: id } });
function fail(why) { toErr(`CAPTURE STOPPED: ${why}`); process.exit(2); }
async function tap(uid, label) {
  const m = all(uid).reverse().find((x) => x.rows.flat().some((b) => b.text === label));
  if (!m) fail(`no button "${label}" on ${uid}'s phone:\n${all(uid).map((x) => x.text).join('\n--\n')}`);
  later(0.2);
  await press(uid, m.rows.flat().find((b) => b.text === label).callback_data, m.id);
}
const share = (uid, at, accuracy = 18) => controller.handleLocationMessage(bot, {
  message_id: 9000 + (n += 1), date: Math.floor(NOW / 1000), from: { id: Number(uid) }, chat: { id: Number(uid), type: 'private' },
  location: { latitude: at[0], longitude: at[1], horizontal_accuracy: accuracy },
});
const say = (uid, text) => controller.handleMessage(bot, { message_id: 9000 + (n += 1), text, from: { id: Number(uid), first_name: 'X' }, chat: { id: Number(uid), type: 'private' } });
const cards = {};
function keep(name, uid, starts) {
  const m = all(uid).reverse().find((x) => x.text.startsWith(starts));
  if (!m) fail(`no message that starts "${starts}" on ${uid}'s phone:\n${all(uid).map((x) => x.text).join('\n--\n')}`);
  cards[name] = { text: m.text, mode: m.mode || '', buttons: m.rows.map((r) => r.map((b) => b.text)), map: !!m.map, share: !!m.share };
}
const A = [12.0101, 8.5202]; const B = [12.0151, 8.5212]; const C = [12.0201, 8.5222]; const D = [12.0251, 8.5232]; const E = [12.0301, 8.5242];
const openTile = (uid) => press(uid, 'act:tag_shop', 400 + (n += 1));

(async () => {
  /* page 1: the person who tags */
  await openTile(ABDUL);
  keep('tile', ABDUL, '🏪 Tag a shop');
  keep('shareLine', ABDUL, '👇');
  later(1);
  await share(ABDUL, A);
  keep('ack', ABDUL, '📍 Position saved');
  keep('who', ABDUL, '👤 Whose shop is this?');
  await tap(ABDUL, 'Bello Fabrics');
  keep('check', ABDUL, '🏪 Check and send');
  await tap(ABDUL, '☐ Cashmere');
  await tap(ABDUL, '✅ Send for approval');
  keep('receipt', ABDUL, '📨 Sent for approval');
  for (const [name, at] of [['Danjuma Stores', B], ['Garba & Sons', C]]) {
    later(12);
    await openTile(ABDUL); await share(ABDUL, at); await tap(ABDUL, name); await tap(ABDUL, '➕ Save this, tag another');
  }
  keep('tileSaved', ABDUL, '🏪 Tag a shop');
  await tap(ABDUL, '🗂 My saved tags (2)');
  keep('saved', ABDUL, '🗂 My saved tags');
  await tap(ABDUL, '✅ Send all (2)');
  later(9);
  await openTile(ABDUL); await share(ABDUL, D);
  await tap(ABDUL, '🆕 New customer');
  keep('newPrompt', ABDUL, '🆕 New customer');
  await say(ABDUL, 'Blue gate, Kwari');
  await tap(ABDUL, '✅ Send for approval');
  keep('newReceipt', ABDUL, '📨 Sent for approval · T-0004');
  keep('prospect', ABDUL, '🆕 "Blue gate, Kwari"');

  /* page 2: the admin */
  keep('notice', KRISHNA, '🏪 Shop tag to approve · T-0001');
  const tapOn = async (uid, starts, label) => {
    const m = all(uid).find((x) => x.text.startsWith(starts));
    if (!m) fail(`no "${starts}"`);
    await press(uid, m.rows.flat().find((b) => b.text === label).callback_data, m.id);
  };
  later(3);
  await tapOn(KRISHNA, '🏪 Shop tag to approve · T-0001', '📍 Open to approve');
  const map = all(KRISHNA).find((m) => m.map);
  if (!map || !map.protect) fail('the map was not sent, or it can be forwarded');
  keep('open', KRISHNA, '🏪 T-0001');
  await tap(KRISHNA, '☐ Cashmere');
  keep('ticked', KRISHNA, '🏪 T-0001');
  await tap(KRISHNA, '✅ Approve under Cashmere');
  keep('approved', ABDUL, '✅ Approved by Krishna');
  keep('musaDone', MUSA, '🏪 T-0001');
  await tapOn(KRISHNA, '🏪 Shop tag to approve · T-0004', '📍 Open to approve');
  keep('unnamed', KRISHNA, '🏪 T-0004');
  await tap(KRISHNA, '❌ Reject');
  keep('rejectAsk', KRISHNA, '❌ Reject');
  await tap(KRISHNA, '⬅ Back');
  await openTile(KRISHNA);
  keep('adminTile', KRISHNA, '🏪 Tag a shop');
  await tap(KRISHNA, '⏳ Waiting tags (3)');
  keep('waiting', KRISHNA, '⏳ Shop tags waiting');
  later(20);
  await openTile(KRISHNA); await share(KRISHNA, E); await tap(KRISHNA, 'Lawal Stores');
  await tap(KRISHNA, '☐ Chinos');
  keep('own', KRISHNA, '🏪 ');
  await tap(KRISHNA, '✅ Save');
  keep('ownSaved', KRISHNA, '✅ Saved');

  const rows = repo._internals.rows();
  const places = Object.values(await repo.placeCounts()).reduce((a, b) => a + b, 0);
  process.stdout.write(`${JSON.stringify({
    cards, intentCalls, places,
    statuses: rows.map((r) => [r.id, r.status]),
    positions: [A, B, C, D, E].map(([lat, lng]) => [String(lat), String(lng)]),
  })}\n`);
  process.exit(0);
})().catch((e) => { toErr(e); process.exit(2); });
