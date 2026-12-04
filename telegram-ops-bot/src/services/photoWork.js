'use strict';

/**
 * PWK-1 (owner, 04-Dec-2026) — 📷 Photo Work: the rules.
 *
 * A design "has no photo" when it has stock on the shelf (an `available`
 * Inventory row) and no `active` DesignAssets row in any container. A
 * `pending` upload keeps the design missing but sets it apart as waiting
 * for approval. Nothing about it is stored: it is read from the two sheets
 * each time (spec PWK-1 §1).
 *
 * An admin gives designs to one person (one live assignment per person,
 * spec §4); the reminder (photoWorkReminder) re-sends that person's card
 * inside the Lagos window of spec §8 and closes the assignment when nothing
 * is left (§6).
 *
 * Every read that fails THROWS to the caller: a reminder must never tell
 * someone "all done" because a sheet could not be read.
 */

const sheets = require('../repositories/sheetsClient');
const inventoryRepository = require('../repositories/inventoryRepository');
const settingsRepository = require('../repositories/settingsRepository');
const usersRepository = require('../repositories/usersRepository');
const repo = require('../repositories/photoWorkRepository');
const { formatQty, buildBaleRoster } = require('./unitDisplayService');
const { runExclusive } = require('../utils/asyncMutex');
const { LAGOS_TZ } = require('../utils/dates');

const ASSETS_SHEET = 'DesignAssets';
const DAY_MS = 24 * 60 * 60 * 1000;
const WEEKDAYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];

const DEFAULTS = Object.freeze({
  enabled: true,
  adminCard: true,
  adminHour: 9,
  fromHour: 8,
  toHour: 18,
  days: [1, 2, 3, 4, 5, 6],
});

/** One design spelling → its comparison key: trimmed, inner spaces folded, upper-cased. */
function keyOf(design) {
  return String(design == null ? '' : design).trim().replace(/\s+/g, ' ').toUpperCase();
}

/* ── what is missing ───────────────────────────────────────────────── */

/**
 * DesignAssets column A (design) to J (status), read straight from the
 * sheet: the repository's own reader answers [] on a failed read, and here
 * a failed read must throw.
 */
async function readAssetStatuses() {
  const rows = await sheets.readRange(ASSETS_SHEET, 'A2:J');
  return (rows || []).map((r) => ({
    key: keyOf(r && r[0]),
    // Same reading as designAssetsRepository.parseRow: an empty status is pending.
    status: String((r && r[9]) || '').trim().toLowerCase() || 'pending',
  })).filter((r) => r.key);
}

/**
 * The designs of spec §1, most stock first.
 * @param {{now?: Date}} [opts]
 * @returns {Promise<{at: string, designs: Array<{design, key, rows, thans, yards, stock, pending, holderId, assignmentId}>,
 *   byKey: Map<string, object>, assignments: object[]}>}
 *   `designs` includes the ones waiting for approval (`pending: true`).
 */
async function missing({ now } = {}) {
  const at = now || new Date();
  const [inventory, assets, assignments] = await Promise.all([
    inventoryRepository.getAll(),
    readAssetStatuses(),
    repo.listActive(),
  ]);

  const withPhoto = new Set();
  const pending = new Set();
  for (const a of assets) {
    if (a.status === 'active') withPhoto.add(a.key);
    else if (a.status === 'pending') pending.add(a.key);
  }

  const groups = new Map();
  for (const r of inventory || []) {
    if (!r || r.status !== 'available') continue;
    const k = keyOf(r.design);
    if (!k || withPhoto.has(k)) continue;
    if (!groups.has(k)) groups.set(k, { design: String(r.design).trim(), key: k, rows: [], thans: 0, yards: 0 });
    const g = groups.get(k);
    g.rows.push(r);
    g.thans += 1;
    g.yards += Number(r.yards) || 0;
  }

  // Who holds each design: the oldest active assignment naming it.
  const holder = new Map();
  for (const a of assignments) {
    for (const d of a.designs || []) {
      const k = keyOf(d);
      if (!holder.has(k)) holder.set(k, a);
    }
  }

  const roster = buildBaleRoster(inventory || []);
  const designs = [...groups.values()].map((g) => {
    const h = holder.get(g.key);
    return {
      ...g,
      stock: formatQty(g.rows, { holding: true, roster }),
      pending: pending.has(g.key),
      holderId: h ? h.assigneeId : null,
      assignmentId: h ? h.id : null,
    };
  });
  designs.sort((a, b) => (b.thans - a.thans)
    || (b.yards - a.yards)
    || a.design.localeCompare(b.design, 'en', { numeric: true }));

  return {
    at: at.toISOString(),
    designs,
    byKey: new Map(designs.map((d) => [d.key, d])),
    assignments,
  };
}

/**
 * The assignment's designs as they stand now (spec §5): `left` = still
 * missing with no upload waiting; `waiting` = an upload waits for approval.
 * A design that got its photo or sold out is in neither.
 * @param {object} assignment
 * @param {{byKey: Map}} missingResult
 * @returns {{left: Array<{design, index, entry}>, waiting: Array<{design, index, entry}>}}
 */
function leftOf(assignment, missingResult) {
  const left = [];
  const waiting = [];
  const byKey = (missingResult && missingResult.byKey) || new Map();
  ((assignment && assignment.designs) || []).forEach((design, index) => {
    const entry = byKey.get(keyOf(design));
    if (!entry) return;
    (entry.pending ? waiting : left).push({ design, index, entry });
  });
  return { left, waiting };
}

/* ── assign / stop / close ─────────────────────────────────────────── */

/**
 * Give designs to one person (spec §4). A person has one live assignment:
 * assigning again ADDS the designs and sets the new interval (and the new
 * assigner). Designs another person holds, or waiting for approval, are
 * refused; so is a design that no longer needs a photo.
 * @param {{assigneeId, assignedBy, designs: string[], intervalMin: number, now?: Date}} a
 * @returns {Promise<{assignment: object|null, added: string[], refused: Array<{design, reason, holderId?}>, created: boolean}>}
 *   reason: 'held' | 'waiting' | 'not_missing' | 'already'
 */
async function assign({ assigneeId, assignedBy, designs = [], intervalMin = 0, now } = {}) {
  if (!assigneeId) throw new Error('photoWork.assign: no assignee');
  const minutes = Math.max(0, Math.round(Number(intervalMin) || 0));
  return runExclusive('photo_work:assign', async () => {
    const m = await missing({ now });
    const existing = await repo.getActiveFor(assigneeId);
    const mine = new Set(((existing && existing.designs) || []).map(keyOf));
    const seen = new Set();
    const added = [];
    const refused = [];
    for (const d of designs || []) {
      const k = keyOf(d);
      if (!k || seen.has(k)) continue;
      seen.add(k);
      const e = m.byKey.get(k);
      if (!e) { refused.push({ design: String(d).trim(), reason: 'not_missing' }); continue; }
      if (mine.has(k)) { refused.push({ design: e.design, reason: 'already' }); continue; }
      if (e.pending) { refused.push({ design: e.design, reason: 'waiting' }); continue; }
      if (e.holderId && e.holderId !== String(assigneeId)) {
        refused.push({ design: e.design, reason: 'held', holderId: e.holderId });
        continue;
      }
      added.push(e.design);
    }
    if (existing) {
      const assignment = await repo.update(existing.id, {
        designs: [...existing.designs, ...added],
        intervalMin: minutes,
        assignedBy: String(assignedBy || existing.assignedBy),
      });
      return { assignment, added, refused, created: false };
    }
    if (!added.length) return { assignment: null, added, refused, created: false };
    const assignment = await repo.create({
      assigneeId: String(assigneeId), assignedBy: String(assignedBy || ''), designs: added, intervalMin: minutes, now,
    });
    return { assignment, added, refused, created: true };
  });
}

async function end(id, status, by, now) {
  const row = await repo.getById(id);
  if (!row || row.status !== 'active') return null;
  return repo.update(row.id, {
    status, endedAt: (now || new Date()).toISOString(), endedBy: by == null ? null : String(by),
  });
}

/** ⏹ Stop: the assignment ends as `stopped`. null when it was not active. */
function stop({ id, by, now } = {}) { return end(id, 'stopped', by, now); }

/** Nothing left: the assignment ends as `done`. null when it was not active. */
function close({ id, by, now } = {}) { return end(id, 'done', by, now); }

/* ── the window and the clock ──────────────────────────────────────── */

function intIn(v, lo, hi, dflt) {
  if (v === null || v === undefined || String(v).trim() === '') return dflt;
  const n = Number(v);
  return Number.isInteger(n) && n >= lo && n <= hi ? n : dflt;
}
function onOff(v, dflt) {
  if (v === null || v === undefined || String(v).trim() === '') return dflt;
  const n = Number(v);
  return Number.isFinite(n) ? n !== 0 : dflt;
}
function parseDays(v) {
  const out = new Set();
  for (const tok of String(v == null ? '' : v).split(/[\s,;/|]+/)) {
    const i = WEEKDAYS.indexOf(tok.trim().slice(0, 3).toLowerCase());
    if (i >= 0) out.add(i);
  }
  return out.size ? [...out].sort() : [...DEFAULTS.days];
}

/**
 * The six Settings keys of spec §8, parsed. Pure: hand it the Settings map.
 * An unreadable or empty value is its default; a window whose start is not
 * before its end falls back to 08–18.
 */
function parseSettings(map = {}) {
  let fromHour = intIn(map.PHOTO_WORK_FROM_HOUR, 0, 23, DEFAULTS.fromHour);
  let toHour = intIn(map.PHOTO_WORK_TO_HOUR, 1, 24, DEFAULTS.toHour);
  if (fromHour >= toHour) { fromHour = DEFAULTS.fromHour; toHour = DEFAULTS.toHour; }
  return {
    enabled: onOff(map.PHOTO_WORK_ENABLED, DEFAULTS.enabled),
    adminCard: onOff(map.PHOTO_WORK_ADMIN_CARD, DEFAULTS.adminCard),
    adminHour: intIn(map.PHOTO_WORK_ADMIN_HOUR, 0, 23, DEFAULTS.adminHour),
    fromHour,
    toHour,
    days: parseDays(map.PHOTO_WORK_DAYS),
  };
}

/** The Settings of spec §8 (a failed Settings read answers the defaults). */
async function settings() {
  let map;
  try { map = await settingsRepository.getAll(); } catch (_) { map = {}; }
  return parseSettings(map || {});
}

const _fmt = new Intl.DateTimeFormat('en-GB', {
  timeZone: LAGOS_TZ, year: 'numeric', month: '2-digit', day: '2-digit',
  hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
});

/** The Lagos wall clock at an instant: { day: 'YYYY-MM-DD', hour, minute, weekday (0 = Sun) }. */
function lagosParts(at) {
  const p = Object.fromEntries(_fmt.formatToParts(new Date(at)).map((x) => [x.type, x.value]));
  const day = `${p.year}-${p.month}-${p.day}`;
  return {
    day,
    hour: Number(p.hour) % 24,
    minute: Number(p.minute),
    weekday: new Date(`${day}T12:00:00Z`).getUTCDay(),
  };
}

/** The instant at which the Lagos clock reads `hour`:00 on `day` (hour 24 = next midnight). */
function lagosInstant(day, hour) {
  const [y, m, d] = day.split('-').map(Number);
  const wall = Date.UTC(y, m - 1, d, hour, 0);
  // The offset of Lagos at about that time (wall clock minus UTC).
  const p = lagosParts(wall);
  const [py, pm, pd] = p.day.split('-').map(Number);
  const offset = Date.UTC(py, pm - 1, pd, p.hour, p.minute) - wall;
  return new Date(wall - offset);
}

/** Is `now` inside the reminder window (Lagos day in the list, fromHour ≤ hour < toHour)? */
function inWindow(now, s) {
  const st = s || parseSettings({});
  const p = lagosParts(now || new Date());
  return st.days.includes(p.weekday) && p.hour >= st.fromHour && p.hour < st.toHour;
}

/** The first instant at or after `t` inside the window, or null (none in two weeks). */
function windowFrom(t, s) {
  const st = s || parseSettings({});
  const start = new Date(t).getTime();
  for (let i = 0; i < 15; i += 1) {
    const p = lagosParts(start + i * DAY_MS);
    if (!st.days.includes(p.weekday)) continue;
    const open = lagosInstant(p.day, st.fromHour).getTime();
    const shut = lagosInstant(p.day, st.toHour).getTime();
    const cand = Math.max(start, open);
    if (cand < shut) return new Date(cand);
  }
  return null;
}

/**
 * When the assignment's next card is due, moved into the window.
 * Never sent yet = due now (or when the window opens). `once` (interval 0)
 * after its first card = null: no more reminders. Not active = null.
 * @returns {Date|null}
 */
function nextSendAt(assignment, now, s) {
  if (!assignment || assignment.status !== 'active') return null;
  const at = now || new Date();
  let base;
  if (!assignment.lastSentAt) base = at;
  else {
    const every = Number(assignment.intervalMin) || 0;
    if (every <= 0) return null;
    base = new Date(new Date(assignment.lastSentAt).getTime() + every * 60 * 1000);
  }
  return windowFrom(base, s);
}

/** Is a card due now? */
function isDue(assignment, now, s) {
  const at = now || new Date();
  const next = nextSendAt(assignment, at, s);
  return Boolean(next) && next.getTime() <= at.getTime();
}

/** The interval in the card's words (spec §5). */
function intervalWords(min) {
  const m = Math.max(0, Math.round(Number(min) || 0));
  if (m === 0) return 'once';
  if (m === 1440) return 'daily';
  if (m % 1440 === 0) return `every ${m / 1440} days`;
  if (m === 60) return 'every hour';
  if (m % 60 === 0) return `every ${m / 60} hours`;
  return `every ${m} minutes`;
}

/* ── names ─────────────────────────────────────────────────────────── */

/** A person's name from the Users sheet, else the id itself. Never throws. */
async function nameOf(userId) {
  if (!userId) return '';
  try {
    const u = await usersRepository.findByUserId(String(userId));
    if (u && u.name) return u.name;
  } catch (_) { /* fall through */ }
  return String(userId);
}

/** { id: name } for every id given. */
async function namesFor(ids) {
  const out = {};
  for (const id of new Set((ids || []).filter(Boolean).map(String))) out[id] = await nameOf(id);
  return out;
}

module.exports = {
  missing,
  leftOf,
  assign,
  stop,
  close,
  settings,
  parseSettings,
  inWindow,
  nextSendAt,
  isDue,
  intervalWords,
  lagosParts,
  nameOf,
  namesFor,
  keyOf,
  DEFAULTS,
  _internals: { readAssetStatuses, windowFrom, lagosInstant, parseDays },
};
