'use strict';

/**
 * STG-1 — a container waiting for approval survives a restart.
 *
 * A whole container is too large for the ApprovalQueue cell, so between
 * ✅ Submit and the second admin's ✅ Approve its rows wait outside the
 * request. They waited in a file on the bot's own disk only, and every
 * deploy replaces that disk: on 03-Dec-2026 a deploy landed while a
 * 730-bale container waited, and the Approve could only answer "re-upload".
 *
 * The same rows are now kept in Postgres as well. This file drives the real
 * controller through the strict Add Stock door with the database behind the
 * pool seam, and takes the file away the way a deploy does.
 *
 * Every bale and name below is made up.
 */

process.env.ADMIN_IDS = '777,888';
process.env.EMPLOYEE_IDS = '4242';

const fs = require('fs');
const path = require('path');
const test = require('node:test');
const assert = require('node:assert/strict');
const XLSX = require('xlsx');

const { createFakeBot } = require('../helpers/fakeBot');
const { createFakeSheets } = require('../helpers/fakeSheets');
const { installFakeSheets, installFakeIntent, loadController, SRC } = require('../helpers/controllerHarness');
const { cb } = require('../helpers/charFixture');

const A = '777'; // the admin who uploads
const B = '888'; // the second admin

const INV_HEADER = [
  'PackageNo', 'Indent', 'CSNo', 'Design', 'Shade', 'ThanNo', 'Yards', 'Status',
  'Warehouse', 'PricePerYard', 'DateReceived', 'SoldTo', 'SoldDate', 'NetMtrs',
  'NetWeight', 'UpdatedAt', 'ProductType', 'bale_uid', 'addedAt', 'grn_id',
  'bin_location', 'arrival_batch', 'design_category',
];
const stockRow = (pkg, design, warehouse) => [
  pkg, 'SA/8000', '', design, '3', 1, 30, 'available', warehouse, 0, '2026-07-27', '', '', 0, 0, '', 'fabric',
  `U-${pkg}-${warehouse}`, '2026-07-27', '', '', 'Jul26', '',
];
const BASE_STOCK = [stockRow('9001', '6000', 'Lagos'), stockRow('9002', '6000', 'IDUMOTA'), stockRow('9003', '6000', 'Kano office')];
const QUEUE_HEADER = ['RequestID', 'User', 'ActionJSON', 'RiskReason', 'Status', 'CreatedAt', 'ResolvedAt', 'Approver'];

const sheets = createFakeSheets({ Inventory: [INV_HEADER, ...BASE_STOCK] });
installFakeSheets(sheets);
installFakeIntent(() => ({ action: 'check', confidence: 0.1 }));

const telegramFiles = require(path.join(SRC, 'utils/telegramFiles'));
let FILE = Buffer.alloc(0);
telegramFiles.downloadTelegramFile = async () => ({ buffer: FILE, ext: 'xlsx', mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });

const controller = loadController();
const sessionStore = require(path.join(SRC, 'utils/sessionStore'));
const inventoryRepository = require(path.join(SRC, 'repositories/inventoryRepository'));
const settingsRepository = require(path.join(SRC, 'repositories/settingsRepository'));
const goodsReceiptsRepo = require(path.join(SRC, 'repositories/goodsReceiptsRepository'));
const pool = require(path.join(SRC, 'db/postgresPool'));

/* ── a packing list of 90 bales × 5 thans = 450 rows (above the staging line) ── */

const HEADER_1 = ['S.', 'Carton', 'BALE', null, 'CS', null, null, null, 'No of', 'No of', 'THAN', null, null, null, null, null, null, 'Net'];
const HEADER_2 = ['No.', 'No.', 'NO', 'INDENT', 'No.', 'LOT/DGN.', 'QUALITY', 'SHADE', 'COL', 'THAN', 1, 2, 3, 4, 5, 6, 7, 'Yards'];
function container() {
  const rows = [[null, null, null, null, null, 'DETAIL PACKING LIST'], ['Exporter/Shipper/Beneficiary'], ['SAMPLE MILLS PVT LTD'], [], HEADER_1, HEADER_2];
  for (let i = 0; i < 90; i += 1) {
    const r = new Array(18).fill(null);
    r[0] = i + 1; r[1] = 6001 + i; r[3] = 'SA/9003'; r[4] = i + 1; r[5] = 7003; r[6] = 'SAMPLE QUALITY'; r[7] = null; r[9] = 5;
    for (let k = 0; k < 5; k += 1) r[10 + k] = 30;
    r[17] = 150;
    rows.push(r);
  }
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(rows), 'PACKING LIST');
  return XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' });
}

/* ── the database behind the pool seam ────────────────────────────────── */

/** An in-memory `staged_uploads`. `fail` makes its queries throw; other tables answer empty. */
function memoryDb() {
  const state = { table: new Map(), fail: null, calls: [] };
  state.query = async (text, params = []) => {
    const sql = String(text).replace(/\s+/g, ' ').trim();
    if (!/staged_uploads/.test(sql)) return { rows: [], rowCount: 0 };
    state.calls.push(sql.split(' ').slice(0, 3).join(' '));
    if (state.fail) throw new Error(state.fail);
    if (sql.startsWith('INSERT INTO staged_uploads')) { state.table.set(params[0], { row_count: params[1], payload: params[2] }); return { rowCount: 1, rows: [] }; }
    if (sql.startsWith('SELECT payload FROM staged_uploads')) { const r = state.table.get(params[0]); return { rows: r ? [{ payload: r.payload }] : [] }; }
    if (sql.startsWith('DELETE FROM staged_uploads WHERE sha256')) return { rowCount: state.table.delete(params[0]) ? 1 : 0, rows: [] };
    return { rowCount: 0, rows: [] }; // the age sweep
  };
  return state;
}
const ORIG = { enabled: pool.isEnabled, query: pool.query, getPool: pool.getPool };
function useDb(db) {
  pool.isEnabled = () => Boolean(db);
  pool.query = db ? db.query : (async () => null);
  pool.getPool = () => null; // no real connection is ever opened
}
test.after(() => { pool.isEnabled = ORIG.enabled; pool.query = ORIG.query; pool.getPool = ORIG.getPool; });

/* ── driving the door ─────────────────────────────────────────────────── */

function reset() {
  sheets._store.set('Inventory', [INV_HEADER, ...BASE_STOCK]);
  sheets._store.set('Settings', [['Key', 'Value', 'UpdatedAt']]);
  sheets._store.set('ApprovalQueue', [QUEUE_HEADER]);
  sheets._store.set(goodsReceiptsRepo.SHEET, [goodsReceiptsRepo.HEADERS]);
  inventoryRepository.invalidateCache();
  settingsRepository.invalidateCache();
  sessionStore.clear(A);
  sessionStore.clear(B);
  require(path.join(SRC, 'flows/bulkReceiveFlow'))._internals.forgetSubmits();
}
const texts = (bot, to) => bot.calls
  .filter((c) => (c.method === 'sendMessage' && String(c.args.chatId) === String(to))
    || (c.method === 'editMessageText' && String(c.args.opts && c.args.opts.chat_id) === String(to)))
  .map((c) => c.args.text || '');
const tap = (bot, data, uid = A) => controller.handleCallbackQuery(bot, cb(data, uid, 1001));
const type = (bot, text, uid = A) => controller.handleMessage(bot, { from: { id: uid }, chat: { id: uid, type: 'private' }, text, message_id: 4000 });
const queue = async () => (await sheets.readRange('ApprovalQueue', 'A2:Z')).map((r) => ({ id: r[0], aj: JSON.parse(r[2]), status: r[4] }));
const stockOf = async (batch) => (await sheets.readRange('Inventory', 'A2:Z')).filter((r) => String(r[21]) === batch);

/** Tile → Strict → Lagos → the file → Submit → the label → Submit. Returns the request. */
async function submitContainer(bot) {
  await tap(bot, 'act:bulk_receive_goods');
  await tap(bot, 'bulkrcv:mode:strict');
  const idx = ((sessionStore.get(A) || {}).warehouses || []).indexOf('Lagos');
  assert.notEqual(idx, -1);
  await tap(bot, `addstock:whi:${idx}`);
  FILE = container();
  await controller.handleFileMessage(bot, { from: { id: A }, chat: { id: A }, document: { file_id: 'DOC', file_name: 'container.xlsx', file_size: FILE.length } });
  await tap(bot, 'br:submit');
  await tap(bot, 'br:ct_new');
  await type(bot, 'Dec26T');
  await tap(bot, 'br:submit');
  return (await queue()).pop();
}

test('a deploy between Submit and Approve no longer loses the container: the rows are read from the database', async () => {
  reset();
  const db = memoryDb();
  useDb(db);
  const bot = createFakeBot();
  const req = await submitContainer(bot);
  assert.deepEqual([req.aj.bales.length, req.aj.stagedCount], [0, 450]);
  assert.ok(fs.existsSync(req.aj.balesStagedPath), 'the file is written as before');
  assert.ok(db.table.has(req.aj.stagedSha256), 'and the same rows are in the database, under the request\'s fingerprint');
  assert.equal(req.aj.stagedInDb, true, 'the request says the database took the rows');
  assert.equal(JSON.parse(db.table.get(req.aj.stagedSha256).payload).length, 450);
  const submitted = texts(bot, A).filter((t) => /Submitted for 2nd admin approval/.test(t)).pop();
  assert.ok(submitted && !submitted.includes('⚠️'), 'nothing to warn about');

  // The bot is redeployed: its disk is replaced.
  fs.unlinkSync(req.aj.balesStagedPath);
  await tap(bot, `approve:${req.id}`, B);

  const added = await stockOf('Dec26T');
  assert.equal(added.length, 450, 'every than row is in the stock sheet');
  assert.equal(new Set(added.map((r) => String(r[0]))).size, 90);
  assert.ok(!texts(bot, B).some((t) => /Staged container file is gone/.test(t)));
  assert.equal((await queue()).pop().status, 'approved');
  assert.equal(db.table.has(req.aj.stagedSha256), false, 'the database copy is removed once the container is in');
});

test('with the file still there nothing changes: it is read first and the database is not asked for it', async () => {
  reset();
  const db = memoryDb();
  useDb(db);
  const bot = createFakeBot();
  const req = await submitContainer(bot);
  db.calls.length = 0;
  await tap(bot, `approve:${req.id}`, B);
  assert.equal((await stockOf('Dec26T')).length, 450);
  assert.ok(!db.calls.some((c) => c.startsWith('SELECT payload')), 'no read from the database');
  assert.equal(fs.existsSync(req.aj.balesStagedPath), false, 'the file is removed');
  assert.equal(db.table.size, 0, 'and so is the database copy');
});

test('the database cannot be asked at Approve: the admin is told to tap again, nothing is written, and the next tap lands it', async () => {
  reset();
  const db = memoryDb();
  useDb(db);
  const bot = createFakeBot();
  const req = await submitContainer(bot);
  fs.unlinkSync(req.aj.balesStagedPath);

  db.fail = 'connection terminated unexpectedly';
  await tap(bot, `approve:${req.id}`, B);
  assert.ok(texts(bot, B).some((t) => t.includes('Nothing was added: the waiting rows of this container could not be read right now (connection terminated unexpectedly).')
    && t.includes('Tap ✅ Approve again in a minute, from 🛂 Approvals.')), texts(bot, B).join('\n---\n'));
  assert.equal((await stockOf('Dec26T')).length, 0);
  assert.equal((await queue()).pop().status, 'pending', 'the request is still waiting');

  db.fail = null;
  await tap(bot, `approve:${req.id}`, B);
  assert.equal((await stockOf('Dec26T')).length, 450);
});

test('the database does not take the rows at Submit: the upload still goes through, and the uploader is told it is on the disk only', async () => {
  reset();
  const db = memoryDb();
  db.fail = 'too many clients already';
  useDb(db);
  const bot = createFakeBot();
  const req = await submitContainer(bot);
  assert.ok(req, 'the request is raised all the same');
  const submitted = texts(bot, A).filter((t) => /Submitted for 2nd admin approval/.test(t)).pop();
  assert.match(submitted, /\n⚠️ The database did not take the waiting rows: they are on the bot's disk only\. Approve before any restart\.$/);
  assert.ok(!('stagedInDb' in req.aj), 'the request is not marked: there is no copy in the database to wait for');

  // Approved in one sitting it lands from the file, as it always did.
  db.fail = null;
  await tap(bot, `approve:${req.id}`, B);
  assert.equal((await stockOf('Dec26T')).length, 450);
});

test('no database at all: exactly as before (no warning; a restart loses the rows and the Approve says so)', async () => {
  reset();
  useDb(null);
  const bot = createFakeBot();
  const req = await submitContainer(bot);
  const submitted = texts(bot, A).filter((t) => /Submitted for 2nd admin approval/.test(t)).pop();
  assert.ok(!submitted.includes('⚠️'));
  assert.ok(!('stagedInDb' in req.aj), 'the request carries the fields it always did');
  fs.unlinkSync(req.aj.balesStagedPath);
  await tap(bot, `approve:${req.id}`, B);
  assert.ok(texts(bot, B).some((t) => /Staged container file is gone \(bot restarted since submission\)\. Please re-upload the packing list and submit again\./.test(t)));
  assert.equal((await stockOf('Dec26T')).length, 0);
});

test('a request with no copy in the database (the save failed at Submit) is told to re-upload, not to tap again, when the database is down at Approve', async () => {
  reset();
  const db = memoryDb();
  db.fail = 'too many clients already';
  useDb(db);
  const bot = createFakeBot();
  const req = await submitContainer(bot);
  fs.unlinkSync(req.aj.balesStagedPath); // a deploy, and the database still cannot be asked
  await tap(bot, `approve:${req.id}`, B);
  const said = texts(bot, B);
  assert.ok(said.some((t) => /Staged container file is gone \(bot restarted since submission\)\. Please re-upload the packing list and submit again\./.test(t)), said.join('\n---\n'));
  assert.ok(!said.some((t) => /could not be read right now/.test(t)), 'no "tap again" for rows that are nowhere');
  assert.equal((await stockOf('Dec26T')).length, 0);
  assert.equal((await queue()).pop().status, 'pending');
});

test('a database that never answers does not hold the Approve or the bulk-receive lock', async () => {
  reset();
  const db = memoryDb();
  useDb(db);
  const bot = createFakeBot();
  const req = await submitContainer(bot);
  fs.unlinkSync(req.aj.balesStagedPath);

  const stagedRows = require(path.join(SRC, 'services/stagedRows'));
  const realRead = stagedRows.read;
  stagedRows.read = (aj) => realRead(aj, { waitMs: 40 }); // the production wait is 15 s
  const answering = pool.query;
  pool.query = (text, params) => (/staged_uploads/.test(String(text)) ? new Promise(() => {}) : answering(text, params));
  try {
    await tap(bot, `approve:${req.id}`, B);
  } finally {
    stagedRows.read = realRead;
    pool.query = answering;
  }
  assert.ok(texts(bot, B).some((t) => t.includes('could not be read right now (the database did not answer in 1 s).')), texts(bot, B).join('\n---\n'));
  assert.equal((await queue()).pop().status, 'pending');

  // The lock was released: the next tap, with the database answering, lands the container.
  await tap(bot, `approve:${req.id}`, B);
  assert.equal((await stockOf('Dec26T')).length, 450);
});

test('a database copy that does not match the request\'s fingerprint is never written to the stock sheet', async () => {
  reset();
  const db = memoryDb();
  useDb(db);
  const bot = createFakeBot();
  const req = await submitContainer(bot);
  fs.unlinkSync(req.aj.balesStagedPath);
  db.table.set(req.aj.stagedSha256, { row_count: 1, payload: JSON.stringify([{ packageNo: '1', thanNo: 1, design: 'X', shade: '', yards: 999 }]) });
  await tap(bot, `approve:${req.id}`, B);
  assert.ok(texts(bot, B).some((t) => /Staged container file failed integrity check\./.test(t)));
  assert.equal((await stockOf('Dec26T')).length, 0);
  assert.equal((await queue()).pop().status, 'pending');
});

test('the table is created by migration 008 and is left out of the offsite backup', () => {
  const migrations = require(path.join(SRC, 'db/migrations'));
  const ids = migrations._internals.MIGRATIONS.map((m) => m.id);
  assert.ok(ids.includes('008_staged_uploads'));
  assert.ok(!ids.some((id) => id.startsWith('006')), '006 stays reserved for WA-1');
  assert.ok(ids.indexOf('008_staged_uploads') > ids.indexOf('007_photo_work'), 'appended after the step that is already live, never inserted before it');
  assert.deepEqual(ids, [...ids].sort(), 'append-only, in order');
  const m = migrations._internals.MIGRATIONS.find((x) => x.id === '008_staged_uploads');
  assert.match(m.sql, /CREATE TABLE IF NOT EXISTS staged_uploads/);
  assert.match(m.sql, /sha256\s+TEXT PRIMARY KEY/);
  const offsiteBackup = require(path.join(SRC, 'services/offsiteBackup'));
  assert.ok(offsiteBackup._internals.EXCLUDED_TABLES.staged_uploads, 'a working copy is not a business record');
});
