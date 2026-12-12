'use strict';
/**
 * TRF-25 — the transfer service keeps what a transfer is for, decides who
 * may send a second order, reads a new customer's decision at Send, and
 * names a customer or moves the date afterwards. A small in-memory queue
 * stands in for the ApprovalQueue sheet; people, stores and customers are
 * made up.
 */
const test = require('node:test');
const assert = require('node:assert/strict');

const transferService = require('../../../src/services/transferService');
const approvalQueueRepository = require('../../../src/repositories/approvalQueueRepository');
const auditLogRepository = require('../../../src/repositories/auditLogRepository');
const customersRepository = require('../../../src/repositories/customersRepository');
const usersRepository = require('../../../src/repositories/usersRepository');
const locationService = require('../../../src/services/locationService');
const auth = require('../../../src/middlewares/auth');
const dates = require('../../../src/utils/dates');

const ADMINS = ['777', '888'];
const CUSTOMERS = [
  { customer_id: 'CUST-0042', name: 'Sample Buyer Ltd', status: 'Active', stores: ['Kano office'], first_sale_at: '2026-01-01' },
  { customer_id: 'CUST-0007', name: 'Arewa Stores', status: 'Active', stores: ['Kano office'], first_sale_at: '2026-02-01' },
  { customer_id: 'CUST-0009', name: 'Lagos Only Ltd', status: 'Active', stores: ['Lagos'], first_sale_at: '2026-02-01' },
  { customer_id: 'CUST-0011', name: 'Gone Trader', status: 'inactive', stores: ['Kano office'], first_sale_at: '' },
];
const USERS = {
  4242: { user_id: '4242', name: 'Amina', warehouses: ['Kano office'] },
  d1: { user_id: 'd1', name: 'Bello', warehouses: ['Lagos'] },
  r1: { user_id: 'r1', name: 'Tunde', warehouses: ['Kano office'] },
  x9: { user_id: 'x9', name: 'Chidi', warehouses: ['Lagos'] },
};
const LINES = [{ design: '9006', shade: '3', qty: 3 }, { design: '44200', shade: '', qty: 2 }];

/** A fresh in-memory queue and stubs. */
function world({ rows = [], customersFail = false } = {}) {
  const store = rows.map((r) => JSON.parse(JSON.stringify(r)));
  const calls = { audits: [], patches: [], failRead: null, failPatch: null };
  const copy = (r) => JSON.parse(JSON.stringify(r));
  approvalQueueRepository.getAllPending = async () => store.filter((r) => r.status === 'pending').map(copy);
  approvalQueueRepository.getAllWithRowIndex = async () => store.map((r, i) => ({ ...copy(r), rowIndex: i + 2 }));
  approvalQueueRepository.getByRequestId = async (id) => {
    if (calls.failRead && calls.failRead === String(id)) throw new Error('the sheet could not be read');
    const r = store.find((x) => String(x.requestId) === String(id));
    return r ? copy(r) : null;
  };
  approvalQueueRepository.append = async (rec) => { store.push({ ...copy(rec), status: 'pending', createdAt: rec.createdAt || new Date().toISOString() }); return rec; };
  approvalQueueRepository.appendOnce = async (rec) => {
    if (store.some((x) => String(x.requestId) === String(rec.requestId))) return { created: false, existing: null };
    await approvalQueueRepository.append(rec);
    return { created: true, existing: null };
  };
  approvalQueueRepository.updateActionJSON = async (id, patch) => {
    if (calls.failPatch && calls.failPatch === String(id)) throw new Error('the write was refused');
    const r = store.find((x) => String(x.requestId) === String(id));
    if (!r) return false;
    calls.patches.push({ id: String(id), patch });
    r.actionJSON = { ...r.actionJSON, ...patch };
    return true;
  };
  auditLogRepository.append = async (event, meta, user) => { calls.audits.push({ event, meta, user }); };
  customersRepository.getAll = async () => { if (customersFail) throw new Error('Customers unreadable'); return CUSTOMERS.map(copy); };
  usersRepository.findByUserId = async (id) => USERS[String(id)] || null;
  locationService.allPlaces = async () => [];
  auth.isAdmin = (id) => ADMINS.includes(String(id));
  return { store, calls };
}

const open = (requestId, user, extra = {}, createdAt = '2026-12-11T08:00:00.000Z') => ({
  requestId, user, status: 'pending', createdAt,
  actionJSON: { action: 'transfer_stock', from: 'Lagos', to: 'Kano office', lines: LINES, dispatcher: 'd1', receiver: 'r1', stage: 'requested', ...extra },
});
const forX = { purpose: { code: 'customer' }, customer: 'Sample Buyer Ltd', customerId: 'CUST-0042', expectedOn: '2026-12-14' };
const forY = { purpose: { code: 'customer' }, customer: 'Arewa Stores', customerId: 'CUST-0007', expectedOn: '2026-12-15' };
const send = (extra = {}) => transferService.createTransferRequest({
  from: 'Lagos', to: 'Kano office', lines: LINES, requestedBy: '4242', dispatcher: 'd1', receiver: 'r1', ...extra,
});

test('a request keeps what it is for; a caller that says nothing writes nothing', async () => {
  const w = world();
  const made = await send({ ...forX, junk: 'x', stage: 'in_transit' });
  assert.equal(made.aj.customer, 'Sample Buyer Ltd');
  assert.equal(made.aj.customerId, 'CUST-0042');
  assert.equal(made.aj.expectedOn, '2026-12-14');
  assert.deepEqual(made.aj.purpose, { code: 'customer' });
  assert.equal(made.aj.stage, 'requested', 'a caller cannot set the stage');
  assert.equal('junk' in made.aj, false);
  const audit = w.calls.audits.find((a) => a.event === 'transfer.requested');
  assert.equal(audit.meta.customerId, 'CUST-0042');
  assert.equal(audit.meta.expectedOn, '2026-12-14');

  const w2 = world();
  const plain = await send();
  for (const k of ['purpose', 'customer', 'customerId', 'customerRequestId', 'customerPending', 'expectedOn']) {
    assert.equal(k in plain.aj, false, `${k} is not on a request that says nothing`);
  }
  assert.equal(w2.store.length, 1);
});

test('the same goods again are refused, and the answer says whether a second order may be asked', async () => {
  world({ rows: [open('TR-20261211-001', '4242', forX)] });
  const mine = await send({ requestedBy: 'x9', ...forY });
  assert.equal(mine.duplicate.requestId, 'TR-20261211-001');
  assert.equal(mine.secondAllowed, true);
  const same = await send({ requestedBy: 'x9', ...forX });
  assert.equal(same.duplicate.requestId, 'TR-20261211-001');
  assert.equal(same.secondAllowed, false);
  assert.equal(same.why, 'same_customer');
  const stock = await send({ requestedBy: 'x9', purpose: { code: 'stock' } });
  assert.equal(stock.secondAllowed, false);
  const none = await send({ requestedBy: 'x9' });
  assert.equal(none.secondAllowed, false);
});

test('a second order for another customer on the list is sent without an admin, marked with the oldest open order', async () => {
  const w = world({ rows: [open('TR-20261211-001', '4242', forX)] });
  const made = await send({ requestedBy: 'x9', ...forY, second: true });
  assert.ok(made.requestId);
  assert.equal(made.aj.duplicateOf, 'TR-20261211-001');
  assert.equal(made.aj.customerId, 'CUST-0007');
  assert.equal(w.store.length, 2);
  const audit = w.calls.audits.find((a) => a.event === 'transfer.requested');
  assert.equal(audit.meta.duplicateOf, 'TR-20261211-001');
  assert.equal(audit.meta.secondOrderBy, 'x9');
  assert.equal(audit.meta.sentAnyway, false);
});

test('asking for a second order grants nothing the rule refuses', async () => {
  for (const [twin, mine] of [
    [forX, forX],                                             // the same customer
    [forX, { purpose: { code: 'stock' } }],                   // mine is store stock
    [forX, {}],                                               // mine says nothing
    [forX, { purpose: { code: 'customer' } }],                // mine is not named
    [{ purpose: { code: 'stock' } }, forY],                   // the open one is store stock
    [{}, forY],                                               // the open one says nothing (raised before the build)
    [{ purpose: { code: 'customer' } }, forY],                // the open one is not named
    [{ purpose: { code: 'customer' }, customer: 'Gone Trader', customerId: 'CUST-0011' }, forY], // no longer on the list
    [forX, { purpose: { code: 'customer' }, customer: 'Gone Trader', customerId: 'CUST-0011' }],
  ]) {
    const w = world({ rows: [open('TR-20261211-001', '4242', twin)] });
    const res = await send({ requestedBy: 'x9', ...mine, second: true });
    assert.ok(res.duplicate, `refused: ${JSON.stringify([twin, mine])}`);
    assert.equal(res.secondAllowed, false);
    assert.equal(w.store.length, 1, 'nothing was written');
  }
});

test('every open order of the same goods is looked at; one that refuses, refuses', async () => {
  const rows = [
    open('TR-20261211-001', '4242', forX, '2026-12-11T08:00:00.000Z'),
    open('TR-20261211-002', '4242', { purpose: { code: 'stock' } }, '2026-12-11T09:00:00.000Z'),
  ];
  const w = world({ rows });
  const res = await send({ requestedBy: 'x9', ...forY, second: true });
  assert.equal(res.secondAllowed, false);
  assert.equal(res.duplicate.requestId, 'TR-20261211-002', 'the order that refuses is the one shown');
  assert.equal(w.store.length, 2);
});

test('a Customers sheet that cannot be read grants no second order', async () => {
  const w = world({ rows: [open('TR-20261211-001', '4242', forX)], customersFail: true });
  const res = await send({ requestedBy: 'x9', ...forY, second: true });
  assert.equal(res.secondAllowed, false);
  assert.equal(res.why, 'customers_unreadable');
  assert.equal(w.store.length, 1);
});

test("an admin's Send anyway still goes through and is marked, whatever the orders are for", async () => {
  const w = world({ rows: [open('TR-20261211-001', '4242', { purpose: { code: 'stock' } })] });
  const made = await send({ requestedBy: '777', purpose: { code: 'stock' }, force: true });
  assert.equal(made.aj.duplicateOf, 'TR-20261211-001');
  assert.equal(w.calls.audits.find((a) => a.event === 'transfer.requested').meta.sentAnyway, true);
});

test('a retry of the same card finds its own row first', async () => {
  const w = world();
  const first = await send({ ...forX, idemKey: 'k-1' });
  const again = await send({ ...forX, idemKey: 'k-1' });
  assert.equal(again.existing, true);
  assert.equal(again.requestId, first.requestId);
  assert.equal(w.store.length, 1);
});

/* ── a new customer decided around Send (decision 1) ───────────────────── */

const waiting = { purpose: { code: 'customer' }, customerPending: { name: 'New Trader Ltd', state: 'waiting' }, customerRequestId: 'REQ-NEW', expectedOn: '2026-12-14' };
const customerRequest = (outcome) => ({
  requestId: 'REQ-NEW', user: '4242', status: 'pending', createdAt: '2026-12-11T07:00:00.000Z',
  actionJSON: { action: 'add_contact', name: 'New Trader Ltd', ...(outcome ? { transferOutcome: outcome } : {}) },
});

test('Send reads the decision noted on the new customer request', async () => {
  world({ rows: [customerRequest()] });
  const still = await send(waiting);
  assert.deepEqual(still.aj.customerPending, { name: 'New Trader Ltd', state: 'waiting' });
  assert.equal('customerId' in still.aj, false);

  world({ rows: [customerRequest({ state: 'approved', customerId: 'CUST-0107', name: 'New Trader Ltd' })] });
  const approved = await send(waiting);
  assert.equal(approved.aj.customer, 'New Trader Ltd');
  assert.equal(approved.aj.customerId, 'CUST-0107');
  assert.equal('customerPending' in approved.aj, false);
  assert.equal(approved.aj.customerRequestId, 'REQ-NEW');

  world({ rows: [customerRequest({ state: 'refused' })] });
  const refused = await send(waiting);
  assert.deepEqual(refused.aj.customerPending, { name: 'New Trader Ltd', state: 'refused' });
  assert.equal('customerId' in refused.aj, false);
});

test('when the customer request cannot be read, nothing is sent', async () => {
  const w = world({ rows: [customerRequest()] });
  w.calls.failRead = 'REQ-NEW';
  await assert.rejects(() => send(waiting), /could not be read/);
  assert.equal(w.store.length, 1, 'only the customer request is on the sheet');
});

test('the decision is noted on the customer request first, then written onto every waiting transfer', async () => {
  const rows = [
    customerRequest(),
    open('TR-20261211-001', '4242', waiting),
    { ...open('TR-20261211-002', '4242', waiting), status: 'approved' },             // closed while the customer waited
    open('TR-20261211-003', '4242', { ...forX, customerRequestId: 'REQ-NEW' }),      // already named: left alone
    open('TR-20261211-004', '4242', { ...waiting, customerRequestId: 'REQ-OTHER' }), // waits on another request
  ];
  const w = world({ rows });
  const changed = await transferService.applyCustomerDecision('REQ-NEW', { state: 'approved', customerId: 'CUST-0107', name: 'New Trader Ltd' }, '777');
  assert.deepEqual(changed.map((c) => c.row.requestId), ['TR-20261211-001', 'TR-20261211-002']);
  assert.equal(w.calls.patches[0].id, 'REQ-NEW', 'the note on the customer request is the first write');
  assert.equal(w.store[0].actionJSON.transferOutcome.state, 'approved');
  for (const i of [1, 2]) {
    assert.equal(w.store[i].actionJSON.customer, 'New Trader Ltd');
    assert.equal(w.store[i].actionJSON.customerId, 'CUST-0107');
    assert.equal(w.store[i].actionJSON.customerPending, null);
  }
  assert.equal(w.store[3].actionJSON.customerId, 'CUST-0042');
  assert.deepEqual(w.store[4].actionJSON.customerPending, { name: 'New Trader Ltd', state: 'waiting' });
});

test('a refusal marks the waiting transfers; a note that cannot be written stops the decision', async () => {
  const w = world({ rows: [customerRequest(), open('TR-20261211-001', '4242', waiting)] });
  const changed = await transferService.applyCustomerDecision('REQ-NEW', { state: 'refused' }, '777');
  assert.equal(changed.length, 1);
  assert.deepEqual(w.store[1].actionJSON.customerPending, { name: 'New Trader Ltd', state: 'refused' });

  const w2 = world({ rows: [customerRequest(), open('TR-20261211-001', '4242', waiting)] });
  w2.calls.failPatch = 'REQ-NEW';
  await assert.rejects(() => transferService.applyCustomerDecision('REQ-NEW', { state: 'refused' }, '777'), /refused/);
  assert.deepEqual(w2.store[1].actionJSON.customerPending, { name: 'New Trader Ltd', state: 'waiting' }, 'no transfer was touched');
  await assert.rejects(() => transferService.applyCustomerDecision('REQ-NEW', { state: 'approved', name: 'No Id' }, '777'), /needs its id/);
  await assert.rejects(() => transferService.applyCustomerDecision('REQ-MISSING', { state: 'refused' }, '777'), /not on the sheet/);
  assert.deepEqual(await transferService.applyCustomerDecision('', { state: 'refused' }, '777'), []);
});

/* ── naming a customer later ───────────────────────────────────────────── */

const toName = { purpose: { code: 'customer' }, expectedOn: '2026-12-14' };

test('an admin names any active customer; the name is then fixed', async () => {
  const w = world({ rows: [open('TR-20261211-001', '4242', toName)] });
  const res = await transferService.nameCustomer('TR-20261211-001', '777', 'cust-0009');
  assert.equal(res.ok, true);
  assert.equal(w.store[0].actionJSON.customer, 'Lagos Only Ltd');
  assert.equal(w.store[0].actionJSON.customerId, 'CUST-0009');
  assert.equal(w.store[0].actionJSON.customerNamedBy, '777');
  assert.equal(w.calls.audits.some((a) => a.event === 'transfer.customer_named'), true);
  const again = await transferService.nameCustomer('TR-20261211-001', '888', 'CUST-0042');
  assert.equal(again.ok, false);
  assert.equal(again.named, true);
  assert.equal(w.store[0].actionJSON.customerId, 'CUST-0009');
});

test('the requester and the receiver name a customer of their own area only; the dispatcher names nobody', async () => {
  const w = world({ rows: [open('TR-20261211-001', '4242', toName)] });
  const out = await transferService.nameCustomer('TR-20261211-001', 'r1', 'CUST-0009');
  assert.equal(out.ok, false, 'Lagos Only Ltd is not a customer of the receiver\'s area');
  const disp = await transferService.nameCustomer('TR-20261211-001', 'd1', 'CUST-0042');
  assert.equal(disp.ok, false);
  const other = await transferService.nameCustomer('TR-20261211-001', 'x9', 'CUST-0042');
  assert.equal(other.ok, false);
  const gone = await transferService.nameCustomer('TR-20261211-001', 'r1', 'CUST-0011');
  assert.equal(gone.ok, false, 'an inactive customer is not on any list');
  assert.equal('customerId' in w.store[0].actionJSON, false);
  const ok = await transferService.nameCustomer('TR-20261211-001', 'r1', 'CUST-0042');
  assert.equal(ok.ok, true);
  assert.equal(w.store[0].actionJSON.customer, 'Sample Buyer Ltd');
});

test('a requester whose area does not hold the destination cannot name', async () => {
  world({ rows: [open('TR-20261211-001', 'x9', toName)] });
  const res = await transferService.nameCustomer('TR-20261211-001', 'x9', 'CUST-0042');
  assert.equal(res.ok, false);
});

test('a customer who was not approved can be named; a closed transfer too; a transfer for store stock never', async () => {
  const refused = { purpose: { code: 'customer' }, customerPending: { name: 'New Trader Ltd', state: 'refused' }, customerRequestId: 'REQ-NEW' };
  const w = world({ rows: [
    open('TR-20261211-001', '4242', refused),
    { ...open('TR-20261211-002', '4242', toName), status: 'approved' },
    open('TR-20261211-003', '4242', { purpose: { code: 'stock' } }),
    open('TR-20261211-004', '4242', {}),
    open('TR-20261211-005', '4242', { purpose: { code: 'customer' }, customerPending: { name: 'N', state: 'waiting' }, customerRequestId: 'R' }),
  ] });
  assert.equal((await transferService.nameCustomer('TR-20261211-001', '4242', 'CUST-0042')).ok, true);
  assert.equal(w.store[0].actionJSON.customerPending, null);
  assert.equal((await transferService.nameCustomer('TR-20261211-002', '777', 'CUST-0042')).ok, true);
  for (const id of ['TR-20261211-003', 'TR-20261211-004', 'TR-20261211-005']) {
    assert.equal((await transferService.nameCustomer(id, '777', 'CUST-0042')).ok, false, id);
  }
  assert.equal((await transferService.nameCustomer('TR-NOPE', '777', 'CUST-0042')).ok, false);
});

/* ── moving the date ───────────────────────────────────────────────────── */

test('the date moves while the transfer is open: an admin at any time, the requester until the day has passed', async () => {
  // Days are counted from the real Lagos day, so the test holds on any date.
  const d = (n) => dates.lagosDayPlus(n);
  const w = world({ rows: [open('TR-20261211-001', '4242', { ...forX, expectedOn: d(2) })] });
  const moved = await transferService.setExpected('TR-20261211-001', '4242', d(6));
  assert.equal(moved.ok, true);
  assert.equal(moved.was, d(2));
  assert.equal(w.store[0].actionJSON.expectedOn, d(6));
  assert.equal(w.store[0].actionJSON.expectedMovedBy, '4242');
  assert.equal(w.calls.audits.some((a) => a.event === 'transfer.date_moved'), true);
  const same = await transferService.setExpected('TR-20261211-001', '4242', d(6));
  assert.equal(same.unchanged, true);
  for (const who of ['d1', 'r1', 'x9']) assert.equal((await transferService.setExpected('TR-20261211-001', who, d(8))).ok, false, who);
  assert.equal((await transferService.setExpected('TR-20261211-001', '4242', d(-1))).ok, false, 'no past day');
  assert.equal((await transferService.setExpected('TR-20261211-001', '4242', d(61))).ok, false, 'not beyond the limit');
  assert.equal((await transferService.setExpected('TR-20261211-001', '4242', d(60))).ok, true, 'the last day of the limit');
  assert.equal((await transferService.setExpected('TR-20261211-001', '4242', d(0))).ok, true, 'today can be picked');
  assert.equal((await transferService.setExpected('TR-20261211-001', '4242', 'next week')).ok, false, 'a date in words is not read');
  assert.equal((await transferService.setExpected('TR-20261211-001', '4242', null)).ok, false, 'a transfer for a customer keeps a date');
  assert.equal(w.store[0].actionJSON.expectedOn, d(0));
});

test('after the day has passed only an admin moves the date', async () => {
  world({ rows: [open('TR-20261211-001', '4242', { ...forX, expectedOn: '2020-01-01' })] });
  assert.equal((await transferService.setExpected('TR-20261211-001', '4242', dates.lagosDayPlus(3))).ok, false);
  assert.equal((await transferService.setExpected('TR-20261211-001', '777', dates.lagosDayPlus(3))).ok, true);
});

test('store stock may gain a date and lose it; a closed or an older transfer keeps what it has', async () => {
  const w = world({ rows: [
    open('TR-20261211-001', '4242', { purpose: { code: 'stock' } }),
    { ...open('TR-20261211-002', '4242', forX), status: 'approved' },
    open('TR-20261211-003', '4242', {}),
  ] });
  const day = dates.lagosDayPlus(5);
  assert.equal((await transferService.setExpected('TR-20261211-001', '4242', day)).ok, true);
  assert.equal(w.store[0].actionJSON.expectedOn, day);
  assert.equal((await transferService.setExpected('TR-20261211-001', '4242', null)).ok, true);
  assert.equal(w.store[0].actionJSON.expectedOn, null);
  assert.equal((await transferService.setExpected('TR-20261211-002', '777', day)).ok, false);
  assert.equal((await transferService.setExpected('TR-20261211-003', '777', day)).ok, false);
});
