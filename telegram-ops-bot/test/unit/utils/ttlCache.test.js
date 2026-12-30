'use strict';

/**
 * ttlCache — one value, one loader, one TTL; and a load that began before
 * an invalidate() is never kept (it may be older than the write that caused
 * the invalidate).
 */

const path = require('path');
const test = require('node:test');
const assert = require('node:assert/strict');

const { ttlCache } = require(path.join(__dirname, '../../../src/utils/ttlCache'));

/** A loader whose every call waits until the test lets it answer. */
function gated() {
  const calls = [];
  const loader = () => new Promise((resolve, reject) => { calls.push({ resolve, reject }); });
  return { loader, calls };
}

test('a loaded value is served until the TTL passes or the cache is invalidated', async () => {
  let n = 0;
  const cache = ttlCache(60000, async () => { n += 1; return `v${n}`; });
  assert.equal(await cache.get(), 'v1');
  assert.equal(await cache.get(), 'v1');
  assert.equal(n, 1);
  cache.invalidate();
  assert.equal(await cache.get(), 'v2');
  assert.equal(await cache.get(), 'v2');
  assert.equal(n, 2);
});

test('a TTL of zero loads every time', async () => {
  let n = 0;
  const cache = ttlCache(0, () => { n += 1; return n; });
  assert.equal(await cache.get(), 1);
  assert.equal(await cache.get(), 2);
});

test('a failed load reaches its caller and nothing is kept', async () => {
  let n = 0;
  const cache = ttlCache(60000, async () => { n += 1; if (n === 1) throw new Error('down'); return 'ok'; });
  await assert.rejects(() => cache.get(), /down/);
  assert.equal(await cache.get(), 'ok');
  assert.equal(n, 2);
});

test('a load that began before an invalidate is not kept, though its caller gets it', async () => {
  const { loader, calls } = gated();
  const cache = ttlCache(60000, loader);
  const early = cache.get();      // the read that was on its way (it will answer with the OLD rows)
  cache.invalidate();             // a row was written
  const late = cache.get();       // the read after the write
  assert.equal(calls.length, 2);
  calls[1].resolve('new rows');
  assert.equal(await late, 'new rows');
  calls[0].resolve('old rows');   // the early read answers last
  assert.equal(await early, 'old rows', 'its own caller still gets what it read');
  assert.equal(await cache.get(), 'new rows', 'the cache keeps the read made after the write');
  assert.equal(calls.length, 2, 'and that read is served from the cache');
});

test('with no newer read in between, the next get after such a load reads again', async () => {
  const { loader, calls } = gated();
  const cache = ttlCache(60000, loader);
  const early = cache.get();
  cache.invalidate();
  calls[0].resolve('old rows');
  assert.equal(await early, 'old rows');
  const next = cache.get();
  assert.equal(calls.length, 2, 'the old rows were not cached');
  calls[1].resolve('new rows');
  assert.equal(await next, 'new rows');
});

test('two reads with no invalidate between them: the later answer is kept, as before', async () => {
  const { loader, calls } = gated();
  const cache = ttlCache(60000, loader);
  const a = cache.get();
  const b = cache.get();
  calls[1].resolve('b');
  calls[0].resolve('a');
  assert.deepEqual(await Promise.all([a, b]), ['a', 'b']);
  assert.equal(await cache.get(), 'a');
  assert.equal(calls.length, 2);
});
