'use strict';

/** PWK-1 — 📷 Photo Work scheduler: reminders, finishing, the admins' daily card. */

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');

const SRC = path.join(__dirname, '..', '..', '..', 'src');
const pool = require(path.join(SRC, 'db/postgresPool'));
const sheets = require(path.join(SRC, 'repositories/sheetsClient'));
const inventoryRepository = require(path.join(SRC, 'repositories/inventoryRepository'));
const settingsRepository = require(path.join(SRC, 'repositories/settingsRepository'));
const usersRepository = require(path.join(SRC, 'repositories/usersRepository'));
const jobRuns = require(path.join(SRC, 'repositories/jobRunsRepository'));
const adminFeed = require(path.join(SRC, 'services/adminFeed'));
const repo = require(path.join(SRC, 'repositories/photoWorkRepository'));
const photoWork = require(path.join(SRC, 'services/photoWork'));
const reminder = require(path.join(SRC, 'services/photoWorkReminder'));

pool.isEnabled = () => false;

function bale(design, packageNo, n, status = 'available') {
  return Array.from({ length: n }, (_, i) => ({
    packageNo: String(packageNo), thanNo: i + 1, design, shade: '1', yards: 30, status, warehouse: 'Lagos', arrivalBatch: 'Dec26',
  }));
}
const asset = (design, status) => [design, 'fabric', '1', '[]', '', '', '', '', '', status];

function fakeBot() {
  let next = 100;
  const bot = {
    sent: [], edited: [], deleted: [],
    async sendMessage(chatId, text, opts = {}) {
      const m = { message_id: next++, chat: { id: chatId } };
      bot.sent.push({ chatId: String(chatId), text, opts, messageId: m.message_id });
      return m;
    },
    async editMessageText(text, opts) { bot.edited.push({ text, opts }); return true; },
    async deleteMessage(chatId, messageId) { bot.deleted.push({ chatId: String(chatId), messageId }); return true; },
  };
  return bot;
}

let inv;
let assets;
let failRead;
let settingsMap;
let notified;
const orig = {
  getAll: inventoryRepository.getAll, readRange: sheets.readRange, settings: settingsRepository.getAll,
  user: usersRepository.findByUserId, notify: adminFeed.notify, hasOk: jobRuns.hasOk, record: jobRuns.record,
};

test.beforeEach(() => {
  repo._reset();
  reminder._reset();
  inv = [...bale('9059', 1, 2), ...bale('9060', 2, 2), ...bale('44200', 3, 5)];
  assets = [];
  failRead = false;
  settingsMap = {};
  notified = [];
  inventoryRepository.getAll = async () => { if (failRead) throw new Error('quota'); return inv; };
  sheets.readRange = async () => assets.map((r) => [...r]);
  settingsRepository.getAll = async () => ({ ...settingsMap });
  usersRepository.findByUserId = async (id) => ({ abdul: { name: 'Abdul' }, krishna: { name: 'Krishna' } }[id] || null);
  adminFeed.notify = async (bot, type, text, opts) => { notified.push({ type, text, opts }); return { sent: 1, skipped: 0 }; };
  jobRuns.hasOk = orig.hasOk;
  jobRuns.record = orig.record;
});
test.after(() => {
  inventoryRepository.getAll = orig.getAll;
  sheets.readRange = orig.readRange;
  settingsRepository.getAll = orig.settings;
  usersRepository.findByUserId = orig.user;
  adminFeed.notify = orig.notify;
  jobRuns.hasOk = orig.hasOk;
  jobRuns.record = orig.record;
  reminder._reset();
});

// Lagos = UTC+1. 07-Dec-2026 is a Monday, 06-Dec a Sunday.
const MON_0700 = new Date('2026-12-07T06:00:00Z');
const MON_0800 = new Date('2026-12-07T07:00:00Z');
const MON_1000 = new Date('2026-12-07T09:00:00Z');
const MON_1600 = new Date('2026-12-07T15:00:00Z');
const SUN_1000 = new Date('2026-12-06T09:00:00Z');

async function assignAbdul(intervalMin = 360, designs = ['9059', '9060']) {
  const r = await photoWork.assign({ assigneeId: 'abdul', assignedBy: 'krishna', designs, intervalMin, now: MON_0700 });
  return r.assignment;
}

test('sendCard: sends the card, remembers it, deletes the previous one on the next send', async () => {
  const bot = fakeBot();
  const a = await assignAbdul();
  const r1 = await reminder.sendCard(bot, a, { now: MON_1000 });
  assert.equal(r1.sent, true);
  assert.equal(bot.sent[0].chatId, 'abdul');
  assert.equal(bot.sent[0].text, '📷 Photos to upload · 2 left\nFrom Krishna · every 6 hours');
  assert.deepEqual(bot.sent[0].opts.reply_markup.inline_keyboard[0].map((b) => b.callback_data), [`pwk:u:${a.id}:0`, `pwk:u:${a.id}:1`]);
  const saved = await repo.getById(a.id);
  assert.equal(saved.cardMessageId, bot.sent[0].messageId);
  assert.equal(saved.cardChatId, 'abdul');
  assert.equal(saved.sentCount, 1);
  assert.equal(saved.lastSentAt, MON_1000.toISOString());
  assert.equal(saved.nextDueAt, MON_1600.toISOString());

  bot.deleteMessage = async () => { throw new Error('message to delete not found'); };
  const r2 = await reminder.sendCard(bot, saved, { now: MON_1600 });
  assert.equal(r2.sent, true, 'a failed delete is ignored');
  assert.equal((await repo.getById(a.id)).sentCount, 2);
});

test('tick: sends when due inside the window, waits outside it and before the interval', async () => {
  const bot = fakeBot();
  const a = await assignAbdul();
  settingsMap = { PHOTO_WORK_ADMIN_CARD: 0 };

  let out = await reminder.tick(bot, { now: SUN_1000 });
  assert.equal(out.sent, 0, 'Sunday: waits');
  out = await reminder.tick(bot, { now: MON_0700 });
  assert.equal(out.sent, 0, 'before 08:00: waits');
  out = await reminder.tick(bot, { now: MON_0800 });
  assert.equal(out.sent, 1, 'never sent: due when the window opens');
  out = await reminder.tick(bot, { now: MON_1000 });
  assert.equal(out.sent, 0, 'not due yet');
  out = await reminder.tick(bot, { now: new Date('2026-12-07T13:00:00Z') });
  assert.equal(out.sent, 1, '6 hours after 08:00');
  assert.equal(bot.sent.length, 2);
  assert.equal(bot.deleted.length, 1);
  assert.equal((await repo.getById(a.id)).sentCount, 2);
});

test('tick: once sends nothing after its first card', async () => {
  const bot = fakeBot();
  const a = await assignAbdul(0);
  settingsMap = { PHOTO_WORK_ADMIN_CARD: 0 };
  await reminder.sendCard(bot, a, { now: MON_0700 });
  const out = await reminder.tick(bot, { now: new Date('2026-12-08T10:00:00Z') });
  assert.equal(out.sent, 0);
  assert.equal((await repo.getById(a.id)).status, 'active', 'stays until done or stopped');
});

test('tick: nothing left and nothing waiting → done card, the assigner told, closed', async () => {
  const bot = fakeBot();
  const a = await assignAbdul();
  settingsMap = { PHOTO_WORK_ADMIN_CARD: 0 };
  await reminder.sendCard(bot, a, { now: MON_0800 });
  assets = [asset('9059', 'pending'), asset('9060', 'active')];
  let out = await reminder.tick(bot, { now: new Date('2026-12-07T14:00:00Z') });
  assert.equal(out.finished, 0, 'one upload still waits');
  assert.equal(out.sent, 0, 'nothing to tap: no reminder');
  assets = [asset('9059', 'active'), asset('9060', 'active')];
  out = await reminder.tick(bot, { now: new Date('2026-12-07T14:05:00Z') });
  assert.equal(out.finished, 1);
  assert.equal(bot.edited.length, 1);
  assert.equal(bot.edited[0].text, '✅ All photos done — thank you.');
  assert.equal(bot.edited[0].opts.message_id, bot.sent[0].messageId);
  const told = bot.sent.find((s) => s.chatId === 'krishna');
  assert.equal(told.text, '✅ Abdul finished the photo work · 2 designs.');
  assert.equal((await repo.getById(a.id)).status, 'done');
  out = await reminder.tick(bot, { now: new Date('2026-12-07T14:10:00Z') });
  assert.equal(out.finished, 0, 'once');
});

test('tick: a design that sold out drops off and can finish the work', async () => {
  const bot = fakeBot();
  const a = await assignAbdul(360, ['9059']);
  settingsMap = { PHOTO_WORK_ADMIN_CARD: 0 };
  inv = [...bale('9059', 1, 2, 'sold'), ...bale('44200', 3, 5)];
  const out = await reminder.tick(bot, { now: MON_1000 });
  assert.equal(out.finished, 1);
  assert.equal(bot.sent.find((s) => s.chatId === 'abdul').text, '✅ All photos done — thank you.', 'no live card: sent');
  assert.equal((await repo.getById(a.id)).status, 'done');
});

test('tick: a failed read sends nothing and closes nothing', async () => {
  const bot = fakeBot();
  const a = await assignAbdul();
  failRead = true;
  const out = await reminder.tick(bot, { now: MON_1000 });
  assert.equal(out.skipped, 'read_failed');
  assert.equal(bot.sent.length, 0);
  assert.equal(notified.length, 0);
  assert.equal((await repo.getById(a.id)).status, 'active');
});

test('tick: the admins\' card once a day, at or after the hour, on a working day, only when something is missing', async () => {
  const bot = fakeBot();
  let out = await reminder.tick(bot, { now: new Date('2026-12-07T07:59:00Z') }); // Mon 08:59
  assert.equal(out.adminCard, false, 'before 09:00');
  out = await reminder.tick(bot, { now: SUN_1000 });
  assert.equal(out.adminCard, false, 'Sunday');
  out = await reminder.tick(bot, { now: MON_1000 });
  assert.equal(out.adminCard, true);
  assert.equal(notified.length, 1);
  assert.equal(notified[0].type, 'photo.missing');
  assert.equal(notified[0].text, '📷 Photos needed · 3 designs\n44200 · 9059 · 9060');
  assert.deepEqual(notified[0].opts.reply_markup.inline_keyboard.flat().map((b) => b.callback_data), ['pwk:as', 'pwk:list:0']);
  out = await reminder.tick(bot, { now: new Date('2026-12-07T12:00:00Z') });
  assert.equal(out.adminCard, false, 'once a day');
  out = await reminder.tick(bot, { now: new Date('2026-12-08T09:00:00Z') });
  assert.equal(out.adminCard, true, 'the next day again');

  reminder._reset();
  notified = [];
  assets = [asset('9059', 'active'), asset('9060', 'active'), asset('44200', 'active')];
  out = await reminder.tick(bot, { now: MON_1000 });
  assert.equal(out.adminCard, false, 'nothing missing: no card');
  assert.equal(notified.length, 0);
});

test('tick: the admins\' card is not repeated when Postgres says it went out today', async () => {
  const bot = fakeBot();
  jobRuns.hasOk = async (job, day) => job === reminder.ADMIN_JOB && day === '2026-12-07';
  const out = await reminder.tick(bot, { now: MON_1000 });
  assert.equal(out.adminCard, false);
  reminder._reset();
  jobRuns.hasOk = async () => { throw new Error('db down'); };
  const out2 = await reminder.tick(bot, { now: MON_1000 });
  assert.equal(out2.adminCard, false, 'an unreadable mark sends nothing');
  const recorded = [];
  reminder._reset();
  jobRuns.hasOk = async () => false;
  jobRuns.record = async (...args) => { recorded.push(args); };
  await reminder.tick(bot, { now: MON_1000 });
  assert.deepEqual(recorded[0].slice(0, 3), [reminder.ADMIN_JOB, '2026-12-07', 'ok']);
});

test('tick: switched off, and the admin card switch', async () => {
  const bot = fakeBot();
  await assignAbdul();
  settingsMap = { PHOTO_WORK_ENABLED: 0 };
  let out = await reminder.tick(bot, { now: MON_1000 });
  assert.equal(out.skipped, 'off');
  assert.equal(bot.sent.length + notified.length, 0);
  settingsMap = { PHOTO_WORK_ADMIN_CARD: 0 };
  out = await reminder.tick(bot, { now: MON_1000 });
  assert.equal(out.adminCard, false);
  assert.equal(out.sent, 1, 'reminders still go');
});

test('start arms timers that do not hold the process', () => {
  reminder.start(fakeBot());
  reminder.start(fakeBot());
  reminder.stop();
});
