'use strict';

/**
 * EDB-3 — services/baleSwitch: the rule, the one write, the witnesses, the
 * freeze. Offline, on the repository's own stand-ins. The door (✏️ Edit
 * Bale) has its own characterization test.
 */

process.env.ADMIN_IDS = '777,888,999';
process.env.EMPLOYEE_IDS = '4242';

const path = require('path');
const test = require('node:test');
const assert = require('node:assert/strict');

const { createFakeSheets } = require('../../helpers/fakeSheets');
const { installFakeSheets, SRC } = require('../../helpers/controllerHarness');

const src = (p) => require(path.join(SRC, p));

const INV_HEADER = ['PackageNo', 'Indent', 'CSNo', 'Design', 'Shade', 'ThanNo', 'Yards', 'Status', 'Warehouse',
  'PricePerYard', 'DateReceived', 'SoldTo', 'SoldDate', 'NetMtrs', 'NetWeight', 'UpdatedAt',
  'ProductType', 'bale_uid', 'addedAt', 'grn_id', 'bin_location', 'arrival_batch', 'design_category'];
const MOVE_HEADER = ['Timestamp', 'MovedOn', 'BaleNo', 'Design', 'Shade', 'Container', 'Thans', 'FromState', 'ToState', 'Kind', 'Ref', 'User', 'Current'];
const QUEUE_HEADER = ['requestId', 'user', 'actionJSON', 'riskReason', 'status', 'createdAt', 'resolvedAt', 'approver'];
const AUDIT_HEADER = ['Timestamp', 'EventType', 'Payload', 'User'];

/** One Inventory row (one than). */
const inv = (pkg, than, yards, o = {}) => [
  pkg, o.indent || 'ST/1', o.cs || '', o.design || '9059', o.shade === undefined ? '7' : o.shade, String(than), String(yards),
  o.status || 'available', o.wh || 'Kano office', o.price === undefined ? '1450' : String(o.price), o.date || '2026-12-01',
  o.soldTo || '', o.soldDate || '', '', '', '2026-12-01T08:00:00.000Z', 'fabric', o.uid || `BAL-20261201-${pkg}-${than}`,
  '2026-12-01', o.grn === undefined ? 'GRN-7' : o.grn, '', o.batch === undefined ? 'Dec26' : o.batch, '',
];
/** A whole bale: `lengths` in than order. */
const bale = (pkg, lengths, o = {}) => lengths.map((y, i) => inv(pkg, i + 1, y, o));
const move = (baleNo, kind, o = {}) => [
  o.at || '2026-12-02T09:00:00.000Z', o.on || '2026-12-02', baleNo, o.design || '9059', o.shade || '7', o.batch === undefined ? 'Dec26' : o.batch,
  o.thans || 5, o.from || 'available @ Kano office', o.to || 'available @ Kano office', kind, o.ref || '', o.user || 'system', o.current ? 'YES' : '',
];

const B759 = bale('759', [30, 30, 30, 30, 30], { shade: '7' });
const B756 = bale('756', [30, 30, 30, 30, 30, 22], { shade: '4' });

let restore = null;
/** A fresh workbook; returns the fake and the modules that read it. */
function world({ inventory, moves = [], queue = [] } = {}) {
  if (restore) restore();
  const fake = createFakeSheets({
    Inventory: [INV_HEADER, ...(inventory || [...B759, ...B756])],
    BaleMovements: [MOVE_HEADER, ...moves],
    ApprovalQueue: [QUEUE_HEADER, ...queue],
    AuditLog: [AUDIT_HEADER],
  });
  restore = installFakeSheets(fake);
  const inventoryRepository = src('repositories/inventoryRepository');
  inventoryRepository.invalidateCache();
  src('services/adminNotice').bind(null);
  return {
    fake,
    inventoryRepository,
    baleSwitch: src('services/baleSwitch'),
    inventoryService: src('services/inventoryService'),
    queueRepo: src('repositories/approvalQueueRepository'),
    movesRepo: src('repositories/baleMovementsRepository'),
    invRows: () => fake._store.get('Inventory').slice(1),
    moveRows: () => fake._store.get('BaleMovements').slice(1),
    queueRows: () => fake._store.get('ApprovalQueue').slice(1),
    auditRows: () => fake._store.get('AuditLog').slice(1),
  };
}

const usersRepository = src('repositories/usersRepository');
usersRepository.getAll = async () => [];
usersRepository.findByUserId = async (id) => ({ user_id: String(id), name: { 777: 'Krishna', 888: 'Musa', 999: 'Office' }[id] || `User${id}` });
src('services/usageTracker').track = () => {};

const SELF = (w, number = '759') => {
  const row = w.fake._store.get('Inventory').slice(1).map((r, i) => w.inventoryRepository.parseRow(r, i + 2)).find((r) => r.packageNo === number);
  return { packageNo: row.packageNo, warehouse: row.warehouse, baleKey: src('services/baleIdentity').baleKey(row) };
};

/** Judge 759 → 756 on the workbook as it is. */
async function judged(w, typed = '756', self = null, pending = null) {
  const all = await w.inventoryRepository.getAll(true);
  return w.baleSwitch.judge({ all, pending: pending || await w.queueRepo.getAllPending(), typed, self: self || SELF(w) });
}

const PHOTOS = [{ bale: '759', file_id: 'PH-759', kind: 'photo' }, { bale: '756', file_id: 'DOC-756', kind: 'document' }];

/** Raise a waiting switch of 759 and 756 straight onto the queue (the door is tested elsewhere). */
async function raise(w, requestId = '4F72-AAAA', by = '777') {
  const j = await judged(w);
  assert.equal(j.ok, true, `the pair must be switchable in this test, got ${JSON.stringify(j)}`);
  const aj = w.baleSwitch.payloadFor({ a: j.a, b: j.b, photos: PHOTOS, userId: by });
  w.fake._store.get('ApprovalQueue').push([requestId, by, JSON.stringify(aj), 'dual_admin_required', 'pending', '2026-12-15T10:00:00.000Z', '', '']);
  return aj;
}

const colA = (w) => w.invRows().map((r) => String(r[0]));
const withoutAandP = (rows) => rows.map((r) => r.filter((_, i) => i !== 0 && i !== 15));

/* ── what a bale reads, and the cards ────────────────────────────────── */

test('describe / line: the card line of a bale; Mixed for a bale with no shade; several shades', () => {
  const { baleSwitch } = world();
  const rows = (pkg, list) => list.map(([than, yards, shade, price]) => ({ packageNo: pkg, design: '9059', thanNo: than, yards, shade, pricePerYard: price || 1450 }));
  assert.equal(baleSwitch.line('759', baleSwitch.describe(rows('759', [[1, 30, '7'], [2, 30, '7'], [3, 30, '7'], [4, 30, '7'], [5, 30, '7']]))), '759 · 9059 · shade 7 · 5 thans · 150 yd');
  assert.equal(baleSwitch.line('756', baleSwitch.describe(rows('756', [[2, 22, '4'], [1, 30, '4']]))), '756 · 9059 · shade 4 · 2 thans · 52 yd');
  assert.equal(baleSwitch.line('1', baleSwitch.describe(rows('1', [[1, 27.5, '']]))), '1 · 9059 · Mixed · 1 than · 27.5 yd');
  assert.equal(baleSwitch.line('1', baleSwitch.describe(rows('1', [[1, 30, '4'], [2, 30, '7'], [3, 30, 'DEFAULT']]))), '1 · 9059 · shades 4, 7, Mixed · 3 thans · 90 yd');
  assert.equal(baleSwitch.line('1', baleSwitch.describe(rows('1', [[1, 30, '4', 1500]])), true), '1 · 9059 · shade 4 · 1 than · 30 yd · 1,500/yd');
});

test('the door card is the layout the owner approved, with nothing above it', async () => {
  const w = world();
  const j = await judged(w);
  const aj = w.baleSwitch.payloadFor({ a: j.a, b: j.b, photos: [], userId: '777' });
  assert.equal(w.baleSwitch.doorCard(aj, '759'), [
    '🔁 Switch two bales',
    '🏭 Kano office · 🚢 Dec26',
    '',
    'On the sheet now',
    '759 · 9059 · shade 7 · 5 thans · 150 yd',
    '756 · 9059 · shade 4 · 6 thans · 172 yd',
    '',
    'After the switch',
    '759 · 9059 · shade 4 · 6 thans · 172 yd',
    '756 · 9059 · shade 7 · 5 thans · 150 yd',
    '',
    'Nothing was ever sold from either bale.',
    'Stock totals do not change.',
    '',
    '📷 759 ❗ · 📷 756 ❗',
    'Send a photo of bale 759: its label and the cloth inside.',
  ].join('\n'));
  const held = { ...aj, photos: [PHOTOS[0]] };
  assert.match(w.baleSwitch.doorCard(held, '756'), /📷 759 ✅ · 📷 756 ❗\nSend a photo of bale 756: its label and the cloth inside\.$/);
  assert.match(w.baleSwitch.doorCard({ ...aj, photos: PHOTOS }, ''), /📷 759 ✅ · 📷 756 ✅$/);
});

test('different prices: each line ends with its price and the card says the price stays with the cloth', async () => {
  const w = world({ inventory: [...bale('759', [30, 30], { shade: '7', price: 1450 }), ...bale('756', [30, 30, 30], { shade: '4', price: 1600 })] });
  const j = await judged(w);
  const aj = w.baleSwitch.payloadFor({ a: j.a, b: j.b, photos: PHOTOS, userId: '777' });
  const card = w.baleSwitch.doorCard(aj, '');
  assert.match(card, /On the sheet now\n759 · 9059 · shade 7 · 2 thans · 60 yd · 1,450\/yd\n756 · 9059 · shade 4 · 3 thans · 90 yd · 1,600\/yd/);
  assert.match(card, /After the switch\n759 · 9059 · shade 4 · 3 thans · 90 yd · 1,600\/yd\n756 · 9059 · shade 7 · 2 thans · 60 yd · 1,450\/yd/);
  assert.match(card, /Stock totals do not change\.\nThe price stays with the cloth\./);
  assert.match(w.baleSwitch.approvalSummary(aj), /The price stays with the cloth\./);
});

test('the other admin\'s card, the one-line summary, the photos and the notices', async () => {
  const w = world();
  const aj = await raise(w);
  assert.equal(w.baleSwitch.approvalSummary(aj), [
    '🔁 Switch two bales',
    '🏭 Kano office · 🚢 Dec26',
    '',
    'On the sheet now',
    '759 · 9059 · shade 7 · 5 thans · 150 yd',
    '756 · 9059 · shade 4 · 6 thans · 172 yd',
    '',
    'After the switch',
    '759 · 9059 · shade 4 · 6 thans · 172 yd',
    '756 · 9059 · shade 7 · 5 thans · 150 yd',
    '',
    '📷 Two photos above: bale 759, bale 756.',
    'Checked again at approval: nothing is changed if either bale was sold from, moved or edited since this was sent.',
  ].join('\n'));
  assert.doesNotMatch(w.baleSwitch.approvalSummary(aj, { decided: true }), /On the sheet now|Checked again/);
  assert.equal(w.baleSwitch.oneLine(aj), '759 ⇄ 756 · Kano office');
  assert.deepEqual(w.baleSwitch.photosOf(aj).map((p) => [p.bale, p.fileId, p.kind, p.label]), [['759', 'PH-759', 'photo', '📷 Bale 759'], ['756', 'DOC-756', 'document', '📷 Bale 756']]);
  assert.deepEqual(w.baleSwitch.nowLines(aj), ['759 is now 9059 · shade 4 · 6 thans · 172 yd', '756 is now 9059 · shade 7 · 5 thans · 150 yd']);
  // The store's people: one line, and it does not speak of the sheet.
  const store = w.baleSwitch.storeNotice(aj);
  assert.equal(store, '🔁 Bales 759 and 756: the records were corrected.\n759 is 9059 · shade 4 · 6 thans · 172 yd\n756 is 9059 · shade 7 · 5 thans · 150 yd\nThe labels on the bales stay as they are.');
  assert.doesNotMatch(store, /sheet/i);
  // The request names both numbers for every other door's hold.
  const names = src('services/baleEditService').requestNamesBale;
  assert.deepEqual(names(aj, '756'), { warehouses: ['Kano office'] });
  assert.deepEqual(names(aj, '0759'), { warehouses: ['Kano office'] });
  assert.equal(names(aj, '760'), false);
});

/* ── the rule ────────────────────────────────────────────────────────── */

test('judge: two untouched bales of one store, container and receipt may be switched', async () => {
  const w = world();
  const j = await judged(w);
  assert.equal(j.ok, true);
  assert.deepEqual([j.a.label, j.a.rows.length, j.b.label, j.b.rows.length], ['759', 5, '756', 6]);
});

test('judge: the designs and the than counts may differ; an earlier move between stores does not refuse', async () => {
  const w = world({
    inventory: [...bale('759', [30, 30], { design: '9059', shade: '7' }), ...bale('756', [40, 40, 40], { design: '9060', shade: '' })],
    moves: [move('759', 'dispatch', { to: 'in_transit @ Kano office', from: 'available @ Lagos' }), move('759', 'receive', { from: 'in_transit @ Kano office', current: true })],
  });
  assert.equal((await judged(w)).ok, true);
});

const refusal = async (w, typed = '756', self = null, pending = null) => {
  const j = await judged(w, typed, self, pending);
  assert.equal(j.ok, false, 'expected a refusal');
  return j.line;
};

test('judge refuses, naming the first reason (spec section 3)', async (t) => {
  await t.test('a sold than on the rows', async () => {
    const w = world({ inventory: [...B759.slice(0, 4), inv('759', 5, 30, { status: 'sold', soldTo: 'ABBA', soldDate: '2026-12-10' }), ...B756] });
    assert.equal(await refusal(w), 'A switch is not possible: a than of 759 was sold. It needs two bales nothing was ever sold from.');
  });
  await t.test('a than that was sold and came back: the history says so', async () => {
    const w = world({ moves: [move('756', 'sale', { shade: '4', to: 'sold @ Kano office', thans: 1 }), move('756', 'return', { shade: '4', from: 'sold @ Kano office', thans: 1, current: true })] });
    assert.equal(await refusal(w), 'A switch is not possible: a than of 756 was sold. It needs two bales nothing was ever sold from.');
  });
  await t.test('a sale put back by a correction, and a restart, count as sold', async () => {
    for (const kind of ['correction', 'restart']) {
      const w = world({ moves: [move('759', kind, { thans: 1 })] });
      assert.match(await refusal(w), /a than of 759 was sold/, kind);
    }
  });
  await t.test('a than sold and returned BEFORE the design was corrected: the sale is on record under the old design, and counts', async () => {
    // ✏️ Edit Bale changed 759 from 9059 to 9060 and wrote no history row for it: the design must not hide the sale.
    const w = world({
      inventory: [...bale('759', [30, 30, 30, 30, 30], { design: '9060', shade: '7' }), ...B756],
      moves: [move('759', 'sale', { design: '9059', thans: 1, to: 'sold @ Kano office' }), move('759', 'return', { design: '9059', thans: 1, from: 'sold @ Kano office', current: true })],
    });
    assert.equal(await refusal(w), 'A switch is not possible: a than of 759 was sold (on record under design 9059). It needs two bales nothing was ever sold from.');
  });
  await t.test('a sale on record under another design is another bale\'s when the sheet holds that bale', async () => {
    const old = bale('759', [25, 25], { design: '9100', shade: '2', wh: 'Lagos', status: 'sold', soldTo: 'ABBA', soldDate: '2026-12-03' }).map((r, i) => { r[17] = `BAL-OLD-759-${i}`; return r; });
    const w = world({ inventory: [...B759, ...B756, ...old], moves: [move('759', 'sale', { design: '9100', shade: '2', thans: 2, from: 'available @ Lagos', to: 'sold @ Lagos' })] });
    assert.equal((await judged(w)).ok, true);
  });
  await t.test('a sale in another container is another bale\'s; a legacy row with no container is this bale\'s unless a sold bale of that design and number explains it', async () => {
    const sale = (batch) => move('756', 'sale', { shade: '4', thans: 2, batch, from: 'available @ Lagos', to: 'sold @ Lagos' });
    assert.equal((await judged(world({ moves: [sale('Mar26')] }))).ok, true, 'another container');
    assert.equal(await refusal(world({ moves: [sale('')] })), 'A switch is not possible: a than of 756 was sold. It needs two bales nothing was ever sold from.', 'no container, nothing else to explain it');
    const old = bale('756', [25, 25], { shade: '4', wh: 'Lagos', batch: 'Mar26', status: 'sold', soldTo: 'ABBA', soldDate: '2026-04-03' }).map((r, i) => { r[17] = `BAL-OLD-756-${i}`; return r; });
    assert.equal((await judged(world({ inventory: [...B759, ...B756, ...old], moves: [sale('')] }))).ok, true, 'the March bale 756, still sold, explains the row');
  });
  await t.test('TWO designs: a sale with no container is never passed to another bale (the design link would carry it along)', async () => {
    // Kano, Dec26: 759 is 9059 and 756 is 9060. In Lagos an old March bale 759 of 9059 is sold out, and its sale row names no container.
    const pair = () => [...bale('759', [30, 30], { design: '9059', shade: '7' }), ...bale('756', [40, 40, 40], { design: '9060', shade: '2' })];
    const old = () => bale('759', [25, 25], { design: '9059', wh: 'Lagos', batch: 'Mar26', status: 'sold', soldTo: 'ABBA', soldDate: '2026-04-03' }).map((r, i) => { r[17] = `BAL-OLD-759-${i}`; return r; });
    const legacy = move('759', 'sale', { design: '9059', thans: 2, batch: '', from: 'available @ Lagos', to: 'sold @ Lagos' });
    const w = world({ inventory: [...pair(), ...old()], moves: [legacy] });
    assert.equal(await refusal(w), 'A switch is not possible: a sale of a bale 759 is on record with no container named, and cannot be told from this bale\'s. It needs two bales nothing was ever sold from.');
    // With ONE design no link row is written, so the sold March bale may explain the row.
    const one = world({ inventory: [...bale('759', [30, 30], { design: '9059', shade: '7' }), ...bale('756', [40, 40, 40], { design: '9059', shade: '2' }), ...old()], moves: [legacy] });
    assert.equal((await judged(one)).ok, true);
    // At approval: the legacy row and the old bale appear after Send; nothing is changed.
    const late = world({ inventory: pair() });
    await raise(late);
    late.fake._store.get('Inventory').push(...old());
    late.fake._store.get('BaleMovements').push(legacy);
    late.inventoryRepository.invalidateCache();
    const before = late.invRows().map((r) => [...r]);
    const res = await late.inventoryService.executeApprovedAction('4F72-AAAA', '888');
    assert.deepEqual([res.ok, res.message], [false, 'Nothing was changed: a sale of a bale 759 is on record with no container named, and cannot be told from this bale\'s. It needs two bales nothing was ever sold from. Reject this request.']);
    assert.deepEqual(late.invRows(), before);
    assert.equal(late.moveRows().length, 1, 'no history row was written');
  });
  await t.test('TWO designs: a sale with no container under the design the label is about to take refuses too (it would read as this label\'s, and the pair could not be switched back)', async () => {
    // Kano, Dec26: 759 is 9059 and 756 is 9060. In Lagos an old March bale 759 of 9060 is sold out, and its sale row names no container.
    const pair = () => [...bale('759', [30, 30], { design: '9059', shade: '7' }), ...bale('756', [40, 40, 40], { design: '9060', shade: '2' })];
    const old = () => bale('759', [25, 25], { design: '9060', shade: '2', wh: 'Lagos', batch: 'Mar26', status: 'sold', soldTo: 'ABBA', soldDate: '2026-04-03' }).map((r, i) => { r[17] = `BAL-OLD-759-${i}`; return r; });
    const legacy = (batch) => move('759', 'sale', { design: '9060', shade: '2', thans: 2, batch, from: 'available @ Lagos', to: 'sold @ Lagos' });
    const LINE = 'a sale of a bale 759 is on record with no container named, and cannot be told from this bale\'s. It needs two bales nothing was ever sold from.';
    assert.equal(await refusal(world({ inventory: [...pair(), ...old()], moves: [legacy('')] })), `A switch is not possible: ${LINE}`);
    // The same from the other bale's side: the pair is refused whichever number the admin opened.
    const mirrored = world({ inventory: [...pair(), ...old()], moves: [legacy('')] });
    assert.equal(await refusal(mirrored, '759', SELF(mirrored, '756')), `A switch is not possible: ${LINE}`);
    // A row that names its container is the March bale's own, before and after: nothing refuses.
    assert.equal((await judged(world({ inventory: [...pair(), ...old()], moves: [legacy('Mar26')] }))).ok, true);
    // With ONE design nothing changes for the labels' designs: the row stays the March bale's.
    const oneDesign = [...bale('759', [30, 30], { design: '9059', shade: '7' }), ...bale('756', [40, 40, 40], { design: '9059', shade: '2' })];
    assert.equal((await judged(world({ inventory: [...oneDesign, ...old()], moves: [legacy('')] }))).ok, true);
    // At approval: the legacy row and the old bale appear after Send; nothing is changed.
    const late = world({ inventory: pair() });
    await raise(late);
    late.fake._store.get('Inventory').push(...old());
    late.fake._store.get('BaleMovements').push(legacy(''));
    late.inventoryRepository.invalidateCache();
    const before = late.invRows().map((r) => [...r]);
    const res = await late.inventoryService.executeApprovedAction('4F72-AAAA', '888');
    assert.deepEqual([res.ok, res.message], [false, `Nothing was changed: ${LINE} Reject this request.`]);
    assert.deepEqual(late.invRows(), before);
    assert.equal(late.moveRows().length, 1, 'no history row was written');
  });
  await t.test('TWO designs, the pair itself with no container: a sale that NAMES its container is the old bale\'s and refuses nothing', async () => {
    // Legacy stock with an empty container cell: 759 is 9059, 756 is 9060. An old March bale 759 of 9059 is sold out, and its sale row names Mar26.
    const pair = () => [...bale('759', [30, 30], { design: '9059', shade: '7', batch: '' }), ...bale('756', [40, 40, 40], { design: '9060', shade: '2', batch: '' })];
    const old = () => bale('759', [25, 25], { design: '9059', wh: 'Lagos', batch: 'Mar26', status: 'sold', soldTo: 'ABBA', soldDate: '2026-04-03' }).map((r, i) => { r[17] = `BAL-OLD-759-${i}`; return r; });
    const sale = (batch) => move('759', 'sale', { design: '9059', thans: 2, batch, at: '2026-04-03T09:00:00.000Z', from: 'available @ Lagos', to: 'sold @ Lagos' });
    const w = world({ inventory: [...pair(), ...old()], moves: [sale('Mar26')] });
    assert.equal((await judged(w)).ok, true);
    // The switch leaves that row where it is: the March bale's, under its own design and container.
    await raise(w, 'EEEE-1');
    const res = await w.inventoryService.executeApprovedAction('EEEE-1', '888');
    assert.equal(res.ok, true, res.message);
    const moves = await w.movesRepo.getAllStrict();
    assert.deepEqual(src('services/baleRenumber').resolver(moves)(moves[0]), { design: '9059', baleNo: '759', container: 'Mar26' });
    // A sale row with NO container still refuses for such a pair.
    assert.match(await refusal(world({ inventory: [...pair(), ...old()], moves: [sale('')] })), /a sale of a bale 759 is on record with no container named/);
  });
  await t.test('TWO designs, the pair itself with no container: an old bale of the design the label is about to take stops the switch by its number', async () => {
    // 759 is 9059 and 756 is 9060, both with an empty container cell. An old March bale 759 of 9060 is on the sheet: after a switch, two bales 759 of 9060.
    const pair = [...bale('759', [30, 30], { design: '9059', shade: '7', batch: '' }), ...bale('756', [40, 40, 40], { design: '9060', shade: '2', batch: '' })];
    const old = bale('759', [25, 25], { design: '9060', shade: '2', wh: 'Lagos', batch: 'Mar26', status: 'sold', soldTo: 'ABBA', soldDate: '2026-04-03' }).map((r, i) => { r[17] = `BAL-OLD-759-${i}`; return r; });
    const sale = move('759', 'sale', { design: '9060', shade: '2', thans: 2, batch: 'Mar26', from: 'available @ Lagos', to: 'sold @ Lagos' });
    assert.equal(await refusal(world({ inventory: [...pair, ...old], moves: [sale] })),
      'A switch is not possible: another bale 759 of design 9060 is already on the sheet (Lagos, sold). After a switch the two would read as one bale.');
  });
  await t.test('another bale that carried the number once does not count: its rows moved on with a correction', async () => {
    // 759 was once the number of a bale that is 801 today; the sale was that bale's.
    const w = world({ moves: [
      move('759', 'sale', { at: '2026-11-01T09:00:00.000Z', thans: 1 }),
      move('801', 'renumber', { at: '2026-11-02T09:00:00.000Z', ref: 'was 759', current: true }),
    ] });
    assert.equal((await judged(w)).ok, true);
  });
  await t.test('on the road', async () => {
    const w = world({ inventory: [...bale('759', [30, 30], { status: 'in_transit' }), ...B756] });
    assert.equal(await refusal(w), 'A switch is not possible: bale 759 is on the road. Switch after it is received.');
    const transfer = { requestId: 'TR-20261212-003', actionJSON: { action: 'transfer_stock', from: 'Lagos', to: 'Kano office', stage: 'in_transit', bales: ['759'] } };
    // the transfer states its source store; the bale's rows already carry the destination: named by number
    transfer.actionJSON.from = 'Kano office';
    assert.equal(await refusal(w, '756', null, [transfer]), 'A switch is not possible: bale 759 is on the road (transfer 12Dec·03). Switch after it is received.');
  });
  await t.test('an open transfer names a bale', async () => {
    const w = world();
    const transfer = { requestId: 'TR-20261212-003', actionJSON: { action: 'transfer_stock', from: 'Kano office', to: 'Lagos', stage: 'admin_review', pendingDispatch: { bales: ['756'] } } };
    assert.equal(await refusal(w, '756', null, [transfer]), 'A switch is not possible: transfer 12Dec·03 is open and names bale 756.');
    // a transfer from ANOTHER store names another bale of that number
    transfer.actionJSON.from = 'Lagos';
    assert.equal((await judged(w, '756', null, [transfer])).ok, true);
    // a load on its way HERE has already delivered 759: the transfer is open and still names it
    const part = { requestId: 'TR-20261212-004', actionJSON: { action: 'transfer_stock', from: 'Lagos', to: 'Kano office', stage: 'in_transit', bales: ['759', '800'], receivedBales: ['759'] } };
    assert.equal(await refusal(w, '756', null, [part]), 'A switch is not possible: transfer 12Dec·04 is open and names bale 759.');
    // a load between two OTHER stores names another bale 759
    part.actionJSON.to = 'IDUMOTA';
    assert.equal((await judged(w, '756', null, [part])).ok, true);
  });
  await t.test('a transfer whose own dispatch was started and did not finish: the line says what frees the bale', async () => {
    const w = world();
    const left = { requestId: 'TR-20261212-005', actionJSON: { action: 'transfer_stock', from: 'Kano office', to: 'Lagos', stage: 'requested', pendingDispatch: { direct: true, bales: ['759'], baleUids: ['x'], submittedAt: '2026-12-12T09:00:00.000Z' } } };
    assert.equal(await refusal(w, '756', null, [left]), 'A switch is not possible: transfer 12Dec·05 is open and names bale 759: its dispatch was started and did not finish. 🩺 Data Health says what to do with that transfer.');
    // the same note a few seconds old is a dispatch in progress, not a stopped one
    left.actionJSON.pendingDispatch.submittedAt = new Date().toISOString();
    assert.equal(await refusal(w, '756', null, [left]), 'A switch is not possible: transfer 12Dec·05 is being dispatched right now and names bale 759. Try again in a few minutes.');
    // a dispatcher's package waiting for an admin is an ordinary open transfer
    const parked = { requestId: 'TR-20261212-006', actionJSON: { action: 'transfer_stock', from: 'Kano office', to: 'Lagos', stage: 'admin_review', pendingDispatch: { bales: ['759'], submittedAt: new Date().toISOString() } } };
    assert.equal(await refusal(w, '756', null, [parked]), 'A switch is not possible: transfer 12Dec·06 is open and names bale 759.');
  });
  await t.test('two stores', async () => {
    const w = world({ inventory: [...bale('759', [30, 30], { wh: 'Lagos' }), ...B756] });
    assert.equal(await refusal(w), 'A switch is not possible: 759 is at Lagos and 756 at Kano office. It needs both bales in one store.');
  });
  await t.test('two containers', async () => {
    const w = world({ inventory: [...B759, ...bale('756', [30, 30], { shade: '4', batch: 'Dec26B' })] });
    assert.equal(await refusal(w), 'A switch is not possible: 759 is from Dec26 and 756 from Dec26B.');
  });
  await t.test('two receipts; and, with no receipt named, two received dates', async () => {
    let w = world({ inventory: [...B759, ...bale('756', [30, 30], { shade: '4', grn: 'GRN-8' })] });
    assert.equal(await refusal(w), 'A switch is not possible: 759 and 756 came in on two receipts.');
    w = world({ inventory: [...bale('759', [30, 30], { grn: '' }), ...bale('756', [30, 30, 30], { shade: '4', grn: '', date: '2026-12-03' })] });
    assert.equal(await refusal(w), 'A switch is not possible: 759 and 756 came in on two receipts.');
    w = world({ inventory: [...bale('759', [30, 30], { grn: '' }), ...bale('756', [30, 30, 30], { shade: '4', grn: '' })] });
    assert.equal((await judged(w)).ok, true);
    // a row that names no receipt is placed by its received date, never counted as a second receipt
    w = world({ inventory: [inv('759', 1, 30, { grn: '' }), inv('759', 2, 30), ...B756] });
    assert.equal((await judged(w)).ok, true, 'one blank receipt cell, the same received date');
    w = world({ inventory: [inv('759', 1, 30, { grn: '', date: '2026-11-20' }), inv('759', 2, 30), ...B756] });
    assert.equal(await refusal(w), 'A switch is not possible: 759 and 756 came in on two receipts.', 'a blank receipt cell with another received date');
  });
  await t.test('a waiting request names a bale; a waiting receipt does not count', async () => {
    const w = world();
    const sale = { requestId: '4F72-XYZ', actionJSON: { action: 'sale_bundle', warehouse: 'Kano office', items: [{ packageNo: '756', thanNo: 2 }] } };
    assert.equal(await refusal(w, '756', null, [sale]), 'A switch is not possible: request R-4F72 (sale bale) is waiting and names bale 756. Decide it first.');
    const receipt = { requestId: '9', actionJSON: { action: 'receive_goods', warehouse: 'Kano office', bales: [{ packageNo: '756' }] } };
    assert.equal((await judged(w, '756', null, [receipt])).ok, true);
  });
  await t.test('a waiting switch holds both of its bales against a second one', async () => {
    const w = world({ inventory: [...B759, ...B756, ...bale('760', [30], { shade: '9' })] });
    const aj = await raise(w);
    assert.match(await refusal(w, '760'), /^A switch is not possible: request R-4F72 \(.*\) is waiting and names bale 759\. Decide it first\.$/);
    assert.ok(aj.packageNos.includes('756'));
  });
  await t.test('the same on the sheet', async () => {
    const w = world({ inventory: [...bale('759', [30, 30], { shade: '7' }), ...bale('756', [30, 30], { shade: '7' })] });
    assert.equal(await refusal(w), 'A switch is not possible: 759 and 756 read the same on the sheet: design, shades, lengths and prices.');
  });
  await t.test('only a sold-out bale carries the number', async () => {
    const w = world({ inventory: [...B759, ...bale('756', [30, 30], { status: 'sold', soldTo: 'ABBA', soldDate: '2026-12-01' })] });
    assert.equal(await refusal(w), 'A switch is not possible: no bale on the shelf carries 756.');
  });
  await t.test('only the digits match', async () => {
    const w = world({ inventory: [...B759, ...bale('P756', [30, 30], { shade: '4' })] });
    assert.equal(await refusal(w), 'A switch is not possible: 756 only matches P756 by its digits.');
  });
  await t.test('ONE bale with thans in two stores is one bale: the reason is the two stores', async () => {
    const w = world({ inventory: [...B759, ...B756.slice(0, 5), inv('756', 6, 22, { shade: '4', wh: 'Lagos' })] });
    assert.equal(await refusal(w), 'A switch is not possible: bale 756 has thans in two stores (Kano office, Lagos). It needs both bales in one store.');
  });
  await t.test('two bales on the shelf carry the number', async () => {
    const w = world({ inventory: [...B759, ...B756, ...bale('756', [25], { shade: '2', design: '9100', wh: 'Lagos', batch: 'Jul26' })] });
    assert.equal(await refusal(w), 'A switch is not possible: two bales on the shelf carry the number 756 (Kano office, Lagos). It needs one bale on each number.');
  });
  await t.test('an old bale of another container with nothing on the shelf does not stop it', async () => {
    const w = world({ inventory: [...B759, ...B756, ...bale('756', [25, 25], { shade: '2', design: '9100', wh: 'Lagos', batch: 'Jul26', status: 'sold', soldTo: 'ABBA', soldDate: '2026-08-01' })] });
    const j = await judged(w);
    assert.equal(j.ok, true);
    assert.equal(j.b.rows.length, 6, 'the old bale\'s rows are not part of the pair');
  });
  await t.test('the bale history could not be read', async () => {
    const w = world();
    const all = await w.inventoryRepository.getAll(true);
    const j = await w.baleSwitch.judge({ all, pending: [], typed: '756', self: SELF(w), loadMoves: async () => { throw new Error('quota'); } });
    assert.deepEqual([j.ok, j.code, j.line], [false, 'unreadable', 'Could not check the sheet, the open requests and the bale history just now. Try again in a minute.']);
  });
});

test('judge reads the bale history only once the typed number is found on another bale', async () => {
  const w = world({ inventory: [...B759, ...bale('756', [30], { status: 'sold', soldTo: 'X', soldDate: '2026-12-01' })] });
  let reads = 0;
  const all = await w.inventoryRepository.getAll(true);
  const j = await w.baleSwitch.judge({ all, pending: [], typed: '756', self: SELF(w), loadMoves: async () => { reads += 1; return []; } });
  assert.equal(j.ok, false);
  assert.equal(reads, 0, 'no partner on the shelf: the history is not read');
});

/* ── the approval: one write ─────────────────────────────────────────── */

test('approve: only column A and the updated-at cell of both bales change, in one write, with the history, the audit line and the mark', async () => {
  const w = world({ moves: [move('759', 'receive', { current: true }), move('756', 'receive', { shade: '4', thans: 6, current: true }), move('900', 'receive', { current: true })] });
  await raise(w);
  const before = w.invRows().map((r) => [...r]);
  let writes = 0;
  const realAtomic = w.fake.atomicWrite;
  const sheetsClient = src('repositories/sheetsClient');
  const wrapped = sheetsClient.atomicWrite;
  sheetsClient.atomicWrite = async (ops) => { writes += 1; return wrapped(ops); };
  let res;
  try { res = await w.inventoryService.executeApprovedAction('4F72-AAAA', '888'); } finally { sheetsClient.atomicWrite = wrapped; }
  assert.ok(realAtomic);
  assert.equal(res.ok, true, res.message);
  assert.equal(writes, 1, 'ONE all-or-nothing write');
  // the numbers are exchanged, row by row; nothing else on any row changed
  assert.deepEqual(colA(w), ['756', '756', '756', '756', '756', '759', '759', '759', '759', '759', '759']);
  assert.deepEqual(withoutAandP(w.invRows()), withoutAandP(before));
  assert.ok(w.invRows().every((r, i) => r[15] !== before[i][15]), 'updated-at stamped on every row of both bales');
  // the history: one `switch` row per bale, written for this request, current; the older rows lose the flag
  const moves = w.moveRows();
  assert.deepEqual(moves.slice(0, 3).map((r) => r[12]), ['', '', 'YES'], 'older rows of both bales lose Current; another bale keeps its own');
  const added = moves.slice(3);
  assert.deepEqual(added.map((r) => [r[2], r[3], r[4], r[5], r[6], r[7], r[8], r[9], r[10], r[11], r[12]]), [
    [759, 9059, 4, 'Dec26', 6, 'available @ Kano office', 'available @ Kano office', 'switch', 'with 756 | was 5t', 'approval:4F72-AAAA', 'YES'],
    [756, 9059, 7, 'Dec26', 5, 'available @ Kano office', 'available @ Kano office', 'switch', 'with 759 | was 6t', 'approval:4F72-AAAA', 'YES'],
  ]);
  // the audit line, in the same write
  const audit = w.auditRows().filter((r) => r[1] === 'switch_bales');
  assert.equal(audit.length, 1);
  assert.deepEqual(w.auditRows().map((r) => r[1]), ['switch_bales', 'approval_approved']);
  const payload = JSON.parse(audit[0][2]);
  assert.deepEqual([payload.requestId, payload.warehouse, payload.container, payload.requestedBy, payload.approvedBy], ['4F72-AAAA', 'Kano office', 'Dec26', '777', '888']);
  assert.deepEqual([payload.a.number, payload.a.before.thans, payload.a.after.thans, payload.a.rows.length], ['759', 5, 6, 5]);
  assert.deepEqual(payload.photos.map((p) => p.file_id), ['PH-759', 'DOC-756']);
  // the request: marked done in the same write, then approved
  const q = w.queueRows()[0];
  const stored = JSON.parse(q[2]);
  assert.ok(stored.apply && stored.apply.token && stored.apply.doneAt && stored.apply.by === '888');
  assert.equal(q[4], 'approved');
  assert.equal(res.note, '🔁 Bales 759 and 756 are switched.\n759 is now 9059 · shade 4 · 6 thans · 172 yd\n756 is now 9059 · shade 7 · 5 thans · 150 yd');
  // typing 759 now shows what was under 756, and the other way round
  const all = await w.inventoryRepository.getAll(true);
  assert.deepEqual(all.filter((r) => r.packageNo === '759').map((r) => r.shade), ['4', '4', '4', '4', '4', '4']);
  assert.deepEqual(all.filter((r) => r.packageNo === '756').map((r) => r.yards), [30, 30, 30, 30, 30]);
});

test('approve: every admin but the asker and the approver is told; the store\'s people get their own line', async () => {
  const w = world();
  await raise(w);
  const sent = [];
  src('services/adminNotice').bind({ async sendMessage(id, text) { sent.push([String(id), text]); } });
  usersRepository.getAll = async () => [
    { user_id: '31', name: 'Abdul', status: 'active', department: 'Dispatch', warehouses: ['Kano office'] },
    { user_id: '32', name: 'Sani', status: 'Active', department: 'Warehouse', warehouses: ['Lagos'] },
    { user_id: '888', name: 'Musa', status: 'active', department: 'Dispatch', warehouses: ['Kano office'] },
  ];
  try {
    const res = await w.inventoryService.executeApprovedAction('4F72-AAAA', '888');
    assert.equal(res.ok, true, res.message);
  } finally {
    usersRepository.getAll = async () => [];
    src('services/adminNotice').bind(null);
  }
  assert.deepEqual(sent.map((s) => s[0]), ['999', '31'], 'the third admin, and the Kano dispatch person; not the asker, the approver, a Lagos person or an admin twice');
  assert.equal(sent[0][1], '🔁 Bales 759 and 756 were switched on the sheet · R-4F72\n759 is now 9059 · shade 4 · 6 thans · 172 yd\n756 is now 9059 · shade 7 · 5 thans · 150 yd\nAsked by Krishna · approved by Musa');
  assert.match(sent[1][1], /^🔁 Bales 759 and 756: the records were corrected\./);
  assert.doesNotMatch(sent[1][1], /sheet/i);
});

test('approve: the number is copied in the form it is stored (a number stays a number, 0756 stays text)', async () => {
  const numbered = (rows, v) => rows.map((r) => [v, ...r.slice(1)]);
  const w = world({ inventory: [...numbered(B759, 759), ...numbered(B756, '0756')] });
  // the bale on the card is 759; the typed number 756 is the bale stored as 0756
  await raise(w);
  const res = await w.inventoryService.executeApprovedAction('4F72-AAAA', '888');
  assert.equal(res.ok, true, res.message);
  const a = w.invRows().map((r) => r[0]);
  assert.deepEqual(a.slice(0, 5), ['0756', '0756', '0756', '0756', '0756']);
  assert.deepEqual(a.slice(5), [759, 759, 759, 759, 759, 759]);
});

test('approve refuses a bale whose number is stored in two forms', async () => {
  const rows = B756.map((r, i) => (i === 2 ? [756, ...r.slice(1)] : r));
  const w = world({ inventory: [...B759, ...rows] });
  await raise(w);
  const res = await w.inventoryService.executeApprovedAction('4F72-AAAA', '888');
  assert.equal(res.ok, false);
  assert.match(res.message, /^Nothing was changed: the number of bale 756 is stored in two forms on the sheet \(rows 7, 9\)\. Make them the same in the sheet first\.$/);
  assert.deepEqual(colA(w).slice(0, 5), ['759', '759', '759', '759', '759']);
});

test('approve needs two different admins: the asker, and somebody who is no admin, change nothing', async () => {
  const w = world();
  await raise(w);
  for (const who of ['777', '4242']) {
    const res = await w.inventoryService.executeApprovedAction('4F72-AAAA', who);
    assert.deepEqual([res.ok, res.message], [false, 'Nothing was changed: a switch needs a second admin.'], who);
  }
  assert.deepEqual(colA(w).slice(0, 5), ['759', '759', '759', '759', '759']);
  assert.equal(w.queueRows()[0][4], 'pending');
  assert.equal(w.auditRows().length, 0);
});

test('an asker who is not on the admin list: the door refuses, and an approval says that side fails (not "a second admin")', async () => {
  const w = world();
  // the door: judge is told who is asking
  const all = await w.inventoryRepository.getAll(true);
  const asked = (askerId) => w.baleSwitch.judge({ all, pending: [], typed: '756', self: SELF(w), askerId, loadMoves: async () => { throw new Error('the history must not be read for a person who may not ask'); } });
  assert.deepEqual(await asked('555'), { ok: false, code: 'asker', line: 'A switch is not possible: it can only be asked by an admin on the bot\'s own admin list (Railway ADMIN_IDS).' });
  assert.equal((await asked('')).code, 'asker');
  assert.equal((await w.baleSwitch.judge({ all, pending: [], typed: '756', self: SELF(w), askerId: '777' })).ok, true);
  // a request that reached the queue anyway (raised before this check, or by a hand-made row)
  await raise(w, '4F72-AAAA', '555');
  const res = await w.inventoryService.executeApprovedAction('4F72-AAAA', '888');
  assert.deepEqual([res.ok, res.message], [false, 'Nothing was changed: the person who asked for this switch is not on the bot\'s own admin list (Railway ADMIN_IDS). Reject this request; an admin on that list raises the switch again.']);
  assert.deepEqual(colA(w).slice(0, 5), ['759', '759', '759', '759', '759']);
  assert.equal(w.queueRows()[0][4], 'pending');
  const rej = await w.inventoryService.rejectApproval('4F72-AAAA', '888');
  assert.equal(rej.ok, true, 'it can be rejected');
});

test('approve re-checks on a fresh read: a bale that changed since it was sent changes nothing', async (t) => {
  await t.test('a than sold meanwhile', async () => {
    const w = world();
    await raise(w);
    w.fake._store.get('Inventory')[3][7] = 'sold';
    w.fake._store.get('Inventory')[3][11] = 'ABBA';
    const res = await w.inventoryService.executeApprovedAction('4F72-AAAA', '888');
    assert.deepEqual([res.ok, res.message], [false, 'Nothing was changed: bale 759 is not as it was when this was sent (than 3 on row 4 changed). Reject this request. A new switch shows the bales as they are now.']);
  });
  await t.test('a length edited meanwhile', async () => {
    const w = world();
    await raise(w);
    w.fake._store.get('Inventory')[8][6] = '31';
    const res = await w.inventoryService.executeApprovedAction('4F72-AAAA', '888');
    assert.match(res.message, /^Nothing was changed: bale 756 is not as it was when this was sent \(than 3 on row 9 changed\)\./);
  });
  await t.test('a than added meanwhile', async () => {
    const w = world();
    await raise(w);
    w.fake._store.get('Inventory').push(inv('759', 6, 30));
    const res = await w.inventoryService.executeApprovedAction('4F72-AAAA', '888');
    assert.match(res.message, /^Nothing was changed: bale 759 is not as it was when this was sent \(it had 5 thans, now 6\)\./);
  });
  await t.test('another request named a bale meanwhile', async () => {
    const w = world();
    await raise(w);
    w.fake._store.get('ApprovalQueue').push(['9BF6-1', '4242', JSON.stringify({ action: 'sale_bundle', warehouse: 'Kano office', items: [{ packageNo: '759', thanNo: 1 }] }), '', 'pending', '', '', '']);
    const res = await w.inventoryService.executeApprovedAction('4F72-AAAA', '888');
    assert.equal(res.message, 'Nothing was changed: request R-9BF6 (sale bale) is waiting and names bale 759. Decide it first. Then tap ✅ Approve here again, or reject this request.');
  });
  await t.test('an empty row inside the stock', async () => {
    const w = world({ inventory: [...B759, [], ...B756] });
    await raise(w);
    const res = await w.inventoryService.executeApprovedAction('4F72-AAAA', '888');
    assert.equal(res.message, 'Nothing was changed: row 7 of the Inventory sheet is empty, with stock below it. Remove that empty row in the sheet, then tap ✅ Approve again.');
  });
  await t.test('the bale history cannot be read', async () => {
    const w = world();
    await raise(w);
    const saved = w.movesRepo.getAllStrict;
    w.movesRepo.getAllStrict = async () => { throw new Error('Quota exceeded'); };
    try {
      const res = await w.inventoryService.executeApprovedAction('4F72-AAAA', '888');
      assert.equal(res.message, 'Nothing was changed: the bale history could not be read (Quota exceeded). Tap ✅ Approve again in a minute, from 🛂 Approvals.');
    } finally { w.movesRepo.getAllStrict = saved; }
    assert.equal(w.queueRows()[0][4], 'pending');
  });
});

/* ── done once, never twice ──────────────────────────────────────────── */

test('a second Approve of a finished switch writes nothing to stock and closes the request', async () => {
  const w = world();
  await raise(w);
  const queueRepo = w.queueRepo;
  const realStatus = queueRepo.updateStatus;
  let fail = true;
  queueRepo.updateStatus = async (...args) => { if (fail) { fail = false; throw new Error('socket hang up'); } return realStatus(...args); };
  try {
    await assert.rejects(() => w.inventoryService.executeApprovedAction('4F72-AAAA', '888'),
      (e) => { assert.equal(e.message, 'Applied. Only the request could not be marked approved (socket hang up). Tap ✅ Approve again from 🛂 Approvals: it closes the request and changes nothing twice.'); return true; });
    const after = w.invRows().map((r) => [...r]);
    const moveCount = w.moveRows().length;
    assert.equal(w.queueRows()[0][4], 'pending', 'the request is still open');
    // a rejection now would leave the switch written with no record: refused
    const rej = await w.inventoryService.rejectApproval('4F72-AAAA', '999');
    assert.deepEqual([rej.ok, rej.message], [false, 'this switch is already saved: an approval wrote it, and only the request stayed open. Tap ✅ Approve to close it.']);
    // the next Approve (another admin) closes it and writes nothing to stock
    const res = await w.inventoryService.executeApprovedAction('4F72-AAAA', '999');
    assert.equal(res.ok, true, res.message);
    assert.match(res.note, /were already switched by an earlier approval\. This tap closed the request and changed nothing again\./);
    assert.deepEqual(w.invRows(), after, 'the bales are not switched back');
    assert.equal(w.moveRows().length, moveCount, 'no second history row');
    assert.equal(w.auditRows().filter((r) => r[1] === 'switch_bales').length, 1);
    assert.equal(w.queueRows()[0][4], 'approved');
  } finally { queueRepo.updateStatus = realStatus; }
});

test('the status write lands but its answer is lost: the approval carries on, everybody is told, nobody is sent to tap again', async () => {
  const w = world();
  await raise(w);
  const queueRepo = w.queueRepo;
  const realStatus = queueRepo.updateStatus;
  queueRepo.updateStatus = async (...args) => { await realStatus(...args); throw new Error('socket hang up'); };
  const sent = [];
  src('services/adminNotice').bind({ async sendMessage(id, text) { sent.push([String(id), text]); } });
  try {
    const res = await w.inventoryService.executeApprovedAction('4F72-AAAA', '888');
    assert.equal(res.ok, true, res.message);
    assert.match(res.note, /^🔁 Bales 759 and 756 are switched\./);
  } finally {
    queueRepo.updateStatus = realStatus;
    src('services/adminNotice').bind(null);
  }
  assert.equal(w.queueRows()[0][4], 'approved');
  assert.deepEqual(sent.map((x) => x[0]), ['999'], 'the third admin is told');
  assert.deepEqual(w.auditRows().map((r) => r[1]), ['switch_bales', 'approval_approved']);
  assert.deepEqual(colA(w).slice(0, 5), ['756', '756', '756', '756', '756']);
});

test('the status write fails and the request cannot be read back: "tap Approve again", as before', async () => {
  const w = world();
  await raise(w);
  const queueRepo = w.queueRepo;
  const realStatus = queueRepo.updateStatus;
  const realGet = queueRepo.getByRequestId;
  queueRepo.updateStatus = async () => { throw new Error('socket hang up'); };
  queueRepo.getByRequestId = async () => { throw new Error('read failed'); };
  try {
    await assert.rejects(() => w.inventoryService.executeApprovedAction('4F72-AAAA', '888'),
      (e) => { assert.match(e.message, /^Applied\. Only the request could not be marked approved \(socket hang up\)\. Tap ✅ Approve again from 🛂 Approvals/); return true; });
  } finally { queueRepo.updateStatus = realStatus; queueRepo.getByRequestId = realGet; }
  assert.equal(w.queueRows()[0][4], 'pending');
});

test('each witness alone is enough: the mark, the history row of this request, or every row carrying the partner\'s number', async () => {
  const w = world();
  const aj = await raise(w);
  const res = await w.inventoryService.executeApprovedAction('4F72-AAAA', '888');
  assert.equal(res.ok, true, res.message);
  const fresh = await w.inventoryRepository.getAll(true);
  const moves = await w.movesRepo.getAllStrict();
  const done = JSON.parse(w.queueRows()[0][2]);
  const bs = w.baleSwitch;
  assert.deepEqual(bs.witnesses({ aj: done, fresh, moves, requestId: '4F72-AAAA' }), { mark: true, history: true, rows: true, any: true });
  assert.deepEqual(bs.witnesses({ aj, fresh: [], moves: [], requestId: '4F72-AAAA' }), { mark: false, history: false, rows: false, any: false });
  assert.equal(bs.witnesses({ aj: done, fresh: [], moves: [], requestId: '4F72-AAAA' }).any, true, 'the mark alone');
  assert.equal(bs.witnesses({ aj, fresh: [], moves, requestId: '4F72-AAAA' }).any, true, 'the history row alone');
  assert.equal(bs.witnesses({ aj, fresh, moves: [], requestId: '4F72-AAAA' }).any, true, 'the rows alone');
  assert.equal(bs.witnesses({ aj, fresh, moves, requestId: 'OTHER' }).history, false, 'another request\'s history row is no witness');
  // a renamed store does not hide the third witness
  assert.equal(bs.witnesses({ aj, fresh: fresh.map((r) => ({ ...r, warehouse: 'Kano store' })), moves: [], requestId: '4F72-AAAA' }).rows, true);
});

test('the mark lost by another writer of the request\'s cell: the next Approve still writes nothing, and a rejection is still refused', async () => {
  const w = world();
  await raise(w);
  const realStatus = w.queueRepo.updateStatus;
  w.queueRepo.updateStatus = async () => { throw new Error('boom'); };
  try { await assert.rejects(() => w.inventoryService.executeApprovedAction('4F72-AAAA', '888')); } finally { w.queueRepo.updateStatus = realStatus; }
  // another writer rewrites the cell without the mark
  const cell = JSON.parse(w.fake._store.get('ApprovalQueue')[1][2]);
  delete cell.apply;
  w.fake._store.get('ApprovalQueue')[1][2] = JSON.stringify(cell);
  const after = w.invRows().map((r) => [...r]);
  const rej = await w.inventoryService.rejectApproval('4F72-AAAA', '999');
  assert.equal(rej.ok, false);
  const sent = [];
  src('services/adminNotice').bind({ async sendMessage(id, text) { sent.push([String(id), text]); } });
  let res;
  try { res = await w.inventoryService.executeApprovedAction('4F72-AAAA', '999'); } finally { src('services/adminNotice').bind(null); }
  assert.equal(res.ok, true, res.message);
  assert.deepEqual(w.invRows(), after);
  assert.ok(JSON.parse(w.queueRows()[0][2]).apply.doneAt, 'the mark is put back');
  // The mark no longer says who wrote the switch: the admin who only closed it is not called its approver.
  assert.deepEqual(sent.map((x) => x[0]), ['888'], 'every admin but the asker and the one who closed it');
  assert.equal(sent[0][1].split('\n').slice(3).join('\n'), 'Asked by Krishna · closed by Office\nThe approval that wrote it is not named on the request.');
  assert.equal(w.queueRows()[0][7], 'Office', 'the Approver cell names the admin who closed it, and nobody it cannot prove');
});

test('a write whose answer is unclear: found on the request it goes on; refused by Google nothing was saved; else it is not known', async (t) => {
  const sheetsClient = src('repositories/sheetsClient');
  await t.test('the write landed and the answer was lost', async () => {
    const w = world();
    await raise(w);
    const real = sheetsClient.atomicWrite;
    sheetsClient.atomicWrite = async (ops) => { await real(ops); throw new Error('socket hang up'); };
    let res;
    try { res = await w.inventoryService.executeApprovedAction('4F72-AAAA', '888'); } finally { sheetsClient.atomicWrite = real; }
    assert.equal(res.ok, true, res.message);
    assert.deepEqual(colA(w).slice(0, 5), ['756', '756', '756', '756', '756']);
    assert.equal(w.queueRows()[0][4], 'approved');
  });
  await t.test('Google refused the write', async () => {
    const w = world();
    await raise(w);
    const real = sheetsClient.atomicWrite;
    sheetsClient.atomicWrite = async () => { const e = new Error('Invalid requests[0]'); e.code = 400; throw e; };
    let res;
    try { res = await w.inventoryService.executeApprovedAction('4F72-AAAA', '888'); } finally { sheetsClient.atomicWrite = real; }
    assert.deepEqual([res.ok, res.message], [false, 'Nothing was saved (Invalid requests[0]). Tap ✅ Approve again in a minute, from 🛂 Approvals.']);
    assert.deepEqual(colA(w).slice(0, 5), ['759', '759', '759', '759', '759']);
    // the next Approve finds the bales untouched and writes then
    const again = await w.inventoryService.executeApprovedAction('4F72-AAAA', '888');
    assert.equal(again.ok, true, again.message);
    assert.deepEqual(colA(w).slice(0, 5), ['756', '756', '756', '756', '756']);
  });
  await t.test('it cannot be told', async () => {
    const w = world();
    await raise(w);
    const real = sheetsClient.atomicWrite;
    sheetsClient.atomicWrite = async () => { const e = new Error('The service is currently unavailable'); e.code = 503; throw e; };
    let res;
    try { res = await w.inventoryService.executeApprovedAction('4F72-AAAA', '888'); } finally { sheetsClient.atomicWrite = real; }
    assert.deepEqual([res.ok, res.message], [false, 'It is not known whether bales 759 and 756 were switched (The service is currently unavailable). Do not reject. Tap ✅ Approve again in a minute.']);
    assert.equal(w.queueRows()[0][4], 'pending');
  });
});

test('a rejection of a switch that was never written goes through; an unreadable history refuses the rejection', async () => {
  const w = world();
  await raise(w);
  const saved = w.movesRepo.getAllStrict;
  w.movesRepo.getAllStrict = async () => { throw new Error('Quota exceeded'); };
  try {
    const no = await w.baleSwitch.rejectable({ requestId: '4F72-AAAA', aj: JSON.parse(w.queueRows()[0][2]) });
    assert.equal(no.ok, false);
    assert.match(no.message, /could not be read to see whether this switch was saved \(Quota exceeded\)\. Try again in a minute\.$/);
  } finally { w.movesRepo.getAllStrict = saved; }
  assert.deepEqual(await w.baleSwitch.rejectable({ requestId: '4F72-AAAA', aj: JSON.parse(w.queueRows()[0][2]) }), { ok: true });
});

test('the apply does not hang on its own locks', async () => {
  const w = world();
  await raise(w);
  const res = await Promise.race([
    w.inventoryService.executeApprovedAction('4F72-AAAA', '888'),
    new Promise((_, reject) => { setTimeout(() => reject(new Error('the apply waited for itself (a nested lock)')), 5000).unref(); }),
  ]);
  assert.equal(res.ok, true, res.message);
});

/* ── the history, and a switch back ──────────────────────────────────── */

test('two designs: the label\'s earlier rows follow it to the design it reads now, and a switch back returns every row to its label', async () => {
  const w = world({
    inventory: [...bale('759', [30, 30], { design: '9059', shade: '7' }), ...bale('756', [40, 40, 40], { design: '9060', shade: '2' })],
    moves: [
      move('759', 'receive', { design: '9059', at: '2026-12-02T09:00:00.000Z', current: true, thans: 2 }),
      move('756', 'receive', { design: '9060', shade: '2', at: '2026-12-02T09:00:00.000Z', current: true, thans: 3 }),
    ],
  });
  await raise(w, 'AAAA-1');
  let res = await w.inventoryService.executeApprovedAction('AAAA-1', '888');
  assert.equal(res.ok, true, res.message);
  let moves = await w.movesRepo.getAllStrict();
  const added = moves.slice(2).map((m) => [m.baleNo, m.design, m.kind, m.ref, m.current]);
  assert.deepEqual(added, [
    ['759', '9060', 'renumber', 'was 759 | 9059', false],
    ['756', '9059', 'renumber', 'was 756 | 9060', false],
    ['759', '9060', 'switch', 'with 756 | was 2t', true],
    ['756', '9059', 'switch', 'with 759 | was 3t', true],
  ]);
  assert.deepEqual(moves.slice(0, 2).map((m) => m.current), [false, false]);
  const resolver = src('services/baleRenumber').resolver;
  let cur = resolver(moves);
  // the label 759's old row is filed under what 759 reads now
  assert.deepEqual(cur(moves[0]), { design: '9060', baleNo: '759', container: 'Dec26' });
  assert.deepEqual(cur(moves[1]), { design: '9059', baleNo: '756', container: 'Dec26' });
  // exactly one current row per bale
  assert.equal(moves.filter((m) => m.current).length, 2);

  // the same switch again puts the bales back (two admins), and every row is back with its label
  await raise(w, 'BBBB-2', '888');
  res = await w.inventoryService.executeApprovedAction('BBBB-2', '777');
  assert.equal(res.ok, true, res.message);
  const all = await w.inventoryRepository.getAll(true);
  assert.deepEqual(all.filter((r) => r.packageNo === '759').map((r) => [r.design, r.yards]), [['9059', 30], ['9059', 30]]);
  moves = await w.movesRepo.getAllStrict();
  cur = resolver(moves);
  assert.deepEqual(cur(moves[0]), { design: '9059', baleNo: '759', container: 'Dec26' });
  assert.deepEqual(cur(moves[1]), { design: '9060', baleNo: '756', container: 'Dec26' });
  for (const m of moves) {
    const id = cur(m);
    assert.equal(id.design, id.baleNo === '759' ? '9059' : '9060', `row ${m.rowIndex} (${m.kind} ${m.ref}) is filed under its label's design`);
  }
  assert.deepEqual(moves.filter((m) => m.current).map((m) => [m.baleNo, m.kind, m.user]), [['759', 'switch', 'approval:BBBB-2'], ['756', 'switch', 'approval:BBBB-2']]);
});

test('legacy stock, a recorded limit: with an old sold bale of the same design and number and an empty container cell, the switch is allowed and the switch back is refused', async () => {
  // 759 is 9059 and 756 is 9060, both with an empty container cell. An old March bale 759 of 9059 is sold out.
  const pair = [...bale('759', [30, 30], { design: '9059', shade: '7', batch: '' }), ...bale('756', [40, 40, 40], { design: '9060', shade: '2', batch: '' })];
  const old = bale('759', [25, 25], { design: '9059', wh: 'Lagos', batch: 'Mar26', status: 'sold', soldTo: 'ABBA', soldDate: '2026-04-03' }).map((r, i) => { r[17] = `BAL-OLD-759-${i}`; return r; });
  const w = world({ inventory: [...pair, ...old] });
  await raise(w, 'LEG-1');
  const res = await w.inventoryService.executeApprovedAction('LEG-1', '888');
  assert.equal(res.ok, true, res.message);
  // Afterwards label 759 reads 9060 and no longer reads as one bale with the March bale.
  const all = await w.inventoryRepository.getAll(true);
  assert.deepEqual([...new Set(all.filter((r) => r.packageNo === '759' && r.warehouse === 'Kano office').map((r) => r.design))], ['9060']);
  // The same switch again would put back two bales 759 of 9059 that read as one: rule 1 refuses, nothing is written.
  const before = w.invRows().map((r) => [...r]);
  assert.equal(await refusal(w), 'A switch is not possible: another bale 759 of design 9059 is already on the sheet (Lagos, sold). After a switch the two would read as one bale.');
  assert.deepEqual(w.invRows(), before);
});

test('the number a bale takes is not already another bale of its design: refused at the door and at approval', async (t) => {
  const two = () => [...bale('759', [30, 30], { design: '9060', shade: '2' }), ...bale('756', [40, 40, 40], { design: '9059', shade: '7' })];
  const old756 = (o = {}) => bale('756', [35, 35], { design: '9060', shade: '2', wh: 'Lagos', status: 'sold', soldTo: 'Ahmad', soldDate: '2026-11-20', uid: undefined, ...o })
    .map((r, i) => { r[17] = `BAL-OLD-756-${i}`; return r; });

  await t.test('an old, sold-out bale 756 of the design 759 holds: the two would read as one bale', async () => {
    const w = world({
      inventory: [...two(), ...old756()],
      moves: [move('756', 'sale', { design: '9060', shade: '2', current: true, thans: 2, from: 'available @ Lagos', to: 'sold' })],
    });
    const j = await judged(w);
    assert.deepEqual(j, { ok: false, code: 'taken', line: 'A switch is not possible: another bale 756 of design 9060 is already on the sheet (Lagos, sold). After a switch the two would read as one bale.' });
  });

  await t.test('the same old bale from another container, or of a third design, stops nothing', async () => {
    for (const o of [{ batch: 'Jul26' }, { design: '9061' }]) {
      const w = world({ inventory: [...two(), ...old756(o)] });
      assert.equal((await judged(w)).ok, true, JSON.stringify(o));
    }
  });

  await t.test('the history alone under that identity: a receipt stops nothing, a sale does (no bale on the sheet explains it)', async () => {
    let w = world({ inventory: two(), moves: [move('756', 'receive', { design: '9060', shade: '2', thans: 2 })] });
    assert.equal((await judged(w)).ok, true);
    w = world({ inventory: two(), moves: [move('756', 'sale', { design: '9060', shade: '2', thans: 2 })] });
    const j = await judged(w);
    assert.deepEqual([j.ok, j.code, j.line], [false, 'sold', 'A switch is not possible: a than of 756 was sold (on record under design 9060). It needs two bales nothing was ever sold from.']);
  });

  await t.test('at approval: the old bale appeared after Send; nothing is changed, and its Current flag stays', async () => {
    const w = world({ inventory: two() });
    await raise(w);
    w.fake._store.get('Inventory').push(...old756());
    w.fake._store.get('BaleMovements').push(move('756', 'sale', { design: '9060', shade: '2', current: true, thans: 2, from: 'available @ Lagos', to: 'sold' }));
    w.inventoryRepository.invalidateCache();
    const before = w.invRows().map((r) => [...r]);
    const res = await w.inventoryService.executeApprovedAction('4F72-AAAA', '888');
    assert.deepEqual([res.ok, res.message], [false, 'Nothing was changed: another bale 756 of design 9060 is already on the sheet (Lagos, sold). After a switch the two would read as one bale. Reject this request.']);
    assert.deepEqual(w.invRows(), before);
    assert.deepEqual(w.moveRows().map((r) => r[12]), ['YES'], 'the old bale keeps its Current flag');
    assert.equal(w.queueRows()[0][4], 'pending');
  });
});

test('one design: no renumber row is written, and a switch row never moves a label\'s earlier rows', async () => {
  const w = world({ moves: [move('759', 'dispatch', { at: '2026-12-02T09:00:00.000Z' }), move('759', 'receive', { at: '2026-12-03T09:00:00.000Z', current: true })] });
  await raise(w);
  const res = await w.inventoryService.executeApprovedAction('4F72-AAAA', '888');
  assert.equal(res.ok, true, res.message);
  const moves = await w.movesRepo.getAllStrict();
  assert.deepEqual(moves.map((m) => m.kind), ['dispatch', 'receive', 'switch', 'switch']);
  const cur = src('services/baleRenumber').resolver(moves);
  assert.deepEqual(moves.map((m) => cur(m).baleNo), ['759', '759', '759', '756']);
});

test('a bale corrected earlier (EDB-2) may be switched: its rows under the old number are its own', async () => {
  // 759 was 700 until a correction; nothing was sold under either number
  const w = world({ moves: [
    move('700', 'receive', { at: '2026-12-01T09:00:00.000Z' }),
    move('759', 'renumber', { at: '2026-12-05T09:00:00.000Z', ref: 'was 700', current: true }),
  ] });
  assert.equal((await judged(w)).ok, true);
  // …but a sale under the old number is this bale's sale
  const w2 = world({ moves: [
    move('700', 'sale', { at: '2026-12-01T09:00:00.000Z', thans: 1 }),
    move('759', 'renumber', { at: '2026-12-05T09:00:00.000Z', ref: 'was 700', current: true }),
  ] });
  assert.match(await refusal(w2), /a than of 759 was sold/);
});

/* ── the freeze ──────────────────────────────────────────────────────── */

test('everything else waits for the switch: a request that names either bale changes nothing while it waits', async () => {
  const w = world({ inventory: [...B759, ...B756, ...bale('760', [30], { shade: '9' })] });
  await raise(w);
  const q = w.fake._store.get('ApprovalQueue');
  q.push(['9BF6-1', '4242', JSON.stringify({ action: 'sell_package', packageNo: '756', warehouse: 'Kano office', customer: 'ABBA' }), '', 'pending', '', '', '']);
  q.push(['AB12-2', '4242', JSON.stringify({ action: 'sell_package', packageNo: '760', warehouse: 'Kano office', customer: 'ABBA' }), '', 'pending', '', '', '']);
  q.push(['CD34-3', '4242', JSON.stringify({ action: 'sell_package', packageNo: '756', warehouse: 'Lagos', customer: 'ABBA' }), '', 'pending', '', '', '']);
  const pending = await w.queueRepo.getAllPending();
  const of = (id) => w.baleSwitch.freezeProblem({ pending, requestId: id, aj: pending.find((p) => p.requestId === id).actionJSON });
  assert.equal(of('9BF6-1').message, 'Nothing was changed: bale 756 is in a bale switch that is still waiting (R-4F72). Decide the switch first, then approve this again.');
  assert.equal(of('AB12-2'), null, 'another bale is free');
  assert.equal(of('CD34-3'), null, 'the same number in another store is another bale');
  assert.equal(of('4F72-AAAA'), null, 'a switch does not hold itself');
  // through the executor: refused before anything is written
  const before = w.invRows().map((r) => [...r]);
  const res = await w.inventoryService.executeApprovedAction('9BF6-1', '888', { customer: 'ABBA' });
  assert.deepEqual([res.ok, res.message], [false, of('9BF6-1').message]);
  assert.deepEqual(w.invRows(), before);
  assert.equal(w.queueRows().find((r) => r[0] === '9BF6-1')[4], 'pending');
});

test('frozenProblem: a stock change that is not an approval asks the waiting requests itself', async () => {
  const w = world();
  await raise(w);
  assert.equal(await w.baleSwitch.frozenProblem(['900', '901'], 'Kano office'), null);
  assert.deepEqual(await w.baleSwitch.frozenProblem(['900', '0756'], 'Kano office'), {
    requestId: '4F72-AAAA',
    message: 'Nothing was moved: bale 756 is in a bale switch that is still waiting (R-4F72). It is free once an admin has approved or rejected the switch.',
  });
  assert.equal(await w.baleSwitch.frozenProblem(['756'], 'Lagos'), null, 'another store');
  assert.equal(await w.baleSwitch.frozenProblem([], 'Kano office'), null);
  const saved = w.queueRepo.getAllPending;
  w.queueRepo.getAllPending = async () => { throw new Error('down'); };
  try {
    assert.deepEqual(await w.baleSwitch.frozenProblem(['900'], 'Kano office', { verb: 'received' }),
      { message: 'Nothing was received: the open requests could not be checked just now. Try again in a minute.' });
  } finally { w.queueRepo.getAllPending = saved; }
});

test('frozenNumbers: the numbers a waiting switch holds in one store, for a screen that picks bales', async () => {
  const w = world();
  assert.deepEqual(await w.baleSwitch.frozenNumbers('Kano office'), {});
  await raise(w);
  const held = await w.baleSwitch.frozenNumbers('Kano office');
  assert.equal(w.baleSwitch.heldRef(held, '759'), 'R-4F72');
  assert.equal(w.baleSwitch.heldRef(held, '0756'), 'R-4F72', '0756 and 756 are one number');
  assert.equal(w.baleSwitch.heldRef(held, '760'), '');
  assert.equal(w.baleSwitch.heldRef(null, '759'), '');
  assert.deepEqual(await w.baleSwitch.frozenNumbers('Lagos'), {}, 'another store');
  const saved = w.queueRepo.getAllPending;
  w.queueRepo.getAllPending = async () => { throw new Error('quota'); };
  try { assert.deepEqual(await w.baleSwitch.frozenNumbers('Kano office'), {}, 'a failed read marks nothing: the dispatch itself asks again and refuses'); } finally { w.queueRepo.getAllPending = saved; }
});

test('the forced order "the switch reads, a sale lands, the switch writes" cannot happen: whoever looks second sees the other', async () => {
  // The sale's request is waiting when the switch is approved: the switch refuses (rule 5).
  const w = world();
  await raise(w);
  w.fake._store.get('ApprovalQueue').push(['9BF6-1', '4242', JSON.stringify({ action: 'sell_package', packageNo: '759', warehouse: 'Kano office', customer: 'ABBA' }), '', 'pending', '', '', '']);
  const sw = await w.inventoryService.executeApprovedAction('4F72-AAAA', '888');
  assert.equal(sw.ok, false);
  assert.match(sw.message, /request R-9BF6 \(.*\) is waiting and names bale 759/);
  // …and the sale refuses too while the switch waits: an admin rejects one of the two.
  const sale = await w.inventoryService.executeApprovedAction('9BF6-1', '888', { customer: 'ABBA' });
  assert.match(sale.message, /bale 759 is in a bale switch that is still waiting \(R-4F72\)/);
  assert.deepEqual(colA(w).slice(0, 5), ['759', '759', '759', '759', '759']);
});

test('the read-back tells every admin when a row is not as it was written', async () => {
  const w = world();
  await raise(w);
  const sheetsClient = src('repositories/sheetsClient');
  const real = sheetsClient.atomicWrite;
  // the write lands, then a hand edit changes one of the rows before the read-back
  sheetsClient.atomicWrite = async (ops) => { await real(ops); w.fake._store.get('Inventory')[2][0] = '999'; };
  const sent = [];
  src('services/adminNotice').bind({ async sendMessage(id, text) { sent.push([String(id), text]); } });
  let res;
  try { res = await w.inventoryService.executeApprovedAction('4F72-AAAA', '888'); } finally { sheetsClient.atomicWrite = real; src('services/adminNotice').bind(null); }
  assert.equal(res.ok, true, res.message);
  const alarm = sent.filter((s) => /^⚠️ Check the switch/.test(s[1]));
  assert.deepEqual(alarm.map((s) => s[0]).sort(), ['777', '888', '999']);
  assert.match(alarm[0][1], /^⚠️ Check the switch of bales 759 and 756 · R-4F72\nThe sheet does not read as it was written:\nrow 3: expected 756, the sheet shows 999\nNothing was undone by the bot\.$/);
});


/* ── pins added after the fault-planting check (15-Dec-2026) ─────────────
 * 246 single faults were planted in the build, one at a time. These tests
 * pin the checks no test had isolated: each fails when its one check is
 * removed. */

const allowed = async (w, self) => { const j = await judged(w, '756', self); assert.equal(j.ok, true, JSON.stringify(j.line)); };
const refused = async (w, re, self) => { const j = await judged(w, '756', self); assert.equal(j.ok, false, 'expected a refusal'); assert.match(j.line, re); };

test('pins · the rule, one check at a time', async (t) => {
  await t.test('another LIVE bale under the OPENED number stops it, on the shelf or on the road', async () => {
    for (const status of ['available', 'in_transit']) {
      await refused(world({ inventory: [...B759, ...B756, ...bale('759', [25], { design: '9100', wh: 'Lagos', batch: 'Jul26', status })] }),
        /^A switch is not possible: two bales on the shelf carry the number 759 \(Kano office, Lagos\)\. It needs one bale on each number\.$/);
    }
  });
  await t.test('the OPENED bale with thans in two stores', async () => {
    const a = [inv('759', 1, 30), inv('759', 2, 30), inv('759', 3, 30), inv('759', 4, 30, { wh: 'Lagos' }), inv('759', 5, 30, { wh: 'Lagos' })];
    await refused(world({ inventory: [...a, ...B756] }), /^A switch is not possible: bale 759 has thans in two stores \(Kano office, Lagos\)\. It needs both bales in one store\.$/);
  });
  await t.test('a sold bale of the same design and container in another store whose thans clash: the two cannot be told apart', async () => {
    await refused(world({ inventory: [...B759, ...B756, ...bale('759', [30, 30, 30, 30, 30], { wh: 'Lagos', status: 'sold', soldTo: 'X', soldDate: '2026-12-02' }).map((r, i) => { r[17] = `BAL-L-759-${i}`; return r; })] }),
      /^A switch is not possible: the sheet holds more than one bale 759 of the same design and container \(Kano office, Lagos\)\. It needs one bale on each number\.$/);
  });
  await t.test('an old sold bale of the same number, in the same store and EARLIER in the sheet, stops nothing', async () => {
    const w = world({ inventory: [...bale('759', [25, 25], { design: '7000', batch: 'Jul26', status: 'sold', soldTo: 'X', soldDate: '2026-08-01' }).map((r, i) => { r[17] = `BAL-O-759-${i}`; return r; }), ...B759, ...B756] });
    const row = (await w.inventoryRepository.getAll(true)).find((r) => r.packageNo === '759' && r.status === 'available');
    await allowed(w, { packageNo: '759', warehouse: row.warehouse, baleKey: src('services/baleIdentity').baleKey(row) });
  });
  await t.test('two bales that differ only in design, or only in price, may be switched', async () => {
    await allowed(world({ inventory: [...bale('759', [30, 30], { design: '9059' }), ...bale('756', [30, 30], { design: '9060' })] }));
    await allowed(world({ inventory: [...bale('759', [30, 30]), ...bale('756', [30, 30], { price: 1500 })] }));
  });
  await t.test('a buyer alone, or a sale date alone, on a row that reads available counts as sold', async () => {
    await refused(world({ inventory: [...B759.slice(0, 4), inv('759', 5, 30, { soldTo: 'ABBA' }), ...B756] }), /a than of 759 was sold/);
    await refused(world({ inventory: [...B759.slice(0, 4), inv('759', 5, 30, { soldDate: '2026-12-10' }), ...B756] }), /a than of 759 was sold/);
  });
  await t.test('a than in any other state is not on the shelf', async () => {
    await refused(world({ inventory: [...B759.slice(0, 4), inv('759', 5, 30, { status: 'reserved' }), ...B756] }), /^A switch is not possible: a than of 759 is not on the shelf \(reserved\)\.$/);
  });
  await t.test('a return logged with no container counts; a waiting request that states no store names the bale', async () => {
    await refused(world({ moves: [move('759', 'return', { batch: '', thans: 1 })] }), /a than of 759 was sold/);
    const w = world();
    const j = await judged(w, '756', null, [{ requestId: '4F72-PRICE', actionJSON: { action: 'update_price', filters: { packageNo: '756' } } }]);
    assert.deepEqual([j.ok, j.code], [false, 'open_request']);
  });
  await t.test('one bale names its receipt and the other names none: one received date lets it pass, two do not', async () => {
    await allowed(world({ inventory: [...B759, ...bale('756', [30, 30], { shade: '4', grn: '' })] }));
    await refused(world({ inventory: [...B759, ...bale('756', [30, 30], { shade: '4', grn: '', date: '2026-11-28' })] }), /came in on two receipts/);
  });
  await t.test('the opened bale is gone from the sheet: said, not thrown', async () => {
    const w = world();
    const self = SELF(w);
    w.fake._store.get('Inventory').splice(1, 5);
    w.inventoryRepository.invalidateCache();
    const j = await w.baleSwitch.judge({ all: await w.inventoryRepository.getAll(true), pending: [], typed: '756', self });
    assert.deepEqual([j.ok, j.line], [false, 'A switch is not possible: bale 759 is not on the sheet as this card shows it. Open ✏️ Edit Bale again.']);
  });
});

test('pins · the approval, one check at a time', async (t) => {
  await t.test('a stored cell that is not the bale\'s own number stops the write (a row shifted between the two reads)', async () => {
    const w = world();
    await raise(w);
    const orig = w.inventoryRepository.storedBaleNumbers;
    w.inventoryRepository.storedBaleNumbers = async () => { const m = await orig(); for (const i of [2, 3, 4, 5, 6]) m.set(i, 760); return m; };
    try {
      const res = await w.inventoryService.executeApprovedAction('4F72-AAAA', '888');
      assert.deepEqual([res.ok, res.message], [false, 'Nothing was changed: bale 759 is not as the sheet showed it a moment ago.']);
    } finally { w.inventoryRepository.storedBaleNumbers = orig; }
    assert.ok(!colA(w).includes('760'));
    assert.deepEqual(colA(w).slice(0, 5), ['759', '759', '759', '759', '759']);
  });
  for (const [name, col, val] of [['shade', 4, '9'], ['than number', 5, '9'], ['id', 17, 'BAL-X'], ['receipt', 19, 'GRN-9']]) {
    await t.test(`a ${name} edited by hand between Send and approval changes nothing`, async () => {
      const w = world();
      await raise(w);
      w.fake._store.get('Inventory')[8][col] = val; // sheet row 9: than 3 of bale 756
      w.inventoryRepository.invalidateCache();
      const res = await w.inventoryService.executeApprovedAction('4F72-AAAA', '888');
      assert.equal(res.ok, false, res.note);
      assert.match(res.message, /^Nothing was changed: bale 756 is not as it was when this was sent \(/, name);
      assert.deepEqual(colA(w).slice(0, 5), ['759', '759', '759', '759', '759']);
    });
  }
  await t.test('a request that names two bales but stores no rows is not "already saved": it can be rejected', async () => {
    const w = world();
    const r = await w.baleSwitch.rejectable({ requestId: 'Q', aj: { action: 'switch_bales', a: { packageNo: '759', rows: [] }, b: { packageNo: '756', rows: [] } } });
    assert.equal(r.ok, true);
  });
  await t.test('only ONE bale carrying the partner\'s number is not proof that the switch ran', async () => {
    const w = world();
    const aj = await raise(w);
    for (const r of w.fake._store.get('Inventory').slice(1, 6)) r[0] = '756';
    w.inventoryRepository.invalidateCache();
    const fresh = await w.inventoryRepository.getAll(true);
    assert.equal(w.baleSwitch.witnesses({ aj, fresh, moves: [], requestId: '4F72-AAAA' }).rows, false);
  });
  await t.test('the audit line says which number each bale\'s rows now carry, and who approved', async () => {
    const w = world();
    await raise(w);
    const res = await w.inventoryService.executeApprovedAction('4F72-AAAA', '888');
    assert.equal(res.ok, true, res.message);
    const row = w.auditRows().find((r) => r[1] === 'switch_bales');
    const p = JSON.parse(row[2]);
    assert.deepEqual([p.a.number, p.a.nowNumbered, p.b.number, p.b.nowNumbered], ['759', '756', '756', '759']);
    assert.deepEqual([p.requestedBy, p.approvedBy], ['777', '888']);
    assert.equal(row[3], '888', 'the User column of the audit row');
  });
  await t.test('right after the switch a cached read shows the new numbers, also when the read-back could not read', async () => {
    const w = world();
    await raise(w);
    await w.inventoryRepository.getAll();
    const realAll = w.inventoryRepository.getAll;
    let calls = 0;
    // reads inside the approval: 1 = the fresh read of step 2, 2 = the read-back of step 9 (made to fail)
    w.inventoryRepository.getAll = async (...a) => { calls += 1; if (calls === 2) throw new Error('read failed'); return realAll.apply(w.inventoryRepository, a); };
    let res;
    try { res = await w.inventoryService.executeApprovedAction('4F72-AAAA', '888'); } finally { w.inventoryRepository.getAll = realAll; }
    assert.equal(res.ok, true, res.message);
    const rows = await w.inventoryRepository.getAll();
    assert.equal(rows.filter((r) => r.packageNo === '759').length, 6, 'the cache was cleared by the write itself');
  });
  await t.test('the write waits for the container upload lock (a receipt cannot add a row while a switch writes by row number)', async () => {
    const w = world();
    await raise(w);
    const mutex = src('utils/asyncMutex');
    let release;
    const held = mutex.runExclusive('bulk_receive_goods', () => new Promise((r) => { release = r; }));
    const approving = w.inventoryService.executeApprovedAction('4F72-AAAA', '888');
    await new Promise((r) => setTimeout(r, 30));
    assert.deepEqual(colA(w).slice(0, 5), ['759', '759', '759', '759', '759'], 'nothing is written while the lock is held');
    release();
    await held;
    const res = await approving;
    assert.equal(res.ok, true, res.message);
    assert.deepEqual(colA(w).slice(0, 5), ['756', '756', '756', '756', '756']);
  });
  await t.test('a request raised while the switch was being written is named to the admins; a waiting receipt is not', async () => {
    for (const [action, expectWarn] of [['sale_bundle', true], ['receive_goods', false]]) {
      const w = world();
      await raise(w);
      const sheets = src('repositories/sheetsClient');
      const realWrite = sheets.atomicWrite;
      sheets.atomicWrite = async (...a) => {
        const out = await realWrite.apply(sheets, a);
        // lands between the one write and the read-back
        w.fake._store.get('ApprovalQueue').push(['9B31-BBBB', '4242', JSON.stringify(action === 'sale_bundle'
          ? { action, warehouse: 'Kano office', items: [{ packageNo: '756', thanNo: 1 }] }
          : { action, warehouse: 'Kano office', bales: [{ packageNo: '756' }] }), 'x', 'pending', new Date().toISOString(), '', '']);
        return out;
      };
      const sent = [];
      src('services/adminNotice').bind({ async sendMessage(id, text) { sent.push([String(id), text]); } });
      try {
        const res = await w.inventoryService.executeApprovedAction('4F72-AAAA', '888');
        assert.equal(res.ok, true, res.message);
      } finally { sheets.atomicWrite = realWrite; src('services/adminNotice').bind(null); }
      const warned = sent.filter((x) => /^⚠️ Check the switch of bales 759 and 756 · R-4F72/.test(x[1]));
      assert.equal(warned.length > 0, expectWarn, action);
      if (expectWarn) assert.match(warned[0][1], /Raised while it was being written: R-9B31\. Check what it names before you approve it\.\nNothing was undone by the bot\.$/);
    }
  });
  await t.test('a request id that sits on TWO rows is never read back as closed (an older row may read approved)', async () => {
    const w = world();
    const aj = await raise(w);
    // an older duplicate of the same id, already approved, ABOVE the waiting one
    w.fake._store.get('ApprovalQueue').splice(1, 0, ['4F72-AAAA', '777', JSON.stringify(aj), 'x', 'approved', '2026-12-01T10:00:00.000Z', '2026-12-01T11:00:00.000Z', 'Musa']);
    const realStatus = w.queueRepo.updateStatus;
    w.queueRepo.updateStatus = async () => { throw new Error('socket hang up'); };
    try {
      await assert.rejects(() => w.inventoryService.executeApprovedAction('4F72-AAAA', '888'),
        (e) => { assert.match(e.message, /^Applied\. Only the request could not be marked approved \(socket hang up\)\. Tap ✅ Approve again/); return true; });
    } finally { w.queueRepo.updateStatus = realStatus; }
    assert.equal(w.auditRows().filter((r) => r[1] === 'approval_approved').length, 0, 'not carried on as approved');
  });
});

test('pins · the request\'s size, the duplicate rule, and a receipt beside a waiting switch', async (t) => {
  await t.test('tooLarge: a request that would not fit the approvals cell', () => {
    const { baleSwitch } = world();
    const pad = (n) => ({ a: { packageNo: '759', rows: [] }, b: { packageNo: '756', rows: [] }, note: 'x'.repeat(n) });
    assert.equal(baleSwitch.tooLarge(pad(39000)), false);
    assert.equal(baleSwitch.tooLarge(pad(41000)), true);
    assert.equal(baleSwitch.tooLarge(null), false);
  });
  await t.test('the duplicate rule: one key per pair and store, either order, 0759 = 759; another store is another pair; whoever asks', () => {
    world();
    const entry = src('services/approvalRegistry').entryFor('switch_bales');
    const k = entry.twin.key;
    const a = k({ action: 'switch_bales', a: { packageNo: '759' }, b: { packageNo: '756' }, warehouse: 'Kano office' });
    assert.ok(a);
    assert.equal(k({ action: 'switch_bales', a: { packageNo: '756' }, b: { packageNo: '0759' }, warehouse: ' kano  office' }), a);
    assert.notEqual(k({ action: 'switch_bales', a: { packageNo: '759' }, b: { packageNo: '756' }, warehouse: 'Lagos' }), a);
    assert.notEqual(k({ action: 'switch_bales', a: { packageNo: '759' }, b: { packageNo: '760' }, warehouse: 'Kano office' }), a);
    assert.equal(entry.twin.anyRequester, true);
    assert.equal(entry.twin.policy, 'refuse');
  });
  await t.test('a single Receive Goods whose every bale number is live already is refused and stays waiting', async () => {
    const w = world();
    w.fake._store.get('ApprovalQueue').push(['RG-1', '777', JSON.stringify({ action: 'receive_goods', warehouse: 'Kano office', design: '9059', shade: '7', bales: [{ packageNo: '759', yards: 30 }] }), 'x', 'pending', '2026-12-15T10:00:00.000Z', '', '']);
    const before = w.invRows().length;
    const res = await w.inventoryService.executeApprovedAction('RG-1', '888');
    assert.equal(res.ok, false);
    assert.equal(w.queueRows()[0][4], 'pending');
    assert.equal(w.invRows().length, before, 'nothing added');
  });
  await t.test('while a switch waits, a receipt is not held by it: it adds rows and names no bale on the shelf', async () => {
    const w = world();
    await raise(w);
    const receipt = { action: 'receive_goods', warehouse: 'Kano office', design: '9059', shade: '7', bales: [{ packageNo: '900', yards: 30 }, { packageNo: '759', yards: 30 }] };
    assert.equal(w.baleSwitch.freezeProblem({ pending: await w.queueRepo.getAllPending(), requestId: 'RG-2', aj: receipt }), null);
    const sale = { action: 'sale_bundle', warehouse: 'Kano office', items: [{ packageNo: '759', thanNo: 1 }] };
    assert.match(w.baleSwitch.freezeProblem({ pending: await w.queueRepo.getAllPending(), requestId: 'S-1', aj: sale }).message, /bale 759 is in a bale switch that is still waiting \(R-4F72\)/);
  });
});
