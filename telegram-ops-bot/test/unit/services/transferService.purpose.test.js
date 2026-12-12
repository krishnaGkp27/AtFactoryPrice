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
/** A day counted from today (Lagos): no test here depends on the day it runs. */
const d = (n) => dates.lagosDayPlus(n);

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
  customersRepository.findById = async (id) => (await customersRepository.getAll()).find((c) => c.customer_id === id) || null;
  usersRepository.findByUserId = async (id) => USERS[String(id)] || null;
  locationService.allPlaces = async () => [];
  auth.isAdmin = (id) => ADMINS.includes(String(id));
  return { store, calls };
}

const open = (requestId, user, extra = {}, createdAt = '2026-12-11T08:00:00.000Z') => ({
  requestId, user, status: 'pending', createdAt,
  actionJSON: { action: 'transfer_stock', from: 'Lagos', to: 'Kano office', lines: LINES, dispatcher: 'd1', receiver: 'r1', stage: 'requested', ...extra },
});
const forX = { purpose: { code: 'customer' }, customer: 'Sample Buyer Ltd', customerId: 'CUST-0042', expectedOn: d(2) };
const forY = { purpose: { code: 'customer' }, customer: 'Arewa Stores', customerId: 'CUST-0007', expectedOn: d(3) };
const send = (extra = {}) => transferService.createTransferRequest({
  from: 'Lagos', to: 'Kano office', lines: LINES, requestedBy: '4242', dispatcher: 'd1', receiver: 'r1', ...extra,
});

test('a request keeps what it is for; a caller that says nothing writes nothing', async () => {
  const w = world();
  const made = await send({ ...forX, junk: 'x', stage: 'in_transit' });
  assert.equal(made.aj.customer, 'Sample Buyer Ltd');
  assert.equal(made.aj.customerId, 'CUST-0042');
  assert.equal(made.aj.expectedOn, d(2));
  assert.deepEqual(made.aj.purpose, { code: 'customer' });
  assert.equal(made.aj.stage, 'requested', 'a caller cannot set the stage');
  assert.equal('junk' in made.aj, false);
  const audit = w.calls.audits.find((a) => a.event === 'transfer.requested');
  assert.equal(audit.meta.customerId, 'CUST-0042');
  assert.equal(audit.meta.expectedOn, d(2));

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
    [forX, { purpose: { code: 'customer' }, expectedOn: d(2) }], // mine is not named
    [{ purpose: { code: 'stock' } }, forY],                   // the open one is store stock
    [{}, forY],                                               // the open one says nothing (raised before the build)
    [{ purpose: { code: 'customer' } }, forY],                // the open one is not named
    [{ purpose: { code: 'customer' }, customer: 'Gone Trader', customerId: 'CUST-0011' }, forY], // no longer on the list
    [forX, { purpose: { code: 'customer' }, customer: 'Gone Trader', customerId: 'CUST-0011', expectedOn: d(2) }],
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

const toName = { purpose: { code: 'customer' }, expectedOn: d(2) };

const waiting = { purpose: { code: 'customer' }, customerPending: { name: 'New Trader Ltd', state: 'waiting' }, customerRequestId: 'REQ-NEW', expectedOn: d(2) };
const customerRequest = (outcome, status = 'pending') => ({
  requestId: 'REQ-NEW', user: '4242', status, createdAt: '2026-12-11T07:00:00.000Z',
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

  // A refusal counts once the request is CLOSED...
  world({ rows: [customerRequest({ state: 'refused' }, 'rejected')] });
  const refused = await send(waiting);
  assert.deepEqual(refused.aj.customerPending, { name: 'New Trader Ltd', state: 'refused' });
  assert.equal('customerId' in refused.aj, false);
  // ...and not while it is still open (the admin's own write was refused, and
  // the request may yet be approved as a customer): the transfer goes out waiting.
  world({ rows: [customerRequest({ state: 'refused' })] });
  const open2 = await send(waiting);
  assert.deepEqual(open2.aj.customerPending, { name: 'New Trader Ltd', state: 'waiting' });
  // An approval noted on a request that is still open IS taken: the customer exists.
  world({ rows: [customerRequest({ state: 'approving', customerId: 'CUST-0107' })] });
  assert.deepEqual((await send(waiting)).aj.customerPending, { name: 'New Trader Ltd', state: 'waiting' }, 'an approval that has only begun is not one');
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

test('an approval reaches a transfer that an unfinished refusal of the same request marked "not approved"', async () => {
  // The refusal is written onto the transfer BEFORE the admin's own write (the
  // contact row, or the rejection itself). When that write fails the request
  // is still open, and it may then be approved as a customer after all.
  const refused = { ...waiting, customerPending: { name: 'New Trader Ltd', state: 'refused' } };
  const namedByHand = { ...forX, customerRequestId: 'REQ-NEW', customerNamedBy: '777', customerNamedAt: '2026-12-11T09:00:00.000Z' };
  const rows = [
    customerRequest({ state: 'refused' }),
    open('TR-20261211-001', '4242', refused),
    open('TR-20261211-002', '4242', namedByHand),                                      // somebody named another customer since
    open('TR-20261211-003', '4242', { ...refused, customerRequestId: 'REQ-OTHER' }),   // another request's refusal
  ];
  const w = world({ rows });
  const changed = await transferService.applyCustomerDecision('REQ-NEW', { state: 'approved', customerId: 'CUST-0107', name: 'New Trader Ltd' }, '777');
  assert.deepEqual(changed.map((c) => c.row.requestId), ['TR-20261211-001']);
  assert.deepEqual([w.store[1].actionJSON.customer, w.store[1].actionJSON.customerId, w.store[1].actionJSON.customerPending], ['New Trader Ltd', 'CUST-0107', null]);
  assert.equal(w.store[2].actionJSON.customerId, 'CUST-0042', 'a customer named by hand stays');
  assert.deepEqual(w.store[3].actionJSON.customerPending, { name: 'New Trader Ltd', state: 'refused' });

  // The other way round never happens: a refusal does not touch a transfer that is already named or refused.
  const w2 = world({ rows: [customerRequest({ state: 'approved', customerId: 'CUST-0107', name: 'New Trader Ltd' }), open('TR-20261211-001', '4242', { ...forX, customerRequestId: 'REQ-NEW' })] });
  assert.deepEqual(await transferService.applyCustomerDecision('REQ-NEW', { state: 'refused' }, '777'), []);
  assert.equal(w2.store[1].actionJSON.customerId, 'CUST-0042');
});

test('a transfer that closed without arriving takes the record and its people are told nothing', async () => {
  const rows = [
    customerRequest(),
    { ...open('TR-20261211-001', '4242', waiting), status: 'rejected' },   // declined while the customer waited
    open('TR-20261211-002', '4242', waiting),
  ];
  const w = world({ rows });
  const changed = await transferService.applyCustomerDecision('REQ-NEW', { state: 'approved', customerId: 'CUST-0107', name: 'New Trader Ltd' }, '777');
  assert.deepEqual(changed.map((c) => c.row.requestId), ['TR-20261211-002'], 'only the live transfer is handed back for the notice');
  assert.equal(w.store[1].actionJSON.customerId, 'CUST-0107', 'the closed transfer keeps a true record');

  // Healed on view: the record is put right, and the caller is told it is closed.
  const w3 = world({ rows: [customerRequest({ state: 'refused' }, 'rejected'), { ...open('TR-20261211-001', '4242', waiting), status: 'rejected' }] });
  const healed = await transferService.syncCustomerDecision('TR-20261211-001');
  assert.equal(healed.closed, true);
  assert.deepEqual(w3.store[1].actionJSON.customerPending, { name: 'New Trader Ltd', state: 'refused' });
});

test('a transfer marked "not approved" is healed on view when its request was approved after all', async () => {
  const refused = { ...waiting, customerPending: { name: 'New Trader Ltd', state: 'refused' } };
  const w = world({ rows: [customerRequest({ state: 'approved', customerId: 'CUST-0107', name: 'New Trader Ltd' }, 'approved'), open('TR-20261211-001', '4242', refused)] });
  const healed = await transferService.syncCustomerDecision('TR-20261211-001');
  assert.deepEqual([healed.row.actionJSON.customer, healed.row.actionJSON.customerId, healed.closed], ['New Trader Ltd', 'CUST-0107', false]);
  assert.equal(w.store[1].actionJSON.customerPending, null);
  assert.equal(await transferService.syncCustomerDecision('TR-20261211-001'), null, 'nothing more to heal');
  // A transfer already marked "not approved" whose people were never told
  // (the request closed and the closing step did not run): the record is
  // already right, so only the right to tell is taken, once.
  const w2 = world({ rows: [customerRequest({ state: 'refused' }, 'rejected'), open('TR-20261211-001', '4242', refused)] });
  const owed = await transferService.syncCustomerDecision('TR-20261211-001');
  assert.deepEqual([owed.told, owed.closed, owed.outcome.state], [true, false, 'refused']);
  assert.deepEqual(Object.keys(w2.calls.patches[0].patch), ['customerDecisionTold']);
  assert.equal(await transferService.syncCustomerDecision('TR-20261211-001'), null, 'told once');
});

test('the view heals a transfer only once its customer request is closed: before that the decision itself writes it and tells its people', async () => {
  // The note is on the request and the request is still open: an approval
  // being written, or one that stopped half-way and waits for the admin's
  // next tap. Opening the transfer now changes nothing (so nobody is told
  // early, and then a second time when the request closes).
  for (const note of [{ state: 'approved', customerId: 'CUST-0107', name: 'New Trader Ltd' }, { state: 'refused' }, { state: 'approving', customerId: 'CUST-0107' }]) {
    const w = world({ rows: [customerRequest(note), open('TR-20261211-001', '4242', waiting)] });
    assert.equal(await transferService.syncCustomerDecision('TR-20261211-001'), null, JSON.stringify(note));
    assert.deepEqual(w.store[1].actionJSON.customerPending, { name: 'New Trader Ltd', state: 'waiting' });
  }
  // Closed: the transfer the decision could not write takes it.
  const w = world({ rows: [customerRequest({ state: 'approved', customerId: 'CUST-0107', name: 'New Trader Ltd' }, 'approved'), open('TR-20261211-001', '4242', waiting)] });
  assert.equal((await transferService.syncCustomerDecision('TR-20261211-001')).row.actionJSON.customerId, 'CUST-0107');
  assert.equal(w.store[1].actionJSON.customer, 'New Trader Ltd');
  const w2 = world({ rows: [customerRequest({ state: 'refused' }, 'rejected'), open('TR-20261211-001', '4242', waiting)] });
  assert.deepEqual((await transferService.syncCustomerDecision('TR-20261211-001')).row.actionJSON.customerPending, { name: 'New Trader Ltd', state: 'refused' });
  assert.equal(w2.calls.patches.length, 1);
});

test('a refusal is noted first and written onto the transfers only after the request is closed', async () => {
  const w = world({ rows: [customerRequest(), open('TR-20261211-001', '4242', waiting), { ...open('TR-20261211-002', '4242', waiting), status: 'rejected' }] });
  const note = await transferService.noteCustomerRefused('REQ-NEW', '777');
  assert.equal(note.state, 'refused');
  assert.equal(w.store[0].actionJSON.transferOutcome.state, 'refused');
  assert.deepEqual(w.store[1].actionJSON.customerPending, { name: 'New Trader Ltd', state: 'waiting' }, 'no transfer says "not approved" while the request is open');
  assert.deepEqual(await transferService.settleCustomerDecision('REQ-NEW', '777'), [], 'and the closing step does nothing while the request is open');
  // The request is closed (the caller's own write), then:
  w.store[0].status = 'rejected';
  const told = await transferService.settleCustomerDecision('REQ-NEW', '777');
  assert.deepEqual(told.map((t) => t.row.requestId), ['TR-20261211-001']);
  assert.deepEqual(w.store[1].actionJSON.customerPending, { name: 'New Trader Ltd', state: 'refused' });
  assert.ok(w.store[1].actionJSON.customerDecisionTold, 'the right to tell is taken in the same write');
  assert.equal(w.calls.patches.filter((x) => x.id === 'TR-20261211-001').length, 1, 'one write');
  assert.deepEqual(w.store[2].actionJSON.customerPending, { name: 'New Trader Ltd', state: 'refused' }, 'the closed transfer takes the record, silently');
  // No decision noted: nothing to settle. A queue that cannot be read: nothing, and no throw.
  world({ rows: [customerRequest(null, 'rejected'), open('TR-20261211-001', '4242', waiting)] });
  assert.deepEqual(await transferService.settleCustomerDecision('REQ-NEW', '777'), []);
  const w3 = world({ rows: [customerRequest({ state: 'refused' }, 'rejected'), open('TR-20261211-001', '4242', waiting)] });
  w3.calls.failRead = 'REQ-NEW';
  assert.deepEqual(await transferService.settleCustomerDecision('REQ-NEW', '777'), []);
  assert.deepEqual(await transferService.settleCustomerDecision('', '777'), []);
});

test('the people on a transfer are told once: the closing step and a reader who opens the transfer never both tell', async () => {
  const named = { purpose: { code: 'customer' }, customer: 'New Trader Ltd', customerId: 'CUST-0107', customerRequestId: 'REQ-NEW', expectedOn: d(2) };
  const approvedNote = { state: 'approved', customerId: 'CUST-0107', name: 'New Trader Ltd' };

  // An approval wrote the transfers BEFORE the request was closed (nobody is
  // told then). Once it is closed, the closing step hands each back once.
  let w = world({ rows: [
    customerRequest(approvedNote, 'approved'),
    open('TR-20261211-001', '4242', named),
    open('TR-20261211-002', '4242', { ...named, customerId: 'CUST-0042', customer: 'Sample Buyer Ltd', customerNamedBy: '888' }), // named by hand: not this decision's
    { ...open('TR-20261211-003', '4242', named), status: 'rejected' },                                                             // closed without arriving
    open('TR-20261211-004', '4242', { ...named, customerRequestId: 'REQ-OTHER' }),                                                // another request's
  ] });
  const first = await transferService.settleCustomerDecision('REQ-NEW', '777');
  assert.deepEqual(first.map((c) => c.row.requestId), ['TR-20261211-001']);
  assert.ok(w.store[1].actionJSON.customerDecisionTold);
  assert.equal(w.store[2].actionJSON.customerDecisionTold, undefined, 'a customer named by hand owes nothing');
  assert.ok(w.store[3].actionJSON.customerDecisionTold, 'a closed transfer is marked so it is not looked at again');
  assert.equal(w.store[4].actionJSON.customerDecisionTold, undefined);
  assert.deepEqual(await transferService.settleCustomerDecision('REQ-NEW', '777'), [], 'run again: nobody is told twice');
  assert.equal(await transferService.syncCustomerDecision('TR-20261211-001'), null, 'and a reader who opens it tells nobody');

  // The other order: a reader opens the transfer after the request closed and
  // before the closing step ran (or it never ran). The reader's step tells;
  // the closing step then finds the mark.
  world({ rows: [customerRequest({ state: 'refused' }, 'rejected'), open('TR-20261211-001', '4242', waiting)] });
  const byReader = await transferService.syncCustomerDecision('TR-20261211-001');
  assert.deepEqual([byReader.told, byReader.row.actionJSON.customerPending.state], [true, 'refused']);
  assert.deepEqual(await transferService.settleCustomerDecision('REQ-NEW', '777'), [], 'the closing step tells nobody again');

  // An approval whose closing step never ran (the status write landed and
  // answered with an error): the transfer is named, nobody was told, and the
  // next reader tells.
  w = world({ rows: [customerRequest(approvedNote, 'approved'), open('TR-20261211-001', '4242', named)] });
  const late = await transferService.syncCustomerDecision('TR-20261211-001');
  assert.deepEqual([late.told, late.outcome.state, late.row.actionJSON.customerId], [true, 'approved', 'CUST-0107']);
  assert.deepEqual(Object.keys(w.calls.patches[0].patch), ['customerDecisionTold'], 'the record was right already: only the mark is written');
  assert.equal(await transferService.syncCustomerDecision('TR-20261211-001'), null);

  // While the request is still open nobody is told, whoever opens the transfer.
  world({ rows: [customerRequest(approvedNote), open('TR-20261211-001', '4242', named)] });
  assert.equal(await transferService.syncCustomerDecision('TR-20261211-001'), null);
  assert.deepEqual(await transferService.settleCustomerDecision('REQ-NEW', '777'), []);

  // A caller that can tell nobody (no bot) puts the record right and leaves
  // the right to tell to the next reader.
  w = world({ rows: [customerRequest({ state: 'refused' }, 'rejected'), open('TR-20261211-001', '4242', waiting)] });
  assert.deepEqual(await transferService.settleCustomerDecision('REQ-NEW', '777', { tell: false }), []);
  assert.deepEqual(w.store[1].actionJSON.customerPending, { name: 'New Trader Ltd', state: 'refused' });
  assert.equal(w.store[1].actionJSON.customerDecisionTold, undefined);
  assert.equal((await transferService.syncCustomerDecision('TR-20261211-001')).told, true);

  // A mark that cannot be written tells nobody (and nothing is thrown at the caller).
  w = world({ rows: [customerRequest(approvedNote, 'approved'), open('TR-20261211-001', '4242', named)] });
  w.calls.failPatch = 'TR-20261211-001';
  assert.deepEqual(await transferService.settleCustomerDecision('REQ-NEW', '777'), []);
  assert.equal(await transferService.syncCustomerDecision('TR-20261211-001'), null);
});

test('a retried Send finds its own transfer even after it was closed; a first Send reads the whole queue no more than before', async () => {
  const w = world();
  const realAll = approvalQueueRepository.getAllWithRowIndex;
  let reads = 0;
  approvalQueueRepository.getAllWithRowIndex = async (...a) => { reads += 1; return realAll(...a); };
  const first = await send({ ...forX, idemKey: 'card-1' });
  const firstReads = reads;
  assert.ok(first.requestId);
  // The same card again while the transfer is open: the open row is found, nothing is raised.
  assert.deepEqual([(await send({ ...forX, idemKey: 'card-1', retry: true })).existing, w.store.length], [true, 1]);
  // Declined in between: without the retry mark the closed row is not looked for (a new card would be a new transfer)...
  w.store[0].status = 'rejected';
  reads = 0;
  const again = await send({ ...forX, idemKey: 'card-1', retry: true });
  assert.deepEqual([again.existing, again.closedStatus, again.requestId], [true, 'rejected', first.requestId]);
  assert.equal(w.store.length, 1, 'nothing is raised a second time');
  assert.equal(reads, 1, 'one look through the whole queue, and it stops there');
  // Another card (another identity) for the same goods is a new transfer. A
  // retry reads the whole queue exactly once more than a first Send does...
  reads = 0;
  const other = await send({ ...forX, idemKey: 'card-2', retry: true });
  assert.equal(other.existing, undefined);
  assert.equal(w.store.length, 2);
  assert.equal(reads, firstReads + 1);
  // ...and a first Send not at all more than before.
  w.store[1].status = 'rejected';
  reads = 0;
  await send({ ...forX, idemKey: 'card-3' });
  assert.equal(reads, firstReads);
  assert.equal(w.store.length, 3);
  // findByIdemKey: the open one first, else the closed one, else nothing.
  assert.equal((await transferService.findByIdemKey('card-1')).status, 'rejected');
  assert.equal((await transferService.findByIdemKey('card-3')).status, 'pending');
  assert.equal(await transferService.findByIdemKey('card-9'), null);
  assert.equal(await transferService.findByIdemKey(''), null);
});

test('a settle whose write lands and then answers with an error still hands the transfer back; the hourly list holds received transfers too', async () => {
  const approvedNote = { state: 'approved', customerId: 'CUST-0107', name: 'New Trader Ltd' };
  let w = world({ rows: [customerRequest({ state: 'refused' }, 'rejected'), open('TR-20261211-001', '4242', waiting)] });
  const realUpdate = approvalQueueRepository.updateActionJSON;
  let lie = 1;
  approvalQueueRepository.updateActionJSON = async (id, patch) => {
    const r = await realUpdate(id, patch);
    if (lie && String(id).startsWith('TR-')) { lie -= 1; throw new Error('timeout after write'); }
    return r;
  };
  const told = await transferService.settleCustomerDecision('REQ-NEW', '777');
  assert.deepEqual(told.map((t) => t.row.requestId), ['TR-20261211-001'], 'the mark this call wrote is on the row: it tells');
  assert.equal(w.store[1].actionJSON.customerPending.state, 'refused');
  assert.deepEqual(await transferService.settleCustomerDecision('REQ-NEW', '777'), [], 'and nobody after it');

  // A write that did not land: nothing to tell, and the transfer still owes the line.
  w = world({ rows: [customerRequest({ state: 'refused' }, 'rejected'), open('TR-20261211-001', '4242', waiting)] });
  w.calls.failPatch = 'TR-20261211-001';
  assert.deepEqual(await transferService.settleCustomerDecision('REQ-NEW', '777'), []);
  assert.equal(transferService.owesDecisionNotice(w.store[1].actionJSON), true);

  // The hourly list: open and received transfers that owe the line; never one that closed without arriving.
  const named = { purpose: { code: 'customer' }, customer: 'New Trader Ltd', customerId: 'CUST-0107', customerRequestId: 'REQ-NEW', expectedOn: d(2) };
  world({ rows: [
    customerRequest(approvedNote, 'approved'),
    open('TR-20261211-001', '4242', waiting),
    { ...open('TR-20261211-002', '4242', named), status: 'approved' },                 // received, nobody told yet
    { ...open('TR-20261211-003', '4242', waiting), status: 'rejected' },               // closed without arriving
    open('TR-20261211-004', '4242', { ...named, customerDecisionTold: '2026-12-12T08:00:00.000Z' }),
    open('TR-20261211-005', '4242', forX),                                             // no new customer at all
  ] });
  assert.deepEqual((await transferService.transfersOwingDecisionNotice()).map((r) => r.requestId), ['TR-20261211-001', 'TR-20261211-002']);
});

test('which transfers still owe their people the line about a new customer', () => {
  const owes = transferService.owesDecisionNotice;
  const base = { customerRequestId: 'REQ-NEW', purpose: { code: 'customer' } };
  assert.equal(owes({ ...base, customerPending: { name: 'N', state: 'waiting' } }), true);
  assert.equal(owes({ ...base, customerPending: { name: 'N', state: 'refused' } }), true);
  assert.equal(owes({ ...base, customer: 'N', customerId: 'CUST-0107' }), true, 'named by the decision, nobody told yet');
  assert.equal(owes({ ...base, customer: 'N', customerId: 'CUST-0107', customerDecisionTold: '2026-12-12T08:00:00.000Z' }), false);
  assert.equal(owes({ ...base, customer: 'N', customerId: 'CUST-0042', customerNamedBy: '888' }), false, 'named by hand');
  assert.equal(owes({ purpose: { code: 'customer' }, customer: 'N', customerId: 'CUST-0042' }), false, 'no new customer was ever asked for');
  assert.equal(owes({ purpose: { code: 'stock' } }), false);
  assert.equal(owes(null), false);
});

test('a decision already known at Send owes no later line: the sender read it on the receipt', async () => {
  // Rejected before Send: the transfer goes out "not approved", marked as told.
  let w = world({ rows: [customerRequest({ state: 'refused' }, 'rejected')] });
  let made = await send(waiting);
  assert.deepEqual(made.aj.customerPending, { name: 'New Trader Ltd', state: 'refused' });
  assert.ok(made.aj.customerDecisionTold);
  assert.equal(transferService.owesDecisionNotice(w.store[1].actionJSON), false);
  assert.deepEqual(await transferService.settleCustomerDecision('REQ-NEW', '777'), [], 'the closing step tells nobody about it');
  // Approved before Send: named, marked as told.
  world({ rows: [customerRequest({ state: 'approved', customerId: 'CUST-0107', name: 'New Trader Ltd' }, 'approved')] });
  made = await send(waiting);
  assert.deepEqual([made.aj.customerId, !!made.aj.customerDecisionTold], ['CUST-0107', true]);
  // Still waiting at Send: no mark, the line is owed.
  world({ rows: [customerRequest()] });
  made = await send(waiting);
  assert.equal('customerDecisionTold' in made.aj, false);
  assert.equal(transferService.owesDecisionNotice(made.aj), true);
});

test('the first note carries the id the customer will have; the customer an earlier approval created is found by that id only', async () => {
  const w = world({ rows: [customerRequest()] });
  await assert.rejects(() => transferService.noteCustomerDeciding('REQ-NEW', '777', ''), /needs the id/);
  await transferService.noteCustomerDeciding('REQ-NEW', '777', 'CUST-0107');
  const aj = w.store[0].actionJSON;
  assert.deepEqual([aj.transferOutcome.state, aj.transferOutcome.customerId, aj.transferOutcome.by], ['approving', 'CUST-0107', '777']);
  assert.deepEqual(transferService.customerDecisionNote(aj), { state: 'approving', customerId: 'CUST-0107' });
  assert.equal(transferService.customerDecisionNote({ transferOutcome: { state: 'refused' } }), null);
  assert.equal(transferService.customerDecisionNote({ transferOutcome: { state: 'approving' } }), null, 'a note with no id says nothing');
  assert.equal(transferService.customerDecisionNote({}), null);

  // Nothing was created yet: no customer carries the id (a customer of the same NAME is not looked for).
  assert.equal(await transferService.customerCreatedBy(aj), null);
  assert.deepEqual(await transferService.customerRequestRejectable({ ...aj, forTransfer: true }), { ok: true });
  // The approval got as far as the customer: found by the id, and the request can no longer be rejected.
  const made = { ...aj, forTransfer: true, name: 'Sample Buyer Ltd', transferOutcome: { state: 'approving', customerId: 'CUST-0042' } };
  assert.equal((await transferService.customerCreatedBy(made)).name, 'Sample Buyer Ltd');
  const no = await transferService.customerRequestRejectable(made);
  assert.equal(no.ok, false);
  assert.match(no.message, /is already customer CUST-0042: an earlier ✅ Approve of this request created them and could not finish/);
  // A request that was not raised from a transfer is never held back.
  assert.deepEqual(await transferService.customerRequestRejectable({ ...made, forTransfer: false }), { ok: true });
  // A customer list that cannot be read decides nothing.
  world({ rows: [customerRequest()], customersFail: true });
  await assert.rejects(() => transferService.customerCreatedBy(made), /Customers unreadable/);
  const unread = await transferService.customerRequestRejectable(made);
  assert.equal(unread.ok, false);
  assert.match(unread.message, /^Nothing was changed: the customer list could not be read right now \(Customers unreadable\)\. Try again in a minute\.$/);
});

test('the needed-by day is checked at Send: a day that has passed, a day too far ahead, or none for a customer writes nothing', async () => {
  const w = world();
  for (const [facts, why] of [
    [{ ...forX, expectedOn: d(-1) }, 'passed'],
    [{ ...forX, expectedOn: d(61) }, 'too_far'],
    [{ purpose: { code: 'customer' }, customer: 'Sample Buyer Ltd', customerId: 'CUST-0042' }, 'missing'],
    [{ purpose: { code: 'customer' } }, 'missing'],
    [{ purpose: { code: 'stock' }, expectedOn: d(-3) }, 'passed'],
  ]) {
    assert.deepEqual(await send(facts), { expectedInvalid: why }, JSON.stringify(facts));
  }
  assert.equal(w.store.length, 0, 'nothing was written');
  // Today and the last allowed day are stored; store stock needs no day; a request that says nothing is untouched.
  assert.equal((await send({ ...forX, expectedOn: d(0) })).aj.expectedOn, d(0));
  world();
  assert.equal((await send({ ...forX, expectedOn: d(60) })).aj.expectedOn, d(60));
  world();
  assert.equal('expectedOn' in (await send({ purpose: { code: 'stock' } })).aj, false);
  world();
  assert.ok((await send()).requestId);
});

test('a retry of the same card is found before its day is checked again', async () => {
  const stale = { ...forX, expectedOn: d(-1) };
  world({ rows: [open('TR-20261211-001', '4242', { ...stale, idemKey: 'k1' })] });
  const again = await send({ ...stale, idemKey: 'k1' });
  assert.equal(again.existing, true, 'the row sent before midnight is this card\'s own');
});

test('a log line that cannot be written does not undo a name or a date that is saved', async () => {
  const w = world({ rows: [open('TR-20261211-001', '4242', toName), open('TR-20261211-002', '4242', { ...forX, expectedOn: d(2) })] });
  auditLogRepository.append = async () => { throw new Error('AuditLog write refused (429)'); };
  const named = await transferService.nameCustomer('TR-20261211-001', '777', 'CUST-0042');
  assert.equal(named.ok, true, 'the name is saved, and the answer says so');
  assert.equal(w.store[0].actionJSON.customer, 'Sample Buyer Ltd');
  const moved = await transferService.setExpected('TR-20261211-002', '777', d(5));
  assert.equal(moved.ok, true);
  assert.equal(w.store[1].actionJSON.expectedOn, d(5));
});

/* ── naming a customer later ───────────────────────────────────────────── */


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
