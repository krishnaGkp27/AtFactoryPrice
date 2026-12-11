'use strict';

require('../../helpers/noNetwork');

/**
 * DRV-1 §4 — the card builders of 📥 Photos from Drive (services/drivePhotos):
 * the picture's caption (always within 1,024 characters), each state line,
 * the buttons (✅ Send only when design, container and a shade are set), the
 * home card, the prompts and the approval preview. Made-up names only.
 */

const test = require('node:test');
const assert = require('node:assert/strict');

const D = require('../../../src/services/drivePhotos');

const shades = (n, name = (i) => `Colour ${i}`) => Array.from({ length: n }, (_, i) => ({ number: i + 1, name: name(i + 1) }));
const base = (over = {}) => ({
  design: '9121', page: 1, index: 2, total: 5, fileName: '9121-1.jpg', container: 'Dec26',
  shades: shades(3), source: 'claude', confidence: 0.9, livePages: 0, mode: 'add_page', ...over,
});
const texts = (kb) => kb.inline_keyboard.flat().map((b) => b.text);
const datas = (kb) => kb.inline_keyboard.flat().map((b) => b.callback_data);

test('caption: the contract layout of one picture', () => {
  const c = D.cardCaption(base({ shades: [{ number: 1, name: 'Black' }, { number: 2, name: 'Navy' }] }));
  assert.equal(c, [
    '📷 9121 · page 1 · picture 2 of 5',
    '📄 9121-1.jpg',
    '🚢 Container: Dec26',
    '🤖 Read by Claude — check every number and name',
    'Shades (2):',
    '1. Black • 2. Navy',
  ].join('\n'));
});

test('caption: 60 shades of 30 characters and a very long file name stay under 1,024, cut at a whole entry', () => {
  const long = shades(60, (i) => `${'X'.repeat(27)}${String(i).padStart(3, '0')}`);
  const c = D.cardCaption(base({ shades: long, fileName: `${'a_very*long[name`'.repeat(40)}.jpg`, livePages: 2, mode: 'replace', otherPagesWaiting: true, notice: '⚠️ something' }));
  assert.ok(c.length <= 1024, `length ${c.length}`);
  assert.match(c, /Shades \(60\):/);
  assert.match(c, /… \+\d+ more \(see 📝 Type the whole list\)$/m);
  assert.ok(!/X{27}\d{0,2}$/m.test(c.split('\n').find((l) => l.includes('…')).split(' … ')[0]), 'no entry is cut in the middle');
  // Also when sent: the sent line is kept.
  const sent = D.cardCaption(base({ shades: long, sentRef: 'R-AB12' }));
  assert.ok(sent.length <= 1024);
  assert.match(sent, /✅ Sent for approval · R-AB12 — waiting for the second admin$/);
});

test('caption: each state line', () => {
  assert.match(D.cardCaption(base({ source: 'openai' })), /🤖 Read by OpenAI — check every number and name/);
  assert.match(D.cardCaption(base({ source: 'earlier' })), /📋 From the earlier photo of 9121 — check/);
  assert.match(D.cardCaption(base({ source: 'typed' })), /✍️ Typed by you/);
  assert.match(D.cardCaption(base({ shades: [] })), /⚠️ No shades yet — tap 📝 Type the whole list/);
  assert.match(D.cardCaption(base({ confidence: 0.3 })), /⚠️ The reader was not sure\./);
  assert.ok(!/not sure/.test(D.cardCaption(base({ confidence: 0.3, source: 'typed' }))));
  assert.match(D.cardCaption(base({ container: '' })), /🚢 Container: 🌐 Generic \(all containers\)/);
  assert.match(D.cardCaption(base({ container: null })), /⚠️ Choose the container/);
  const none = D.cardCaption(base({ design: '', page: null }));
  assert.match(none, /^📷 Design not set · picture 2 of 5/);
  assert.match(none, /⚠️ The file name matches no design in stock — tap 🔢 Change design/);
  assert.match(D.cardCaption(base({ livePages: 2 })), /📑 9121 has 2 pages live for Dec26 — this adds page 3/);
  assert.match(D.cardCaption(base({ livePages: 1 })), /has 1 page live/);
  const rep = D.cardCaption(base({ livePages: 2, mode: 'replace', otherPagesWaiting: true }));
  assert.match(rep, /♻️ Replaces the 2 live pages of 9121 \(Dec26\) when approved/);
  assert.match(rep, /Have this one approved before the other pages of 9121\./);
  assert.ok(!/Have this one/.test(D.cardCaption(base({ livePages: 2, mode: 'replace' }))));
  assert.ok(!/page 1/.test(D.cardCaption(base({ page: null })).split('\n')[0]));
});

test('keyboard: ✅ Send only when design, container and at least one shade are set', () => {
  assert.ok(texts(D.cardKeyboard(base())).includes('✅ Send for approval'));
  for (const over of [{ design: '' }, { container: null }, { shades: [] }, { alreadySent: true }]) {
    assert.ok(!texts(D.cardKeyboard(base(over))).includes('✅ Send for approval'), JSON.stringify(over));
  }
  assert.ok(texts(D.cardKeyboard(base({ container: '' }))).includes('✅ Send for approval'), 'Generic is a container');
  assert.deepEqual(D.cardKeyboard(base({ sentRef: 'R-1' })).inline_keyboard, [], 'a sent card has no buttons');
  const kb = D.cardKeyboard(base());
  assert.deepEqual(texts(kb), ['✅ Send for approval', '✏️ Fix some shades', '📝 Type the whole list', '🚢 Change container', '🔢 Change design', '⏭ Skip', '❌ Stop']);
  for (const d of datas(kb)) assert.ok(Buffer.byteLength(d) <= 64);
});

test('keyboard: page mode row, container chips on the card, the picker', () => {
  assert.deepEqual(texts(D.cardKeyboard(base({ livePages: 2 }))).slice(3, 5), ['➕ Add as page 3 ✓', '♻️ Replace them']);
  assert.deepEqual(texts(D.cardKeyboard(base({ livePages: 2, mode: 'replace' }))).slice(3, 5), ['➕ Add as page 3', '♻️ Replace them ✓']);
  const choose = D.cardKeyboard(base({ container: null, pickList: ['Dec26', 'Jul26'] }));
  assert.ok(datas(choose).includes('dpi:ct:0') && datas(choose).includes('dpi:ct:1'));
  const pick = D.cardKeyboard(base({ picking: true, pickList: ['Dec26'] }));
  assert.deepEqual(texts(pick), ['🚢 Dec26', '📋 All containers', '🌐 Generic (all containers)', '⬅ Back to the picture']);
  assert.deepEqual(datas(pick), ['dpi:ct:0', 'dpi:ct:all', 'dpi:ct:g', 'dpi:back']);
});

test('home card: counts, reader, unusable files, nothing to do, no folder, failures', () => {
  const h = D.homeCard({ folderName: 'Example folder', pictures: 7, alreadySent: 2, toDo: 5, reader: 'Claude', unusable: [{ name: 'IMG_1.heic' }, { name: 'list.pdf' }], subfolders: 1 });
  assert.equal(h.text, ['📥 Photos from Drive', '📁 Example folder', '7 pictures · 2 already sent · 5 to do', '🤖 Reader: Claude', '⚠️ 2 files cannot be used: IMG_1.heic, list.pdf', 'ℹ️ 1 subfolder ignored'].join('\n'));
  assert.deepEqual(texts(h.keyboard), ['▶ Start (5)', '📁 Change folder', '❌ Close']);
  const done = D.homeCard({ folderName: 'F', pictures: 2, alreadySent: 2, toDo: 0, reader: null });
  assert.match(done.text, /🤖 Reader: not connected — you type each list/);
  assert.match(done.text, /✅ Every picture in this folder was already sent\./);
  assert.ok(!texts(done.keyboard).some((t) => t.startsWith('▶')));
  assert.match(D.homeCard({ folderName: 'F', pictures: 1, alreadySent: 0, toDo: 1, reader: 'OpenAI' }).text, /🤖 Reader: OpenAI/);
  const nf = D.noFolderCard('bot@example.invalid');
  assert.match(nf.text, /No Drive folder is set yet\.\nSend the folder's link here\.\n\nThe folder must be shared, view only, with:\nbot@example\.invalid/);
  assert.deepEqual(texts(D.folderFailedCard('Because.', 'x@example.invalid').keyboard), ['🔄 Try again', '📁 Change folder', '❌ Close']);
  assert.match(D.recordsFailedCard().text, /The records could not be read right now\. Nothing is shown rather than a wrong list\./);
  assert.deepEqual(texts(D.recordsFailedCard({ inRun: true }).keyboard), ['🔄 Try again', '❌ Stop']);
  assert.deepEqual(texts(D.pictureFailedCard({ index: 2, total: 5, fileName: 'a.jpg', reason: 'r' }).keyboard), ['🔄 Try again', '⏭ Skip', '❌ Stop']);
  assert.equal(D.doneCard({ sent: 5, skipped: 1 }).text, '📥 Done · 5 sent · 1 skipped');
  assert.equal(D.doneCard({ sent: 1, skipped: 0, stopped: true }).text, '❌ Stopped · 1 sent · 0 skipped');
});

test('prompts: the whole list is HTML-escaped tap-to-copy; the others are plain', () => {
  const w = D.promptCard('whole', { shades: [{ number: 1, name: 'A<b>&' }] });
  assert.equal(w.parseMode, 'HTML');
  assert.match(w.text, /<code>1:A&lt;b&gt;&amp;<\/code>/);
  const wr = D.promptCard('whole', { shades: [], refusal: 'bad <x>' });
  assert.match(wr.text, /^⚠️ bad &lt;x&gt;/);
  assert.equal(D.promptCard('fix', { shades: [] }).parseMode, null);
  assert.deepEqual(texts(D.promptCard('design').keyboard), ['⬅ Back to the picture']);
  assert.deepEqual(texts(D.promptCard('folder', { email: 'x@example.invalid' }).keyboard), ['⬅ Back']);
});

test('previewCaption: legacy-Markdown safe and within 1,024', () => {
  const c = D.previewCaption({ design: 'D_1*', container: 'Dec_26', page: 2, shades: [{ number: 1, name: 'a_b' }, { number: 2, name: '[x]`' }] });
  assert.equal(c, '📷 D\\_1\\* · page 2 — preview from Drive\n🚢 Dec\\_26\n1. a\\_b\n2. \\[x]\\`');
  const big = D.previewCaption({ design: '9121', container: '', shades: shades(60, (i) => `${'Y'.repeat(27)}${i}`) });
  assert.ok(big.length <= 1024);
  assert.match(big, /🚢 all containers/);
  assert.match(big, /… \+\d+ more$/);
});

test('caption (review B3): a list cut short says where the whole list can be seen; still within 1,024', () => {
  const many = shades(50, (i) => `Ordinary name ${i}`);
  const c = D.cardCaption(base({ shades: many, livePages: 2, mode: 'replace', otherPagesWaiting: true }));
  assert.ok(c.length <= 1024, `length ${c.length}`);
  assert.match(c, /… \+\d+ more \(see 📝 Type the whole list\)$/);
});

test('caption (review T6): the reader-not-sure line at 0.49, none at 0.5', () => {
  assert.match(D.cardCaption(base({ confidence: 0.49 })), /not sure/);
  assert.ok(!/not sure/.test(D.cardCaption(base({ confidence: 0.5 }))));
});

test('caption (review DRV-W5 / DRV-W3 / D2): page-order notes, a request nobody was told about, a picture that could not be redrawn', () => {
  const c = D.cardCaption(base({ orderNotes: ['⚠️ 9121-1.jpg is not sent yet: pages are shown in the order they are sent.'] }));
  assert.match(c, /9121-1\.jpg is not sent yet/);
  const s = D.cardCaption(base({ sentRef: 'R-AB12', unnotified: true }));
  assert.match(s, /✅ Sent for approval · R-AB12 — No admin could be messaged: it is waiting in 🛂 Approvals\.$/);
  const st = base({ photoOk: false });
  assert.equal(D.sendable(st), false, 'no Send on a photo stamped with another design');
  assert.ok(D.cardKeyboard(st).inline_keyboard.flat().some((b) => b.callback_data === 'dpi:retry'));
  assert.equal(D.sendable(base({ photoOk: true })), true);
});
