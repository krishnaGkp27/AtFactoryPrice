'use strict';

/**
 * EDB-2 review — ↩️ Revert this sale after a ✏️ Edit Bale number correction.
 *
 * A decided sale names the bale by the number it carried on the day. Since
 * EDB-2 that number may have been corrected — and then freed and given to
 * another bale. The revert (inventoryService.revertSaleBundle, driven here
 * on fake sheets) must put back exactly the goods of ITS sale:
 *
 *   (i)   the corrected bale's own sale reverts in full;
 *   (ii)  a store-scoped correction: the OTHER same-identity bale's sale
 *         reverts that bale, never the corrected one;
 *   (iii) a sale older than the movement log, its number corrected and then
 *         given to a new bale sold to someone else: the other customer's
 *         bale is never un-sold;
 *   (iv)  finding 13 — two bales P / Q of one design and number, P
 *         corrected: Q's revert un-sells Q;
 *   (v)   an unreadable history: refused, nothing written;
 *   (vi)  a sale whose numbers were never corrected reverts exactly as
 *         before (returnPackage for a package item).
 *
 * Plus the ✏️ Edit Bale approve reply (contract C5): the whole bale's count,
 * and the wording of a run finished on a later approval.
 */

process.env.ADMIN_IDS = '777,888';

const path = require('path');
const test = require('node:test');
const assert = require('node:assert/strict');

const { createFakeSheets } = require('../helpers/fakeSheets');
const { installFakeSheets, SRC } = require('../helpers/controllerHarness');

const inventoryService = require(path.join(SRC, 'services/inventoryService'));
const inventoryRepository = require(path.join(SRC, 'repositories/inventoryRepository'));
const baleMovementsRepository = require(path.join(SRC, 'repositories/baleMovementsRepository'));
const customersRepository = require(path.join(SRC, 'repositories/customersRepository'));
const auditLogRepository = require(path.join(SRC, 'repositories/auditLogRepository'));
const accountingService = require(path.join(SRC, 'services/accountingService'));
const stockEngine = require(path.join(SRC, 'services/stockEngine'));

const HEADER = ['PackageNo', 'Indent', 'CSNo', 'Design', 'Shade', 'ThanNo', 'Yards', 'Status', 'Warehouse',
  'PricePerYard', 'DateReceived', 'SoldTo', 'SoldDate', 'NetMtrs', 'NetWeight', 'UpdatedAt',
  'ProductType', 'bale_uid', 'addedAt', 'grn_id', 'bin_location', 'arrival_batch', 'design_category'];
const MOVE_HEADER = ['Timestamp', 'MovedOn', 'BaleNo', 'Design', 'Shade', 'Container', 'Thans', 'FromState', 'ToState', 'Kind', 'Ref', 'User', 'Current'];
const QUEUE_HEADER = ['requestId', 'user', 'actionJSON', 'riskReason', 'status', 'createdAt', 'resolvedAt'];

/** One Inventory row = one than. */
function than(pkg, n, { status = 'sold', wh = 'IDUMOTA', soldTo = '', soldDate = '', design = '9006', batch = 'Mar26', recv = '2026-03-01' } = {}) {
  return [pkg, '', '', design, '3', String(n), '30', status, wh, '1500', recv, soldTo, soldDate,
    '', '', '', 'fabric', `U-${pkg}-${wh[0]}-${batch}-${n}`, recv, '', '', batch, ''];
}
/** One BaleMovements row. */
function mv(ts, pkg, kind, ref, { wh = 'IDUMOTA', design = '9006', batch = 'Mar26', thans = '2', from, to, current = '' } = {}) {
  const fromState = from || (kind === 'sale' ? `available @ ${wh}` : `sold @ ${wh}`);
  const toState = to || (kind === 'sale' ? `sold @ ${wh}` : fromState);
  return [ts, ts.slice(0, 10), pkg, design, '3', batch, thans, fromState, toState, kind, ref, '777', current];
}
/** One decided sale on the ApprovalQueue. */
function sale(id, aj, at) {
  return [id, '4242', JSON.stringify({ action: 'sale_bundle', ...aj }), 'sale', 'approved', at, at];
}

let restore = null;
let booked = [];
function sheetsWith(init) {
  if (restore) restore();
  const fake = createFakeSheets({ ApprovalQueue: [QUEUE_HEADER], ...init });
  restore = installFakeSheets(fake);
  inventoryRepository.invalidateCache();
  booked = [];
  return fake;
}
const inv = (fake) => fake._store.get('Inventory').slice(1);
const row = (fake, pkg, n, wh) => inv(fake).find((r) => String(r[0]) === pkg && String(r[5]) === String(n) && (!wh || r[8] === wh));

customersRepository.getAll = async () => [
  { customer_id: 'C-ABBA', name: 'ABBA', status: 'Active', aliases: ['Abba Stores'] },
  { customer_id: 'C-CJE', name: 'CJE', status: 'Active', aliases: [] },
  { customer_id: 'C-MUSA', name: 'MUSA', status: 'Active', aliases: [] },
];
auditLogRepository.append = async () => {};
accountingService.recordReturn = async (x) => { booked.push(x); };

test.after(() => { if (restore) restore(); });

test('(i) the corrected bale\'s own sale reverts in full, under the number it carries now', async () => {
  const fake = sheetsWith({
    Inventory: [HEADER, than('6016', 1, { soldTo: 'Abba Stores', soldDate: '2026-08-10' }), than('6016', 2, { soldTo: 'ABBA', soldDate: '2026-08-10' })],
    BaleMovements: [MOVE_HEADER,
      mv('2026-08-10T10:00:00.000Z', '6061', 'sale', 'ABBA'),
      mv('2026-12-03T09:00:00.000Z', '6016', 'renumber', 'was 6061', { current: 'YES' })],
    ApprovalQueue: [QUEUE_HEADER, sale('R-A', { customer: 'ABBA', warehouse: 'IDUMOTA', salesDate: '2026-08-10',
      items: [{ type: 'package', packageNo: '6061', warehouse: 'IDUMOTA' }] }, '2026-08-10T10:00:00.000Z')],
  });
  const out = await inventoryService.revertSaleBundle('R-A', '888');
  assert.deepEqual(out, { ok: true, revertedThans: 2, stores: ['IDUMOTA'] });
  assert.equal(row(fake, '6016', 1)[7], 'available', 'an alias spelling is this customer');
  assert.equal(row(fake, '6016', 2)[7], 'available');
  assert.deepEqual(booked.map((b) => [b.customer, b.yards]), [['ABBA', 60]]);
});

test('(ii) a store-scoped correction: the other bale\'s sale reverts the other bale, never the corrected one', async () => {
  const fake = sheetsWith({
    Inventory: [HEADER,
      // The corrected bale (IDUMOTA, now 6016), sold to ABBA.
      than('6016', 1, { soldTo: 'ABBA', soldDate: '2026-08-10' }), than('6016', 2, { soldTo: 'ABBA', soldDate: '2026-08-10' }),
      // The other bale keeps 6061 in Kano office, sold to CJE.
      than('6061', 1, { wh: 'Kano office', soldTo: 'CJE', soldDate: '2026-09-01', recv: '2026-03-20' }),
      than('6061', 2, { wh: 'Kano office', soldTo: 'CJE', soldDate: '2026-09-01', recv: '2026-03-20' }),
      than('7000', 1, { wh: 'Kano office', soldTo: 'CJE', soldDate: '2026-09-01' })],
    BaleMovements: [MOVE_HEADER,
      mv('2026-08-10T10:00:00.000Z', '6061', 'sale', 'ABBA'),
      mv('2026-09-01T10:00:00.000Z', '6061', 'sale', 'CJE', { wh: 'Kano office', current: 'YES' }),
      mv('2026-09-01T10:00:00.000Z', '7000', 'sale', 'CJE', { wh: 'Kano office', thans: '1', current: 'YES' }),
      mv('2026-12-03T09:00:00.000Z', '6016', 'renumber', 'was 6061 @ IDUMOTA', { current: 'YES' })],
    ApprovalQueue: [QUEUE_HEADER, sale('R-Y', { customer: 'CJE', warehouse: 'Kano office', salesDate: '2026-09-01',
      items: [{ type: 'package', packageNo: '6061', warehouse: 'Kano office' }, { type: 'package', packageNo: '7000', warehouse: 'Kano office' }] },
    '2026-09-01T10:00:00.000Z')],
  });
  const out = await inventoryService.revertSaleBundle('R-Y', '888');
  assert.deepEqual(out, { ok: true, revertedThans: 3, stores: ['Kano office'] });
  assert.equal(row(fake, '6061', 1, 'Kano office')[7], 'available');
  assert.equal(row(fake, '6061', 2, 'Kano office')[7], 'available');
  assert.equal(row(fake, '7000', 1)[7], 'available');
  assert.ok(inv(fake).filter((r) => r[0] === '6016').every((r) => r[7] === 'sold' && r[11] === 'ABBA'), 'the corrected bale is untouched');
});

test('(iii) a pre-log sale whose number was corrected and then given to another customer\'s bale: that bale is never un-sold', async () => {
  const init = () => ({
    Inventory: [HEADER,
      // A: sold to ABBA on 20-Jul (before the movement log), corrected 6061 → 6016.
      than('6016', 1, { soldTo: 'ABBA', soldDate: '2026-07-20' }), than('6016', 2, { soldTo: 'ABBA', soldDate: '2026-07-20' }),
      // The freed 6061, a new 44200 bale from Dec26, sold to MUSA.
      than('6061', 1, { design: '44200', batch: 'Dec26', soldTo: 'MUSA', soldDate: '2026-12-02', recv: '2026-12-01' }),
      than('6061', 2, { design: '44200', batch: 'Dec26', soldTo: 'MUSA', soldDate: '2026-12-02', recv: '2026-12-01' })],
    BaleMovements: [MOVE_HEADER,
      mv('2026-12-01T09:00:00.000Z', '6016', 'renumber', 'was 6061', { current: 'YES' }),
      mv('2026-12-02T10:00:00.000Z', '6061', 'sale', 'MUSA', { design: '44200', batch: 'Dec26', current: 'YES' })],
    ApprovalQueue: [QUEUE_HEADER, sale('R-OLD', { customer: 'ABBA', warehouse: 'IDUMOTA', salesDate: '2026-07-20',
      items: [{ type: 'package', packageNo: '6061', warehouse: 'IDUMOTA' }] }, '2026-07-20T10:00:00.000Z')],
  });
  const fake = sheetsWith(init());
  const out = await inventoryService.revertSaleBundle('R-OLD', '888');
  assert.deepEqual(out, { ok: true, revertedThans: 2, stores: ['IDUMOTA'] });
  assert.ok(inv(fake).filter((r) => r[0] === '6061').every((r) => r[7] === 'sold' && r[11] === 'MUSA'), 'MUSA\'s bale stays sold to MUSA');
  assert.ok(inv(fake).filter((r) => r[0] === '6016').every((r) => r[7] === 'available'), 'ABBA\'s goods, now 6016, are put back');
  assert.deepEqual(booked.map((b) => b.customer), ['ABBA']);

  // The same, but ABBA's goods were returned since: nothing of ABBA's is
  // found under any number — skipped, MUSA untouched, nothing booked.
  const gone = init();
  gone.Inventory = gone.Inventory.map((r, i) => (i && r[0] === '6016' ? [...r.slice(0, 7), 'available', r[8], r[9], r[10], '', '', ...r.slice(13)] : r));
  const fake2 = sheetsWith(gone);
  const out2 = await inventoryService.revertSaleBundle('R-OLD', '888');
  // Review 3, finding 4: the refusal names what it looked for.
  assert.deepEqual(out2, { ok: false, message: 'Nothing was reverted: 6061 (not found sold to ABBA).' });
  assert.ok(inv(fake2).filter((r) => r[0] === '6061').every((r) => r[7] === 'sold' && r[11] === 'MUSA'));
  assert.deepEqual(booked, []);
});

test('(iii-b) a revert that skips a corrected item says so on the approving admin\'s reply', async () => {
  const fake = sheetsWith({
    Inventory: [HEADER,
      than('6061', 1, { design: '44200', batch: 'Dec26', soldTo: 'MUSA', soldDate: '2026-12-02' }),
      than('8000', 1, { soldTo: 'ABBA', soldDate: '2026-07-20' })],
    BaleMovements: [MOVE_HEADER,
      mv('2026-12-01T09:00:00.000Z', '6016', 'renumber', 'was 6061', { current: 'YES' }),
      mv('2026-12-02T10:00:00.000Z', '6061', 'sale', 'MUSA', { design: '44200', batch: 'Dec26', current: 'YES' })],
    ApprovalQueue: [QUEUE_HEADER,
      sale('R-OLD2', { customer: 'ABBA', warehouse: 'IDUMOTA', salesDate: '2026-07-20',
        items: [{ type: 'package', packageNo: '6061', warehouse: 'IDUMOTA' }, { type: 'than', packageNo: '8000', thanNo: 1, warehouse: 'IDUMOTA' }] },
      '2026-07-20T10:00:00.000Z'),
      ['R-REV', '4242', JSON.stringify({ action: 'revert_sale_bundle', saleRefId: 'R-OLD2', customer: 'ABBA' }), 'revert', 'pending',
        '2026-12-03T10:00:00.000Z', '']],
  });
  const direct = await inventoryService.revertSaleBundle('R-OLD2', '888');
  assert.deepEqual(direct, { ok: true, revertedThans: 1, stores: ['IDUMOTA'], skipped: ['6061 (not found sold to ABBA)'], customer: 'ABBA' });
  assert.equal(row(fake, '6061', 1)[7], 'sold', 'MUSA\'s bale stays sold');
  // Through the executor: the approving admin is told.
  row(fake, '8000', 1)[7] = 'sold'; row(fake, '8000', 1)[11] = 'ABBA';
  inventoryRepository.invalidateCache();
  const res = await inventoryService.executeApprovedAction('R-REV', '888');
  assert.equal(res.ok, true, JSON.stringify(res));
  assert.equal(res.creditNote, '⚠️ Left as they are: 6061 (not found sold to ABBA).');
});

test('(iii-c) review 2, finding 12: the same customer bought the corrected bale AND the freed number\'s new bale — each revert returns its own', async () => {
  const init = () => ({
    Inventory: [HEADER,
      // July: 9006 | 6061 | Mar26 sold to ABBA before the movement log, corrected to 6016 on 01-Dec.
      than('6016', 1, { soldTo: 'ABBA', soldDate: '2026-07-20' }), than('6016', 2, { soldTo: 'ABBA', soldDate: '2026-07-20' }),
      // December: a new 44200 bale takes the freed 6061 and ABBA buys it too.
      than('6061', 1, { design: '44200', batch: 'Dec26', soldTo: 'ABBA', soldDate: '2026-12-02', recv: '2026-12-01' }),
      than('6061', 2, { design: '44200', batch: 'Dec26', soldTo: 'ABBA', soldDate: '2026-12-02', recv: '2026-12-01' })],
    BaleMovements: [MOVE_HEADER,
      mv('2026-12-01T09:00:00.000Z', '6016', 'renumber', 'was 6061', { current: 'YES' }),
      mv('2026-12-02T10:00:00.000Z', '6061', 'sale', 'ABBA', { design: '44200', batch: 'Dec26', current: 'YES' })],
    ApprovalQueue: [QUEUE_HEADER,
      sale('R-OLD', { customer: 'ABBA', warehouse: 'IDUMOTA', salesDate: '2026-07-20',
        items: [{ type: 'package', packageNo: '6061', warehouse: 'IDUMOTA' }] }, '2026-07-20T10:00:00.000Z'),
      sale('R-NEW', { customer: 'ABBA', warehouse: 'IDUMOTA', salesDate: '2026-12-02',
        items: [{ type: 'package', packageNo: '6061', warehouse: 'IDUMOTA' }] }, '2026-12-02T10:00:00.000Z')],
  });
  const fake = sheetsWith(init());
  assert.deepEqual(await inventoryService.revertSaleBundle('R-OLD', '888'), { ok: true, revertedThans: 2, stores: ['IDUMOTA'] });
  assert.ok(inv(fake).filter((r) => r[0] === '6016').every((r) => r[7] === 'available'), 'the July goods, now 6016, are put back');
  assert.ok(inv(fake).filter((r) => r[0] === '6061').every((r) => r[7] === 'sold' && r[11] === 'ABBA'), 'the December bale stays sold');
  assert.deepEqual(booked.map((b) => [b.customer, b.design, b.yards]), [['ABBA', '9006', 60]]);

  const fake2 = sheetsWith(init());
  assert.deepEqual(await inventoryService.revertSaleBundle('R-NEW', '888'), { ok: true, revertedThans: 2, stores: ['IDUMOTA'] });
  assert.ok(inv(fake2).filter((r) => r[0] === '6061').every((r) => r[7] === 'available'), 'the December bale is put back');
  assert.ok(inv(fake2).filter((r) => r[0] === '6016').every((r) => r[7] === 'sold' && r[11] === 'ABBA'), 'the July goods stay sold');
  assert.deepEqual(booked.map((b) => [b.customer, b.design, b.yards]), [['ABBA', '44200', 60]]);
});

test('(iii-d) review 2, finding 9: a bundle item\'s own bale_uid decides, not the numbers', async () => {
  // X = 9006 | 6061 | Mar26 (corrected to 6016) and Y = 9006 | 6061 | Jul26 in
  // one store, than 3 of each sold to ABBA the same day in two sales.
  const init = () => ({
    Inventory: [HEADER,
      than('6016', 3, { soldTo: 'ABBA', soldDate: '2026-11-20' }),
      than('6061', 3, { batch: 'Jul26', soldTo: 'ABBA', soldDate: '2026-11-20', recv: '2026-07-12' }),
      // A legacy package item whose uid names one than of its bale.
      than('7100', 1, { soldTo: 'ABBA', soldDate: '2026-11-20' }), than('7100', 2, { soldTo: 'ABBA', soldDate: '2026-11-20' }),
      than('7100', 3, { soldTo: 'CJE', soldDate: '2026-11-21' })],
    BaleMovements: [MOVE_HEADER,
      mv('2026-11-20T09:00:00.000Z', '6061', 'sale', 'ABBA', { thans: '1' }),
      mv('2026-11-20T15:00:00.000Z', '6061', 'sale', 'ABBA', { thans: '1', batch: 'Jul26', current: 'YES' }),
      mv('2026-11-20T09:00:00.000Z', '7100', 'sale', 'ABBA'),
      mv('2026-12-01T09:00:00.000Z', '7001', 'renumber', 'was 7100 @ Lagos', { wh: 'Lagos', current: 'YES' }),
      mv('2026-12-03T09:00:00.000Z', '6016', 'renumber', 'was 6061 @ IDUMOTA', { current: 'YES' })],
    ApprovalQueue: [QUEUE_HEADER,
      sale('R-S1', { customer: 'ABBA', warehouse: 'IDUMOTA', salesDate: '2026-11-20',
        items: [{ type: 'than', packageNo: '6061', thanNo: 3, baleUid: 'U-6016-I-Mar26-3', design: '9006' }] }, '2026-11-20T09:00:00.000Z'),
      sale('R-S3', { customer: 'ABBA', warehouse: 'IDUMOTA', salesDate: '2026-11-20',
        items: [{ type: 'package', packageNo: '7100', baleUid: 'U-7100-I-Mar26-1' }] }, '2026-11-20T09:00:00.000Z'),
      sale('R-S4', { customer: 'ABBA', warehouse: 'IDUMOTA', salesDate: '2026-11-20',
        items: [{ type: 'than', packageNo: '6061', thanNo: 3, baleUid: 'U-GONE' }, { type: 'than', packageNo: '7100', thanNo: 1, warehouse: 'IDUMOTA' }] },
      '2026-11-20T09:00:00.000Z')],
  });
  const fake = sheetsWith(init());
  assert.deepEqual(await inventoryService.revertSaleBundle('R-S1', '888'), { ok: true, revertedThans: 1, stores: ['IDUMOTA'] });
  assert.equal(row(fake, '6016', 3)[7], 'available', 'X — the sale\'s own than — is put back');
  assert.equal(row(fake, '6061', 3)[7], 'sold', 'Y, sold in another sale, stays sold');

  // A package item whose uid names one than: the rest of its bale sold to
  // this customer comes with it; another customer's than stays.
  const fake2 = sheetsWith(init());
  assert.deepEqual(await inventoryService.revertSaleBundle('R-S3', '888'), { ok: true, revertedThans: 2, stores: ['IDUMOTA'] });
  assert.equal(row(fake2, '7100', 1)[7], 'available');
  assert.equal(row(fake2, '7100', 2)[7], 'available');
  assert.equal(row(fake2, '7100', 3)[7], 'sold', 'CJE\'s than stays');

  // A uid that finds nothing leaves the item alone — the numbers are not tried.
  const alone = init();
  alone.ApprovalQueue = alone.ApprovalQueue.filter((r) => r[0] !== 'R-S3'); // 7100/1 is R-S4's own here
  const fake3 = sheetsWith(alone);
  const out3 = await inventoryService.revertSaleBundle('R-S4', '888');
  assert.deepEqual(out3, { ok: true, revertedThans: 1, stores: ['IDUMOTA'], skipped: ['6061/3 (not found sold to ABBA)'], customer: 'ABBA' });
  assert.equal(row(fake3, '6061', 3)[7], 'sold');
  assert.equal(row(fake3, '6016', 3)[7], 'sold');
});

test('(iii-e) review 3, finding 2: two same-day sales to one customer of DIFFERENT bales sharing a number — each revert returns its own, or names the item', async () => {
  // X = 9006 | 6061 | Mar26 and Y = 44200 | 6061 | Jul26, both in IDUMOTA,
  // each sold to ABBA on 20-Nov in its own sale (package items: number and
  // store only). X is then corrected 6061 → 6016 (unscoped: the identities differ).
  const init = (s1At, s2At) => ({
    Inventory: [HEADER,
      than('6016', 1, { soldTo: 'ABBA', soldDate: '2026-11-20' }), than('6016', 2, { soldTo: 'ABBA', soldDate: '2026-11-20' }),
      than('6061', 1, { design: '44200', batch: 'Jul26', soldTo: 'ABBA', soldDate: '2026-11-20', recv: '2026-07-12' }),
      than('6061', 2, { design: '44200', batch: 'Jul26', soldTo: 'ABBA', soldDate: '2026-11-20', recv: '2026-07-12' })],
    BaleMovements: [MOVE_HEADER,
      mv(s1At, '6061', 'sale', 'ABBA'),
      mv(s2At, '6061', 'sale', 'ABBA', { design: '44200', batch: 'Jul26', current: 'YES' }),
      mv('2026-12-01T09:00:00.000Z', '6016', 'renumber', 'was 6061', { current: 'YES' })],
    ApprovalQueue: [QUEUE_HEADER,
      // The sale rows are written during the approval run, a little before it resolves.
      sale('R-S1', { customer: 'ABBA', warehouse: 'IDUMOTA', salesDate: '2026-11-20',
        items: [{ type: 'package', packageNo: '6061', warehouse: 'IDUMOTA' }] }, new Date(Date.parse(s1At) + 20000).toISOString()),
      sale('R-S2', { customer: 'ABBA', warehouse: 'IDUMOTA', salesDate: '2026-11-20',
        items: [{ type: 'package', packageNo: '6061', warehouse: 'IDUMOTA' }] }, new Date(Date.parse(s2At) + 20000).toISOString())],
  });
  const apart = () => init('2026-11-20T09:00:00.000Z', '2026-11-20T10:00:00.000Z');

  const fake = sheetsWith(apart());
  assert.deepEqual(await inventoryService.revertSaleBundle('R-S2', '888'), { ok: true, revertedThans: 2, stores: ['IDUMOTA'] });
  assert.ok(inv(fake).filter((r) => r[0] === '6061').every((r) => r[7] === 'available'), 'Y — S2\'s own bale — is put back');
  assert.ok(inv(fake).filter((r) => r[0] === '6016').every((r) => r[7] === 'sold' && r[11] === 'ABBA'), 'X stays sold');
  assert.deepEqual(booked.map((b) => [b.customer, b.design, b.yards]), [['ABBA', '44200', 60]]);

  const fake2 = sheetsWith(apart());
  assert.deepEqual(await inventoryService.revertSaleBundle('R-S1', '888'), { ok: true, revertedThans: 2, stores: ['IDUMOTA'] });
  assert.ok(inv(fake2).filter((r) => r[0] === '6016').every((r) => r[7] === 'available'), 'X — S1\'s own bale, now 6016 — is put back');
  assert.ok(inv(fake2).filter((r) => r[0] === '6061').every((r) => r[7] === 'sold' && r[11] === 'ABBA'), 'Y stays sold');
  assert.deepEqual(booked.map((b) => [b.customer, b.design, b.yards]), [['ABBA', '9006', 60]]);

  // Both approved in the same minute: nothing tells them apart — the item is
  // skipped and named, nothing is un-sold, nothing booked.
  for (const id of ['R-S1', 'R-S2']) {
    const fake3 = sheetsWith(init('2026-11-20T09:00:00.000Z', '2026-11-20T09:00:30.000Z'));
    const out = await inventoryService.revertSaleBundle(id, '888');
    assert.deepEqual(out, { ok: false, message: 'Nothing was reverted: 6061 (which of two bales of this number sold to ABBA that day was this sale\'s could not be told).' }, id);
    assert.ok(inv(fake3).every((r) => r[7] === 'sold' && r[11] === 'ABBA'), `${id}: nothing un-sold`);
    assert.deepEqual(booked, []);
  }
});

test('(iii-f) review 4, finding A + B: X sold one than from Lagos, the freed number went to a new Lagos bale sold to the same customer later', async () => {
  // X = 9006 | 6061 | Mar26: than 1 sold from Lagos to ABBA on 10-Aug (the
  // sale row logged before the container backfill), than 2 on the shelf in
  // IDUMOTA. X is corrected 6061 → 6016; a Dec26 bale then takes 6061 in
  // Lagos and is sold to ABBA on 22-Dec.
  const init = (ref) => ({
    Inventory: [HEADER,
      than('6016', 1, { wh: 'Lagos', soldTo: 'ABBA', soldDate: '2026-08-10' }),
      than('6016', 2, { wh: 'IDUMOTA', status: 'available' }),
      than('6061', 1, { wh: 'Lagos', batch: 'Dec26', soldTo: 'ABBA', soldDate: '2026-12-22', recv: '2026-12-20' }),
      than('6061', 2, { wh: 'Lagos', batch: 'Dec26', soldTo: 'ABBA', soldDate: '2026-12-22', recv: '2026-12-20' })],
    BaleMovements: [MOVE_HEADER,
      mv('2026-08-10T09:00:00.000Z', '6061', 'sale', 'ABBA', { wh: 'Lagos', batch: '', thans: '1' }),
      mv('2026-12-03T09:00:00.000Z', '6016', 'renumber', ref, { from: 'available @ IDUMOTA', to: 'available @ IDUMOTA', current: 'YES' }),
      mv('2026-12-22T09:00:00.000Z', '6061', 'sale', 'ABBA', { wh: 'Lagos', batch: 'Dec26', current: 'YES' })],
    ApprovalQueue: [QUEUE_HEADER,
      sale('S1', { customer: 'ABBA', warehouse: 'Lagos', salesDate: '2026-08-10',
        items: [{ type: 'than', packageNo: '6061', thanNo: 1, warehouse: 'Lagos' }] }, '2026-08-10T09:00:00.000Z')],
  });
  // A: the door now records X's home stores — the Lagos row follows X.
  const fake = sheetsWith(init('was 6061 [IDUMOTA; Lagos]'));
  assert.deepEqual(await inventoryService.revertSaleBundle('S1', '888'), { ok: true, revertedThans: 1, stores: ['Lagos'] });
  assert.equal(row(fake, '6016', 1, 'Lagos')[7], 'available', 'X\'s own than is put back');
  assert.ok(inv(fake).filter((r) => r[0] === '6061').every((r) => r[7] === 'sold'), 'the Dec26 bale stays sold');
  assert.deepEqual(booked.map((b) => [b.customer, b.design, b.yards]), [['ABBA', '9006', 30]]);

  // B: a Ref written before the home list cannot tell — but the Dec26 rows
  // were sold on 22-Dec, not on the sale's day: never un-sold, the item is named.
  const fake2 = sheetsWith(init('was 6061'));
  const out = await inventoryService.revertSaleBundle('S1', '888');
  assert.deepEqual(out, { ok: false, message: 'Nothing was reverted: 6061/1 (not found sold to ABBA).' });
  assert.ok(inv(fake2).every((r) => r[0] !== '6061' || r[7] === 'sold'), 'the Dec26 bale stays sold');
  assert.deepEqual(booked, []);
});

test('(iii-g) review 4, finding B: a row sold to the customer on ANOTHER day is never this sale\'s — not by bale_uid, not as a fallback', async () => {
  // X = 9006 | 6061 | Mar26, corrected to 6016. Than 1 of X was sold to ABBA
  // on 20-Nov (sale S1), returned, and sold to ABBA again on 25-Nov.
  const init = () => ({
    Inventory: [HEADER,
      than('6016', 1, { soldTo: 'ABBA', soldDate: '2026-11-25' }),
      than('6016', 2, { soldTo: 'ABBA', soldDate: '' })],
    BaleMovements: [MOVE_HEADER,
      mv('2026-11-20T09:00:00.000Z', '6061', 'sale', 'ABBA', { thans: '1' }),
      mv('2026-12-01T09:00:00.000Z', '6016', 'renumber', 'was 6061', { current: 'YES' })],
    ApprovalQueue: [QUEUE_HEADER,
      sale('S-UID', { customer: 'ABBA', warehouse: 'IDUMOTA', salesDate: '2026-11-20',
        items: [{ type: 'than', packageNo: '6061', thanNo: 1, baleUid: 'U-6016-I-Mar26-1' }] }, '2026-11-20T09:00:00.000Z'),
      sale('S-NUM', { customer: 'ABBA', warehouse: 'IDUMOTA', salesDate: '2026-11-20',
        items: [{ type: 'than', packageNo: '6061', thanNo: 1, warehouse: 'IDUMOTA' }] }, '2026-11-20T09:00:00.000Z'),
      // A row with no readable sold date keeps the older behaviour.
      sale('S-NODATE', { customer: 'ABBA', warehouse: 'IDUMOTA', salesDate: '2026-11-20',
        items: [{ type: 'than', packageNo: '6061', thanNo: 2, warehouse: 'IDUMOTA' }] }, '2026-11-20T09:00:00.000Z'),
      // A sale with no day keeps the older behaviour too.
      sale('S-NODAY', { customer: 'ABBA', warehouse: 'IDUMOTA',
        items: [{ type: 'than', packageNo: '6061', thanNo: 1, warehouse: 'IDUMOTA' }] }, '2026-11-20T09:00:00.000Z')],
  });
  for (const id of ['S-UID', 'S-NUM']) {
    const fake = sheetsWith(init());
    const out = await inventoryService.revertSaleBundle(id, '888');
    assert.deepEqual(out, { ok: false, message: 'Nothing was reverted: 6061/1 (not found sold to ABBA).' }, id);
    assert.equal(row(fake, '6016', 1)[7], 'sold', `${id}: the 25-Nov sale stays`);
  }
  const fake3 = sheetsWith(init());
  assert.deepEqual(await inventoryService.revertSaleBundle('S-NODATE', '888'), { ok: true, revertedThans: 1, stores: ['IDUMOTA'] });
  assert.equal(row(fake3, '6016', 2)[7], 'available');
  const fake4 = sheetsWith(init());
  assert.deepEqual(await inventoryService.revertSaleBundle('S-NODAY', '888'), { ok: true, revertedThans: 1, stores: ['IDUMOTA'] });
  assert.equal(row(fake4, '6016', 1)[7], 'available');
});

test('(iii-h) review 4, finding C: ONE run sold both bales of the number — the revert returns both', async () => {
  const init = (resolved) => ({
    Inventory: [HEADER,
      than('6016', 1, { soldTo: 'ABBA', soldDate: '2026-11-20' }), than('6016', 2, { soldTo: 'ABBA', soldDate: '2026-11-20' }),
      than('6061', 1, { design: '44200', batch: 'Jul26', soldTo: 'ABBA', soldDate: '2026-11-20' }),
      than('6061', 2, { design: '44200', batch: 'Jul26', soldTo: 'ABBA', soldDate: '2026-11-20' }),
      // The same customer, another day: never this sale's.
      than('6061', 3, { design: '44200', batch: 'Jul26', soldTo: 'ABBA', soldDate: '2026-11-21' })],
    BaleMovements: [MOVE_HEADER,
      mv('2026-11-20T09:00:00.000Z', '6061', 'sale', 'ABBA', {}),
      mv('2026-11-20T09:00:00.000Z', '6061', 'sale', 'ABBA', { design: '44200', batch: 'Jul26', current: 'YES' }),
      mv('2026-12-01T09:00:00.000Z', '6016', 'renumber', 'was 6061', { current: 'YES' })],
    ApprovalQueue: [QUEUE_HEADER,
      ['S', '4242', JSON.stringify({ action: 'sale_bundle', customer: 'ABBA', warehouse: 'IDUMOTA', salesDate: '2026-11-20',
        items: [{ type: 'package', packageNo: '6061', warehouse: 'IDUMOTA' }] }), 'sale', 'approved', '2026-11-19T08:00:00.000Z', resolved]],
  });
  const fake = sheetsWith(init('2026-11-20T09:00:30.000Z'));
  assert.deepEqual(await inventoryService.revertSaleBundle('S', '888'), { ok: true, revertedThans: 4, stores: ['IDUMOTA'] });
  assert.ok(inv(fake).filter((r) => r[0] === '6016').every((r) => r[7] === 'available'), 'X put back under its number today');
  assert.deepEqual(inv(fake).filter((r) => r[0] === '6061').map((r) => r[7]), ['available', 'available', 'sold'], 'Y put back; the 21-Nov than stays');
  assert.deepEqual(booked.map((b) => [b.design, b.yards]).sort(), [['44200', 60], ['9006', 60]]);

  // No window (no resolved time, and the created time is far from the run): skipped and named.
  const fake2 = sheetsWith(init(''));
  assert.deepEqual(await inventoryService.revertSaleBundle('S', '888'),
    { ok: false, message: 'Nothing was reverted: 6061 (which of two bales of this number sold to ABBA that day was this sale\'s could not be told).' });
  assert.ok(inv(fake2).every((r) => r[7] === 'sold'));
});

test('(iii-i) one run sold both bales, but ANOTHER sale of the same day sold a than of one of them: that than stays, and without that sale on record nothing is guessed', async () => {
  // Sale B (08:00) sold Jul26 6061/1 to ABBA. Sale A's ONE run (09:00) sold
  // package 6061: both Mar26 thans and Jul26 than 2. Mar26 was then corrected
  // to 6016. Reverting A: the Jul26 bale has TWO thans sold to ABBA that day
  // while A's run sold ONE of them. B's own request says which one is B's
  // (RET-9). With no such request the revert takes a bale only when the count
  // is exact, so it leaves the item alone.
  const queue = (id, items, at) => [id, '4242', JSON.stringify({
    action: 'sale_bundle', customer: 'ABBA', warehouse: 'IDUMOTA', salesDate: '2026-11-20', items,
  }), 'sale', 'approved', at, at];
  const world = (withB) => sheetsWith({
    Inventory: [HEADER,
      than('6016', 1, { soldTo: 'ABBA', soldDate: '2026-11-20' }), than('6016', 2, { soldTo: 'ABBA', soldDate: '2026-11-20' }),
      than('6061', 1, { design: '44200', batch: 'Jul26', soldTo: 'ABBA', soldDate: '2026-11-20' }),
      than('6061', 2, { design: '44200', batch: 'Jul26', soldTo: 'ABBA', soldDate: '2026-11-20' })],
    BaleMovements: [MOVE_HEADER,
      mv('2026-11-20T08:00:00.000Z', '6061', 'sale', 'ABBA', { design: '44200', batch: 'Jul26', thans: '1' }),
      mv('2026-11-20T09:00:00.000Z', '6061', 'sale', 'ABBA', {}),
      mv('2026-11-20T09:00:00.000Z', '6061', 'sale', 'ABBA', { design: '44200', batch: 'Jul26', thans: '1', current: 'YES' }),
      mv('2026-12-01T09:00:00.000Z', '6016', 'renumber', 'was 6061', { current: 'YES' })],
    ApprovalQueue: [QUEUE_HEADER,
      ...(withB ? [queue('B', [{ type: 'than', packageNo: '6061', thanNo: 1, warehouse: 'IDUMOTA' }], '2026-11-20T08:00:05.000Z')] : []),
      queue('A', [{ type: 'package', packageNo: '6061', warehouse: 'IDUMOTA' }], '2026-11-20T09:00:05.000Z')],
  });
  const both = world(true);
  assert.deepEqual(await inventoryService.revertSaleBundle('A', '888'),
    { ok: true, revertedThans: 3, stores: ['IDUMOTA'], skipped: ['6061/1 (sold by another sale)'], customer: 'ABBA' });
  assert.deepEqual([row(both, '6016', 1)[7], row(both, '6016', 2)[7], row(both, '6061', 1)[7], row(both, '6061', 2)[7]],
    ['available', 'available', 'sold', 'available'], 'A\'s three are back, B\'s one is not');

  const fake = world(false);
  const out = await inventoryService.revertSaleBundle('A', '888');
  assert.equal(out.ok, false, `nothing is guessed, got ${JSON.stringify(out)}`);
  assert.match(out.message, /Nothing was reverted: 6061 \(which of two bales of this number sold to ABBA that day was this sale's could not be told\)\./);
  assert.ok(inv(fake).every((r) => r[7] === 'sold'), 'no than was put back');
  assert.deepEqual(booked, [], 'no credit was booked');
});

test('(iv) finding 13: P corrected, Q shares its design and number — Q\'s revert un-sells Q, never P', async () => {
  const fake = sheetsWith({
    Inventory: [HEADER,
      // P: 9006 | 6061 | Mar26, corrected to 6016, sold to ABBA.
      than('6016', 1, { soldTo: 'ABBA', soldDate: '2026-08-10' }), than('6016', 2, { soldTo: 'ABBA', soldDate: '2026-08-10' }),
      // Q: 9006 | 6061 | Jul26 in the same store, sold to CJE before the movement log.
      than('6061', 1, { batch: 'Jul26', soldTo: 'CJE', soldDate: '2026-07-15', recv: '2026-07-12' }),
      than('6061', 2, { batch: 'Jul26', soldTo: 'CJE', soldDate: '2026-07-15', recv: '2026-07-12' })],
    BaleMovements: [MOVE_HEADER,
      mv('2026-12-03T09:00:00.000Z', '6016', 'renumber', 'was 6061', { current: 'YES' })],
    ApprovalQueue: [QUEUE_HEADER, sale('R-Q', { customer: 'CJE', warehouse: 'IDUMOTA', salesDate: '2026-07-15',
      items: [{ type: 'package', packageNo: '6061', design: '9006', warehouse: 'IDUMOTA' }] }, '2026-07-15T10:00:00.000Z')],
  });
  const out = await inventoryService.revertSaleBundle('R-Q', '888');
  assert.deepEqual(out, { ok: true, revertedThans: 2, stores: ['IDUMOTA'] });
  assert.ok(inv(fake).filter((r) => r[0] === '6061').every((r) => r[7] === 'available'), 'Q is put back');
  assert.ok(inv(fake).filter((r) => r[0] === '6016').every((r) => r[7] === 'sold' && r[11] === 'ABBA'), 'P stays sold to ABBA');
  assert.deepEqual(booked.map((b) => b.customer), ['CJE']);
});

test('(v) an unreadable bale history: refused, nothing written', async () => {
  const fake = sheetsWith({
    Inventory: [HEADER, than('6061', 1, { soldTo: 'ABBA', soldDate: '2026-08-10' })],
    BaleMovements: [MOVE_HEADER],
    ApprovalQueue: [QUEUE_HEADER, sale('R-D', { customer: 'ABBA', warehouse: 'IDUMOTA', salesDate: '2026-08-10',
      items: [{ type: 'package', packageNo: '6061', warehouse: 'IDUMOTA' }] }, '2026-08-10T10:00:00.000Z')],
  });
  const orig = baleMovementsRepository.getAllStrict;
  baleMovementsRepository.getAllStrict = async () => { throw new Error('quota'); };
  try {
    const before = JSON.stringify(inv(fake));
    const out = await inventoryService.revertSaleBundle('R-D', '888');
    assert.deepEqual(out, { ok: false, message: 'Could not read the bale history just now. Nothing was reverted. Tap again in a minute.' });
    assert.equal(JSON.stringify(inv(fake)), before);
    assert.deepEqual(booked, []);
  } finally {
    baleMovementsRepository.getAllStrict = orig;
  }
});

test('(vi) a sale whose numbers were never corrected reverts exactly as before (returnPackage for a package)', async () => {
  const fake = sheetsWith({
    Inventory: [HEADER,
      than('5000', 1, { soldTo: 'ABBA', soldDate: '2026-08-10' }), than('5000', 2, { soldTo: 'ABBA', soldDate: '2026-08-10' }),
      than('5100', 3, { soldTo: 'ABBA', soldDate: '2026-08-10' })],
    BaleMovements: [MOVE_HEADER,
      mv('2026-08-10T10:00:00.000Z', '5000', 'sale', 'ABBA', { current: 'YES' }),
      // A correction of some other number changes nothing here.
      mv('2026-12-03T09:00:00.000Z', '6016', 'renumber', 'was 6061', { current: 'YES' })],
    ApprovalQueue: [QUEUE_HEADER, sale('R-N', { customer: 'ABBA', warehouse: 'IDUMOTA', salesDate: '2026-08-10',
      items: [{ type: 'package', packageNo: '5000', warehouse: 'IDUMOTA' }, { type: 'than', packageNo: '5100', thanNo: 3, warehouse: 'IDUMOTA' }] },
    '2026-08-10T10:00:00.000Z')],
  });
  const calls = [];
  const orig = { pkg: stockEngine.returnPackage, than: stockEngine.returnThan };
  stockEngine.returnPackage = async (...a) => { calls.push(['returnPackage', a[0], a[1]]); return orig.pkg(...a); };
  stockEngine.returnThan = async (...a) => { calls.push(['returnThan', a[0], a[1], a[2]]); return orig.than(...a); };
  try {
    const out = await inventoryService.revertSaleBundle('R-N', '888');
    assert.deepEqual(out, { ok: true, revertedThans: 3, stores: ['IDUMOTA'] });
    assert.deepEqual(calls, [
      ['returnPackage', '5000', { warehouse: 'IDUMOTA' }],
      ['returnThan', '5100', 3, { warehouse: 'IDUMOTA', baleUid: calls[1][3].baleUid }],
    ]);
    assert.ok(calls[1][3].baleUid, 'the very row that was found (RET-9)');
    assert.ok(inv(fake).every((r) => r[7] === 'available'));
  } finally {
    stockEngine.returnPackage = orig.pkg;
    stockEngine.returnThan = orig.than;
  }
});

/* ── the ✏️ Edit Bale approve reply (contract C5) ─────────────────────── */

test('edit_bale reply: the whole bale\'s count when the service gives it; a finished half-run says so', async () => {
  const baleEditService = require(path.join(SRC, 'services/baleEditService'));
  const orig = baleEditService.apply;
  const aj = { action: 'edit_bale', packageNo: '6061', warehouse: 'IDUMOTA' };
  sheetsWith({
    Inventory: [HEADER],
    BaleMovements: [MOVE_HEADER],
    ApprovalQueue: [QUEUE_HEADER,
      ['R-E1', '4242', JSON.stringify(aj), 'edit', 'pending', '2026-12-03T10:00:00.000Z', ''],
      ['R-E2', '4242', JSON.stringify(aj), 'edit', 'pending', '2026-12-03T10:00:00.000Z', ''],
      ['R-E3', '4242', JSON.stringify(aj), 'edit', 'pending', '2026-12-03T10:00:00.000Z', '']],
  });
  const plan = { after: { thans: 3, yards: 90 }, soldYardsChanged: false };
  try {
    baleEditService.apply = async () => ({ ok: true, number: { from: '6061', to: '6016' }, renamed: 5, updated: 0, appended: 1, plan, whole: { thans: 6, yards: 180 } });
    const r1 = await inventoryService.executeApprovedAction('R-E1', '888');
    assert.equal(r1.ok, true, JSON.stringify(r1));
    assert.match(r1.creditNote, /^✅ Bale 6061 is now 6016: 5 row\(s\) renumbered\. 1 than\(s\) added\. Now 6 thans · 180 yd on the sheet\./);
    baleEditService.apply = async () => ({ ok: true, number: { from: '6061', to: '6016' }, renamed: 0, updated: 0, appended: 1, plan, resumed: true });
    const r2 = await inventoryService.executeApprovedAction('R-E2', '888');
    assert.match(r2.creditNote, /^✅ Bale 6061 is now 6016: finished on this approval\. 1 than\(s\) added\. Now 3 thans · 90 yd on the sheet\./);
    assert.doesNotMatch(r2.creditNote, /renumbered/);
    // Finding 23 (history half): a correction whose history line could not be
    // written says so on the reply; a number-only change prints no count.
    baleEditService.apply = async () => ({ ok: true, number: { from: '6061', to: '6016' }, renamed: 5, updated: 0, appended: 0, plan, historyMissing: true });
    const r3 = await inventoryService.executeApprovedAction('R-E3', '888');
    assert.equal(r3.creditNote, '✅ Bale 6061 is now 6016: 5 row(s) renumbered.\nType 6016 from now on.'
      + '\n⚠️ The history line for this correction could not be written (BaleMovements). The sheet has the new number; '
      + 'an admin should tell the developer so the history of 6061 can be joined to 6016.');
  } finally {
    baleEditService.apply = orig;
  }
});
