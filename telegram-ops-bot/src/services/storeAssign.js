'use strict';

/**
 * WH-R1 (owner, 20-Dec-2026) — a store given to a person with NO approval
 * between the check and the write (👥 Manage Users → 💾 Save).
 *
 * A removal's guard reads the Users sheet and then writes its mark; a direct
 * write landing between the two would leave a person whose only store is a
 * removed one. So the check and the ONE Users write run together under the
 * removal's assign lock (`warehouseRegistry.withAssignLock`). Nothing else
 * runs inside it: no Telegram call, so a slow chat never holds a removal.
 *
 * The rule: a store ADDED to the list is checked against the removed list on
 * a strict read; a store the person already held is kept; a list that is not
 * empty and holds removed stores only is refused (the person would have no
 * store in use). With nothing removed there is no strict read and the write
 * is exactly the one made before.
 */

const reg = () => require('./warehouseRegistry');

/**
 * @param {string} userId        the person whose stores are saved
 * @param {string[]} list        the complete new list
 * @param {{heldAtStart?: string[]}} [opts]  the stores the person held when the screen opened
 * @returns {Promise<{ok:true, found:boolean}|{ok:false, why:'unreadable'|'all_removed'}|{ok:false, why:'removed', name:string}>}
 */
async function saveUserStores(userId, list, { heldAtStart = [] } = {}) {
  const R = reg();
  const stores = Array.isArray(list) ? [...list] : [];
  const held = Array.isArray(heldAtStart) ? heldAtStart : [];
  const added = stores.filter((w) => !held.includes(w));
  const allIn = (set) => stores.length > 0 && stores.every((w) => R.isIn(set, w));
  return R.withAssignLock(async () => {
    if (added.length || allIn(await R.removedSet('lenient'))) {
      let removed;
      try { removed = await R.removedSet('strict'); } catch (_) { return { ok: false, why: 'unreadable' }; }
      const gone = R.firstIn(removed, added);
      if (gone) return { ok: false, why: 'removed', name: gone };
      if (allIn(removed)) return { ok: false, why: 'all_removed' };
    }
    const found = await require('../repositories/usersRepository').updateWarehouses(userId, stores);
    return { ok: true, found: !!found };
  });
}

module.exports = { saveUserStores };
