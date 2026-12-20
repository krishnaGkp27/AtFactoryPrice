'use strict';

/**
 * EDB-4 — the design movement ledger (`/movement`) after a sale entered on
 * the wrong bale was moved to the right one. The two `salemove` history rows
 * move no stock: they are never a line on the page, and the older sale and
 * return rows they re-point read as the bale that now carries the sales.
 * The page must read exactly as if those sales had been logged on that bale
 * from the start.
 */

const test = require('node:test');
const assert = require('node:assert/strict');

const inventoryRepository = require('../../../src/repositories/inventoryRepository');
const goodsReceiptsRepository = require('../../../src/repositories/goodsReceiptsRepository');
const baleMovementsRepository = require('../../../src/repositories/baleMovementsRepository');
const stockTakesRepository = require('../../../src/repositories/stockTakesRepository');
const approvalQueueRepository = require('../../../src/repositories/approvalQueueRepository');
const { refFor } = require('../../../src/services/baleRenumber');

const designMovementService = require('../../../src/services/designMovementService');

const WH = 'Kano office';
const DESIGN = '9043-B';
const W = '6147'; // the bale the sales were entered on
const R = '6148'; // the bale that was really opened

function than(pkg, thanNo, over = {}) {
  return {
    packageNo: pkg, design: DESIGN, shade: '9', thanNo, yards: 30,
    status: 'available', warehouse: WH, soldTo: '', soldDate: '',
    dateReceived: '2026-08-03', arrivalBatch: 'Aug26', designCategory: 'CASHMERE',
    grnId: 'G1', baleUid: `BAL-${pkg}-${thanNo}`, ...over,
  };
}

function mv(rowIndex, day, baleNo, kind, over = {}) {
  return {
    rowIndex, timestamp: `${day}T09:00:00.000Z`, movedOn: day, baleNo, design: DESIGN,
    shade: '9', container: 'Aug26', thans: 1,
    fromState: `available @ ${WH}`, toState: `sold @ ${WH}`, kind, ref: 'Buyer One', user: '777', ...over,
  };
}

// The sheet AFTER the move: than 1 of 6148 carries Buyer One's sale, than 2
// came back from Buyer Two; 6147 is whole on the shelf.
const INV = [than(R, 1, { status: 'sold', soldTo: 'Buyer One', soldDate: '2026-08-07' }), than(R, 2),
  than(W, 1), than(W, 2)];

/** The history: sales and a return logged on 6147, then the move. */
function logged(bale) {
  return [
    mv(2, '2026-08-07', bale, 'sale'),
    mv(3, '2026-08-10', bale, 'sale', { ref: 'Buyer Two' }),
    mv(4, '2026-08-12', bale, 'return', { ref: 'Buyer Two', fromState: `sold @ ${WH}`, toState: `available @ ${WH}` }),
  ];
}
const MOVED = logged(W).concat([
  mv(5, '2026-12-20', R, 'salemove', { ref: refFor(W, '', [WH]), fromState: `sold @ ${WH}`, toState: `sold @ ${WH}`, thans: 1 }),
  mv(6, '2026-12-20', W, 'salemove', { ref: `sales to ${R} | 1t`, fromState: `available @ ${WH}`, toState: `available @ ${WH}`, thans: 1 }),
]);

function stub(moves) {
  inventoryRepository.getAll = async () => INV;
  goodsReceiptsRepository.getAll = async () => ([{
    grn_id: 'G1', warehouse: WH, supplier: 'Supplier One',
    received_at: '2026-08-03T09:20:00.000Z', status: 'received',
  }]);
  baleMovementsRepository.getAll = async () => moves;
  stockTakesRepository.getAll = async () => [];
  approvalQueueRepository.getAllPending = async () => [];
}

const build = () => designMovementService.build({ design: DESIGN, warehouse: WH, range: 'all_time', today: '2026-12-31' });

test('EDB-4: the two salemove rows are no line on the page', async () => {
  stub(MOVED);
  const out = await build();
  const ids = out.movements.map((m) => m.id);
  assert.ok(!ids.includes('bm:5') && !ids.includes('bm:6'), `no line for a salemove row: ${ids.join(', ')}`);
  assert.ok(!out.movements.some((m) => /salemove/i.test(String(m.type))));
});

test('EDB-4: the page reads as if the sales had been logged on 6148 from the start', async () => {
  stub(MOVED);
  const moved = await build();
  stub(logged(R));
  const asIf = await build();
  assert.deepEqual(moved, asIf);
  // And it is about 6148: Buyer Two's sale, recovered from the log after its
  // return, names the bale the sales now sit on.
  const sale = moved.movements.find((m) => m.type === 'sale' && m.counterparty === 'Buyer Two');
  assert.ok(sale, 'the returned sale keeps its OUT leg');
  assert.equal(JSON.stringify(sale.detail).includes(W), false, 'never under the bale the sale was entered on');
  assert.ok(JSON.stringify(sale.detail).includes(R));
});
