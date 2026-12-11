'use strict';

require('../../helpers/noNetwork');

/**
 * DRV-1 §6 — the shade reader on Claude (ai/colorDetector): Claude's answer
 * parsed (bare, fenced, with a sentence around it), garbage / a throw falls
 * back to OpenAI, neither key → null, readerName, and the copy the reader is
 * given (shrinkForReader: upright, ≤ 1568 px, JPEG, no EXIF). Fake clients
 * only — no SDK call leaves this machine.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const sharp = require('sharp');

const config = require('../../../src/config');
const cd = require('../../../src/ai/colorDetector');

let photo;
test.before(async () => {
  photo = await sharp({ create: { width: 64, height: 48, channels: 3, background: { r: 20, g: 40, b: 90 } } }).jpeg().toBuffer();
});
test.afterEach(() => cd._resetClientsForTest());

function fakeClaude(answer) {
  const calls = [];
  return {
    calls,
    messages: {
      async create(params) {
        calls.push(params);
        if (answer instanceof Error) throw answer;
        return { content: [{ type: 'thinking', thinking: 'looking at tabs' }, ...[].concat(answer).map((t) => ({ type: 'text', text: t }))] };
      },
    },
  };
}

function fakeOpenAI(content) {
  const calls = [];
  return {
    calls,
    chat: { completions: { async create(params) {
      calls.push(params);
      if (content instanceof Error) throw content;
      return { choices: [{ message: { content } }] };
    } } },
  };
}

const GOOD = JSON.stringify({ shades: [{ number: 3, name: 'Navy' }, { number: 1, name: 'Black' }, { number: 3, name: 'Again' }], confidence: 0.9 });

test('Claude answer parsed; the call shape: model from config, adaptive thinking, image before text, room for 60 shades', async () => {
  const claude = fakeClaude(GOOD);
  const oa = fakeOpenAI(GOOD);
  cd._setClientsForTest({ anthropic: claude, openai: oa });
  const r = await cd.detectShadesFromPhoto(photo, 'image/jpeg');
  assert.deepEqual(r, { shades: [{ number: 3, name: 'Navy' }, { number: 1, name: 'Black' }], confidence: 0.9, source: 'claude' });
  assert.equal(oa.calls.length, 0, 'OpenAI is not asked when Claude answered');
  const p = claude.calls[0];
  assert.equal(p.model, config.ocr.anthropicModel);
  assert.deepEqual(p.thinking, { type: 'adaptive' });
  assert.ok(p.max_tokens >= 4000, 'room for thinking plus a 60-shade list');
  const content = p.messages[0].content;
  assert.equal(content[0].type, 'image');
  assert.equal(content[0].source.media_type, 'image/jpeg');
  assert.equal(content[1].type, 'text');
  const sent = Buffer.from(content[0].source.data, 'base64');
  const meta = await sharp(sent).metadata();
  assert.equal(meta.format, 'jpeg');
  assert.equal(meta.exif, undefined);
});

test('Claude answer in a code fence, or with a sentence around it', async () => {
  for (const text of ['```json\n' + GOOD + '\n```', `Here is the list:\n${GOOD}\nI hope this helps.`, ['Looking.', GOOD]]) {
    cd._setClientsForTest({ anthropic: fakeClaude(text), openai: null });
    const r = await cd.detectShadesFromPhoto(photo);
    assert.equal(r.source, 'claude');
    assert.equal(r.shades.length, 2);
  }
});

test('garbage from Claude falls back to OpenAI', async () => {
  for (const bad of ['I cannot read this picture.', '{"shades": "none"}', JSON.stringify({ shades: [{ number: -1, name: '' }] }), []]) {
    const oa = fakeOpenAI(GOOD);
    cd._setClientsForTest({ anthropic: fakeClaude(bad), openai: oa });
    const r = await cd.detectShadesFromPhoto(photo);
    assert.equal(r.source, 'openai', JSON.stringify(bad));
    assert.equal(oa.calls.length, 1);
  }
});

test('Claude throws → OpenAI; both fail → null, never a throw', async () => {
  const oa = fakeOpenAI(GOOD);
  cd._setClientsForTest({ anthropic: fakeClaude(new Error('overloaded')), openai: oa });
  assert.equal((await cd.detectShadesFromPhoto(photo)).source, 'openai');
  cd._setClientsForTest({ anthropic: fakeClaude(new Error('overloaded')), openai: fakeOpenAI(new Error('down')) });
  assert.equal(await cd.detectShadesFromPhoto(photo), null);
  cd._setClientsForTest({ anthropic: fakeClaude(new Error('overloaded')), openai: null });
  assert.equal(await cd.detectShadesFromPhoto(photo), null);
});

test('bytes that are not a picture: Claude is skipped, OpenAI is asked as before', async () => {
  const claude = fakeClaude(GOOD);
  const oa = fakeOpenAI(GOOD);
  cd._setClientsForTest({ anthropic: claude, openai: oa });
  const r = await cd.detectShadesFromPhoto(Buffer.from('not an image'));
  assert.equal(claude.calls.length, 0);
  assert.equal(r.source, 'openai');
});

test('only OpenAI: the call is the one made before DRV-1', async () => {
  const oa = fakeOpenAI(GOOD);
  cd._setClientsForTest({ anthropic: null, openai: oa });
  const r = await cd.detectShadesFromPhoto(photo, 'image/png');
  assert.equal(r.source, 'openai');
  assert.deepEqual(r.shades, [{ number: 3, name: 'Navy' }, { number: 1, name: 'Black' }]);
  assert.deepEqual(oa.calls[0], {
    model: config.openai.model || 'gpt-4o-mini',
    temperature: 0,
    max_tokens: 600,
    response_format: { type: 'json_object' },
    messages: [
      { role: 'system', content: oa.calls[0].messages[0].content },
      {
        role: 'user',
        content: [
          { type: 'text', text: oa.calls[0].messages[1].content[0].text },
          { type: 'image_url', image_url: { url: `data:image/png;base64,${photo.toString('base64')}`, detail: 'high' } },
        ],
      },
    ],
  });
  assert.match(oa.calls[0].messages[0].content, /textile bale shade cards/);
  assert.equal(oa.calls[0].messages[1].content[0].text, 'Detect the fabric shades visible on this bale card. Return shades in reading order with the printed tab numbers and short color names.');
});

test('neither key → null; an empty buffer → null', async () => {
  cd._setClientsForTest({ anthropic: null, openai: null });
  assert.equal(await cd.detectShadesFromPhoto(photo), null);
  cd._setClientsForTest({ anthropic: fakeClaude(GOOD), openai: null });
  assert.equal(await cd.detectShadesFromPhoto(Buffer.alloc(0)), null);
  assert.equal(await cd.detectShadesFromPhoto(null), null);
});

test('readerName for the three states', () => {
  cd._setClientsForTest({ anthropic: fakeClaude(GOOD), openai: fakeOpenAI(GOOD) });
  assert.equal(cd.readerName(), 'Claude');
  cd._setClientsForTest({ anthropic: null, openai: fakeOpenAI(GOOD) });
  assert.equal(cd.readerName(), 'OpenAI');
  cd._setClientsForTest({ anthropic: null, openai: null });
  assert.equal(cd.readerName(), null);
});

test('shrinkForReader: 4000×3000 with EXIF → JPEG ≤ 1568 on its long side, no EXIF', async () => {
  const big = await sharp({ create: { width: 4000, height: 3000, channels: 3, background: { r: 200, g: 10, b: 10 } } })
    .withMetadata({ exif: { IFD0: { Make: 'FakeCam', Model: 'Test 1' } } })
    .jpeg()
    .toBuffer();
  const before = await sharp(big).metadata();
  assert.ok(before.exif && before.exif.length, 'the test picture carries EXIF');
  const out = await cd.shrinkForReader(big);
  const meta = await sharp(out).metadata();
  assert.equal(meta.format, 'jpeg');
  assert.equal(Math.max(meta.width, meta.height), 1568);
  assert.equal(meta.width, 1568);
  assert.equal(meta.height, 1176);
  assert.equal(meta.exif, undefined, 'no EXIF kept');
  assert.equal(meta.icc, undefined);
});

test('shrinkForReader: honours the EXIF rotation and never enlarges', async () => {
  const rotated = await sharp({ create: { width: 300, height: 200, channels: 3, background: '#808080' } })
    .withMetadata({ orientation: 6 })
    .jpeg()
    .toBuffer();
  const meta = await sharp(await cd.shrinkForReader(rotated)).metadata();
  assert.equal(meta.width, 200, 'turned upright');
  assert.equal(meta.height, 300);
  assert.equal(meta.orientation, undefined);
  const small = await sharp(await cd.shrinkForReader(photo)).metadata();
  assert.equal(small.width, 64);
  assert.equal(small.height, 48);
  await assert.rejects(cd.shrinkForReader(Buffer.from('nope')));
});

test('review R5: prose with a brace before the JSON, or a second object after it, still reads', async () => {
  for (const text of [`I looked at {the tabs} first.\n${GOOD}`, `${GOOD}\n{"note": "done"}`, `Answer: {"x": 1} then ${GOOD}`]) {
    cd._setClientsForTest({ anthropic: fakeClaude(text), openai: null });
    const r = await cd.detectShadesFromPhoto(photo);
    assert.ok(r, text);
    assert.equal(r.source, 'claude', text);
    assert.equal(r.shades.length, 2, text);
  }
});

test('review R2 / R5: the Claude call is bounded (60 s, one retry); nothing readable logs the stop reason', async () => {
  const logger = require('../../../src/utils/logger');
  const seen = [];
  const realWarn = logger.warn;
  logger.warn = (...a) => { seen.push(a.join(' ')); };
  try {
    const calls = [];
    cd._setClientsForTest({ anthropic: { messages: { async create(p, o) { calls.push(o); return { stop_reason: 'max_tokens', content: [{ type: 'text', text: '{"shades": [{"number": 1' }] }; } } }, openai: null });
    assert.equal(await cd.detectShadesFromPhoto(photo), null);
    assert.deepEqual(calls[0], { timeout: 60000, maxRetries: 1 });
    assert.ok(seen.some((l) => /max_tokens/.test(l)), seen.join('\n'));
  } finally { logger.warn = realWarn; }
});

test('last check P7: a long run of unmatched braces is read quickly (bounded scan), and still null', async () => {
  for (const text of ['{'.repeat(30000), `${'{'.repeat(8000)}${GOOD}`, `x {${' {'.repeat(20000)}`]) {
    cd._setClientsForTest({ anthropic: fakeClaude(text), openai: null });
    const t0 = Date.now();
    const r = await cd.detectShadesFromPhoto(photo);
    assert.ok(Date.now() - t0 < 1500, `took ${Date.now() - t0} ms`);
    assert.equal(r, null);
  }
  // Fifty-one closed objects with no shades before the answer: past the 50-start bound.
  const many = `${'{"x":1} '.repeat(60)}${GOOD}`;
  cd._setClientsForTest({ anthropic: fakeClaude(many), openai: null });
  assert.equal(await cd.detectShadesFromPhoto(photo), null, 'the scan stops after 50 starts');
  const few = `${'{"x":1} '.repeat(10)}${GOOD}`;
  cd._setClientsForTest({ anthropic: fakeClaude(few), openai: null });
  assert.equal((await cd.detectShadesFromPhoto(photo)).source, 'claude');
});

test('narrow check: a stray unclosed brace in the prose before the answer does not defeat it', async () => {
  for (const text of [`Here { is what I read: ${GOOD}`, `note {a, b { then the list\n${GOOD}\nthanks`]) {
    cd._setClientsForTest({ anthropic: fakeClaude(text), openai: null });
    const r = await cd.detectShadesFromPhoto(photo);
    assert.ok(r && r.source === 'claude', `read: ${text.slice(0, 30)}`);
  }
});

test('last check P11: with { timeoutMs } the OpenAI call is bounded; without it the call is unchanged', async () => {
  const seen = [];
  const oa = { chat: { completions: { async create(...args) { seen.push(args); return { choices: [{ message: { content: GOOD } }] }; } } } };
  cd._setClientsForTest({ anthropic: fakeClaude(new Error('overloaded')), openai: oa });
  assert.equal((await cd.detectShadesFromPhoto(photo, 'image/jpeg', { timeoutMs: 60000 })).source, 'openai');
  assert.equal(seen[0].length, 2);
  assert.deepEqual(seen[0][1], { timeout: 60000, maxRetries: 1 });
  assert.equal(await cd.detectShadesFromPhoto(photo, 'image/jpeg').then((r) => r.source), 'openai');
  assert.equal(seen[1].length, 1, 'no request options at all: byte for byte as before');
});
