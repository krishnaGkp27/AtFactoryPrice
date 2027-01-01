'use strict';

/**
 * TAG-1 — 🏪 Tag a Shop when something goes wrong, the five-minute tick, and the privacy of a
 * position (specs/TAG-1_SHOP_TAG.md, sections 4, 7 and 11; BUSINESS_RULES 30).
 *
 * The REAL controller over fake sheets and the repository's in-memory twin. The clock stands still
 * (a Monday, 08:05 in Lagos: before the tick's morning window) until a test moves it, so every card
 * is asserted word for word.
 */

process.env.ADMIN_IDS = '777,888';
process.env.EMPLOYEE_IDS = '4242,4343';
process.env.ANALYTICS_ENABLED = '1'; // the usage events are captured in the privacy tests only

const path = require('path');
const util = require('util');
const test = require('node:test');
const assert = require('node:assert/strict');
const { createFakeBot } = require('../helpers/fakeBot');
const { createFakeSheets } = require('../helpers/fakeSheets');
const { installFakeSheets, installFakeIntent, loadController, SRC } = require('../helpers/controllerHarness');

const MIN = 60000;
const DAY = 24 * 60 * MIN;
const lagos = (day, time) => Date.parse(`${day}T${time}:00+01:00`);
const MONDAY = lagos('2027-01-04', '08:05');
let clock = MONDAY;
Date.now = () => clock;
const later = (ms) => { clock += ms; };

/* ── the sheets, the controller, the store ── */

const person = (id, name, role, dept, store) => [id, name, role, '', 'basic', 'active', '', dept, store, '', ''];
const customer = (id, name) => [id, name, '', '', 'Retail', 0, 0, 'COD', '', 'Active', '', '', '[]', 'Kano office', ''];
const seed = () => ({
  Users: [['user_id', 'name', 'role', 'branch', 'access_level', 'status', 'created_at', 'department', 'warehouses', 'manages', 'notification_prefs'],
    person('777', 'Krishna', 'admin', 'Admin', ''), person('888', 'Musa', 'admin', 'Admin', ''),
    person('4242', 'Abdul', 'employee', 'Sales', 'Kano office'), person('4343', 'Bala', 'marketer', 'Marketing', 'Kano office')],
  Departments: [['dept_id', 'dept_name', 'allowed_activities', 'status', 'created_at', 'parent_department', 'warehouses'], ['D1', 'Sales', 'supply_request', 'active', '', '', '']],
  Customers: [['customer_id', 'name', 'phone', 'address', 'category', 'credit_limit', 'outstanding_balance', 'payment_terms', 'notes', 'status', 'created_at', 'updated_at', 'aliases', 'stores', 'first_sale_at'],
    customer('c1', 'Bello Fabrics'), customer('c2', 'Danjuma Stores')],
  Settings: [['Key', 'Value', 'UpdatedAt']],
});

const fake = createFakeSheets();
const refused = new Set(); // the tabs that Google Sheets refuses to read in this test
const readTab = fake.readRange.bind(fake);
fake.readRange = async (tab, range) => { if (refused.has(tab)) throw new Error('Quota exceeded'); return readTab(tab, range); };
installFakeSheets(fake);
installFakeIntent(() => ({ action: 'unknown', confidence: 0 }));
const controller = loadController();

const src = (rel) => require(path.join(SRC, rel));
const repo = src('repositories/shopTagsRepository');
const shopTags = src('services/shopTags');
const ticker = src('services/shopTagTick');
const snapshot = src('services/shopTagSheet');
const flow = src('flows/shopTagFlow');
const sessionStore = src('utils/sessionStore');
const SHEETS = { Users: src('repositories/usersRepository'), Customers: src('repositories/customersRepository'), Settings: src('repositories/settingsRepository') };

const ABDUL = '4242';
const BALA = '4343';
const KRISHNA = '777';
const MUSA = '888';
const PEOPLE = [ABDUL, BALA, KRISHNA, MUSA];

let bot;
let log = [];
let n = 0;

/** A tab that cannot be read (or can again), whatever was cached before. */
function unreadable(tab, yes = true) {
  if (yes) refused.add(tab); else refused.delete(tab);
  SHEETS[tab].invalidateCache();
}
const setting = (key, value) => { fake._store.get('Settings').push([key, String(value), '']); SHEETS.Settings.invalidateCache(); };

/* ── the phones ── */

/** The recording bot, with what is ON each phone (message id → text and buttons) and a way to make Telegram refuse. */
function makeBot() {
  const b = createFakeBot();
  const phones = new Map();
  const no = [];
  const of = (chat) => { const k = String(chat); if (!phones.has(k)) phones.set(k, new Map()); return phones.get(k); };
  const draw = (chat, id, text, o) => of(chat).set(id, { id, text, rows: (o && o.reply_markup && o.reply_markup.inline_keyboard) || [] });
  const wrap = (method, read, then) => {
    const real = b[method].bind(b);
    b[method] = async (...a) => {
      const c = read(...a);
      const r = no.find((x) => (x.method === '*' || x.method === method) && x.times > 0 && x.when(c));
      const refuse = () => { r.times -= 1; throw r.why instanceof Error ? r.why : new Error(r.why); };
      if (r && !r.landed) refuse();
      const out = await real(...a);
      then(c, out);
      if (r) refuse();
      return out;
    };
  };
  wrap('sendMessage', (chat, text, o) => ({ chat: String(chat), text, o }), (c, m) => draw(c.chat, m.message_id, c.text, c.o));
  wrap('sendLocation', (chat) => ({ chat: String(chat), text: '<map>' }), (c, m) => draw(c.chat, m.message_id, c.text));
  wrap('editMessageText', (text, o) => ({ chat: String(o.chat_id), text, o, id: o.message_id }), (c) => draw(c.chat, c.id, c.text, c.o));
  wrap('deleteMessage', (chat, id) => ({ chat: String(chat), id, text: '' }), (c) => of(c.chat).delete(c.id));
  wrap('answerCallbackQuery', () => ({ text: '' }), () => {});
  /** Telegram refuses these calls; `landed` = the call goes through, and only its answer is lost. */
  b.refuse = (method, when = () => true, { times = Infinity, why = 'ETELEGRAM: 403 Forbidden: bot was blocked by the user', landed = false } = {}) => no.push({ method, when, times, why, landed });
  b.allow = () => { no.length = 0; };
  b.on = (uid) => [...of(uid).values()];
  return b;
}

/** The newest message on a phone that carries this button. */
const button = (uid, label) => {
  for (const m of bot.on(uid).reverse()) { const hit = m.rows.flat().find((x) => x.text === label); if (hit) return { id: m.id, data: hit.callback_data }; }
  return assert.fail(`no button "${label}" on the phone of ${uid}:\n${bot.on(uid).map((m) => `${m.text} [${m.rows.flat().map((x) => x.text).join(' · ')}]`).join('\n')}`);
};
const press = (uid, { id, data }) => controller.handleCallbackQuery(bot, { id: `q${n += 1}`, data, from: { id: Number(uid) }, message: { chat: { id: Number(uid) }, message_id: id } });
const tap = (uid, label) => press(uid, button(uid, label));
const tile = (uid) => press(uid, { id: 500, data: 'act:tag_shop' });
const share = (uid, more = {}) => controller.handleLocationMessage(bot, {
  message_id: 7000 + (n += 1), date: Math.floor(clock / 1000), from: { id: Number(uid) }, chat: { id: Number(uid), type: 'private' },
  location: { latitude: 12.345678, longitude: 8.765432, horizontal_accuracy: 18 }, ...more,
});
const say = (uid, text) => controller.handleMessage(bot, { message_id: 7000 + (n += 1), text, from: { id: Number(uid), first_name: 'X' }, chat: { id: Number(uid), type: 'private' } });

const last = (uid) => bot.on(uid).at(-1);
const reads = (uid) => bot.on(uid).map((m) => m.text);
const sees = (uid, text) => assert.ok(reads(uid).includes(text), `${uid} does not read:\n${text}\n… but:\n${reads(uid).join('\n--\n')}`);
const labels = (m) => m.rows.map((r) => r.map((b) => b.text));
/** The texts that were sent to a person and start with `start`, also those no longer on the phone. */
const sent = (uid, start = '') => bot.calls.filter((c) => c.method === 'sendMessage' && String(c.args.chatId) === uid && c.args.text.startsWith(start)).map((c) => c.args.text);
const toasts = () => bot.calls.filter((c) => c.method === 'answerCallbackQuery' && c.args.opts && c.args.opts.text).map((c) => c.args.opts.text);
const NOT_WRITTEN = /That was not saved|othing was (changed|saved|sent|approved)\b/;
/** What a person read, on a card or in a toast, that says nothing was written. */
const denials = (words = NOT_WRITTEN) => [...bot.calls.filter((c) => /sendMessage|editMessageText/.test(c.method)).map((c) => c.args.text), ...toasts()]
  .filter((t) => words.test(t) && !t.startsWith('🗑'));
const row = (id) => repo._internals.rows().find((r) => r.id === id);
const statuses = () => repo._internals.rows().map((r) => `${r.id} ${r.status}`);
const tick = () => ticker.tick(bot, { now: new Date(clock) });
/** Past the two minutes a live send is given, and then twice: what is owed goes out, and only once. */
const ticks = async () => { later(3 * MIN); await tick(); await tick(); };

const print = (what) => util.inspect(what, { depth: null, maxArrayLength: null, maxStringLength: null, breakLength: Infinity });
const CONSOLE = Object.fromEntries(['log', 'info', 'warn', 'error', 'debug'].map((m) => [m, console[m]]));
test.before(() => { // every line the bot writes is kept, not printed; an object is kept whole, as the real console prints it
  for (const m of Object.keys(CONSOLE)) console[m] = (...a) => { log.push(a.map((x) => (typeof x === 'string' ? x : print(x))).join(' ')); };
});
test.after(() => { Object.assign(console, CONSOLE); snapshot._internals.reset(); ticker._reset(); });
const fresh = () => {
  clock = MONDAY;
  refused.clear();
  fake._store.clear();
  for (const [name, rows] of Object.entries(seed())) fake._store.set(name, rows);
  for (const r of Object.values(SHEETS)) r.invalidateCache();
  repo._internals.useMemory(true);
  repo._internals.reset();
  repo._internals.setNow(() => new Date(clock));
  for (const id of PEOPLE) sessionStore.clear(id);
  shopTags._internals.resetEnabled();
  ticker._reset();
  snapshot._internals.reset();
  shopTags._internals.resetMissed();
  for (const kept of [flow._internals.screen1, flow._internals.ended, ...Object.values(shopTags._internals.unsure)]) kept.clear();
  src('services/approvalCards')._resetNameCacheForTests();
  bot = makeBot();
  log = [];
};
test.beforeEach(fresh);

/* ── 1. every write: its answer is lost, it is refused, or what follows it is ── */

const NOT_SAVED = '⚠️ That was not saved. Tap again.';
const TYPE_AGAIN = '⚠️ That was not saved. Type it again.';
const NOT_AVAILABLE = '🏪 Tagging is not available right now. Try again in a few minutes.';
const WENT_WRONG = '⚠️ That did not work. Nothing was changed. Try again.';
const SAVED_NOT_SHOWN = ['🏪 Tag a Shop', '⏳ Waiting tags'].map((where) => `⚠️ That is done, but the screen could not be drawn. Open ${where} again.`);
const CHECK_LATER = '⚠️ It could not be checked just now whether that was saved. Open 🏪 Tag a Shop again in a minute and look under your saved and sent tags.';
const ADMIN_CHECK_LATER = '⚠️ It could not be checked just now whether that was saved. Open ⏳ Waiting tags in a minute: a tag that is not there any more was decided.';
const AT = '04-Jan-2027 08:05';
const HOME = '🏪 Tag a shop\nStand at the shop, then tap 📡 Share my position.';
const QUESTION = '👤 Whose shop is this?\nTap the customer, or type part of the name.';
const CHECK = `🏪 Check and send · T-0001\n👤 Bello Fabrics\n🕙 ${AT}\nWhat does it sell? Optional.`;
const RECEIPT = `📨 Sent for approval · T-0001\n👤 Bello Fabrics · 🕙 ${AT}\nOne admin approves it. You will be told.`;
const SENT_TWO = '📨 Sent 2 for approval: T-0001, T-0002.\nOne admin approves each. You will be told.';
const NOTICE = `🏪 Shop tag to approve · T-0001\nFrom: Abdul · ${AT}\n👤 Bello Fabrics`;
const SECOND = NOTICE.replace('T-0001', 'T-0002').replace('Bello Fabrics', 'Danjuma Stores');
const OPENED = `🏪 T-0001 · Bello Fabrics\nAbdul · ${AT} · within 18 m\nWhich category?`;
const APPROVED = `🏪 T-0001 · Bello Fabrics\n✅ Approved by Krishna · Cashmere · ${AT}`;
const TOLD_APPROVED = '✅ Approved by Krishna · T-0001 · Bello Fabrics · Cashmere';
const OWN_NOTICE = '🏪 Krishna tagged a shop of Bello Fabrics and saved it · T-0001 · Cashmere';

/** A tag, as far along as a test needs it; each step is a person's tap on the card that is on the phone. */
const saved = async (uid = ABDUL, name = 'Bello Fabrics') => { await tile(uid); await share(uid); if (name) await tap(uid, name); };
const waiting = async () => { await saved(); await tap(ABDUL, '✅ Send for approval'); };
const opened = async () => { await waiting(); await tap(KRISHNA, '📍 Open to approve'); };
const ticked = async () => { await opened(); await tap(KRISHNA, '☐ Cashmere'); };
const ownTicked = async (name) => { await saved(KRISHNA, name); await tap(KRISHNA, '☐ Cashmere'); };
const savedTwo = async () => {
  await saved();
  await tap(ABDUL, '➕ Save this, tag another');
  await share(ABDUL);
  await tap(ABDUL, 'Danjuma Stores');
  await tap(ABDUL, '➕ Save this, tag another');
};
const picking = async () => { // an admin at the customer list of a waiting tag that names nobody
  await saved(ABDUL, null);
  await tap(ABDUL, '⏳ Add customer later');
  await say(ABDUL, 'Blue gate');
  await tap(ABDUL, '✅ Send for approval');
  await tap(KRISHNA, '📍 Open to approve');
  await tap(KRISHNA, '👤 Name the customer');
};

/**
 * Every write of the door: the card before it and after it, and who is told what by it. When its answer
 * is lost and nothing was written: `lost` is the toast, `still` the card, `again` the taps that do it.
 * `unshown`: what may be said when it was written and the card cannot be drawn.
 */
const WRITES = [
  { op: 'takePosition', label: '📡 Share my position', who: ABDUL, arrange: () => tile(ABDUL), before: HOME, after: QUESTION, told: [], still: QUESTION, again: async () => {} }, // tried once more by itself
  { op: 'setCustomer', label: 'Bello Fabrics', who: ABDUL, arrange: () => saved(ABDUL, null), before: QUESTION, after: CHECK, told: [], lost: 'That did not go through. Tap the customer again.' },
  { op: 'send', label: '✅ Send for approval', who: ABDUL, arrange: () => saved(), before: CHECK, after: RECEIPT, told: [[KRISHNA, NOTICE], [MUSA, NOTICE]], lost: 'It is not sent yet. Tap ✅ Send for approval again.' },
  { op: 'sendAll', label: '✅ Send all (2)', who: ABDUL, arrange: savedTwo, before: `${HOME}\n🗂 2 saved, not sent`, after: SENT_TWO,
    told: [[KRISHNA, NOTICE], [MUSA, NOTICE], [KRISHNA, SECOND], [MUSA, SECOND]], lost: 'They are not sent yet. Tap ✅ Send all again.' },
  { op: 'ownSave', label: '✅ Save', who: KRISHNA, arrange: () => ownTicked(), before: `🏪 Check and save · T-0001\n👤 Bello Fabrics\n🕙 ${AT}\nWhich category?`,
    after: `✅ Saved · T-0001\n👤 Bello Fabrics\n🏷 Cashmere · 🕙 ${AT}\nThe other admins are told.`, told: [[MUSA, OWN_NOTICE]], lost: 'It is not saved yet. Tap ✅ Save again.' },
  { op: 'del', label: '🗑 Yes, delete', who: ABDUL, arrange: async () => { await saved(); await tap(ABDUL, '🗑 Delete'); }, before: `🗑 Delete T-0001?\nBello Fabrics · 🕙 ${AT}\nThe saved position is deleted with it.`,
    after: '🗑 T-0001 deleted. Nothing was sent.', told: [], lost: 'It is not deleted yet. Tap again.' },
  { op: 'name', label: 'Bello Fabrics', who: KRISHNA, arrange: picking, before: '👤 Name the customer · T-0001\nTyped at the shop: "Blue gate"\nTap the customer, or type part of the name.', after: OPENED.replace('Which', 'Typed at the shop: "Blue gate"\nWhich'), told: [], lost: 'It is not named yet. Tap the customer again.', unshown: SAVED_NOT_SHOWN.slice(1) },
  { op: 'approve', label: '✅ Approve under Cashmere', who: KRISHNA, arrange: ticked, before: OPENED, after: APPROVED, told: [[ABDUL, TOLD_APPROVED]], lost: 'That did not go through. Try again.', unshown: SAVED_NOT_SHOWN,
    again: async () => { await tap(KRISHNA, '☐ Cashmere'); await tap(KRISHNA, '✅ Approve under Cashmere'); } },
  { op: 'reject', label: 'Wrong position', who: KRISHNA, arrange: async () => { await opened(); await tap(KRISHNA, '❌ Reject'); }, before: '❌ Reject T-0001 · Bello Fabrics?\nPick the reason. The person who tagged is told.',
    after: `🏪 T-0001 · Bello Fabrics\n❌ Rejected by Krishna · Wrong position · ${AT}`, told: [[ABDUL, '❌ Rejected by Krishna · T-0001 · Wrong position']], lost: 'That did not go through. Try again.', unshown: SAVED_NOT_SHOWN,
    still: OPENED, again: async () => { await tap(KRISHNA, '❌ Reject'); await tap(KRISHNA, 'Wrong position'); } },
];
const act = (w, message) => (w.op === 'takePosition' ? share(w.who, message) : tap(w.who, w.label));
const told = (w, times) => { for (const [uid, text] of w.told) assert.equal(sent(uid, text).length, times, `${uid} is told ${times} time(s): ${text}`); };

for (const w of WRITES) {
  const name = `${w.label} (${w.op})`;

  test(`${name}: written, and its answer is lost: the card says it is done, and nobody is told twice`, async () => {
    await w.arrange();
    const old = w.op === 'takePosition' ? null : button(w.who, w.label);
    repo._internals.failNext('unknown', { landed: true, op: w.op });
    await act(w, { message_id: 6001 });
    sees(w.who, w.after);
    told(w, 1);
    const rows = repo._internals.rows().length;
    if (old) await press(w.who, old); else await share(w.who, { message_id: 6001 }); // the same tap, or the same message, once more
    await ticks();
    told(w, 1);
    assert.equal(repo._internals.rows().length, rows);
    assert.deepEqual(denials(), []);
  });

  test(`${name}: not written, and its answer is lost: never called "not saved", the card still offers it, and it works`, async () => {
    await w.arrange();
    repo._internals.failNext('unknown', { op: w.op });
    await act(w);
    told(w, 0);
    if (w.lost) assert.equal(toasts().at(-1), w.lost);
    assert.deepEqual(denials(), []);
    sees(w.who, w.still || w.before);
    await (w.again ? w.again() : act(w));
    sees(w.who, w.after);
    told(w, 1);
  });

  for (const [how, down, line] of [['certainly not written', false, NOT_SAVED], ['the store does not answer', true, NOT_AVAILABLE]]) {
    test(`${name}: ${how}: one line says so, the card stays, and the same tap works`, async () => {
      await w.arrange();
      repo._internals.failNext('not_saved', { down, op: w.op });
      await act(w);
      assert.equal(last(w.who).text, line);
      sees(w.who, w.before);
      told(w, 0);
      await act(w);
      sees(w.who, w.after);
      told(w, 1);
    });
  }

  test(`${name}: written, and Telegram refuses the card that says so: one line says it was saved, and everyone is told once all the same`, async () => {
    await w.arrange();
    for (const m of ['editMessageText', 'sendMessage']) bot.refuse(m, (c) => c.text === w.after || c.text.startsWith('📍 Position saved'), { times: 1 });
    await act(w);
    const said = reads(w.who).filter((x) => x.startsWith('⚠️'));
    assert.ok(said.length === 1 && (w.unshown || SAVED_NOT_SHOWN.slice(0, 1)).includes(said[0]), said.join('\n'));
    told(w, 1); // at once: nobody waits for the next tick
    await ticks();
    told(w, 1);
    assert.deepEqual(denials(), []);
  });
}

/* ── 2. any one call fails ── */

const STORE = Object.keys(repo).filter((f) => typeof repo[f] === 'function' && !['available', 'ShopTagError'].includes(f));
const READ = /^(get|positionWait|positionOf|near|mine|counts|waiting|waitingCount|savedCounts|placeCounts|owed|unsentByPerson|snapshotRows)$/;
const WAYS = ['not done', 'the store is down', 'its answer is lost', 'done, and its answer is lost'];

/** `run`, with the `k`-th call it makes of the store failing. → the calls it made. */
async function storeFails(k, way, run) {
  const real = Object.fromEntries(STORE.map((f) => [f, repo[f]]));
  const calls = [];
  for (const f of STORE) {
    repo[f] = async (...a) => {
      if (calls.push(f) !== k) return real[f](...a);
      if (way === WAYS[3]) await real[f](...a);
      throw new repo.ShopTagError(READ.test(f) ? 'read_failed' : way.includes('lost') ? 'unknown' : 'not_saved', { down: way === WAYS[1] });
    };
  }
  try { await run(); } finally { Object.assign(repo, real); }
  return calls;
}
/** `run`, with the `k`-th call it makes of Telegram failing. → the calls it made. */
async function telegramFails(k, way, run) {
  const calls = [];
  bot.refuse('*', (c) => calls.push(c.text || 'a delete or an answer') === k, { landed: way === WAYS[3] });
  await run();
  bot.allow();
  return calls;
}
/** Every call in turn, in every way it can fail (a read that failed is the same whether its answer was lost or not). */
const everyFailure = (calls, ways) => calls.flatMap((f, i) => (READ.test(f) ? ways.slice(0, 2) : ways).map((way) => [i + 1, way, `${f.split('\n')[0]} (call ${i + 1} of ${calls.length}): ${way}`]));
const stored = () => JSON.stringify(repo._internals.rows().map((r) => [r.status, r.customer_id, r.categories, r.reject_reason]));
const UNTRUE = new RegExp(`${NOT_WRITTEN.source}|(is|are) not (sent|saved|deleted) yet|did not go through|changed meanwhile`);

for (const w of WRITES) {
  const goOn = async () => { // the same button while it is there, else the way back to it
    if (w.op === 'takePosition') await act(w, { message_id: 6001 });
    else if (bot.on(w.who).some((m) => m.rows.flat().some((b) => b.text === w.label))) await act(w);
    else if (!reads(w.who).includes(w.after)) await w.again();
  };
  for (const [what, fails, ways] of [['the store', storeFails, WAYS], ['Telegram', telegramFails, ['refused', WAYS[3]]]]) {
    test(`${w.label} (${w.op}): any one call of ${what} fails: no untrue word, it is done in the end, and everyone is told`, async () => {
      await w.arrange();
      const calls = await fails(0, '', () => act(w));
      const done = stored();
      for (const [k, way, at] of everyFailure(calls, ways)) {
        fresh();
        await w.arrange();
        const before = stored();
        await fails(k, way, () => act(w, { message_id: 6001 }));
        const written = stored() !== before;
        if (!written) assert.ok(!reads(w.who).includes(w.after), `${at}: not written, and the card says it is done`);
        const unaware = written && !reads(w.who).includes(w.after);
        await goOn();
        if (unaware) assert.deepEqual(denials(UNTRUE), [], `${at}: written, and the person reads that it is not`);
        await ticks();
        assert.equal(stored(), done, at);
        // the store: each person once. Telegram: a refused admin is left to the other, and a lost answer may tell twice.
        for (const [uid, text] of w.told) assert.ok(what === 'the store' ? sent(uid, text).length === 1 : w.told.some(([u]) => sent(u, text).length), `${at}: ${uid}: ${text}`);
      }
    });
  }
}

/* ── 3. an outcome that cannot be read, and a store that stops answering ── */

/** The store answers no read of this tag once its status moved: the write landed, then the line broke. */
function blindOnceMoved(t, from) {
  const { get } = repo;
  t.mock.method(repo, 'get', async (id) => { if (row(id).status !== from) throw new repo.ShopTagError('read_failed', { down: true }); return get(id); });
}

for (const [op, arrange, from, label, who, line, toTell] of [
  ['send', () => saved(), 'saved', '✅ Send for approval', ABDUL, CHECK_LATER, [[KRISHNA, NOTICE], [MUSA, NOTICE]]],
  ['approve', ticked, 'waiting', '✅ Approve under Cashmere', KRISHNA, ADMIN_CHECK_LATER, [[ABDUL, TOLD_APPROVED]]],
]) {
  test(`${label} (${op}): an outcome that cannot be read is not denied: the line says where to look, and the tick tells who must know, once`, async (t) => {
    await arrange();
    blindOnceMoved(t, from);
    repo._internals.failNext('unknown', { landed: true, op });
    await tap(who, label);
    const heard = () => toTell.map(([uid, text]) => sent(uid, text).length);
    assert.deepEqual([last(who).text, denials(), heard()], [line, [], toTell.map(() => 0)]);
    t.mock.restoreAll();
    await ticks();
    assert.deepEqual(heard(), toTell.map(() => 1));
  });
}

test('a position that was written, its answer lost, and the second try fails: it says where to look', async (t) => {
  await tile(ABDUL);
  const { takePosition } = repo;
  t.mock.method(repo, 'takePosition', async () => { throw new repo.ShopTagError('not_saved', { code: '57014' }); });
  repo.takePosition.mock.mockImplementationOnce(async (given) => { await takePosition(given); throw new repo.ShopTagError('unknown'); });
  await share(ABDUL);
  assert.deepEqual([last(ABDUL).text, statuses(), denials()], [CHECK_LATER, ['1 saved'], []]);
});

const askedAgain = async () => { // a rough position, and the person is asked to share it again
  await tile(ABDUL);
  await share(ABDUL, { location: { latitude: 12.345678, longitude: 8.765432, horizontal_accuracy: 250 } });
  await tap(ABDUL, 'Bello Fabrics');
  await tap(ABDUL, '📡 Share again');
};

test('📡 Share again with a lost answer: the new position is taken and the customer is not asked again', async () => {
  await askedAgain();
  repo._internals.failNext('unknown', { landed: true, op: 'takePosition' });
  await share(ABDUL);
  assert.deepEqual([reads(ABDUL), statuses()], [['📍 New position saved · 08:05.', CHECK], ['1 saved']]);
});

test('📡 Share again, and the store cannot be asked when the position comes: the person is answered', async () => {
  await askedAgain();
  repo._internals.failNext('read_failed', { op: 'positionWait', down: true });
  await share(ABDUL);
  assert.equal(last(ABDUL).text, NOT_AVAILABLE);
});

for (const [op, label, arrange, name, card] of [
  ['setShop', '⏳ Add customer later', () => saved(ABDUL, null), 'Blue gate', CHECK.replace('Bello Fabrics', 'Customer to add later: "Blue gate"')],
  ['setPlaceName', '✏️ Name this place', () => saved(), 'Back gate', CHECK.replace('Bello Fabrics', 'Bello Fabrics\n📍 Back gate')],
]) {
  test(`a typed name (${op}): refused, or not written and its answer lost: one line asks for it again, and it is taken then`, async () => {
    await arrange();
    await tap(ABDUL, label);
    for (const kind of ['not_saved', 'unknown']) {
      repo._internals.failNext(kind, { op });
      await say(ABDUL, name);
      assert.equal(last(ABDUL).text, TYPE_AGAIN);
    }
    repo._internals.failNext('unknown', { landed: true, op });
    await say(ABDUL, name);
    assert.equal(last(ABDUL).text, card);
  });
}

test('the store cannot be asked: the tile and a position say "not available", and each works afterwards', async () => {
  for (const [kind, op, go, done] of [
    ['read_failed', 'counts', () => tile(ABDUL), HOME], ['not_saved', 'openWait', () => tile(ABDUL), HOME],
    ['unknown', 'openWait', () => tile(ABDUL), HOME], ['read_failed', 'positionWait', () => share(ABDUL), QUESTION],
  ]) {
    repo._internals.failNext(kind, { op });
    await go();
    assert.equal(last(ABDUL).text, NOT_AVAILABLE);
    assert.deepEqual(labels(last(ABDUL)), [['🏪 Tag a shop', '🏠 Menu']]); // a way on
    await go();
    sees(ABDUL, done);
  }
});

for (const [who, arrange, status] of [[ABDUL, () => saved(), '1 saved'], [KRISHNA, () => ownTicked(), '1 approved']]) {
  test(`➕ Save this, tag another (${who === KRISHNA ? 'an admin' : 'an employee'}), and the next shop cannot be opened: nothing says that this one was not saved`, async () => {
    await arrange();
    repo._internals.failNext('not_saved', { op: 'openWait' });
    await tap(who, '➕ Save this, tag another');
    assert.deepEqual([last(who).text, statuses(), denials()], [NOT_AVAILABLE, [status], []]);
  });
}

test('the store cannot be asked and the person did not open the tile: their position is left alone, as it always was', async () => {
  repo._internals.failNext('read_failed', { op: 'positionWait', down: true });
  await share(BALA);
  assert.deepEqual(bot.calls, []);
});

/* ── 4. a sheet that cannot be read ── */

test('the Users sheet cannot be read: the tile, a position and a tap say "try again", never "not for you", and each works afterwards', async () => {
  for (const [go, done, line] of [[() => tile(ABDUL), HOME, '⚠️ 🏪 Tag a Shop could not be opened just now. Try again.'], [() => share(ABDUL), QUESTION, WENT_WRONG], [() => tap(ABDUL, 'Bello Fabrics'), CHECK, WENT_WRONG]]) {
    unreadable('Users');
    await go();
    assert.equal(last(ABDUL).text, line);
    unreadable('Users', false);
    await go();
    sees(ABDUL, done);
  }
  assert.ok(![...sent(ABDUL), ...toasts()].some((t) => t.includes("for the company's staff")));
});

test('the Users sheet cannot be read: an id of ADMIN_IDS works on, because an admin needs no row', async () => {
  await waiting();
  unreadable('Users');
  for (const label of ['📍 Open to approve', '☐ Cashmere', '✅ Approve under Cashmere']) await tap(KRISHNA, label);
  assert.deepEqual(statuses(), ['1 approved']);
});

test('the customer list cannot be read on screen 2: 🔄 Try again, or the customer is added later', async () => {
  await tile(ABDUL);
  unreadable('Customers');
  await share(ABDUL);
  assert.equal(last(ABDUL).text, '👤 Whose shop is this?\nThe customer list could not be read just now.');
  assert.deepEqual(labels(last(ABDUL)), [['🔄 Try again', '⏳ Add customer later'], ['🗑 Delete', '🏠 Menu']]);
  bot.refuse('editMessageText', undefined, { times: 1, why: 'ETELEGRAM: 400 Bad Request: message is not modified' });
  const before = reads(ABDUL);
  await tap(ABDUL, '🔄 Try again'); // still unreadable: the same card, not a second one, and the tap is answered
  assert.deepEqual([reads(ABDUL), toasts().at(-1)], [before, 'The customer list could not be read just now. Try again in a minute.']);
  unreadable('Customers', false);
  await tap(ABDUL, '🔄 Try again');
  assert.equal(last(ABDUL).text, QUESTION);
  unreadable('Customers');
  await tap(ABDUL, '⏳ Add customer later');
  await say(ABDUL, 'Blue gate');
  await tap(ABDUL, '✅ Send for approval');
  assert.deepEqual([row(1).status, row(1).shop_name, row(1).customer_id], ['waiting', 'Blue gate', null]);
});

for (const [op, toast] of [
  ['ownSave', 'The customer list could not be read just now. Nothing was saved. Tap ✅ Save again.'],
  ['name', 'The customer list could not be read just now. Nothing was changed.'],
]) {
  test(`${op}: the customer list cannot be read afresh: nothing is written, in words, and the same tap works later`, async () => {
    const w = WRITES.find((x) => x.op === op);
    await w.arrange();
    refused.add('Customers'); // what was cached before does not count
    await act(w);
    assert.equal(toasts().at(-1), toast);
    sees(w.who, w.before);
    refused.clear();
    await act(w);
    sees(w.who, w.after);
  });
}

/* ── 5. Telegram refuses ── */

test('an edit is refused: the card is sent anew at the bottom, and its buttons go on', async () => {
  await saved(ABDUL, null);
  bot.refuse('editMessageText', (c) => c.chat === ABDUL, { times: 1, why: 'ETELEGRAM: 400 Bad Request: message to edit not found' });
  await tap(ABDUL, 'Bello Fabrics');
  assert.equal(last(ABDUL).text, CHECK);
  assert.equal(row(1).ui.card, last(ABDUL).id);
  await tap(ABDUL, '✅ Send for approval');
  sees(ABDUL, RECEIPT);
});

test('no message can be deleted and every tap is too old to answer: nothing breaks from the position to the decision', async () => {
  await tile(ABDUL);
  bot.refuse('deleteMessage', undefined, { why: "ETELEGRAM: 400 Bad Request: message can't be deleted" });
  bot.refuse('answerCallbackQuery', undefined, { why: 'ETELEGRAM: 400 Bad Request: query is too old and response timeout expired' });
  await share(ABDUL);
  for (const label of ['Bello Fabrics', '✅ Send for approval']) await tap(ABDUL, label);
  for (const label of ['📍 Open to approve', '☐ Cashmere', '✅ Approve under Cashmere']) await tap(KRISHNA, label);
  for (const [uid, text] of [[ABDUL, RECEIPT], [ABDUL, TOLD_APPROVED], [KRISHNA, APPROVED], [MUSA, APPROVED]]) sees(uid, text);
  assert.deepEqual([...reads(ABDUL), ...reads(KRISHNA)].filter((t) => t.startsWith('⚠️')), []);
  assert.deepEqual(reads(ABDUL).filter((t) => t.startsWith('📍')), ['📍 Position saved.']); // it no longer says "Not sent yet"
});

test('everything is refused: no tap, no position and no tick throws, and what was written stays', async () => {
  await saved();
  for (const m of ['sendMessage', 'editMessageText', 'deleteMessage', 'sendLocation']) bot.refuse(m);
  await tap(ABDUL, '✅ Send for approval');
  await tile(ABDUL);
  await share(ABDUL);
  later(3 * MIN);
  await tick();
  assert.deepEqual(statuses(), ['1 waiting', '2 saved']);
});

test('no admin can be reached, at a Send and at an admin\'s own Save: the tick tells them later, once', async () => {
  bot.refuse('sendMessage', (c) => /to approve|tagged a shop of/.test(c.text));
  await waiting();
  await ownTicked('Danjuma Stores');
  await tap(KRISHNA, '✅ Save');
  later(3 * MIN);
  assert.equal((await tick()).owed, 0); // still not reachable
  bot.allow();
  assert.equal((await tick()).owed, 2);
  assert.equal((await tick()).owed, 0);
  assert.deepEqual([sent(KRISHNA, NOTICE).length, sent(MUSA)], [1, [NOTICE, '🏪 Krishna tagged a shop of Danjuma Stores and saved it · T-0002 · Cashmere']]);
});

test('the tagger blocked the bot at the decision: it stands, the tick tries again, and tells once', async () => {
  await ticked();
  bot.refuse('sendMessage', (c) => c.chat === ABDUL);
  await tap(KRISHNA, '✅ Approve under Cashmere');
  sees(KRISHNA, APPROVED);
  sees(MUSA, APPROVED);
  later(3 * MIN);
  await tick();
  assert.equal(row(1).tagger_told_at, null);
  bot.allow();
  await tick();
  await tick();
  assert.deepEqual(sent(ABDUL, '✅ Approved'), [TOLD_APPROVED]);
});

test('a notice that could not be delivered for three days is given up: a decision\'s, and an own Save\'s', async () => {
  bot.refuse('sendMessage', (c) => /^✅ Approved|tagged a shop of/.test(c.text));
  await ticked();
  await tap(KRISHNA, '✅ Approve under Cashmere');
  await ownTicked('Danjuma Stores');
  await tap(KRISHNA, '✅ Save');
  later(3 * DAY - MIN);
  await tick();
  assert.deepEqual([row(1).tagger_told_at, row(2).admins_told_at], [null, null]); // tried, and still owed
  bot.allow();
  later(2 * MIN);
  await tick();
  assert.ok(row(1).tagger_told_at && row(2).admins_told_at);
  assert.deepEqual([sent(ABDUL, '✅ Approved'), sent(MUSA, '🏪 Krishna')], [[], []]);
});

/* ── 6. the five-minute tick ── */

const TEN = lagos('2027-01-04', '10:05'); // Monday, inside the morning window
const LONG_AGO = lagos('2026-12-10', '12:00');
const SATURDAY = lagos('2027-01-02', '12:00');
const DELETED = '🗂 Your saved shop tag T-0001 (Bello Fabrics, 10-Dec-2026) was not sent in 14 days and was deleted.';

/** A tag put straight into the store, tagged at `at` and as far along as asked. */
async function put(by, { at = clock, name = 'Bello Fabrics', shop = '', send = false, own = false, approvedBy = '' } = {}) {
  const now = clock;
  clock = at;
  await repo.openWait(by);
  const { id } = await repo.takePosition({ by, lat: 12.345678, lng: 8.765432, accuracy: 18, messageId: (n += 1), at: new Date(at) });
  if (shop) await repo.setShop(id, by, { shopName: shop, shopKind: 'later' });
  else await repo.setCustomer(id, by, { customerId: name.slice(0, 5), customerName: name });
  await repo.setOptions(id, by, ['Cashmere', 'Chinos']);
  if (own) await repo.ownSave(id, by, ['Cashmere']);
  if (send || approvedBy) await repo.send(id, by, ['Cashmere', 'Chinos']);
  if (approvedBy) await repo.approve(id, approvedBy, { rev: (await repo.get(id)).rev, categories: ['Cashmere'] });
  clock = now;
}

test('tick: what is owed is sent once, and not before two minutes have passed', async () => {
  await put(ABDUL, { send: true });
  await put(KRISHNA, { own: true, name: 'Danjuma Stores' });
  await put(ABDUL, { approvedBy: MUSA, name: 'Garba & Sons' });
  later(MIN);
  assert.equal((await tick()).owed, 0);
  later(2 * MIN);
  assert.equal((await tick()).owed, 3);
  assert.equal((await tick()).owed, 0);
  assert.deepEqual(sent(KRISHNA), [NOTICE]);
  assert.deepEqual(sent(MUSA), [NOTICE, '🏪 Krishna tagged a shop of Danjuma Stores and saved it · T-0002 · Cashmere']);
  assert.deepEqual(sent(ABDUL), ['✅ Approved by Musa · T-0003 · Garba & Sons · Cashmere']);
});

test('tick: three owed tags of one person are one message an admin', async () => {
  for (const name of ['Bello Fabrics', 'Danjuma Stores', 'Garba & Sons']) await put(ABDUL, { send: true, name });
  await ticks();
  for (const uid of [KRISHNA, MUSA]) assert.deepEqual(sent(uid), ['🏪 Abdul sent 3 shop tags for approval.']);
  assert.deepEqual(labels(last(MUSA)), [['⏳ Open the waiting tags']]);
});

test('tick: one of the admins cannot be reached at a Send: the other is told once, and the first one as soon as it works, once', async () => {
  bot.refuse('sendMessage', (c) => c.chat === KRISHNA, { times: 2 });
  await waiting();
  assert.deepEqual([sent(KRISHNA), sent(MUSA)], [[], [NOTICE]]);
  for (let i = 0; i < 3; i += 1) { later(5 * MIN); await tick(); }
  assert.deepEqual([sent(KRISHNA), sent(MUSA)], [[NOTICE], [NOTICE]]);
});

for (const op of ['send', 'ownSave', 'approve']) {
  test(`tick: nobody could be told of it (${op}), and the line broke twice as that was noted: told later, once`, async (t) => {
    const w = WRITES.find((x) => x.op === op);
    await w.arrange();
    for (const f of ['releaseAdminsTold', 'releaseTaggerTold']) {
      const real = repo[f];
      let calls = 0;
      t.mock.method(repo, f, async (...a) => { calls += 1; const out = await real(...a); if (calls <= 2) throw new repo.ShopTagError('unknown'); return out; });
    }
    bot.refuse('sendMessage', (c) => w.told.some(([uid, text]) => c.chat === uid && c.text === text));
    await act(w);
    bot.allow();
    await ticks();
    await ticks();
    told(w, 1);
  });
}

test('tick: the bot stopped between the mark "the admins are told" and the message: after ten minutes they are told, once', async () => {
  await put(ABDUL, { send: true });
  await repo.claimAdminsTold([1]);
  for (const [minutes, times] of [[9, 0], [2, 1], [20, 1]]) {
    later(minutes * MIN);
    await tick();
    assert.deepEqual([KRISHNA, MUSA].map((uid) => sent(uid, NOTICE).length), [times, times]);
  }
});

test('tick: at the decision another admin could not be reached: that admin\'s cards say what was decided later, and the map goes', async () => {
  await opened();
  await tap(MUSA, '📍 Open to approve');
  await tap(KRISHNA, '☐ Cashmere');
  bot.refuse('*', (c) => c.chat === MUSA, { times: 3, why: 'EFATAL: Error: socket hang up' }); // the notice, the map, the opened card
  await tap(KRISHNA, '✅ Approve under Cashmere');
  assert.deepEqual(reads(MUSA), [NOTICE, '<map>', OPENED]);
  await ticks();
  assert.deepEqual([reads(MUSA), row(1).admin_cards], [[APPROVED, APPROVED], []]);
});

test('tick: the tables are not there, because the database was down at the start: the migrations are run again until they are', async (t) => {
  const migrate = t.mock.method(src('db/migrations'), 'migrate', async () => ({ applied: [] }));
  for (const [kind, runs] of [['not_ready', 1], ['not_ready', 2], ['read_failed', 2], ['', 2]]) { // not for another failure
    if (kind) repo._internals.failNext(kind, { op: 'owed' });
    await tick();
    assert.equal(migrate.mock.callCount(), runs);
  }
});

test('tick: the tags of a merged customer that could not be moved at the merge are moved by the next tick; after a restart, by the daily look', async () => {
  await put(ABDUL, { send: true });
  repo._internals.failNext('not_saved', { op: 'reassignCustomer' });
  await shopTags.onCustomersMerged('Bello', 'c2', 'Danjuma Stores');
  assert.equal(row(1).customer_id, 'Bello');
  await tick();
  assert.deepEqual([row(1).customer_id, row(1).customer_name], ['c2', 'Danjuma Stores']);
  await repo.reassignCustomer('c2', 'c1', 'Bello Fabrics'); // as a merge leaves it that the bot did not live to repeat
  Object.assign(fake._store.get('Customers')[1], { 8: 'Merged into Danjuma Stores (c2)', 9: 'Merged' });
  SHEETS.Customers.invalidateCache();
  await tick();
  assert.equal(row(1).customer_id, 'c1');
  clock = TEN;
  await tick();
  assert.deepEqual([row(1).customer_id, row(1).customer_name], ['c2', 'Danjuma Stores']);
});

test('tick: saved tags older than 14 days are deleted once a day and each person is told; a waiting or approved one never', async () => {
  const at = lagos('2026-12-20', '09:00');
  await put(ABDUL, { at });
  await put(BALA, { at, shop: 'Blue gate' });
  await put(ABDUL, { at, send: true, name: 'Danjuma Stores' });
  await put(ABDUL, { at, approvedBy: MUSA, name: 'Garba & Sons' });
  await put(ABDUL, { at: lagos('2026-12-21', '11:00'), name: 'Halima Textiles' }); // 14 days old at 11:00 today
  clock = TEN - DAY - MIN;
  await repo.openWait(BALA); // a wait for a position that nobody answered for a day
  clock = TEN - MIN;
  await repo.openWait(ABDUL); // one of today
  clock = TEN;
  assert.equal((await tick()).swept, 2);
  assert.deepEqual(statuses(), ['3 waiting', '4 approved', '5 saved', '7 open']);
  assert.deepEqual(sent(ABDUL, '🗂 Your'), ['🗂 Your saved shop tag T-0001 (Bello Fabrics, 20-Dec-2026) was not sent in 14 days and was deleted.']);
  assert.deepEqual(sent(BALA, '🗂 Your'), ['🗂 Your saved shop tag T-0002 ("Blue gate", 20-Dec-2026) was not sent in 14 days and was deleted.']);
  later(120 * MIN);
  assert.equal((await tick()).swept, 0); // it has run today
  clock = lagos('2027-01-05', '09:00');
  assert.equal((await tick()).swept, 1);
  assert.deepEqual(statuses().slice(0, 2), ['3 waiting', '4 approved']);
});

// While the feature is switched off, or the bot is down, nobody can send a saved tag and no morning line goes out.
/** The record of a morning's lines: its day, and what they said (the days a saved tag is kept, and when they went out). */
const lineOn = (day, draftDays = 14, row = {}) => ({ status: 'ok', day, detail: { draftDays, at: new Date(lagos(day, '09:05')).toISOString() }, ...row });
for (const [what, runs, first] of [
  ['no morning line on the five days before', [lineOn('2027-01-04')], 'warns'], // today's own line, a few seconds ago
  ['a morning line that failed', [lineOn('2027-01-02', 14, { status: 'failed' })], 'warns'],
  ['a line on the Saturday before, its day as the driver gives it', [lineOn('2027-01-02', 14, { day: new Date(2027, 0, 2) })], 'deletes'],
  ['a line on the Saturday before, its day as text', [lineOn('2027-01-02')], 'deletes'],
  ['the last line promised more days, and the number was made smaller since', [lineOn('2027-01-02', 30), lineOn('2026-12-31')], 'warns'],
  ['the last line named no day, because a saved tag was never deleted then', [lineOn('2027-01-02', 0)], 'warns'],
  ['a line with no number on record', [{ status: 'ok', day: '2027-01-02' }], 'warns'],
  ['a line with no time on record', [{ status: 'ok', day: '2027-01-02', detail: { draftDays: 14 } }], 'warns'],
  ['no record of jobs at all', null, 'deletes'],
]) {
  test(`tick: ${what}: the first morning ${first}`, async (t) => {
    const jobs = src('repositories/jobRunsRepository');
    const asked = [];
    let known = runs;
    t.mock.method(jobs, 'since', async (job, from) => { asked.push([job, new Date(from).toISOString().slice(0, 10)]); return known; });
    await put(ABDUL, { at: LONG_AGO });
    clock = TEN;
    const out = await tick();
    assert.deepEqual(asked, [['shop_tag_morning', '2026-12-30']]);
    if (first === 'deletes') { assert.deepEqual([out.swept, statuses(), sent(ABDUL)], [1, [], [DELETED]]); return; }
    assert.deepEqual([out.swept, statuses(), sent(ABDUL)], [0, ['1 saved'], ['🗂 1 shop tag is saved and not sent. T-0001 is deleted tomorrow.']]);
    later(5 * MIN);
    assert.equal((await tick()).swept, 0, 'and not five minutes later either');
    known = [...runs.filter((r) => r.day !== '2027-01-04'), lineOn('2027-01-04')]; // the line of that morning
    clock = lagos('2027-01-05', '09:00');
    assert.equal((await tick()).swept, 1);
    assert.deepEqual([statuses(), sent(ABDUL).length], [[], 2]);
  });
}

test('tick: whether anybody was warned cannot be asked: nothing is deleted until it can be', async (t) => {
  const jobs = src('repositories/jobRunsRepository');
  let down = true;
  t.mock.method(jobs, 'since', async () => { if (down) throw new Error('database down'); return [lineOn('2027-01-02')]; });
  await put(ABDUL, { at: LONG_AGO });
  clock = TEN;
  assert.equal((await tick()).swept, 0);
  assert.deepEqual(statuses(), ['1 saved']);
  down = false;
  later(5 * MIN);
  assert.equal((await tick()).swept, 1);
});

/** The record of jobs as the database keeps it, for the ticks of several days. */
function jobsKept(t) {
  const jobs = src('repositories/jobRunsRepository');
  const kept = [];
  t.mock.method(jobs, 'record', async (job, day, status, detail) => { kept.push({ job, day, status, detail, at: clock }); });
  t.mock.method(jobs, 'hasOk', async (job, day) => kept.some((r) => r.job === job && r.day === day && r.status === 'ok'));
  t.mock.method(jobs, 'since', async (job, from) => kept.filter((r) => r.job === job && r.at >= new Date(from).getTime()));
}
/** The mornings named, one after the other (Mon 04-Jan-2027 …): what this person is sent on each. */
async function mornings(uid, ...days) {
  const out = [];
  for (const day of days) { clock = lagos(`2027-01-${day}`, '09:05'); const n0 = sent(uid).length; await tick(); out.push(sent(uid).slice(n0)); }
  return out;
}

test('tick: the number of days is made smaller, or 0: what was promised more days gets a line first, and 0 deletes nothing', async (t) => {
  jobsKept(t);
  await put(ABDUL, { at: lagos('2026-12-31', '12:00') });
  const line = (rest) => [`🗂 1 shop tag is saved and not sent.${rest}`];
  assert.deepEqual(await mornings(ABDUL, '04', '05'), [line(' T-0001 is deleted in 11 days.'), line(' T-0001 is deleted in 10 days.')]);
  setting('SHOP_TAG_DRAFT_DAYS', 0);
  await repo.openWait(BALA); // a tile nobody shared a position at
  assert.deepEqual(await mornings(ABDUL, '06', '30'), [line(''), line('')]);
  assert.deepEqual(statuses(), ['1 saved'], 'the wait for a position still ends');
  setting('SHOP_TAG_DRAFT_DAYS', 3);
  clock = lagos('2027-02-01', '09:05');
  await tick();
  assert.deepEqual([sent(ABDUL).at(-1), statuses()], [line(' T-0001 is deleted tomorrow.')[0], ['1 saved']]);
  clock = lagos('2027-02-02', '09:05');
  await tick();
  assert.deepEqual([sent(ABDUL).at(-1), statuses()], [DELETED.replace('10-Dec-2026', '31-Dec-2026').replace('14 days', '3 days'), []]);
});

test('tick: a tag saved after the last morning line before its day gets a line of its own first', async (t) => {
  jobsKept(t);
  setting('SHOP_TAG_DRAFT_DAYS', 3);
  clock = lagos('2027-01-01', '09:05'); await tick(); // Friday's line; the bot is down on Saturday
  await put(ABDUL, { at: lagos('2027-01-01', '09:30') });
  clock = lagos('2027-01-04', '10:30'); // its three days are over, and nobody has read a word of it
  await tick();
  assert.deepEqual([sent(ABDUL), statuses()], [['🗂 1 shop tag is saved and not sent. T-0001 is deleted tomorrow.'], ['1 saved']]);
  assert.deepEqual(await mornings(ABDUL, '05'), [[DELETED.replace('10-Dec-2026', '01-Jan-2027').replace('14 days', '3 days')]]);
});

test('tick: two tags saved a day apart over a weekend: the later one is named before it goes, though Saturday\'s line spoke of the first', async (t) => {
  jobsKept(t);
  await put(ABDUL, { at: lagos('2026-12-26', '12:00') }); // a Saturday
  await put(ABDUL, { at: lagos('2026-12-27', '12:00'), name: 'Danjuma Stores' }); // and that Sunday
  const gone = (tag, name, day) => `🗂 Your saved shop tag ${tag} (${name}, ${day}) was not sent in 14 days and was deleted.`;
  assert.deepEqual(await mornings(ABDUL, '08', '09', '10', '11', '12'), [
    ['🗂 2 shop tags are saved and not sent. T-0001 is deleted in 2 days.'],
    ['🗂 2 shop tags are saved and not sent. T-0001 is deleted tomorrow.'],
    [gone('T-0001', 'Bello Fabrics', '26-Dec-2026')], // Sunday: no line goes out
    ['🗂 1 shop tag is saved and not sent. T-0002 is deleted tomorrow.'],
    [gone('T-0002', 'Danjuma Stores', '27-Dec-2026')],
  ]);
});

test('tick: two people\'s tags are due on one morning and the last line named only one of them: both wait a day, and both are told', async (t) => {
  jobsKept(t);
  await put(ABDUL, { at: lagos('2026-12-21', '12:00') });
  await put(BALA, { at: lagos('2026-12-22', '09:30'), shop: 'Blue gate' });
  await mornings(ABDUL, '04');
  clock = lagos('2027-01-05', '10:00'); // the bot is late that morning
  assert.equal((await tick()).swept, 0);
  assert.deepEqual([sent(ABDUL).at(-1), sent(BALA).at(-1)], ['🗂 1 shop tag is saved and not sent. T-0001 is deleted tomorrow.', '🗂 1 shop tag is saved and not sent. T-0002 is deleted tomorrow.']);
  clock = lagos('2027-01-06', '09:05');
  assert.equal((await tick()).swept, 2);
});

test('tick: a tag that is an hour short of its days holds nobody else\'s deletion back', async (t) => {
  jobsKept(t);
  await put(ABDUL, { at: lagos('2026-12-21', '12:00') });
  await put(BALA, { at: lagos('2026-12-22', '09:30'), shop: 'Blue gate' });
  assert.deepEqual(await mornings(ABDUL, '04', '05'), [['🗂 1 shop tag is saved and not sent. T-0001 is deleted tomorrow.'], [DELETED.replace('10-Dec-2026', '21-Dec-2026')]]);
  assert.deepEqual([sent(BALA).at(-1), statuses()], ['🗂 1 shop tag is saved and not sent. T-0002 is deleted tomorrow.', ['2 saved']]);
  await mornings(BALA, '06');
  assert.deepEqual(statuses(), []);
});

test('tick: the record of the morning lines never answers: nothing is deleted, and the day goes on', async (t) => {
  const alive = setInterval(() => {}, 1000);
  t.after(() => clearInterval(alive));
  const jobs = src('repositories/jobRunsRepository');
  t.mock.method(jobs, 'since', () => new Promise(() => {}));
  ticker._internals.setWaitMs(20);
  await put(ABDUL, { at: LONG_AGO });
  clock = TEN;
  const out = await tick();
  assert.deepEqual([out.swept, statuses()], [0, ['1 saved']]);
  assert.equal(sent(ABDUL, '🗂 1 shop tag is saved').length, 1, 'the morning line still goes out');
});

test('tick: several tags go on the same morning: the line says how many, and a later one is not counted', async (t) => {
  jobsKept(t);
  for (let i = 0; i < 5; i += 1) await put(ABDUL, { at: lagos('2026-12-21', `11:${i}0`), name: i % 2 ? 'Danjuma Stores' : 'Bello Fabrics' });
  await put(ABDUL, { at: lagos('2026-12-29', '12:00') });
  await put(BALA, { at: lagos('2026-12-21', '11:00'), shop: 'Blue gate' }); // another person's is not either
  const [[monday], tuesday] = await mornings(ABDUL, '04', '05');
  assert.equal(monday, '🗂 6 shop tags are saved and not sent. T-0001 and 4 more are deleted tomorrow.');
  assert.equal(tuesday.length, 6, 'five deletions, and the line for the one that is left');
  assert.equal(tuesday.at(-1), '🗂 1 shop tag is saved and not sent. T-0006 is deleted in 8 days.');
});

test('tick: Telegram never answers for one person: everybody behind them gets their line, and nobody is told of a deletion twice', async (t) => {
  const alive = setInterval(() => {}, 1000);
  t.after(() => clearInterval(alive));
  ticker._internals.setCallMs(20);
  const { sendMessage } = bot;
  const hang = (chat) => { bot.sendMessage = (...a) => (String(a[0]) === chat ? new Promise(() => {}) : sendMessage(...a)); };
  await put(ABDUL, { at: SATURDAY }); await put(BALA, { at: SATURDAY, shop: 'Blue gate' }); await put(ABDUL, { at: SATURDAY + DAY, send: true });
  clock = TEN;
  hang(ABDUL);
  await tick();
  assert.deepEqual([sent(BALA).length, sent(KRISHNA, '🏪 1 shop tag waits').length, sent(MUSA, '🏪 1 shop tag waits').length], [1, 1, 1]);
  // two deletions: the second person's phone never answers
  fresh(); ticker._internals.setCallMs(20);
  await put(BALA, { at: LONG_AGO, shop: 'Blue gate' }); await put(ABDUL, { at: LONG_AGO });
  clock = TEN;
  const real = bot.sendMessage;
  bot.sendMessage = (...a) => (String(a[0]) === ABDUL ? new Promise(() => {}) : real(...a));
  await tick();
  bot.sendMessage = real;
  later(5 * MIN); await tick();
  assert.deepEqual([sent(BALA).length, sent(ABDUL)], [1, [DELETED.replace('T-0001', 'T-0002')]]);
});

/** Telegram never answers what is sent to that person (or the edit of their card), until the returned function is called. */
function silent(t, chat) {
  const alive = setInterval(() => {}, 1000); // the flow's own timers keep no process alive: a server does
  const { sendMessage, editMessageText } = bot;
  bot.sendMessage = (...a) => (String(a[0]) === chat ? new Promise(() => {}) : sendMessage(...a));
  bot.editMessageText = (...a) => (String(a[1].chat_id) === chat ? new Promise(() => {}) : editMessageText(...a));
  const back = () => { clearInterval(alive); Object.assign(bot, { sendMessage, editMessageText }); };
  t.after(back);
  ticker._internals.setCallMs(20);
  return back;
}
/** What must happen although a call never answers, within a moment: a test that waits for ever says nothing. */
const soon = (p) => Promise.race([p, new Promise((_, no) => { setTimeout(no, 3000, new Error('it waits for a call that never answers')); })]);

test('a Send, and Telegram never answers for the first admin: the second one is told at once, the first by the next look', async (t) => {
  await saved();
  const back = silent(t, KRISHNA);
  await soon(tap(ABDUL, '✅ Send for approval'));
  assert.deepEqual([sent(KRISHNA).length, sent(MUSA, '🏪 Shop tag to approve').length], [0, 1]);
  back();
  later(5 * MIN); await tick();
  assert.deepEqual([sent(KRISHNA, '🏪 Shop tag to approve').length, sent(MUSA, '🏪 Shop tag to approve').length], [1, 1]);
});

test('an approval, and Telegram never answers for the person who tagged: they are told by the next look, once', async (t) => {
  await waiting();
  await tap(KRISHNA, '📍 Open to approve'); await tap(KRISHNA, '☐ Chinos');
  const back = silent(t, ABDUL);
  await soon(tap(KRISHNA, '✅ Approve under Chinos'));
  assert.deepEqual([statuses(), sent(ABDUL, '✅ Approved')], [['1 approved'], []]);
  back();
  for (let i = 0; i < 3; i += 1) { later(5 * MIN); await tick(); }
  assert.equal(sent(ABDUL, '✅ Approved').length, 1);
});

test('an approval, and Telegram never answers for another admin\'s card: the person who tagged is told at once, the card is closed by the next look', async (t) => {
  await waiting();
  await tap(KRISHNA, '📍 Open to approve'); await tap(KRISHNA, '☐ Chinos');
  const back = silent(t, MUSA);
  await soon(tap(KRISHNA, '✅ Approve under Chinos'));
  assert.equal(sent(ABDUL, '✅ Approved').length, 1);
  back();
  later(5 * MIN); await tick();
  assert.ok(bot.calls.some((c) => c.method === 'editMessageText' && String(c.args.opts.chat_id) === MUSA && c.args.text.includes('✅ Approved by Krishna')));
});

test('an admin\'s own saved tag, and Telegram never answers for one other admin: the next one is told at once, that one by the next look', async (t) => {
  const third = '999';
  const { adminIds } = src('config').access;
  adminIds.push(third);
  t.after(() => adminIds.splice(adminIds.indexOf(third), 1));
  await ownTicked();
  const back = silent(t, MUSA);
  await soon(tap(KRISHNA, '✅ Save'));
  assert.deepEqual([sent(MUSA).length, sent(third)], [0, [OWN_NOTICE]]);
  back();
  later(5 * MIN); await tick();
  assert.deepEqual([sent(MUSA), sent(third).length], [[OWN_NOTICE], 1]);
});

test('a position nobody asked for while the feature is switched off: nothing is said, and no tile is named', async () => {
  await waiting();
  setting('SHOP_TAG_ENABLED', 0);
  later(40 * MIN);
  const before = bot.calls.length;
  await share(ABDUL);
  assert.equal(bot.calls.length, before);
  setting('SHOP_TAG_ENABLED', 1);
  await share(ABDUL);
  assert.equal(sent(ABDUL).at(-1), '📍 That position was not used. Open 🏪 Tag a Shop or 📍 Mark Attendance first, then share.');
});

test('an admin\'s own saved tag: one other admin could not be told just then; the next look tells them, once', async (t) => {
  const third = '999';
  const { adminIds } = src('config').access;
  adminIds.push(third);
  const noAdminAnyMore = () => { if (adminIds.includes(third)) adminIds.splice(adminIds.indexOf(third), 1); };
  t.after(noAdminAnyMore);
  await ownTicked();
  bot.refuse('sendMessage', (c) => c.chat === MUSA, { times: 1 });
  await tap(KRISHNA, '✅ Save');
  assert.deepEqual([sent(MUSA).length, sent(third).length], [0, 1]);
  for (let i = 0; i < 3; i += 1) { later(5 * MIN); await tick(); }
  assert.deepEqual([sent(MUSA), sent(third).length], [[OWN_NOTICE], 1]);
  // the place is removed before the next look comes: the line would call it saved
  const lines = (uid) => sent(uid, '🏪 Krishna tagged').length;
  await ownTicked('Danjuma Stores');
  bot.refuse('sendMessage', (c) => c.chat === MUSA, { times: 1 });
  await tap(KRISHNA, '✅ Save');
  assert.ok(await repo.remove(2, KRISHNA, 'Wrong position'));
  for (let i = 0; i < 2; i += 1) { later(5 * MIN); await tick(); }
  assert.deepEqual([lines(MUSA), lines(third)], [1, 2]);
  // one who is no admin any more when the next look comes is not told
  await ownTicked('Danjuma Stores');
  bot.refuse('sendMessage', (c) => c.chat === third, { times: 1 });
  await tap(KRISHNA, '✅ Save');
  noAdminAnyMore();
  for (let i = 0; i < 2; i += 1) { later(5 * MIN); await tick(); }
  assert.deepEqual([lines(MUSA), lines(third)], [2, 2]);
});

test('tick: an old tag is deleted, its answer is lost and the store cannot be read just then: the person is told by a later tick', async (t) => {
  await put(ABDUL, { at: LONG_AGO });
  clock = TEN;
  repo._internals.failNext('unknown', { landed: true, op: 'sweep' });
  const { get } = repo;
  t.mock.method(repo, 'get', get).mock.mockImplementationOnce(async () => { throw new repo.ShopTagError('read_failed', { down: true }); });
  for (let i = 0; i < 3; i += 1) { await tick(); later(5 * MIN); }
  assert.deepEqual([statuses(), sent(ABDUL)], [[], [DELETED]]);
});

for (const [what, refusals, tries, delivered] of [['refused three times', 3, 4, [DELETED]], ['refused for good', Infinity, 12, []]]) {
  test(`tick: the notice of a deleted tag is ${what}: it is tried ${tries} times`, async () => {
    await put(ABDUL, { at: LONG_AGO });
    clock = TEN;
    let n2 = 0;
    bot.refuse('sendMessage', () => { n2 += 1; return n2 <= refusals; });
    for (let i = 0; i < 20; i += 1) { await tick(); later(5 * MIN); }
    assert.deepEqual([n2, sent(ABDUL)], [tries, delivered]);
  });
}

for (const [day, time, hour, sweeps, speaks] of [
  ['Monday', '08:59', 9, 0, 0], ['Monday', '09:00', 9, 1, 1], ['Monday', '17:59', 9, 1, 1], ['Monday', '18:00', 9, 0, 0],
  ['Monday', '11:59', 12, 0, 0], ['Monday', '12:00', 12, 1, 1], ['Sunday', '10:05', 9, 1, 0],
]) {
  test(`tick: ${day} ${time}, reminder hour ${hour}: old tags are ${sweeps ? '' : 'not '}deleted, the morning lines ${speaks ? 'go out' : 'do not go out'}`, async () => {
    setting('SHOP_TAG_REMINDER_HOUR', hour);
    await put(ABDUL, { at: LONG_AGO });
    await put(ABDUL, { at: SATURDAY });
    clock = lagos(day === 'Sunday' ? '2027-01-03' : '2027-01-04', time);
    const out = await tick();
    assert.deepEqual([out.swept, out.morning], [sweeps, speaks]);
  });
}

test('tick: the morning lines, once a working day: to who has unsent tags, and to the admins while a tag waits', async () => {
  await put(ABDUL, { at: lagos('2027-01-01', '12:00'), send: true });
  await put(ABDUL, { at: SATURDAY });
  await put(KRISHNA, { at: SATURDAY });
  await put(ABDUL, { name: 'Danjuma Stores' });
  clock = TEN;
  await tick(); // the cards that are owed, then the lines
  assert.equal((await tick()).morning, 0);
  const WAITS = '🏪 1 shop tag waits for approval. The oldest has waited 2d.';
  assert.deepEqual(sent(ABDUL), ['🗂 2 shop tags are saved and not sent. T-0002 is deleted in 13 days.']);
  assert.deepEqual(labels(last(ABDUL)), [['🗂 My saved tags', '✅ Send all']]);
  assert.deepEqual(sent(KRISHNA).slice(1), ['🗂 1 shop tag is not finished. T-0003 is deleted in 13 days.', WAITS]);
  assert.deepEqual(bot.on(KRISHNA).slice(1).map(labels), [[['🗂 My saved tags']], [['⏳ Waiting tags']]]); // an admin has no Send all
  assert.deepEqual(sent(MUSA).slice(1), [WAITS]);
  await tap(ABDUL, '✅ Send all'); // the button of the line itself
  sees(ABDUL, SENT_TWO.replace('T-0001, T-0002', 'T-0002, T-0004'));
  clock = lagos('2027-01-05', '09:00');
  await tick();
  assert.deepEqual([sent(ABDUL, '🗂').length, sent(MUSA, '🏪 3 shop tags wait for approval. The oldest has waited 3d.').length], [1, 1]);
});

test('tick: a restart in the middle of the day sends nothing a second time: the day is marked in the database', async (t) => {
  const jobs = src('repositories/jobRunsRepository');
  const days = new Set();
  t.mock.method(jobs, 'record', async (job, day, status) => { days.add(`${job} ${day} ${status}`); });
  t.mock.method(jobs, 'hasOk', async (job, day) => days.has(`${job} ${day} ok`));
  await put(ABDUL, { at: LONG_AGO });
  await put(ABDUL, { at: SATURDAY });
  clock = TEN;
  await tick();
  ticker._reset(); // what the bot kept in memory is gone
  snapshot._internals.reset();
  await put(BALA, { at: LONG_AGO, shop: 'Blue gate' });
  const out = await tick();
  assert.deepEqual([out.swept, out.morning, sent(ABDUL).length, sent(BALA)], [0, 0, 2, []]);
  assert.deepEqual(out.snapshot, { wrote: 0 }); // the tab is written after every start
  assert.deepEqual([...days], ['shop_tag_sweep 2027-01-04 ok', 'shop_tag_morning 2027-01-04 ok', 'shop_tag_snapshot 2027-01-04 ok']);
});

test('tick: nothing is unsent, waiting or owed: nobody is written to', async () => {
  await put(KRISHNA, { at: SATURDAY, own: true });
  await repo.claimAdminsTold([1]);
  clock = TEN;
  const out = await tick();
  assert.deepEqual([out.owed, out.swept, out.morning, bot.calls.length], [0, 0, 0, 0]);
});

test('tick: switched off, the switch never read, or no store: nothing is sent, deleted or written', async () => {
  await put(ABDUL, { at: LONG_AGO });
  await put(ABDUL, { send: true });
  clock = TEN;
  const silent = async (why) => {
    assert.equal((await tick()).skipped, why);
    assert.deepEqual([bot.calls.length, fake._store.has('ShopTags')], [0, false]);
  };
  unreadable('Settings');
  await silent('off'); // never read in this process: not known is not "on"
  unreadable('Settings', false);
  setting('SHOP_TAG_ENABLED', 0);
  await silent('off');
  unreadable('Settings');
  await silent('off'); // the last value read stands
  assert.deepEqual(statuses(), ['1 saved', '2 waiting']);
  repo._internals.useMemory(false);
  await silent('no store');
});

test('tick: the ShopTags tab is written once after a start, when a change marked it, and once a day; a refused write is done by the next tick', async (t) => {
  await put(ABDUL, { send: true });
  const step = async () => (await tick()).snapshot;
  t.mock.method(src('repositories/sheetsClient'), 'replaceTab', async () => { throw new Error('Quota exceeded'); }, { times: 1 });
  assert.deepEqual([await step(), await step(), await step()], [{ skipped: 'failed' }, { wrote: 1 }, { skipped: 'clean' }]);
  assert.deepEqual(fake._store.get('ShopTags').map((r) => r.slice(0, 2)), [['tag', 'status'], ['T-0001', 'waiting']]);
  shopTags.markSheetDirty();
  assert.deepEqual([await step(), await step()], [{ wrote: 1 }, { skipped: 'clean' }]);
  later(DAY);
  assert.deepEqual([await step(), await step()], [{ wrote: 1 }, { skipped: 'clean' }]);
});

test('tick: any one call of the store fails: the steps after it still run, and everything owed, deleted and due is told, each once', async () => {
  const setUp = async () => {
    fresh();
    await put(ABDUL, { at: LONG_AGO });
    await put(ABDUL, { at: SATURDAY, name: 'Danjuma Stores' });
    await put(ABDUL, { at: SATURDAY + DAY, send: true });
    await put(KRISHNA, { at: SATURDAY + DAY, own: true });
    await put(BALA, { at: SATURDAY + DAY, approvedBy: MUSA });
    for (const k of ['n', 'm']) await repo.addAdminCard(5, { a: KRISHNA, m: 9000, k }); // and its card and map are still open
    clock = TEN;
  };
  /** What each person was sent, without the figures of a morning line: a deletion five minutes later changes them. */
  const heard = () => PEOPLE.map((uid) => sent(uid).map((x) => x.split('\n')[0].replace(/\d+ shop tags? .*/, 'shop tags')).sort());
  const state = () => [heard(), stored(), row(5).admin_cards];
  await setUp();
  const calls = await storeFails(0, '', tick);
  const all = state();
  assert.deepEqual([all[0].map((x) => x.length), all[2]], [[2, 1, 2, 3], []]);
  for (const [k, way, at] of everyFailure(calls, WAYS)) {
    await setUp();
    let out;
    await storeFails(k, way, async () => { out = await tick(); });
    assert.ok(out.snapshot && (out.snapshot.wrote === 3 || calls[k - 1] === 'snapshotRows'), at);
    for (let i = 0; i < 3; i += 1) { later(5 * MIN); await tick(); }
    assert.deepEqual(state(), all, at);
  }
});

for (const [who, status, told3] of [['who is still there is told everything then, once', 'active', 3], ['who left is told nothing, and is not tried for ever', 'inactive', 0]]) {
  test(`tick: while the staff list cannot be read nobody is written to; ${who}`, async () => {
    await put(ABDUL, { at: LONG_AGO });
    await put(ABDUL, { at: SATURDAY });
    await put(ABDUL, { at: SATURDAY + DAY, approvedBy: MUSA, name: 'Danjuma Stores' });
    clock = TEN;
    unreadable('Users');
    await tick();
    assert.deepEqual([sent(ABDUL), row(3).tagger_told_at], [[], null]);
    fake._store.get('Users')[3][5] = status;
    unreadable('Users', false);
    for (let i = 0; i < 3; i += 1) { later(5 * MIN); await tick(); }
    assert.equal(sent(ABDUL).length, told3);
    assert.ok(row(3).tagger_told_at);
  });
}

test('tick: a tag was deleted and the staff list cannot be read for more than an hour: the person is told once it can be', async () => {
  await put(ABDUL, { at: LONG_AGO });
  clock = TEN;
  unreadable('Users');
  for (let i = 0; i < 15; i += 1) { await tick(); later(5 * MIN); }
  unreadable('Users', false);
  await tick();
  assert.deepEqual([statuses(), sent(ABDUL)], [[], [DELETED]]);
});

test('tick: a person who cannot be reached does not stop the others; the days come from SHOP_TAG_DRAFT_DAYS, also while Settings cannot be read', async () => {
  setting('SHOP_TAG_DRAFT_DAYS', 20);
  await tick(); // read once
  unreadable('Settings'); // from here on the last figure read stands: the built-in 14 would delete two tags too early
  for (const [by, shop] of [[ABDUL, ''], [BALA, 'Blue gate']]) for (const at of [LONG_AGO, SATURDAY - 14 * DAY]) await put(by, { at, shop });
  clock = TEN;
  bot.refuse('sendMessage', (c) => c.chat === ABDUL);
  await tick();
  assert.deepEqual(sent(BALA), ['🗂 Your saved shop tag T-0003 ("Blue gate", 10-Dec-2026) was not sent in 20 days and was deleted.', '🗂 1 shop tag is saved and not sent. T-0004 is deleted in 5 days.']);
  assert.deepEqual(statuses(), ['2 saved', '4 saved']);
});

test('tick: one at a time; start() twice makes one timer, and stop() ends it', async (t) => {
  const [a, b] = await Promise.all([tick(), tick()]);
  assert.deepEqual([a.skipped, b.skipped], [undefined, 'running']);
  const every = t.mock.method(global, 'setInterval');
  const first = t.mock.method(global, 'setTimeout');
  const ended = t.mock.method(global, 'clearInterval');
  ticker.start(bot);
  ticker.start(bot);
  assert.deepEqual([every, first].map((m) => m.mock.calls.map((c) => c.arguments[1])), [[5 * MIN], [45 * 1000]]);
  assert.equal((await every.mock.calls[0].arguments[0]()).skipped, undefined); // what the timer runs is the tick
  ticker.stop();
  assert.ok(ended.mock.calls.some((c) => c.arguments[0] === every.mock.calls[0].result));
});

/* ── 7. a position is private ── */

const DIGITS = ['345678', '765432', '12.3456', '12.3457', '8.7654']; // of the made-up position: whole, cut or rounded
const leaks = (what) => DIGITS.filter((d) => print(what).includes(d));
/** An error of the Telegram library: it carries the request that was refused. */
const withRequest = (message) => Object.assign(new Error(message), { response: { request: { body: 'latitude=12.345678&longitude=8.765432' } } });

/**
 * Four tags from the tile to the last day, with every refusal on the way, through the real logger, log
 * sink and usage tracker. Returns every statement the bot sent to the database outside the tags' own
 * store, and every session as it was kept, at every step.
 */
async function life(t) {
  const pool = src('db/postgresPool');
  const sink = src('services/logSink');
  const usage = src('services/usageTracker');
  const kept = { statements: [], sessions: [] };
  t.mock.method(pool, 'isEnabled', () => !new Error().stack.includes('shopTagsRepository')); // the tags stay in the twin
  t.mock.method(pool, 'query', async (...statement) => { kept.statements.push(print(statement)); return { rows: [], rowCount: 0 }; });
  const { set } = sessionStore;
  t.mock.method(sessionStore, 'set', (uid, data) => { kept.sessions.push(print(data)); return set(uid, data); });
  usage.init();
  sink.start();
  const failing = (kind, how) => repo._internals.failNext(kind, { op: 'takePosition', ...how });
  for (const step of [
    // T-0001: approved
    () => tile(ABDUL), () => share(ABDUL), () => tap(ABDUL, 'Bello Fabrics'), () => tap(ABDUL, '✅ Send for approval'),
    () => tap(KRISHNA, '📍 Open to approve'), () => tap(KRISHNA, '☐ Cashmere'), () => tap(KRISHNA, '✅ Approve under Cashmere'),
    // T-0002: the map is refused once, the customer is named (near T-0001), rejected
    () => tile(ABDUL), () => share(ABDUL), () => tap(ABDUL, '⏳ Add customer later'), () => say(ABDUL, 'Blue gate'), () => tap(ABDUL, '✅ Send for approval'),
    () => { bot.refuse('sendLocation', undefined, { times: 1, why: withRequest('ETELEGRAM: 400 Bad Request: wrong place 12.345678, 8.765432') }); return tap(MUSA, '📍 Open to approve'); },
    () => tap(MUSA, '⬅ Waiting tags'), () => tap(MUSA, 'T-0002 · Abdul · "Blue gate" · 0 min'),
    () => tap(MUSA, '👤 Name the customer'), () => tap(MUSA, 'Bello Fabrics'), () => tap(MUSA, '❌ Reject'), () => tap(MUSA, 'Wrong position'),
    // refused by the database, by the store's own check, by the flow, by Telegram
    () => tile(ABDUL), () => { failing('not_saved', { code: '23514', constraint: 'shop_tags_position_ck' }); return share(ABDUL); },
    () => share(ABDUL, { location: { latitude: 95.345678, longitude: 8.765432 } }), () => share(ABDUL, { forward_date: 1 }), () => share(ABDUL, { venue: {} }),
    () => share(ABDUL, { date: 1 }), () => { bot.refuse('sendMessage', undefined, { times: 1, why: withRequest('ETELEGRAM: 400 Bad Request: chat not found') }); return share(ABDUL, { forward_date: 1 }); },
    // T-0003: saved with its answer lost, delivered twice; then one position too many, and one of a person who never asked
    () => { failing('unknown', { landed: true }); return share(ABDUL, { message_id: 6001 }); }, () => share(ABDUL, { message_id: 6001 }), () => share(ABDUL), () => share(BALA),
    // T-0004: an admin's own. Then, 15 days on, T-0003 is deleted, and the tab is written
    () => tile(KRISHNA), () => share(KRISHNA), () => tap(KRISHNA, 'Danjuma Stores'), () => tap(KRISHNA, '☐ Chinos'), () => tap(KRISHNA, '✅ Save'),
    () => { t.mock.method(src('repositories/jobRunsRepository'), 'since', async () => [lineOn('2027-01-18')]); later(15 * DAY + 120 * MIN); return tick(); }, // a morning line went out before
  ]) {
    await step();
    for (const id of PEOPLE) kept.sessions.push(print(sessionStore.get(id)));
  }
  await sink.flush();
  await usage.stop(); // with its last flush
  sink.stop();
  for (const on of ['onSet', 'onExpired', 'onCleared']) sessionStore[on](null);
  return kept;
}

for (const [where, proof, read] of [
  ['the console', /shopTagFlow position: shop tags: not_saved 23514 shop_tags_position_ck/, () => log],
  ['the log lines kept in the database', /INSERT INTO app_logs.*the map of T-0002 could not be sent: the send failed/s, (kept) => kept.statements.filter((x) => x.includes('app_logs'))],
  ['the usage events', /INSERT INTO usage_events.*'tag_shop'/s, (kept) => kept.statements.filter((x) => x.includes('INTO usage_events'))],
  ['any other statement sent to the database', /shop_tag_sweep/, (kept) => kept.statements],
  ['any sheet: the AuditLog, the ApprovalQueue, the ShopTags tab', /'T-0002',\s+'rejected'/, () => [...fake._store]],
  ['any text, button or toast of the bot', /📍 A forwarded position is not taken/, () => bot.calls.filter((c) => c.method !== 'sendLocation')],
  ['any session, at any step', /type: 'shop_tag_flow'.*step: 'shop_later'/s, (kept) => kept.sessions],
  ['the trail of the tags', /event: 'rejected'/, () => repo._internals.events()],
]) {
  test(`a position is not in ${where}`, async (t) => {
    const what = read(await life(t));
    assert.match(print(what), proof); // there was something to search
    assert.deepEqual(leaks(what), []);
  });
}

test('a position is in the map messages and in its own row; the row of a rejected tag has none', async (t) => {
  await life(t);
  const whole = ['345678', '765432', '12.3456', '8.7654'];
  assert.deepEqual(repo._internals.rows().map((r) => [r.id, r.status, leaks([r.lat, r.lng])]), [[1, 'approved', whole], [2, 'rejected', []], [4, 'approved', whole]]);
  assert.deepEqual(bot.calls.filter((c) => c.method === 'sendLocation').map((c) => [String(c.args.chatId), leaks(c)]), [[KRISHNA, whole], [MUSA, whole]]);
});

for (const [who, error, refuse] of [
  ['the store', Object.assign(new Error('a check was violated'), { detail: 'Failing row contains (1, saved, 12.345678, 8.765432).' }), (t, e) => t.mock.method(repo, 'takePosition', async () => { throw e; })],
  ['Telegram', withRequest('a check was violated'), (t, e) => bot.refuse('sendMessage', (c) => c.text.startsWith('📍'), { times: 1, why: e })],
]) {
  test(`an error of ${who} that carries the position beside its message: only the message is logged`, async (t) => {
    await tile(ABDUL);
    refuse(t, error);
    await share(ABDUL);
    assert.deepEqual(log.map((line) => line.replace(/^\[\S+\] /, '')), ['[WARN] shopTagFlow position: a check was violated']);
    assert.deepEqual(leaks(bot.calls), []);
  });
}

test('PostgreSQL refuses a position and sends the whole row back in its error: nothing of it is logged, kept or said', async (t) => {
  const pool = src('db/postgresPool');
  const sink = src('services/logSink');
  const kept = [];
  const client = { // the real store over a database that waits for this person's position and then refuses it
    release() {},
    async query(sql) {
      if (/AS opened_today/.test(sql)) return { rows: [{ open: true }] };
      if (!/SET (status = 'saved', )?lat/.test(sql)) return { rows: [] };
      throw Object.assign(new Error('bad value 12.345678'), { severity: 'ERROR', code: '23514', constraint: 'shop_tags_position_ck', detail: 'Failing row contains (1, saved, 12.345678, 8.765432).' });
    },
  };
  t.mock.method(pool, 'isEnabled', () => true);
  t.mock.method(pool, 'getPool', () => ({ connect: async () => client }));
  t.mock.method(pool, 'query', async (...statement) => { kept.push(print(statement)); return { rows: [] }; });
  sink.start();
  await share(ABDUL);
  await sink.flush();
  sink.stop();
  assert.equal(last(ABDUL).text, NOT_SAVED);
  for (const lines of [log, kept]) assert.match(lines.join('\n'), /shopTagFlow position: shop tags: not_saved 23514 shop_tags_position_ck/);
  assert.deepEqual(leaks([log, kept, bot.calls]), []);
});

test('an answer of Telegram that cannot be read is not logged: the card of an opened tag is a reply to its map, and the map is in it', async () => {
  await waiting();
  const answer = '{"ok":true,"result":{"message_id":9,"reply_to_message":{"location":{"latitude":12.345678,"longitude":8.765432';
  bot.refuse('sendMessage', (c) => c.text === OPENED, { times: 1, why: `EPARSE: Error parsing response: ${answer}` }); // what the Telegram library throws
  await tap(KRISHNA, '📍 Open to approve');
  assert.match(log.join('\n'), /shopTagFlow ao: EPARSE/);
  assert.deepEqual(leaks(log), []);
});
