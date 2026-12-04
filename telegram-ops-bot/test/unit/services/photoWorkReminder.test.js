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
const logger = require(path.join(SRC, 'utils/logger'));

pool.isEnabled = () => false;

function bale(design, packageNo, n, status = 'available') {
  return Array.from({ length: n }, (_, i) => ({
    packageNo: String(packageNo), thanNo: i + 1, design, shade: '1', yards: 30, status, warehouse: 'Lagos', arrivalBatch: 'Dec26',
  }));
}
/** A DesignAssets row; column M = its approval request (R-<design>, waiting while `queue` holds it). */
const asset = (design, status, req = `R-${design}`) => [design, 'fabric', '1', '[]', '', '', '', '', '', status, '', '', req];

function fakeBot() {
  let next = 100;
  const bot = {
    sent: [], edited: [], deleted: [], markups: [],
    async sendMessage(chatId, text, opts = {}) {
      const m = { message_id: next++, chat: { id: chatId } };
      bot.sent.push({ chatId: String(chatId), text, opts, messageId: m.message_id });
      return m;
    },
    async editMessageText(text, opts) { bot.edited.push({ text, opts }); return true; },
    async deleteMessage(chatId, messageId) { bot.deleted.push({ chatId: String(chatId), messageId }); return true; },
    async editMessageReplyMarkup(markup, opts) { bot.markups.push({ markup, opts }); return true; },
  };
  return bot;
}

let inv;
let assets;
let queue; // ApprovalQueue rows; null = every pending upload's own request waits
let reads;
let failRead;
let settingsMap;
let notified;
const orig = {
  getAll: inventoryRepository.getAll, readRange: sheets.readRange, settings: settingsRepository.getAll,
  user: usersRepository.findByUserId, notify: adminFeed.notify, hasOk: jobRuns.hasOk, record: jobRuns.record,
  update: repo.update, warn: logger.warn,
};
let warns;

test.beforeEach(() => {
  repo._reset();
  reminder._reset();
  inv = [...bale('9059', 1, 2), ...bale('9060', 2, 2), ...bale('44200', 3, 5)];
  assets = [];
  queue = null;
  reads = [];
  failRead = false;
  settingsMap = {};
  notified = [];
  inventoryRepository.getAll = async () => { reads.push('Inventory'); if (failRead) throw new Error('quota'); return inv; };
  sheets.readRange = async (sheet) => {
    reads.push(sheet);
    if (sheet === 'ApprovalQueue') {
      if (queue) return queue.map((r) => [...r]);
      return assets.filter((r) => r[9] === 'pending').map((r) => [r[12], 'abdul', '{}', '', 'pending']);
    }
    return assets.map((r) => [...r]);
  };
  settingsRepository.getAll = async () => ({ ...settingsMap });
  usersRepository.findByUserId = async (id) => ({ abdul: { name: 'Abdul' }, krishna: { name: 'Krishna' } }[id] || null);
  adminFeed.notify = async (bot, type, text, opts) => { notified.push({ type, text, opts }); return { sent: 1, skipped: 0 }; };
  jobRuns.hasOk = orig.hasOk;
  jobRuns.record = orig.record;
  repo.update = orig.update;
  warns = [];
  logger.warn = (msg) => { warns.push(String(msg)); };
});
test.after(() => {
  inventoryRepository.getAll = orig.getAll;
  sheets.readRange = orig.readRange;
  settingsRepository.getAll = orig.settings;
  usersRepository.findByUserId = orig.user;
  adminFeed.notify = orig.notify;
  jobRuns.hasOk = orig.hasOk;
  jobRuns.record = orig.record;
  repo.update = orig.update;
  logger.warn = orig.warn;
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

/* ── one assignment, one hand at a time (review 1) ──────────────────── */

const blocked = () => Object.assign(new Error('ETELEGRAM: 403 Forbidden: bot was blocked by the user'), { response: { statusCode: 403 } });

test('sendCard: two sends at once on one assignment leave ONE live card (the other is deleted)', async () => {
  const bot = fakeBot();
  const a = await assignAbdul();
  await reminder.sendCard(bot, a, { now: MON_1000 });
  const row = await repo.getById(a.id);
  await Promise.all([reminder.sendCard(bot, row, { now: MON_1000 }), reminder.sendCard(bot, row, { now: MON_1000 })]);
  const ids = bot.sent.map((x) => x.messageId);
  const live = (await repo.getById(a.id)).cardMessageId;
  assert.equal(live, ids[ids.length - 1]);
  assert.deepEqual(bot.deleted.map((d) => d.messageId).sort(), ids.slice(0, -1).sort(), 'every older card was taken down');
});

test('sendCard: an assignment stopped meanwhile gets nothing; stopAndRedraw redraws the live card once', async () => {
  const bot = fakeBot();
  const a = await assignAbdul();
  await reminder.sendCard(bot, a, { now: MON_0800 });
  const stale = await repo.getById(a.id);
  const [stopped, r] = await Promise.all([
    reminder.stopAndRedraw(bot, { id: a.id, by: 'krishna', now: MON_1000 }),
    reminder.sendCard(bot, stale, { now: MON_1600 }),
  ]);
  assert.equal(stopped.status, 'stopped');
  assert.deepEqual(r, { sent: false, ended: true });
  assert.equal(bot.sent.length, 1, 'no new card after Stop');
  assert.equal(bot.deleted.length, 0);
  assert.equal(bot.edited.length, 1);
  assert.equal(bot.edited[0].text, '⏹ Photo work stopped by Krishna.');
  assert.equal(bot.edited[0].opts.message_id, bot.sent[0].messageId);
  assert.equal(await reminder.stopAndRedraw(bot, { id: a.id, by: 'krishna' }), null, 'once');
  assert.equal(bot.edited.length, 1);
});

test('finish: two at once tell the assigner once', async () => {
  const bot = fakeBot();
  const a = await assignAbdul();
  const both = await Promise.all([reminder.finish(bot, a, { now: MON_1000 }), reminder.finish(bot, a, { now: MON_1000 })]);
  assert.deepEqual(both.sort(), [false, true]);
  assert.equal(bot.sent.filter((x) => x.chatId === 'krishna').length, 1);
});

test('sendCard: the claim is written first — a failed claim sends nothing', async () => {
  const bot = fakeBot();
  const a = await assignAbdul();
  repo.update = async () => { throw new Error('pg write refused'); };
  await assert.rejects(reminder.sendCard(bot, a, { now: MON_1000 }), /pg write refused/);
  assert.equal(bot.sent.length, 0);
});

test('sendCard: card sent but its ids not stored → the card is taken back, the claim stands (no storm)', async () => {
  const bot = fakeBot();
  const a = await assignAbdul();
  settingsMap = { PHOTO_WORK_ADMIN_CARD: 0 };
  repo.update = async (id, patch, cond) => {
    if ('cardMessageId' in patch && patch.cardMessageId) throw new Error('pg write refused');
    return orig.update(id, patch, cond);
  };
  await assert.rejects(reminder.sendCard(bot, a, { now: MON_1000 }), /taken back/);
  assert.equal(bot.sent.length, 1);
  assert.deepEqual(bot.deleted.map((d) => d.messageId), [bot.sent[0].messageId]);
  const row = await repo.getById(a.id);
  assert.equal(row.lastSentAt, MON_1000.toISOString());
  for (const t of ['09:05', '09:10', '09:15', '12:00']) {
    await reminder.tick(bot, { now: new Date(`2026-12-07T${t}:00Z`) });
  }
  assert.equal(bot.sent.length, 1, 'not re-sent every five minutes');
});

test('tick: onlyIfDue — a row sent meanwhile is not due any more and gets nothing', async () => {
  const bot = fakeBot();
  const a = await assignAbdul();
  const stale = await repo.getById(a.id);
  await reminder.sendCard(bot, stale, { now: MON_1000 });
  const r = await reminder.sendCard(bot, stale, { now: MON_1000, onlyIfDue: true });
  assert.deepEqual(r, { sent: false, notDue: true });
  assert.equal(bot.sent.length, 1);
});

test('sendCard: an old card that cannot be deleted (48 h) loses its buttons; a failed strip still sends', async () => {
  const bot = fakeBot();
  const a = await assignAbdul(2880);
  await reminder.sendCard(bot, a, { now: MON_1000 });
  const first = bot.sent[0].messageId;
  bot.deleteMessage = async () => { throw new Error("ETELEGRAM: 400 Bad Request: message can't be deleted"); };
  const r = await reminder.sendCard(bot, await repo.getById(a.id), { now: new Date('2026-12-09T09:05:00Z') });
  assert.equal(r.sent, true);
  assert.deepEqual(bot.markups, [{ markup: { inline_keyboard: [] }, opts: { chat_id: 'abdul', message_id: first } }]);
  bot.editMessageReplyMarkup = async () => { throw new Error('message to edit not found'); };
  const r2 = await reminder.sendCard(bot, await repo.getById(a.id), { now: new Date('2026-12-11T09:05:00Z') });
  assert.equal(r2.sent, true);
});

test('sendCard / tick: a person who cannot be reached — backs off, the assigner is told once, logged once', async () => {
  const bot = fakeBot();
  const a = await assignAbdul(360);
  settingsMap = { PHOTO_WORK_ADMIN_CARD: 0 };
  let attempts = 0;
  bot.sendMessage = async (chatId, text, opts = {}) => {
    if (String(chatId) === 'abdul') { attempts += 1; throw blocked(); }
    bot.sent.push({ chatId: String(chatId), text, opts });
    return { message_id: 1, chat: { id: chatId } };
  };
  const r = await reminder.sendCard(bot, a, { now: MON_0800 });
  assert.deepEqual(r, { sent: false, undeliverable: true });
  for (let t = MON_0800.getTime(); t < MON_0800.getTime() + 10 * 3600 * 1000; t += 5 * 60 * 1000) {
    await reminder.tick(bot, { now: new Date(t) });
  }
  assert.equal(attempts, 2, '08:00 and 14:00 only: the normal interval, not every tick');
  const told = bot.sent.filter((x) => x.chatId === 'krishna');
  assert.equal(told.length, 1);
  assert.equal(told[0].text, '⚠️ Could not reach Abdul — the photo work card was not delivered. They must open the bot once (press Start); it is tried again tomorrow, or tap 🔔 Remind now · Abdul.');
  assert.equal(warns.length, 0);
  assert.equal((await repo.getById(a.id)).status, 'active');
});

test('tick: a passing send failure gives the claim back (tried again next tick) and is logged once', async () => {
  const bot = fakeBot();
  const a = await assignAbdul(360);
  settingsMap = { PHOTO_WORK_ADMIN_CARD: 0 };
  let attempts = 0;
  bot.sendMessage = async () => { attempts += 1; throw new Error('ETIMEDOUT'); };
  for (const t of ['07:00', '07:05', '07:10']) await reminder.tick(bot, { now: new Date(`2026-12-07T${t}:00Z`) });
  assert.equal(attempts, 3);
  assert.equal(warns.length, 1, 'the same failure is logged once');
  assert.equal((await repo.getById(a.id)).lastSentAt, null);
});

test('tick: nothing assigned and the admins\' card not owed → no sheet is read; an active assignment is read at any hour', async () => {
  const bot = fakeBot();
  reads = [];
  await reminder.tick(bot, { now: MON_0700 });
  assert.deepEqual(reads, [], 'before the admins\' hour, nothing assigned');
  await reminder.tick(bot, { now: MON_1000 });
  assert.equal(notified.length, 1);
  reads = [];
  const out = await reminder.tick(bot, { now: new Date('2026-12-07T10:00:00Z') });
  assert.equal(out.skipped, 'idle');
  assert.deepEqual(reads, [], 'the card is out for today');

  const a = await assignAbdul(360, ['9059']);
  assets = [asset('9059', 'active')];
  reads = [];
  const night = await reminder.tick(bot, { now: new Date('2026-12-07T21:00:00Z') }); // Mon 22:00
  assert.ok(reads.includes('Inventory'));
  assert.equal(night.finished, 1, 'finishing does not wait for the window');
  assert.equal((await repo.getById(a.id)).status, 'done');
});

test('tick: the admins\' card goes out before the window\'s end only — never in the evening after a deploy', async () => {
  const bot = fakeBot();
  let out = await reminder.tick(bot, { now: new Date('2026-12-07T21:02:00Z') }); // Mon 22:02
  assert.equal(out.adminCard, false);
  out = await reminder.tick(bot, { now: new Date('2026-12-07T17:00:00Z') }); // Mon 18:00
  assert.equal(out.adminCard, false);
  out = await reminder.tick(bot, { now: new Date('2026-12-07T16:55:00Z') }); // Mon 17:55
  assert.equal(out.adminCard, true, 'a same-day catch-up inside working hours');
});

/** Every five minutes from `from` (inclusive) to `to` (exclusive). */
async function tickEvery(bot, from, to) {
  const outs = [];
  for (let t = from.getTime(); t < to.getTime(); t += 5 * 60 * 1000) outs.push(await reminder.tick(bot, { now: new Date(t) }));
  return outs;
}

test('a card never delivered is tried again a day later — also "once"; once delivered, "once" sends no more', async () => {
  const bot = fakeBot();
  const a = await assignAbdul(0);
  settingsMap = { PHOTO_WORK_ADMIN_CARD: 0 };
  let refuse = true;
  let attempts = 0;
  const realSend = bot.sendMessage;
  bot.sendMessage = async (chatId, text, opts) => {
    if (String(chatId) === 'abdul') { attempts += 1; if (refuse) throw blocked(); }
    return realSend(chatId, text, opts);
  };
  const r = await reminder.sendCard(bot, a, { now: MON_0800 });
  assert.equal(r.undeliverable, true);
  const row = await repo.getById(a.id);
  assert.equal(row.cardMessageId, null);
  assert.equal(row.nextDueAt, '2026-12-08T07:00:00.000Z', 'Tue 08:00, a day after the failed try');

  refuse = false; // Abdul presses Start that afternoon
  await tickEvery(bot, new Date('2026-12-07T07:05:00Z'), new Date('2026-12-08T07:00:00Z'));
  assert.equal(attempts, 1, 'nothing more on Monday');
  await reminder.tick(bot, { now: new Date('2026-12-08T07:00:00Z') });
  assert.equal(attempts, 2, 'tried again Tuesday 08:00 and delivered');
  assert.ok((await repo.getById(a.id)).cardMessageId);
  await tickEvery(bot, new Date('2026-12-08T07:05:00Z'), new Date('2026-12-10T17:00:00Z'));
  assert.equal(attempts, 2, 'delivered once: "once" sends no more');
  assert.equal(bot.sent.filter((x) => x.chatId === 'krishna').length, 1, 'the assigner told once');
});

test('a card never delivered, every 2 days: tried again after one day, not two', async () => {
  const bot = fakeBot();
  const a = await assignAbdul(2880);
  settingsMap = { PHOTO_WORK_ADMIN_CARD: 0 };
  let attempts = 0;
  bot.sendMessage = async (chatId) => {
    if (String(chatId) === 'abdul') { attempts += 1; throw blocked(); }
    return { message_id: 1, chat: { id: chatId } };
  };
  await reminder.sendCard(bot, a, { now: MON_1000 });
  await tickEvery(bot, new Date('2026-12-07T09:05:00Z'), new Date('2026-12-08T09:05:00Z'));
  assert.equal(attempts, 2, 'Mon 10:00 and Tue 10:00');
});

test('sendCard tellAssigner false: no separate message to the assigner, and the assignment counts as told', async () => {
  const bot = fakeBot();
  const a = await assignAbdul(360);
  settingsMap = { PHOTO_WORK_ADMIN_CARD: 0 };
  const realSend = bot.sendMessage;
  bot.sendMessage = async (chatId, text, opts) => {
    if (String(chatId) === 'abdul') throw blocked();
    return realSend(chatId, text, opts);
  };
  const r = await reminder.sendCard(bot, a, { now: MON_0800, tellAssigner: false });
  assert.equal(r.undeliverable, true);
  await tickEvery(bot, new Date('2026-12-07T07:05:00Z'), new Date('2026-12-07T16:00:00Z'));
  assert.deepEqual(bot.sent.filter((x) => x.chatId === 'krishna'), [], 'told on screen; never messaged');
});

test('tick: the admins\' card owed but nothing missing → that Lagos day is not read again; a design arriving later is on the next day\'s card', async () => {
  const bot = fakeBot();
  const shelf = inv;
  inv = [];
  let out = await reminder.tick(bot, { now: MON_1000 });
  assert.equal(out.adminCard, false);
  assert.ok(reads.includes('Inventory'), 'read once');
  reads = [];
  await tickEvery(bot, new Date('2026-12-07T09:05:00Z'), new Date('2026-12-07T11:00:00Z'));
  assert.deepEqual(reads, [], 'no more reads that day');
  inv = shelf; // a design arrives at noon
  out = await reminder.tick(bot, { now: new Date('2026-12-07T11:00:00Z') });
  assert.equal(out.adminCard, false);
  assert.deepEqual(reads, [], 'still not read: reported tomorrow');
  assert.equal(notified.length, 0);
  // an active assignment is still read
  await assignAbdul(360, ['9059']);
  reads = [];
  await reminder.tick(bot, { now: new Date('2026-12-07T11:05:00Z') });
  assert.ok(reads.includes('Inventory'), 'a tick with an active assignment still reads');
  assert.equal(notified.length, 0);
  out = await reminder.tick(bot, { now: new Date('2026-12-08T08:00:00Z') }); // Tue 09:00
  assert.equal(out.adminCard, true, 'the next day\'s card');
  assert.equal(notified.length, 1);
});
