'use strict';

/**
 * TAG-1 — the shop tags on a REAL PostgreSQL (specs/TAG-1_SHOP_TAG.md section 11, point 18).
 *
 *   node scripts/shop-tags-sql-check.js postgres://user@127.0.0.1:5432/tags_test
 *
 * One line per check; the exit code is not zero when one fails.
 *
 *   1. the bot's own migrations through `migrate()`, twice: the second run applies nothing;
 *   2. the cases of `test/contracts/shopTagsContract.js`, the SAME ones `npm test` runs on the
 *      in-memory twin; then the table's rules by name, and a long random walk on both stores;
 *   3. what only a database can show: calls that overlap, the server's time limits, an answer
 *      that is lost on the way, errors that carry no position;
 *   4. the real backup dump of the two tables, restored by the real restore script's logic
 *      into a second, freshly migrated, empty database.
 *
 * IT EMPTIES `shop_tags` AND `shop_tag_events`, and makes and drops a second database
 * (`<name>_shop_tags_check`). So it runs only on a local database, and only on one that holds
 * nothing else of the bot (127.0.0.1 may be a tunnel to the live one); `--i-know` overrides
 * both. The address is read from the command line, never from DATABASE_URL: a shell may hold
 * the live one. The role must be a superuser: it moves times past the guard trigger and
 * creates a database.
 */

const assert = require('node:assert/strict');
const fs = require('node:fs');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const util = require('node:util');
const { Client } = require('pg');

/* ── where it may run ──────────────────────────────────────────────── */

/** The host `pg` itself would connect to: a `?host=` in an address wins over the one before the path. */
function hostOf(address) {
  if (!/^(postgres|postgresql|socket):/i.test(String(address || ''))) return '';
  try { return String(new Client({ connectionString: address }).host || ''); } catch (_) { return ''; }
}

/** Is this address on this machine: 127.0.0.1, localhost, or a socket's path? */
function isLocal(address) {
  const host = hostOf(address).toLowerCase();
  return host === '127.0.0.1' || host === 'localhost' || host.startsWith('/');
}

const argv = require.main === module ? process.argv.slice(2) : [];
const url = argv.find((a) => !a.startsWith('--')) || '';
const sure = argv.includes('--i-know');
if (require.main === module) {
  const refuse = (line) => { console.error(line); process.exit(2); };
  if (!url) refuse('Usage: node scripts/shop-tags-sql-check.js postgres://user@127.0.0.1:5432/<test database> [--i-know]');
  if (!sure && !isLocal(url)) {
    refuse('Refused: this check runs only on a local database (127.0.0.1, localhost or a socket), because it empties shop_tags and shop_tag_events. --i-know overrides that.');
  }
  process.env.DATABASE_URL = url; // before the bot's config reads it, below
  if (isLocal(url)) process.env.DATABASE_SSL = '0';
}

const config = require('../src/config');
const logger = require('../src/utils/logger');
const logSink = require('../src/services/logSink');
const pool = require('../src/db/postgresPool');
const { migrate, _internals: { MIGRATIONS } } = require('../src/db/migrations');
const backup = require('../src/services/offsiteBackup');
const { restoreTables } = require('./restore-backup-data');
const repo = require('../src/repositories/shopTagsRepository');
const contract = require('../test/contracts/shopTagsContract');

const twin = repo._internals;
const { ABDUL, BALA, KRISHNA, MUSA, PEOPLE, BELLO, DANJUMA, OPTIONS, LAT, LNG, DIGITS, STATUSES } = contract.world;
const DAY = 24 * 3600 * 1000;
const sleep = (ms) => new Promise((done) => { setTimeout(done, ms); });

/* ── the report ────────────────────────────────────────────────────── */

// What the bot's own code prints during the run is kept, and searched for a position at the end.
const write = process.stdout.write.bind(process.stdout);
const say = (line) => write(`${line}\n`);
const printed = [];
const count = { ok: 0, failed: 0 };

async function check(name, fn) {
  try {
    const more = await fn();
    count.ok += 1;
    say(`ok    ${name}${typeof more === 'string' ? ` · ${more}` : ''}`);
  } catch (e) {
    count.failed += 1;
    const at = String(e.stack || '').split('\n').filter((l) => /^\s+at .*shop-?tags/i.test(l)).slice(0, 4);
    say([`FAIL  ${name}`, ...String(e.message).split('\n'), ...at].join('\n      '));
  }
}

/* ── hands on the databases, beside the repository's ───────────────── */

const second = `${new Client({ connectionString: url || undefined }).database}_shop_tags_check`;
let admin; // looks, sets up, moves times
let other; // the session that holds a lock
const sessions = [];
async function session(connectionString) {
  const db = new Client({ connectionString });
  db.on('error', () => {});
  await db.connect();
  sessions.push(db);
  return db;
}

/** The same server and role as `url`, with another port (a go-between) or another database. */
function addressOf({ port, database }) {
  const c = new Client({ connectionString: url });
  const who = `${encodeURIComponent(c.user)}${c.password ? `:${encodeURIComponent(c.password)}` : ''}`;
  return `postgres://${who}@/${encodeURIComponent(database || c.database)}?host=${encodeURIComponent(port ? '127.0.0.1' : c.host)}&port=${port || c.port}`;
}

/** The repository on another address while `fn` runs, then back again. */
async function elsewhere(address, fn) {
  await pool.close();
  config.postgres.url = address;
  try { return await fn(); } finally { await pool.close(); config.postgres.url = url; }
}

/** Run `fn` while another session holds what `sql` locks. */
async function whileLocked(sql, params, fn) {
  await other.query('BEGIN');
  await other.query(sql, params);
  try { return await fn(); } finally { await other.query('ROLLBACK'); }
}
const THE_ROW = 'SELECT 1 FROM shop_tags WHERE id = $1 FOR UPDATE';

/** What the cases of the contract ask of their runner (`h`), on one database. */
const handsOn = (db) => ({
  assert,
  sleep,
  reset: () => db.query('TRUNCATE shop_tags, shop_tag_events RESTART IDENTITY'),
  events: async () => (await db.query('SELECT id, tag_id, at, event, actor, detail FROM shop_tag_events ORDER BY id')).rows,
  /** Moving a time is no change the bot may make: for this one statement the guard looks away. */
  async age(id, field, ms) {
    const col = twin.timeField(field);
    await db.query("BEGIN; SET LOCAL session_replication_role = 'replica'");
    const r = await db.query(`UPDATE shop_tags SET ${col} = ${col} - $2::double precision * interval '1 millisecond'
                               WHERE id = $1 AND ${col} IS NOT NULL`, [id, ms]).finally(() => db.query('COMMIT'));
    assert.equal(r.rowCount, 1, `${field} of tag ${id} is moved back`);
  },
});
let h;
let k;

/** Every row of both tables, as the database itself writes it. */
const asText = async (db) => (await db.query(`SELECT 'tag ' || to_jsonb(s)::text AS r, 1 AS t, id FROM shop_tags s
  UNION ALL SELECT 'event ' || to_jsonb(e)::text, 2, id FROM shop_tag_events e ORDER BY t, id`)).rows.map((x) => x.r);
/** What a call was refused with, in one line; 'ok' when it answered. */
async function why(call) {
  try { await call(); return 'ok'; } catch (e) {
    return e instanceof repo.ShopTagError ? [e.kind, e.code, e.constraint, e.down ? 'down' : ''].filter(Boolean).join(' ') : `${e.name}: ${e.message}`;
  }
}
/** What PostgreSQL refused a statement with: the code and the rule's name; '' when it took it. */
async function codeOf(fn) {
  try { await fn(); return ''; } catch (e) { if (!e.severity) throw e; return [e.code, e.constraint].filter(Boolean).join(' '); }
}
/** Every function of the API once: [name, is it a read, the call]. */
const everyCall = () => Object.entries(contract.calls).map(([name, [kind, args]]) => [name, kind === 'read', () => repo[name](...args)]);

/* ── the run ───────────────────────────────────────────────────────── */

async function main() {
  admin = await session(url);
  other = await session(url);
  const strangers = await othersIn(admin);
  if (strangers.length && !sure) {
    console.error(`Refused: this database holds other data (${strangers.join(', ')}), so it does not look like a test database. --i-know overrides that.`);
    for (const db of sessions) await db.end();
    return 2;
  }
  h = handsOn(admin);
  k = contract.kit(repo, h);
  const from = Date.now();
  const server = (await admin.query("SELECT current_setting('server_version') AS v")).rows[0].v;
  process.stdout.write = (chunk, ...rest) => { printed.push(String(chunk)); const cb = rest.find((x) => typeof x === 'function'); if (cb) cb(); return true; };
  try {
    await check('the bot\'s migrations run through migrate(), and a second run applies nothing', async () => {
      const { applied } = await migrate();
      assert.deepEqual(await migrate(), { applied: [], skipped: MIGRATIONS.length });
      return applied.length ? `applied ${applied.join(', ')}` : 'this database had them already';
    });
    await theContract();
    await theRules();
    await check('a random walk: the twin and the database give the same answers', () => walk(3000, 20270104));
    await atTheSameMoment();
    await timeLimits();
    await lostAnswers();
    await noPositionInAnError();
    await aSecondDatabase();
    await check('nothing the bot\'s own code printed in this whole run carries a position', () => {
      const text = printed.join('');
      assert.ok(text.includes('migrations: applied'), 'its output was kept');
      for (const d of DIGITS) assert.ok(!text.includes(d), 'the digits of a position are in it');
    });
    await check('no session is left inside a transaction', async () => {
      const r = await admin.query("SELECT count(*)::int AS n FROM pg_stat_activity WHERE datname IN (current_database(), $1) AND state LIKE 'idle in transaction%'", [second]);
      assert.equal(r.rows[0].n, 0);
    });
  } finally {
    process.stdout.write = write;
    await pool.close().catch(() => {});
    await h.reset().catch(() => {});
    await admin.query(`DROP DATABASE IF EXISTS "${second}" WITH (FORCE)`).catch((e) => say(`      ${second} is still there: ${e.message}`));
    for (const db of sessions) await db.end().catch(() => {});
  }
  say(`\n${count.ok + count.failed} checks, ${count.failed} failed (${contract.cases.length} contract cases) on PostgreSQL ${server}, ${((Date.now() - from) / 1000).toFixed(1)} s`);
  return count.failed ? 1 : 0;
}

/** The tables that hold rows which are not this check's own: a test database has none. */
async function othersIn(db) {
  const tables = (await db.query(`SELECT c.relname AS name FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
                                   WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p') ORDER BY 1`)).rows.map((r) => r.name);
  const found = [];
  for (const name of tables.filter((t) => !['schema_migrations', 'shop_tag_events'].includes(t))) {
    const where = name === 'shop_tags' ? `WHERE tagged_by <> ALL ('{${PEOPLE.join(',')}}'::bigint[])` : '';
    if ((await db.query(`SELECT EXISTS (SELECT 1 FROM "${name}" ${where}) AS yes`)).rows[0].yes) found.push(name);
  }
  return found;
}

/* ── the contract's cases, and the table's rules ───────────────────── */

async function theContract() {
  // Which statements of the repository bring a coordinate out of the database?
  const carriers = new Set();
  await pool.close();
  pool.getPool().on('connect', (client) => {
    const { query } = client;
    client.query = (...args) => {
      const answer = query.apply(client, args);
      if (answer && typeof answer.then === 'function') {
        answer.then((r) => { if ((r.fields || []).some((f) => ['lat', 'lng'].includes(f.name))) carriers.add(args[0]); }, () => {});
      }
      return answer;
    };
  });
  for (const c of contract.cases) await check(`contract · ${c.name}`, () => c.run(repo, h));
  await check('contract · the cases called every function of the API', () => { assert.deepEqual(contract.untouched(repo), []); });
  await check('contract · of all those statements only positionOf\'s brings a coordinate out of the database', () => {
    assert.deepEqual([...carriers], ['SELECT lat, lng, accuracy_m FROM shop_tags WHERE id = $1::bigint']);
  });
  await pool.close();
}

/** The values of a raw row, ready to be bound. */
const bound = (row) => Object.entries(row).map(([col, v]) => (['hint', 'category_options', 'categories', 'ui', 'admin_cards'].includes(col) && v !== null ? JSON.stringify(v) : v));
const marks = (row) => Object.keys(row).map((_, i) => `$${i + 1}`).join(', ');
const insert = (row) => admin.query(`INSERT INTO shop_tags (${Object.keys(row).join(', ')}) VALUES (${marks(row)})`, bound(row));

/** Each of `list` on its own, straight into the tables, then undone: what PostgreSQL says must be `want`. */
async function eachAlone(list) {
  await h.reset();
  await admin.query('BEGIN');
  try {
    for (const { name, run, want } of list) {
      await admin.query('SAVEPOINT one');
      assert.equal(await codeOf(run), want, name);
      await admin.query('ROLLBACK TO SAVEPOINT one');
    }
  } finally { await admin.query('ROLLBACK'); }
  const refused = list.filter((x) => x.want).length;
  return `${refused} refused, ${list.length - refused} taken`;
}

async function theRules() {
  await check('the table refuses the same rows as the twin, by the same names', () => eachAlone(contract.rawRows.map((x) => ({
    name: x.name, want: [x.code, x.constraint].filter(Boolean).join(' '), run: () => insert(x.row),
  }))));
  await check('the guard trigger refuses the same changes as the twin, by the same names', () => eachAlone(contract.rawMoves.map(({ name, old, next, constraint }) => ({
    name,
    want: constraint && `23514 ${constraint}`,
    async run() {
      await insert(old);
      if (next) await admin.query(`UPDATE shop_tags SET (${Object.keys(next).join(', ')}) = (${marks(next)})`, bound(next));
      else await admin.query('DELETE FROM shop_tags');
    },
  }))));
  await check('a trail row is a known event, carries no position, and is never changed or deleted', () => {
    const add = (event, detail) => admin.query('INSERT INTO shop_tag_events (tag_id, event, detail) VALUES (1, $1, $2)', [event, JSON.stringify(detail)]);
    return eachAlone([
      ...twin.EVENTS.map((e) => ({ name: e, run: () => add(e, { reason: 'x' }), want: '' })),
      { name: 'an unknown event', run: () => add('moved', {}), want: '23514 shop_tag_events_event_check' },
      ...['tag_id', 'at', 'event', 'actor', 'detail'].map((col) => ({
        name: `no ${col}`, want: '23502', run: () => admin.query(`INSERT INTO shop_tag_events (tag_id, event, ${['tag_id', 'event'].includes(col) ? 'actor' : col}) VALUES ($1, $2, $3)`,
          [col === 'tag_id' ? null : 1, col === 'event' ? null : 'named', ['tag_id', 'event'].includes(col) ? '' : null]),
      })),
      ...twin.POSITION_KEYS.map((key) => ({ name: key, run: () => add('named', { a: 1, [key]: 1 }), want: '23514 shop_tag_events_detail_check' })),
      ...["UPDATE shop_tag_events SET actor = '1'", 'DELETE FROM shop_tag_events'].map((sql) => ({
        name: sql, run: async () => { await add('named', {}); await admin.query(sql); }, want: '23514 shop_tag_events_append_only',
      })),
    ]);
  });
  await check('the migration can run again over filled tables', async () => {
    await h.reset();
    for (const s of STATUSES) await k.inStatus(s);
    const before = await asText(admin);
    const { sql } = MIGRATIONS.find((m) => m.id === '009_shop_tags');
    await admin.query(sql);
    await admin.query(sql);
    assert.deepEqual(await asText(admin), before);
    assert.equal(await codeOf(() => admin.query("DELETE FROM shop_tags WHERE status = 'waiting'")), '23514 shop_tags_delete_guard', 'its rules stand');
  });
}

/* ── the twin and the database, step by step ───────────────────────── */

/** One call on the in-memory twin while the database is on: the store is chosen when a call is made. */
function onTwin(name, ...args) {
  const { isEnabled } = pool;
  pool.isEnabled = () => false;
  try { return repo[name](...args); } finally { pool.isEnabled = isEnabled; }
}

/** An answer with its times masked: two stores never write the same millisecond. */
const masked = (v) => JSON.parse(JSON.stringify(v === undefined ? null : v).replace(/"\d{4}-\d\d-\d\dT[\d:.]+Z"/g, '"a time"'));

/**
 * The same random calls on both stores (the same ones every time: `seed`). Compared: every
 * answer, and at the end every row and the whole trail. Every other test of the feature runs
 * on the twin; here is the proof that it answers as the database does.
 */
async function walk(steps, seed) {
  let s = seed;
  const random = () => { // mulberry32
    s = (s + 0x6D2B79F5) | 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const pick = (list) => list[Math.floor(random() * list.length)];
  const some = (list) => list.filter(() => random() < 0.6);
  let top = 1;
  let message = 5000;
  const who = () => pick([ABDUL, ABDUL, BALA, KRISHNA]);
  const boss = () => pick([KRISHNA, MUSA, MUSA, ABDUL]);
  const customer = () => pick([BELLO, DANJUMA, { customerId: 'c3', customerName: 'alhaji Sani' }]);
  const names = () => pick([OPTIONS, OPTIONS, ['Lace', 'Chinos']]);
  const id = () => 1 + Math.floor(random() * (top + 1));
  /** Mostly a tag the call can move, else any number. */
  const tag = (status) => {
    const fit = twin.rows().filter((r) => r.status === status);
    return fit.length && random() < 0.8 ? pick(fit) : { id: id(), tagged_by: who(), rev: 1, customer_id: null, category_options: OPTIONS };
  };
  /** Such a tag and, mostly, its own tagger. */
  const own = (status) => { const t = tag(status); return [t.id, random() < 0.9 ? t.tagged_by : who()]; };
  const ops = [ // [how often, the call, its arguments]
    [8, 'openWait', () => [who()]],
    [2, 'endWait', () => {
      const by = who();
      const tile = twin.rows().find((r) => r.tagged_by === by && r.status === 'open' && r.ui.s1);
      return random() < 0.4 ? [by] : [by, { screen: tile && random() < 0.8 ? Number(pick(tile.ui.s1)) : message }];
    }],
    [10, 'takePosition', () => [{
      by: who(), ...contract.north(Math.round(random() * 120)), accuracy: pick([null, 5, 12.3456789]), messageId: random() < 0.1 ? message : (message += 1),
      at: new Date(Date.now() - pick([0.1, 3.1, 400.1]) * 3600000),
    }]],
    [2, 'armPosition', () => own('saved')],
    [8, 'setCustomer', () => [...own('saved'), customer()]],
    [3, 'setShop', () => [...own('saved'), { shopName: pick(['Green gate', 'Blue door']), shopKind: pick(['new', 'later']) }]],
    [2, 'setPlaceName', () => [...own('saved'), pick(['Main shop', ''])]],
    [6, 'setOptions', () => [...own('saved'), names()]],
    [4, 'toggleHint', () => [...own('saved'), pick([...OPTIONS, 'Lace'])]],
    [2, 'setUi', () => [id(), pick([{ card: message }, { card: null, line: 1 }])]],
    [4, 'setUi', () => { const tile = pick(twin.rows().filter((r) => r.status === 'open')); return [tile ? tile.id : id(), { s1: [message, String(message - 1)] }]; }],
    [6, 'send', () => [...own('saved'), names()]],
    [0.5, 'sendAll', () => [who(), names()]],
    [3, 'ownSave', () => [...own('saved'), some(OPTIONS)]],
    [3, 'name', () => { const t = tag('waiting'); return [t.id, boss(), { ...customer(), was: random() < 0.8 ? t.customer_id : 'c1' }]; }],
    [8, 'approve', () => { const t = tag('waiting'); return [t.id, boss(), { rev: Math.max(0, t.rev - (random() < 0.1 ? 1 : 0)), categories: some(random() < 0.9 ? t.category_options : OPTIONS) }]; }],
    [2, 'reject', () => [tag('waiting').id, boss(), 'Not a shop']],
    [1, 'remove', () => [tag('approved').id, boss(), 'Closed']],
    [2, 'remind', () => own('waiting')],
    [1, 'del', () => own('saved')],
    [0.3, 'reassignCustomer', () => [pick(['c1', 'c2']), 'c3', 'Alhaji Sani']],
    [0.3, 'sweep', () => []],
    [3, 'addAdminCard', () => [id(), { a: boss(), m: message, k: pick(['n', 'b', 'o', 'm']) }]],
    [1, 'forgetAdminCards', () => { const t = pick(twin.rows().filter((r) => r.admin_cards.length)); return t ? [t.id, [...some(t.admin_cards), { a: MUSA, m: 1, k: 'n' }]] : [id(), []]; }],
    [1, 'claimAdminsTold', () => [[id(), id()]]],
    [1, 'releaseAdminsTold', () => [[id(), id()]]],
    [1, 'claimTaggerTold', () => [id()]],
    [1, 'releaseTaggerTold', () => [id()]],
    [1, 'positionWait', () => [who(), { messageId: message }]],
    [1, 'get', () => [id()]],
    [1, 'positionOf', () => [id()]],
    [2, 'near', () => [id(), pick([10, 60, 200])]],
    [1, 'mine', () => [who(), { statuses: pick([['saved'], ['waiting', 'approved'], ['rejected', 'removed', 'saved']]), limit: 3, offset: pick([0, 2]) }]],
    [1, 'placesList', () => [{ customerId: pick([undefined, 'c1']), category: pick([undefined, 'Chinos']), by: pick([undefined, ABDUL]), limit: 5 }]],
    [0.5, 'waiting', () => [{ limit: 4, offset: pick([0, 3]) }]],
    [1, 'owed', () => [{ graceSec: pick([0, 120]) }]],
    [0.5, 'snapshotRows', () => [{ nearM: pick([5, 50]) }]],
    [0.5, 'placesOf', () => [pick(['c1', 'c2', 'c3'])]],
    [0.5, 'counts', () => [who()]],
    ...['waitingCount', 'savedCounts', 'placeCounts', 'placeSummary', 'unsentByPerson', 'everSent'].map((name) => [0.5, name, () => []]),
  ];
  const all = ops.reduce((n, [often]) => n + often, 0);
  const next = () => { let at = random() * all; return ops.find(([often]) => { at -= often; return at < 0; }) || ops[0]; };
  const answer = async (call) => { try { return masked(await call()); } catch (e) { return e.message; } };

  await h.reset();
  twin.useMemory(true);
  let changed = 0;
  try {
    for (let step = 1; step <= steps; step += 1) {
      if (random() < 0.04) { // hours or days go by for one time of one tag: never to the edge of a window
        const jump = [id(), pick(twin.TIME_FIELDS), pick([7.05, 16.2, 97.3, 340.1]) * 3600000];
        if (twin.age(...jump)) await h.age(...jump);
      }
      const [, name, make] = next();
      const args = await make();
      const fromDb = await answer(() => repo[name](...args));
      assert.deepEqual(await answer(() => onTwin(name, ...args)), fromDb, `step ${step}: ${name}(${JSON.stringify(args)}): the twin (actual) against the database (expected)`);
      if (name === 'openWait') top = Math.max(top, fromDb.id);
      if (fromDb === true) changed += 1;
    }
    const big = ['id', 'tg_message_id', 'tagged_by', 'named_by', 'decided_by', 'removed_by'];
    const plain = (r) => masked({ ...r, ...Object.fromEntries(big.map((col) => [col, r[col] === null ? null : String(r[col])])) });
    const { rows } = await admin.query('SELECT * FROM shop_tags ORDER BY id');
    assert.deepEqual(twin.rows().map(plain), rows.map(plain), 'every row, its position and its message too');
    const trail = (list) => list.map((e) => [Number(e.id), Number(e.tag_id), e.event, e.actor, e.detail]);
    assert.deepEqual(trail(twin.events()), trail(await h.events()), 'the whole trail');
    assert.deepEqual([...new Set(twin.events().map((e) => e.event))].sort(), [...twin.EVENTS].sort(), 'every kind of move was made on the way');
    return `${steps} calls, ${changed} changed a tag, ${rows.length} tags and ${twin.events().length} trail rows at the end`;
  } finally { twin.useMemory(false); }
}

/* ── two sessions at the same moment ───────────────────────────────── */

/**
 * Run the calls so that they overlap completely: each begins while those before it have
 * written and NOT committed, and a COMMIT is let through only once every other call has
 * ended, stands at its own COMMIT, or waits in the database for a lock. So what comes out does
 * not hang on how fast this machine is. Returns their answers, in the order they were given.
 */
async function overlap(...calls) {
  const pg = pool.getPool();
  const { connect } = pg;
  const commits = [];
  let begun = 0;
  let ended = 0;
  pg.connect = async () => {
    const client = await connect.call(pg);
    const { query, release } = client;
    client.query = async (text, params) => {
      if (text === 'COMMIT') await new Promise((go) => { commits.push(go); });
      return query.call(client, text, params);
    };
    client.release = (destroy) => { client.query = query; release(destroy); };
    return client;
  };
  const locked = async () => (await admin.query("SELECT count(*)::int AS n FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'")).rows[0].n;
  const atRest = async () => {
    for (let i = 0; i < 600; i += 1) {
      if (ended + commits.length + await locked() === begun) return;
      await sleep(3);
    }
    throw new Error('the calls never came to rest');
  };
  try {
    const answers = [];
    for (const call of calls) {
      begun += 1;
      answers.push(call().then((v) => v, (e) => e.message).finally(() => { ended += 1; }));
      await atRest();
    }
    while (ended < calls.length) {
      const go = commits.shift();
      if (!go) throw new Error('nothing moves any more');
      go();
      await atRest();
    }
    return await Promise.all(answers);
  } finally {
    pg.connect = connect;
    for (const go of commits) go();
  }
}

async function atTheSameMoment() {
  const approve = (by) => ({ what: 'approve', to: 'approved', call: (t) => repo.approve(t.id, by, { rev: t.rev, categories: ['Chinos'] }) });
  const remove = (by) => ({ what: 'remove', to: 'removed', call: (t) => repo.remove(t.id, by, 'Closed') });
  const name = (by, customer) => ({ what: 'name', to: 'waiting', call: (t) => repo.name(t.id, by, { ...customer, was: t.customerId }) });
  const reject = { what: 'reject', to: 'rejected', call: (t) => repo.reject(t.id, MUSA, 'Not a shop') };
  const send = { what: 'send', to: 'waiting', call: (t) => repo.send(t.id, ABDUL, OPTIONS) };
  const sendAll = { what: 'send all', to: 'waiting', call: async (t) => (await repo.sendAll(ABDUL, OPTIONS)).some((x) => x.id === t.id) };
  const ownSave = { what: 'own save', to: 'approved', call: (t) => repo.ownSave(t.id, ABDUL, ['Chinos']) };
  const del = { what: 'delete', to: 'gone', call: (t) => repo.del(t.id, ABDUL) };
  const sweep = { what: 'sweep', to: 'gone', call: async (t) => (await repo.sweep()).deleted.some((x) => x.id === t.id) };

  /** Two calls on one tag, in either order: the first moves it, the other is told no, and the trail has ONE row more. */
  const oneWins = (title, status, a, b, prepare = async () => {}) => check(`at the same moment · ${title}`, async () => {
    for (const [first, then] of [[a, b], [b, a]]) {
      await h.reset();
      const id = await k.inStatus(status);
      await prepare(id);
      const t = await repo.get(id);
      const trail = (await k.trail(id)).length;
      const what = `${first.what}, then ${then.what}`;
      assert.deepEqual(await overlap(() => first.call(t), () => then.call(t)), [true, false], what);
      const now = await repo.get(id);
      assert.equal(now ? now.status : 'gone', first.to, what);
      assert.equal((await k.trail(id)).length, trail + 1, `${what}: one move, one trail row`);
    }
  });
  await oneWins('two admins approve: one of them did', 'waiting', approve(KRISHNA), approve(MUSA));
  await oneWins('approve against reject: the first decision stands', 'waiting', approve(KRISHNA), reject);
  await oneWins('approve against a new name: the card with the old number is refused', 'waiting', name(MUSA, DANJUMA), approve(KRISHNA));
  await oneWins('two name the customer: one of them did', 'waiting', name(MUSA, DANJUMA), name(ABDUL, { customerId: 'c3', customerName: 'Alhaji Sani' }));
  await oneWins('send against send all: it is sent once', 'saved', send, sendAll);
  await oneWins('send against delete', 'saved', send, del);
  await oneWins('an admin\'s own save against delete', 'saved', ownSave, del);
  await oneWins('send against the sweep: a sent tag is never swept', 'saved', send, sweep, (id) => h.age(id, 'tagged_at', 15 * DAY));
  await oneWins('two admins remove a place: one of them did', 'approved', remove(KRISHNA), remove(MUSA));

  await check('at the same moment · one position message delivered twice: one tag', async () => {
    await h.reset();
    const { id } = await repo.openWait(ABDUL);
    const messageId = k.msg();
    assert.deepEqual(await overlap(() => k.take(ABDUL, { messageId }), () => k.take(ABDUL, { messageId })),
      [{ outcome: 'saved', id, ui: {} }, { outcome: 'duplicate', id, status: 'saved' }]);
    assert.deepEqual(await k.trail(id), [['saved', ABDUL, {}]]);
  });
  await check('at the same moment · delivered twice while two things wait: the unique index refuses the second tag', async () => {
    await h.reset();
    const armed = await k.saved();
    const { id: open } = await repo.openWait(ABDUL);
    await admin.query('UPDATE shop_tags SET await_position_at = now() WHERE id = $1', [armed]); // no call of the bot leaves it so
    const messageId = k.msg();
    assert.deepEqual(await overlap(() => k.take(ABDUL, { messageId }), () => k.take(ABDUL, { messageId })),
      [{ outcome: 'replaced', id: armed }, { outcome: 'duplicate', id: armed, status: 'saved' }]);
    assert.equal((await repo.get(open)).status, 'open', 'the tile still waits for a position of its own');
  });
  await check('at the same moment · two positions for one tag that waits: one takes it, the other is not used', async () => {
    await h.reset();
    const id = await k.saved();
    await repo.armPosition(id, ABDUL);
    assert.deepEqual(await overlap(() => k.take(ABDUL, contract.north(10)), () => k.take(ABDUL, contract.north(20))),
      [{ outcome: 'replaced', id }, { outcome: 'none', openedToday: true }]);
    assert.deepEqual(await repo.positionOf(id), { ...contract.north(10), accuracy: 17.5 });
  });
  await check('at the same moment · a position, and the tag that waits for it is sent: a sent tag never moves', async () => {
    const [there, newer] = [contract.north(10), { ...contract.north(10), accuracy: 17.5 }];
    for (const [sendFirst, answers] of [[true, [true, { outcome: 'none', openedToday: true }]], [false, [{ outcome: 'replaced', id: 1 }, true]]]) {
      await h.reset();
      const id = await k.ready();
      await repo.armPosition(id, ABDUL);
      const before = await repo.positionOf(id);
      const calls = [() => repo.send(id, ABDUL, OPTIONS), () => k.take(ABDUL, there)];
      assert.deepEqual(await overlap(...(sendFirst ? calls : calls.reverse())), answers);
      assert.deepEqual([(await repo.get(id)).status, await repo.positionOf(id)], ['waiting', sendFirst ? before : newer]);
    }
  });
  await check('at the same moment · a position, and the tile is opened again or left: it is a tag, or it is not used', async () => {
    const waits = async () => { const w = await repo.positionWait(ABDUL); return [w.open, w.armedId]; };
    const take = () => k.take(ABDUL);
    const [again, leave] = [() => repo.openWait(ABDUL), () => repo.endWait(ABDUL)];
    for (const [calls, answers, waiting] of [
      [[again, take], [{ id: 1, s1: [31] }, { outcome: 'saved', id: 1, ui: {} }], [false, null]],
      [[take, again], [{ outcome: 'saved', id: 1, ui: { s1: [31] } }, { id: 2, s1: [] }], [true, null]],
      [[leave, take], [true, { outcome: 'none', openedToday: true }], [false, null]],
      [[take, leave], [{ outcome: 'saved', id: 1, ui: { s1: [31] } }, true], [false, null]],
    ]) {
      await h.reset();
      const { id } = await repo.openWait(ABDUL);
      await repo.setUi(id, { s1: [31] });
      assert.deepEqual(await overlap(...calls), answers);
      assert.deepEqual(await waits(), waiting);
    }
  });
  await check('two saved tags that wait (no call of the bot leaves it so): the one told last takes the position', async () => {
    await h.reset();
    const [a, b, c] = [await k.saved(), await k.saved(), await k.saved()];
    await admin.query("UPDATE shop_tags SET await_position_at = now() - CASE WHEN id = $1 THEN interval '1 minute' ELSE interval '5 minutes' END", [a]);
    for (const id of [a, c, b]) {
      assert.equal((await repo.positionWait(ABDUL)).armedId, id);
      assert.deepEqual(await k.take(ABDUL), { outcome: 'replaced', id });
    }
  });
  await check('at the same moment · the tile opened twice: one row waits', async () => {
    await h.reset();
    const [a, b] = await overlap(() => repo.openWait(ABDUL), () => repo.openWait(ABDUL));
    assert.deepEqual(a, b);
    assert.equal((await admin.query('SELECT count(*)::int AS n FROM shop_tags')).rows[0].n, 1);
  });
  await check('at the same moment · the tile opened or left, a tag told to wait again: only what was asked for last waits', async () => {
    const waits = async () => (await admin.query("SELECT id::int AS id FROM shop_tags WHERE (status = 'open' AND NOT (ui ? 'left')) OR await_position_at IS NOT NULL")).rows.map((r) => r.id);
    await h.reset();
    const [one, two] = [await k.saved(), await k.saved()];
    const arm = (id) => () => repo.armPosition(id, ABDUL);
    const open = () => repo.openWait(ABDUL);
    const leave = () => repo.endWait(ABDUL);
    assert.deepEqual([await overlap(arm(one), arm(two)), await waits()], [[true, true], [two]]);
    const [, { id }] = await overlap(arm(one), open);
    assert.deepEqual(await waits(), [id]);
    await overlap(open, arm(one));
    assert.deepEqual(await waits(), [one]);
    await overlap(arm(two), leave);
    assert.deepEqual(await waits(), []);
    await overlap(leave, arm(one));
    assert.deepEqual(await waits(), [one]);
    await overlap(open, leave);
    assert.deepEqual(await waits(), []);
    const [, opened] = await overlap(leave, open);
    assert.deepEqual(await waits(), [opened.id]);
  });
  await check('at the same moment · two cards recorded on one tag: both are kept', async () => {
    await h.reset();
    const id = await k.waiting();
    const cards = [{ a: KRISHNA, m: 21, k: 'n' }, { a: MUSA, m: 22, k: 'n' }];
    assert.deepEqual(await overlap(...cards.map((c) => () => repo.addAdminCard(id, c))), [true, true]);
    assert.deepEqual((await repo.get(id)).adminCards, cards);
  });
  await check('at the same moment · a card is closed and another recorded: only the closed one leaves the record', async () => {
    const [old, later] = [{ a: KRISHNA, m: 21, k: 'n' }, { a: MUSA, m: 22, k: 'o' }];
    for (const closeFirst of [true, false]) {
      await h.reset();
      const id = await k.waiting();
      await repo.addAdminCard(id, old);
      const calls = [() => repo.forgetAdminCards(id, [old]), () => repo.addAdminCard(id, later)];
      assert.deepEqual(await overlap(...(closeFirst ? calls : calls.reverse())), [true, true]);
      assert.deepEqual((await repo.get(id)).adminCards, [later]);
    }
  });
  await check('at the same moment · two kinds of goods ticked: both ticks count', async () => {
    await h.reset();
    const id = await k.ready();
    assert.deepEqual(await overlap(() => repo.toggleHint(id, ABDUL, 'Senator'), () => repo.toggleHint(id, ABDUL, 'Chinos')), [true, true]);
    assert.deepEqual((await repo.get(id)).hint, ['Senator', 'Chinos']);
  });
  await check('at the same moment · a notice claimed twice, a reminder asked twice: one of them sends it', async () => {
    await h.reset();
    const id = await k.waiting();
    assert.deepEqual(await overlap(() => repo.claimTaggerTold(id), () => repo.claimTaggerTold(id)), [true, false]);
    assert.deepEqual(await overlap(() => repo.claimAdminsTold([id]), () => repo.claimAdminsTold([id])), [[id], []]);
    assert.deepEqual(await overlap(() => repo.remind(id, ABDUL), () => repo.remind(id, ABDUL)), [true, false]);
  });
  await check('at the same moment · a customer is merged and a tag approved: the place follows the merge', async () => {
    const merge = () => repo.reassignCustomer('c1', 'c7', 'Bello & Sons');
    for (const mergeFirst of [true, false]) {
      await h.reset();
      const t = await repo.get(await k.waiting());
      const ok = () => approve(KRISHNA).call(t);
      assert.deepEqual(await overlap(...(mergeFirst ? [merge, ok] : [ok, merge])), mergeFirst ? [1, true] : [true, 1]);
      assert.deepEqual(await repo.placeCounts(), { c7: 1 });
    }
  });
}

/* ── the server's time limits, and the cap on a whole call ─────────── */

async function timeLimits() {
  const ready = async () => { await h.reset(); return { id: await k.waiting(), before: await asText(admin) }; };
  const unchanged = async (before) => assert.deepEqual(await asText(admin), before, 'nothing changed');
  const within = async (limits, fn) => { twin.limits(limits); try { return await fn(); } finally { twin.limits(null); } };

  await check('another session holds the row: the approval ends after the server\'s two seconds, not_saved, nothing changed', async () => {
    const { id, before } = await ready();
    const approve = () => repo.approve(id, KRISHNA, { rev: 2, categories: ['Chinos'] });
    const from = Date.now();
    assert.equal(await whileLocked(THE_ROW, [id], () => why(approve)), 'not_saved 55P03');
    const took = Date.now() - from;
    assert.ok(took >= 1900 && took < 3000, `it took ${took} ms`);
    await unchanged(before);
    assert.equal(await approve(), true, 'and once the row is free it goes through');
    return `${(took / 1000).toFixed(1)} s`;
  });
  await check('a statement that runs too long is ended by the server: not_saved, nothing changed', async () => {
    const { id, before } = await ready();
    assert.equal(await within({ statementMs: 120, lockMs: 5000 }, () => whileLocked(THE_ROW, [id], () => why(() => repo.reject(id, KRISHNA, 'Not a shop')))), 'not_saved 57014');
    await unchanged(before);
  });
  await check('EVERY function is under those limits: with the table locked each one ends, a write not_saved, a read read_failed', async () => {
    const { before } = await ready();
    await within({ lockMs: 40 }, () => whileLocked('LOCK TABLE shop_tags IN ACCESS EXCLUSIVE MODE', [], async () => {
      for (const [name, isRead, call] of everyCall()) assert.equal(await why(call), `${isRead ? 'read_failed' : 'not_saved'} 55P03`, name);
    }));
    await unchanged(before);
    return `${everyCall().length} functions`;
  });
  await check('the limits end with the transaction: none is left on a connection of the pool', async () => {
    const pg = pool.getPool();
    const clients = await Promise.all(Array.from({ length: config.postgres.poolMax }, () => pg.connect()));
    const seen = new Set();
    for (const c of clients) seen.add(Object.values((await c.query("SELECT current_setting('statement_timeout') AS a, current_setting('lock_timeout') AS b, current_setting('transaction_read_only') AS c")).rows[0]).join(' '));
    for (const c of clients) c.release();
    assert.deepEqual([...seen], ['0 0 off']);
  });
  await check('the cap on a whole call: unknown, the connection is thrown away, and the write never lands later', async () => {
    const { id, before } = await ready();
    await pool.close();
    await within({ capMs: 150, lockMs: 3000, statementMs: 3000 }, () => whileLocked(THE_ROW, [id], async () => {
      const from = Date.now();
      assert.equal(await why(() => repo.approve(id, KRISHNA, { rev: 2, categories: ['Chinos'] })), 'unknown down');
      assert.ok(Date.now() - from < 1000);
      assert.equal(pool.getPool().totalCount, 0, 'the connection is not in the pool any more');
    }));
    // The row is free now: what the server still had in hand comes to its end, and is never committed.
    const busy = async () => (await admin.query("SELECT count(*)::int AS n FROM pg_stat_activity WHERE datname = current_database() AND query LIKE '%UPDATE shop_tags%' AND pid <> pg_backend_pid()")).rows[0].n;
    for (let i = 0; i < 400 && await busy(); i += 1) await sleep(5);
    assert.equal(await busy(), 0, 'the server has let go of it');
    await unchanged(before);
  });
}

/* ── an answer that is lost on the way ─────────────────────────────── */

/** The repository behind a go-between that hangs up at the COMMIT: `before` it is passed on, or `after` the server answered it. */
async function hangingUp(when, fn) {
  const target = new Client({ connectionString: url });
  const between = net.createServer((near) => {
    const far = target.host.startsWith('/') ? net.connect(`${target.host}/.s.PGSQL.${target.port}`) : net.connect(target.port, target.host);
    let over = false;
    const hangUp = () => { near.destroy(); far.destroy(); };
    for (const s of [near, far]) { s.on('error', hangUp); s.on('close', hangUp); }
    near.on('data', (d) => {
      over = d.includes('COMMIT');
      if (over && when === 'before') hangUp(); else far.write(d);
    });
    far.on('data', (d) => { if (over) hangUp(); else near.write(d); });
  });
  await new Promise((done) => { between.listen(0, '127.0.0.1', done); });
  try { return await elsewhere(addressOf({ port: between.address().port }), fn); } finally { await new Promise((done) => { between.close(done); }); }
}

async function lostAnswers() {
  await check('the answer to a COMMIT is lost: the bot says unknown, and the row says what happened', async () => {
    await h.reset();
    const id = await k.ready();
    assert.equal(await hangingUp('before', () => why(() => repo.send(id, ABDUL, OPTIONS))), 'unknown down');
    assert.equal((await repo.get(id)).status, 'saved', 'the COMMIT never arrived');
    assert.equal(await hangingUp('after', () => why(() => repo.send(id, ABDUL, OPTIONS))), 'unknown down');
    assert.equal((await repo.get(id)).status, 'waiting', 'it arrived, and only its answer was lost');
    assert.deepEqual(await k.trail(id), [['saved', ABDUL, {}], ['sent', ABDUL, {}]]);
  });
  await check('a position whose answer was lost: the same message again tells whether it is a tag', async () => {
    await h.reset();
    const { id } = await repo.openWait(ABDUL);
    const first = { messageId: k.msg() };
    assert.equal(await hangingUp('before', () => why(() => k.take(ABDUL, first))), 'unknown down');
    assert.deepEqual(await k.take(ABDUL, first), { outcome: 'saved', id, ui: {} });
    await repo.openWait(ABDUL);
    const then = { messageId: k.msg() };
    assert.equal(await hangingUp('after', () => why(() => k.take(ABDUL, then))), 'unknown down');
    assert.equal((await k.take(ABDUL, then)).outcome, 'duplicate');
    assert.equal((await repo.counts(ABDUL)).saved, 2);
  });
  await check('a database that does not answer: not_saved, read_failed, and it is called down', async () => {
    const free = net.createServer();
    await new Promise((done) => { free.listen(0, '127.0.0.1', done); });
    const { port } = free.address();
    await new Promise((done) => { free.close(done); });
    await elsewhere(addressOf({ port }), async () => {
      assert.deepEqual([await why(() => repo.openWait(ABDUL)), await why(() => repo.get(1))], ['not_saved down', 'read_failed down']);
    });
  });
}

/* ── a refused position is in no error and no log line ─────────────── */

/** Everything an error says, in every way the bot or Node prints it or keeps it. */
function everythingItSays(e) {
  const from = printed.length;
  const lines = [];
  const off = logger.addSink((line) => { lines.push(line.msg); logSink._internals.accept(line); });
  logger.error('x', e);
  logger.error('shop tags failed', { err: e });
  logger.error(`shop tags failed: ${e.message}`);
  console.log(e);
  off();
  const kept = logSink._internals.buffer.splice(0).map((l) => l.msg); // what goes to the table app_logs
  assert.ok(printed.length > from && lines.length === 3 && kept.length === 3, 'the line was printed, handed to the sink, and kept');
  return [e.message, e.stack, String(e), JSON.stringify(e), util.inspect(e), util.inspect(e, { showHidden: true, depth: null }), ...printed.slice(from), ...lines, ...kept].join('\n');
}

async function noPositionInAnError() {
  const digitsIn = (text) => DIGITS.filter((d) => text.includes(d));
  const ways = {
    'the row in the error\'s detail': {
      set: 'ALTER TABLE shop_tags ADD CONSTRAINT shop_tags_probe_ck CHECK (accuracy_m IS NULL OR accuracy_m <> 66.5)',
      undo: 'ALTER TABLE shop_tags DROP CONSTRAINT IF EXISTS shop_tags_probe_ck',
      want: 'not_saved 23514 shop_tags_probe_ck',
    },
    'the values in the error\'s message': {
      set: `CREATE FUNCTION shop_tags_probe() RETURNS trigger LANGUAGE plpgsql AS $f$ BEGIN
              IF NEW.accuracy_m = 66.5 THEN RAISE EXCEPTION 'bad value % %', NEW.lat, NEW.lng USING ERRCODE = '22003', DETAIL = NEW.lat::text, HINT = NEW.lng::text; END IF; RETURN NEW; END $f$;
            CREATE TRIGGER shop_tags_probe_trg BEFORE UPDATE ON shop_tags FOR EACH ROW EXECUTE FUNCTION shop_tags_probe()`,
      undo: 'DROP TRIGGER IF EXISTS shop_tags_probe_trg ON shop_tags; DROP FUNCTION IF EXISTS shop_tags_probe()',
      want: 'not_saved 22003',
    },
  };
  for (const [what, { set, undo, want }] of Object.entries(ways)) {
    await check(`a refused position is in no error and no log line · ${what}`, async () => {
      await h.reset();
      const { id } = await repo.openWait(ABDUL);
      await admin.query(undo);
      await admin.query(set);
      try {
        // First the proof that there is something to keep back: PostgreSQL's own error carries the position.
        const raw = await admin.query("UPDATE shop_tags SET status = 'saved', lat = $2, lng = $3, accuracy_m = 66.5, tg_message_id = 1 WHERE id = $1", [id, LAT, LNG]).then(() => null, (e) => e);
        assert.deepEqual(digitsIn(util.inspect(raw)), DIGITS);
        const e = await k.take(ABDUL, { accuracy: 66.5 }).then(() => null, (x) => x);
        assert.ok(e, 'it was refused');
        assert.equal([e.kind, e.code, e.constraint].filter(Boolean).join(' '), want);
        assert.deepEqual(Object.getOwnPropertyNames(e).sort(), ['code', 'constraint', 'down', 'kind', 'message', 'stack']);
        assert.deepEqual(digitsIn(everythingItSays(e)), []);
        assert.equal((await repo.get(id)).status, 'open', 'nothing was saved');
      } finally { await admin.query(undo); }
    });
  }
}

/* ── a second database: not migrated yet, another alphabet, the restore ── */

async function aSecondDatabase() {
  await admin.query(`DROP DATABASE IF EXISTS "${second}" WITH (FORCE)`);
  // Another alphabet than the server's own, where the server has one: names must sort the same.
  const alphabet = await admin.query(`CREATE DATABASE "${second}" TEMPLATE template0 LOCALE_PROVIDER icu ICU_LOCALE 'en-US' LOCALE 'C'`)
    .then(() => 'English (ICU)', () => admin.query(`CREATE DATABASE "${second}" TEMPLATE template0`).then(() => 'the server\'s own'));
  const db = await session(addressOf({ database: second }));
  await elsewhere(addressOf({ database: second }), async () => {
    await check('before the migration has run every function says so: not_ready', async () => {
      for (const [name, , call] of everyCall()) assert.equal(await why(call), 'not_ready 42P01', name);
    });
    await check('a new database takes every migration in order, and a second run applies nothing', async () => {
      assert.deepEqual(await migrate(), { applied: MIGRATIONS.map((m) => m.id), skipped: 0 });
      assert.deepEqual(await migrate(), { applied: [], skipped: MIGRATIONS.length });
    });
    for (const c of contract.cases.filter((x) => /^(placesList|placeSummary)/.test(x.name))) {
      await check(`where the alphabet is ${alphabet} · ${c.name}`, () => c.run(repo, handsOn(db)));
    }
  });
  await handsOn(db).reset();
  await check('the real backup dump, restored by the real restore script into that empty database: every row the same', () => roundTrip(db));
}

/** Dump → file → restore, all by the bot's own code; then both databases compared, row by row, as text. */
async function roundTrip(db) {
  await h.reset();
  for (const s of STATUSES) await k.inStatus(s, s === 'open' ? BALA : ABDUL);
  await k.own();
  const odd = await k.saved(ABDUL, { lat: -0.1, lng: 1e-7, accuracy: 12.3456789 });
  await repo.setShop(odd, ABDUL, { shopName: 'O\'Neil "& Sons" \\ 🏪\nשלום', shopKind: 'later' });
  await repo.setUi(odd, { card: 1, list: [1, { a: 'b' }] });
  await repo.send(odd, ABDUL, ['It\'s', 'été 🧵']);
  await repo.addAdminCard(odd, { a: KRISHNA, m: 21, k: 'n' });
  await repo.reassignCustomer('c1', 'c7', 'Bello & Sons');
  await repo.del(await k.saved(), ABDUL); // its trail stays
  const before = await asText(admin);
  const tables = ['shop_tags', 'shop_tag_events'];
  const size = (await Promise.all(tables.map((t) => admin.query(`SELECT count(*)::int AS n FROM ${t}`)))).map((r) => r.rows[0].n);

  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'shop-tags-'));
  try {
    const file = path.join(folder, 'data.ndjson.gz');
    const writer = backup._internals.gzipWriter();
    await writer.line({ type: 'header', format: backup.FORMAT, created_at: new Date().toISOString(), day: '2027-01-04' });
    const dumped = await backup._internals.dumpDatabase(writer);
    await writer.line({ type: 'footer', ...dumped });
    fs.writeFileSync(file, await writer.finish());
    assert.deepEqual(tables.map((name) => dumped.tables.find((t) => t.name === name)), tables.map((name, i) => ({ name, rows: size[i] })), 'both are in the dump, whole');

    const done = await restoreTables(file, { commit: true, only: new Set(tables), query: (text, params) => db.query(text, params) });
    assert.deepEqual(tables.map((t) => done.get(t)), size.map((n) => ({ seen: n, inserted: n })), 'every row was taken');
  } finally { fs.rmSync(folder, { recursive: true, force: true }); }
  assert.deepEqual(await asText(db), before);

  // The restored tables go on: the next number is a free one, and their rules stand.
  const top = async (table) => Number((await db.query(`SELECT max(id) AS n FROM ${table}`)).rows[0].n);
  const [lastTag, lastEvent] = [await top('shop_tags'), await top('shop_tag_events')];
  await elsewhere(addressOf({ database: second }), async () => {
    assert.deepEqual(await repo.openWait(MUSA), { id: lastTag + 1, s1: [] });
    assert.equal((await k.take(MUSA)).id, lastTag + 1);
  });
  assert.equal(await top('shop_tag_events'), lastEvent + 1);
  assert.equal(await codeOf(() => db.query("DELETE FROM shop_tags WHERE status = 'approved'")), '23514 shop_tags_delete_guard');
  return `${size[0]} tags, ${size[1]} trail rows`;
}

if (require.main === module) {
  main().then((code) => process.exit(code), (e) => { process.stdout.write = write; console.error(e); process.exit(1); });
}

module.exports = { isLocal };
