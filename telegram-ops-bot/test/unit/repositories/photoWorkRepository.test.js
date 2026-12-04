'use strict';

/** PWK-1 — photo_work: the memory store, the SQL sent when Postgres is on, migration 007. */

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');

const SRC = path.join(__dirname, '..', '..', '..', 'src');
const pool = require(path.join(SRC, 'db/postgresPool'));
const repo = require(path.join(SRC, 'repositories/photoWorkRepository'));

const orig = { enabled: pool.isEnabled, query: pool.query };
test.beforeEach(() => { pool.isEnabled = () => false; repo._reset(); });
test.after(() => { pool.isEnabled = orig.enabled; pool.query = orig.query; });

test('memory store: create / update / getActiveFor / listActive / getById, small integer ids', async () => {
  const now = new Date('2026-12-07T09:00:00Z');
  const a = await repo.create({ assigneeId: 111, assignedBy: 222, designs: ['9059', 9060], intervalMin: 360, now });
  assert.equal(a.id, 1);
  assert.deepEqual(a, {
    id: 1, assigneeId: '111', assignedBy: '222', designs: ['9059', '9060'], intervalMin: 360, status: 'active',
    createdAt: now.toISOString(), lastSentAt: null, nextDueAt: null, sentCount: 0, cardChatId: null,
    cardMessageId: null, endedAt: null, endedBy: null,
  });
  const b = await repo.create({ assigneeId: '333', assignedBy: '222', designs: ['44200'], intervalMin: 0 });
  assert.equal(b.id, 2);

  a.designs.push('mutated');
  assert.deepEqual((await repo.getById(1)).designs, ['9059', '9060'], 'callers get copies');

  const u = await repo.update(1, { lastSentAt: now, sentCount: '2', cardChatId: 111, cardMessageId: '55', bogus: 1 });
  assert.equal(u.lastSentAt, now.toISOString());
  assert.equal(u.sentCount, 2);
  assert.equal(u.cardChatId, '111');
  assert.equal(u.cardMessageId, 55);
  assert.equal(u.bogus, undefined);

  assert.equal((await repo.getActiveFor('111')).id, 1);
  assert.deepEqual((await repo.listActive()).map((r) => r.id), [1, 2]);
  await repo.update(1, { status: 'done', endedAt: now });
  assert.equal(await repo.getActiveFor('111'), null);
  assert.deepEqual((await repo.listActive()).map((r) => r.id), [2]);
  assert.equal((await repo.getById(1)).status, 'done');
  assert.equal(await repo.getById(99), null);
  assert.equal(await repo.update(99, { status: 'done' }), null);

  repo._reset();
  assert.equal((await repo.create({ assigneeId: 'x', assignedBy: 'y' })).id, 1);
});

test('memory store: update only while active, and only while lastSentAt is unchanged (the claim)', async () => {
  const a = await repo.create({ assigneeId: '111', assignedBy: '222', designs: ['9059'] });
  const t1 = '2026-12-07T09:00:00.000Z';
  const c1 = await repo.update(a.id, { lastSentAt: t1, sentCount: 1 }, { ifActive: true, ifLastSentAt: null });
  assert.equal(c1.lastSentAt, t1);
  assert.equal(await repo.update(a.id, { lastSentAt: '2026-12-07T10:00:00Z' }, { ifLastSentAt: null }), null,
    'a second claim on the same send is refused');
  assert.equal((await repo.getById(a.id)).lastSentAt, t1, 'and changed nothing');
  assert.ok(await repo.update(a.id, { sentCount: 2 }, { ifLastSentAt: new Date(t1) }));
  assert.ok(await repo.update(a.id, { status: 'done' }, { ifActive: true }));
  assert.equal(await repo.update(a.id, { status: 'stopped' }, { ifActive: true }), null, 'not active: nothing changed');
  assert.equal((await repo.getById(a.id)).status, 'done');
});

test('Postgres: the conditional update sends AND status = active and the lastSentAt check', async () => {
  const q = [];
  pool.isEnabled = () => true;
  pool.query = async (text, params) => { q.push({ text: String(text).replace(/\s+/g, ' ').trim(), params }); return { rows: [] }; };
  const r = await repo.update(4, { status: 'done' }, { ifActive: true });
  assert.equal(r, null, 'no row back = the condition did not hold');
  assert.equal(q[0].text, "UPDATE photo_work SET status = $2 WHERE id = $1 AND status = 'active' RETURNING *");
  await repo.update(4, { sentCount: 3 }, { ifActive: true, ifLastSentAt: null });
  assert.equal(q[1].text,
    "UPDATE photo_work SET sent_count = $2 WHERE id = $1 AND status = 'active' AND last_sent_at IS NOT DISTINCT FROM $3::timestamptz RETURNING *");
  assert.deepEqual(q[1].params, [4, 3, null]);
});

test('Postgres: the SQL sent and the row read back', async () => {
  const q = [];
  pool.isEnabled = () => true;
  const dbRow = {
    id: '4', assignee_id: '111', assigned_by: '222', designs: ['9059'], interval_min: 360, status: 'active',
    created_at: new Date('2026-12-07T09:00:00Z'), last_sent_at: null, next_due_at: null, sent_count: 0,
    card_chat_id: null, card_message_id: '77', ended_at: null, ended_by: null,
  };
  pool.query = async (text, params) => { q.push({ text: String(text).replace(/\s+/g, ' ').trim(), params }); return { rows: [dbRow] }; };

  const a = await repo.create({ assigneeId: '111', assignedBy: '222', designs: ['9059'], intervalMin: 360, now: new Date('2026-12-07T09:00:00Z') });
  assert.match(q[0].text, /^INSERT INTO photo_work \(assignee_id, assigned_by, designs, interval_min, status, created_at\)/);
  assert.deepEqual(q[0].params, ['111', '222', '["9059"]', 360, '2026-12-07T09:00:00.000Z']);
  assert.equal(a.id, 4);
  assert.equal(a.cardMessageId, 77);
  assert.equal(a.createdAt, '2026-12-07T09:00:00.000Z');

  await repo.update(4, { designs: ['9059', '9060'], nextDueAt: '2026-12-07T15:00:00Z', status: 'active' });
  assert.equal(q[1].text, 'UPDATE photo_work SET designs = $2::jsonb, next_due_at = $3, status = $4 WHERE id = $1 RETURNING *');
  assert.deepEqual(q[1].params, [4, '["9059","9060"]', '2026-12-07T15:00:00.000Z', 'active']);

  await repo.getActiveFor('111');
  assert.match(q[2].text, /WHERE assignee_id = \$1 AND status = 'active'/);
  await repo.listActive();
  assert.match(q[3].text, /WHERE status = 'active' ORDER BY id ASC/);
  await repo.getById('4');
  assert.deepEqual(q[4].params, [4]);
});

test('migration 007_photo_work is registered, with one live assignment per person', () => {
  const migrations = require(path.join(SRC, 'db/migrations'));
  const ids = migrations._internals.MIGRATIONS.map((x) => x.id);
  assert.ok(!ids.includes('006_photo_work'));
  const m = migrations._internals.MIGRATIONS.find((x) => x.id === '007_photo_work');
  assert.ok(m);
  for (const col of ['assignee_id', 'assigned_by', 'designs', 'interval_min', 'status', 'created_at', 'last_sent_at',
    'next_due_at', 'sent_count', 'card_chat_id', 'card_message_id', 'ended_at', 'ended_by']) {
    assert.match(m.sql, new RegExp(`\\b${col}\\b`), col);
  }
  assert.match(m.sql, /UNIQUE INDEX IF NOT EXISTS photo_work_one_active_idx[\s\S]*WHERE status = 'active'/);
  assert.deepEqual(ids, [...ids].sort(), 'append-only, in order');
});
