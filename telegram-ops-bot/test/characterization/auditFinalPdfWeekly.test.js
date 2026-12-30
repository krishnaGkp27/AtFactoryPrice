'use strict';

/**
 * AUD-P1 — the weekly rule and the morning check, on the real code: the
 * first day, EVERY WEEK (a store at 100% is asked on its day whether or not
 * anything was counted since), the reminder, the admins' notice after three
 * days, ✖ Close without a PDF, and the request the bot closes by itself.
 *
 * Every scenario writes its past straight onto the StockTakes sheet,
 * counted back from the Lagos day the suite runs on, and every day of the
 * week is made a working day: no assertion depends on the weekday.
 */

process.env.ADMIN_IDS = '777,888';
process.env.EMPLOYEE_IDS = '4242,4343';

const test = require('node:test');
const assert = require('node:assert/strict');
const { setup } = require('../helpers/auditPdfFixture');

const NAMES = { 4242: 'Yarima', 4343: 'Abdul', 777: 'Musa', 888: 'Krishna' };
const STOCK = [
  { packageNo: 'K1', design: '9006', shade: '1', warehouse: 'Kano office', status: 'available', yards: 30 },
  { packageNo: 'K1', design: '9006', shade: '1', warehouse: 'Kano office', status: 'available', yards: 30 },
  { packageNo: 'K2', design: '9018', shade: '2', warehouse: 'Kano office', status: 'available', yards: 30 },
  { packageNo: 'K2', design: '9018', shade: '2', warehouse: 'Kano office', status: 'sold', yards: 30, soldTo: 'X' },
  { packageNo: 'L1', design: '44200', shade: '1', warehouse: 'IDUMOTA', status: 'available', yards: 150 },
];
const w = setup({ names: NAMES, stock: STOCK });
const { finalPdf, cards, reminder, fmtDate } = w;
w.setting('ATTENDANCE_WORKING_DAYS', 'Mon,Tue,Wed,Thu,Fri,Sat,Sun');

const KANO = 'Kano office';
const TAG = finalPdf.storeTag(KANO);
/** The instant of the morning check: today at a Lagos hour. */
const morning = (hour = 10) => new Date(`${w.dayAgo(0)}T${String(hour).padStart(2, '0')}:00:00+01:00`);
const dMon = (iso) => cards.dayMon(iso);

/** Kano office counted and matching: 9006 by `a` and 9018 by `b`, `days` and `days2` ago. */
function kanoCounted({ days = 6, by = '4242', days2 = days, by2 = by } = {}) {
  w.seed({ warehouse: KANO, location: 'Kano', design: '9006', sheet_bales: 1, sheet_bundles: 0, counted_bales: 1, counted_bundles: 0, auditor: by, at: w.ago(days, 10) });
  w.seed({ warehouse: KANO, location: 'Kano', design: '9018', sheet_bales: 0, sheet_bundles: 1, counted_bales: 0, counted_bundles: 1, auditor: by2, at: w.ago(days2, 11) });
}
const request = (days, ask = '4242', o = {}) => w.seed({ warehouse: KANO, location: 'Kano', result: 'pdf_requested', auditor: 'auto', at: w.ago(days, 9), note: { pdf: 1, ask, n: 2 }, ...o });
const submission = (days, by = '4242', reqId = 'r', o = {}) => w.seed({
  warehouse: KANO, location: 'Kano', result: 'pdf_submitted', auditor: by, at: w.ago(days, 16),
  note: { pdf: 1, req: reqId, files: [{ id: 'OLD', u: 'U-OLD', name: 'old.pdf', size: 10 }], rows: [] }, ...o,
});
const cardsTo = (bot, uid) => bot.to(uid).filter((c) => /final step/.test(c.args.text || ''));

test('the first day: a store at 100% with a recent count is asked; one counted long ago is not', async () => {
  w.wipe();
  kanoCounted({ days: 6, by: '4242', days2: 5, by2: '4343' });
  // IDUMOTA was counted 20 days ago and still matches
  w.seed({ warehouse: 'IDUMOTA', location: 'Lagos', design: '44200', sheet_bales: 1, sheet_bundles: 0, counted_bales: 1, counted_bundles: 0, auditor: '4242', at: w.ago(20) });
  const bot = w.makeBot();
  const out = await reminder.tick(bot, { now: morning() });
  assert.equal(out.ran, true);
  assert.equal(out.opened, 1);
  assert.equal(out.reminded, 0, 'a request opened in this run is not asked twice');

  const rows = await w.pdfRows(KANO);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].auditor, 'auto');
  assert.deepEqual(finalPdf.noteOf(rows[0]), { pdf: 1, ask: '4343', n: 2, from: w.dayAgo(6), to: w.dayAgo(5) });
  assert.equal((await w.pdfRows('IDUMOTA')).length, 0, 'counted 20 days ago: not asked');

  // the person who sent the newest count is asked; the other counter and the admins hear nothing
  const got = cardsTo(bot, '4343');
  assert.equal(got.length, 1);
  assert.equal(got[0].args.text, `📎 Kano office · final step\nAll 2 designs reconciled · asked ${fmtDate(w.dayAgo(0))}\n\nSend one PDF with the pictures of the goods in the store.`);
  for (const uid of ['4242', '777', '888']) assert.equal(bot.to(uid).length, 0, `nothing to ${uid}`);

  // once a day
  const again = await reminder.tick(w.makeBot(), { now: morning(11) });
  assert.equal(again.skipped, 'done');
  // the other person who counted may send it too; a stale store says what it needs
  const other = w.makeBot();
  await w.openStore(other, '4242', KANO);
  assert.match(other.last('4242').text, /📎 Final step: send the PDF/);
  const idu = w.makeBot();
  await w.openStore(idu, '4242', 'IDUMOTA');
  assert.match(idu.last('4242').text, /Reconciled 1\/1 designs\n📎 Next PDF: count a design again\n/);
});

test('inside the week nothing new is asked, whatever is counted', async () => {
  w.wipe();
  kanoCounted({ days: 4 });
  const r = request(3);
  submission(3, '4242', r);
  // a design is counted again today: a new count after the PDF
  w.seed({ warehouse: KANO, design: '9006', sheet_bales: 1, sheet_bundles: 0, counted_bales: 1, counted_bundles: 0, auditor: '4343', at: w.ago(0, 8) });
  const bot = w.makeBot();
  const out = await reminder.tick(bot, { now: morning() });
  assert.equal(out.ran, true);
  assert.deepEqual([out.opened, out.reminded, out.told, out.closed], [0, 0, 0, 0]);
  assert.equal((await w.pdfRows(KANO)).length, 2);
  assert.equal(bot.calls.filter((c) => c.method === 'sendMessage').length, 0);
  // the count's own check opens nothing either
  assert.equal((await w.flow.afterCount(bot, { warehouse: KANO, by: '4343' })), null);
  assert.equal((await w.pdfRows(KANO)).length, 2);
  // the checklist says until when
  const list = w.makeBot();
  await w.openStore(list, '4343', KANO);
  assert.match(list.last('4343').text, new RegExp(`📎 Final PDF: ${fmtDate.short(w.dayAgo(3))} · Yarima · 1 file · no new request before ${dMon(w.dayAgo(-4))}`));
});

test('EVERY WEEK: on its day a store at 100% is asked though nothing was counted since the last PDF', async () => {
  w.wipe();
  kanoCounted({ days: 30, by: '4343', days2: 29, by2: '4242' }); // old counts, still matching
  const r = request(7, '4242');
  submission(7, '4242', r);
  const bot = w.makeBot();
  const out = await reminder.tick(bot, { now: morning() });
  assert.equal(out.opened, 1);
  const rows = await w.pdfRows(KANO);
  assert.deepEqual(rows.map((x) => x.result), ['pdf_requested', 'pdf_submitted', 'pdf_requested']);
  assert.equal(finalPdf.noteOf(rows[2]).ask, '4242', 'the sender of the newest count the store stands on');
  assert.equal(cardsTo(bot, '4242').length, 1);

  // the person asked may send it, though their count is older than the last PDF
  await w.tap(bot, `wai:fs:a:${TAG}`, '4242', cardsTo(bot, '4242')[0].result.message_id);
  assert.equal(w.sessionStore.get('4242').step, 'await_pdf');
  // so may the other person whose count the store stands on, though nothing was counted since the last PDF
  const other = w.makeBot();
  await w.tap(other, `wai:fs:a:${TAG}`, '4343', 9100);
  assert.equal(w.sessionStore.get('4343').step, 'await_pdf');
  // an admin who did not count may not
  const admin = w.makeBot();
  await w.tap(admin, `wai:fs:a:${TAG}`, '777', 9101);
  assert.ok(admin.toasts().includes('The PDF is asked from Yarima.'));
  assert.equal(w.sessionStore.get('777'), null);
  w.resetMemory();
});

test('the day before its day the store is not asked; a store below 100% on its day waits for the count', async () => {
  w.wipe();
  kanoCounted({ days: 30 });
  const r = request(6, '4242');
  submission(6, '4242', r);
  let out = await reminder.tick(w.makeBot(), { now: morning() });
  assert.equal(out.opened, 0);
  assert.equal((await w.pdfRows(KANO)).length, 2);

  // its day has come, but a than of 9018 was sold: 9018 no longer matches
  w.wipe();
  kanoCounted({ days: 30 });
  const r2 = request(8, '4242');
  submission(8, '4242', r2);
  const sold = w.world.stock.find((x) => x.design === '9018' && x.status === 'available');
  sold.status = 'sold';
  w.world.stock.push({ packageNo: 'K3', design: '9018', shade: '2', warehouse: KANO, status: 'available', yards: 30 },
    { packageNo: 'K3', design: '9018', shade: '2', warehouse: KANO, status: 'available', yards: 30 }); // a new sealed bale of 9018
  try {
    out = await reminder.tick(w.makeBot(), { now: morning() });
    assert.equal(out.opened, 0, 'not complete: nothing is asked');
    // the count that completes it asks at once, and asks the person who sent it
    const bot = w.makeBot();
    await w.say(bot, '4343', 'AUDIT Kano office\n9018 = 1');
    const rows = await w.pdfRows(KANO);
    assert.deepEqual(rows.map((x) => x.result), ['pdf_requested', 'pdf_submitted', 'pdf_requested']);
    assert.equal(rows[2].auditor, '4343');
    assert.equal(finalPdf.noteOf(rows[2]).ask, '4343');
    assert.equal(cardsTo(bot, '4343').length, 1);
  } finally {
    w.world.stock.splice(0, w.world.stock.length, ...STOCK.map((x) => ({ ...x })));
  }
});

test('a PDF that is owed is asked again each morning; after three days every admin is told, once', async () => {
  w.wipe();
  kanoCounted({ days: 5 });
  const r = request(1, '4242');
  let bot = w.makeBot();
  let out = await reminder.tick(bot, { now: morning() });
  assert.deepEqual([out.opened, out.reminded, out.told], [0, 1, 0]);
  assert.equal(cardsTo(bot, '4242').length, 1, 'the request card again');
  assert.match(cardsTo(bot, '4242')[0].args.text, new RegExp(`asked ${fmtDate(w.dayAgo(1))}`), 'with the day it was asked, not today');
  for (const admin of ['777', '888']) assert.equal(bot.to(admin).length, 0);
  assert.equal((await w.pdfRows(KANO)).length, 1, 'a reminder writes nothing');

  // three days owed
  w.wipe();
  kanoCounted({ days: 5 });
  const r3 = request(3, '4242');
  bot = w.makeBot();
  out = await reminder.tick(bot, { now: morning() });
  assert.deepEqual([out.reminded, out.told], [1, 1]);
  for (const admin of ['777', '888']) {
    const got = bot.to(admin);
    assert.equal(got.length, 1);
    assert.equal(got[0].args.text, `📎 Kano office · final PDF not sent\nAsked: Yarima · since ${fmtDate(w.dayAgo(3))} (3 days)`);
    assert.deepEqual(got[0].args.opts.reply_markup.inline_keyboard, [[{ text: '✖ Close without a PDF', callback_data: `wai:fs:c:${r3}` }]]);
  }
  // the same run again: the person is not asked twice in a day, the admins are not told twice
  const second = w.makeBot();
  const res = await reminder.run(second, { settings: finalPdf.parseSettings({}), today: w.dayAgo(0) });
  assert.deepEqual([res.reminded, res.told], [0, 0]);
  assert.equal(second.calls.filter((c) => c.method === 'sendMessage').length, 0);
  assert.ok(r, 'the first request existed');
});

test('✖ Close without a PDF: an admin ends the request with one reason, and the person is told', async () => {
  w.wipe();
  kanoCounted({ days: 5 });
  const r = request(3, '4242');
  const bot = w.makeBot();
  // an employee cannot
  await w.tap(bot, `wai:fs:cw:${r}:a`, '4242', 9200);
  assert.ok(bot.toasts().includes('Only admins can close it.'));
  // the reasons, back, and one reason
  await w.tap(bot, `wai:fs:c:${r}`, '777', 9200);
  assert.deepEqual(bot.callsTo('editMessageReplyMarkup').pop().args.replyMarkup.inline_keyboard.flat().map((b) => b.callback_data),
    [`wai:fs:cw:${r}:a`, `wai:fs:cw:${r}:g`, `wai:fs:cw:${r}:n`, `wai:fs:cb:${r}`]);
  await w.tap(bot, `wai:fs:cb:${r}`, '777', 9200);
  assert.deepEqual(bot.callsTo('editMessageReplyMarkup').pop().args.replyMarkup.inline_keyboard.flat().map((b) => b.callback_data), [`wai:fs:c:${r}`]);
  await w.tap(bot, `wai:fs:cw:${r}:a`, '777', 9200);
  const rows = await w.pdfRows(KANO);
  assert.deepEqual(rows.map((x) => x.result), ['pdf_requested', 'pdf_closed']);
  assert.equal(rows[1].auditor, '777');
  assert.deepEqual(finalPdf.noteOf(rows[1]), { pdf: 1, req: r, why: 'a' });
  assert.equal(bot.to('4242').pop().args.text, '📎 Kano office · final step\nThe PDF is no longer asked (closed by Musa: the person is away).');
  // the other admin's copy
  await w.tap(bot, `wai:fs:cw:${r}:n`, '888', 9201);
  assert.ok(bot.toasts().includes('Nothing is owed for that request any more.'));
  assert.equal((await w.pdfRows(KANO)).length, 2);
  // the checklist records it, and a PDF from the person is no longer the audit's
  const list = w.makeBot();
  await w.openStore(list, '4242', KANO);
  assert.match(list.last('4242').text, new RegExp(`📎 Final PDF: not sent · closed ${dMon(w.dayAgo(0))} by Musa · no new request before ${dMon(w.dayAgo(-4))}`));
  w.resetMemory();
  await w.sendDoc(list, '4242', { id: 'X' });
  assert.match(list.last('4242').text, /^To upload a receipt/);
});

test('a PDF owed for a store with no goods left is closed by the bot, and every admin is told', async () => {
  w.wipe();
  w.seed({ warehouse: 'IDUMOTA', location: 'Lagos', design: '44200', sheet_bales: 1, sheet_bundles: 0, counted_bales: 1, counted_bundles: 0, auditor: '4343', at: w.ago(5) });
  const r = w.seed({ warehouse: 'IDUMOTA', location: 'Lagos', result: 'pdf_requested', auditor: '4343', at: w.ago(2, 9), note: { pdf: 1, ask: '4343', n: 1 } });
  w.world.stock.find((x) => x.warehouse === 'IDUMOTA').status = 'sold'; // the last bale was sold
  try {
    const bot = w.makeBot();
    const out = await reminder.tick(bot, { now: morning() });
    assert.equal(out.closed, 1);
    assert.equal(out.reminded, 0);
    const rows = await w.pdfRows('IDUMOTA');
    assert.deepEqual(rows.map((x) => x.result), ['pdf_requested', 'pdf_closed']);
    assert.equal(rows[1].auditor, 'auto');
    assert.deepEqual(finalPdf.noteOf(rows[1]), { pdf: 1, req: r, why: 'no_goods' });
    for (const admin of ['777', '888']) {
      assert.equal(bot.to(admin).pop().args.text, '📎 IDUMOTA · final PDF closed by the bot\nThe PDF is no longer asked: the store has no goods on its list.');
    }
    assert.equal(bot.to('4343').pop().args.text, '📎 IDUMOTA · final step\nThe PDF is no longer asked: the store has no goods on its list.');
  } finally {
    w.world.stock.splice(0, w.world.stock.length, ...STOCK.map((x) => ({ ...x })));
  }
});

test('nobody who counted can be asked: the request is opened, and every admin is told at once', async () => {
  w.wipe();
  kanoCounted({ days: 2, by: '9999' }); // 9999 can no longer use the bot
  const bot = w.makeBot();
  const out = await reminder.tick(bot, { now: morning() });
  assert.equal(out.opened, 1);
  const rows = await w.pdfRows(KANO);
  assert.equal(finalPdf.noteOf(rows[0]).ask, '');
  for (const admin of ['777', '888']) {
    const got = bot.to(admin);
    assert.equal(got.length, 1);
    assert.equal(got[0].args.text, '📎 Kano office · final PDF: nobody to ask\nAll 2 designs are reconciled, and nobody who counted can be asked.');
    assert.equal(got[0].args.opts.reply_markup.inline_keyboard[0][0].callback_data, `wai:fs:c:${rows[0].stocktake_id}`);
  }
  assert.equal(bot.to('9999').length, 0);
  const list = w.makeBot();
  await w.openStore(list, '4242', KANO);
  assert.match(list.last('4242').text, new RegExp(`📎 Final PDF: waiting for an admin \\(nobody who counted can be asked\\) since ${dMon(w.dayAgo(0))}`));
});

test('the check keeps to its hours and its days, and to the switch', async () => {
  w.wipe();
  kanoCounted({ days: 2 });
  for (const hour of [0, 8, 18, 23]) {
    const out = await reminder.tick(w.makeBot(), { now: morning(hour) });
    assert.equal(out.skipped, 'hour', `${hour}:00`);
  }
  // a day off: every day but today is a working day
  const names = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  const todayName = names[new Date(`${w.dayAgo(0)}T12:00:00Z`).getUTCDay()];
  w.setting('ATTENDANCE_WORKING_DAYS', names.filter((n) => n !== todayName).join(','));
  assert.equal((await reminder.tick(w.makeBot(), { now: morning() })).skipped, 'day_off');
  w.setting('ATTENDANCE_WORKING_DAYS', names.join(','));
  // switched off
  w.setting('AUDIT_FINAL_PDF', 0);
  const off = w.makeBot();
  assert.equal((await reminder.tick(off, { now: morning() })).skipped, 'off');
  assert.equal(off.calls.length, 0);
  assert.equal((await w.flow.afterCount(off, { warehouse: KANO, by: '4242' })), null);
  w.setting('AUDIT_FINAL_PDF', 1);
  assert.equal((await w.pdfRows(KANO)).length, 0, 'nothing was written by any of these');
  // a later hour set by the owner
  w.setting('AUDIT_PDF_REMINDER_HOUR', 17);
  assert.equal((await reminder.tick(w.makeBot(), { now: morning(16) })).skipped, 'hour');
  const late = await reminder.tick(w.makeBot(), { now: morning(17) });
  assert.equal(late.opened, 1);
  w.setting('AUDIT_PDF_REMINDER_HOUR', 9);
});

test('a sheet that cannot be read: nothing is sent, the day is not marked done, and the next check does the work', async () => {
  w.wipe();
  kanoCounted({ days: 2 });
  const sheets = w.src('repositories/sheetsClient');
  const read = sheets.readRange;
  sheets.readRange = async (name, range) => {
    if (name === 'StockTakes') throw new Error('Google is not answering');
    return read(name, range);
  };
  w.stockTakesRepository.invalidateCache();
  const bot = w.makeBot();
  let out;
  try { out = await reminder.tick(bot, { now: morning() }); } finally { sheets.readRange = read; }
  assert.equal(out.skipped, 'error');
  assert.equal(bot.calls.length, 0);
  w.stockTakesRepository.invalidateCache();
  out = await reminder.tick(bot, { now: morning() });
  assert.equal(out.ran, true);
  assert.equal(out.opened, 1);
});

test('period 0 (the owner\'s cell): asked at every return to 100%, and only after a new count', async () => {
  w.wipe();
  w.setting('AUDIT_PDF_EVERY_DAYS', 0);
  try {
    kanoCounted({ days: 2 });
    const r = request(1, '4242');
    submission(1, '4242', r);
    let out = await reminder.tick(w.makeBot(), { now: morning() });
    assert.equal(out.opened, 0, 'no count since the PDF');
    w.seed({ warehouse: KANO, design: '9006', sheet_bales: 1, sheet_bundles: 0, counted_bales: 1, counted_bundles: 0, auditor: '4343', at: w.ago(0, 8) });
    w.reminder._reset();
    out = await reminder.tick(w.makeBot(), { now: morning() });
    assert.equal(out.opened, 1);
    assert.equal(finalPdf.noteOf((await w.pdfRows(KANO))[2]).ask, '4343');
  } finally {
    w.setting('AUDIT_PDF_EVERY_DAYS', 7);
  }
});
