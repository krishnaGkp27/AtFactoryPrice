'use strict';
// TXT-3 — the whole script: first word = verb, body read deterministically,
// a known verb with a bad body gets its line, an unknown first word nothing.
const test = require('node:test');
const assert = require('node:assert/strict');
const { localIntent, hintCardText, chipsCardText, SYNTAX } = require('../../../src/utils/typedRouter');

const act = (line) => { const r = localIntent(line); return r && r.action; };

test('reads: stock, bale, balance, ledger, customer, reports, lists', () => {
  assert.deepEqual(localIntent('Stock 9006 black'), { action: 'check', design: '9006', shade: 'black', confidence: 1, clarification: null, local: true });
  assert.deepEqual(localIntent('stock 9006'), { action: 'check', design: '9006', confidence: 1, clarification: null, local: true });
  assert.deepEqual(localIntent('Stock at Lagos'), { action: 'check', warehouse: 'Lagos', confidence: 1, clarification: null, local: true });
  assert.deepEqual(localIntent('Check 44200 BLACK in Kano office'), { action: 'check', design: '44200', shade: 'BLACK', warehouse: 'Kano office', confidence: 1, clarification: null, local: true });
  assert.equal(act('Stock'), 'check', 'all stock');
  assert.equal(act('Stock black'), '__hint__', 'a shade with no design');
  assert.deepEqual(localIntent('Bale 1112').packageNo, '1112');
  assert.equal(act('bale'), '__hint__');
  assert.deepEqual(localIntent('Balance Abba'), { action: 'check_balance', customer: 'Abba', confidence: 1, clarification: null, local: true });
  assert.equal(localIntent('Ledger Alhaji Musa').customer, 'Alhaji Musa');
  assert.equal(act('balance'), '__hint__');
  assert.equal(localIntent('Customer Abba').action, 'check_customer');
  assert.equal(localIntent('customer').action, '__tile__');
  assert.equal(act('Report sales'), 'report_sold');
  assert.equal(act('report stock'), 'report_supply_by_design');
  assert.equal(act('Report last'), 'report_last_transactions');
  assert.equal(localIntent('Report').callback, 'act:__hub__:reporting');
  assert.equal(act('Tasks'), 'my_tasks');
  assert.equal(act('orders'), 'my_orders');
  assert.equal(act('Contacts'), 'list_contacts');
  assert.equal(act('Banks'), 'list_banks');
});

test('writes open their doors, never the sheet: price, receive, order, task, done, delivered', () => {
  assert.deepEqual(localIntent('Price 9006 black 1500'), { action: 'update_price', design: '9006', shade: 'black', price: 1500, confidence: 1, clarification: null, local: true });
  assert.deepEqual(localIntent('price 9006 1,500'), { action: 'update_price', design: '9006', shade: null, price: 1500, confidence: 1, clarification: null, local: true });
  assert.equal(act('Price 9006'), '__hint__', 'no rate');
  assert.equal(act('Price 9006 black abc'), '__hint__');
  assert.equal(act('Receive'), 'add');
  assert.equal(act('add stock'), 'add');
  assert.equal(localIntent('Add contact').callback, 'act:add_customer');
  assert.equal(localIntent('Add employee').callback, 'act:add_user');
  assert.equal(act('Add'), '__hint__');
  assert.equal(act('Order'), 'create_order');
  assert.equal(act('Task'), 'assign_task');
  assert.equal(act('Done'), 'mark_task_done');
  assert.deepEqual(localIntent('Delivered ORD-20260221-001').orderId, 'ORD-20260221-001');
  assert.equal(act('Delivered'), '__hint__');
  assert.equal(localIntent('Contact').callback, 'act:add_customer');
  assert.equal(localIntent('User').callback, 'act:add_user');
});

test('the three script verbs without numbers get their line; payment points at the tap door; help and menu', () => {
  for (const line of ['Sell', 'sell package to Ibrahim', 'sold out?', 'Return', 'Transfer to kano', 'Move goods']) {
    const r = localIntent(line);
    assert.equal(r.action, '__hint__', line);
    assert.ok(r.syntax && SYNTAX[r.verb] === r.syntax, line);
  }
  const pay = localIntent('Payment Abba 250000 cash');
  // PRC-1 (11-Nov-2026) — one button into 💵 Payment Received.
  assert.equal(pay.action, '__tile__');
  assert.equal(pay.callback, 'act:payment_received');
  assert.match(pay.text, /tap, never by a typed line/);
  assert.equal(localIntent('help').action, '__help__');
  assert.equal(localIntent('/help').action, '__help__');
  assert.equal(localIntent('Please help').action, '__help__');
  assert.equal(localIntent('menu').callback, 'act:__back__');
});

test('an unknown first word is nobody\'s: the chips card stays the only answer', () => {
  for (const line of ['What\'s in Lagos?', 'hello', 'Record payment 50000 from Ibrahim', 'Update price of 9006 to 1500', '', '   ']) {
    assert.equal(localIntent(line), null, line);
  }
  assert.equal(localIntent('x'.repeat(161)), null, 'too long is nobody\'s');
});

test('hint and chips cards', () => {
  assert.equal(hintCardText(localIntent('Transfer')), '✍️ Transfer needs its line:\n  Transfer 832, 1186, 786 to kano\n\nBale numbers, then the store it goes to.');
  const card = chipsCardText();
  for (const s of ['Stock 9006 black · Stock at Lagos', 'Balance Abba · Ledger Abba (admins)', 'Price 9006 black 1500 (admins)', 'Receive · Order · Report sales (admins)', 'Task · Tasks · Orders · Delivered ORD-…', 'Contacts · Banks', 'Help — this card']) assert.ok(card.includes(s), s);
});

// FIX-TYPED (11-Nov-2026) — every line on the card that refuses an employee
// says so: Receive, Order and Report sales were listed as if open to all.
test('the chips card marks EVERY admin-only line, and no open line', () => {
  const lines = chipsCardText().split('\n').filter((l) => l.startsWith('  • '));
  const marked = lines.filter((l) => /\(admins\)$/.test(l)).join(' · ');
  const open = lines.filter((l) => !/\(admins\)$/.test(l)).join(' · ');
  for (const word of ['Balance', 'Ledger', 'Price', 'Receive', 'Order ', 'Report sales']) assert.ok(marked.includes(word), `${word} is admin-only`);
  for (const word of ['Bale 1112', 'Sell', 'Return', 'Transfer', 'Stock', 'Task ', 'Tasks', 'Orders', 'Delivered', 'Customer Amib', 'Contacts', 'Banks', 'Help']) {
    assert.ok(open.includes(word), `${word} is open to an employee`);
    assert.ok(!marked.includes(word), `${word} must not sit on an (admins) line`);
  }
  // CUS-4 (owner's Go, 17-Nov-2026) — the typed customer line is listed, so
  // staff can find it: twelve lines, still none wider than before.
  assert.equal(lines.length, 12, 'the card stays compact — the customer line is the one addition');
  assert.ok(Math.max(...lines.map((l) => l.length)) <= 50, 'no line wider than the widest one before');
});

/* ── MIX-1 (review, 04-Dec): the screens' word for a no-shade bale is not a shade ── */

test('Stock <design> mixed: the word never reaches the lookup as a shade; the design is answered', () => {
  assert.deepEqual(localIntent('Stock 90253-A Mixed'), { action: 'check', design: '90253-A', confidence: 1, clarification: null, local: true });
  assert.deepEqual(localIntent('Stock 90253-A mixed at Lagos'), { action: 'check', warehouse: 'Lagos', design: '90253-A', confidence: 1, clarification: null, local: true });
  // A real shade is passed on exactly as before.
  assert.equal(localIntent('Stock 9006 black').shade, 'black');
  assert.equal(localIntent('Stock 9006 mixed grey').shade, 'mixed grey', 'only the word alone is the no-shade word');
});

test('Price <design> mixed <rate>: refused with the line that works, never queued to change no row', () => {
  const h = localIntent('Price 9006 mixed 1500');
  assert.equal(h.action, '__hint__');
  assert.equal(h.verb, 'price');
  assert.match(h.note, /^"Mixed" is the screens' word for bales with no shade\. It is not a shade name, so this line would change nothing\.\nFor the whole design type: {2}Price 9006 1500$/);
  // A real shade and a design-level price are untouched.
  assert.deepEqual(localIntent('Price 9006 black 1500'), { action: 'update_price', design: '9006', shade: 'black', price: 1500, confidence: 1, clarification: null, local: true });
  assert.deepEqual(localIntent('Price 9006 1500'), { action: 'update_price', design: '9006', shade: null, price: 1500, confidence: 1, clarification: null, local: true });
});

