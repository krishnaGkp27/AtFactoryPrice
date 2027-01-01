'use strict';

/**
 * AUD-P1 — the audit's final step, through the REAL controller: a count
 * that completes a store asks the person who counted for the PDF; the step
 * takes PDF files only; Submit records one submission and sends every other
 * admin the PDF and one card with the figures; an admin can ask for a new
 * one; the person's own cards never show a figure.
 *
 * The tests run in order and share one small world:
 *   Kano office   9006 (one sealed bale) and 9018 (one loose than)  → counted on the tap pad
 *   IDUMOTA       44200 and 77032 (one sealed bale each)            → counted by a typed sheet
 */

process.env.ADMIN_IDS = '777,888';
process.env.EMPLOYEE_IDS = '4242,4343';

const test = require('node:test');
const assert = require('node:assert/strict');
const { setup } = require('../helpers/auditPdfFixture');

const NAMES = { 4242: 'Yarima', 4343: 'Abdul', 777: 'Musa', 888: 'Krishna' };
const w = setup({
  names: NAMES,
  stock: [
    { packageNo: 'K1', design: '9006', shade: '1', warehouse: 'Kano office', status: 'available', yards: 30 },
    { packageNo: 'K1', design: '9006', shade: '1', warehouse: 'Kano office', status: 'available', yards: 30 },
    { packageNo: 'K2', design: '9018', shade: '2', warehouse: 'Kano office', status: 'available', yards: 30 },
    { packageNo: 'K2', design: '9018', shade: '2', warehouse: 'Kano office', status: 'sold', yards: 30, soldTo: 'X' },
    { packageNo: 'L1', design: '44200', shade: '1', warehouse: 'IDUMOTA', status: 'available', yards: 150 },
    { packageNo: 'L2', design: '77032', shade: '1', warehouse: 'IDUMOTA', status: 'available', yards: 150 },
  ],
});
const { finalPdf, cards, fmtDate } = w;
const TAG = finalPdf.storeTag('Kano office');
const today = () => w.dayAgo(0);
const dMon = (iso) => cards.dayMon(iso);
/** No stock figure: no `3B`, `12t`, yards or bundles on a card of the person. */
const NO_FIGURE = /\b\d+\s?(B|t|bd|yds?|yards|bales?|bundles?|thans?)\b/;

let requestCardId = null;
let subId = null;

test('a count that does not complete the store asks for nothing', async () => {
  const bot = w.makeBot();
  await w.openStore(bot, '4242', 'Kano office');
  assert.ok(!/📎/.test(bot.last('4242').text), 'no final-PDF line before anything is complete');
  await w.padCount(bot, '4242', '9006', ['1']);
  const screen = bot.last('4242');
  assert.match(screen.text, /Reconciled 1\/2 designs\n\nTap a design/);
  assert.ok(!/📎/.test(screen.text));
  assert.ok(!screen.kb.some((b) => /Attach/.test(b.text)));
  assert.equal((await w.pdfRows('Kano office')).length, 0);
  assert.equal(bot.to('4242').filter((c) => /final step/.test(c.args.text || '')).length, 0);
});

test('the count that completes the store asks the person who counted, in their own chat', async () => {
  const bot = w.makeBot();
  await w.openStore(bot, '4242', 'Kano office');
  await w.padCount(bot, '4242', '9018', ['0', 'p', '1']);

  // one request on the record, about the store, not a design
  const rows = await w.pdfRows('Kano office');
  assert.equal(rows.length, 1);
  const r = rows[0];
  assert.equal(r.result, 'pdf_requested');
  assert.equal(r.design, '');
  assert.equal(r.auditor, '4242');
  assert.deepEqual(finalPdf.noteOf(r), { pdf: 1, ask: '4242', n: 2, from: today(), to: today() });

  // the checklist says it, with the button first
  const checklist = bot.shown('4242').filter((s) => s.text.startsWith('🔍 Kano office — ')).pop();
  assert.match(checklist.text, /Reconciled 2\/2 designs\n📎 Final step: send the PDF of the store's pictures\n\nTap a design/);
  assert.deepEqual(checklist.kb[0], { text: '📎 Attach the PDF', callback_data: `wai:fs:a:${TAG}` });

  // the request card: the approved words, two buttons, no figure
  const card = bot.to('4242').filter((c) => /final step/.test(c.args.text || '')).pop();
  assert.equal(card.args.text,
    `📎 Kano office · final step\nAll 2 designs reconciled · asked ${fmtDate(today())}\n\nSend one PDF with the pictures of the goods in the store.`);
  assert.deepEqual(card.args.opts.reply_markup.inline_keyboard, [
    [{ text: '📎 Attach the PDF', callback_data: `wai:fs:a:${TAG}` }],
    [{ text: '↩ Not now', callback_data: `wai:fs:n:${TAG}` }],
  ]);
  assert.ok(!NO_FIGURE.test(card.args.text));
  assert.equal(card.args.opts.parse_mode, undefined);
  requestCardId = card.result.message_id;

  // nobody else was told anything
  for (const other of ['777', '888', '4343']) assert.equal(bot.to(other).length, 0, `nothing to ${other}`);
});

test('a second look at the checklist opens no second request; ↩ Not now only answers', async () => {
  const bot = w.makeBot();
  await w.openStore(bot, '4242', 'Kano office');
  assert.match(bot.last('4242').text, /📎 Final step/);
  await w.tap(bot, `wai:fs:n:${TAG}`, '4242', requestCardId);
  assert.ok(bot.toasts().some((t) => /reminded on the next working morning/.test(t)));
  assert.equal((await w.pdfRows('Kano office')).length, 1);
  // another person sees who is asked, and has no button
  const other = w.makeBot();
  await w.openStore(other, '4343', 'Kano office');
  assert.match(other.last('4343').text, new RegExp(`📎 Final PDF: waiting for Yarima since ${dMon(today())}`));
  assert.ok(!other.last('4343').kb.some((b) => /Attach/.test(b.text)));
  // an admin who did not count: the same
  const admin = w.makeBot();
  await w.openStore(admin, '777', 'Kano office');
  assert.match(admin.last('777').text, /📎 Final PDF: waiting for Yarima/);
  assert.ok(!admin.last('777').kb.some((b) => /Attach/.test(b.text)));
  w.resetMemory();
});

test('a person who did not count cannot open the step, admin or not', async () => {
  for (const uid of ['4343', '777']) {
    const bot = w.makeBot();
    await w.tap(bot, `wai:fs:a:${TAG}`, uid, 9000);
    assert.ok(bot.toasts().includes('The PDF is asked from Yarima.'), `refused for ${uid}`);
    assert.equal(w.sessionStore.get(uid), null);
    assert.equal(bot.to(uid).length, 0);
  }
});

test('Attach opens the step; a picture and another file are refused; a PDF is listed once', async () => {
  const bot = w.makeBot();
  await w.tap(bot, `wai:fs:a:${TAG}`, '4242', requestCardId);
  let step = bot.last('4242');
  assert.equal(step.method, 'sendMessage', 'the request card is not turned into the step');
  assert.equal(step.text, `📎 Kano office · final step\n2 designs · counted ${dMon(today())}\n\nSend the PDF now, as a file (📎 → File).`);
  assert.deepEqual(step.kb, [{ text: '↩ Not now', callback_data: 'wai:fs:x' }]);
  const s = w.sessionStore.get('4242');
  assert.equal(s.type, 'wh_audit_flow');
  assert.equal(s.step, 'await_pdf');
  assert.equal(s.flowMessageId, step.id);

  await w.sendPhoto(bot, '4242');
  step = bot.last('4242');
  assert.match(step.text, /Send the PDF now, as a file \(📎 → File\)\.\n\n⚠️ That was a picture\. Send the PDF as a file/);

  await w.sendDoc(bot, '4242', { id: 'XLS', name: 'stock.xlsx', mime: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
  assert.match(bot.last('4242').text, /⚠️ stock\.xlsx is not a PDF\./);

  await w.sendDoc(bot, '4242', { id: 'FILE1', name: 'Kano office 30 Dec.pdf' });
  step = bot.last('4242');
  assert.equal(step.text, `📎 Kano office · final step\n2 designs · counted ${dMon(today())}\n\n1. Kano office 30 Dec.pdf · 14 MB\n\nSend another PDF to add it, or submit.`);
  assert.deepEqual(step.kb.map((b) => `${b.text}|${b.callback_data}`),
    ['✅ Submit|wai:fs:s', '🗑 Remove last|wai:fs:d', '❌ Cancel|wai:fs:x']);
  assert.ok(!NO_FIGURE.test(step.text.replace('14 MB', '')));

  // the same file again is taken once
  await w.sendDoc(bot, '4242', { id: 'FILE1', name: 'Kano office 30 Dec.pdf' });
  assert.match(bot.last('4242').text, /1\. Kano office 30 Dec\.pdf · 14 MB\n\nSend another PDF[^]*⚠️ Kano office 30 Dec\.pdf is already on the list\./);
  assert.equal(w.sessionStore.get('4242').fs.files.length, 1);

  // a PDF by its name alone (no type) is a PDF too
  await w.sendDoc(bot, '4242', { id: 'FILE2', name: 'second.PDF', mime: 'application/octet-stream', size: 500 * 1024 });
  assert.match(bot.last('4242').text, /2\. second\.PDF · 500 KB/);

  // 🗑 Remove last
  await w.tap(bot, 'wai:fs:d', '4242', bot.last('4242').id);
  assert.equal(w.sessionStore.get('4242').fs.files.length, 1);
  assert.ok(!/second\.PDF/.test(bot.last('4242').text));

  // not one of these files got the controller's own sentence, and nothing is on the record yet
  assert.ok(!bot.shown('4242').some((x) => /To upload a receipt/.test(x.text)));
  assert.equal((await w.pdfRows('Kano office')).length, 1);
  // every card of the step is drawn BELOW what the person sent: each is a new message, the old one taken down
  assert.ok(bot.callsTo('deleteMessage').length >= 4);
});

test('typed words and other audit buttons during the step', async () => {
  const bot = w.makeBot();
  await w.say(bot, '4242', '12');
  assert.match(bot.last('4242').text, /⚠️ Typed words are not read here\. Send the PDF as a file/);
  assert.equal(w.sessionStore.get('4242').step, 'await_pdf');
  assert.equal(w.sessionStore.get('4242').fs.files.length, 1, 'the list is kept');
});

test('Submit records one submission and sends every other admin the PDF and one card with the figures', async () => {
  const bot = w.makeBot();
  const stepId = w.sessionStore.get('4242').flowMessageId;
  await w.tap(bot, 'wai:fs:s', '4242', stepId);

  const rows = await w.pdfRows('Kano office');
  assert.deepEqual(rows.map((r) => r.result), ['pdf_requested', 'pdf_submitted']);
  const sub = rows[1];
  subId = sub.stocktake_id;
  assert.equal(sub.auditor, '4242');
  assert.equal(sub.design, '');
  const note = finalPdf.noteOf(sub);
  assert.equal(note.req, rows[0].stocktake_id);
  assert.deepEqual(note.files, [{ id: 'FILE1', u: 'U-FILE1', name: 'Kano office 30 Dec.pdf', size: 14 * 1024 * 1024 }]);
  assert.equal(note.rows.length, 2, 'the two counts it stands on');

  for (const admin of ['777', '888']) {
    const got = bot.to(admin);
    assert.equal(got.length, 2, `the PDF and one card to ${admin}`);
    assert.equal(got[0].method, 'sendDocument');
    assert.equal(got[0].args.doc, 'FILE1');
    assert.equal(got[0].args.opts.caption, '📎 Kano office · Yarima · file 1 of 1');
    const text = got[1].args.text;
    const lines = text.split('\n');
    assert.equal(lines[0], '📎 Audit final submission · Kano office (Kano)');
    assert.match(lines[1], /^By Yarima · \d{2}-[A-Z][a-z]{2}-\d{4} \d{2}:\d{2} · 1 PDF$/);
    assert.equal(lines[2], `2 of 2 designs reconciled · asked ${fmtDate(today())}`);
    assert.equal(lines[4], `1. 9006 · 1B · ${dMon(today())}`);
    assert.equal(lines[5], `2. 9018 · 1t · ${dMon(today())}`);
    assert.equal(lines[6], 'Counted by: Yarima 2');
    assert.equal(lines[7], 'Figures changed since: none');
    assert.equal(lines.length, 8);
    assert.deepEqual(got[1].args.opts.reply_markup.inline_keyboard, [[{ text: '↩️ Ask for a new PDF', callback_data: `wai:fs:r:${subId}` }]]);
  }

  // the person: the step's card becomes the receipt, with no figure; the step is over
  const done = bot.shown('4242').find((x) => x.id === stepId);
  assert.match(done.text, /^✅ Final submission sent · Kano office\n2 designs · 1 PDF · \d{2}-[A-Z][a-z]{2}-\d{4} \d{2}:\d{2}$/);
  assert.deepEqual(done.kb, [], 'the receipt is the person\'s record: it carries no button (a Menu button would turn it into the menu)');
  assert.ok(!NO_FIGURE.test(done.text.replace(/\d+ PDF/, '')));
  assert.equal(w.sessionStore.get('4242'), null);
  assert.equal(bot.to('4242').filter((c) => c.method === 'sendDocument').length, 0, 'the sender is not sent their own PDF');
  // the standing request card is settled
  const settled = bot.callsTo('editMessageText').find((c) => c.args.opts.message_id === requestCardId);
  assert.ok(settled, 'the request card was edited');
  assert.match(settled.args.text, /^📎 Kano office · final step\n✅ Sent by Yarima · /);
  assert.deepEqual(settled.args.opts.reply_markup, { inline_keyboard: [] });

  // a second tap on Submit writes nothing
  await w.tap(bot, 'wai:fs:s', '4242', stepId);
  assert.ok(bot.toasts().some((t) => /That step is closed/.test(t)));
  assert.equal((await w.pdfRows('Kano office')).length, 2);
});

test('after the PDF the checklist names it and the day before which nothing new is asked', async () => {
  const next = w.dayAgo(-7);
  const line = new RegExp(`\\n📎 Final PDF: ${fmtDate.short(today())} · Yarima · 1 file · no new request before ${dMon(next)}\\n\\nTap a design`);

  const mine = w.makeBot();
  await w.openStore(mine, '4242', 'Kano office');
  assert.match(mine.last('4242').text, line);
  assert.ok(mine.last('4242').kb.some((b) => b.text === '📎 Show the PDF' && b.callback_data === `wai:fs:v:${subId}`), 'the sender may open it');
  assert.ok(!mine.last('4242').kb.some((b) => /Attach/.test(b.text)));

  const other = w.makeBot();
  await w.openStore(other, '4343', 'Kano office');
  assert.match(other.last('4343').text, line);
  assert.ok(!other.last('4343').kb.some((b) => /Show the PDF/.test(b.text)), 'another employee has no button');
  await w.tap(other, `wai:fs:v:${subId}`, '4343', 5);
  assert.ok(other.toasts().includes('Only admins and the sender can open it.'));
  assert.equal(other.callsTo('sendDocument').length, 0);

  const admin = w.makeBot();
  await w.openStore(admin, '777', 'Kano office');
  await w.tapLabel(admin, '777', /Show the PDF/, 5);
  const docs = admin.callsTo('sendDocument');
  assert.equal(docs.length, 1);
  assert.equal(docs[0].args.chatId, '777');
  assert.equal(docs[0].args.doc, 'FILE1');
  assert.equal(docs[0].args.opts.caption, `📎 Kano office · Yarima · ${dMon(today())} · file 1 of 1`);
  w.resetMemory();
});

test('a card left from before answers and changes nothing', async () => {
  const bot = w.makeBot();
  await w.tap(bot, `wai:fs:a:${TAG}`, '4242', requestCardId);
  assert.ok(bot.toasts().includes(`Already sent by Yarima on ${dMon(today())}. No new PDF is asked for this store before ${dMon(w.dayAgo(-7))}.`));
  assert.equal(w.sessionStore.get('4242'), null);
  // a PDF sent now is not the audit's: the controller's own sentence
  await w.sendDoc(bot, '4242', { id: 'LATE' });
  assert.match(bot.last('4242').text, /^To upload a receipt/);
  assert.equal((await w.pdfRows('Kano office')).length, 2);
});

test('an admin asks for a new PDF with one tap and a reason; a second admin is told it was asked', async () => {
  const bot = w.makeBot();
  // an employee cannot
  await w.tap(bot, `wai:fs:r:${subId}`, '4242', 7001);
  await w.tap(bot, `wai:fs:rw:${subId}:u`, '4242', 7001);
  assert.equal(bot.toasts().filter((t) => t === 'Only admins can ask for a new PDF.').length, 2);
  assert.equal((await w.pdfRows('Kano office')).length, 2);

  // the reasons, and back
  await w.tap(bot, `wai:fs:r:${subId}`, '777', 7001);
  let kb = bot.callsTo('editMessageReplyMarkup').pop().args.replyMarkup.inline_keyboard;
  assert.deepEqual(kb.flat().map((b) => `${b.text}|${b.callback_data}`), [
    `📷 Pictures unclear|wai:fs:rw:${subId}:u`, `🏬 Not the whole store|wai:fs:rw:${subId}:w`,
    `📄 Wrong file|wai:fs:rw:${subId}:f`, `⬅ Back|wai:fs:rb:${subId}`,
  ]);
  await w.tap(bot, `wai:fs:rb:${subId}`, '777', 7001);
  kb = bot.callsTo('editMessageReplyMarkup').pop().args.replyMarkup.inline_keyboard;
  assert.deepEqual(kb, [[{ text: '↩️ Ask for a new PDF', callback_data: `wai:fs:r:${subId}` }]]);

  // one reason: recorded, and the sender is asked again
  await w.tap(bot, `wai:fs:rw:${subId}:u`, '777', 7001);
  const rows = await w.pdfRows('Kano office');
  assert.deepEqual(rows.map((r) => r.result), ['pdf_requested', 'pdf_submitted', 'pdf_returned']);
  assert.equal(rows[2].auditor, '777');
  assert.deepEqual(finalPdf.noteOf(rows[2]), { pdf: 1, sub: subId, ask: '4242', why: 'u' });
  const asked = bot.to('4242').pop();
  assert.equal(asked.args.text,
    '📎 Kano office · final step\nA new PDF is asked by Musa: the pictures are unclear.\n\nSend one PDF with the pictures of the goods in the store.');
  requestCardId = asked.result.message_id;

  // the other admin's tap on their own copy
  await w.tap(bot, `wai:fs:rw:${subId}:w`, '888', 7002);
  assert.ok(bot.toasts().includes('Already asked by Musa.'));
  assert.equal((await w.pdfRows('Kano office')).length, 3);
});

test('the PDF sent plainly, with no screen open, opens the step with that file; the second PDF is recorded', async () => {
  const bot = w.makeBot();
  assert.equal(w.sessionStore.get('4242'), null);
  await w.sendDoc(bot, '4242', { id: 'FILE9', name: 'whole store.pdf', size: 3 * 1024 * 1024 });
  const step = bot.last('4242');
  assert.match(step.text, /^📎 Kano office · final step\n2 designs · counted .*\n\n1\. whole store\.pdf · 3 MB\n\nSend another PDF to add it, or submit\.\n\n⚠️ Taken as the PDF of the pictures of Kano office\. Another document\? Tap ❌ Cancel\.$/,
    'a file that opened the step says where it went');
  assert.ok(!bot.shown('4242').some((x) => /To upload a receipt/.test(x.text)));

  await w.tap(bot, 'wai:fs:s', '4242', step.id);
  const rows = await w.pdfRows('Kano office');
  assert.deepEqual(rows.map((r) => r.result), ['pdf_requested', 'pdf_submitted', 'pdf_returned', 'pdf_submitted']);
  assert.equal(finalPdf.noteOf(rows[3]).req, rows[0].stocktake_id, 'the same request: a send-back opens no new one');
  for (const admin of ['777', '888']) {
    assert.equal(bot.to(admin).filter((c) => c.method === 'sendDocument' && c.args.doc === 'FILE9').length, 1);
  }
  const state = finalPdf.pdfState(rows);
  assert.equal(state.owed, false);
  assert.equal(state.goodSub.stocktake_id, rows[3].stocktake_id);
  // the week is still counted from the day the request was opened
  assert.equal(finalPdf.nextRequestDay(state, 7, 0) - finalPdf.rowDayNo(rows[0], 0), 7);
});

test('a typed sheet that completes a store asks ONCE, in the sender\'s own chat, never in the group', async () => {
  const bot = w.makeBot();
  const GROUP = '-100123';
  await w.say(bot, '4343', 'AUDIT IDUMOTA\n44200 = 1\n77032 = 1', GROUP);
  const rows = await w.pdfRows('IDUMOTA');
  assert.equal(rows.length, 1, 'one request for the whole sheet, not one per line');
  assert.equal(finalPdf.noteOf(rows[0]).ask, '4343');
  assert.equal(finalPdf.noteOf(rows[0]).n, 2);
  // the count's own reply went to the group; the request card went to the person
  assert.ok(bot.to(GROUP).some((c) => /Audit results — IDUMOTA/.test(c.args.text || '')));
  assert.ok(!bot.to(GROUP).some((c) => /final step/.test(c.args.text || '')), 'nothing about the PDF in the group');
  const card = bot.to('4343').filter((c) => /final step/.test(c.args.text || ''));
  assert.equal(card.length, 1);
  assert.match(card[0].args.text, /^📎 IDUMOTA · final step\nAll 2 designs reconciled · asked /);
});

test('a file sent in a group, and a PDF from a person with nothing to send, get the controller\'s own sentence', async () => {
  const bot = w.makeBot();
  // 4343 owes IDUMOTA's PDF, but a group chat is never the step
  await w.sendDoc(bot, '4343', { id: 'G1' }, '-100123');
  assert.match(bot.to('-100123').pop().args.text, /^To upload a receipt/);
  assert.equal(w.sessionStore.get('4343'), null);
  // 888 has no audit business
  await w.sendDoc(bot, '888', { id: 'N1' });
  assert.match(bot.last('888').text, /^To upload a receipt/);
  // a picture from the person who owes a PDF, with no step open: not taken either
  await w.sendPhoto(bot, '4343');
  assert.match(bot.last('4343').text, /^To upload a receipt/);
  assert.equal((await w.pdfRows('IDUMOTA')).length, 1);
});

test('another audit button tapped during the step closes it and shows the checklist; ❌ Cancel drops the files', async () => {
  const bot = w.makeBot();
  const tag = finalPdf.storeTag('IDUMOTA');
  await w.tap(bot, `wai:fs:a:${tag}`, '4343', 8000);
  await w.sendDoc(bot, '4343', { id: 'ID1', name: 'idumota.pdf' });
  assert.equal(w.sessionStore.get('4343').fs.files.length, 1);
  // an old checklist chip
  await w.tap(bot, 'wai:ck:0', '4343', 8001);
  assert.ok(bot.toasts().includes('The PDF step was closed. The files were not sent.'));
  assert.equal(w.sessionStore.get('4343').step, 'checklist');
  assert.equal(w.sessionStore.get('4343').fs, undefined);
  assert.match(bot.last('4343').text, /^🔍 IDUMOTA — /);
  assert.match(bot.last('4343').text, /📎 Final step: send the PDF/);

  // from the checklist the card itself becomes the step, and ↩ Not now returns to the checklist
  const listId = w.sessionStore.get('4343').flowMessageId;
  await w.tapLabel(bot, '4343', /Attach the PDF/, listId);
  assert.equal(w.sessionStore.get('4343').step, 'await_pdf');
  assert.equal(bot.last('4343').method, 'editMessageText', 'drawn in place of the checklist');
  assert.equal(bot.last('4343').id, listId);
  assert.ok(!/not kept/.test(bot.last('4343').text), 'the person was told when the step closed');
  await w.tap(bot, 'wai:fs:x', '4343', listId);
  assert.equal(w.sessionStore.get('4343').step, 'checklist');
  assert.match(bot.last('4343').text, /^🔍 IDUMOTA — /);

  // opened from the request card: ❌ Cancel ends it, the card is taken down, nothing is recorded
  w.sessionStore.clear('4343');
  await w.tap(bot, `wai:fs:a:${tag}`, '4343', 8000);
  await w.sendDoc(bot, '4343', { id: 'ID1', name: 'idumota.pdf' });
  const stepId = w.sessionStore.get('4343').flowMessageId;
  await w.tap(bot, 'wai:fs:x', '4343', stepId);
  assert.equal(w.sessionStore.get('4343'), null);
  assert.ok(bot.callsTo('deleteMessage').some((c) => c.args.messageId === stepId));
  assert.ok(bot.toasts().includes('Closed. The files were not sent.'));
  assert.equal((await w.pdfRows('IDUMOTA')).length, 1);
});

test('a list that was lost without a word (an hour idle, a restart) is said when the step opens again', async () => {
  const bot = w.makeBot();
  const tag = finalPdf.storeTag('IDUMOTA');
  await w.tap(bot, `wai:fs:a:${tag}`, '4343', 8000);
  await w.sendDoc(bot, '4343', { id: 'ID1', name: 'idumota.pdf' });
  w.sessionStore.clear('4343'); // as the hour's end does
  await w.tap(bot, `wai:fs:a:${tag}`, '4343', 8000);
  assert.match(bot.last('4343').text, /Send the PDF now, as a file \(📎 → File\)\.\n\n⚠️ The files you sent before were not kept\. Send the PDF again\.$/);
  assert.equal(w.sessionStore.get('4343').fs.files.length, 0);
  // said once
  w.sessionStore.clear('4343');
  await w.tap(bot, `wai:fs:a:${tag}`, '4343', 8000);
  assert.ok(!/not kept/.test(bot.last('4343').text));
  w.resetMemory();
});

test('✖ Close of an older audit card, tapped while the step is open: the step closes first and says what became of the files', async () => {
  const bot = w.makeBot();
  await w.tap(bot, `wai:fs:a:${finalPdf.storeTag('IDUMOTA')}`, '4343', 8000);
  await w.sendDoc(bot, '4343', { id: 'ID9', name: 'idumota.pdf' });
  await w.tap(bot, 'wai:close', '4343', 8001);
  assert.equal(bot.toasts().pop(), 'The PDF step was closed. The files were not sent.');
  assert.equal(w.sessionStore.get('4343').step, 'checklist', 'the audit is on the store\'s checklist');
  assert.match(bot.last('4343').text, /^🔍 IDUMOTA/);
  // ✖ Close on that checklist closes the audit
  await w.tap(bot, 'wai:close', '4343', w.sessionStore.get('4343').flowMessageId);
  assert.equal(w.sessionStore.get('4343'), null);
  assert.match(bot.last('4343').text, /Audit closed/);
  w.resetMemory();
});

test('switched off: no line, no request, and a PDF gets the controller\'s own sentence', async () => {
  w.setting('AUDIT_FINAL_PDF', 0);
  try {
    const bot = w.makeBot();
    await w.openStore(bot, '4343', 'IDUMOTA');
    assert.match(bot.last('4343').text, /Reconciled 2\/2 designs\n\nTap a design/, 'the checklist reads as before');
    assert.ok(!bot.last('4343').kb.some((b) => /📎/.test(b.text)));
    w.resetMemory();
    await w.sendDoc(bot, '4343', { id: 'OFF1' });
    assert.match(bot.last('4343').text, /^To upload a receipt/);
    await w.tap(bot, `wai:fs:a:${finalPdf.storeTag('IDUMOTA')}`, '4343', 8000);
    assert.ok(bot.toasts().includes('The final PDF step is switched off.'));
    assert.equal(w.sessionStore.get('4343'), null);
  } finally {
    w.setting('AUDIT_FINAL_PDF', 1);
  }
});

test('every button of the step fits Telegram, with a long store name', () => {
  const long = 'A warehouse with a very long name that an owner could type in Settings one day';
  const tag = finalPdf.storeTag(long);
  const all = [
    ...cards.requestCard({ store: long, n: 150, askedDay: '2026-12-24' }).keyboard.inline_keyboard.flat(),
    ...cards.stepCard({ store: long, n: 150, from: '2026-12-01', to: '2026-12-24', files: [{ name: 'x.pdf', size: 1 }] }).keyboard.inline_keyboard.flat(),
    ...cards.returnKeyboard('ST-mjq3k2abcd-1f3c9a').inline_keyboard.flat(),
    ...cards.closeKeyboard('ST-mjq3k2abcd-1f3c9a').inline_keyboard.flat(),
    ...cards.adminKeyboard('ST-mjq3k2abcd-1f3c9a').inline_keyboard.flat(),
    ...cards.closeAsk('ST-mjq3k2abcd-1f3c9a').inline_keyboard.flat(),
  ];
  for (const b of all) assert.ok(Buffer.byteLength(b.callback_data) <= 64, `${b.callback_data} fits`);
  assert.equal(tag.length, 8);
});

test('the admins\' card of a large store stays one message, and names the designs it could not print', () => {
  const designs = [];
  for (let i = 1; i <= 220; i += 1) {
    designs.push({
      design: `90${String(i).padStart(3, '0')}-LONGCODE`, fullBales: 12, looseThans: 3, matches: i % 9 !== 0, superseded: false, done: i % 9 !== 0,
      row: { auditor: i % 2 ? '4242' : '4343', audited_at: '2026-12-24T09:00:00.000Z', counted_bales: 12, counted_bundles: 3 },
    });
  }
  const card = cards.adminCard({
    store: 'IDUMOTA', location: 'Lagos', byName: 'Yarima', at: '2026-12-28T15:42:00.000Z', fileCount: 5,
    designs, askedDay: '2026-12-24', names: { 4242: 'Yarima', 4343: 'Abdul' }, subId: 'ST-x',
  });
  assert.ok(card.text.length <= 4096, `one message: ${card.text.length}`);
  assert.match(card.text, /…and \d+ more: /);
  assert.match(card.text, /\nCounted by: Yarima 110 · Abdul 110\n/);
  assert.match(card.text, /\nFigures changed since: 90009-LONGCODE, /);
  assert.match(card.text, /^📎 Audit final submission · IDUMOTA \(Lagos\)\nBy Yarima · 28-Dec-2026 16:42 · 5 PDFs\n\d+ of 220 designs reconciled · asked 24-Dec-2026\n/);
});
