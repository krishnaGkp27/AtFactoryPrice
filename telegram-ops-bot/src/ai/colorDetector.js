/**
 * Vision shade detector for catalogue photos — the bot's ONE shade reader.
 *
 * Takes the raw uploaded photo of a fabric bale card (a panel of color
 * tabs with printed numbers) and returns a structured list of shades
 * matching the physical tab numbers visible on the photo.
 *
 * Used by the catalog upload flow (📷 Upload Product Photo) and by
 * 📥 Photos from Drive (DRV-1) to *propose* a shade list. A person always
 * checks the proposal before it is sent for approval, so the model's output
 * is never trusted blindly.
 *
 * DRV-1 (11-Dec-2026, owner: "Connect the reader to the claude"): the reader
 * is Claude when ANTHROPIC_API_KEY is set (model config.ocr.anthropicModel,
 * adaptive thinking, the picture as a base64 image block before the text,
 * on a copy at most 1,568 px on its long side with no metadata — the phone's
 * GPS position never leaves the bot); else, or when Claude fails or answers
 * something unreadable, OpenAI exactly as before; else nothing.
 *
 * Failure modes (low confidence / parse error / API error / no key) all
 * resolve to `null`, which the caller treats as "skip suggestion". The
 * function never throws.
 */

const OpenAI = require('openai');
const Anthropic = require('@anthropic-ai/sdk');
const sharp = require('sharp');
const config = require('../config');
const logger = require('../utils/logger');

const openai = config.openai.apiKey ? new OpenAI({ apiKey: config.openai.apiKey }) : null;

/** Claude's longest side for an image block; larger is scaled down by Claude anyway. */
const READER_MAX_SIDE = 1568;
/** Room for adaptive thinking plus a 60-shade JSON list. */
const CLAUDE_MAX_TOKENS = 8000;
/** The Claude call is bounded (review R2): 60 s a try, one retry. */
const CLAUDE_REQUEST_OPTIONS = Object.freeze({ timeout: 60 * 1000, maxRetries: 1 });

let _anthropic = null;
/** TEST SEAM — injected clients; `undefined` = build from the keys. */
let _test = { anthropic: undefined, openai: undefined };

function anthropicKey() {
  return (config.anthropic && config.anthropic.apiKey) || process.env.ANTHROPIC_API_KEY || '';
}

/** The Claude client, or null when ANTHROPIC_API_KEY is not set. */
function getAnthropic() {
  if (_test.anthropic !== undefined) return _test.anthropic;
  const key = anthropicKey();
  if (!key) return null;
  if (!_anthropic) _anthropic = new Anthropic({ apiKey: key });
  return _anthropic;
}

/** The OpenAI client, or null when OPENAI_API_KEY is not set. */
function getOpenAI() {
  if (_test.openai !== undefined) return _test.openai;
  return openai;
}

/**
 * Which reader proposes the shades: 'Claude', 'OpenAI', or null (none set).
 * @returns {'Claude'|'OpenAI'|null}
 */
function readerName() {
  if (getAnthropic()) return 'Claude';
  if (getOpenAI()) return 'OpenAI';
  return null;
}

/**
 * The copy of a picture a reader is given (DRV-1 D8): turned upright from
 * its EXIF orientation, scaled to fit inside maxSide × maxSide (never
 * enlarged), re-encoded as JPEG with NO metadata (no GPS, no camera data).
 * @param {Buffer} buffer
 * @param {number} [maxSide=1568]
 * @returns {Promise<Buffer>} throws when the bytes are not a picture
 */
async function shrinkForReader(buffer, maxSide = READER_MAX_SIDE) {
  return sharp(buffer)
    .rotate()
    .resize({ width: maxSide, height: maxSide, fit: 'inside', withoutEnlargement: true })
    .jpeg({ quality: 85 })
    .toBuffer();
}

const SYSTEM = `You are a vision assistant that analyses photos of textile bale shade cards.

The photo shows a row or grid of fabric color tabs. Each tab has a small printed number (usually top-right of the tab) — these are the *physical* shade numbers stamped on the bale card. Numbers are not always sequential (you might see 1, 3, 4, 7, 9, 11 etc.) and you must read the actual printed number, not assign one yourself.

For each visible tab, return:
- "number": the integer printed on that tab (or your best guess if partially obscured).
- "name": a short, plain English color name that a layperson would use, e.g. "White", "Off White", "Dark Green", "Beige", "Burgundy", "Black".

CRITICAL RULES:
- Read tab numbers from the photo. Do NOT renumber them sequentially.
- Order shades in *reading order*: top-left first, then left-to-right, then next row.
- Use simple, common color names — avoid brand names or fanciful names like "Sahara Sand".
- If a tab number is not legible, omit that tab rather than guessing wildly.
- "confidence" is your overall confidence (0-1) that you read the numbers and named the colors correctly. If the image is blurry, partially occluded, or you had to guess multiple numbers, drop it below 0.5.

Reply with ONLY a JSON object (no markdown, no code fence) of this exact shape:
{
  "shades": [{"number": <int>, "name": "<short color name>"}, ...],
  "confidence": <0..1>
}`;

const USER_PROMPT = 'Detect the fabric shades visible on this bale card. Return shades in reading order with the printed tab numbers and short color names.';

/** Is this the answer's shape (an object with a `shades` array)? */
const hasShades = (o) => Boolean(o && typeof o === 'object' && Array.isArray(o.shades));

/** The most `{` a text is scanned from (last check P7: the scan stays bounded). */
const MAX_STARTS = 50;

/**
 * Every balanced `{…}` of a text, in order (braces inside JSON strings are
 * skipped). Bounded (last check P7): at most MAX_STARTS candidate starts, and
 * the scan ends as soon as one start runs to the end of the text unclosed.
 */
function* balancedObjects(s) {
  let starts = 0;
  for (let start = s.indexOf('{'); start >= 0 && starts < MAX_STARTS; start = s.indexOf('{', start + 1)) {
    starts += 1;
    let depth = 0;
    let inStr = false;
    for (let i = start; i < s.length; i += 1) {
      const ch = s[i];
      if (inStr) {
        if (ch === '\\') i += 1;
        else if (ch === '"') inStr = false;
        continue;
      }
      if (ch === '"') inStr = true;
      else if (ch === '{') depth += 1;
      else if (ch === '}') {
        depth -= 1;
        if (depth === 0) { yield s.slice(start, i + 1); break; }
      }
    }
    // A start that never closes (a stray brace in the prose) is passed over: the
    // answer may still follow it. MAX_STARTS alone bounds the work (narrow check).
  }
}

/**
 * Pull the JSON object out of a model answer: bare, fenced, or with a
 * sentence around it. Review R5: the FIRST balanced object that parses and
 * has a `shades` array is taken, so a brace in the prose before it, or a
 * second object after it, does not defeat it. null when there is none.
 */
function parseAnswer(text) {
  let s = String(text || '').trim();
  if (!s) return null;
  const fence = s.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fence) {
    try { const o = JSON.parse(fence[1].trim()); if (hasShades(o)) return o; } catch (_) { /* fall through */ }
  }
  try { const o = JSON.parse(s); if (o && typeof o === 'object') return o; } catch (_) { /* fall through */ }
  let first = null;
  for (const chunk of balancedObjects(s)) {
    let o;
    try { o = JSON.parse(chunk); } catch (_) { continue; }
    if (hasShades(o)) return o;
    if (first === null && o && typeof o === 'object') first = o;
  }
  return first;
}

/**
 * The parsed answer, sanitised: garbage rows dropped, the first of a
 * repeated number kept (reading order). null when nothing usable is left.
 */
function sanitize(parsed, source) {
  if (!parsed || typeof parsed !== 'object') return null;
  const shades = Array.isArray(parsed.shades) ? parsed.shades : null;
  const confidence = typeof parsed.confidence === 'number' ? parsed.confidence : 0;

  if (!shades || !shades.length) {
    logger.info(`colorDetector: no shades returned (${source})`);
    return null;
  }

  // Sanitize each shade entry; drop garbage rows.
  const clean = [];
  for (const s of shades) {
    if (!s || typeof s !== 'object') continue;
    const n = Number(s.number);
    const name = String(s.name || '').trim();
    if (!Number.isFinite(n) || n <= 0 || !name) continue;
    if (name.length > 30) continue;          // suspiciously long name → drop
    clean.push({ number: Math.round(n), name });
  }
  if (!clean.length) {
    logger.info(`colorDetector: all shades filtered out as invalid (${source})`);
    return null;
  }

  // De-duplicate by number — keep first occurrence (preserves reading order).
  const seen = new Set();
  const unique = [];
  for (const s of clean) {
    if (seen.has(s.number)) continue;
    seen.add(s.number);
    unique.push(s);
  }

  logger.info(`colorDetector: detected ${unique.length} shade(s), confidence=${confidence.toFixed(2)} (${source})`);
  return { shades: unique, confidence, source };
}

/** Claude's proposal, or null (not set, failed, unreadable). Never throws. */
async function detectWithClaude(client, photoBuffer) {
  let small;
  try {
    small = await shrinkForReader(photoBuffer);
  } catch (e) {
    logger.warn(`colorDetector: the picture could not be prepared for Claude — ${e.message}`);
    return null;
  }
  let resp;
  try {
    resp = await client.messages.create({
      model: config.ocr.anthropicModel,
      max_tokens: CLAUDE_MAX_TOKENS,
      thinking: { type: 'adaptive' },
      system: SYSTEM,
      messages: [{
        role: 'user',
        content: [
          { type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: small.toString('base64') } },
          { type: 'text', text: USER_PROMPT },
        ],
      }],
    }, { ...CLAUDE_REQUEST_OPTIONS });
  } catch (e) {
    logger.warn(`colorDetector: Claude call failed — ${e.message}`);
    return null;
  }
  const text = (Array.isArray(resp && resp.content) ? resp.content : [])
    .filter((blk) => blk && blk.type === 'text')
    .map((blk) => blk.text)
    .join('\n');
  const parsed = parseAnswer(text);
  if (!parsed) {
    logger.warn(`colorDetector: Claude answer could not be read as JSON (stop reason: ${(resp && resp.stop_reason) || 'not given'})`);
    return null;
  }
  return sanitize(parsed, 'claude');
}

/**
 * OpenAI's proposal — the call exactly as it was before DRV-1. With
 * `timeoutMs` (last check P11) the call is bounded: that timeout, one retry;
 * without it the request is the only argument, as before.
 */
async function detectWithOpenAI(client, photoBuffer, mimeType, timeoutMs) {
  const base64 = photoBuffer.toString('base64');
  const dataUrl = `data:${mimeType};base64,${base64}`;

  let resp;
  try {
    const request = {
      model: config.openai.model || 'gpt-4o-mini',
      temperature: 0,
      max_tokens: 600,
      response_format: { type: 'json_object' },
      messages: [
        { role: 'system', content: SYSTEM },
        {
          role: 'user',
          content: [
            { type: 'text', text: USER_PROMPT },
            { type: 'image_url', image_url: { url: dataUrl, detail: 'high' } },
          ],
        },
      ],
    };
    resp = timeoutMs
      ? await client.chat.completions.create(request, { timeout: timeoutMs, maxRetries: 1 })
      : await client.chat.completions.create(request);
  } catch (e) {
    logger.warn(`colorDetector: API call failed — ${e.message}`);
    return null;
  }

  const raw = resp?.choices?.[0]?.message?.content;
  if (!raw) {
    logger.warn('colorDetector: empty response from model');
    return null;
  }

  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch (e) {
    logger.warn(`colorDetector: JSON parse failed — ${e.message}`);
    return null;
  }
  return sanitize(parsed, 'openai');
}

/**
 * Run shade detection over a photo buffer: Claude first when its key is set,
 * then OpenAI when its key is set, else null.
 *
 * @param {Buffer} photoBuffer  raw image bytes (jpeg/png/webp)
 * @param {string} [mimeType='image/jpeg']
 * @param {{timeoutMs?: number}} [opts]  bounds the OpenAI call (that timeout,
 *   one retry); left out, the OpenAI call is the one made before DRV-1
 * @returns {Promise<{shades: Array<{number:number,name:string}>, confidence:number, source:'claude'|'openai'} | null>}
 *   `null` when detection isn't possible (no API key, API error, parse error, no shades). Never throws.
 */
async function detectShadesFromPhoto(photoBuffer, mimeType = 'image/jpeg', opts = {}) {
  try {
    const claude = getAnthropic();
    const oa = getOpenAI();
    if (!claude && !oa) {
      logger.info('colorDetector: skipped (no ANTHROPIC_API_KEY or OPENAI_API_KEY)');
      return null;
    }
    if (!Buffer.isBuffer(photoBuffer) || !photoBuffer.length) {
      logger.warn('colorDetector: empty or invalid photo buffer');
      return null;
    }
    if (claude) {
      const out = await detectWithClaude(claude, photoBuffer);
      if (out) return out;
      if (oa) logger.info('colorDetector: falling back to OpenAI');
    }
    const timeoutMs = opts && Number(opts.timeoutMs) > 0 ? Number(opts.timeoutMs) : 0;
    if (oa) return await detectWithOpenAI(oa, photoBuffer, mimeType, timeoutMs);
    return null;
  } catch (e) {
    logger.warn(`colorDetector: unexpected failure — ${e.message}`);
    return null;
  }
}

/**
 * TEST SEAM — use fake clients (`{ anthropic, openai }`, each null for "not
 * set" or an object with the SDK's call shape). A key left out keeps its
 * real behaviour. {@link _resetClientsForTest} restores both.
 */
function _setClientsForTest(clients = {}) {
  _test = {
    anthropic: Object.prototype.hasOwnProperty.call(clients, 'anthropic') ? clients.anthropic : undefined,
    openai: Object.prototype.hasOwnProperty.call(clients, 'openai') ? clients.openai : undefined,
  };
}

function _resetClientsForTest() {
  _test = { anthropic: undefined, openai: undefined };
}

module.exports = {
  detectShadesFromPhoto,
  readerName,
  shrinkForReader,
  READER_MAX_SIDE,
  _setClientsForTest,
  _resetClientsForTest,
};
