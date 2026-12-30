/**
 * CRM service: customer management, balance tracking, payment recording.
 */

const customersRepo = require('../repositories/customersRepository');
const accountingService = require('../services/accountingService');
const idGen = require('../utils/idGenerator');
const logger = require('../utils/logger');

// CUS-2 — findOrCreateCustomer is GONE. It was a zero-gate silent-creation
// door (no approval, no CUSTOMER_CREATION_ENABLED check, auto-Active) with
// no remaining callers; keeping it exported was one require away from
// reintroducing the typo problem CUS-1 exists to end.

// CRM-R1 — `stores`: the provisional store(s) a prospect is tagged with at
// creation (the adding employee's own store); confirmed by the first sale.
// TRF-25 — `customer_id`: an id the caller minted BEFORE the write and noted
// on its own request, so a run that stops half-way can find the customer it
// created by that id (never by name). The id must be free: a customer that
// already carries it is never doubled.
async function addCustomer({ name, phone, address, category, credit_limit, payment_terms, notes, stores, customer_id }) {
  // CUS-2 — the creation door enforces the entity invariant: no new ACTIVE
  // customer may collide with an existing canonical name OR alias.
  const customerEntity = require('./customerEntity');
  const free = await customerEntity.assertNameFree(name);
  if (!free.ok) return { status: 'exists', customer: free.existing };
  const givenId = String(customer_id || '').trim();
  if (givenId) {
    const taken = await customersRepo.findById(givenId);
    if (taken) return { status: 'exists', customer: taken };
  }
  const cust = {
    stores: Array.isArray(stores) ? stores.filter(Boolean) : [],
    customer_id: givenId || idGen.customer(),
    name, phone: phone || '', address: address || '',
    category: category || 'Retail', credit_limit: credit_limit || 0,
    outstanding_balance: 0, payment_terms: payment_terms || 'COD',
    notes: notes || '', status: 'Active',
  };
  await customersRepo.append(cust);
  return { status: 'created', customer: cust };
}

async function getCustomer(nameOrId) {
  // CUS-1 — resolve through the entity: id first, then canonical name, then
  // ALIAS, so a payment or ledger read for an old spelling still lands on
  // the real customer after a merge.
  const customerEntity = require('./customerEntity');
  return customerEntity.resolve({ id: nameOrId, name: nameOrId });
}

async function searchCustomers(query) {
  return customersRepo.searchByName(query);
}

async function listCustomers() {
  return customersRepo.getAll();
}

async function recordPayment({ customer, amount, method, userId, txnId: givenTxnId }) {
  const cust = await getCustomer(customer);
  if (!cust) return { status: 'not_found', message: `Customer "${customer}" not found.` };
  // QTA-2 — an approved sale keys its payment pair to the request
  // (`<requestId>-PAY`) so a restart can see it was already recorded.
  const txnId = givenTxnId || `PAY-${Date.now()}`;
  await accountingService.recordPaymentReceived({ customer: cust.name, customerId: cust.customer_id, amount, method, userId, txnId });
  const newBalance = Math.max(0, cust.outstanding_balance - amount);
  // FIX-PAYTWICE — the entry is on the ledger, and statements are worked out from that. A balance cell
  // that could not be written after it does not make the payment read as failed: it was posted again by hand.
  let cellWritten = true;
  try { await customersRepo.updateOutstanding(cust.customer_id, newBalance); } catch (e) {
    cellWritten = false;
    logger.warn(`payment ${txnId}: on the ledger, but the balance cell of ${cust.customer_id} was not written: ${e.message}`);
  }
  return { status: 'completed', customer: cust.name, paid: amount, previousBalance: cust.outstanding_balance, newBalance, cellWritten };
}

async function addToOutstanding(customerName, amount) {
  const cust = await customersRepo.findByName(customerName);
  if (!cust) return;
  const newBalance = cust.outstanding_balance + amount;
  await customersRepo.updateOutstanding(cust.customer_id, newBalance);
}

module.exports = { addCustomer, getCustomer, searchCustomers, listCustomers, recordPayment, addToOutstanding };
