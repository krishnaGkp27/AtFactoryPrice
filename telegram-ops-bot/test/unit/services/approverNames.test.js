'use strict';

/**
 * APR-NAME (owner, 19-Dec-2026: "all these approvals being approved by a user
 * whose number is shown, but there is no name for that").
 *
 * The fault: the approval executor has no bot. It looked the approving admin
 * up first, found no row on the Users sheet, and the bare id went into a
 * ten-minute cache. The card built a moment later WITH the bot was served
 * that cached id and never reached Telegram.
 *
 * Pinned here:
 *  - where a name comes from (Users sheet, PendingUsers, Telegram, nowhere);
 *  - a "no name" found WITHOUT Telegram never answers a caller who can ask it;
 *  - an approver is the Users name alone, else "<name> (<id>)", else the id;
 *  - the executor's stamp uses the bot bound at boot;
 *  - a stored bare number, alone or inside a pair, is looked up again when shown;
 *  - a Telegram that does not answer holds nothing up.
 *
 * Every id here is made up.
 */

process.env.ADMIN_IDS = '777,8794000000';
process.env.EMPLOYEE_IDS = '888';

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');

const SRC = path.join(__dirname, '../../../src');
const usersRepository = require(path.join(SRC, 'repositories/usersRepository'));
const pendingUsersRepository = require(path.join(SRC, 'repositories/pendingUsersRepository'));
const approvalCards = require(path.join(SRC, 'services/approvalCards'));
const approverStamp = require(path.join(SRC, 'services/approverStamp'));
const adminNotice = require(path.join(SRC, 'services/adminNotice'));
const approvalProgress = require(path.join(SRC, 'services/approvalProgress'));

const KRISHNA = '777';          // on the Users sheet
const MUSA = '8794000000';      // an admin with no row anywhere
const WAITING = '5550001111';   // only on the PendingUsers sheet
const NOBODY = '4040404040';    // known to nothing

let usersReads = 0;
let pendingReads = 0;
let usersFail = false;
let pendingFail = false;
usersRepository.findByUserId = async (id) => {
  usersReads += 1;
  if (usersFail) throw new Error('Users sheet unreadable');
  return String(id) === KRISHNA ? { user_id: KRISHNA, name: 'Krishna' } : null;
};
pendingUsersRepository.getAll = async () => {
  pendingReads += 1;
  if (pendingFail) throw new Error('PendingUsers sheet unreadable');
  return [{ telegram_id: WAITING, first_name: 'Dika', last_name: '', username: 'dika_cje' }];
};

/** A bot that knows one profile, and counts how often it is asked. */
function telegram(profiles = { [MUSA]: { first_name: 'Musa', last_name: 'K' } }) {
  const bot = { asked: [] };
  bot.getChat = async (id) => {
    bot.asked.push(String(id));
    const p = profiles[String(id)];
    if (!p) throw new Error('chat not found');
    return p;
  };
  return bot;
}

function reset() {
  approvalCards._resetNameCacheForTests();
  approvalCards._setNameAskMsForTests();
  adminNotice.bind(null);
  usersReads = 0;
  pendingReads = 0;
  usersFail = false;
  pendingFail = false;
}

/** Run `fn` with the clock moved `ms` ahead. */
async function later(ms, fn) {
  const real = Date.now;
  Date.now = () => real() + ms;
  try { return await fn(); } finally { Date.now = real; }
}

// ───────────────────────── where a name comes from ─────────────────────────

test('lookupUser says where a name comes from', async () => {
  reset();
  const bot = telegram();
  assert.deepEqual(await approvalCards.lookupUser(KRISHNA, bot), { id: KRISHNA, name: 'Krishna', source: 'users' });
  assert.deepEqual(await approvalCards.lookupUser(WAITING, bot), { id: WAITING, name: 'Dika', source: 'pending' });
  assert.deepEqual(await approvalCards.lookupUser(MUSA, bot), { id: MUSA, name: 'Musa K', source: 'telegram' });
  assert.deepEqual(await approvalCards.lookupUser(NOBODY, bot), { id: NOBODY, name: '', source: 'none' });
  assert.deepEqual(await approvalCards.lookupUser('', bot), { id: '', name: '', source: 'none' });
  assert.deepEqual(await approvalCards.lookupUser(null, bot), { id: '', name: '', source: 'none' });
  assert.deepEqual(bot.asked, [MUSA, NOBODY], 'Telegram is asked only for a person the sheets do not name');
});

test('the Users sheet wins over the profile name, and a number is accepted as an id', async () => {
  reset();
  const bot = telegram({ [KRISHNA]: { first_name: 'Somebody', last_name: 'Else' } });
  assert.deepEqual(await approvalCards.lookupUser(777, bot), { id: KRISHNA, name: 'Krishna', source: 'users' });
  assert.deepEqual(bot.asked, []);
});

test('a profile with no first or last name gives the @username; an empty profile gives no name', async () => {
  reset();
  const bot = telegram({ [MUSA]: { username: 'musa_k' }, [NOBODY]: {} });
  assert.deepEqual(await approvalCards.lookupUser(MUSA, bot), { id: MUSA, name: '@musa_k', source: 'telegram' });
  assert.deepEqual(await approvalCards.lookupUser(NOBODY, bot), { id: NOBODY, name: '', source: 'none' });
});

test('a PendingUsers row with no first or last name gives the @username', async () => {
  reset();
  const real = pendingUsersRepository.getAll;
  pendingUsersRepository.getAll = async () => [{ telegram_id: WAITING, first_name: '', last_name: '', username: 'dika_cje' }];
  try {
    assert.deepEqual(await approvalCards.lookupUser(WAITING), { id: WAITING, name: '@dika_cje', source: 'pending' });
  } finally {
    pendingUsersRepository.getAll = real;
  }
});

// ───────────────────────── the fault of 19-Dec-2026 ─────────────────────────

test('THE FAULT: a "no name" found without Telegram never answers a caller who can ask Telegram', async () => {
  reset();
  // The executor first: no bot.
  assert.deepEqual(await approvalCards.lookupUser(MUSA), { id: MUSA, name: '', source: 'none' });
  // The card a moment later, with the bot: before the fix this was the cached number.
  const bot = telegram();
  assert.deepEqual(await approvalCards.lookupUser(MUSA, bot), { id: MUSA, name: 'Musa K', source: 'telegram' });
  assert.deepEqual(bot.asked, [MUSA]);
  // And once Telegram has answered, a caller WITHOUT a bot is served the name too.
  assert.deepEqual(await approvalCards.lookupUser(MUSA), { id: MUSA, name: 'Musa K', source: 'telegram' });
});

test('a "no name" found without Telegram IS kept for callers who cannot ask either', async () => {
  reset();
  await approvalCards.lookupUser(MUSA);
  await approvalCards.lookupUser(MUSA);
  assert.equal(usersReads, 1, 'the sheets are not read again for the same answer');
  assert.equal(pendingReads, 1);
});

test('a name that was found is kept ten minutes, whoever asks', async () => {
  reset();
  const bot = telegram();
  await approvalCards.lookupUser(MUSA, bot);
  await approvalCards.lookupUser(MUSA, bot);
  await approvalCards.lookupUser(KRISHNA, bot);
  await approvalCards.lookupUser(KRISHNA);
  assert.deepEqual(bot.asked, [MUSA]);
  assert.equal(usersReads, 2, 'one read per person');
  await later(9 * 60 * 1000, async () => {
    await approvalCards.lookupUser(MUSA, bot);
    assert.deepEqual(bot.asked, [MUSA], 'still kept after nine minutes');
  });
  await later(11 * 60 * 1000, async () => {
    await approvalCards.lookupUser(MUSA, bot);
    assert.deepEqual(bot.asked, [MUSA, MUSA], 'asked again after ten');
  });
});

test('a "no name" that Telegram itself gave is believed for one minute only', async () => {
  reset();
  const bot = telegram({});
  assert.equal((await approvalCards.lookupUser(MUSA, bot)).source, 'none');
  await approvalCards.lookupUser(MUSA, bot);
  assert.deepEqual(bot.asked, [MUSA], 'not asked on every card');
  await later(30 * 1000, async () => {
    await approvalCards.lookupUser(MUSA, bot);
    assert.deepEqual(bot.asked, [MUSA], 'still believed after thirty seconds');
  });
  await later(61 * 1000, async () => {
    await approvalCards.lookupUser(MUSA, bot);
    assert.deepEqual(bot.asked, [MUSA, MUSA], 'asked again after a minute');
  });
});

test('an id that is not a Telegram id is never put to Telegram', async () => {
  reset();
  const bot = telegram();
  for (const id of ['drive-import', 'system', 'user_12', '12345678901234567', '-100123']) {
    assert.deepEqual(await approvalCards.lookupUser(id, bot), { id, name: '', source: 'none' }, id);
  }
  assert.deepEqual(bot.asked, []);
});

test('a bot with no getChat is no bot: nothing is asked and nothing throws', async () => {
  reset();
  assert.deepEqual(await approvalCards.lookupUser(MUSA, {}), { id: MUSA, name: '', source: 'none' });
  assert.deepEqual(await approvalCards.lookupUser(MUSA, { getChat: 'yes' }), { id: MUSA, name: '', source: 'none' });
});

// ───────────────────────── one lookup at a time ─────────────────────────

test('eight rows that name one person ask the sheets and Telegram once', async () => {
  reset();
  const bot = telegram();
  const all = await Promise.all(Array.from({ length: 8 }, () => approvalCards.lookupUser(MUSA, bot)));
  for (const who of all) assert.deepEqual(who, { id: MUSA, name: 'Musa K', source: 'telegram' });
  assert.equal(usersReads, 1);
  assert.equal(pendingReads, 1);
  assert.deepEqual(bot.asked, [MUSA]);
});

test('a lookup without a bot does not stand in for one that can ask Telegram', async () => {
  reset();
  const bot = telegram();
  const [without, withBot] = await Promise.all([approvalCards.lookupUser(MUSA), approvalCards.lookupUser(MUSA, bot)]);
  assert.equal(without.source, 'none');
  assert.deepEqual(withBot, { id: MUSA, name: 'Musa K', source: 'telegram' });
});

test('PendingUsers is read once for a screen that names several unknown people', async () => {
  reset();
  await Promise.all([NOBODY, '4040404041', '4040404042', WAITING].map((id) => approvalCards.lookupUser(id)));
  assert.equal(pendingReads, 1);
  await later(6000, async () => {
    await approvalCards.lookupUser('4040404043');
    assert.equal(pendingReads, 2, 'and read again a few seconds later');
  });
});

test('a PendingUsers read that failed is not kept: the next lookup reads again', async () => {
  reset();
  pendingFail = true;
  assert.deepEqual(await approvalCards.lookupUser(WAITING), { id: WAITING, name: '', source: 'none' });
  pendingFail = false;
  approvalCards._resetNameCacheForTests(); // only the name cache stands between the two reads
  pendingReads = 0;
  assert.deepEqual(await approvalCards.lookupUser(WAITING), { id: WAITING, name: 'Dika', source: 'pending' });
  assert.equal(pendingReads, 1);
});

test('a failed PendingUsers read is dropped from the short memo at once', async () => {
  reset();
  pendingFail = true;
  await approvalCards.lookupUser(NOBODY);
  pendingFail = false;
  // Another person, so the name cache does not answer: the memo must not hold the failure.
  assert.deepEqual(await approvalCards.lookupUser(WAITING), { id: WAITING, name: 'Dika', source: 'pending' });
});

test('a sheet that cannot be read is passed over: the next source answers', async () => {
  reset();
  usersFail = true;
  pendingFail = true;
  const bot = telegram({ [KRISHNA]: { first_name: 'Krish' } });
  assert.deepEqual(await approvalCards.lookupUser(KRISHNA, bot), { id: KRISHNA, name: 'Krish', source: 'telegram' });
  assert.deepEqual(await approvalCards.lookupUser(NOBODY, bot), { id: NOBODY, name: '', source: 'none' });
});

// ───────────────────────── how a name is printed ─────────────────────────

test('approverText: the sheet name alone, a Telegram or PendingUsers name with the number, else the number', () => {
  assert.equal(approvalCards.approverText({ id: KRISHNA, name: 'Krishna', source: 'users' }), 'Krishna');
  assert.equal(approvalCards.approverText({ id: MUSA, name: 'Musa K', source: 'telegram' }), `Musa K (${MUSA})`);
  assert.equal(approvalCards.approverText({ id: WAITING, name: 'Dika', source: 'pending' }), `Dika (${WAITING})`);
  assert.equal(approvalCards.approverText({ id: NOBODY, name: '', source: 'none' }), NOBODY);
  assert.equal(approvalCards.approverText({ id: '', name: '', source: 'none' }), '');
  assert.equal(approvalCards.approverText(null), '');
});

test('resolveUserLabel: the plain form is what it always was; the approver form carries the number', async () => {
  reset();
  const bot = telegram();
  assert.equal(await approvalCards.resolveUserLabel(KRISHNA, bot), 'Krishna');
  assert.equal(await approvalCards.resolveUserLabel(MUSA, bot), 'Musa K');
  assert.equal(await approvalCards.resolveUserLabel(NOBODY, bot), NOBODY);
  assert.equal(await approvalCards.resolveUserLabel('', bot), 'Unknown');
  assert.equal(await approvalCards.resolveUserLabel(null), 'Unknown');
  assert.equal(await approvalCards.resolveUserLabel(KRISHNA, bot, { approver: true }), 'Krishna');
  assert.equal(await approvalCards.resolveUserLabel(MUSA, bot, { approver: true }), `Musa K (${MUSA})`);
  assert.equal(await approvalCards.resolveUserLabel(WAITING, bot, { approver: true }), `Dika (${WAITING})`);
  assert.equal(await approvalCards.resolveUserLabel(NOBODY, bot, { approver: true }), NOBODY);
  assert.equal(await approvalCards.resolveUserLabel('', bot, { approver: true }), 'Unknown');
  // only `approver: true` asks for the approver form
  assert.equal(await approvalCards.resolveUserLabel(MUSA, bot, {}), 'Musa K');
  assert.equal(await approvalCards.resolveUserLabel(WAITING, bot, { approver: false }), 'Dika');
});

// ───────────────────────── a Telegram that does not answer ─────────────────────────

test('lookupUser does not wait for a Telegram that does not answer: the number, and asked again soon', async () => {
  reset();
  approvalCards._setNameAskMsForTests(40);
  try {
    const silent = { asked: 0 };
    silent.getChat = () => { silent.asked += 1; return new Promise(() => {}); }; // never answers
    const started = Date.now();
    const who = await approvalCards.lookupUser(MUSA, silent);
    assert.deepEqual(who, { id: MUSA, name: '', source: 'none' });
    assert.ok(Date.now() - started < 1500, 'the lookup came back without waiting for Telegram');
    assert.equal(await approvalCards.resolveUserLabel(MUSA, silent, { approver: true }), MUSA, 'the number is printed');
    assert.equal(silent.asked, 1, 'the miss is believed for a minute: Telegram is not asked on every card');
    // The executor's stamp goes through the same lookup: it is never held up either.
    adminNotice.bind(silent);
    approvalCards._resetNameCacheForTests();
    const t2 = Date.now();
    assert.equal(await approverStamp.labelFor({ actionJSON: {}, actorId: MUSA }), MUSA);
    assert.ok(Date.now() - t2 < 1500);
  } finally {
    approvalCards._setNameAskMsForTests();
    adminNotice.bind(null);
  }
});

test('lookupUser: a Telegram answer that arrives late, after the wait, harms nothing', async () => {
  reset();
  approvalCards._setNameAskMsForTests(20);
  try {
    let release;
    const slow = { getChat: () => new Promise((resolve, reject) => { release = { resolve, reject }; }) };
    assert.deepEqual(await approvalCards.lookupUser(MUSA, slow), { id: MUSA, name: '', source: 'none' });
    release.reject(new Error('ETIMEDOUT')); // must not become an unhandled rejection
    await new Promise((r) => setTimeout(r, 5));
  } finally {
    approvalCards._setNameAskMsForTests();
  }
});

test('the real wait for Telegram is three seconds, and the test hook restores it', () => {
  assert.equal(approvalCards._setNameAskMsForTests(), 3000, 'the wait the bot runs with');
  assert.equal(approvalCards._setNameAskMsForTests(5), 5);
  assert.equal(approvalCards._setNameAskMsForTests(), 3000, 'no argument puts the real wait back');
  assert.equal(approvalCards._setNameAskMsForTests(0), 3000, 'not a wait: the real one');
  assert.equal(approvalCards._setNameAskMsForTests(-3), 3000);
  assert.equal(approvalCards._setNameAskMsForTests('abc'), 3000);
});

test('two lookups of one id at once: a slower one without a bot never hides the name the other found', async () => {
  reset();
  const bot = telegram();
  const realFind = usersRepository.findByUserId;
  let release;
  let first = true;
  // the first Users read (the lookup WITHOUT a bot) is held; later reads answer at once
  usersRepository.findByUserId = async (id) => {
    if (first) { first = false; await new Promise((r) => { release = r; }); return null; }
    return realFind(id);
  };
  try {
    const slow = approvalCards.lookupUser(MUSA);
    await new Promise((r) => setImmediate(r));
    assert.deepEqual(await approvalCards.lookupUser(MUSA, bot), { id: MUSA, name: 'Musa K', source: 'telegram' });
    release();
    assert.deepEqual(await slow, { id: MUSA, name: 'Musa K', source: 'telegram' }, 'the slower lookup answers with what is known by now');
    assert.deepEqual(await approvalCards.lookupUser(MUSA), { id: MUSA, name: 'Musa K', source: 'telegram' },
      'and the name is still there for a caller without a bot');
    assert.deepEqual(bot.asked, [MUSA], 'Telegram was asked once in all');
  } finally {
    usersRepository.findByUserId = realFind;
  }
});

test('two lookups at once: a slower one without a bot does not wipe out a "no name" that Telegram gave', async () => {
  reset();
  const bot = telegram();
  const realFind = usersRepository.findByUserId;
  let release;
  let first = true;
  usersRepository.findByUserId = async (id) => {
    if (first) { first = false; await new Promise((r) => { release = r; }); return null; }
    return realFind(id);
  };
  try {
    const slow = approvalCards.lookupUser(NOBODY);
    await new Promise((r) => setImmediate(r));
    assert.deepEqual(await approvalCards.lookupUser(NOBODY, bot), { id: NOBODY, name: '', source: 'none' });
    release();
    assert.deepEqual(await slow, { id: NOBODY, name: '', source: 'none' });
    await approvalCards.lookupUser(NOBODY, bot);
    assert.deepEqual(bot.asked, [NOBODY], 'within the minute Telegram is not asked again');
  } finally {
    usersRepository.findByUserId = realFind;
  }
});

test('a "no name" found without a bot still replaces an entry that has lapsed', async () => {
  reset();
  const bot = telegram();
  assert.deepEqual(await approvalCards.lookupUser(MUSA, bot), { id: MUSA, name: 'Musa K', source: 'telegram' });
  // eleven minutes on, a caller without a bot finds nothing: the old name is not served for ever
  await later(11 * 60 * 1000, async () => {
    assert.deepEqual(await approvalCards.lookupUser(MUSA), { id: MUSA, name: '', source: 'none' });
  });
});

// ───────────────────────── the stamp (approverStamp) ─────────────────────────

test('nameOf: the executor has no bot of its own, so the bot bound at boot is asked', async () => {
  reset();
  assert.equal(await approverStamp.nameOf(MUSA), MUSA, 'nothing bound: the number');
  approvalCards._resetNameCacheForTests();
  const bot = telegram();
  adminNotice.bind(bot);
  try {
    assert.equal(await approverStamp.nameOf(MUSA), `Musa K (${MUSA})`);
    assert.equal(await approverStamp.nameOf(KRISHNA), 'Krishna');
    assert.equal(await approverStamp.nameOf(MUSA, undefined, { plain: true }), 'Musa K');
    assert.equal(await approverStamp.nameOf(''), '');
    assert.equal(await approverStamp.nameOf(null), '');
    assert.equal(await approverStamp.nameOf(`  ${MUSA} `), `Musa K (${MUSA})`, 'the id is trimmed');
  } finally {
    adminNotice.bind(null);
  }
});

test('botFor: a bot the caller passed wins; else the bound one; else none', () => {
  reset();
  const { botFor } = approverStamp._internals;
  const mine = telegram();
  const bound = telegram();
  assert.equal(botFor(mine), mine);
  assert.equal(botFor(undefined), null);
  const noAsk = { sendMessage() {} };
  assert.equal(botFor(noAsk), noAsk, 'with nothing bound the caller\'s own object is handed on');
  adminNotice.bind(bound);
  try {
    assert.equal(botFor(mine), mine);
    assert.equal(botFor(undefined), bound);
    assert.equal(botFor(noAsk), bound, 'a bot that cannot ask Telegram gives way to the bound one');
    adminNotice.bind({ sendMessage() {} });
    assert.equal(botFor(undefined), null, 'a bound bot that cannot ask Telegram is not used');
  } finally {
    adminNotice.bind(null);
  }
});

test('nameOf never throws: a lookup that fails gives the number', async () => {
  reset();
  const real = approvalCards.resolveUserLabel;
  approvalCards.resolveUserLabel = async () => { throw new Error('boom'); };
  try {
    assert.equal(await approverStamp.nameOf(MUSA), MUSA);
  } finally {
    approvalCards.resolveUserLabel = real;
  }
  approvalCards.resolveUserLabel = async () => 'Unknown';
  try {
    assert.equal(await approverStamp.nameOf(MUSA), MUSA, '"Unknown" is never stamped: the number is');
  } finally {
    approvalCards.resolveUserLabel = real;
  }
});

test('labelFor: every approver by name, joined as the Approver cell joins them', async () => {
  reset();
  const bot = telegram();
  assert.equal(await approverStamp.labelFor({ actorId: MUSA, bot }), `Musa K (${MUSA})`);
  assert.equal(await approverStamp.labelFor({ actionJSON: { approvals: [KRISHNA] }, actorId: MUSA, bot }), `Krishna + Musa K (${MUSA})`);
  assert.equal(await approverStamp.labelFor({ actionJSON: { approvals: [MUSA] }, actorId: KRISHNA, bot }), `Musa K (${MUSA}) + Krishna`);
  assert.equal(await approverStamp.labelFor({ actorId: MUSA, bot, plain: true }), 'Musa K');
  assert.equal(await approverStamp.labelFor({ actorId: null, bot }), '');
  assert.equal(await approverStamp.labelFor({ actorId: 'system', bot }), '');
  assert.equal(await approverStamp.labelFor(), '');
});

test('labelFor: a transfer names its releasing admin; a decline names the person who closed it too', async () => {
  reset();
  const bot = telegram();
  const aj = { action: 'transfer_stock', approvedBy: MUSA };
  assert.equal(await approverStamp.labelFor({ actionJSON: aj, actorId: '888', bot }), `Musa K (${MUSA})`);
  assert.equal(await approverStamp.labelFor({ actionJSON: aj, actorId: KRISHNA, bot, actorAlways: true }), `Musa K (${MUSA}) + Krishna`);
  assert.equal(await approverStamp.labelFor({ actionJSON: { action: 'transfer_stock' }, actorId: KRISHNA, bot, actorAlways: true }), 'Krishna');
  const supply = { action: 'supply_request', approvedByAdmin: { user_id: MUSA } };
  assert.equal(await approverStamp.labelFor({ actionJSON: supply, actorId: '888', bot }), `Musa K (${MUSA})`);
});

test('labelFor uses the bound bot when the caller has none (the executor), and never throws', async () => {
  reset();
  adminNotice.bind(telegram());
  try {
    assert.equal(await approverStamp.labelFor({ actionJSON: { approvals: [KRISHNA] }, actorId: MUSA }), `Krishna + Musa K (${MUSA})`);
  } finally {
    adminNotice.bind(null);
  }
  const real = approvalCards.resolveUserLabel;
  approvalCards.resolveUserLabel = async () => { throw new Error('boom'); };
  try {
    assert.equal(await approverStamp.labelFor({ actionJSON: { approvals: [KRISHNA] }, actorId: MUSA }), `${KRISHNA} + ${MUSA}`);
  } finally {
    approvalCards.resolveUserLabel = real;
  }
});

// ───────────────────────── stored records, shown now ─────────────────────────

test('displayLabel: a stored bare number is looked up again, alone or inside a pair', async () => {
  reset();
  const bot = telegram();
  assert.equal(await approverStamp.displayLabel(MUSA, bot), `Musa K (${MUSA})`);
  assert.equal(await approverStamp.displayLabel(`Krishna + ${MUSA}`, bot), `Krishna + Musa K (${MUSA})`);
  assert.equal(await approverStamp.displayLabel(`${MUSA} + Krishna`, bot), `Musa K (${MUSA}) + Krishna`);
  assert.equal(await approverStamp.displayLabel(`Krishna ‖ ${MUSA}`, bot), `Krishna ‖ Musa K (${MUSA})`, 'a payment row joins with ‖ and keeps it');
  assert.equal(await approverStamp.displayLabel(`${MUSA} ‖ ${KRISHNA}777`, bot), `Musa K (${MUSA}) ‖ ${KRISHNA}777`, 'a number nobody knows stays a number');
  assert.equal(await approverStamp.displayLabel(`${MUSA} + ${MUSA}`, bot), `Musa K (${MUSA}) + Musa K (${MUSA})`);
});

test('displayLabel: anything that is not a bare number comes back exactly as stored', async () => {
  reset();
  const bot = telegram();
  for (const stored of ['Krishna', 'Krishna + Emin', `Musa K (${MUSA})`, `Krishna + Musa K (${MUSA})`, 'Abdul 2', 'R-4F72', '', '1234',
    `Musa ${MUSA}`, `${MUSA}.`, ` ${MUSA}x`]) {
    assert.equal(await approverStamp.displayLabel(stored, bot), stored, JSON.stringify(stored));
  }
  assert.equal(await approverStamp.displayLabel(null, bot), '');
  assert.equal(await approverStamp.displayLabel(undefined, bot), '');
  assert.deepEqual(bot.asked, [], 'and Telegram was asked nothing');
});

test('displayLabel: a number with a Users row shows the sheet name; spaces around a part do not hide it', async () => {
  reset();
  const bot = telegram();
  assert.equal(await approverStamp.displayLabel('77777', bot), '77777', 'five digits nobody knows');
  const real = usersRepository.findByUserId;
  usersRepository.findByUserId = async (id) => ({ 5550002222: { user_id: '5550002222', name: 'Zara' }, 12345: { user_id: '12345', name: 'Old Admin' } }[String(id)] || null);
  try {
    assert.equal(await approverStamp.displayLabel('5550002222', bot), 'Zara');
    assert.equal(await approverStamp.displayLabel(' 5550002222 ', bot), 'Zara');
    // the shortest id that is looked up has five digits (an old Telegram account)
    assert.equal(await approverStamp.displayLabel('12345', bot), 'Old Admin');
    assert.equal(await approverStamp.displayLabel('Musa + 12345', bot), 'Musa + Old Admin');
  } finally {
    usersRepository.findByUserId = real;
  }
});

test('displayLabel never throws, and uses the bound bot when it is handed none', async () => {
  reset();
  adminNotice.bind(telegram());
  try {
    assert.equal(await approverStamp.displayLabel(MUSA), `Musa K (${MUSA})`);
  } finally {
    adminNotice.bind(null);
  }
  const real = approvalCards.resolveUserLabel;
  approvalCards.resolveUserLabel = async () => { throw new Error('boom'); };
  try {
    assert.equal(await approverStamp.displayLabel(`Krishna + ${MUSA}`), `Krishna + ${MUSA}`);
  } finally {
    approvalCards.resolveUserLabel = real;
  }
});

test('refreshTrail: a signer with no name, or with the number as its name, is looked up again', async () => {
  reset();
  const bot = telegram();
  const trail = approvalProgress.trailOf({ signoffs: [
    { id: KRISHNA, name: 'Krishna', at: '2026-12-19T08:26:00.000Z' },
    { id: MUSA, name: MUSA, at: '2026-12-19T08:27:00.000Z' },
    { id: MUSA, name: '', at: '2026-12-19T08:28:00.000Z' },
    { id: WAITING, name: 'An old name', at: '' },
    { id: '', name: '', at: '' },
  ] });
  const out = await approverStamp.refreshTrail(trail, bot);
  assert.equal(out, trail, 'the same array, changed in place');
  assert.deepEqual(trail.map((s) => s.name), ['Krishna', `Musa K (${MUSA})`, `Musa K (${MUSA})`, 'An old name', '']);
  assert.equal(trail[1].at, '2026-12-19T08:27:00.000Z', 'nothing else on a signature is touched');
});

test('refreshTrail: bare approvals (rows signed before names were kept) get names; odd input is handed back', async () => {
  reset();
  const bot = telegram();
  const trail = approvalProgress.trailOf({ approvals: [KRISHNA, MUSA, NOBODY] });
  await approverStamp.refreshTrail(trail, bot);
  assert.deepEqual(trail.map((s) => s.name), ['Krishna', `Musa K (${MUSA})`, NOBODY]);
  assert.equal(await approverStamp.refreshTrail(null, bot), null);
  assert.equal(await approverStamp.refreshTrail('x', bot), 'x');
  const odd = [null, 7, { name: 'no id' }];
  assert.deepEqual(await approverStamp.refreshTrail(odd, bot), [null, 7, { name: 'no id' }]);
});

test('refreshTrail never throws: a signer whose lookup fails keeps the number', async () => {
  reset();
  const real = approvalCards.resolveUserLabel;
  approvalCards.resolveUserLabel = async () => { throw new Error('boom'); };
  try {
    const trail = [{ id: MUSA, name: '', at: '' }];
    await approverStamp.refreshTrail(trail);
    assert.equal(trail[0].name, MUSA);
  } finally {
    approvalCards.resolveUserLabel = real;
  }
});

// ───────────────────────── the payment row's pair ─────────────────────────

test('a payment row\'s approver pair: one name per approver, joined with ‖', async () => {
  reset();
  adminNotice.bind(telegram());
  try {
    const { paymentApproverPair } = require(path.join(SRC, 'services/inventoryService'))._internals;
    assert.equal(await paymentApproverPair({ approvals: [KRISHNA] }, MUSA), `Krishna ‖ Musa K (${MUSA})`);
    assert.equal(await paymentApproverPair({}, KRISHNA), 'Krishna');
    assert.equal(await paymentApproverPair({}, ''), '');
    assert.equal(await paymentApproverPair(null, MUSA), `Musa K (${MUSA})`);
  } finally {
    adminNotice.bind(null);
  }
});

test('a profile name that holds " + " is not cut in two on the payment row', async () => {
  reset();
  adminNotice.bind(telegram({ [MUSA]: { first_name: 'Musa + Sons' } }));
  try {
    const { paymentApproverPair } = require(path.join(SRC, 'services/inventoryService'))._internals;
    assert.equal(await paymentApproverPair({ approvals: [KRISHNA] }, MUSA), `Krishna ‖ Musa + Sons (${MUSA})`);
  } finally {
    adminNotice.bind(null);
  }
});

// ───────────────────────── review points ─────────────────────────

test('a sixteen-digit Telegram id is asked about, and a stored one is looked up again', async () => {
  reset();
  const LONG = '4503599627370495'; // 52 bits: the largest id Telegram promises
  const bot = telegram({ [LONG]: { first_name: 'Far', last_name: 'Id' } });
  assert.deepEqual(await approvalCards.lookupUser(LONG, bot), { id: LONG, name: 'Far Id', source: 'telegram' });
  assert.equal(await approverStamp.displayLabel(LONG, bot), `Far Id (${LONG})`);
  assert.equal(await approverStamp.displayLabel(`Krishna + ${LONG}`, bot), `Krishna + Far Id (${LONG})`);
  assert.equal(await approverStamp.displayLabel('45035996273704950', bot), '45035996273704950', 'seventeen digits is no Telegram id');
  assert.equal(await approverStamp.displayLabel('1234', bot), '1234', 'four digits is not looked up either');
});

test('labelFor plain: a person who is not an approver is named as on every other card', async () => {
  reset();
  const bot = telegram();
  assert.equal(await approverStamp.labelFor({ actorId: WAITING, bot }), `Dika (${WAITING})`, 'an approver carries the number');
  assert.equal(await approverStamp.labelFor({ actorId: WAITING, bot, plain: true }), 'Dika', 'a requester does not');
  assert.equal(await approverStamp.labelFor({ actorId: MUSA, bot, plain: true }), 'Musa K');
  assert.equal(await approverStamp.labelFor({ actorId: KRISHNA, bot, plain: true }), 'Krishna');
  assert.equal(await approverStamp.nameOf(NOBODY, bot, { plain: true }), NOBODY, 'nobody: the number, either way');
});
