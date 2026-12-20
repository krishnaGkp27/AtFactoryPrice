'use strict';

/**
 * EDB-4 (owner, 20-Dec-2026) — a sale entered on the wrong bale. Staff opened
 * the bale labelled 6148 (R) and sold thans from it, but each sale was
 * entered on 6147 (W). The door exchanges the bale number of each sold pair
 * of rows and writes two `salemove` history rows:
 *
 *   for R: BaleNo 6148 · Kind salemove · Ref `was 6147 @ Kano office`
 *   for W: BaleNo 6147 · Kind salemove · Ref `sales to 6148 | <n>t`
 *
 * The bale history reader follows the row written for R ONLY on the sale
 * side: history rows of kind sale / return / correction / restart, and
 * lookups about a decided sale (`locate`, `successors`, `forSale`). Every
 * other row of W stays with W. Pinned here: that split, the order, the store
 * scope, chains with undo and later number corrections, legacy rows with no
 * container, and — the important one — that the change is ADDITIVE: a row
 * that is not on the sale side reads exactly as it did before the kind
 * existed, whatever the log holds.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');

const SRC = path.join(__dirname, '..', '..', '..', 'src');
const renumber = require(path.join(SRC, 'services/baleRenumber'));

const { resolver, currentNumber, locate, successors, refFor, parseRef, SALE_MOVE_KIND, SALE_FAMILY } = renumber;

const S = 'Kano office';
const OTHER = 'Lagos';
const DESIGN = '9043-B';
const W = '6147';
const R = '6148';

/** One history row as the repository parses it. A sale row by default. */
function mv(rowIndex, timestamp, baleNo, extra = {}) {
  return {
    rowIndex, timestamp, movedOn: String(timestamp).slice(0, 10), baleNo,
    design: DESIGN, shade: '9', container: 'Feb26', thans: 1,
    fromState: `available @ ${S}`, toState: `sold @ ${S}`, kind: 'sale',
    ref: 'Buyer One', user: '777', current: false, ...extra,
  };
}

/** A row of a kind that is not a sale, in store `store`. */
const other = (rowIndex, timestamp, baleNo, kind, extra = {}) => mv(rowIndex, timestamp, baleNo, {
  kind, ref: kind === 'switch' ? 'with 6200 | was 5t' : 'TRF-1',
  fromState: `available @ ${S}`, toState: `available @ ${S}`, ...extra,
});

/** The two rows one approved move of `from`'s sales to `to` writes. */
function moveRows(rowIndex, timestamp, from, to, { store = S, thans = 4, container = 'Feb26' } = {}) {
  return [
    mv(rowIndex, timestamp, to, {
      kind: SALE_MOVE_KIND, ref: refFor(from, '', [store]), container, thans,
      fromState: `sold @ ${store}`, toState: `sold @ ${store}`, user: 'approval:R-4F72',
    }),
    mv(rowIndex + 1, timestamp, from, {
      kind: SALE_MOVE_KIND, ref: `sales to ${to} | ${thans}t`, container, thans,
      fromState: `available @ ${store}`, toState: `available @ ${store}`, user: 'approval:R-4F72',
    }),
  ];
}

/** A number correction row (EDB-2), unscoped unless `stores` is given. */
const rn = (rowIndex, timestamp, from, to, stores) => mv(rowIndex, timestamp, to, {
  kind: 'renumber', ref: refFor(from, '', stores),
  fromState: `available @ ${S}`, toState: `available @ ${S}`,
});

const T_MOVE = '2026-12-20T10:00:00.000Z';
const num = (cur) => (r) => cur(r).baleNo;

/* ── the Ref of each row ───────────────────────────────────────────── */

test('the two Refs: the one for R reads as a store-scoped step; the one for W reads as nothing', () => {
  const [forR, forW] = moveRows(10, T_MOVE, W, R);
  assert.equal(forR.ref, 'was 6147 @ Kano office');
  assert.deepEqual(parseRef(forR.ref), { from: W, fromDesign: '', scoped: true, stores: [S], home: [S] });
  assert.equal(parseRef(forW.ref), null, 'nobody follows the row written for W');
  assert.equal(SALE_MOVE_KIND, 'salemove');
  assert.deepEqual([...SALE_FAMILY].sort(), ['correction', 'restart', 'return', 'sale']);
});

/* ── a. the main case ──────────────────────────────────────────────── */

test('a. sale-side rows of W written before the move read as R; every other row of W stays W', () => {
  const sales = [
    mv(2, '2026-02-27T10:00:00.000Z', W, { ref: 'Buyer One' }),
    mv(3, '2026-07-13T10:00:00.000Z', W, { ref: 'Buyer Two' }),
    mv(4, '2026-08-06T10:00:00.000Z', W, { kind: 'return', fromState: `sold @ ${S}`, toState: `available @ ${S}` }),
    mv(5, '2026-08-08T10:00:00.000Z', W, { kind: 'correction', fromState: `sold @ ${S}`, toState: `available @ ${S}` }),
    mv(6, '2026-08-09T10:00:00.000Z', W, { kind: 'restart', fromState: `sold @ ${S}`, toState: `available @ ${S}` }),
    mv(7, '2026-08-18T10:00:00.000Z', W, { kind: 'SALE' }), // a kind written in other letters
  ];
  const rest = [
    other(8, '2026-02-01T10:00:00.000Z', W, 'receive', { fromState: '', toState: `available @ ${S}` }),
    other(9, '2026-02-02T10:00:00.000Z', W, 'intake'),
    other(10, '2026-09-01T10:00:00.000Z', W, 'dispatch', { toState: `in_transit @ ${OTHER}` }),
    other(11, '2026-09-03T10:00:00.000Z', W, 'reject', { fromState: `in_transit @ ${OTHER}` }),
    other(12, '2026-10-01T10:00:00.000Z', W, 'switch'),
    rn(13, '2026-10-05T10:00:00.000Z', '7000', W),
    other(14, '2026-10-06T10:00:00.000Z', W, 'repair'),
  ];
  const moves = [...sales, ...rest, ...moveRows(20, T_MOVE, W, R)];
  const at = num(resolver(moves));
  for (const r of sales) assert.equal(at(r), R, `${r.kind} row ${r.rowIndex} follows the sales to R`);
  for (const r of rest) assert.equal(at(r), W, `${r.kind} row ${r.rowIndex} stays with W`);
  const [forR, forW] = moves.slice(-2);
  assert.equal(at(forR), R, 'the row for R is R');
  assert.equal(at(forW), W, 'the row for W is W');
  // R's own rows are R's.
  assert.equal(at(other(30, '2026-02-01T10:00:00.000Z', R, 'receive')), R);
  assert.equal(at(mv(31, '2026-03-01T10:00:00.000Z', R)), R, 'a sale of R stays R');
});

/* ── b. order ──────────────────────────────────────────────────────── */

test('b. a sale of W written AFTER the move is a real later sale of W', () => {
  const moves = [mv(2, '2026-07-13T10:00:00.000Z', W), ...moveRows(3, T_MOVE, W, R), mv(5, '2026-12-21T10:00:00.000Z', W)];
  const at = num(resolver(moves));
  assert.equal(at(moves[0]), R);
  assert.equal(at(moves[3]), W);
  // Same timestamp as the move: the sheet row decides (written after it).
  assert.equal(at(mv(6, T_MOVE, W)), W);
});

/* ── c. store scope ────────────────────────────────────────────────── */

test('c. the step reaches only sales in its store; a lookup needs the store to follow', () => {
  const inOther = mv(2, '2026-07-13T10:00:00.000Z', W, { fromState: `available @ ${OTHER}`, toState: `sold @ ${OTHER}` });
  const noStore = mv(3, '2026-07-14T10:00:00.000Z', W, { fromState: 'available', toState: 'sold' });
  const here = mv(4, '2026-07-15T10:00:00.000Z', W);
  const moves = [inOther, noStore, here, ...moveRows(5, T_MOVE, W, R)];
  const at = num(resolver(moves));
  assert.equal(at(inOther), W, 'another store: another bale 6147');
  assert.equal(at(noStore), W, 'no store known: never guessed into the step');
  assert.equal(at(here), R);
  const before = '2026-08-01T10:00:00.000Z';
  const look = (o) => currentNumber(moves, { design: DESIGN, baleNo: W, container: 'Feb26', at: before, forSale: true, ...o });
  assert.equal(look({ warehouse: S }).baleNo, R);
  assert.equal(look({ warehouse: 'KANO OFFICE' }).baleNo, R, 'a store name in other letters');
  assert.equal(look({}).baleNo, W, 'without the store a scoped step is not taken');
  assert.equal(look({ warehouse: OTHER }).baleNo, W);
});

/* ── d. the additive property ──────────────────────────────────────── */

/** mulberry32 — a small seeded generator, so every run tests the same logs. */
function seeded(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6D2B79F5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const KINDS = ['sale', 'return', 'correction', 'restart', 'dispatch', 'receive', 'reject', 'switch', 'repair',
  'renumber', 'renumber@', 'salemove', 'salemove'];
const NUMS = ['100', '0100', '101', '102', '103'];
const DESIGNS = ['D1', 'D1', 'D2'];
const CONTAINERS = ['', 'C1', 'C1', 'C2'];
const STORES = [S, OTHER];

/** One generated log: mixed kinds, blank and non-blank containers, two stores, odd stamps. */
function genLog(rand, n) {
  const pick = (a) => a[Math.floor(rand() * a.length)];
  const out = [];
  let ms = Date.parse('2026-08-01T00:00:00.000Z');
  for (let i = 0; i < n; i += 1) {
    if (rand() < 0.85) ms += Math.floor(rand() * 4) * 3600000; // ties happen
    const stampless = rand() < 0.07;
    const kindPick = pick(KINDS);
    const store = pick(STORES);
    const baleNo = pick(NUMS);
    const from = pick(NUMS);
    const sold = kindPick === 'sale';
    const row = {
      rowIndex: rand() < 0.05 ? 0 : i + 2,
      timestamp: stampless ? '' : new Date(ms).toISOString(),
      movedOn: new Date(ms).toISOString().slice(0, 10),
      baleNo, design: pick(DESIGNS), shade: '1', container: pick(CONTAINERS), thans: 1,
      fromState: rand() < 0.08 ? '' : `${sold ? 'available' : pick(['available', 'sold'])} @ ${store}`,
      toState: `${sold ? 'sold' : 'available'} @ ${store}`,
      kind: kindPick.replace('@', ''), ref: 'Buyer One', user: '777', current: false,
    };
    if (kindPick === 'renumber') row.ref = refFor(from, rand() < 0.15 ? pick(DESIGNS) : '');
    if (kindPick === 'renumber@') row.ref = refFor(from, '', rand() < 0.2 ? [S, OTHER] : [store]);
    if (kindPick === 'salemove') {
      row.ref = rand() < 0.5 ? refFor(from, '', [rand() < 0.85 ? store : pick(STORES)]) : `sales to ${from} | 2t`;
    }
    out.push(row);
  }
  return out;
}

const renamed = (log) => log.map((m) => (renumber.isSaleMove(m) ? { ...m, kind: 'note' } : m));
const isSaleSide = (m) => SALE_FAMILY.has(String(m.kind).toLowerCase());

test('d. additive: 3,000 generated logs (about 40,000 rows) — no row off the sale side moves; with no salemove row nothing changes at all', (t) => {
  const rand = seeded(20261220);
  let rows = 0;
  let saleFollowed = 0; // evidence the generated logs exercise the step at all
  let noMoveLogs = 0;
  for (let l = 0; l < 3000; l += 1) {
    const log = genLog(rand, 4 + Math.floor(rand() * 20));
    rows += log.length;
    const cur = resolver(log);
    const ref = resolver(renamed(log));
    for (let i = 0; i < log.length; i += 1) {
      const m = log[i];
      if (isSaleSide(m)) {
        if (cur(m).baleNo !== ref(m).baleNo) saleFollowed += 1;
        continue;
      }
      assert.deepEqual(cur(m), ref(renamed(log)[i]), `log ${l} row ${i} (${m.kind}) must read as before`);
      // A lookup that is not about a sale reads as before too.
      const was = { design: m.design, baleNo: m.baleNo, container: m.container, at: m.timestamp, warehouse: S };
      assert.deepEqual(currentNumber(log, was), currentNumber(renamed(log), was));
    }
    if (!log.some(renumber.isSaleMove)) {
      noMoveLogs += 1;
      // With no salemove row, a sale-side row reads exactly as a non-sale row
      // with the same fields, and a forSale lookup as a plain one.
      for (const m of log) {
        assert.deepEqual(cur(m), cur({ ...m, kind: 'dispatch' }), `log ${l}: ${m.kind} row must read as any row`);
        const was = { design: m.design, baleNo: m.baleNo, container: m.container, at: m.timestamp, warehouse: OTHER };
        assert.deepEqual(currentNumber(log, { ...was, forSale: true }), currentNumber(log, was));
      }
    }
  }
  t.diagnostic(`logs 3000 · rows ${rows} · sale rows that followed ${saleFollowed} · logs with no salemove ${noMoveLogs}`);
  assert.ok(rows > 30000, `rows generated: ${rows}`);
  assert.ok(saleFollowed > 100, `sale rows that followed a salemove step: ${saleFollowed}`);
  assert.ok(noMoveLogs > 200, `logs with no salemove row: ${noMoveLogs}`);
});

/* ── e. chains ─────────────────────────────────────────────────────── */

test('e. the move, its undo, and the move again', () => {
  const sale = mv(2, '2026-07-13T10:00:00.000Z', W);
  const dispatchW = other(3, '2026-07-20T10:00:00.000Z', W, 'dispatch');
  const once = [sale, dispatchW, ...moveRows(4, T_MOVE, W, R)];
  const undo = once.concat(moveRows(6, '2026-12-21T10:00:00.000Z', R, W));
  const again = undo.concat(moveRows(8, '2026-12-22T10:00:00.000Z', W, R));
  assert.equal(num(resolver(once))(sale), R);
  assert.equal(num(resolver(undo))(sale), W, 'the undo brings the old sales back to W');
  assert.equal(num(resolver(again))(sale), R, 'a third move sends them to R again');
  for (const log of [once, undo, again]) assert.equal(num(resolver(log))(dispatchW), W);
});

test('e. a later number correction of R carries the moved sales along; W\'s own rows stay W', () => {
  const sale = mv(2, '2026-07-13T10:00:00.000Z', W);
  const dispatchW = other(3, '2026-07-20T10:00:00.000Z', W, 'dispatch');
  const dispatchR = other(4, '2026-07-21T10:00:00.000Z', R, 'dispatch');
  const moves = [sale, dispatchW, dispatchR, ...moveRows(5, T_MOVE, W, R), rn(7, '2026-12-23T10:00:00.000Z', R, '6999')];
  const at = num(resolver(moves));
  assert.equal(at(sale), '6999');
  assert.equal(at(dispatchR), '6999');
  assert.equal(at(dispatchW), W);
});

test('e. a later number correction of W: the moved sales stay on R; W\'s other rows and its later sale go with W', () => {
  const sale = mv(2, '2026-07-13T10:00:00.000Z', W);
  const dispatchW = other(3, '2026-07-20T10:00:00.000Z', W, 'dispatch');
  const laterSale = mv(6, '2026-12-21T10:00:00.000Z', W, { ref: 'Buyer Two' });
  const moves = [sale, dispatchW, ...moveRows(4, T_MOVE, W, R), laterSale, rn(7, '2026-12-23T10:00:00.000Z', W, '6888')];
  const at = num(resolver(moves));
  assert.equal(at(sale), R);
  assert.equal(at(dispatchW), '6888');
  assert.equal(at(laterSale), '6888');
});

/* ── f. locate and successors ──────────────────────────────────────── */

test('f. locate: a decided sale item naming W', () => {
  const moves = [mv(2, '2026-07-13T10:00:00.000Z', W), ...moveRows(3, T_MOVE, W, R)];
  const item = { packageNo: W, design: DESIGN, arrivalBatch: 'Feb26', warehouse: S };
  const before = locate(moves, item, { at: '2026-07-13T10:00:00.000Z' });
  assert.equal(before.baleNo, R);
  assert.equal(before.changed, true);
  assert.equal(before.touched, true);
  assert.equal(before.ambiguous, false);
  const after = locate(moves, item, { at: '2026-12-21T10:00:00.000Z' });
  assert.deepEqual([after.baleNo, after.changed, after.touched], [W, false, true]);
  const noStore = locate(moves, { ...item, warehouse: '' }, { at: '2026-07-13T10:00:00.000Z' });
  assert.deepEqual([noStore.baleNo, noStore.changed, noStore.touched], [W, false, true]);
});

test('f. locate: R took another bale\'s sales (touched); an unrelated number is not touched', () => {
  const moves = [mv(2, '2026-07-13T10:00:00.000Z', W), ...moveRows(3, T_MOVE, W, R)];
  const r = locate(moves, { packageNo: R, design: DESIGN, arrivalBatch: 'Feb26', warehouse: S }, { at: '2026-12-21T10:00:00.000Z' });
  assert.deepEqual([r.baleNo, r.changed, r.touched], [R, false, true]);
  const x = locate(moves, { packageNo: '5555', design: DESIGN, arrivalBatch: 'Feb26', warehouse: S }, {});
  assert.deepEqual([x.baleNo, x.changed, x.touched], ['5555', false, false]);
  // The same check, with only the W row of the pair in the log: nothing reads
  // `was …`, so nothing is touched.
  const onlyW = locate([moves[0], moves[2]], { packageNo: W, design: DESIGN, arrivalBatch: 'Feb26', warehouse: S }, {});
  assert.equal(onlyW.touched, false);
});

test('f. locate: an item with number and store only is found through its sale row; with none it is ambiguous', () => {
  const moves = [mv(2, '2026-07-13T10:00:00.000Z', W, { ref: 'Buyer One' }), ...moveRows(3, T_MOVE, W, R)];
  const found = locate(moves, { packageNo: W, warehouse: S }, { customerNames: ['Buyer One'], salesDate: '2026-07-13' });
  assert.deepEqual([found.baleNo, found.design, found.container, found.changed], [R, DESIGN, 'Feb26', true]);
  // No sale row (written before the movement log) and no design: nothing is guessed.
  const none = locate(moves.slice(1), { packageNo: W, warehouse: S }, { customerNames: ['Buyer Two'] });
  assert.deepEqual([none.baleNo, none.changed, none.ambiguous, none.touched], [W, false, true, true]);
  // No sale row but the design is known: the one container of the step decides.
  const byDesign = locate(moves.slice(1), { packageNo: W, design: DESIGN, warehouse: S }, {});
  assert.deepEqual([byDesign.baleNo, byDesign.container, byDesign.changed], [R, 'Feb26', true]);
});

test('f. successors: the number the sales were moved to, in the move\'s store only; none after the undo', () => {
  const moves = [mv(2, '2026-07-13T10:00:00.000Z', W), ...moveRows(3, T_MOVE, W, R)];
  assert.deepEqual(successors(moves, { packageNo: W, design: DESIGN, warehouse: S }), [R]);
  assert.deepEqual(successors(moves, { packageNo: W, design: DESIGN }), [], 'the step is store-scoped');
  assert.deepEqual(successors(moves, { packageNo: W, design: DESIGN, warehouse: OTHER }), []);
  assert.deepEqual(successors(moves, { packageNo: R, design: DESIGN, warehouse: S }), []);
  const undone = moves.concat(moveRows(5, '2026-12-21T10:00:00.000Z', R, W));
  assert.deepEqual(successors(undone, { packageNo: W, design: DESIGN, warehouse: S }), []);
});

/* ── g. legacy rows with no container ──────────────────────────────── */

test('g. a legacy sale row of W with no container follows in the move\'s store, unless the log names another container', () => {
  const legacyHere = mv(2, '2026-07-13T10:00:00.000Z', W, { container: '' });
  const legacyThere = mv(3, '2026-07-14T10:00:00.000Z', W, { container: '', fromState: `available @ ${OTHER}`, toState: `sold @ ${OTHER}` });
  const moves = [legacyHere, legacyThere, ...moveRows(4, T_MOVE, W, R)];
  const at = num(resolver(moves));
  assert.equal(at(legacyHere), R);
  assert.equal(at(legacyThere), W);
  // Another 6147 of this design in another container, on record before the
  // move: two bales share the number, so the blank row is not guessed.
  const twoBales = [other(1, '2026-03-01T10:00:00.000Z', W, 'receive', { container: 'Mar26' }), ...moves];
  assert.equal(num(resolver(twoBales))(legacyHere), W);
});

/* ── h. currentNumber ──────────────────────────────────────────────── */

test('h. currentNumber follows the move only for a sale', () => {
  const moves = [mv(2, '2026-07-13T10:00:00.000Z', W), ...moveRows(3, T_MOVE, W, R)];
  const was = { design: DESIGN, baleNo: W, container: 'Feb26', at: '2026-07-13T10:00:00.000Z', warehouse: S };
  assert.deepEqual(currentNumber(moves, { ...was, forSale: true }), { design: DESIGN, baleNo: R, container: 'Feb26', changed: true });
  assert.deepEqual(currentNumber(moves, was), { design: DESIGN, baleNo: W, container: 'Feb26', changed: false });
  assert.equal(currentNumber(moves, { ...was, forSale: 'yes' }).baleNo, W, 'only `true` says it is a sale');
});
