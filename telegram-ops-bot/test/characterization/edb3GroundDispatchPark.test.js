'use strict';

/**
 * EDB-3 (ground) — what a bale switch's freeze stands on, on fake sheets:
 *
 *   A. an admin's DIRECT transfer dispatch names its bales on its own row
 *      (pendingDispatch, `direct: true`, stage unchanged) BEFORE it changes
 *      stock, and takes the park off again when the flip does not happen;
 *   B. a flip by id checks the number each row carried when it was picked
 *      (`transitionBales` opts.expect): a row whose number was exchanged in
 *      between is not put on the road, and the dispatch reports it taken;
 *   a direct park changes no card, and a waiting edit's hold sees it.
 *
 * The real inventoryRepository / approvalQueueRepository / transferService
 * run over the in-memory sheets; nothing reaches the network.
 */

process.env.ADMIN_IDS = '777,888';

const path = require('path');
const test = require('node:test');
const assert = require('node:assert/strict');

const { createFakeSheets } = require('../helpers/fakeSheets');
const { installFakeSheets, SRC } = require('../helpers/controllerHarness');

const transferService = require(path.join(SRC, 'services/transferService'));
const transferPurpose = require(path.join(SRC, 'services/transferPurpose'));
const inventoryRepository = require(path.join(SRC, 'repositories/inventoryRepository'));
const approvalQueueRepository = require(path.join(SRC, 'repositories/approvalQueueRepository'));
const auditLogRepository = require(path.join(SRC, 'repositories/auditLogRepository'));
const baleEditService = require(path.join(SRC, 'services/baleEditService'));
const transferFlow = require(path.join(SRC, 'flows/transferFlow'));

auditLogRepository.append = async () => {};

const HEADER = ['PackageNo', 'Indent', 'CSNo', 'Design', 'Shade', 'ThanNo', 'Yards', 'Status', 'Warehouse',
  'PricePerYard', 'DateReceived', 'SoldTo', 'SoldDate', 'NetMtrs', 'NetWeight', 'UpdatedAt',
  'ProductType', 'bale_uid', 'addedAt', 'grn_id', 'bin_location', 'arrival_batch', 'design_category'];
const QUEUE_HEADER = ['requestId', 'user', 'actionJSON', 'riskReason', 'status', 'createdAt', 'resolvedAt'];

/** One Inventory row = one than of bale `pkg`. */
const than = (pkg, n, { status = 'available', wh = 'Lagos', design = '9006', shade = '3' } = {}) =>
  [pkg, '', '', design, shade, String(n), '30', status, wh, '1500', '2026-12-01', '', '', '', '', '',
    'fabric', `U-${pkg}-${n}`, '2026-12-01', '', '', 'Dec26', ''];

const TR = (stage = 'requested', extra = {}) => ({
  action: 'transfer_stock', from: 'Lagos', to: 'Kano office',
  lines: [{ design: '9006', shade: '3', qty: 2 }],
  dispatcher: '777', receiver: '888', stage, ...extra,
});

let restore = null;
function sheetsWith(aj, status = 'pending') {
  if (restore) restore();
  const fake = createFakeSheets({
    Inventory: [HEADER, than('701', 1), than('701', 2), than('702', 1), than('702', 2), than('703', 1)],
    ApprovalQueue: [QUEUE_HEADER,
      ['TR-1', '4242', JSON.stringify(aj), 'transfer', status, '2026-12-14T10:00:00.000Z', '']],
  });
  restore = installFakeSheets(fake);
  inventoryRepository.invalidateCache();
  return fake;
}
const inv = (fake) => fake._store.get('Inventory').slice(1);
const ajOf = async () => (await approvalQueueRepository.getByRequestId('TR-1')).actionJSON;

/** Wrap `inventoryRepository.transitionBales` for one test; returns the restore. */
function wrapTransition(fn) {
  const orig = inventoryRepository.transitionBales;
  inventoryRepository.transitionBales = (...args) => fn(orig, ...args);
  return () => { inventoryRepository.transitionBales = orig; };
}

test('1. direct dispatch: the row names the picked bales before the flip; afterwards the park is gone', async () => {
  const fake = sheetsWith(TR());
  let seen = null;
  const undo = wrapTransition(async (orig, ...args) => {
    seen = await ajOf();
    assert.equal(inv(fake).filter((r) => r[7] === 'in_transit').length, 0, 'nothing on the road yet');
    return orig(...args);
  });
  try {
    const res = await transferService.dispatch('TR-1', '777', [['701', '703']], { leftOn: '2026-12-15' });
    assert.equal(res.ok, true, res.message);
    assert.ok(seen, 'the flip ran');
    assert.equal(seen.stage, 'requested', 'the park does not change the stage');
    assert.equal(seen.pendingDispatch.direct, true);
    assert.deepEqual(seen.pendingDispatch.bales, ['701', '703']);
    assert.deepEqual(seen.pendingDispatch.baleUids, ['U-701-1', 'U-701-2', 'U-703-1']);
    assert.equal(seen.pendingDispatch.submittedBy, '777');
    assert.equal(seen.pendingDispatch.leftOn, '2026-12-15');
    const after = await ajOf();
    assert.equal(after.pendingDispatch, null, 'consumed by the flip');
    assert.equal(after.stage, 'in_transit');
    assert.deepEqual(after.bales, ['701', '703']);
    assert.deepEqual(after.baleUids, ['U-701-1', 'U-701-2', 'U-703-1']);
    assert.deepEqual(after.dispatched, [{ design: '9006', shade: '3', requested: 2, sent: 2, bales: ['701', '703'] }]);
    assert.equal(after.dispatchedOn, '2026-12-15');
    // The final actionJSON is today's: the same keys an ordinary dispatch writes.
    const { dispatchedAt, ...rest } = after;
    assert.ok(dispatchedAt);
    assert.deepEqual(Object.keys(rest).sort(), Object.keys({
      ...TR(), stage: 1, bales: 1, baleUids: 1, dispatched: 1, short: 1, dispatchedOn: 1, pendingDispatch: 1,
    }).sort());
    assert.equal(inv(fake).filter((r) => r[7] === 'in_transit').length, 3);
  } finally { undo(); }
});

test('2a. a direct dispatch whose flip throws: the park is taken off, the stage stays requested', async () => {
  const fake = sheetsWith(TR());
  const undo = wrapTransition(async () => { throw new Error('Sheets said no'); });
  try {
    await assert.rejects(() => transferService.dispatch('TR-1', '777', [['701']]), /Sheets said no/);
    const aj = await ajOf();
    assert.equal(aj.pendingDispatch, null);
    assert.equal(aj.stage, 'requested');
    assert.ok(inv(fake).every((r) => r[7] === 'available'));
  } finally { undo(); }
});

test('2c. a flip that LANDED and then answered with an error: the row keeps naming the bales that are on the road', async () => {
  const fake = sheetsWith(TR());
  const undo = wrapTransition(async (orig, ...args) => { await orig(...args); throw new Error('socket hang up'); });
  try {
    await assert.rejects(() => transferService.dispatch('TR-1', '777', [['701']]), /socket hang up/);
    const aj = await ajOf();
    assert.equal(inv(fake).filter((r) => r[7] === 'in_transit').length, 2, 'the flip did land');
    assert.deepEqual(aj.pendingDispatch && aj.pendingDispatch.bales, ['701'], 'the park stays: it is the only record of them on the row');
    assert.deepEqual(baleEditService.requestNamesBale(aj, '701'), { warehouses: ['Lagos', 'Kano office'] }, 'named at its source and at its destination (the rows on the road already carry the destination)');
  } finally { undo(); }
});

test('2d. a flip that threw, and stock that cannot be read back: the park stays (the hold errs on the side of holding)', async () => {
  sheetsWith(TR());
  const origAll = inventoryRepository.getAll;
  const undo = wrapTransition(async () => {
    inventoryRepository.getAll = async () => { throw new Error('quota'); };
    throw new Error('Sheets said no');
  });
  try {
    await assert.rejects(() => transferService.dispatch('TR-1', '777', [['701']]), /Sheets said no/);
  } finally { undo(); inventoryRepository.getAll = origAll; }
  const aj = await ajOf();
  assert.deepEqual(aj.pendingDispatch && aj.pendingDispatch.bales, ['701']);
});

test('2b. every picked bale taken meanwhile: "Stock changed", the park is taken off, the stage stays requested', async () => {
  const fake = sheetsWith(TR());
  const undo = wrapTransition(async (orig, ...args) => {
    for (const r of inv(fake)) if (r[0] === '701') r[7] = 'sold';
    inventoryRepository.invalidateCache();
    return orig(...args);
  });
  try {
    const res = await transferService.dispatch('TR-1', '777', [['701']]);
    assert.equal(res.ok, false);
    assert.match(res.message, /Stock changed while dispatching/);
    const aj = await ajOf();
    assert.equal(aj.pendingDispatch, null);
    assert.equal(aj.stage, 'requested');
  } finally { undo(); }
});

test('3. the park write fails: nothing flipped, a plain message', async () => {
  const fake = sheetsWith(TR());
  const origUpd = approvalQueueRepository.updateActionJSON;
  let flips = 0;
  const undo = wrapTransition(async (orig, ...args) => { flips += 1; return orig(...args); });
  approvalQueueRepository.updateActionJSON = async () => { throw new Error('quota'); };
  try {
    const res = await transferService.dispatch('TR-1', '777', [['701']]);
    assert.equal(res.ok, false);
    assert.equal(res.message, 'Nothing was moved: the transfer could not be updated. Try again in a minute.');
    assert.equal(flips, 0, 'no flip');
    assert.ok(inv(fake).every((r) => r[7] === 'available'));
  } finally { undo(); approvalQueueRepository.updateActionJSON = origUpd; }
  const aj = await ajOf();
  assert.equal(aj.stage, 'requested');
  assert.equal(aj.pendingDispatch, undefined);
});

/** Exchange column A between bale `a`'s rows and bale `b`'s rows, on the sheet itself. */
function exchangeNumbers(fake, a, b) {
  for (const r of inv(fake)) {
    if (r[0] === a) r[0] = `__${b}`;
    else if (r[0] === b) r[0] = a;
  }
  for (const r of inv(fake)) if (r[0] === `__${b}`) r[0] = b;
  inventoryRepository.invalidateCache();
}

test('4. the numbers exchanged between pick and flip: no row goes on the road under a number not picked', async () => {
  // One bale picked: it is reported taken, nothing moves.
  let fake = sheetsWith(TR());
  let undo = wrapTransition(async (orig, ...args) => { exchangeNumbers(fake, '701', '702'); return orig(...args); });
  try {
    const res = await transferService.dispatch('TR-1', '777', [['701']]);
    assert.equal(res.ok, false);
    assert.match(res.message, /Stock changed while dispatching/);
    assert.equal(inv(fake).filter((r) => r[7] === 'in_transit').length, 0, 'nothing on the road');
    assert.equal((await ajOf()).pendingDispatch, null);
  } finally { undo(); }

  // Two bales picked: the untouched one goes, the exchanged one is a conflict.
  fake = sheetsWith(TR());
  undo = wrapTransition(async (orig, ...args) => { exchangeNumbers(fake, '701', '702'); return orig(...args); });
  try {
    const res = await transferService.dispatch('TR-1', '777', [['701', '703']]);
    assert.equal(res.ok, true, res.message);
    assert.deepEqual(res.conflicts, ['701']);
    assert.deepEqual(res.aj.bales, ['703']);
    const onRoad = inv(fake).filter((r) => r[7] === 'in_transit');
    assert.deepEqual(onRoad.map((r) => r[0]), ['703'], 'only the number that was picked');
  } finally { undo(); }
});

test('B. transitionBales opts.expect: compares by bale-number key; a uid with no expectation is not checked', async () => {
  const fake = sheetsWith(TR());
  // 0701 is 701; U-702-1 has no expectation; U-703-1 expects another number.
  const moved = await inventoryRepository.transitionBales([], 'available', 'in_transit', 'Kano office', {
    uids: ['U-701-1', 'U-702-1', 'U-703-1'],
    expect: { 'U-701-1': '0701', 'U-703-1': '704' },
  });
  assert.deepEqual(moved.map((r) => r.baleUid).sort(), ['U-701-1', 'U-702-1']);
  assert.equal(inv(fake).find((r) => r[17] === 'U-703-1')[7], 'available');
  // A Map works as well; without expect the flip is by id alone, as before.
  const moved2 = await inventoryRepository.transitionBales([], 'available', 'in_transit', 'Kano office', {
    uids: ['U-703-1'], expect: new Map([['U-703-1', '703']]),
  });
  assert.equal(moved2.length, 1);
  const moved3 = await inventoryRepository.transitionBales([], 'available', 'in_transit', 'Kano office', { uids: ['U-701-2'] });
  assert.equal(moved3.length, 1);
});

test('5. approveDispatch is unchanged: the package stays until the flip consumes it; a failed flip keeps it', async () => {
  const pkg = {
    picks: [['701']], bales: ['701'], baleUids: ['U-701-1', 'U-701-2'],
    dispatched: [{ design: '9006', shade: '3', requested: 2, sent: 1, bales: ['701'] }],
    leftOn: '2026-12-14', submittedBy: '4242', submittedAt: '2026-12-14T11:00:00.000Z',
  };
  // A failed flip: the bale was sold meanwhile.
  let fake = sheetsWith(TR('admin_review', { pendingDispatch: pkg }));
  for (const r of inv(fake)) if (r[0] === '701') r[7] = 'sold';
  inventoryRepository.invalidateCache();
  const res = await transferService.approveDispatch('TR-1', '777');
  assert.equal(res.ok, false);
  let aj = await ajOf();
  assert.equal(aj.stage, 'admin_review');
  assert.deepEqual(aj.pendingDispatch, pkg, 'the dispatcher\'s package is untouched');

  // A successful approval: no park of its own; the package is there at the flip.
  fake = sheetsWith(TR('admin_review', { pendingDispatch: pkg }));
  const patches = [];
  const origUpd = approvalQueueRepository.updateActionJSON;
  approvalQueueRepository.updateActionJSON = async (id, patch) => { patches.push(patch); return origUpd(id, patch); };
  let atFlip = null;
  const undo = wrapTransition(async (orig, ...args) => { atFlip = (await ajOf()).pendingDispatch; return orig(...args); });
  try {
    const ok = await transferService.approveDispatch('TR-1', '777');
    assert.equal(ok.ok, true, ok.message);
    assert.deepEqual(atFlip, pkg);
    assert.equal(patches.length, 1, 'only the flip\'s own patch');
    assert.equal(patches[0].stage, 'in_transit');
    aj = await ajOf();
    assert.equal(aj.pendingDispatch, null);
    assert.equal(aj.approvedBy, '777');
  } finally { undo(); approvalQueueRepository.updateActionJSON = origUpd; }
});

test('6. a leftover direct park at stage requested is drawn exactly like no park', async () => {
  const park = {
    direct: true, picks: [['701']], bales: ['701'], baleUids: ['U-701-1'],
    dispatched: [{ design: '9006', shade: '3', requested: 2, sent: 1, bales: ['701'] }],
    leftOn: '2026-12-14', submittedBy: '777', submittedAt: '2026-12-14T11:00:00.000Z',
  };
  const plainRow = { requestId: 'TR-1', user: '4242', status: 'pending', createdAt: '2026-12-14T10:00:00.000Z', actionJSON: TR() };
  const parkRow = { ...plainRow, actionJSON: TR('requested', { pendingDispatch: park }) };
  const fi = transferFlow._internals;
  assert.equal(fi.waitingLine(parkRow), fi.waitingLine(plainRow));
  assert.deepEqual(fi.effectiveBales(parkRow.actionJSON), fi.effectiveBales(plainRow.actionJSON));
  assert.equal(transferPurpose.shortLoggedLine(parkRow.actionJSON), transferPurpose.shortLoggedLine(plainRow.actionJSON));
  assert.equal(transferPurpose.shortLoggedLine(parkRow.actionJSON), '');
  for (const fn of ['compactOf', 'headOf', 'detailCard', 'dispatcherCard', 'receiverCard', 'stateLabel']) {
    if (typeof fi[fn] !== 'function') continue;
    let a; let b;
    try { a = await fi[fn]('TR-1', parkRow.actionJSON, parkRow); } catch (e) { a = `throws ${e.message}`; }
    try { b = await fi[fn]('TR-1', plainRow.actionJSON, plainRow); } catch (e) { b = `throws ${e.message}`; }
    assert.deepEqual(a, b, `${fn} draws the same`);
    try { a = await fi[fn](parkRow.actionJSON); } catch (e) { a = `throws ${e.message}`; }
    try { b = await fi[fn](plainRow.actionJSON); } catch (e) { b = `throws ${e.message}`; }
    assert.deepEqual(a, b, `${fn}(aj) draws the same`);
  }
  // A tap on an old review card: the leftover park is no package (the stage
  // guard downstream answers, as with none).
  sheetsWith(TR('requested', { pendingDispatch: park }));
  const { handleReviewApprove } = fi;
  const answers = [];
  const bot = {
    answerCallbackQuery: async (id, opts) => { answers.push(opts || {}); },
    editMessageText: async () => {}, editMessageReplyMarkup: async () => {}, sendMessage: async () => ({ message_id: 1 }),
  };
  await handleReviewApprove(bot, { id: 'q', from: { id: '777' }, message: { chat: { id: '777' }, message_id: 5 } }, 'TR-1', 'stale-token');
  assert.ok(!answers.some((a) => /OLDER package/.test(a.text || '')), JSON.stringify(answers));
  assert.ok(answers.some((a) => /nothing awaiting approval \(pending\/requested\)/.test(a.text || '')), JSON.stringify(answers));
  // A later dispatch simply overwrites it.
  const res = await transferService.dispatch('TR-1', '777', [['702']]);
  assert.equal(res.ok, true, res.message);
  const aj = await ajOf();
  assert.equal(aj.pendingDispatch, null);
  assert.deepEqual(aj.bales, ['702']);
});

test('8. requestNamesBale sees the numbers of a direct park', () => {
  const aj = TR('requested', { pendingDispatch: { direct: true, bales: ['701', '703'], baleUids: [] } });
  assert.ok(baleEditService.requestNamesBale(aj, '701'));
  assert.ok(baleEditService.requestNamesBale(aj, '0703'));
  assert.equal(baleEditService.requestNamesBale(aj, '702'), false);
});

test.after(() => { if (restore) restore(); });
