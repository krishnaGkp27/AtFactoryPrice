'use strict';

/**
 * DRV-1 (11-Dec-2026) — the shade entry rules of a catalogue photo
 * (specs/DRV-1_PHOTOS_FROM_DRIVE.md §4.3). Pure: no I/O, no Telegram.
 *
 * A shade is `{ number, name }`:
 *   - number: a whole number 1–999 (the number printed on the tab);
 *   - name:   1–30 characters after trimming (inner runs of spaces are one);
 *   - a picture carries at most 60 shades, no number twice, sorted by number.
 *
 * Two typed forms:
 *   - the WHOLE list (📝 Type the whole list) — `1:Black, 2:Navy` (also
 *     `1=Black`), or plain names in order (`Black, Navy` → 1, 2). Numbered and
 *     plain entries are never mixed in one message;
 *   - a FIX (✏️ Fix some shades) — only what changes: `3:Navy` sets or adds
 *     shade 3, `-5` removes shade 5. Every entry carries its number. One bad
 *     entry changes nothing.
 *
 * Entries are separated by commas or new lines. Every refusal is one plain
 * sentence that names the entry, so the admin can correct it.
 */

const LIMITS = Object.freeze({ maxNumber: 999, maxName: 30, maxShades: 60 });

const NUMBERED = /^(\d+)\s*[:=]\s*(.*)$/;
const REMOVAL = /^-\s*(\d+)$/;

/** Entries of a typed message: split on commas and new lines, blanks dropped. */
function entriesOf(text) {
  return String(text == null ? '' : text)
    .split(/[,\n\r]+/)
    .map((e) => e.trim())
    .filter(Boolean);
}

/** A name as it is kept: trimmed, inner spaces folded, no comma or line break. */
function tidyName(name) {
  return String(name == null ? '' : name)
    .replace(/[,\n\r\t]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Is n a shade number we accept? */
function validNumber(n) {
  return Number.isInteger(n) && n >= 1 && n <= LIMITS.maxNumber;
}

/** Why a number / name pair is refused, or '' when it is fine. */
function entryProblem(entry, number, name) {
  if (!validNumber(number)) {
    return `“${entry}”: the shade number must be a whole number from 1 to ${LIMITS.maxNumber}.`;
  }
  if (!name) return `“${entry}”: shade ${number} has no name.`;
  if (name.length > LIMITS.maxName) {
    return `“${entry}”: the name is longer than ${LIMITS.maxName} characters.`;
  }
  return '';
}

function byNumber(a, b) { return a.number - b.number; }

/**
 * Parse a WHOLE list (📝 Type the whole list). Replaces the list.
 * @param {string} text
 * @returns {{ok: true, shades: Array<{number:number,name:string}>} | {ok: false, reason: string}}
 */
function parseWhole(text) {
  const entries = entriesOf(text);
  if (!entries.length) {
    return { ok: false, reason: 'Nothing was typed. Send the shades as 1:Black, 2:Navy — or just Black, Navy.' };
  }
  for (const e of entries) {
    if (REMOVAL.test(e)) {
      return { ok: false, reason: `“${e}”: removing a shade belongs in ✏️ Fix some shades. Here, type the whole list.` };
    }
  }
  const numbered = entries.filter((e) => NUMBERED.test(e));
  if (numbered.length && numbered.length !== entries.length) {
    const plain = entries.find((e) => !NUMBERED.test(e));
    return {
      ok: false,
      reason: `“${plain}” has no number while other shades have one. Give every shade its number (3:Navy), or none of them.`,
    };
  }
  if (entries.length > LIMITS.maxShades) {
    return { ok: false, reason: `${entries.length} shades were typed; a picture holds at most ${LIMITS.maxShades}.` };
  }

  const shades = [];
  const seen = new Set();
  if (numbered.length) {
    for (const e of entries) {
      const m = e.match(NUMBERED);
      const number = Number(m[1]);
      const name = tidyName(m[2]);
      const problem = entryProblem(e, number, name);
      if (problem) return { ok: false, reason: problem };
      if (seen.has(number)) return { ok: false, reason: `“${e}”: shade ${number} is typed twice.` };
      seen.add(number);
      shades.push({ number, name });
    }
  } else {
    entries.forEach((e) => { shades.push({ number: shades.length + 1, name: tidyName(e) }); });
    for (const s of shades) {
      if (/^\d+$/.test(s.name)) {
        return { ok: false, reason: `“${s.name}” is a number with no name. Write it as ${s.name}:<colour name>.` };
      }
      const problem = entryProblem(s.name, s.number, s.name);
      if (problem) return { ok: false, reason: problem };
    }
  }
  shades.sort(byNumber);
  return { ok: true, shades };
}

/**
 * Apply a FIX (✏️ Fix some shades) to the current list. All-or-nothing.
 * @param {Array<{number:number,name:string}>} currentShades
 * @param {string} text  `3:Navy, 7:Dark Green, -5`
 * @returns {{ok: true, shades: Array<{number:number,name:string}>, set: number[], removed: number[]}
 *   | {ok: false, reason: string}}
 */
function applyFix(currentShades, text) {
  const entries = entriesOf(text);
  if (!entries.length) {
    return { ok: false, reason: 'Nothing was typed. Send only what changes: 3:Navy to set shade 3, -5 to remove shade 5.' };
  }
  const current = clean(currentShades);
  const byNum = new Map(current.map((s) => [s.number, s.name]));
  const seen = new Set();
  const set = [];
  const removed = [];
  const changes = [];
  for (const e of entries) {
    let m = e.match(REMOVAL);
    if (m) {
      const number = Number(m[1]);
      if (!validNumber(number)) {
        return { ok: false, reason: `“${e}”: the shade number must be a whole number from 1 to ${LIMITS.maxNumber}.` };
      }
      if (seen.has(number)) return { ok: false, reason: `“${e}”: shade ${number} is named twice in this message.` };
      if (!byNum.has(number)) return { ok: false, reason: `“${e}”: there is no shade ${number} on the list to remove.` };
      seen.add(number);
      removed.push(number);
      changes.push({ number, remove: true });
      continue;
    }
    m = e.match(NUMBERED);
    if (!m) {
      return { ok: false, reason: `“${e}” has no shade number. Write it as 3:Navy (or -3 to remove shade 3).` };
    }
    const number = Number(m[1]);
    const name = tidyName(m[2]);
    const problem = entryProblem(e, number, name);
    if (problem) return { ok: false, reason: problem };
    if (seen.has(number)) return { ok: false, reason: `“${e}”: shade ${number} is named twice in this message.` };
    seen.add(number);
    set.push(number);
    changes.push({ number, name });
  }
  for (const c of changes) {
    if (c.remove) byNum.delete(c.number);
    else byNum.set(c.number, c.name);
  }
  if (byNum.size > LIMITS.maxShades) {
    return { ok: false, reason: `That would make ${byNum.size} shades; a picture holds at most ${LIMITS.maxShades}. Nothing was changed.` };
  }
  const shades = [...byNum.entries()].map(([number, name]) => ({ number, name })).sort(byNumber);
  return { ok: true, shades, set, removed };
}

/**
 * Bring a list from the reader, or from an older DesignAssets row, under the
 * same rules: invalid entries dropped, the first of a repeated number kept,
 * sorted by number, at most 60 kept. Accepts `{number, name}` and `{n, t}`.
 * @param {Array<object>} list
 * @returns {Array<{number:number,name:string}>}
 */
function clean(list) {
  if (!Array.isArray(list)) return [];
  const seen = new Set();
  const out = [];
  for (const s of list) {
    if (!s || typeof s !== 'object') continue;
    const raw = s.number !== undefined ? s.number : s.n;
    const number = typeof raw === 'string' && /^\s*\d+\s*$/.test(raw) ? Number(raw) : raw;
    const name = tidyName(s.name !== undefined ? s.name : s.t);
    if (!validNumber(number) || !name || name.length > LIMITS.maxName) continue;
    if (seen.has(number)) continue;
    seen.add(number);
    out.push({ number, name });
  }
  out.sort(byNumber);
  return out.slice(0, LIMITS.maxShades);
}

/**
 * Does any entry of a typed message have the shape of a fix entry (`3:Navy`,
 * `3=Navy`, `-3`)? Read by 📥 Photos from Drive to tell a fix from one of the
 * bot's own typed lines (last check P4).
 * @param {string} text
 * @returns {boolean}
 */
function hasFixEntry(text) {
  return entriesOf(text).some((e) => NUMBERED.test(e) || REMOVAL.test(e));
}

/**
 * The list as one line for a card: `1. Black • 2. Navy`.
 * @param {Array<{number:number,name:string}>} shades
 * @param {string} [sep=' • ']
 */
function format(shades, sep = ' • ') {
  return (Array.isArray(shades) ? shades : []).map((s) => `${s.number}. ${s.name}`).join(sep);
}

/**
 * The list as the admin would type it back: `1:Black, 2:Navy` (tap-to-copy
 * on the 📝 Type the whole list prompt; parseWhole reads it unchanged).
 */
function copyLine(shades) {
  return (Array.isArray(shades) ? shades : []).map((s) => `${s.number}:${s.name}`).join(', ');
}

module.exports = { LIMITS, parseWhole, applyFix, clean, format, copyLine, hasFixEntry };
