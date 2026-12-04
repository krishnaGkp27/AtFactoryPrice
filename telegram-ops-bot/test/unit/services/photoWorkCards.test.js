'use strict';

/** PWK-1 — 📷 Photo Work cards: exact texts and callback data. */

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');

const SRC = path.join(__dirname, '..', '..', '..', 'src');
const cards = require(path.join(SRC, 'services/photoWorkCards'));

/** A missing result as photoWork.missing returns it (only the fields the cards read). */
function missingOf(entries) {
  const designs = entries.map(([design, stock, holderId = null, pending = false]) => ({
    design, key: design.toUpperCase(), stock, holderId, pending,
  }));
  return { designs, byKey: new Map(designs.map((d) => [d.key, d])) };
}
const allData = (kb) => kb.inline_keyboard.flat().map((b) => b.callback_data);
const allText = (kb) => kb.inline_keyboard.flat().map((b) => b.text);

const NAMES = { abdul: 'Abdul', yarima: 'Yarima', krishna: 'Krishna' };
const NOW = new Date('2026-12-07T09:00:00Z'); // Mon 10:00 Lagos

test('adminCard: the daily card of spec §2', () => {
  const m = missingOf([
    ['9059', '2B', 'abdul'], ['9060', '1B', 'abdul'], ['44200', '39B'], ['77018', '3t'], ['9037-D', '1B'], ['9045', '1B'], ['9031', '1t'],
  ]);
  const a = [
    { id: 1, assigneeId: 'abdul', designs: ['9059', '9060'], intervalMin: 360, status: 'active' },
    { id: 2, assigneeId: 'yarima', designs: ['1234'], intervalMin: 0, status: 'active' },
  ];
  const c = cards.adminCard(m, a, NAMES);
  assert.equal(c.text, [
    '📷 Photos needed · 7 designs',
    '9059 · 9060 · 44200 · 77018 · 9037-D …and 2 more',
    'With Abdul: 2 · With Yarima: 0 · Not assigned: 5',
  ].join('\n'));
  assert.deepEqual(c.keyboard.inline_keyboard, [[
    { text: '👤 Assign', callback_data: 'pwk:as' },
    { text: '📋 Show all', callback_data: 'pwk:list:0' },
  ]]);
  assert.equal(c.parse_mode, undefined, 'plain text');
});

test('adminCard: no holder line when nobody holds anything; a waiting count when uploads wait', () => {
  const m = missingOf([['9059', '2B'], ['9060', '1B']]);
  assert.equal(cards.adminCard(m, [], {}).text, '📷 Photos needed · 2 designs\n9059 · 9060');
  const w = missingOf([['9059', '2B'], ['9060', '1B', null, true]]);
  assert.equal(cards.adminCard(w, [], {}).text,
    '📷 Photos needed · 2 designs\n9059 · 9060\nNot assigned: 1 · Waiting for approval: 1');
  assert.equal(cards.adminCard(missingOf([['9059', '2B']]), [], {}).text, '📷 Photos needed · 1 design\n9059');
});

test('adminCard forTile: one line per assignment with Remind now / Stop', () => {
  const m = missingOf([['9059', '2B', 'abdul'], ['9060', '1B', 'abdul', true], ['44200', '39B']]);
  const a = [
    { id: 1, assigneeId: 'abdul', designs: ['9059', '9060'], intervalMin: 360, status: 'active', nextDueAt: '2026-12-07T13:00:00.000Z' },
    { id: 2, assigneeId: 'yarima', designs: [], intervalMin: 0, status: 'active', nextDueAt: null },
    { id: 3, assigneeId: 'sani', designs: ['44200'], intervalMin: 1440, status: 'active', nextDueAt: '2026-12-08T07:00:00.000Z' },
  ];
  const c = cards.adminCard(m, a, NAMES, { forTile: true, now: NOW });
  assert.equal(c.text, [
    '📷 Photos needed · 3 designs',
    '9059 · 9060 · 44200',
    'With Abdul: 1 · With Yarima: 0 · With sani: 1 · Not assigned: 1 · Waiting for approval: 1',
    '',
    '👤 Abdul · 1 left · 1 waiting · every 6 hours · next 14:00',
    '👤 Yarima · 0 left · once',
    '👤 sani · 1 left · daily · next Tue 08:00',
  ].join('\n'));
  assert.deepEqual(allData(c.keyboard), ['pwk:now:1', 'pwk:stop:1', 'pwk:now:2', 'pwk:stop:2', 'pwk:now:3', 'pwk:stop:3', 'pwk:as', 'pwk:list:0']);
  assert.deepEqual(allText(c.keyboard).slice(0, 2), ['🔔 Remind now · Abdul', '⏹ Stop · Abdul']);
});

test('adminCard forTile with nothing missing and nobody assigned', () => {
  const c = cards.adminCard(missingOf([]), [], {}, { forTile: true });
  assert.equal(c.text, '✅ Every design on the shelf has its photo.');
  assert.deepEqual(c.keyboard.inline_keyboard, []);
});

test('employeeCard: spec §5, chips two to a row, twelve at most', () => {
  const asg = { id: 7, assignedBy: 'krishna', intervalMin: 360, designs: [] };
  const left = ['9059', '9060', '44200', '77018', '9037-D'].map((d, i) => ({ design: d, index: i }));
  const waiting = [{ design: '9045', index: 5 }, { design: '9031', index: 6 }];
  const c = cards.employeeCard(asg, left, waiting, NAMES);
  assert.equal(c.text, '📷 Photos to upload · 5 left\nFrom Krishna · every 6 hours\n⏳ 2 waiting for approval');
  assert.deepEqual(c.keyboard.inline_keyboard.map((r) => r.map((b) => b.callback_data)),
    [['pwk:u:7:0', 'pwk:u:7:1'], ['pwk:u:7:2', 'pwk:u:7:3'], ['pwk:u:7:4']]);
  assert.equal(c.keyboard.inline_keyboard[0][0].text, '📷 9059');

  const many = Array.from({ length: 15 }, (_, i) => ({ design: `D${i}`, index: i + 3 }));
  const c2 = cards.employeeCard({ ...asg, intervalMin: 0 }, many, [], NAMES);
  assert.equal(c2.text, '📷 Photos to upload · 15 left\nFrom Krishna · once\n…and 3 more');
  assert.equal(allData(c2.keyboard).length, 12);
  assert.equal(allData(c2.keyboard)[11], 'pwk:u:7:14', 'the index into assignment.designs');
});

test('listPage: twelve a page, stock and holder, paging, back', () => {
  const rows = Array.from({ length: 14 }, (_, i) => [`D${i + 1}`, `${i + 1}B`]);
  rows[0] = ['9059', '12B + 3t', 'abdul'];
  rows[1] = ['9060', '4B'];
  rows[2] = ['44200', '39B', null, true];
  const m = missingOf(rows);
  const p0 = cards.listPage(m, 0, NAMES);
  const lines = p0.text.split('\n');
  assert.deepEqual(lines.slice(0, 5), [
    '📋 Designs without a photo · 14', 'page 1 of 2',
    '9059 · 12B + 3t · Abdul', '9060 · 4B · not assigned', '44200 · 39B · ⏳ waiting for approval',
  ]);
  assert.equal(lines.length, 2 + 12);
  assert.deepEqual(p0.keyboard.inline_keyboard, [
    [{ text: 'Next ▶', callback_data: 'pwk:list:1' }],
    [{ text: '⬅ Photo Work', callback_data: 'pwk:home' }],
  ]);
  const p1 = cards.listPage(m, 9, NAMES);
  assert.deepEqual(p1.text.split('\n').slice(1), ['page 2 of 2', 'D13 · 13B · not assigned', 'D14 · 14B · not assigned']);
  assert.deepEqual(allData(p1.keyboard), ['pwk:list:0', 'pwk:home']);
  const one = cards.listPage(missingOf([['9059', '1B']]), 0, {});
  assert.equal(one.text, '📋 Designs without a photo · 1\n9059 · 1B · not assigned');
});

test('the short cards', () => {
  assert.equal(cards.doneCard().text, '✅ All photos done — thank you.');
  assert.equal(cards.stoppedCard('Krishna').text, '⏹ Photo work stopped by Krishna.');
  assert.equal(cards.finishedNotice('Abdul', 6).text, '✅ Abdul finished the photo work · 6 designs.');
  assert.equal(cards.noWorkCard().text, '📷 No photo work is assigned to you.');
  assert.equal(cards.assignedLine(6, 'Abdul', 360), '✅ 6 designs given to Abdul · every 6 hours');
});

test('every callback_data stays under 64 bytes, with long names and big ids', () => {
  const long = 'X'.repeat(200);
  const m = missingOf(Array.from({ length: 30 }, (_, i) => [`${long}${i}`, '1B', 'p']));
  const a = [{ id: 987654321, assigneeId: 'p', designs: m.designs.map((d) => d.design), intervalMin: 360, status: 'active' }];
  const kbs = [
    cards.adminCard(m, a, { p: long }, { forTile: true, now: NOW }).keyboard,
    cards.listPage(m, 1, { p: long }).keyboard,
    cards.employeeCard(a[0], m.designs.map((d, i) => ({ design: d.design, index: i + 999 })), [], { p: long }).keyboard,
  ];
  for (const kb of kbs) {
    for (const d of allData(kb)) assert.ok(Buffer.byteLength(d, 'utf8') < 64, d);
  }
});

test('unreachableNotice: the assigner is told the person must press Start', () => {
  const n = cards.unreachableNotice('Yarima');
  assert.equal(n.text, '⚠️ Could not reach Yarima — the photo work card was not delivered. They must open the bot once (press Start); it is tried again tomorrow, or tap 🔔 Remind now · Yarima.');
  const long = cards.unreachableNotice('Abubakar Muhammadu Sani');
  assert.match(long.text, /^⚠️ Could not reach Abubakar Muhammadu Sani — .* or tap 🔔 Remind now · Abubakar Muhammadu …\.$/, 'the button as the tile prints it');
  assert.ok(cards.adminCard({ designs: [], byKey: new Map() }, [{ id: 1, status: 'active', assigneeId: 'a', designs: [], intervalMin: 0 }],
    { a: 'Abubakar Muhammadu Sani' }, { forTile: true }).keyboard.inline_keyboard[0][0].text === '🔔 Remind now · Abubakar Muhammadu …');
  assert.deepEqual(n.keyboard, { inline_keyboard: [] });
});
