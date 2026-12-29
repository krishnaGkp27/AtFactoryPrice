'use strict';

/**
 * The four once-a-day jobs send once a day, also when the bot restarts.
 *
 * 29-Dec-2026: a deploy at 18:22 sent the morning's attendance reminder a
 * second time, because the day was kept in memory only. Each job is run here,
 * "restarted" (its memory forgotten) and run again: with the day on record
 * nothing goes out twice; the next day it goes out; without a database, or
 * with one that fails or never answers, it behaves as it did before.
 */

process.env.ADMIN_IDS = '777,888';

require('../../helpers/noLiveDatabase');
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');

const SRC = path.join(__dirname, '../../../src');
const req = (p) => require(path.join(SRC, p));
const { createFakeBot } = require('../../helpers/fakeBot');
const jobRuns = req('repositories/jobRunsRepository');
const dailyRun = req('services/dailyRun');

/** The `job_runs` table, as far as these jobs use it. */
let table = [];
const real = { hasOk: async (job, day) => table.some((r) => r.job === job && r.day === day && r.status === 'ok'), record: async (job, day, status, detail) => { table.push({ job, day, status, detail }); return table.length; } };
function database(over = {}) { table = []; Object.assign(jobRuns, real, over); }

let settings = {};
req('repositories/settingsRepository').getAll = async () => ({ ...settings });
req('repositories/usersRepository').getAll = async () => [{ user_id: '4242', name: 'Yarima', role: 'employee', status: 'active', departments: ['Sales'] }];
req('repositories/attendanceRepository').getByDate = async () => [];
req('repositories/auditLogRepository').append = async () => {};
const reminder = req('services/attendanceReminder');
const digest = req('services/morningDigest');
const evening = req('services/eveningExpenseReport');
const branchOps = req('services/branchOpsService');
const sentinel = req('services/consistencySentinel');

let branchesFail = false;
branchOps.activeExpenseBranches = async () => { if (branchesFail) throw new Error('quota'); return [{ branch: 'Lagos', filers: ['4242'] }]; };
branchOps.getExpenseDayReport = async () => ({ branch: 'Lagos', date: '2026-12-28', filed: false, items: [], total: 0, pendingCount: 0 });

const MONDAY = '2026-12-28';
const at = (day, utc) => new Date(`${day}T${utc}:00Z`);
const sentTo = (bot) => bot.calls.filter((c) => c.method === 'sendMessage').length;

const JOBS = [
  { name: 'attendance reminder', job: 'attendance_reminder', restart: () => reminder._resetForTests(), run: (bot, day) => reminder.tick(bot, at(day, '08:05')), later: (bot, day) => reminder.tick(bot, at(day, '17:22')), messages: 1 },
  { name: 'morning digest', job: 'morning_digest', restart: () => digest._resetForTests(), run: (bot, day) => digest.tick(bot, at(day, '09:01')), later: (bot, day) => digest.tick(bot, at(day, '10:35')), messages: 2 },
  { name: 'evening expense report', job: 'evening_expense_report', restart: () => evening._internals.resetForTest(), run: (bot, day) => evening.tick(bot, at(day, '19:01')), later: (bot, day) => evening.tick(bot, at(day, '20:30')), messages: 3 },
];

// The digest has one thing to say: a customer note.
req('repositories/customerNotesRepository').getAll = async () => [{ note_id: 'N1', customer: 'Buyer One', note: 'call back', created_by: '777', created_at: '2026-12-27T10:00:00.000Z' }];
const quiet = { DIGEST_NOTES_DAYS: 7, DIGEST_CUSTOMER_NOTES: 1, DIGEST_FOLLOWUPS: 0, DIGEST_APPROVALS: 0, DIGEST_TASKS: 0, DIGEST_SAMPLES: 0, DIGEST_ORDERS: 0 };

for (const j of JOBS) {
  test(`${j.name}: once a day across a restart, and again the next day`, async () => {
    settings = { ...quiet };
    database();
    j.restart();
    const bot = createFakeBot();
    await j.run(bot, MONDAY);
    assert.equal(sentTo(bot), j.messages);
    assert.deepEqual(table.map((r) => [r.job, r.day, r.status]), [[j.job, MONDAY, 'ok']]);
    j.restart();
    await j.later(bot, MONDAY);
    assert.equal(sentTo(bot), j.messages, 'nothing a second time');
    j.restart();
    await j.run(bot, '2026-12-29');
    assert.equal(sentTo(bot), 2 * j.messages, 'the next day as usual');
  });

  test(`${j.name}: a database that is absent, fails or never answers changes nothing`, async () => {
    settings = { ...quiet };
    dailyRun._internals.setWaitMs(20);
    const never = () => new Promise(() => {});
    const fails = async () => { throw new Error('connection refused'); };
    for (const over of [{ hasOk: async () => false, record: async () => null }, { hasOk: fails, record: fails }, { hasOk: never, record: never }]) {
      database(over);
      j.restart();
      const bot = createFakeBot();
      await j.run(bot, MONDAY);
      assert.equal(sentTo(bot), j.messages);
      await j.later(bot, MONDAY);
      assert.equal(sentTo(bot), j.messages, 'the memory still holds the day');
    }
    dailyRun._internals.setWaitMs(10 * 1000);
  });
}

/** A bot whose messages to these people (or to everybody) are refused. */
function refusing(who) {
  const bot = createFakeBot();
  const send = bot.sendMessage;
  bot.sendMessage = async (id, ...rest) => {
    if (!who || who.includes(String(id))) throw new Error('403: bot was blocked by the user');
    return send.call(bot, id, ...rest);
  };
  return bot;
}

for (const j of JOBS) {
  test(`${j.name}: a pass that reached nobody is not the day's; after a restart it goes out`, async () => {
    settings = { ...quiet };
    database();
    j.restart();
    await j.run(refusing(), MONDAY);
    assert.deepEqual(table, []);
    j.restart();
    const bot = createFakeBot();
    await j.later(bot, MONDAY);
    assert.equal(sentTo(bot), j.messages);
    assert.equal(table.length, 1);
  });
}

test('attendance reminder: with everybody marked the day is done, and nobody added later is reminded', async () => {
  settings = { ...quiet };
  database();
  reminder._resetForTests();
  const attendance = req('repositories/attendanceRepository');
  attendance.getByDate = async () => [{ telegram_id: '4242', status: 'Present' }];
  await reminder.tick(createFakeBot(), at(MONDAY, '08:05'));
  attendance.getByDate = async () => [];
  assert.deepEqual(table.map((r) => r.detail), [{ sent: 0 }]);
});

test('morning digest: with nothing to say yet, a restart looks again', async () => {
  settings = { ...quiet, DIGEST_CUSTOMER_NOTES: 0 };
  database();
  digest._resetForTests();
  await digest.tick(createFakeBot(), at(MONDAY, '09:01'));
  assert.deepEqual(table, []);
});

test('two ticks at once while the database is slow to answer send once', async () => {
  settings = { ...quiet };
  database({ hasOk: async () => { await new Promise((r) => { setTimeout(r, 15); }); return false; } });
  for (const j of JOBS) {
    j.restart();
    const bot = createFakeBot();
    await Promise.all([j.run(bot, MONDAY), j.run(bot, MONDAY)]);
    assert.equal(sentTo(bot), j.messages, j.name);
  }
});

test('an evening report that failed is not on record: the next tick tries again', async () => {
  settings = { ...quiet };
  database();
  evening._internals.resetForTest();
  const bot = createFakeBot();
  branchesFail = true;
  await evening.tick(bot, at(MONDAY, '19:01'));
  assert.deepEqual([sentTo(bot), table.length], [0, 0]);
  branchesFail = false;
  await evening.tick(bot, at(MONDAY, '19:02'));
  assert.deepEqual([sentTo(bot), table.length], [3, 1]);
});

test('Data Health: a clean night is on record too; a failed or switched-off run is not', async () => {
  const { schedulerTick, _forgetRunDay } = sentinel._internals;
  // Every read refused: the run fails, reports nothing, and is not the night's run.
  settings = { SENTINEL_HOUR: 20 };
  const inventoryRepository = req('repositories/inventoryRepository');
  const orig = inventoryRepository.getAll;
  inventoryRepository.getAll = async () => { throw new Error('quota'); };
  database();
  _forgetRunDay();
  const bot = createFakeBot();
  await schedulerTick(bot, { day: MONDAY, hour: 19 });
  assert.equal(table.length, 0, 'not yet its hour');
  await schedulerTick(bot, { day: MONDAY, hour: 20 });
  const failedRows = table.length;
  inventoryRepository.getAll = orig;
  settings = { SENTINEL_HOUR: 20, SENTINEL_ENABLED: '0' };
  _forgetRunDay();
  await schedulerTick(bot, { day: MONDAY, hour: 20 });
  assert.deepEqual([failedRows, table.length], [0, 0]);
  // On record: a restart later in the evening runs nothing.
  settings = { SENTINEL_HOUR: 20 };
  await jobRuns.record('data_health', MONDAY, 'ok');
  _forgetRunDay();
  let read = 0;
  inventoryRepository.getAll = async () => { read += 1; return []; };
  await schedulerTick(bot, { day: MONDAY, hour: 22 });
  assert.equal(read, 0);
  inventoryRepository.getAll = orig;
});

test('Data Health: a clean night runs once, at its hour or after it, and is recorded', async () => {
  const { schedulerTick, _forgetRunDay } = sentinel._internals;
  settings = { SENTINEL_HOUR: 20 };
  const sheets = req('repositories/sheetsClient');
  const orig = sheets.readRange;
  let read = 0;
  sheets.readRange = async () => { read += 1; return []; };
  req('repositories/inventoryRepository').invalidateCache();
  try {
    database();
    _forgetRunDay();
    const bot = createFakeBot();
    await schedulerTick(bot, { day: MONDAY, hour: 19 });
    assert.deepEqual([read, table.length], [0, 0], 'before its hour');
    await schedulerTick(bot, { day: MONDAY, hour: 20 });
    assert.ok(read > 0);
    assert.deepEqual(table.map((r) => [r.job, r.day, r.status]), [['data_health', MONDAY, 'ok']]);
    table = []; // as without a database: the memory holds the day
    await schedulerTick(bot, { day: MONDAY, hour: 21 });
    assert.equal(table.length, 0);
    await schedulerTick(bot, { day: '2026-12-29', hour: 23 });
    assert.deepEqual(table.map((r) => r.day), ['2026-12-29'], 'the next night, also when its hour was missed');
    // Something to report: the night is on record once one admin has it.
    sheets.readRange = async (sheet) => (sheet === 'Inventory' ? [['8801', '', '', '44200', '1', '1', '30', 'sold', 'Lagos', '1450', '2026-07-01', 'Nobody Known', '2026-07-05']] : []);
    for (const [refused, nightsOnRecord] of [[null, 0], [['777'], 1]]) {
      database();
      _forgetRunDay();
      req('repositories/inventoryRepository').invalidateCache();
      await schedulerTick(refusing(refused), { day: MONDAY, hour: 20 });
      assert.equal(table.length, nightsOnRecord);
    }
    assert.ok(table[0].detail.findings > 0);
  } finally { sheets.readRange = orig; }
});

test('the Monday cold-customer alert (server.js): once a Monday across a restart', async () => {
  const fs = require('fs');
  const vm = require('vm');
  const text = fs.readFileSync(path.join(SRC, '..', 'server.js'), 'utf8');
  const code = text.slice(text.indexOf("let lastColdAlertDay = ''"), text.indexOf('const PORT = config.port;'));
  /** server.js's own function, from a fresh start. */
  const start = (bot) => {
    const parts = {
      './src/services/reminderPolicy': { hoursForAdmin: async () => 6 },
      './src/services/dailyRun': dailyRun,
      './src/repositories/inventoryRepository': { getAll: async () => [{ status: 'sold', soldTo: 'Buyer One', soldDate: '2026-10-01' }] },
      './src/repositories/customersRepository': { getAll: async () => [{ name: 'Buyer One', status: 'Active' }] },
    };
    const ctx = vm.createContext({
      bot, config: { access: { adminIds: ['777', '888'] } }, logger: { info() {}, warn() {}, error() {} },
      todayInLagos: () => MONDAY, lagosDayPlus: () => '2026-11-28', require: (p) => parts[p],
    });
    vm.runInContext(`${code}\nthis.run = checkColdCustomerAlerts;`, ctx);
    return ctx.run;
  };
  database();
  await start(refusing())();
  assert.deepEqual(table, [], 'nobody reached');
  const bot = createFakeBot();
  const run = start(bot);
  await run(); await run();
  assert.equal(sentTo(bot), 2);
  assert.deepEqual(table.map((r) => [r.job, r.day]), [['cold_customers', MONDAY]]);
  await start(bot)();
  assert.equal(sentTo(bot), 2, 'nothing a second time');
});
