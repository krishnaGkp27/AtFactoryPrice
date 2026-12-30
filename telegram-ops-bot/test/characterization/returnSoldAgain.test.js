'use strict';

/**
 * RET-9 — the stock cell stands unless its row was written again since the
 * sale, and the sale that answers for a than is the one it is sold under NOW.
 *
 * A than that came back and was sold again to the same buyer on the same sale
 * day carries the second sale's rate. That sale can be hard to see: still
 * waiting because Google refused the write that closes it, closed late, or
 * without its line in the bale history. The first sale must not answer for it.
 * Found by the independent check of 29-Dec-2026. Real executors and doors over
 * in-memory sheets; made-up names and numbers.
 */

process.env.ADMIN_IDS = '777,888';
process.env.EMPLOYEE_IDS = '555';

const test = require('node:test');
const assert = require('node:assert/strict');
const w = require('../helpers/saleWorld');

const { than, reset, sellThans, sellBales, run, request, queueRow, requestOf, cellsOf, credited, book, typedReturn, approve, asOlderSales, tick } = w;
const { atChargedRates } = w.req('services/chargedRate');
const stockEngine = w.req('services/stockEngine');
const baleRenumber = w.req('services/baleRenumber');

const bale = (pkg, n, o = {}) => Array.from({ length: n }, (_, i) => than(pkg, i + 1, o));
const history = () => w.fake._store.get('BaleMovements');
const minutes = (iso, n) => new Date(Date.parse(iso) + n * 60000).toISOString();
/** The rate each of these thans comes back at. */
const chargedAt = async (...tokens) => {
  w.inventoryRepository.invalidateCache();
  const all = await atChargedRates(await w.inventoryRepository.getAll(true));
  return tokens.map((t) => all.find((r) => `${r.packageNo}/${r.thanNo}` === t).pricePerYard);
};
/** Take the last history line of a kind away: its append was refused, which stops no sale and no return. */
const loseLine = (kind) => { const h = history(); h.splice(h.findLastIndex((r) => r[9] === kind), 1); };
/** Another figure on a sold row: by a later sale or a price update of before the repair, or by hand on the sheet. */
const write = (token, rate) => { w.writtenOver(cellsOf(token), rate); w.inventoryRepository.invalidateCache(); };
const byHand = (token, rate) => { cellsOf(token)[9] = String(rate); w.inventoryRepository.invalidateCache(); };

/* ── sold, back, and sold again on one day ─────────────────────────────── */

const CAME_BACK = {
  'an approved return': () => run({ action: 'return_than', packageNo: '8801', thanNo: 1, warehouse: 'Lagos' }),
  'the typed return line': async () => { const r = await typedReturn('Return 8801/1'); await approve(r.id, '777'); await approve(r.id, '888'); },
  'an admin\'s typed un-sell, which leaves no request': async () => { await stockEngine.returnPackage('8801', { warehouse: 'Lagos' }, { event: 'correction', adminId: '777' }); await tick(); },
  'the whole sale undone': (first) => run({ action: 'revert_sale_bundle', saleRefId: first.id, customer: 'Buyer One' }),
};
const SECOND_SALE = {
  'closed at once': () => {},
  'left waiting: Google refused the write that closes it': (id) => { queueRow(id)[4] = 'pending'; queueRow(id)[6] = ''; },
  'closed ten minutes after it sold': (id) => { queueRow(id)[6] = minutes(queueRow(id)[6], 10); },
  'its history line refused': () => loseLine('sale'),
};

test('a than that came back and was sold again the same day comes back at the SECOND sale\'s rate, however that sale was closed', async () => {
  for (const [how, comeBack] of Object.entries(CAME_BACK)) {
    for (const [what, second] of Object.entries(SECOND_SALE)) {
      for (const whichBot of ['both sales from before the repair', 'the second sale by the repaired bot']) {
        reset(bale('8801', 3));
        const first = await sellThans(['8801/1'], 1450);
        asOlderSales();
        await comeBack(first);
        const again = await sellThans(['8801/1'], 1300);
        assert.equal(again.res.ok, true, again.res.message);
        if (whichBot.startsWith('both')) asOlderSales();
        second(again.id);
        assert.deepEqual(await chargedAt('8801/1'), [1300], `${how} · ${what} · ${whichBot}`);
      }
    }
  }
});

test('…and so does a whole bale, when the RETURN\'s own history line was refused', async () => {
  reset(bale('8801', 3));
  await sellThans(['8801/1'], 1450);
  await run({ action: 'return_than', packageNo: '8801', thanNo: 1, warehouse: 'Lagos' });
  loseLine('return');
  await sellBales(['8801'], { 44200: 1300 });
  asOlderSales();
  assert.deepEqual(await chargedAt('8801/1', '8801/2', '8801/3'), [1300, 1300, 1300]);
});

test('…only the than that came back: its neighbour is still the first sale\'s, although the second one stamped the whole bale', async () => {
  reset(bale('8801', 3));
  await sellThans(['8801/1', '8801/2'], 1450);
  await run({ action: 'return_than', packageNo: '8801', thanNo: 1, warehouse: 'Lagos' });
  await sellThans(['8801/1'], 1300);
  asOlderSales();
  write('8801/2', 1300); // as every sale of the bale did before the repair
  assert.deepEqual(await chargedAt('8801/1', '8801/2'), [1300, 1450]);
});

test('a request that only NAMED a than does not answer for the one that sold it, while that one still waits', async () => {
  reset([...bale('8801', 1), ...bale('8820', 1)]);
  const a = await sellThans(['8801/1'], 1450);
  const b = await sellThans(['8801/1', '8820/1'], 1600); // the list sent again an hour later: 8820/1 alone was left
  history()[1][0] = '2026-12-01T10:00:03.000Z';
  history()[2][0] = '2026-12-01T11:00:12.000Z';
  queueRow(b.id)[6] = '2026-12-01T11:00:15.000Z';
  SECOND_SALE['left waiting: Google refused the write that closes it'](a.id);
  asOlderSales();
  write('8801/1', 1900);
  assert.deepEqual(await chargedAt('8801/1', '8820/1'), [1900, 1600], 'no answer on record: the cell stands');
});

test('a bale re-described between a sale and the same list sent again: the than that names itself by its id at its own rate', async () => {
  reset(bale('8801', 3));
  await sellThans(['8801/1', '8801/2'], 1450);
  w.fake._store.get('Inventory').slice(1).forEach((r) => { r[3] = '9037'; });
  w.inventoryRepository.invalidateCache();
  await sellThans(['8801/1', '8801/3'], 1700);
  asOlderSales();
  ['8801/1', '8801/2', '8801/3'].forEach((t) => write(t, 1900));
  assert.deepEqual(await chargedAt('8801/1', '8801/2', '8801/3'), [1450, 1450, 1700]);
});

test('through the doors: the card, the ledger and the reply all say the second sale\'s 39,000', async () => {
  reset(bale('8801', 1));
  await sellThans(['8801/1'], 1450);
  asOlderSales();
  await CAME_BACK['an approved return']();
  const again = await sellThans(['8801/1'], 1300);
  SECOND_SALE['left waiting: Google refused the write that closes it'](again.id);
  book.credits = [];
  const r = await typedReturn('Return 8801/1');
  assert.match(r.confirm, /Buyer One 39,000/);
  await approve(r.id, '777');
  assert.match((await approve(r.id, '888')).reply, /Credited Buyer One 39,000/);
  assert.equal(credited(), 39000);
});

test('a return that named a than it left sold is no comeback: the sale still answers for it', async () => {
  reset(bale('8801', 3));
  await sellThans(['8801/1', '8801/2', '8801/3'], 1450);
  asOlderSales();
  ['8801/1', '8801/2', '8801/3'].forEach((t) => write(t, 1600));
  // Google refused the second than of this return; it closed with one than back.
  const mark = w.inventoryRepository.markThanAvailable;
  let n = 0;
  w.inventoryRepository.markThanAvailable = async (...a) => { n += 1; if (n > 1) throw new Error('Google Sheets is rate-limiting writes right now'); return mark(...a); };
  try {
    const { res } = await run({ action: 'return_thans', packageNo: '8801', thanNos: [1, 2, 3], warehouse: 'Lagos', customer: 'Buyer One', returnedOn: '2026-12-03', condition: 'good' });
    assert.equal(res.ok, true, res.message);
  } finally { w.inventoryRepository.markThanAvailable = mark; }
  assert.deepEqual(await chargedAt('8801/2', '8801/3'), [1450, 1450]);
});

/* ── goods an undo left sold ───────────────────────────────────────────── */

test('an undo that stopped half way: what it left sold comes back at that sale\'s rate, and once sold again at the new one', async () => {
  reset(['8801', '8802', '8803'].flatMap((p) => bale(p, 2)));
  const sale = await sellBales(['8801', '8802', '8803'], { 44200: 1450 });
  asOlderSales();
  ['8802/1', '8802/2', '8803/1', '8803/2'].forEach((t) => write(t, 1600)); // a price update, before the repair
  const mark = w.inventoryRepository.markPackageAvailable;
  let n = 0;
  w.inventoryRepository.markPackageAvailable = async (...a) => { n += 1; if (n > 1) throw new Error('Google Sheets is rate-limiting writes right now'); return mark(...a); };
  try {
    const { res } = await run({ action: 'revert_sale_bundle', saleRefId: sale.id, customer: 'Buyer One' });
    assert.equal(res.creditNote, '⚠️ Left as they are: 8802, 8803 (not saved, use ↩️ Return goods for them).');
  } finally { w.inventoryRepository.markPackageAvailable = mark; }
  assert.deepEqual(await chargedAt('8802/1', '8803/2'), [1450, 1450], 'still that sale\'s goods');
  await tick();
  await run({ action: 'return_package', packageNo: '8802', warehouse: 'Lagos' });
  await sellBales(['8802'], { 44200: 1300 });
  asOlderSales();
  assert.deepEqual(await chargedAt('8802/1', '8803/2'), [1300, 1450], '8802 is the next sale\'s now');
});

/* ── a cell nothing wrote over ─────────────────────────────────────────── */

test('a rate put right by hand on the sheet stands until the bot writes over it', async () => {
  const world = async (then, { kept = true } = {}) => {
    reset([...bale('8801', 3), ...bale('8802', 1)]);
    await sellThans(['8801/1'], 14500); // a nought too many, typed at the approval
    if (!kept) w.fake._store.set('BaleMovements', [w.MOVES]); // a sale from before the bale history was kept
    asOlderSales();
    byHand('8801/1', 1450); // put right on the sheet, as the ledger was
    await then();
    asOlderSales();
    return (await chargedAt('8801/1'))[0];
  };
  for (const kept of [true, false]) {
    assert.equal(await world(async () => {}, { kept }), 1450, 'nothing since');
    assert.equal(await world(() => sellThans(['8802/1'], 1300), { kept }), 1450, 'a sale of another bale');
    // The repaired bot writes no sold row, whatever its records say.
    assert.equal(await world(() => sellThans(['8801/2'], 1300), { kept }), 1450, 'a later sale of the same bale');
    assert.equal(await world(() => w.newPrice('44200', 1600), { kept }), 1450, 'a price update of the design');
    // The bot of before wrote over it: what was put right by hand is gone, and the credit is what the sale charged.
    assert.equal(await world(async () => write('8801/1', 1600), { kept }), 14500);
  }
});

test('…and a rate written over is known by the row alone: its writer may have left nothing on record', async () => {
  // A later sale whose history line Google refused; a price update that wrote and was never closed; one bale
  // sold in shade 1, priced by shade, and re-described as shade 5 since.
  reset(bale('8801', 3));
  await sellThans(['8801/1'], 1450);
  asOlderSales();
  write('8801/1', 1600);
  assert.deepEqual(await chargedAt('8801/1'), [1450]);
  cellsOf('8801/1')[4] = '5';
  assert.deepEqual(await chargedAt('8801/1'), [1450]);
});

test('…and a later sale under the bale\'s corrected number', async () => {
  reset(bale('8801', 2));
  await sellThans(['8801/1'], 1450);
  await tick();
  await baleRenumber.record({ from: '8801', to: '8811', design: '44200', container: 'Jul26', shade: '1', thans: 2, state: 'available @ Lagos', user: 'admin:777', stores: ['Lagos'] });
  w.fake._store.get('Inventory').slice(1).forEach((r) => { r[0] = '8811'; });
  w.inventoryRepository.invalidateCache();
  await tick();
  await sellThans(['8811/2'], 1300);
  asOlderSales();
  write('8811/1', 1300);
  assert.deepEqual(await chargedAt('8811/1', '8811/2'), [1450, 1300]);
});

test('two approvals at once: a request closed while another ran does not lend its rate to a than the other one sold', async () => {
  // A sold 8801/1 at 10:00:03 and was closed at 10:00:44. B, the list sent
  // again, was approved in between at another rate and sold 8820/1 alone.
  reset([...bale('8801', 1), ...bale('8820', 1)]);
  const a = await sellThans(['8801/1'], 1450);
  const b = await sellThans(['8801/1', '8820/1'], 1600);
  const lines = history().slice(1);
  lines[0][0] = '2026-12-01T10:00:03.000Z';
  lines[1][0] = '2026-12-01T10:00:12.000Z';
  queueRow(a.id)[6] = '2026-12-01T10:00:44.000Z';
  queueRow(b.id)[6] = '2026-12-01T10:00:15.000Z';
  cellsOf('8801/1')[15] = '2026-12-01T10:00:02.000Z';
  cellsOf('8820/1')[15] = '2026-12-01T10:00:11.000Z';
  asOlderSales();
  assert.deepEqual(await chargedAt('8801/1', '8820/1'), [1450, 1600]);
});

test('…and one that sold another than of the same bale meanwhile wrote its rate on it: the row was last written before the first was closed', async () => {
  // A sold 8801/1 at 10:00:03 and was closed at 10:00:44. B sold a than of the bale named here in between.
  const world = async (token, o = {}) => {
    reset([...bale('8801', 2), ...bale('8820', 1), ...bale('8801', 1, { wh: 'IDUMOTA', uid: 'UID-I-1' })]);
    const a = await sellThans(['8801/1'], 1450);
    const b = await sellThans([token], 1600, { to: 'Buyer Two', ...o });
    assert.equal(b.res.ok, true, b.res.message);
    const lines = history().slice(1);
    lines[0][0] = '2026-12-01T10:00:03.000Z';
    lines[1][0] = '2026-12-01T10:00:12.000Z';
    queueRow(a.id)[6] = '2026-12-01T10:00:44.000Z';
    queueRow(b.id)[6] = '2026-12-01T10:00:15.000Z';
    asOlderSales();
    byHand('8801/1', 1600);
    cellsOf('8801/1')[15] = '2026-12-01T10:00:13.000Z';
    w.inventoryRepository.invalidateCache();
    return (await chargedAt('8801/1'))[0];
  };
  assert.equal(await world('8801/2'), 1450);
  // Nothing of this bale was sold meanwhile: the figure was put on the sheet by hand, and stands.
  assert.equal(await world('8820/1'), 1600);
  assert.equal(await world('8801/1', { wh: 'IDUMOTA' }), 1600);
});

test('…and before the bale history was kept: written over after the first of two sales at one rate is enough', async () => {
  reset([...bale('8801', 2), ...bale('8820', 1)]);
  await sellThans(['8801/1'], 1450);
  await sellThans(['8801/2'], 1600, { to: 'Buyer Two' });
  write('8801/1', 1600);
  await tick();
  await sellThans(['8801/1', '8820/1'], 1450); // the first list again: it sold 8820/1 alone
  w.fake._store.set('BaleMovements', [w.MOVES]);
  asOlderSales();
  assert.deepEqual(await chargedAt('8801/1', '8820/1'), [1450, 1450]);
});

/* ── the mark that says "the cell is the rate charged" ─────────────────── */

test('the mark goes when a later run of the same request charges nothing', async () => {
  reset(bale('8801', 2));
  const sold = await sellThans(['8801/1'], 1450);
  assert.equal(requestOf(sold.id).chargedOnRows, true);
  // Its closing write was refused, the goods came back while it waited, and it
  // is approved again with 0 typed for the rate.
  queueRow(sold.id)[4] = 'pending';
  await run({ action: 'return_than', packageNo: '8801', thanNo: 1, warehouse: 'Lagos' });
  w.fake._store.set('Transactions', [['Timestamp']]);
  const res = await w.inventoryService.executeApprovedAction(sold.id, '777', w.rates({ 44200: 0 }));
  assert.equal(res.ok, true, res.message);
  assert.equal('chargedOnRows' in requestOf(sold.id), false);
});
