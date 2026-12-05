'use strict';

/**
 * AUD-D1 — the audit delta card: net in thans, three views on one chip.
 * The owner's four Kano lines (illustrative sizes), a sealed-only Lagos line,
 * an ambiguous opened bale (a range, never a guess), a legacy row without
 * sizes, the chip cycle, the sizes round trip through the note cell, the
 * tap (admin gate, in-place redraw, rebuild from StockTakes after a restart).
 */

process.env.ADMIN_IDS = '777';

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');

const SRC = path.join(__dirname, '..', '..', '..', 'src');
const views = require(path.join(SRC, 'services/auditDeltaViews'));
const stockTakesRepository = require(path.join(SRC, 'repositories/stockTakesRepository'));
const approvalCards = require(path.join(SRC, 'services/approvalCards'));

const KANO = {
  warehouse: 'Kano office', auditorId: '888', auditorLabel: 'Muhammad', day: '2026-10-28',
  matched: 1, unknown: 0, locked: 0,
  deltas: [
    { design: '9006', status: 'recount', bookB: 3, bookT: 4, cntB: 0, cntT: 19, sizes: [6, 5, 5] },
    { design: '9032', status: 'recount', bookB: 0, bookT: 1, cntB: 0, cntT: 0, sizes: [] },
    { design: '9043-A', status: 'recount', bookB: 1, bookT: 32, cntB: 0, cntT: 38, sizes: [5] },
    { design: '9043-B', status: 'flagged', bookB: 8, bookT: 29, cntB: 7, cntT: 30, sizes: [5, 5, 5, 5, 5, 5, 5, 5] },
  ],
};
const LAGOS = { design: '44200', status: 'recount', bookB: 12, bookT: 0, cntB: 11, cntT: 0, sizes: Array(12).fill(5) };

test('analyse: the owner\'s four lines — net in thans from the book\'s own bale sizes', () => {
  const a = views.analyse(KANO.deltas[0]);
  assert.deepEqual([a.opened, a.openedSizes.min, a.openedSizes.max], [3, 16, 16]);
  assert.deepEqual(a.bookTotal, { min: 20, max: 20 });
  assert.deepEqual(a.cntTotal, { min: 19, max: 19 });
  assert.deepEqual(a.net, { min: -1, max: -1 });
  assert.deepEqual(views.analyse(KANO.deltas[1]).net, { min: -1, max: -1 });
  assert.deepEqual(views.analyse(KANO.deltas[2]).net, { min: 1, max: 1 });
  const b = views.analyse(KANO.deltas[3]);
  assert.deepEqual([b.opened, b.net.min], [1, -4]);
  const l = views.analyse(LAGOS);
  assert.ok(l.sealedOnly);
  assert.deepEqual([l.balesNet, l.net.min], [-1, -5]);
});

test('ambiguous opened bale → a range, never a guess; a legacy row without sizes keeps the raw deltas', () => {
  const a = views.analyse({ bookB: 2, bookT: 0, cntB: 1, cntT: 5, sizes: [6, 5] });
  assert.deepEqual(a.net, { min: -1, max: 0 });
  const t = views.buildCard('t', { ...KANO, deltas: [{ design: 'X', status: 'recount', bookB: 2, bookT: 0, cntB: 1, cntT: 5, sizes: [6, 5] }] });
  // AUD-D2 — the sizes the book holds are folded, never listed one by one.
  assert.match(t, /X · 📉 0–1t short\n {3}book 11t → counted 10–11t\n {3}1 bale opened \(book: 1 bale of 6t, 1 of 5t\) · 5t found · recount asked/);
  const legacy = views.buildCard('t', { ...KANO, deltas: [{ design: 'Y', status: 'recount', bookB: 8, bookT: 29, cntB: 7, cntT: 30, sizes: null }] });
  assert.match(legacy, /Y · ↓1B, ↑1t · bale sizes not on record\n {3}book 8B \+ 29t → counted 7B \+ 30t\n {3}1 bale opened · 1t found · recount asked/);
  assert.match(legacy, /Store: 1 without bale sizes/);
});

test('thans view — the locked layout', () => {
  const t = views.buildCard('t', KANO);
  assert.match(t, /^📊 Audit delta — Kano office · counted by Muhammad · 28-Oct-2026\nCounted vs book · in thans \(a sealed bale = its than count on the book\)\n/);
  assert.match(t, /9006 · 📉 1t short\n {3}book 20t → counted 19t\n {3}3 bales opened \(6\+5\+5 = 16t\) · 15t found · recount asked/);
  assert.match(t, /9032 · 📉 1t short\n {3}book 1t → counted 0t · recount asked/);
  assert.match(t, /9043-A · 📈 1t over\n {3}book 37t → counted 38t\n {3}1 bale opened \(5t\) · 6t found · recount asked/);
  assert.match(t, /9043-B · 📉 4t short\n {3}book 69t → counted 65t\n {3}1 bale opened \(5t\) · 1t found 🚩 flagged/);
  assert.match(t, /Store: 📉 6t short · 📈 1t over · net 📉 5t/);
  assert.match(t, /✅ 1 matched the book exactly$/);
  assert.ok(!/bundle|bd\b|\d\.\dB/.test(t), 'no bundles, no fractions of a bale');
  const lagos = views.buildCard('t', { ...KANO, deltas: [LAGOS] });
  assert.match(lagos, /44200 · 📉 5t short\n {3}book 60t → counted 55t\n {3}1 bale missing \(5t\) · recount asked/);
});

test('bales view — each design in the form its record has; both view adds the than totals', () => {
  const b = views.buildCard('b', { ...KANO, deltas: [...KANO.deltas, LAGOS] });
  assert.match(b, /Counted vs book · sealed bales \+ loose thans, as counted/);
  // AUD-D2 — a zero part is not printed: `19t`, never `0B + 19t`.
  assert.match(b, /9006 · 📉 1t short\n {3}book 3B \+ 4t → counted 19t\n {3}3 bales opened \(6\+5\+5 = 16t\) · 15t found · recount asked/);
  assert.match(b, /9032 · 📉 1t short\n {3}book 1t → counted 0t · recount asked/);
  assert.match(b, /9043-B · 📉 4t short\n {3}book 8B \+ 29t → counted 7B \+ 30t\n {3}1 bale opened \(5t\) · 1t found 🚩 flagged/);
  assert.match(b, /44200 · 📉 1B short\n {3}book 12B → counted 11B · recount asked/);
  // AUD-D2 — the Store line names bales first.
  assert.match(b, /Store: 📉 1B short · 📉 6t short · 📈 1t over · net 📉 5t\n/);
  const x = views.buildCard('x', { ...KANO, deltas: [KANO.deltas[0], LAGOS] });
  // AUD-D2 — a side written in thans alone carries no second than figure.
  assert.match(x, /9006 · 📉 1t short\n {3}book 3B \+ 4t \(20t\) → counted 19t\n/);
  assert.match(x, /44200 · 📉 1B short \(5t\)\n {3}book 12B \(60t\) → counted 11B \(55t\) · recount asked/);
  assert.match(views.buildCard('t', { ...KANO, deltas: [] }), /No increases, no decreases\./);
});

test('the chip cycles thans → bales → both → thans and names the view it switches to; the key round-trips', () => {
  const key = views.keyFor(KANO);
  assert.equal(key, '20261028:888:Kano office');
  assert.deepEqual(views.parseKey(key), { day: '2026-10-28', auditorId: '888', warehouse: 'Kano office' });
  assert.deepEqual(views.keyboard('t', key), { inline_keyboard: [[{ text: '🔁 Show in bales', callback_data: `wai:dv:b:${key}` }]] });
  assert.equal(views.keyboard('b', key).inline_keyboard[0][0].text, '🔁 Show both');
  assert.equal(views.keyboard('x', key).inline_keyboard[0][0].callback_data, `wai:dv:t:${key}`);
  assert.ok(`wai:dv:b:${views.keyFor({ day: '2026-10-28', auditorId: '7863545956', warehouse: 'A very long warehouse name indeed' })}`.length <= 64);
});

test('sizes ride the note cell and come back', () => {
  assert.equal(views.noteWithSizes('attempt 1', [6, 5, 5]), 'attempt 1 · sizes 6+5+5');
  assert.equal(views.noteWithSizes('attempt 2', []), 'attempt 2');
  assert.deepEqual(views.sizesFromNote('attempt 1 · sizes 6+5+5'), [6, 5, 5]);
  assert.equal(views.sizesFromNote('attempt 1'), null);
});

test('the tap: admins only; redraws in place with the next view; rebuilt from StockTakes after a restart', async () => {
  views._resetForTests();
  const key = views.remember(KANO);
  const calls = [];
  const bot = {
    async editMessageText(text, opts) { calls.push({ text, opts }); return {}; },
    async answerCallbackQuery(id, opts) { calls.push({ toast: (opts && opts.text) || '' }); return true; },
  };
  const q = (data, from = '777') => ({ id: 'q', data, from: { id: from }, message: { chat: { id: from }, message_id: 9 } });
  await views.handleViewTap(bot, q(`wai:dv:b:${key}`, '999'));
  assert.ok(calls.some((c) => /Admins only/.test(c.toast || '')));
  assert.ok(!calls.some((c) => c.text), 'nothing redrawn for a non-admin');
  await views.handleViewTap(bot, q(`wai:dv:b:${key}`));
  const e = calls.find((c) => c.text);
  assert.match(e.text, /sealed bales \+ loose thans, as counted/);
  assert.equal(e.opts.message_id, 9);
  assert.equal(e.opts.reply_markup.inline_keyboard[0][0].text, '🔁 Show both');

  // Restart: memory gone — the card is rebuilt from the audit's rows.
  views._resetForTests();
  stockTakesRepository.rowsForDay = async (wh, day) => (wh === 'Kano office' && day === '2026-10-28' ? [
    { design: '9006', result: 'mismatch', auditor: '888', audited_at: '2026-10-28T13:00:00.000Z', sheet_bales: 3, sheet_bundles: 4, counted_bales: 0, counted_bundles: 19, note: 'attempt 1 · sizes 6+5+5', warehouse: 'Kano office' },
    { design: '9006', result: 'flagged', auditor: '888', audited_at: '2026-10-28T13:20:00.000Z', sheet_bales: 3, sheet_bundles: 4, counted_bales: 0, counted_bundles: 19, note: 'attempt 2 · sizes 6+5+5', warehouse: 'Kano office' },
    { design: '9037', result: 'reconciled', auditor: '888', audited_at: '2026-10-28T13:00:00.000Z', sheet_bales: 1, sheet_bundles: 0, counted_bales: 1, counted_bundles: 0, note: 'blind match', warehouse: 'Kano office' },
    { design: '9099', result: 'mismatch', auditor: '555', audited_at: '2026-10-28T13:00:00.000Z', sheet_bales: 1, sheet_bundles: 0, counted_bales: 0, counted_bundles: 0, note: 'attempt 1 · sizes 5', warehouse: 'Kano office' },
  ] : []);
  approvalCards.resolveUserLabel = async () => 'Muhammad';
  calls.length = 0;
  await views.handleViewTap(bot, q(`wai:dv:t:${key}`));
  const r = calls.find((c) => c.text);
  assert.match(r.text, /counted by Muhammad/);
  assert.match(r.text, /9006 · 📉 1t short\n {3}book 20t → counted 19t\n {3}3 bales opened \(6\+5\+5 = 16t\) · 15t found 🚩 flagged/, 'latest row per design wins');
  assert.ok(!/9099/.test(r.text), 'another auditor\'s rows stay out');
  assert.match(r.text, /✅ 1 matched the book exactly/);
  calls.length = 0;
  await views.handleViewTap(bot, q('wai:dv:t:20260101:888:Nowhere'));
  assert.ok(calls.some((c) => /no longer on record/.test(c.toast || '')));
});

/* ── AUD-D2 (owner, 05-Dec-2026) ─────────────────────────────────────── */

const IDUMOTA = {
  warehouse: 'IDUMOTA', auditorId: '888', auditorLabel: 'Abdul', day: '2026-12-04',
  matched: 11, unknown: 0, locked: 0,
  deltas: [
    { design: '9060', status: 'recount', bookB: 10, bookT: 0, cntB: 9, cntT: 0, sizes: [5, 5, 5, 5, 5, 5, 5, 5, 5, 4] },
    { design: '9121', status: 'recount', bookB: 104, bookT: 0, cntB: 103, cntT: 0, sizes: [...Array(85).fill(5), ...Array(9).fill(4), ...Array(10).fill(3)] },
    { design: '9122', status: 'recount', bookB: 112, bookT: 0, cntB: 113, cntT: 0, sizes: Array(112).fill(5) },
    { design: '44200', status: 'recount', bookB: 266, bookT: 4, cntB: 266, cntT: 6, sizes: Array(266).fill(5) },
  ],
};

test('AUD-D2: the Lagos card as the owner approved it — bales view, Store line bales first with the net', () => {
  assert.equal(views.buildCard('b', IDUMOTA), [
    '📊 Audit delta — IDUMOTA · counted by Abdul · 04-Dec-2026',
    'Counted vs book · sealed bales + loose thans, as counted',
    '',
    '9060 · 📉 1B short',
    '   book 10B → counted 9B · recount asked',
    '',
    '9121 · 📉 1B short',
    '   book 104B → counted 103B · recount asked',
    '',
    '9122 · 📈 1B over',
    '   book 112B → counted 113B · recount asked',
    '',
    '44200 · 📈 2t over',
    '   book 266B + 4t → counted 266B + 6t · recount asked',
    '',
    'Store: 📉 2B short · 📈 1B over · net 📉 1B · 📈 2t over',
    '',
    '✅ 11 matched the book exactly',
  ].join('\n'));
});

test('AUD-D2: a bale opened since the last count reads 11B + 4t and 1t short; no zero part on either side', () => {
  const opened = { design: '9045', status: 'recount', bookB: 12, bookT: 0, cntB: 11, cntT: 4, sizes: Array(12).fill(5) };
  const b = views.buildCard('b', { ...IDUMOTA, deltas: [opened] });
  assert.match(b, /9045 · 📉 1t short\n {3}book 12B → counted 11B \+ 4t\n {3}1 bale opened \(5t\) · 4t found · recount asked/);
  assert.ok(!/\+ 0t|0B \+/.test(b), 'a zero part is never printed');
  const x = views.buildCard('x', { ...IDUMOTA, deltas: [opened] });
  assert.match(x, /book 12B \(60t\) → counted 11B \+ 4t \(59t\)/);
  // Nothing counted at all: `0B` on a sealed design, `0t` once thans are involved.
  const none = views.buildCard('b', { ...IDUMOTA, deltas: [{ design: 'S', status: 'recount', bookB: 10, bookT: 0, cntB: 0, cntT: 0, sizes: Array(10).fill(5) }] });
  assert.match(none, /S · 📉 10B short\n {3}book 10B → counted 0B · recount asked/);
  const mixedNone = views.buildCard('b', { ...IDUMOTA, deltas: [{ design: 'M', status: 'recount', bookB: 2, bookT: 3, cntB: 0, cntT: 0, sizes: [5, 5] }] });
  assert.match(mixedNone, /book 2B \+ 3t → counted 0t\n/);
});

test('AUD-D2: bale sizes are folded in every view — no wall of numbers', () => {
  const t = views.buildCard('t', IDUMOTA);
  assert.match(t, /9060 · 📉 4–5t short\n {3}book 49t → counted 44–45t\n {3}1 bale missing \(book: 9 bales of 5t, 1 of 4t\) · recount asked/);
  assert.match(t, /9121 · 📉 3–5t short\n {3}book 491t → counted 486–488t\n {3}1 bale missing \(book: 85 bales of 5t, 9 of 4t, 10 of 3t\) · recount asked/);
  assert.match(t, /Store: 📈 1B over · 📈 2t over · ±7–10t short uncertain\n/, 'bales first in the thans view too');
  assert.ok(!/5, 5, 5/.test(t), 'no size is listed bale by bale');
  assert.ok(t.length < 700, `the card that was a wall of numbers is now ${t.length} characters`);
  assert.equal(views.foldSizes([5, 5, 6, 3]), '1 bale of 6t, 2 of 5t, 1 of 3t');
  assert.equal(views.foldSizes([9, 8, 7, 6, 5, 4, 3, 2]), '1 bale of 9t, 1 of 8t, 1 of 7t, 1 of 6t, 1 of 5t, 1 of 4t, and 2 more sizes');
  // The sum stays while it is short (the 29-Oct layout); beyond six terms it is folded.
  const many = (sizes, cntT) => views.buildCard('t', { ...IDUMOTA, deltas: [{ design: 'K', status: 'recount', bookB: sizes.length, bookT: 0, cntB: 0, cntT, sizes }] });
  assert.match(many([6, 5, 5], 15), /3 bales opened \(6\+5\+5 = 16t\) · 15t found/);
  assert.match(many(Array(10).fill(5), 46), /10 bales opened \(5t each = 50t\) · 46t found/);
  assert.match(many([...Array(4).fill(6), ...Array(8).fill(5)], 60), /12 bales opened \(4 bales of 6t, 8 of 5t = 64t\) · 60t found/);
  // The same fold on a design that keeps loose thans, in the bales view.
  const mixed = views.buildCard('b', { ...IDUMOTA, deltas: [{ design: 'Q', status: 'recount', bookB: 9, bookT: 2, cntB: 8, cntT: 5, sizes: [...Array(5).fill(5), ...Array(4).fill(4)] }] });
  assert.match(mixed, /Q · 📉 1–2t short\n {3}book 9B \+ 2t → counted 8B \+ 5t\n {3}1 bale opened \(book: 5 bales of 5t, 4 of 4t\) · 3t found · recount asked/);
});

test('AUD-D2: the Store line — each unit with its own net, and a net of nothing says so', () => {
  const d = (design, bookB, cntB) => ({ design, status: 'recount', bookB, bookT: 0, cntB, cntT: 0, sizes: Array(bookB).fill(5) });
  const even = views.buildCard('b', { ...IDUMOTA, deltas: [d('A', 5, 3), d('B', 5, 7)] });
  assert.match(even, /Store: 📉 2B short · 📈 2B over · net = 0B\n/);
  const up = views.buildCard('b', { ...IDUMOTA, deltas: [d('A', 5, 4), d('B', 5, 8)] });
  assert.match(up, /Store: 📉 1B short · 📈 3B over · net 📈 2B\n/);
  const one = views.buildCard('b', { ...IDUMOTA, deltas: [d('A', 5, 4)] });
  assert.match(one, /Store: 📉 1B short\n/, 'no net when it went one way only');
});

test('AUD-D2: a card never outgrows one Telegram message — whole designs, the rest named, the Store line counts all', () => {
  const deltas = [];
  for (let i = 0; i < 150; i += 1) {
    deltas.push({ design: `D${1000 + i}`, status: 'recount', bookB: 20, bookT: 3, cntB: 19, cntT: 5, sizes: [...Array(10).fill(5), ...Array(10).fill(4)] });
  }
  for (const view of views.VIEWS) {
    const card = views.buildCard(view, { ...IDUMOTA, deltas });
    assert.ok(card.length <= 4096, `${view}: ${card.length} characters`);
    assert.equal(views.CARD_LIMIT, 4096);
    const more = card.match(/\n\n…and (\d+) more designs not shown here: (.+)\n\nStore: /);
    assert.ok(more, `${view}: the designs left out are named`);
    const shown = (card.match(/^D\d{4} · /gm) || []).length;
    assert.equal(shown + Number(more[1]), 150, `${view}: every design is either printed or counted`);
    assert.ok(shown >= 20, `${view}: ${shown} designs printed`);
    assert.match(more[2], /^D\d{4}, D\d{4}/);
    // every printed design is whole: its figures line and its opened line follow it
    const blocks = card.split('\n\n').filter((b) => /^D\d{4} · /.test(b));
    for (const b of blocks) assert.match(b, /\n {3}book .+\n {3}1 bale opened \(book: 10 bales of 5t, 10 of 4t\) · 2t found · recount asked$/);
    // 150 designs, each 2–3t short: the Store line is the whole store, not the printed part
    assert.match(card, /Store: ±300–450t short uncertain\n\n✅ 11 matched/);
  }
  // A card that fits is printed whole, with no such line.
  assert.ok(!/not shown here/.test(views.buildCard('t', IDUMOTA)));
});

test('AUD-D2 (review): a card that fits one message is printed whole — nothing is held back for a line it does not need', () => {
  const sealedShort = (n) => Array.from({ length: n }, (_, i) => (
    { design: `D${1000 + i}`, status: 'recount', bookB: 10, bookT: 0, cntB: 9, cntT: 0, sizes: Array(10).fill(5) }));
  // 38, 40 and 45 sealed-short designs at Kano office in thans: 3,456 to 4,058 characters.
  for (const n of [38, 40, 45]) {
    const card = views.buildCard('t', { ...KANO, deltas: sealedShort(n) });
    assert.ok(card.length > 3300 && card.length <= 4096, `${n} designs: ${card.length} characters`);
    assert.equal((card.match(/^D\d{4} · /gm) || []).length, n, `${n} designs: every one is printed`);
    assert.ok(!/not shown here/.test(card));
  }
  // One design more than fits: the card is cut, whole designs only, and stays one message.
  let n = 46;
  while (n < 80 && views.buildCard('t', { ...KANO, deltas: sealedShort(n) }).indexOf('not shown here') === -1) n += 1;
  assert.equal(n, 46, 'the 46th design is the first that does not fit');
  const over = views.buildCard('t', { ...KANO, deltas: sealedShort(n) });
  assert.ok(over.length <= 4096);
  const more = over.match(/…and (\d+) more designs? not shown here: D\d{4}/);
  assert.ok(more);
  const shown = (over.match(/^D\d{4} · /gm) || []).length;
  assert.equal(shown + Number(more[1]), n);
  // A cut card prints every design that still fits beside its "more designs" line:
  // one more block of this shape (86 characters and a blank line) would not.
  assert.equal(shown, 44);
  assert.ok(over.length + 88 > 4096, `${over.length} characters: no room is left for another design`);
  // The first design left out has a code too long to name: it is counted, with no dangling list.
  const long = { design: 'X'.repeat(600), status: 'recount', bookB: 2, bookT: 0, cntB: 1, cntT: 0, sizes: [5, 5] };
  const huge = views.buildCard('t', { ...KANO, deltas: [...sealedShort(40), long, ...sealedShort(12).map((d) => ({ ...d, design: `E${d.design}` }))] });
  assert.ok(huge.length <= 4096);
  assert.match(huge, /\n\n…and 13 more designs not shown here\n\nStore: /, 'counted, and no list of names is left hanging');
  assert.equal((huge.match(/^D\d{4} · /gm) || []).length, 40);
});
