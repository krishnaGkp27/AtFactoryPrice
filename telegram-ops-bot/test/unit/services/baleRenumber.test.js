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
  // EDB-2 review — parseRef also says whether the Ref is store-scoped
  // (contract C1); an unscoped Ref reads `scoped: false, stores: []`.
  const plain = { scoped: false, stores: [], home: [] };
  assert.deepEqual(parseRef('was 6061'), { from: '6061', fromDesign: '', ...plain });
  assert.deepEqual(parseRef('was 6061 | 9006'), { from: '6061', fromDesign: '9006', ...plain });
  assert.deepEqual(parseRef('Was  6061|9006 '), { from: '6061', fromDesign: '9006', ...plain }, 'no spaces round the bar');
  assert.deepEqual(parseRef('was 6061 |'), { from: '6061', fromDesign: '', ...plain }, 'an empty design part');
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

/* ── EDB-2 review — store-scoped corrections, two bales of one identity ── */

test('entryFor / refFor: shared → the Ref and supersedes name the stores; not shared → today\'s Ref', () => {
  const e = entryFor({ from: '6061', to: '6016', design: '9006', container: 'Mar26', shared: true, stores: ['IDUMOTA', 'Lagos', 'idumota'] });
  assert.equal(e.ref, 'was 6061 @ IDUMOTA; Lagos');
  assert.deepEqual(e.supersedes, { design: '9006', baleNo: '6061', container: 'Mar26', stores: ['IDUMOTA', 'Lagos'] });
  assert.equal(entryFor({ from: '6061', to: '6016', design: '9007', fromDesign: '9006', shared: true, stores: ['IDUMOTA'] }).ref,
    'was 6061 | 9006 @ IDUMOTA');
  assert.equal(entryFor({ from: '6061', to: '6016', design: '9006', shared: true, stores: [] }).ref, 'was 6061 @ -');
  const plain = entryFor({ from: '6061', to: '6016', design: '9006', container: 'Mar26', shared: false, stores: ['IDUMOTA'] });
  assert.equal(plain.ref, 'was 6061');
  assert.deepEqual(plain.supersedes, { design: '9006', baleNo: '6061', container: 'Mar26' });
});

test('parseRef reads the store-scoped Ref', () => {
  assert.deepEqual(parseRef('was 6061 @ IDUMOTA; Lagos'), { from: '6061', fromDesign: '', scoped: true, stores: ['IDUMOTA', 'Lagos'], home: ['IDUMOTA', 'Lagos'] });
  assert.deepEqual(parseRef('was 6061 | 9006 @ IDUMOTA'), { from: '6061', fromDesign: '9006', scoped: true, stores: ['IDUMOTA'], home: ['IDUMOTA'] });
  assert.deepEqual(parseRef('was 6061 @ -'), { from: '6061', fromDesign: '', scoped: true, stores: [], home: [] });
  assert.deepEqual(parseRef('was 6061@Kano office'), { from: '6061', fromDesign: '', scoped: true, stores: ['Kano office'], home: ['Kano office'] });
});

/* ── review 4, finding A: the home stores of a correction ─────────── */

test('review 4 A: an unscoped correction of a bale in two stores records them as its home, and never scopes by them', () => {
  const two = entryFor({ from: '6061', to: '6016', design: '9006', container: 'Mar26', stores: ['IDUMOTA', 'Lagos', 'idumota'] });
  assert.equal(two.ref, 'was 6061 [IDUMOTA; Lagos]');
  assert.deepEqual(two.supersedes, { design: '9006', baleNo: '6061', container: 'Mar26' }, 'not store-scoped');
  assert.equal(entryFor({ from: '6061', to: '6016', design: '9006', fromDesign: '9043-A', stores: ['IDUMOTA', 'Lagos'] }).ref,
    'was 6061 | 9043-A [IDUMOTA; Lagos]');
  assert.equal(entryFor({ from: '6061', to: '6016', design: '9006', stores: ['IDUMOTA'] }).ref, 'was 6061', 'one store: exactly as before');
  assert.equal(entryFor({ from: '6061', to: '6016', design: '9006', stores: ['IDUMOTA', 'Lagos'], shared: true }).ref,
    'was 6061 @ IDUMOTA; Lagos', 'scoped: its list is scope and home');
  assert.deepEqual(parseRef('was 6061 [IDUMOTA; Lagos]'), { from: '6061', fromDesign: '', scoped: false, stores: [], home: ['IDUMOTA', 'Lagos'] });
  assert.deepEqual(parseRef('was 6061 | 9006 [IDUMOTA; Lagos]'), { from: '6061', fromDesign: '9006', scoped: false, stores: [], home: ['IDUMOTA', 'Lagos'] });
  assert.equal(refFor('6061', '', undefined, ['A', 'B']), 'was 6061 [A; B]');
  // The bracket list does not scope: a row in a third store still follows.
  const kano = mv(2, '2026-08-01T10:00:00.000Z', '6061', { fromState: 'available @ Kano office', toState: 'sold @ Kano office' });
  const fix = rn(9, '2026-12-03T09:00:00.000Z', '6061', '6016', { ref: 'was 6061 [IDUMOTA; Lagos]' });
  assert.equal(resolver([kano, fix])(kano).baleNo, '6016');
});

test('review 4 A: a legacy blank-container row in the bale\'s SECOND store follows it after the freed number is reused', () => {
  const blank = { container: '' };
  // X: than sold from Lagos in August (logged before the container backfill); the rest in IDUMOTA.
  const lagosSale = mv(2, '2026-08-10T09:00:00.000Z', '6061', { ...blank, fromState: 'available @ Lagos', toState: 'sold @ Lagos' });
  const reuse = mv(4, '2026-12-20T09:00:00.000Z', '6061', { container: 'Dec26', kind: 'intake', fromState: '', toState: 'available @ Lagos', ref: '' });
  const state = { fromState: 'available @ IDUMOTA', toState: 'available @ IDUMOTA' };
  const homed = rn(3, '2026-12-03T09:00:00.000Z', '6061', '6016', { ...state, ref: 'was 6061 [IDUMOTA; Lagos]' });
  assert.equal(resolver([lagosSale, homed, reuse])(lagosSale).baleNo, '6016', 'Lagos is one of X\'s home stores');
  // Without the home list the state label names IDUMOTA only: the strict rule stands (as at the earlier round).
  const plain = rn(3, '2026-12-03T09:00:00.000Z', '6061', '6016', { ...state, ref: 'was 6061' });
  assert.equal(resolver([lagosSale, plain, reuse])(lagosSale).baleNo, '6061');
  // An EMPTY home (no list, no store on the state label) is unknown: the excuse applies.
  const unknown = rn(3, '2026-12-03T09:00:00.000Z', '6061', '6016', { fromState: 'sold', toState: 'sold', ref: 'was 6061' });
  assert.equal(resolver([lagosSale, unknown, reuse])(lagosSale).baleNo, '6016');
  // A store OUTSIDE the home with a container first seen after the correction keeps the strict rule.
  const kanoSale = mv(2, '2026-08-10T09:00:00.000Z', '6061', { ...blank, fromState: 'available @ Kano office', toState: 'sold @ Kano office', ref: 'MUSA' });
  const kanoLater = mv(5, '2026-12-04T09:00:00.000Z', '6061', { container: 'Jul26', fromState: 'available @ Kano office', toState: 'sold @ Kano office', ref: 'MUSA' });
  assert.equal(resolver([kanoSale, homed, kanoLater])(kanoSale).baleNo, '6061');
});

/* ── review 4, finding C: one run sold both bales ─────────────────── */

test('review 4 C: locate — one run sold two bales of the number: both identities, each under its number today', () => {
  const at = '2026-11-20T09:00:00.000Z';
  const x = mv(2, at, '6061', { ref: 'ABBA' });
  const y = mv(3, at, '6061', { design: '44200', container: 'Jul26', ref: 'ABBA' });
  const fix = rn(9, '2026-12-01T09:00:00.000Z', '6061', '6016', { fromState: 'sold @ IDUMOTA', toState: 'sold @ IDUMOTA' });
  const ctx = { warehouse: 'IDUMOTA', customer: 'ABBA', customerNames: ['ABBA'], salesDate: '2026-11-20' };
  const one = locate([x, y, fix], { packageNo: '6061' }, { ...ctx, at: '2026-11-20T09:00:30.000Z' });
  assert.equal(one.ambiguity, 'run');
  assert.equal(one.bales, 2);
  assert.deepEqual(one.identities.map((i) => [i.design, i.baleNo, i.container, i.day]).sort(),
    [['44200', '6061', 'Jul26', '2026-11-20'], ['9006', '6016', 'Mar26', '2026-11-20']]);
  // No window: still nothing told.
  assert.equal(locate([x, y, fix], { packageNo: '6061' }, ctx).ambiguity, 'sales');
  // Two runs inside the window: nothing told.
  const y2 = { ...y, timestamp: '2026-11-20T09:00:20.000Z' };
  const two = locate([x, y2, fix], { packageNo: '6061' }, { ...ctx, at: '2026-11-20T09:00:30.000Z' });
  assert.equal(two.ambiguity, 'sales');
  assert.equal(two.identities, undefined);
});

test('resolver: a store-scoped correction reaches only rows of its stores; the other bale keeps its history', () => {
  const kanoSale = mv(2, '2026-09-01T10:00:00.000Z', '6061', { fromState: 'available @ Kano office', toState: 'sold @ Kano office', ref: 'CJE' });
  const idumotaRecv = mv(3, '2026-08-01T10:00:00.000Z', '6061', { kind: 'receive', fromState: '', toState: 'available @ IDUMOTA' });
  const intoIdumota = mv(4, '2026-08-02T10:00:00.000Z', '6061', { kind: 'receive', fromState: 'in_transit @ Lagos', toState: 'available @ idumota' });
  const noStore = mv(5, '2026-08-03T10:00:00.000Z', '6061', { fromState: '', toState: '' });
  const fix = rn(9, '2026-12-03T09:00:00.000Z', '6061', '6016', { ref: 'was 6061 @ IDUMOTA' });
  const cur = resolver([kanoSale, idumotaRecv, intoIdumota, noStore, fix]);
  assert.equal(cur(kanoSale).baleNo, '6061', 'the Kano bale keeps its number');
  assert.equal(cur(idumotaRecv).baleNo, '6016');
  assert.equal(cur(intoIdumota).baleNo, '6016', 'either state may name the store, any letter case');
  assert.equal(cur(noStore).baleNo, '6061', 'a row whose store is unknown is never guessed into the scope');
  // A number looked up with its store.
  const was = { design: '9006', baleNo: '6061', container: 'Mar26', at: '2026-09-01T10:00:00.000Z' };
  assert.equal(currentNumber([fix], { ...was, warehouse: 'IDUMOTA' }).baleNo, '6016');
  assert.equal(currentNumber([fix], { ...was, warehouse: 'Kano office' }).baleNo, '6061');
  assert.equal(currentNumber([fix], was).baleNo, '6061', 'no store: a scoped correction does not reach it');
  // `@ -` reaches no row at all.
  assert.equal(resolver([idumotaRecv, rn(9, '2026-12-03T09:00:00.000Z', '6061', '6016', { ref: 'was 6061 @ -' })])(idumotaRecv).baleNo, '6061');
});

test('resolver (finding 10): a correction written with no container never joins another container\'s bale', () => {
  // P: legacy bale with no container, sold to ABBA, corrected 6061 → 6016.
  // Q: 9006 | 6061 | Jul26, another bale, sold to CJE before the correction.
  const pSale = mv(2, '2026-08-10T10:00:00.000Z', '6061', { container: '', ref: 'ABBA' });
  const qSale = mv(3, '2026-09-01T10:00:00.000Z', '6061', { container: 'Jul26', ref: 'CJE' });
  const fix = rn(4, '2026-12-03T09:00:00.000Z', '6061', '6016', { container: '' });
  const cur = resolver([pSale, qSale, fix]);
  assert.equal(cur(pSale).baleNo, '6016', 'P follows its own correction');
  assert.equal(cur(qSale).baleNo, '6061', 'Q is another bale');
  assert.equal(resolver([qSale, fix])(qSale).baleNo, '6061', 'Q with no row of P in the log either');
  // Mirror: a blank row and corrections of one container, but the log knows
  // a bale of another container under that design and number.
  const blank = mv(2, '2026-08-05T10:00:00.000Z', '6061', { container: '', ref: 'CJE' });
  const jul = mv(3, '2026-08-06T10:00:00.000Z', '6061', { container: 'Jul26', ref: 'CJE' });
  const marFix = rn(4, '2026-12-03T09:00:00.000Z', '6061', '6016', { container: 'Mar26' });
  assert.equal(resolver([blank, jul, marFix])(blank).baleNo, '6061', 'two containers known: nothing guessed');
  assert.equal(resolver([blank, marFix])(blank).baleNo, '6016', 'one container known: the legacy row joins it');
});

test('resolver (review 2, finding 10): a bale that takes the freed number AFTER the correction does not unlink the older blank-container rows', () => {
  // X: legacy sale row with a blank container, then corrected 6061 → 6016 (Mar26).
  const xSale = mv(2, '2026-08-10T10:00:00.000Z', '6061', { container: '', ref: 'ABBA' });
  const fix = rn(3, '2026-12-03T09:00:00.000Z', '6061', '6016', { container: 'Mar26' });
  // Later a Dec26 bale of the same design receives the freed 6061 and is sold.
  const decIn = mv(4, '2026-12-20T09:00:00.000Z', '6061', { container: 'Dec26', kind: 'intake', ref: '', fromState: '', toState: 'available @ IDUMOTA' });
  const decSale = mv(5, '2026-12-22T09:00:00.000Z', '6061', { container: 'Dec26', ref: 'MUSA' });
  const cur = resolver([xSale, fix, decIn, decSale]);
  assert.equal(cur(xSale).baleNo, '6016', 'the old sale still follows its correction');
  assert.equal(cur(decIn).baleNo, '6061', 'the new bale keeps the freed number');
  assert.equal(cur(decSale).baleNo, '6061');
  // A container already in the log BEFORE the correction still refuses.
  const julBefore = mv(6, '2026-09-01T09:00:00.000Z', '6061', { container: 'Jul26', ref: 'CJE' });
  assert.equal(resolver([xSale, julBefore, fix, decIn])(xSale).baleNo, '6061', 'two containers before the correction: nothing guessed');
});

test('resolver (review 3, finding 3): another bale\'s legacy blank rows in ANOTHER store are not attached to the corrected bale', () => {
  // Y = 9006 | 6061 | Jul26 in Kano office, received before PL-3 (intake writes
  // no movement row); its August sale was logged with a blank container.
  const yAug = mv(2, '2026-08-10T09:00:00.000Z', '6061', { container: '', ref: 'MUSA', fromState: 'available @ Kano office', toState: 'sold @ Kano office' });
  // X = 9006 | 6061 | Mar26 in IDUMOTA is corrected to 6016 (unscoped).
  const fix = rn(3, '2026-12-01T09:00:00.000Z', '6061', '6016', { container: 'Mar26' });
  // Y's first row that names Jul26 comes after the correction.
  const yDec = mv(4, '2026-12-02T09:00:00.000Z', '6061', { container: 'Jul26', ref: 'MUSA', fromState: 'available @ Kano office', toState: 'sold @ Kano office' });
  const cur = resolver([yAug, fix, yDec]);
  assert.equal(cur(yAug).baleNo, '6061', 'Y\'s August row stays on its own number');
  assert.equal(cur(yDec).baleNo, '6061');
  // Before Jul26 appears, the one-container rule still joins the blank row.
  assert.equal(resolver([yAug, fix])(yAug).baleNo, '6016', 'one container known: the legacy row joins it');
  // A scoped correction's own stores are its list.
  const scoped = rn(3, '2026-12-01T09:00:00.000Z', '6061', '6016', { container: 'Mar26', ref: 'was 6061 @ Kano office' });
  assert.equal(resolver([yAug, scoped, yDec])(yAug).baleNo, '6016', 'Kano office is the corrected bale\'s own store');
});

test('locate (review 3, finding 2): two bales of one number sold to the customer that day — the approval time decides, or nothing is guessed', () => {
  const x = mv(2, '2026-11-20T09:00:00.000Z', '6061', { ref: 'ABBA' });
  const y = mv(3, '2026-11-20T10:00:00.000Z', '6061', { design: '44200', container: 'Jul26', ref: 'ABBA' });
  const fix = rn(4, '2026-12-01T09:00:00.000Z', '6061', '6016', { container: 'Mar26' });
  const item = { packageNo: '6061', warehouse: 'IDUMOTA' };
  const ctx = (at) => ({ customer: 'ABBA', customerNames: ['ABBA'], salesDate: '2026-11-20', at });
  const s1 = locate([x, y, fix], item, ctx('2026-11-20T09:00:20.000Z'));
  assert.equal(s1.baleNo, '6016'); assert.equal(s1.ambiguous, false);
  const s2 = locate([x, y, fix], item, ctx('2026-11-20T10:00:20.000Z'));
  assert.equal(s2.baleNo, '6061'); assert.equal(s2.design, '44200'); assert.equal(s2.ambiguous, false);
  for (const at of ['2026-11-20T09:30:00.000Z', '', 'not a time']) {
    const r = locate([x, y, fix], item, ctx(at));
    assert.equal(r.baleNo, '6061'); assert.equal(r.ambiguous, true); assert.equal(r.ambiguity, 'sales'); assert.equal(r.bales, 2);
  }
  // Both rows within the window: still nothing guessed.
  const y2 = { ...y, timestamp: '2026-11-20T09:01:00.000Z' };
  assert.equal(locate([x, y2, fix], item, ctx('2026-11-20T09:00:30.000Z')).ambiguity, 'sales');
  // The other ambiguity (no sale row) carries no `sales` reason.
  assert.equal(locate([fix], item, ctx('2026-11-20T09:00:20.000Z')).ambiguity, undefined);
});

test('instantOf (finding 14): an out-of-range day, month or time is unreadable, never rolled over', () => {
  const { instantOf } = renumber._internals;
  for (const s of ['31/02/2026', '12/25/2026 10:00:00', '13/13/2026', '2026-02-30', '2026-13-01T10:00:00Z', '03/12/2026 25:00', '2026-12-03 10:61:00']) {
    assert.ok(Number.isNaN(instantOf(s)), `${s} → NaN`);
  }
  assert.equal(new Date(instantOf('29/02/2028')).toISOString(), '2028-02-29T00:00:00.000Z');
  assert.equal(new Date(instantOf('03/12/2026 10:00:00')).toISOString(), '2026-12-03T10:00:00.000Z');
  assert.equal(new Date(instantOf('2026-12-03T10:00:00+01:00')).toISOString(), '2026-12-03T09:00:00.000Z');
  // An unreadable time leaves the order to the sheet row.
  const fix = rn(10, '31/02/2026 09:00:00', '6061', '6016');
  assert.equal(resolver([fix])(mv(4, '2026-12-05T10:00:00.000Z', '6061')).baleNo, '6016', 'row 4 is above row 10');
});

test('locate (findings 12, 13): with every spelling of the customer known, another customer\'s sale is not this sale', () => {
  // A's sale predates the log; 6061 was freed by the correction and given to
  // a new 44200 bale sold to MUSA.
  const moves = [
    rn(3, '2026-12-01T09:00:00.000Z', '6061', '6016', { container: 'Mar26' }),
    mv(4, '2026-12-02T10:00:00.000Z', '6061', { design: '44200', container: 'Dec26', ref: 'MUSA', movedOn: '2026-12-02' }),
  ];
  const item = { type: 'package', packageNo: '6061', warehouse: 'IDUMOTA' };
  const strict = locate(moves, item, { customer: 'ABBA', customerNames: ['ABBA', 'Abba Stores'], salesDate: '2026-07-20', at: '2026-07-20T10:00:00.000Z' });
  assert.deepEqual([strict.baleNo, strict.changed, strict.ambiguous, strict.touched], ['6061', false, true, true]);
  // The alias is still found when it is one of the spellings.
  const own = [mv(2, '2026-08-01T10:00:00.000Z', '6061', { ref: 'Abba Stores' }), rn(4, '2026-12-03T09:00:00.000Z', '6061', '6016')];
  assert.equal(locate(own, item, { customer: 'ABBA', customerNames: ['ABBA', 'Abba Stores'], salesDate: '2026-08-01' }).baleNo, '6016');
  // Another day, spellings known: not this sale.
  assert.equal(locate(own, item, { customer: 'ABBA', customerNames: ['ABBA', 'Abba Stores'], salesDate: '2026-09-09' }).changed, false);
  // Finding 13: a pre-log sale of 9006 | 6061 with no container, while the
  // log also knows a Jul26 bale of 9006 | 6061 (sold in another store): the
  // Mar26 correction is not picked for it.
  const two = [mv(2, '2026-08-01T10:00:00.000Z', '6061', { container: 'Jul26', ref: 'CJE', fromState: 'available @ Lagos', toState: 'sold @ Lagos' }),
    rn(3, '2026-12-03T09:00:00.000Z', '6061', '6016', { container: 'Mar26' })];
  const q = locate(two, { packageNo: '6061', design: '9006', warehouse: 'IDUMOTA' }, { at: '2026-07-15T10:00:00.000Z' });
  assert.deepEqual([q.baleNo, q.changed, q.ambiguous, q.touched], ['6061', false, true, true]);
  // Without the Jul26 bale in the log, the one container decides (as before).
  assert.equal(locate([two[1]], { packageNo: '6061', design: '9006', warehouse: 'IDUMOTA' }, { at: '2026-07-15T10:00:00.000Z' }).baleNo, '6016');
  // Touched is false for a number no correction ever replaced, true otherwise.
  assert.equal(locate(two, { packageNo: '7000' }).touched, false);
  assert.equal(locate([], { packageNo: '6061' }).touched, false);
});

test('locate: a store-scoped correction — the sale in the other store keeps its number', () => {
  const moves = [
    mv(2, '2026-09-01T10:00:00.000Z', '6061', { fromState: 'available @ Kano office', toState: 'sold @ Kano office', ref: 'CJE', movedOn: '2026-09-01' }),
    mv(3, '2026-08-01T10:00:00.000Z', '6061', { ref: 'ABBA', movedOn: '2026-08-01' }),
    rn(4, '2026-12-03T09:00:00.000Z', '6061', '6016', { ref: 'was 6061 @ IDUMOTA' }),
  ];
  const kano = locate(moves, { packageNo: '6061', warehouse: 'Kano office' }, { customer: 'CJE', salesDate: '2026-09-01' });
  assert.deepEqual([kano.baleNo, kano.changed, kano.touched], ['6061', false, true]);
  const idu = locate(moves, { packageNo: '6061', warehouse: 'IDUMOTA' }, { customer: 'ABBA', salesDate: '2026-08-01' });
  assert.deepEqual([idu.baleNo, idu.changed], ['6016', true]);
});

test('successors: every number a correction moved this one to, followed to today; scoped and design-narrowed', () => {
  const moves = [
    rn(3, '2026-09-01T10:00:00.000Z', '6061', '6016'),
    rn(4, '2026-10-01T10:00:00.000Z', '6016', '6099'),
    rn(5, '2026-11-01T10:00:00.000Z', '6061', '7001', { design: '9037', container: 'Jul26' }),
    rn(6, '2026-11-02T10:00:00.000Z', '6061', '7002', { ref: 'was 6061 @ Kano office' }),
  ];
  assert.deepEqual(renumber.successors(moves, { packageNo: '6061', warehouse: 'IDUMOTA' }), ['6099', '7001']);
  assert.deepEqual(renumber.successors(moves, { packageNo: '6061', design: '9006', warehouse: 'Kano office' }), ['6099', '7002']);
  assert.deepEqual(renumber.successors(moves, { packageNo: '5555' }), []);
});
