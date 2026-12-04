'use strict';

/**
 * STG-1 — the `staged_uploads` table: a quiet no-op without Postgres, the
 * exact SQL with it, and database errors handed to the caller.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');

const SRC = path.join(__dirname, '..', '..', '..', 'src');
const pool = require(path.join(SRC, 'db/postgresPool'));
const repo = require(path.join(SRC, 'repositories/stagedUploadsRepository'));

const SHA = 'a'.repeat(64);

function withPool(handler, fn) {
  const orig = { enabled: pool.isEnabled, query: pool.query };
  const calls = [];
  pool.isEnabled = () => true;
  pool.query = async (text, params = []) => {
    const sql = String(text).replace(/\s+/g, ' ').trim();
    calls.push({ sql, params });
    return handler(sql, params);
  };
  return Promise.resolve(fn(calls)).finally(() => { pool.isEnabled = orig.enabled; pool.query = orig.query; });
}

test('without Postgres every function is a quiet no-op and sends nothing', async () => {
  const orig = { enabled: pool.isEnabled, query: pool.query };
  let sent = 0;
  pool.isEnabled = () => false;
  pool.query = async () => { sent += 1; return null; };
  try {
    assert.equal(await repo.save({ sha256: SHA, payload: '[]', rowCount: 0 }), false);
    assert.equal(await repo.load(SHA), null);
    assert.equal(await repo.remove(SHA), false);
    assert.equal(await repo.prune(), 0);
    assert.equal(sent, 0);
  } finally { pool.isEnabled = orig.enabled; pool.query = orig.query; }
});

test('save: ONE insert keyed by the fingerprint; staging the same content again refreshes it', async () => {
  await withPool(() => ({ rowCount: 1, rows: [] }), async (calls) => {
    assert.equal(await repo.save({ sha256: SHA.toUpperCase(), payload: '[{"packageNo":"2001"}]', rowCount: 1 }), true);
    assert.equal(calls.length, 1);
    assert.match(calls[0].sql, /^INSERT INTO staged_uploads \(sha256, row_count, payload\) VALUES \(\$1, \$2, \$3\)/);
    assert.match(calls[0].sql, /ON CONFLICT \(sha256\) DO UPDATE SET payload = EXCLUDED\.payload, row_count = EXCLUDED\.row_count, created_at = now\(\)/);
    assert.deepEqual(calls[0].params, [SHA, 1, '[{"packageNo":"2001"}]'], 'the key is stored lower-case');
  });
});

test('save: a fingerprint that is not a SHA-256, or an empty payload, writes nothing', async () => {
  await withPool(() => ({ rowCount: 1, rows: [] }), async (calls) => {
    assert.equal(await repo.save({ sha256: 'pl-123', payload: '[]' }), false);
    assert.equal(await repo.save({ sha256: '', payload: '[]' }), false);
    assert.equal(await repo.save({ sha256: SHA, payload: '' }), false);
    assert.equal(await repo.save({ sha256: SHA, payload: { not: 'text' } }), false);
    assert.equal(calls.length, 0);
  });
});

test('load: the payload under the fingerprint, null when there is none', async () => {
  await withPool((sql, params) => ({ rows: params[0] === SHA ? [{ payload: '[1,2]' }] : [] }), async (calls) => {
    assert.equal(await repo.load(SHA), '[1,2]');
    assert.equal(await repo.load('b'.repeat(64)), null);
    assert.equal(await repo.load('not-a-sha'), null, 'never asked');
    assert.equal(calls.length, 2);
    assert.equal(calls[0].sql, 'SELECT payload FROM staged_uploads WHERE sha256 = $1');
  });
});

test('remove: true only when a row went', async () => {
  await withPool((sql, params) => ({ rowCount: params[0] === SHA ? 1 : 0, rows: [] }), async (calls) => {
    assert.equal(await repo.remove(SHA), true);
    assert.equal(await repo.remove('c'.repeat(64)), false);
    assert.equal(calls[0].sql, 'DELETE FROM staged_uploads WHERE sha256 = $1');
  });
});

test('prune: deletes by age, thirty days unless told otherwise', async () => {
  await withPool(() => ({ rowCount: 3, rows: [] }), async (calls) => {
    assert.equal(await repo.prune(), 3);
    assert.equal(await repo.prune(7), 3);
    assert.equal(await repo.prune('junk'), 3);
    assert.match(calls[0].sql, /^DELETE FROM staged_uploads WHERE created_at < now\(\) - \(\$1 \|\| ' days'\)::interval$/);
    assert.deepEqual(calls.map((c) => c.params[0]), ['30', '7', '30']);
    assert.equal(repo.RETAIN_DAYS, 30);
  });
});

test('a database error is thrown to the caller, who decides what it means', async () => {
  await withPool(() => { throw new Error('connection refused'); }, async () => {
    await assert.rejects(() => repo.save({ sha256: SHA, payload: '[]' }), /connection refused/);
    await assert.rejects(() => repo.load(SHA), /connection refused/);
    await assert.rejects(() => repo.remove(SHA), /connection refused/);
    await assert.rejects(() => repo.prune(), /connection refused/);
  });
});
