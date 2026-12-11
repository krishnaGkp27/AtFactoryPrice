'use strict';

require('../helpers/noNetwork');

/**
 * DRV-1 — the corners of 📥 Photos from Drive found by the review of
 * 11-Dec-2026 (specs/DRV-1_PHOTOS_FROM_DRIVE.md, "Review, 11-Dec-2026"),
 * through the REAL controller. The set-up is a copy of
 * drivePhotosDoor.test.js (a bot that refuses what Telegram refuses, a fake
 * Drive, a fake reader, real JPEGs made by sharp), but every test starts
 * from a fresh store (`reset`). Zero credentials, no network; every id,
 * name and number is made up.
 */

process.env.ADMIN_IDS = '777,778';
process.env.EMPLOYEE_IDS = '501';
delete process.env.DATABASE_URL;
delete process.env.ANTHROPIC_API_KEY;
delete process.env.OPENAI_API_KEY;

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const sharp = require('sharp');
const { createFakeBot } = require('../helpers/fakeBot');
const { createFakeSheets } = require('../helpers/fakeSheets');
const { installFakeSheets, installFakeIntent, loadController, SRC } = require('../helpers/controllerHarness');

const S = (p) => require(path.join(SRC, p));

/* ── the store ─────────────────────────────────────────────────────── */

const INV_H = ['PackageNo', 'Indent', 'CSNo', 'Design', 'Shade', 'ThanNo', 'Yards', 'Status', 'Warehouse', 'PricePerYard', 'DateReceived', 'SoldTo', 'SoldDate', 'NetMtrs', 'NetWeight', 'UpdatedAt', 'ProductType', 'bale_uid', 'addedAt', 'grn_id', 'bin_location', 'arrival_batch', 'design_category'];
const inv = (pkg, design, batch, status = 'available') => [pkg, 'IND1', '', design, '', 1, 30, status, 'Lagos', 0, '2026-12-01', '', '', '', '', '', 'fabric', `BAL-${pkg}-1`, '2026-12-01', '', '', batch, ''];
const assetsRepo = S('repositories/designAssetsRepository');
const FOLDER = 'FOLDERcornersexample0001';
const QUEUE_H = ['RequestID', 'User', 'ActionJSON', 'RiskReason', 'Status', 'CreatedAt', 'ResolvedAt', 'Approver'];
const assetRow = (design, status, batch, notes = '', uploadedAt = '2026-11-01T00:00:00Z', req = 'REQ-OLD') => [
  design, 'fabric', 2, JSON.stringify([{ n: 1, t: 'Old Black' }, { n: 2, t: 'Old Navy' }]), '', '', '', '', 'OLD_TG_FILE', status, '900', uploadedAt, req, '', notes, batch];

const fake = createFakeSheets({
  Inventory: [INV_H], DesignAssets: [assetsRepo.HEADERS], Settings: [['Key', 'Value', 'UpdatedAt']],
  ApprovalQueue: [QUEUE_H], AuditLog: [['Timestamp', 'EventType', 'Payload', 'User']],
});
installFakeSheets(fake);
installFakeIntent(() => ({ action: 'unknown', confidence: 0 }));
const controller = loadController();
S('db/postgresPool').isEnabled = () => false;
const logger = S('utils/logger');
const logs = [];
for (const k of ['error', 'warn', 'info', 'debug']) logger[k] = (...a) => { if (k === 'warn' || k === 'error') logs.push(a.join(' ')); };

const config = S('config');
const auth = S('middlewares/auth');
const users = S('repositories/usersRepository');
const USERS = [
  { user_id: '777', name: 'Admin One', role: 'admin', departments: [], department: '', status: 'active', warehouses: [] },
  { user_id: '778', name: 'Admin Two', role: 'admin', departments: [], department: '', status: 'active', warehouses: [] },
  { user_id: '779', name: 'Sheet Admin', role: 'admin', departments: [], department: '', status: 'active', warehouses: [] },
];
users.getAll = async () => USERS;
users.findByUserId = async (id) => USERS.find((u) => u.user_id === String(id)) || null;

const driveClient = S('repositories/driveClient');
const uploads = [];
let uploadGate = null;
driveClient.uploadFile = async (buf, name) => {
  uploads.push({ name, buf });
  if (uploadGate) await uploadGate;
  return { fileId: `arch_${name.length}`, webViewLink: 'https://example.invalid/archive' };
};

const sessionStore = S('utils/sessionStore');
const inventoryRepository = S('repositories/inventoryRepository');
const settingsRepository = S('repositories/settingsRepository');
const colorDetector = S('ai/colorDetector');
const driveRead = S('repositories/driveReadClient');
const queueRepo = S('repositories/approvalQueueRepository');
const approvalEvents = S('events/approvalEvents');

/* ── the fake reader and the fake Drive ────────────────────────────── */

const W = {};
let FILES = [];
const claude = { calls: [], messages: { create: async (req, opts) => {
  claude.calls.push({ req, opts });
  if (W.readerGate) await W.readerGate;
  return { content: [{ type: 'text', text: JSON.stringify(W.readerAnswer) }] };
} } };

const driveCalls = [];
const listCalls = [];
driveRead._setDriveForTest({
  files: {
    async get(params, opts) {
      driveCalls.push({ params, opts });
      const id = params.fileId;
      if (id === FOLDER) return { data: { id, name: 'Catalogue corners folder', mimeType: driveRead.FOLDER_MIME, trashed: false } };
      const f = FILES.find((x) => x.id === id);
      if (!f || W.gone.has(id)) { const e = new Error('File not found'); e.code = 404; throw e; }
      if (params.alt === 'media') {
        W.pending += 1;
        try { if (W.gate) await W.gate; } finally { W.pending -= 1; }
        if (W.media403.has(id)) {
          // The stream-shaped refusal google-auth-library hands over: no JSON body.
          const e = new Error('x');
          e.message = { readable: true, _events: {} };
          e.status = 403;
          throw e;
        }
        return { data: W.bytes[id] || W.bytes.default };
      }
      return { data: { id, size: String((W.bytes[id] || W.bytes.default).length), mimeType: f.mimeType || 'image/jpeg' } };
    },
    async list(params, opts) {
      listCalls.push({ params, opts });
      if (W.listThrows) { const e = new Error('listing refused'); e.code = 403; throw e; }
      return { data: { files: FILES.map((f) => ({ id: f.id, name: f.name, mimeType: f.mimeType || 'image/jpeg', size: String((W.bytes[f.id] || W.bytes.default).length) })) } };
    },
  },
});

/* ── the bot that refuses what Telegram refuses ────────────────────── */

function check(text, opts, isCaption) {
  const kb = JSON.parse(JSON.stringify((opts && opts.reply_markup) || {})).inline_keyboard || [];
  for (const b of kb.flat()) {
    if (typeof b.text !== 'string' || !b.text) throw new Error('ETELEGRAM: 400 Bad Request: field "text" must be of type String');
    if (b.callback_data !== undefined && Buffer.byteLength(String(b.callback_data)) > 64) throw new Error(`ETELEGRAM: 400 Bad Request: BUTTON_DATA_INVALID ${b.callback_data}`);
  }
  const t = String(text == null ? '' : text);
  if (isCaption && t.length > 1024) throw new Error('ETELEGRAM: 400 Bad Request: message caption is too long');
  if (!isCaption && t.length > 4096) throw new Error('ETELEGRAM: 400 Bad Request: message is too long');
  if (opts && opts.parse_mode === 'Markdown') {
    const bare = t.replace(/\\[_*`[]/g, '');
    for (const ch of ['*', '_', '`']) if ((bare.split(ch).length - 1) % 2) throw new Error(`ETELEGRAM: 400 Bad Request: can't parse entities (${ch})`);
  }
  if (opts && opts.parse_mode === 'HTML') {
    const bare = t.replace(/<\/?(b|i|code|pre)>/g, '').replace(/&(amp|lt|gt|quot);/g, '');
    if (/[<>]|&/.test(bare)) throw new Error('ETELEGRAM: 400 Bad Request: can\'t parse entities (HTML)');
  }
}
const bot = createFakeBot();
let failPhotos = 0;
for (const m of ['sendMessage', 'editMessageText', 'sendPhoto', 'editMessageCaption', 'editMessageReplyMarkup']) {
  const orig = bot[m].bind(bot);
  bot[m] = async (...a) => {
    if (m === 'sendMessage') check(a[1], a[2], false);
    if (m === 'editMessageText') check(a[0], a[1], false);
    if (m === 'sendPhoto') {
      check((a[2] || {}).caption, a[2], true);
      if (failPhotos > 0 && String(a[0]) === '777') { failPhotos -= 1; throw new Error('ETELEGRAM: 429 Too Many Requests: retry after 1'); }
    }
    if (m === 'editMessageCaption') check(a[0], a[1], true);
    if (m === 'editMessageReplyMarkup') check('', { reply_markup: a[0] }, false);
    return orig(...a);
  };
}

/* ── helpers ───────────────────────────────────────────────────────── */

let qid = 0;
let msgSeq = 60000;
async function tap(data, messageId, uid = '777', chat = uid) {
  const from = bot.calls.length;
  qid += 1;
  await controller.handleCallbackQuery(bot, { id: `q${qid}`, data, from: { id: uid }, message: { chat: { id: chat }, message_id: messageId } });
  return bot.calls.slice(from);
}
async function type(text, uid = '777', chat = uid) {
  const from = bot.calls.length;
  msgSeq += 1;
  await controller.handleMessage(bot, { chat: { id: chat }, from: { id: uid, first_name: 'X' }, text, message_id: msgSeq });
  return bot.calls.slice(from);
}
const session = (uid = '777') => sessionStore.get(uid);
const live = (uid = '777') => (session(uid) || {}).liveId;
const toasts = (calls) => calls.filter((c) => c.method === 'answerCallbackQuery').map((c) => (c.args.opts && c.args.opts.text) || '');
const photos = (calls, chat = '777') => calls.filter((c) => c.method === 'sendPhoto' && String(c.args.chatId) === chat);
const kbTexts = (kb) => ((kb && kb.inline_keyboard) || []).flat().map((b) => b.text);
const textsOf = (calls) => calls.filter((c) => c.method === 'sendMessage' || c.method === 'editMessageText').map((c) => c.args.text).join('\n');
const lastCaption = (uid = '777') => {
  for (let i = bot.calls.length - 1; i >= 0; i -= 1) {
    const c = bot.calls[i];
    if (c.method === 'editMessageCaption' && Number(c.args.opts.message_id) === Number(live(uid))) return { text: c.args.caption, kb: c.args.opts.reply_markup };
    if (c.method === 'sendPhoto' && String(c.args.chatId) === uid) return { text: c.args.opts.caption, kb: c.args.opts.reply_markup };
  }
  return null;
};
const queueRows = () => fake._store.get('ApprovalQueue').slice(1).map((r) => ({ id: r[0], user: r[1], aj: JSON.parse(r[2]), status: r[4] }));
const assetRows = () => fake._store.get('DesignAssets').slice(1);
const flush = () => { assetsRepo.invalidateCache(); inventoryRepository.invalidateCache(); settingsRepository.invalidateCache(); };
const until = async (cond) => { for (let i = 0; i < 400 && !cond(); i += 1) await new Promise((r) => setImmediate(r)); };
const file = (id, name, extra = {}) => ({ id, name, ...extra });

const F = {
  a1111: file('FILEcorners1111', '1111.jpg'),
  a4444: file('FILEcorners4444', '4444.jpg'),
  p1: file('FILEcorners9121a', '9121-1.jpg'),
  p2: file('FILEcorners9121b', '9121-2.jpg'),
  amb: file('FILEcornersamb01', '9121 2.jpg'),
  dash: file('FILEcornersdash1', '9121 - 2.jpg'),
  png: file('FILEcornerspng01', 'clear.png', { mimeType: 'image/png' }),
  tall: file('FILEcornerstall1', '4444.jpg'),
};

let JPEG;
const restore = [];
const patch = (obj, key, fn) => { restore.push([obj, key, obj[key]]); obj[key] = fn; };

const held = [];
/** A gate that the next reset() opens, so a failed assertion never leaves a promise hanging. */
function hold() {
  let release;
  const gate = new Promise((r) => { release = r; });
  held.push(release);
  return { gate, release };
}

function reset({ files = [F.a1111, F.a4444], assets = [], inventory = null } = {}) {
  while (held.length) held.pop()();
  while (restore.length) { const [o, k, v] = restore.pop(); o[k] = v; }
  for (const u of ['777', '778', '779']) sessionStore.clear(u);
  FILES = files;
  Object.assign(W, { readerAnswer: { shades: [{ number: 1, name: 'Black' }, { number: 2, name: 'Navy' }], confidence: 0.9 }, bytes: { default: JPEG }, gate: null, readerGate: null, pending: 0, gone: new Set(), media403: new Set(), listThrows: false });
  colorDetector._setClientsForTest({ anthropic: claude, openai: null });
  fake._store.set('Inventory', [INV_H, ...(inventory || [
    inv('100', '1111', 'Dec26'), inv('101', '4444', 'Dec26'), inv('104', '9121', 'Dec26'), inv('106', '91212', 'Dec26')])]);
  fake._store.set('DesignAssets', [assetsRepo.HEADERS, ...assets]);
  fake._store.set('ApprovalQueue', [QUEUE_H]);
  fake._store.set('Settings', [['Key', 'Value', 'UpdatedAt'], ['CATALOG_PHOTO_DRIVE_FOLDER', FOLDER, '']]);
  uploads.length = 0;
  claude.calls.length = 0;
  driveCalls.length = 0;
  listCalls.length = 0;
  logs.length = 0;
  uploadGate = null;
  failPhotos = 0;
  flush();
}

let menuMsg = 100;
async function openDoor(uid = '777') {
  menuMsg += 1;
  return tap('act:drive_photos', menuMsg, uid);
}
async function startRun(uid = '777') {
  await openDoor(uid);
  return tap('dpi:go', live(uid), uid);
}

test.before(async () => {
  JPEG = await sharp({ create: { width: 1200, height: 800, channels: 3, background: { r: 180, g: 30, b: 40 } } }).jpeg().toBuffer();
});

/* ── DRV-W1 · a raise whose queue write landed and then threw ─────── */

test('DRV-W1: the queue row landed but the raise threw → treated as raised: the row stays pending, admins told, the card says sent', async () => {
  reset();
  await startRun();
  const realAppend = queueRepo.append;
  let once = true;
  patch(queueRepo, 'append', async (rec) => { const r = await realAppend(rec); if (once) { once = false; throw new Error('timeout after the write'); } return r; });
  const card = live();
  const sent = await tap('dpi:send', card);
  const reqs = queueRows().filter((r) => r.aj.driveFileId === F.a1111.id);
  assert.equal(reqs.length, 1);
  const row = assetRows().find((r) => r[12] === reqs[0].id);
  assert.equal(row[9], 'pending', 'the picture is NOT set inactive');
  const done = sent.find((c) => c.method === 'editMessageCaption' && Number(c.args.opts.message_id) === Number(card));
  assert.match(done.args.caption, /✅ Sent for approval · R-/);
  assert.ok(photos(sent, '778').length === 1, 'the other admin got the photo');
  assert.match(photos(sent)[0].args.opts.caption, /^📷 4444/, 'the next picture');
});

test('DRV-W1: the queue row is absent after the raise threw → the row inactive, nothing sent', async () => {
  reset();
  await startRun();
  patch(queueRepo, 'append', async () => { throw new Error('queue down'); });
  await tap('dpi:send', live());
  assert.equal(queueRows().length, 0);
  const row = assetRows().find((r) => String(r[14]).startsWith(`drive:${F.a1111.id}`));
  assert.equal(row[9], 'inactive');
  assert.match(lastCaption().text, /Nothing was sent: the approval request could not be raised/);
});

test('DRV-W1: the raise threw and the queue cannot be read → the row stays, the card points to Approvals, no Send', async () => {
  reset();
  await startRun();
  const realAppend = queueRepo.append;
  patch(queueRepo, 'append', async (rec) => { await realAppend(rec); throw new Error('timeout after the write'); });
  patch(queueRepo, 'getByRequestId', async () => { throw new Error('read failed'); });
  await tap('dpi:send', live());
  const row = assetRows().find((r) => String(r[14]).startsWith(`drive:${F.a1111.id}`));
  assert.equal(row[9], 'pending', 'not deactivated');
  const cap = lastCaption();
  assert.match(cap.text, /may have been raised/);
  assert.match(cap.text, /🛂 Approvals/);
  assert.ok(!kbTexts(cap.kb).includes('✅ Send for approval'));
});

/* ── DRV-W2 · persistPending landed and then threw ────────────────── */

test('DRV-W2: a DesignAssets row that landed but threw is set inactive, so the picture can be sent again', async () => {
  reset();
  await startRun();
  const realAppend = assetsRepo.append;
  let once = true;
  patch(assetsRepo, 'append', async (rec) => { const r = await realAppend(rec); if (once) { once = false; throw new Error('timeout after the write'); } return r; });
  await tap('dpi:send', live());
  assert.match(lastCaption().text, /Nothing was sent: the photo could not be saved/);
  const rows = assetRows().filter((r) => String(r[14]).startsWith(`drive:${F.a1111.id}`));
  assert.equal(rows.length, 1);
  assert.equal(rows[0][9], 'inactive');
  await tap('dpi:send', live());
  assert.equal(queueRows().filter((r) => r.aj.driveFileId === F.a1111.id).length, 1, 'the second Send raises');
});

/* ── DRV-W3 · nobody was messaged ─────────────────────────────────── */

test('DRV-W3: notify throws, or messages nobody → the sent card says so and points to Approvals', async () => {
  reset();
  await startRun();
  patch(approvalEvents, 'notifyAdminsApprovalRequest', async () => { throw new Error('telegram down'); });
  let card = live();
  let sent = await tap('dpi:send', card);
  let done = sent.find((c) => c.method === 'editMessageCaption' && Number(c.args.opts.message_id) === Number(card));
  assert.match(done.args.caption, /No admin could be messaged/);
  assert.match(done.args.caption, /🛂 Approvals/);
  assert.ok(!/waiting for the second admin/.test(done.args.caption));
  patch(approvalEvents, 'notifyAdminsApprovalRequest', async () => ({ sent: 0, failed: 1 }));
  card = live();
  sent = await tap('dpi:send', card);
  done = sent.find((c) => c.method === 'editMessageCaption' && Number(c.args.opts.message_id) === Number(card));
  assert.match(done.args.caption, /No admin could be messaged/);
});

/* ── D1 · two admins, the same picture, the same moment ───────────── */

test('D1: two admins send the same picture at the same moment → one request; the second is told it was already sent', async () => {
  reset();
  await startRun('777');
  await startRun('778');
  const { gate, release } = hold();
  uploadGate = gate;
  const first = tap('dpi:send', live('777'), '777');
  await until(() => session('777') && session('777').sending);
  const second = tap('dpi:send', live('778'), '778');
  await settled(() => /Another admin is sending this picture right now/.test((lastCaption('778') || {}).text || ''));
  const inFlight = (lastCaption('778') || {}).text || '';
  release();
  uploadGate = null;
  await first;
  await second;
  assert.equal(queueRows().filter((r) => r.aj.driveFileId === F.a1111.id).length, 1, 'one request');
  assert.equal(assetRows().filter((r) => String(r[14]).startsWith(`drive:${F.a1111.id}`)).length, 1, 'one row');
  // Last check P8: the second admin was told at once; once the first is done the ordinary re-check answers.
  assert.match(inFlight, /Another admin is sending this picture right now\. Nothing was sent\./);
  await tap('dpi:send', live('778'), '778');
  assert.match(lastCaption('778').text, /This picture was already sent/);
  assert.equal(queueRows().filter((r) => r.aj.driveFileId === F.a1111.id).length, 1);
});

/* ── D2 · the card photo must carry the design being sent ─────────── */

test('D2: a design change whose new card Telegram refuses → no Send, the card says so, 🔄 Try again redraws it', async () => {
  reset();
  await startRun();
  assert.match(lastCaption().text, /^📷 1111/);
  await tap('dpi:dz', live());
  failPhotos = 1;
  await type('4444');
  const cap = lastCaption();
  assert.match(cap.text, /could not be redrawn/);
  assert.ok(!kbTexts(cap.kb).includes('✅ Send for approval'), 'no Send on a photo stamped with another design');
  assert.ok(kbTexts(cap.kb).includes('🔄 Try again'));
  await tap('dpi:send', live());
  assert.equal(queueRows().length, 0, 'a crafted Send writes nothing');
  const again = await tap('dpi:retry', live());
  const p = photos(again)[0];
  assert.ok(p, 'a new photo card');
  assert.match(p.args.opts.caption, /^📷 4444/);
  assert.ok(kbTexts(p.args.opts.reply_markup).includes('✅ Send for approval'));
  const newCard = live();
  await tap('dpi:send', newCard);
  const r = queueRows()[0];
  const row = assetRows().find((x) => x[12] === r.id);
  assert.equal(row[8], `sent_${newCard}_large`, 'the photo stamped with 4444');
  assert.equal(r.aj.design, '4444');
});

/* ── R1 · a slow read must not bring the session back ─────────────── */

test('R1: the admin leaves for another door during the download → the picture is dropped, the other door keeps its session', async () => {
  reset();
  await openDoor();
  const { gate, release } = hold();
  W.gate = gate;
  const go = tap('dpi:go', live());
  await until(() => W.pending > 0);
  await tap('act:upload_design_photo', 300);
  assert.equal(session().type, 'design_asset_flow');
  const from = bot.calls.length;
  release();
  W.gate = null;
  await go;
  assert.equal(session().type, 'design_asset_flow', 'not overwritten');
  assert.equal(photos(bot.calls.slice(from)).length, 0, 'no picture card after the admin left');
  sessionStore.clear('777');
});

test('R1: the admin taps Menu during the reader call → nothing is shown or saved', async () => {
  reset();
  await openDoor();
  const { gate, release } = hold();
  W.readerGate = gate;
  const go = tap('dpi:go', live());
  await until(() => claude.calls.length > 0);
  await tap('act:__back__', live() || 400);
  const from = bot.calls.length;
  release();
  W.readerGate = null;
  await go;
  assert.equal(session(), null);
  assert.equal(photos(bot.calls.slice(from)).length, 0);
});

/* ── R2 · bounded waits; Stop answered during a fetch ─────────────── */

test('R2: the reader call has a 60 s timeout and one retry; both Drive calls have a timeout', async () => {
  reset();
  await startRun();
  assert.deepEqual(claude.calls[0].opts, { timeout: 60000, maxRetries: 1 });
  const fileCalls = driveCalls.filter((c) => c.params.fileId === F.a1111.id);
  assert.equal(fileCalls.length, 2);
  for (const c of fileCalls) assert.ok(c.opts && c.opts.timeout === 60000, JSON.stringify(c.opts));
  // Last check P10: the folder listing is bounded too.
  assert.ok(listCalls.length >= 1);
  for (const c of listCalls) assert.ok(c.opts && c.opts.timeout === 60000, JSON.stringify(c.opts));
});

test('R2: ❌ Stop during a fetch is answered at once and ends the run; the late picture is dropped', async () => {
  reset();
  await openDoor();
  const { gate, release } = hold();
  W.gate = gate;
  const go = tap('dpi:go', live());
  await until(() => W.pending > 0);
  const statusId = session().statusId;
  assert.ok(statusId, 'the fetching line is the session\'s');
  let answered = false;
  const stop = tap('dpi:stop', statusId).then((c) => { answered = true; return c; });
  await until(() => answered);
  assert.ok(answered, 'Stop is answered while the picture is still being fetched');
  assert.equal(session(), null);
  const from = bot.calls.length;
  release();
  W.gate = null;
  await go;
  await stop;
  assert.equal(photos(bot.calls.slice(from)).length, 0);
});

/* ── D3 / B1 · Close or Home on an older card ─────────────────────── */

test('D3/B1: ❌ Close or 📥 on the Done card of an earlier run retires that card only; the live run is untouched', async () => {
  reset({ files: [F.a1111] });
  await startRun();
  await tap('dpi:skip', live());
  assert.equal(session(), null, 'the first run is over (its Done card stays in the chat)');
  const oldId = 5;
  await startRun();
  const card = live();
  const c1 = await tap('dpi:close', oldId);
  assert.ok(session(), 'the session lives');
  assert.equal(live(), card);
  assert.ok(!c1.some((c) => c.method === 'deleteMessage' && Number(c.args.messageId) === Number(card)), 'the live card is not deleted');
  const c2 = await tap('dpi:home', oldId);
  assert.ok(session());
  assert.equal(live(), card);
  assert.ok(!c2.some((c) => c.method === 'deleteMessage' && Number(c.args.messageId) === Number(card)));
});

/* ── D4 · the private chat only ───────────────────────────────────── */

test('D4: the door opens only in the private chat; a tap in a group is refused and strips nothing', async () => {
  reset();
  const g = await tap('act:drive_photos', 500, '777', '-100555');
  assert.match(textsOf(g), /opens in your private chat with the bot/);
  assert.equal(session(), null);
  await startRun();
  const card = live();
  const t = await tap('dpi:close', card, '778', '-100555');
  assert.match(toasts(t)[0], /private chat/);
  assert.ok(!t.some((c) => c.method === 'deleteMessage' || c.method === 'editMessageReplyMarkup'));
  assert.equal(live(), card);
});

/* ── D5 / D6 / DRV-W4 · typed steps take only their own lines ─────── */

test('DRV-W4/D6: the folder step takes only a link: "Stock 1111" and plain words go to the bot', async () => {
  reset();
  fake._store.set('Settings', [['Key', 'Value', 'UpdatedAt']]);
  flush();
  await openDoor();
  assert.equal(session().step, 'folder');
  for (const line of ['Stock 1111', 'hello there']) {
    const r = await type(line);
    assert.ok(!/Drive folder link/.test(textsOf(r)), line);
    assert.equal(session().step, 'folder');
  }
  const link = await type('https://example.com/not-a-folder');
  assert.match(textsOf(link), /That is not a Drive folder link/);
});

test('DRV-W4: a script line in the whole / fix / design step is not taken; the list is unchanged', async () => {
  reset();
  await startRun();
  const before = JSON.stringify(session().cur.shades);
  for (const [op, line] of [['whole', 'Stock 1111'], ['fix', 'Balance Abba'], ['dz', '/menu'], ['whole', 'Help']]) {
    await tap(`dpi:${op}`, live());
    const r = await type(line);
    assert.equal(JSON.stringify(session().cur.shades), before, line);
    assert.ok(!/arrived after the step was closed/.test(textsOf(r)));
    await tap('dpi:back', session().promptId);
  }
});

test('DRV-W4: a typed step is closed 10 minutes after its prompt; a later line is not taken', async () => {
  reset();
  await startRun();
  await tap('dpi:fix', live());
  session().stepAt = Date.now() - 11 * 60 * 1000;
  const before = JSON.stringify(session().cur.shades);
  await type('3:Teal');
  assert.equal(JSON.stringify(session().cur.shades), before);
  assert.equal(session().step, 'card');
});

test('D5: Skip while a typed prompt is open stores step `card` before the fetch', async () => {
  reset();
  await startRun();
  await tap('dpi:fix', live());
  const { gate, release } = hold();
  W.gate = gate;
  const skip = tap('dpi:skip', live());
  await until(() => W.pending > 0);
  assert.notEqual(session().step, 'fix', 'not a typed step during the fetch');
  const r = await type('Stock 1111');
  assert.ok(!/arrived after the step was closed/.test(textsOf(r)));
  release();
  W.gate = null;
  await skip;
});

/* ── DRV-W5 · page order warnings ─────────────────────────────────── */

test('DRV-W5: page 2 while page 1 of this folder is not sent → a warning; a higher page already waiting → a warning', async () => {
  reset({ files: [F.p1, F.p2] });
  await startRun();
  await tap('dpi:skip', live());
  let cap = lastCaption();
  assert.match(cap.text, /^📷 9121 · page 2/);
  assert.match(cap.text, /9121-1\.jpg is not sent yet: pages are shown in the order they are sent/);
  reset({ files: [F.p2], assets: [assetRow('9121', 'pending', 'Dec26', 'drive:FILEcorners9121c · 9121-3.jpg')] });
  await startRun();
  cap = lastCaption();
  assert.match(cap.text, /Page 3 of 9121 is already waiting or live for Dec26: this page will be shown after it/);
  assert.ok(kbTexts(cap.kb).includes('✅ Send for approval'), 'a warning, not a refusal');
});

/* ── D7 / B4 / R3 · one picture's failure is a picture problem ───── */

test('D7/B4: a picture gone from the folder is worded as the picture, not the folder', async () => {
  reset();
  W.gone.add(F.a1111.id);
  const r = await startRun();
  const t = textsOf(r);
  assert.match(t, /This picture is no longer in the folder, or the bot cannot open it\./);
  assert.ok(!/The folder was not found/.test(t));
});

test('R3: a 403 on the media download (a stream, no JSON body) is a quota problem, never "not shared"', async () => {
  reset();
  W.media403.add(F.a1111.id);
  const r = await startRun();
  const t = textsOf(r);
  assert.ok(!/not shared/.test(t), t);
  assert.match(t, /Google did not answer just now/);
  assert.ok(!logs.some((l) => /\[object Object\]/.test(l)), 'no stream object printed');
});

/* ── D8 / R4 · the Drive original is prepared before it is shown ──── */

test('D8/R4: a portrait phone picture (EXIF orientation 6) keeps the full size; a transparent PNG is not black', async () => {
  reset({ files: [F.tall, F.png] });
  W.bytes[F.tall.id] = await sharp({ create: { width: 2000, height: 1500, channels: 3, background: '#7080a0' } }).jpeg().withMetadata({ orientation: 6 }).toBuffer();
  W.bytes[F.png.id] = await sharp({ create: { width: 640, height: 480, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } } }).png().toBuffer();
  const r = await startRun();
  const meta = await sharp(photos(r)[0].args.photo).metadata();
  assert.deepEqual([meta.width, meta.height], [960, 1280], 'portrait at the normal size');
  await tap('dpi:send', live());
  const raw = uploads.find((u) => /_raw_/.test(u.name));
  const rawMeta = await sharp(raw.buf).metadata();
  assert.deepEqual([rawMeta.width, rawMeta.height], [960, 1280], 'stageUpload keeps it');
  const png = photos(bot.calls.slice(-40)).pop();
  const stats = await sharp(png.args.photo).stats();
  const mean = stats.channels.slice(0, 3).reduce((a, c) => a + c.mean, 0) / 3;
  assert.ok(mean > 200, `the transparent picture is white, not black (mean ${mean})`);
});

/* ── B2 · the source line after ✏️ Fix ────────────────────────────── */

test('B2/T4: with no reader the earlier photo\'s list is shown; after ✏️ Fix it still says it is from the earlier photo', async () => {
  reset({ files: [F.a4444, F.p2], assets: [assetRow('4444', 'active', 'Dec26'), assetRow('9121', 'active', 'Dec26')] });
  colorDetector._setClientsForTest({ anthropic: null, openai: null });
  await startRun();
  let cap = lastCaption();
  assert.match(cap.text, /📋 From the earlier photo of 4444 — check/);
  assert.match(cap.text, /1\. Old Black • 2\. Old Navy/);
  await tap('dpi:fix', live());
  await type('2:Teal');
  cap = lastCaption();
  assert.match(cap.text, /📋 From the earlier photo of 4444 — check/);
  assert.match(cap.text, /2\. Teal/);
  await tap('dpi:whole', live());
  await type('Red, Blue');
  assert.match(lastCaption().text, /✍️ Typed by you/);
  await tap('dpi:skip', live());
  cap = lastCaption();
  assert.match(cap.text, /^📷 9121 · page 2/);
  assert.match(cap.text, /⚠️ No shades yet/);
  assert.ok(!/Old Black/.test(cap.text), 'page 2 does not take the earlier list');
});

/* ── D9 · a name that fits two designs ────────────────────────────── */

test('D9: "9121 2.jpg" with 9121 and 91212 in stock → the design is not set and both are named; the typed design decides the page', async () => {
  reset({ files: [F.amb, F.dash] });
  await startRun();
  assert.match(lastCaption().text, /^📷 9121 · page 2 · picture 1 of 2\n📄 9121 - 2\.jpg/, '"9121 - 2.jpg" is page 2');
  await tap('dpi:skip', live());
  let cap = lastCaption();
  assert.match(cap.text, /^📷 Design not set · picture 2 of 2/);
  assert.match(cap.text, /fits two designs in stock: 91212 and 9121 page 2/);
  await tap('dpi:dz', live());
  await type('9121');
  cap = lastCaption();
  assert.match(cap.text, /^📷 9121 · page 2 · picture 2 of 2/);
  await tap('dpi:dz', live());
  await type('91212');
  cap = lastCaption();
  assert.match(cap.text, /^📷 91212 · picture 2 of 2/, 'no page for the whole-name design');
});

/* ── DRV-W6 · ADMIN_IDS alone decides ─────────────────────────────── */

test('DRV-W6: an admin by the Users sheet only is refused like anyone else', async () => {
  reset();
  const real = auth.isAdmin;
  patch(auth, 'isAdmin', (id) => String(id) === '779' || real(id));
  const r = await tap('act:drive_photos', 600, '779');
  assert.match(textsOf(r), /is for admins/);
  assert.equal(session('779'), null);
});

/* ── T1 · already sent, at Send and at the fetch ──────────────────── */

test('T1: a picture another admin sent meanwhile → Send writes nothing; a picture sent between the home card and the fetch is passed over', async () => {
  reset();
  await startRun();
  fake._store.get('DesignAssets').push(assetRow('1111', 'pending', 'Dec26', `drive:${F.a1111.id} · 1111.jpg`, '2026-12-10T00:00:00Z', 'REQ-OTHER'));
  flush();
  await tap('dpi:send', live());
  assert.equal(queueRows().length, 0);
  assert.match(lastCaption().text, /This picture was already sent/);

  reset();
  await openDoor();
  fake._store.get('DesignAssets').push(assetRow('1111', 'pending', 'Dec26', `drive:${F.a1111.id} · 1111.jpg`, '2026-12-10T00:00:00Z', 'REQ-OTHER'));
  flush();
  const go = await tap('dpi:go', live());
  assert.match(photos(go)[0].args.opts.caption, /^📷 4444 · picture 2 of 2/);
});

/* ── T3 · strict reads in the run and at Send ─────────────────────── */

test('T3: a failed DesignAssets read at the fetch → the in-run failed card; at Send → nothing sent', async () => {
  reset();
  await openDoor();
  const real = assetsRepo.getAllStrict;
  patch(assetsRepo, 'getAllStrict', async () => { throw new Error('read failed'); });
  const go = await tap('dpi:go', live());
  assert.match(textsOf(go), /The records could not be read right now/);
  const card = go.filter((c) => c.method === 'editMessageText' || c.method === 'sendMessage').pop();
  assert.deepEqual(kbTexts(card.args.opts.reply_markup), ['🔄 Try again', '❌ Stop']);
  assetsRepo.getAllStrict = real;
  await tap('dpi:retry', live());
  assert.match(lastCaption().text, /^📷 1111/);
  assetsRepo.getAllStrict = async () => { throw new Error('read failed'); };
  await tap('dpi:send', live());
  assert.equal(queueRows().length, 0);
  assert.match(lastCaption().text, /could not be read right now, so nothing was sent/);
});

/* ── T5 · the copy OpenAI is given ────────────────────────────────── */

test('T5: with OpenAI alone, the reader gets a shrunk copy with no metadata (the original carries GPS)', async () => {
  reset();
  W.bytes.default = await sharp({ create: { width: 3000, height: 2000, channels: 3, background: '#406080' } }).jpeg()
    .withExif({ IFD0: { Make: 'ExamplePhone' }, IFD3: { GPSLatitudeRef: 'N', GPSLatitude: '6/1 27/1 0/1' } }).toBuffer();
  assert.ok((await sharp(W.bytes.default).metadata()).exif, 'the test picture does carry EXIF');
  const got = [];
  colorDetector._setClientsForTest({ anthropic: null, openai: { chat: { completions: { create: async (p) => {
    got.push(p.messages[1].content.find((b) => b.type === 'image_url').image_url.url);
    return { choices: [{ message: { content: JSON.stringify(W.readerAnswer) } }] };
  } } } } });
  await startRun();
  assert.equal(got.length, 1);
  const buf = Buffer.from(got[0].split(',')[1], 'base64');
  const meta = await sharp(buf).metadata();
  assert.ok(Math.max(meta.width, meta.height) <= 1568, `${meta.width}×${meta.height}`);
  assert.equal(meta.exif, undefined, 'no EXIF');
});

/* ── T6 · cancel, the admin check, the folder listing, Send refused ─ */

test('T6: typed cancel leaves the list unchanged; a typed line from an id removed from ADMIN_IDS changes nothing', async () => {
  reset();
  await startRun();
  const before = JSON.stringify(session().cur.shades);
  await tap('dpi:whole', live());
  await type('cancel');
  assert.equal(session().step, 'card');
  assert.equal(JSON.stringify(session().cur.shades), before);
  await tap('dpi:whole', live());
  const ids = config.access.adminIds;
  const at = ids.findIndex((x) => String(x) === '777');
  ids.splice(at, 1);
  try {
    const r = await type('Red, Blue');
    assert.match(textsOf(r), /is for admins/);
  } finally { ids.splice(at, 0, '777'); }
  assert.equal(session(), null);
  assert.equal(queueRows().length, 0);
});

test('T6: a folder whose listing fails is not saved', async () => {
  reset();
  fake._store.set('Settings', [['Key', 'Value', 'UpdatedAt']]);
  flush();
  await openDoor();
  W.listThrows = true;
  await type(`https://drive.google.com/drive/folders/${FOLDER}`);
  flush();
  assert.equal((await settingsRepository.getAllStrict()).CATALOG_PHOTO_DRIVE_FOLDER, '');
});

test('T6: ✅ Send on a card that is not sendable (no shade, no container) writes nothing', async () => {
  reset();
  await startRun();
  await tap('dpi:fix', live());
  await type('-1, -2');
  assert.equal(session().cur.shades.length, 0);
  assert.ok(!kbTexts(lastCaption().kb).includes('✅ Send for approval'));
  await tap('dpi:send', live());
  assert.equal(queueRows().length, 0);
  // A container not yet chosen: a crafted ✅ Send writes nothing either.
  reset({ files: [F.a1111], inventory: [inv('100', '1111', 'Dec26'), inv('101', '1111', 'Jul26')] });
  await startRun();
  assert.match(lastCaption().text, /⚠️ Choose the container/);
  await tap('dpi:send', live());
  assert.equal(queueRows().length, 0);
  assert.equal(assetRows().length, 0);
});

/* ── Last check, 11-Dec-2026 (P2 to P11) ──────────────────────────── */

const callsSince = (from) => bot.calls.slice(from);
/** Poll for a condition (a Send runs sharp and the archive: longer than `until`'s immediates). */
const settled = async (cond) => { for (let i = 0; i < 1000 && !cond(); i += 1) await new Promise((r) => setTimeout(r, 2)); };
const fetchLineKb = (calls, id) => {
  const c = calls.filter((x) => (x.method === 'sendMessage' || x.method === 'editMessageText') && /Fetching picture/.test(x.args.text)
    && (x.method === 'editMessageText' ? Number(x.args.opts.message_id) === Number(id) : true)).pop();
  return c ? (c.args.opts.reply_markup || {}).inline_keyboard || [] : null;
};

test('P2: the fetching line carries ❌ Stop; Stop on it ends the run, the late picture is dropped, the Stopped card counts the sent', async () => {
  reset();
  await startRun();
  const { gate, release } = hold();
  W.gate = gate;
  const from = bot.calls.length;
  const send = tap('dpi:send', live());
  await settled(() => W.pending > 0);
  const statusId = session().statusId;
  assert.ok(statusId);
  const kb = fetchLineKb(callsSince(from), statusId);
  assert.deepEqual(kb.flat().map((b) => [b.text, b.callback_data]), [['❌ Stop', 'dpi:stop']]);
  let answered = false;
  const stop = tap('dpi:stop', statusId).then((c) => { answered = true; return c; });
  await until(() => answered);
  assert.ok(answered, 'answered while the picture is still being fetched');
  const stopped = await stop;
  assert.match(textsOf(stopped), /❌ Stopped · 1 sent · 0 skipped/);
  assert.equal(session(), null);
  const after = bot.calls.length;
  release();
  W.gate = null;
  await send;
  assert.equal(photos(callsSince(after)).length, 0, 'the late picture is not shown');
  assert.equal(session(), null);
});

test('P3: Stop while the could-not-be-fetched card is being drawn → the session does not come back, the card is retired', async () => {
  reset();
  W.gone.add(F.a1111.id);
  await openDoor();
  const { gate, release } = hold();
  let failedId = null;
  const realEdit = bot.editMessageText;
  patch(bot, 'editMessageText', async (text, opts) => {
    if (/could not be fetched/.test(text)) { failedId = opts.message_id; await gate; }
    return realEdit(text, opts);
  });
  const go = tap('dpi:go', live());
  await settled(() => failedId !== null);
  assert.ok(session() && session().fetching, 'the stored session is still fetching while the card is drawn');
  await tap('dpi:stop', session().statusId);
  assert.equal(session(), null);
  const from = bot.calls.length;
  release();
  await go;
  assert.equal(session(), null, 'the session is not brought back');
  assert.ok(callsSince(from).some((c) => c.method === 'deleteMessage' && Number(c.args.messageId) === Number(failedId)), 'the drawn card is retired');
});

test('P4: a plain shade list starting with a command word is the step\'s; a lone command line is still the bot\'s', async () => {
  reset();
  await startRun();
  await tap('dpi:whole', live());
  await type('Check Blue, Navy');
  assert.equal(session().step, 'card');
  assert.deepEqual(session().cur.shades, [{ number: 1, name: 'Check Blue' }, { number: 2, name: 'Navy' }]);
  await tap('dpi:whole', live());
  await type('Order Red\nNavy');
  assert.deepEqual(session().cur.shades.map((x) => x.name), ['Order Red', 'Navy']);
  // Fix: an entry with a number makes the line the step's (here refused, one entry has no number).
  await tap('dpi:fix', live());
  const r = await type('Order Red, 3:Teal');
  assert.match(textsOf(r), /“Order Red” has no shade number/);
  assert.equal(session().step, 'fix');
  await tap('dpi:back', session().promptId);
  // Lone command lines still go to the bot.
  const before = JSON.stringify(session().cur.shades);
  for (const [op, line] of [['whole', 'Check 1111'], ['fix', 'Order Red'], ['dz', 'Check 1111'], ['fix', '/menu']]) {
    await tap(`dpi:${op}`, live());
    await type(line);
    assert.equal(JSON.stringify(session().cur.shades), before, line);
    assert.equal(session().step, op === 'dz' ? 'design' : op, `${line}: the step stays open, the line was not its`);
    await tap('dpi:back', session().promptId);
  }
});

test('P5: the admin leaves while the archive copies upload → the Send is finished, the admin is told in one message, the session stays gone', async () => {
  reset();
  await startRun();
  const { gate, release } = hold();
  uploadGate = gate;
  const card = live();
  const send = tap('dpi:send', card);
  await settled(() => uploads.length > 0);
  await tap('act:__back__', card);
  assert.equal(session(), null);
  const from = bot.calls.length;
  release();
  uploadGate = null;
  await send;
  const reqs = queueRows().filter((r) => r.aj.driveFileId === F.a1111.id);
  assert.equal(reqs.length, 1, 'the request is raised');
  const row = assetRows().find((r) => r[12] === reqs[0].id);
  assert.equal(row[9], 'pending');
  const later = callsSince(from);
  assert.equal(photos(later, '778').length, 1, 'the other admin got the photo');
  const told = later.filter((c) => c.method === 'sendMessage' && String(c.args.chatId) === '777');
  assert.equal(told.length, 1, textsOf(later));
  assert.match(told[0].args.text, /1111\.jpg/);
  assert.match(told[0].args.text, /sent for approval/);
  assert.match(told[0].args.text, /R-[0-9A-F]+/i);
  assert.equal(session(), null, 'no session brought back');
  assert.equal(photos(later).length, 0, 'no next picture');
  assert.ok(!driveCalls.some((c) => c.params.fileId === F.a4444.id), 'the next picture is not fetched');
});

for (const op of ['stop', 'close']) {
  test(`P6: ${op} during a Send is answered at once; the run ends with the Stopped card after the Send`, async () => {
    reset();
    await startRun();
    const { gate, release } = hold();
    uploadGate = gate;
    const card = live();
    const send = tap('dpi:send', card);
    await settled(() => uploads.length > 0);
    let answered = false;
    const t = tap(`dpi:${op}`, card).then((c) => { answered = true; return c; });
    await until(() => answered);
    assert.ok(answered, 'answered while the Send is still running');
    assert.match(toasts(await t)[0], /stops after this picture is sent/);
    const from = bot.calls.length;
    release();
    uploadGate = null;
    await send;
    assert.equal(queueRows().filter((r) => r.aj.driveFileId === F.a1111.id).length, 1, 'the picture is sent');
    const later = callsSince(from);
    assert.match(textsOf(later), /❌ Stopped · 1 sent · 0 skipped/);
    assert.equal(photos(later).length, 0, 'no next picture');
    assert.ok(!driveCalls.some((c) => c.params.fileId === F.a4444.id), 'the next picture is not fetched');
    assert.equal(session(), null);
  });
}

test('P8: a second admin sending a picture that is in flight is answered at once and writes nothing', async () => {
  reset();
  await startRun('777');
  await startRun('778');
  const { gate, release } = hold();
  uploadGate = gate;
  const first = tap('dpi:send', live('777'), '777');
  await settled(() => uploads.length > 0);
  const n = uploads.length;
  const second = await tap('dpi:send', live('778'), '778'); // returns while the first is still held
  assert.match(lastCaption('778').text, /Another admin is sending this picture right now\. Nothing was sent\./);
  assert.ok(toasts(second).length >= 1);
  assert.equal(uploads.length, n, 'the second wrote nothing');
  assert.equal(queueRows().length, 0);
  assert.equal(session('778').sending, false);
  release();
  uploadGate = null;
  await first;
  assert.equal(queueRows().length, 1);
});

test('P10: next() stores step `card` before the fetching line is sent', async () => {
  reset();
  await startRun();
  await tap('dpi:fix', live());
  const { gate, release } = hold();
  let stepWhileSending = null;
  const realSend = bot.sendMessage;
  patch(bot, 'sendMessage', async (chat, text, opts) => {
    if (/Fetching picture/.test(text) && stepWhileSending === null) { stepWhileSending = (session() || {}).step; await gate; }
    return realSend(chat, text, opts);
  });
  const skip = tap('dpi:skip', live());
  await settled(() => stepWhileSending !== null);
  assert.equal(stepWhileSending, 'card', 'not the typed step while the next picture is fetched');
  release();
  await skip;
});

test('narrow check: ❌ Stop tapped while the fetching line itself is being drawn (▶ Start) is answered at once', async () => {
  reset();
  await openDoor();
  const home = live();
  const { gate, release } = hold();
  let drawing = false;
  const realEdit = bot.editMessageText;
  patch(bot, 'editMessageText', async (text, opts) => {
    if (/Fetching picture/.test(text) && !drawing) { drawing = true; await gate; }
    return realEdit(text, opts);
  });
  const sentIds = [];
  const realSend = bot.sendMessage;
  patch(bot, 'sendMessage', async (chat, text, opts) => { const m = await realSend(chat, text, opts); sentIds.push({ text, id: m.message_id }); return m; });
  const go = tap('dpi:go', home);
  await settled(() => drawing);
  assert.ok(session().fetching, 'the fetch is marked before its line can be tapped');
  let answered = false;
  const from = bot.calls.length;
  const stop = tap('dpi:stop', home).then((c) => { answered = true; return c; });
  await until(() => answered);
  assert.ok(answered, 'answered while the line is still being drawn');
  assert.match(textsOf(await stop), /❌ Stopped · 0 sent · 0 skipped/);
  assert.equal(session(), null);
  release();
  await go;
  assert.equal(photos(callsSince(from)).length, 0, 'no picture is shown after Stop');
  assert.equal(session(), null);
  const stoppedCard = sentIds.find((m) => /❌ Stopped/.test(m.text));
  assert.ok(stoppedCard && stoppedCard.id, 'the Stopped card is a message of its own');
  const deleted = callsSince(from).filter((c) => c.method === 'deleteMessage').map((c) => Number(c.args.messageId));
  assert.ok(deleted.includes(Number(home)), 'the fetching line (the old home card) is taken down');
  assert.ok(!deleted.includes(Number(stoppedCard.id)), 'and the Stopped card is not taken down with it');
});

test('narrow check: ❌ Stop on the next picture\'s fetching line before its id is known (after ⏭ Skip) ends the run', async () => {
  reset();
  await startRun();
  const { gate, release } = hold();
  let lineId = null;
  const realSend = bot.sendMessage;
  patch(bot, 'sendMessage', async (chat, text, opts) => {
    const m = await realSend(chat, text, opts);
    if (/Fetching picture/.test(text) && lineId === null) { lineId = m.message_id; await gate; }
    return m;
  });
  const from = bot.calls.length;
  const skip = tap('dpi:skip', live());
  await settled(() => lineId !== null);
  assert.ok(session().fetching && !session().statusId, 'marked, the line id not stored yet');
  let answered = false;
  const stop = tap('dpi:stop', lineId).then((c) => { answered = true; return c; });
  await until(() => answered);
  assert.ok(answered);
  assert.match(textsOf(await stop), /❌ Stopped · 0 sent · 1 skipped/);
  assert.equal(session(), null);
  release();
  await skip;
  assert.equal(photos(callsSince(from)).length, 0, 'the second picture is not shown');
  assert.equal(session(), null);
});

test('P11: the Drive door bounds the OpenAI fallback (60 s, one retry)', async () => {
  reset();
  const seen = [];
  colorDetector._setClientsForTest({
    anthropic: { messages: { create: async () => { throw new Error('overloaded'); } } },
    openai: { chat: { completions: { create: async (...args) => { seen.push(args); return { choices: [{ message: { content: JSON.stringify(W.readerAnswer) } }] }; } } } },
  });
  await startRun();
  assert.equal(seen.length, 1);
  assert.deepEqual(seen[0][1], { timeout: 60000, maxRetries: 1 });
});

test.after(() => {
  driveRead._setDriveForTest(null);
  colorDetector._resetClientsForTest();
  assert.equal(require('../helpers/noNetwork').uses(), 0, 'the real network was never used');
});
