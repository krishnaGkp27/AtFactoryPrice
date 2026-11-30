'use strict';

/**
 * WA-1 — Meta's field limits and the one label helper.
 *
 * The numbers are pinned: each was read on Meta's own page on 29-Nov-2026,
 * and Meta refuses a whole message for one field over its limit. A change to
 * any of them must be a deliberate edit of this test too.
 */

const noNetwork = require('../../../helpers/noNetwork');
const test = require('node:test');
const assert = require('node:assert/strict');

const { LIMITS, IMAGE_MIME, DOCUMENT_MIME, cut, cutMiddle, cutAround, oneLine, lookKey, label, distinct, fits } = require('../../../../src/services/whatsapp/limits');

test('the limits are the ones on Meta\'s pages', () => {
  assert.equal(LIMITS.TEXT_BODY, 4096);
  assert.equal(LIMITS.BUTTONS_MAX, 3);
  assert.equal(LIMITS.BUTTONS_BODY, 1024);
  assert.equal(LIMITS.BUTTON_TITLE, 20);
  assert.equal(LIMITS.BUTTON_ID, 256);
  assert.equal(LIMITS.LIST_ROWS_MAX, 10);
  assert.equal(LIMITS.LIST_SECTIONS_MAX, 10);
  assert.equal(LIMITS.LIST_BODY, 4096);
  assert.equal(LIMITS.LIST_BUTTON, 20);
  assert.equal(LIMITS.ROW_TITLE, 24);
  assert.equal(LIMITS.ROW_DESCRIPTION, 72);
  assert.equal(LIMITS.ROW_ID, 200);
  assert.equal(LIMITS.SECTION_TITLE, 24);
  assert.equal(LIMITS.CTA_BODY, 1024);
  assert.equal(LIMITS.CTA_LABEL, 20);
  assert.equal(LIMITS.HEADER_TEXT, 60);
  assert.equal(LIMITS.FOOTER, 60);
  assert.equal(LIMITS.CAPTION, 1024);
  assert.equal(LIMITS.IMAGE_BYTES, 5 * 1024 * 1024);
  assert.equal(LIMITS.IMAGE_EDGE_PX, 4096);
  assert.equal(LIMITS.DOCUMENT_BYTES, 100 * 1024 * 1024);
  assert.equal(LIMITS.OPAQUE_DATA, 512, "Meta's changelog: from 256 to 512");
});

test('the two numbers that are the bot\'s own, not Meta\'s', () => {
  assert.equal(LIMITS.CONTACT_REQUEST_BODY, 1024);
  assert.equal(LIMITS.TEMPLATE_VALUE, 120);
});

test('the limits cannot be changed at run time', () => {
  assert.throws(() => { LIMITS.ROW_TITLE = 99; }, TypeError);
  assert.equal(LIMITS.ROW_TITLE, 24);
});

test('the type lists are Meta\'s, entry for entry', () => {
  assert.deepEqual([...IMAGE_MIME], ['image/jpeg', 'image/png', 'image/webp']);
  assert.deepEqual([...DOCUMENT_MIME], [
    'text/plain',
    'application/pdf',
    'application/vnd.ms-excel',
    'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    'application/msword',
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    'application/vnd.ms-powerpoint',
    'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  ]);
  assert.ok(Object.isFrozen(IMAGE_MIME) && Object.isFrozen(DOCUMENT_MIME));
});

test('a JPEG is a picture type and is not a document type', () => {
  assert.ok(IMAGE_MIME.includes('image/jpeg'));
  assert.ok(IMAGE_MIME.includes('image/png'));
  assert.ok(!DOCUMENT_MIME.includes('image/jpeg'));
  assert.ok(DOCUMENT_MIME.includes('application/pdf'));
});

test('cut leaves a string that fits exactly as it is', () => {
  assert.equal(cut('202/201', 24), '202/201');
  assert.equal(cut('  padded  ', 24), '  padded  ');
  assert.equal(cut('x'.repeat(24), 24), 'x'.repeat(24));
});

test('cut ends a long string in an ellipsis, inside the limit', () => {
  const out = cut('x'.repeat(25), 24);
  assert.equal(out.length, 24);
  assert.equal(out, `${'x'.repeat(23)}…`);
});

test('cut does not leave a space before the ellipsis', () => {
  assert.equal(cut('Navy Blue Cashmere', 6), 'Navy…');
  assert.equal(cut('Navy Blue Cashmere', 10), 'Navy Blue…');
});

test('cut never ends in half an emoji', () => {
  // "ab" + one emoji (two UTF-16 units) + "cd"; a cut at 4 would land inside it.
  const out = cut('ab\u{1F600}cd', 4);
  assert.equal(out, 'ab…');
  assert.ok(!/[\uD800-\uDBFF]$/.test(out.replace('…', '')));
  assert.ok(out.length <= 4);
  assert.equal(cut('ab\u{1F600}cd', 5), 'ab\u{1F600}…');
});

test('cut keeps a flag, a joined emoji and an accented letter whole, or leaves it out', () => {
  const flag = '\u{1F1F3}\u{1F1EC}'; // two regional letters that draw one flag
  assert.equal(cut(`${flag} Lagos shop`, 6), `${flag}…`);
  assert.equal(cut(`${flag} Lagos shop`, 4), '…', 'half a flag is another flag, or a stray letter');
  const family = '\u{1F468}\u200D\u{1F469}\u200D\u{1F467}'; // three people joined into one picture
  assert.equal(cut(`${family} family shop`, 8), '…');
  assert.equal(cut(`${family} family shop`, 9), `${family}…`);
  assert.equal(cut('cafe\u0301 au lait', 6), 'cafe\u0301…', 'the accent stays on its letter');
  assert.equal(cut('cafe\u0301 au lait', 5), 'caf…', 'a letter and its accent are left out together');
});

test('cut is never over the limit, whatever is thrown at it', () => {
  const pool = ['a', 'b', ' ', '\n', '\u{1F600}', '\u{1F1F3}\u{1F1EC}', '\u200D', 'e\u0301', '\uD83D', '\uDE00', '\u{1F468}\u200D\u{1F469}\u200D\u{1F467}'];
  let seed = 7;
  const next = (n) => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed % n; };
  for (let i = 0; i < 4000; i++) {
    let s = '';
    for (let j = next(40); j > 0; j--) s += pool[next(pool.length)];
    const max = next(30);
    assert.ok(cut(s, max).length <= max, `cut ${JSON.stringify(s)} at ${max}`);
    assert.ok(cutMiddle(s, max).length <= max, `cutMiddle ${JSON.stringify(s)} at ${max}`);
    if (s.length <= max) { assert.equal(cut(s, max), s); assert.equal(cutMiddle(s, max), s); }
  }
});

test('cut handles the edges: nothing, null, false, a limit of one or less, an odd limit', () => {
  assert.equal(cut(null, 5), '');
  assert.equal(cut(undefined, 5), '');
  assert.equal(cut(false, 5), '', 'false is nothing, never the word "false"');
  assert.equal(cut(0, 5), '0');
  assert.equal(cut(12345678, 5), '1234…');
  assert.equal(cut('abcdef', 1), '…');
  assert.equal(cut('abcdef', 0), '');
  assert.equal(cut('abcdef', -3), '');
  assert.equal(cut('abcdef', NaN), '');
  assert.equal(cut('abcdef', '4'), 'abc…');
  assert.equal(cut('abcdef', 4.9), 'abc…');
  assert.equal(cut('abcdef', Infinity), 'abcdef');
});

test('only a string or a number is text: a yes/no, an object or a list is nothing, and nothing throws', () => {
  const thrower = { toString() { throw new Error('boom'); } };
  for (const odd of [true, {}, [], ['Navy', 'Blue'], NaN, Infinity, new Date(0), Symbol('x'), thrower, Object.create(null), () => 1]) {
    assert.equal(cut(odd, 24), '');
    assert.equal(cutMiddle(odd, 24), '');
    assert.equal(oneLine(odd), '');
    assert.equal(lookKey(odd), '');
    assert.equal(label(odd, 24), '');
    assert.equal(fits(odd, 0), true);
  }
  assert.deepEqual(distinct([true, {}, thrower, 9006, 'Navy'], 24), ['', '', '', '9006', 'Navy']);
  assert.equal(cut(10n, 5), '10');
  assert.equal(cut(-1.5, 5), '-1.5');
});

test('cutMiddle keeps the start and the end', () => {
  assert.equal(cutMiddle('Cashmere Premium Blend 202/201', 24), 'Cashmere Pre…end 202/201');
  assert.equal(cutMiddle('Cashmere Premium Blend 202/201', 24).length, 24);
  assert.equal(cutMiddle('202/201', 24), '202/201');
  assert.equal(cutMiddle('abcdefghij', 4), 'abc…', 'too short for two ends: cut at the end');
  assert.equal(cutMiddle('abcdefghij', 5), 'ab…ij');
});

test('cutMiddle leaves no space beside its ellipsis', () => {
  assert.equal(cutMiddle('abcde fghij klmno pqrst', 13), 'abcde…pqrst');
  assert.equal(cutMiddle('abcdef ghij klmn opqrst', 13), 'abcdef…opqrst');
});

test('on a Node without Intl.Segmenter the cuts still never leave half an emoji', () => {
  const file = require.resolve('../../../../src/services/whatsapp/limits');
  const saved = Intl.Segmenter;
  const mine = require.cache[file];
  delete require.cache[file];
  let plain;
  try {
    Intl.Segmenter = undefined;
    plain = require(file);
  } finally {
    Intl.Segmenter = saved;
    require.cache[file] = mine;
  }
  const lone = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;
  assert.equal(plain.cut('ab\u{1F600}cd', 4), 'ab…');
  assert.equal(plain.cut('abc\u{1F600}d', 4), 'abc…');
  assert.equal(plain.cutMiddle(`${'x'.repeat(20)}\u{1F600}yz`, 8), 'xxxx…yz');
  assert.equal(plain.cutMiddle(`${'x'.repeat(20)}\u{1F600}y`, 8), 'xxxx…\u{1F600}y');
  assert.equal(plain.cutAround(`ab\u{1F600}${'x'.repeat(20)}`, 12, 9), '…xxxxxxx…');
  let seed = 11;
  const next = (n) => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed % n; };
  const pool = ['a', 'b', ' ', '\u{1F600}', '\u{1F1F3}\u{1F1EC}', 'e\u0301'];
  for (let i = 0; i < 3000; i++) {
    let text = '';
    for (let j = next(40); j > 0; j--) text += pool[next(pool.length)];
    const max = next(30);
    for (const out of [plain.cut(text, max), plain.cutMiddle(text, max), plain.cutAround(text, next(40), max)]) {
      assert.ok(out.length <= max, `${JSON.stringify(text)} at ${max}`);
      assert.ok(!lone.test(out), `half an emoji: ${JSON.stringify(text)} at ${max} -> ${JSON.stringify(out)}`);
    }
  }
  // The shared copy still has the real thing: a limit that falls right after a joiner keeps no half of a joined emoji.
  const joined = '\u{1F468}\u200D\u{1F469}\u200D\u{1F467}abc';
  for (let max = 1; max <= 8; max++) assert.equal(cut(joined, max), '…', `limit ${max}`);
  assert.equal(cut(joined, 9), '\u{1F468}\u200D\u{1F469}\u200D\u{1F467}…');
  assert.equal(cut('\u{1F1F3}\u{1F1EC}\u{1F1F3}\u{1F1EC}abc', 4), '…');
  assert.equal(cut('\u{1F1F3}\u{1F1EC}\u{1F1F3}\u{1F1EC}abc', 5), '\u{1F1F3}\u{1F1EC}…');
});

test('cutAround keeps a given place in view', () => {
  const s = 'abcdefghijklmnopqrstuvwxyz0123456789';
  assert.equal(cutAround(s, 0, 12), 'abcdefghijk…', 'a place at the start: an end cut');
  assert.equal(cutAround(s, 18, 12), '…opqrstuvwx…', 'a third of the room before the place');
  assert.equal(cutAround(s, 30, 12), '…z0123456789', 'near the end the room is used up to the last letter');
  assert.equal(cutAround(s, 999, 12), '…z0123456789');
  assert.equal(cutAround(s, -5, 12), 'abcdefghijk…');
  assert.equal(cutAround(s, 'x', 12), 'abcdefghijk…');
  assert.equal(cutAround('short', 3, 12), 'short');
  assert.equal(cutAround('abcdefghijkl', 6, 12), 'abcdefghijkl', 'a text that fits exactly is left alone');
  assert.equal(cutAround(s, 18, 4), 'abc…', 'too short for two ends: cut at the end');
  assert.equal(cutAround(s, 18, 0), '');
  assert.equal(cutAround(null, 3, 12), '');
  // No space is left beside an ellipsis.
  assert.equal(cutAround('one two three four five six seven', 12, 13), '…three four…', 'none after the last word kept');
  assert.equal(cutAround('one two three four five six seven', 11, 13), '…three four…', 'none before the first word kept');
  assert.equal(cutAround('one two three four five six seven', 12, 14), '…three four f…');
  // A flag or a joined emoji at either edge is kept whole or left out.
  const family = '\u{1F468}\u200D\u{1F469}\u200D\u{1F467}';
  const flags = `${'\u{1F1F3}\u{1F1EC}'.repeat(6)}X${family}${'\u{1F1F3}\u{1F1EC}'.repeat(6)}`;
  for (let at = 0; at <= flags.length; at++) {
    for (let max = 5; max < 20; max++) {
      const out = cutAround(flags, at, max);
      assert.ok(out.length <= max, `${at} ${max}`);
      assert.ok(!/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/.test(out), 'half a letter');
      assert.equal((out.match(/\u{1F1F3}/gu) || []).length, (out.match(/\u{1F1EC}/gu) || []).length, `half a flag at ${at}, ${max}: ${out}`);
    }
  }
});

test('cutMiddle does not walk the whole of a very long text', () => {
  const huge = 'x'.repeat(4 * 1024 * 1024);
  const started = process.hrtime.bigint();
  for (let i = 0; i < 20; i++) assert.equal(cutMiddle(`${huge}${i}`, 24).length, 24);
  const ms = Number(process.hrtime.bigint() - started) / 1e6;
  assert.ok(ms < 2000, `twenty cuts of 4 MB took ${Math.round(ms)} ms`);
  // The end that is kept is the text's true end.
  assert.ok(cutMiddle(`${'ab '.repeat(5000)}THE END 202/201`, 24).endsWith('END 202/201'));
  // ... and it never begins with half a letter, however long the text before it.
  for (const before of [20, 400, 5000]) {
    assert.equal(cutMiddle(`${'x'.repeat(before)}\u{1F600}yz`, 8), 'xxxx…yz', `${before} before`);
    assert.equal(cutMiddle(`${'x'.repeat(before)}\u{1F1F3}\u{1F1EC}y`, 8), 'xxxx…y');
    assert.equal(cutMiddle(`${'x'.repeat(before)}\u{1F600}y`, 8), 'xxxx…\u{1F600}y');
  }
});

test('labels that differ only by a character nobody sees are not passed off as told apart', () => {
  // The joiner is kept in a label (it builds emoji) and is never seen on its own.
  const head = 'Design 202/201 Navy ';
  const tail = ' cashmere suiting 58in';
  const a = `${head}Blue heavy MIDDLE part${tail}`;
  const b = `${head}Blue heavy MID\u200DDLE part${tail}`;
  const got = distinct([a, b], 24);
  // No cut can show a difference that is not there to see: both stay as the middle cut made
  // them, and read the same. The builder then refuses the message.
  assert.deepEqual(got, [cutMiddle(a, 24), cutMiddle(b, 24)]);
  assert.equal(lookKey(got[0]), lookKey(got[1]));
});

test('distinct tells two long labels apart by their endings', () => {
  assert.deepEqual(
    distinct(['Cashmere Premium Blend 202/201', 'Cashmere Premium Blend 202/203', '9006', 'A very long design code that runs on'], 24),
    ['Cashmere Pre…end 202/201', 'Cashmere Pre…end 202/203', '9006', 'A very long design code…'],
  );
  // Only the labels that clash are cut from the middle; the rest keep the plain cut.
  assert.deepEqual(distinct(['Shade 3\nNavy', 'Shade 5'], 24), ['Shade 3 Navy', 'Shade 5']);
  // The same text twice cannot be told apart by any cut: left for the caller to refuse.
  assert.deepEqual(distinct(['9006', '9006'], 24), ['9006', '9006']);
  assert.deepEqual(distinct(null, 24), []);
  // Three that clash are all cut from the middle; a label outside the clash keeps its plain cut.
  assert.deepEqual(
    distinct(['Premium Cashmere Blend A1', 'Premium Cashmere Blend B2', 'Premium Cashmere Blend C3', 'Premium Cashmere'], 20),
    ['Premium Ca…Blend A1', 'Premium Ca…Blend B2', 'Premium Ca…Blend C3', 'Premium Cashmere'],
  );
  // Labels that differ only in their middle: neither cut shows it, so the place where they first differ is shown.
  assert.deepEqual(
    distinct(['Cashmere Premium Blend 202/201 - Navy Blue', 'Cashmere Premium Blend 202/203 - Navy Blue', '9006'], 24),
    ['…end 202/201 - Navy Blue', '…end 202/203 - Navy Blue', '9006'],
  );
  assert.deepEqual(
    distinct(['Cashmere Premium Blend Mar26 container 202/201', 'Cashmere Premium Blend Jul26 container 202/201'], 24),
    ['…m Blend Mar26 containe…', '…m Blend Jul26 containe…'],
  );
  // Three that differ, but two of them only far from the place where the three first part: no cut
  // shows all three apart, so they keep the middle cut (and the caller refuses them).
  const lead = 'Cashmere Premium Blend ';
  const middle = ' with a very long run of words in the middle of the name ';
  const tail = ' Navy Blue';
  const three = [`${lead}A${middle}x${tail}`, `${lead}B${middle}x${tail}`, `${lead}A${middle}y${tail}`];
  assert.deepEqual(distinct(three, 24), three.map((t) => cutMiddle(t, 24)));
  // Two that are the same in full stay the same (the caller refuses them); a third beside them keeps its own cut.
  const same = 'Cashmere Premium Blend 202/201 - Navy Blue';
  assert.deepEqual(distinct([same, same], 24), ['Cashmere Pre…- Navy Blue', 'Cashmere Pre…- Navy Blue']);
  // Labels that differ only in a character nobody sees clash too, and get the middle cut.
  const ghosts = distinct(['Cashmere Premium Blend 202/201', 'Cashmere Premium Blen\u200dd 202/203'], 24);
  assert.equal(ghosts[0], 'Cashmere Pre…end 202/201');
  assert.ok(ghosts[1].endsWith('202/203'));
  assert.ok(ghosts.every((t) => t.length <= 24));
});

test('oneLine turns new lines and tabs into single spaces', () => {
  assert.equal(oneLine('  Navy\n\tBlue   Cashmere \r\n'), 'Navy Blue Cashmere');
  assert.equal(oneLine('Navy\u00a0Blue'), 'Navy Blue', 'a non-breaking space is a space');
  assert.equal(oneLine(null), '');
});

test('oneLine writes an accent one way and drops what never shows; joiners stay in the label', () => {
  assert.equal(oneLine('cafe\u0301'), 'caf\u00e9');
  assert.equal(oneLine('cafe\u0301').length, 4);
  assert.equal(oneLine('Na\u00advy \u200bBlue\u2060\ufeff'), 'Navy Blue');
  // A family emoji is one picture because of its joiners: they are kept.
  const family = '\u{1F468}\u200D\u{1F469}\u200D\u{1F467}';
  assert.equal(oneLine(`${family} Family pack`), `${family} Family pack`);
});

test('lookKey is what a label looks like: nothing a screen does not draw, letter case kept', () => {
  for (const ghost of ['\u200b', '\u200c', '\u200d', '\u200e', '\u200f', '\u2060', '\ufeff', '\ufe0f', '\u00ad', '\u034f', '\u3164']) {
    assert.equal(lookKey(`90${ghost}06`), '9006', `U+${ghost.codePointAt(0).toString(16)} is not seen`);
    assert.equal(lookKey(`${ghost}9006${ghost}`), '9006');
  }
  assert.equal(lookKey('cafe\u0301'), lookKey('caf\u00e9'));
  assert.equal(lookKey('Navy\u00a0 Blue'), 'Navy Blue');
  assert.equal(lookKey(' \u200b '), '');
  // What is left around a character that was taken out is still one space, and none at the ends.
  assert.equal(lookKey('Navy \u200d Blue'), 'Navy Blue');
  assert.equal(lookKey('9006 \u200d'), '9006');
  assert.equal(lookKey('\u200e 9006'), '9006');
  assert.notEqual(lookKey('Navy'), lookKey('NAVY'));
  assert.notEqual(lookKey('9006'), lookKey('9OO6'));
});

test('label is oneLine then cut', () => {
  assert.equal(label('Shade 3 -\nNavy Blue Cashmere Extra', 24), 'Shade 3 - Navy Blue Cas…');
  assert.equal(label('Shade 3 -\nNavy Blue Cashmere Extra', 24).length, 24);
});

test('fits answers for the string as it stands', () => {
  assert.equal(fits('x'.repeat(20), 20), true);
  assert.equal(fits('x'.repeat(21), 20), false);
  assert.equal(fits(null, 20), true);
});

test('nothing in this file reached for the real network', () => {
  assert.equal(noNetwork.uses(), 0);
});
