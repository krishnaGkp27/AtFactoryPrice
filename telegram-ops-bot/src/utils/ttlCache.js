'use strict';

/**
 * ttlCache — tiny single-value TTL cache.
 *
 * Replaces the hand-rolled `_cache/_cacheTs` pattern that had been copied
 * into repositories and services (inventory getAll, unit-display settings,
 * janitor config, …). One value, one loader, one TTL.
 *
 * The loader's rejection propagates to the caller on a cold cache — wrap
 * fallbacks inside the loader itself when a degraded value is preferred.
 *
 * A load that was already on its way when `invalidate()` was called may be
 * older than the write that caused the invalidate. Its caller still gets
 * it, but the cache does not keep it: the next `get()` loads again. (Before
 * 30-Dec-2026 such a load could come back last and leave the cache without
 * a row that had just been written, for a whole TTL.)
 */

/**
 * @template T
 * @param {number} ttlMs        how long a loaded value stays fresh
 * @param {() => Promise<T>|T} loader produces the value on a cold/expired cache
 * @returns {{ get: () => Promise<T>, invalidate: () => void }}
 */
function ttlCache(ttlMs, loader) {
  let value;
  let loadedAt = 0;
  let has = false;
  let generation = 0; // counts invalidations
  return {
    async get() {
      if (has && Date.now() - loadedAt < ttlMs) return value;
      const mine = generation;
      const loaded = await loader();
      if (mine === generation) {
        value = loaded;
        loadedAt = Date.now();
        has = true;
      }
      return loaded;
    },
    invalidate() {
      generation += 1;
      value = undefined;
      loadedAt = 0;
      has = false;
    },
  };
}

module.exports = { ttlCache };
