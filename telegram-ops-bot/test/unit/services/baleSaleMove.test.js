'use strict';

/**
 * EDB-4 — services/baleSaleMove: a sale entered on the wrong bale. The rule,
 * the cards (the owner's signed-off layout, word for word), the one write,
 * the witnesses, the undo. Offline, on the repository's own stand-ins. The
 * door (✏️ Edit Bale) and the executor branch have their own tests.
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
  pkg, o.indent === undefined ? 'ST/1400' : o.indent, o.cs || '', o.design || '9043-B', o.shade === undefined ? '9' : o.shade,
  o.than === undefined ? String(than) : o.than, String(yards),
  o.status || 'available', o.wh || 'Kano office', '1450', o.date || '2026-02-01',
  o.soldTo || '', o.soldDate || '', '', '', '2026-02-01T08:00:00.000Z', 'fabric', o.uid || `BAL-20260201-${pkg}-${than}`,
  '2026-02-01', o.grn === undefined ? 'GRN-7' : o.grn, '', o.batch === undefined ? 'Feb26' : o.batch, '',
];
const sold = (pkg, than, buyer, day, o = {}) => inv(pkg, than, o.yards || 30, { ...o, status: 'sold', soldTo: buyer, soldDate: day });
const move = (baleNo, kind, o = {}) => [
  o.at || '2026-02-02T09:00:00.000Z', o.on || '2026-02-02', baleNo, o.design || '9043-B', o.shade || '9', o.batch === undefined ? 'Feb26' : o.batch,
  o.thans || 1, o.from || 'available @ Kano office', o.to || 'available @ Kano office', kind, o.ref || '', o.user || 'system', o.current ? 'YES' : '',
];

/** The owner's pair (spec section 13): 6147 thans 1 to 4 sold, than 5 on the shelf; 6148 whole. */
const W_ROWS = () => [
  sold('6147', 1, 'Buyer One', '2026-02-27'),
  sold('6147', 2, 'Buyer Two', '2026-08-06'),
  sold('6147', 3, 'Buyer Two', '2026-07-13'),
  sold('6147', 4, 'Buyer Two', '2026-08-18'),
  inv('6147', 5, 30),
];
const R_ROWS = () => [1, 2, 3, 4, 5].map((k) => inv('6148', k, 30));
const HISTORY = () => [
  move('6147', 'receive', { thans: 5 }),
  move('6148', 'receive', { thans: 5, current: true }),
  move('6147', 'sale', { at: '2026-02-27T10:00:00.000Z', to: 'sold @ Kano office' }),
  move('6147', 'sale', { at: '2026-07-13T10:00:00.000Z', to: 'sold @ Kano office' }),
  move('6147', 'sale', { at: '2026-08-06T10:00:00.000Z', to: 'sold @ Kano office' }),
  move('6147', 'sale', { at: '2026-08-18T10:00:00.000Z', to: 'sold @ Kano office', current: true }),
];

let restore = null;
function world({ inventory, moves, queue = [] } = {}) {
  if (restore) restore();
  const fake = createFakeSheets({
    Inventory: [INV_HEADER, ...(inventory || [...W_ROWS(), ...R_ROWS()])],
    BaleMovements: [MOVE_HEADER, ...(moves || HISTORY())],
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
    sm: src('services/baleSaleMove'),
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

const SELF = (w, number = '6147') => {
  const row = w.fake._store.get('Inventory').slice(1).map((r, i) => w.inventoryRepository.parseRow(r, i + 2)).find((r) => r.packageNo === number);
  return { packageNo: row.packageNo, warehouse: row.warehouse, baleKey: src('services/baleIdentity').baleKey(row) };
};

async function judged(w, typed = '6148', self = null, pending = null, extra = {}) {
  const all = await w.inventoryRepository.getAll(true);
  return w.sm.judge({ all, pending: pending || await w.queueRepo.getAllPending(), typed, self: self || SELF(w), ...extra });
}

const PHOTO = [{ bale: '6147', file_id: 'PH-6147', kind: 'photo' }];

/** Raise a waiting correction straight onto the queue (the door is tested elsewhere). */
async function raise(w, requestId = '4F72-AAAA', by = '777', typed = '6148', selfNo = '6147') {
  const j = await judged(w, typed, SELF(w, selfNo));
  assert.equal(j.ok, true, `the pair must be movable in this test, got ${JSON.stringify(j)}`);
  const aj = w.sm.payloadFor({ a: j.a, b: j.b, photos: [{ ...PHOTO[0], bale: selfNo }], userId: by });
  w.fake._store.get('ApprovalQueue').push([requestId, by, JSON.stringify(aj), 'dual_admin_required', 'pending', '2026-12-20T10:00:00.000Z', '', '']);
  return aj;
}

const apply = (w, requestId = '4F72-AAAA', approvedBy = '888', requestedBy = '777') => {
  const row = w.queueRows().find((r) => r[0] === requestId);
  return w.sm.applyApproved({ requestId, aj: JSON.parse(row[2]), requestedBy, approvedBy });
};
/** Close a request as the executor does once the apply returned. */
const close = (w, requestId) => { w.fake._store.get('ApprovalQueue').find((r) => r[0] === requestId)[4] = 'approved'; };

const snapshot = (w) => JSON.stringify(['Inventory', 'BaleMovements', 'AuditLog', 'ApprovalQueue'].map((s) => w.fake._store.get(s)));
const colA = (w) => w.invRows().map((r) => String(r[0]));
const ORIGINAL_A = ['6147', '6147', '6147', '6147', '6147', '6148', '6148', '6148', '6148', '6148'];
const MOVED_A = ['6148', '6148', '6148', '6148', '6147', '6147', '6147', '6147', '6147', '6148'];
const withoutAandP = (rows) => rows.map((r) => r.filter((_, i) => i !== 0 && i !== 15));

const SECTION_13 = [
  '🧾 Sale entered on the wrong bale',
  '🏭 Kano office · 🚢 Feb26',
  '9043-B · Shade 9',
  '',
  'Now',
  '6147 · 4 thans sold · 1 on the shelf',
  '6148 · 5 thans on the shelf · 150 yd',
  '',
  'After',
  '6148 · 4 thans sold · 1 on the shelf',
  '6147 · 5 thans on the shelf · 150 yd',
  '',
  'Sales that move to 6148',
  '1. 27-Feb-2026 · Buyer One · than 1 · 30 yd',
  '2. 06-Aug-2026 · Buyer Two · than 2 · 30 yd',
  '3. 13-Jul-2026 · Buyer Two · than 3 · 30 yd',
  '4. 18-Aug-2026 · Buyer Two · than 4 · 30 yd',
  '',
  'Customers, dates, rates and invoices stay as they are.',
  'Stock totals do not change.',
];

async function payloadOf(w, photos = []) {
  const j = await judged(w);
  assert.equal(j.ok, true, JSON.stringify(j));
  return w.sm.payloadFor({ a: j.a, b: j.b, photos, userId: '777' });
}

/* ── the cards ───────────────────────────────────────────────────────── */

test('the door card is the layout the owner signed off, word for word, with nothing above it', async () => {
  const w = world();
  const aj = await payloadOf(w);
  assert.equal(w.sm.doorCard(aj, '6147'), [...SECTION_13, '', '📷 6147 ❗', 'Send a photo of bale 6147: still packed, with its label.'].join('\n'));
});

test('with the photo held the last two lines become one: 📷 6147 ✅', async () => {
  const w = world();
  const aj = await payloadOf(w, PHOTO);
  assert.equal(w.sm.doorCard(aj, ''), [...SECTION_13, '', '📷 6147 ✅'].join('\n'));
});

test('cards: every than of W sold', async () => {
  const w = world({ inventory: [...W_ROWS().slice(0, 4), ...R_ROWS()] });
  const card = w.sm.doorCard(await payloadOf(w), '');
  assert.match(card, /\nNow\n6147 · 4 thans sold\n6148 · 5 thans on the shelf · 150 yd\n\nAfter\n6148 · 4 thans sold · 1 on the shelf\n6147 · 4 thans on the shelf · 120 yd\n/);
});

test('cards: R holds exactly as many thans as W sold', async () => {
  const w = world({ inventory: [...W_ROWS(), ...R_ROWS().slice(0, 4)] });
  const aj = await payloadOf(w);
  assert.match(w.sm.doorCard(aj, ''), /\nAfter\n6148 · 4 thans sold\n6147 · 5 thans on the shelf · 150 yd\n/);
  assert.equal(w.sm.storeNotice(aj), '📦 9043-B shade 9 · Kano office\nBale 6147 is whole: 5 thans.\nBale 6148 is the opened one: nothing left.');
});

test('cards: one pair only reads "1 than"', async () => {
  const w = world({ inventory: [sold('6147', 1, 'Buyer One', '2026-02-27'), inv('6147', 2, 30), inv('6148', 1, 30), inv('6148', 2, 30)] });
  const aj = await payloadOf(w);
  const card = w.sm.doorCard(aj, '');
  assert.match(card, /\nNow\n6147 · 1 than sold · 1 on the shelf\n6148 · 2 thans on the shelf · 60 yd\n\nAfter\n6148 · 1 than sold · 1 on the shelf\n6147 · 2 thans on the shelf · 60 yd\n/);
  assert.equal(w.sm.oneLine(aj), '6147 → 6148 · 1 than · Kano office');
  assert.equal(w.sm.storeNotice(aj), '📦 9043-B shade 9 · Kano office\nBale 6147 is whole: 2 thans.\nBale 6148 is the opened one: 1 than left.');
  assert.equal(w.sm.adminText(aj, { requestId: '4F72-AAAA', askName: 'Krishna', appName: 'Musa' }).split('\n')[2], '1 than · Buyer One 1');
});

test('cards: a bale with no shade reads Mixed; two shades read "Shades 7, 9"', async () => {
  const mixed = world({ inventory: [...W_ROWS().map((r) => { r[4] = ''; return r; }), ...R_ROWS().map((r) => { r[4] = ''; return r; })] });
  const ajM = await payloadOf(mixed);
  assert.equal(mixed.sm.doorCard(ajM, '').split('\n')[2], '9043-B · Mixed');
  assert.equal(mixed.sm.storeNotice(ajM).split('\n')[0], '📦 9043-B Mixed · Kano office');
  const two = world({ inventory: [...W_ROWS().map((r) => { if (r[5] === '1') r[4] = '7'; return r; }), ...R_ROWS().map((r) => { if (r[5] === '1') r[4] = '7'; return r; })] });
  const ajT = await payloadOf(two);
  assert.equal(two.sm.doorCard(ajT, '').split('\n')[2], '9043-B · Shades 7, 9');
  assert.equal(two.sm.storeNotice(ajT).split('\n')[0], '📦 9043-B shades 7, 9 · Kano office');
});

test('cards: a decimal length; a sale day that cannot be read; a sold row with no day', async () => {
  const w = world({ inventory: [
    sold('6147', 1, 'Buyer One', 'sometime in March', { yards: 27.5 }), sold('6147', 2, 'Buyer Two', ''), inv('6147', 3, 30),
    inv('6148', 1, 27.5), inv('6148', 2, 30), inv('6148', 3, 30),
  ] });
  const card = w.sm.doorCard(await payloadOf(w), '');
  assert.match(card, /\n1\. sometime in March · Buyer One · than 1 · 27\.5 yd\n2\. no date · Buyer Two · than 2 · 30 yd\n/);
  assert.match(card, /\n6148 · 3 thans on the shelf · 87\.5 yd\n/);
});

test('the approval summary in its three forms', async () => {
  const w = world();
  const aj = await payloadOf(w, PHOTO);
  const tail = 'Checked again at approval: nothing is changed if either bale was sold from, moved or edited since this was sent.';
  assert.equal(w.sm.approvalSummary(aj), [...SECTION_13, '', '📷 Photo above: bale 6147, still packed.', tail].join('\n'));
  assert.equal(w.sm.approvalSummary(aj, { chips: true }), [...SECTION_13, '', '📷 Photo below: bale 6147, still packed.', tail].join('\n'));
  assert.equal(w.sm.approvalSummary({ ...aj, photos: [] }), [...SECTION_13, '', '⚠️ The photo is missing.', tail].join('\n'));
  const decided = SECTION_13.map((l) => ({ Now: 'When it was sent', After: 'The correction asked for' }[l] || l));
  assert.equal(w.sm.approvalSummary(aj, { decided: true }), decided.join('\n'));
});

test('oneLine, photosOf, doneLines, adminText and storeNotice', async () => {
  const w = world();
  const aj = await payloadOf(w, PHOTO);
  assert.equal(w.sm.oneLine(aj), '6147 → 6148 · 4 thans · Kano office');
  assert.deepEqual(w.sm.photosOf(aj), [{
    bale: '6147', fileId: 'PH-6147', kind: 'photo',
    caption: '📷 Bale 6147, still packed: for the sales of 6147 that move to 6148', label: '📷 Bale 6147',
  }]);
  assert.deepEqual(w.sm.doneLines(aj), ['6148 · 4 thans sold · 1 on the shelf', '6147 · 5 thans on the shelf · 150 yd']);
  assert.equal(w.sm.adminText(aj, { requestId: '4F72-AAAA', askName: 'Krishna', appName: 'Musa' }),
    '🧾 Sales of 6147 are now on 6148 · R-4F72\nAsked by Krishna · approved by Musa\n4 thans · Buyer One 1 · Buyer Two 3');
  assert.equal(w.sm.adminNotice, w.sm.adminText);
  assert.equal(w.sm.adminText(aj, { requestId: '4F72-AAAA', askName: 'Krishna', appName: 'Musa', closeName: 'Office' }).split('\n')[1],
    'Asked by Krishna · approved by Musa · closed by Office');
  assert.equal(w.sm.adminText(aj, { requestId: '4F72-AAAA', askName: 'Krishna', closeName: 'Office' }),
    '🧾 Sales of 6147 are now on 6148 · R-4F72\nAsked by Krishna · closed by Office\n4 thans · Buyer One 1 · Buyer Two 3\nThe approval that wrote it is not named on the request.');
  const store = w.sm.storeNotice(aj);
  assert.equal(store, '📦 9043-B shade 9 · Kano office\nBale 6147 is whole: 5 thans.\nBale 6148 is the opened one: 1 than left.');
  assert.doesNotMatch(store, /sheet/i);
});

test('adminText groups a buyer spelled two ways once, in the order first met', async () => {
  const w = world({ inventory: [sold('6147', 1, 'Buyer Two', '2026-02-01'), sold('6147', 2, 'buyer  two', '2026-02-02'), sold('6147', 3, 'Buyer One', '2026-02-03'), ...R_ROWS().slice(0, 3)] });
  const aj = await payloadOf(w);
  assert.equal(w.sm.adminText(aj, { requestId: 'X', askName: 'A', appName: 'B' }).split('\n')[2], '3 thans · Buyer Two 2 · Buyer One 1');
});

/* ── the request ─────────────────────────────────────────────────────── */

test('payloadFor: both bales with their sale facts, the pairs by row, both numbers named', async () => {
  const w = world();
  const aj = await payloadOf(w, PHOTO);
  assert.equal(aj.action, 'move_bale_sales');
  assert.deepEqual([aj.warehouse, aj.arrivalBatch, aj.requestedBy], ['Kano office', 'Feb26', '777']);
  assert.deepEqual(aj.packageNos, ['6147', '6148']);
  assert.deepEqual(aj.a.rows.map((r) => [r.thanNo, r.status, r.soldTo, r.soldDate]), [
    [1, 'sold', 'Buyer One', '2026-02-27'], [2, 'sold', 'Buyer Two', '2026-08-06'], [3, 'sold', 'Buyer Two', '2026-07-13'],
    [4, 'sold', 'Buyer Two', '2026-08-18'], [5, 'available', '', ''],
  ]);
  assert.deepEqual(Object.keys(aj.a.rows[0]).sort(), ['arrivalBatch', 'baleUid', 'dateReceived', 'design', 'grnId', 'packageNo', 'pricePerYard',
    'rowIndex', 'shade', 'soldDate', 'soldTo', 'status', 'thanNo', 'warehouse', 'yards']);
  assert.deepEqual(aj.pairs, [{ than: 1, a: 2, b: 7 }, { than: 2, a: 3, b: 8 }, { than: 3, a: 4, b: 9 }, { than: 4, a: 5, b: 10 }]);
  assert.deepEqual(aj.photos, [{ bale: '6147', file_id: 'PH-6147', kind: 'photo' }]);
  const names = src('services/baleEditService').requestNamesBale;
  assert.deepEqual(names(aj, '6148'), { warehouses: ['Kano office'] });
  assert.deepEqual(names(aj, '06147'), { warehouses: ['Kano office'] });
});

test('tooLarge: a request that would not fit the approvals cell', () => {
  const { sm } = world();
  const pad = (n) => ({ a: { packageNo: '1', rows: [] }, note: 'x'.repeat(n) });
  assert.equal(sm.tooLarge(pad(39000)), false);
  assert.equal(sm.tooLarge(pad(41000)), true);
  assert.equal(sm.tooLarge(null), false);
});

test('pairing: sold thans of W with the same than of R, in than order; what is missing and doubled', () => {
  const { sm } = world();
  const r = (than, status = 'available', rowIndex = than) => ({ thanNo: than, status, rowIndex });
  const pg = sm.pairing({ rows: [r(3, 'sold', 3), r(1, 'sold', 1), r(2, 'available', 2), r(4, 'sold', 4)] }, { rows: [r(3, 'available', 13), r(1, 'available', 11), r(1, 'available', 12)] });
  assert.deepEqual(pg.pairs.map((p) => [p.than, p.a.rowIndex, p.b.rowIndex]), [[1, 1, 11], [3, 3, 13]]);
  assert.deepEqual(pg.missing, [4]);
  assert.deepEqual([pg.dupA, pg.dupB], [[], [1]]);
});

/* ── the door ────────────────────────────────────────────────────────── */

test('judge: the owner\'s pair opens the card', async () => {
  const w = world();
  const j = await judged(w);
  assert.equal(j.ok, true, JSON.stringify(j));
  assert.deepEqual([j.a.label, j.a.rows.length, j.b.label, j.b.rows.length, j.pairs.length], ['6147', 5, '6148', 5, 4]);
  assert.deepEqual(j.pairs.map((p) => p.than), [1, 2, 3, 4]);
});

test('judge: typed the other way round, the line says which way to type it', async () => {
  // the bale on the card is 6148 (nothing sold); the typed 6147 holds the sales and a than on the shelf
  let w = world();
  let j = await judged(w, '6147', SELF(w, '6148'));
  // `other` and `rows`: the bale that holds the sales as it was judged (its stored number, its rows), for the door
  assert.deepEqual(j, { ok: false, code: 'reverse', other: '6147', rows: [2, 3, 4, 5, 6], line: 'Nothing of 6148 was sold.\nThe sold thans are on 6147: type 6147 to 6148.' });
  // the typed 6147 is sold out: nothing of it on the shelf
  w = world({ inventory: [...W_ROWS().slice(0, 4), sold('6147', 5, 'Buyer One', '2026-03-01'), ...R_ROWS()] });
  j = await judged(w, '6147', SELF(w, '6148'));
  assert.deepEqual(j, { ok: false, code: 'reverse', other: '6147', rows: [2, 3, 4, 5, 6], line: 'Nothing of 6148 was sold.\nThe sold thans are on 6147: type 6147 to 6148.' });
});

test('judge: not this door when neither bale holds a sale, or the typed number is no bale on the shelf for another reason', async () => {
  let w = world({ inventory: [...[1, 2].map((k) => inv('6147', k, 30)), ...R_ROWS()] });
  assert.deepEqual(await judged(w), { ok: false, code: 'not_this_door' });
  // the typed bale is sold out, and so is something of W: not a reversed pair
  w = world({ inventory: [...W_ROWS(), ...R_ROWS().map((r) => { r[7] = 'sold'; r[11] = 'X'; return r; })] });
  assert.deepEqual(await judged(w), { ok: false, code: 'not_this_door' });
  // another design's sold-out bale under the typed number is not the reverse case
  w = world({ inventory: [inv('6147', 1, 30), sold('6148', 1, 'X', '2026-03-01', { design: '9999' })] });
  assert.deepEqual(await judged(w), { ok: false, code: 'not_this_door' });
  // the typed number is on no row at all
  w = world();
  assert.deepEqual(await judged(w, '7000'), { ok: false, code: 'not_this_door' });
});

test('judge: a bale of another design is not this door, whichever of the two holds the sale (the switch answers)', async () => {
  // W holds the sales, the typed bale is whole on the shelf and of another design
  let w = world({ inventory: [...W_ROWS(), ...R_ROWS().map((r) => { r[3] = '9043-C'; return r; })] });
  assert.deepEqual(await judged(w), { ok: false, code: 'not_this_door' });
  // nothing of W was sold, the typed bale of another design holds a sale and a than on the shelf
  w = world({ inventory: [...[1, 2].map((k) => inv('6147', k, 30)), sold('6148', 1, 'X', '2026-03-01', { design: '9999' }), inv('6148', 2, 30, { design: '9999' })] });
  assert.deepEqual(await judged(w), { ok: false, code: 'not_this_door' });
  // the same two bales in one design: the door answers again
  w = world({ moves: ON_6148(), inventory: [...[1, 2].map((k) => inv('6147', k, 30)), sold('6148', 1, 'X', '2026-03-01'), inv('6148', 2, 30)] });
  assert.equal((await judged(w)).code, 'reverse');
});

/** A history in which the sale is on 6148 and nothing of 6147 was ever sold. */
const ON_6148 = () => [
  move('6147', 'receive', { thans: 5, current: true }),
  move('6148', 'receive', { thans: 5 }),
  move('6148', 'sale', { at: '2026-03-01T10:00:00.000Z', to: 'sold @ Kano office', current: true }),
];

test('judge: the other-way-round line is said only when the pair could be corrected that way', async () => {
  // the typed 6148 holds a sale, nothing of 6147 was sold, and the sold than pairs with 6147's: the hint
  const base = () => [...[1, 2, 3].map((k) => inv('6147', k, 30)), sold('6148', 1, 'X', '2026-03-01'), inv('6148', 2, 30)];
  let w = world({ moves: ON_6148(), inventory: base() });
  assert.equal((await judged(w)).code, 'reverse');
  // another shade on the pair: two bales recorded differently are the switch's to answer
  w = world({ moves: ON_6148(), inventory: [...[1, 2, 3].map((k) => inv('6147', k, 30, { shade: '7' })), sold('6148', 1, 'X', '2026-03-01'), inv('6148', 2, 30)] });
  assert.deepEqual(await judged(w), { ok: false, code: 'not_this_door' });
  // another length on the pair
  w = world({ moves: ON_6148(), inventory: [inv('6147', 1, 28), inv('6147', 2, 30), sold('6148', 1, 'X', '2026-03-01'), inv('6148', 2, 30)] });
  assert.deepEqual(await judged(w), { ok: false, code: 'not_this_door' });
  // the sold than has no partner on the card's bale
  w = world({ moves: ON_6148(), inventory: [inv('6147', 1, 30), inv('6147', 2, 30), sold('6148', 3, 'X', '2026-03-01'), inv('6148', 1, 30)] });
  assert.deepEqual(await judged(w), { ok: false, code: 'not_this_door' });
  // the typed bale is sold out: the same test on its rows
  w = world({ moves: ON_6148(), inventory: [...[1, 2].map((k) => inv('6147', k, 30)), ...[1, 2].map((k) => sold('6148', k, 'X', '2026-03-01'))] });
  assert.equal((await judged(w)).code, 'reverse');
  w = world({ moves: ON_6148(), inventory: [...[1, 2].map((k) => inv('6147', k, 30)), ...[1, 2].map((k) => sold('6148', k, 'X', '2026-03-01', { shade: '7' }))] });
  assert.deepEqual(await judged(w), { ok: false, code: 'not_this_door' });
});

test('judge: the other-way-round line is judged on the whole rule of the reversed pair, with the history', async () => {
  const stock = (o6147 = {}, o6148 = {}) => [...[1, 2, 3].map((k) => inv('6147', k, 30, o6147)), sold('6148', 1, 'X', '2026-03-01', o6148), inv('6148', 2, 30, o6148)];
  const at = (store) => [
    move('6147', 'receive', { thans: 5, current: true }),
    move('6148', 'receive', { thans: 5, from: `available @ ${store}`, to: `available @ ${store}` }),
    move('6148', 'sale', { at: '2026-03-01T10:00:00.000Z', from: `available @ ${store}`, to: `sold @ ${store}`, current: true }),
  ];
  // the open bale (6147) has a sale on its own record: "Nothing of 6147 was sold" would be false, the switch answers
  let w = world({ inventory: stock(), moves: [...ON_6148(), move('6147', 'sale', { at: '2026-01-10T10:00:00.000Z', to: 'sold @ Kano office' }), move('6147', 'return', { at: '2026-01-12T10:00:00.000Z', from: 'sold @ Kano office' })] });
  assert.deepEqual(await judged(w), { ok: false, code: 'not_this_door' });
  // another container: such a pair can never be corrected
  w = world({ inventory: stock({}, { batch: 'Mar26' }), moves: ON_6148().map((m) => (m[2] === '6148' ? [...m.slice(0, 5), 'Mar26', ...m.slice(6)] : m)) });
  assert.deepEqual(await judged(w), { ok: false, code: 'not_this_door' });
  // another store: that can change (the goods are brought back), so the line is still said
  w = world({ inventory: stock({}, { wh: 'Lagos' }), moves: at('Lagos') });
  assert.equal((await judged(w)).code, 'reverse');
  // a waiting request names the bale that holds the sale: that can change too
  w = world({ inventory: stock(), moves: ON_6148() });
  const sale = { requestId: '4F72-XYZ', actionJSON: { action: 'sale_bundle', warehouse: 'Kano office', items: [{ packageNo: '6148', thanNo: 2 }] } };
  assert.equal((await judged(w, '6148', null, [sale])).code, 'reverse');
  // the history cannot be read: the could-not-check line, never a guess
  w = world({ inventory: stock(), moves: ON_6148() });
  const all = await w.inventoryRepository.getAll(true);
  const j = await w.sm.judge({ all, pending: [], typed: '6148', self: SELF(w), loadMoves: async () => { throw new Error('quota'); } });
  assert.equal(j.code, 'unreadable');
});

test('judge: the other-way-round line is not said when a reason that can change hides one that never will', async () => {
  // the open bale is 6148 (nothing sold), the typed 6147 holds the sales
  const rev = async (inventory, moves) => {
    const w = world({ inventory, ...(moves ? { moves } : {}) });
    return (await judged(w, '6147', SELF(w, '6148'))).code;
  };
  const onRoad = (rows) => rows.map((r) => { if (r[5] === '5') r[7] = 'in_transit'; return r; });
  const inLagos = (rows) => rows.map((r) => { r[8] = 'Lagos'; return r; });
  // the plain pair: the hint, also with a than of the open bale on the road, or the open bale in another store
  assert.equal(await rev([...W_ROWS(), ...R_ROWS()]), 'reverse');
  assert.equal(await rev([...W_ROWS(), ...onRoad(R_ROWS())]), 'reverse');
  assert.equal(await rev([...W_ROWS(), ...inLagos(R_ROWS())]), 'reverse');
  // two receipts never match: no hint, alone or behind a than on the road or another store
  const otherReceipt = () => R_ROWS().map((r) => { r[19] = 'GRN-9'; return r; });
  assert.equal(await rev([...W_ROWS(), ...otherReceipt()]), 'not_this_door');
  assert.equal(await rev([...W_ROWS(), ...onRoad(otherReceipt())]), 'not_this_door');
  assert.equal(await rev([...W_ROWS(), ...inLagos(otherReceipt())]), 'not_this_door');
  // another indent: the same
  const otherIndent = () => R_ROWS().map((r) => { r[1] = 'ST/9999'; return r; });
  assert.equal(await rev([...W_ROWS(), ...otherIndent()]), 'not_this_door');
  assert.equal(await rev([...W_ROWS(), ...onRoad(otherIndent())]), 'not_this_door');
  assert.equal(await rev([...W_ROWS(), ...inLagos(otherIndent())]), 'not_this_door');
  // a waiting request on the open bale can change; behind it, two receipts cannot
  const sale = { requestId: '9BF6-1', actionJSON: { action: 'sale_bundle', warehouse: 'Kano office', items: [{ packageNo: '6148', thanNo: 5 }] } };
  let w = world();
  assert.equal((await judged(w, '6147', SELF(w, '6148'), [sale])).code, 'reverse');
  w = world({ inventory: [...W_ROWS(), ...otherReceipt()] });
  assert.equal((await judged(w, '6147', SELF(w, '6148'), [sale])).code, 'not_this_door');
  // a than with NO store needs the sheet: no hint
  assert.equal(await rev([...W_ROWS(), ...R_ROWS().map((r) => { if (r[5] === '5') r[8] = ''; return r; })]), 'not_this_door');
  // The store the pair is judged in is where the SALES are. The bale that holds them has its FIRST than on
  // the shelf in another store (it can come back): the hint is still said.
  const firstThanAway = () => [
    inv('6147', 1, 30, { wh: 'Lagos' }),
    sold('6147', 2, 'Buyer Two', '2026-08-06'),
    sold('6147', 3, 'Buyer Two', '2026-07-13'),
    ...R_ROWS(),
  ];
  const twoSales = () => [
    move('6147', 'receive', { thans: 3 }),
    move('6148', 'receive', { thans: 5, current: true }),
    move('6147', 'sale', { at: '2026-07-13T10:00:00.000Z', to: 'sold @ Kano office' }),
    move('6147', 'sale', { at: '2026-08-06T10:00:00.000Z', to: 'sold @ Kano office', current: true }),
  ];
  assert.equal(await rev(firstThanAway(), twoSales()), 'reverse');
  // A SOLD than never moves: the bale's sold thans in two stores can never be corrected. No hint.
  const soldInTwoStores = () => [
    sold('6147', 1, 'Buyer One', '2026-02-27'),
    sold('6147', 2, 'Buyer Two', '2026-08-06', { wh: 'Lagos' }),
    inv('6147', 3, 30),
    ...R_ROWS(),
  ];
  assert.equal(await rev(soldInTwoStores(), [move('6147', 'receive', { thans: 3 }), move('6148', 'receive', { thans: 5, current: true })]), 'not_this_door');
});

test('pairsAlike: each sold than once, with the same than number, shade and length on the other bale', () => {
  const { sm, inventoryRepository } = world();
  const parse = (rows) => rows.map((r, i) => inventoryRepository.parseRow(r, 2 + i));
  const A = (rows) => ({ rows: parse(rows) });
  const whole = [1, 2, 3].map((k) => inv('6148', k, 30));
  assert.equal(sm.pairsAlike(A([sold('6147', 1, 'X', '2026-03-01'), inv('6147', 2, 30)]), A(whole)), true);
  assert.equal(sm.pairsAlike(A([inv('6147', 1, 30)]), A(whole)), false, 'nothing sold: no pair');
  assert.equal(sm.pairsAlike(A([sold('6147', 4, 'X', '2026-03-01')]), A(whole)), false, 'no than 4 on the other bale');
  assert.equal(sm.pairsAlike(A([sold('6147', 1, 'X', '2026-03-01', { yards: 28 })]), A(whole)), false, 'another length');
  assert.equal(sm.pairsAlike(A([sold('6147', 1, 'X', '2026-03-01', { shade: '7' })]), A(whole)), false, 'another shade');
  assert.equal(sm.pairsAlike(A([sold('6147', 1, 'X', '2026-03-01')]), A([...whole, inv('6148', 2, 30)])), false, 'a than listed twice');
  assert.equal(sm.pairsAlike(A([sold('6147', 1, 'X', '2026-03-01'), inv('6147', 0, 30)]), A(whole)), false, 'a than with no number');
});

test('judge: the history cannot be read; an asker not on the list', async () => {
  const w = world();
  const all = await w.inventoryRepository.getAll(true);
  const j = await w.sm.judge({ all, pending: [], typed: '6148', self: SELF(w), loadMoves: async () => { throw new Error('quota'); } });
  assert.deepEqual(j, { ok: false, code: 'unreadable', line: 'Could not check the sheet, the open requests and the bale history just now.\nTry again in a minute.' });
  const no = await w.sm.judge({ all, pending: [], typed: '6148', self: SELF(w), askerId: '555', loadMoves: async () => { throw new Error('must not be read'); } });
  assert.deepEqual(no, { ok: false, code: 'asker', line: 'This can only be asked by an admin on the bot\'s own admin list (Railway ADMIN_IDS).' });
  assert.equal((await w.sm.judge({ all, pending: [], typed: '6148', self: SELF(w), askerId: '777' })).ok, true);
});

/* ── the rule ────────────────────────────────────────────────────────── */

/** The first reason for an inventory (and optional history / waiting list), through the door. */
async function reason(inventory, { moves, pending, typed = '6148' } = {}) {
  const w = world({ inventory, moves });
  const j = await judged(w, typed, null, pending || []);
  assert.equal(j.ok, false, 'expected a refusal');
  return [j.code, j.line];
}
/** The rule straight, on parsed rows (for shapes the door's bale finder would split). */
function ruleOn(aRows, bRows, extra = {}) {
  const { sm, inventoryRepository } = world();
  const parse = (rows, from) => rows.map((r, i) => inventoryRepository.parseRow(r, from + i));
  const r = sm.ruleProblem({ a: { label: '6147', rows: parse(aRows, 2) }, b: { label: '6148', rows: parse(bRows, 2 + aRows.length) }, pending: [], moves: [], ...extra });
  return r && [r.code, r.reason];
}

test('rule · absent and the same number', () => {
  const { sm } = world();
  assert.deepEqual(sm.ruleProblem({ a: { label: '6147', rows: [] }, b: { label: '6148', rows: [{}] } }),
    { code: 'absent', reason: 'One of the two bales is not on the sheet.\nOpen ✏️ Edit Bale again.' });
  assert.equal(sm.ruleProblem({ a: { label: '6147', rows: [{ thanNo: 1 }] }, b: { label: '06147', rows: [{ thanNo: 1 }] } }).code, 'same_number');
});

test('rule · on the road, with and without the transfer named', async () => {
  const inventory = [...W_ROWS(), ...R_ROWS().slice(0, 4), inv('6148', 5, 30, { status: 'in_transit' })];
  assert.deepEqual(await reason(inventory), ['transit', 'Not possible yet: bale 6148 is on the road.\nDo it after the transfer is received.']);
  const transfer = { requestId: 'TR-20261212-003', actionJSON: { action: 'transfer_stock', from: 'Kano office', to: 'Lagos', stage: 'in_transit', bales: ['6148'] } };
  assert.deepEqual(await reason(inventory, { pending: [transfer] }), ['transit', 'Not possible yet: bale 6148 is on the road (transfer 12Dec·03).\nDo it after the transfer is received.']);
  const w = world({ inventory });
  const all = await w.inventoryRepository.getAll(true);
  const p = w.sm.ruleProblem({ a: { label: '6147', rows: all.filter((r) => r.packageNo === '6147') }, b: { label: '6148', rows: all.filter((r) => r.packageNo === '6148') }, pending: [transfer], moves: [] });
  assert.deepEqual([p.wait, p.requestId], [true, 'TR-20261212-003']);
});

test('rule · a than of W in another state', async () => {
  const inventory = [...W_ROWS().slice(0, 4), inv('6147', 5, 30, { status: 'reserved' }), ...R_ROWS()];
  assert.deepEqual(await reason(inventory), ['status', 'A than of 6147 is reserved.\nEvery than must be sold or on the shelf.']);
});

test('rule · nothing of W was sold', () => {
  assert.deepEqual(ruleOn([inv('6147', 1, 30)], [inv('6148', 1, 30)]), ['nothing_sold', 'Nothing of 6147 was sold.\nThis door moves sales that are on record under 6147.']);
});

test('rule · a than of W on the shelf that still names a buyer, or a sale day', async () => {
  for (const o of [{ soldTo: 'Buyer One' }, { soldDate: '2026-03-01' }]) {
    const inventory = [...W_ROWS().slice(0, 4), inv('6147', 5, 30, o), ...R_ROWS()];
    assert.deepEqual(await reason(inventory), ['half', 'Than 5 of 6147 is on the shelf but still names a buyer.\nCorrect that row first.']);
  }
});

test('rule · R must be whole on the shelf', async () => {
  assert.deepEqual(await reason([...W_ROWS(), ...R_ROWS().slice(0, 4), sold('6148', 5, 'Buyer Three', '2026-09-01')]),
    ['r_sold', '6148 must be whole on the shelf with nothing ever sold from it.\nA than of 6148 is sold.']);
  assert.deepEqual(await reason([...W_ROWS(), ...R_ROWS().slice(0, 4), inv('6148', 5, 30, { soldTo: 'Buyer Three' })]),
    ['r_sold', '6148 must be whole on the shelf with nothing ever sold from it.\nA than of 6148 is sold.']);
  assert.deepEqual(await reason([...W_ROWS(), ...R_ROWS().slice(0, 4), inv('6148', 5, 30, { status: 'reserved' })]),
    ['r_sold', '6148 must be whole on the shelf with nothing ever sold from it.\nA than of 6148 is reserved.']);
});

test('rule · one store', async () => {
  assert.deepEqual(await reason([...W_ROWS().slice(0, 4), inv('6147', 5, 30, { wh: 'Lagos' }), ...R_ROWS()]),
    ['stores', '6147 has thans in two stores (Kano office, Lagos).\nBoth bales must be wholly in one store.']);
  assert.deepEqual(await reason([...W_ROWS(), ...R_ROWS().map((r) => { r[8] = 'Lagos'; return r; })]),
    ['stores', '6147 is at Kano office and 6148 at Lagos.\nBoth bales must be wholly in one store.']);
});

test('rule · one design (the rule itself: at the door another design is the switch\'s to answer)', async () => {
  assert.deepEqual(ruleOn(W_ROWS(), R_ROWS().map((r) => { r[3] = '9043-C'; return r; })),
    ['designs', '6147 is design 9043-B and 6148 design 9043-C.\nBoth bales must be one design.']);
});

test('rule · every row names its store', async () => {
  assert.deepEqual(await reason([...W_ROWS().map((r) => { if (r[5] === '1') r[8] = ''; return r; }), ...R_ROWS()]),
    ['no_store', '6147 has a than with no store on record.\nFill in its store in the sheet first.']);
  assert.deepEqual(ruleOn(W_ROWS(), R_ROWS().map((r) => { if (r[5] === '3') r[8] = ''; return r; })),
    ['no_store', '6148 has a than with no store on record.\nFill in its store in the sheet first.']);
});

test('rule · every sale on record under W names this store (the history link is written for the store)', async () => {
  const base = () => HISTORY().filter((m) => !(m[2] === '6147' && m[9] === 'sale'));
  const saleOf = (o) => move('6147', 'sale', { at: '2026-07-13T10:00:00.000Z', to: 'sold @ Kano office', ...o });
  // a sale row written with no store: the store-scoped link would not reach it
  assert.deepEqual(await reason(undefined, { moves: [...base(), saleOf({ from: 'available', to: 'sold' })] }),
    ['history_store', 'A sale of 6147 is written in the bale history with no store.\nIts history cannot follow the sales: tell the developer.']);
  // a return row with no store counts the same (the sale side)
  assert.deepEqual((await reason(undefined, { moves: [...HISTORY(), move('6147', 'return', { at: '2026-03-02T10:00:00.000Z', from: 'sold', to: 'available' })] }))[0], 'history_store');
  // a sale written at another store: a fault of the history, said as one (both bales ARE in one store)
  assert.deepEqual(await reason(undefined, { moves: [...base(), saleOf({ from: 'available @ Lagos', to: 'sold @ Lagos' })] }),
    ['history_store', 'A sale of 6147 is written in the bale history at Lagos, not at Kano office.\nIts history cannot follow the sales: tell the developer.']);
  // the store spelled another way in the history is the same fault (the link matches the exact name)
  assert.deepEqual(await reason(undefined, { moves: [...base(), saleOf({ from: 'available @ Kano', to: 'sold @ Kano' })] }),
    ['history_store', 'A sale of 6147 is written in the bale history at Kano, not at Kano office.\nIts history cannot follow the sales: tell the developer.']);
  // not counted: a row that is not on the sale side; another bale; another design; another container
  const fine = async (extra) => {
    const w = world({ moves: [...HISTORY(), ...extra] });
    assert.equal((await judged(w)).ok, true, JSON.stringify(extra));
  };
  await fine([move('6147', 'edit', { from: 'available', to: 'available' })]);
  await fine([move('6149', 'sale', { from: 'available', to: 'sold' })]);
  await fine([move('6147', 'sale', { design: '9999', from: 'available', to: 'sold' })]);
  await fine([move('6147', 'sale', { batch: 'Mar26', from: 'available', to: 'sold' })]);
  // a sale row with an EMPTY container and W's design and number is W's: with the store it passes, without it is refused
  await fine([move('6147', 'sale', { batch: '', at: '2026-06-01T10:00:00.000Z', to: 'sold @ Kano office' })]);
  assert.equal((await reason(undefined, { moves: [...HISTORY(), move('6147', 'sale', { batch: '', at: '2026-06-01T10:00:00.000Z', from: 'available', to: 'sold' })] }))[0], 'history_store');
  // … and one that names ANOTHER store cannot be told to be this bale's (the same number lives in other
  // containers) and is never reached by the link, written for this store: passed over, it reads as before
  await fine([move('6147', 'sale', { batch: '', at: '2026-06-01T10:00:00.000Z', from: 'available @ Lagos', to: 'sold @ Lagos' })]);
  // with W's own container on the row it IS this bale's: refused
  assert.equal((await reason(undefined, { moves: [...HISTORY(), move('6147', 'sale', { at: '2026-06-01T10:00:00.000Z', from: 'available @ Lagos', to: 'sold @ Lagos' })] }))[0], 'history_store');
  // a row with no container at THIS store written another way (case, spaces) is most likely this bale's
  // own old sale, which the link (exact name) would leave behind: refused
  assert.deepEqual(await reason(undefined, { moves: [...HISTORY(), move('6147', 'sale', { batch: '', at: '2026-06-01T10:00:00.000Z', from: 'available @ Kano  office', to: 'sold @ Kano  office' })] }),
    ['history_store', 'A sale of 6147 is written in the bale history at Kano  office, not at Kano office.\nIts history cannot follow the sales: tell the developer.']);
});

test('rule · a container on record, and the same one', async () => {
  assert.deepEqual(ruleOn(W_ROWS(), R_ROWS().map((r) => { r[21] = ''; return r; })),
    ['no_container', '6148 has no container on record.\nSet the container first.']);
  assert.deepEqual(await reason([...W_ROWS(), ...R_ROWS().map((r) => { r[21] = 'Mar26'; return r; })]),
    ['containers', '6147 is from Feb26 and 6148 from Mar26.\nBoth bales must be from one container and one receipt.']);
});

test('rule · one receipt, or with no receipt named one received date', async () => {
  const msg = ['receipts', '6147 and 6148 came in on two receipts.\nBoth bales must be from one container and one receipt.'];
  assert.deepEqual(await reason([...W_ROWS(), ...R_ROWS().map((r) => { r[19] = 'GRN-8'; return r; })]), msg);
  assert.deepEqual(await reason([...W_ROWS(), ...R_ROWS().map((r) => { r[19] = ''; r[10] = '2026-03-01'; return r; })]), msg);
  const w = world({ inventory: [...W_ROWS(), ...R_ROWS().map((r) => { r[19] = ''; return r; })] });
  assert.equal((await judged(w)).ok, true, 'no receipt named on R, the same received date');
});

test('rule · one indent and one CS number, trimmed and case-blind', async () => {
  assert.deepEqual(await reason([...W_ROWS(), ...R_ROWS().map((r) => { r[1] = 'ST/1401'; return r; })]),
    ['indents', '6147 and 6148 have different indents (ST/1400, ST/1401).\nCorrect the indent in ✏️ Edit Bale first.']);
  assert.deepEqual(await reason([...W_ROWS().map((r) => { r[2] = 'CS-1'; return r; }), ...R_ROWS().map((r) => { r[2] = 'CS-2'; return r; })]),
    ['cs', '6147 and 6148 have different CS numbers (CS-1, CS-2).\nMake them the same in the sheet first.']);
  const w = world({ inventory: [...W_ROWS().map((r) => { r[2] = 'cs-1'; return r; }), ...R_ROWS().map((r) => { r[1] = ' st/1400 '; r[2] = 'CS-1'; return r; })] });
  assert.equal((await judged(w)).ok, true, JSON.stringify(await judged(w)));
});

test('rule · each than numbered and listed once', () => {
  assert.deepEqual(ruleOn(W_ROWS(), [...R_ROWS().slice(0, 4), inv('6148', 5, 30, { than: '' })]),
    ['than_numbers', '6148 has a than with no number.\nThis door needs each than numbered.']);
  assert.deepEqual(ruleOn(W_ROWS(), [...R_ROWS(), inv('6148', 3, 30, { uid: 'BAL-X' })]),
    ['than_numbers', '6148 lists than 3 twice.\nThis door needs each than once.']);
  assert.deepEqual(ruleOn([...W_ROWS(), inv('6147', 5, 30, { uid: 'BAL-Y' })], R_ROWS()),
    ['than_numbers', '6147 lists than 5 twice.\nThis door needs each than once.']);
});

test('rule · each sold than needs its partner', async () => {
  const inventory = [...W_ROWS(), ...[1, 2, 3, 5, 6].map((k) => inv('6148', k, 30))];
  assert.deepEqual(await reason(inventory), ['unpaired', '6147/4 was sold and 6148 has no than 4.\nEach sold than needs the same than number in 6148.']);
});

test('rule · the same shade and the same length in each pair', async () => {
  const shaded = (s) => R_ROWS().map((r) => { if (r[5] === '2') r[4] = s; return r; });
  assert.deepEqual(await reason([...W_ROWS(), ...shaded('7')]), ['shade', '6147/2 is shade 9 and 6148/2 is shade 7.\nThe thans must be the same shade.']);
  assert.deepEqual(await reason([...W_ROWS(), ...shaded('')]), ['shade', '6147/2 is shade 9 and 6148/2 is Mixed.\nThe thans must be the same shade.']);
  const w = world({ inventory: [...W_ROWS().map((r) => { r[4] = 'DEFAULT'; return r; }), ...R_ROWS().map((r) => { r[4] = ''; return r; })] });
  assert.equal((await judged(w)).ok, true, 'two spellings of no shade are one shade');
  const longer = R_ROWS().map((r) => { if (r[5] === '2') r[6] = '28'; return r; });
  assert.deepEqual(await reason([...W_ROWS(), ...longer]), ['yards', '6147/2 was sold as 30 yd and 6148/2 is 28 yd.\nThe thans must be the same length.']);
  // the than of R that has no sold partner may be any length
  const fifth = R_ROWS().map((r) => { if (r[5] === '5') r[6] = '22'; return r; });
  assert.equal((await judged(world({ inventory: [...W_ROWS(), ...fifth] }))).ok, true);
});

test('rule · R was never sold from on record', async () => {
  const LINE = '6148 must be whole on the shelf with nothing ever sold from it.\nA sale of 6148 is on record.';
  assert.deepEqual(await reason(undefined, { moves: [...HISTORY(), move('6148', 'sale', { at: '2026-05-01T10:00:00.000Z' }), move('6148', 'return', { at: '2026-05-02T10:00:00.000Z' })] }), ['r_sold_on_record', LINE]);
  for (const kind of ['correction', 'restart']) {
    assert.deepEqual(await reason(undefined, { moves: [...HISTORY(), move('6148', kind, { at: '2026-05-01T10:00:00.000Z' })] }), ['r_sold_on_record', LINE], kind);
  }
  assert.deepEqual(await reason(undefined, { moves: [...HISTORY(), move('6148', 'sale', { design: '9043-X', at: '2026-05-01T10:00:00.000Z' })] }),
    ['r_sold_on_record', '6148 must be whole on the shelf with nothing ever sold from it.\nA sale of 6148 is on record (under design 9043-X).']);
  // a sale of another container's bale 6148 is another bale's
  const w = world({ moves: [...HISTORY(), move('6148', 'sale', { batch: 'Jul26', at: '2026-05-01T10:00:00.000Z' })] });
  assert.equal((await judged(w)).ok, true);
});

test('rule · an open transfer names either bale (three wordings)', async () => {
  const t = (o = {}) => ({ requestId: 'TR-20261212-003', actionJSON: { action: 'transfer_stock', from: 'Kano office', to: 'Lagos', stage: 'admin_review', pendingDispatch: { bales: ['6148'], ...o } } });
  assert.deepEqual(await reason(undefined, { pending: [t()] }), ['transfer', 'Not possible yet: transfer 12Dec·03 is open and names bale 6148.\nDo it after the transfer is closed.']);
  assert.deepEqual(await reason(undefined, { pending: [t({ direct: true, submittedAt: new Date().toISOString() })] }),
    ['transfer', 'Not possible yet: transfer 12Dec·03 is being dispatched right now and names bale 6148.\nTry again in a few minutes.']);
  assert.deepEqual(await reason(undefined, { pending: [t({ direct: true, submittedAt: '2026-12-12T09:00:00.000Z' })] }),
    ['transfer', 'Not possible yet: transfer 12Dec·03 is open and names bale 6148: its dispatch was started and did not finish.\n🩺 Data Health says what to do with that transfer.']);
  // a transfer between two other stores names another bale of that number
  const other = t();
  other.actionJSON.from = 'Lagos';
  other.actionJSON.to = 'IDUMOTA';
  const w = world();
  assert.equal((await judged(w, '6148', null, [other])).ok, true);
});

test('rule · any other waiting request names either bale; a waiting receipt does not count', async () => {
  const sale = { requestId: '4F72-XYZ', actionJSON: { action: 'sale_bundle', warehouse: 'Kano office', items: [{ packageNo: '6147', thanNo: 5 }] } };
  assert.deepEqual(await reason(undefined, { pending: [sale] }), ['open_request', 'Not possible yet: request R-4F72 (sale bale) is waiting and names bale 6147.\nDecide it first.']);
  const receipt = { requestId: '9', actionJSON: { action: 'receive_goods', warehouse: 'Kano office', bales: [{ packageNo: '6148' }] } };
  const w = world();
  assert.equal((await judged(w, '6148', null, [receipt])).ok, true);
});

test('rule · the first reason wins', async () => {
  // on the road, two stores and another container at once: the road is named
  const inventory = [...W_ROWS(), ...R_ROWS().map((r, i) => { r[8] = 'Lagos'; r[21] = 'Mar26'; if (i === 4) r[7] = 'in_transit'; return r; })];
  assert.equal((await reason(inventory))[0], 'transit');
  // another design and another container: the design is named (the rule itself)
  assert.equal(ruleOn(W_ROWS(), R_ROWS().map((r) => { r[3] = '9043-C'; r[21] = 'Mar26'; return r; }))[0], 'designs');
  // a different length and a waiting request: the length is named
  const longer = R_ROWS().map((r) => { if (r[5] === '2') r[6] = '28'; return r; });
  const sale = { requestId: '4F72-XYZ', actionJSON: { action: 'sale_bundle', warehouse: 'Kano office', items: [{ packageNo: '6148', thanNo: 5 }] } };
  assert.equal((await reason([...W_ROWS(), ...longer], { pending: [sale] }))[0], 'yards');
});

/* ── the approval: one write ─────────────────────────────────────────── */

test('approve: only column A and updated-at of the paired rows change, in one write, with the history, the audit line and the mark', async () => {
  const w = world();
  await raise(w);
  const before = w.invRows().map((r) => [...r]);
  const sheetsClient = src('repositories/sheetsClient');
  const wrapped = sheetsClient.atomicWrite;
  let writes = 0;
  sheetsClient.atomicWrite = async (ops) => { writes += 1; return wrapped(ops); };
  let res;
  try { res = await apply(w); } finally { sheetsClient.atomicWrite = wrapped; }
  assert.equal(res.ok, true, res.message);
  assert.equal(writes, 1, 'ONE all-or-nothing write');
  assert.deepEqual(colA(w), MOVED_A);
  assert.deepEqual(withoutAandP(w.invRows()), withoutAandP(before), 'buyer, day, rate, id, than, length and store untouched');
  const changed = w.invRows().map((r, i) => r[15] !== before[i][15]);
  assert.deepEqual(changed, [true, true, true, true, false, true, true, true, true, false], 'only the paired rows are stamped');
  assert.deepEqual(w.invRows()[4], before[4], 'than 5 of 6147 is not written');
  assert.deepEqual(w.invRows()[9], before[9], 'than 5 of 6148 is not written');
  // the history: two rows of the new kind; Current comes down on the older rows of both bales
  const moves = w.moveRows();
  assert.deepEqual(moves.slice(0, 6).map((r) => r[12]), ['', '', '', '', '', '']);
  assert.deepEqual(moves.slice(6).map((r) => [r[2], r[3], r[4], r[5], r[6], r[7], r[8], r[9], r[10], r[11], r[12]]), [
    [6147, '9043-B', 9, 'Feb26', 4, 'available @ Kano office', 'available @ Kano office', 'salemove', 'sales to 6148 | 4t', 'approval:4F72-AAAA', 'YES'],
    [6148, '9043-B', 9, 'Feb26', 4, 'available @ Kano office', 'available @ Kano office', 'salemove', 'was 6147 @ Kano office', 'approval:4F72-AAAA', 'YES'],
  ]);
  // the audit line
  const audit = w.auditRows();
  assert.deepEqual(audit.map((r) => r[1]), ['move_bale_sales']);
  assert.equal(audit[0][3], '888');
  const p = JSON.parse(audit[0][2]);
  assert.deepEqual([p.requestId, p.warehouse, p.container, p.from, p.to, p.requestedBy, p.approvedBy], ['4F72-AAAA', 'Kano office', 'Feb26', '6147', '6148', '777', '888']);
  assert.deepEqual(p.pairs[0], { than: 1, soldRow: 2, soldId: 'BAL-20260201-6147-1', shelfRow: 7, shelfId: 'BAL-20260201-6148-1', buyer: 'Buyer One', soldDate: '2026-02-27', yards: 30 });
  assert.equal(p.pairs.length, 4);
  assert.deepEqual(p.written, { soldRows: '6148', shelfRows: '6147' });
  assert.deepEqual(p.photos.map((x) => x.file_id), ['PH-6147']);
  // the mark, in the same write; the request is still waiting for the executor to close it
  const q = w.queueRows()[0];
  const stored = JSON.parse(q[2]);
  assert.ok(stored.apply && stored.apply.token && stored.apply.doneAt);
  assert.equal(stored.apply.by, '888');
  assert.equal(q[4], 'pending');
  assert.equal(res.note, '🧾 The sales of 6147 are now on 6148.\n6148 · 4 thans sold · 1 on the shelf\n6147 · 5 thans on the shelf · 150 yd');
  assert.equal(typeof res.afterClosed, 'function');
  // the bales read as the store holds them
  const all = await w.inventoryRepository.getAll(true);
  assert.deepEqual(all.filter((r) => r.packageNo === '6148').map((r) => [r.thanNo, r.status, r.soldTo]), [
    [1, 'sold', 'Buyer One'], [2, 'sold', 'Buyer Two'], [3, 'sold', 'Buyer Two'], [4, 'sold', 'Buyer Two'], [5, 'available', ''],
  ]);
  assert.deepEqual(all.filter((r) => r.packageNo === '6147').map((r) => r.status), ['available', 'available', 'available', 'available', 'available']);
});

test('approve: when R has no than left on the shelf its history row reads sold', async () => {
  const w = world({ inventory: [...W_ROWS(), ...R_ROWS().slice(0, 4)] });
  await raise(w);
  const res = await apply(w);
  assert.equal(res.ok, true, res.message);
  const r = w.moveRows().find((m) => m[9] === 'salemove' && m[2] === 6148);
  assert.deepEqual([r[7], r[8]], ['sold @ Kano office', 'sold @ Kano office']);
});

test('approve: each number is written in the form the other bale stores it', async () => {
  const numbered = (rows, v) => rows.map((r) => [v, ...r.slice(1)]);
  const w = world({ inventory: [...numbered(W_ROWS(), 6147), ...numbered(R_ROWS(), '06148')] });
  await raise(w);
  const res = await apply(w);
  assert.equal(res.ok, true, res.message);
  assert.deepEqual(w.invRows().map((r) => r[0]), ['06148', '06148', '06148', '06148', 6147, 6147, 6147, 6147, 6147, '06148']);
});

test('a second Approve writes nothing and closes the request', async () => {
  const w = world();
  await raise(w);
  assert.equal((await apply(w)).ok, true);
  const after = snapshot(w);
  const again = await apply(w, '4F72-AAAA', '999');
  assert.equal(again.ok, true, again.message);
  assert.equal(again.note, '🧾 The sales of 6147 were already moved to 6148 by an earlier approval. This tap closed the request and changed nothing again.');
  assert.equal(again.writtenBy, '888', 'the admin whose tap wrote it is named');
  assert.equal(snapshot(w), after, 'nothing written');
});

const refusesUntouched = async (w, mutate, check, approvedBy = '888', requestedBy = '777') => {
  if (mutate) { mutate(w); w.inventoryRepository.invalidateCache(); }
  const before = snapshot(w);
  const res = await apply(w, '4F72-AAAA', approvedBy, requestedBy);
  assert.equal(res.ok, false, res.note);
  if (check instanceof RegExp) assert.match(res.message, check);
  else assert.equal(res.message, check);
  assert.equal(snapshot(w), before, 'every sheet untouched');
  return res;
};

test('approve refuses and changes nothing', async (t) => {
  const inv0 = (w) => w.fake._store.get('Inventory');
  await t.test('the same admin, and somebody who is not an admin', async () => {
    const w = world();
    await raise(w);
    await refusesUntouched(w, null, 'Nothing was changed: a sale correction needs a second admin.', '777');
    await refusesUntouched(w, null, 'Nothing was changed: a sale correction needs a second admin.', '4242');
  });
  await t.test('an asker not on the admin list', async () => {
    const w = world();
    await raise(w, '4F72-AAAA', '555');
    await refusesUntouched(w, null, 'Nothing was changed: the person who asked for this correction is not on the bot\'s own admin list (Railway ADMIN_IDS). Reject this request; an admin on that list raises it again.', '888', '555');
  });
  await t.test('a than sold from R since', async () => {
    const w = world();
    await raise(w);
    await refusesUntouched(w, (x) => { inv0(x)[10][7] = 'sold'; inv0(x)[10][11] = 'Buyer Three'; },
      'Nothing was changed: bale 6148 is not as it was when this was sent (than 5 on row 11 changed). Reject this request. A new one shows the bales as they are now.');
  });
  await t.test('a than of W returned since', async () => {
    const w = world();
    await raise(w);
    await refusesUntouched(w, (x) => { inv0(x)[2][7] = 'available'; inv0(x)[2][11] = ''; inv0(x)[2][12] = ''; },
      'Nothing was changed: bale 6147 is not as it was when this was sent (than 2 on row 3 changed). Reject this request. A new one shows the bales as they are now.');
  });
  await t.test('a buyer changed since; a sale day changed since', async () => {
    let w = world();
    await raise(w);
    await refusesUntouched(w, (x) => { inv0(x)[1][11] = 'Buyer Nine'; }, /^Nothing was changed: bale 6147 is not as it was when this was sent \(than 1 on row 2 changed\)\./);
    w = world();
    await raise(w);
    await refusesUntouched(w, (x) => { inv0(x)[1][12] = '2026-03-01'; }, /^Nothing was changed: bale 6147 is not as it was when this was sent \(than 1 on row 2 changed\)\./);
  });
  await t.test('a than added since', async () => {
    const w = world();
    await raise(w);
    await refusesUntouched(w, (x) => { inv0(x).push(inv('6148', 6, 30)); }, /^Nothing was changed: bale 6148 is not as it was when this was sent \(it had 5 thans, now 6\)\./);
  });
  await t.test('a waiting request names a bale', async () => {
    const w = world();
    await raise(w);
    await refusesUntouched(w, (x) => {
      x.fake._store.get('ApprovalQueue').push(['9BF6-1', '4242', JSON.stringify({ action: 'sale_bundle', warehouse: 'Kano office', items: [{ packageNo: '6148', thanNo: 5 }] }), '', 'pending', '', '', '']);
    }, 'Nothing was changed: request R-9BF6 (sale bale) is waiting and names bale 6148. Neither can be approved while the other waits. Reject R-9BF6 (it can be raised again afterwards), then tap ✅ Approve here again. Or reject this request.');
  });
  await t.test('an open transfer names a bale', async () => {
    const w = world();
    await raise(w);
    await refusesUntouched(w, (x) => {
      x.fake._store.get('ApprovalQueue').push(['TR-20261212-003', '4242', JSON.stringify({ action: 'transfer_stock', from: 'Kano office', to: 'Lagos', stage: 'admin_review', pendingDispatch: { bales: ['6147'] } }), '', 'pending', '', '', '']);
    }, 'Nothing was changed: transfer 12Dec·03 is open and names bale 6147. Do it after the transfer is closed. Then tap ✅ Approve here again, or reject this request.');
  });
  await t.test('an empty row inside the stock', async () => {
    const w = world({ inventory: [...W_ROWS(), [], ...R_ROWS()] });
    await raise(w);
    await refusesUntouched(w, null, 'Nothing was changed: row 7 of the Inventory sheet is empty, with stock below it. Remove that empty row in the sheet, then tap ✅ Approve again.');
  });
  await t.test('a number stored in two forms', async () => {
    const w = world({ inventory: [...W_ROWS(), ...R_ROWS().map((r, i) => (i === 2 ? [6148, ...r.slice(1)] : r))] });
    await raise(w);
    await refusesUntouched(w, null, 'Nothing was changed: the number of bale 6148 is stored in two forms on the sheet (rows 7, 9). Make them the same in the sheet first.');
  });
  await t.test('the rule again: R was sold from on record since', async () => {
    const w = world();
    await raise(w);
    await refusesUntouched(w, (x) => { x.fake._store.get('BaleMovements').push(move('6148', 'sale', { at: '2026-12-20T11:00:00.000Z' })); },
      'Nothing was changed: 6148 must be whole on the shelf with nothing ever sold from it. A sale of 6148 is on record. Reject this request.');
  });
  await t.test('the request is gone from the waiting list', async () => {
    const w = world();
    const aj = await raise(w);
    close(w, '4F72-AAAA');
    const res = await w.sm.applyApproved({ requestId: '4F72-AAAA', aj, requestedBy: '777', approvedBy: '888' });
    assert.deepEqual([res.ok, res.message], [false, 'Nothing was changed: this request is no longer waiting on the approvals sheet.']);
  });
  await t.test('the bale history cannot be read', async () => {
    const w = world();
    await raise(w);
    const saved = w.movesRepo.getAllStrict;
    w.movesRepo.getAllStrict = async () => { throw new Error('Quota exceeded'); };
    try {
      await refusesUntouched(w, null, 'Nothing was changed: the bale history could not be read (Quota exceeded). Tap ✅ Approve again in a minute, from 🛂 Approvals.');
    } finally { w.movesRepo.getAllStrict = saved; }
  });
});

test('a write whose answer is unclear: refused by Google nothing was saved; landed it goes on; else it is not known', async (t) => {
  const sheetsClient = src('repositories/sheetsClient');
  await t.test('Google refused the write', async () => {
    const w = world();
    await raise(w);
    const real = sheetsClient.atomicWrite;
    sheetsClient.atomicWrite = async () => { const e = new Error('Invalid requests[0]'); e.code = 400; throw e; };
    const before = snapshot(w);
    let res;
    try { res = await apply(w); } finally { sheetsClient.atomicWrite = real; }
    assert.deepEqual([res.ok, res.message], [false, 'Nothing was saved (Invalid requests[0]). Tap ✅ Approve again in a minute, from 🛂 Approvals.']);
    assert.equal(snapshot(w), before);
    const again = await apply(w);
    assert.equal(again.ok, true, again.message);
    assert.deepEqual(colA(w), MOVED_A);
  });
  await t.test('the write landed and the answer was lost', async () => {
    const w = world();
    await raise(w);
    const real = sheetsClient.atomicWrite;
    sheetsClient.atomicWrite = async (ops) => { await real(ops); throw new Error('socket hang up'); };
    let res;
    try { res = await apply(w); } finally { sheetsClient.atomicWrite = real; }
    assert.equal(res.ok, true, res.message);
    assert.deepEqual(colA(w), MOVED_A);
  });
  await t.test('it cannot be told', async () => {
    const w = world();
    await raise(w);
    const real = sheetsClient.atomicWrite;
    sheetsClient.atomicWrite = async () => { const e = new Error('The service is currently unavailable'); e.code = 503; throw e; };
    let res;
    try { res = await apply(w); } finally { sheetsClient.atomicWrite = real; }
    assert.deepEqual([res.ok, res.message], [false, 'It is not known whether the sales of 6147 were moved to 6148 (The service is currently unavailable). Do not reject. Tap ✅ Approve again in a minute.']);
  });
});

test('the apply does not hang on its own locks', async () => {
  const w = world();
  await raise(w);
  const res = await Promise.race([
    apply(w),
    new Promise((_, reject) => { setTimeout(() => reject(new Error('the apply waited for itself (a nested lock)')), 5000).unref(); }),
  ]);
  assert.equal(res.ok, true, res.message);
});

test('the read-back tells every admin when a row is not as written', async () => {
  const w = world();
  await raise(w);
  const sheetsClient = src('repositories/sheetsClient');
  const real = sheetsClient.atomicWrite;
  sheetsClient.atomicWrite = async (ops) => { await real(ops); w.fake._store.get('Inventory')[5][0] = '9999'; };
  const sent = [];
  src('services/adminNotice').bind({ async sendMessage(id, text) { sent.push([String(id), text]); } });
  let res;
  try { res = await apply(w); } finally { sheetsClient.atomicWrite = real; src('services/adminNotice').bind(null); }
  assert.equal(res.ok, true, res.message);
  const alarm = sent.filter((s) => /^⚠️ Check the sales moved/.test(s[1]));
  assert.deepEqual(alarm.map((s) => s[0]).sort(), ['777', '888', '999']);
  assert.equal(alarm[0][1], '⚠️ Check the sales moved from 6147 to 6148 · R-4F72\nThe sheet does not read as it was written:\nrow 6: expected 6147, the sheet shows 9999\nNothing was undone by the bot.');
});

/* ── done once: the witnesses ────────────────────────────────────────── */

test('witnesses: each alone is enough; none before the write; a pair half exchanged is no witness', async () => {
  const w = world();
  const aj = await raise(w);
  const fresh0 = await w.inventoryRepository.getAll(true);
  assert.deepEqual(w.sm.witnesses({ aj, fresh: fresh0, moves: await w.movesRepo.getAllStrict(), requestId: '4F72-AAAA' }), { mark: false, history: false, rows: false, any: false });
  assert.equal((await apply(w)).ok, true);
  const fresh = await w.inventoryRepository.getAll(true);
  const moves = await w.movesRepo.getAllStrict();
  const done = JSON.parse(w.queueRows()[0][2]);
  assert.deepEqual(w.sm.witnesses({ aj: done, fresh, moves, requestId: '4F72-AAAA' }), { mark: true, history: true, rows: true, any: true });
  assert.equal(w.sm.witnesses({ aj: done, fresh: [], moves: [], requestId: '4F72-AAAA' }).any, true, 'the mark alone');
  assert.equal(w.sm.witnesses({ aj, fresh: [], moves, requestId: '4F72-AAAA' }).any, true, 'the history row alone');
  assert.equal(w.sm.witnesses({ aj, fresh, moves: [], requestId: '4F72-AAAA' }).any, true, 'the rows alone');
  assert.equal(w.sm.witnesses({ aj, fresh, moves, requestId: 'OTHER' }).history, false, 'another request\'s history row is no witness');
  // one pair put back by hand: half exchanged is no proof
  const half = fresh.map((r) => (r.rowIndex === 2 ? { ...r, packageNo: '6147' } : r));
  assert.equal(w.sm.witnesses({ aj, fresh: half, moves: [], requestId: '4F72-AAAA' }).rows, false);
  const shelfBack = fresh.map((r) => (r.rowIndex === 7 ? { ...r, packageNo: '6148' } : r));
  assert.equal(w.sm.witnesses({ aj, fresh: shelfBack, moves: [], requestId: '4F72-AAAA' }).rows, false);
  // a sold row now sold to another buyer is not this correction's row
  const resold = fresh.map((r) => (r.rowIndex === 3 ? { ...r, soldTo: 'Buyer Nine' } : r));
  assert.equal(w.sm.witnesses({ aj, fresh: resold, moves: [], requestId: '4F72-AAAA' }).rows, false);
  assert.equal(w.sm.witnesses({ aj: { ...aj, pairs: [] }, fresh, moves: [], requestId: '4F72-AAAA' }).rows, false, 'no stored pair is no proof');
});

test('rejectable: before the write yes; after it no, by the mark or by the history row; numbers changed by hand are put back first', async () => {
  const w = world();
  const aj = await raise(w);
  assert.deepEqual(await w.sm.rejectable({ requestId: '4F72-AAAA', aj }), { ok: true });
  assert.equal((await apply(w)).ok, true);
  const SAVED = 'this correction is already saved: an approval wrote it, and only the request stayed open. Tap ✅ Approve to close it.';
  const done = JSON.parse(w.queueRows()[0][2]);
  assert.deepEqual(await w.sm.rejectable({ requestId: '4F72-AAAA', aj: done }), { ok: false, message: SAVED });
  assert.deepEqual(await w.sm.rejectable({ requestId: '4F72-AAAA', aj }), { ok: false, message: SAVED }, 'the mark removed: the history row');
  const store = w.fake._store.get('BaleMovements');
  store.splice(0, store.length, ...store.filter((r) => r[9] !== 'salemove'));
  // the rows read exchanged, with no mark and no history row of this request: a change made by hand. A
  // rejection would leave the numbers exchanged with no history behind them: Approve records it, or the
  // numbers are put back first
  const BY_HAND = 'the sheet already shows the numbers of these sales exchanged, by hand. ✅ Approve records that change. To drop this request instead, put the two numbers back in the sheet as they were, then reject.';
  assert.deepEqual(await w.sm.rejectable({ requestId: '4F72-AAAA', aj }), { ok: false, message: BY_HAND }, 'both removed: the rows alone are a change made by hand');
  // the numbers put back as they were: the request may be rejected again
  for (const r of w.fake._store.get('Inventory').slice(1)) {
    const than = Number(r[5]);
    if (than <= 4) r[0] = r[0] === '6147' ? '6148' : '6147';
  }
  w.inventoryRepository.invalidateCache();
  assert.deepEqual(colA(w), ORIGINAL_A);
  assert.deepEqual(await w.sm.rejectable({ requestId: '4F72-AAAA', aj }), { ok: true }, 'put back: nothing is written, it may be rejected');
  const saved = w.movesRepo.getAllStrict;
  w.movesRepo.getAllStrict = async () => { throw new Error('quota'); };
  try {
    const r = await w.sm.rejectable({ requestId: '4F72-AAAA', aj });
    assert.equal(r.ok, false);
    assert.match(r.message, /could not be read to see whether this correction was saved \(quota\)\. Try again in a minute\.$/);
  } finally { w.movesRepo.getAllStrict = saved; }
});

test('a lost mark is put back by the next Approve, which writes nothing to stock', async () => {
  const w = world();
  await raise(w);
  assert.equal((await apply(w)).ok, true);
  const cell = JSON.parse(w.fake._store.get('ApprovalQueue')[1][2]);
  delete cell.apply;
  w.fake._store.get('ApprovalQueue')[1][2] = JSON.stringify(cell);
  const inv0 = JSON.stringify(w.invRows());
  const res = await apply(w, '4F72-AAAA', '999');
  assert.equal(res.ok, true, res.message);
  assert.equal(res.writtenBy, '', 'a restored mark names nobody');
  assert.equal(JSON.stringify(w.invRows()), inv0);
  assert.ok(JSON.parse(w.queueRows()[0][2]).apply.doneAt, 'the mark is put back');
});

/* ── numbers changed by hand while the request waits ─────────────────── */

/** Exchange column A of every pair in the sheet, the way a person would by hand. */
function exchangeByHand(w) {
  const rows = w.fake._store.get('Inventory');
  for (const r of rows.slice(1)) {
    const than = Number(r[5]);
    if (r[0] === '6147' && than <= 4) r[0] = '6148';
    else if (r[0] === '6148' && than <= 4) r[0] = '6147';
  }
  w.inventoryRepository.invalidateCache();
}

test('numbers exchanged by hand while the request waits: the approval records it (history, audit, mark) and writes no stock cell', async () => {
  const w = world();
  const aj = await raise(w);
  exchangeByHand(w);
  const inv0 = JSON.stringify(w.invRows());
  const fresh = await w.inventoryRepository.getAll(true);
  const moves = await w.movesRepo.getAllStrict();
  assert.deepEqual(w.sm.witnesses({ aj, fresh, moves, requestId: '4F72-AAAA' }), { mark: false, history: false, rows: true, any: true });
  // no approval wrote it, but the sheet shows it: a rejection is refused until the numbers are put back
  assert.equal((await w.sm.rejectable({ requestId: '4F72-AAAA', aj })).ok, false);
  // two different admins still stand behind what is recorded
  const own = await apply(w, '4F72-AAAA', '777');
  assert.deepEqual([own.ok, own.message], [false, 'Nothing was changed: a sale correction needs a second admin.']);
  assert.equal(w.moveRows().filter((r) => r[9] === 'salemove').length, 0);
  assert.equal(JSON.parse(w.queueRows()[0][2]).apply, undefined, 'no mark from a refused approval');
  const writes = [];
  const sheets = src('repositories/sheetsClient');
  const realWrite = sheets.atomicWrite;
  sheets.atomicWrite = async (ops) => { writes.push(ops); return realWrite.call(sheets, ops); };
  let res;
  try { res = await apply(w, '4F72-AAAA', '888'); } finally { sheets.atomicWrite = realWrite; }
  assert.equal(res.ok, true, res.message);
  assert.equal(res.note, '🧾 The sheet already showed the sales of 6147 on 6148: the numbers were changed by hand, not by this approval. The approval recorded it: the bale history, the audit line and this request now say so.');
  assert.equal(writes.length, 1, 'ONE write');
  assert.equal(JSON.stringify(w.invRows()), inv0, 'no stock cell is written');
  const sm = w.moveRows().filter((r) => r[9] === 'salemove');
  assert.deepEqual(sm.map((r) => [String(r[2]), r[10], r[11], r[12]]), [
    ['6147', 'sales to 6148 | 4t', 'approval:4F72-AAAA', 'YES'],
    ['6148', 'was 6147 @ Kano office', 'approval:4F72-AAAA', 'YES'],
  ]);
  const audit = w.auditRows();
  assert.equal(audit.length, 1);
  assert.equal(audit[0][1], 'move_bale_sales');
  assert.equal(JSON.parse(audit[0][2]).numbersChangedByHand, true);
  const mark = JSON.parse(w.queueRows()[0][2]).apply;
  assert.deepEqual([mark.by, mark.byHand, !!mark.doneAt, !!mark.token], ['888', true, true, true]);
  // the history now follows: the old sales of 6147 read as 6148's
  const after = await w.movesRepo.getAllStrict();
  const cur = src('services/baleRenumber').resolver(after);
  assert.deepEqual(after.filter((m) => m.kind === 'sale').map((m) => cur(m).baleNo), ['6148', '6148', '6148', '6148']);
  // recorded once: the next Approve finds the mark and writes nothing
  const again = await apply(w, '4F72-AAAA', '999');
  assert.equal(again.ok, true);
  assert.equal(again.note, '🧾 The numbers of these sales were changed by hand in the sheet (6147 to 6148), and an earlier approval recorded it. This tap closed the request and changed nothing again.');
  assert.equal(w.moveRows().filter((r) => r[9] === 'salemove').length, 2);
  // and it can no longer be rejected
  assert.equal((await w.sm.rejectable({ requestId: '4F72-AAAA', aj: JSON.parse(w.queueRows()[0][2]) })).ok, false);
});

test('numbers exchanged by hand AND something else changed: the same checks as an ordinary approval refuse, nothing is recorded', async (t) => {
  const NOTE = ' The sheet already shows the numbers of these sales exchanged, by hand, not by an approval: nothing was recorded.';
  const BACK = `${NOTE} Put the two numbers back in the sheet as they were, then reject this request. A new one shows the bales as they are now.`;
  /** The pair numbers exchanged by hand, then one more hand edit on each row. */
  const handed = (w, also) => {
    exchangeByHand(w);
    if (also) for (const r of w.fake._store.get('Inventory').slice(1)) also(r);
    w.inventoryRepository.invalidateCache();
  };
  // each row is named as the request stored it: rows 2 to 6 are 6147's, rows 7 to 11 are 6148's
  const cases = [
    ['every row of both bales swapped, not only the sold thans',
      (r) => { if (Number(r[5]) === 5) r[0] = r[0] === '6147' ? '6148' : '6147'; },
      'bale 6147 is not as it was when this was sent (than 5 is no longer on row 6).'],
    ['a paired shelf than sold since',
      (r) => { if (r[0] === '6147' && r[5] === '1') { r[7] = 'sold'; r[11] = 'Buyer Two'; r[12] = '2026-12-19'; } },
      'bale 6148 is not as it was when this was sent (than 1 on row 7 changed).'],
    ['a paired shelf than on the road',
      (r) => { if (r[0] === '6147' && r[5] === '2') r[7] = 'in_transit'; },
      'bale 6148 is not as it was when this was sent (than 2 on row 8 changed).'],
    ['a paired shelf than in another store',
      (r) => { if (r[0] === '6147' && r[5] === '3') r[8] = 'Lagos'; },
      'bale 6148 is not as it was when this was sent (than 3 on row 9 changed).'],
    ['the than of R that has no partner sold since',
      (r) => { if (r[0] === '6148' && r[5] === '5') { r[7] = 'sold'; r[11] = 'Buyer Two'; r[12] = '2026-12-19'; } },
      'bale 6148 is not as it was when this was sent (than 5 on row 11 changed).'],
    ['the sold thans moved to another store',
      (r) => { if (r[7] === 'sold') r[8] = 'Lagos'; },
      'bale 6147 is not as it was when this was sent (than 1 on row 2 changed).'],
    ['another design on a than outside the pairs',
      (r) => { if (r[0] === '6148' && r[5] === '5') r[3] = '9999'; },
      'bale 6148 is not as it was when this was sent (another bale carries its number now).'],
  ];
  for (const [name, also, why] of cases) {
    await t.test(name, async () => {
      const w = world();
      await raise(w);
      handed(w, also);
      await refusesUntouched(w, null, `Nothing was changed: ${why}${BACK}`);
      assert.equal(w.moveRows().filter((r) => r[9] === 'salemove').length, 0, 'no history row');
      assert.equal(JSON.parse(w.queueRows()[0][2]).apply, undefined, 'no mark');
    });
  }
  await t.test('an open transfer names a bale: it waits, and says the numbers were changed by hand', async () => {
    const w = world();
    await raise(w);
    handed(w);
    w.fake._store.get('ApprovalQueue').push(['TRF1-1', '4242', JSON.stringify({ action: 'transfer_stock', packageNos: ['6148'], bales: ['6148'], stage: 'requested', fromWarehouse: 'Kano office', toWarehouse: 'Lagos' }), '', 'pending', '2026-12-20T11:00:00.000Z', '', '']);
    const res = await refusesUntouched(w, null, /^Nothing was changed: transfer R-TRF1 is open and names bale 6148\..* Then tap ✅ Approve here again\. The sheet already shows the numbers of these sales exchanged, by hand, not by an approval: nothing was recorded\.$/);
    assert.equal(res.code, 'transfer');
  });
  await t.test('a waiting request names a bale: neither can be approved first, and this one cannot be rejected as it stands', async () => {
    const w = world();
    const aj = await raise(w);
    handed(w);
    w.fake._store.get('ApprovalQueue').push(['9BF6-1', '4242', JSON.stringify({ action: 'sale_bundle', warehouse: 'Kano office', items: [{ packageNo: '6148', thanNo: 5 }] }), '', 'pending', '', '', '']);
    await refusesUntouched(w, null, `Nothing was changed: request R-9BF6 (sale bale) is waiting and names bale 6148. Neither can be approved while the other waits. Reject R-9BF6 (it can be raised again afterwards), then tap ✅ Approve here again.${NOTE}`);
    assert.equal((await w.sm.rejectable({ requestId: '4F72-AAAA', aj })).ok, false);
  });
  await t.test('the person who asked is no longer an admin: the sentence names the way out that works (a rejection is refused as it stands)', async () => {
    const w = world();
    const aj = await raise(w);
    handed(w);
    await refusesUntouched(w, null,
      `Nothing was changed: the person who asked for this correction is not on the bot's own admin list (Railway ADMIN_IDS).${NOTE} Put the two numbers back in the sheet as they were, then reject this request; an admin on that list raises it again.`,
      '888', '4242');
    assert.equal((await w.sm.rejectable({ requestId: '4F72-AAAA', aj })).ok, false);
    // not by hand, the sentence is the ordinary one
    const w2 = world();
    await raise(w2);
    await refusesUntouched(w2, null, 'Nothing was changed: the person who asked for this correction is not on the bot\'s own admin list (Railway ADMIN_IDS). Reject this request; an admin on that list raises it again.', '888', '4242');
  });
  await t.test('a number typed by hand in another form (06148 beside 6148) is not recorded: one bale in two forms', async () => {
    const w = world();
    await raise(w);
    // the pair numbers exchanged by hand, the sold rows typed with a leading zero
    for (const r of w.fake._store.get('Inventory').slice(1)) {
      const than = Number(r[5]);
      if (r[0] === '6147' && than <= 4) r[0] = '06148';
      else if (r[0] === '6148' && than <= 4) r[0] = '6147';
    }
    w.inventoryRepository.invalidateCache();
    const res = await refusesUntouched(w, null, /^Nothing was changed: the number of bale 6148 is stored in two forms on the sheet \(rows [\d, ]+\)\. Make them the same in the sheet first\. Then tap ✅ Approve here again\. The sheet already shows the numbers of these sales exchanged, by hand, not by an approval: nothing was recorded\.$/);
    assert.ok(res);
    // made one form, the same approval records it
    for (const r of w.fake._store.get('Inventory').slice(1)) if (r[0] === '06148') r[0] = '6148';
    w.inventoryRepository.invalidateCache();
    assert.equal((await apply(w)).ok, true);
  });
  await t.test('an empty row inside the stock stops it like any approval', async () => {
    const w = world();
    await raise(w);
    handed(w);
    // Below both bales, with stock under it: the rows of the pair keep their place, so this IS the by-hand path.
    const rows = w.fake._store.get('Inventory');
    rows.push(new Array(INV_HEADER.length).fill(''));
    rows.push(inv('6150', 1, 30));
    w.inventoryRepository.invalidateCache();
    const before = snapshot(w);
    const res = await apply(w);
    assert.equal(res.ok, false);
    assert.equal(res.message, 'Nothing was changed: row 12 of the Inventory sheet is empty, with stock below it. Remove that empty row in the sheet, then tap ✅ Approve again.');
    assert.equal(snapshot(w), before);
  });
  await t.test('with nothing else changed it is recorded (the clean case stands)', async () => {
    const w = world();
    await raise(w);
    handed(w);
    const res = await apply(w);
    assert.equal(res.ok, true, res.message);
    assert.equal(w.moveRows().filter((r) => r[9] === 'salemove').length, 2);
    assert.equal(JSON.parse(w.queueRows()[0][2]).apply.byHand, true);
  });
});

test('numbers exchanged by hand: a record whose answer is lost says what is in doubt, and the retry still says by hand', async () => {
  const w = world();
  await raise(w);
  exchangeByHand(w);
  const inv0 = JSON.stringify(w.invRows());
  const sheets = src('repositories/sheetsClient');
  const realWrite = sheets.atomicWrite;
  const realGet = w.queueRepo.getByRequestId;
  // the write lands, its answer is lost, and the request cannot be read back
  sheets.atomicWrite = async (ops) => { await realWrite.call(sheets, ops); throw new Error('socket hang up'); };
  w.queueRepo.getByRequestId = async () => { throw new Error('read failed'); };
  let first;
  try { first = await apply(w); } finally { sheets.atomicWrite = realWrite; w.queueRepo.getByRequestId = realGet; }
  assert.deepEqual([first.ok, first.message], [false, 'It is not known whether the change made by hand (6147 to 6148) was recorded (socket hang up). Do not reject. Tap ✅ Approve again in a minute.']);
  assert.equal(JSON.stringify(w.invRows()), inv0, 'no stock cell was written');
  // the next Approve finds the mark: it closes, writes nothing again, and still says the numbers were changed by hand
  const sent = [];
  const notice = src('services/adminNotice');
  const realTell = notice.tell;
  notice.tell = async (text) => { sent.push(text); };
  try {
    const again = await apply(w, '4F72-AAAA', '999');
    assert.equal(again.ok, true, again.message);
    assert.equal(again.note, '🧾 The numbers of these sales were changed by hand in the sheet (6147 to 6148), and an earlier approval recorded it. This tap closed the request and changed nothing again.');
    assert.equal(again.writtenBy, '888');
    assert.equal(w.moveRows().filter((r) => r[9] === 'salemove').length, 2, 'the history was written once');
    await again.afterClosed();
  } finally { notice.tell = realTell; }
  assert.equal(sent.length, 1);
  assert.equal(sent[0].split('\n').pop(), 'The numbers were changed by hand before the approval, which recorded it.');
  // an ordinary correction closed on a retry says nothing of the kind
  const w2 = world();
  await raise(w2);
  assert.equal((await apply(w2)).ok, true);
  const plain = await apply(w2, '4F72-AAAA', '999');
  assert.equal(plain.note, '🧾 The sales of 6147 were already moved to 6148 by an earlier approval. This tap closed the request and changed nothing again.');
});

test('numbers exchanged by hand: the admins\' notice says so, the store\'s line is unchanged', () => {
  const { sm } = world();
  const aj = { a: { packageNo: '6147', rows: [] }, b: { packageNo: '6148', rows: [] }, pairs: [], warehouse: 'Kano office' };
  const plain = sm.adminText(aj, { requestId: '4f72aaaa-0000-4000-8000-000000000001', askName: 'Krishna', appName: 'Musa' });
  const hand = sm.adminText(aj, { requestId: '4f72aaaa-0000-4000-8000-000000000001', askName: 'Krishna', appName: 'Musa', byHand: true });
  assert.ok(!plain.includes('by hand'));
  assert.equal(hand.split('\n').pop(), 'The numbers were changed by hand before the approval, which recorded it.');
  assert.deepEqual(hand.split('\n').slice(0, -1), plain.split('\n'));
});

/* ── the history after the write, and the undo ───────────────────────── */

test('after the write: W\'s old sale rows read as R\'s, its other rows as W\'s; one Current row per bale', async () => {
  const w = world();
  await raise(w);
  assert.equal((await apply(w)).ok, true);
  const moves = await w.movesRepo.getAllStrict();
  const cur = src('services/baleRenumber').resolver(moves);
  assert.deepEqual(moves.map((m) => [m.kind, cur(m).baleNo]), [
    ['receive', '6147'], ['receive', '6148'],
    ['sale', '6148'], ['sale', '6148'], ['sale', '6148'], ['sale', '6148'],
    ['salemove', '6147'], ['salemove', '6148'],
  ]);
  const sentinel = src('services/consistencySentinel')._internals;
  assert.deepEqual(sentinel.checkCurrentFlags({ movements: moves, now: Date.now() + 10 * 24 * 3600 * 1000 }), []);
});

test('the history plan: Current comes down by exact identity; a row written with an empty container keeps its flag', async () => {
  const w = world({ moves: [
    move('6147', 'receive', { current: true }),
    move('6148', 'receive', { batch: '', current: true }),
    move('6147', 'receive', { batch: 'Jul26', current: true }),
    move('6147', 'receive', { design: '9999', current: true }),
    move('6147', 'sale', { at: '2026-02-27T10:00:00.000Z', to: 'sold @ Kano office' }),
  ] });
  const aj = await raise(w);
  const moves = await w.movesRepo.getAllStrict();
  const plan = w.sm._internals.historyPlan({ aj, moves, requestId: 'X', now: '2026-12-20T12:00:00.000Z', today: '2026-12-20' });
  assert.equal(plan.cleared, 1, 'only 6147 · 9043-B · Feb26');
  assert.deepEqual(plan.ops[0], { sheet: 'BaleMovements', row: 2, col: 13, values: [['']] });
  assert.equal(plan.rows, 2);
  assert.deepEqual(plan.ops[1].append.map((r) => [r[2], r[9], r[10], r[12]]), [[6147, 'salemove', 'sales to 6148 | 4t', 'YES'], [6148, 'salemove', 'was 6147 @ Kano office', 'YES']]);
});

test('the history plan: a row that reads as W\'s or R\'s through an earlier correction loses its flag too', async () => {
  // 6148 was 6100 until a number correction; its current row is the correction row, an older one still flagged under 6100
  const w = world({ moves: [
    ...HISTORY().map((r) => { r[12] = ''; return r; }),
    move('6100', 'receive', { at: '2026-01-10T09:00:00.000Z', current: true }),
    move('6148', 'renumber', { at: '2026-01-20T09:00:00.000Z', ref: 'was 6100', current: true }),
  ] });
  const aj = await raise(w);
  const moves = await w.movesRepo.getAllStrict();
  const plan = w.sm._internals.historyPlan({ aj, moves, requestId: 'X', now: '2026-12-20T12:00:00.000Z', today: '2026-12-20' });
  assert.deepEqual(plan.ops.slice(0, -1).map((o) => o.row).sort((x, y) => x - y), [8, 9]);
});

test('the undo: the same door typed the other way puts every cell back but updated-at; the history reads the old sales as W\'s again; then the move a third time', async () => {
  const w = world();
  const start = w.invRows().map((r) => [...r]);
  await raise(w, 'AAAA-1');
  assert.equal((await apply(w, 'AAAA-1')).ok, true);
  close(w, 'AAAA-1');
  // now 6148 holds the sales and 6147 is whole: typed "6148 to 6147"
  await raise(w, 'BBBB-2', '888', '6147', '6148');
  const back = await apply(w, 'BBBB-2', '777', '888');
  assert.equal(back.ok, true, back.message);
  assert.equal(back.note, '🧾 The sales of 6148 are now on 6147.\n6147 · 4 thans sold · 1 on the shelf\n6148 · 5 thans on the shelf · 150 yd');
  close(w, 'BBBB-2');
  assert.deepEqual(colA(w), ORIGINAL_A);
  assert.deepEqual(w.invRows().map((r) => r.filter((_, i) => i !== 15)), start.map((r) => r.filter((_, i) => i !== 15)));
  let moves = await w.movesRepo.getAllStrict();
  let cur = src('services/baleRenumber').resolver(moves);
  assert.deepEqual(moves.filter((m) => m.kind === 'sale').map((m) => cur(m).baleNo), ['6147', '6147', '6147', '6147']);
  const sentinel = src('services/consistencySentinel')._internals;
  const later = Date.now() + 10 * 24 * 3600 * 1000;
  assert.deepEqual(sentinel.checkCurrentFlags({ movements: moves, now: later }), []);
  // a third time
  await raise(w, 'CCCC-3');
  const third = await apply(w, 'CCCC-3');
  assert.equal(third.ok, true, third.message);
  assert.deepEqual(colA(w), MOVED_A);
  moves = await w.movesRepo.getAllStrict();
  cur = src('services/baleRenumber').resolver(moves);
  assert.deepEqual(moves.filter((m) => m.kind === 'sale').map((m) => cur(m).baleNo), ['6148', '6148', '6148', '6148']);
  assert.deepEqual(moves.filter((m) => m.kind === 'receive').map((m) => cur(m).baleNo), ['6147', '6148']);
  assert.deepEqual(sentinel.checkCurrentFlags({ movements: moves, now: later }), []);
});

test('once written, the same line typed again is the reversed pair: it says which way to type it', async () => {
  const w = world();
  await raise(w);
  assert.equal((await apply(w)).ok, true);
  close(w, '4F72-AAAA');
  assert.deepEqual(await judged(w), { ok: false, code: 'reverse', other: '6148', rows: [2, 3, 4, 5, 11], line: 'Nothing of 6147 was sold.\nThe sold thans are on 6148: type 6148 to 6147.' });
});

/* ── afterClosed ─────────────────────────────────────────────────────── */

test('afterClosed: every admin but the asker and the approver is told; the store\'s people get their own message', async () => {
  const w = world();
  await raise(w);
  const res = await apply(w);
  assert.equal(res.ok, true, res.message);
  const sent = [];
  src('services/adminNotice').bind({ async sendMessage(id, text) { sent.push([String(id), text]); } });
  usersRepository.getAll = async () => [
    { user_id: '31', name: 'Abdul', status: 'active', department: 'Dispatch', warehouses: ['Kano office'] },
    { user_id: '32', name: 'Sani', status: 'active', department: 'Warehouse', warehouses: ['Lagos'] },
    { user_id: '888', name: 'Musa', status: 'active', department: 'Dispatch', warehouses: ['Kano office'] },
  ];
  try { await res.afterClosed(); } finally {
    usersRepository.getAll = async () => [];
    src('services/adminNotice').bind(null);
  }
  assert.deepEqual(sent.map((s) => s[0]), ['999', '31']);
  assert.equal(sent[0][1], '🧾 Sales of 6147 are now on 6148 · R-4F72\nAsked by Krishna · approved by Musa\n4 thans · Buyer One 1 · Buyer Two 3');
  assert.equal(sent[1][1], '📦 9043-B shade 9 · Kano office\nBale 6147 is whole: 5 thans.\nBale 6148 is the opened one: 1 than left.');
});

test('afterClosed after a closing tap: the closer is named and not told, the writer is named as approver', async () => {
  const w = world();
  await raise(w);
  assert.equal((await apply(w)).ok, true);
  const res = await apply(w, '4F72-AAAA', '999');
  const sent = [];
  src('services/adminNotice').bind({ async sendMessage(id, text) { sent.push([String(id), text]); } });
  try { await res.afterClosed(); } finally { src('services/adminNotice').bind(null); }
  assert.deepEqual(sent.map((s) => s[0]), ['888']);
  assert.equal(sent[0][1].split('\n')[1], 'Asked by Krishna · approved by Musa · closed by Office');
});
