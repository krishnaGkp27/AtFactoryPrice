'use strict';

/**
 * RET-9 — the conditions the independent review found without a test: small
 * turns of the look-up, of the undo of a sale, and of what the admins are told
 * when the credit booked is not the one on the card.
 *
 * "Older" goods: `spoil` makes every sale so far one from before 29-Dec-2026
 * and writes a wrong figure over every sold row's rate cell.
 */

process.env.ADMIN_IDS = '777,888';
process.env.EMPLOYEE_IDS = '555';

const test = require('node:test');
const assert = require('node:assert/strict');
const w = require('../helpers/saleWorld');
const { lastKb } = require('../helpers/charFixture');

const {
  than, reset, sellThans, sellOneThan, overwriteRate, rates, run, request, requestOf, queueRow, statusOf, rateCell,
  credited, book, typedReturn, tileReturn, approve, cellsOf,
} = w;
const { atChargedRates } = w.req('services/chargedRate');
const queueRepo = w.req('repositories/approvalQueueRepository');
const movesRepo = w.req('repositories/baleMovementsRepository');
const customers = w.req('repositories/customersRepository');
const cards = w.req('services/approvalCards');
const accounting = w.req('services/accountingService');
const baleRenumber = w.req('services/baleRenumber');

const CELL = 8888;
const bale = (pkg, n, o = {}) => Array.from({ length: n }, (_, i) => than(pkg, i + 1, o));
const spoil = () => {
  w.asOlderSales();
  w.fake._store.get('Inventory').slice(1).forEach((r) => { if (r[7] === 'sold') w.writtenOver(r, CELL); });
  w.inventoryRepository.invalidateCache();
};
/** `store bale/than rate` of every row, at the charged rates. */
const charged = async () => (await atChargedRates(await w.inventoryRepository.getAll(true)))
  .map((r) => `${r.warehouse} ${r.packageNo}/${r.thanNo} ${r.pricePerYard}`);

/* The doors' own shapes: Sell Bale and a scanned PDF name the store on each item, Sell Bundles and the typed line on the request. */
const head = { action: 'sale_bundle', customer: 'Buyer One', customerId: 'CUS-1', salesDate: '2026-12-01' };
const bales = (nos, wh, map, by) => run({ ...head, items: nos.map((p) => ({ type: 'package', packageNo: p, ...(wh ? { warehouse: wh } : {}) })), yardsByDesign: by }, rates(map));
const thans = (items, wh, map) => run({ ...head, warehouse: wh, items }, rates(map));
const oldItem = (packageNo) => ({ type: 'than', packageNo, thanNo: 1, baleUid: '', yards: 30, design: '44200', shade: '1' });
const revertOf = (sale) => run({ action: 'revert_sale_bundle', saleRefId: sale.id, customer: 'Buyer One' });
const both = async (id) => { await approve(id, '777'); return (await approve(id, '888')).reply; };
const record = (id) => cards.buildCardFromActionJSON(requestOf(id), { decided: true });
/** Raise a return as the bot did before RET-9: from the stock cells alone. */
async function raisedBefore(raise) {
  const orig = queueRepo.getAllWithRowIndex;
  queueRepo.getAllWithRowIndex = async () => [];
  try { return await raise(); } finally { queueRepo.getAllWithRowIndex = orig; }
}

/* ── which sale sold it ─────────────────────────────────────────────────── */

test('one number in two stores: the store may stand on the items, on the request, or nowhere', async () => {
  reset([...bale('8801', 2), than('8801', 1, { wh: 'IDUMOTA', uid: 'ID-1' }), than('8801', 2, { wh: 'IDUMOTA', uid: 'ID-2' })]);
  await bales(['8801'], 'Lagos', { 44200: 1450 }, { 44200: 60 });
  await bales(['8801'], 'IDUMOTA', { 44200: 1500 }, { 44200: 60 });
  spoil();
  assert.deepEqual(await charged(), ['Lagos 8801/1 1450', 'Lagos 8801/2 1450', 'IDUMOTA 8801/1 1500', 'IDUMOTA 8801/2 1500']);
  // On the request only, rows without an id of their own.
  reset([than('8801', 1, { uid: '' }), than('8801', 1, { wh: 'IDUMOTA', uid: '' })]);
  await thans([oldItem('8801')], 'Lagos', { 44200: 1450 });
  await thans([oldItem('8801')], 'IDUMOTA', { 44200: 1500 });
  spoil();
  assert.deepEqual(await charged(), ['Lagos 8801/1 1450', 'IDUMOTA 8801/1 1500']);
  // A sale that names no store at all.
  reset(bale('8801', 1));
  await bales(['8801'], '', { 44200: 1450 }, { 44200: 30 });
  spoil();
  assert.deepEqual(await charged(), ['Lagos 8801/1 1450']);
});

test('a sale sent twice: only goods of THIS bale that came back BETWEEN the two make it a guess', async () => {
  const twins = async (move) => {
    reset(bale('8801', 3));
    const a = await sellThans(['8801/1', '8801/2'], 1450);
    const b = await sellThans(['8801/1', '8801/2', '8801/3'], 1500);
    assert.equal(b.res.ok, true);
    // An hour apart, each with the history line it wrote.
    const lines = w.fake._store.get('BaleMovements').slice(1);
    [['2026-12-01T10:00:00.000Z', a], ['2026-12-01T12:00:00.000Z', b]].forEach(([at, s], i) => { lines[i][0] = at; queueRow(s.id)[6] = at; });
    const m = { at: '2026-12-01T11:00:00.000Z', no: '8801', from: 'sold @ Lagos', to: 'available @ Lagos', kind: 'return', ...move };
    w.fake._store.get('BaleMovements').push([m.at, m.at.slice(0, 10), m.no, '44200', '1', 'Jul26', '1', m.from, m.to, m.kind, 'Buyer One', 'x', '']);
    spoil();
    return (await charged()).map((x) => Number(x.split(' ').pop()));
  };
  const told = [1450, 1450, 1500];
  assert.deepEqual(await twins({}), [CELL, CELL, 1500], 'a than came back in between: no telling');
  assert.deepEqual(await twins({ at: '2026-11-20T09:00:00.000Z' }), told, 'before the first');
  assert.deepEqual(await twins({ at: '2026-12-10T09:00:00.000Z' }), told, 'after the second');
  assert.deepEqual(await twins({ no: '9900' }), told, 'another bale');
  assert.deepEqual(await twins({ from: 'in_transit @ Kano', kind: 'transfer' }), told, 'a transfer is no comeback');
  assert.deepEqual(await twins({ kind: 'renumber' }), told, 'nor is a correction of the label');
  assert.deepEqual(await twins({ kind: 'restart' }), [CELL, CELL, 1500], 'a restarted sale puts goods back too');
  assert.deepEqual(await twins({ kind: 'correction' }), [1500, 1500, 1500], 'an admin\'s typed un-sell takes back every than: what is sold now, the later sale sold');
});

test('…and a comeback is seen under the number the bale carried then', async () => {
  reset(bale('8801', 2));
  await sellThans(['8801/1', '8801/2'], 1450);
  const renumber = async (from, to) => {
    await baleRenumber.record({ from, to, design: '44200', container: 'Jul26', shade: '1', thans: 2, state: 'available @ Lagos', user: 'admin:777', stores: ['Lagos'] });
    w.fake._store.get('Inventory').slice(1).forEach((r) => { r[0] = to; });
    w.inventoryRepository.invalidateCache();
    await w.tick();
  };
  await renumber('8801', '8811');
  const back = await run({ action: 'return_than', packageNo: '8811', thanNo: 1, warehouse: 'Lagos' });
  assert.equal(back.res.ok, true);
  await renumber('8811', '8821');
  await bales(['8821'], 'Lagos', { 44200: 1500 }, { 44200: 30 }); // sells than 1 again; the bale is all it names
  await renumber('8821', '8831');
  spoil();
  assert.deepEqual(await charged(), ['Lagos 8831/1 1500', `Lagos 8831/2 ${CELL}`], 'the return lists the than that came back, by its own id');
  // A return from before that list names it by a number the bale does not carry any more.
  const { cameBack, ...older } = requestOf(back.id);
  const [{ at, ...one }, ...others] = cameBack;
  assert.deepEqual([one, others], [{ packageNo: '8811', thanNo: 1, warehouse: 'Lagos', baleUid: 'UID-8801-1', from: 'Buyer One' }, []]);
  assert.ok(Date.parse(at) < Date.parse(queueRow(back.id)[6]), 'each with the moment it was put back');
  queueRow(back.id)[2] = JSON.stringify(older);
  assert.deepEqual(await charged(), [`Lagos 8831/1 ${CELL}`, `Lagos 8831/2 ${CELL}`], 'which than came back is not known: the cells stand');
});

test('corrected numbers: rows without an id in two stores, and two bales of one number bought on two days', async () => {
  reset([than('6061', 1, { uid: '' }), than('6061', 1, { wh: 'IDUMOTA', uid: '' })]);
  await thans([oldItem('6061')], 'Lagos', { 44200: 1450 });
  await thans([oldItem('6061')], 'IDUMOTA', { 44200: 1500 });
  await baleRenumber.record({ from: '6061', to: '6016', design: '44200', container: 'Jul26', shade: '1', thans: 1, state: 'sold @ IDUMOTA', user: 'admin:777', stores: ['IDUMOTA'], shared: true });
  cellsOf('6061/1', 'IDUMOTA')[0] = '6016';
  spoil();
  assert.deepEqual(await charged(), ['Lagos 6061/1 1450', 'IDUMOTA 6016/1 1500']);

  reset(bale('6061', 1));
  await bales(['6061'], 'Lagos', { 44200: 1450 }, { 44200: 30 });
  w.fake._store.get('Inventory').push(than('6061', 1, { uid: 'UID-Z', batch: 'Dec26' }));
  w.inventoryRepository.invalidateCache();
  await run({ ...head, salesDate: '2026-12-02', items: [{ type: 'package', packageNo: '6061', warehouse: 'Lagos' }] }, rates({ 44200: 1500 }));
  await baleRenumber.record({ from: '6061', to: '6016', design: '44200', container: 'Dec26', shade: '1', thans: 1, state: 'sold @ Lagos', user: 'admin:777', stores: ['Lagos'] });
  w.fake._store.get('Inventory')[2][0] = '6016';
  spoil();
  assert.deepEqual(await charged(), ['Lagos 6061/1 1450', 'Lagos 6016/1 1500']);
});

test('a bale number with a letter; a sale dated "today" just after midnight in Lagos, or "Yesterday"', async () => {
  reset(bale('P6016', 1));
  await bales(['P6016'], 'Lagos', { 44200: 1450 }, { 44200: 30 });
  spoil();
  assert.deepEqual(await charged(), ['Lagos P6016/1 1450']);
  // 23:10 UTC on the 1st is the 2nd in Lagos (a sale from before the bale history: no line).
  reset(bale('8801', 1, { status: 'sold', on: '2026-12-02', rate: 1450 }));
  request({ ...head, salesDate: 'today', items: [{ type: 'package', packageNo: '8801', warehouse: 'Lagos' }], enrichment: rates({ 44200: 1450 }) }, { status: 'approved', at: '2026-12-01T23:10:00.000Z' });
  spoil();
  assert.deepEqual(await charged(), ['Lagos 8801/1 1450']);
  reset(bale('8801', 1));
  await run({ ...head, salesDate: 'Yesterday', items: [{ type: 'package', packageNo: '8801', warehouse: 'Lagos' }] }, rates({ 44200: 1450 }));
  assert.equal(cellsOf('8801/1')[12], w.req('utils/dates').lagosDayPlus(-1));
  spoil();
  assert.deepEqual(await charged(), ['Lagos 8801/1 1450']);
});

test('other requests on the queue that cannot be read as a sale stand in nobody\'s way', async () => {
  const other = { ...head, items: [{ type: 'package', packageNo: '8802', warehouse: 'Lagos' }] };
  for (const [aj, spoiled] of [[{ ...other, enrichment: null }], [other], [{ ...other, salesDate: 'yesterday', enrichment: rates({ 44200: 1 }) }, true]]) {
    reset([...bale('8801', 1), ...bale('8802', 1)]);
    await sellThans(['8801/1'], 1450);
    const id = request(aj, { status: 'approved' });
    if (spoiled) { queueRow(id)[5] = 'some day'; queueRow(id)[6] = 'some day'; }
    spoil();
    assert.equal((await charged())[0], 'Lagos 8801/1 1450');
  }
  // The customer list is only read when the two names differ.
  reset(bale('8801', 1));
  await sellThans(['8801/1'], 1450);
  spoil();
  const orig = customers.getAll;
  customers.getAll = async () => { throw new Error('customers'); };
  try { assert.deepEqual(await charged(), ['Lagos 8801/1 1450']); } finally { customers.getAll = orig; }
});

/* ── at which rate ──────────────────────────────────────────────────────── */

test('the design and the rate list disagree: what the ledger was debited', async () => {
  const debited = () => book.debits.map((d) => [d.design, d.pricePerYard]);
  // A code the sale does not have, or the right one in small letters: the ledger took the first rate of the list.
  for (const [typed, by] of [['90253', { 44200: 30, '90253-A': 30 }], ['90253-a', undefined]]) {
    reset([...bale('8801', 1, { design: '90253-A' }), ...bale('8802', 1)]);
    await bales(['8802', '8801'], 'Lagos', { 44200: 1000, [typed]: 1500 }, by);
    assert.deepEqual(debited(), [['44200', 1000], ['90253-A', 1000]]);
    spoil();
    assert.deepEqual(await charged(), ['Lagos 8801/1 1000', 'Lagos 8802/1 1000'], typed);
  }
  // No list of yards: the rate list alone names the designs. With and without the lines of the bale history.
  for (const history of [true, false]) {
    reset([...bale('8801', 1, { design: '9006' }), ...bale('8802', 1)]);
    await bales(['8802', '8801'], 'Lagos', { 44200: 1000, 9006: 1500 }, undefined);
    if (!history) w.fake._store.set('BaleMovements', [w.MOVES]);
    spoil();
    assert.deepEqual(await charged(), ['Lagos 8801/1 1500', 'Lagos 8802/1 1000']);
  }
  // Two designs at one rate, one of them re-described since as a third: still that rate, history or not.
  reset([...bale('8801', 1, { design: '9006' }), ...bale('8802', 1, { design: '9037' })]);
  await bales(['8801', '8802'], 'Lagos', { 9006: 1200, 9037: 1200 }, { 9006: 30, 9037: 30 });
  w.fake._store.set('BaleMovements', [w.MOVES]);
  cellsOf('8801/1')[3] = '44200';
  spoil();
  assert.deepEqual(await charged(), ['Lagos 8801/1 1200', 'Lagos 8802/1 1200']);
});

/* ── undoing a sale ─────────────────────────────────────────────────────── */

test('a sale undone after its goods were re-described or re-numbered is reversed at what it charged, naming the goods', async () => {
  reset([...bale('8801', 1), ...bale('8802', 1, { design: '9006' })]);
  const mixed = await sellThans(['8801/1', '8802/1'], { 44200: 1450, 9006: 1200 });
  cellsOf('8801/1')[3] = '9006'; // the other design of the same sale
  spoil();
  await revertOf(mixed);
  assert.equal(credited(), 79500);

  reset(bale('6061', 1));
  const moved = await bales(['6061'], 'Lagos', { 44200: 1450 }, { 44200: 30 });
  await baleRenumber.record({ from: '6061', to: '6016', design: '44200', container: 'Jul26', shade: '1', thans: 1, state: 'sold @ Lagos', user: 'admin:777', stores: ['Lagos'] });
  cellsOf('6061/1')[0] = '6016';
  spoil();
  const { res } = await revertOf(moved);
  assert.equal(res.ok, true, res.message);
  assert.equal(credited(), 43500);

  // A than of the bale had left minutes before, under the design the bale was entered with.
  reset([...bale('8801', 2), ...bale('8802', 1)]);
  await sellThans(['8801/1'], 1000);
  w.fake._store.get('Inventory').slice(1, 3).forEach((r) => { r[3] = '9006'; });
  w.inventoryRepository.invalidateCache();
  const rest = await bales(['8801', '8802'], 'Lagos', { 9006: 1200, 44200: 1500 }, { 9006: 30, 44200: 30 });
  spoil();
  await run({ action: 'return_than', packageNo: '8801', thanNo: 1, warehouse: 'Lagos' });
  book.credits = [];
  await revertOf(rest);
  assert.deepEqual(book.credits.map((c) => [c.design, c.yards * c.pricePerYard]).sort(), [['44200', 45000], ['9006', 36000]]);

  // A sale that left its rate on its rows: the cell is the answer here too, a figure put there by hand included.
  reset(bale('8801', 2));
  const marked = await bales(['8801'], 'Lagos', { 44200: 1450 }, { 44200: 60 });
  cellsOf('8801/2')[9] = '1400';
  w.inventoryRepository.invalidateCache();
  await revertOf(marked);
  assert.equal(credited(), 85500);

  reset(bale('8801', 1, { shade: '3' }));
  await revertOf(await bales(['8801'], 'Lagos', { 44200: 1450 }, { 44200: 30 }));
  assert.deepEqual(book.credits.map((c) => [c.packageNo, c.shade, c.yards * c.pricePerYard]), [['8801', '3', 43500]]);
});

test('a rate put right by hand stands: near the sale\'s own figure, after the bot wrote the row for something else, and never when the sheet only SHOWS it rounded', async () => {
  const sheets = w.req('repositories/sheetsClient');
  const back = async (than) => { book.credits = []; await run({ action: 'return_than', packageNo: '8801', thanNo: than, warehouse: 'Lagos' }); return Math.round(credited() * 100) / 100; };
  // Sold at 3.2 a yard, 30 yards. Put right to 3 by hand: 90, not 96.
  reset(bale('8801', 2));
  await sellThans(['8801/1', '8801/2'], 3.2);
  cellsOf('8801/1')[9] = '3';
  w.inventoryRepository.invalidateCache();
  assert.equal(await back(1), 90);
  // The same cell when the sheet only shows 3.2 as 3 (a column without decimals): the stored figure is the sale's, 96.
  const { readRange, readRangeUnformatted } = sheets;
  sheets.readRange = async (sheet, range) => (await readRange(sheet, range)).map((r) => (sheet === 'Inventory' && String(r[9]) === '3.2' ? Object.assign([...r], { 9: '3' }) : r));
  const asked = [];
  sheets.readRangeUnformatted = async (sheet, range) => { asked.push(`${sheet}!${range}`); return readRangeUnformatted(sheet, range); };
  try {
    w.inventoryRepository.invalidateCache();
    assert.equal(await back(2), 96);
    assert.deepEqual(asked, ['Inventory!J3'], 'that one cell, once');
  } finally { sheets.readRange = readRange; sheets.readRangeUnformatted = readRangeUnformatted; w.inventoryRepository.invalidateCache(); }

  // The bot writes the row for another reason (the bale's number is corrected); the rate is put right AFTER that.
  reset(bale('8801', 2));
  await sellThans(['8801/1', '8801/2'], 1450);
  await w.tick();
  for (const t of ['8801/1', '8801/2']) { cellsOf(t)[15] = new Date().toISOString(); cellsOf(t)[9] = '1400'; }
  w.inventoryRepository.invalidateCache();
  assert.equal(await back(1), 42000);
  assert.equal(await back(2), 42000);
});

/* ── the two older return requests, and a record that cannot be read ───── */

test('an unreadable record stops the older return requests too; the second Approve finishes them', async () => {
  for (const aj of [{ action: 'return_than', packageNo: '8801', thanNo: 1, warehouse: 'Lagos' }, { action: 'return_package', packageNo: '8801', warehouse: 'Lagos' }]) {
    for (const [repo, fn, what] of [[queueRepo, 'getAllWithRowIndex', 'the approved sales or the bale history'], [movesRepo, 'getAllStrict', 'the approved sales or the bale history'],
      [w.inventoryRepository, aj.action === 'return_than' ? 'findThan' : 'findByPackage', 'the stock sheet']]) {
      reset(bale('8801', 1));
      await sellThans(['8801/1'], 1450);
      spoil();
      const id = request(aj);
      const orig = repo[fn];
      repo[fn] = async () => { throw new Error('quota'); };
      let first;
      try { first = await w.inventoryService.executeApprovedAction(id, '777'); } finally { repo[fn] = orig; }
      assert.deepEqual(first, { ok: false, code: 'APPROVAL_NOT_RECORDED', message: `Nothing was returned: ${what} could not be read just now. Tap ✅ Approve again in a minute.` }, `${aj.action} ${fn}`);
      assert.deepEqual([statusOf('8801/1'), queueRow(id)[4], credited()], ['sold', 'pending', 0]);
      const second = await w.inventoryService.executeApprovedAction(id, '888');
      assert.deepEqual([second.ok, statusOf('8801/1'), credited()], [true, 'available', 43500]);
    }
  }
  reset(bale('8801', 1));
  const none = await run({ action: 'return_than', packageNo: '9999', thanNo: 1, warehouse: 'Lagos' });
  assert.deepEqual([none.res.ok, none.res.message], [false, 'Than not found or already available.']);
});

test('…and the two doors\' own requests, when the stock sheet cannot be read', async () => {
  for (const [raise, fn] of [[() => typedReturn('Return 8801'), 'getAll'], [() => tileReturn('Buyer One', '8801'), 'findByPackage']]) {
    reset(bale('8801', 1));
    await sellThans(['8801/1'], 1450);
    const r = await raise();
    await approve(r.id, '777');
    const orig = w.inventoryRepository[fn];
    // The warehouse guards read the sheet as well: only the return's own first read is refused.
    let armed = true;
    w.inventoryRepository[fn] = async (...a) => { if (armed && new Error().stack.includes('executeApprovedActionInner')) { armed = false; throw new Error('quota'); } return orig(...a); };
    let res;
    try { res = await w.inventoryService.executeApprovedAction(r.id, '888'); } finally { w.inventoryRepository[fn] = orig; }
    assert.match(res.message, /^Nothing was returned: the stock sheet could not be read just now\./, fn);
    assert.deepEqual([statusOf('8801/1'), queueRow(r.id)[4], credited()], ['sold', 'pending', 0]);
    await approve(r.id, '888');
    assert.equal(credited(), 43500);
  }
});

test('Submit needs no second read, however long the cards were open: what the line loaded is enough', async () => {
  reset(bale('8801', 1));
  await sellThans(['8801/1'], 1450);
  const bot = w.createFakeBot();
  await w.controller.handleMessage(bot, { message_id: 9, chat: { id: '555', type: 'private' }, from: { id: '555', first_name: 'Test' }, text: 'Return 8801' });
  const tap = (d) => w.controller.handleCallbackQuery(bot, w.cb(d, '555', w.sessionStore.get('555').flowMessageId));
  await tap('rb:go');
  await tap(lastKb(bot).map((b) => b.callback_data).find((d) => d.startsWith('rb:dd:')));
  await tap('rb:c:good');
  const orig = [queueRepo.getAllWithRowIndex, movesRepo.getAllStrict];
  const { now } = Date;
  const later = (minutes) => { Date.now = () => now() + minutes * 60000; };
  try {
    later(19);
    await tap('rb:pskip');
    later(21); // the reading of the line is older than twenty minutes, the card is not
    queueRepo.getAllWithRowIndex = async () => { throw new Error('quota'); };
    movesRepo.getAllStrict = async () => { throw new Error('quota'); };
    await tap('rb:submit');
  } finally { Date.now = now; [queueRepo.getAllWithRowIndex, movesRepo.getAllStrict] = orig; }
  const raised = w.fake._store.get('ApprovalQueue').slice(1).map((r) => JSON.parse(r[2])).filter((aj) => aj.action === 'return_bundle');
  assert.deepEqual(raised.map((aj) => aj.items.map((i) => i.pricePerYard)), [[1450]]);
});

/* ── what the admins are told, and the decided record ──────────────────── */

/** One than sold at `sold`, its cell written over, returned by a request raised before RET-9. */
async function cardAt(cell, sold = 1450) {
  reset(bale('8801', 1));
  await sellThans(['8801/1'], sold);
  overwriteRate(['8801/1'], cell);
  const r = await raisedBefore(() => typedReturn('Return 8801'));
  return { id: r.id, reply: await both(r.id) };
}

test('the record of an ordinary return says one figure', async () => {
  for (const raise of [() => typedReturn('Return 8801'), () => tileReturn('Buyer One', '8801')]) {
    reset(bale('8801', 1));
    await sellThans(['8801/1'], 1450);
    const r = await raise();
    await both(r.id);
    assert.match(await record(r.id), /Buyer One 43,500(\n|$| \(30 yd × 1,450\/yd\))/);
    assert.doesNotMatch(await record(r.id), / 0 credited|approved for/);
  }
});

test('credited more, or a little less, than the card said: the admins are told and the record keeps both', async () => {
  const more = await cardAt(1200);
  assert.equal(credited(), 43500);
  assert.match(more.reply, /⚠️ Buyer One: credited 43,500, not the 36,000 the approvals were given for — the sale charged 1,450\/yd\./);
  assert.match(await record(more.id), /💰 Buyer One 43,500 credited \(approved for 36,000\)/);
  assert.match((await cardAt(3.22, 3.2)).reply, /credited 96, not the 96\.60/, 'a difference below 1');
  assert.match((await cardAt(4, 3.2)).reply, /the sale charged 3\.20\/yd/, 'a rate with decimals');
  assert.deepEqual((requestOf((await cardAt(1460)).id).creditBooked || []).map((b) => b.amount), [43500], 'a difference of 300');
});

test('the reason names each rate once', async () => {
  const two = async (a, b) => {
    reset(bale('8801', 2));
    await sellThans(['8801/1'], a);
    await sellThans(['8801/2'], b);
    overwriteRate(['8801/1', '8801/2'], 1600);
    const r = await raisedBefore(() => typedReturn('Return 8801'));
    return both(r.id);
  };
  assert.match(await two(1450, 1450), /— the sale charged 1,450\/yd\./);
  assert.match(await two(1450, 1500), /— the sale charged 1,450\/yd and 1,500\/yd\./);
});

test('goods sold at 0 on a card that priced them: nothing is credited, and it is told as that, never as a failed entry', async () => {
  for (const raise of [() => typedReturn('Return 8801'), () => tileReturn('Buyer One', '8801')]) {
    reset(bale('8801', 1));
    await sellThans(['8801/1'], 0);
    const r = await raisedBefore(raise);
    const reply = await both(r.id);
    assert.equal(credited(), 0);
    assert.match(reply, /⚠️ Buyer One: credited 0, not the 30,000 the approvals were given for — the sale charged nothing\./);
    assert.match(reply, /No credit to Buyer One.*the sale charged nothing/);
    assert.doesNotMatch(reply, /post it manually|FAILED|chosen at approval/);
  }
  // The two older requests carry no card figure: only the plain line.
  for (const aj of [{ action: 'return_than', packageNo: '8801', thanNo: 1, warehouse: 'Lagos' }, { action: 'return_package', packageNo: '8801', warehouse: 'Lagos' }]) {
    reset(bale('8801', 1));
    await sellThans(['8801/1'], 0);
    const { res } = await run(aj);
    assert.equal(res.ok, true);
    assert.match(JSON.stringify(res), /↩️ No credit to Buyer One: the sale charged nothing\./);
    assert.deepEqual(res.erpFailures || [], []);
  }
});

test('a card that priced a than sold at 0 beside one it had no rate for: the rate the admin types is for that one alone', async () => {
  for (const raise of [() => typedReturn('Return 8801'), () => tileReturn('Buyer One', '8801')]) {
    reset(bale('8801', 2));
    await sellThans(['8801/1', '8801/2'], 0);
    cellsOf('8801/2')[9] = '0';
    w.inventoryRepository.invalidateCache();
    const r = await raisedBefore(raise); // the card: than 1 at its list price of 1,000, than 2 with no rate
    const tapOn = (bot, uid, re) => w.controller.handleCallbackQuery(bot, w.cb(lastKb(bot).map((b) => b.callback_data).find((d) => re.test(d)), uid, 51));
    const first = await approve(r.id, '777');
    assert.match(first.reply, /1 than · 30 yd/);
    await w.controller.handleMessage(first.bot, w.message('1200', '777'));
    await tapOn(first.bot, '777', /^rb:ry:/);
    const second = await approve(r.id, '888');
    await tapOn(second.bot, '888', /^rb:rk:/);
    assert.equal(credited(), 36000);
    assert.match(w.textsTo(second.bot, '888').join('\n'), /⚠️ Buyer One: credited 36,000, not the 66,000 the approvals were given for — the sale charged nothing\./);
  }
});

test('goods come back on the day the return names', async () => {
  for (const aj of [
    { action: 'return_than', packageNo: '8801', thanNo: 1, warehouse: 'Lagos' },
    { action: 'return_package', packageNo: '8801', warehouse: 'Lagos' },
    { action: 'return_thans', packageNo: '8801', warehouse: 'Lagos', thanNos: [1], customer: 'Buyer One', customerId: 'CUS-1' },
    { action: 'return_bundle', items: [{ packageNo: '8801', thanNo: 1, warehouse: 'Lagos', customer: 'Buyer One', customerId: 'CUS-1', pricePerYard: 1450 }] },
  ]) {
    reset(bale('8801', 1));
    await sellThans(['8801/1'], 1450);
    const { res } = await run({ ...aj, returnedOn: '2026-12-03' });
    assert.equal(res.ok, true, aj.action);
    const back = w.fake._store.get('BaleMovements').slice(1).filter((m) => m[9] === 'return');
    assert.deepEqual(back.map((m) => m[1]), ['2026-12-03'], aj.action);
    assert.equal(credited(), 43500, aj.action);
  }
});

test('one return, one than sold at 0 and one with no rate on record: the question says how many of each', async () => {
  reset(bale('8801', 3));
  await sellThans(['8801/1'], 0);
  await sellThans(['8801/2'], 0);
  await sellThans(['8801/3'], 1450);
  // The second sale's rates were never saved, and its cell is empty.
  const second = queueRow(w.fake._store.get('ApprovalQueue')[2][0]);
  second[2] = JSON.stringify({ ...JSON.parse(second[2]), enrichment: undefined });
  cellsOf('8801/2')[9] = '0';
  w.inventoryRepository.invalidateCache();
  const r = await typedReturn('Return 8801');
  assert.match(r.adminCard, /⚠️ No rate on the sale record \(1 sold at 0\): Buyer One · 44200 · 2 thans\. The admin who approves first is asked for it\./);
  const tap = await approve(r.id, '777');
  assert.match(tap.reply, /2 thans · 60 yd have no rate on the sale record \(1 sold at 0\)\./);
  assert.match(tap.reply, /It is credited for all of them, those sold at 0 too\./);
});

test('a rate typed for some of the goods says for how many, wherever the credit is shown', async () => {
  for (const raise of [() => typedReturn('Return 8801'), () => tileReturn('Buyer One', '8801')]) {
    reset([than('8801', 1), than('8801', 2), than('8801', 3, { status: 'sold', rate: 0 })]); // the third has no rate on record
    await sellThans(['8801/1', '8801/2'], 1450);
    const r = await raise();
    const aj = requestOf(r.id);
    const rr = w.req('services/returnRate');
    aj.rateFill = rr.buildFills(rr.gapsOf(aj), [{ rate: 1200 }]);
    aj.rateFillBy = { id: '777', name: 'Admin A' };
    const cards = w.req('services/approvalCards');
    for (const decided of [false, true]) {
      const card = await cards.buildCardFromActionJSON(aj, { decided });
      assert.match(card, /123,000/);
      assert.match(card, /\n {3}44200 · 1 than at 1,200\/yd — entered by Admin A/, 'not every than on the card is credited at it');
    }
  }
});

test('a refused ledger entry names who is owed what, on the reply and on the record', async () => {
  const refuse = async (work) => {
    const orig = accounting.recordReturn;
    accounting.recordReturn = async () => { throw new Error('quota'); };
    try { return await work(); } finally { accounting.recordReturn = orig; }
  };
  for (const [raise, words] of [[() => typedReturn('Return 8801'), 'Buyer One is owed 43,500 (1 than, 30 yd): quota'], [() => tileReturn('Buyer One', '8801'), 'Buyer One is owed 43,500 (1 than, 30 yd): quota']]) {
    reset(bale('8801', 1));
    await sellThans(['8801/1'], 1450);
    const r = await raise();
    await approve(r.id, '777');
    const last = await refuse(() => approve(r.id, '888'));
    assert.ok(last.reply.includes(words), last.reply);
    assert.match(await record(r.id), /credit not posted — the ledger entry failed \(approved for 43,500\)/);
  }
  for (const [aj, words] of [[{ action: 'return_than', packageNo: '8801', thanNo: 1, warehouse: 'Lagos' }, 'Buyer One is owed 43,500 (1 than, 30 yd): quota'],
    [{ action: 'return_package', packageNo: '8801', warehouse: 'Lagos' }, 'Buyer One is owed 87,000 (2 thans, 60 yd): quota']]) {
    reset(bale('8801', 2));
    await sellThans(aj.action === 'return_than' ? ['8801/1'] : ['8801/1', '8801/2'], 1450);
    const { res } = await refuse(() => run(aj));
    assert.deepEqual([res.ok, res.erpFailures.map((f) => f.error || f.message).join()], [true, words]);
  }
});

test('the tile prints a rate per yard only when every than carries it: an average is a figure nobody was charged', async () => {
  const sold = async (last) => {
    reset(bale('8801', 3));
    await sellThans(['8801/1', '8801/2'], 1450);
    await sellThans(['8801/3'], last);
    const r = await tileReturn('Buyer One', '8801');
    return { ...r, reply: await both(r.id), record: await record(r.id) };
  };
  const two = await sold(1500);
  assert.match(two.confirm, /Credits Buyer One \*132,000\* \(90 yds, at the rates charged\)/);
  assert.match(two.adminCard, /Credits Buyer One 132,000 \(90 yd, at the rates charged\)/);
  assert.match(two.reply, /Credited 132,000 to Buyer One \(3 thans, 90 yds, at the rates charged\)/);
  assert.match(two.record, /Credits Buyer One 132,000 \(90 yd, at the rates charged\)/);
  const one = await sold(1450);
  assert.match(one.confirm, /\*130,500\* \(90 yds × 1,450\/yd\)/);
  assert.match(one.adminCard, /130,500 \(90 yd × 1,450\/yd\)/);
  assert.match(one.reply, /130,500 to Buyer One \(3 thans, 90 yds × 1,450\/yd\)/);
});

test('the tile: a than skipped at approval is not said to be re-priced; a request without its thans\' rates is compared at its own', async () => {
  reset(bale('8801', 3));
  await sellThans(['8801/1', '8801/2'], 1450);
  await sellThans(['8801/3'], 1500);
  const r = await tileReturn('Buyer One', '8801');
  cellsOf('8801/2')[7] = 'available';
  w.inventoryRepository.invalidateCache();
  const reply = await both(r.id);
  assert.equal(credited(), 88500);
  assert.doesNotMatch(reply, /the approvals were given for|the sale charged/);

  reset(bale('8801', 2));
  await sellThans(['8801/1', '8801/2'], 1450);
  overwriteRate(['8801/1', '8801/2'], 1600);
  const old = await raisedBefore(() => tileReturn('Buyer One', '8801'));
  queueRow(old.id)[2] = JSON.stringify({ ...requestOf(old.id), thanRates: undefined });
  assert.match(await both(old.id), /credited 87,000, not the 96,000 the approvals were given for — the sale charged 1,450\/yd/);
});

test('a single-than sale at no rate keeps the list price', async () => {
  reset(bale('8801', 2));
  await sellOneThan('8801/1', '44200', 0);
  assert.deepEqual([statusOf('8801/1'), rateCell('8801/1')], ['sold', 1000]);
});
