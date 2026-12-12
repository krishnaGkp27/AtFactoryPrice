'use strict';
/**
 * Telegram's LEGACY Markdown (parse_mode 'Markdown'), read the way Telegram
 * reads it, so a test can tell whether a card would really be delivered and
 * what the person would really see.
 *
 * The rules that matter (and that a count of stars does not model):
 *   - outside an entity, a backslash before _ * ` [ prints that character;
 *   - INSIDE an entity (*bold*, _italic_, `code`, [link](url)) nothing is
 *     escaped: characters are copied until the entity's own end character.
 *     So `*A\_B*` prints a visible backslash, and `*A\*B*` or `_a\_b_` END
 *     the entity early and leave a second one open: Telegram refuses the
 *     whole message ("can't parse entities").
 *
 * parse(text) returns the visible text and the entities, or throws the error
 * Telegram answers with.
 */

function parse(text) {
  const s = String(text == null ? '' : text);
  let out = '';
  const entities = [];
  let i = 0;
  while (i < s.length) {
    const c = s[i];
    if (c === '\\' && ['_', '*', '`', '['].includes(s[i + 1])) { out += s[i + 1]; i += 2; continue; }
    if (!['_', '*', '`', '['].includes(c)) { out += c; i += 1; continue; }
    const begin = i;
    let end = c === '[' ? ']' : c;
    let pre = false;
    i += 1;
    if (c === '`' && s[i] === '`' && s[i + 1] === '`') { pre = true; i += 2; }
    const from = out.length;
    while (i < s.length && (s[i] !== end || (pre && !(s[i + 1] === '`' && s[i + 2] === '`')))) { out += s[i]; i += 1; }
    if (i >= s.length) {
      const err = new Error(`ETELEGRAM: 400 Bad Request: can't parse entities: Can't find end of the entity starting at byte offset ${Buffer.byteLength(s.slice(0, begin))}`);
      err.code = 'ETELEGRAM';
      throw err;
    }
    const type = c === '*' ? 'bold' : c === '_' ? 'italic' : c === '`' ? (pre ? 'pre' : 'code') : 'text_link';
    i += pre ? 3 : 1;
    if (c === '[') {
      if (s[i] === '(') {
        const close = s.indexOf(')', i);
        if (close === -1) { out += s.slice(i); i = s.length; } else { entities.push({ type, text: out.slice(from), url: s.slice(i + 1, close) }); i = close + 1; }
        continue;
      }
      // "[text]" with no "(url)": Telegram prints the text and DROPS the
      // brackets (which is why a "[" that must be seen is always escaped).
      continue;
    }
    if (out.length > from) entities.push({ type, text: out.slice(from) });
    end = null;
  }
  return { text: out, entities };
}

/** True when Telegram would deliver the text; `why` says what it would answer otherwise. */
function check(text) {
  try { return { ok: true, ...parse(text) }; } catch (e) { return { ok: false, why: e.message }; }
}

/**
 * Wrap a fake bot so sendMessage / editMessageText / editMessageCaption /
 * sendPhoto refuse what Telegram refuses: unparsable legacy Markdown, a
 * message over 4096 characters (a caption over 1024), a button with no text
 * or with more than 64 bytes of callback data.
 * @returns the same bot
 */
function strict(bot) {
  const guard = (text, opts, limit) => {
    const kb = JSON.parse(JSON.stringify((opts && opts.reply_markup) || {})).inline_keyboard || [];
    for (const b of kb.flat()) {
      if (typeof b.text !== 'string' || !b.text) throw new Error('ETELEGRAM: 400 Bad Request: field "text" must be of type String');
      if (b.callback_data !== undefined && Buffer.byteLength(String(b.callback_data)) > 64) throw new Error(`ETELEGRAM: 400 Bad Request: BUTTON_DATA_INVALID ${b.callback_data}`);
    }
    let visible = String(text == null ? '' : text);
    if (opts && opts.parse_mode === 'Markdown') visible = parse(visible).text;
    if ([...visible].length > limit) throw new Error('ETELEGRAM: 400 Bad Request: message is too long');
  };
  const wrap = (name, pick, limit) => {
    if (typeof bot[name] !== 'function') return;
    const orig = bot[name].bind(bot);
    bot[name] = async (...a) => { const [text, opts] = pick(a); guard(text, opts, limit); return orig(...a); };
  };
  wrap('sendMessage', (a) => [a[1], a[2]], 4096);
  wrap('editMessageText', (a) => [a[0], a[1]], 4096);
  wrap('editMessageCaption', (a) => [a[0], a[1]], 1024);
  wrap('sendPhoto', (a) => [(a[2] && a[2].caption) || '', a[2]], 1024);
  return bot;
}

module.exports = { parse, check, strict };
