'use strict';
/**
 * TRF-25 — who may pick a customer for a transfer (rule 19, with the
 * Locations register filled) and who may move its needed-by date. People,
 * stores and customers are made up; days are counted from today.
 */
const test = require('node:test');
const assert = require('node:assert/strict');

const transferAudience = require('../../../src/services/transferAudience');
const customersRepository = require('../../../src/repositories/customersRepository');
const usersRepository = require('../../../src/repositories/usersRepository');
const locationService = require('../../../src/services/locationService');
const auth = require('../../../src/middlewares/auth');
const dates = require('../../../src/utils/dates');

const ADMINS = ['777'];
const USERS = {
  lag1: { user_id: 'lag1', name: 'Tobi', warehouses: ['Lagos'] },
  kan1: { user_id: 'kan1', name: 'Hauwa', warehouses: ['Kano office'] },
};
const CUSTOMERS = [
  { customer_id: 'CUST-K1', name: 'Kano Buyer Ltd', status: 'Active', stores: ['Kano office'], first_sale_at: '2026-01-01' },
  { customer_id: 'CUST-I1', name: 'Idumota Buyer Ltd', status: 'Active', stores: ['IDUMOTA'], first_sale_at: '2026-01-01' },
  { customer_id: 'CUST-L1', name: 'Lagos Buyer Ltd', status: 'Active', stores: ['Lagos'], first_sale_at: '2026-01-01' },
];

/** Two cities in the register: Lagos holds Lagos and IDUMOTA, Kano holds Kano office. */
function world() {
  auth.isAdmin = (id) => ADMINS.includes(String(id));
  usersRepository.findByUserId = async (id) => USERS[String(id)] || null;
  customersRepository.getAll = async () => CUSTOMERS.map((c) => ({ ...c, stores: [...c.stores] }));
  locationService.allPlaces = async () => [
    { name: 'Lagos', location: 'Lagos', kind: 'warehouse', status: 'active', registered: true },
    { name: 'IDUMOTA', location: 'Lagos', kind: 'store', status: 'active', registered: true },
    { name: 'Kano office', location: 'Kano', kind: 'store', status: 'active', registered: true },
  ];
}

test('with the register filled, an employee\'s area is their own stores plus the stores of the same city, never another city', async () => {
  world();
  const area = await transferAudience.areaOf('lag1');
  assert.deepEqual([...area.values()].sort(), ['IDUMOTA', 'Lagos']);
  assert.equal(transferAudience.holds(area, 'IDUMOTA'), true);
  assert.equal(transferAudience.holds(area, 'Kano office'), false);

  const kano = await transferAudience.areaOf('kan1');
  assert.deepEqual([...kano.values()], ['Kano office']);
});

test('a Lagos employee is shown the customers of another Lagos store, and none for a Kano store', async () => {
  world();
  const sameCity = await transferAudience.customersFor('lag1', 'IDUMOTA');
  assert.equal(sameCity.inArea, true);
  assert.deepEqual(sameCity.list.map((c) => c.customer_id), ['CUST-I1']);
  assert.deepEqual(sameCity.all.map((c) => c.customer_id).sort(), ['CUST-I1', 'CUST-L1']);

  const otherCity = await transferAudience.customersFor('lag1', 'Kano office');
  assert.deepEqual(otherCity, { inArea: false, list: [], all: [] });
  assert.equal(await transferAudience.inOwnArea('lag1', 'Kano office'), false);
});

const rowWith = (status, expectedOn) => ({
  requestId: 'TR-1', user: 'lag1', status,
  actionJSON: {
    action: 'transfer_stock', from: 'Lagos', to: 'Kano office', dispatcher: 'd1', receiver: 'r1',
    stage: 'requested', purpose: { code: 'customer' }, customer: 'Kano Buyer Ltd', customerId: 'CUST-K1', expectedOn,
  },
});

test('the person who raised a transfer may move its date on the due day itself, and not the day after', () => {
  world();
  const due = dates.lagosDayPlus(2);
  const row = rowWith('pending', due);
  assert.equal(transferAudience.mayMoveDate(row, 'lag1', dates.lagosDayPlus(1)), true);
  assert.equal(transferAudience.mayMoveDate(row, 'lag1', due), true, 'on the due day');
  assert.equal(transferAudience.mayMoveDate(row, 'lag1', dates.lagosDayPlus(3)), false, 'the day after');
  assert.equal(transferAudience.mayMoveDate(row, '777', dates.lagosDayPlus(3)), true, 'an admin at any time');
});

test('nobody may move the date of a closed transfer, not even an admin', () => {
  world();
  const due = dates.lagosDayPlus(2);
  for (const status of ['approved', 'rejected']) {
    const row = rowWith(status, due);
    assert.equal(transferAudience.mayMoveDate(row, '777', dates.lagosDayPlus(0)), false, `${status}: admin`);
    assert.equal(transferAudience.mayMoveDate(row, 'lag1', dates.lagosDayPlus(0)), false, `${status}: requester`);
  }
});
