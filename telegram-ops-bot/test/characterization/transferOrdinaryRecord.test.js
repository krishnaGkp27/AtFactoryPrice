'use strict';
/**
 * TRF-26 (last check) — an ORDINARY load keeps today's record, cards and
 * capacity; the few words the last check found untrue.
 *
 * Ordinary = the order carries no loose thans, the load carries no loose
 * thans, and no line was loaded beyond its order (transferUnits.ordinaryLoad).
 * Such a load, picked on the new picker (v2 picks), must leave the request's
 * record EXACTLY as the legacy dispatch leaves it, key for key, after the
 * dispatch, after a part receipt and after the closing receipt — and the same
 * Inventory cells — on the REAL stock code (inventoryRepository and
 * stockEngine over a fake sheet that refuses a cell over 50,000 characters).
 *
 * Also here: R1 (b) the size check measures only what the dispatch writes,
 * and its "about N" is a figure the same check accepts; R2 the list's text
 * line counts the load; R3 the other admins' notice says a load went beyond
 * its order; R4 the typed line prints the bale's own number; R5 an admin's
 * Approve of a package of which nothing is left names what and why.
 *
 * Zero credentials, no network; every name and number is made up.
 */
process.env.ADMIN_IDS = '777,888';
process.env.EMPLOYEE_IDS = 'dd,rr';

const path = require('path');
const test = require('node:test');
const assert = require('node:assert/strict');
const { SRC } = require('../helpers/controllerHarness');

const inventoryRepository = require(path.join(SRC, 'repositories/inventoryRepository'));
const REAL = { getAll: inventoryRepository.getAll };
const F = require('../helpers/transferLooseFixture').setup();
inventoryRepository.getAll = REAL.getAll;

const transferService = require(path.join(SRC, 'services/transferService'));
const transferUnits = require(path.join(SRC, 'services/transferUnits'));
const sheetsClient = require(path.join(SRC, 'repositories/sheetsClient'));
const telegramFiles = require(path.join(SRC, 'utils/telegramFiles'));
const driveBackup = require(path.join(SRC, 'services/vision/driveBackup'));
telegramFiles.downloadTelegramFile = async () => ({ buffer: Buffer.from('bytes'), mimeType: 'image/jpeg', ext: 'jpg' });
driveBackup.archiveFile = async () => ({ drive: { webViewLink: '' }, readableName: 'load.jpg' });

// Google refuses a cell of more than 50,000 characters: so does this sheet.
let refusedCells = 0;
const realUpdateRange = sheetsClient.updateRange;
sheetsClient.updateRange = async (sheet, range, values) => {
  for (const r of values || []) for (const v of r || []) {
    if (String(v).length > 50000) { refusedCells += 1; throw new Error('Your input contains more than the maximum of 50000 characters in a single cell.'); }
  }
  return realUpdateRange(sheet, range, values);
};

const LEFT_ON = '2026-12-10';

/* ── the sheet ─────────────────────────────────────────────────────────── */

function writeSheet() {
  const rows = F.STORE.map((o) => {
    const r = new Array(23).fill('');
    r[0] = o.packageNo; r[3] = o.design; r[4] = o.shade; r[5] = o.thanNo; r[6] = o.yards; r[7] = o.status;
    r[8] = o.warehouse; r[10] = '2026-01-01'; r[17] = o.baleUid; r[18] = '2026-01-01'; r[21] = o.arrivalBatch;
    return r;
  });
  F.fakeSheets._store.set('Inventory', [inventoryRepository.HEADERS, ...rows]);
  inventoryRepository.invalidateCache();
}
function cells() {
  const out = {};
  for (const r of F.fakeSheets._store.get('Inventory').slice(1)) out[r[17]] = { pkg: String(r[0]), than: String(r[5]), status: String(r[7]), wh: String(r[8]) };
  return out;
}
/** The fixture's store with only the complete bales (8801, 8802 Gray; 8830, 8831 shade 9) and Lagos' 900. */
function completeOnly(opts) {
  F.reset(opts);
  const keep = new Set(['8801', '8802', '8830', '8831', '900']);
  for (let i = F.STORE.length - 1; i >= 0; i -= 1) if (!keep.has(F.STORE[i].packageNo)) F.STORE.splice(i, 1);
  writeSheet();
}
/** `n` complete bales of 5 thans of one design in Kano office, with ids of real length. */
function bigStore(lines, perLine, thans = 5) {
  F.reset();
  F.STORE.length = 0;
  let seq = 1;
  let num = 30000;
  const out = [];
  for (let i = 0; i < lines; i += 1) {
    const design = `9${String(100 + i)}`;
    const nums = [];
    for (let k = 0; k < perLine; k += 1) {
      num += 1;
      nums.push(String(num));
      for (let t = 1; t <= thans; t += 1) {
        seq += 1;
        F.STORE.push({ rowIndex: seq, baleUid: `BAL-20261219-${num}-${((num * 31 + t * 7919) % 65536).toString(16).padStart(4, '0')}`, packageNo: String(num), thanNo: String(t), design, shade: '3', warehouse: 'Kano office', status: 'available', arrivalBatch: 'Dec26', productType: 'fabric', yards: 30, pricePerYard: 0 });
      }
    }
    out.push({ design, nums });
  }
  writeSheet();
  return out;
}

const row = (id) => F.approvalQueueRepository.getByRequestId(id);

/** A record with what may differ between two runs taken out: the mark, ids and clocks. */
function plainRecord(aj) {
  const iso = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}/;
  const walk = (v) => {
    if (Array.isArray(v)) return v.map(walk);
    if (v && typeof v === 'object') {
      const o = {};
      for (const k of Object.keys(v).sort()) {
        if (k === 'unitMode' || k === 'idemKey' || k === 'loadKey') continue;
        o[k] = walk(v[k]);
      }
      return o;
    }
    if (typeof v === 'string' && iso.test(v)) return 'TIME';
    return v;
  };
  return walk(aj);
}

async function raise(lines, on, extra = {}) {
  const made = await transferService.createTransferRequest({
    from: 'Kano office', to: 'Lagos', lines: lines.map((l) => ({ ...l })), requestedBy: 'dd', dispatcher: 'dd', receiver: 'rr',
    purpose: { code: 'stock' }, ...(on ? { unitMode: 'bt' } : {}), ...extra,
  });
  return made.requestId;
}
/** The same picks, as the new picker hands them (v2) and as the legacy picker does (numbers per line). */
const picksOf = (perLine, on) => (on
  ? { v: 2, lines: perLine.map((ns) => ({ b: ns.map((n) => ({ n, c: 'Dec26' })) })) }
  : perLine.map((ns) => [...ns]));

/**
 * One ordinary load carried through: dispatched (parked by the warehouse
 * person and approved, or an admin's own dispatch), one bale received, the
 * rest received. The record and the cells after each step.
 */
async function carry(on, { direct = false } = {}) {
  completeOnly();
  const lines = [{ design: '9031-C', shade: '3', qty: 1 }, { design: '9043-B', shade: '9', qty: 2 }];
  const id = await raise(lines, on);
  const picks = picksOf([['8801'], ['8830', '8831']], on);
  if (direct) {
    const res = await transferService.dispatch(id, '777', picks, { leftOn: LEFT_ON });
    assert.equal(res.ok, true, res.message);
  } else {
    const sub = await transferService.submitForAdminReview(id, 'dd', picks, { leftOn: LEFT_ON });
    assert.equal(sub.ok, true, sub.message);
    const res = await transferService.approveDispatch(id, '777');
    assert.equal(res.ok, true, res.message);
  }
  const out = { records: [], cells: [] };
  const snap = async () => { const r = await row(id); out.records.push({ status: r.status, aj: plainRecord(r.actionJSON) }); out.cells.push(cells()); };
  await snap();
  const part = await transferService.confirmReceipt(id, 'rr', { bales: ['8830'] });
  assert.equal(part.ok, true, part.message);
  await snap();
  const rest = await transferService.confirmReceipt(id, 'rr');
  assert.equal(rest.ok, true, rest.message);
  await snap();
  return out;
}

test('R1 (a) — an ordinary load parked by the warehouse person and approved: the record after dispatch, part receipt and closing receipt is the legacy record, key for key, and the cells are the same', async () => {
  const on = await carry(true);
  const off = await carry(false);
  assert.equal(on.records.length, 3);
  on.records.forEach((r, k) => assert.deepEqual(r, off.records[k], `the record after step ${k + 1}`));
  on.cells.forEach((c, k) => assert.deepEqual(c, off.cells[k], `the cells after step ${k + 1}`));
  const first = on.records[0].aj;
  for (const k of ['units', 'openedBales', 'differs']) assert.equal(first[k], undefined, `no ${k} on an ordinary record`);
  for (const d of first.dispatched) assert.deepEqual(Object.keys(d).sort(), ['bales', 'design', 'requested', 'sent', 'shade']);
  assert.equal(on.records[2].status, 'approved');
});

test('R1 (a) — an ordinary load dispatched by an admin at once: the same record and cells as the legacy dispatch', async () => {
  const on = await carry(true, { direct: true });
  const off = await carry(false, { direct: true });
  on.records.forEach((r, k) => assert.deepEqual(r, off.records[k], `the record after step ${k + 1}`));
  on.cells.forEach((c, k) => assert.deepEqual(c, off.cells[k], `the cells after step ${k + 1}`));
});

test('R1 (a) — the parked package of an ordinary load keeps the legacy fields in today\'s shape, plus its mode and compact v2 picks', async () => {
  completeOnly();
  const id = await raise([{ design: '9031-C', shade: '3', qty: 1 }, { design: '9043-B', shade: '9', qty: 2 }], true);
  const sub = await transferService.submitForAdminReview(id, 'dd', picksOf([['8801'], ['8830', '8831']], true), { leftOn: LEFT_ON });
  assert.equal(sub.ok, true);
  const pd = (await row(id)).actionJSON.pendingDispatch;
  assert.equal(pd.mode, 'bt');
  assert.ok(transferUnits.isV2Picks(pd.picks), 'the v2 picks, for a whole-bale-safe replay');
  assert.deepEqual(pd.bales, ['8801', '8830', '8831']);
  assert.deepEqual(pd.dispatched, [
    { design: '9031-C', shade: '3', requested: 1, sent: 1, bales: ['8801'] },
    { design: '9043-B', shade: '9', requested: 2, sent: 2, bales: ['8830', '8831'] },
  ]);
  for (const k of ['openedBales', 'units', 'differs']) assert.equal(pd[k], undefined, `no ${k}`);
  // The compact picks name each bale once, with its container once a line.
  assert.ok(JSON.stringify(pd.picks).length < JSON.stringify(picksOf([['8801'], ['8830', '8831']], true)).length, 'stored more compactly than the picker hands them');
});

test('R1 (a) — the admins\' approval card of an ordinary package is today\'s card: same words and buttons as with the feature off, no view row', async () => {
  const cardOf = async (on) => {
    completeOnly({ loose: on });
    const id = await raise([{ design: '9031-C', shade: '3', qty: 1 }, { design: '9043-B', shade: '9', qty: 2 }], on);
    await transferService.submitForAdminReview(id, 'dd', picksOf([['8801'], ['8830', '8831']], on), { leftOn: LEFT_ON });
    const r = await row(id);
    const card = await F.transferFlow._internals.buildAdminReviewCard(id, r);
    const norm = (s) => String(s).replace(new RegExp(id, 'g'), 'ID').replace(/\d{2}[A-Z][a-z]{2}·\d{2}/g, 'REF').replace(/:[0-9a-z]{6,}$/, ':TOK');
    return { text: norm(card.text), kb: card.kb.inline_keyboard.map((rw) => rw.map((b) => `${b.text}|${norm(b.callback_data)}`)) };
  };
  const on = await cardOf(true);
  const off = await cardOf(false);
  assert.ok(!on.kb.flat().some((b) => /trf:vw:/.test(b)), `no view row: ${JSON.stringify(on.kb)}`);
  assert.deepEqual(on, off);
});

/* ── R1 (b) — the size check measures only what the dispatch writes ──────── */

test('R1 (b) — an ordinary load of 200 bales (1,000 thans, ids of real length) that the legacy dispatch carries is carried with the feature on: same record', async () => {
  const runOnce = async (on) => {
    refusedCells = 0;
    const lines = bigStore(1, 200);
    const id = await raise([{ design: lines[0].design, shade: '3', qty: 200 }], on);
    const res = await transferService.dispatch(id, '777', picksOf([lines[0].nums], on), { leftOn: LEFT_ON });
    return { res, aj: plainRecord((await row(id)).actionJSON), refused: refusedCells };
  };
  const off = await runOnce(false);
  const on = await runOnce(true);
  assert.equal(off.res.ok, true, off.res.message);
  assert.equal(on.res.ok, true, on.res.message);
  assert.equal(on.refused, 0);
  assert.deepEqual(on.aj, off.aj);
});

test('R1 (b) — a load too large for the cell is refused before anything is written, and the "about N" it names is a load the same check accepts', async () => {
  // One line of loose thans: 1,200 thans of opened bales (3 left of 5).
  const looseRun = async (perBale, bales, take = null) => {
    F.reset();
    F.STORE.length = 0;
    let seq = 1;
    const rows = [];
    for (let k = 0; k < bales; k += 1) {
      const num = 40000 + k;
      for (let t = 1; t <= 5; t += 1) {
        seq += 1;
        const r = { rowIndex: seq, baleUid: `BAL-20261219-${num}-${((num * 31 + t * 7919) % 65536).toString(16).padStart(4, '0')}`, packageNo: String(num), thanNo: String(t), design: '9500', shade: '3', warehouse: 'Kano office', status: t <= 5 - perBale ? 'sold' : 'available', arrivalBatch: 'Dec26', productType: 'fabric', yards: 30, pricePerYard: 0 };
        F.STORE.push(r);
        if (r.status === 'available') rows.push(r);
      }
    }
    writeSheet();
    const pick = take == null ? rows : rows.slice(0, take);
    const id = await raise([{ design: '9500', shade: '3', qty: 0, thans: pick.length }], true);
    const picks = { v: 2, lines: [{ t: pick.map((r) => ({ u: r.baleUid, n: r.packageNo })) }] };
    const before = JSON.stringify(cells());
    refusedCells = 0;
    const res = await transferService.submitForAdminReview(id, 'dd', picks, { leftOn: LEFT_ON });
    return { res, id, unchanged: before === JSON.stringify(cells()), aj: (await row(id)).actionJSON };
  };
  const big = await looseRun(3, 400); // 1,200 loose thans
  assert.equal(big.res.ok, false);
  assert.equal(big.res.tooLarge, true);
  assert.equal(big.aj.stage, 'requested', 'nothing parked');
  assert.ok(big.unchanged, 'nothing moved');
  assert.equal(refusedCells, 0, 'no write was refused by the sheet: the check came first');
  const m = /Send at most about (\d+) loose thans/.exec(big.res.message);
  assert.ok(m, big.res.message);
  const fit = Number(m[1]);
  assert.ok(fit > 0 && fit < 1200);
  const ok = await looseRun(3, 400, fit);
  assert.equal(ok.res.ok, true, `about ${fit} is accepted by the same check: ${ok.res.message}`);
});

/* ── R2, R3 — a load of complete bales beyond its order, on the lists and the notices ── */

test('R2 + R3 — a load of complete bales beyond its order: the list\'s text line counts the load, the other admins\' notice says it went beyond the order', async () => {
  completeOnly();
  F.SETTINGS.TRANSFER_RECEIPT_REVIEW = '0';
  const id = await raise([{ design: '9043-B', shade: '9', qty: 1 }], true);
  const sub = await transferService.submitForAdminReview(id, 'dd', picksOf([['8830', '8831']], true), { leftOn: LEFT_ON });
  assert.equal(sub.ok, true, sub.message);
  const bot = F.newBot();
  const r = await row(id);
  await F.tapper(bot, '777')(`trf:adok:${id}:${(Date.parse(r.actionJSON.pendingDispatch.submittedAt) || 0).toString(36)}`);
  assert.equal((await row(id)).actionJSON.stage, 'in_transit');
  const notice = F.sentTo(bot, '888').map((c) => F.visible(c)).find((t) => /approved & dispatched/.test(t));
  assert.ok(notice, 'the other admin got the notice');
  assert.match(notice, /⚠️ sent 2B of 1B ordered/, notice);
  await F.tapper(bot, '888')('trf:list');
  const list = F.visible(F.screen(bot, '888'));
  assert.match(list, /2B · 9043-B/, list);
  assert.doesNotMatch(list, /1 bale\(s\) · 9043-B/);
  F.checkKeyboards(bot);
});

/* ── R4 — the typed line prints the bale's own number ──────────────────── */

test('R4 — the typed line with the feature on: "Bales:" prints the bale a typed number stands for, as with the feature off', async () => {
  const cardOf = async (loose, text) => {
    F.reset({ loose });
    writeSheet();
    const bot = F.newBot();
    await F.transferFlow.startFromText(bot, 'dd', 'dd', text);
    return F.visible(F.screen(bot, 'dd'));
  };
  const on = await cardOf(true, 'Transfer 2 to lagos');
  const off = await cardOf(false, 'Transfer 2 to lagos');
  assert.match(off, /📦 Bales: 8802\n/);
  assert.match(on, /📦 Bales: 8802\n/, on);
});

test('R4 — a number read by its last digits that is a bale already typed is worded as what it is, not "the same bale"', async () => {
  F.reset({ loose: true });
  writeSheet();
  const bot = F.newBot();
  await F.transferFlow.startFromText(bot, 'dd', 'dd', 'Transfer 8801, 1 to lagos');
  const card = F.visible(F.screen(bot, 'dd'));
  assert.match(card, /📦 Bales: 8801\n/, card);
  assert.doesNotMatch(card, /1 is the same bale as 8801/);
  assert.match(card, /ℹ️ 1 was read as bale 8801, already in this transfer/, card);
});

/* ── R5 — nothing of a parked package is left ──────────────────────────── */

test('R5 — an admin approves a package of which everything was sold since: the answer names what is gone and why; the package stays, nothing moves', async () => {
  F.reset();
  writeSheet();
  const id = await raise([
    { design: '9031-C', shade: '3', qty: 2, thans: 6, shadeName: 'Gray' },
  ], true);
  const bot = F.newBot();
  const tap = F.tapper(bot, 'dd');
  await tap(`trf:acc:${id}`);
  for (const d of ['trf:bl:c:0', 'trf:bl:la']) await tap(d);
  await tap('trf:bl:go');
  await F.controller.handleFileMessage(bot, { chat: { id: 'dd' }, from: { id: 'dd', first_name: 'dd' }, photo: [{ file_id: 'F-dd' }] });
  let r = await row(id);
  assert.equal(r.actionJSON.stage, 'admin_review');
  // Everything of the package is sold since.
  for (const x of F.fakeSheets._store.get('Inventory').slice(1)) if (['8801', '8803', '8810'].includes(String(x[0]))) x[7] = 'sold';
  inventoryRepository.invalidateCache();
  const before = JSON.stringify(cells());
  const adm = F.newBot();
  await F.tapper(adm, '777')(`trf:adok:${id}:${(Date.parse(r.actionJSON.pendingDispatch.submittedAt) || 0).toString(36)}`);
  r = await row(id);
  assert.equal(r.actionJSON.stage, 'admin_review', 'the package stays');
  assert.equal(JSON.stringify(cells()), before, 'nothing moved');
  const answers = adm.calls.filter((c) => c.method === 'answerCallbackQuery').map((c) => String(((c.args || {}).opts || {}).text || ''));
  const msgs = adm.calls.filter((c) => c.method === 'sendMessage').map((c) => String(c.args.text || ''));
  const said = [...answers, ...msgs].join('\n');
  assert.doesNotMatch(said, /Every parked bale was taken by another transaction/, said);
  // Final check — a bale sold whole is gone (nothing of it is left in the store), not "no longer complete".
  assert.match(said, /not recorded: 8801 \(gone\)/, said);
  assert.match(said, /not recorded: 8803 · 4t \(gone\)/, said);
  assert.match(said, /Send back/, said);
});

test('R1 (a) — an ordinary package the approval trims (a bale opened since): recorded as the legacy dispatch records it, and the answer still says what was left out and why', async () => {
  completeOnly();
  const id = await raise([{ design: '9043-B', shade: '9', qty: 2 }], true);
  const sub = await transferService.submitForAdminReview(id, 'dd', picksOf([['8830', '8831']], true), { leftOn: LEFT_ON });
  assert.equal(sub.ok, true);
  // One than of 8831 is sold since: it is no longer a complete bale.
  const sheet = F.fakeSheets._store.get('Inventory');
  sheet.find((x, i) => i > 0 && String(x[0]) === '8831')[7] = 'sold';
  inventoryRepository.invalidateCache();
  const r0 = await row(id);
  const bot = F.newBot();
  await F.tapper(bot, '777')(`trf:adok:${id}:${(Date.parse(r0.actionJSON.pendingDispatch.submittedAt) || 0).toString(36)}`);
  const aj = (await row(id)).actionJSON;
  assert.equal(aj.stage, 'in_transit');
  assert.deepEqual(aj.bales, ['8830']);
  assert.equal(aj.units, undefined, 'the legacy record');
  assert.deepEqual(aj.dispatched, [{ design: '9043-B', shade: '9', requested: 2, sent: 1, bales: ['8830'] }]);
  assert.equal(aj.short, true);
  const answer = F.visible(bot.callsTo('editMessageText').at(-1));
  assert.match(answer, /approved by you, dispatched\n.*· 1 bale\(s\)\n/, answer);
  assert.match(answer, /🚫 not recorded: 8831 \(no longer complete\)\. It is not on this transfer: take it off the truck, or send its thans in a new transfer as loose thans\./, answer);
  assert.doesNotMatch(answer, /taken by another transaction/);
  const toDispatcher = F.sentTo(bot, 'dd').map((c) => F.visible(c)).find((t) => /the goods are now in transit/.test(t));
  assert.match(toDispatcher, /🚫 not recorded: 8831 \(no longer complete\)/, toDispatcher);
  F.checkKeyboards(bot);
});
