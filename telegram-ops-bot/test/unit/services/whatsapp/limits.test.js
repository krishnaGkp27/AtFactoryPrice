'use strict';

/**
 * WA-1 — Meta's field limits and the one label helper.
 *
 * The numbers are pinned: each was read on Meta's own page on 29-Nov-2026,
 * and Meta refuses a whole message for one field over its limit. A change to
 * any of them must be a deliberate edit of this test too.
 */

const test = require('node:test');
const assert = require('node:assert/strict');

const { LIMITS, IMAGE_MIME, DOCUMENT_MIME, cut, oneLine, label, fits } = require('../../../../src/services/whatsapp/limits');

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
});

test('the limits cannot be changed at run time', () => {
  assert.throws(() => { LIMITS.ROW_TITLE = 99; }, TypeError);
  assert.equal(LIMITS.ROW_TITLE, 24);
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
});

test('cut handles the edges: nothing, null, a limit of one or less', () => {
  assert.equal(cut(null, 5), '');
  assert.equal(cut(undefined, 5), '');
  assert.equal(cut(12345678, 5), '1234…');
  assert.equal(cut('abcdef', 1), '…');
  assert.equal(cut('abcdef', 0), '');
  assert.equal(cut('abcdef', -3), '');
});

test('oneLine turns new lines and tabs into single spaces', () => {
  assert.equal(oneLine('  Navy\n\tBlue   Cashmere \r\n'), 'Navy Blue Cashmere');
  assert.equal(oneLine(null), '');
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
