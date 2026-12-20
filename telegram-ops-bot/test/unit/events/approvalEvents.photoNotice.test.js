'use strict';

/**
 * PGN-1 (owner, 04-Dec-2026: no list is silently cut) — the CAT-C1 notice
 * every admin is sent when a container lands with designs that need a fresh
 * catalogue photo. It named 20 designs and "…+N more"; it now names every
 * design while the list fits 3,000 characters, then " …+N more". With 20
 * designs or fewer it is byte for byte what it was (pinned first).
 */

process.env.ADMIN_IDS = '777,888';
process.env.EMPLOYEE_IDS = '555';

const test = require('node:test');
const assert = require('node:assert/strict');

const { createFakeBot } = require('../../helpers/fakeBot');

const approvalEvents = require('../../../src/events/approvalEvents');
// APR-OLD (19-Dec-2026) — an old request asks before it is approved. The
// fixtures here carry old dates and mean nothing by them: the question is
// off in this file (its own tests are oldRequestGate / oldRequestConfirm).
require('../../../src/services/oldRequestGate').forceDays(0);
const approvalQueueRepository = require('../../../src/repositories/approvalQueueRepository');
const auditLogRepository = require('../../../src/repositories/auditLogRepository');
const inventoryService = require('../../../src/services/inventoryService');

let item;
approvalQueueRepository.getByRequestId = async () => item;
approvalQueueRepository.getAllPending = async () => (item ? [item] : []);
approvalQueueRepository.updateActionJSON = async (requestId, patch) => {
  item.actionJSON = { ...item.actionJSON, ...patch };
  return true;
};
auditLogRepository.append = async () => {};

let execResult = { ok: true };
inventoryService.executeApprovedAction = async () => execResult;

const codes = (n) => Array.from({ length: n }, (_, i) => `${90200 + i}-A`);

async function approveWithMissing(missingDesigns) {
  item = { requestId: `REQ-${missingDesigns.length}`, user: '555', status: 'pending', actionJSON: { action: 'add_user', name: 'Musa' } };
  execResult = { ok: true, bundleReport: { photoChecklist: { batch: 'Dec26B', missingDesigns } } };
  const bot = createFakeBot();
  await approvalEvents.handleApprovalCallback(bot, {
    id: 'cbq', data: `approve:${item.requestId}`, from: { id: 888 }, message: { chat: { id: 888 }, message_id: 3 },
  }, 'approve');
  const notices = bot.calls.filter((c) => c.method === 'sendMessage' && /^📸 New container/.test(c.args.text || ''));
  return notices;
}

const notice = (n, list) => `📸 New container *Dec26B* landed — ${n} design(s) need a FRESH catalogue photo:\n${list}\n\n_Upload via 🖼 Upload Design Photo → design → pick Dec26B. Shades can differ per shipment, so old photos are not shown for this container._`;

test('pin: 5 designs — the notice is exactly as before, to every admin', async () => {
  const notices = await approveWithMissing(codes(5));
  assert.deepEqual(notices.map((c) => String(c.args.chatId)), ['777', '888']);
  for (const c of notices) {
    assert.equal(c.args.text, notice(5, codes(5).join(', ')));
    assert.equal(c.args.opts.parse_mode, 'Markdown');
  }
});

test('pin: 20 designs — exactly as before', async () => {
  const notices = await approveWithMissing(codes(20));
  assert.equal(notices[0].args.text, notice(20, codes(20).join(', ')));
});

test('27 designs — every one named, no "more"', async () => {
  const notices = await approveWithMissing(codes(27));
  assert.equal(notices[0].args.text, notice(27, codes(27).join(', ')));
});

test('300 designs of seven characters — every one named (2,698 characters); under 4,096', async () => {
  const notices = await approveWithMissing(codes(300));
  const text = notices[0].args.text;
  assert.equal(text, notice(300, codes(300).join(', ')));
  assert.ok(text.length < 4096, text.length);
});

test('300 longer designs — named while they fit 3,000 characters, then " …+N more"; under 4,096', async () => {
  const long = (n) => Array.from({ length: n }, (_, i) => `SAMPLEDESIGN-${1000 + i}`);
  const notices = await approveWithMissing(long(300));
  const text = notices[0].args.text;
  assert.ok(text.length < 4096, text.length);
  const list = text.split('\n')[1];
  const m = list.match(/^(.+) …\+(\d+) more$/);
  assert.ok(m, list);
  assert.ok(m[1].length <= 3000, m[1].length);
  const named = m[1].split(', ');
  assert.deepEqual(named, long(300).slice(0, named.length), 'whole codes, in order');
  assert.ok(named.length > 20);
  assert.equal(Number(m[2]), 300 - named.length);
  assert.ok(`${m[1]}, ${long(300)[named.length]}`.length > 3000, 'as many as fit');
});

test('a design code with an underscore or a star is escaped, so Telegram does not refuse the whole notice', async () => {
  const notices = await approveWithMissing(['9006', 'AB_12', 'X*Y', 'P[1]']);
  // "]" is left alone: legacy Markdown would print the backslash.
  assert.equal(notices[0].args.text, notice(4, '9006, AB\\_12, X\\*Y, P\\[1]'));
});
