'use strict';

/**
 * WA-1 — Meta's field limits for WhatsApp Cloud API messages, and the ONE
 * helper that cuts a label to them.
 *
 * Why this file exists: Meta refuses the WHOLE message when one field is over
 * its limit (a 25-character row title = nothing is delivered). On Telegram a
 * long chip label is merely ugly; here it is a customer who gets no answer.
 * So every screen passes its labels through `cut()` (via the payload
 * builders, which call it for display text), and `test/helpers/fakeMeta.js`
 * refuses anything over a limit so a screen that forgot is a failing test.
 *
 * Every number below was read on Meta's own pages on 29-Nov-2026
 * (developers.facebook.com/documentation/business-messaging/whatsapp/…):
 *   messages/text-messages                      body 4,096
 *   messages/interactive-reply-buttons-messages 3 buttons, title 20, id 256,
 *                                               body 1,024, footer 60
 *   messages/interactive-list-messages          10 rows in all, 10 sections,
 *                                               row title 24, description 72,
 *                                               row id 200, section title 24,
 *                                               button 20, body 4,096,
 *                                               header (text only) 60, footer 60
 *   messages/interactive-cta-url-messages       label 20, body 1,024,
 *                                               header text 60, footer 60
 *   messages/image-messages, document-messages  caption 1,024
 *   business-phone-numbers/media                image 5 MB (JPEG, PNG, static
 *                                               WebP; longest edge 4,096 px),
 *                                               document 100 MB
 *
 * Meta's pages say "characters" and do not say how an emoji is counted. This
 * file counts UTF-16 units (JavaScript's `.length`), which is never the
 * smaller of the two readings, so a label that fits here fits there.
 */

const MB = 1024 * 1024;

const LIMITS = Object.freeze({
  TEXT_BODY: 4096,

  BUTTONS_MAX: 3,
  BUTTONS_BODY: 1024,
  BUTTON_TITLE: 20,
  BUTTON_ID: 256,

  LIST_ROWS_MAX: 10,
  LIST_SECTIONS_MAX: 10,
  LIST_BODY: 4096,
  LIST_BUTTON: 20,
  ROW_TITLE: 24,
  ROW_DESCRIPTION: 72,
  ROW_ID: 200,
  SECTION_TITLE: 24,

  CTA_BODY: 1024,
  CTA_LABEL: 20,

  CONTACT_REQUEST_BODY: 1024,

  HEADER_TEXT: 60,
  FOOTER: 60,
  CAPTION: 1024,

  IMAGE_BYTES: 5 * MB,
  IMAGE_EDGE_PX: 4096,
  DOCUMENT_BYTES: 100 * MB,

  // Not Meta's number: its send reference states no maximum for this field.
  // The bot only ever sends its own short outbox id here.
  OPAQUE_DATA: 256,
});

/** Picture types Meta accepts in an image message. */
const IMAGE_MIME = Object.freeze(['image/jpeg', 'image/png', 'image/webp']);

/**
 * File types Meta "officially supports" in a document message. A JPEG sent
 * as a document is NOT among them ("may not be handled as expected"), which
 * is why the full-quality picture goes out as a link, never as a file.
 */
const DOCUMENT_MIME = Object.freeze([
  'text/plain',
  'application/pdf',
  'application/vnd.ms-excel',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  'application/msword',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'application/vnd.ms-powerpoint',
  'application/vnd.openxmlformats-officedocument.presentationml.presentation',
]);

const ELLIPSIS = '…';

/** True when `i` indexes the first half of a surrogate pair. */
function isHighSurrogate(s, i) {
  const c = s.charCodeAt(i);
  return c >= 0xD800 && c <= 0xDBFF;
}

/**
 * Cut `value` to at most `max` UTF-16 units. A cut string ends in "…" and
 * never ends in half an emoji. A string that already fits is returned
 * untouched (not even trimmed), so a caller can tell "was cut" by comparing.
 *
 * @param {*} value
 * @param {number} max
 * @returns {string}
 */
function cut(value, max) {
  const s = value == null ? '' : String(value);
  const limit = Math.floor(Number(max));
  if (!(limit > 0)) return '';
  if (s.length <= limit) return s;
  if (limit === 1) return ELLIPSIS;
  let end = limit - 1;
  if (isHighSurrogate(s, end - 1)) end -= 1;
  const head = s.slice(0, end).replace(/\s+$/u, '');
  return `${head}${ELLIPSIS}`;
}

/**
 * A one-line label: every run of white space (new lines and tabs included)
 * becomes one space, both ends trimmed. Titles, buttons, row lines, headers
 * and footers are single-line fields on WhatsApp.
 */
function oneLine(value) {
  return (value == null ? '' : String(value)).replace(/\s+/gu, ' ').trim();
}

/** `oneLine` then `cut`: the form every label takes. */
function label(value, max) {
  return cut(oneLine(value), max);
}

/** Does `value` fit `max` as it stands? */
function fits(value, max) {
  return (value == null ? '' : String(value)).length <= max;
}

module.exports = {
  LIMITS, IMAGE_MIME, DOCUMENT_MIME, ELLIPSIS,
  cut, oneLine, label, fits,
};
