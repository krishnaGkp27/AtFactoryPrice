'use strict';

/**
 * EDB-2 (owner, 03-Dec-2026) — a bale's number may be corrected through
 * ✏️ Edit Bale. Inventory takes the new number on every row; BaleMovements
 * is append-only and keeps the old one on every earlier row. One `renumber`
 * row joins the two, and `resolver` reads every row as the bale it is about
 * TODAY. Pinned here: the Ref format, chains, a freed number given to another
 * bale, a number corrected back, design + number corrected together, rows
 * with odd or missing stamps, a hand-edited Ref, and the helper an executor
 * uses for a number on a decided sale.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');

const SRC = path.join(__dirname, '..', '..', '..', 'src');
const renumber = require(path.join(SRC, 'services/baleRenumber'));
const movementsRepo = require(path.join(SRC, 'repositories/baleMovementsRepository'));

const { resolver, currentNumber, locate, entryFor, parseRef, refFor } = renumber;

/** One movement row as the repository parses it. */
function mv(rowIndex, timestamp, baleNo, extra = {}) {
  return {
    rowIndex, timestamp, movedOn: String(timestamp).slice(0, 10), baleNo,
    design: '9006', shade: '3', container: 'Mar26', thans: 5,
    fromState: 'available @ IDUMOTA', toState: 'sold @ IDUMOTA', kind: 'sale',
    ref: 'ABBA', user: '777', current: false, ...extra,
  };
}

/** A correction row, as entryFor writes it and the repository reads it back. */
function rn(rowIndex, timestamp, from, to, extra = {}) {
  return mv(rowIndex, timestamp, to, {
    kind: 'renumber', ref: refFor(from, extra.fromDesign || ''),
    fromState: 'available @ IDUMOTA', toState: 'available @ IDUMOTA', ...extra,
  });
}

/* ── the row it writes ─────────────────────────────────────────────── */

test('entryFor: BaleNo is the new number, Ref names the old, the old identity is superseded', () => {
  const e = entryFor({ from: '6061', to: '6016', design: '9006', container: 'Mar26', shade: '3', thans: 5,
    state: 'available @ IDUMOTA', user: 'Krishna', on: '2026-12-03' });
  assert.equal(e.baleNo, '6016');
  assert.equal(e.kind, 'renumber');
  assert.equal(e.ref, 'was 6061');
  assert.equal(e.fromState, 'available @ IDUMOTA');
  assert.equal(e.toState, 'available @ IDUMOTA', 'a correction is not a move');
  assert.equal(e.movedOn, '2026-12-03');
  assert.deepEqual(e.supersedes, { design: '9006', baleNo: '6061', container: 'Mar26' });
});

test('entryFor: design changed in the same request → Ref carries the old design, supersedes the old identity', () => {
  const e = entryFor({ from: '6061', to: '6016', design: '9007', fromDesign: '9006', container: 'Mar26' });
  assert.equal(e.ref, 'was 6061 | 9006');
  assert.deepEqual(e.supersedes, { design: '9006', baleNo: '6061', container: 'Mar26' });
  // The same design in other letters is no change.
  assert.equal(entryFor({ from: '1', to: '2', design: '9037-D', fromDesign: '9037-d' }).ref, 'was 1');
  assert.match(entryFor({ from: '1', to: '2', design: 'X' }).movedOn, /^\d{4}-\d{2}-\d{2}$/, 'a day by default');
});

test('parseRef reads the written Ref and a hand-edited one; anything else is not a correction', () => {
  assert.deepEqual(parseRef('was 6061'), { from: '6061', fromDesign: '' });
  assert.deepEqual(parseRef('was 6061 | 9006'), { from: '6061', fromDesign: '9006' });
  assert.deepEqual(parseRef('Was  6061|9006 '), { from: '6061', fromDesign: '9006' }, 'no spaces round the bar');
  assert.deepEqual(parseRef('was 6061 |'), { from: '6061', fromDesign: '' }, 'an empty design part');
  assert.equal(parseRef('TR-1'), null);
  assert.equal(parseRef(''), null);
  assert.equal(parseRef('was'), null);
  assert.equal(parseRef('was 6061 by mistake'), null, 'free words are never read as a number');
});

/* ── writing it ────────────────────────────────────────────────────── */

test('record: one append carrying supersedes; a failing append is tried twice, returns 0, never throws', async () => {
  const orig = movementsRepo.append;
  try {
    const seen = [];
    movementsRepo.append = async (entries) => { seen.push(entries); return entries.length; };
    const n = await renumber.record({ from: '6061', to: '6016', design: '9006', container: 'Mar26' });
    assert.equal(n, 1);
    assert.equal(seen.length, 1);
    assert.equal(seen[0][0].kind, 'renumber');
    assert.deepEqual(seen[0][0].supersedes, { design: '9006', baleNo: '6061', container: 'Mar26' });

    let tries = 0;
    movementsRepo.append = async () => { tries += 1; throw new Error('quota'); };
    const zero = await renumber.record({ from: '6061', to: '6016', design: '9006' });
    assert.equal(zero, 0);
    assert.equal(tries, 2, 'tried twice');

    tries = 0;
    assert.equal(await renumber.record({ from: '', to: '6016', design: '9006' }), 0, 'no old number: nothing written');
    assert.equal(await renumber.record({ from: '6061', to: '', design: '9006' }), 0, 'no new number: nothing written');
    assert.equal(await renumber.record(undefined), 0);
    assert.equal(tries, 0);
  } finally {
    movementsRepo.append = orig;
  }
});

/* ── reading it back ───────────────────────────────────────────────── */

test('resolver: no correction anywhere → every row comes back as written', () => {
  const cur = resolver([mv(2, '2026-08-01T10:00:00.000Z', '6061')]);
  assert.deepEqual(cur(mv(2, '2026-08-01T10:00:00.000Z', '6061')), { design: '9006', baleNo: '6061', container: 'Mar26' });
  assert.deepEqual(resolver([])({}), { design: '', baleNo: '', container: '' });
  assert.deepEqual(resolver(null)(null), { design: '', baleNo: '', container: '' });
});

test('resolver: a row written before the correction is the bale under its new number; one after it is not', () => {
  const sale = mv(2, '2026-08-01T10:00:00.000Z', '6061');
  const fix = rn(3, '2026-12-03T09:00:00.000Z', '6061', '6016');
  const cur = resolver([sale, fix]);
  assert.equal(cur(sale).baleNo, '6016');
  assert.equal(cur(fix).baleNo, '6016', 'the correction row is itself the bale today');
  // Another bale given 6061 later (after the number was freed).
  assert.equal(cur(mv(9, '2026-12-05T09:00:00.000Z', '6061')).baleNo, '6061');
  // Another container's 6061 is another bale.
  assert.equal(cur(mv(1, '2026-08-01T10:00:00.000Z', '6061', { container: 'Jul26' })).baleNo, '6061');
  // Another design's 6061 is another bale.
  assert.equal(cur(mv(1, '2026-08-01T10:00:00.000Z', '6061', { design: '9037' })).baleNo, '6061');
});

test('resolver: a chain A → B → C is followed to the end', () => {
  const sale = mv(2, '2026-08-01T10:00:00.000Z', 'A');
  const moves = [sale, rn(3, '2026-09-01T10:00:00.000Z', 'A', 'B'),
    mv(4, '2026-09-02T10:00:00.000Z', 'B', { kind: 'dispatch' }),
    rn(5, '2026-10-01T10:00:00.000Z', 'B', 'C')];
  const cur = resolver(moves);
  assert.equal(cur(sale).baleNo, 'C');
  assert.equal(cur(moves[2]).baleNo, 'C');
  assert.equal(cur(moves[3]).baleNo, 'C');
});

test('resolver: a number corrected back (A → B, later B → A) ends on A and never loops', () => {
  const sale = mv(2, '2026-08-01T10:00:00.000Z', 'A');
  const mid = mv(4, '2026-09-02T10:00:00.000Z', 'B', { kind: 'dispatch' });
  const moves = [sale, rn(3, '2026-09-01T10:00:00.000Z', 'A', 'B'), mid, rn(5, '2026-10-01T10:00:00.000Z', 'B', 'A')];
  const cur = resolver(moves);
  assert.equal(cur(sale).baleNo, 'A');
  assert.equal(cur(mid).baleNo, 'A');
  // Rows with no stamp at all follow every correction — and still stop.
  assert.equal(cur({ design: '9006', baleNo: 'A', container: 'Mar26' }).baleNo, 'A');
});

test('resolver: the swap — a freed number given to another bale stays with each bale\'s own rows', () => {
  const xSale = mv(2, '2026-08-01T10:00:00.000Z', '6061');
  const ySale = mv(3, '2026-08-02T10:00:00.000Z', '6099');
  const moves = [xSale, ySale,
    rn(4, '2026-12-01T10:00:00.000Z', '6061', '6016'), // X takes 6016, frees 6061
    rn(5, '2026-12-02T10:00:00.000Z', '6099', '6061')]; // Y takes 6061
  const yLater = mv(6, '2026-12-03T10:00:00.000Z', '6061', { kind: 'return' });
  const cur = resolver([...moves, yLater]);
  assert.equal(cur(xSale).baleNo, '6016', 'X');
  assert.equal(cur(ySale).baleNo, '6061', 'Y — not pulled on to X\'s 6016');
  assert.equal(cur(yLater).baleNo, '6061', 'Y\'s own later row');
});

test('resolver: design and number corrected in one request', () => {
  const sale = mv(2, '2026-08-01T10:00:00.000Z', '6061');
  const fix = rn(3, '2026-12-03T09:00:00.000Z', '6061', '6016', { design: '9007', fromDesign: '9006' });
  const cur = resolver([sale, fix]);
  assert.deepEqual(cur(sale), { design: '9007', baleNo: '6016', container: 'Mar26' });
  // A 9007 bale that was ever 6061 is not this one.
  assert.equal(cur(mv(1, '2026-08-01T10:00:00.000Z', '6061', { design: '9007' })).baleNo, '6061');
});

test('resolver: 0746 = 746 = 746.0 — the sheet may hand a typed number back without its zero', () => {
  const sale = mv(2, '2026-08-01T10:00:00.000Z', '746');
  const fix = rn(3, '2026-12-03T09:00:00.000Z', '0746', '7460');
  assert.equal(resolver([sale, fix])(sale).baleNo, '7460');
  assert.equal(resolver([mv(2, '2026-08-01T10:00:00.000Z', '746.0'), fix])(mv(2, '2026-08-01T10:00:00.000Z', '746.0')).baleNo, '7460');
});

test('resolver: stamps the sheet hands back in other shapes still order the rows', () => {
  // Day-first, space-separated, and a serial number: the time decides.
  const shapes = [
    ['01/08/2026 10:00:00', '03/12/2026 09:00:00'],
    ['2026-08-01 10:00:00', '2026-12-03 09:00:00'],
    [46235.4, 46359.4],
  ];
  for (const [saleAt, fixAt] of shapes) {
    const sale = mv(50, saleAt, '6061'); // a row number that says nothing (a hand-sorted sheet)
    const fix = rn(10, fixAt, '6061', '6016');
    assert.equal(resolver([sale, fix])(sale).baleNo, '6016', `shape ${saleAt}`);
    const after = mv(5, typeof fixAt === 'number' ? fixAt + 1 : String(fixAt).replace('09:00', '11:00'), '6061');
    assert.equal(resolver([sale, fix, after])(after).baleNo, '6061', `shape ${fixAt}: a row after stays`);
  }
});

test('resolver: no time to read → the sheet row decides; nothing at all → the row follows the correction', () => {
  const fix = rn(10, 't-junk', '6061', '6016');
  assert.equal(resolver([fix])(mv(4, 'junk', '6061')).baleNo, '6016', 'row 4 is above row 10');
  assert.equal(resolver([fix])(mv(12, 'junk', '6061')).baleNo, '6061', 'row 12 was written after');
  assert.equal(resolver([fix])({ design: '9006', baleNo: '6061', container: 'Mar26' }).baleNo, '6016');
  // A row with a time, a correction with neither time nor row: never guessed.
  const bare = rn(0, '', '6061', '6016');
  assert.equal(resolver([bare])(mv(4, '2026-08-01T10:00:00.000Z', '6061')).baleNo, '6061');
  // Same instant, rows decide.
  const tie = rn(10, '2026-12-03T09:00:00.000Z', '6061', '6016');
  assert.equal(resolver([tie])(mv(9, '2026-12-03T09:00:00.000Z', '6061')).baleNo, '6016');
  assert.equal(resolver([tie])(mv(11, '2026-12-03T09:00:00.000Z', '6061')).baleNo, '6061');
});

test('resolver: a legacy row with no container joins the correction when one container is possible', () => {
  const legacy = mv(2, '2026-08-01T10:00:00.000Z', '6061', { container: '' });
  const fix = rn(3, '2026-12-03T09:00:00.000Z', '6061', '6016');
  assert.equal(resolver([legacy, fix])(legacy).baleNo, '6016');
  // Two containers' 6061 were both corrected: a blank row is never guessed.
  const other = rn(4, '2026-12-03T10:00:00.000Z', '6061', '6017', { container: 'Jul26' });
  assert.equal(resolver([legacy, fix, other])(legacy).baleNo, '6061');
  // A correction written with no container joins a row that has one.
  const blankFix = rn(3, '2026-12-03T09:00:00.000Z', '6061', '6016', { container: '' });
  assert.equal(resolver([blankFix])(mv(2, '2026-08-01T10:00:00.000Z', '6061')).baleNo, '6016');
});

test('resolver: a correction row that names the same number twice, or a Ref nobody can read, changes nothing', () => {
  const sale = mv(2, '2026-08-01T10:00:00.000Z', '6061');
  assert.equal(resolver([sale, rn(3, '2026-12-03T09:00:00.000Z', '6061', '06061')])(sale).baleNo, '6061');
  assert.equal(resolver([sale, mv(3, '2026-12-03T09:00:00.000Z', '6016', { kind: 'renumber', ref: 'oops' })])(sale).baleNo, '6061');
  // `Kind` in other letters is still a correction.
  assert.equal(resolver([sale, rn(3, '2026-12-03T09:00:00.000Z', '6061', '6016', { kind: 'RENUMBER' })])(sale).baleNo, '6016');
});

test('currentNumber: a number written down earlier, with and without its time', () => {
  const moves = [rn(3, '2026-12-03T09:00:00.000Z', '6061', '6016')];
  const was = { design: '9006', baleNo: '6061', container: 'Mar26' };
  assert.deepEqual(currentNumber(moves, { ...was, at: '2026-08-01T10:00:00.000Z' }),
    { design: '9006', baleNo: '6016', container: 'Mar26', changed: true });
  assert.equal(currentNumber(moves, { ...was, at: '2026-12-04T10:00:00.000Z' }).changed, false);
  assert.equal(currentNumber(moves, was).baleNo, '6016', 'no time: every correction is followed');
  assert.equal(currentNumber([], was).changed, false);
});

/* ── a number on a decided sale ─────────────────────────────────────── */

test('locate: a Sell Bale item (number + store only) is found through the sale\'s own movement row', () => {
  const moves = [
    mv(2, '2026-08-01T10:00:00.000Z', '6061', { movedOn: '2026-08-01' }),
    // Another design's 6061, sold elsewhere, never corrected.
    mv(3, '2026-08-01T11:00:00.000Z', '6061', { design: '9037', container: 'Jul26', fromState: 'available @ Kano office', ref: 'CJE' }),
    rn(4, '2026-12-03T09:00:00.000Z', '6061', '6016'),
  ];
  const ctx = { customer: 'ABBA', salesDate: '2026-08-01', at: '2026-08-01T12:00:00.000Z' };
  const out = locate(moves, { type: 'package', packageNo: '6061', warehouse: 'IDUMOTA' }, ctx);
  assert.equal(out.baleNo, '6016');
  assert.equal(out.changed, true);
  // The other design's sale, in its own store, is left alone.
  const kano = locate(moves, { type: 'package', packageNo: '6061', warehouse: 'Kano office' }, { customer: 'CJE', salesDate: '2026-08-01' });
  assert.equal(kano.baleNo, '6061');
  assert.equal(kano.changed, false);
  // A bundle item carries its design: the design decides.
  assert.equal(locate(moves, { type: 'than', packageNo: '6061', thanNo: 2, design: '9006' }, ctx).baleNo, '6016');
});

test('locate: two bales fit and nothing tells them apart → the number comes back unchanged, marked ambiguous', () => {
  const moves = [
    mv(2, '2026-08-01T10:00:00.000Z', '6061'),
    mv(3, '2026-08-01T10:00:00.000Z', '6061', { design: '9037' }),
    rn(4, '2026-12-03T09:00:00.000Z', '6061', '6016'),
  ];
  const out = locate(moves, { type: 'package', packageNo: '6061', warehouse: 'IDUMOTA' }, { customer: 'ABBA' });
  assert.deepEqual([out.baleNo, out.changed, out.ambiguous], ['6061', false, true]);
  // A number nobody ever corrected is not looked up at all.
  assert.deepEqual([locate(moves, { packageNo: '7000' }).baleNo, locate(moves, { packageNo: '7000' }).ambiguous], ['7000', false]);
});

test('locate: a sale older than the movement log — the design and the corrections of one container decide', () => {
  const moves = [rn(4, '2026-12-03T09:00:00.000Z', '6061', '6016')];
  assert.equal(locate(moves, { packageNo: '6061', design: '9006' }, { at: '2026-07-01T10:00:00.000Z' }).baleNo, '6016');
  assert.equal(locate(moves, { packageNo: '6061' }, { at: '2026-07-01T10:00:00.000Z' }).ambiguous, true, 'no design, no sale row: not guessed');
  // A sale decided AFTER the correction already named the new number.
  assert.equal(locate(moves, { packageNo: '6061', design: '9006' }, { at: '2026-12-04T10:00:00.000Z' }).changed, false);
});

test('currentNumberFor: reads the log once when handed none; an unreadable log hands the number back', async () => {
  const orig = movementsRepo.getAll;
  try {
    let reads = 0;
    movementsRepo.getAll = async () => { reads += 1; return [mv(2, '2026-08-01T10:00:00.000Z', '6061'), rn(4, '2026-12-03T09:00:00.000Z', '6061', '6016')]; };
    const out = await renumber.currentNumberFor({ packageNo: '6061', warehouse: 'IDUMOTA' }, { customer: 'ABBA' });
    assert.equal(out.baleNo, '6016');
    assert.equal(reads, 1);
    const given = await renumber.currentNumberFor({ packageNo: '6061', design: '9006' }, { moves: [] });
    assert.equal(given.baleNo, '6061');
    assert.equal(reads, 1, 'handed rows: no read');
    movementsRepo.getAll = async () => { throw new Error('down'); };
    const down = await renumber.currentNumberFor({ packageNo: '6061' });
    assert.deepEqual([down.baleNo, down.changed], ['6061', false]);
  } finally {
    movementsRepo.getAll = orig;
  }
});

test('locate: a customer written as an alias on the movement row still finds the sale', () => {
  const moves = [mv(2, '2026-08-01T10:00:00.000Z', '6061', { ref: 'Abba Stores' }), rn(4, '2026-12-03T09:00:00.000Z', '6061', '6016')];
  const out = locate(moves, { type: 'package', packageNo: '6061', warehouse: 'IDUMOTA' }, { customer: 'ABBA', salesDate: '2026-08-01' });
  assert.equal(out.baleNo, '6016');
});
