/**
 * In-memory conversation session store for guided multi-step flows.
 * Keyed by Telegram user ID. Sessions auto-expire after TTL.
 *
 * Per-flow TTL override: include `ttlMs` in the session data and that
 * value will be used instead of DEFAULT_TTL_MS. Subsequent set() calls
 * carry it forward as long as the session data is read-modify-written
 * (which is the standard pattern in our flows).
 *
 * lastSession: a short-lived snapshot of the most recent expired/cleared
 * session for each user, so the controller can detect orphan replies
 * (e.g. typed shade names that arrived after expiry) and show a helpful
 * "session expired — please restart" message instead of falling through
 * to the AI intent parser.
 */

const DEFAULT_TTL_MS = 5 * 60 * 1000;          // 5 minutes
const ORPHAN_HINT_TTL_MS = 30 * 60 * 1000;     // 30 minutes — keep "what flow expired" hint around longer

const sessions = new Map();
const lastSessions = new Map(); // userId -> { type, step, expiredAt }

function _stashHint(userId, s) {
  if (!s) return;
  lastSessions.set(String(userId), {
    type: s.type,
    step: s.step,
    expiredAt: Date.now() + ORPHAN_HINT_TTL_MS,
  });
}

function _ttlFor(data) {
  return (data && typeof data.ttlMs === 'number' && data.ttlMs > 0) ? data.ttlMs : DEFAULT_TTL_MS;
}

// SJ-1 — snapshots of sessions that died by TIMEOUT (not deliberate
// clear()), so the janitor can tombstone their hanging chat messages.
// Bounded so an unattended janitor can never leak memory.
const EXPIRED_QUEUE_MAX = 500;
const expiredQueue = [];

// SJ-2 — when a get() discovers the expiry (i.e. the USER just came back
// and interacted), this hook fires immediately instead of queueing for
// the grace-period sweep — the janitor tombstones the hanging message
// right away. Null (not registered) falls back to the queue.
let _onExpiredByRead = null;

/** Register/replace the read-expiry hook (janitor). Pass null to detach. */
function onExpiredByRead(cb) {
  _onExpiredByRead = typeof cb === 'function' ? cb : null;
}

// ANL-1 — passive analytics observers. Distinct from the janitor hook above
// (single slot, owns cleanup): these only OBSERVE. Both are fired inside
// try/catch — an observer can never break a flow.
let _onSetObserver = null;
let _onExpiredObserver = null;
let _onClearedObserver = null;

/** ANL-1: observe every set() (usageTracker flow_started). Null detaches. */
function onSet(cb) {
  _onSetObserver = typeof cb === 'function' ? cb : null;
}

/** ANL-1: observe every timeout-expiry (usageTracker flow_abandoned). */
function onExpired(cb) {
  _onExpiredObserver = typeof cb === 'function' ? cb : null;
}

/**
 * ANL-2: observe every deliberate clear() (usageTracker flow_completed /
 * flow_cancelled / flow_ended). The callback receives the same snapshot
 * shape as onExpired plus the caller-declared outcome:
 *   cb(snap, outcome)  — outcome is 'completed' | 'cancelled' | undefined.
 * Undefined means the call site has not been annotated yet; the tracker
 * records those as flow_ended so unannotated exits stay visible in the
 * raw data instead of silently vanishing.
 */
function onCleared(cb) {
  _onClearedObserver = typeof cb === 'function' ? cb : null;
}

function _notifyExpiredObserver(snap) {
  if (_onExpiredObserver && snap) {
    try { _onExpiredObserver(snap); } catch (_) { /* observers never break flows */ }
  }
}

function _snapshotOf(userId, s) {
  if (!s || !s.type) return null;
  return {
    userId: String(userId),
    type: s.type,
    step: s.step || null,
    flowMessageId: s.flowMessageId || null,
    previewMessageId: s.previewMessageId || null,
    comboMessageId: s.comboMessageId || null,
    // SHP-2 — the supply flow's "in cart" record photo: detached from the
    // live preview but still on screen, so an abandoned flow must not
    // leave it behind either.
    recordPhotoId: s.recordPhotoId || null,
    // SJ-4 — tracked auxiliary messages (photo cards, interim prompts)
    // ride the snapshot so the janitor can dispose of them too, as does the
    // sale confirm card (its live ✅/❌ buttons must not outlive the session).
    auxMsgIds: Array.isArray(s._auxMsgIds) ? s._auxMsgIds.slice(0, 20) : null,
    confirmMsgId: s.confirmMsgId || null,
    lastActiveAt: s._setAt || (s.expiresAt - _ttlFor(s)),
  };
}

function _stashExpired(userId, s) {
  const snap = _snapshotOf(userId, s);
  if (!snap) return;
  expiredQueue.push(snap);
  if (expiredQueue.length > EXPIRED_QUEUE_MAX) expiredQueue.shift();
}

function get(userId) {
  const key = String(userId);
  const s = sessions.get(key);
  if (!s) return null;
  if (Date.now() > s.expiresAt) {
    _stashHint(key, s);
    const snap = _snapshotOf(key, s);
    if (snap) {
      _notifyExpiredObserver(snap);
      // User-driven discovery → instant cleanup; otherwise grace queue.
      if (_onExpiredByRead) {
        try { _onExpiredByRead(snap); } catch (_) { /* hook must never break flows */ }
      } else {
        expiredQueue.push(snap);
        if (expiredQueue.length > EXPIRED_QUEUE_MAX) expiredQueue.shift();
      }
    }
    sessions.delete(key);
    return null;
  }
  return s;
}

/**
 * The person's session as it is kept, or null. Unlike get(), looking ends nothing: get() ends a
 * session that ran out and tells the janitor, which takes that flow's card down at once, also when
 * another screen has just been drawn on that very message. `ranOut`: also a session whose time ran
 * out and that no sweep has seen yet (within the minute): its messages are still on the phone.
 */
function peek(userId, { ranOut = false } = {}) {
  const s = sessions.get(String(userId));
  return s && (ranOut || Date.now() <= s.expiresAt) ? s : null;
}

// A session REPLACED by another flow's set() (the person opened something
// else while it was live) dies without clear() and without expiring: no
// janitor ever sees it. A flow whose screen must not keep looking live
// registers here and is told (RET-8 review 2, R2-5). Listeners only observe;
// each runs inside try/catch and never blocks the set.
const _replacedListeners = [];

/** Observe a live session being replaced by a different flow's set(). cb(userId, previous, next). */
function onReplaced(cb) {
  if (typeof cb === 'function' && !_replacedListeners.includes(cb)) _replacedListeners.push(cb);
}

function set(userId, data) {
  const ttl = _ttlFor(data);
  const prev = _replacedListeners.length ? sessions.get(String(userId)) : null;
  sessions.set(String(userId), { ...data, _setAt: Date.now(), expiresAt: Date.now() + ttl });
  if (prev && Date.now() <= prev.expiresAt && (prev.type !== (data && data.type) || prev.step !== (data && data.step))) {
    for (const cb of _replacedListeners) {
      try { cb(String(userId), prev, data); } catch (_) { /* listeners never break flows */ }
    }
  }
  if (_onSetObserver) {
    try { _onSetObserver(String(userId), data); } catch (_) { /* observers never break flows */ }
  }
}

/**
 * Deliberately end a session. `outcome` is the caller's declaration of WHY
 * (ANL-2): 'completed' when the flow reached its natural end without
 * queueing an approval (approval_queued is the completion signal for flows
 * that queue — passing 'completed' there too would double-count), and
 * 'cancelled' when the user backed out. Omitted = unannotated call site.
 */
function clear(userId, outcome) {
  const key = String(userId);
  const s = sessions.get(key);
  if (s) _stashHint(key, s);
  sessions.delete(key);
  if (_onClearedObserver && s) {
    const snap = _snapshotOf(key, s);
    if (snap) {
      try { _onClearedObserver(snap, outcome); } catch (_) { /* observers never break flows */ }
    }
  }
}

function touch(userId) {
  const s = get(userId);
  if (s) s.expiresAt = Date.now() + _ttlFor(s);
}

/**
 * Return a hint about the most recently expired/cleared session for this
 * user (within the last 30 minutes). Used by message handlers to recognise
 * orphan flow replies and route them to a helpful message instead of the
 * AI fallback. Returns null if no recent expiry.
 */
function getLastSessionHint(userId) {
  const key = String(userId);
  const h = lastSessions.get(key);
  if (!h) return null;
  if (Date.now() > h.expiredAt) { lastSessions.delete(key); return null; }
  return h;
}

function clearLastSessionHint(userId) {
  lastSessions.delete(String(userId));
}

/**
 * SJ-1 — proactively expire timed-out sessions (get() only does it lazily
 * on the next read, which never comes for abandoned flows). Expired
 * sessions are snapshotted for the janitor.
 * @returns {number} how many sessions were expired by this sweep
 */
function sweepExpired() {
  const now = Date.now();
  let swept = 0;
  for (const [key, s] of sessions) {
    if (now > s.expiresAt) {
      _stashHint(key, s);
      _notifyExpiredObserver(_snapshotOf(key, s));
      _stashExpired(key, s);
      sessions.delete(key);
      swept += 1;
    }
  }
  return swept;
}

/**
 * SJ-1 — hand the accumulated timeout snapshots to the janitor (drains
 * the queue; the caller owns them afterwards).
 * @returns {Array<{userId:string,type:string,step:string|null,flowMessageId:number|null,previewMessageId:number|null,comboMessageId:number|null,recordPhotoId:number|null,auxMsgIds:number[]|null,confirmMsgId:number|null,lastActiveAt:number}>}
 */
function drainExpiredForCleanup() {
  return expiredQueue.splice(0, expiredQueue.length);
}

module.exports = {
  get, peek, set, clear, touch,
  getLastSessionHint, clearLastSessionHint,
  sweepExpired, drainExpiredForCleanup, onExpiredByRead,
  onSet, onExpired, onCleared, onReplaced,
  DEFAULT_TTL_MS,
};
