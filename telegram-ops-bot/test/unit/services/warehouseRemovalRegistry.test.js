'use strict';

/**
 * WH-R1 — the two request types in the approval registry, the gate's twin
 * refusal across requesters, openFor, the approval card dispatch and the
 * inbox category. Fake sheets, no credentials, no network; made-up names.
 */

const path = require('path');
const test = require('node:test');
const assert = require('node:assert/strict');

const { installFakeSheets, SRC } = require('../../helpers/controllerHarness');
const { createFakeSheets } = require('../../helpers/fakeSheets');

const fake = createFakeSheets({ Settings: [['key', 'value', 'updated_at']], ApprovalQueue: [['h']] });
const restoreSheets = installFakeSheets(fake);
test.after(() => restoreSheets());

const registry = require(path.join(SRC, 'services/approvalRegistry'));
const approvalGate = require(path.join(SRC, 'services/approvalGate'));
const approvalCards = require(path.join(SRC, 'services/approvalCards'));
const removal = require(path.join(SRC, 'services/warehouseRemoval'));
const auditLogRepository = require(path.join(SRC, 'repositories/auditLogRepository'));
const realAppend = auditLogRepository.append;
auditLogRepository.append = async () => {};
test.after(() => { auditLogRepository.append = realAppend; });

test('twin key: the name\'s key, whatever the request carries as its own key', () => {
  for (const action of ['remove_warehouse', 'restore_warehouse']) {
    assert.equal(registry.twinKeyOf({ action, name: ' CHINOS ', key: 'lagos' }), 'wh:chinos');
    assert.equal(registry.twinKeyOf({ action, name: '' }), null);
  }
});

test('labels and the one-line description', () => {
  assert.equal(registry.describe({ action: 'remove_warehouse', name: 'Chinos', reason: 'Added by mistake' }), '➖ Remove warehouse · Chinos · Added by mistake');
  assert.equal(registry.describe({ action: 'restore_warehouse', name: 'Chinos' }), '↩️ Restore warehouse · Chinos');
  const t = registry.entryFor('remove_warehouse').twin;
  assert.equal(t.policy, 'refuse');
  assert.equal(t.anyRequester, true);
});

test('the gate refuses a second remove of the same name by ANOTHER admin', async () => {
  const first = await approvalGate.raise({ userId: '777', action: 'remove_warehouse', payload: { name: 'Chinos', key: 'chinos', reason: 'Closed' }, requestId: 'R-WHT00001', fresh: true });
  assert.equal(first.ok, true);
  assert.equal(first.created, true);
  const second = await approvalGate.raise({ userId: '888', action: 'remove_warehouse', payload: { name: 'CHINOS', key: 'chinos', reason: 'Duplicate name' }, requestId: 'R-WHT00002', fresh: true });
  assert.equal(second.ok, false);
  assert.equal(second.refused, 'twin');
  assert.equal(second.twin.requestId, 'R-WHT00001');
  assert.equal(fake._store.get('ApprovalQueue').length, 2);
});

test('the gate refuses a second restore of the same name by ANOTHER admin', async () => {
  const first = await approvalGate.raise({ userId: '777', action: 'restore_warehouse', payload: { name: 'Store One', key: 'store one' }, requestId: 'R-WHT00003', fresh: true });
  assert.equal(first.ok, true);
  assert.equal(first.created, true);
  const second = await approvalGate.raise({ userId: '888', action: 'restore_warehouse', payload: { name: 'STORE ONE', key: 'store one' }, requestId: 'R-WHT00004', fresh: true });
  assert.equal(second.ok, false);
  assert.equal(second.refused, 'twin');
  assert.equal(second.twin.requestId, 'R-WHT00003');
});

test('openFor: the waiting remove or restore of this key, across both actions', () => {
  const pending = [
    { requestId: 'R-1', user: '777', actionJSON: { action: 'receive_goods', warehouse: 'Chinos' } },
    { requestId: 'R-2', user: '888', actionJSON: { action: 'restore_warehouse', name: 'CHINOS' } },
  ];
  assert.deepEqual(removal.openFor('chinos', pending), { requestId: 'R-2', action: 'restore_warehouse', user: '888', createdAt: undefined });
  assert.equal(removal.openFor('chinos', pending, { exclude: 'R-2' }), null);
  assert.equal(removal.openFor('lagos', pending), null);
});

test('the approval card of both actions is the WH-R1 card', async () => {
  const aj = { action: 'remove_warehouse', name: 'Chinos', key: 'chinos', reason: 'Added by mistake' };
  const card = await approvalCards.buildCardFromActionJSON(aj);
  assert.equal(card, require(path.join(SRC, 'services/warehouseRemovalCards')).adminCard(aj, { decided: false }));
  assert.match(card, /Chinos/);
  const back = await approvalCards.buildCardFromActionJSON({ action: 'restore_warehouse', name: 'Chinos', key: 'chinos' });
  assert.match(back, /Chinos/);
});

test('the 🛂 inbox files both actions under the warehouse category', () => {
  const src = require('fs').readFileSync(path.join(SRC, 'flows/approvalsInboxFlow.js'), 'utf8');
  const line = src.split('\n').find((l) => l.includes("'add_warehouse'") && l.includes('remove_warehouse'));
  assert.ok(line, 'warehouse category line');
  assert.ok(line.includes("'restore_warehouse'"));
});
