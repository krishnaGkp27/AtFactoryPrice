'use strict';

/**
 * WA-1 — the calls to Meta's WhatsApp Cloud API, driven against the offline
 * stand-in (`test/helpers/fakeMeta.js`). No network, no real key.
 *
 * Pinned here:
 *   - every message kind the builders make is ACCEPTED by the stand-in;
 *   - a message over one of Meta's limits is REFUSED by the stand-in, which
 *     keeps its own copy of the limits;
 *   - each failure is named (`kind`) and says whether trying again can help;
 *   - the access token and the PIN never appear in an error.
 */

const test = require('node:test');
const assert = require('node:assert/strict');

const { createClient, WaApiError, kindOf, pairBackoffMs, DEFAULT_VERSION } = require('../../../../src/services/whatsapp/graphClient');
const P = require('../../../../src/services/whatsapp/payloads');
const { createFakeMeta } = require('../../../helpers/fakeMeta');

const TO = '+2348062562752';
const AMIB = { phone: '2348062562752', name: 'Amib International' };

function setup(opts = {}) {
  const fake = createFakeMeta(opts);
  const client = createClient({ accessToken: fake.accessToken, phoneNumberId: fake.phoneNumberId, fetchImpl: fake.fetch });
  return { fake, client };
}

const fails = async (promise, kind, extra = {}) => {
  await assert.rejects(promise, (e) => {
    assert.ok(e instanceof WaApiError, `expected a WaApiError, got ${e && e.name}: ${e && e.message}`);
    assert.equal(e.kind, kind);
    for (const [k, v] of Object.entries(extra)) assert.equal(e[k], v, `error.${k}`);
    return true;
  });
};

const jpeg = (bytes = 2048) => ({ bytes: Buffer.alloc(bytes, 1), mime: 'image/jpeg', filename: 'shade.jpg' });

// ─── sending ────────────────────────────────────────────────────────────────

test('a text is sent to the newest Graph version and Meta\'s id comes back', async () => {
  const { fake, client } = setup();
  const out = await client.send(P.text(TO, 'Hello Amib International.'));
  assert.deepEqual(out, { id: 'wamid.FAKE0001', waId: '2348062562752', userId: '' });
  assert.equal(fake.calls[0].method, 'POST');
  assert.equal(fake.calls[0].path, `${DEFAULT_VERSION}/${fake.phoneNumberId}/messages`);
  assert.equal(fake.calls[0].authorized, true);
  assert.equal(fake.lastSent().payload.text.body, 'Hello Amib International.');
});

test('every message kind the builders make is accepted', async () => {
  const { fake, client } = setup();
  fake.addTemplate('supply_request_confirmed', { values: 2 });
  const picture = await client.uploadMedia(jpeg());
  const pdf = await client.uploadMedia({ bytes: Buffer.from('%PDF-1.4'), mime: 'application/pdf', filename: 'a.pdf' });
  const tenRows = Array.from({ length: 10 }, (_, i) => ({ id: `d|${i}`, title: `Design ${i}`, description: '28B supplied of 48B allocated' }));
  const all = [
    P.text(TO, 'x'.repeat(4096)),
    P.image(TO, { id: picture.id, caption: '202/201' }),
    P.image(TO, { link: 'https://ops.atfactoryprice.live/p/k3J9xQ.jpg' }),
    P.document(TO, { id: pdf.id, filename: 'a.pdf', caption: 'A file' }),
    P.buttons(TO, {
      header: { image: { id: picture.id } }, body: '202/201 · 3 - Navy Blue (2B / 4B)', footer: 'AtFactoryPrice',
      buttons: [{ id: 'req|202/201|3', title: 'Request this shade' }, { id: 'full|202/201|3', title: 'Full picture' }, { id: 'back', title: 'Back' }],
    }),
    P.list(TO, { header: 'Your collection', body: 'Your collection · 14 designs', button: 'Choose a design', rows: tenRows }),
    P.linkButton(TO, { body: 'The full-quality picture.', label: 'Open picture', url: 'https://ops.atfactoryprice.live/p/k3J9xQ' }),
    P.contactRequest({ userId: 'NG.555' }, 'Please share your number so we can find your account.'),
    P.template(TO, { name: 'supply_request_confirmed', values: ['Amib International', '202/201 · 3 - Navy Blue'] }),
  ];
  for (const payload of all) {
    const out = await client.send(payload);
    assert.match(out.id, /^wamid\.FAKE\d+$/, P.describe(payload).kind);
  }
  assert.equal(fake.sent.length, all.length);
  assert.equal(fake.sent[7].to, 'NG.555');
});

test('labels far over the limits are cut by the builders and still accepted', async () => {
  const { fake, client } = setup();
  const long = 'A very long label that no screen should ever try to send as it stands '.repeat(3);
  await client.send(P.buttons(TO, { header: long, body: long.repeat(20), footer: long, buttons: [{ id: 'a', title: long }] }));
  await client.send(P.list(TO, { header: long, body: long, footer: long, button: long, sectionTitle: long, rows: [{ id: 'r', title: long, description: long }] }));
  await client.send(P.linkButton(TO, { header: long, body: long.repeat(20), footer: long, label: long, url: 'https://x.test/1' }));
  assert.equal(fake.sent.length, 3);
});

test('a message over one of Meta\'s limits is refused by the stand-in', async () => {
  const { fake, client } = setup();
  const base = () => P.list(TO, { body: 'B', button: 'Choose', rows: [{ id: 'r', title: 'Row' }] });

  const longRow = base(); longRow.interactive.action.sections[0].rows[0].title = 'x'.repeat(25);
  await fails(client.send(longRow), 'bad_request', { code: 131009, retryable: false });

  const elevenRows = base();
  elevenRows.interactive.action.sections[0].rows = Array.from({ length: 11 }, (_, i) => ({ id: `r${i}`, title: `Row ${i}` }));
  await fails(client.send(elevenRows), 'bad_request', { code: 131009 });

  const longButton = P.buttons(TO, { body: 'B', buttons: [{ id: 'a', title: 'One' }] });
  longButton.interactive.action.buttons[0].reply.title = 'x'.repeat(21);
  await fails(client.send(longButton), 'bad_request', { code: 131009 });

  const fourButtons = P.buttons(TO, { body: 'B', buttons: [{ id: 'a', title: 'One' }] });
  fourButtons.interactive.action.buttons = [1, 2, 3, 4].map((n) => ({ type: 'reply', reply: { id: `b${n}`, title: `B${n}` } }));
  await fails(client.send(fourButtons), 'bad_request', { code: 131009 });

  const noPlus = P.text(TO, 'Hi'); noPlus.to = '2348062562752';
  await fails(client.send(noPlus), 'bad_request', { code: 131009 });

  const longText = P.text(TO, 'Hi'); longText.text.body = 'x'.repeat(4097);
  await fails(client.send(longText), 'bad_request', { code: 131009 });

  assert.equal(fake.sent.length, 0, 'nothing over a limit was accepted');
});

test('the refusal says which field, in Meta\'s own details', async () => {
  const { client } = setup();
  const p = P.list(TO, { body: 'B', button: 'Choose', rows: [{ id: 'r', title: 'Row' }] });
  p.interactive.action.sections[0].rows[0].title = 'x'.repeat(25);
  await assert.rejects(client.send(p), (e) => {
    assert.match(e.details, /row title is 25 characters; the maximum is 24/);
    assert.equal(e.status, 400);
    assert.equal(e.trace, 'FAKE_TRACE');
    return true;
  });
});

// ─── failures, named ────────────────────────────────────────────────────────

test('each of Meta\'s failures is named, and only some are worth another try', async () => {
  const cases = [
    [131056, 'pair_rate', true],
    [130429, 'rate', true],
    [80007, 'rate', true],
    [131016, 'transient', true],
    [131000, 'transient', true],
    [131047, 'window_closed', false],
    [131026, 'undeliverable', false],
    [190, 'auth', false],
    [10, 'auth', false],
    [368, 'restricted', false],
    [131031, 'restricted', false],
    [131042, 'payment', false],
    [133010, 'not_registered', false],
    [132001, 'template', false],
    [132015, 'template', false],
    [131053, 'media', false],
    [131009, 'bad_request', false],
    [999999, 'unknown', false],
  ];
  for (const [code, kind, retryable] of cases) {
    const { fake, client } = setup();
    fake.failNext({ code });
    await fails(client.send(P.text(TO, 'Hi')), kind, { code, retryable });
  }
});

test('a number that was added but never registered is named as such', async () => {
  const { client } = setup({ registered: false });
  await fails(client.send(P.text(TO, 'Hi')), 'not_registered', { code: 133010, retryable: false });
});

test('a wrong token is an auth failure and the token is in no error', async () => {
  const fake = createFakeMeta();
  const client = createClient({ accessToken: 'EAAJB-wrong-token-value', phoneNumberId: fake.phoneNumberId, fetchImpl: fake.fetch });
  await assert.rejects(client.send(P.text(TO, 'Hi')), (e) => {
    assert.equal(e.kind, 'auth');
    assert.equal(e.status, 401);
    const everything = `${e.message} ${e.title} ${e.details} ${e.stack} ${JSON.stringify(e)}`;
    assert.ok(!everything.includes('EAAJB-wrong-token-value'));
    return true;
  });
});

test('an unknown template is refused before anything is delivered', async () => {
  const { fake, client } = setup();
  await fails(client.send(P.template(TO, { name: 'never_created', values: ['A'] })), 'template', { code: 132001 });
  fake.addTemplate('account_linked', { values: 1 });
  await fails(client.send(P.template(TO, { name: 'account_linked', values: ['A', 'B'] })), 'template', { code: 132000 });
  fake.addTemplate('paused_one', { values: 0, status: 'PAUSED' });
  await fails(client.send(P.template(TO, { name: 'paused_one' })), 'template', { code: 132015 });
  assert.equal(fake.sent.length, 0);
});

test('with no token or number id nothing is called', async () => {
  let called = 0;
  const fetchImpl = async () => { called += 1; throw new Error('must not be called'); };
  for (const cfg of [{}, { accessToken: 'T' }, { phoneNumberId: '106540352242922' }, { accessToken: 'T', phoneNumberId: 'not-a-number' }]) {
    const client = createClient({ ...cfg, fetchImpl });
    assert.equal(client.configured(), false);
    await fails(client.send(P.text(TO, 'Hi')), 'not_configured', { retryable: false });
    await fails(client.numberState(), 'not_configured');
  }
  assert.equal(called, 0);
});

test('a dead network is worth another try, and a send may have gone through', async () => {
  const { fake, client } = setup();
  fake.breakNetworkOnce('TypeError');
  await fails(client.send(P.text(TO, 'Hi')), 'network', { retryable: true, ambiguous: true });
  // The very next call works: nothing is left broken.
  assert.match((await client.send(P.text(TO, 'Hi'))).id, /^wamid\./);
});

test('no answer in time is a network failure, not a hang', async () => {
  const fake = createFakeMeta();
  // A real request keeps the process alive while it waits; the timer stands
  // in for that here (the timeout's own timer does not hold the process).
  const never = (url, init) => new Promise((_, reject) => {
    const hold = setTimeout(() => {}, 5000);
    init.signal.addEventListener('abort', () => { clearTimeout(hold); reject(init.signal.reason); });
  });
  const client = createClient({ accessToken: fake.accessToken, phoneNumberId: fake.phoneNumberId, fetchImpl: never, timeoutMs: 20 });
  await assert.rejects(client.send(P.text(TO, 'Hi')), (e) => {
    assert.equal(e.kind, 'network');
    assert.equal(e.ambiguous, true);
    assert.match(e.title, /no answer from Meta/);
    return true;
  });
});

test('an answer that is not JSON is judged by its status', async () => {
  const fake = createFakeMeta();
  const html = (status) => async () => ({ ok: status < 300, status, async text() { return '<html>Bad Gateway</html>'; } });
  const mk = (status) => createClient({ accessToken: fake.accessToken, phoneNumberId: fake.phoneNumberId, fetchImpl: html(status) });
  await fails(mk(502).send(P.text(TO, 'Hi')), 'transient', { status: 502, retryable: true });
  await fails(mk(429).send(P.text(TO, 'Hi')), 'rate', { retryable: true });
  await fails(mk(403).send(P.text(TO, 'Hi')), 'auth', { retryable: false });
  await fails(mk(404).send(P.text(TO, 'Hi')), 'bad_request', { retryable: false });
  // 200 with no message id: Meta may have taken it, so it is not sent again blindly.
  await fails(mk(200).send(P.text(TO, 'Hi')), 'bad_response', { ambiguous: true, retryable: false });
});

test('kindOf and the pair back-off follow Meta\'s pages', () => {
  assert.equal(kindOf(131056, 400), 'pair_rate');
  assert.equal(kindOf(null, 500), 'transient');
  assert.equal(kindOf(null, 401), 'auth');
  assert.equal(kindOf(null, 400), 'bad_request');
  assert.equal(kindOf(123456, 400), 'unknown');
  assert.deepEqual([0, 1, 2, 3, 4, -1, 'x'].map(pairBackoffMs), [1000, 4000, 16000, 64000, null, null, null]);
});

test('a retired Graph version is one setting away', async () => {
  const fake = createFakeMeta();
  const old = createClient({ accessToken: fake.accessToken, phoneNumberId: fake.phoneNumberId, fetchImpl: fake.fetch, graphVersion: 'v20.0' });
  assert.equal(old.graphVersion, 'v20.0');
  await fails(old.send(P.text(TO, 'Hi')), 'bad_request');
  const odd = createClient({ accessToken: fake.accessToken, phoneNumberId: fake.phoneNumberId, fetchImpl: fake.fetch, graphVersion: 'latest' });
  assert.equal(odd.graphVersion, DEFAULT_VERSION, 'a value that is not a version falls back to the default');
});

// ─── read receipts ──────────────────────────────────────────────────────────

test('a received message can be marked read; an unknown id cannot', async () => {
  const { fake, client } = setup();
  const body = fake.inbound.text(AMIB, 'Hi');
  const id = body.entry[0].changes[0].value.messages[0].id;
  assert.equal(await client.markRead(P.markRead(id, { typing: true })), true);
  await fails(client.markRead(P.markRead('wamid.NOT-RECEIVED')), 'bad_request', { code: 131009 });
  assert.equal(fake.sent.length, 0, 'a read receipt is not a message');
});

// ─── pictures and files ─────────────────────────────────────────────────────

test('a picture is uploaded and its id sends until Meta\'s 30 days are up', async () => {
  const { fake, client } = setup();
  const { id } = await client.uploadMedia(jpeg());
  assert.equal(fake.media.get(id).mime, 'image/jpeg');
  assert.equal(fake.media.get(id).size, 2048);
  assert.equal(fake.media.get(id).filename, 'shade.jpg');
  await client.send(P.image(TO, { id }));
  fake.now += 29 * 24 * 3600 * 1000;
  await client.send(P.image(TO, { id }));
  fake.now += 2 * 24 * 3600 * 1000;
  await fails(client.send(P.image(TO, { id })), 'media', { code: 131053 });
});

test('a file Meta would refuse never leaves the bot', async () => {
  const { fake, client } = setup();
  const before = fake.calls.length;
  await fails(client.uploadMedia({ bytes: Buffer.alloc(10), mime: 'image/gif' }), 'media');
  await fails(client.uploadMedia({ bytes: Buffer.alloc(0), mime: 'image/jpeg' }), 'media');
  await fails(client.uploadMedia({ bytes: 'not bytes', mime: 'image/jpeg' }), 'media');
  await fails(client.uploadMedia({ bytes: Buffer.alloc(5 * 1024 * 1024 + 1), mime: 'image/jpeg' }), 'media');
  await fails(client.uploadMedia(null), 'media');
  assert.equal(fake.calls.length, before, 'no call was made');
  // Exactly at the limit goes through.
  assert.ok((await client.uploadMedia({ bytes: Buffer.alloc(5 * 1024 * 1024), mime: 'image/png' })).id);
});

test('a JPEG cannot be sent as a file: Meta supports no picture as a document', async () => {
  const { client } = setup();
  const { id } = await client.uploadMedia(jpeg());
  await fails(client.send(P.document(TO, { id, filename: 'shade.jpg' })), 'bad_request', { code: 131009 });
});

// ─── registering the real number ────────────────────────────────────────────

test('the register call makes an added number usable', async () => {
  const { fake, client } = setup({ registered: false });
  assert.equal((await client.numberState()).status, 'PENDING');
  assert.equal(await client.register('212834'), true);
  assert.equal(fake.registered, true);
  assert.deepEqual(await client.numberState(), {
    number: '15550783881', name: 'AtFactoryPrice', status: 'CONNECTED',
    nameStatus: 'AVAILABLE_WITHOUT_REVIEW', codeStatus: 'VERIFIED', quality: 'GREEN',
  });
  assert.match((await client.send(P.text(TO, 'Hi'))).id, /^wamid\./);
});

test('a PIN that is not six digits is refused before any call, and never echoed', async () => {
  const { fake, client } = setup({ registered: false });
  for (const pin of ['12345', '1234567', '12a456', '', null, 123]) {
    await assert.rejects(client.register(pin), (e) => {
      assert.equal(e.kind, 'registration');
      if (pin) assert.ok(!`${e.message} ${e.title} ${e.details}`.includes(String(pin)));
      return true;
    });
  }
  assert.equal(fake.calls.length, 0);
});

test('a wrong PIN is a registration failure, and the PIN is in no error', async () => {
  const { client } = setup({ registered: false, pin: '212834' });
  await assert.rejects(client.register('999999'), (e) => {
    assert.equal(e.kind, 'registration');
    assert.equal(e.code, 133005);
    assert.ok(!`${e.message} ${e.title} ${e.details} ${JSON.stringify(e)}`.includes('999999'));
    return true;
  });
});

test('the number\'s state is still read when Meta withholds the name status', async () => {
  const { fake, client } = setup();
  fake.nameStatusUnavailable = true;
  const state = await client.numberState();
  assert.equal(state.status, 'CONNECTED');
  assert.equal(state.nameStatus, '');
  assert.equal(fake.calls.length, 2, 'asked once with the field, once without');
});
