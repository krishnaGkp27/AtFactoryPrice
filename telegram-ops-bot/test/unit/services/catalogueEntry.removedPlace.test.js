'use strict';

/**
 * WH-R1 — 📥 Catalogue Entry at a removed place: a line that names it (in
 * full, in another letter case, or by a beginning that fits only it among
 * every place) is not read and says why; a beginning never lands on another
 * place because the removed one was left out of the list; the card's
 * `Places:` line and the sheet template list the live places only. With
 * nothing removed every line reads as before.
 *
 * Every name below is made up.
 */

const test = require('node:test');
const assert = require('node:assert/strict');

const ce = require('../../../src/services/catalogueEntry');
const reg = require('../../../src/services/warehouseRegistry');
const locationService = require('../../../src/services/locationService');
const catalogueEntryFlow = require('../../../src/flows/catalogueEntryFlow');

const ALL = ['Chinos', 'Chinos Store', 'Kano office', 'Lagos'];
function ctx(removed) {
  const set = new Set(removed.map(reg.key));
  return {
    designs: ['77019'], places: reg.pickableIn(set, ALL), allPlaces: ALL, removed: [...set],
    customers: [{ customer_id: 'C1', name: 'Bello Fabrics', aliases: [], status: 'Active' }],
    stock: [], held: [], today: '2026-12-04',
  };
}
const readText = (message, c) => ce.read(ce.rowsFromText(message), c);
const why = (entry) => entry.notRead.map((x) => `${x.line}: ${x.why}`);
// The lines with no customer: `counts`, and `inbound` once a catalogue entry is an inbound load.
const stockLines = (entry) => entry.counts || entry.inbound || [];

test('blank mark: every line reads as before', () => {
  const e = readText('77019, Big, Chinos, 2\n77019, Big, lag, 1', ctx([]));
  assert.deepEqual(e.notRead, []);
  assert.deepEqual(stockLines(e).map((c) => c.place), ['Chinos', 'Lagos']);
  assert.deepEqual(why(readText('77019, Big, chin, 1', ctx([]))), ['1: place "chin" is not known'], 'two places begin so');
});

test('a line at a removed place is not read and says why, in any letter case, count or customer line', () => {
  const e = readText('77019, Big, CHINOS, 2\n77019, Big, Lagos, 1\n77019, Small, chinos, 1, Bello Fabrics, 01/12/2026', ctx(['Chinos']));
  assert.deepEqual(why(e), ['1: place "CHINOS" was removed', '3: place "chinos" was removed']);
  assert.deepEqual(stockLines(e).map((c) => c.place), ['Lagos']);
  assert.deepEqual(e.holdings, []);
});

test('a beginning is matched on every place: it never lands on another place because one was removed', () => {
  assert.deepEqual(why(readText('77019, Big, chin, 1', ctx(['Chinos']))), ['1: place "chin" is not known'],
    '"chin" fits two places: Chinos Store is not taken for it');
  assert.deepEqual(why(readText('77019, Big, chinos s, 1', ctx(['Chinos']))), []);
  assert.deepEqual(why(readText('77019, Big, chinos s, 1', ctx(['Chinos Store']))), ['1: place "chinos s" was removed']);
});

test('the flow: the context holds every place and the removed keys, and offers the live ones', async () => {
  const stubs = [
    [require('../../../src/repositories/catalogStockRepository'), 'getAllStrict', async () => []],
    [require('../../../src/repositories/catalogLedgerRepository'), 'getAllStrict', async () => []],
    [require('../../../src/repositories/approvalQueueRepository'), 'getResolved', async () => []],
    [require('../../../src/repositories/customersRepository'), 'getAll', async () => []],
    [require('../../../src/repositories/inventoryRepository'), 'getDistinctDesigns', async () => [{ design: '77019' }]],
    [locationService, 'allPlaces', async () => ALL.map((name) => ({ name, status: 'active' }))],
  ];
  const real = stubs.map(([o, k, f]) => { const r = o[k]; o[k] = f; return r; });
  try {
    reg._force(new Set(['Chinos']));
    let c = await catalogueEntryFlow._internals.loadContext();
    assert.deepEqual(c.places, ['Chinos Store', 'Kano office', 'Lagos']);
    assert.deepEqual(c.allPlaces, ALL);
    assert.deepEqual(c.removed, ['chinos']);
    assert.deepEqual(why(readText('77019, Big, Chinos, 1', c)), ['1: place "Chinos" was removed']);
    reg._force(new Set());
    c = await catalogueEntryFlow._internals.loadContext();
    assert.deepEqual(c.places, ALL, 'blank mark: every place');
  } finally {
    stubs.forEach(([o, k], i) => { o[k] = real[i]; });
    reg._force(null);
  }
});

test('the door card and the sheet template list the live places only', async () => {
  const XLSX = require('xlsx');
  const { createFakeBot } = require('../../helpers/fakeBot');
  const auth = require('../../../src/middlewares/auth');
  const stubs = [
    [auth, 'isAdmin', () => true],
    [require('../../../src/repositories/catalogStockRepository'), 'getAll', async () => []],
    [locationService, 'allPlaces', async () => ALL.map((name) => ({ name, status: 'active' }))],
  ];
  const real = stubs.map(([o, k, f]) => { const r = o[k]; o[k] = f; return r; });
  const sessionStore = require('../../../src/utils/sessionStore');
  try {
    for (const [removed, want] of [[[], 'Chinos, Chinos Store, Kano office, Lagos'], [['Chinos'], 'Chinos Store, Kano office, Lagos']]) {
      reg._force(new Set(removed.map(reg.key)));
      const bot = createFakeBot();
      await catalogueEntryFlow.start(bot, '9101', '9101');
      const door = bot.callsTo('sendMessage').concat(bot.callsTo('editMessageText')).map((c) => c.args.text).filter(Boolean).at(-1);
      assert.match(door, new RegExp(`Places: ${want.split(', ').join(' · ')}$`), String(removed));
      const msgId = sessionStore.get('9101').flowMessageId;
      await catalogueEntryFlow.handleCallback(bot, { id: 'q', data: 'cen:tpl', from: { id: 9101 }, message: { chat: { id: 9101 }, message_id: msgId } });
      const wb = XLSX.read(bot.callsTo('sendDocument').at(-1).args.doc, { type: 'buffer' });
      assert.match(JSON.stringify(XLSX.utils.sheet_to_json(wb.Sheets['How to fill'], { header: 1 })), new RegExp(`one of: ${want}"`), String(removed));
      sessionStore.clear('9101');
    }
  } finally {
    stubs.forEach(([o, k], i) => { o[k] = real[i]; });
    reg._force(null);
  }
});
