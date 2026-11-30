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
 * (developers.facebook.com/documentation/business-messaging/whatsapp/…),
 * except the two marked as the bot's own:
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
 *   changelog                                   biz_opaque_callback_data 512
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

  // The bot's own number: Meta's page for the share-contact message states no
  // limit for its body. 1,024 is the body limit of the other button messages.
  CONTACT_REQUEST_BODY: 1024,

  HEADER_TEXT: 60,
  FOOTER: 60,
  CAPTION: 1024,

  IMAGE_BYTES: 5 * MB,
  // Enforced where the picture is prepared (the picture bridge re-encodes to
  // it); the wire layer cannot see a picture's size in pixels.
  IMAGE_EDGE_PX: 4096,
  DOCUMENT_BYTES: 100 * MB,

  // Meta's changelog: "character maximum from 256 to 512".
  OPAQUE_DATA: 512,

  // The bot's own number: Meta limits a template's finished body (1,024),
  // which a builder cannot see. 120 keeps three values and the template's
  // own words inside it.
  TEMPLATE_VALUE: 120,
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

// One "letter" as a person sees it: an emoji with its skin tone, a flag, a
// family joined by invisible joiners, a letter with its accents.
const SEGMENTER = (typeof Intl !== 'undefined' && typeof Intl.Segmenter === 'function')
  ? new Intl.Segmenter(undefined, { granularity: 'grapheme' })
  : null;

const isHigh = (c) => c >= 0xD800 && c <= 0xDBFF;
const isLow = (c) => c >= 0xDC00 && c <= 0xDFFF;

/** The longest run of whole letters from the START of `s`, at most `room` units. */
function headWithin(s, room) {
  if (!(room > 0)) return '';
  if (s.length <= room) return s;
  if (!SEGMENTER) {
    return s.slice(0, isHigh(s.charCodeAt(room - 1)) ? room - 1 : room);
  }
  let end = 0;
  // A letter that the slice cuts short ends past `room`, so it is never taken.
  for (const { segment, index } of SEGMENTER.segment(s.slice(0, room + 64))) {
    const next = index + segment.length;
    if (next > room) break;
    end = next;
  }
  return s.slice(0, end);
}

// How much text before the wanted stretch is looked at to find where its
// letters begin. A letter is never this long.
const RUN_UP = 256;

/** The longest run of whole letters at the END of `s`, at most `room` units. */
function tailWithin(s, room) {
  if (!(room > 0)) return '';
  if (s.length <= room) return s;
  // Only the last stretch matters. It is cut out with some run-up, so the
  // work does not grow with the length of the whole text; the run-up's own
  // first letter (which this cut may have halved) lies before the stretch
  // and is never used.
  const win = s.length > room + RUN_UP ? s.slice(s.length - room - RUN_UP) : s;
  const from = win.length - room;
  if (!SEGMENTER) {
    return win.slice(isLow(win.charCodeAt(from)) ? from + 1 : from);
  }
  for (const { index } of SEGMENTER.segment(win)) {
    if (index >= from) return win.slice(index);
  }
  return '';
}

/**
 * Text a caller may hand over: a string, or a number that can be written
 * out. Anything else (nothing, a yes/no, an object, a list) is no text at
 * all, so the word "true" or "[object Object]" never reaches a customer.
 */
function asText(value) {
  if (typeof value === 'string') return value;
  if (typeof value === 'number') return Number.isFinite(value) ? String(value) : '';
  if (typeof value === 'bigint') return String(value);
  return '';
}

function limitOf(max) {
  const n = Math.floor(Number(max));
  return n > 0 ? n : 0;
}

/**
 * Cut `value` to at most `max` UTF-16 units. A cut string ends in "…" and
 * never ends in part of a letter: an emoji, a flag or a joined emoji is kept
 * whole or left out. A string that already fits is returned untouched (not
 * even trimmed), so a caller can tell "was cut" by comparing.
 *
 * @param {*} value
 * @param {number} max
 * @returns {string}
 */
function cut(value, max) {
  const s = asText(value);
  const limit = limitOf(max);
  if (!limit) return '';
  if (s.length <= limit) return s;
  return `${headWithin(s, limit - 1).replace(/\s+$/u, '')}${ELLIPSIS}`;
}

/**
 * Cut from the MIDDLE: the start and the end are kept, "…" between them.
 * Two long design codes usually differ at the end (`…202/201`, `…202/203`),
 * so this is how two labels that read the same after `cut` are told apart.
 */
function cutMiddle(value, max) {
  const s = asText(value);
  const limit = limitOf(max);
  if (!limit) return '';
  if (s.length <= limit) return s;
  if (limit < 5) return cut(s, limit);
  const room = limit - 1;
  const tailRoom = Math.floor(room / 2);
  const head = headWithin(s, room - tailRoom).replace(/\s+$/u, '');
  const tail = tailWithin(s, tailRoom).replace(/^\s+/u, '');
  return `${head}${ELLIPSIS}${tail}`;
}

// Characters that show nothing in a one-line label and only spend its room:
// the soft hyphen, the zero-width space, the word joiner, the byte-order mark.
const NEVER_SHOWN = /[\u00AD\u200B\u2060\uFEFF]/g;

/**
 * Cut so that position `at` is in view, "…" at each end that was cut:
 * `…nd 202/201 - Navy Blue`. For labels that differ only in their middle,
 * where neither the end cut nor the middle cut shows the difference.
 */
function cutAround(value, at, max) {
  const s = asText(value);
  const limit = limitOf(max);
  if (!limit) return '';
  if (s.length <= limit) return s;
  if (limit < 5) return cut(s, limit);
  const here = Math.max(0, Math.min(Math.floor(Number(at)) || 0, s.length));
  // A third of the room before the place, the rest after it; never so late
  // that room is left unused at the end.
  const want = Math.max(0, Math.min(here - Math.floor(limit / 3), s.length - (limit - 1)));
  const before = headWithin(s, want);
  const lead = before.length ? ELLIPSIS : '';
  const rest = s.slice(before.length).replace(/^\s+/u, '');
  if (rest.length <= limit - lead.length) return `${lead}${rest}`;
  return `${lead}${headWithin(rest, limit - lead.length - 1).replace(/\s+$/u, '')}${ELLIPSIS}`;
}

/** How many units a set of texts have in common at their start. */
function commonStart(texts) {
  let n = 0;
  const first = texts[0] || '';
  while (n < first.length && texts.every((t) => t[n] === first[n])) n += 1;
  return n;
}

/**
 * A one-line label: every run of white space (new lines and tabs included)
 * becomes one space, both ends trimmed. Titles, buttons, row lines, headers
 * and footers are single-line fields on WhatsApp. A letter written as a
 * letter plus its accent becomes the one accented letter (shorter, and the
 * same label however it was typed), and characters that never show are
 * taken out.
 */
function oneLine(value) {
  return asText(value).normalize('NFC').replace(NEVER_SHOWN, '').replace(/\s+/gu, ' ').trim();
}

/**
 * What a label LOOKS like, for telling two labels apart: `oneLine` without
 * any character a screen does not draw (joiners, direction marks, variation
 * marks, fillers). Two labels with the same key read the same to a person,
 * whatever their bytes. Letter case is kept: `Navy` and `NAVY` differ.
 * Never sent to anybody: the label itself keeps its joiners (a family emoji
 * is one picture because of them).
 */
function lookKey(value) {
  return oneLine(value).replace(/\p{Default_Ignorable_Code_Point}/gu, '').replace(/\s+/gu, ' ').trim();
}

/** `oneLine` then `cut`: the form every label takes. */
function label(value, max) {
  return cut(oneLine(value), max);
}

/**
 * Labels for a set of choices that must be told apart (the rows of a list,
 * the buttons under a message). Each is cut at the end; where two texts read
 * the same after that cut (`lookKey`), both are cut from the middle instead;
 * where they still read the same, around the place where they first differ.
 * The caller refuses the message when two labels still read the same.
 *
 * @param {Array<*>} values
 * @param {number} max
 * @returns {string[]} one label per value, in order
 */
function distinct(values, max) {
  const base = (Array.isArray(values) ? values : []).map(oneLine);
  const out = base.map((v) => cut(v, max));
  const groups = new Map();
  out.forEach((text, i) => {
    const key = lookKey(text);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(i);
  });
  const allDiffer = (labels) => new Set(labels.map(lookKey)).size === labels.length;
  for (const indexes of groups.values()) {
    if (indexes.length < 2) continue;
    for (const i of indexes) out[i] = cutMiddle(base[i], max);
    if (allDiffer(indexes.map((i) => out[i]))) continue;
    // Still the same: they differ only in their middle. If they differ at
    // all, show the place where they first do.
    const texts = indexes.map((i) => base[i]);
    if (!allDiffer(texts)) continue;
    const around = texts.map((t) => cutAround(t, commonStart(texts), max));
    if (allDiffer(around)) indexes.forEach((i, k) => { out[i] = around[k]; });
  }
  return out;
}

/** Does `value` fit `max` as it stands? */
function fits(value, max) {
  return asText(value).length <= max;
}

module.exports = {
  LIMITS, IMAGE_MIME, DOCUMENT_MIME, ELLIPSIS,
  cut, cutMiddle, cutAround, oneLine, lookKey, label, distinct, fits,
};
