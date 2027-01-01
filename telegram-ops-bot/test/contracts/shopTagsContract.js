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
  assert.deepEqual(first, { id: first.id, s1: [] });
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

  await k.saved(ABDUL);
  const next = await repo.openWait(ABDUL);
  assert.equal(next.id, other.id + 1, 'a look at the tile takes one number, and the same one until it is used');
});

it('openWait: it hands back the messages of the screen that was up before, once', async (repo, h, k) => {
  const { assert } = h;
  const { id } = await repo.openWait(ABDUL);
  await repo.setUi(id, { s1: [31, 32], card: 11 });
  assert.deepEqual(await repo.openWait(BALA), { id: id + 1, s1: [] }, 'nobody else\'s');
  assert.deepEqual(await repo.openWait(ABDUL), { id, s1: [31, 32] });
  assert.deepEqual(await repo.openWait(ABDUL), { id, s1: [] }, 'they were handed over');
  for (const [s1, want] of [[['33', 34, 0, -1, 1.5, null, 'x', {}], [33, 34]], [Array.from({ length: 12 }, (_, i) => i + 1), [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]], ['33', []], [{ a: 33 }, []]]) {
    await repo.setUi(id, { s1 });
    assert.deepEqual((await repo.openWait(ABDUL)).s1, want, JSON.stringify(s1));
  }
  const saved = await k.saved(ABDUL);
  await repo.setUi(saved, { s1: [41] });
  assert.deepEqual((await repo.openWait(ABDUL)).s1, [], 'a saved tag is not that screen');
});

it('endWait: nothing of the person waits for a position any more, whoever else does', async (repo, h, k) => {
  const { assert } = h;
  await k.yes('nothing waited', repo.endWait(ABDUL));
  assert.deepEqual(await repo.positionWait(ABDUL), { open: false, armedId: null, takenId: null, openedToday: false }, 'and no row was made');

  const { id } = await repo.openWait(ABDUL);
  await repo.setUi(id, { s1: [31, 32] });
  const theirs = (await repo.openWait(BALA)).id;
  const other = await k.all(theirs);
  const before = await repo.get(id);
  await k.yes('the tile was left', repo.endWait(Number(ABDUL)));
  assert.deepEqual(await repo.positionWait(ABDUL), { open: false, armedId: null, takenId: null, openedToday: true });
  assert.deepEqual(await k.take(ABDUL), { outcome: 'none', openedToday: true }, 'a position meant for something else makes no tag');
  await k.only(id, before, { ui: (await repo.get(id)).ui }, 'the row stays, with the time it had');
  assert.deepEqual(await repo.openWait(ABDUL), { id, s1: [] }, 'the tile opened again: the same row');
  assert.deepEqual((await repo.get(id)).ui, {});
  assert.equal((await repo.positionWait(ABDUL)).open, true, 'it waits again');
  assert.deepEqual(await k.take(ABDUL), { outcome: 'saved', id, ui: {} });

  const tag = await repo.get(id);
  await repo.armPosition(id, ABDUL);
  await k.yes('a saved tag that waits for a new position', repo.endWait(ABDUL));
  await k.only(id, tag, {}, 'it is as it was');
  assert.equal((await repo.positionWait(ABDUL)).armedId, null);
  assert.equal((await k.take(ABDUL)).outcome, 'none');
  for (const s of STATUSES.slice(2)) {
    const sent = await k.inStatus(s);
    const was = await k.all(sent);
    await k.yes(s, repo.endWait(ABDUL));
    assert.deepEqual(await k.all(sent), was, `${s}: nothing of it waits`);
  }
  assert.deepEqual(await k.all(theirs), other, 'another person\'s wait goes on');
  assert.equal((await k.take(BALA)).outcome, 'saved');
  assert.deepEqual(await k.trail(id), [['saved', ABDUL, {}]], 'no trail row: nothing happened to the tag');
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

it('endWait, screen: only when that message is one of the tile\'s own, and then all of them are handed back', async (repo, h, k) => {
  const { assert } = h;
  const left = (by, screen) => repo.endWait(by, { screen });
  const armed = await k.saved(BALA);
  await repo.armPosition(armed, BALA);
  await k.refused('no tile is open', armed, () => left(BALA, 31));
  const { id } = await repo.openWait(ABDUL);
  await k.refused('the tile has no message on record', id, () => left(ABDUL, 31));
  await repo.setUi(id, { s1: [31, 32], card: 33 });
  const theirs = (await repo.openWait(MUSA)).id;
  await repo.setUi(theirs, { s1: [41] });
  for (const other of [30, 33, 41, 312]) await k.refused(`message ${other} is not the tile's`, [id, theirs], () => left(ABDUL, other));
  assert.equal((await repo.positionWait(ABDUL)).open, true);
  assert.deepEqual(await left(ABDUL, 32), [31, 32], 'one of its messages, also the second');
  assert.equal((await repo.positionWait(ABDUL)).open, false);
  assert.equal((await k.take(ABDUL)).outcome, 'none');
  await k.refused('it was left: nothing of it is on screen', id, () => left(ABDUL, 32));
  assert.equal((await repo.positionWait(MUSA)).open, true, 'another person\'s tile waits on');
  for (const screen of [0, -1, 1.5, NaN, '', 'x', {}]) await k.bad(`screen = ${JSON.stringify(screen)}`, () => left(ABDUL, screen));
  await k.yes('no message given: whatever is on screen', repo.endWait(MUSA, {}));
  assert.equal((await repo.positionWait(MUSA)).open, false);
});

it('armPosition: a saved tag waits for a new position, and it is the ONLY thing of that person that waits', async (repo, h, k) => {
  const { assert } = h;
  const one = await k.saved();
  const two = await k.saved();
  const open = (await repo.openWait(ABDUL)).id;
  const theirs = (await repo.openWait(BALA)).id;
  const before = await k.all(one);
  await k.yes('armed', repo.armPosition(one, ABDUL));
  await k.only(one, before.tag, { awaitingPosition: true });
  assert.deepEqual([await repo.positionOf(one), await k.trail(one)], [before.position, before.trail], 'the position it has stays until a new one comes');
  assert.equal(await repo.get(open), null, 'the open row is gone');
  assert.equal((await repo.get(theirs)).status, 'open', 'another person\'s is not');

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
  const { id: open } = await repo.openWait(ABDUL);
  assert.equal(await today(), true, 'an open row counts');
  await h.age(open, 'tagged_at', 13 * HOUR);
  assert.equal(await today(), true, 'for as long as it stands');
  await repo.endWait(ABDUL);
  assert.equal(await today(), false, 'and not once the person went on to something else');

  const old = await k.saved(BALA, { at: new Date(Date.now() - 2 * DAY) });
  assert.equal(await today(BALA), false, 'a saved tag of two days ago');
  await repo.armPosition(old, BALA);
  await h.age(old, 'await_position_at', 5 * HOUR);
  assert.deepEqual(await repo.positionWait(BALA), { open: false, armedId: null, takenId: null, openedToday: true }, 'until it waits for a new position, also when its half hour is over');
  await repo.endWait(BALA);
  assert.equal(await today(BALA), false);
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
    accuracy: [-0.1, NaN, Infinity, 1e39, '12'],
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
    [90, 180, 0, 0], [-90, -180, null, null], [0, 0, undefined, null], [1, 1, 1, 1],
    [-0.000001, 0.0000001, 12.3456789, 12.345679], [0.1, -0.1, 100.0123457, 100.012344], // what a REAL column keeps of it
  ]) {
    const id = await k.saved(ABDUL, { lat, lng, accuracy });
    assert.deepEqual(await repo.positionOf(id), { lat, lng, accuracy: kept }, `${kept}`);
    assert.equal((await repo.get(id)).accuracy, kept);
  }
  const zero = await k.saved(ABDUL, { lat: -0, lng: -0, messageId: 1 });
  assert.deepEqual(await repo.positionOf(zero), { lat: 0, lng: 0, accuracy: 17.5 }, 'a zero has no sign');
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
  await repo.claimAdminsTold([id]); // of the removal: removing cleared the mark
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

  const lists = { mine: (o) => repo.mine(ABDUL, { statuses: ['approved'], ...o }), waiting: (o) => repo.waiting(o), placesList: (o) => repo.placesList(o) };
  for (const [name, call] of Object.entries(lists)) {
    for (const o of [{ limit: 0 }, { limit: 501 }, { limit: 1.5 }, { limit: '8' }, { offset: -1 }, { offset: 0.5 }]) await k.bad(`${name} ${JSON.stringify(o)}`, () => call(o));
    assert.equal((await call({ limit: 500 })).rows.length, name === 'waiting' ? 0 : 9, `${name}: all of them on one page`);
  }
});

it('counts: a person\'s tags by status; sendable = saved with a customer or a shop name', async (repo, h, k) => {
  const { assert } = h;
  assert.deepEqual(await repo.counts(ABDUL), { saved: 0, sendable: 0, waiting: 0, approved: 0, rejected: 0, removed: 0 });
  await k.saved(); // names nobody yet
  await k.ready();
  const shop = await k.saved();
  await repo.setShop(shop, ABDUL, { shopName: 'Green gate', shopKind: 'new' });
  await k.waiting(); await k.waiting();
  await k.approved(); await k.rejected(); await k.removed();
  await k.waiting(BALA);
  await repo.openWait(ABDUL);
  assert.deepEqual(await repo.counts(ABDUL), { saved: 3, sendable: 2, waiting: 2, approved: 1, rejected: 1, removed: 1 });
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

it('waiting, owed: tags that were sent together are in the order of their numbers, on every page', async (repo, h, k) => {
  const { assert } = h;
  const ids = [];
  for (let i = 0; i < 4; i += 1) ids.push(await k.ready());
  for (const id of [...ids].reverse()) await repo.setPlaceName(id, ABDUL, 'Main shop'); // the first is the one written last
  assert.deepEqual((await repo.sendAll(ABDUL, OPTIONS)).map((t) => t.id), ids);
  assert.deepEqual((await repo.waiting()).rows.map((t) => t.id), ids);
  const pages = [];
  for (const offset of [0, 1, 2, 3]) pages.push(...(await repo.waiting({ limit: 1, offset })).rows.map((t) => t.id));
  assert.deepEqual(pages, ids, 'none twice, none left out');
  assert.deepEqual((await repo.owed({ graceSec: 0 })).waiting.map((t) => t.id), ids);
});

it('savedCounts, unsentByPerson: who has unsent tags, how many, and since when', async (repo, h, k) => {
  const { assert } = h;
  assert.deepEqual([await repo.savedCounts(), await repo.unsentByPerson()], [[], []]);
  const ago = (hours) => new Date(Date.now() - hours * HOUR);
  const one = await k.saved(ABDUL, { at: ago(4) });
  const admins = await k.saved(KRISHNA, { at: ago(1) });
  const young = await k.saved(BALA, { at: ago(3) });
  const old = await k.ready(BALA, { at: ago(5) });
  const asOld = await k.saved(BALA, { at: (await repo.get(old)).at });
  for (const s of ['open', 'waiting', 'approved', 'rejected', 'removed']) await k.inStatus(s, ABDUL);
  await repo.setPlaceName(old, BALA, 'Main shop'); // written last, and still the older of the two
  assert.deepEqual(await repo.savedCounts(), [{ by: BALA, n: 3 }, { by: KRISHNA, n: 1 }, { by: ABDUL, n: 1 }], 'most first, then by number: 777 before 4242');
  const since = async (by, n, id) => ({ by, n, oldestId: id, oldestAt: (await repo.get(id)).at });
  assert.deepEqual(await repo.unsentByPerson(), [await since(BALA, 3, old), await since(ABDUL, 1, one), await since(KRISHNA, 1, admins)], 'the one who waits longest first');
  for (const id of [old, young, asOld]) await repo.del(id, BALA);
  assert.deepEqual(await repo.savedCounts(), [{ by: KRISHNA, n: 1 }, { by: ABDUL, n: 1 }]);
});

it('placeCounts, placesOf: an approved tag is a place, and nothing else is', async (repo, h, k) => {
  const { assert } = h;
  assert.deepEqual([await repo.placeCounts(), await repo.placesOf('c1')], [{}, []]);
  const first = await k.approved(ABDUL, { admin: MUSA, categories: ['Chinos', 'Senator'] });
  const second = await k.own(KRISHNA);
  const other = await k.approved(BALA, { customer: DANJUMA });
  for (const s of ['saved', 'waiting', 'rejected', 'removed']) await k.inStatus(s, BALA);
  await repo.claimTaggerTold(first); // written last, and still the older place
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
  for (const nobody of ['c9', '', ' ', null, undefined]) assert.deepEqual(await repo.placesOf(nobody), [], 'a customer with no place, or no customer');
});

it('placesList: each filter alone and together, by the customer\'s name, then the older place', async (repo, h, k) => {
  const { assert } = h;
  const danjuma = await k.approved(ABDUL, { customer: DANJUMA, categories: ['Chinos'] });
  const bello = await k.approved(BALA, { categories: ['Cashmere', 'Chinos'] });
  const small = await k.approved(BALA, { customer: { customerId: 'c3', customerName: 'alhaji Sani' }, categories: ['Senator'] });
  const bello2 = await k.approved(ABDUL, { categories: ['Senator'] });
  const zed = await k.approved(ABDUL, { customer: { customerId: 'c4', customerName: 'Zed_Tex' }, categories: ['Senator'] });
  const zedB = await k.approved(ABDUL, { customer: { customerId: 'c5', customerName: 'Zed Tex' }, categories: ['Senator'] });
  const noName = await k.approved(ABDUL, { customer: { customerId: 'c6' }, categories: ['Lace'], options: ['Lace'] });
  const noName2 = await k.approved(ABDUL, { customer: { customerId: 'c0', customerName: null }, categories: ['Lace'], options: ['Lace'] });
  for (const s of ['saved', 'waiting', 'rejected', 'removed']) await k.inStatus(s, BALA);
  await repo.claimTaggerTold(bello); await repo.claimTaggerTold(noName); // written last
  const ids = async (o) => { const r = await repo.placesList(o); return [r.rows.map((p) => p.id), r.total]; };
  assert.deepEqual(await ids(), [[small, bello, bello2, danjuma, zedB, zed, noName, noName2], 8],
    'capitals do not matter, a customer whose name is not known is last; the same on every server');
  assert.deepEqual(await ids({ limit: 2, offset: 1 }), [[bello, bello2], 8]);
  assert.deepEqual(await ids({ customerId: 'c1' }), [[bello, bello2], 2]);
  assert.deepEqual(await ids({ category: 'Chinos' }), [[bello, danjuma], 2]);
  assert.deepEqual(await ids({ by: Number(BALA) }), [[small, bello], 2]);
  assert.deepEqual(await ids({ customerId: 'c1', category: 'Chinos', by: BALA }), [[bello], 1]);
  assert.deepEqual(await ids({ customerId: 'c1', category: 'Chinos', by: ABDUL }), [[], 0]);
  assert.deepEqual(await ids({ category: 'Chin' }), [[], 0], 'a whole name, not a part of one');
  for (const nothing of ['', null, undefined]) assert.equal((await ids({ customerId: nothing, category: nothing, by: nothing }))[1], 8, 'an empty filter is none');
  const [row] = (await repo.placesList({ customerId: 'c2' })).rows;
  const [place] = await repo.placesOf('c2');
  assert.deepEqual(row, { ...place, ...DANJUMA }, 'a row of placesOf, plus the customer');
});

it('placeSummary: the places in figures, each list most first, then by name', async (repo, h, k) => {
  const { assert } = h;
  assert.deepEqual(await repo.placeSummary(), { total: 0, byCustomer: [], byCategory: [], byPerson: [] });
  const options = [...OPTIONS, 'Lace', 'Atiku'];
  const first = await k.approved(BALA, { categories: ['Senator', 'Lace'], options });
  await k.approved(BALA, { customer: DANJUMA, categories: ['Senator', 'Chinos'] });
  await k.approved(BALA, { customer: { customerId: 'c3', customerName: 'Alhaji Sani' }, categories: ['Atiku', 'Senator'], options });
  await k.approved(ABDUL, { customer: { ...BELLO, customerName: 'Bello & Sons' }, categories: ['Cashmere', 'Lace'], options });
  await k.own(KRISHNA, { customer: { customerId: 'c6' } });
  for (const s of ['saved', 'waiting', 'rejected', 'removed']) await k.inStatus(s, BALA);
  await repo.claimTaggerTold(first); // written last
  assert.deepEqual(await repo.placeSummary(), {
    total: 5,
    byCustomer: [
      { customerId: 'c1', customerName: 'Bello & Sons', n: 2 }, // as the newest of its places names it
      { customerId: 'c3', customerName: 'Alhaji Sani', n: 1 }, { ...DANJUMA, n: 1 }, { customerId: 'c6', customerName: null, n: 1 },
    ],
    byCategory: [{ category: 'Senator', n: 3 }, { category: 'Chinos', n: 2 }, { category: 'Lace', n: 2 }, { category: 'Atiku', n: 1 }, { category: 'Cashmere', n: 1 }],
    byPerson: [{ by: BALA, n: 3 }, { by: KRISHNA, n: 1 }, { by: ABDUL, n: 1 }],
  });
});

it('owed: a card or a notice nobody was sent, after the grace, until it is claimed', async (repo, h, k) => {
  const { assert } = h;
  const owed = async (o) => {
    const r = await repo.owed(o);
    assert.deepEqual(Object.keys(r).sort(), ['cardsLeft', 'decided', 'own', 'removed', 'waiting']);
    assert.deepEqual(r.cardsLeft, [], 'no message of any of them is on record');
    assert.deepEqual(r.removed, [], 'nobody removed a place more than two minutes ago');
    return { waiting: r.waiting.map((t) => t.id), own: r.own.map((t) => t.id), decided: r.decided.map((t) => t.id) };
  };
  const sent = await k.waiting();
  const sentOld = await k.waiting();
  const own = await k.own(KRISHNA);
  const ownOld = await k.own(MUSA);
  const no = await k.rejected();
  const yes = await k.approved(BALA);
  const gone = await k.removed();
  const ownGone = await k.own(KRISHNA);
  await repo.remove(ownGone, MUSA, 'Closed');
  await k.ready(); await repo.openWait(BALA);
  assert.deepEqual(await owed(), { waiting: [], own: [], decided: [] }, 'a moment ago: somebody is still sending them');

  const aged = [[sent, 'sent_at'], ...[own, no, gone, ownGone].map((id) => [id, 'decided_at'])];
  for (const [id, field] of aged) await h.age(id, field, 120 * SECOND - INSIDE);
  assert.deepEqual(await owed(), { waiting: [], own: [], decided: [] }, 'within the grace of two minutes');
  assert.deepEqual(await owed({ graceSec: 60 }), { waiting: [sent], own: [own], decided: [no, gone] }, 'a shorter grace');
  for (const [id, field] of aged) await h.age(id, field, INSIDE);
  assert.deepEqual(await owed(), { waiting: [sent], own: [own], decided: [no, gone] }, 'after it');
  for (const [id, field] of [[sentOld, 'sent_at'], [ownOld, 'decided_at'], [yes, 'decided_at']]) await h.age(id, field, HOUR);
  assert.deepEqual(await owed(), { waiting: [sentOld, sent], own: [ownOld, own], decided: [yes, no, gone] },
    'the oldest first; the decision on a tag is still owed to its tagger when the place was removed since');
  assert.deepEqual((await repo.owed()).waiting[1], await repo.get(sent), 'tag views');

  await repo.claimAdminsTold([sent, ownOld, no]);
  await repo.claimTaggerTold(yes);
  assert.deepEqual(await owed(), { waiting: [sentOld], own: [own], decided: [no, gone] }, 'a claimed one is owed no longer; a decision is the tagger\'s');
  await repo.releaseAdminsTold([sent]);
  await repo.releaseTaggerTold(yes);
  assert.deepEqual(await owed(), { waiting: [sentOld, sent], own: [own], decided: [yes, no, gone] }, 'given back, it is owed again');
});

it('owed · waiting: marked as told and no message of it on record after ten minutes: it is owed again', async (repo, h, k) => {
  const { assert } = h;
  const owed = async () => (await repo.owed()).waiting.map((t) => t.id);
  const ids = {};
  for (const kind of ['nothing', 'n', 'b', 'o', 'm']) {
    ids[kind] = await k.waiting();
    await h.age(ids[kind], 'sent_at', HOUR);
  }
  const all = Object.values(ids);
  assert.deepEqual(await repo.claimAdminsTold(all), all);
  for (const kind of ['n', 'b', 'o', 'm']) await repo.addAdminCard(ids[kind], { a: KRISHNA, m: 21, k: kind });
  await repo.addAdminCard(ids.b, { a: MUSA, m: 22, k: 'o' });
  assert.deepEqual(await owed(), [], 'a moment ago: somebody is still sending them');
  for (const id of all) await h.age(id, 'admins_told_at', 10 * MINUTE - INSIDE);
  assert.deepEqual(await owed(), [], 'within ten minutes');
  for (const id of all) await h.age(id, 'admins_told_at', INSIDE);
  assert.deepEqual(await owed(), [ids.nothing, ids.o, ids.m], 'a notice (n) or the one message about several tags (b) is what an admin was told by');
  await repo.forgetAdminCards(ids.n, [{ a: KRISHNA, m: 21, k: 'n' }]);
  assert.deepEqual(await owed(), [ids.nothing, ids.n, ids.o, ids.m]);
  const sent = await k.waiting();
  await repo.claimAdminsTold([sent]);
  await h.age(sent, 'admins_told_at', HOUR);
  assert.deepEqual(await owed(), [ids.nothing, ids.n, ids.o, ids.m], 'never within the grace of its sending');
  for (const id of all) await k.yes('decided', repo.reject(id, MUSA, 'Not a shop'));
  assert.deepEqual(await owed(), [], 'a decided tag waits for nobody');
});

it('owed · cardsLeft: a decided tag with messages on record that nobody closed', async (repo, h, k) => {
  const { assert } = h;
  const left = async (o) => (await repo.owed(o)).cardsLeft.map((t) => t.id);
  const card = { a: KRISHNA, m: 21, k: 'm' };
  const ids = {};
  for (const s of STATUSES.slice(2)) {
    ids[s] = await k.inStatus(s);
    await k.yes(s, repo.addAdminCard(ids[s], card));
  }
  ids.own = await k.own(MUSA);
  await k.yes('an own save', repo.addAdminCard(ids.own, card));
  const bare = await k.approved();
  const decided = [ids.approved, ids.rejected, ids.removed, ids.own];
  assert.deepEqual(await left(), [], 'a moment ago: they are being closed');
  assert.deepEqual(await left({ graceSec: 0 }), decided, 'whatever was decided; not a tag that waits, and not one with nothing on record');
  for (const id of [...decided, bare]) await h.age(id, 'decided_at', 120 * SECOND - INSIDE);
  assert.deepEqual(await left(), [], 'within the grace of two minutes');
  for (const id of [...decided, bare]) await h.age(id, 'decided_at', INSIDE);
  await h.age(ids.own, 'decided_at', HOUR);
  assert.deepEqual(await left(), [ids.own, ids.approved, ids.rejected, ids.removed], 'the oldest decision first');
  assert.deepEqual((await repo.owed()).cardsLeft[0], await repo.get(ids.own), 'tag views');
  await repo.claimTaggerTold(ids.approved);
  await repo.claimAdminsTold([ids.own]);
  assert.equal((await left()).length, 4, 'whoever was told: it is the messages that count');
  await repo.forgetAdminCards(ids.own, [card]);
  await repo.forgetAdminCards(ids.removed, [card]);
  assert.deepEqual(await left(), [ids.approved, ids.rejected]);
});

it('owed: a removed place the other admins were not told of, after the grace, until it is claimed', async (repo, h, k) => {
  const { assert } = h;
  const owed = async (o) => (await repo.owed(o)).removed.map((t) => t.id);
  const a = await k.approved();
  const b = await k.own(KRISHNA);
  await repo.claimAdminsTold([a, b]); // of the card, of the own save: told long ago
  await k.yes('removed', repo.remove(a, MUSA, 'Closed'));
  await k.yes('removed too', repo.remove(b, MUSA, 'Moved'));
  assert.equal((await repo.get(a)).adminsToldAt, null, 'what they were told before is not the removal');
  assert.deepEqual(await owed(), [], 'a moment ago: somebody is still telling them');
  await h.age(a, 'removed_at', 120 * SECOND - INSIDE);
  assert.deepEqual([await owed(), await owed({ graceSec: 60 })], [[], [a]], 'the grace');
  await h.age(a, 'removed_at', INSIDE); await h.age(b, 'removed_at', HOUR);
  assert.deepEqual(await owed(), [b, a], 'the oldest removal first');
  assert.deepEqual((await repo.owed()).removed[1], await repo.get(a), 'tag views');
  assert.deepEqual(await repo.claimAdminsTold([a]), [a]);
  assert.deepEqual(await owed(), [b], 'claimed: told once');
  await repo.releaseAdminsTold([a]);
  assert.deepEqual(await owed(), [b, a], 'given back, it is owed again');
});

it('owed: at most fifty of each, the oldest', async (repo, h, k) => {
  const { assert } = h;
  const ids = [];
  for (let i = 0; i < 52; i += 1) ids.push(await k.waiting());
  await h.age(ids[51], 'sent_at', HOUR);
  const r = await repo.owed({ graceSec: 0 });
  assert.equal(r.waiting.length, 50);
  assert.deepEqual(r.waiting.map((t) => t.id), [ids[51], ...ids.slice(0, 49)]);
  for (const id of ids) {
    await repo.addAdminCard(id, { a: KRISHNA, m: 21, k: 'n' });
    await repo.reject(id, KRISHNA, 'Not a shop');
  }
  await h.age(ids[51], 'decided_at', HOUR);
  const after = await repo.owed({ graceSec: 0 });
  for (const list of ['decided', 'cardsLeft']) assert.deepEqual(after[list].map((t) => t.id), [ids[51], ...ids.slice(0, 49)], list);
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
      removedBy: t.removedBy, removedAt: t.removedAt,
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
  const gone = (await repo.snapshotRows()).at(-1);
  assert.deepEqual([gone.decidedBy, gone.removedBy, gone.removedAt !== null], [KRISHNA, MUSA, true], 'who approved it, and who removed it');
  const ids = async (o) => (await repo.snapshotRows(o)).map((r) => r.id);
  assert.deepEqual(await ids({ decidedDays: 31 }), [waiting, place, alone, noNow, noOld, goneNow, goneOld], 'a longer window');
  assert.deepEqual(await ids({ decidedDays: 29 }), [waiting, place, alone], 'a shorter one');
  assert.deepEqual((await repo.snapshotRows({ nearM: 11 })).map((r) => [r.id, r.nearM, r.nearId]),
    [[waiting, null, null], [place, null, null], [alone, null, null], [noNow, null, null], [goneNow, 8, place]], 'a smaller circle');
  assert.deepEqual((await repo.snapshotRows({ nearM: 12 })).map((r) => r.nearM), [12, 12, null, null, 8], 'exactly as far');
  for (const [customerId, at, m] of [['c5', 2000, 50], ['c6', 3000, 51]]) for (const there of [at, at + m]) await k.approved(BALA, { customer: { customerId }, ...north(there) });
  assert.deepEqual((await repo.snapshotRows()).slice(5).map((r) => r.nearM), [50, 50, null, null], 'fifty metres unless it is told otherwise');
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
  for (const [i, customerName] of ['', null, undefined].entries()) {
    await k.yes('a customer whose name is not known', repo.setCustomer(id, ABDUL, { customerId: 'c6', customerName }));
    await k.only(id, empty, { customerId: 'c6', rev: 6 + i });
  }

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
  for (const [i, nothing] of ['', '   ', null, undefined].entries()) {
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
  await k.yes('a null inside is taken off too, but not out of a list', repo.setUi(id, { a: { b: null, c: [null, 1, { d: null }] } }));
  assert.deepEqual((await repo.get(id)).ui, { a: { c: [null, 1, {}] } });
  await k.yes('a key is replaced whole', repo.setUi(id, { a: { e: 1 } }));
  assert.deepEqual((await repo.get(id)).ui, { a: { e: 1 } });
  const loop = {}; loop.self = loop;
  const wrong = [null, 'x', [1], new Date(), { lat: 1 }, { pos: { longitude: 1 } }, { list: [{ lng: 1 }] }, { long: 'x'.repeat(3990) }, { big: 1n }, loop];
  for (const [i, ui] of wrong.entries()) await k.bad(`ui number ${i}`, () => repo.setUi(id, ui));
  await k.yes('just short enough', repo.setUi(id, { a: 'x'.repeat(3992) }));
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

/** Ticks that are no list of names. */
const NO_LIST = [undefined, null, 'Chinos', [7], ['Chinos', null], Array.from({ length: 25 }, (_, i) => `n${i}`)];

it('ownSave: an admin\'s own tag is a place at once', async (repo, h, k) => {
  const { assert } = h;
  const id = await k.ready(KRISHNA);
  await repo.armPosition(id, KRISHNA);
  const before = await repo.get(id);
  await k.refused('no category', id, () => repo.ownSave(id, KRISHNA, []));
  await k.refused('a category that was not offered', id, () => repo.ownSave(id, KRISHNA, ['Chinos', 'Lace']));
  await k.refused('an empty category', id, () => repo.ownSave(id, KRISHNA, ['']));
  await k.refused('somebody else\'s tag', id, () => repo.ownSave(id, MUSA, ['Chinos']));
  for (const list of NO_LIST) await k.bad(`categories = ${JSON.stringify(list)}`, () => repo.ownSave(id, KRISHNA, list));
  await k.yes('saved', repo.ownSave(id, Number(KRISHNA), ['Senator', 'Chinos', 'Senator']));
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
  for (const shown of [{ was: '' }, {}]) {
    const bare = await k.saved();
    await repo.setShop(bare, ABDUL, { shopName: 'Green gate', shopKind: 'later' });
    await repo.send(bare, ABDUL, OPTIONS);
    await k.yes('the screen showed no customer', repo.name(bare, MUSA, { ...BELLO, ...shown }));
    await k.refused('and now it has one', bare, () => repo.name(bare, MUSA, { ...DANJUMA, ...shown }));
  }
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
  for (const list of NO_LIST) await k.bad(`categories = ${JSON.stringify(list)}`, () => repo.approve(id, KRISHNA, { rev, categories: list }));
  for (const r of [-1, 1.5, '2', 2147483648, null, undefined]) await k.bad(`rev = ${r}`, () => repo.approve(id, KRISHNA, { rev: r, categories: ['Chinos'] }));
  await k.yes('approved, a category that was given twice once', repo.approve(id, KRISHNA, { rev, categories: ['Senator', 'Cashmere', 'Senator'] }));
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

it('reject: the tag as it was read; one whose customer was named meanwhile is not rejected by an older card', async (repo, h, k) => {
  const { assert } = h;
  const id = await k.saved();
  await repo.setShop(id, ABDUL, { shopName: 'Green gate', shopKind: 'later' });
  await repo.send(id, ABDUL, OPTIONS);
  const { rev } = await repo.get(id);
  await k.yes('another admin names the customer', repo.name(id, MUSA, { ...BELLO, was: null }));
  await k.refused('the older card', id, () => repo.reject(id, KRISHNA, 'Not a shop', { rev }));
  await k.refused('a number that never was', id, () => repo.reject(id, KRISHNA, 'Not a shop', { rev: rev + 5 }));
  assert.ok(await repo.positionOf(id), 'its position is still there');
  await k.yes('the card as it is now', repo.reject(id, KRISHNA, 'Not a shop', { rev: rev + 1 }));
  assert.equal(await repo.positionOf(id), null);
});

it('remove: a place is taken down, with a reason; it is kept, but it is no place any more', async (repo, h, k) => {
  const { assert } = h;
  const id = await k.approved();
  const before = await repo.get(id);
  for (const reason of ['', '   ', 'x'.repeat(121), null, undefined]) await k.bad(`reason = ${JSON.stringify(reason)}`, () => repo.remove(id, MUSA, reason));
  await k.yes('removed', repo.remove(id, MUSA, ' Closed '));
  await k.only(id, before, { status: 'removed', removedBy: MUSA, removedAt: k.NOW, removeReason: 'Closed', adminsToldAt: null });
  assert.deepEqual((await k.trail(id)).slice(3), [['removed', MUSA, { reason: 'Closed' }]]);
  assert.deepEqual([await repo.placesOf('c1'), await repo.placeCounts()], [[], {}]);
  await k.refused('once', id, () => repo.remove(id, KRISHNA, 'Again'));
  await k.yes('an admin\'s own place, by another', repo.remove(await k.own(KRISHNA), MUSA, 'x'.repeat(120)));
  await k.yes('and by the admin who made it', repo.remove(await k.own(KRISHNA), KRISHNA, 'Moved'));
});

it('releaseRemind: a reminder that reached nobody is given back, to what it was before', async (repo, h, k) => {
  const { assert } = h;
  const id = await k.waiting();
  const before = await repo.get(id);
  await k.refused('no reminder to give back', id, () => repo.releaseRemind(id, ABDUL, null));
  await k.yes('reminded', repo.remind(id, ABDUL));
  await k.refused('another person', id, () => repo.releaseRemind(id, BALA, null));
  await k.yes('given back', repo.releaseRemind(id, ABDUL, null));
  assert.deepEqual(await repo.get(id), before, 'as if nobody had tapped');
  await k.yes('reminded again at once', repo.remind(id, ABDUL));
  await h.age(id, 'reminded_at', 21 * HOUR);
  const was = (await repo.get(id)).remindedAt;
  await k.yes('the next day', repo.remind(id, ABDUL));
  await k.yes('given back to the day before', repo.releaseRemind(id, ABDUL, was));
  assert.equal((await repo.get(id)).remindedAt, was);
  for (const x of ['yesterday', {}]) await k.bad(`was = ${JSON.stringify(x)}`, () => repo.releaseRemind(id, ABDUL, x));
  assert.deepEqual(await k.trail(id), [['saved', ABDUL, {}], ['sent', ABDUL, {}]], 'not a move');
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
  await k.bad('to itself', () => repo.reassignCustomer('c7', 'c7', 'x'));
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
  releaseRemind: { from: 'waiting', call: (repo, id) => repo.releaseRemind(id, ABDUL, null) },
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
  assert.equal(await repo.releaseRemind(none, ABDUL, null), false);
  assert.equal(await repo.addAdminCard(none, { a: KRISHNA, m: 1, k: 'n' }), false);
  assert.equal(await repo.forgetAdminCards(none, [{ a: KRISHNA, m: 1, k: 'n' }]), false);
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
  const cards = [{ a: KRISHNA, m: 21, k: 'n' }, { a: MUSA, m: 22, k: 'b' }, { a: KRISHNA, m: 23, k: 'm' }, { a: KRISHNA, m: 24, k: 'o' }];
  for (const c of cards) await k.yes('added', repo.addAdminCard(id, c));
  await k.only(id, before, { adminCards: cards });
  await repo.approve(id, KRISHNA, { rev: before.rev, categories: ['Chinos'] });
  await k.yes('added after the decision', repo.addAdminCard(id, { a: Number(MUSA), m: 25, k: 'o' }));
  assert.deepEqual((await repo.get(id)).adminCards, [...cards, { a: MUSA, m: 25, k: 'o' }]);
  for (const c of [{ a: KRISHNA, m: 21, k: 'x' }, { a: KRISHNA, m: 21 }, { a: KRISHNA, k: 'n' }, { a: KRISHNA, m: 0, k: 'n' }, { a: 'Musa', m: 21, k: 'n' }, null]) {
    await k.bad(JSON.stringify(c), () => repo.addAdminCard(id, c));
  }
});

it('forgetAdminCards: these messages leave the record, and only these', async (repo, h, k) => {
  const { assert } = h;
  const id = await k.waiting();
  const other = await k.waiting();
  const before = await repo.get(id);
  const [n, b, m, o] = [{ a: KRISHNA, m: 21, k: 'n' }, { a: MUSA, m: 22, k: 'b' }, { a: KRISHNA, m: 23, k: 'm' }, { a: KRISHNA, m: 24, k: 'o' }];
  for (const c of [n, b, m, o]) await repo.addAdminCard(id, c);
  await repo.addAdminCard(other, n);
  const left = async () => (await repo.get(id)).adminCards;

  await k.yes('nothing to forget', repo.forgetAdminCards(id, []));
  await k.yes('another admin\'s, another message, another kind', repo.forgetAdminCards(id, [{ ...n, a: MUSA }, { ...n, m: 22 }, { ...n, k: 'o' }, { ...b, k: 'n' }]));
  await k.only(id, before, { adminCards: [n, b, m, o] }, 'all three must be the same');
  await repo.addAdminCard(id, { a: MUSA, m: 25, k: 'o' }); // an admin taps while the earlier messages are being closed
  await k.yes('two of them, and one that is not there', repo.forgetAdminCards(id, [{ ...m, a: Number(KRISHNA) }, n, { a: MUSA, m: 99, k: 'o' }]));
  await k.only(id, before, { adminCards: [b, o, { a: MUSA, m: 25, k: 'o' }] }, 'the others stay, in their order');
  assert.deepEqual((await repo.get(other)).adminCards, [n], 'another tag\'s are not touched');

  await k.yes('decided', repo.reject(id, KRISHNA, 'Not a shop'));
  await k.yes('the rest, as the tag view gives them', repo.forgetAdminCards(id, await left()));
  assert.deepEqual(await left(), []);
  await k.yes('nothing is on record', repo.forgetAdminCards(id, [n]));
  await k.yes('and a message can be recorded again', repo.addAdminCard(id, n));
  assert.deepEqual(await left(), [n]);
  assert.equal(await repo.forgetAdminCards(999, [n]), false, 'no such tag');
  for (const list of [undefined, null, n, 'n', [null], [{ ...n, k: 'x' }], [{ a: KRISHNA, m: 21 }], [{ ...n, m: 0 }], [n, { ...n, m: '21' }], [{ ...n, a: 'Musa' }]]) {
    await k.bad(JSON.stringify(list), () => repo.forgetAdminCards(id, list));
  }
  assert.deepEqual(await left(), [n]);
});

it('claimAdminsTold, releaseAdminsTold: each tag is claimed once, until it is given back', async (repo, h, k) => {
  const { assert } = h;
  const a = await k.waiting();
  const b = await k.waiting();
  const c = await k.waiting();
  await repo.setUi(a, { card: 1 }); // the first is the one written last
  const before = await repo.get(a);
  assert.deepEqual(await repo.claimAdminsTold([b, a]), [a, b]);
  await k.only(a, before, { adminsToldAt: k.NOW });
  assert.equal((await repo.get(c)).adminsToldAt, null, 'only the tags that were asked for');
  assert.equal(await repo.releaseAdminsTold([c]), 0, 'nobody holds it: there is nothing to give back');
  assert.deepEqual(await repo.claimAdminsTold([a, b, c, 999]), [c], 'the ones somebody holds are left out');
  assert.deepEqual(await repo.claimAdminsTold([a]), []);
  assert.deepEqual(await repo.claimAdminsTold([]), []);
  assert.equal(await repo.releaseAdminsTold([a, 999]), 1);
  await k.only(a, before, { adminsToldAt: null });
  assert.equal(await repo.releaseAdminsTold([]), 0);
  assert.deepEqual(await repo.claimAdminsTold([a, b]), [a]);
  k.fresh((await repo.get(b)).adminsToldAt, 'adminsToldAt');
  for (const list of [a, String(a), null, undefined, {}]) {
    await k.bad(`claim ${JSON.stringify(list)}`, () => repo.claimAdminsTold(list));
    await k.bad(`release ${JSON.stringify(list)}`, () => repo.releaseAdminsTold(list));
  }
});

it('claimTaggerTold, releaseTaggerTold: once, until it is given back', async (repo, h, k) => {
  const id = await k.approved();
  const before = await repo.get(id);
  await k.refused('nobody holds it: there is nothing to give back', id, () => repo.releaseTaggerTold(id));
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
    openWait: (x) => repo.openWait(x), endWait: (x) => repo.endWait(x), armPosition: (x) => repo.armPosition(id, x), positionWait: (x) => repo.positionWait(x),
    takePosition: (x) => k.take(x), mine: (x) => repo.mine(x, { statuses: ['saved'] }), counts: (x) => repo.counts(x),
    setCustomer: (x) => repo.setCustomer(id, x, BELLO), setShop: (x) => repo.setShop(id, x, { shopName: 'a', shopKind: 'new' }),
    setPlaceName: (x) => repo.setPlaceName(id, x, 'a'), setOptions: (x) => repo.setOptions(id, x, OPTIONS),
    toggleHint: (x) => repo.toggleHint(id, x, 'Chinos'), del: (x) => repo.del(id, x), send: (x) => repo.send(id, x, OPTIONS),
    sendAll: (x) => repo.sendAll(x, OPTIONS), ownSave: (x) => repo.ownSave(id, x, ['Chinos']),
    name: (x) => repo.name(id, x, { ...DANJUMA, was: 'c1' }), approve: (x) => repo.approve(id, x, { rev: 2, categories: ['Chinos'] }),
    reject: (x) => repo.reject(id, x, 'a'), remove: (x) => repo.remove(id, x, 'a'), remind: (x) => repo.remind(id, x),
    releaseRemind: (x) => repo.releaseRemind(id, x, null),
    addAdminCard: (x) => repo.addAdminCard(id, { a: x, m: 1, k: 'n' }), forgetAdminCards: (x) => repo.forgetAdminCards(id, [{ a: x, m: 1, k: 'n' }]),
  };
  for (const [name, call] of Object.entries(people)) {
    for (const x of ['', 'abc', '0', '0777', '-5', '7 7', '12345678901234567890', 0, -5, 1.5, NaN, null, undefined, {}]) {
      await k.bad(`${name}: the person ${JSON.stringify(x)} (${typeof x})`, () => call(x));
    }
  }
  const tags = {
    get: (x) => repo.get(x), positionOf: (x) => repo.positionOf(x), near: (x) => repo.near(x, 50), setUi: (x) => repo.setUi(x, { a: 1 }),
    del: (x) => repo.del(x, ABDUL), approve: (x) => repo.approve(x, KRISHNA, { rev: 2, categories: ['Chinos'] }),
    claimAdminsTold: (x) => repo.claimAdminsTold([x]), claimTaggerTold: (x) => repo.claimTaggerTold(x), forgetAdminCards: (x) => repo.forgetAdminCards(x, []),
  };
  for (const [name, call] of Object.entries(tags)) {
    for (const x of ['', 'abc', 0, -1, 1.5, NaN, null, undefined]) await k.bad(`${name}: the tag ${JSON.stringify(x)}`, () => call(x));
  }
  assert.deepEqual(await k.all(id), before);
  assert.equal((await h.events()).length, 2);
});

it('a window, a grace, a radius: a number from nothing up; anything else is turned down', async (repo, h, k) => {
  const id = await k.waiting();
  const takes = {
    'positionWait, openMaxHours': (x) => repo.positionWait(ABDUL, { openMaxHours: x }),
    'positionWait, replaceWindowMin': (x) => repo.positionWait(ABDUL, { replaceWindowMin: x }),
    'takePosition, openMaxHours': (x) => k.take(ABDUL, { openMaxHours: x }),
    'takePosition, replaceWindowMin': (x) => k.take(ABDUL, { replaceWindowMin: x }),
    'near, withinM': (x) => repo.near(id, x), 'owed, graceSec': (x) => repo.owed({ graceSec: x }),
    'snapshotRows, decidedDays': (x) => repo.snapshotRows({ decidedDays: x }), 'snapshotRows, nearM': (x) => repo.snapshotRows({ nearM: x }),
    'remind, everyHours': (x) => repo.remind(id, ABDUL, { everyHours: x }),
  };
  for (const [what, call] of Object.entries(takes)) {
    await call(0);
    for (const x of [-1, NaN, Infinity, 1e12, '5']) await k.bad(`${what} = ${String(x)} (${typeof x})`, () => call(x));
  }
  for (const what of ['draftDays', 'openHours']) { // here nothing would be everything
    for (const x of [0, -1, NaN, Infinity, 1e12, '5']) await k.bad(`sweep, ${what} = ${String(x)} (${typeof x})`, () => repo.sweep({ [what]: x }));
  }
});

it('options that are given empty are the ones of a call without any', async (repo, h, k) => {
  const { assert } = h;
  const id = await k.waiting();
  await k.rejected(ABDUL, north(3));
  await k.saved(ABDUL, { at: new Date(Date.now() - 20 * DAY) });
  for (const [name, args] of Object.entries({ positionWait: [ABDUL], owed: [], snapshotRows: [], waiting: [], placesList: [] })) {
    const plain = await repo[name](...args);
    for (const o of [{}, null]) assert.deepEqual(await repo[name](...args, o), plain, name);
  }
  assert.deepEqual(await repo.positionWait(ABDUL, { messageId: null }), await repo.positionWait(ABDUL), 'no message');
  await k.yes('reminded', repo.remind(id, ABDUL, {}));
  await k.refused('within twenty hours', id, () => repo.remind(id, ABDUL, null));
  assert.equal((await repo.sweep({})).deleted.length, 1);
});

it('text and lists have an end: a long name of a customer is cut, the rest is turned down', async (repo, h, k) => {
  const { assert } = h;
  const id = await k.saved();
  const long = (n) => 'z'.repeat(n);
  await k.yes('200 characters', repo.setCustomer(id, ABDUL, { customerId: long(200), customerName: `${long(199)}🏪x` }));
  const tag = await repo.get(id);
  assert.deepEqual([tag.customerId, tag.customerName], [long(200), `${long(199)}🏪`], 'an emoji is one, and is not cut in half');
  await k.bad('a longer id', () => repo.setCustomer(id, ABDUL, { customerId: long(201), customerName: 'x' }));
  for (const customerName of [{}, [], true]) await k.bad(`customerName = ${JSON.stringify(customerName)}`, () => repo.setCustomer(id, ABDUL, { customerId: 'c1', customerName }));
  await k.yes('sixty emoji', repo.setPlaceName(id, ABDUL, '🧵'.repeat(60)));
  await k.yes('a shop that is called by a number', repo.setShop(id, ABDUL, { shopName: 37, shopKind: 'new' }));
  assert.deepEqual([(await repo.get(id)).placeName, (await repo.get(id)).shopName], ['🧵'.repeat(60), '37']);

  const ids = Array.from({ length: 1000 }, (_, i) => id + 1 + i);
  assert.deepEqual([await repo.claimAdminsTold(ids), await repo.releaseAdminsTold(ids)], [[], 0]);
  await k.bad('a thousand and one', () => repo.claimAdminsTold([id, ...ids]));
  await k.bad('a thousand and one', () => repo.releaseAdminsTold([id, ...ids]));
  assert.deepEqual(await repo.get(` ${id} `), await repo.get(id), 'a tag id may come as text: a button carries it so');
});

it('a call with arguments missing is turned down, or answered without them: it never breaks', async (repo, h) => {
  const { assert } = h;
  for (const [name, [, args]] of Object.entries(calls)) {
    for (let n = 0; n < args.length; n += 1) {
      const e = await repo[name](...args.slice(0, n)).then(() => null, (x) => x);
      assert.ok(!e || (e.name === 'ShopTagError' && e.kind === 'bad_input'), `${name} with ${n} of ${args.length}: ${e && e.stack}`);
    }
  }
  assert.deepEqual(await h.events(), []);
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
  assert.deepEqual(filled, { near: 12, mine: 5, waiting: 1, places: 2, owed: [1, 1, 3], rows: 5, sent: 1, swept: [draft] }, 'there was something to carry it');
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
  owed: ['read', [], 5],
  unsentByPerson: ['read', [], 1],
  snapshotRows: ['read', [], 1],
  everSent: ['read', [], 1],
  openWait: ['write', [ABDUL], 3],
  endWait: ['write', [ABDUL], 3],
  armPosition: ['write', [1, ABDUL], 4],
  takePosition: ['write', [POSITION], null],
  setCustomer: ['write', [1, ABDUL, BELLO], 1],
  setShop: ['write', [1, ABDUL, { shopName: 'Green gate', shopKind: 'new' }], 1],
  setPlaceName: ['write', [1, ABDUL, 'Main shop'], 1],
  setOptions: ['write', [1, ABDUL, OPTIONS], 1],
  toggleHint: ['write', [1, ABDUL, 'Chinos'], 1],
  setUi: ['write', [1, { card: 11 }], 1],
  remind: ['write', [1, ABDUL], 1],
  releaseRemind: ['write', [1, ABDUL, null], 1],
  addAdminCard: ['write', [1, { a: KRISHNA, m: 21, k: 'n' }], 1],
  forgetAdminCards: ['write', [1, [{ a: KRISHNA, m: 21, k: 'n' }]], 1],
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
