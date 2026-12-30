'use strict';

/**
 * RET-9 — services/saleGoods: what a sale says on its own request about the
 * goods it sold, and the two questions that answers. Pure functions; made-up
 * names and numbers.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const goods = require('../../../src/services/saleGoods');

const at = (minute) => `2026-12-01T10:${String(minute).padStart(2, '0')}:00.000Z`;
/** A stock row as the repository reads it. */
const row = (uid, thanNo, o = {}) => ({ baleUid: uid, thanNo, yards: 30, design: '44200', status: 'sold', soldTo: 'Buyer One', pricePerYard: 1450, updatedAt: at(0), ...o });
/** A sale's request: `thans` = ['U1#1', …] or [name, cell]. */
const sale = (id, minute, thans, o = {}) => ({
  requestId: id, status: o.status || 'approved', actionJSON: { action: o.action || 'sale_bundle', sold: {
    at: at(minute), to: o.to || 'Buyer One', goods: [[o.design || '44200', o.rate === undefined ? 1450 : o.rate, thans.map((t) => (Array.isArray(t) ? [t[0], 30, t[1]] : [t, 30]))]],
  } },
});
/** A return or an undo that brought these thans back. */
const back = (minute, ...thans) => ({ requestId: `R${minute}`, status: 'approved', actionJSON: { action: 'return_thans', cameBack: thans.map(([baleUid, thanNo]) => ({ baleUid, thanNo, at: at(minute) })) } });

test('the record is what the write is about to do: item by item, each at the rate its debit uses', () => {
  const [one, two, three] = [{ packageNo: '8801' }, { packageNo: '8802' }, { packageNo: '8803' }];
  const write = { at: at(3), applied: [
    { item: one, rows: [row('U1', 1, { pricePerYard: 1450 }), row('U2', 2, { pricePerYard: 1450, yards: 31.5 })] },
    { item: three, rows: [row('U3', 1, { design: '9006', pricePerYard: 2000 }), row('U4', 2, { design: '9007', pricePerYard: 1000 })] },
  ] };
  const rateOf = (design) => ({ 44200: 1450, 9006: 2000 })[design];
  assert.deepEqual(goods.recordOf(write, { customer: 'Buyer One ', items: [one, two, three], rateOf }), { at: at(3), to: 'Buyer One', goods: [
    ['44200', 1450, [['U1#1', 30], ['U2#2', 31.5]]],
    null, // it was gone
    ['9006', 2000, [['U3#1', 30], ['U4#2', 30, 1000]]], // debited at the design of its first row; the other row carries another figure
  ] });
  // A single door sells one thing and hands no list.
  assert.deepEqual(goods.recordOf({ at: at(3), applied: [{ rows: [row('U1', 1, { pricePerYard: 900 })] }] }, { customer: 'Buyer One', rateOf: () => null }).goods, [['44200', null, [['U1#1', 30, 900]]]]);
  assert.deepEqual(goods.thansOf({ goods: [null, ['9006', 2000, [['U3#1', 30], ['U4#2', 30, 1000]]]] }), [
    { item: 1, name: 'U3#1', yards: 30, design: '9006', rate: 2000, cell: 2000 },
    { item: 1, name: 'U4#2', yards: 30, design: '9006', rate: 2000, cell: 1000 },
  ]);
  assert.deepEqual([goods.thansOf(undefined), goods.thansOf({})], [[], []]);
});

test('who sold a row: the sale whose stamp it carries, else the last that lists it while it is still that customer\'s', () => {
  const by = (queue, r) => { const s = goods.read(queue).soldBy(r); return s && s.id; };
  const first = sale('S1', 0, ['U1#1', 'U2#2']);
  const second = sale('S2', 20, ['U1#1'], { rate: 1700 });
  assert.equal(by([first], row('U1', 1)), 'S1');
  assert.equal(by([first, back(10, ['U1', 1]), second], row('U1', 1, { updatedAt: at(20) })), 'S2', 'sold again: the later one');
  assert.equal(by([second, back(10, ['U1', 1]), first], row('U1', 1, { updatedAt: at(20) })), 'S2', 'in whatever order they stand on the sheet');
  // Written again since (an edit): still his, so still that sale's.
  assert.equal(by([first], row('U1', 1, { updatedAt: at(40) })), 'S1');
  assert.equal(by([first], row('U1', 1, { updatedAt: at(40), soldTo: 'Buyer Two' })), null, 'somebody else has it: not told');
  assert.equal(by([first], row('U1', 1, { soldTo: 'Buyer 1' })), 'S1', 'his name corrected on the row, its stamp the same');
  assert.equal(by([first], row('U1', 1, { status: 'available', soldTo: '' })), null);
  assert.equal(by([first], row('U1', 2)), null, 'another than of that bale');
  assert.equal(by([first], row('BAL-LEGACY-4', 1)), null, 'a row with no id is on no list');
  assert.equal(by([], row('U1', 1)), null);
  assert.equal(by(null, row('U1', 1)), null);
  // Whatever its status: a sale that still waits says so too.
  assert.deepEqual((({ id, action, status, rate, cell }) => ({ id, action, status, rate, cell }))(goods.read([sale('S3', 0, [['U1#1', 900]], { status: 'Pending ', rate: null })]).soldBy(row('U1', 1))),
    { id: 'S3', action: 'sale_bundle', status: 'pending', rate: null, cell: 900 });
});

test('a comeback belongs to the sale that had the than at that moment', () => {
  const r = goods.read([sale('S1', 0, ['U1#1']), sale('S2', 20, ['U1#1', 'U2#2']), back(30, ['U1', 1])]);
  assert.deepEqual(['S1', 'S2'].map((id) => r.cameBack('U1#1', id)), [false, true], 'nobody ever brought it back from the first');
  assert.equal(r.cameBack('U2#2', 'S2'), false);
  assert.equal(r.soldBy(row('U1', 1, { updatedAt: at(40) })), null, 'sold since by a sale that does not say so');
  const both = goods.read([back(30, ['U1', 1]), back(10, ['U1', 1]), sale('S1', 0, ['U1#1']), sale('S2', 20, ['U1#1'])]);
  assert.deepEqual(['S1', 'S2'].map((id) => both.cameBack('U1#1', id)), [true, true]);
  // It names the buyer it came back from: when that is not the listed sale's, a sale without a list had it in between.
  const fromOther = (who) => goods.read([sale('S1', 0, ['U1#1']), { requestId: 'B', status: 'approved', actionJSON: { cameBack: [{ packageNo: '8801', thanNo: 1, baleUid: 'U1', at: at(30), ...(who ? { from: who } : {}) }] } }]);
  assert.deepEqual([undefined, 'buyer one', 'Buyer Two'].map((who) => fromOther(who).cameBack('U1#1', 'S1')), [true, true, false]);
  // One from before any sale that says what it sold, or of a row with no id, belongs to none.
  const none = goods.read([back(0, ['U1', 1]), { requestId: 'R', status: 'approved', actionJSON: { cameBack: [{ packageNo: '8801', thanNo: 1, container: 'Mar26', at: at(30) }] } }, sale('S1', 10, ['U1#1'])]);
  assert.equal(none.cameBack('U1#1', 'S1'), false);
});

test('what it is credited at: the rate its sale charged, unless somebody put another figure on the row by hand', () => {
  const charged = { at: Date.parse(at(0)), rate: 1450, cell: 1450 };
  assert.equal(goods.chargedFor(row('U1', 1), charged), 1450);
  assert.equal(goods.chargedFor(row('U1', 1, { pricePerYard: 1500 }), charged), null, 'by hand');
  assert.equal(goods.chargedFor(row('U1', 1, { pricePerYard: 1500, updatedAt: at(9) }), charged), null, 'by hand, after the bot wrote the row for something else: no write of the bot puts a rate on a sold row');
  assert.equal(goods.chargedFor(row('U1', 1, { pricePerYard: 1000 }), { ...charged, cell: 1000 }), 1450, 'the row never carried it');
  // A cell reads as the sheet shows it, so possibly rounded: then the stored figure decides, never a guess.
  const odd = { ...charged, rate: 3.26, cell: 3.26 };
  assert.deepEqual([3, 3.3, 3.26, 4, 3.2, 3.25].map((shown) => goods.mayShow(shown, 3.26)), [true, true, false, false, false, false]);
  assert.deepEqual([3, 3.3].map((pricePerYard) => goods.chargedFor(row('U1', 1, { pricePerYard }), odd, 3.26)), [3.26, 3.26], 'shown rounded');
  assert.deepEqual([3, 3.3].map((pricePerYard) => goods.chargedFor(row('U1', 1, { pricePerYard }), odd, pricePerYard)), [null, null], 'put there by hand');
  assert.deepEqual([3, 3.3].map((pricePerYard) => goods.chargedFor(row('U1', 1, { pricePerYard }), odd)), [null, null], 'not asked: the cell stands, as on the live bot');
  assert.equal(goods.chargedFor(row('U1', 1), { ...charged, rate: 0, cell: 1450 }), 0, 'it charged nothing');
});

test('where its goods are now', () => {
  const S1 = sale('S1', 0, ['U1#1', 'U2#2', 'U3#3', 'U4#4', 'U5#5', 'U6#6'], { status: 'pending' });
  const S2 = sale('S2', 20, ['U4#4']);
  const stock = [
    row('U1', 1), // his
    row('U2', 2, { status: 'available', soldTo: '', updatedAt: at(9) }), // returned
    row('U3', 3, { status: 'available', soldTo: '' }), // put back by hand
    row('U4', 4, { updatedAt: at(20) }), // sold to him again, by another sale
    row('U5', 5, { soldTo: 'Buyer Two', updatedAt: at(25) }), // somebody else's
  ];
  const records = goods.read([S1, back(9, ['U2', 2]), S2]);
  const now = goods.whereabouts('S1', S1.actionJSON.sold, stock, { records, isHis: (r) => r.soldTo === 'Buyer One' });
  assert.deepEqual(now.map((g) => [g.name, g.state, g.row && g.row.thanNo]), [
    ['U1#1', 'here', 1], ['U2#2', 'back', 2], ['U3#3', 'gone', 3], ['U4#4', 'gone', 4], ['U5#5', 'gone', 5], ['U6#6', 'lost', null],
  ]);
  assert.deepEqual([now[0].at, now[0].rate, now[0].yards, now[0].item], [Date.parse(at(0)), 1450, 30, 0]);
  // Put back by hand with his name left standing, or under a name of his the record does not carry.
  const odd = [row('U1', 1, { status: 'available' }), row('U2', 2, { soldTo: 'Buyer 1', updatedAt: at(9) })];
  assert.deepEqual(goods.whereabouts('S1', S1.actionJSON.sold, odd, { records: goods.read([S1]), isHis: () => true }).slice(0, 2).map((g) => g.state), ['gone', 'here']);
  // It came back and was sold to him again: it was credited all the same.
  const again = goods.read([S1, back(9, ['U1', 1]), sale('S3', 30, ['U1#1'])]);
  assert.equal(goods.whereabouts('S1', S1.actionJSON.sold, [row('U1', 1, { updatedAt: at(30) })], { records: again, isHis: () => true })[0].state, 'back');
});
