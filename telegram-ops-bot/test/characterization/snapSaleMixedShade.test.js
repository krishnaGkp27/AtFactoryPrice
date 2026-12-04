'use strict';

/**
 * MIX-1 package S (owner, 04-Dec-2026) — 📸 Snap Sale's matched-bale card.
 *
 * A bale of mixed colours keeps an EMPTY shade cell. The card used to print
 * `· shade —` for it; it now prints `· Mixed`. A real shade prints
 * `· shade 3` exactly as before (pinned first, on the code as it was).
 */

process.env.ADMIN_IDS = '777';
process.env.EMPLOYEE_IDS = '4242';

const path = require('path');
const test = require('node:test');
const assert = require('node:assert/strict');

const { createFakeBot } = require('../helpers/fakeBot');
const { createFakeSheets } = require('../helpers/fakeSheets');
const { installFakeSheets, installFakeIntent, loadController, SRC } = require('../helpers/controllerHarness');
const { cb } = require('../helpers/charFixture');

installFakeSheets(createFakeSheets({}));
installFakeIntent(() => ({ action: 'unknown', confidence: 0 }));

const controller = loadController();
const sessionStore = require(path.join(SRC, 'utils/sessionStore'));
const inventoryRepository = require(path.join(SRC, 'repositories/inventoryRepository'));
const transactionsRepository = require(path.join(SRC, 'repositories/transactionsRepository'));
const auditLogRepository = require(path.join(SRC, 'repositories/auditLogRepository'));
const usersRepository = require(path.join(SRC, 'repositories/usersRepository'));
const telegramFiles = require(path.join(SRC, 'utils/telegramFiles'));
const vision = require(path.join(SRC, 'services/vision'));

const than = (packageNo, design, shade) => ({ packageNo, design, shade, warehouse: 'Lagos', status: 'available', yards: 30, soldTo: '' });

let inventory = [];
inventoryRepository.getAll = async () => inventory;
transactionsRepository.getCustomersByDesign = async () => [];
usersRepository.findByUserId = async () => ({ user_id: '4242', name: 'Yarima' });
auditLogRepository.append = async () => {};
telegramFiles.downloadTelegramFile = async () => ({ buffer: Buffer.from('img'), ext: 'jpg', mimeType: 'image/jpeg' });
let ocrBales = [];
vision.extractBales = async () => ({ ok: true, provider: 'stub', rawText: '', overallConfidence: 0.9, warnings: [], bales: ocrBales });

const photoMsg = () => ({ from: { id: '4242' }, chat: { id: '4242' }, photo: [{ file_id: 'small' }, { file_id: 'label-photo' }] });
const lastCard = (bot) => {
  const t = bot.calls.filter((c) => c.method === 'sendMessage' || c.method === 'editMessageText');
  return t.length ? String(t[t.length - 1].args.text) : '';
};

async function snap(rows, label) {
  inventory = rows;
  ocrBales = [label];
  const bot = createFakeBot();
  sessionStore.clear('4242');
  await controller.handleCallbackQuery(bot, cb('act:snap_sale'));
  await controller.handleFileMessage(bot, photoMsg());
  const card = lastCard(bot);
  sessionStore.clear('4242');
  return card;
}

test('pin: a real shade reads "· shade 3" on the matched card, as before', async () => {
  const card = await snap([than('832', '9006', '3'), than('832', '9006', '3')],
    { packageNo: '832', design: '9006', shade: '3', yards: 60, confidence: 0.92 });
  assert.match(card, /Matched bale — confirm dispatch/);
  assert.match(card, /📦 Bale \*832\* — 9006 · shade 3\n🏭 Lagos · 2 thans · 60 yds available\n/);
});

test('a bale with no shade reads "· Mixed" on the matched card', async () => {
  const card = await snap([than('2001', '90253-A', ''), than('2001', '90253-A', '')],
    { packageNo: '2001', design: '90253-A', shade: '', yards: 60, confidence: 0.92 });
  assert.match(card, /Matched bale — confirm dispatch/);
  assert.match(card, /📦 Bale \*2001\* — 90253-A · Mixed\n🏭 Lagos · 2 thans · 60 yds available\n/);
  assert.doesNotMatch(card, /shade —/);
});
