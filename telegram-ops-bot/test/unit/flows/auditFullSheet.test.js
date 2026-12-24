'use strict';

/**
 * AUD-F1 (owner, 07-Aug-2026) — full re-audit + delta report.
 *
 * "Right now if I ask the offline sheet for warehouse Idumota, it shows me
 *  the list of all the items which are already reconciled. Since the sale
 *  happens every time quantity changes, make an arrangement of a chip,
 *  getting me the complete sheet of all design present in that warehouse
 *  for reconciliation." Plus: "a report against it, only showing what
 *  increases and what decreases."
 *
 * Pinned here:
 *  - the FULL sheet includes reconciled designs (the default sheet still
 *    excludes them); locked designs stay off both;
 *  - a fresh count of an already-reconciled design is COMPARED, not thrown
 *    away: a match refreshes the reconciliation, a difference takes the
 *    normal mismatch path (before AUD-F1, `already` returned before the
 *    comparison — a disagreeing re-count vanished);
 *  - the delta report goes to ADMINS only, lists ONLY increases/decreases,
 *    and the auditor's own blind reply never carries book numbers.
 *
 * AUD-D2 (owner, 05-Dec-2026) — the card ARRIVES in the store's audit unit:
 * a Lagos store in bales, a Kano store in thans, one store moved by its own
 * Settings row; a Settings sheet that cannot be read is the rule.
 */

process.env.ADMIN_IDS = '777';
process.env.WAREHOUSE_AUDIT_ENABLED = 'true';

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');

const SRC = path.join(__dirname, '..', '..', '..', 'src');
const { createFakeBot } = require(path.join(__dirname, '..', '..', 'helpers', 'fakeBot'));
const flow = require(path.join(SRC, 'flows/warehouseAuditFlow'));
const inventoryRepository = require(path.join(SRC, 'repositories/inventoryRepository'));
const stockTakesRepository = require(path.join(SRC, 'repositories/stockTakesRepository'));
const settingsRepository = require(path.join(SRC, 'repositories/settingsRepository'));
const approvalCards = require(path.join(SRC, 'services/approvalCards'));
const sessionStore = require(path.join(SRC, 'utils/sessionStore'));

const { sendOfflineTemplate, reconcileDesign, buildDeltaReport, SESSION_TYPE } = flow._internals;

const WH = 'IDUMOTA';
const ADMIN = '777';
const AUDITOR = '888';

approvalCards.resolveUserLabel = async () => 'Muhammad';

function bale(pkg, design, thans = 1, warehouse = WH) {
  return Array.from({ length: thans }, (_, i) => ({
    packageNo: pkg, design, shade: 'X', thanNo: i + 1, yards: 60,
    status: 'available', warehouse,
  }));
}

// AUD-D2 — the Settings sheet these tests see: no rows unless a test sets
// some (the real repository would try the network and answer its defaults).
let settingsRows = {};
let settingsDown = false;
settingsRepository.getAll = async () => {
  // A sheet that cannot be read: the real plain read never throws, it answers
  // its in-code defaults, which hold no AUDIT_UNIT row. (Other readers of the
  // same batch lean on that: the removed-warehouse check of WH-R1.)
  if (settingsDown) return {};
  return { ...settingsRows };
};

let appended = [];
function seed({ designs, reconciled = {}, warehouse = WH }) {
  appended = [];
  settingsRows = {};
  settingsDown = false;
  inventoryRepository.getAll = async () => designs.flatMap(([d, p, t]) => bale(p, d, t || 1, warehouse));
  // The audit's store list reads Inventory through the repository's own
  // function, which the stub above does not reach.
  inventoryRepository.getWarehouses = async () => [warehouse];
  stockTakesRepository.rowsForDay = async () => [];
  stockTakesRepository.appendMany = async (rows) => {
    appended.push(...rows);
    return rows.map((r, i) => ({ ...r, stocktake_id: `ST-${i}` }));
  };
  stockTakesRepository.latestFor = async () => {
    const m = new Map();
    for (const [d, at] of Object.entries(reconciled)) {
      m.set(d.toUpperCase(), { design: d, audited_at: at, sheet_bales: 1, sheet_bundles: 0 });
    }
    return m;
  };
}

function texts(bot) {
  return bot.callsTo('sendMessage').map((c) => ({ to: String(c.args.chatId), text: String(c.args.text || '') }));
}

test('the FULL sheet lists reconciled designs; the default sheet still hides them', async () => {
  seed({
    designs: [['9037', 'P1'], ['9045', 'P2']],
    reconciled: { 9037: '2026-08-01T09:00:00.000Z' },
  });
  sessionStore.clear(AUDITOR);
  sessionStore.set(AUDITOR, {
    type: SESSION_TYPE, warehouse: WH,
    _checklist: [
      { design: '9037', reconciled: true },
      { design: '9045', reconciled: false },
    ],
  });
  const bot1 = createFakeBot();
  await sendOfflineTemplate(bot1, AUDITOR, AUDITOR, {});
  const def = texts(bot1).map((t) => t.text).join('\n');
  assert.ok(!/9037 =/.test(def), 'default sheet: reconciled design stays off');
  assert.ok(/9045 =/.test(def));

  const bot2 = createFakeBot();
  await sendOfflineTemplate(bot2, AUDITOR, AUDITOR, { full: true });
  const full = texts(bot2).map((t) => t.text).join('\n');
  assert.ok(/9037 =/.test(full), 'FULL sheet: reconciled design is back on');
  assert.ok(/9045 =/.test(full));
  assert.match(full, /FULL count sheet — all 2 designs/);
  sessionStore.clear(AUDITOR);
});

test('a matching re-count of a reconciled design refreshes it; a differing one is NOT thrown away', async () => {
  seed({
    designs: [['9037', 'P1']],
    reconciled: { 9037: '2026-08-01T09:00:00.000Z' },
  });
  // Matches book (1 sealed bale, 0 bundles) → re-verified row appended.
  const same = await reconcileDesign({ warehouse: WH, design: '9037', bales: 1, bundles: 0, auditor: AUDITOR });
  assert.equal(same.status, 'already');
  assert.equal(appended.length, 1, 'the re-count is RECORDED, not skipped');
  assert.equal(appended[0].result, 'reconciled');
  assert.equal(appended[0].note, 're-verified');

  // Differs from book → the old code returned `already` before comparing.
  appended = [];
  const diff = await reconcileDesign({ warehouse: WH, design: '9037', bales: 3, bundles: 0, auditor: AUDITOR });
  assert.equal(diff.status, 'recount', 'a disagreeing fresh count enters the mismatch path');
  assert.equal(appended[0].result, 'mismatch');
});

test('the batch sends admins a delta report — increases and decreases only — and keeps the auditor blind', async () => {
  seed({
    designs: [['9037', 'P1'], ['9045', 'P2', 2], ['9060', 'P3']],
    reconciled: {},
  });
  const bot = createFakeBot();
  // 9037 counted 1 (book 1 → match); 9045 counted 3 bales (book: one bale of
  // 2 thans = 1 sealed bale → 2B over); 9060 counted 0+2 (book 1B → the bale
  // was opened, 2 thans found where it held 1).
  await flow.handleBatchText(bot, {
    from: { id: AUDITOR }, chat: { id: AUDITOR },
    text: `AUDIT ${WH}\n9037 = 1\n9045 = 3\n9060 = 0+2`,
  });
  const msgs = texts(bot);
  const toAdmin = msgs.filter((m) => m.to === ADMIN).map((m) => m.text).join('\n');
  const toAuditor = msgs.filter((m) => m.to === AUDITOR).map((m) => m.text).join('\n');

  assert.match(toAdmin, /Audit delta — IDUMOTA · counted by Muhammad/);
  // AUD-D2 — IDUMOTA is a Lagos store: the card arrives in BALES. A design
  // sealed on both sides reads in bales; one with loose thans shows them.
  assert.match(toAdmin, /Counted vs book · sealed bales \+ loose thans, as counted/);
  assert.match(toAdmin, /9045 · 📈 2B over\n {3}book 1B → counted 3B · recount asked/, `got:\n${toAdmin}`);
  assert.match(toAdmin, /9060 · 📈 1t over\n {3}book 1B → counted 2t\n {3}1 bale opened \(1t\) · 2t found · recount asked/, `got:\n${toAdmin}`);
  assert.match(toAdmin, /Store: 📈 2B over · 📈 1t over/);
  assert.ok(!/bundle|bd\b/.test(toAdmin), 'bundle is not a unit (§6b)');
  assert.ok(!/9037 ·/.test(toAdmin), 'matches never get a delta line');
  assert.match(toAdmin, /✅ 1 matched the book exactly/);
  // The one cycling chip, naming the view it switches to.
  const adminMsg = bot.calls.find((c) => c.method === 'sendMessage' && String(c.args.chatId) === ADMIN && /Audit delta/.test(c.args.text));
  const chip = adminMsg.args.opts.reply_markup.inline_keyboard[0][0];
  assert.equal(chip.text, '🔁 Show both');
  assert.match(chip.callback_data, /^wai:dv:x:\d{8}:888:IDUMOTA$/);
  // The mismatch row carries the sealed bale's size for the restart path.
  const row9060 = appended.find((r) => r.design === '9060' && r.result === 'mismatch');
  assert.equal(row9060.note, 'attempt 1 · sizes 1');
  // Tapping the chip (an admin, no session) redraws the card: both, then thans.
  await flow.handleCallback(bot, { id: 'q', data: chip.callback_data, from: { id: ADMIN }, message: { chat: { id: ADMIN }, message_id: 31 } });
  const both = bot.calls.filter((c) => c.method === 'editMessageText').pop();
  assert.ok(both, 'card redrawn');
  assert.match(both.args.text, /as counted, with than totals/);
  const next = both.args.opts.reply_markup.inline_keyboard[0][0];
  assert.equal(next.text, '🔁 Show in thans');
  await flow.handleCallback(bot, { id: 'q2', data: next.callback_data, from: { id: ADMIN }, message: { chat: { id: ADMIN }, message_id: 31 } });
  const thans = bot.calls.filter((c) => c.method === 'editMessageText').pop();
  assert.match(thans.args.text, /Counted vs book · in thans/);
  assert.match(thans.args.text, /9045 · 📈 2B over\n {3}book 2t → counted 2t \+ 2B · recount asked/);
  assert.equal(thans.args.opts.reply_markup.inline_keyboard[0][0].text, '🔁 Show in bales');

  // The auditor's reply stays blind: statuses only, no book numbers.
  assert.match(toAuditor, /Audit results — IDUMOTA/);
  assert.ok(!/book/i.test(toAuditor), 'no book figures reach the counter');
  assert.ok(!/↑|↓/.test(toAuditor), 'no deltas reach the counter');
});

/** One AUDIT batch for `warehouse`; the admin's card and its chip. */
async function adminCardFor(warehouse, rows = {}, { down = false } = {}) {
  seed({ designs: [['9045', 'P2', 2], ['9060', 'P3']], warehouse });
  settingsRows = rows;
  settingsDown = down;
  const bot = createFakeBot();
  await flow.handleBatchText(bot, {
    from: { id: AUDITOR }, chat: { id: AUDITOR },
    text: `AUDIT ${warehouse}\n9045 = 3\n9060 = 0+2`,
  });
  const card = bot.calls.find((c) => c.method === 'sendMessage' && String(c.args.chatId) === ADMIN && /Audit delta/.test(c.args.text));
  assert.ok(card, 'the admins always get the card');
  const toAuditor = texts(bot).filter((m) => m.to === AUDITOR).map((m) => m.text).join('\n');
  return { text: card.args.text, chip: card.args.opts.reply_markup.inline_keyboard[0][0], toAuditor, rows: appended.slice() };
}

test('AUD-D2: a Kano store arrives in thans, a Lagos store in bales — the rule needs no setting', async () => {
  const kano = await adminCardFor('Kano office');
  assert.match(kano.text, /Audit delta — Kano office/);
  assert.match(kano.text, /Counted vs book · in thans/);
  assert.match(kano.text, /9045 · 📈 2B over\n {3}book 2t → counted 2t \+ 2B · recount asked/);
  assert.equal(kano.chip.text, '🔁 Show in bales');
  assert.match(kano.chip.callback_data, /^wai:dv:b:\d{8}:888:Kano office$/);

  const lagos = await adminCardFor('Lagos');
  assert.match(lagos.text, /sealed bales \+ loose thans, as counted/);
  assert.equal(lagos.chip.text, '🔁 Show both');
});

test('AUD-D2: one store moved by its own Settings row — any spelling of the store; a cell that is not a unit is the rule', async () => {
  const moved = await adminCardFor('IDUMOTA', { 'AUDIT_UNIT.idumota': 'thans' });
  assert.match(moved.text, /Counted vs book · in thans/, 'IDUMOTA moved to thans');
  assert.equal(moved.chip.text, '🔁 Show in bales');

  const kanoMoved = await adminCardFor('Kano office', { 'audit_unit.KANO  OFFICE ': 'Bales' });
  assert.match(kanoMoved.text, /sealed bales \+ loose thans, as counted/, 'Kano office moved to bales');

  // Another store's row moves nobody else.
  const other = await adminCardFor('IDUMOTA', { 'AUDIT_UNIT.Lagos': 'thans' });
  assert.match(other.text, /sealed bales \+ loose thans, as counted/);

  // An empty cell, or a word that is not a unit, changes nothing.
  for (const junk of ['', 'yes', 'both', 0]) {
    const same = await adminCardFor('IDUMOTA', { 'AUDIT_UNIT.IDUMOTA': junk });
    assert.match(same.text, /sealed bales \+ loose thans, as counted/, `cell "${junk}" is the rule`);
  }

  // LOCATION.<store> is the city the audit tile groups the store under: the rule follows it.
  const relocated = await adminCardFor('IDUMOTA', { 'LOCATION.IDUMOTA': 'Kano' });
  assert.match(relocated.text, /Counted vs book · in thans/, 'a store the tile lists under Kano is a Kano store');
});

test('AUD-D2: a Settings sheet that cannot be read is the rule — the card still goes out', async () => {
  const lagos = await adminCardFor('IDUMOTA', { 'AUDIT_UNIT.IDUMOTA': 'thans' }, { down: true });
  assert.match(lagos.text, /sealed bales \+ loose thans, as counted/);
  const kano = await adminCardFor('Kano office', { 'AUDIT_UNIT.Kano office': 'bales' }, { down: true });
  assert.match(kano.text, /Counted vs book · in thans/);
});

test('AUD-D2: the unit changes the arriving view only — the same count is recorded and the same reply goes to the auditor', async () => {
  const inBales = await adminCardFor('IDUMOTA');
  const inThans = await adminCardFor('IDUMOTA', { 'AUDIT_UNIT.IDUMOTA': 'thans' });
  assert.notEqual(inBales.text, inThans.text);
  assert.equal(inBales.toAuditor, inThans.toAuditor, 'the auditor is told the same');
  assert.ok(!/book|bales view|thans view/i.test(inBales.toAuditor));
  const facts = (rows) => rows.map((r) => [r.design, r.result, r.sheet_bales, r.sheet_bundles, r.counted_bales, r.counted_bundles, r.note]);
  assert.deepEqual(facts(inBales.rows), facts(inThans.rows), 'the StockTakes rows are the same');
});

test('buildDeltaReport with no deltas says so instead of listing matches', () => {
  const text = buildDeltaReport({
    warehouse: WH, auditorLabel: 'Muhammad', deltas: [], matched: 12, unknown: 0, locked: 0,
  });
  assert.match(text, /No increases, no decreases\./);
  assert.match(text, /✅ 12 matched the book exactly/);
});
