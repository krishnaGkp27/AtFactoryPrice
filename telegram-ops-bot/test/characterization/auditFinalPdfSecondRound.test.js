'use strict';

/**
 * AUD-P1 — what the second independent review of the build found, and the
 * paths its planted faults showed to be untested: who is asked when the
 * person named left and a figure moved, a late tap after a lost answer, the
 * two notices to the admins, what the morning check remembers across a
 * restart, a closing by the bot that nobody could be told at first, a stock
 * sheet that answers empty, a PDF sent in the middle of a count, a PDF sent
 * on a checklist that says "send the PDF", admins who could not be reached.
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
const { finalPdf, cards, reminder, flow, sheets } = w;
w.setting('ATTENDANCE_WORKING_DAYS', 'Mon,Tue,Wed,Thu,Fri,Sat,Sun');

const KANO = 'Kano office';
const IDU = 'IDUMOTA';
const TAG = finalPdf.storeTag(KANO);
/** 10:00 Lagos on the day `plus` days from today. */
const morning = (plus = 0, hour = 10) => new Date(`${w.dayAgo(-plus)}T${String(hour).padStart(2, '0')}:00:00+01:00`);
const MENU = { text: '🏠 Menu', callback_data: 'act:__back__' };

function kanoCounted({ days = 1, by = '4242', days2 = days, by2 = by } = {}) {
  w.seed({ warehouse: KANO, location: 'Kano', design: '9006', sheet_bales: 1, sheet_bundles: 0, counted_bales: 1, counted_bundles: 0, auditor: by, at: w.ago(days, 10) });
  w.seed({ warehouse: KANO, location: 'Kano', design: '9018', sheet_bales: 0, sheet_bundles: 1, counted_bales: 0, counted_bundles: 1, auditor: by2, at: w.ago(days2, 11) });
}
function idumotaCounted(by = '4242', days = 1) {
  w.seed({ warehouse: IDU, location: 'Lagos', design: '44200', sheet_bales: 1, sheet_bundles: 0, counted_bales: 1, counted_bundles: 0, auditor: by, at: w.ago(days, 10) });
}
const request = (days, ask = '4242', o = {}) => w.seed({ warehouse: KANO, location: 'Kano', result: 'pdf_requested', auditor: 'auto', at: w.ago(days, 9), note: { pdf: 1, ask, n: 2 }, ...o });
function owedKano(ask = '4242') { w.wipe(); kanoCounted(); return request(1, ask); }
const results = async (store = KANO) => (await w.pdfRows(store)).map((r) => r.result);
async function stepWithFile(bot, uid = '4242', file = { id: 'F1', name: 'kano.pdf' }) {
  await w.tap(bot, `wai:fs:a:${TAG}`, uid, 9000);
  await w.sendDoc(bot, uid, file);
  return w.sessionStore.get(uid).flowMessageId;
}
/** Telegram refuses every send to these chats until the returned function is called. */
function refuse(bot, ids) {
  const real = { sendMessage: bot.sendMessage, sendDocument: bot.sendDocument };
  for (const m of ['sendMessage', 'sendDocument']) {
    bot[m] = async (...a) => { if (ids.includes(String(a[0]))) throw new Error('403 Forbidden: bot was blocked by the user'); return real[m](...a); };
  }
  return () => Object.assign(bot, real);
}

/* ───────────────────────────── the record and who is sent what ───────────────────────────── */

test('two PDFs are submitted: both are on the record and both reach each admin, in order', async () => {
  owedKano();
  const bot = w.makeBot();
  await stepWithFile(bot, '4242', { id: 'F1', name: 'a.pdf' });
  await w.sendDoc(bot, '4242', { id: 'F2', name: 'b.pdf' });
  await w.tap(bot, 'wai:fs:s', '4242', w.sessionStore.get('4242').flowMessageId);
  const sub = (await w.pdfRows(KANO)).find((r) => r.result === 'pdf_submitted');
  assert.deepEqual(finalPdf.noteOf(sub).files.map((f) => f.id), ['F1', 'F2']);
  for (const admin of ['777', '888']) {
    assert.deepEqual(bot.to(admin).filter((c) => c.method === 'sendDocument').map((c) => c.args.doc), ['F1', 'F2']);
    assert.match(bot.to(admin).find((c) => c.method === 'sendMessage').args.text, /· 2 PDFs\n/);
  }
});

test('a counter who is not the person asked sends it: the record and the cards name the sender, and the asked person\'s card is settled', async () => {
  w.wipe(); kanoCounted({ by: '4242', by2: '4343' }); request(1, '4343');
  const bot = w.makeBot();
  const live = await cards.sendRequestCard(bot, '4343', cards.requestCard({ store: KANO, n: 2 }), { store: KANO });
  await stepWithFile(bot, '4242', { id: 'F1', name: 'a.pdf' });
  await w.tap(bot, 'wai:fs:s', '4242', w.sessionStore.get('4242').flowMessageId);
  const sub = (await w.pdfRows(KANO)).find((r) => r.result === 'pdf_submitted');
  assert.equal(sub.auditor, '4242', 'the sender, not the person asked');
  assert.match(bot.to('777').find((c) => c.method === 'sendMessage').args.text, /\nBy Yarima · /);
  const settled = bot.shown('4343').find((s) => s.method === 'editMessageText' && s.id === live.messageId);
  assert.ok(settled && /✅ Sent by Yarima/.test(settled.text) && settled.kb.length === 0, 'the asked person\'s card is settled');
});

test('five files is the most, and the step lives an hour', async () => {
  owedKano();
  const bot = w.makeBot();
  await w.tap(bot, `wai:fs:a:${TAG}`, '4242', 9000);
  assert.equal(w.sessionStore.get('4242').ttlMs, 60 * 60 * 1000);
  for (let i = 1; i <= 5; i += 1) await w.sendDoc(bot, '4242', { id: `F${i}`, name: `f${i}.pdf` });
  assert.match(bot.last('4242').text, /That is the most \(5 files\)\. Submit when ready\./);
  await w.sendDoc(bot, '4242', { id: 'F6', name: 'f6.pdf' });
  assert.equal(w.sessionStore.get('4242').fs.files.length, 5);
  assert.match(bot.last('4242').text, /⚠️ 5 files is the most\. Submit, or remove one\./);
  assert.equal(w.sessionStore.get('4242').ttlMs, 60 * 60 * 1000, 'every file renews the hour');
});

test('Submit after an admin closed the request: said in words, nothing recorded, the card carries the way to the menu', async () => {
  const r = owedKano();
  const bot = w.makeBot();
  await stepWithFile(bot, '4242', { id: 'F1', name: 'a.pdf' });
  w.seed({ warehouse: KANO, location: 'Kano', result: 'pdf_closed', auditor: '777', at: new Date().toISOString(), note: { pdf: 1, req: r, why: 'a' } });
  await w.tap(bot, 'wai:fs:s', '4242', w.sessionStore.get('4242').flowMessageId);
  assert.deepEqual(await results(), ['pdf_requested', 'pdf_closed']);
  const last = bot.last('4242');
  assert.match(last.text, /The PDF is not asked for any more\.\nYour files were not recorded\.$/);
  assert.deepEqual(last.kb, [MENU]);
  assert.equal(w.sessionStore.get('4242'), null);
});

test('the request card is settled when the PDF was sent plainly (the card was never tapped)', async () => {
  owedKano();
  const bot = w.makeBot();
  const live = await cards.sendRequestCard(bot, '4242', cards.requestCard({ store: KANO, n: 2 }), { store: KANO });
  await w.sendDoc(bot, '4242', { id: 'F1', name: 'a.pdf' });
  await w.tap(bot, 'wai:fs:s', '4242', w.sessionStore.get('4242').flowMessageId);
  const settled = bot.shown('4242').find((s) => s.method === 'editMessageText' && s.id === live.messageId);
  assert.ok(settled && /✅ Sent by Yarima/.test(settled.text));
});

/* ───────────────────────────── a late tap after the store moved on ───────────────────────────── */

test('a Close button left from an earlier request closes nothing of this week, whoever taps it, and tells the person nothing', async () => {
  for (const admin of ['888', '777']) { // 777 closed the old request itself: after a restart its tap must not be taken for a lost answer
    w.wipe(); kanoCounted({ days: 9 });
    const r1 = request(8);
    w.seed({ warehouse: KANO, location: 'Kano', result: 'pdf_closed', auditor: '777', at: w.ago(7, 9), note: { pdf: 1, req: r1, why: 'a' } });
    request(1);
    const bot = w.makeBot();
    await w.tap(bot, `wai:fs:cw:${r1}:a`, admin, 7000);
    assert.deepEqual(await results(), ['pdf_requested', 'pdf_closed', 'pdf_requested'], `tapped by ${admin}`);
    assert.equal(bot.toasts().pop(), 'Nothing is owed for that request any more.');
    assert.equal(bot.to('4242').length, 0, 'the person asked this week is told nothing');
  }
});

test('an admin\'s own closing whose answer was lost is finished by their next tap, while it is still the store\'s last word', async () => {
  w.wipe(); kanoCounted({ days: 2 });
  const r1 = request(1);
  w.seed({ warehouse: KANO, location: 'Kano', result: 'pdf_closed', auditor: '777', at: new Date().toISOString(), note: { pdf: 1, req: r1, why: 'g' } });
  const bot = w.makeBot();
  await w.tap(bot, `wai:fs:cw:${r1}:a`, '777', 7000);
  assert.equal(bot.toasts().pop(), 'Closed.');
  assert.equal(bot.to('4242').length, 1, 'the person is told once');
  assert.match(bot.to('4242')[0].args.text, /The PDF is no longer asked \(closed by Musa: /);
  // a second tap finishes nothing twice
  await w.tap(bot, `wai:fs:cw:${r1}:a`, '777', 7000);
  assert.equal(bot.to('4242').length, 1);
  assert.equal((await results()).filter((x) => x === 'pdf_closed').length, 1);
});

test('an admin\'s tap that was finished before a restart is not finished a second time', async () => {
  const jobs = w.fakeJobRuns();
  try {
    w.wipe(); kanoCounted({ days: 3 });
    const r = request(2, '4343');
    w.seed({ id: 'S1', warehouse: KANO, location: 'Kano', result: 'pdf_submitted', auditor: '4343', at: w.ago(1, 9), note: { pdf: 1, req: r, files: [{ id: 'F1', u: 'U1', name: 'a.pdf', size: 1 }], rows: [] } });
    const bot = w.makeBot();
    await w.tap(bot, 'wai:fs:rw:S1:u', '777', 7000);
    assert.equal(bot.toasts().pop(), 'Asked.');
    assert.equal(bot.to('4343').length, 1);
    // a restart; the same admin taps the same reason on another copy of the card
    flow._internals._reset();
    reminder._reset();
    await w.tap(bot, 'wai:fs:rw:S1:u', '777', 7001);
    assert.equal(bot.toasts().pop(), 'Already asked by Musa.');
    assert.equal(bot.to('4343').length, 1, 'the worker is not asked twice');
  } finally { jobs.restore(); w.resetMemory(); }
});

test('a "new PDF" tap whose send-back is on record: finished while it still asks, refused once a new PDF followed it', async () => {
  // still asking: the same admin's tap finishes it (the card goes to the sender)
  w.wipe(); kanoCounted({ days: 3 });
  let r = request(2, '4343');
  w.seed({ id: 'S1', warehouse: KANO, location: 'Kano', result: 'pdf_submitted', auditor: '4343', at: w.ago(1, 9), note: { pdf: 1, req: r, files: [{ id: 'F1', u: 'U1', name: 'a.pdf', size: 1 }], rows: [] } });
  w.seed({ warehouse: KANO, location: 'Kano', result: 'pdf_returned', auditor: '777', at: w.ago(1, 10), note: { pdf: 1, sub: 'S1', ask: '4343', why: 'u' } });
  let bot = w.makeBot();
  await w.tap(bot, 'wai:fs:rw:S1:u', '777', 7000);
  assert.equal(bot.toasts().pop(), 'Asked.');
  assert.equal(bot.to('4343').length, 1);
  assert.match(bot.to('4343')[0].args.text, /A new PDF is asked by Musa/);

  // the sender has sent a new PDF since: nothing is owed, and the late tap tells them nothing
  w.wipe(); kanoCounted({ days: 3 });
  r = request(2, '4343');
  w.seed({ id: 'S1', warehouse: KANO, location: 'Kano', result: 'pdf_submitted', auditor: '4343', at: w.ago(1, 9), note: { pdf: 1, req: r, files: [{ id: 'F1', u: 'U1', name: 'a.pdf', size: 1 }], rows: [] } });
  w.seed({ warehouse: KANO, location: 'Kano', result: 'pdf_returned', auditor: '777', at: w.ago(1, 10), note: { pdf: 1, sub: 'S1', ask: '4343', why: 'u' } });
  w.seed({ id: 'S2', warehouse: KANO, location: 'Kano', result: 'pdf_submitted', auditor: '4343', at: w.ago(1, 12), note: { pdf: 1, req: r, files: [{ id: 'F2', u: 'U2', name: 'b.pdf', size: 1 }], rows: [] } });
  bot = w.makeBot();
  await w.tap(bot, 'wai:fs:rw:S1:u', '777', 7000);
  assert.equal(bot.toasts().pop(), 'Already asked by Musa.');
  assert.equal(bot.to('4343').length, 0, 'the sender is not asked for a PDF that is not owed');
  assert.equal((await results()).length, 4, 'nothing was written');
});

/* ───────────────────────────── the morning check ───────────────────────────── */

test('the person asked left and the other counter\'s figure moved with a sale: that counter is asked all the same', async () => {
  w.wipe();
  // 9006 counted by Bello (5555, no longer a user); 9018 counted by Abdul when the store held 5 loose thans (it holds 1 now)
  w.seed({ warehouse: KANO, location: 'Kano', design: '9006', sheet_bales: 1, sheet_bundles: 0, counted_bales: 1, counted_bundles: 0, auditor: '5555', at: w.ago(3, 10) });
  w.seed({ warehouse: KANO, location: 'Kano', design: '9018', sheet_bales: 0, sheet_bundles: 5, counted_bales: 0, counted_bundles: 5, auditor: '4343', at: w.ago(3, 11) });
  request(2, '5555');
  const ctx = await finalPdf.readStore(KANO);
  assert.equal(finalPdf.mayAttach('4343', ctx.state, ctx.snap), true, 'Abdul may send it');
  assert.equal(finalPdf.personToAsk(ctx.snap, ctx.state), '4343', 'and is the one to ask');
  const bot = w.makeBot();
  const out = await reminder.tick(bot, { now: morning() });
  assert.equal(out.reminded, 1);
  assert.equal(bot.to('4343').length, 1);
  assert.match(bot.to('4343')[0].args.text, /^📎 Kano office · final step/);
  assert.equal(bot.to('5555').length, 0);
});

test('the admins get the notice "at once" and, three days on, the notice that it is still not sent: two marks, two notices', async () => {
  const jobs = w.fakeJobRuns();
  try {
    w.wipe();
    // nobody who counted can be asked
    w.seed({ warehouse: KANO, location: 'Kano', design: '9006', sheet_bales: 1, sheet_bundles: 0, counted_bales: 1, counted_bundles: 0, auditor: '5555', at: w.ago(1, 10) });
    w.seed({ warehouse: KANO, location: 'Kano', design: '9018', sheet_bales: 0, sheet_bundles: 1, counted_bales: 0, counted_bundles: 1, auditor: '5555', at: w.ago(1, 11) });
    const r = request(1, '');
    const bot = w.makeBot();
    let out = await reminder.tick(bot, { now: morning() });
    assert.equal(out.told, 1);
    assert.equal(bot.to('777').length, 1);
    assert.match(bot.to('777')[0].args.text, /final PDF: nobody to ask|nobody/);
    assert.ok(jobs.rows.some((x) => x.job === `${reminder.TOLD_JOB}${r}:now`), 'the notice given at once has a mark of its own');
    // the same day again, and the next day: nothing more
    out = await reminder.tick(bot, { now: morning(0, 11) });
    assert.equal(out.skipped, 'done');
    out = await reminder.tick(bot, { now: morning(1) });
    assert.equal(out.told, 0);
    assert.equal(bot.to('777').length, 1);
    // owed for three days: the notice that it is still not sent comes, once
    out = await reminder.tick(bot, { now: morning(2) });
    assert.equal(out.told, 1, 'the notice after AUDIT_PDF_TELL_ADMINS_DAYS still comes');
    assert.equal(bot.to('777').length, 2);
    assert.ok(jobs.rows.some((x) => x.job === `${reminder.TOLD_JOB}${r}`));
    out = await reminder.tick(bot, { now: morning(3) });
    assert.equal(out.told, 0);
    assert.equal(bot.to('777').length, 2);
  } finally { jobs.restore(); w.resetMemory(); }
});

test('a restart on a day that is not finished asks nobody twice and tells the admins nothing twice', async () => {
  const jobs = w.fakeJobRuns();
  try {
    w.wipe(); kanoCounted({ days: 5 }); const r = request(4);
    const bot = w.makeBot();
    let out = await reminder.tick(bot, { now: morning() });
    assert.equal(out.reminded, 1);
    assert.equal(out.told, 1);
    assert.equal(bot.to('4242').length, 1);
    assert.equal(bot.to('777').length, 1);
    // the day was not recorded as done (another store kept it open), and the bot restarts
    const at = jobs.rows.findIndex((x) => x.job === reminder.JOB);
    assert.ok(at >= 0);
    jobs.rows.splice(at, 1);
    reminder._reset();
    out = await reminder.tick(bot, { now: morning(0, 11) });
    assert.equal(out.ran, true);
    assert.equal(out.reminded, 0, 'the person was asked today already');
    assert.equal(out.told, 0, 'the admins were told already');
    assert.equal(bot.to('4242').length, 1);
    assert.equal(bot.to('777').length, 1);
    assert.ok(jobs.rows.some((x) => x.job === `${reminder.REMINDED_JOB}kano office`));
    assert.ok(jobs.rows.some((x) => x.job === `${reminder.TOLD_JOB}${r}`));
  } finally { jobs.restore(); w.resetMemory(); }
});

test('a PDF owed for a store with no goods is closed by the bot; admins who cannot be reached then are told by the next check, the person once', async () => {
  const jobs = w.fakeJobRuns();
  try {
    w.wipe();
    const r = w.seed({ warehouse: 'MAIN OFFICE', location: 'Kano', result: 'pdf_requested', auditor: 'auto', at: w.ago(1, 9), note: { pdf: 1, ask: '4242', n: 1 } });
    const bot = w.makeBot();
    const back = refuse(bot, ['777', '888']);
    let out = await reminder.tick(bot, { now: morning() });
    assert.equal(out.closed, 1);
    assert.deepEqual(await results('MAIN OFFICE'), ['pdf_requested', 'pdf_closed']);
    const closing = (await w.pdfRows('MAIN OFFICE'))[1];
    assert.equal(closing.auditor, 'auto');
    assert.deepEqual(finalPdf.noteOf(closing), { pdf: 1, req: r, why: 'no_goods' });
    assert.equal(bot.to('4242').length, 1, 'the person is told');
    assert.match(bot.to('4242')[0].args.text, /The PDF is no longer asked: the store has no goods on its list\./);
    assert.equal(bot.to('777').length, 0);
    assert.notEqual((await reminder.tick(bot, { now: morning(0, 11) })).skipped, 'done', 'the day stays open: no admin knows yet');
    // the admins can be reached again: after a restart the closing is read off the sheet and told
    back();
    reminder._reset();
    out = await reminder.tick(bot, { now: morning(0, 12) });
    assert.equal(out.closed, 0, 'nothing is closed twice');
    for (const admin of ['777', '888']) {
      assert.equal(bot.to(admin).length, 1);
      assert.equal(bot.to(admin)[0].args.text, '📎 MAIN OFFICE · final PDF closed by the bot\nThe PDF is no longer asked: the store has no goods on its list.');
    }
    assert.equal(bot.to('4242').length, 1, 'the person is not told again');
    // and never again
    reminder._reset();
    await reminder.tick(bot, { now: morning(1) });
    assert.equal(bot.to('777').length, 1);
    assert.equal((await results('MAIN OFFICE')).length, 2);
  } finally { jobs.restore(); w.resetMemory(); }
});

test('a stock sheet that ANSWERS with no rows closes nothing', async () => {
  w.wipe(); kanoCounted(); request(1);
  w.seed({ warehouse: 'MAIN OFFICE', location: 'Kano', result: 'pdf_requested', auditor: 'auto', at: w.ago(1, 9), note: { pdf: 1, ask: '4242', n: 1 } });
  const kept = w.world.stock;
  w.world.stock = [];
  const bot = w.makeBot();
  try {
    const out = await reminder.tick(bot, { now: morning() });
    assert.equal(out.closed, 0);
    assert.deepEqual(await results(), ['pdf_requested'], 'Kano office dropped off the list, and its owed PDF stands');
    assert.deepEqual(await results('MAIN OFFICE'), ['pdf_requested'], 'a store that reads empty with everything else is not "without goods"');
    assert.equal(bot.to('777').length, 0);
    assert.notEqual((await reminder.tick(bot, { now: morning(0, 11) })).skipped, 'done', 'the day is not done');
  } finally { w.world.stock = kept; w.resetMemory(); }
});

test('a check that was given up on stops when it comes back: it sends nothing beside the newer one', async () => {
  w.wipe(); kanoCounted({ days: 3 }); request(2);
  const bot = w.makeBot();
  const settings = await finalPdf.readSettings();
  let alive = true;
  // the check hangs in its first read; meanwhile a newer check has taken the day
  const read = w.stockTakesRepository.getAllFresh;
  w.stockTakesRepository.getAllFresh = async () => { alive = false; return read(); };
  try {
    const out = await reminder.run(bot, { settings, today: w.dayAgo(0), alive: () => alive });
    assert.equal(out.superseded, true);
    assert.equal(out.clean, false, 'a check that was given up on never records the day');
    assert.equal(out.reminded, 0);
    assert.equal(bot.to('4242').length, 0);
  } finally { w.stockTakesRepository.getAllFresh = read; w.resetMemory(); }
});

/* ───────────────────────────── a plain PDF, and what is on screen ───────────────────────────── */

test('a PDF sent in the middle of a count is not taken: the count stays, and the request card says why', async () => {
  w.wipe();
  w.seed({ warehouse: KANO, location: 'Kano', design: '9006', sheet_bales: 1, sheet_bundles: 0, counted_bales: 1, counted_bundles: 0, auditor: '4242', at: w.ago(1, 10) });
  request(1); // owed from 4242; 9018 is open on the checklist
  const bot = w.makeBot();
  await w.openStore(bot, '4242', KANO);
  const chip = bot.last('4242').kb.find((x) => /^wai:ck:/.test(x.callback_data || '') && x.text.endsWith(' 9018'));
  await w.tap(bot, chip.callback_data, '4242', 5);
  await w.tap(bot, 'wai:k:1', '4242', 5);
  assert.equal(w.sessionStore.get('4242').step, 'count_entry');
  await w.sendDoc(bot, '4242', { id: 'F1', name: 'kano.pdf' });
  const s = w.sessionStore.get('4242');
  assert.equal(s.step, 'count_entry', 'the count is still open');
  assert.equal(s.fs, undefined);
  const card = bot.last('4242');
  assert.match(card.text, /^⚠️ That file was not taken: a count is open\. Finish it, then tap 📎 Attach the PDF and send the file\.\n\n📎 Kano office · final step/);
  assert.ok(card.kb.some((b) => b.text === '📎 Attach the PDF'));
});

test('the checklist says "send the PDF" before any request is written: a PDF sent on it opens the request and the step', async () => {
  w.wipe(); kanoCounted();
  const bot = w.makeBot();
  const list = await w.openStore(bot, '4242', KANO);
  assert.match(list.text, /📎 Final step: send the PDF of the store's pictures/);
  assert.deepEqual(await results(), []);
  await w.sendDoc(bot, '4242', { id: 'F1', name: 'kano.pdf' });
  assert.deepEqual(await results(), ['pdf_requested']);
  const req = (await w.pdfRows(KANO))[0];
  assert.equal(req.auditor, '4242', 'opened by the person who sent the PDF');
  assert.equal(finalPdf.noteOf(req).ask, '4242');
  const s = w.sessionStore.get('4242');
  assert.equal(s.step, 'await_pdf');
  assert.deepEqual(s.fs.files.map((f) => f.id), ['F1']);
  assert.equal(s.fs.fromChecklist, true);
  assert.match(bot.last('4242').text, /1\. kano\.pdf/);
});

test('PDFs are owed for two stores and the checklist of one is on screen: the file is that store\'s', async () => {
  w.wipe(); kanoCounted(); request(1);
  idumotaCounted('4242');
  w.seed({ warehouse: IDU, location: 'Lagos', result: 'pdf_requested', auditor: 'auto', at: w.ago(1, 9), note: { pdf: 1, ask: '4242', n: 1 } });
  const bot = w.makeBot();
  // no screen: the file names no store, both cards come back
  await w.sendDoc(bot, '4242', { id: 'F0', name: 'which.pdf' });
  assert.equal(w.sessionStore.get('4242'), null);
  assert.match(bot.to('4242')[0].args.text, /^⚠️ That file was not taken: a PDF is asked for more than one store\./);
  // the checklist of Kano office: the file is Kano's
  await w.openStore(bot, '4242', KANO);
  await w.sendDoc(bot, '4242', { id: 'F1', name: 'kano.pdf' });
  const s = w.sessionStore.get('4242');
  assert.equal(s.step, 'await_pdf');
  assert.equal(s.fs.store, KANO);
  assert.deepEqual(s.fs.files.map((f) => f.id), ['F1']);
});

test('an older copy of the audit\'s session written back does not make the step forget its card', async () => {
  owedKano();
  const bot = w.makeBot();
  await w.openStore(bot, '4242', KANO);
  await w.sendDoc(bot, '4242', { id: 'F1', name: 'kano.pdf' });
  const stepCard = bot.last('4242').id;
  // what a screen that was still drawing does: it stores its copy, with the message it knew
  const stale = { ...w.sessionStore.get('4242'), flowMessageId: 5 };
  w.sessionStore.set('4242', stale);
  await w.tap(bot, 'wai:fs:s', '4242', stepCard);
  assert.deepEqual(await results(), ['pdf_requested', 'pdf_submitted'], 'Submit on the step\'s own card works');
  assert.ok(!bot.toasts().includes('That card is out of date. Use the card at the bottom.'));
});

test('the checklist is not drawn over a step that a PDF opened while the list was being read', async () => {
  owedKano();
  const bot = w.makeBot();
  await w.openStore(bot, '4242', KANO);
  // the list's own read is slow, and the PDF arrives meanwhile
  const part = flow.checklistPart;
  let arrived = false;
  flow.checklistPart = async (...a) => {
    const out = await part(...a);
    if (!arrived) { arrived = true; await w.sendDoc(bot, '4242', { id: 'F1', name: 'kano.pdf' }); }
    return out;
  };
  try {
    await w.src('flows/warehouseAuditFlow')._internals.renderChecklist(bot, '4242', '4242');
  } finally { flow.checklistPart = part; }
  const s = w.sessionStore.get('4242');
  assert.equal(s.step, 'await_pdf');
  assert.deepEqual(s.fs.files.map((f) => f.id), ['F1']);
  const last = bot.last('4242');
  assert.match(last.text, /^📎 Kano office · final step/, 'the step\'s card is the last thing on screen');
  await w.tap(bot, 'wai:fs:s', '4242', last.id);
  assert.deepEqual(await results(), ['pdf_requested', 'pdf_submitted']);
});

test('the step ended while a card was on its way: that card is taken down and the receipt stays', async () => {
  owedKano();
  const bot = w.makeBot();
  await stepWithFile(bot, '4242', { id: 'A', name: 'a.pdf' });
  const old = w.sessionStore.get('4242').flowMessageId;
  const send = bot.sendMessage;
  let once = true;
  bot.sendMessage = async (...a) => {
    const res = await send(...a);
    // while the card that lists b.pdf travels, the step ends (its card became a receipt)
    if (once && String(a[0]) === '4242' && /2\. b\.pdf/.test(String(a[1]))) { once = false; w.sessionStore.clear('4242'); }
    return res;
  };
  await w.sendDoc(bot, '4242', { id: 'B', name: 'b.pdf' });
  bot.sendMessage = send;
  const sent = bot.to('4242').filter((c) => /2\. b\.pdf/.test(c.args.text || '')).pop();
  const deleted = bot.callsTo('deleteMessage').map((c) => c.args.messageId);
  assert.ok(deleted.includes(sent.result.message_id), 'the card with no step behind it is taken down');
  assert.ok(!deleted.includes(old), 'what the step left on screen stays');
});

test('typed /cancel closes the step; a typed cancel in a step opened from the checklist says what became of the files', async () => {
  owedKano();
  let bot = w.makeBot();
  await stepWithFile(bot);
  await w.say(bot, '4242', '/cancel');
  assert.equal(w.sessionStore.get('4242'), null);
  assert.equal(bot.last('4242').text, '📎 The PDF step was closed. The files were not sent.');

  owedKano();
  bot = w.makeBot();
  await w.openStore(bot, '4242', KANO);
  await w.sendDoc(bot, '4242', { id: 'F1', name: 'kano.pdf' });
  await w.say(bot, '4242', 'cancel');
  assert.equal(w.sessionStore.get('4242').step, 'checklist');
  const shown = bot.shown('4242');
  assert.equal(shown[shown.length - 1].text, '📎 The PDF step was closed. The files were not sent.');
  assert.match(shown[shown.length - 2].text, /^🔍 Kano office/);
});

/* ───────────────────────────── admins who could not be reached ───────────────────────────── */

test('no admin could be reached at Submit: the receipt says so, and the next morning check sends it on, once', async () => {
  const jobs = w.fakeJobRuns();
  try {
    owedKano();
    const bot = w.makeBot();
    const stepId = await stepWithFile(bot);
    const back = refuse(bot, ['777', '888']);
    await w.tap(bot, 'wai:fs:s', '4242', stepId);
    const sub = (await w.pdfRows(KANO)).find((r) => r.result === 'pdf_submitted');
    assert.ok(sub, 'the PDF is on record');
    const receipt = bot.shown('4242').filter((x) => /^✅ Final submission sent/.test(x.text)).pop();
    assert.match(receipt.text, /^✅ Final submission sent · Kano office\n2 designs · 1 PDF · [^\n]+\n\nNo admin could be reached just now\. It is on record: the admins will be sent it again, and can open it from the store's audit list\.$/);
    assert.equal(await reminder.wasTold(`sent:${sub.stocktake_id}`), false, 'it does not count as sent on');
    // a restart, the admins can be reached again, the morning check runs
    back();
    flow._internals._reset();
    reminder._reset();
    let out = await reminder.tick(bot, { now: morning(1) });
    assert.equal(out.sentOn, 1);
    for (const admin of ['777', '888']) {
      assert.deepEqual(bot.to(admin).map((c) => c.method), ['sendDocument', 'sendMessage']);
      assert.match(bot.to(admin)[1].args.text, /^📎 Audit final submission · Kano office/);
    }
    assert.equal(await reminder.wasTold(`sent:${sub.stocktake_id}`), true);
    // nothing more on a later day, restart or not
    flow._internals._reset();
    reminder._reset();
    out = await reminder.tick(bot, { now: morning(2) });
    assert.equal(out.sentOn, 0);
    assert.equal(bot.to('777').length, 2);
  } finally { jobs.restore(); w.resetMemory(); }
});

test('one admin could not be reached at Submit: only that admin is sent it again', async () => {
  owedKano();
  const bot = w.makeBot();
  const stepId = await stepWithFile(bot);
  const back = refuse(bot, ['888']);
  await w.tap(bot, 'wai:fs:s', '4242', stepId);
  const sub = (await w.pdfRows(KANO)).find((r) => r.result === 'pdf_submitted');
  assert.equal(bot.to('777').length, 2);
  assert.equal(bot.to('888').length, 0);
  assert.ok(!bot.shown('4242').some((x) => /No admin could be reached/.test(x.text)), 'one admin has it: the receipt says nothing of it');
  back();
  assert.equal(await flow._internals.settleUnclear(bot, sub.stocktake_id), 'sent');
  assert.deepEqual(bot.to('888').map((c) => c.method), ['sendDocument', 'sendMessage']);
  assert.equal(bot.to('777').length, 2, 'the admin who had it is not sent it twice');
  assert.equal(bot.to('4242').filter((c) => /Final submission sent/.test(c.args.text || '')).length, 0, 'and the sender gets no second receipt');
  assert.equal(await flow._internals.settleUnclear(bot, sub.stocktake_id), 'done');
  assert.equal(bot.to('888').length, 2);
});

test('leaving the step when the PDF is on record but cannot be sent on just now: it is not called sent, and the step stays', async () => {
  owedKano();
  const bot = w.makeBot();
  const stepId = await stepWithFile(bot);
  // the Submit's answer is lost (the row lands)
  const append = sheets.appendRows;
  const read = sheets.readRange;
  let fail = 0;
  sheets.appendRows = async (name, rows, o) => { await append(name, rows, o); if (name === 'StockTakes') { sheets.appendRows = append; fail = 1; throw new Error('the answer was lost'); } };
  sheets.readRange = async (name, range) => { if (name === 'StockTakes' && fail > 0) { fail -= 1; throw new Error('no answer'); } return read(name, range); };
  try { await w.tap(bot, 'wai:fs:s', '4242', stepId); } finally { sheets.appendRows = append; sheets.readRange = read; w.stockTakesRepository.invalidateCache(); }
  // leaving: the row is found, but the store cannot be read to send it on
  const readStore = finalPdf.readStore;
  finalPdf.readStore = async () => { throw new Error('no answer'); };
  try {
    await w.tap(bot, 'wai:fs:x', '4242', w.sessionStore.get('4242').flowMessageId);
  } finally { finalPdf.readStore = readStore; }
  assert.equal(bot.toasts().pop(), 'The PDF is on record. The admins will be sent it in a moment.');
  assert.equal(w.sessionStore.get('4242').step, 'await_pdf', 'the step stays open: its card becomes the receipt when the sending-on works');
  assert.equal(bot.to('777').length, 0);
  // the look that follows finishes it
  const sub = (await w.pdfRows(KANO)).find((r) => r.result === 'pdf_submitted');
  assert.equal(await flow._internals.settleUnclear(bot, sub.stocktake_id), 'sent');
  assert.equal(bot.to('777').length, 2);
  assert.equal(w.sessionStore.get('4242'), null);
});

test('an admin id that can never be reached does not keep the check busy: once one admin has it, it is sent on', async () => {
  const jobs = w.fakeJobRuns();
  try {
    owedKano();
    const bot = w.makeBot();
    const stepId = await stepWithFile(bot);
    refuse(bot, ['888']); // 888 never pressed Start: every send fails, today and tomorrow
    await w.tap(bot, 'wai:fs:s', '4242', stepId);
    const sub = (await w.pdfRows(KANO)).find((r) => r.result === 'pdf_submitted');
    assert.equal(bot.to('777').length, 2);
    assert.equal(await reminder.wasTold(`sent:${sub.stocktake_id}`), true, 'one admin has it: it counts as sent on');
    // a restart, and the next morning's check: clean, and nobody is sent it again
    flow._internals._reset();
    reminder._reset();
    const out = await reminder.tick(bot, { now: morning(1) });
    assert.equal(out.sentOn, 0);
    assert.equal(bot.to('777').length, 2, 'the admin who has it is not sent it again');
    assert.equal(bot.to('4242').filter((c) => /Final submission sent/.test(c.args.text || '')).length, 0, 'no second receipt');
    assert.equal((await reminder.tick(bot, { now: morning(1, 11) })).skipped, 'done', 'the day is done');
  } finally { jobs.restore(); w.resetMemory(); }
});

test('a later Submit tap that fails before it can look never opens the list again', async () => {
  owedKano();
  const bot = w.makeBot();
  const stepId = await stepWithFile(bot, '4242', { id: 'A', name: 'a.pdf' });
  // the first Submit lands, its answer is lost
  const append = sheets.appendRows;
  const read = sheets.readRange;
  let fail = 0;
  sheets.appendRows = async (name, rows, o) => { await append(name, rows, o); if (name === 'StockTakes') { sheets.appendRows = append; fail = 1; throw new Error('the answer was lost'); } };
  sheets.readRange = async (name, range) => { if (name === 'StockTakes' && fail > 0) { fail -= 1; throw new Error('no answer'); } return read(name, range); };
  try {
    await w.tap(bot, 'wai:fs:s', '4242', stepId);
    assert.equal(w.sessionStore.get('4242').fs.unclear, true);
    // the sheet is still flaky: the second tap cannot even read the store
    fail = 1;
    await w.tap(bot, 'wai:fs:s', '4242', w.sessionStore.get('4242').flowMessageId);
  } finally { sheets.appendRows = append; sheets.readRange = read; w.stockTakesRepository.invalidateCache(); }
  assert.equal(w.sessionStore.get('4242').fs.unclear, true, 'the list stays closed');
  assert.match(bot.last('4242').text, /⚠️ It is not known whether the PDF was recorded\./, 'and the card does not say "was not recorded"');
  await w.sendDoc(bot, '4242', { id: 'B', name: 'b.pdf' });
  assert.deepEqual(w.sessionStore.get('4242').fs.files.map((f) => f.id), ['A']);
  // a Submit that answers finishes it with the file on the record
  await w.tap(bot, 'wai:fs:s', '4242', w.sessionStore.get('4242').flowMessageId);
  assert.deepEqual(bot.to('777').filter((c) => c.method === 'sendDocument').map((c) => c.args.doc), ['A']);
  assert.equal((await results()).filter((x) => x === 'pdf_submitted').length, 1);
});

test('a PDF sent while the audit shows a store list, or while its checklist is open in a group, is not taken', async () => {
  owedKano();
  let bot = w.makeBot();
  await w.tap(bot, 'act:warehouse_audit', '4242', 5);
  assert.equal(w.sessionStore.get('4242').step, 'pick_location');
  await w.sendDoc(bot, '4242', { id: 'F1', name: 'kano.pdf' });
  assert.equal(w.sessionStore.get('4242').step, 'pick_location', 'the audit stays where it was');
  assert.match(bot.last('4242').text, /^⚠️ That file was not taken: the audit is open on another screen\. Tap 📎 Attach the PDF below, then send the file\.\n\n📎 Kano office · final step/);

  // the checklist of the store is open in a GROUP; the PDF comes in the person's own chat
  owedKano();
  bot = w.makeBot();
  await w.openStore(bot, '4242', KANO);
  w.sessionStore.set('4242', { ...w.sessionStore.get('4242'), chatId: '-100555' });
  await w.sendDoc(bot, '4242', { id: 'F1', name: 'kano.pdf' });
  const s = w.sessionStore.get('4242');
  assert.equal(s.step, 'checklist', 'the group\'s checklist is not taken over');
  assert.equal(s.fs, undefined);
  assert.match(bot.last('4242').text, /^⚠️ That file was not taken: the audit is open on another screen\./);
  assert.equal(bot.callsTo('deleteMessage').length, 0, 'no message of another chat is touched');
});

test('one file could not be delivered to an admin: only that file is tried again, and the card is never sent twice', async () => {
  owedKano();
  const bot = w.makeBot();
  await stepWithFile(bot, '4242', { id: 'F1', name: 'a.pdf' });
  await w.sendDoc(bot, '4242', { id: 'F2', name: 'b.pdf' });
  const doc = bot.sendDocument;
  bot.sendDocument = async (...a) => { if (String(a[0]) === '888' && a[1] === 'F2') throw new Error('429 Too Many Requests'); return doc(...a); };
  await w.tap(bot, 'wai:fs:s', '4242', w.sessionStore.get('4242').flowMessageId);
  const sub = (await w.pdfRows(KANO)).find((r) => r.result === 'pdf_submitted');
  assert.deepEqual(bot.to('888').map((c) => c.method), ['sendDocument', 'sendMessage'], 'the first file and the card arrived');
  assert.equal(await reminder.wasTold(`sent:${sub.stocktake_id}`), true, 'an admin has the card: it is sent on');
  // the look that follows: still refused, nothing else is repeated
  assert.equal(await flow._internals.settleUnclear(bot, sub.stocktake_id), 'sent');
  assert.equal(bot.to('888').length, 2);
  assert.equal(bot.to('777').length, 3, 'the admin who has everything is left alone');
  // delivered at last: the missing file alone
  bot.sendDocument = doc;
  assert.equal(await flow._internals.settleUnclear(bot, sub.stocktake_id), 'sent');
  assert.deepEqual(bot.to('888').map((c) => c.method), ['sendDocument', 'sendMessage', 'sendDocument']);
  assert.equal(bot.to('888')[2].args.doc, 'F2');
  assert.equal(bot.to('888').filter((c) => c.method === 'sendMessage').length, 1, 'one card');
  assert.equal(await flow._internals.settleUnclear(bot, sub.stocktake_id), 'done');
  assert.equal(bot.to('888').length, 3);
});

test('the person can no longer be reached AFTER the days notice was given: the admins are told that too', async () => {
  const jobs = w.fakeJobRuns();
  try {
    w.wipe(); kanoCounted({ days: 5 }); request(4);
    const bot = w.makeBot();
    let out = await reminder.tick(bot, { now: morning() });
    assert.deepEqual([out.reminded, out.told], [1, 1]);
    assert.match(bot.to('777')[0].args.text, /final PDF not sent\nAsked: Yarima · since /);
    // the next morning the card cannot be delivered any more
    const back = refuse(bot, ['4242']);
    out = await reminder.tick(bot, { now: morning(1) });
    back();
    assert.equal(out.told, 1, 'the notice "at once" still comes');
    assert.equal(bot.to('777').length, 2);
    assert.match(bot.to('777')[1].args.text, /whom the bot could not reach/);
    // and no third one the day after
    out = await reminder.tick(bot, { now: morning(2) });
    assert.equal(out.told, 0);
    assert.equal(bot.to('777').length, 2);
  } finally { jobs.restore(); w.resetMemory(); }
});

test('a database that cannot be asked: nothing is told or sent on a second time on a guess', async () => {
  const jobs = w.fakeJobRuns();
  const repo = w.src('repositories/jobRunsRepository');
  try {
    w.wipe(); kanoCounted({ days: 2 });
    const r = request(1);
    // a PDF of yesterday that WAS sent on (its mark is in the database), then the bot restarts
    const sub = w.seed({ warehouse: KANO, location: 'Kano', result: 'pdf_submitted', auditor: '4242', at: w.ago(1, 12), unsent: true, note: { pdf: 1, req: r, files: [{ id: 'F1', u: 'U1', name: 'a.pdf', size: 1 }], rows: [] } });
    await reminder.markTold(`sent:${sub}`);
    reminder._reset();
    // the database does not answer this morning
    const latest = repo.latest;
    repo.latest = async () => { throw new Error('connection terminated'); };
    const bot = w.makeBot();
    let out = await reminder.tick(bot, { now: morning() });
    assert.equal(out.sentOn, 0);
    assert.equal(bot.to('777').length, 0, 'no admin is sent the PDF again on a guess');
    assert.equal(out.clean, false, 'the day stays open until the database answers');
    // it answers again: the mark is there, nothing is sent
    repo.latest = latest;
    out = await reminder.tick(bot, { now: morning(0, 11) });
    assert.equal(out.sentOn, 0);
    assert.equal(bot.to('777').length, 0);
  } finally { jobs.restore(); w.resetMemory(); }
});

/* ───────────────────────────── what the last check found ───────────────────────────── */

test('a closing the bot has just written is told at once, also while the database cannot be asked', async () => {
  const jobs = w.fakeJobRuns();
  const repo = w.src('repositories/jobRunsRepository');
  try {
    w.wipe();
    w.seed({ warehouse: 'MAIN OFFICE', location: 'Kano', result: 'pdf_requested', auditor: 'auto', at: w.ago(1, 9), note: { pdf: 1, ask: '4242', n: 1 } });
    repo.latest = async () => { throw new Error('connection terminated'); };
    const bot = w.makeBot();
    const out = await reminder.tick(bot, { now: morning() });
    assert.equal(out.closed, 1);
    assert.equal(bot.to('4242').length, 1, 'the person is told');
    assert.match(bot.to('4242')[0].args.text, /The PDF is no longer asked: the store has no goods on its list\./);
    for (const admin of ['777', '888']) assert.equal(bot.to(admin).length, 1, 'and every admin');
    // the next check, the database still silent: nobody is told again
    await reminder.tick(bot, { now: morning(0, 11) });
    assert.equal(bot.to('4242').length, 1);
    assert.equal(bot.to('777').length, 1);
  } finally { jobs.restore(); w.resetMemory(); }
});

test('two stores owe a PDF and both have no goods left: both are closed (other stores still hold goods)', async () => {
  const jobs = w.fakeJobRuns();
  try {
    w.wipe();
    for (const store of ['MAIN OFFICE', 'OLD STORE']) {
      w.seed({ warehouse: store, location: 'Kano', result: 'pdf_requested', auditor: 'auto', at: w.ago(1, 9), note: { pdf: 1, ask: '4242', n: 1 } });
    }
    const bot = w.makeBot();
    const out = await reminder.tick(bot, { now: morning() });
    assert.equal(out.closed, 2);
    assert.deepEqual(await results('MAIN OFFICE'), ['pdf_requested', 'pdf_closed']);
    assert.deepEqual(await results('OLD STORE'), ['pdf_requested', 'pdf_closed']);
    assert.equal(bot.to('777').length, 2, 'one notice a store');
  } finally { jobs.restore(); w.resetMemory(); }
});

test('the morning check\'s one try of the day is not spent when the PDF could not be read', async () => {
  const jobs = w.fakeJobRuns();
  const real = flow.completeSubmission;
  try {
    w.wipe(); kanoCounted({ days: 2 });
    const r = request(1);
    w.seed({ warehouse: KANO, location: 'Kano', result: 'pdf_submitted', auditor: '4242', at: w.ago(1, 12), unsent: true, note: { pdf: 1, req: r, files: [{ id: 'F1', u: 'U1', name: 'a.pdf', size: 1 }], rows: [] } });
    const bot = w.makeBot();
    flow.completeSubmission = async () => { flow.completeSubmission = real; throw new Error('no answer'); };
    let out = await reminder.tick(bot, { now: morning() });
    assert.equal(out.sentOn, 0);
    assert.equal(out.clean, false);
    assert.equal(bot.to('777').length, 0);
    // five minutes later it reads: the same day's try is still there
    out = await reminder.tick(bot, { now: morning(0, 11) });
    assert.equal(out.sentOn, 1);
    assert.deepEqual(bot.to('777').map((c) => c.method), ['sendDocument', 'sendMessage']);
  } finally { flow.completeSubmission = real; jobs.restore(); w.resetMemory(); }
});

test('while no admin can be reached the sender is not sent the receipt again by the morning check; when it arrives they are told', async () => {
  const jobs = w.fakeJobRuns();
  try {
    owedKano();
    const bot = w.makeBot();
    const stepId = await stepWithFile(bot);
    const back = refuse(bot, ['777', '888']);
    await w.tap(bot, 'wai:fs:s', '4242', stepId);
    const receipts = () => bot.to('4242').filter((c) => /^✅ Final submission sent/.test(c.args.text || '')).length;
    const before = receipts();
    // a restart; the next morning the admins still cannot be reached
    flow._internals._reset();
    reminder._reset();
    let out = await reminder.tick(bot, { now: morning(1) });
    assert.equal(out.sentOn, 1, 'the try was made');
    assert.equal(receipts(), before, 'the sender reads no second "no admin could be reached"');
    // the day after they can: the admins get it, and the sender one receipt without that sentence
    back();
    flow._internals._reset();
    reminder._reset();
    out = await reminder.tick(bot, { now: morning(2) });
    assert.deepEqual(bot.to('777').map((c) => c.method), ['sendDocument', 'sendMessage']);
    assert.equal(receipts(), before + 1);
    assert.ok(!/No admin could be reached/.test(bot.to('4242').pop().args.text));
  } finally { jobs.restore(); w.resetMemory(); }
});

test('an admin who still has not got it after the three looks: the admin who has it is told, once', async () => {
  owedKano();
  const bot = w.makeBot();
  const stepId = await stepWithFile(bot);
  refuse(bot, ['888']);
  await w.tap(bot, 'wai:fs:s', '4242', stepId);
  const sub = (await w.pdfRows(KANO)).find((r) => r.result === 'pdf_submitted');
  assert.equal(bot.to('777').length, 2);
  for (let i = 0; i < 2; i += 1) await flow._internals.settleUnclear(bot, sub.stocktake_id);
  assert.equal(bot.to('777').length, 2, 'nothing new before the last look');
  await flow._internals.settleUnclear(bot, sub.stocktake_id);
  assert.equal(bot.to('777').length, 3);
  assert.equal(bot.to('777')[2].args.text, '📎 Kano office · final PDF of Yarima\nKrishna could not be sent all of it. It is on record: open it from the store\'s audit list (📎 Show the PDF).');
  // a later look says nothing more
  await flow._internals.settleUnclear(bot, sub.stocktake_id);
  assert.equal(bot.to('777').length, 3);
  assert.equal(bot.to('888').length, 0);
  w.resetMemory();
});

test('an admin\'s own closing whose answer was lost, tapped again while the database cannot be asked: not finished on a guess, and not refused for good', async () => {
  const jobs = w.fakeJobRuns();
  const repo = w.src('repositories/jobRunsRepository');
  const latest = repo.latest;
  try {
    w.wipe(); kanoCounted({ days: 2 });
    const r1 = request(1);
    w.seed({ warehouse: KANO, location: 'Kano', result: 'pdf_closed', auditor: '777', at: new Date().toISOString(), note: { pdf: 1, req: r1, why: 'g' } });
    const bot = w.makeBot();
    repo.latest = async () => { throw new Error('connection terminated'); };
    await w.tap(bot, `wai:fs:cw:${r1}:a`, '777', 7000);
    assert.equal(bot.toasts().pop(), 'It could not be checked just now. Tap again in a minute.');
    assert.equal(bot.to('4242').length, 0, 'the person is not told on a guess');
    assert.ok(!bot.calls.some((c) => c.method === 'editMessageReplyMarkup'), 'the card keeps its buttons');
    repo.latest = latest;
    await w.tap(bot, `wai:fs:cw:${r1}:a`, '777', 7000);
    assert.equal(bot.toasts().pop(), 'Closed.');
    assert.equal(bot.to('4242').length, 1);
  } finally { repo.latest = latest; jobs.restore(); w.resetMemory(); }
});

test('a typed cancel while the checklist cannot be drawn says once what became of the files', async () => {
  owedKano();
  const bot = w.makeBot();
  await w.openStore(bot, '4242', KANO);
  await w.sendDoc(bot, '4242', { id: 'F1', name: 'kano.pdf' });
  const getAll = w.inventoryRepository.getAll;
  w.inventoryRepository.getAll = async () => { throw new Error('the stock sheet is not answering'); };
  const sentBefore = bot.to('4242').length;
  try { await w.say(bot, '4242', 'cancel'); } finally { w.inventoryRepository.getAll = getAll; }
  const said = bot.shown('4242').filter((x) => x.text === '📎 The PDF step was closed. The files were not sent.');
  assert.equal(said.length, 1, 'on the step\'s card, and not once more below it');
  assert.equal(bot.to('4242').length, sentBefore, 'no further message');
  w.resetMemory();
});

test('the Users read that was on its way failed: one read of its own follows', async () => {
  w.wipe(); kanoCounted({ days: 1, by: '4242' });
  const getAll = w.usersRepository.getAll;
  let calls = 0;
  let release;
  const gate = new Promise((res) => { release = res; });
  w.usersRepository.getAll = async () => {
    calls += 1;
    if (calls === 1) { await gate; throw new Error('Users is not answering'); }
    return getAll();
  };
  finalPdf._internals.setUsersWaitMs(5);
  try {
    const onItsWay = w.auth.invalidate();       // as at a fresh start, with a read on its way that will fail
    assert.equal(finalPdf._internals.usersWereRead(), false);
    const wanted = finalPdf.ensureRequest(KANO, {});
    setTimeout(release, 8);                     // it fails while the request is waiting for it
    await onItsWay;
    const out = await wanted;
    assert.equal(calls, 2, 'one read of its own, no more');
    assert.ok(out, 'the request could be decided');
  } finally { w.usersRepository.getAll = getAll; finalPdf._internals.setUsersWaitMs(0); await w.auth.refresh(); w.resetMemory(); }
});

/* ───────────────────────────── the rules ───────────────────────────── */

test('a day that is no calendar day cannot be read, and settles nothing by sorting last', () => {
  assert.equal(finalPdf.rowDay({ audited_at: '12/20/2026' }), '', 'typed month first: no calendar day');
  assert.equal(finalPdf.rowDay({ audited_at: '2026-02-30' }), '');
  assert.equal(finalPdf.rowDay({ audited_at: '20/12/2026' }), '2026-12-20');
  // a request with such a cell is settled by the PDF written after it (their place on the sheet decides)
  const rows = [
    { stocktake_id: 'r', result: 'pdf_requested', audited_at: '12/20/2026', rowIndex: 2, note: '{"pdf":1,"ask":"4242","n":2}' },
    { stocktake_id: 's', result: 'pdf_submitted', audited_at: '2026-12-21T09:00:00.000Z', rowIndex: 3, auditor: '4242', note: '{"pdf":1,"req":"r","files":[]}' },
  ];
  assert.equal(finalPdf.pdfState(rows).owed, false);
});

test('the period and the switch: a number that is no whole number of days is the default, and "disable" is off', () => {
  const every = (v) => finalPdf.parseSettings({ AUDIT_PDF_EVERY_DAYS: v }).everyDays;
  for (const v of ['1e-7', 1e-7, '1/2', '1e2', '0.5', '1,5', 'weekly', '']) assert.equal(every(v), 7, `every ${v}`);
  assert.equal(every('10 days'), 10);
  assert.equal(every(0), 0);
  const on = (v) => finalPdf.parseSettings({ AUDIT_FINAL_PDF: v }).on;
  for (const v of ['disable', 'Disabled', 'stop', 'off', '0', 'no']) assert.equal(on(v), false, `switch ${v}`);
  for (const v of ['1', 'on', '', undefined, 'yes']) assert.equal(on(v), true, `switch ${v}`);
});

test('three requests for one store at the same moment write one row', async () => {
  w.wipe(); kanoCounted();
  const outs = await Promise.all([1, 2, 3].map(() => finalPdf.ensureRequest(KANO, { by: 'auto' })));
  assert.equal(outs.filter((o) => o.opened).length, 1);
  assert.deepEqual(await results(), ['pdf_requested']);
});
