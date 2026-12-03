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
  assert.deepEqual(out, { ok: true, revertedThans: 2 });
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
  assert.deepEqual(out, { ok: true, revertedThans: 3 });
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
  assert.deepEqual(out, { ok: true, revertedThans: 2 });
  assert.ok(inv(fake).filter((r) => r[0] === '6061').every((r) => r[7] === 'sold' && r[11] === 'MUSA'), 'MUSA\'s bale stays sold to MUSA');
  assert.ok(inv(fake).filter((r) => r[0] === '6016').every((r) => r[7] === 'available'), 'ABBA\'s goods, now 6016, are put back');
  assert.deepEqual(booked.map((b) => b.customer), ['ABBA']);

  // The same, but ABBA's goods were returned since: nothing of ABBA's is
  // found under any number — skipped, MUSA untouched, nothing booked.
  const gone = init();
  gone.Inventory = gone.Inventory.map((r, i) => (i && r[0] === '6016' ? [...r.slice(0, 7), 'available', r[8], r[9], r[10], '', '', ...r.slice(13)] : r));
  const fake2 = sheetsWith(gone);
  const out2 = await inventoryService.revertSaleBundle('R-OLD', '888');
  assert.equal(out2.ok, false);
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
  assert.deepEqual(direct, { ok: true, revertedThans: 1, skipped: ['6061'], customer: 'ABBA' });
  assert.equal(row(fake, '6061', 1)[7], 'sold', 'MUSA\'s bale stays sold');
  // Through the executor: the approving admin is told.
  row(fake, '8000', 1)[7] = 'sold'; row(fake, '8000', 1)[11] = 'ABBA';
  inventoryRepository.invalidateCache();
  const res = await inventoryService.executeApprovedAction('R-REV', '888');
  assert.equal(res.ok, true, JSON.stringify(res));
  assert.equal(res.creditNote, '⚠️ Left as they are (not found sold to ABBA): 6061.');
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
  assert.deepEqual(await inventoryService.revertSaleBundle('R-OLD', '888'), { ok: true, revertedThans: 2 });
  assert.ok(inv(fake).filter((r) => r[0] === '6016').every((r) => r[7] === 'available'), 'the July goods, now 6016, are put back');
  assert.ok(inv(fake).filter((r) => r[0] === '6061').every((r) => r[7] === 'sold' && r[11] === 'ABBA'), 'the December bale stays sold');
  assert.deepEqual(booked.map((b) => [b.customer, b.design, b.yards]), [['ABBA', '9006', 60]]);

  const fake2 = sheetsWith(init());
  assert.deepEqual(await inventoryService.revertSaleBundle('R-NEW', '888'), { ok: true, revertedThans: 2 });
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
  assert.deepEqual(await inventoryService.revertSaleBundle('R-S1', '888'), { ok: true, revertedThans: 1 });
  assert.equal(row(fake, '6016', 3)[7], 'available', 'X — the sale\'s own than — is put back');
  assert.equal(row(fake, '6061', 3)[7], 'sold', 'Y, sold in another sale, stays sold');

  // A package item whose uid names one than: the rest of its bale sold to
  // this customer comes with it; another customer's than stays.
  const fake2 = sheetsWith(init());
  assert.deepEqual(await inventoryService.revertSaleBundle('R-S3', '888'), { ok: true, revertedThans: 2 });
  assert.equal(row(fake2, '7100', 1)[7], 'available');
  assert.equal(row(fake2, '7100', 2)[7], 'available');
  assert.equal(row(fake2, '7100', 3)[7], 'sold', 'CJE\'s than stays');

  // A uid that finds nothing leaves the item alone — the numbers are not tried.
  const fake3 = sheetsWith(init());
  const out3 = await inventoryService.revertSaleBundle('R-S4', '888');
  assert.deepEqual(out3, { ok: true, revertedThans: 1, skipped: ['6061/3'], customer: 'ABBA' });
  assert.equal(row(fake3, '6061', 3)[7], 'sold');
  assert.equal(row(fake3, '6016', 3)[7], 'sold');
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
  assert.deepEqual(out, { ok: true, revertedThans: 2 });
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
    assert.deepEqual(out, { ok: true, revertedThans: 3 });
    assert.deepEqual(calls, [
      ['returnPackage', '5000', { warehouse: 'IDUMOTA' }],
      ['returnThan', '5100', 3, { warehouse: 'IDUMOTA' }],
    ]);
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
