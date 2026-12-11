'use strict';

require('../helpers/noNetwork');

/**
 * DRV-1 (11-Dec-2026) — 📥 Photos from Drive through the REAL controller, with
 * a bot that refuses what Telegram refuses (a button whose text is not a
 * string, callback_data over 64 bytes, a caption over 1,024, a text over
 * 4,096, unbalanced Markdown, unbalanced HTML), a fake Drive (the read
 * client's seam), a fake Claude reader, and real JPEGs made by sharp so the
 * normalising and stamping code really runs. Zero credentials, no network;
 * every id, name and number is made up.
 *
 * The tests run in order and share one store (spec §8 "Characterization").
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
const FOLDER = 'FOLDERexample0001';
const UNSHARED = 'FOLDERunsharedexample0002';
const F = {
  a1111: { id: 'FILEexample1111', name: '1111.jpg' },
  a4444: { id: 'FILEexample4444', name: '4444.jpg' },
  a5555: { id: 'FILEexample5555', name: '5555.jpg' },
  a77032: { id: 'FILEexample77032', name: '77032.jpg' },
  p1: { id: 'FILEexample9121a', name: '9121-1.jpg' },
  p2: { id: 'FILEexample9121b', name: '9121-2.jpg' },
  bad: { id: 'FILEexamplebadjp', name: 'bad.jpg' },
  heic: { id: 'FILEexampleheic1', name: 'IMG_1.heic', mimeType: 'image/heic' },
  odd: { id: 'FILEexampleodd01', name: 'odd_*[name`.jpg' },
};
const assetRow = (design, status, batch, notes = '', uploadedAt = '2026-11-01T00:00:00Z') => [
  design, 'fabric', 2, JSON.stringify([{ n: 1, t: 'Old Black' }, { n: 2, t: 'Old Navy' }]), '', '', '', '', 'OLD_TG_FILE', status, '900', uploadedAt, 'REQ-OLD', '', notes, batch];

const fake = createFakeSheets({
  Inventory: [INV_H,
    inv('100', '1111', 'Dec26'), inv('101', '4444', 'Dec26'), inv('102', '77032', 'Dec26'), inv('103', '77032', 'Jul26', 'sold'),
    inv('104', '9121', 'Dec26'), inv('105', '5555', 'Dec26')],
  DesignAssets: [assetsRepo.HEADERS,
    assetRow('4444', 'active', 'Dec26'),
    assetRow('5555', 'pending', 'Dec26', `drive:${F.a5555.id} · ${F.a5555.name}`)],
  Settings: [['Key', 'Value', 'UpdatedAt']],
  ApprovalQueue: [['RequestID', 'User', 'ActionJSON', 'RiskReason', 'Status', 'CreatedAt', 'ResolvedAt', 'Approver']],
  AuditLog: [['Timestamp', 'EventType', 'Payload', 'User']],
});
installFakeSheets(fake);
installFakeIntent(() => ({ action: 'unknown', confidence: 0 }));
const controller = loadController();
S('db/postgresPool').isEnabled = () => false;
const logger = S('utils/logger');
for (const k of ['error', 'warn', 'info', 'debug']) logger[k] = () => {};

const users = S('repositories/usersRepository');
const departments = S('repositories/departmentsRepository');
const USERS = [
  { user_id: '777', name: 'Admin One', role: 'admin', departments: [], department: '', status: 'active', warehouses: [] },
  { user_id: '778', name: 'Admin Two', role: 'admin', departments: [], department: '', status: 'active', warehouses: [] },
  { user_id: '501', name: 'Example Employee', role: 'employee', departments: ['Photo'], department: 'Photo', status: 'active', warehouses: ['Lagos'] },
];
users.getAll = async () => USERS;
users.findByUserId = async (id) => USERS.find((u) => u.user_id === String(id)) || null;
departments.findByName = async (n) => (n === 'Photo' ? { dept_name: 'Photo', status: 'active', allowed_activities: ['upload_design_photo', 'drive_photos', 'shade_photos'] } : null);

const driveClient = S('repositories/driveClient');
let uploadGate = null;
driveClient.uploadFile = async (buf, name) => {
  if (uploadGate) await uploadGate;
  return { fileId: `arch_${name.length}`, webViewLink: 'https://example.invalid/archive' };
};

const sessionStore = S('utils/sessionStore');
const inventoryRepository = S('repositories/inventoryRepository');
const settingsRepository = S('repositories/settingsRepository');
const imageOverlay = S('utils/imageOverlay');
const colorDetector = S('ai/colorDetector');
const driveRead = S('repositories/driveReadClient');
const approvalGate = S('services/approvalGate');

let stampCalls = [];
const realStamp = imageOverlay.stampDesignNumber;
imageOverlay.stampDesignNumber = async (buf, design) => { stampCalls.push(design); return realStamp(buf, design); };

/* ── the fake reader (Claude) ──────────────────────────────────────── */

let readerAnswer = { shades: [{ number: 1, name: 'Black' }, { number: 2, name: 'Navy' }], confidence: 0.9 };
const readerImages = [];
colorDetector._setClientsForTest({
  anthropic: { messages: { create: async (req) => {
    const img = req.messages[0].content.find((b) => b.type === 'image');
    readerImages.push(Buffer.from(img.source.data, 'base64'));
    return { content: [{ type: 'text', text: '```json\n' + JSON.stringify(readerAnswer) + '\n```' }] };
  } } },
  openai: null,
});

/* ── the fake Drive ────────────────────────────────────────────────── */

let BYTES;
const failing = new Set([F.bad.id]);
const listed = () => Object.values(F).map((f) => ({ id: f.id, name: f.name, mimeType: f.mimeType || 'image/jpeg', size: String(BYTES.length), modifiedTime: '2026-12-10T00:00:00Z' }))
  .concat([{ id: 'SUBfolderexample1', name: 'old', mimeType: driveRead.FOLDER_MIME }]);
driveRead._setDriveForTest({
  files: {
    async get(params) {
      const id = params.fileId;
      if (id === FOLDER) return { data: { id, name: 'Catalogue example folder', mimeType: driveRead.FOLDER_MIME, trashed: false } };
      if (id === UNSHARED) { const e = new Error('File not found'); e.code = 404; throw e; }
      const f = Object.values(F).find((x) => x.id === id);
      if (!f) { const e = new Error('File not found'); e.code = 404; throw e; }
      if (params.alt === 'media') {
        if (failing.has(id)) { const e = new Error('backend error'); e.code = 500; throw e; }
        return { data: BYTES };
      }
      return { data: { id, size: String(BYTES.length), mimeType: f.mimeType || 'image/jpeg' } };
    },
    async list(params) {
      assert.ok(params.q.includes(FOLDER), 'only the set folder is listed');
      return { data: { files: listed() } };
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
    if (/\[[^\]]*$/.test(bare)) throw new Error('ETELEGRAM: 400 Bad Request: can\'t parse entities ([)');
  }
  if (opts && opts.parse_mode === 'HTML') {
    const bare = t.replace(/<\/?(b|i|code|pre)>/g, '').replace(/&(amp|lt|gt|quot);/g, '');
    if (/[<>]|&/.test(bare)) throw new Error('ETELEGRAM: 400 Bad Request: can\'t parse entities (HTML)');
  }
}
const bot = createFakeBot();
for (const m of ['sendMessage', 'editMessageText', 'sendPhoto', 'editMessageCaption', 'editMessageReplyMarkup']) {
  const orig = bot[m].bind(bot);
  bot[m] = async (...a) => {
    if (m === 'sendMessage') check(a[1], a[2], false);
    if (m === 'editMessageText') check(a[0], a[1], false);
    if (m === 'sendPhoto') check((a[2] || {}).caption, a[2], true);
    if (m === 'editMessageCaption') check(a[0], a[1], true);
    if (m === 'editMessageReplyMarkup') check('', { reply_markup: a[0] }, false);
    return orig(...a);
  };
}

/* ── helpers ───────────────────────────────────────────────────────── */

let qid = 0;
let msgSeq = 50000;
async function tap(data, messageId, uid = '777') {
  const from = bot.calls.length;
  qid += 1;
  await controller.handleCallbackQuery(bot, { id: `q${qid}`, data, from: { id: uid }, message: { chat: { id: uid }, message_id: messageId } });
  return bot.calls.slice(from);
}
async function type(text, uid = '777') {
  const from = bot.calls.length;
  msgSeq += 1;
  await controller.handleMessage(bot, { chat: { id: uid }, from: { id: uid, first_name: 'X' }, text, message_id: msgSeq });
  return bot.calls.slice(from);
}
const session = (uid = '777') => sessionStore.get(uid);
const live = () => session().liveId;
const toasts = (calls) => calls.filter((c) => c.method === 'answerCallbackQuery').map((c) => (c.args.opts && c.args.opts.text) || '');
const photos = (calls, chat = '777') => calls.filter((c) => c.method === 'sendPhoto' && String(c.args.chatId) === chat);
const lastCaption = () => {
  for (let i = bot.calls.length - 1; i >= 0; i -= 1) {
    const c = bot.calls[i];
    if (c.method === 'editMessageCaption' && Number(c.args.opts.message_id) === Number(live())) return { text: c.args.caption, kb: c.args.opts.reply_markup };
    if (c.method === 'sendPhoto' && String(c.args.chatId) === '777') return { text: c.args.opts.caption, kb: c.args.opts.reply_markup };
  }
  return null;
};
const kbTexts = (kb) => ((kb && kb.inline_keyboard) || []).flat().map((b) => b.text);
const textsOf = (calls) => calls.filter((c) => c.method === 'sendMessage' || c.method === 'editMessageText').map((c) => c.args.text).join('\n');
const queueRows = () => fake._store.get('ApprovalQueue').slice(1).map((r) => ({ id: r[0], user: r[1], aj: JSON.parse(r[2]), status: r[4] }));
const assetRows = () => fake._store.get('DesignAssets').slice(1);
const flush = () => { assetsRepo.invalidateCache(); inventoryRepository.invalidateCache(); settingsRepository.invalidateCache(); };

test.before(async () => {
  BYTES = await sharp({ create: { width: 2400, height: 1200, channels: 3, background: { r: 180, g: 30, b: 40 } } }).jpeg().toBuffer();
});

/* ── who sees the door ─────────────────────────────────────────────── */

async function menuButtons(uid) {
  const out = [];
  const collect = (calls) => { for (const c of calls) for (const b of (((c.args.opts || {}).reply_markup || {}).inline_keyboard || []).flat()) out.push(b.callback_data); };
  collect(await type('/menu', uid));
  for (const hub of ['inventory', 'designs']) collect(await tap(`act:__hub__:${hub}`, 9, uid));
  return out;
}

test('the tile is on an admin\'s menu and on nobody else\'s, even when a department lists it', async () => {
  assert.ok((await menuButtons('777')).includes('act:drive_photos'), 'admin');
  const emp = await menuButtons('501');
  assert.ok(emp.includes('act:upload_design_photo'), 'the employee sees the upload door');
  assert.ok(!emp.includes('act:drive_photos'), 'but not Photos from Drive');
});

test('a non-admin\'s act: and dpi: taps are refused', async () => {
  const a = await tap('act:drive_photos', 11, '501');
  assert.match(textsOf(a), /📥 Photos from Drive is for admins\./);
  assert.equal(session('501'), null);
  const b = await tap('dpi:go', 12, '501');
  assert.deepEqual(toasts(b), ['Admins only.']);
});

/* ── the folder ────────────────────────────────────────────────────── */

test('no folder → the link is typed → checked before it is saved → the home card', async () => {
  const open = await tap('act:drive_photos', 20);
  assert.match(textsOf(open), /No Drive folder is set yet\.\nSend the folder's link here\./);
  assert.equal(session().step, 'folder');

  const words = await type('not a link at all');
  assert.ok(!/Drive folder link/.test(textsOf(words)), 'plain words are not the door\'s: they go to the bot');
  assert.equal(session().step, 'folder');
  const junk = await type('https://example.com/not-a-folder');
  assert.match(textsOf(junk), /That is not a Drive folder link/);
  const refused = await type(`https://drive.google.com/drive/folders/${UNSHARED}?usp=sharing`);
  assert.match(textsOf(refused), /not found, or it is not shared with the bot's Google account\. Nothing was saved\./);
  flush();
  assert.equal((await settingsRepository.getAllStrict()).CATALOG_PHOTO_DRIVE_FOLDER, '', 'an unreadable folder saves nothing');

  const ok = await type(`https://drive.google.com/drive/folders/${FOLDER}?usp=sharing`);
  flush();
  assert.equal((await settingsRepository.getAllStrict()).CATALOG_PHOTO_DRIVE_FOLDER, FOLDER);
  assert.ok(fake._store.get('AuditLog').some((r) => r[1] === 'drive_photos_folder_set'), 'audited');
  const home = textsOf(ok);
  assert.match(home, /📁 Catalogue example folder/);
  assert.match(home, /8 pictures · 1 already sent · 7 to do/);
  assert.match(home, /🤖 Reader: Claude/);
  assert.match(home, /⚠️ 1 file cannot be used: IMG_1\.heic/);
  assert.match(home, /ℹ️ 1 subfolder ignored/);
  assert.equal(session().step, 'home');
});

/* ── failed reads ──────────────────────────────────────────────────── */

test('a failed DesignAssets or stock read shows the failed-read card, never zero counts', async () => {
  const saved = assetsRepo.getAllStrict;
  assetsRepo.getAllStrict = async () => { throw new Error('read failed'); };
  try {
    const c = await tap('dpi:retry', live());
    assert.match(textsOf(c), /The records could not be read right now\. Nothing is shown rather than a wrong list\./);
    assert.ok(!/already sent/.test(textsOf(c)));
  } finally { assetsRepo.getAllStrict = saved; }
  const savedInv = inventoryRepository.getAll;
  inventoryRepository.getAll = async () => { throw new Error('read failed'); };
  try {
    const c = await tap('dpi:retry', live());
    assert.match(textsOf(c), /The records could not be read right now/);
  } finally { inventoryRepository.getAll = savedInv; }
  const back = await tap('dpi:retry', live());
  assert.match(textsOf(back), /7 to do/);
});

/* ── one picture, ✅ Send ─────────────────────────────────────────── */

let sentCard1111;
test('Start → the card of a one-page design; the reader got a shrunk copy; ✅ Send writes the existing door\'s records', async () => {
  const home = live();
  const go = await tap('dpi:go', home);
  const card = photos(go)[0];
  assert.ok(card, 'the picture is sent as a photo');
  const cap = card.args.opts.caption;
  assert.match(cap, /^📷 1111 · picture 1 of 7\n📄 1111\.jpg\n🚢 Container: Dec26\n🤖 Read by Claude — check every number and name\nShades \(2\):\n1\. Black • 2\. Navy$/);
  assert.ok(kbTexts(card.args.opts.reply_markup).includes('✅ Send for approval'));
  assert.deepEqual(stampCalls, ['1111'], 'stamped with the design');
  const meta = await sharp(readerImages[0]).metadata();
  assert.ok(Math.max(meta.width, meta.height) <= 1568, `reader copy ${meta.width}×${meta.height}`);
  assert.ok(!meta.exif, 'no metadata');
  assert.ok(go.some((c) => c.method === 'editMessageText' && /Fetching picture 1 of 7/.test(c.args.text)), 'the fetching line');

  // A double ✅ Send: the second tap, while the first is being handled, writes nothing.
  sentCard1111 = live();
  let release;
  uploadGate = new Promise((r) => { release = r; });
  const first = tap('dpi:send', sentCard1111);
  for (let i = 0; i < 200 && !(session() && session().sending); i += 1) await new Promise((r) => setImmediate(r));
  const second = await tap('dpi:send', sentCard1111);
  assert.deepEqual(toasts(second), ['Already being sent.']);
  release();
  uploadGate = null;
  const sent = await first;

  const reqs = queueRows().filter((r) => r.aj.design === '1111');
  assert.equal(reqs.length, 1, 'one request');
  const r = reqs[0];
  assert.equal(r.user, '777');
  assert.equal(r.status, 'pending');
  for (const k of ['action', 'design', 'productType', 'shadeCount', 'shades', 'shadeNames', 'labeledDriveUrl', 'uploaderUserId', 'arrivalBatch', 'catalogMode']) {
    assert.ok(k in r.aj, `actionJSON has the existing door's ${k}`);
  }
  assert.equal(r.aj.action, 'design_asset_upload');
  assert.equal(r.aj.catalogMode, 'add_page');
  assert.equal(r.aj.arrivalBatch, 'Dec26');
  assert.equal(r.aj.source, 'drive');
  assert.equal(r.aj.driveFileId, F.a1111.id);
  assert.equal(r.aj.driveFileName, '1111.jpg');
  assert.deepEqual(r.aj.shades, [{ number: 1, name: 'Black' }, { number: 2, name: 'Navy' }]);

  const row = assetRows().find((x) => x[12] === r.id);
  assert.ok(row, 'one pending DesignAssets row under the request');
  assert.equal(row[9], 'pending');
  assert.equal(row[14], `drive:${F.a1111.id} · 1111.jpg`);
  assert.equal(row[15], 'Dec26');
  assert.equal(row[8], `sent_${sentCard1111}_large`, 'the file id of the photo the admin saw');

  // The other admin got the photo and the card; the sender did not.
  assert.equal(photos(sent, '778').length, 1);
  assert.match(photos(sent, '778')[0].args.opts.caption, /1111 — preview from Drive/);
  const to778 = sent.filter((c) => c.method === 'sendMessage' && String(c.args.chatId) === '778').map((c) => c.args.text.replace(/\\/g, '')).join('\n');
  assert.match(to778, /Product photo: 1111 · Dec26 · 2 shades — from Drive \(1111\.jpg\)/);
  assert.ok(!/from Drive \(1111\.jpg\) —/.test(to778), 'no REPLACES / NEW PAGE suffix when no page is live');
  assert.ok(!sent.some((c) => String(c.args.chatId) === '777' && c.method === 'sendMessage' && /Approval required/.test(c.args.text || '')));

  // The card says where it went and lost its buttons; the next picture is shown by itself.
  const done = sent.find((c) => c.method === 'editMessageCaption' && Number(c.args.opts.message_id) === Number(sentCard1111));
  assert.match(done.args.caption, /✅ Sent for approval · R-[A-Z0-9]{4} — waiting for the second admin$/);
  assert.deepEqual(done.args.opts.reply_markup.inline_keyboard, []);
  assert.match(photos(sent)[0].args.opts.caption, /^📷 4444 · picture 2 of 7/);
});

test('an older card\'s tap is out of date and loses its buttons', async () => {
  const c = await tap('dpi:fix', sentCard1111);
  assert.deepEqual(toasts(c), ['This card is out of date.']);
  assert.ok(c.some((x) => x.method === 'editMessageReplyMarkup' && Number(x.args.opts.message_id) === Number(sentCard1111)));
});

test('a design with a live photo → the page row; ♻️ Replace → replace', async () => {
  const cap = lastCaption();
  assert.match(cap.text, /📑 4444 has 1 page live for Dec26 — this adds page 2/);
  assert.ok(kbTexts(cap.kb).includes('➕ Add as page 2 ✓'));
  await tap('dpi:md:r', live());
  const after = lastCaption();
  assert.match(after.text, /♻️ Replaces the 1 live page of 4444 \(Dec26\) when approved/);
  assert.ok(kbTexts(after.kb).includes('♻️ Replace them ✓'));
  const sent = await tap('dpi:send', live());
  const to778 = sent.filter((c) => c.method === 'sendMessage' && String(c.args.chatId) === '778').map((c) => c.args.text.replace(/\\/g, '')).join('\n');
  assert.match(to778, /Product photo: 4444 · Dec26 · 2 shades — from Drive \(4444\.jpg\) — REPLACES the live photo/, 'the second admin reads what it replaces');
  const r = queueRows().find((x) => x.aj.design === '4444');
  assert.equal(r.aj.catalogMode, 'replace');
});

test('a raise that fails after the row was written sets the row inactive and sends nothing; two pages → both add_page', async () => {
  const saved = approvalGate.raise;
  approvalGate.raise = async () => { throw new Error('queue down'); };
  try {
    await tap('dpi:send', live());
  } finally { approvalGate.raise = saved; }
  const dead = assetRows().filter((r) => r[14].startsWith(`drive:${F.p1.id}`));
  assert.equal(dead.length, 1);
  assert.equal(dead[0][9], 'inactive');
  assert.match(lastCaption().text, /Nothing was sent: the approval request could not be raised/);
  assert.ok(!queueRows().some((r) => r.aj.driveFileId === F.p1.id));

  await tap('dpi:send', live()); // a rejected (inactive) row does not count as sent
  assert.match(lastCaption().text, /^📷 9121 · page 2 · picture 4 of 7/);
  await tap('dpi:send', live());
  const pages = queueRows().filter((r) => r.aj.design === '9121');
  assert.deepEqual(pages.map((r) => [r.aj.driveFileName, r.aj.catalogMode]), [['9121-1.jpg', 'add_page'], ['9121-2.jpg', 'add_page']]);
});

test('several containers → no Send until one is picked; Change container; Generic', async () => {
  let cap = lastCaption();
  assert.match(cap.text, /^📷 77032 · picture 5 of 7/);
  assert.match(cap.text, /⚠️ Choose the container/);
  assert.ok(!kbTexts(cap.kb).includes('✅ Send for approval'));
  assert.ok(kbTexts(cap.kb).includes('🚢 Dec26') && kbTexts(cap.kb).includes('🚢 Jul26'), 'the chips are on the card');
  await tap('dpi:ct:1', live());
  cap = lastCaption();
  assert.match(cap.text, /🚢 Container: Jul26/);
  assert.ok(kbTexts(cap.kb).includes('✅ Send for approval'));
  await tap('dpi:ct', live());
  cap = lastCaption();
  assert.deepEqual(kbTexts(cap.kb), ['🚢 Dec26', '🚢 Jul26', '📋 All containers', '🌐 Generic (all containers)', '⬅ Back to the picture']);
  await tap('dpi:ct:g', live());
  cap = lastCaption();
  assert.match(cap.text, /🚢 Container: 🌐 Generic \(all containers\)/);
});

test('✏️ Fix some shades and 📝 Type the whole list, each refusal, Back; a typed line with no step waiting is not taken', async () => {
  const before = JSON.stringify(session().cur.shades);
  const loose = await type('3:Teal');
  assert.equal(JSON.stringify(session().cur.shades), before, 'no step waits: the flow does not take the line');
  assert.ok(!loose.some((c) => c.method === 'editMessageCaption'));

  await tap('dpi:fix', live());
  assert.equal(session().step, 'fix');
  const bad = await type('Teal');
  assert.match(textsOf(bad), /⚠️/);
  assert.equal(session().step, 'fix', 'the step stays');
  await type('2:Dark Green, -1');
  assert.deepEqual(session().cur.shades, [{ number: 2, name: 'Dark Green' }]);
  assert.match(lastCaption().text, /Shades \(1\):\n2\. Dark Green$/);

  await tap('dpi:whole', live());
  const mixed = await type('1:Black, Navy');
  assert.match(textsOf(mixed), /⚠️/);
  const beforeCancel = JSON.stringify(session().cur.shades);
  await type('cancel');
  assert.equal(session().step, 'card', 'cancel = back to the picture');
  assert.equal(JSON.stringify(session().cur.shades), beforeCancel, 'cancel changes nothing');
  await tap('dpi:whole', live());
  const prompt = session().promptId;
  const back = await tap('dpi:back', prompt);
  assert.ok(back.some((c) => c.method === 'deleteMessage' && Number(c.args.messageId) === Number(prompt)), 'the prompt is removed');
  assert.equal(session().step, 'card');
  await tap('dpi:whole', live());
  await type('Red, Blue, Green');
  assert.deepEqual(session().cur.shades.map((s) => s.name), ['Red', 'Blue', 'Green']);
  assert.match(lastCaption().text, /✍️ Typed by you/);

  const skip = await tap('dpi:skip', live());
  assert.match(textsOf(skip), /Picture 6 of 7 could not be fetched/);
});

test('a failed Drive download skips nothing silently: Try again and Skip', async () => {
  const card = bot.calls.filter((c) => c.method === 'editMessageText' || c.method === 'sendMessage').pop();
  assert.match(card.args.text, /⚠️ Picture 6 of 7 could not be fetched\.\n📄 bad\.jpg\nGoogle did not answer just now/);
  assert.deepEqual(kbTexts(card.args.opts.reply_markup), ['🔄 Try again', '⏭ Skip', '❌ Stop']);
  const again = await tap('dpi:retry', live());
  assert.match(textsOf(again), /Picture 6 of 7 could not be fetched/);
  stampCalls = [];
  const skip = await tap('dpi:skip', live());
  const p = photos(skip)[0];
  assert.match(p.args.opts.caption, /^📷 Design not set · picture 7 of 7\n📄 odd_\*\[name`\.jpg\n⚠️ The file name matches no design in stock — tap 🔢 Change design/);
  assert.deepEqual(stampCalls, [], 'no stamp without a design');
  assert.ok(!kbTexts(p.args.opts.reply_markup).includes('✅ Send for approval'));
});

test('a design not in stock is refused; a design in stock re-stamps the card and works out the container again', async () => {
  const old = live();
  await tap('dpi:dz', old);
  const no = await type('9999');
  assert.match(textsOf(no), /“9999” is not a design in stock/);
  assert.equal(session().step, 'design');
  const yes = await type('77 032');
  assert.equal(session().cur.design, '77032');
  assert.deepEqual(stampCalls, ['77032']);
  const card = photos(yes)[0];
  assert.match(card.args.opts.caption, /^📷 77032 · picture 7 of 7/);
  assert.match(card.args.opts.caption, /⚠️ Choose the container/);
  assert.ok(yes.some((c) => c.method === 'deleteMessage' && Number(c.args.messageId) === Number(old)), 'the old card is retired');
  assert.notEqual(live(), old);
});

test('❌ Stop ends the run and says how many were sent; the sent pictures are not offered again; Skip to the Done card', async () => {
  const stop = await tap('dpi:stop', live());
  assert.match(textsOf(stop), /❌ Stopped · 4 sent · 2 skipped/);
  assert.equal(session(), null);
  flush();
  const home = await tap('act:drive_photos', 70);
  assert.match(textsOf(home), /8 pictures · 5 already sent · 3 to do/);
  failing.delete(F.bad.id);
  await tap('dpi:go', live());
  for (let i = 0; i < 3; i += 1) {
    const s = session();
    if (!s) break;
    await tap('dpi:skip', live());
  }
  const last = bot.calls.filter((c) => c.method === 'sendMessage' || c.method === 'editMessageText').pop();
  assert.equal(last.args.text, '📥 Done · 0 sent · 3 skipped');
  assert.deepEqual(kbTexts(last.args.opts.reply_markup), ['📥 Photos from Drive', '❌ Close']);
});

test('an unreadable folder in Settings: the cannot-open card with Try again and Change folder', async () => {
  await settingsRepository.set('CATALOG_PHOTO_DRIVE_FOLDER', UNSHARED);
  const c = await tap('act:drive_photos', 80);
  assert.match(textsOf(c), /⚠️ The bot cannot open this folder\.\nThe folder was not found, or it is not shared with the bot's Google account\./);
  const kb = bot.calls.filter((x) => x.method === 'editMessageText' || x.method === 'sendMessage').pop().args.opts.reply_markup;
  assert.deepEqual(kbTexts(kb), ['🔄 Try again', '📁 Change folder', '❌ Close']);
  const close = await tap('dpi:close', live());
  assert.ok(close.some((x) => x.method === 'deleteMessage'));
  assert.equal(session(), null);
});

test('the existing 📷 Upload Product Photo door still opens its own flow, and with no reader key the reader answers nothing', async () => {
  await tap('act:upload_design_photo', 90);
  assert.equal(session().type, 'design_asset_flow');
  sessionStore.clear('777');
  colorDetector._setClientsForTest({ anthropic: null, openai: null });
  assert.equal(colorDetector.readerName(), null);
  assert.equal(await colorDetector.detectShadesFromPhoto(BYTES, 'image/jpeg'), null);
  colorDetector._resetClientsForTest();
});

test.after(() => {
  driveRead._setDriveForTest(null);
  assert.equal(require('../helpers/noNetwork').uses(), 0, 'the real network was never used');
});
