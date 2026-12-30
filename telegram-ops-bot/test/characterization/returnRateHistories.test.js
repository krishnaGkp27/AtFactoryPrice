'use strict';

/**
 * RET-9 — made-up histories: sales through all four doors, a sale sent twice,
 * price updates, corrected bale numbers and designs, returns and whole-sale
 * reverts, in a random order, through the real executors. The truth is kept
 * apart: for each than, the rate the LEDGER was debited at when it was sold.
 * Every credit a return or a revert posts must be that, and a revert puts back
 * nothing another sale sold.
 *
 * Two worlds. In today's nothing writes over a sold than's rate cell, so every
 * credit is exact. In the one before 29-Dec-2026 no sale said that its rows
 * carry its rate, and the cells of sold goods were written over at random;
 * there one case has no answer on record — several sales name the than, to one
 * buyer on one day at two rates, and none after which nothing came back sold
 * every than it named of the bale — and the cell must stand: never another
 * sale's rate.
 */

process.env.ADMIN_IDS = '777,888';
process.env.EMPLOYEE_IDS = '555';

const test = require('node:test');
const assert = require('node:assert/strict');
const w = require('../helpers/saleWorld');

const { than, reset, run, rates, book, tick } = w;
const flow = w.req('flows/returnBundleFlow')._internals;
const { atChargedRates } = w.req('services/chargedRate');
const { createQtyLabeller } = w.req('services/unitDisplayService');
const baleRenumber = w.req('services/baleRenumber');
const customerEntity = w.req('services/customerEntity');

const HISTORIES = Number(process.env.RET9_HISTORIES) || 40;
const STEPS = 14;
const DAYS = ['2026-12-01', '2026-12-02'];
const BUYERS = [['Buyer One', 'CUS-1'], ['Buyer Two', 'CUS-2'], ['Byer Two', 'CUS-2']];
const RATES = [1200, 1300, 1450, 1500];
const DESIGNS = { 9500: '44200', 9501: '44200', 9502: '9037' };

/** A repeatable random source: the same seed walks the same history. */
function source(seed) {
  let s = seed;
  const next = () => { s = (s * 1103515245 + 12345) & 0x7fffffff; return s / 0x7fffffff; };
  return { next, pick: (list) => list[Math.floor(next() * list.length)] };
}

async function live(seed, { overwritten }) {
  const { next, pick } = source(seed);
  const numbers = { ...DESIGNS }; // bale number today -> design
  // A design corrected on its own leaves no link in the bale history: a number
  // corrected after it cannot be followed back to the sales before it.
  const redescribed = new Set();
  const uids = {}; // uid -> { rate, sale, buyer, day } while sold
  const told = {}; // uid -> [{ key: buyer and day, rate, at, soldAll, id }, …] every sale that named it and sold goods of its bale
  const backs = {}; // a bale as it came in -> the moments goods of it came back, or its design was corrected
  let moment = 0;
  const tally = { sales: 0, twins: 0, returns: 0, reverts: 0, shared: 0, left: 0, renumbers: 0, designs: 0, credits: 0, noAnswer: 0 };
  const wrong = [];
  reset(Object.keys(numbers).flatMap((p) => [1, 2, 3].map((t) => than(p, t, { design: numbers[p], rate: 1400 }))));
  const rowsNow = () => w.inventoryRepository.getAll(true);
  const itemOf = (r) => ({ type: 'than', packageNo: r.packageNo, thanNo: r.thanNo, baleUid: r.baleUid, yards: r.yards, design: r.design, shade: r.shade });
  const sales = [];

  const sell = async (aj, map, names) => {
    const written = new Map((await rowsNow()).map((r) => [r.baleUid, r.updatedAt]));
    book.debits = [];
    const { id, res } = await run(aj, rates(map));
    if (!res.ok) { w.queueRow(id)[4] = 'rejected'; return; }
    tally.sales += 1;
    sales.push(id);
    const debit = Object.fromEntries(book.debits.map((d) => [d.design, d.pricePerYard]));
    const buyer = aj.customerId;
    const named = (await rowsNow()).filter(names);
    // The sale that WROTE the row sold it (a restarted sale puts its thans back and sells them again).
    const wrote = (r) => r.status === 'sold' && r.updatedAt !== written.get(r.baleUid);
    const byId = !!(aj.items && aj.items[0].baleUid);
    for (const r of named) {
      if (wrote(r) && uids[r.baleUid]) cameBack([r]);
      const mates = named.filter((x) => x.packageNo === r.packageNo);
      if (mates.some(wrote)) {
        const soldAll = (byId || aj.action === 'sell_than') && mates.every(wrote);
        (told[r.baleUid] = told[r.baleUid] || []).push({ key: `${buyer}|${aj.salesDate}`, rate: map[r.design], at: moment += 1, soldAll, id: byId });
      }
      if (wrote(r)) uids[r.baleUid] = { rate: debit[r.design], sale: id, buyer, day: aj.salesDate };
    }
  };
  const cameIn = (uid) => uid.split('-')[1];
  const between = (uid) => { (backs[cameIn(uid)] = backs[cameIn(uid)] || []).push(moment += 1); };
  /** Sales of two rates for this buyer and day, and none to go by: only the cell can answer. */
  const unanswerable = (uid) => {
    const mine = (told[uid] || []).filter((x) => x.key === `${uids[uid].buyer}|${uids[uid].day}`);
    if (new Set(mine.map((x) => x.rate)).size < 2) return false;
    const sale = mine.findLast((x) => x.soldAll);
    if (!sale) return true;
    const something = (backs[cameIn(uid)] || []).filter((t) => t > mine[0].at && t < mine[mine.length - 1].at);
    return something.some((t) => t > sale.at || !sale.id); // a sale that names no row's id: the lines of two designs read as two bales
  };
  const check = (rows, posted, what) => {
    tally.credits += 1;
    const want = rows.reduce((s, r) => s + r.yards * uids[r.baleUid].rate, 0);
    if (Math.abs(want - posted) < 0.01) return;
    if (overwritten && rows.some((r) => unanswerable(r.baleUid))) { tally.noAnswer += 1; return; }
    wrong.push(`seed ${seed} ${what}: posted ${posted}, charged ${want}`);
  };
  const cameBack = (rows) => rows.forEach((r) => { delete uids[r.baleUid]; between(r.baleUid); });

  for (let step = 0; step < STEPS; step += 1) {
    if (overwritten && next() < 0.5) {
      w.asOlderSales();
      const sold = w.fake._store.get('Inventory').slice(1).filter((r) => r[7] === 'sold' && next() < 0.4);
      sold.forEach((r) => w.writtenOver(r, 5000 + step));
      w.inventoryRepository.invalidateCache();
      await tick(); // a sale in the same millisecond would read as one that did not write the row
    }
    const rows = await rowsNow();
    const x = next();
    if (x < 0.45) { // a sale by one of the four doors
      const free = rows.filter((r) => r.status === 'available');
      if (!free.length) continue;
      const [customer, customerId] = pick(BUYERS);
      const base = { customer, customerId, salesDate: pick(DAYS), warehouse: 'Lagos' };
      const door = pick(['thans', 'thans', 'bale', 'snap', 'one']);
      const one = pick(free);
      const mapFor = (ds) => Object.fromEntries([...new Set(ds)].map((d) => [d, pick(RATES)]));
      if (door === 'thans') {
        const chosen = free.filter(() => next() < 0.5).slice(0, 5);
        if (!chosen.length) continue;
        const gone = rows.filter((r) => r.status === 'sold');
        if (gone.length && next() < 0.3) chosen.push(pick(gone)); // names a than somebody already has
        const named = (list) => (r) => list.some((c) => c.baleUid === r.baleUid);
        await sell({ action: 'sale_bundle', ...base, items: chosen.map(itemOf) }, mapFor(chosen.map((c) => c.design)), named(chosen));
        const extra = (await rowsNow()).find((r) => r.status === 'available');
        if (extra && next() < 0.25) { // sent twice, one more than on it, approved after it
          tally.twins += 1;
          const again = [...chosen, extra];
          await sell({ action: 'sale_bundle', ...base, items: again.map(itemOf) }, mapFor(again.map((c) => c.design)), named(again));
        }
      } else {
        const p = one.packageNo;
        const whole = (r) => r.packageNo === p;
        const map = mapFor([one.design]);
        if (door === 'bale') await sell({ action: 'sale_bundle', ...base, items: [{ type: 'package', packageNo: p, warehouse: 'Lagos' }], yardsByDesign: { [one.design]: 90 } }, map, whole);
        else if (door === 'snap') {
          const left = free.filter(whole);
          await sell({ action: 'sell_package', ...base, packageNo: p, design: one.design, shade: '1', yards: left.length * 30, thans: left.length }, map, whole);
        } else await sell({ action: 'sell_than', ...base, packageNo: p, thanNo: one.thanNo, design: one.design, shade: '1', yards: 30 }, map, (r) => r.baleUid === one.baleUid);
      }
    } else if (x < 0.55) {
      await w.newPrice(pick(['44200', '9037']), 1600 + step);
    } else if (x < 0.62) { // ✏️ Edit Bale: the number was read wrong
      const from = pick(Object.keys(numbers));
      const to = String(9600 + step);
      if (numbers[to] || redescribed.has(from)) continue;
      tally.renumbers += 1;
      w.fake._store.get('Inventory').slice(1).filter((r) => r[0] === from).forEach((r) => { r[0] = to; });
      numbers[to] = numbers[from];
      delete numbers[from];
      await baleRenumber.record({ from, to, design: numbers[to], container: 'Jul26', shade: '1', thans: 3, state: 'available @ Lagos', user: 'admin:777', stores: ['Lagos'] });
      await tick();
      w.inventoryRepository.invalidateCache();
    } else if (x < 0.66) { // ✏️ Edit Bale: the design was read wrong
      const p = pick(Object.keys(numbers));
      tally.designs += 1;
      redescribed.add(p);
      rows.filter((r) => r.packageNo === p).forEach((r) => between(r.baleUid)); // the lines before and after it read as two bales
      numbers[p] = numbers[p] === '9037' ? '44200' : '9037';
      w.fake._store.get('Inventory').slice(1).filter((r) => r[0] === p).forEach((r) => { r[3] = numbers[p]; });
      w.inventoryRepository.invalidateCache();
    } else if (x < 0.74) { // a whole sale undone, whatever else was sold of its bales, to the same buyer on the same day too
      const id = sales.length ? pick(sales) : '';
      const mine = rows.filter((r) => r.status === 'sold' && uids[r.baleUid].sale === id);
      const aj = id ? w.requestOf(id) : {};
      if (!mine.length || aj.action !== 'sale_bundle') continue;
      sales.splice(sales.indexOf(id), 1);
      const named = rows.filter((r) => r.status === 'sold' && !mine.includes(r)
        && aj.items.some((i) => (i.baleUid ? r.baleUid === i.baleUid : mine.some((m) => m.packageNo === r.packageNo))));
      book.credits = [];
      const { id: undo, res } = await run({ action: 'revert_sale_bundle', saleRefId: id, customer: aj.customer });
      if (!res.ok) w.queueRow(undo)[4] = 'rejected';
      const back = new Set((await rowsNow()).filter((r) => r.status === 'available').map((r) => r.baleUid));
      const undone = rows.filter((r) => r.status === 'sold' && back.has(r.baleUid));
      const others = undone.filter((r) => !mine.includes(r));
      if (others.length) wrong.push(`seed ${seed} revert: put back ${others.map((r) => `${r.packageNo}/${r.thanNo}`)}, sold by another sale`);
      const left = mine.filter((r) => !undone.includes(r));
      const said = `${res.creditNote || ''} ${res.message || ''}`;
      if (left.length && !/Left as they are|Nothing was reverted/.test(said)) wrong.push(`seed ${seed} revert: left ${left.length} without a word`);
      tally.reverts += 1;
      if (named.length) tally.shared += 1;
      tally.left += left.length;
      if (!undone.length) continue;
      check(undone, w.credited(), 'revert');
      cameBack(undone);
    } else { // a typed return
      const priced = await atChargedRates(rows);
      const back = priced.filter((r) => r.status === 'sold' && next() < 0.5);
      if (!back.length) continue;
      for (const r of back) { // the sale's rate, or the cell as it stands: never another figure
        const cell = w.rateCell(`${r.packageNo}/${r.thanNo}`);
        assert.ok(r.pricePerYard === uids[r.baleUid].rate || r.pricePerYard === cell, `seed ${seed}: ${r.packageNo}/${r.thanNo} answered ${r.pricePerYard}`);
      }
      const line = [...new Set(back.map((r) => r.packageNo))].map((packageNo) => ({ packageNo, thans: back.filter((r) => r.packageNo === packageNo).map((r) => r.thanNo) }));
      const { bales } = flow.loadLine(line, priced, []);
      for (const t of bales.flatMap((b) => b.thans)) { const c = await customerEntity.resolve({ name: t.soldTo }); t.customer = c.name; t.customerId = c.customer_id; }
      const aj = flow.buildActionJSON({ bales, returnedOn: '2026-12-03', condition: 'good' }, await createQtyLabeller(priced));
      const card = aj.groups.reduce((s, g) => s + g.amount, 0);
      if (next() < 0.4) await w.newPrice(pick(['44200', '9037']), 1700 + step);
      book.credits = [];
      const { res } = await run(aj);
      assert.equal(res.ok, true, res.message);
      tally.returns += 1;
      assert.ok(Math.abs(card - w.credited()) <= 0.5, `seed ${seed}: the card says ${card}, ${w.credited()} was posted`);
      check(back, w.credited(), 'return');
      cameBack(back);
    }
  }
  return { tally, wrong };
}

for (const [name, overwritten] of [['today: no cell of sold goods is written over', false], ['before 29-Dec-2026: cells of sold goods written over at random', true]]) {
  test(`every credit is what the customer was charged — ${name}`, async () => {
    const total = {};
    const wrong = [];
    for (let i = 0; i < HISTORIES; i += 1) {
      const r = await live(1000 + i * 7919, { overwritten });
      wrong.push(...r.wrong);
      for (const [k, v] of Object.entries(r.tally)) total[k] = (total[k] || 0) + v;
    }
    assert.deepEqual(wrong.slice(0, 5), [], `${wrong.length} wrong of ${total.credits}`);
    assert.ok(total.left <= 3 + total.reverts / 10, JSON.stringify(total)); // two sales of one day name it and the records do not say which sold it
    assert.ok(total.returns > HISTORIES && total.reverts > 2 && total.shared > 2 && total.twins > 2 && total.renumbers > 2 && total.designs > 2, JSON.stringify(total));
    if (!overwritten) assert.equal(total.noAnswer, 0);
    else assert.ok(total.noAnswer < total.credits / 5, JSON.stringify(total));
    if (process.env.RET9_HISTORIES) console.log(name, JSON.stringify(total));
  });
}
