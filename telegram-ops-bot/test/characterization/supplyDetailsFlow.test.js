'use strict';

/**
 * SFS-2 — 📦 Supply Details → 🏭 Warehouse wise: warehouse → designs → that
 * design's dates, oldest first → who took it, shade by shade (the owner's
 * sketch of 29-Dec-2026), and 📆 Pick dates to narrow it to a duration (his
 * words the same day). Driven through the REAL controller and the REAL
 * inventory repository over an in-memory sheet, on a bot that refuses what
 * Telegram refuses. Made-up customers, numbers and ids only.
 */

process.env.ADMIN_IDS = '777';
process.env.EMPLOYEE_IDS = '4242';

const path = require('path');
const test = require('node:test');
const assert = require('node:assert/strict');

const { createFakeBot } = require('../helpers/fakeBot');
const { createFakeSheets } = require('../helpers/fakeSheets');
const { installFakeSheets, installFakeIntent, loadController, SRC } = require('../helpers/controllerHarness');
const telegramMarkdown = require('../helpers/telegramMarkdown');

const HEAD = ['PackageNo', 'Indent', 'CSNo', 'Design', 'Shade', 'ThanNo', 'Yards', 'Status', 'Warehouse', 'PricePerYard', 'DateReceived', 'SoldTo', 'SoldDate', 'NetMtrs', 'NetWeight', 'UpdatedAt', 'ProductType', 'bale_uid', 'added_at', 'grn_id', 'bin_location', 'arrival_batch', 'design_category'];
const fake = createFakeSheets({ Inventory: [HEAD], Settings: [['Key', 'Value']], Users: [['user_id']] });
installFakeSheets(fake);
installFakeIntent(() => ({ action: 'unknown', confidence: 0 }));
const controller = loadController();

const inventoryRepository = require(path.join(SRC, 'repositories/inventoryRepository'));
const designAssetsRepository = require(path.join(SRC, 'repositories/designAssetsRepository'));
const sessionStore = require(path.join(SRC, 'utils/sessionStore'));
const flow = require(path.join(SRC, 'flows/supplyDetailsFlow'));

// The catalogue's colour names: one list for Mar26, another for Jul26.
const NAMES = { MAR26: ['White', 'Off White', 'Gray', 'Teal', 'Navy', 'Black'], JUL26: ['Navy', 'Black', 'White', 'Gray', 'Teal', 'Off White'] };
designAssetsRepository.findActive = async (design, box) => {
  const n = /^90/.test(String(design)) ? NAMES[String(box || 'Mar26').toUpperCase()] : null;
  return n ? { design, shades: n.map((name, i) => ({ number: i + 1, name })) } : null;
};
designAssetsRepository.findLatest = async () => null;

const KANO = 'Kano office';
let uid = 0;
const sheet = () => fake._store.get('Inventory');

/** One bale on the shelf; `shade` may list one shade a than. */
function bale(no, design, shade, { wh = KANO, box = 'Mar26', thans = 5, yards = 30 } = {}) {
  const shades = Array.isArray(shade) ? shade : new Array(thans).fill(shade);
  shades.forEach((sh, i) => {
    const r = new Array(HEAD.length).fill('');
    r[0] = String(no); r[3] = design; r[4] = String(sh); r[5] = String(i + 1); r[6] = String(yards);
    r[7] = 'available'; r[8] = wh; r[9] = '1450'; r[17] = `U${uid += 1}`; r[21] = box;
    sheet().push(r);
  });
  inventoryRepository.invalidateCache();
}
/** Sell thans of a bale (all of them unless named). */
function sell(customer, day, no, thans) {
  for (const r of sheet().slice(1)) {
    if (r[0] !== String(no) || r[7] === 'sold' || (thans && !thans.includes(Number(r[5])))) continue;
    r[7] = 'sold'; r[11] = customer; r[12] = day;
  }
  inventoryRepository.invalidateCache();
}
function giveBack(no) {
  for (const r of sheet().slice(1)) if (r[0] === String(no)) { r[7] = 'available'; r[11] = ''; r[12] = ''; }
  inventoryRepository.invalidateCache();
}

/** A phone: taps go to the real controller, every screen is read back as a person sees it. */
class Phone {
  constructor(user = '777') {
    this.user = user;
    this.bot = telegramMarkdown.strict(createFakeBot());
    this.refused = [];
    for (const k of ['sendMessage', 'editMessageText']) {
      const send = this.bot[k];
      this.bot[k] = async (...a) => { try { return await send(...a); } catch (e) { this.refused.push(e.message); throw e; } };
    }
  }

  async tap(data) {
    this.bot.calls.length = 0;
    await controller.handleCallbackQuery(this.bot, { id: 'q', data, from: { id: this.user, first_name: 'Test' }, message: { chat: { id: Number(this.user), type: 'private' }, message_id: 55 } });
    const drawn = this.bot.calls.filter((c) => /sendMessage|editMessageText/.test(c.method));
    this.drawn = drawn.length;
    const c = drawn[drawn.length - 1];
    if (!c) return null;
    this.text = c.args.opts && c.args.opts.parse_mode === 'Markdown' ? telegramMarkdown.parse(c.args.text).text : c.args.text;
    this.kb = c.args.opts.reply_markup.inline_keyboard;
    this.rows = this.kb.map((row) => row.map((b) => b.text));
    return this.text;
  }

  button(re) {
    const b = this.kb.flat().find((x) => (re instanceof RegExp ? re.test(x.text) : x.text === re));
    assert.ok(b, `no button ${re} on ${JSON.stringify(this.rows)}`);
    return b.callback_data;
  }

  async press(re) { return this.tap(this.button(re)); }

  async open(warehouse) {
    await this.tap('sd:warehouse');
    return this.press(`🏭 ${warehouse}`);
  }
}

test.beforeEach(() => {
  fake._store.set('Inventory', [HEAD]);
  uid = 0;
  inventoryRepository.invalidateCache();
  sessionStore.clear('777');
  sessionStore.clear('4242');
});

/** The owner's own example: 9043-A at Kano office, 07 Feb 2t, 11 Feb 11t. */
function owner() {
  bale(6101, '9043-A', 1);
  bale(6104, '9043-A', 1);
  bale(6102, '9043-A', 2);
  bale(6103, '9043-A', 3);
  bale(7001, '9006', 1);
  bale(8001, '9006', 1, { wh: 'Lagos' });
  sell('Customer A', '2026-02-07', 6101, [1, 2]);
  sell('Customer B', '2026-02-11', 6101, [3, 4]);
  sell('Customer B', '2026-02-11', 6104, [1, 2]);
  sell('Customer B', '2026-02-11', 6102);
  sell('Customer B', '2026-02-11', 6103, [1, 2]);
  sell('Customer C', '2026-03-02', 7001, [1]);
  sell('Customer C', '2026-03-05', 8001);
}

test('SFS-2: the three steps of the owner\'s sketch, word for word', async () => {
  owner();
  const p = new Phone('4242'); // an employee, as today
  await p.tap('sd:warehouse');
  assert.equal(p.text, '📦 Supply Details\n\nPick a warehouse to see its designs.');
  assert.deepEqual(p.rows, [['🏭 Lagos'], ['🏭 Kano office'], ['❌ Close'], ['🏠 Back to menu']]);

  await p.press('🏭 Kano office');
  assert.equal(p.text, '📦 Supply Details — Kano office\n2 designs · 14t · all containers\n\nMost supplied first');
  assert.deepEqual(p.rows, [
    ['9043-A (13t)', '9006 (1t)'],
    ['Show in bales + thans'],
    ['📆 Pick dates'],
    ['⬅ Warehouses', '❌ Close'],
  ]);

  await p.press('9043-A (13t)');
  assert.equal(p.text, '🧵 9043-A · Kano office\n13t on 2 dates\n07 Feb – 11 Feb 2026\n\nOldest first');
  assert.deepEqual(p.rows, [
    ['07 Feb · 2t', '11 Feb · 11t'],
    ['Show in bales + thans'],
    ['📆 Pick dates'],
    ['⬅ Designs', '❌ Close'],
  ]);

  await p.press('11 Feb · 11t');
  assert.equal(p.text, '🧵 9043-A · Kano office\n📅 11 Feb 2026 · 🚢 Mar26\n\n'
    + '👤 Customer B\n 1 - White · 4t (6101, 6104)\n 2 - Off White · 5t (6102)\n 3 - Gray · 2t (6103)\n\n'
    + 'Total: 11t · 330 yds');
  assert.deepEqual(p.rows, [['Show in bales + thans'], ['⬅ Dates', '❌ Close']]);

  // Back steps through the same screens (a double tap goes one step, not
  // two); Close ends the flow.
  const back = p.button('⬅ Dates');
  await p.tap(back); await p.tap(back);
  assert.match(p.text, /Oldest first$/);
  await p.press('⬅ Designs');
  assert.match(p.text, /Most supplied first$/);
  await p.press('⬅ Warehouses');
  assert.match(p.text, /Pick a warehouse/);
  await p.press('❌ Close');
  assert.equal(p.text, '📦 Closed.');
  assert.equal(sessionStore.get('4242'), null);
  assert.deepEqual(p.refused, []);
});

test('SFS-2: the switch counts whole bales, keeps its place across the screens, and a double tap does not flip it back', async () => {
  owner();
  const p = new Phone();
  await p.open(KANO);
  const toBales = p.button('Show in bales + thans');
  await p.tap(toBales);
  assert.deepEqual(p.rows[0], ['9043-A (1B + 8t)', '9006 (1t)']);
  assert.match(p.text, /2 designs · 1B \+ 9t · all containers/);
  await p.tap(toBales); // the same button again, as a double tap sends it
  assert.deepEqual(p.rows[0], ['9043-A (1B + 8t)', '9006 (1t)']);
  await p.press(/^9043-A/);
  assert.match(p.text, /\n1B \+ 8t on 2 dates\n/);
  assert.deepEqual(p.rows, [['07 Feb · 2t', '11 Feb · 1B + 6t'], ['Show in thans'], ['📆 Pick dates'], ['⬅ Designs', '❌ Close']]);
  await p.press(/^11 Feb/);
  assert.match(p.text, /\n 2 - Off White · 1B \(6102\)\n/);
  assert.match(p.text, /\nTotal: 1B \+ 6t · 330 yds$/);
  await p.press('Show in thans');
  assert.match(p.text, /\nTotal: 11t · 330 yds$/);
  // Lagos opens in thans too (the sketch's first warehouse), and says 1B on the switch.
  await p.press('⬅ Dates'); await p.press('⬅ Designs'); await p.press('⬅ Warehouses');
  await p.press('🏭 Lagos');
  assert.deepEqual(p.rows[0], ['9006 (5t)']);
  await p.press('Show in bales + thans');
  assert.deepEqual(p.rows[0], ['9006 (1B)']);
});

test('SFS-2: B is a bale ONE customer took whole on ONE date from this warehouse', async () => {
  bale(1, '9006', 1); sell('Customer A', '2026-04-01', 1);                                         // whole, in Kano: 1B
  bale(2, '9006', 1); sell('Customer A', '2026-04-01', 2, [1, 2]); sell('Customer B', '2026-04-01', 2, [3, 4, 5]); // shared
  bale(3, '9006', 1); sell('Customer A', '2026-04-01', 3, [1, 2, 3, 4]); sell('Customer A', '2026-04-02', 3, [5]); // two dates
  bale(4, '9006', 1); sell('customer a', '2026-04-01', 4);                                          // one customer, two spellings
  bale(5, '9006', 1); sheet()[sheet().length - 1][8] = 'Lagos'; inventoryRepository.invalidateCache(); sell('Customer A', '2026-04-01', 5); // sold from two warehouses
  const p = new Phone();
  await p.open(KANO); await p.press('Show in bales + thans');
  assert.deepEqual(p.rows[0], ['9006 (2B + 14t)']);
  await p.press(/^9006/);
  assert.deepEqual(p.rows[0], ['01 Apr · 2B + 13t', '02 Apr · 1t']);
  await p.press(/^01 Apr/);
  assert.match(p.text, /👤 Customer A · 2B \+ 10t\n 1 - White · 2B \+ 10t \(1, 2, 3, 4, 5\)\n\n👤 Customer B · 3t\n 1 - White · 3t \(2\)\n\nTotal: 2B \+ 13t · 690 yds/);
});

test('SFS-2: a whole bale of several colours is one line in bales, so the lines add up to the total', async () => {
  bale(6120, '9043-B', [1, 2, 3, 4, 5, 6]);
  bale(6123, '9043-B', [1, 2, 3, 4, 5, 6]);
  bale(6121, '9043-B', 1);
  bale(6122, '9043-B', 3);
  for (const no of [6120, 6123, 6121]) sell('Customer A', '2026-08-19', no);
  sell('Customer B', '2026-08-19', 6122, [1, 2, 3]);
  const p = new Phone();
  await p.open(KANO); await p.press(/^9043-B/); await p.press(/^19 Aug/);
  assert.match(p.text, /👤 Customer A · 17t\n 1 - White · 7t \(6120, 6121, 6123\)\n 2 - Off White · 2t \(6120, 6123\)/);
  await p.press('Show in bales + thans');
  assert.match(p.text, /👤 Customer A · 3B\n 1 - White · 1B \(6121\)\n Multi-colour · 2B \(6120, 6123\)\n\n👤 Customer B · 3t\n 3 - Gray · 3t \(6122\)\n\nTotal: 3B \+ 3t · 600 yds/);
});

test('SFS-2: two containers on one date are separate lines with their own colour names', async () => {
  bale(6101, '9043-A', 1); bale(6101, '9043-A', 1, { box: 'Jul26' });
  sell('Customer A', '2026-08-04', 6101);
  const p = new Phone();
  await p.open(KANO); await p.press(/^9043-A/); await p.press(/^04 Aug/);
  assert.match(p.text, /📅 04 Aug 2026 · 🚢 Jul26 \+ Mar26\n\n👤 Customer A\n 1 - Navy · 5t \(6101\) · Jul26\n 1 - White · 5t \(6101\) · Mar26\n/);
});

test('SFS-2: no shade reads Mixed, an unnamed shade its number, a than with no bale number a ?', async () => {
  bale(6501, '77019', '', { box: 'Dec26B', thans: 2 });
  bale(6502, '77019', 3, { box: 'Dec26B', thans: 1 });
  bale('', '77019', 3, { box: 'Dec26B', thans: 2 });
  sell('Customer A', '2026-12-20', 6501); sell('Customer A', '2026-12-20', 6502); sell('Customer A', '2026-12-20', '');
  const p = new Phone();
  await p.open(KANO); await p.press(/^77019/); await p.press(/^20 Dec/);
  assert.match(p.text, /🚢 Dec26B\n\n👤 Customer A\n Mixed · 2t \(6501\)\n Shade 3 · 3t \(\?, 6502\)\n\nTotal: 5t · 150 yds/);
  await p.press('Show in bales + thans');
  assert.match(p.text, /\n Mixed · 1B \(6501\)\n Shade 3 · 1B \+ 2t \(\?, 6502\)\n\nTotal: 2B \+ 2t/);
});

test('SFS-2: names with Markdown marks reach the phone as they are written', async () => {
  bale('A_1*', 'X_43*', 1, { box: 'Mar_26' });
  sell('Al_Ha*ji [K] `Stores`', '2026-08-19', 'A_1*', [1]);
  const p = new Phone();
  await p.open(KANO); await p.press(/^X_43\*/);
  assert.match(p.text, /^🧵 X_43\* · Kano office\n/);
  await p.press(/^19 Aug/);
  assert.match(p.text, /🚢 Mar_26\n\n👤 Al_Ha\*ji \[K\] `Stores`\n Shade 1 · 1t \(A_1\*\)\n/);
  assert.deepEqual(p.refused, []);
});

test('SFS-2: more designs than a page — Next beside the switch, Back on the last page, nothing left out', async () => {
  for (let i = 0; i < 14; i += 1) { bale(3000 + i, `80${String(i).padStart(2, '0')}`, 1, { thans: 20 - i }); sell('Customer A', '2026-05-01', 3000 + i); }
  const p = new Phone();
  await p.open(KANO);
  assert.match(p.text, /14 designs · 189t · all containers\n\nMost supplied first · page 1 of 2$/);
  assert.equal(p.rows.slice(0, 6).flat().length, 12);
  assert.deepEqual(p.rows[6], ['Show in bales + thans', 'Next ▶']);
  const first = p.rows.slice(0, 6).flat();
  await p.press('Next ▶');
  assert.deepEqual(p.rows, [['8012 (8t)', '8013 (7t)'], ['◀ Back', 'Show in bales + thans'], ['📆 Pick dates'], ['⬅ Warehouses', '❌ Close']]);
  assert.equal(new Set([...first, ...p.rows[0]]).size, 14);
  // A design from page 2 opens itself, and Back returns to page 2.
  await p.press('8013 (7t)');
  assert.match(p.text, /^🧵 8013 · /);
  await p.press('⬅ Designs');
  assert.match(p.text, /page 2 of 2$/);
});

test('SFS-2: many dates — oldest first, Next, Last from the third page on, each date once', async () => {
  const days = [];
  for (let i = 0; i < 40; i += 1) {
    const day = new Date(Date.UTC(2026, 1, 7) + i * 8 * 86400000).toISOString().slice(0, 10);
    days.push(day); bale(6300 + i, '9043-A', 2, { thans: 2 }); sell('Customer A', day, 6300 + i);
  }
  const p = new Phone();
  await p.open(KANO); await p.press(/^9043-A/);
  assert.match(p.text, /80t on 40 dates\n07 Feb – 16 Dec 2026\n\nOldest first · page 1 of 4$/);
  assert.deepEqual(p.rows.slice(-4), [['Next ▶', 'Last ⏭'], ['Show in bales + thans'], ['📆 Pick dates'], ['⬅ Designs', '❌ Close']]);
  const seen = [];
  const take = () => seen.push(...p.rows.flat().filter((t) => / · 2t$/.test(t)));
  take();
  await p.press('Next ▶'); take();
  assert.deepEqual(p.rows.slice(-4), [['◀ Back', 'Next ▶', 'Last ⏭'], ['Show in bales + thans'], ['📆 Pick dates'], ['⬅ Designs', '❌ Close']]);
  await p.press('Next ▶'); take();
  assert.deepEqual(p.rows.slice(-4), [['◀ Back', 'Next ▶'], ['Show in bales + thans'], ['📆 Pick dates'], ['⬅ Designs', '❌ Close']]);
  await p.press('Next ▶'); take();
  assert.deepEqual(p.rows.slice(-3), [['◀ Back', 'Show in bales + thans'], ['📆 Pick dates'], ['⬅ Designs', '❌ Close']]);
  const label = (d) => `${d.slice(8)} ${['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][Number(d.slice(5, 7)) - 1]} · 2t`;
  assert.deepEqual(seen, days.map(label));
  await p.press('◀ Back'); await p.press('◀ Back'); await p.press('◀ Back');
  await p.press('Last ⏭');
  assert.match(p.text, /page 4 of 4$/);
  // The date on page 4 opens its own card, and ⬅ Dates comes back to page 4.
  await p.press('16 Dec · 2t');
  assert.match(p.text, /📅 16 Dec 2026/);
  await p.press('⬅ Dates');
  assert.match(p.text, /page 4 of 4$/);
});

test('SFS-2: the year is on the dates once a design was supplied in two; a cell that is no date goes last, as typed', async () => {
  bale(1, '9006', 1); bale(2, '9006', 1); bale(3, '9006', 1);
  sell('Customer A', '2026-02-07', 1, [1]); sell('Customer A', '7/2/2026', 1, [2]); // one day, written two ways
  sell('Customer A', '2027-01-09', 2, [1]); sell('Customer A', 'after Sallah', 3, [1]);
  const p = new Phone();
  await p.open(KANO); await p.press(/^9006/);
  assert.match(p.text, /4t on 3 dates\n07 Feb 2026 – 09 Jan 2027\n/);
  assert.deepEqual(p.rows.slice(0, 2), [['07 Feb 26 · 2t', '09 Jan 27 · 1t'], ['after Sallah · 1t']]);
  await p.press('after Sallah · 1t');
  assert.match(p.text, /📅 after Sallah · 🚢 Mar26/);
});

test('SFS-2: a duration over a year\'s end puts the year on the dates; one store spelled two ways is one store', async () => {
  bale(1, '9006', 1); bale(2, '9006', 1, { wh: 'KANO OFFICE' }); bale(3, '9006', 1);
  sell('Customer A', '2025-01-20', 1, [1]); sell('Customer A', '2025-12-20', 2); sell('Customer A', '2026-02-01', 3, [1]);
  const p = new Phone();
  await p.tap('sd:warehouse');
  assert.deepEqual(p.rows, [['🏭 Kano office'], ['❌ Close'], ['🏠 Back to menu']]);
  await p.press('🏭 Kano office');
  assert.deepEqual(p.rows[0], ['9006 (7t)']);
  await p.press(/^9006/);
  await p.tap('sdd:ks:dd:2025-02-01'); await p.tap('sdd:ke:2025-02-01:dd:2026-01-31');
  assert.match(p.text, /📆 01 Feb 2025 – 31 Jan 2026\n5t on 1 date/);
  assert.deepEqual(p.rows[0], ['20 Dec 25 · 5t']);
});

test('SFS-2: hundreds of bales of one shade on one date still reach the phone, and what does not fit is counted', async () => {
  for (let i = 0; i < 400; i += 1) bale(`LONG-NUMBER-${1000 + i}`, '9006', 1, { thans: 1 });
  for (const r of sheet().slice(1)) { r[7] = 'sold'; r[11] = 'Customer A'; r[12] = '2026-05-01'; }
  inventoryRepository.invalidateCache();
  const p = new Phone();
  await p.open(KANO); await p.press(/^9006/); await p.press(/^01 May/);
  assert.match(p.text, /LONG-NUMBER-1000, .* …\+\d+ more\)/);
  const named = p.text.match(/LONG-NUMBER-\d+/g).length;
  assert.equal(named + Number(/…\+(\d+) more/.exec(p.text)[1]), 400);
  assert.match(p.text, /Total: 400t · 12,000 yds$/);
  assert.deepEqual(p.refused, []);
});

test('SFS-2: a long chip takes a row of its own, the others stay in pairs', async () => {
  const long = 'WHITE SOLID 90266-H PRINTED';
  [['9006', 4], [long, 3], ['9031-A', 2], ['9031-C', 1]].forEach(([d, n], i) => { bale(100 + i, d, 1, { thans: n }); sell('Customer A', '2026-05-01', 100 + i); });
  const p = new Phone();
  await p.open(KANO);
  assert.deepEqual(p.rows.slice(0, 3), [['9006 (4t)'], [`${long} (3t)`], ['9031-A (2t)', '9031-C (1t)']]);
});

test('SFS-2: a long date continues on further pages, nothing cut, every page delivered', async () => {
  const want = new Set();
  for (let i = 0; i < 90; i += 1) { bale(5000 + i, '9043-A', [1, 2, 3, 4, 5, 6]); sell(`Customer ${String(i % 9)}`, '2026-08-19', 5000 + i); want.add(`${i % 9}:${5000 + i}`); }
  const p = new Phone();
  await p.open(KANO); await p.press(/^9043-A/); await p.press(/^19 Aug/);
  assert.match(p.text, /Total: 540t · 16,200 yds\npage 1 of 3$/);
  assert.deepEqual(p.rows, [['Next ▶', 'Last ⏭'], ['Show in bales + thans'], ['⬅ Dates', '❌ Close']]);
  const seen = new Set();
  let lines = 0;
  let who = null;
  for (let page = 0; page < 3; page += 1) {
    for (const l of p.text.split('\n')) {
      const c = /^👤 Customer (\d)/.exec(l);
      if (c) { [, who] = c; continue; }
      const m = /^ .* · 10t \((.*)\)$/.exec(l);
      if (m) { lines += 1; m[1].split(', ').forEach((no) => seen.add(`${who}:${no}`)); }
    }
    assert.match(p.text, /\nTotal: 540t · 16,200 yds\npage \d of 3$/);
    if (page === 0) assert.ok(!/continued/.test(p.text));
    if (page < 2) await p.press('Next ▶');
  }
  assert.equal(lines, 54); // nine customers, six shades each
  assert.deepEqual([...seen].sort(), [...want].sort());
  assert.match(p.text, /👤 Customer \d \(continued\)\n/); // the page opens on the customer it is still listing
  assert.deepEqual(p.refused, []);
});

test('SFS-2: a stock read that fails is a card with 🔄 Try again, never a zero; the retry draws the screen that was asked for', async () => {
  owner();
  const real = inventoryRepository.getAll;
  const realSold = inventoryRepository.getSoldRows;
  const break_ = () => { inventoryRepository.getAll = async () => { throw new Error('quota'); }; inventoryRepository.getSoldRows = inventoryRepository.getAll; };
  const mend = () => { inventoryRepository.getAll = real; inventoryRepository.getSoldRows = realSold; };
  const failed = (p) => {
    assert.equal(p.text, '⚠️ The supplies could not be read just now.\n\nTry again in a moment.');
    assert.deepEqual(p.rows, [['🔄 Try again'], ['🏠 Back to menu']]);
  };
  const p = new Phone();
  try {
    break_(); await p.tap('sd:warehouse'); failed(p); mend();
    await p.press('🔄 Try again');
    assert.match(p.text, /Pick a warehouse/);
    const kano = p.button('🏭 Kano office');
    break_(); await p.tap(kano); failed(p); mend();
    await p.press('🔄 Try again');
    assert.match(p.text, /2 designs · 14t/);
    const design = p.button('9043-A (13t)');
    break_(); await p.tap(design); failed(p); mend();
    await p.press('🔄 Try again');
    assert.match(p.text, /13t on 2 dates/);
    const date = p.button('11 Feb · 11t');
    break_(); await p.tap(date); failed(p); mend();
    await p.press('🔄 Try again');
    assert.match(p.text, /Total: 11t · 330 yds/);
  } finally { mend(); }
});

test('SFS-2: a slow read that a later tap overtook draws nothing', async () => {
  owner();
  const p = new Phone();
  await p.open(KANO);
  const design = p.button('9043-A (13t)');
  const close = p.button('❌ Close');
  const real = inventoryRepository.getSoldRows;
  let release;
  inventoryRepository.getSoldRows = async () => { const rows = await real(); await new Promise((r) => { release = r; }); return rows; };
  try {
    const slow = p.tap(design);
    for (let i = 0; i < 50 && !release; i += 1) await new Promise(setImmediate);
    assert.ok(release, 'the slow read is on its way');
    const other = new Phone();
    await other.tap(close);
    assert.equal(other.text, '📦 Closed.');
    release();
    await slow;
    assert.equal(p.drawn, 0, 'the closed card is not drawn over');
    assert.equal(sessionStore.get('777'), null, 'and the closed flow does not come back');
  } finally { inventoryRepository.getSoldRows = real; }
});

test('SFS-2: two taps, the first read coming back last — only the later tap is drawn', async () => {
  owner();
  const p = new Phone();
  await p.open(KANO);
  const [a, b] = [p.button('9043-A (13t)'), p.button('9006 (1t)')];
  const real = inventoryRepository.getSoldRows;
  const gates = [];
  inventoryRepository.getSoldRows = async () => { const rows = await real(); await new Promise((r) => gates.push(r)); return rows; };
  const until = async (n) => { for (let i = 0; i < 50 && gates.length < n; i += 1) await new Promise(setImmediate); assert.equal(gates.length, n); };
  try {
    const [first, second] = [new Phone(), new Phone()];
    const t1 = first.tap(a); await until(1);
    const t2 = second.tap(b); await until(2);
    gates[1](); await t2;
    assert.match(second.text, /^🧵 9006 · Kano office\n1t on 1 date/);
    gates[0](); await t1;
    assert.equal(first.drawn, 0);
    assert.equal(sessionStore.get('777').design.name, '9006');
  } finally { inventoryRepository.getSoldRows = real; }
});

test('SFS-2: goods that came back drop off, and an emptied screen says so', async () => {
  owner();
  const p = new Phone();
  await p.open(KANO); await p.press(/^9043-A/); await p.press(/^07 Feb/);
  for (const no of [6101, 6102, 6103, 6104]) giveBack(no);
  await p.press('Show in bales + thans');
  assert.equal(p.text, '🧵 9043-A · Kano office\n📅 07 Feb 2026\n\nNothing here any more — it may have been returned.');
  assert.deepEqual(p.rows, [['⬅ Dates', '❌ Close']]);
  await p.press('⬅ Dates');
  assert.equal(p.text, '🧵 9043-A · Kano office\n\nNothing here any more — it may have been returned.');
  await p.press('⬅ Designs');
  assert.deepEqual(p.rows[0], ['9006 (1t)']);
  giveBack(7001);
  await p.press('Show in thans');
  assert.match(p.text, /Nothing is recorded as supplied from here any more\.$/);
  assert.deepEqual(p.rows, [['⬅ Warehouses', '❌ Close']]);
});

test('SFS-2: a button left from an older card opens the nearest screen, never another person\'s or an error', async () => {
  owner();
  const p = new Phone();
  await p.tap('sdd:g:0'); // no session: the warehouse list, and why
  assert.equal(p.text, '📦 Supply Details\n\nThat card had expired. Pick a warehouse to see its designs.');
  await p.tap('sdd:e:0'); // no warehouse picked yet
  assert.equal(p.text, '📦 Supply Details\n\nPick a warehouse to see its designs.');
  await p.press('🏭 Kano office');
  for (const [data, want] of [['sdd:g:99', /Most supplied first$/], ['sdd:e:0', /Most supplied first$/], ['sdd:cp:3', /Most supplied first$/], ['sdd:gp:99', /Most supplied first$/], ['sdd:gp:x', /Most supplied first$/]]) {
    await p.tap(data);
    assert.match(p.text, want, data);
  }
  await p.press(/^9043-A/);
  for (const data of ['sdd:e:99', 'sdd:cp:1', 'sdd:ep:99', 'sdd:all', 'sdd:d:0', 'sdd:doc', 'sdd:back']) { await p.tap(data); assert.match(p.text, /Oldest first$/, data); }
  assert.deepEqual(p.refused, []);
});

/** Tap a month until it is `ym`, then the day. */
async function pickDay(p, iso) {
  const nav = p.kb[0];
  assert.equal(nav.length, 3, 'the month row');
  await p.tap(p.kb.flat().find((b) => /:dm:/.test(b.callback_data) || /:noop$/.test(b.callback_data)).callback_data.replace(/:(dm:.*|noop)$/, `:dm:${iso.slice(0, 7)}`));
  const cell = p.kb.flat().find((b) => b.callback_data.endsWith(`:dd:${iso}`));
  assert.ok(cell, `${iso} can be tapped`);
  await p.tap(cell.callback_data);
  return cell.callback_data;
}

test('SFS-2: ❌ Close and an empty calendar cell on an old card touch nothing else that is open', async () => {
  owner();
  const p = new Phone();
  await p.open(KANO);
  const close = p.button('❌ Close');
  await p.tap(close); await p.tap(close); // a double tap stays closed
  assert.equal(p.text, '📦 Closed.');
  assert.equal(sessionStore.get('777'), null);
  sessionStore.set('777', { type: 'supply_req_flow', step: 'cart', cart: [{ design: '9006' }] });
  await p.tap(close);
  assert.equal(p.text, '📦 Closed.');
  await p.tap('sdd:ks:noop');
  assert.equal(p.drawn, 0);
  assert.equal(sessionStore.get('777').cart.length, 1, 'the cart is still there');
});

test('SFS-2: 📆 Pick dates tapped while a date card is on its way belongs to the design', async () => {
  owner();
  const p = new Phone();
  await p.open(KANO); await p.press(/^9043-A/);
  const [date, pick] = [p.button('07 Feb · 2t'), p.button('📆 Pick dates')];
  const real = inventoryRepository.getSoldRows;
  let release;
  inventoryRepository.getSoldRows = async () => { const rows = await real(); await new Promise((r) => { release = r; }); return rows; };
  try {
    const slow = p.tap(date);
    for (let i = 0; i < 50 && !release; i += 1) await new Promise(setImmediate);
    const q = new Phone();
    await q.tap(pick);
    assert.match(q.text, /^🧵 9043-A · Kano office\n\nFrom which date/);
    release(); await slow;
    assert.equal(p.drawn, 0);
    inventoryRepository.getSoldRows = real;
    await q.press('⬅ Back');
    assert.match(q.text, /13t on 2 dates/);
  } finally { inventoryRepository.getSoldRows = real; }
});

test('SFS-2: 📆 Pick dates — the start day, the end day; designs, dates and totals then count that duration only', async () => {
  owner();
  bale(6200, '9031-C', 1); sell('Customer A', '2026-02-11', 6200, [1, 2, 3]);
  const p = new Phone();
  await p.open(KANO);
  await p.press('📆 Pick dates');
  assert.equal(p.text, '📦 Supply Details — Kano office\n\nFrom which date? Tap a day.');
  assert.deepEqual(p.rows[1], ['S', 'M', 'T', 'W', 'T', 'F', 'S']);
  assert.deepEqual(p.rows[p.rows.length - 1], ['⬅ Back', '🏠 Menu']);
  await pickDay(p, '2026-02-10');
  assert.equal(p.text, '📦 Supply Details — Kano office\n\nFrom 10 Feb 2026 — to which date? Tap a day.');
  assert.ok(p.kb.flat().some((b) => b.text === '[10]'), 'the start day is marked');
  assert.ok(!p.kb.flat().some((b) => b.callback_data.endsWith(':dd:2026-02-09')), 'a day before it cannot end the duration');
  await pickDay(p, '2026-03-02');
  assert.equal(p.text, '📦 Supply Details — Kano office\n📆 10 Feb – 02 Mar 2026\n3 designs · 15t · all containers\n\nMost supplied first');
  assert.deepEqual(p.rows, [
    ['9043-A (11t)', '9031-C (3t)'], ['9006 (1t)'],
    ['Show in bales + thans'],
    ['📆 Pick dates', 'All dates'],
    ['⬅ Warehouses', '❌ Close'],
  ]);
  // The design opens inside the same duration, and so does the way back.
  await p.press('9043-A (11t)');
  assert.equal(p.text, '🧵 9043-A · Kano office\n📆 10 Feb – 02 Mar 2026\n11t on 1 date\n\nOldest first');
  assert.deepEqual(p.rows, [['11 Feb · 11t'], ['Show in bales + thans'], ['📆 Pick dates', 'All dates'], ['⬅ Designs', '❌ Close']]);
  await p.press('11 Feb · 11t');
  assert.match(p.text, /Total: 11t · 330 yds$/);
  await p.press('⬅ Dates');
  assert.match(p.text, /📆 10 Feb – 02 Mar 2026/);
  // All dates, from the design's own screen: everything again, the design kept.
  await p.press('All dates');
  assert.equal(p.text, '🧵 9043-A · Kano office\n13t on 2 dates\n07 Feb – 11 Feb 2026\n\nOldest first');
  assert.deepEqual(p.rows[2], ['📆 Pick dates']);
  await p.press('⬅ Designs');
  assert.match(p.text, /3 designs · 17t · all containers/);
  assert.deepEqual(p.refused, []);
});

test('SFS-2: 📆 Pick dates from a design keeps the design; Back leaves the calendar where it was opened; one day is a duration', async () => {
  owner();
  const p = new Phone();
  await p.open(KANO); await p.press(/^9043-A/);
  await p.press('📆 Pick dates');
  assert.equal(p.text, '🧵 9043-A · Kano office\n\nFrom which date? Tap a day.');
  await p.press('⬅ Back');
  assert.match(p.text, /13t on 2 dates/);
  await p.press('📆 Pick dates');
  const start = await pickDay(p, '2026-02-07');
  await p.tap(start); // a double tap on the start day does not end the duration there
  assert.match(p.text, /From 07 Feb 2026 — to which date\? Tap a day\.$/);
  await p.press('⬅ Back'); // from the end day: the start day again, in the month that was reached
  assert.match(p.text, /From which date\? Tap a day\.$/);
  assert.equal(p.rows[0][1], 'February 2026');
  await pickDay(p, '2026-02-07');
  const noop = p.kb.flat().find((b) => /:noop$/.test(b.callback_data)).callback_data;
  await p.tap(noop);
  assert.equal(p.drawn, 0, 'an empty cell does nothing');
  await pickDay(p, '2026-02-07');
  assert.equal(p.text, '🧵 9043-A · Kano office\n📆 07 Feb 2026\n2t on 1 date\n\nOldest first');
  await p.press('⬅ Designs');
  assert.match(p.text, /📆 07 Feb 2026\n1 design · 2t · all containers/);
});

test('SFS-2: the calendar reaches back to the warehouse\'s first supply and no further, and never into the future', async () => {
  owner();
  const p = new Phone();
  await p.open(KANO); await p.press('📆 Pick dates');
  await p.tap('sdd:ks:dm:2026-02');
  const days = p.kb.flat().filter((b) => /:dd:/.test(b.callback_data)).map((b) => b.callback_data.slice(-10));
  assert.equal(days[0], '2026-02-07', 'Kano office first supplied on 07 Feb');
  assert.equal(days.length, 22);
  assert.equal(p.rows[0][0], ' ', 'no month before it');
  await p.press('⬅ Back'); await p.press('⬅ Warehouses'); await p.press('🏭 Lagos');
  await p.press('📆 Pick dates'); await p.tap('sdd:ks:dm:2026-03');
  assert.equal(p.kb.flat().find((b) => /:dd:/.test(b.callback_data)).callback_data.slice(-10), '2026-03-05');
  // Made-up buttons draw a calendar, never a crash and never a bad duration.
  for (const data of ['sdd:ks:dm:2026-13', 'sdd:ks:dd:2026-02-31', 'sdd:ke:2026-99-99', 'sdd:ke:2026-03-05:dd:2026-03-01']) {
    await p.tap(data);
    assert.match(p.text, /Tap a day\.$/, data);
    assert.equal(sessionStore.get('777').range, null, data);
  }
  assert.deepEqual(p.refused, []);
});

test('SFS-2: a duration with nothing in it says so; it is kept for the next warehouse and forgotten when the tile is opened again', async () => {
  owner();
  bale(9, '9043-A', 1); sell('Customer A', 'after Sallah', 9, [1]); // a cell that is no date belongs to no duration
  const p = new Phone();
  await p.open(KANO); await p.press('📆 Pick dates');
  await pickDay(p, '2026-04-01'); await pickDay(p, '2026-04-30');
  assert.equal(p.text, '📦 Supply Details — Kano office\n📆 01 Apr – 30 Apr 2026\n1t with no readable date, not counted here\n\nNothing was supplied from here on these dates.');
  assert.deepEqual(p.rows, [['📆 Pick dates', 'All dates'], ['⬅ Warehouses', '❌ Close']]);
  await p.press('All dates');
  assert.match(p.text, /2 designs · 15t/);
  await p.press(/^9043-A/); await p.press('📆 Pick dates');
  await pickDay(p, '2026-03-01'); await pickDay(p, '2026-03-31');
  assert.equal(p.text, '🧵 9043-A · Kano office\n📆 01 Mar – 31 Mar 2026\n1t with no readable date, not counted here\n\nNothing of this design was supplied from here on these dates.');
  assert.deepEqual(p.rows, [['📆 Pick dates', 'All dates'], ['⬅ Designs', '❌ Close']]);
  await p.press('⬅ Designs');
  assert.equal(p.text, '📦 Supply Details — Kano office\n📆 01 Mar – 31 Mar 2026\n1 design · 1t · all containers\n1t with no readable date, not counted here\n\nMost supplied first');
  // A design with every date readable says nothing about it; one empty day is "this date".
  await p.press(/^9006/);
  assert.equal(p.text, '🧵 9006 · Kano office\n📆 01 Mar – 31 Mar 2026\n1t on 1 date\n\nOldest first');
  await p.press('📆 Pick dates'); await pickDay(p, '2026-03-05'); await pickDay(p, '2026-03-05');
  assert.match(p.text, /📆 05 Mar 2026\n\nNothing of this design was supplied from here on this date\.$/);
  await p.press('📆 Pick dates'); await pickDay(p, '2026-03-01'); await pickDay(p, '2026-03-31');
  await p.press('⬅ Designs');
  await p.press('⬅ Warehouses'); await p.press('🏭 Lagos');
  assert.match(p.text, /Lagos\n📆 01 Mar – 31 Mar 2026\n1 design · 5t/);
  await p.open(KANO);
  assert.match(p.text, /^📦 Supply Details — Kano office\n2 designs · 15t · all containers/);
});

test('SFS-2: on random stock every chip, header, line and total agrees with a count of its own, in both views', async () => {
  let seed = 7;
  const rnd = () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648; };
  const pick = (a) => a[Math.floor(rnd() * a.length)];
  const U = (v) => String(v).trim().toUpperCase();
  const parse = (s) => { const m = /^(?:(\d+)B)?(?:(?: \+ )?(\d+)t)?$/.exec(s.trim()); assert.ok(m && (m[1] || m[2]), `not a quantity: ${s}`); return [Number(m[1] || 0), Number(m[2] || 0)]; };
  const sum = (list) => list.reduce((a, b) => [a[0] + b[0], a[1] + b[1]], [0, 0]);
  const chipQty = (t) => { const m = /\(([^()]*)\)$/.exec(t); return parse(m ? m[1] : t.split(' · ').pop()); };
  /** B = every than on the sheet of that bale is in the hands of one customer, from one date, and among these rows. */
  const count = (mine, bales) => {
    if (!bales) return [0, mine.length];
    const all = sheet().slice(1);
    const by = new Map();
    let [b, t] = [0, 0];
    for (const r of mine) { if (!r[0]) { t += 1; continue; } const k = [U(r[3]), U(r[0]), U(r[21]), U(r[11]), r[12]].join('|'); by.set(k, (by.get(k) || 0) + 1); }
    for (const [k, n] of by) { const [d, no, box] = k.split('|'); if (all.filter((r) => U(r[3]) === d && U(r[0]) === no && U(r[21]) === box).length === n) b += 1; else t += n; }
    return [b, t];
  };
  let cards = 0;
  for (let round = 0; round < 4; round += 1) {
    fake._store.set('Inventory', [HEAD]);
    for (let i = 0; i < 40; i += 1) {
      const n = 1 + Math.floor(rnd() * 6);
      const many = rnd() < 0.4;
      bale(rnd() < 0.05 ? '' : 6000 + Math.floor(rnd() * 36), rnd() < 0.1 ? '9043-a' : pick(['9043-A', '9006', '77019']),
        many ? Array.from({ length: n }, (_, j) => j + 1) : pick(['', 1, 2, 3]), { wh: pick([KANO, 'Lagos']), box: pick(['Mar26', 'Jul26']), thans: n, yards: pick([25, 27.5, 30]) });
    }
    for (const r of sheet().slice(1)) if (rnd() < 0.6) { r[7] = 'sold'; r[11] = pick(['Customer A', 'customer a', 'Customer B']); r[12] = pick(['2026-08-19', '2026-08-20', '2026-09-01']); }
    inventoryRepository.invalidateCache();
    for (const wh of [KANO, 'Lagos']) for (const bales of [false, true]) for (const range of [null, ['2026-08-20', '2026-09-01']]) {
      const inWh = sheet().slice(1).filter((r) => r[7] === 'sold' && r[8] === wh && (!range || (r[12] >= range[0] && r[12] <= range[1])));
      if (!inWh.length) continue;
      const p = new Phone();
      await p.open(wh);
      if (bales) await p.press('Show in bales + thans');
      if (range) { await p.tap('sdd:ks:dd:2026-08-20'); await p.tap('sdd:ke:2026-08-20:dd:2026-09-01'); }
      const chips = p.kb.flat().filter((b) => /^sdd:g:/.test(b.callback_data));
      assert.deepEqual(parse(/ · ([^·]+) · all/.exec(p.text)[1]), count(inWh, bales));
      assert.deepEqual(sum(chips.map((c) => chipQty(c.text))), count(inWh, bales));
      for (const chip of chips) {
        const mine = inWh.filter((r) => U(r[3]) === U(chip.text.replace(/ \([^()]*\)$/, '')));
        await p.tap(chip.callback_data);
        assert.deepEqual(parse(/\n(.+?) on \d+ date/.exec(p.text)[1]), count(mine, bales));
        const dates = p.kb.flat().filter((b) => /^sdd:e:/.test(b.callback_data));
        const days = [...new Set(mine.map((r) => r[12]))].sort();
        assert.equal(dates.length, days.length);
        for (let i = 0; i < dates.length; i += 1) {
          const rows = mine.filter((r) => r[12] === days[i]);
          await p.tap(dates[i].callback_data);
          const [, total, yards] = /\nTotal: (.+?) · ([\d,.]+) yds/.exec(p.text);
          assert.deepEqual(parse(total), count(rows, bales));
          assert.deepEqual(chipQty(dates[i].text), count(rows, bales));
          assert.equal(Number(yards.replace(/,/g, '')), Math.round(rows.reduce((a, r) => a + Number(r[6]), 0) * 100) / 100);
          assert.deepEqual(sum(p.text.split('\n').filter((l) => /^ \S/.test(l)).map((l) => parse(/ · ([^·(]+) \(/.exec(l)[1]))), count(rows, bales), 'the lines add up to the total');
          cards += 1;
          await p.press('⬅ Dates');
        }
        await p.press('⬅ Designs');
      }
      assert.deepEqual(p.refused, []);
    }
  }
  assert.ok(cards > 130, `${cards} cards compared`);
});

test('SFS-2: the pages and the control row (pure)', () => {
  const { chipPage, controlRows, dayText, isDay } = flow._internals;
  const chips = (n, text = 'x') => Array.from({ length: n }, (_, i) => ({ text, callback_data: `c${i}` }));
  assert.deepEqual([chipPage(chips(12), 0).pages, chipPage(chips(13), 0).pages, chipPage([], 5).pages], [1, 2, 1]);
  assert.equal(chipPage(chips(13), 99).page, 1);
  assert.equal(chipPage(chips(13), 'x').page, 0);
  // Long chips: a page holds seven rows of them, not twelve.
  assert.equal(chipPage(chips(8, 'a chip longer than half the width'), 0).rows.length, 7);
  const cb = (n) => `p${n}`;
  const texts = (unit, page, pages) => controlRows({ unit }, { page, pages }, cb).map((r) => r.map((b) => `${b.text}|${b.callback_data}`));
  assert.deepEqual(texts('t', 0, 1), [['Show in bales + thans|sdd:u:b']]);
  assert.deepEqual(texts('b', 0, 2), [['Show in thans|sdd:u:t', 'Next ▶|p1']]);
  assert.deepEqual(texts('t', 1, 2), [['◀ Back|p0', 'Show in bales + thans|sdd:u:b']]);
  assert.deepEqual(texts('t', 0, 3), [['Next ▶|p1', 'Last ⏭|p2'], ['Show in bales + thans|sdd:u:b']]);
  assert.deepEqual(texts('t', 1, 3), [['◀ Back|p0', 'Next ▶|p2'], ['Show in bales + thans|sdd:u:b']]);
  assert.deepEqual([dayText('2026-02-07'), dayText('2026-02-07', 'short'), dayText('2026-02-07', 'full'), dayText('soon', 'full')], ['07 Feb', '07 Feb 26', '07 Feb 2026', 'soon']);
  assert.deepEqual([isDay('2026-02-07'), isDay('2026-13-07'), isDay('7/2/2026'), isDay('')], [true, false, false, false]);
});
