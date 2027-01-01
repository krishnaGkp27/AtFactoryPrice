'use strict';

/**
 * TAG-1 — the contract of `src/repositories/shopTagsRepository.js`, as cases.
 *
 * The repository has two stores behind one API: PostgreSQL, and an in-memory
 * twin every other test of the feature runs on. ONE list of cases states what
 * each function answers, and it is run on both:
 *
 *   - on the twin by `test/unit/repositories/shopTagsRepository.test.js`;
 *   - on a real PostgreSQL by `scripts/shop-tags-sql-check.js`.
 *
 * A case is `{ name, run(repo, h) }`; the runner supplies
 * `h = { assert, reset(), age(id, field, ms), events(), sleep(ms) }`. Every
 * case starts by emptying the store. Two things are watched over ALL cases:
 * no answer and no error of any call but `positionOf` carries a coordinate
 * (`watched`), and every function of the API is called (`untouched`).
 *
 * Beside the cases: `rawRows` and `rawMoves`, rows and changes the table's own
 * rules refuse (or allow), each with the constraint's name. The twin writes
 * those rules a second time (`checkRow`, `guardMove`); the same lists are put
 * to the database, so the two cannot drift apart.
 *
 * Every person, customer, shop and position here is made up.
 */

/* ── the made-up world ─────────────────────────────────────────────── */

const ABDUL = '4242'; // tags shops
const BALA = '4343'; // tags shops too
const KRISHNA = '777'; // an admin
const MUSA = '888'; // another admin
const NOBODY = '5151'; // has never used the tile
const LONG_ID = '9223372036854775807'; // the largest number the column holds
/** Everybody a case writes as: a row of anyone else is not of this file's making. */
const PEOPLE = [ABDUL, BALA, KRISHNA, MUSA, NOBODY, LONG_ID];

const BELLO = { customerId: 'c1', customerName: 'Bello Fabrics' };
const DANJUMA = { customerId: 'c2', customerName: 'Danjuma Stores' };
const OPTIONS = ['Cashmere', 'Chinos', 'Senator'];

/** A position whose digits can be searched for: no time or id of a case holds them. */
const LAT = 67.891234;
const LNG = 123.456789;
const DIGITS = ['67.89', '123.45'];
const POSITION_WORDS = ['lat', 'lng', 'latitude', 'longitude', 'location', 'position', 'accuracy_m', 'tg_message_id'];
/** Metres in one degree of latitude on a globe of radius 6,371,000 m. */
const M_PER_DEGREE = (Math.PI / 180) * 6371000;
/** The place `m` metres north of (LAT, LNG). */
const north = (m) => ({ lat: LAT + m / M_PER_DEGREE, lng: LNG });

const SECOND = 1000;
const MINUTE = 60 * SECOND;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
/** "Just inside" a limit. Just outside = the limit itself: the clock has moved on by then. */
const INSIDE = 10 * SECOND;

/** The tag view of a row that has nothing yet: exactly the contract's fields. */
const EMPTY = Object.freeze({
  id: 0, status: '', rev: 0, by: '', at: null, awaitingPosition: false, accuracy: null,
  customerId: null, customerName: null, shopName: null, shopKind: null, placeName: null,
  hint: [], options: [], categories: [],
  sentAt: null, namedBy: null, namedAt: null, decidedBy: null, decidedAt: null, rejectReason: null, ownAdmin: false,
  ui: {}, adminCards: [], adminsToldAt: null, taggerToldAt: null, remindedAt: null,
  removedBy: null, removedAt: null, removeReason: null,
});
const STATUSES = ['open', 'saved', 'waiting', 'approved', 'rejected', 'removed'];

/* ── what is watched over every call ───────────────────────────────── */

const called = new Set();

/** Fail when a value carries a coordinate: under its name, or as digits anywhere. */
function noPosition(assert, what, value) {
  const walk = (v) => {
    if (Array.isArray(v)) { v.forEach(walk); return; }
    if (!v || typeof v !== 'object') return;
    for (const key of Object.keys(v)) {
      assert.ok(!POSITION_WORDS.includes(key), `${what} carries a field named ${key}`);
      walk(v[key]);
    }
  };
  walk(value);
  const text = JSON.stringify(value === undefined ? null : value);
  for (const d of DIGITS) assert.ok(!text.includes(d), `${what} carries the digits of a position`);
}

/** The API, with every answer and every error of every call looked through for a position. */
function watched(repo, h) {
  const out = {};
  for (const name of Object.keys(repo)) {
    if (typeof repo[name] !== 'function' || name === 'ShopTagError') continue;
    if (name === 'available') { out[name] = () => { called.add(name); return repo[name](); }; continue; }
    out[name] = async (...args) => {
      called.add(name);
      let answer;
      try {
        answer = await repo[name](...args);
      } catch (e) {
        noPosition(h.assert, `the error of ${name}`, { message: e.message, stack: e.stack, ...e });
        throw e;
      }
      if (name !== 'positionOf') noPosition(h.assert, `the answer of ${name}`, answer);
      return answer;
    };
  }
  return out;
}

/** The functions of the API no case has called so far (to be asked after the last case). */
function untouched(repo) {
  return Object.keys(repo)
    .filter((name) => typeof repo[name] === 'function' && name !== 'ShopTagError' && !called.has(name));
}

/* ── helpers of the cases ──────────────────────────────────────────── */

function kit(repo, h) {
  const { assert } = h;
  let message = 900;
  const yes = async (what, answer) => assert.equal(await answer, true, what);

  const k = {
    /** A new Telegram message id. */
    msg() { message += 1; return message; },

    /** A position message of `by`. */
    take(by, o = {}) {
      return repo.takePosition({ by, lat: LAT, lng: LNG, accuracy: 17.5, messageId: k.msg(), at: new Date(), ...o });
    },

    /** A time the store wrote a moment ago, as an ISO string. */
    fresh(v, what) {
      assert.match(String(v), /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/, `${what} is an ISO time`);
      assert.ok(Math.abs(Date.now() - new Date(v).getTime()) < MINUTE, `${what} is now`);
      return v;
    },

    /* tags in every state; `o` may move the position, name the customer, the admin, the categories */

    async saved(by = ABDUL, o = {}) {
      const { id } = await repo.openWait(by);
      const r = await k.take(by, o);
      assert.deepEqual([r.outcome, r.id], ['saved', id]);
      return id;
    },
    /** Saved, with a customer and the category list: it can be sent. */
    async ready(by = ABDUL, { customer = BELLO, options = OPTIONS, ...at } = {}) {
      const id = await k.saved(by, at);
      await yes('the customer is set', repo.setCustomer(id, by, customer));
      await yes('the category list is set', repo.setOptions(id, by, options));
      return id;
    },
    async waiting(by = ABDUL, o = {}) {
      const id = await k.ready(by, o);
      await yes('it is sent', repo.send(id, by, OPTIONS));
      return id;
    },
    async approved(by = ABDUL, { admin = KRISHNA, categories = ['Chinos'], ...o } = {}) {
      const id = await k.waiting(by, o);
      await yes('it is approved', repo.approve(id, admin, { rev: await k.rev(id), categories }));
      return id;
    },
    async rejected(by = ABDUL, { admin = KRISHNA, reason = 'Not a shop', ...o } = {}) {
      const id = await k.waiting(by, o);
      await yes('it is rejected', repo.reject(id, admin, reason));
      return id;
    },
    async removed(by = ABDUL, { remover = MUSA, why = 'Closed', ...o } = {}) {
      const id = await k.approved(by, o);
      await yes('it is removed', repo.remove(id, remover, why));
      return id;
    },
    /** An admin's own tag, saved as a place at once. */
    async own(admin = KRISHNA, { categories = ['Chinos'], ...o } = {}) {
      const id = await k.ready(admin, o);
      await yes('it is saved by its own admin', repo.ownSave(id, admin, categories));
      return id;
    },
    async inStatus(status, by = ABDUL) {
      if (status === 'open') return (await repo.openWait(by)).id;
      return k[status === 'saved' ? 'ready' : status](by);
    },

    /* what a tag is */

    async rev(id) { return (await repo.get(id)).rev; },
    /** The trail of one tag: [[event, actor, detail], …], oldest first. */
    async trail(id) {
      return (await h.events()).filter((e) => Number(e.tag_id) === id).map((e) => [e.event, e.actor, e.detail]);
    },
    async all(id) {
      return { tag: await repo.get(id), position: await repo.positionOf(id), trail: await k.trail(id) };
    },

    /* assertions */

    yes,
    /** `call` is refused: it answers false, and nothing at all changed about the tag(s). */
    async refused(what, ids, call) {
      const list = Array.isArray(ids) ? ids : [ids];
      const look = async () => { const out = []; for (const id of list) out.push(await k.all(id)); return out; };
      const before = await look();
      assert.equal(await call(), false, `${what}: refused`);
      assert.deepEqual(await look(), before, `${what}: nothing changed`);
    },
    /** `call` is turned down by the repository's own checks, before any statement. */
    async bad(what, call) {
      let err = null;
      try { await call(); } catch (e) { err = e; }
      assert.ok(err, `${what}: turned down`);
      assert.equal(err.name, 'ShopTagError', `${what}: ${err.name} ${err.message}`);
      assert.deepEqual({ ...err, constraint: '' }, { kind: 'bad_input', code: '', constraint: '', down: false }, what);
      assert.match(err.message, /^shop tags: bad_input( \w+)?$/, `${what}: the message names the argument, never its value`);
    },
    /** The change `patch` is all that happened to a tag between `before` and now. */
    async only(id, before, patch, what) {
      const tag = await repo.get(id);
      const want = { ...before, ...patch };
      for (const [key, v] of Object.entries(patch)) if (v === k.NOW) want[key] = k.fresh(tag[key], key);
      assert.deepEqual(tag, want, what);
      return tag;
    },
    NOW: Symbol('now'),
  };
  return k;
}

const cases = [];
/** One case: the store is emptied, then `fn(repo, h, k)`. */
function it(name, fn) {
  cases.push({
    name,
    async run(repo, h) {
      await h.reset();
      const api = watched(repo, h);
      await fn(api, h, kit(api, h));
    },
  });
}

it('available: there is a store, and it says so at once', async (repo, h) => {
  h.assert.equal(repo.available(), true);
});

/* ── the wait for a position ───────────────────────────────────────── */

it('openWait: ONE open row a person; a second tap starts its time and its notes again', async (repo, h, k) => {
  const { assert } = h;
  const first = await repo.openWait(ABDUL);
  assert.deepEqual(first, { id: first.id });
  assert.ok(Number.isSafeInteger(first.id), 'the id is a number');
  const row = await repo.get(first.id);
  k.fresh(row.at, 'at');
  assert.deepEqual(row, { ...EMPTY, id: first.id, status: 'open', by: ABDUL, at: row.at });
  assert.equal(await repo.positionOf(first.id), null);

  await k.yes('notes', repo.setUi(first.id, { card: 11, line: 12 }));
  await h.age(first.id, 'tagged_at', HOUR);
  assert.deepEqual(await repo.openWait(Number(ABDUL)), first, 'the same row, whether the id came as text or as a number');
  const again = await repo.get(first.id);
  k.fresh(again.at, 'at');
  assert.deepEqual(again.ui, {}, 'the message ids of the earlier tap are gone');

  const other = await repo.openWait(BALA);
  assert.notEqual(other.id, first.id, 'another person waits on a row of their own');
  assert.equal((await repo.get(first.id)).status, 'open');
  assert.deepEqual(await h.events(), [], 'a wait is not a tag yet: no trail row');
});

it('openWait: the person\'s saved tags stop waiting for a new position, another person\'s do not', async (repo, h, k) => {
  const { assert } = h;
  const mine = await k.saved(ABDUL);
  const theirs = await k.saved(BALA);
  await k.yes('armed', repo.armPosition(mine, ABDUL));
  await k.yes('armed', repo.armPosition(theirs, BALA));
  const before = await repo.get(mine);
  await repo.openWait(ABDUL);
  await k.only(mine, before, { awaitingPosition: false });
  assert.equal((await repo.get(theirs)).awaitingPosition, true);
});

it('armPosition: a saved tag waits for a new position, and it is the ONLY thing of that person that waits', async (repo, h, k) => {
  const { assert } = h;
  const one = await k.saved();
  const two = await k.saved();
  const open = (await repo.openWait(ABDUL)).id;
  const before = await k.all(one);
  await k.yes('armed', repo.armPosition(one, ABDUL));
  await k.only(one, before.tag, { awaitingPosition: true });
  assert.deepEqual([await repo.positionOf(one), await k.trail(one)], [before.position, before.trail], 'the position it has stays until a new one comes');
  assert.equal(await repo.get(open), null, 'the open row is gone');

  await k.yes('armed', repo.armPosition(two, ABDUL));
  assert.equal((await repo.get(one)).awaitingPosition, false, 'the other tag stopped waiting');
  assert.equal((await repo.get(two)).awaitingPosition, true);
});

it('armPosition: refused for another person\'s tag, a tag that is not saved, no tag — and then no open row is touched', async (repo, h, k) => {
  const { assert } = h;
  const mine = await k.saved(ABDUL);
  const sent = await k.waiting(BALA);
  const abdulOpen = (await repo.openWait(ABDUL)).id;
  const balaOpen = (await repo.openWait(BALA)).id;
  await k.refused('another person\'s tag', [mine, abdulOpen, balaOpen], () => repo.armPosition(mine, BALA));
  await k.refused('a sent tag', [sent, balaOpen], () => repo.armPosition(sent, BALA));
  await k.refused('an open row', [balaOpen], () => repo.armPosition(balaOpen, BALA));
  assert.equal(await repo.armPosition(999, ABDUL), false, 'no such tag');
  assert.equal((await repo.get(abdulOpen)).status, 'open');
});

it('positionWait: a person who never opened the tile', async (repo, h) => {
  h.assert.deepEqual(await repo.positionWait(ABDUL), { open: false, armedId: null, takenId: null, openedToday: false });
  h.assert.deepEqual(await repo.positionWait(ABDUL, { messageId: 901 }), { open: false, armedId: null, takenId: null, openedToday: false });
});

it('positionWait · open: the tile waits for openMaxHours (24), and no longer', async (repo, h) => {
  const { assert } = h;
  const open = async (o) => (await repo.positionWait(ABDUL, o)).open;
  const { id } = await repo.openWait(ABDUL);
  assert.deepEqual(await repo.positionWait(ABDUL), { open: true, armedId: null, takenId: null, openedToday: true });
  assert.equal((await repo.positionWait(BALA)).open, false, 'not for another person');
  await h.age(id, 'tagged_at', 24 * HOUR - INSIDE);
  assert.equal(await open(), true, 'a moment before the end');
  assert.equal(await open({ openMaxHours: 23 }), false, 'a shorter limit');
  await h.age(id, 'tagged_at', INSIDE);
  assert.equal(await open(), false, 'at the end');
  assert.equal(await open({ openMaxHours: 25 }), true, 'a longer limit');
  await h.age(id, 'tagged_at', HOUR);
  assert.equal(await open({ openMaxHours: 25 }), false);
});

it('positionWait · armed: a saved tag waits for replaceWindowMin (30), and no longer; arming it again starts the time again', async (repo, h, k) => {
  const { assert } = h;
  const armed = async (o) => (await repo.positionWait(ABDUL, o)).armedId;
  const id = await k.saved();
  assert.equal(await armed(), null, 'a saved tag does not wait by itself');
  await repo.armPosition(id, ABDUL);
  assert.deepEqual(await repo.positionWait(ABDUL), { open: false, armedId: id, takenId: null, openedToday: true });
  assert.equal((await repo.positionWait(BALA)).armedId, null, 'not for another person');
  await h.age(id, 'await_position_at', 30 * MINUTE - INSIDE);
  assert.equal(await armed(), id, 'a moment before the end');
  assert.equal(await armed({ replaceWindowMin: 29 }), null, 'a shorter limit');
  await h.age(id, 'await_position_at', INSIDE);
  assert.equal(await armed(), null, 'at the end');
  assert.equal(await armed({ replaceWindowMin: 31 }), id, 'a longer limit');
  await repo.armPosition(id, ABDUL);
  assert.equal(await armed(), id, 'armed again');
  await repo.send(id, ABDUL, OPTIONS);
  assert.equal(await armed(), id, 'not sent: it has no customer yet, so it still waits');
  await repo.setCustomer(id, ABDUL, BELLO);
  await k.yes('sent', repo.send(id, ABDUL, OPTIONS));
  assert.equal(await armed(), null, 'a sent tag never takes a new position');
});

it('positionWait · taken: the tag this very message made, in any status, and only this person\'s', async (repo, h, k) => {
  const { assert } = h;
  const taken = async (by, messageId) => (await repo.positionWait(by, { messageId })).takenId;
  const messageId = k.msg();
  const id = await k.waiting(ABDUL, { messageId });
  assert.equal(await taken(ABDUL, messageId), id);
  assert.equal(await taken(ABDUL, messageId + 1), null, 'another message');
  assert.equal(await taken(BALA, messageId), null, 'the same number in another chat is another message');
  assert.equal((await repo.positionWait(ABDUL)).takenId, null, 'no message given');
  await k.yes('rejected', repo.reject(id, KRISHNA, 'Not a shop'));
  assert.equal(await taken(ABDUL, messageId), id, 'also when its position is gone');
});

it('positionWait · openedToday: any row of the person in the last 12 hours, and no older', async (repo, h, k) => {
  const { assert } = h;
  const today = async (by = ABDUL) => (await repo.positionWait(by)).openedToday;
  const id = await k.waiting();
  assert.equal(await today(), true, 'whatever its status');
  assert.equal(await today(BALA), false);
  await h.age(id, 'tagged_at', 12 * HOUR - INSIDE);
  assert.equal(await today(), true, 'a moment before the end');
  await h.age(id, 'tagged_at', INSIDE);
  assert.equal(await today(), false, 'at the end');
  await repo.openWait(ABDUL);
  assert.equal(await today(), true, 'an open row counts');
});

it('positionWait is a read: it takes nothing', async (repo, h, k) => {
  const armed = await k.saved(ABDUL);
  await repo.armPosition(armed, ABDUL);
  const open = (await repo.openWait(BALA)).id;
  const before = [await k.all(armed), await k.all(open)];
  const first = await repo.positionWait(ABDUL, { messageId: k.msg() });
  h.assert.deepEqual(await repo.positionWait(ABDUL, { messageId: k.msg() }), first);
  await repo.positionWait(BALA, { messageId: k.msg() });
  h.assert.deepEqual([await k.all(armed), await k.all(open)], before);
});

/* ── a position arrives ────────────────────────────────────────────── */

it('takePosition · saved: the open row becomes the tag, and its notes are handed back', async (repo, h, k) => {
  const { assert } = h;
  const { id } = await repo.openWait(ABDUL);
  await repo.setUi(id, { card: 11, line: 12 });
  const at = new Date(Date.now() - 90 * SECOND);
  const r = await repo.takePosition({ by: Number(ABDUL), lat: LAT, lng: LNG, accuracy: 17.5, messageId: 901, at });
  assert.deepEqual(r, { outcome: 'saved', id, ui: { card: 11, line: 12 } });
  assert.deepEqual(await repo.get(id), {
    ...EMPTY, id, status: 'saved', by: ABDUL, at: at.toISOString(), accuracy: 17.5, ui: { card: 11, line: 12 },
  });
  assert.deepEqual(await repo.positionOf(id), { lat: LAT, lng: LNG, accuracy: 17.5 }, 'to the last digit');
  assert.deepEqual(await k.trail(id), [['saved', ABDUL, {}]]);
  assert.equal((await repo.positionWait(ABDUL)).open, false, 'nothing waits any longer');
});

it('takePosition · duplicate: one message is one tag, whatever became of it, and nothing else takes it', async (repo, h, k) => {
  const { assert } = h;
  const messageId = k.msg();
  const id = await k.ready(ABDUL, { messageId });
  const open = (await repo.openWait(ABDUL)).id; // the next wait has begun when the message comes again
  const again = async (status) => {
    const before = [await k.all(id), await k.all(open)];
    assert.deepEqual(await k.take(ABDUL, { messageId, ...north(500) }), { outcome: 'duplicate', id, status });
    assert.deepEqual([await k.all(id), await k.all(open)], before, `${status}: nothing changed`);
  };
  await again('saved');
  await repo.send(id, ABDUL, OPTIONS);
  await again('waiting');
  await repo.approve(id, KRISHNA, { rev: await k.rev(id), categories: ['Chinos'] });
  await again('approved');
  await repo.remove(id, MUSA, 'Closed');
  await again('removed');
  // The same number in another person's chat is another message.
  await repo.openWait(BALA);
  assert.equal((await k.take(BALA, { messageId })).outcome, 'saved');
});

it('takePosition · duplicate: also while that tag waits for a new position, and when it was rejected', async (repo, h, k) => {
  const { assert } = h;
  const messageId = k.msg();
  const id = await k.ready(ABDUL, { messageId });
  await repo.armPosition(id, ABDUL);
  assert.deepEqual(await k.take(ABDUL, { messageId }), { outcome: 'duplicate', id, status: 'saved' });
  assert.equal((await repo.get(id)).awaitingPosition, true, 'it still waits for a NEW one');
  await repo.send(id, ABDUL, OPTIONS);
  await repo.reject(id, KRISHNA, 'Not a shop');
  assert.deepEqual(await k.take(ABDUL, { messageId }), { outcome: 'duplicate', id, status: 'rejected' });
  assert.equal(await repo.positionOf(id), null, 'the position of a rejected tag does not come back');
});

it('takePosition · replaced: the saved tag that waits takes the new position and keeps its answers', async (repo, h, k) => {
  const { assert } = h;
  const first = k.msg();
  const id = await k.ready(ABDUL, { messageId: first });
  await repo.setPlaceName(id, ABDUL, 'Main shop');
  await repo.toggleHint(id, ABDUL, 'Senator');
  await repo.setUi(id, { card: 11 });
  const before = await repo.get(id);
  await repo.armPosition(id, ABDUL);

  const messageId = k.msg();
  const at = new Date(Date.now() - 5 * SECOND);
  const there = north(40);
  assert.deepEqual(await k.take(ABDUL, { ...there, accuracy: 6, messageId, at: at.toISOString() }), { outcome: 'replaced', id });
  await k.only(id, before, { rev: before.rev + 1, at: at.toISOString(), accuracy: 6 });
  assert.deepEqual(await repo.positionOf(id), { ...there, accuracy: 6 });
  assert.deepEqual(await k.trail(id), [['saved', ABDUL, {}], ['position', ABDUL, {}]]);
  assert.equal((await repo.positionWait(ABDUL, { messageId })).takenId, id, 'the tag is this message now');
  assert.equal((await repo.positionWait(ABDUL, { messageId: first })).takenId, null);
  assert.deepEqual(await k.take(ABDUL), { outcome: 'none', openedToday: true }, 'it took one, not every one');
});

it('takePosition · the windows: an armed tag for 30 minutes, an open row for 24 hours, and no longer', async (repo, h, k) => {
  const { assert } = h;
  const id = await k.saved();
  await repo.armPosition(id, ABDUL);
  await h.age(id, 'await_position_at', 30 * MINUTE);
  const before = await k.all(id);
  assert.deepEqual(await k.take(ABDUL), { outcome: 'none', openedToday: true }, 'armed 30 minutes ago');
  assert.deepEqual(await k.all(id), before, 'the tag keeps the position it has');
  assert.deepEqual(await k.take(ABDUL, { replaceWindowMin: 31 }), { outcome: 'replaced', id }, 'a longer limit');
  await repo.armPosition(id, ABDUL);
  await h.age(id, 'await_position_at', 30 * MINUTE - INSIDE);
  assert.deepEqual(await k.take(ABDUL, { replaceWindowMin: 29 }), { outcome: 'none', openedToday: true }, 'a shorter limit');
  assert.deepEqual(await k.take(ABDUL), { outcome: 'replaced', id }, 'a moment before the end');

  const open = (await repo.openWait(BALA)).id;
  await h.age(open, 'tagged_at', 24 * HOUR);
  assert.deepEqual(await k.take(BALA), { outcome: 'none', openedToday: false }, 'opened a day ago');
  assert.equal((await repo.get(open)).status, 'open');
  assert.equal((await k.take(BALA, { openMaxHours: 25 })).outcome, 'saved', 'a longer limit');
  const next = (await repo.openWait(BALA)).id;
  await h.age(next, 'tagged_at', 24 * HOUR - INSIDE);
  assert.equal((await k.take(BALA, { openMaxHours: 23 })).outcome, 'none', 'a shorter limit');
  assert.equal((await k.take(BALA)).outcome, 'saved', 'a moment before the end');
});

it('takePosition · none: nothing waits; openedToday = the person used the tile in the last 12 hours', async (repo, h, k) => {
  const { assert } = h;
  assert.deepEqual(await k.take(ABDUL), { outcome: 'none', openedToday: false }, 'never opened');
  assert.deepEqual(await h.events(), []);
  const id = await k.waiting(ABDUL);
  const before = await k.all(id);
  assert.deepEqual(await k.take(ABDUL), { outcome: 'none', openedToday: true });
  await h.age(id, 'tagged_at', 12 * HOUR - INSIDE);
  assert.deepEqual(await k.take(ABDUL), { outcome: 'none', openedToday: true });
  await h.age(id, 'tagged_at', INSIDE);
  assert.deepEqual(await k.take(ABDUL), { outcome: 'none', openedToday: false });
  await repo.openWait(BALA);
  assert.deepEqual(await k.take(ABDUL), { outcome: 'none', openedToday: false }, 'another person\'s wait is not theirs');
  assert.deepEqual([(await repo.positionOf(id)), (await k.trail(id))], [before.position, before.trail]);
});

it('takePosition: what is not a position, a message or a time is turned down before any statement', async (repo, h, k) => {
  const { assert } = h;
  const { id } = await repo.openWait(ABDUL);
  const before = await k.all(id);
  const wrong = {
    lat: [90.000001, -90.000001, 181, NaN, Infinity, '12.5', null, undefined],
    lng: [180.000001, -180.000001, NaN, -Infinity, '8.5', null, undefined],
    accuracy: [-0.1, NaN, Infinity, '12'],
    messageId: [0, -1, 1.5, NaN, '901', null, undefined],
    at: [new Date(NaN), 'yesterday', '', 1767225600, null, undefined],
  };
  for (const [field, values] of Object.entries(wrong)) {
    for (const v of values) await k.bad(`${field} = ${String(v)} (${typeof v})`, () => k.take(ABDUL, { [field]: v }));
  }
  assert.deepEqual(await k.all(id), before, 'the tile still waits');
  assert.equal((await k.take(ABDUL)).outcome, 'saved');
});

it('takePosition: the edges of the map, and an accuracy of nothing, zero, or many digits', async (repo, h, k) => {
  const { assert } = h;
  for (const [lat, lng, accuracy, kept] of [
    [90, 180, 0, 0], [-90, -180, null, null], [0, 0, undefined, null], [-0.000001, 0.0000001, 12.3456789, 12.345679],
  ]) {
    const id = await k.saved(ABDUL, { lat, lng, accuracy });
    assert.deepEqual(await repo.positionOf(id), { lat, lng, accuracy: kept }, `${kept}`);
    assert.equal((await repo.get(id)).accuracy, kept);
  }
});

/* ── reads ─────────────────────────────────────────────────────────── */

it('get: exactly the fields of the tag view, each with its value, through a whole life', async (repo, h, k) => {
  const { assert } = h;
  const at = new Date(Date.now() - 2 * MINUTE);
  const id = await k.saved(ABDUL, { at });
  await repo.setCustomer(id, ABDUL, BELLO);
  await repo.setPlaceName(id, ABDUL, 'Main shop');
  await repo.setOptions(id, ABDUL, OPTIONS);
  await repo.toggleHint(id, ABDUL, 'Senator');
  await repo.setUi(id, { card: 11 });
  await repo.send(id, ABDUL, OPTIONS);
  await repo.addAdminCard(id, { a: KRISHNA, m: 21, k: 'n' });
  await repo.claimAdminsTold([id]);
  await repo.remind(id, ABDUL);
  await repo.name(id, MUSA, { ...DANJUMA, was: 'c1' });
  await repo.approve(id, KRISHNA, { rev: await k.rev(id), categories: ['Cashmere', 'Chinos'] });
  await repo.claimTaggerTold(id);
  await repo.remove(id, MUSA, 'Closed');
  const tag = await repo.get(id);
  const times = {};
  for (const f of ['sentAt', 'namedAt', 'decidedAt', 'adminsToldAt', 'taggerToldAt', 'remindedAt', 'removedAt']) times[f] = k.fresh(tag[f], f);
  assert.deepEqual(tag, {
    id, status: 'removed', rev: 6, by: ABDUL, at: at.toISOString(), awaitingPosition: false, accuracy: 17.5,
    customerId: 'c2', customerName: 'Danjuma Stores', shopName: null, shopKind: null, placeName: 'Main shop',
    hint: ['Senator'], options: OPTIONS, categories: ['Cashmere', 'Chinos'],
    namedBy: MUSA, decidedBy: KRISHNA, rejectReason: null, ownAdmin: false,
    ui: { card: 11 }, adminCards: [{ a: KRISHNA, m: 21, k: 'n' }],
    removedBy: MUSA, removeReason: 'Closed', ...times,
  });
  assert.deepEqual(Object.keys(EMPTY).sort(), Object.keys(tag).sort());
  assert.equal(await repo.get(id + 1), null, 'no such tag');
});

it('get hands out copies: what a caller does to an answer, or to a list it gave, changes nothing', async (repo, h, k) => {
  const { assert } = h;
  const id = await k.saved();
  const mine = [...OPTIONS];
  const note = { card: 11, more: { a: 1 } };
  await repo.setOptions(id, ABDUL, mine);
  await repo.setUi(id, note);
  await repo.toggleHint(id, ABDUL, 'Chinos');
  await repo.addAdminCard(id, { a: KRISHNA, m: 21, k: 'n' });
  mine.push('Lace');
  note.more.a = 2;
  const before = await repo.get(id);
  const got = await repo.get(id);
  got.options.push('Lace'); got.hint.length = 0; got.categories.push('x'); got.ui.more.a = 3; got.ui.y = 1;
  got.adminCards[0].m = 99; got.adminCards.push({});
  assert.deepEqual(await repo.get(id), before);
  assert.deepEqual([before.options, before.ui], [OPTIONS, { card: 11, more: { a: 1 } }]);
});

it('positionOf: only a tag that has a position', async (repo, h, k) => {
  const { assert } = h;
  for (const status of STATUSES) {
    const id = await k.inStatus(status);
    const want = ['open', 'rejected'].includes(status) ? null : { lat: LAT, lng: LNG, accuracy: 17.5 };
    assert.deepEqual(await repo.positionOf(id), want, status);
  }
  assert.equal(await repo.positionOf(999), null);
});

it('near: the same customer\'s approved or waiting tags, to the whole metre, nearest first', async (repo, h, k) => {
  const { assert } = h;
  const me = await k.ready(ABDUL);
  const at51 = await k.waiting(ABDUL, north(50.6));
  const at50 = await k.waiting(BALA, north(50.4));
  const at30 = await k.approved(BALA, north(-30));
  await k.waiting(ABDUL, { ...north(5), customer: DANJUMA }); // another customer
  await k.ready(ABDUL, north(5)); // not sent
  await k.rejected(ABDUL, north(5)); // no position any more
  await k.removed(ABDUL, north(5)); // no place any more
  const row = async (id, m) => {
    const t = await repo.get(id);
    return { id, m, status: t.status, by: t.by, at: t.at, placeName: t.placeName };
  };
  assert.deepEqual(await repo.near(me, 50), [await row(at30, 30), await row(at50, 50)], 'from a saved tag');
  assert.deepEqual((await repo.near(me, 51)).map((x) => [x.id, x.m]), [[at30, 30], [at50, 50], [at51, 51]]);
  assert.deepEqual((await repo.near(me, 30)).map((x) => x.id), [at30], 'exactly as far');
  assert.deepEqual(await repo.near(me, 29), []);
  assert.deepEqual((await repo.near(at30, 1000)).map((x) => x.m), [80, 81], 'from a place, without itself');
});

it('near: nothing for a tag with no customer, no position, or no tag', async (repo, h, k) => {
  const { assert } = h;
  await k.approved(BALA);
  const nobody = await k.saved(ABDUL);
  assert.deepEqual(await repo.near(nobody, 1000), [], 'no customer');
  await repo.setShop(nobody, ABDUL, { shopName: 'Bello Fabrics', shopKind: 'later' });
  assert.deepEqual(await repo.near(nobody, 1000), [], 'a typed name is not a customer');
  assert.deepEqual(await repo.near(await k.rejected(ABDUL), 1000), [], 'no position');
  assert.deepEqual(await repo.near((await repo.openWait(ABDUL)).id, 1000), []);
  assert.deepEqual(await repo.near(999, 1000), []);
});

it('near: the distance is the one on a globe', async (repo, h, k) => {
  const { assert } = h;
  const metres = async (customerId, a, b) => {
    const customer = { customerId, customerName: customerId };
    const one = await k.ready(ABDUL, { customer, lat: a[0], lng: a[1] });
    await k.waiting(BALA, { customer, lat: b[0], lng: b[1] });
    return (await repo.near(one, 30000000)).map((x) => x.m);
  };
  assert.deepEqual(await metres('same', [LAT, LNG], [LAT, LNG]), [0]);
  assert.deepEqual(await metres('north', [10, 5], [11, 5]), [111195], 'a degree of latitude');
  assert.deepEqual(await metres('east', [60, 5], [60, 5.001]), [56], 'at 60 degrees a degree of longitude is half as long');
  assert.deepEqual(await metres('dateline', [0, 179.9999], [0, -179.9999]), [22], 'across the 180 degree line');
  assert.deepEqual(await metres('antipode', [0, 0], [0, 180]), [20015087], 'the other side of the world');
});

it('mine: a person\'s own tags of the statuses asked for, newest first, page by page', async (repo, h, k) => {
  const { assert } = h;
  const made = {};
  for (const s of ['saved', 'waiting', 'approved', 'rejected', 'removed']) made[s] = await k.inStatus(s, ABDUL);
  const last = await k.waiting(ABDUL);
  await k.waiting(BALA);
  await repo.openWait(ABDUL);
  const ids = async (o) => { const r = await repo.mine(ABDUL, o); return [r.rows.map((t) => t.id), r.total]; };
  assert.deepEqual(await ids({ statuses: ['waiting'] }), [[last, made.waiting], 2]);
  assert.deepEqual(await ids({ statuses: ['saved', 'waiting', 'approved', 'rejected', 'removed'] }),
    [[last, made.removed, made.rejected, made.approved, made.waiting, made.saved], 6]);
  assert.deepEqual(await ids({ statuses: ['rejected', 'approved'], limit: 1 }), [[made.rejected], 2]);
  assert.deepEqual(await ids({ statuses: ['rejected', 'approved'], limit: 1, offset: 1 }), [[made.approved], 2]);
  assert.deepEqual(await ids({ statuses: ['waiting'], offset: 5 }), [[], 2], 'past the end: no rows, the same total');
  assert.deepEqual((await repo.mine(ABDUL, { statuses: ['approved'] })).rows, [await repo.get(made.approved)], 'tag views');
  assert.deepEqual(await repo.mine(NOBODY, { statuses: ['saved'] }), { rows: [], total: 0 });
  for (const statuses of [[], undefined, 'saved', ['open'], ['saved', 'lost']]) {
    await k.bad(`statuses = ${JSON.stringify(statuses)}`, () => repo.mine(ABDUL, { statuses }));
  }
});

it('the lists show eight at a time unless they are told otherwise', async (repo, h, k) => {
  const { assert } = h;
  const ids = [];
  for (let i = 0; i < 9; i += 1) ids.push(await k.waiting());
  const page = (r) => [r.rows.length, r.total];
  assert.deepEqual(page(await repo.mine(ABDUL, { statuses: ['waiting'] })), [8, 9]);
  assert.deepEqual(page(await repo.waiting()), [8, 9]);
  assert.deepEqual((await repo.waiting({ offset: 8 })).rows.map((t) => t.id), [ids[8]]);
  for (const id of ids) await k.yes('approved', repo.approve(id, KRISHNA, { rev: await k.rev(id), categories: ['Chinos'] }));
  assert.deepEqual(page(await repo.placesList()), [8, 9]);
  assert.deepEqual((await repo.placesList({ offset: 8 })).rows.map((p) => p.id), [ids[8]]);
});

it('counts: a person\'s tags by status; sendable = saved with a customer or a shop name', async (repo, h, k) => {
  const { assert } = h;
  assert.deepEqual(await repo.counts(ABDUL), { saved: 0, sendable: 0, waiting: 0, approved: 0, rejected: 0 });
  await k.saved(); // names nobody yet
  await k.ready();
  const shop = await k.saved();
  await repo.setShop(shop, ABDUL, { shopName: 'Green gate', shopKind: 'new' });
  await k.waiting(); await k.waiting();
  await k.approved(); await k.rejected(); await k.removed();
  await k.waiting(BALA);
  await repo.openWait(ABDUL);
  assert.deepEqual(await repo.counts(ABDUL), { saved: 3, sendable: 2, waiting: 2, approved: 1, rejected: 1 });
});

it('waiting, waitingCount: every waiting tag, the one sent first at the top', async (repo, h, k) => {
  const { assert } = h;
  assert.deepEqual([await repo.waiting(), await repo.waitingCount()], [{ rows: [], total: 0 }, 0]);
  const a = await k.waiting(ABDUL);
  const b = await k.waiting(BALA);
  const c = await k.waiting(ABDUL);
  for (const s of ['open', 'saved', 'approved', 'rejected', 'removed']) await k.inStatus(s, BALA);
  await h.age(b, 'sent_at', HOUR);
  const ids = async (o) => { const r = await repo.waiting(o); return [r.rows.map((t) => t.id), r.total]; };
  assert.deepEqual(await ids(), [[b, a, c], 3]);
  assert.deepEqual(await ids({ limit: 2 }), [[b, a], 3]);
  assert.deepEqual(await ids({ limit: 2, offset: 2 }), [[c], 3]);
  assert.deepEqual((await repo.waiting()).rows[0], await repo.get(b), 'tag views');
  assert.equal(await repo.waitingCount(), 3);
});

it('savedCounts, unsentByPerson: who has unsent tags, how many, and since when', async (repo, h, k) => {
  const { assert } = h;
  assert.deepEqual([await repo.savedCounts(), await repo.unsentByPerson()], [[], []]);
  const ago = (hours) => new Date(Date.now() - hours * HOUR);
  const young = await k.saved(ABDUL, { at: ago(3) });
  const old = await k.ready(ABDUL, { at: ago(5) });
  const one = await k.saved(BALA, { at: ago(4) });
  for (const s of ['open', 'waiting', 'approved', 'rejected', 'removed']) await k.inStatus(s, BALA);
  assert.deepEqual(await repo.savedCounts(), [{ by: ABDUL, n: 2 }, { by: BALA, n: 1 }], 'most first');
  const people = (await repo.unsentByPerson()).sort((x, y) => x.by - y.by);
  assert.deepEqual(people, [
    { by: ABDUL, n: 2, oldestId: old, oldestAt: (await repo.get(old)).at },
    { by: BALA, n: 1, oldestId: one, oldestAt: (await repo.get(one)).at },
  ]);
  await repo.del(old, ABDUL);
  await repo.del(young, ABDUL);
  assert.deepEqual(await repo.savedCounts(), [{ by: BALA, n: 1 }]);
});

it('placeCounts, placesOf: an approved tag is a place, and nothing else is', async (repo, h, k) => {
  const { assert } = h;
  assert.deepEqual([await repo.placeCounts(), await repo.placesOf('c1')], [{}, []]);
  const first = await k.approved(ABDUL, { admin: MUSA, categories: ['Chinos', 'Senator'] });
  const second = await k.own(KRISHNA);
  const other = await k.approved(BALA, { customer: DANJUMA });
  for (const s of ['saved', 'waiting', 'rejected', 'removed']) await k.inStatus(s, BALA);
  assert.deepEqual(await repo.placeCounts(), { c1: 2, c2: 1 });
  const place = async (id) => {
    const t = await repo.get(id);
    return {
      id, placeName: t.placeName, categories: t.categories, by: t.by, at: t.at,
      decidedBy: t.decidedBy, decidedAt: t.decidedAt, ownAdmin: t.ownAdmin,
    };
  };
  assert.deepEqual(await repo.placesOf('c1'), [await place(first), await place(second)], 'oldest first');
  assert.deepEqual((await repo.placesOf('c1')).map((p) => [p.decidedBy, p.ownAdmin, p.categories]),
    [[MUSA, false, ['Chinos', 'Senator']], [KRISHNA, true, ['Chinos']]]);
  assert.deepEqual((await repo.placesOf('c2')).map((p) => p.id), [other]);
  assert.deepEqual(await repo.placesOf('c9'), [], 'a customer with no place');
});

it('placesList: each filter alone and together, by the customer\'s name, then the older place', async (repo, h, k) => {
  const { assert } = h;
  const danjuma = await k.approved(ABDUL, { customer: DANJUMA, categories: ['Chinos'] });
  const bello = await k.approved(BALA, { categories: ['Cashmere', 'Chinos'] });
  const small = await k.approved(BALA, { customer: { customerId: 'c3', customerName: 'alhaji Sani' }, categories: ['Senator'] });
  const bello2 = await k.approved(ABDUL, { categories: ['Senator'] });
  const zed = await k.approved(ABDUL, { customer: { customerId: 'c4', customerName: 'Zed_Tex' }, categories: ['Senator'] });
  const zedB = await k.approved(ABDUL, { customer: { customerId: 'c5', customerName: 'Zed Tex' }, categories: ['Senator'] });
  for (const s of ['saved', 'waiting', 'rejected', 'removed']) await k.inStatus(s, BALA);
  const ids = async (o) => { const r = await repo.placesList(o); return [r.rows.map((p) => p.id), r.total]; };
  assert.deepEqual(await ids(), [[small, bello, bello2, danjuma, zedB, zed], 6], 'capitals do not matter; the same on every server');
  assert.deepEqual(await ids({ limit: 2, offset: 1 }), [[bello, bello2], 6]);
  assert.deepEqual(await ids({ customerId: 'c1' }), [[bello, bello2], 2]);
  assert.deepEqual(await ids({ category: 'Chinos' }), [[bello, danjuma], 2]);
  assert.deepEqual(await ids({ by: Number(BALA) }), [[small, bello], 2]);
  assert.deepEqual(await ids({ customerId: 'c1', category: 'Chinos', by: BALA }), [[bello], 1]);
  assert.deepEqual(await ids({ customerId: 'c1', category: 'Chinos', by: ABDUL }), [[], 0]);
  assert.deepEqual(await ids({ category: 'Chin' }), [[], 0], 'a whole name, not a part of one');
  const [row] = (await repo.placesList({ customerId: 'c2' })).rows;
  const [place] = await repo.placesOf('c2');
  assert.deepEqual(row, { ...place, ...DANJUMA }, 'a row of placesOf, plus the customer');
});

it('placeSummary: the places in figures, each list most first, then by name', async (repo, h, k) => {
  const { assert } = h;
  assert.deepEqual(await repo.placeSummary(), { total: 0, byCustomer: [], byCategory: [], byPerson: [] });
  await k.approved(ABDUL, { customer: DANJUMA, categories: ['Senator', 'Chinos'] });
  await k.approved(ABDUL, { customer: { customerId: 'c3', customerName: 'Alhaji Sani' }, categories: ['Chinos'] });
  await k.approved(BALA, { categories: ['Cashmere'] });
  await k.approved(ABDUL, { categories: ['Chinos'] });
  for (const s of ['saved', 'waiting', 'rejected', 'removed']) await k.inStatus(s, BALA);
  assert.deepEqual(await repo.placeSummary(), {
    total: 4,
    byCustomer: [{ ...BELLO, n: 2 }, { customerId: 'c3', customerName: 'Alhaji Sani', n: 1 }, { ...DANJUMA, n: 1 }],
    byCategory: [{ category: 'Chinos', n: 3 }, { category: 'Cashmere', n: 1 }, { category: 'Senator', n: 1 }],
    byPerson: [{ by: ABDUL, n: 3 }, { by: BALA, n: 1 }],
  });
});

it('owed: a card or a notice nobody was sent, after the grace, until it is claimed', async (repo, h, k) => {
  const { assert } = h;
  const owed = async (o) => {
    const r = await repo.owed(o);
    assert.deepEqual(Object.keys(r).sort(), ['decided', 'own', 'waiting']);
    return { waiting: r.waiting.map((t) => t.id), own: r.own.map((t) => t.id), decided: r.decided.map((t) => t.id) };
  };
  const sent = await k.waiting();
  const sentOld = await k.waiting();
  const own = await k.own(KRISHNA);
  const ownOld = await k.own(MUSA);
  const no = await k.rejected();
  const yes = await k.approved(BALA);
  const gone = await k.removed();
  await k.ready(); await repo.openWait(BALA);
  assert.deepEqual(await owed(), { waiting: [], own: [], decided: [] }, 'a moment ago: somebody is still sending them');

  for (const [id, field] of [[sent, 'sent_at'], [own, 'decided_at'], [no, 'decided_at'], [gone, 'decided_at']]) await h.age(id, field, 120 * SECOND - INSIDE);
  assert.deepEqual(await owed(), { waiting: [], own: [], decided: [] }, 'within the grace of two minutes');
  assert.deepEqual(await owed({ graceSec: 60 }), { waiting: [sent], own: [own], decided: [no] }, 'a shorter grace');
  for (const [id, field] of [[sent, 'sent_at'], [own, 'decided_at'], [no, 'decided_at'], [gone, 'decided_at']]) await h.age(id, field, INSIDE);
  assert.deepEqual(await owed(), { waiting: [sent], own: [own], decided: [no] }, 'after it');
  for (const [id, field] of [[sentOld, 'sent_at'], [ownOld, 'decided_at'], [yes, 'decided_at']]) await h.age(id, field, HOUR);
  assert.deepEqual(await owed(), { waiting: [sentOld, sent], own: [ownOld, own], decided: [yes, no] }, 'the oldest first; a removed place is owed nothing');
  assert.deepEqual((await repo.owed()).waiting[1], await repo.get(sent), 'tag views');

  await repo.claimAdminsTold([sent, ownOld, no]);
  await repo.claimTaggerTold(yes);
  assert.deepEqual(await owed(), { waiting: [sentOld], own: [own], decided: [no] }, 'a claimed one is owed no longer; a decision is the tagger\'s');
  await repo.releaseAdminsTold([sent]);
  await repo.releaseTaggerTold(yes);
  assert.deepEqual(await owed(), { waiting: [sentOld, sent], own: [own], decided: [yes, no] }, 'given back, it is owed again');
});

it('owed: at most fifty of each, the oldest', async (repo, h, k) => {
  const { assert } = h;
  const ids = [];
  for (let i = 0; i < 52; i += 1) ids.push(await k.waiting());
  await h.age(ids[51], 'sent_at', HOUR);
  const r = await repo.owed({ graceSec: 0 });
  assert.equal(r.waiting.length, 50);
  assert.deepEqual(r.waiting.map((t) => t.id), [ids[51], ...ids.slice(0, 49)]);
  for (const id of ids) await repo.reject(id, KRISHNA, 'Not a shop');
  await h.age(ids[51], 'decided_at', HOUR);
  assert.deepEqual((await repo.owed({ graceSec: 0 })).decided.map((t) => t.id), [ids[51], ...ids.slice(0, 49)]);
});

it('snapshotRows: every waiting and approved tag; a rejected or removed one for 30 days; never a position', async (repo, h, k) => {
  const { assert } = h;
  await repo.openWait(ABDUL);
  await k.ready();
  const waiting = await k.waiting(ABDUL);
  const place = await k.approved(BALA, { ...north(12), admin: MUSA });
  const alone = await k.approved(ABDUL, { customer: DANJUMA });
  const noNow = await k.rejected(ABDUL, { reason: 'Blurred' });
  const noOld = await k.rejected(ABDUL);
  const goneNow = await k.removed(ABDUL, { ...north(20), why: 'Moved' });
  const goneOld = await k.removed(ABDUL);
  await repo.setUi(waiting, { card: 1 });
  for (const id of [waiting, place]) { await h.age(id, 'tagged_at', 400 * DAY); await h.age(id, 'sent_at', 400 * DAY); }
  await h.age(place, 'decided_at', 400 * DAY);
  await h.age(noNow, 'decided_at', 30 * DAY - INSIDE); await h.age(noOld, 'decided_at', 30 * DAY);
  await h.age(goneNow, 'removed_at', 30 * DAY - INSIDE); await h.age(goneOld, 'removed_at', 30 * DAY);

  const row = async (id, more) => {
    const t = await repo.get(id);
    return {
      id, status: t.status, customerId: t.customerId, customerName: t.customerName, shopName: t.shopName, placeName: t.placeName,
      categories: t.categories, hint: t.hint, by: t.by, at: t.at, sentAt: t.sentAt, decidedBy: t.decidedBy, decidedAt: t.decidedAt,
      reason: null, nearM: null, nearId: null, ...more,
    };
  };
  assert.deepEqual(await repo.snapshotRows(), [
    await row(waiting, { nearM: 12, nearId: place }),
    await row(place, { nearM: 12, nearId: waiting }),
    await row(alone, {}),
    await row(noNow, { reason: 'Blurred' }),
    await row(goneNow, { reason: 'Moved', nearM: 8, nearId: place }),
  ]);
  const ids = async (o) => (await repo.snapshotRows(o)).map((r) => r.id);
  assert.deepEqual(await ids({ decidedDays: 31 }), [waiting, place, alone, noNow, noOld, goneNow, goneOld], 'a longer window');
  assert.deepEqual(await ids({ decidedDays: 29 }), [waiting, place, alone], 'a shorter one');
  assert.deepEqual((await repo.snapshotRows({ nearM: 11 })).map((r) => [r.id, r.nearM, r.nearId]),
    [[waiting, null, null], [place, null, null], [alone, null, null], [noNow, null, null], [goneNow, 8, place]], 'a smaller circle');
});

it('snapshotRows: near = the nearest OTHER approved or waiting tag of the same customer', async (repo, h, k) => {
  const { assert } = h;
  const a = await k.waiting(ABDUL, north(0));
  const b = await k.approved(ABDUL, north(40));
  const c = await k.waiting(BALA, north(-15));
  await k.ready(ABDUL, north(1)); // not sent
  await k.waiting(ABDUL, { ...north(2), customer: DANJUMA }); // another customer
  const shop = await k.saved(BALA, north(3));
  await repo.setShop(shop, BALA, { shopName: 'Green gate', shopKind: 'later' });
  await repo.send(shop, BALA, OPTIONS);
  const rows = await repo.snapshotRows();
  const near = Object.fromEntries(rows.map((r) => [r.id, [r.nearM, r.nearId]]));
  assert.deepEqual([near[a], near[b], near[c]], [[15, c], [40, a], [15, a]]);
  const typed = rows.find((r) => r.id === shop);
  assert.deepEqual([typed.customerId, typed.shopName, typed.nearM], [null, 'Green gate', null], 'a tag with no customer yet is on it too');
});

it('everSent: the tags that left the saved list for good', async (repo, h, k) => {
  const { assert } = h;
  assert.equal(await repo.everSent(), 0);
  await repo.openWait(BALA);
  await k.ready();
  assert.equal(await repo.everSent(), 0);
  await k.waiting(); await k.approved(); await k.rejected(); await k.removed(); await k.own();
  assert.equal(await repo.everSent(), 5);
});

/* ── the tagger's answers ──────────────────────────────────────────── */

it('setCustomer and setShop: one or the other, never both; each counts the tag up', async (repo, h, k) => {
  const { assert } = h;
  const id = await k.saved();
  const empty = await repo.get(id);
  await k.yes('a customer', repo.setCustomer(id, ABDUL, BELLO));
  await k.only(id, empty, { ...BELLO, rev: 1 });
  await k.yes('another', repo.setCustomer(id, ABDUL, DANJUMA));
  await k.only(id, empty, { ...DANJUMA, rev: 2 });
  await k.yes('a shop name', repo.setShop(id, ABDUL, { shopName: '  Green gate ', shopKind: 'new' }));
  await k.only(id, empty, { shopName: 'Green gate', shopKind: 'new', rev: 3 }, 'the customer is dropped');
  await k.yes('the other kind', repo.setShop(id, ABDUL, { shopName: 'x'.repeat(80), shopKind: 'later' }));
  await k.only(id, empty, { shopName: 'x'.repeat(80), shopKind: 'later', rev: 4 });
  await k.yes('a customer again', repo.setCustomer(id, ABDUL, BELLO));
  await k.only(id, empty, { ...BELLO, rev: 5 }, 'the typed name is dropped');

  const before = await k.all(id);
  for (const customerId of ['', '   ', null, undefined, {}]) await k.bad(`customerId = ${JSON.stringify(customerId)}`, () => repo.setCustomer(id, ABDUL, { customerId, customerName: 'x' }));
  for (const shopName of ['', '   ', 'x'.repeat(81), null, undefined]) await k.bad(`shopName = ${JSON.stringify(shopName)}`, () => repo.setShop(id, ABDUL, { shopName, shopKind: 'new' }));
  for (const shopKind of ['', 'old', null, undefined]) await k.bad(`shopKind = ${shopKind}`, () => repo.setShop(id, ABDUL, { shopName: 'Green gate', shopKind }));
  assert.deepEqual(await k.all(id), before);
  assert.deepEqual(before.trail, [['saved', ABDUL, {}]], 'an answer is not a move: no trail row');
});

it('setPlaceName: up to 60 characters; an empty one takes it off', async (repo, h, k) => {
  const { assert } = h;
  const id = await k.saved();
  const empty = await repo.get(id);
  await k.yes('a name', repo.setPlaceName(id, ABDUL, ' Main shop '));
  await k.only(id, empty, { placeName: 'Main shop', rev: 1 });
  await k.yes('sixty', repo.setPlaceName(id, ABDUL, 'y'.repeat(60)));
  await k.bad('sixty-one', () => repo.setPlaceName(id, ABDUL, 'y'.repeat(61)));
  await k.only(id, empty, { placeName: 'y'.repeat(60), rev: 2 });
  for (const [i, nothing] of ['', '   ', null].entries()) {
    await repo.setPlaceName(id, ABDUL, 'Main shop');
    await k.yes('taken off', repo.setPlaceName(id, ABDUL, nothing));
    await k.only(id, empty, { placeName: null, rev: 4 + 2 * i });
  }
  assert.deepEqual(await k.trail(id), [['saved', ABDUL, {}]]);
});

it('setOptions: the category list is stored once, and does not count the tag up', async (repo, h, k) => {
  const id = await k.saved();
  const empty = await repo.get(id);
  const wrong = [[], undefined, 'Chinos', [''], ['  '], ['Chinos', 'Chinos'], ['x'.repeat(25)], [7], Array.from({ length: 25 }, (_, i) => `n${i}`)];
  for (const list of wrong) await k.bad(`options = ${JSON.stringify(list)}`, () => repo.setOptions(id, ABDUL, list));
  await k.only(id, empty, {});
  await k.yes('stored', repo.setOptions(id, ABDUL, OPTIONS));
  await k.only(id, empty, { options: OPTIONS });
  await k.refused('a second list', id, () => repo.setOptions(id, ABDUL, ['Lace']));
  await k.refused('the same list again', id, () => repo.setOptions(id, ABDUL, OPTIONS));
  const full = await k.saved();
  const most = Array.from({ length: 24 }, (_, i) => String(i).padStart(24, 'n'));
  await k.yes('twenty-four names of twenty-four characters', repo.setOptions(full, ABDUL, most));
  h.assert.deepEqual((await repo.get(full)).options, most);
});

it('toggleHint: a name of the stored list goes on and off; any other is refused', async (repo, h, k) => {
  const id = await k.saved();
  await k.refused('no list yet', id, () => repo.toggleHint(id, ABDUL, 'Chinos'));
  await repo.setOptions(id, ABDUL, OPTIONS);
  const before = await repo.get(id);
  await k.yes('on', repo.toggleHint(id, ABDUL, 'Senator'));
  await k.only(id, before, { hint: ['Senator'], rev: 1 });
  await k.yes('another on', repo.toggleHint(id, ABDUL, 'Cashmere'));
  await k.only(id, before, { hint: ['Senator', 'Cashmere'], rev: 2 });
  await k.yes('off', repo.toggleHint(id, ABDUL, 'Senator'));
  await k.only(id, before, { hint: ['Cashmere'], rev: 3 });
  await k.yes('the last off', repo.toggleHint(id, ABDUL, 'Cashmere'));
  await k.only(id, before, { hint: [], rev: 4 });
  for (const name of ['Lace', 'chinos', 'Chino']) await k.refused(`${name}: not on the list`, id, () => repo.toggleHint(id, ABDUL, name));
});

it('del: a saved tag is deleted, its trail stays; a sent one never is', async (repo, h, k) => {
  const { assert } = h;
  const id = await k.ready();
  const other = await k.ready();
  await k.refused('another person\'s tag', id, () => repo.del(id, BALA));
  await k.yes('deleted', repo.del(id, ABDUL));
  assert.equal(await repo.get(id), null);
  assert.deepEqual(await k.trail(id), [['saved', ABDUL, {}], ['deleted', ABDUL, {}]]);
  assert.equal(await repo.del(id, ABDUL), false, 'once');
  assert.equal((await repo.get(other)).status, 'saved', 'no other tag');
  await repo.send(other, ABDUL, OPTIONS);
  await k.refused('a sent tag', other, () => repo.del(other, ABDUL));
});

it('setUi: message ids on a tag of any status; a key given as null is taken off; the tag is not counted up', async (repo, h, k) => {
  const { assert } = h;
  for (const status of STATUSES) {
    const id = await k.inStatus(status);
    const before = await repo.get(id);
    await k.yes(status, repo.setUi(id, { card: 11, line: 12, seen: [1, { x: 2 }] }));
    await k.only(id, before, { ui: { card: 11, line: 12, seen: [1, { x: 2 }] } }, status);
    await k.yes(status, repo.setUi(id, { line: null, map: 13, none: null }));
    await k.only(id, before, { ui: { card: 11, seen: [1, { x: 2 }], map: 13 } }, status);
  }
  assert.equal(await repo.setUi(999, { card: 1 }), false, 'no such tag');
  const id = await k.saved();
  for (const ui of [null, 'x', [1], { lat: 1 }, { pos: { longitude: 1 } }]) await k.bad(`ui = ${JSON.stringify(ui)}`, () => repo.setUi(id, ui));
});

/* ── the moves ─────────────────────────────────────────────────────── */

it('send: a saved tag with a customer or a shop name waits for an admin', async (repo, h, k) => {
  const { assert } = h;
  const id = await k.ready();
  await repo.toggleHint(id, ABDUL, 'Chinos');
  await repo.armPosition(id, ABDUL);
  const before = await repo.get(id);
  await k.refused('another person\'s tag', id, () => repo.send(id, BALA, OPTIONS));
  await k.yes('sent', repo.send(id, ABDUL, ['Lace']));
  const tag = await k.only(id, before, { status: 'waiting', rev: before.rev + 1, sentAt: k.NOW, awaitingPosition: false });
  assert.deepEqual(tag.options, OPTIONS, 'the list it was first offered stays');
  assert.deepEqual(await k.trail(id), [['saved', ABDUL, {}], ['sent', ABDUL, {}]]);
  await k.refused('a second time', id, () => repo.send(id, ABDUL, OPTIONS));

  const shop = await k.saved();
  await k.refused('it names nobody', shop, () => repo.send(shop, ABDUL, OPTIONS));
  await repo.setShop(shop, ABDUL, { shopName: 'Green gate', shopKind: 'later' });
  await k.yes('a shop name is enough', repo.send(shop, ABDUL, ['Lace', 'Chinos']));
  const sent = await repo.get(shop);
  assert.deepEqual([sent.status, sent.customerId, sent.shopName, sent.options], ['waiting', null, 'Green gate', ['Lace', 'Chinos']],
    'a tag whose list was never drawn takes the one it is sent with');
  for (const list of [[], undefined, ['']]) await k.bad(`options = ${JSON.stringify(list)}`, () => repo.send(shop, ABDUL, list));
});

it('sendAll: every saved tag of the person that can be sent, and only those', async (repo, h, k) => {
  const { assert } = h;
  const one = await k.ready();
  const nobody = await k.saved();
  const shop = await k.saved();
  await repo.setShop(shop, ABDUL, { shopName: 'Green gate', shopKind: 'new' });
  await repo.armPosition(shop, ABDUL);
  const before = [await repo.get(one), await repo.get(shop)];
  const theirs = await k.ready(BALA);
  const sentBefore = await k.waiting(BALA);
  const still = [await k.all(nobody), await k.all(theirs), await k.all(sentBefore)];
  assert.deepEqual(await repo.sendAll(ABDUL, ['Lace']), [
    { id: one, customerName: 'Bello Fabrics', shopName: null }, { id: shop, customerName: null, shopName: 'Green gate' },
  ]);
  const a = await k.only(one, before[0], { status: 'waiting', rev: before[0].rev + 1, sentAt: k.NOW });
  const b = await k.only(shop, before[1], { status: 'waiting', rev: before[1].rev + 1, sentAt: k.NOW, options: ['Lace'], awaitingPosition: false });
  assert.equal(a.sentAt, b.sentAt, 'one statement, one time');
  for (const id of [one, shop]) assert.deepEqual(await k.trail(id), [['saved', ABDUL, {}], ['sent', ABDUL, {}]]);
  assert.deepEqual([await k.all(nobody), await k.all(theirs), await k.all(sentBefore)], still);
  assert.deepEqual(await repo.sendAll(ABDUL, OPTIONS), [], 'nothing is left');
  await k.bad('no list', () => repo.sendAll(ABDUL, []));
});

it('ownSave: an admin\'s own tag is a place at once', async (repo, h, k) => {
  const { assert } = h;
  const id = await k.ready(KRISHNA);
  await repo.armPosition(id, KRISHNA);
  const before = await repo.get(id);
  await k.refused('no category', id, () => repo.ownSave(id, KRISHNA, []));
  await k.refused('a category that was not offered', id, () => repo.ownSave(id, KRISHNA, ['Chinos', 'Lace']));
  await k.refused('an empty category', id, () => repo.ownSave(id, KRISHNA, ['']));
  await k.refused('somebody else\'s tag', id, () => repo.ownSave(id, MUSA, ['Chinos']));
  await k.yes('saved', repo.ownSave(id, Number(KRISHNA), ['Senator', 'Chinos']));
  await k.only(id, before, {
    status: 'approved', rev: before.rev + 1, ownAdmin: true, decidedBy: KRISHNA, decidedAt: k.NOW,
    categories: ['Senator', 'Chinos'], awaitingPosition: false,
  }, 'it never waited: no sent time');
  assert.deepEqual(await k.trail(id), [['saved', KRISHNA, {}], ['approved', KRISHNA, { own_admin: true, categories: ['Senator', 'Chinos'] }]]);
  assert.deepEqual((await repo.placesOf('c1')).map((p) => p.id), [id]);

  const shop = await k.saved(KRISHNA);
  await repo.setShop(shop, KRISHNA, { shopName: 'Green gate', shopKind: 'later' });
  await repo.setOptions(shop, KRISHNA, OPTIONS);
  await k.refused('no customer', shop, () => repo.ownSave(shop, KRISHNA, ['Chinos']));
  const bare = await k.saved(KRISHNA);
  await repo.setCustomer(bare, KRISHNA, BELLO);
  await k.refused('no list was ever offered', bare, () => repo.ownSave(bare, KRISHNA, ['Chinos']));
});

it('name: the customer of a waiting tag, only while it is still the one on the namer\'s screen', async (repo, h, k) => {
  const { assert } = h;
  const id = await k.saved();
  await repo.setShop(id, ABDUL, { shopName: 'Green gate', shopKind: 'later' });
  await repo.send(id, ABDUL, OPTIONS);
  const before = await repo.get(id);
  await k.refused('it has no customer', id, () => repo.name(id, MUSA, { ...BELLO, was: 'c2' }));
  await k.yes('named', repo.name(id, ABDUL, { ...BELLO, was: null }));
  const named = await k.only(id, before, { ...BELLO, rev: before.rev + 1, namedBy: ABDUL, namedAt: k.NOW }, 'the typed shop name stays');
  await k.refused('named meanwhile', id, () => repo.name(id, MUSA, { ...DANJUMA, was: null }));
  await k.refused('another name than the one shown', id, () => repo.name(id, MUSA, { ...DANJUMA, was: 'c9' }));
  await k.yes('changed', repo.name(id, MUSA, { ...DANJUMA, was: 'c1' }));
  await k.only(id, named, { ...DANJUMA, rev: before.rev + 2, namedBy: MUSA, namedAt: k.NOW });
  assert.deepEqual((await k.trail(id)).slice(2), [
    ['named', ABDUL, { customer_id: 'c1', was: null }], ['named', MUSA, { customer_id: 'c2', was: 'c1' }],
  ]);
  await k.bad('no customer', () => repo.name(id, MUSA, { customerId: '', customerName: 'x', was: 'c2' }));
});

it('approve: another admin, the tag as the card showed it, and categories that were offered', async (repo, h, k) => {
  const { assert } = h;
  const id = await k.waiting();
  const before = await repo.get(id);
  const rev = before.rev;
  await k.refused('its own tagger', id, () => repo.approve(id, ABDUL, { rev, categories: ['Chinos'] }));
  await k.refused('a card that is out of date', id, () => repo.approve(id, KRISHNA, { rev: rev - 1, categories: ['Chinos'] }));
  await k.refused('a card from the future', id, () => repo.approve(id, KRISHNA, { rev: rev + 1, categories: ['Chinos'] }));
  await k.refused('no category', id, () => repo.approve(id, KRISHNA, { rev, categories: [] }));
  await k.refused('a category that was not offered', id, () => repo.approve(id, KRISHNA, { rev, categories: ['Chinos', 'Lace'] }));
  await k.refused('an empty category', id, () => repo.approve(id, KRISHNA, { rev, categories: [''] }));
  await k.yes('approved', repo.approve(id, KRISHNA, { rev, categories: ['Senator', 'Cashmere'] }));
  await k.only(id, before, {
    status: 'approved', rev: rev + 1, decidedBy: KRISHNA, decidedAt: k.NOW, categories: ['Senator', 'Cashmere'],
  });
  assert.deepEqual(await repo.positionOf(id), { lat: LAT, lng: LNG, accuracy: 17.5 });
  assert.deepEqual((await k.trail(id)).slice(2), [['approved', KRISHNA, { categories: ['Senator', 'Cashmere'], customer_id: 'c1' }]]);
  await k.refused('decided already', id, () => repo.approve(id, MUSA, { rev: rev + 1, categories: ['Chinos'] }));

  const shop = await k.saved();
  await repo.setShop(shop, ABDUL, { shopName: 'Green gate', shopKind: 'later' });
  await repo.send(shop, ABDUL, OPTIONS);
  await k.refused('it names no customer', shop, () => repo.approve(shop, KRISHNA, { rev: 2, categories: ['Chinos'] }));
  await repo.name(shop, KRISHNA, { ...BELLO, was: null });
  await k.refused('named since the card was drawn', shop, () => repo.approve(shop, MUSA, { rev: 2, categories: ['Chinos'] }));
  await k.yes('as it is now', repo.approve(shop, MUSA, { rev: 3, categories: ['Chinos'] }));
});

it('reject: another admin and a reason; the position is gone with it', async (repo, h, k) => {
  const { assert } = h;
  const id = await k.waiting();
  const before = await repo.get(id);
  await k.refused('its own tagger', id, () => repo.reject(id, ABDUL, 'Not a shop'));
  for (const reason of ['', '   ', 'x'.repeat(121), null, undefined]) await k.bad(`reason = ${JSON.stringify(reason)}`, () => repo.reject(id, KRISHNA, reason));
  assert.deepEqual(await repo.get(id), before);
  await k.yes('rejected', repo.reject(id, KRISHNA, '  Not a shop '));
  await k.only(id, before, { status: 'rejected', accuracy: null, decidedBy: KRISHNA, decidedAt: k.NOW, rejectReason: 'Not a shop' });
  assert.equal(await repo.positionOf(id), null);
  assert.deepEqual((await k.trail(id)).slice(2), [['rejected', KRISHNA, { reason: 'Not a shop' }]]);
  await k.refused('decided already', id, () => repo.reject(id, MUSA, 'Twice'));
  const long = await k.waiting();
  await k.yes('a reason of 120 characters', repo.reject(long, KRISHNA, 'x'.repeat(120)));
  const shop = await k.saved();
  await repo.setShop(shop, ABDUL, { shopName: 'Green gate', shopKind: 'new' });
  await repo.send(shop, ABDUL, OPTIONS);
  await k.yes('a tag that names no customer yet', repo.reject(shop, KRISHNA, 'Blurred'));
});

it('remove: a place is taken down, with a reason; it is kept, but it is no place any more', async (repo, h, k) => {
  const { assert } = h;
  const id = await k.approved();
  const before = await repo.get(id);
  for (const reason of ['', '   ', 'x'.repeat(121), null, undefined]) await k.bad(`reason = ${JSON.stringify(reason)}`, () => repo.remove(id, MUSA, reason));
  await k.yes('removed', repo.remove(id, MUSA, ' Closed '));
  await k.only(id, before, { status: 'removed', removedBy: MUSA, removedAt: k.NOW, removeReason: 'Closed' });
  assert.deepEqual((await k.trail(id)).slice(3), [['removed', MUSA, { reason: 'Closed' }]]);
  assert.deepEqual([await repo.placesOf('c1'), await repo.placeCounts()], [[], {}]);
  await k.refused('once', id, () => repo.remove(id, KRISHNA, 'Again'));
  await k.yes('an admin\'s own place, by another', repo.remove(await k.own(KRISHNA), MUSA, 'x'.repeat(120)));
  await k.yes('and by the admin who made it', repo.remove(await k.own(KRISHNA), KRISHNA, 'Moved'));
});

it('remind: the tagger, about a waiting tag, once in twenty hours', async (repo, h, k) => {
  const { assert } = h;
  const id = await k.waiting();
  const before = await repo.get(id);
  await k.refused('another person', id, () => repo.remind(id, BALA));
  await k.yes('the first', repo.remind(id, ABDUL));
  await k.only(id, before, { remindedAt: k.NOW });
  await k.refused('at once again', id, () => repo.remind(id, ABDUL));
  await h.age(id, 'reminded_at', 20 * HOUR - INSIDE);
  await k.refused('a moment before twenty hours', id, () => repo.remind(id, ABDUL));
  await k.yes('sooner when told so', repo.remind(id, ABDUL, { everyHours: 19 }));
  await h.age(id, 'reminded_at', 20 * HOUR);
  await k.refused('later when told so', id, () => repo.remind(id, ABDUL, { everyHours: 21 }));
  await k.yes('after twenty hours', repo.remind(id, ABDUL));
  k.fresh((await repo.get(id)).remindedAt, 'remindedAt');
  assert.deepEqual(await k.trail(id), [['saved', ABDUL, {}], ['sent', ABDUL, {}]], 'a reminder is not a move');
});

it('reassignCustomer: every tag of a merged customer follows, whatever its status', async (repo, h, k) => {
  const { assert } = h;
  const ids = [];
  for (const s of ['saved', 'waiting', 'approved', 'rejected', 'removed']) ids.push(await k.inStatus(s));
  const own = await k.own();
  const other = await k.approved(BALA, { customer: DANJUMA });
  const before = [];
  for (const id of [...ids, own]) before.push(await k.all(id));
  const still = await k.all(other);
  assert.equal(await repo.reassignCustomer('c1', 'c7', 'Bello & Sons'), 6);
  for (const [i, id] of [...ids, own].entries()) {
    const now = await k.all(id);
    assert.deepEqual({ ...now.tag, rev: 0 }, { ...before[i].tag, rev: 0, customerId: 'c7', customerName: 'Bello & Sons' });
    assert.deepEqual(now.position, before[i].position);
    assert.deepEqual(now.trail, [...before[i].trail, ['merged', '', { from: 'c1', to: 'c7' }]]);
  }
  assert.deepEqual(await k.all(other), still);
  assert.deepEqual(await repo.placeCounts(), { c2: 1, c7: 2 });
  assert.equal(await repo.reassignCustomer('c1', 'c7', 'Bello & Sons'), 0, 'nobody is left');
  await k.bad('from nobody', () => repo.reassignCustomer('', 'c7', 'x'));
  await k.bad('to nobody', () => repo.reassignCustomer('c7', ' ', 'x'));
});

/* ── one line, and nothing beside it ───────────────────────────────── */

const ANSWERS = {
  setCustomer: (repo, id, by) => repo.setCustomer(id, by, DANJUMA),
  setShop: (repo, id, by) => repo.setShop(id, by, { shopName: 'Green gate', shopKind: 'new' }),
  setPlaceName: (repo, id, by) => repo.setPlaceName(id, by, 'Main shop'),
  setOptions: (repo, id, by) => repo.setOptions(id, by, ['Lace']),
  toggleHint: (repo, id, by) => repo.toggleHint(id, by, 'Chinos'),
  del: (repo, id, by) => repo.del(id, by),
  armPosition: (repo, id, by) => repo.armPosition(id, by),
  send: (repo, id, by) => repo.send(id, by, OPTIONS),
  ownSave: (repo, id, by) => repo.ownSave(id, by, ['Chinos']),
};
const MOVES = {
  name: { from: 'waiting', call: async (repo, id) => repo.name(id, MUSA, { ...DANJUMA, was: (await repo.get(id)).customerId }) },
  approve: { from: 'waiting', call: async (repo, id) => repo.approve(id, KRISHNA, { rev: (await repo.get(id)).rev, categories: ['Chinos'] }) },
  reject: { from: 'waiting', call: (repo, id) => repo.reject(id, KRISHNA, 'Not a shop') },
  remind: { from: 'waiting', call: (repo, id) => repo.remind(id, ABDUL) },
  remove: { from: 'approved', call: (repo, id) => repo.remove(id, MUSA, 'Closed') },
};

it('an answer of the tagger is taken on a SAVED tag only: once it is sent, its answers are frozen', async (repo, h, k) => {
  for (const status of STATUSES.filter((s) => s !== 'saved')) {
    const id = await k.inStatus(status);
    for (const [name, call] of Object.entries(ANSWERS)) await k.refused(`${name} on a tag that is ${status}`, id, () => call(repo, id, ABDUL));
  }
  const own = await k.own(KRISHNA);
  for (const [name, call] of Object.entries(ANSWERS)) await k.refused(`${name} on an admin's own place`, own, () => call(repo, own, KRISHNA));
});

it('an answer is the tagger\'s own: another person, an admin too, is refused', async (repo, h, k) => {
  const id = await k.ready();
  const bare = await k.saved(); // no list stored yet
  for (const who of [BALA, KRISHNA]) {
    for (const [name, call] of Object.entries(ANSWERS)) await k.refused(`${name} by ${who}`, [id, bare], () => call(repo, name === 'setOptions' ? bare : id, who));
  }
});

it('every move names the status it leaves: on any other it is refused', async (repo, h, k) => {
  for (const status of STATUSES) {
    const id = await k.inStatus(status);
    for (const [name, { from, call }] of Object.entries(MOVES)) {
      if (from !== status) await k.refused(`${name} on a tag that is ${status}`, id, () => call(repo, id));
    }
  }
});

it('no such tag: every answer and every move is refused, and no row appears', async (repo, h, k) => {
  const { assert } = h;
  const id = await k.ready();
  const before = await k.all(id);
  const none = id + 1;
  for (const [name, call] of Object.entries(ANSWERS)) assert.equal(await call(repo, none, ABDUL), false, name);
  assert.equal(await repo.name(none, MUSA, { ...BELLO, was: null }), false);
  assert.equal(await repo.approve(none, KRISHNA, { rev: 0, categories: ['Chinos'] }), false);
  assert.equal(await repo.reject(none, KRISHNA, 'Not a shop'), false);
  assert.equal(await repo.remove(none, KRISHNA, 'Closed'), false);
  assert.equal(await repo.remind(none, ABDUL), false);
  assert.equal(await repo.addAdminCard(none, { a: KRISHNA, m: 1, k: 'n' }), false);
  assert.deepEqual([await repo.claimAdminsTold([none]), await repo.releaseAdminsTold([none])], [[], 0]);
  assert.deepEqual([await repo.claimTaggerTold(none), await repo.releaseTaggerTold(none)], [false, false]);
  assert.deepEqual([await k.all(id), (await h.events()).length, await repo.get(none)], [before, 1, null]);
});

it('two at the same moment: one of them moves the tag, the other is told no', async (repo, h, k) => {
  const { assert } = h;
  const outcome = async (id, calls) => {
    const before = (await k.trail(id)).length;
    const answers = await Promise.all(calls.map((c) => c()));
    return { won: answers.filter(Boolean).length, trail: (await k.trail(id)).length - before };
  };
  const a = await k.waiting();
  const ok = (id, admin) => () => repo.approve(id, admin, { rev: 3, categories: ['Chinos'] });
  assert.equal(await k.rev(a), 2, 'two answers count it up to two');
  assert.deepEqual(await outcome(a, [() => repo.approve(a, KRISHNA, { rev: 2, categories: ['Chinos'] }), () => repo.approve(a, MUSA, { rev: 2, categories: ['Chinos'] })]), { won: 1, trail: 1 });
  const b = await k.waiting();
  assert.deepEqual(await outcome(b, [ok(b, KRISHNA), () => repo.reject(b, MUSA, 'Not a shop')]), { won: 1, trail: 1 });
  assert.equal((await repo.get(b)).status, 'rejected', 'rev 3 was never the card\'s');
  const c = await k.ready();
  assert.deepEqual(await outcome(c, [() => repo.send(c, ABDUL, OPTIONS), () => repo.del(c, ABDUL)]), { won: 1, trail: 1 });
  const e = await k.waiting();
  assert.deepEqual(await outcome(e, [() => repo.claimTaggerTold(e), () => repo.claimTaggerTold(e)]), { won: 1, trail: 0 });
  const [x, y] = await Promise.all([repo.claimAdminsTold([e]), repo.claimAdminsTold([e])]);
  assert.deepEqual([...x, ...y], [e]);
  await Promise.all([1, 2, 3].map((m) => repo.addAdminCard(e, { a: KRISHNA, m, k: 'o' })));
  assert.deepEqual((await repo.get(e)).adminCards.map((card) => card.m).sort(), [1, 2, 3], 'every card is kept');
});

it('one message delivered twice at the same moment is one tag', async (repo, h, k) => {
  const { assert } = h;
  const { id } = await repo.openWait(ABDUL);
  const messageId = k.msg();
  const both = await Promise.all([k.take(ABDUL, { messageId }), k.take(ABDUL, { messageId })]);
  assert.deepEqual(both.map((r) => r.outcome).sort(), ['duplicate', 'saved']);
  assert.deepEqual(both.map((r) => r.id), [id, id]);
  assert.deepEqual(await k.trail(id), [['saved', ABDUL, {}]]);
});

/* ── cards and notices ─────────────────────────────────────────────── */

it('addAdminCard: every admin\'s message is added, in order, on a tag of any status', async (repo, h, k) => {
  const { assert } = h;
  const id = await k.waiting();
  const before = await repo.get(id);
  const cards = [{ a: KRISHNA, m: 21, k: 'n' }, { a: MUSA, m: 22, k: 'n' }, { a: KRISHNA, m: 23, k: 'm' }, { a: KRISHNA, m: 24, k: 'o' }];
  for (const c of cards) await k.yes('added', repo.addAdminCard(id, c));
  await k.only(id, before, { adminCards: cards });
  await repo.approve(id, KRISHNA, { rev: before.rev, categories: ['Chinos'] });
  await k.yes('added after the decision', repo.addAdminCard(id, { a: Number(MUSA), m: 25, k: 'o' }));
  assert.deepEqual((await repo.get(id)).adminCards, [...cards, { a: MUSA, m: 25, k: 'o' }]);
  for (const c of [{ a: KRISHNA, m: 21, k: 'x' }, { a: KRISHNA, m: 21 }, { a: KRISHNA, k: 'n' }, { a: KRISHNA, m: 0, k: 'n' }, { a: 'Musa', m: 21, k: 'n' }, null]) {
    await k.bad(JSON.stringify(c), () => repo.addAdminCard(id, c));
  }
});

it('claimAdminsTold, releaseAdminsTold: each tag is claimed once, until it is given back', async (repo, h, k) => {
  const { assert } = h;
  const a = await k.waiting();
  const b = await k.waiting();
  const c = await k.waiting();
  const before = await repo.get(a);
  assert.deepEqual(await repo.claimAdminsTold([b, a]), [a, b]);
  await k.only(a, before, { adminsToldAt: k.NOW });
  assert.equal((await repo.get(c)).adminsToldAt, null, 'only the tags that were asked for');
  assert.deepEqual(await repo.claimAdminsTold([a, b, c, 999]), [c], 'the ones somebody holds are left out');
  assert.deepEqual(await repo.claimAdminsTold([a]), []);
  assert.deepEqual(await repo.claimAdminsTold([]), []);
  assert.equal(await repo.releaseAdminsTold([a, 999]), 1);
  await k.only(a, before, { adminsToldAt: null });
  assert.equal(await repo.releaseAdminsTold([]), 0);
  assert.deepEqual(await repo.claimAdminsTold([a, b]), [a]);
  k.fresh((await repo.get(b)).adminsToldAt, 'adminsToldAt');
});

it('claimTaggerTold, releaseTaggerTold: once, until it is given back', async (repo, h, k) => {
  const id = await k.approved();
  const before = await repo.get(id);
  await k.yes('claimed', repo.claimTaggerTold(id));
  await k.only(id, before, { taggerToldAt: k.NOW });
  await k.refused('somebody holds it', id, () => repo.claimTaggerTold(id));
  await k.yes('given back', repo.releaseTaggerTold(id));
  await k.only(id, before, {});
  await k.yes('claimed again', repo.claimTaggerTold(id));
});

/* ── the sweep ─────────────────────────────────────────────────────── */

it('sweep: a saved tag after 14 days, an open row after 24 hours; never a tag that was sent', async (repo, h, k) => {
  const { assert } = h;
  const daysAgo = (d, lessMs = 0) => new Date(Date.now() - d * DAY + lessMs);
  const old = await k.saved(ABDUL, { at: daysAgo(14) });
  await repo.setShop(old, ABDUL, { shopName: 'Green gate', shopKind: 'later' });
  await repo.setPlaceName(old, ABDUL, 'Main shop');
  const named = await k.ready(BALA, { at: daysAgo(20) });
  const young = await k.ready(ABDUL, { at: daysAgo(14, INSIDE) });
  const kept = [];
  for (const s of ['waiting', 'approved', 'rejected', 'removed']) {
    const id = await k.inStatus(s);
    await h.age(id, 'tagged_at', 400 * DAY);
    kept.push(id);
  }
  const openYoung = (await repo.openWait(ABDUL)).id;
  const openOld = (await repo.openWait(BALA)).id;
  await h.age(openYoung, 'tagged_at', 24 * HOUR - INSIDE);
  await h.age(openOld, 'tagged_at', 24 * HOUR);
  const before = [];
  for (const id of [young, openYoung, ...kept]) before.push(await k.all(id));
  const at = async (id) => (await repo.get(id)).at;

  const want = {
    deleted: [
      { id: old, by: ABDUL, customerName: null, shopName: 'Green gate', placeName: 'Main shop', at: await at(old) },
      { id: named, by: BALA, customerName: 'Bello Fabrics', shopName: null, placeName: null, at: await at(named) },
    ],
    opened: 1,
  };
  const r = await repo.sweep();
  assert.deepEqual({ ...r, deleted: [...r.deleted].sort((x, y) => x.id - y.id) }, want);
  for (const id of [old, named, openOld]) assert.equal(await repo.get(id), null);
  assert.deepEqual(await k.trail(old), [['saved', ABDUL, {}], ['swept', '', {}]]);
  assert.deepEqual(await k.trail(openOld), [], 'an open row leaves no trail');
  for (const [i, id] of [young, openYoung, ...kept].entries()) assert.deepEqual(await k.all(id), before[i]);

  assert.deepEqual(await repo.sweep(), { deleted: [], opened: 0 }, 'nothing is left to sweep');
  const own = await repo.sweep({ draftDays: 13, openHours: 23 });
  assert.deepEqual([own.deleted.map((t) => t.id), own.opened], [[young], 1], 'other limits');
  assert.equal(await repo.everSent(), 4);
});

/* ── ids, text, and nothing but values ─────────────────────────────── */

it('a person is a number, however it is written: \' 4242 \' is 4242, and cannot approve 4242\'s tag', async (repo, h, k) => {
  const { assert } = h;
  const spaced = ` ${ABDUL} `;
  const { id } = await repo.openWait(spaced);
  assert.equal((await k.take(Number(ABDUL))).id, id);
  await k.yes('the same person', repo.setCustomer(id, spaced, BELLO));
  await k.yes('the same person', repo.send(id, ABDUL, OPTIONS));
  const rev = await k.rev(id);
  for (const who of [spaced, Number(ABDUL), ABDUL]) {
    await k.refused('the tagger approves', id, () => repo.approve(id, who, { rev, categories: ['Chinos'] }));
    await k.refused('the tagger rejects', id, () => repo.reject(id, who, 'Not a shop'));
  }
  await k.yes('an admin', repo.approve(id, ` ${KRISHNA}`, { rev, categories: ['Chinos'] }));
  assert.equal((await repo.get(id)).decidedBy, KRISHNA);
  assert.equal((await repo.get((await repo.openWait(LONG_ID)).id)).by, LONG_ID, 'every digit of a long id');
});

it('what is not an id is turned down before any statement, in every function that takes one', async (repo, h, k) => {
  const { assert } = h;
  const id = await k.waiting();
  const before = await k.all(id);
  const people = {
    openWait: (x) => repo.openWait(x), armPosition: (x) => repo.armPosition(id, x), positionWait: (x) => repo.positionWait(x),
    takePosition: (x) => k.take(x), mine: (x) => repo.mine(x, { statuses: ['saved'] }), counts: (x) => repo.counts(x),
    setCustomer: (x) => repo.setCustomer(id, x, BELLO), setShop: (x) => repo.setShop(id, x, { shopName: 'a', shopKind: 'new' }),
    setPlaceName: (x) => repo.setPlaceName(id, x, 'a'), setOptions: (x) => repo.setOptions(id, x, OPTIONS),
    toggleHint: (x) => repo.toggleHint(id, x, 'Chinos'), del: (x) => repo.del(id, x), send: (x) => repo.send(id, x, OPTIONS),
    sendAll: (x) => repo.sendAll(x, OPTIONS), ownSave: (x) => repo.ownSave(id, x, ['Chinos']),
    name: (x) => repo.name(id, x, { ...DANJUMA, was: 'c1' }), approve: (x) => repo.approve(id, x, { rev: 2, categories: ['Chinos'] }),
    reject: (x) => repo.reject(id, x, 'a'), remove: (x) => repo.remove(id, x, 'a'), remind: (x) => repo.remind(id, x),
    addAdminCard: (x) => repo.addAdminCard(id, { a: x, m: 1, k: 'n' }),
  };
  for (const [name, call] of Object.entries(people)) {
    for (const x of ['', 'abc', '0', '0777', '-5', '7 7', '12345678901234567890', 0, -5, 1.5, NaN, null, undefined, {}]) {
      await k.bad(`${name}: the person ${JSON.stringify(x)} (${typeof x})`, () => call(x));
    }
  }
  const tags = {
    get: (x) => repo.get(x), positionOf: (x) => repo.positionOf(x), near: (x) => repo.near(x, 50), setUi: (x) => repo.setUi(x, { a: 1 }),
    del: (x) => repo.del(x, ABDUL), approve: (x) => repo.approve(x, KRISHNA, { rev: 2, categories: ['Chinos'] }),
    claimAdminsTold: (x) => repo.claimAdminsTold([x]), claimTaggerTold: (x) => repo.claimTaggerTold(x),
  };
  for (const [name, call] of Object.entries(tags)) {
    for (const x of ['', 'abc', 0, -1, 1.5, NaN, null, undefined]) await k.bad(`${name}: the tag ${JSON.stringify(x)}`, () => call(x));
  }
  assert.deepEqual(await k.all(id), before);
  assert.equal((await h.events()).length, 2);
});

it('a name is a value, never a piece of SQL: quotes, signs, lines and emoji come back as they went in', async (repo, h, k) => {
  const { assert } = h;
  const odd = 'O\'Neil "& Sons" \\ $1 %s; DROP TABLE x; -- 🏪\nשלום';
  const names = ['It\'s', '"Lace"', '[]', '{"a":1}', 'été 🧵'];
  const id = await k.saved();
  await repo.setShop(id, ABDUL, { shopName: odd, shopKind: 'later' });
  await repo.setPlaceName(id, ABDUL, odd);
  await repo.setOptions(id, ABDUL, names);
  for (const n of names) await k.yes(n, repo.toggleHint(id, ABDUL, n));
  await repo.send(id, ABDUL, OPTIONS);
  await k.yes('named', repo.name(id, MUSA, { customerId: odd, customerName: odd, was: null }));
  await k.yes('approved', repo.approve(id, KRISHNA, { rev: await k.rev(id), categories: names }));
  await k.yes('removed', repo.remove(id, KRISHNA, odd));
  const t = await repo.get(id);
  assert.deepEqual([t.shopName, t.placeName, t.customerId, t.customerName, t.removeReason], [odd, odd, odd, odd, odd]);
  assert.deepEqual([t.hint, t.options, t.categories], [names, names, names]);
  assert.deepEqual((await k.trail(id)).slice(2), [
    ['named', MUSA, { customer_id: odd, was: null }],
    ['approved', KRISHNA, { categories: names, customer_id: odd }],
    ['removed', KRISHNA, { reason: odd }],
  ]);
});

/* ── a position never leaves, but through positionOf ───────────────── */

it('no list, no view, no count, no outcome and no trail row carries a coordinate', async (repo, h, k) => {
  const { assert } = h;
  // Tags in every status, close together, each at a position of its own.
  const ids = {};
  for (const [i, s] of STATUSES.slice(1).entries()) ids[s] = await k[s === 'saved' ? 'ready' : s](ABDUL, north(i + 1));
  ids.own = await k.own(KRISHNA, north(9));
  await repo.openWait(BALA);
  const answers = {
    get: [], near: [], positionWait: await repo.positionWait(ABDUL, { messageId: 901 }),
    mine: await repo.mine(ABDUL, { statuses: STATUSES.slice(1) }), counts: await repo.counts(ABDUL),
    waiting: await repo.waiting(), waitingCount: await repo.waitingCount(), savedCounts: await repo.savedCounts(),
    placeCounts: await repo.placeCounts(), placesOf: await repo.placesOf('c1'), placesList: await repo.placesList(),
    placeSummary: await repo.placeSummary(), owed: await repo.owed({ graceSec: 0 }), unsentByPerson: await repo.unsentByPerson(),
    snapshotRows: await repo.snapshotRows(), everSent: await repo.everSent(),
    saved: await k.take(BALA), none: await k.take(BALA), duplicate: await k.take(ABDUL, { messageId: 901 }),
  };
  await repo.armPosition(ids.saved, ABDUL);
  answers.replaced = await k.take(ABDUL, north(30));
  for (const id of Object.values(ids)) { answers.get.push(await repo.get(id)); answers.near.push(...await repo.near(id, 1000)); }
  answers.sendAll = await repo.sendAll(ABDUL, OPTIONS);
  const draft = await k.saved(BALA, { at: new Date(Date.now() - 20 * DAY) });
  answers.sweep = await repo.sweep();
  assert.deepEqual([answers.duplicate.outcome, answers.replaced.outcome, answers.saved.outcome, answers.none.outcome], ['duplicate', 'replaced', 'saved', 'none']);
  const filled = {
    near: answers.near.length, mine: answers.mine.total, waiting: answers.waiting.total, places: answers.placesList.total,
    owed: [answers.owed.waiting.length, answers.owed.own.length, answers.owed.decided.length], rows: answers.snapshotRows.length,
    sent: answers.sendAll.length, swept: answers.sweep.deleted.map((t) => t.id),
  };
  assert.deepEqual(filled, { near: 12, mine: 5, waiting: 1, places: 2, owed: [1, 1, 2], rows: 5, sent: 1, swept: [draft] }, 'there was something to carry it');
  noPosition(assert, 'an answer', answers);
  noPosition(assert, 'the trail', await h.events());
  // The position itself is there: it is the lists that do not say it.
  assert.deepEqual(await repo.positionOf(ids.approved), { ...north(3), accuracy: 17.5 });
});

/* ── every function once, with arguments it takes ──────────────────── */

const POSITION = { by: ABDUL, lat: LAT, lng: LNG, accuracy: 17.5, messageId: 901, at: '2027-01-04T09:00:00.000Z' };
/**
 * name: [what it is, its arguments, how many statements it sends to the database]. A `move` is
 * one statement: the move and its trail row together. `takePosition` sends as many as it needs.
 */
const calls = {
  positionWait: ['read', [ABDUL, { messageId: 901 }], 1],
  get: ['read', [1], 1],
  positionOf: ['read', [1], 1],
  near: ['read', [1, 50], 1],
  mine: ['read', [ABDUL, { statuses: ['saved', 'waiting'] }], 2],
  counts: ['read', [ABDUL], 1],
  waiting: ['read', [], 2],
  waitingCount: ['read', [], 1],
  savedCounts: ['read', [], 1],
  placeCounts: ['read', [], 1],
  placesOf: ['read', ['c1'], 1],
  placesList: ['read', [], 2],
  placeSummary: ['read', [], 4],
  owed: ['read', [], 3],
  unsentByPerson: ['read', [], 1],
  snapshotRows: ['read', [], 1],
  everSent: ['read', [], 1],
  openWait: ['write', [ABDUL], 3],
  armPosition: ['write', [1, ABDUL], 4],
  takePosition: ['write', [POSITION], null],
  setCustomer: ['write', [1, ABDUL, BELLO], 1],
  setShop: ['write', [1, ABDUL, { shopName: 'Green gate', shopKind: 'new' }], 1],
  setPlaceName: ['write', [1, ABDUL, 'Main shop'], 1],
  setOptions: ['write', [1, ABDUL, OPTIONS], 1],
  toggleHint: ['write', [1, ABDUL, 'Chinos'], 1],
  setUi: ['write', [1, { card: 11 }], 1],
  remind: ['write', [1, ABDUL], 1],
  addAdminCard: ['write', [1, { a: KRISHNA, m: 21, k: 'n' }], 1],
  claimAdminsTold: ['write', [[1, 2]], 1],
  releaseAdminsTold: ['write', [[1, 2]], 1],
  claimTaggerTold: ['write', [1], 1],
  releaseTaggerTold: ['write', [1], 1],
  sweep: ['write', [], 2],
  del: ['move', [1, ABDUL], 1],
  send: ['move', [1, ABDUL, OPTIONS], 1],
  sendAll: ['move', [ABDUL, OPTIONS], 1],
  ownSave: ['move', [1, ABDUL, ['Chinos']], 1],
  name: ['move', [1, MUSA, { ...DANJUMA, was: 'c1' }], 1],
  approve: ['move', [1, KRISHNA, { rev: 2, categories: ['Chinos'] }], 1],
  reject: ['move', [1, KRISHNA, 'Not a shop'], 1],
  remove: ['move', [1, MUSA, 'Closed'], 1],
  reassignCustomer: ['move', ['c1', 'c7', 'Bello & Sons'], 1],
};

/* ── the table's own rules: rows and changes, with the name of the rule ── */

const T = (minute) => `2027-01-01T10:${String(minute).padStart(2, '0')}:00.000Z`;

/** A complete row of the table in a status, under its column names: one the table takes. */
function rawRow(status, patch = {}) {
  const row = {
    id: 1, status, rev: 1, lat: LAT, lng: LNG, accuracy_m: 17.5, tg_message_id: 901, tagged_by: ABDUL, tagged_at: T(0),
    await_position_at: null, customer_id: 'c1', customer_name: 'Bello Fabrics', shop_name: null, shop_kind: null, place_name: null,
    hint: [], category_options: [...OPTIONS], categories: [], sent_at: null, named_by: null, named_at: null, decided_by: null,
    decided_at: null, reject_reason: null, own_admin: false, ui: {}, admin_cards: [], admins_told_at: null, tagger_told_at: null,
    reminded_at: null, removed_by: null, removed_at: null, remove_reason: null,
  };
  const noPlace = { lat: null, lng: null, accuracy_m: null };
  if (status === 'open') Object.assign(row, noPlace, { tg_message_id: null, customer_id: null, customer_name: null, category_options: [] });
  if (!['open', 'saved'].includes(status)) row.sent_at = T(1);
  if (['approved', 'rejected', 'removed'].includes(status)) Object.assign(row, { decided_by: KRISHNA, decided_at: T(2) });
  if (['approved', 'removed'].includes(status)) row.categories = ['Chinos'];
  if (status === 'rejected') Object.assign(row, noPlace, { reject_reason: 'Not a shop' });
  if (status === 'removed') Object.assign(row, { removed_by: MUSA, removed_at: T(3), remove_reason: 'Closed' });
  return { ...row, ...patch };
}

/** An admin's own place: it never waited. */
const OWN = { own_admin: true, decided_by: ABDUL, sent_at: null };

/** Rows the table refuses: [what, status, what is wrong with it, SQLSTATE, the constraint's name]; `''` = allowed. */
const rawRows = [
  ...STATUSES.map((s) => [`a ${s} tag`, s, {}, '', '']),
  ['an admin\'s own place', 'approved', OWN, '', ''],
  ['an admin\'s own place, removed', 'removed', OWN, '', ''],
  ['the edges of the map', 'saved', { lat: 90, lng: -180 }, '', ''],
  ['a waiting tag with a typed name only', 'waiting', { customer_id: null, customer_name: null, shop_name: 'Green gate', shop_kind: 'later' }, '', ''],
  ['an approved tag with half a removal', 'approved', { removed_by: MUSA }, '', ''],
  ...['status', 'rev', 'tagged_by', 'tagged_at', 'hint', 'category_options', 'categories', 'own_admin', 'ui', 'admin_cards']
    .map((col) => [`no ${col}`, 'saved', { [col]: null }, '23502', '']),
  ['a status that does not exist', 'waiting', { status: 'lost' }, '23514', 'shop_tags_status_check'],
  ['a tagger that is nobody', 'saved', { tagged_by: '0' }, '23514', 'shop_tags_tagged_by_check'],
  ['a tagger below zero', 'saved', { tagged_by: '-5' }, '23514', 'shop_tags_tagged_by_check'],
  ['a kind of shop that does not exist', 'saved', { shop_name: 'Green gate', shop_kind: 'maybe' }, '23514', 'shop_tags_shop_kind_check'],
  ...Object.entries({ lat: 1.5, lng: 1.5, accuracy_m: 3, tg_message_id: 901 })
    .map(([col, v]) => [`an open row with ${col}`, 'open', { [col]: v }, '23514', 'shop_tags_open_ck']),
  ...['lat', 'lng', 'tg_message_id'].flatMap((col) => ['saved', 'waiting', 'approved', 'removed']
    .map((s) => [`a ${s} tag without ${col}`, s, { [col]: null }, '23514', 'shop_tags_position_ck'])),
  ...[{ lat: 90.1 }, { lat: -90.1 }, { lng: 180.1 }, { lng: -180.1 }]
    .map((p) => [`off the map: ${Object.keys(p)[0]} ${Object.values(p)[0]}`, 'saved', p, '23514', 'shop_tags_position_ck']),
  ['a waiting tag that names nobody', 'waiting', { customer_id: null }, '23514', 'shop_tags_waiting_ck'],
  ['a waiting tag with empty names', 'waiting', { customer_id: '', shop_name: '' }, '23514', 'shop_tags_waiting_ck'],
  ['a saved tag with a sent time', 'saved', { sent_at: T(1) }, '23514', 'shop_tags_sent_ck'],
  ['an open row with a sent time', 'open', { sent_at: T(1) }, '23514', 'shop_tags_sent_ck'],
  ...['waiting', 'approved', 'rejected', 'removed'].map((s) => [`a ${s} tag that was never sent`, s, { sent_at: null }, '23514', 'shop_tags_sent_ck']),
  ...['approved', 'removed'].flatMap((s) => [
    [`${s}: no customer`, s, { customer_id: null }, '23514', 'shop_tags_approved_ck'],
    [`${s}: an empty customer`, s, { customer_id: '' }, '23514', 'shop_tags_approved_ck'],
    [`${s}: no category`, s, { categories: [] }, '23514', 'shop_tags_approved_ck'],
    [`${s}: categories that are no list`, s, { categories: { a: 1 } }, '23514', 'shop_tags_approved_ck'],
    [`${s}: an empty category`, s, { categories: ['Chinos', ''] }, '23514', 'shop_tags_approved_ck'],
    [`${s}: no approver`, s, { decided_by: null }, '23514', 'shop_tags_approved_ck'],
    [`${s}: no time of approval`, s, { decided_at: null }, '23514', 'shop_tags_approved_ck'],
    [`${s} by its own tagger`, s, { decided_by: ABDUL }, '23514', 'shop_tags_four_eyes_ck'],
    [`${s} as an own save by another`, s, { own_admin: true }, '23514', 'shop_tags_four_eyes_ck'],
  ]),
  ...['open', 'saved', 'waiting', 'rejected'].map((s) => [`an own save that is ${s}`, s, { own_admin: true }, '23514', 'shop_tags_own_ck']),
  ...Object.entries({ lat: 1.5, lng: 1.5, accuracy_m: 3, decided_by: null, decided_at: null, reject_reason: null })
    .map(([col, v]) => [`rejected: ${col} ${v === null ? 'missing' : 'kept'}`, 'rejected', { [col]: v }, '23514', 'shop_tags_rejected_ck']),
  ['rejected: an empty reason', 'rejected', { reject_reason: '' }, '23514', 'shop_tags_rejected_ck'],
  ['rejected by its own tagger', 'rejected', { decided_by: ABDUL }, '23514', 'shop_tags_rejected_ck'],
  ['removed: nobody removed it', 'removed', { removed_by: null }, '23514', 'shop_tags_removed_ck'],
  ['removed: no time', 'removed', { removed_at: null }, '23514', 'shop_tags_removed_ck'],
  ...['saved', 'approved', 'rejected'].map((s) => [`${s}, yet somebody removed it`, s, { removed_by: MUSA, removed_at: T(3) }, '23514', 'shop_tags_removed_ck']),
].map(([name, status, patch, code, constraint]) => ({ name, row: rawRow(status, patch), code, constraint }));

const LINE = [['open', 'saved'], ['saved', 'waiting'], ['saved', 'approved'], ['waiting', 'approved'], ['waiting', 'rejected'], ['approved', 'removed']];
const SENT = ['waiting', 'approved', 'rejected', 'removed'];
/** The row `old` after a change that is right in itself, so that only the guard can say no. */
const step = (from, to, patch = {}) => {
  const old = from === 'saved' && to === 'approved' ? rawRow(from) : rawRow(from);
  const next = from === 'saved' && to === 'approved' ? rawRow(to, OWN) : rawRow(to);
  return { old, next: { ...next, ...patch } };
};

/** Changes of a stored row: [what, old, next (null = deleted), the constraint's name ('' = allowed)]. */
const rawMoves = [
  ...STATUSES.flatMap((from) => STATUSES.map((to) => {
    const { old, next } = step(from, to);
    const allowed = from === to || LINE.some(([a, b]) => a === from && b === to);
    return [`${from} → ${to}`, old, next, allowed ? '' : 'shop_tags_transition_guard'];
  })),
  ...STATUSES.map((s) => [`${s} → deleted`, rawRow(s), null, SENT.includes(s) ? 'shop_tags_delete_guard' : '']),
  ...STATUSES.map((s) => [`the tagger of a tag that is ${s}`, rawRow(s), rawRow(s, { tagged_by: BALA }), 'shop_tags_origin_guard']),
  ['a new message and a new time on a saved tag', rawRow('saved'), rawRow('saved', { tg_message_id: 902, tagged_at: T(9) }), ''],
  ['a new time on an open row', rawRow('open'), rawRow('open', { tagged_at: T(9) }), ''],
  ...SENT.flatMap((s) => [
    [`the message of a tag that is ${s}`, rawRow(s), rawRow(s, { tg_message_id: 902 }), 'shop_tags_origin_guard'],
    [`the time of a tag that is ${s}`, rawRow(s), rawRow(s, { tagged_at: T(9) }), 'shop_tags_origin_guard'],
    ...Object.entries({ hint: ['Chinos'], category_options: ['Lace'], shop_name: 'Green gate', shop_kind: 'later', place_name: 'Main shop' })
      .map(([col, v]) => [`${col} of a tag that is ${s}`, rawRow(s), rawRow(s, { [col]: v }), 'shop_tags_frozen_guard']),
    [`the customer of a tag that is ${s} (a merge, a naming)`, rawRow(s), rawRow(s, { customer_id: 'c7', customer_name: 'Bello & Sons' }), ''],
    [`the bookkeeping of a tag that is ${s}`, rawRow(s), rawRow(s, {
      rev: 9, ui: { card: 1 }, admin_cards: [{ a: KRISHNA, m: 1, k: 'n' }], admins_told_at: T(5), tagger_told_at: T(5), reminded_at: T(5), named_by: MUSA, named_at: T(5),
    }), ''],
  ]),
  ...['waiting', 'approved', 'removed'].flatMap((s) => [['lat', 1.5], ['lng', 1.5], ['accuracy_m', 3], ['accuracy_m', null]]
    .map(([col, v]) => [`${col} of a tag that is ${s}`, rawRow(s), rawRow(s, { [col]: v }), 'shop_tags_frozen_guard'])),
  ['the answers of a saved tag', rawRow('saved'), rawRow('saved', {
    lat: 1.5, lng: 1.5, accuracy_m: null, hint: ['Chinos'], category_options: ['Lace'], customer_id: null, customer_name: null, shop_name: 'Green gate', shop_kind: 'new', place_name: 'x',
  }), ''],
  ['an approval that changes an answer', ...Object.values(step('waiting', 'approved', { place_name: 'x' })), 'shop_tags_frozen_guard'],
  ['an approval that moves the position', ...Object.values(step('waiting', 'approved', { lat: 1.5 })), 'shop_tags_frozen_guard'],
  ['a rejection that changes an answer', ...Object.values(step('waiting', 'rejected', { hint: ['Chinos'] })), 'shop_tags_frozen_guard'],
  ...['approved', 'removed'].flatMap((s) => Object.entries({ categories: ['Senator'], decided_by: MUSA, decided_at: T(9), reject_reason: 'x' })
    .map(([col, v]) => [`${col} of a tag that is ${s}`, rawRow(s), rawRow(s, { [col]: v }), 'shop_tags_decided_guard'])),
  ...Object.entries({ categories: ['Senator'], decided_by: MUSA, decided_at: T(9), reject_reason: 'x', own_admin: true })
    .map(([col, v]) => [`${col} of a rejected tag`, rawRow('rejected'), rawRow('rejected', { [col]: v }), 'shop_tags_decided_guard']),
  ['an own save turned into an approval by another', rawRow('approved', OWN), rawRow('approved', { ...OWN, own_admin: false, decided_by: KRISHNA }), 'shop_tags_decided_guard'],
  ['a removal that rewrites the decision', ...Object.values(step('approved', 'removed', { categories: ['Senator'] })), 'shop_tags_decided_guard'],
].map(([name, old, next, constraint]) => ({ name, old, next, constraint }));

module.exports = {
  cases, untouched, calls, rawRows, rawMoves, rawRow,
  // for the two runners: the same helpers and the same made-up world
  kit, noPosition, north,
  world: { ABDUL, BALA, KRISHNA, MUSA, PEOPLE, BELLO, DANJUMA, OPTIONS, POSITION, LAT, LNG, DIGITS, STATUSES },
};
