'use strict';

/**
 * AUD-P1 — the corners the independent review of the build found, each
 * through the real controller or the real services: a PDF sent while the
 * checklist is open, a card that is out of date, a Submit whose answer was
 * lost, typed words during the step, a sheet that cannot be read at the
 * morning check, a person who can no longer be asked.
 */

process.env.ADMIN_IDS = '777,888';
process.env.EMPLOYEE_IDS = '4242,4343';

const test = require('node:test');
const assert = require('node:assert/strict');
const { setup } = require('../helpers/auditPdfFixture');

const NAMES = { 4242: 'Yarima', 4343: 'Abdul', 5555: 'Bello', 777: 'Musa', 888: 'Krishna' };
const STOCK = [
  { packageNo: 'K1', design: '9006', shade: '1', warehouse: 'Kano office', status: 'available', yards: 30 },
  { packageNo: 'K1', design: '9006', shade: '1', warehouse: 'Kano office', status: 'available', yards: 30 },
  { packageNo: 'K2', design: '9018', shade: '2', warehouse: 'Kano office', status: 'available', yards: 30 },
  { packageNo: 'K2', design: '9018', shade: '2', warehouse: 'Kano office', status: 'sold', yards: 30, soldTo: 'X' },
  { packageNo: 'L1', design: '44200', shade: '1', warehouse: 'IDUMOTA', status: 'available', yards: 150 },
];
const w = setup({ names: NAMES, stock: STOCK });
const { finalPdf, cards, reminder, flow, fmtDate, sheets } = w;
w.setting('ATTENDANCE_WORKING_DAYS', 'Mon,Tue,Wed,Thu,Fri,Sat,Sun');

const KANO = 'Kano office';
const TAG = finalPdf.storeTag(KANO);
const morning = (hour = 10) => new Date(`${w.dayAgo(0)}T${String(hour).padStart(2, '0')}:00:00+01:00`);
const dMon = (iso) => cards.dayMon(iso);
const cardsTo = (bot, uid) => bot.to(uid).filter((c) => /final step/.test(c.args.text || ''));
const MENU = { text: '🏠 Menu', callback_data: 'act:__back__' };

/** Kano office counted and matching, by `by` (9006) and `by2` (9018). */
function kanoCounted({ days = 1, by = '4242', days2 = days, by2 = by } = {}) {
  w.seed({ warehouse: KANO, location: 'Kano', design: '9006', sheet_bales: 1, sheet_bundles: 0, counted_bales: 1, counted_bundles: 0, auditor: by, at: w.ago(days, 10) });
  w.seed({ warehouse: KANO, location: 'Kano', design: '9018', sheet_bales: 0, sheet_bundles: 1, counted_bales: 0, counted_bundles: 1, auditor: by2, at: w.ago(days2, 11) });
}
const request = (days, ask = '4242', o = {}) => w.seed({ warehouse: KANO, location: 'Kano', result: 'pdf_requested', auditor: 'auto', at: w.ago(days, 9), note: { pdf: 1, ask, n: 2 }, ...o });
/** A store counted yesterday with its PDF asked from 4242 yesterday. */
function owedKano(ask = '4242') { w.wipe(); kanoCounted(); return request(1, ask); }
/** Open the step for 4242 from a request card and put one file on its list. Returns the step card's id. */
async function stepWithFile(bot, uid = '4242', file = { id: 'F1', name: 'kano.pdf' }) {
  await w.tap(bot, `wai:fs:a:${TAG}`, uid, 9000);
  await w.sendDoc(bot, uid, file);
  return w.sessionStore.get(uid).flowMessageId;
}
/** The next append to StockTakes lands and then answers with an error, and the read after it fails `reads` times. */
function unclearAppend(reads = 1) {
  const append = sheets.appendRows;
  const read = sheets.readRange;
  let failReads = 0;
  sheets.appendRows = async (name, rows, o) => {
    if (name !== 'StockTakes') return append(name, rows, o);
    await append(name, rows, o);
    sheets.appendRows = append;
    failReads = reads;
    throw new Error('the answer was lost');
  };
  sheets.readRange = async (name, range) => {
    if (name === 'StockTakes' && failReads > 0) { failReads -= 1; throw new Error('no answer'); }
    return read(name, range);
  };
  return () => { sheets.appendRows = append; sheets.readRange = read; w.stockTakesRepository.invalidateCache(); };
}

/* ───────────────────────────── a file that arrives ───────────────────────────── */

test('a PDF sent while the store\'s checklist is open is taken: the step opens under it, and leaving returns to the checklist', async () => {
  owedKano();
  const bot = w.makeBot();
  await w.openStore(bot, '4242', KANO);
  assert.match(bot.last('4242').text, /📎 Final step: send the PDF/);
  await w.sendDoc(bot, '4242', { id: 'F1', name: 'kano.pdf' });
  const step = bot.last('4242');
  assert.equal(step.method, 'sendMessage', 'the card is drawn below the file');
  assert.match(step.text, /^📎 Kano office · final step\n2 designs · counted [^\n]+\n\n1\. kano\.pdf · 14 MB\n\nSend another PDF to add it, or submit\.\n\n⚠️ Taken as the PDF of the pictures of Kano office\. Another document\? Tap ❌ Cancel\.$/);
  assert.ok(bot.callsTo('deleteMessage').some((c) => c.args.messageId === 5), 'the checklist above is taken down');
  const s = w.sessionStore.get('4242');
  assert.equal(s.step, 'await_pdf');
  assert.equal(s.fs.fromChecklist, true);
  assert.ok(!bot.shown('4242').some((x) => /To upload a receipt/.test(x.text)));
  // leaving: the same message becomes the checklist again
  await w.tap(bot, 'wai:fs:x', '4242', step.id);
  assert.equal(w.sessionStore.get('4242').step, 'checklist');
  assert.match(bot.last('4242').text, /^🔍 Kano office — /);
  assert.equal(bot.last('4242').id, step.id);
  assert.equal((await w.pdfRows(KANO)).length, 1, 'nothing was recorded');
});

test('another screen is open, or several stores wait: the file is not taken and the card says so', async () => {
  owedKano();
  const bot = w.makeBot();
  w.sessionStore.set('4242', { type: 'some_other_flow', step: 'waiting' });
  await w.sendDoc(bot, '4242', { id: 'F1' });
  let last = bot.last('4242');
  assert.equal(last.text, `⚠️ That file was not taken: another screen is open. Tap 📎 Attach the PDF, then send it.\n\n📎 Kano office · final step\nAll 2 designs reconciled · asked ${fmtDate(w.dayAgo(1))}\n\nSend one PDF with the pictures of the goods in the store.`);
  assert.equal(w.sessionStore.get('4242').type, 'some_other_flow', 'the other screen is left alone');
  // two stores wait for this person's PDF and no screen is open
  w.sessionStore.clear('4242');
  w.seed({ warehouse: 'IDUMOTA', location: 'Lagos', design: '44200', sheet_bales: 1, sheet_bundles: 0, counted_bales: 1, counted_bundles: 0, auditor: '4242', at: w.ago(1) });
  w.seed({ warehouse: 'IDUMOTA', location: 'Lagos', result: 'pdf_requested', auditor: 'auto', at: w.ago(1, 9), note: { pdf: 1, ask: '4242', n: 1 } });
  const two = w.makeBot();
  await w.sendDoc(two, '4242', { id: 'F1' });
  const got = cardsTo(two, '4242');
  assert.equal(got.length, 2);
  assert.match(got[0].args.text, /^⚠️ That file was not taken: a PDF is asked for more than one store\. Tap 📎 Attach the PDF on the store it is for, then send it\.\n\n📎 /);
  assert.ok(!got[1].args.text.startsWith('⚠️'), 'the line is said once');
  assert.equal(w.sessionStore.get('4242'), null);
  last = two.last('4242');
  assert.ok(!/To upload a receipt/.test(last.text));
});

test('a list that was lost: the card that lists the next file says the earlier ones are gone', async () => {
  owedKano();
  const bot = w.makeBot();
  await stepWithFile(bot, '4242', { id: 'A', name: 'a.pdf' });
  await w.sendDoc(bot, '4242', { id: 'B', name: 'b.pdf' });
  w.sessionStore.clear('4242'); // the hour passed, or a tile was tapped
  await w.sendDoc(bot, '4242', { id: 'C', name: 'c.pdf' });
  const step = bot.last('4242');
  const TAKEN = '⚠️ Taken as the PDF of the pictures of Kano office. Another document? Tap ❌ Cancel.';
  assert.ok(step.text.endsWith(`\n\n1. c.pdf · 14 MB\n\nSend another PDF to add it, or submit.\n\n${TAKEN} Only this file is on the list: the files you sent before were not kept.`), step.text);
  assert.equal(w.sessionStore.get('4242').fs.files.length, 1);
  // where the file went stays on the next card; "only this file" was true once and is said once
  await w.sendDoc(bot, '4242', { id: 'D', name: 'd.pdf' });
  assert.ok(bot.last('4242').text.endsWith(`Send another PDF to add it, or submit.\n\n${TAKEN}`), bot.last('4242').text);
  assert.equal(w.sessionStore.get('4242').fs.files.length, 2);
  // the list emptied again: the card asks for the PDF and says nothing about a file that was taken
  await w.tap(bot, 'wai:fs:d', '4242', w.sessionStore.get('4242').flowMessageId);
  await w.tap(bot, 'wai:fs:d', '4242', w.sessionStore.get('4242').flowMessageId);
  assert.ok(bot.last('4242').text.endsWith('Send the PDF now, as a file (📎 → File).'), bot.last('4242').text);
});

test('a file that reached the list is never answered "could not be taken"', async () => {
  owedKano();
  const bot = w.makeBot();
  await stepWithFile(bot, '4242', { id: 'A', name: 'a.pdf' });
  // Telegram refuses the next card once
  const send = bot.sendMessage;
  let refuse = 1;
  bot.sendMessage = async (...a) => { if (refuse > 0 && String(a[0]) === '4242') { refuse -= 1; throw new Error('429 Too Many Requests'); } return send(...a); };
  await w.sendDoc(bot, '4242', { id: 'B', name: 'b.pdf' });
  bot.sendMessage = send;
  assert.deepEqual(w.sessionStore.get('4242').fs.files.map((f) => f.name), ['a.pdf', 'b.pdf']);
  const last = bot.last('4242');
  assert.match(last.text, /1\. a\.pdf · 14 MB\n2\. b\.pdf · 14 MB/, 'the list is shown, with the file on it');
  assert.ok(!bot.shown('4242').some((x) => /could not be taken/.test(x.text)));
});

/* ───────────────────────────── cards that are out of date ───────────────────────────── */

test('only the newest card of the step answers; an older one says so and loses its buttons', async () => {
  owedKano();
  const bot = w.makeBot();
  await w.tap(bot, `wai:fs:a:${TAG}`, '4242', 9000);
  const first = w.sessionStore.get('4242').flowMessageId;
  await w.sendDoc(bot, '4242', { id: 'A', name: 'a.pdf' });
  const newest = w.sessionStore.get('4242').flowMessageId;
  assert.notEqual(first, newest);
  for (const verb of ['s', 'd', 'x']) {
    const before = bot.callsTo('editMessageReplyMarkup').length;
    await w.tap(bot, `wai:fs:${verb}`, '4242', first);
    assert.equal(bot.toasts().pop(), 'That card is out of date. Use the card at the bottom.');
    const strip = bot.callsTo('editMessageReplyMarkup')[before];
    assert.deepEqual(strip.args.replyMarkup, { inline_keyboard: [] });
    assert.equal(strip.args.opts.message_id, first);
  }
  assert.equal(w.sessionStore.get('4242').fs.files.length, 1, 'nothing was removed, sent or closed');
  assert.equal((await w.pdfRows(KANO)).length, 1);
  // the step is replaced by another screen: its card answers "closed" and loses its buttons
  w.sessionStore.set('4242', { type: 'some_other_flow', step: 'x' });
  await w.tap(bot, 'wai:fs:s', '4242', newest);
  assert.equal(bot.toasts().pop(), 'That step is closed. Tap 📎 Attach the PDF again.');
  assert.equal(bot.callsTo('editMessageReplyMarkup').pop().args.opts.message_id, newest);
  assert.equal(w.sessionStore.get('4242').type, 'some_other_flow');
  w.sessionStore.clear('4242');
});

test('↩ Not now on a request card is answered from where the store stands', async () => {
  const r = owedKano();
  const bot = w.makeBot();
  // the person asked: reminded tomorrow, the card keeps its buttons
  await w.tap(bot, `wai:fs:n:${TAG}`, '4242', 9000);
  assert.equal(bot.toasts().pop(), 'OK. You will be reminded on the next working morning.');
  assert.equal(bot.callsTo('editMessageReplyMarkup').length, 0);
  // a person who is not asked and did not count
  await w.tap(bot, `wai:fs:n:${TAG}`, '4343', 9001);
  assert.equal(bot.toasts().pop(), 'The PDF is asked from Yarima.');
  assert.equal(bot.callsTo('editMessageReplyMarkup').pop().args.opts.message_id, 9001, 'that card asks them nothing: its buttons go');
  // after the PDF was sent
  w.seed({ warehouse: KANO, result: 'pdf_submitted', auditor: '4242', at: w.ago(0, 8), note: { pdf: 1, req: r, files: [{ id: 'F', u: 'U', name: 'a.pdf', size: 1 }], rows: [] } });
  await w.tap(bot, `wai:fs:n:${TAG}`, '4242', 9000);
  assert.equal(bot.toasts().pop(), `Already sent by Yarima on ${dMon(w.dayAgo(0))}. No new PDF is asked for this store before ${dMon(w.dayAgo(-6))}.`);
  assert.equal(bot.callsTo('editMessageReplyMarkup').pop().args.opts.message_id, 9000);
});

/* ───────────────────────────── typed words ───────────────────────────── */

test('typed words during the step: cancel closes it, a script line goes to its own door, a group is left alone', async () => {
  owedKano();
  const bot = w.makeBot();
  const msg = (text, chat = '4242') => ({ from: { id: '4242' }, chat: { id: chat }, text });
  const SCRIPT = ['Stock 9006', 'Sell 771, 779 to Abba', 'Bale 1112', 'help', 'Transfer 832 to kano', 'please stock 9006'];
  // no file on the list yet: the bot's own typed script is not the step's
  await w.tap(bot, `wai:fs:a:${TAG}`, '4242', 9000);
  for (const line of SCRIPT) assert.equal(await flow.handleStepText(bot, msg(line)), false, `released: ${line}`);
  // "I am finished" words are the step's, though `done` and `send` are script words too
  for (const line of ['Done', 'send', 'ok', 'Submit.']) {
    assert.equal(await flow.handleStepText(bot, msg(line)), true, `kept: ${line}`);
    assert.match(bot.last('4242').text, /⚠️ Send the PDF first, as a file \(📎 → File\)\.$/);
  }
  // a file is on the list: a script line would open another screen and drop
  // the file without a word, so it is kept and the card says what to do
  await w.sendDoc(bot, '4242', { id: 'F1', name: 'kano.pdf' });
  for (const line of SCRIPT) {
    assert.equal(await flow.handleStepText(bot, msg(line)), true, `kept with a file on the list: ${line}`);
    assert.match(bot.last('4242').text, /⚠️ Typed lines are not read while a PDF is on the list\. Tap ✅ Submit, or ❌ Cancel first\./);
  }
  for (const line of ['Done', 'send']) {
    assert.equal(await flow.handleStepText(bot, msg(line)), true);
    assert.match(bot.last('4242').text, /⚠️ Tap ✅ Submit to send it\./);
  }
  assert.equal(w.sessionStore.get('4242').fs.files.length, 1, 'the file is still on the list');
  // a bare number, a name, a sentence: the step keeps them and says how the PDF is sent
  for (const line of ['12', '1112', 'here it is', 'Kano office']) {
    assert.equal(await flow.handleStepText(bot, msg(line)), true, `kept: ${line}`);
    assert.match(bot.last('4242').text, /⚠️ Typed words are not read here\. Send the PDF as a file/);
  }
  // the same person writing in a group: not the step's, nothing is drawn, the hour is not renewed
  const before = bot.calls.length;
  assert.equal(await flow.handleStepText(bot, msg('good morning everyone', '-100555')), false);
  assert.equal(bot.calls.length, before);
  assert.equal(w.sessionStore.get('4242').fs.files.length, 1);
  // cancel, as the button
  await w.say(bot, '4242', 'Cancel');
  assert.equal(w.sessionStore.get('4242'), null);
  const closed = bot.last('4242');
  assert.equal(closed.text, '📎 The PDF step was closed. The files were not sent.');
  assert.deepEqual(closed.kb, [MENU]);
  assert.equal((await w.pdfRows(KANO)).length, 1);
});

test('a count sheet typed during the step is answered, and the step\'s card comes back to the bottom', async () => {
  owedKano();
  const bot = w.makeBot();
  const stepId = await stepWithFile(bot);
  await w.say(bot, '4242', 'AUDIT Kano office\n9006 = 1');
  const shown = bot.shown('4242');
  const results = shown.findIndex((x) => /Audit results — Kano office/.test(x.text));
  assert.ok(results >= 0, 'the count was answered');
  const last = shown[shown.length - 1];
  assert.match(last.text, /^📎 Kano office · final step\n/);
  assert.match(last.text, /1\. kano\.pdf/);
  assert.notEqual(last.id, stepId, 'a new card, below the results');
  assert.ok(shown.indexOf(last) > results);
  assert.equal(w.sessionStore.get('4242').flowMessageId, last.id);
  w.resetMemory();
});

/* ───────────────────────────── a Submit that is under way, or whose answer was lost ───────────────────────────── */

test('Cancel, or an audit button, while the PDF is being written changes nothing', async () => {
  owedKano();
  const bot = w.makeBot();
  const stepId = await stepWithFile(bot);
  const append = sheets.appendRows;
  let release;
  let reached;
  const atAppend = new Promise((res) => { reached = res; });
  const gate = new Promise((res) => { release = res; });
  sheets.appendRows = async (name, rows, o) => {
    if (name !== 'StockTakes') return append(name, rows, o);
    reached();
    await gate;
    return append(name, rows, o);
  };
  const submitting = w.tap(bot, 'wai:fs:s', '4242', stepId);
  await atAppend;
  try {
    await w.tap(bot, 'wai:fs:x', '4242', stepId);
    assert.equal(bot.toasts().pop(), 'The PDF is being sent. Wait a moment.');
    await w.tap(bot, 'wai:ck:0', '4242', stepId);
    assert.equal(bot.toasts().pop(), 'The PDF is being sent. Wait a moment.');
    await w.tap(bot, 'wai:fs:d', '4242', stepId);
    assert.equal(bot.toasts().pop(), 'The PDF is being sent.');
    assert.equal(w.sessionStore.get('4242').step, 'await_pdf', 'the step is still open');
    assert.ok(!bot.toasts().includes('Closed. The files were not sent.'));
  } finally {
    release();
    await submitting;
    sheets.appendRows = append;
  }
  const rows = await w.pdfRows(KANO);
  assert.deepEqual(rows.map((x) => x.result), ['pdf_requested', 'pdf_submitted']);
  assert.equal(bot.to('777').filter((c) => c.method === 'sendDocument').length, 1);
  assert.match(bot.shown('4242').find((x) => x.id === stepId && /Final submission sent/.test(x.text)).text, /^✅ Final submission sent · Kano office/);
});

test('a Submit whose answer was lost: the sheet is looked at again, and the admins get the PDF once', async () => {
  owedKano();
  const bot = w.makeBot();
  const stepId = await stepWithFile(bot);
  flow._internals.setFollowUpMs(3600 * 1000); // armed, and far enough away not to fire in this test
  const restore = unclearAppend(1);
  try {
    await w.tap(bot, 'wai:fs:s', '4242', stepId);
  } finally { restore(); }
  const subId = w.sessionStore.get('4242').fs.subId;
  assert.match(bot.last('4242').text, /⚠️ It is not known whether the PDF was recorded\. Tap ✅ Submit again in a minute: nothing is recorded twice\.$/);
  assert.equal(bot.to('777').length, 0, 'no admin was sent anything yet');
  assert.deepEqual(flow._internals.pendingFollowUps(), [subId], 'the look at the sheet is armed');
  assert.equal((await w.pdfRows(KANO)).filter((x) => x.result === 'pdf_submitted').length, 1, 'the row did land');

  // the look: the row is there, so everything a Submit does is done now
  assert.equal(await flow._internals.settleUnclear(bot, subId), 'sent');
  for (const admin of ['777', '888']) {
    const got = bot.to(admin);
    assert.deepEqual(got.map((c) => c.method), ['sendDocument', 'sendMessage']);
    assert.equal(got[0].args.doc, 'F1');
    assert.match(got[1].args.text, /^📎 Audit final submission · Kano office/);
  }
  assert.equal(w.sessionStore.get('4242'), null);
  const receipt = bot.shown('4242').filter((x) => /^✅ Final submission sent · Kano office\n2 designs · 1 PDF · /.test(x.text));
  assert.equal(receipt.length, 1, 'the step\'s card became the receipt');
  assert.deepEqual(receipt[0].kb, [], 'a receipt carries no button');
  assert.deepEqual(flow._internals.pendingFollowUps(), []);
  // a second look, or a late tap on Submit, sends nothing more
  assert.equal(await flow._internals.settleUnclear(bot, subId), 'done');
  await w.tap(bot, 'wai:fs:s', '4242', bot.last('4242').id);
  assert.equal(bot.to('777').length, 2);
  assert.equal(bot.to('888').length, 2);
  assert.equal((await w.pdfRows(KANO)).filter((x) => x.result === 'pdf_submitted').length, 1);
  flow._internals.setFollowUpMs(0);
});

test('a Submit whose answer was lost, tapped again: the admins get the files on the record, not the list on screen', async () => {
  owedKano();
  const bot = w.makeBot();
  const stepId = await stepWithFile(bot, '4242', { id: 'A', name: 'a.pdf' });
  const restore = unclearAppend(1);
  try { await w.tap(bot, 'wai:fs:s', '4242', stepId); } finally { restore(); }
  // the first Submit may be on record with the list as it is: the list
  // cannot be changed until a Submit answers
  await w.sendDoc(bot, '4242', { id: 'B', name: 'b.pdf' });
  assert.equal(w.sessionStore.get('4242').fs.files.length, 1, 'no file is added');
  assert.match(bot.last('4242').text, /⚠️ A Submit is being checked, so the list cannot be changed now\. Tap ✅ Submit again\./);
  await w.tap(bot, 'wai:fs:d', '4242', w.sessionStore.get('4242').flowMessageId);
  assert.equal(bot.toasts().pop(), 'A Submit is being checked, so the list cannot be changed now. Tap ✅ Submit again.');
  assert.equal(w.sessionStore.get('4242').fs.files.length, 1, 'no file is removed');
  await w.tap(bot, 'wai:fs:s', '4242', w.sessionStore.get('4242').flowMessageId);
  const rows = (await w.pdfRows(KANO)).filter((x) => x.result === 'pdf_submitted');
  assert.equal(rows.length, 1, 'recorded once');
  assert.deepEqual(finalPdf.noteOf(rows[0]).files.map((f) => f.id), ['A']);
  const docs = bot.to('777').filter((c) => c.method === 'sendDocument');
  assert.deepEqual(docs.map((c) => c.args.doc), ['A'], 'what is on the record, and nothing else');
  assert.match(bot.to('777').pop().args.text, /· 1 PDF\n/);
  assert.ok(bot.shown('4242').some((x) => /^✅ Final submission sent · Kano office\n2 designs · 1 PDF · /.test(x.text)), 'the receipt counts the file on the record');
});

test('leaving the step after a Submit whose answer was lost: a PDF that IS on record is sent on, not dropped', async () => {
  owedKano();
  const bot = w.makeBot();
  const stepId = await stepWithFile(bot);
  const restore = unclearAppend(1);
  try { await w.tap(bot, 'wai:fs:s', '4242', stepId); } finally { restore(); }
  const card = w.sessionStore.get('4242').flowMessageId;
  await w.tap(bot, 'wai:fs:x', '4242', card);
  assert.equal(bot.toasts().pop(), 'The PDF was recorded and sent.');
  assert.ok(!bot.toasts().includes('Closed. The files were not sent.'));
  assert.equal(bot.to('777').filter((c) => c.method === 'sendDocument').length, 1);
  assert.equal(bot.to('888').filter((c) => c.method === 'sendDocument').length, 1);
  assert.equal(w.sessionStore.get('4242'), null);
  assert.ok(bot.shown('4242').some((x) => /^✅ Final submission sent · Kano office/.test(x.text)));
});

test('a Submit that was NOT recorded: Cancel drops the files, and says so', async () => {
  owedKano();
  const bot = w.makeBot();
  const stepId = await stepWithFile(bot);
  const append = sheets.appendRows;
  sheets.appendRows = async (name, rows, o) => { if (name === 'StockTakes') throw new Error('quota'); return append(name, rows, o); };
  try { await w.tap(bot, 'wai:fs:s', '4242', stepId); } finally { sheets.appendRows = append; }
  assert.match(bot.last('4242').text, /⚠️ The PDF was not recorded\. Tap ✅ Submit again\.$/);
  await w.tap(bot, 'wai:fs:x', '4242', w.sessionStore.get('4242').flowMessageId);
  assert.equal(bot.toasts().pop(), 'Closed. The files were not sent.');
  assert.equal(w.sessionStore.get('4242'), null);
  assert.equal(bot.to('777').length, 0);
  assert.equal((await w.pdfRows(KANO)).length, 1);
});

test('an admin\'s request for a new PDF whose answer was lost is finished by the second tap, once', async () => {
  const r = owedKano();
  const subId = w.seed({ warehouse: KANO, result: 'pdf_submitted', auditor: '4242', at: w.ago(0, 8), note: { pdf: 1, req: r, files: [{ id: 'F', u: 'U', name: 'a.pdf', size: 1 }], rows: [] } });
  const bot = w.makeBot();
  const restore = unclearAppend(1);
  try { await w.tap(bot, `wai:fs:rw:${subId}:u`, '777', 7001); } finally { restore(); }
  assert.equal(bot.toasts().pop(), 'It is not known whether it was saved. Tap the reason again in a minute: nothing is saved twice.');
  assert.equal(cardsTo(bot, '4242').length, 0, 'the person was not told yet');
  // the second tap, with ANOTHER reason: the one on record is used, and everything is finished
  await w.tap(bot, `wai:fs:rw:${subId}:w`, '777', 7001);
  assert.equal(bot.toasts().pop(), 'Asked.');
  const rows = (await w.pdfRows(KANO)).filter((x) => x.result === 'pdf_returned');
  assert.equal(rows.length, 1);
  assert.equal(finalPdf.noteOf(rows[0]).why, 'u');
  const asked = cardsTo(bot, '4242');
  assert.equal(asked.length, 1);
  assert.match(asked[0].args.text, /A new PDF is asked by Musa: the pictures are unclear\./);
  // a third tap is a plain repeat
  await w.tap(bot, `wai:fs:rw:${subId}:u`, '777', 7001);
  assert.equal(bot.toasts().pop(), 'Already asked by Musa.');
  assert.equal(cardsTo(bot, '4242').length, 1);
});

/* ───────────────────────────── the morning check ───────────────────────────── */

test('the stock sheet cannot be read at the morning check: NOTHING is closed, and the next check does the work', async () => {
  owedKano();
  const getWarehouses = w.inventoryRepository.getWarehouses;
  w.inventoryRepository.getWarehouses = async () => { throw new Error('Inventory is not answering'); };
  const bot = w.makeBot();
  let out;
  try { out = await reminder.tick(bot, { now: morning() }); } finally { w.inventoryRepository.getWarehouses = getWarehouses; }
  assert.equal(out.skipped, 'error');
  assert.deepEqual((await w.pdfRows(KANO)).map((x) => x.result), ['pdf_requested'], 'the owed PDF was not closed');
  assert.equal(bot.calls.length, 0, 'nobody was told anything');
  // the store list is read strictly; the screens keep the lenient reading
  await assert.rejects(async () => {
    w.inventoryRepository.getWarehouses = async () => { throw new Error('down'); };
    try { await finalPdf.auditStores({ strict: true }); } finally { w.inventoryRepository.getWarehouses = getWarehouses; }
  }, /down/);
  // five minutes later the sheet answers
  out = await reminder.tick(bot, { now: morning() });
  assert.equal(out.ran, true);
  assert.deepEqual([out.closed, out.reminded], [0, 1]);
  assert.equal(cardsTo(bot, '4242').length, 1);
});

test('the Settings sheet cannot be read: the store list is not guessed either', async () => {
  owedKano();
  const strict = w.settingsRepository.getAllStrict;
  w.settingsRepository.getAllStrict = async () => { throw new Error('Settings is not answering'); };
  const bot = w.makeBot();
  let out;
  try {
    out = await reminder.tick(bot, { now: morning() });
    await assert.rejects(() => finalPdf.auditStores({ strict: true }), /Settings is not answering/);
  } finally { w.settingsRepository.getAllStrict = strict; }
  assert.equal(out.skipped, 'settings');
  assert.equal(bot.calls.length, 0);
  assert.equal((await w.pdfRows(KANO)).length, 1);
});

test('a removed warehouse is asked for no PDF, and the PDF it owes is closed by the bot', async () => {
  owedKano();
  const registry = w.src('services/warehouseRegistry');
  registry._force(new Set([KANO]));
  try {
    for (const list of [await finalPdf.auditStores(), await finalPdf.auditStores({ strict: true })]) {
      assert.ok(list.includes('IDUMOTA'));
      assert.ok(!list.includes(KANO), 'a removed store is not on the audit\'s list');
    }
    assert.ok((await finalPdf.auditStores({ includeRemoved: true })).includes(KANO));
    const bot = w.makeBot();
    await w.tap(bot, `wai:fs:a:${TAG}`, '4242', 9000);
    assert.equal(bot.toasts().pop(), 'This store is not audited any more.');
    const out = await reminder.tick(bot, { now: morning() });
    assert.equal(out.closed, 1);
    const rows = await w.pdfRows(KANO);
    assert.deepEqual(rows.map((x) => x.result), ['pdf_requested', 'pdf_closed']);
    assert.equal(finalPdf.noteOf(rows[1]).why, 'removed');
    assert.equal(bot.to('777').pop().args.text, '📎 Kano office · final PDF closed by the bot\nThe PDF is no longer asked: the store is not audited any more.');
  } finally { registry._force(null); }
});

test('a request opened today by a count is not asked again by the same day\'s check', async () => {
  w.wipe();
  kanoCounted({ days: 0 });
  w.seed({ warehouse: KANO, location: 'Kano', result: 'pdf_requested', auditor: '4242', at: w.ago(0, 8), note: { pdf: 1, ask: '4242', n: 2 } });
  const bot = w.makeBot();
  const out = await reminder.tick(bot, { now: morning() });
  assert.equal(out.ran, true);
  assert.deepEqual([out.opened, out.reminded, out.told], [0, 0, 0]);
  assert.equal(bot.calls.filter((c) => c.method === 'sendMessage').length, 0);
});

test('nobody to ask: the admins\' notice counts only when it reached somebody, and a later counter is given the card', async () => {
  w.wipe();
  kanoCounted({ days: 1, by: '9999' }); // 9999 may not use the bot
  const bot = w.makeBot();
  const send = bot.sendMessage;
  bot.sendMessage = async (...a) => { if (['777', '888'].includes(String(a[0]))) throw new Error('Telegram is refusing'); return send(...a); };
  let out = await reminder.tick(bot, { now: morning() });
  bot.sendMessage = send;
  assert.equal(out.opened, 1);
  assert.equal(bot.to('777').length, 0);
  // the notice reached nobody, so the day is not done: the check five minutes later gives it, once
  out = await reminder.tick(bot, { now: morning(10) });
  assert.equal(out.ran, true);
  assert.equal(out.told, 1);
  for (const admin of ['777', '888']) assert.match(bot.to(admin).pop().args.text, /^📎 Kano office · final PDF: nobody to ask\n/);
  assert.equal((await reminder.tick(bot, { now: morning(11) })).skipped, 'done');
  const again1 = await reminder.run(bot, { settings: finalPdf.parseSettings({}), today: w.dayAgo(0) });
  assert.equal(again1.told, 0, 'told once');
  assert.equal(bot.to('777').length, 1);

  // a person who can be asked counts a design: the request stays the same, and they get the card at once
  const again = w.makeBot();
  await w.say(again, '4343', 'AUDIT Kano office\n9006 = 1');
  assert.equal((await w.pdfRows(KANO)).length, 1, 'no second request');
  const got = cardsTo(again, '4343');
  assert.equal(got.length, 1);
  assert.match(got[0].args.text, /^📎 Kano office · final step\nAll 2 designs reconciled · asked /);
  // counting the next design does not send the card a second time
  await w.say(again, '4343', 'AUDIT Kano office\n9018 = 0+1');
  assert.equal(cardsTo(again, '4343').length, 1, 'one card, however many designs they count');
  // and the checklist gives them the button
  await w.openStore(again, '4343', KANO);
  assert.ok(again.last('4343').kb.some((b) => b.text === '📎 Attach the PDF'));
  w.resetMemory();
});

test('the person asked can no longer use the bot: no card goes to them, the admins are told at once, and a counter who can is asked', async () => {
  w.wipe();
  kanoCounted({ days: 2, by: '5555' });
  request(2, '5555'); // 5555 was asked two days ago, and has left since
  let bot = w.makeBot();
  let out = await reminder.tick(bot, { now: morning() });
  assert.deepEqual([out.reminded, out.told], [0, 1]);
  assert.equal(bot.to('5555').length, 0);
  assert.equal(bot.to('777').pop().args.text,
    `📎 Kano office · final PDF not sent\nAsked: Bello, who can no longer use the bot · since ${fmtDate(w.dayAgo(2))} (2 days)`);
  // someone who may use the bot has counted a design since: that person is asked instead
  w.wipe();
  kanoCounted({ days: 2, by: '5555', days2: 1, by2: '4343' });
  request(2, '5555');
  bot = w.makeBot();
  out = await reminder.tick(bot, { now: morning() });
  assert.equal(out.reminded, 1);
  assert.equal(cardsTo(bot, '4343').length, 1);
  assert.equal(bot.to('5555').length, 0);
  assert.equal(out.told, 0, 'somebody is asked: the admins hear of it after three days, as for anyone');
});

test('the card cannot be delivered to the person: the admins are told, once', async () => {
  owedKano();
  const bot = w.makeBot();
  const send = bot.sendMessage;
  bot.sendMessage = async (...a) => { if (String(a[0]) === '4242') throw new Error('Forbidden: bot was blocked by the user'); return send(...a); };
  let out = await reminder.tick(bot, { now: morning() });
  assert.deepEqual([out.reminded, out.told], [0, 1]);
  assert.equal(out.ran, true);
  assert.equal(bot.to('888').pop().args.text,
    `📎 Kano office · final PDF not sent\nAsked: Yarima, whom the bot could not reach · since ${fmtDate(w.dayAgo(1))} (1 day)`);
  // the day is done: no retry storm
  out = await reminder.tick(bot, { now: morning(11) });
  assert.equal(out.skipped, 'done');
  bot.sendMessage = send;
});

test('before the Users sheet was read once nobody is taken for "cannot use the bot"', async () => {
  w.wipe();
  kanoCounted({ days: 1, by: '5555' });
  const getAll = w.usersRepository.getAll;
  w.usersRepository.getAll = async () => { throw new Error('Users is not answering'); };
  await w.auth.invalidate(); // as at a fresh start: the sheet was never read
  assert.equal(finalPdf._internals.usersWereRead(), false);
  const bot = w.makeBot();
  let out;
  try {
    out = await reminder.tick(bot, { now: morning() });
    await assert.rejects(() => finalPdf.ensureRequest(KANO, {}), /the Users sheet has not been read yet/);
  } finally { w.usersRepository.getAll = getAll; }
  assert.equal(out.skipped, 'error');
  assert.equal((await w.pdfRows(KANO)).length, 0, 'no request was written with nobody asked');
  assert.equal(bot.calls.length, 0);
  // the sheet answers: 5555 is a person of the Users sheet, and is asked
  w.usersRepository.getAll = async () => [{ user_id: '5555', name: 'Bello', status: 'active', role: 'employee' }];
  try {
    out = await reminder.tick(bot, { now: morning() });
    assert.equal(out.opened, 1);
    assert.equal(finalPdf.noteOf((await w.pdfRows(KANO))[0]).ask, '5555');
    assert.equal(cardsTo(bot, '5555').length, 1);
  } finally {
    w.usersRepository.getAll = getAll;
    await w.auth.invalidate();
  }
});

test('the check reads nothing outside its hours, and a check that never came back does not block the next for good', async () => {
  owedKano();
  const strict = w.settingsRepository.getAllStrict;
  let reads = 0;
  w.settingsRepository.getAllStrict = async () => { reads += 1; return strict(); };
  try {
    for (const hour of [0, 3, 5, 18, 21, 23]) assert.equal((await reminder.tick(w.makeBot(), { now: morning(hour) })).skipped, 'hour');
    assert.equal(reads, 0, 'no Settings read at night');
    // an hour typed outside the working day is 9
    w.setting('AUDIT_PDF_REMINDER_HOUR', 2);
    assert.equal((await reminder.tick(w.makeBot(), { now: morning(8) })).skipped, 'hour');
  } finally {
    w.settingsRepository.getAllStrict = strict;
    w.setting('AUDIT_PDF_REMINDER_HOUR', 9);
  }
  // a check whose read never answers
  const fresh = w.stockTakesRepository.getAllFresh;
  w.stockTakesRepository.getAllFresh = () => new Promise(() => {});
  const hung = reminder.tick(w.makeBot(), { now: morning() });
  void hung;
  await new Promise((r) => setImmediate(r));
  w.stockTakesRepository.getAllFresh = fresh;
  assert.equal((await reminder.tick(w.makeBot(), { now: morning() })).skipped, 'running', 'one check at a time');
  // fifteen minutes on, the hung check is given up on
  const realNow = Date.now;
  Date.now = () => realNow() + reminder.STUCK_MS + 1000;
  let out;
  try { out = await reminder.tick(w.makeBot(), { now: morning() }); } finally { Date.now = realNow; }
  assert.equal(out.ran, true);
  assert.equal(out.reminded, 1);
  reminder._reset();
});

/* ───────────────────────────── the switch, and the cards ───────────────────────────── */

test('the switch holds through a Settings outage, and a cell that starts as "off" is off', async () => {
  owedKano();
  w.setting('AUDIT_FINAL_PDF', '0 (off)');
  assert.equal(await finalPdf.isOn(), false);
  const strict = w.settingsRepository.getAllStrict;
  w.settingsRepository.getAllStrict = async () => { throw new Error('Settings is not answering'); };
  try {
    assert.equal(await finalPdf.isOn(), false, 'the last value read stands: the lenient read would answer "on"');
    const bot = w.makeBot();
    await w.sendDoc(bot, '4242', { id: 'F1' });
    assert.match(bot.last('4242').text, /^To upload a receipt/);
    // a process that never read the sheet: off until it is read
    finalPdf._internals.forgetSwitch();
    assert.equal(await finalPdf.isOn(), false);
  } finally {
    w.settingsRepository.getAllStrict = strict;
    w.setting('AUDIT_FINAL_PDF', 1);
  }
  assert.equal(await finalPdf.isOn(), true);
});

test('the admins\' card is one message, whatever the store, the names and the lists', () => {
  const names = {};
  for (let i = 0; i < 60; i += 1) names[4000 + i] = `A person with quite a long name, number ${i}`;
  for (const total of [1, 12, 150, 400, 1200]) {
    const designs = [];
    for (let i = 1; i <= total; i += 1) {
      designs.push({
        design: `9${String(i).padStart(4, '0')}-A-VERY-LONG-DESIGN-CODE-${i}`, fullBales: 1, looseThans: 0,
        matches: i % 3 !== 0, superseded: i % 5 === 0, done: i % 3 !== 0 && i % 5 !== 0,
        row: i % 7 ? { auditor: String(4000 + (i % 60)), audited_at: '2026-12-24T09:00:00.000Z', counted_bales: 120, counted_bundles: 33 } : null,
      });
    }
    const card = cards.adminCard({
      store: 'S'.repeat(300), location: 'L'.repeat(200), byName: 'B'.repeat(400), at: '2026-12-28T15:42:00.000Z',
      fileCount: 5, designs, askedDay: '2026-12-24', names, subId: 'ST-x',
    });
    assert.ok(card.text.length <= 4096, `${total} designs: ${card.text.length} characters`);
    assert.match(card.text, /\nFigures changed since: /);
    assert.equal(card.keyboard.inline_keyboard[0][0].callback_data, 'wai:fs:r:ST-x');
  }
  // a small store is printed whole
  const small = cards.adminCard({
    store: 'Kano office', location: 'Kano', byName: 'Yarima', at: '2026-12-28T15:42:00.000Z', fileCount: 1, subId: 'ST-y',
    designs: [{ design: '9006', fullBales: 1, looseThans: 0, matches: true, superseded: false, done: true, row: { auditor: '4242', audited_at: '2026-12-24T09:00:00.000Z', counted_bales: 1, counted_bundles: 0 } }],
    askedDay: '2026-12-24', names: { 4242: 'Yarima' },
  });
  assert.equal(small.text, '📎 Audit final submission · Kano office (Kano)\nBy Yarima · 28-Dec-2026 16:42 · 1 PDF\n1 of 1 design reconciled · asked 24-Dec-2026\n\n1. 9006 · 1B · 24-Dec\nCounted by: Yarima 1\nFigures changed since: none');
});
