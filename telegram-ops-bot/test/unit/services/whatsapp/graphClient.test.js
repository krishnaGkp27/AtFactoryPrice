'use strict';

/**
 * WA-1 — the calls to Meta's WhatsApp Cloud API, driven against the offline
 * stand-in (`test/helpers/fakeMeta.js`). No network, no real key.
 *
 * Pinned here:
 *   - every message kind the builders make is ACCEPTED by the stand-in;
 *   - every limit and shape rule the stand-in claims REFUSES a hand-made
 *     message that breaks it (one case per rule);
 *   - each failure is named (`kind`), says whether trying again can help
 *     (`retryable`) and whether the call may have gone through (`ambiguous`),
 *     and never both;
 *   - the access token and the PIN never appear in an error.
 *
 * Every name and number here is made up.
 */

const noNetwork = require('../../../helpers/noNetwork');
const test = require('node:test');
const assert = require('node:assert/strict');

const {
  createClient, WaApiError, kindOf, pairBackoffMs, KIND_BY_CODE, DEFAULT_VERSION,
} = require('../../../../src/services/whatsapp/graphClient');
const P = require('../../../../src/services/whatsapp/payloads');
const W = require('../../../../src/services/whatsapp/webhook');
const { createFakeMeta } = require('../../../helpers/fakeMeta');

const TO = '+2348000000001';
const USER = 'NG.7Qm2x9Lk41Zt8Rb0';
let USED_THE_GUARD_ON_PURPOSE = 0;
const SAMPLE = { phone: '2348000000001', name: 'Sample Textiles Ltd', userId: USER };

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
    assert.ok(!(e.retryable && e.ambiguous), 'never both worth another try and possibly sent');
    return true;
  });
};

const jpeg = (bytes = 2048) => ({ bytes: Buffer.alloc(bytes, 1), mime: 'image/jpeg', filename: 'shade.jpg' });
/** Everything an error carries that could reach a log line. */
const everything = (e) => `${e.message} ${e.title} ${e.details} ${e.trace} ${e.stack} ${JSON.stringify(e)} ${JSON.stringify(Object.entries(e))}`;
const answer = (status, text) => async () => ({ ok: status >= 200 && status < 300, status, async text() { return text; } });

// ─── sending ────────────────────────────────────────────────────────────────

test('a text is sent to the newest Graph version and Meta\'s id comes back', async () => {
  const { fake, client } = setup();
  const out = await client.send(P.text(TO, 'Hello Sample Textiles Ltd.'));
  // The id IS the acceptance; Meta's own word for it comes with a template only.
  assert.deepEqual(out, { id: 'wamid.FAKE0001', waId: '2348000000001', userId: '', status: '' });
  assert.equal(fake.calls[0].method, 'POST');
  assert.equal(fake.calls[0].path, `${DEFAULT_VERSION}/${fake.phoneNumberId}/messages`);
  assert.equal(fake.calls[0].authorized, true);
  assert.equal(fake.lastSent().payload.text.body, 'Hello Sample Textiles Ltd.');
});

test('a message to a person known by Meta\'s id alone comes back under that id', async () => {
  const { client } = setup();
  const out = await client.send(P.text({ userId: USER }, 'Hello'));
  assert.deepEqual(out, { id: 'wamid.FAKE0001', waId: '', userId: USER, status: '' });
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
    P.linkButton(TO, { header: { image: { link: 'https://ops.atfactoryprice.live/h.png' } }, body: 'The full-quality picture.', label: 'Open picture', url: 'https://ops.atfactoryprice.live/p/k3J9xQ' }),
    P.contactRequest({ userId: USER }, 'Please share your number so we can find your account.'),
    P.template(TO, { name: 'supply_request_confirmed', values: ['Sample Textiles Ltd', '202/201 · 3 - Navy Blue'] }),
  ];
  for (const payload of all) {
    const out = await client.send(payload);
    assert.match(out.id, /^wamid\.FAKE\d+$/, P.describe(payload).kind);
  }
  assert.equal(fake.sent.length, all.length);
  assert.equal(fake.sent[7].to, USER);
  assert.ok(fake.sent.every((s) => !s.unsupported));
});

test('labels far over the limits are cut by the builders and still accepted', async () => {
  const { fake, client } = setup();
  const long = 'A very long label that no screen should ever try to send as it stands '.repeat(3);
  await client.send(P.buttons(TO, { header: long, body: long.repeat(20), footer: long, buttons: [{ id: 'a', title: long }] }));
  await client.send(P.buttons(TO, { header: { text: long }, body: long, buttons: [{ id: 'a', title: long }] }));
  await client.send(P.list(TO, { header: long, body: long.repeat(80), footer: long, button: long, sectionTitle: long, rows: [{ id: 'r', title: long, description: long }] }));
  await client.send(P.linkButton(TO, { header: long, body: long.repeat(20), footer: long, label: long, url: 'https://x.test/1' }));
  await client.send(P.image(TO, { link: 'https://x.test/a.jpg', caption: long.repeat(20) }));
  await client.send(P.document(TO, { link: 'https://x.test/a.pdf', caption: long.repeat(20), filename: `${long}.pdf` }));
  await client.send(P.text(TO, long.repeat(80)));
  assert.equal(fake.sent.length, 7);
});

/**
 * One case per rule: a message the builders made (accepted as it stands),
 * then ONE thing changed by hand to break ONE rule.
 */
const ROWS = () => P.list(TO, { header: 'H', body: 'B', footer: 'F', button: 'Choose', sectionTitle: 'S', rows: [{ id: 'r1', title: 'Row 1', description: 'd' }, { id: 'r2', title: 'Row 2' }] });
const BTNS = () => P.buttons(TO, { header: 'H', body: 'B', footer: 'F', buttons: [{ id: 'a', title: 'One' }, { id: 'b', title: 'Two' }] });
const LINK = () => P.linkButton(TO, { header: 'H', body: 'B', footer: 'F', label: 'Open', url: 'https://x.test/1' });
const ASK = () => P.contactRequest(TO, 'Please share your number.');
const TEXT = () => P.text(TO, 'Hi', { opaque: 'out-1' });
const PIC = () => P.image(TO, { link: 'https://x.test/a.jpg', caption: 'c' });
const FILE = () => P.document(TO, { link: 'https://x.test/a.pdf', caption: 'c' });
const row = (n) => ({ id: `x${n}`, title: `Extra ${n}` });
const RULES = [
  ['a text body over 4,096', TEXT, (p) => { p.text.body = 'x'.repeat(4097); }, 131009],
  ['an empty text body', TEXT, (p) => { p.text.body = ''; }, 131009],
  ['a text with no body', TEXT, (p) => { delete p.text.body; }, 131008],
  ['a number without its plus sign', TEXT, (p) => { p.to = '2348000000001'; }, 131009],
  ['a recipient that is not one of Meta\'s ids', TEXT, (p) => { delete p.to; p.recipient = '2348000000001'; }, 131009],
  ['nobody to send to', TEXT, (p) => { delete p.to; }, 100],
  ['callback data over 512', TEXT, (p) => { p.biz_opaque_callback_data = 'x'.repeat(513); }, 131009],
  ['a message type Meta does not know', TEXT, (p) => { p.type = 'hologram'; }, 131051],
  ['a picture caption over 1,024', PIC, (p) => { p.image.caption = 'c'.repeat(1025); }, 131009],
  ['a picture with an id and a link', PIC, (p) => { p.image.id = '1'; }, 131009],
  ['a picture link that is not https', PIC, (p) => { p.image.link = 'http://x.test/a.jpg'; }, 131009],
  ['a file caption over 1,024', FILE, (p) => { p.document.caption = 'c'.repeat(1025); }, 131009],
  ['a fourth button', BTNS, (p) => { p.interactive.action.buttons = [1, 2, 3, 4].map((n) => ({ type: 'reply', reply: { id: `b${n}`, title: `B${n}` } })); }, 131009],
  ['no button at all', BTNS, (p) => { p.interactive.action.buttons = []; }, 131008],
  ['a button title over 20', BTNS, (p) => { p.interactive.action.buttons[0].reply.title = 'x'.repeat(21); }, 131009],
  ['an empty button title', BTNS, (p) => { p.interactive.action.buttons[0].reply.title = ''; }, 131009],
  ['a button id over 256', BTNS, (p) => { p.interactive.action.buttons[0].reply.id = 'x'.repeat(257); }, 131009],
  ['two buttons with one id', BTNS, (p) => { p.interactive.action.buttons[1].reply.id = 'a'; }, 131009],
  ['two buttons with one title', BTNS, (p) => { p.interactive.action.buttons[1].reply.title = 'One'; }, 131009],
  ['a buttons body over 1,024', BTNS, (p) => { p.interactive.body.text = 'x'.repeat(1025); }, 131009],
  ['a buttons message with no body', BTNS, (p) => { delete p.interactive.body; }, 131008],
  ['a header text over 60', BTNS, (p) => { p.interactive.header.text = 'x'.repeat(61); }, 131009],
  ['a footer over 60', BTNS, (p) => { p.interactive.footer.text = 'x'.repeat(61); }, 131009],
  ['an eleventh row', ROWS, (p) => { p.interactive.action.sections[0].rows = Array.from({ length: 11 }, (_, i) => row(i)); }, 131009],
  ['eleven rows over two sections', ROWS, (p) => { p.interactive.action.sections = [{ title: 'A', rows: [0, 1, 2, 3, 4, 5].map(row) }, { title: 'B', rows: [6, 7, 8, 9, 10].map(row) }]; }, 131009],
  ['a section with no rows', ROWS, (p) => { p.interactive.action.sections[0].rows = []; }, 131009],
  ['a row title over 24', ROWS, (p) => { p.interactive.action.sections[0].rows[0].title = 'x'.repeat(25); }, 131009],
  ['an empty row title', ROWS, (p) => { p.interactive.action.sections[0].rows[0].title = ''; }, 131009],
  ['a row second line over 72', ROWS, (p) => { p.interactive.action.sections[0].rows[0].description = 'x'.repeat(73); }, 131009],
  ['a row id over 200', ROWS, (p) => { p.interactive.action.sections[0].rows[0].id = 'x'.repeat(201); }, 131009],
  ['two rows with one id', ROWS, (p) => { p.interactive.action.sections[0].rows[1].id = 'r1'; }, 131009],
  ['a section title over 24', ROWS, (p) => { p.interactive.action.sections[0].title = 'x'.repeat(25); }, 131009],
  ['a section with no title', ROWS, (p) => { delete p.interactive.action.sections[0].title; }, 131008],
  // Eleven sections are eleven rows too: the refusal must name the sections.
  ['an eleventh section', ROWS, (p) => { p.interactive.action.sections = Array.from({ length: 11 }, (_, i) => ({ title: `S${i}`, rows: [row(i)] })); }, 131009, /^11 sections/],
  ['a list button over 20', ROWS, (p) => { p.interactive.action.button = 'x'.repeat(21); }, 131009],
  ['a list with no button', ROWS, (p) => { delete p.interactive.action.button; }, 131008],
  ['a list body over 4,096', ROWS, (p) => { p.interactive.body.text = 'x'.repeat(4097); }, 131009],
  ['a picture header on a list', ROWS, (p) => { p.interactive.header = { type: 'image', image: { link: 'https://x.test/a.jpg' } }; }, 131009],
  ['a list footer over 60', ROWS, (p) => { p.interactive.footer.text = 'x'.repeat(61); }, 131009],
  ['a link label over 20', LINK, (p) => { p.interactive.action.parameters.display_text = 'x'.repeat(21); }, 131009],
  ['a link body over 1,024', LINK, (p) => { p.interactive.body.text = 'x'.repeat(1025); }, 131009],
  ['a link that is not a web address', LINK, (p) => { p.interactive.action.parameters.url = 'ftp://x.test/1'; }, 131009],
  ['a link button with the wrong action', LINK, (p) => { p.interactive.action.name = 'open'; }, 131009],
  ['a media id as the link button\'s header', LINK, (p) => { p.interactive.header = { type: 'image', image: { id: 'ANY' } }; }, 131009],
  ['a share-contact request with no body', ASK, (p) => { delete p.interactive.body; }, 131008],
  ['a share-contact request with the wrong action', ASK, (p) => { p.interactive.action.name = 'share'; }, 131009],
  ['an interactive type the stand-in does not know', ASK, (p) => { p.interactive.type = 'carousel'; }, 131009],
  ['a message for another product', TEXT, (p) => { p.messaging_product = 'messenger'; }, 131008],
  ['a text body that is not text', TEXT, (p) => { p.text.body = 42; }, 131009, /must be a string/],
  ['a number that starts with 0', TEXT, (p) => { p.to = '+08000000001'; }, 131009],
  ['a number of 7 digits', TEXT, (p) => { p.to = '+1234567'; }, 131009],
  ['a number of 16 digits', TEXT, (p) => { p.to = '+1234567890123456'; }, 131009],
  ['callback data that is not text', TEXT, (p) => { p.biz_opaque_callback_data = 41; }, 131009, /must be a string/],
  ['a picture with neither id nor link', PIC, (p) => { p.image = { caption: 'c' }; }, 131009, /exactly one/],
  ['a picture by an id nobody uploaded', PIC, (p) => { p.image = { id: '9999999' }; }, 131053, /not found/],
  ['a list header over 60', ROWS, (p) => { p.interactive.header.text = 'x'.repeat(61); }, 131009, /header/],
  ['a list with no sections', ROWS, (p) => { p.interactive.action.sections = []; }, 131008, /sections/],
  ['one row id in two sections', ROWS, (p) => { p.interactive.action.sections = [{ title: 'A', rows: [row(1)] }, { title: 'B', rows: [row(1)] }]; }, 131009, /unique/],
  ['a link header over 60', LINK, (p) => { p.interactive.header.text = 'x'.repeat(61); }, 131009, /header/],
  ['a link footer over 60', LINK, (p) => { p.interactive.footer.text = 'x'.repeat(61); }, 131009, /footer/],
  ['a share-contact body over 1,024', ASK, (p) => { p.interactive.body.text = 'x'.repeat(1025); }, 131009, /body/],
  ['a text message with no text object', TEXT, (p) => { delete p.text; }, 131008, /text is required/],
  ['one of Meta\'s ids of 129 characters', TEXT, (p) => { delete p.to; p.recipient = `NG.${'a'.repeat(129)}`; }, 131009],
  ['a picture message with no picture', PIC, (p) => { delete p.image; }, 131008, /image is required/],
  ['a header that is not an object', BTNS, (p) => { p.interactive.header = 'H'; }, 131009, /header must be an object/],
  ['a footer that is not an object', BTNS, (p) => { p.interactive.footer = 'F'; }, 131009, /footer must be an object/],
  ['a button that is not a reply button', BTNS, (p) => { p.interactive.action.buttons[0].type = 'url'; }, 131009, /a button must be/],
];

test(`each of the stand-in's ${RULES.length} limit and shape rules refuses a message that breaks it`, async () => {
  for (const [name, make, breakIt, code, says] of RULES) {
    const { fake, client } = setup();
    // As the builders made it: accepted.
    await client.send(make());
    assert.equal(fake.sent.length, 1, `${name}: the message is accepted before it is broken`);
    const broken = make();
    breakIt(broken);
    await assert.rejects(client.send(broken), (e) => {
      assert.ok(e instanceof WaApiError, `${name}: ${e && e.message}`);
      assert.equal(e.code, code, `${name}: Meta's code`);
      if (says) assert.match(e.details, says, `${name}: the rule that refused it`);
      assert.equal(e.retryable, false, `${name}: sending it again cannot help`);
      assert.equal(e.ambiguous, false, name);
      return true;
    }, name);
    assert.equal(fake.sent.length, 1, `${name}: nothing more was accepted`);
  }
});

test('the stand-in\'s rules that need something set up first: a template\'s values, a file\'s type', async () => {
  const { fake, client } = setup();
  fake.addTemplate('supply_request_confirmed', { values: 2 });
  const tpl = () => P.template(TO, { name: 'supply_request_confirmed', values: ['Sample Textiles Ltd', '202/201'] });
  await client.send(tpl());
  for (const [name, breakIt, code] of [
    ['a template value with a new line', (p) => { p.template.components[0].parameters[1].text = '202/201\nNavy'; }, 132012],
    ['a template value with a tab', (p) => { p.template.components[0].parameters[1].text = '202/201\tNavy'; }, 132012],
    ['an empty template value', (p) => { p.template.components[0].parameters[1].text = ''; }, 131009],
    ['a template value of another kind', (p) => { p.template.components[0].parameters[1] = { type: 'image', text: 'x' }; }, 131009],
    ['a template value that is not text', (p) => { p.template.components[0].parameters[1] = { type: 'text', text: 7 }; }, 131009],
    ['one value too few', (p) => { p.template.components[0].parameters.pop(); }, 132000],
    ['one value too many', (p) => { p.template.components[0].parameters.push({ type: 'text', text: 'x' }); }, 132000],
    ['another language', (p) => { p.template.language.code = 'en_US'; }, 132001],
    ['a template nobody made', (p) => { p.template.name = 'no_such_template'; }, 132001],
  ]) {
    const broken = tpl();
    breakIt(broken);
    await fails(client.send(broken), code === 131009 ? 'bad_request' : 'template', { code, retryable: false, ambiguous: false });
    assert.equal(fake.sent.length, 1, `${name}: nothing more was accepted`);
  }
  assert.equal(fake.sent.length, 1, 'only the good one was accepted');
  // The values are counted in the BODY part, wherever it stands among the parts.
  const withHeader = tpl();
  withHeader.template.components.unshift({ type: 'header', parameters: [{ type: 'text', text: 'H' }] });
  assert.match((await client.send(withHeader)).id, /^wamid\./);
  // A PDF's id cannot stand where a picture is asked for.
  const pdf = await client.uploadMedia({ bytes: Buffer.from('%PDF-1.4'), mime: 'application/pdf', filename: 'a.pdf' });
  fake.openWindow(TO);
  await fails(client.send({ messaging_product: 'whatsapp', recipient_type: 'individual', to: TO, type: 'image', image: { id: pdf.id } }), 'bad_request', { code: 131009 });
  const cta = P.linkButton(TO, { body: 'B', label: 'Open', url: 'https://x.test/1' });
  cta.interactive.header = { type: 'document', document: { link: 'https://x.test/a.pdf' } };
  assert.match((await client.send(cta)).id, /^wamid\./);
});

test('the refusal says which field, in Meta\'s own details', async () => {
  const { client } = setup();
  const p = ROWS();
  p.interactive.action.sections[0].rows[0].title = 'x'.repeat(25);
  await assert.rejects(client.send(p), (e) => {
    assert.equal(e.kind, 'bad_request');
    assert.match(e.details, /row title is 25 characters; the maximum is 24/);
    assert.equal(e.title, '(#131009) Parameter value is not valid');
    assert.equal(e.status, 400);
    assert.equal(e.trace, 'FAKE_TRACE');
    return true;
  });
});

test('a body sent without its JSON content type is refused, as Meta marks the header required', async () => {
  const fake = createFakeMeta();
  const stripped = (url, init) => {
    const headers = { ...init.headers };
    delete headers['Content-Type'];
    return fake.fetch(url, { ...init, headers });
  };
  const client = createClient({ accessToken: fake.accessToken, phoneNumberId: fake.phoneNumberId, fetchImpl: stripped });
  await fails(client.send(P.text(TO, 'Hi')), 'bad_request', { code: 100 });
  assert.equal(fake.sent.length, 0);
});

// ─── failures, named ────────────────────────────────────────────────────────

/** A second list, written by hand from Meta's error-codes page. */
const EXPECTED_KINDS = {
  131056: 'pair_rate',
  130429: 'rate', 80007: 'rate', 4: 'rate',
  131047: 'window_closed',
  131026: 'undeliverable', 131049: 'undeliverable', 131050: 'undeliverable',
  0: 'auth', 190: 'auth', 200: 'auth', 3: 'auth', 10: 'auth', 131005: 'auth',
  368: 'restricted', 131031: 'restricted', 130497: 'restricted', 131048: 'restricted', 131064: 'restricted',
  131042: 'payment',
  133010: 'not_registered', 131045: 'not_registered',
  132000: 'template', 132001: 'template', 132005: 'template', 132007: 'template', 132012: 'template', 132015: 'template', 132016: 'template',
  131052: 'media', 131053: 'media',
  33: 'bad_request', 100: 'bad_request', 131008: 'bad_request', 131009: 'bad_request', 131021: 'bad_request', 131051: 'bad_request', 135000: 'bad_request',
  2: 'transient', 131000: 'transient', 131016: 'transient', 131057: 'transient', 133004: 'transient',
  133000: 'registration', 133005: 'registration', 133006: 'registration', 133008: 'registration', 133009: 'registration', 133015: 'registration', 133016: 'registration',
};
const WORTH_ANOTHER_TRY = new Set(['pair_rate', 'rate', 'transient']);

test('every one of Meta\'s codes the bot knows is named as on Meta\'s page', async () => {
  assert.deepEqual(
    Object.keys(KIND_BY_CODE).map(Number).sort((a, b) => a - b),
    Object.keys(EXPECTED_KINDS).map(Number).sort((a, b) => a - b),
    'the two lists name the same codes',
  );
  for (const [codeText, kind] of Object.entries(EXPECTED_KINDS)) {
    const code = Number(codeText);
    assert.equal(KIND_BY_CODE[code], kind, `code ${code}`);
    const { fake, client } = setup();
    fake.failNext({ code });
    await fails(client.send(P.text(TO, 'Hi')), kind, { code, retryable: WORTH_ANOTHER_TRY.has(kind), ambiguous: false });
  }
  const { fake, client } = setup();
  fake.failNext({ code: 999999 });
  await fails(client.send(P.text(TO, 'Hi')), 'unknown', { code: 999999, retryable: false });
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
    assert.ok(!everything(e).includes('EAAJB-wrong-token-value'));
    return true;
  });
});

test('the token is in no error of any kind, even when the cause quotes it', async () => {
  const token = 'EAAJB-SECRET-TOKEN-0123456789';
  const mk = (fetchImpl, extra = {}) => createClient({ accessToken: token, phoneNumberId: '106540352242922', fetchImpl, ...extra });
  const clean = async (promise, kind) => {
    await assert.rejects(promise, (e) => {
      assert.equal(e.kind, kind);
      assert.ok(!everything(e).includes(token), `${kind}: the token is in the error`);
      assert.ok(!everything(e).includes('SECRET'), kind);
      return true;
    });
  };
  // Node's own text for a bad header value quotes the header, token and all.
  const quoting = async () => { throw new TypeError(`Headers.append: "Bearer ${token}" is an invalid header value.`); };
  await clean(mk(quoting).send(P.text(TO, 'Hi')), 'network');
  await clean(mk(quoting).numberState(), 'network');
  await clean(mk(answer(200, 'not json')).send(P.text(TO, 'Hi')), 'bad_response');
  await clean(mk(answer(200, '{"messages":[]}')).send(P.text(TO, 'Hi')), 'bad_response');
  await clean(mk(answer(502, `<html>${token}</html>`)).send(P.text(TO, 'Hi')), 'transient');
  await clean(mk(quoting, { baseUrl: 'http://graph.facebook.com' }).send(P.text(TO, 'Hi')), 'not_configured');
});

test('Meta\'s own error text is passed on with the token and the PIN cut out, and kept short', async () => {
  const token = 'EAAJB-SECRET-TOKEN-0123456789';
  const body = (message, details) => JSON.stringify({ error: { message, code: 190, error_data: { details }, fbtrace_id: `T-${token}` } });
  const client = createClient({
    accessToken: token, phoneNumberId: '106540352242922',
    fetchImpl: answer(401, body(`Malformed access token ${token}`, `the token ${token} could not be read; ${'x'.repeat(600)}`)),
  });
  await assert.rejects(client.send(P.text(TO, 'Hi')), (e) => {
    assert.equal(e.kind, 'auth');
    assert.equal(e.title, 'Malformed access token [removed]');
    assert.ok(e.details.startsWith('the token [removed] could not be read;'));
    assert.ok(e.details.length <= 300);
    assert.equal(e.trace, 'T-[removed]');
    assert.ok(!everything(e).includes(token));
    return true;
  });
  const pinEcho = createClient({
    accessToken: token, phoneNumberId: '106540352242922',
    fetchImpl: answer(400, JSON.stringify({ error: { message: 'pin 482915 rejected', code: 133005, error_data: { details: 'pin 482915 does not match' } } })),
  });
  await assert.rejects(pinEcho.register('482915'), (e) => {
    assert.equal(e.kind, 'registration');
    assert.equal(e.title, 'pin [removed] rejected');
    assert.ok(!everything(e).includes('482915'));
    return true;
  });
});

test('a template Meta will not send is refused before anything is delivered', async () => {
  const { fake, client } = setup();
  await fails(client.send(P.template(TO, { name: 'never_created', values: ['A'] })), 'template', { code: 132001 });
  fake.addTemplate('account_linked', { values: 1 });
  await fails(client.send(P.template(TO, { name: 'account_linked', values: ['A', 'B'] })), 'template', { code: 132000 });
  await fails(client.send(P.template(TO, { name: 'account_linked', language: 'en_US', values: ['A'] })), 'template', { code: 132001 });
  fake.addTemplate('paused_one', { values: 0, status: 'PAUSED' });
  await fails(client.send(P.template(TO, { name: 'paused_one' })), 'template', { code: 132015 });
  fake.addTemplate('disabled_one', { values: 0, status: 'DISABLED' });
  await fails(client.send(P.template(TO, { name: 'disabled_one' })), 'template', { code: 132016 });
  assert.equal(fake.sent.length, 0);
});

test('a template Meta holds back says so in the answer', async () => {
  const { fake, client } = setup();
  fake.addTemplate('account_linked', { values: 1, hold: true });
  const out = await client.send(P.template(TO, { name: 'account_linked', values: ['Sample Textiles Ltd'] }));
  assert.equal(out.status, 'held_for_quality_assessment');
  assert.deepEqual(fake.deliveryReports(), [], 'nothing is reported while it is held');
  const dropped = fake.dropHeld().flatMap((b) => W.parse(b).events);
  assert.deepEqual(dropped.map((e) => [e.id, e.status, e.errors[0].code]), [[out.id, 'failed', 132015]]);
});

// ─── the set-up ─────────────────────────────────────────────────────────────

test('with no token or number id nothing is called, and the client says why', async () => {
  let called = 0;
  const fetchImpl = async () => { called += 1; throw new Error('must not be called'); };
  const cases = [
    [{}, /access token is not set/],
    [{ accessToken: '   ' }, /access token is not set/],
    [{ accessToken: 'T' }, /phone number id is not set/],
    [{ phoneNumberId: '106540352242922' }, /access token is not set/],
    [{ accessToken: 'T', phoneNumberId: 'not-a-number' }, /phone number id is not a number/],
    [{ accessToken: 'T​', phoneNumberId: '1' }, /character that cannot be sent/],
    [{ accessToken: 'T\nX', phoneNumberId: '1' }, /character that cannot be sent/],
    [{ accessToken: 'T', phoneNumberId: '1', baseUrl: 'http://graph.facebook.com' }, /must start with https/],
    [{ accessToken: 'T', phoneNumberId: '1', baseUrl: 'graph.facebook.com' }, /not a web address/],
    [{ accessToken: 'T', phoneNumberId: '1', baseUrl: 'https://user:pw@graph.facebook.com' }, /must not carry a login/],
    [{ accessToken: 'T', phoneNumberId: '1', baseUrl: 'https://user@graph.facebook.com' }, /must not carry a login/],
    [{ accessToken: 'T', phoneNumberId: '0x10' }, /phone number id is not a number/],
    [{ accessToken: 12345, phoneNumberId: '1' }, /access token is not set/],
  ];
  for (const [cfg, why] of cases) {
    const client = createClient({ ...cfg, fetchImpl });
    assert.equal(client.configured(), false, JSON.stringify(cfg));
    assert.match(client.problem(), why);
    await fails(client.send(P.text(TO, 'Hi')), 'not_configured', { retryable: false, ambiguous: false });
    await fails(client.numberState(), 'not_configured');
    await fails(client.register('123456'), 'not_configured');
    await fails(client.uploadMedia(jpeg()), 'not_configured');
  }
  assert.equal(called, 0);
  const good = createClient({ accessToken: ' T ', phoneNumberId: ' 106540352242922 ', fetchImpl });
  assert.equal(good.configured(), true);
  assert.equal(good.problem(), '');
  // A number id given as a number, and an address with a slash too many, are fine.
  let seen = '';
  const spy = async (url) => { seen = url; return { ok: true, status: 200, async text() { return '{"messages":[{"id":"wamid.A"}]}'; } }; };
  const tidy = createClient({ accessToken: 'T', phoneNumberId: 106540352242922, baseUrl: ' https://graph.facebook.com// ', fetchImpl: spy });
  assert.equal(tidy.configured(), true);
  await tidy.send(P.text(TO, 'Hi'));
  assert.equal(seen, `https://graph.facebook.com/${DEFAULT_VERSION}/106540352242922/messages`);
});

test('a fetch that is given but is not a function calls nothing: never the real network', async () => {
  for (const fetchImpl of [null, false, 0, 'fetch', {}, createFakeMeta()]) {
    const client = createClient({ accessToken: 'T', phoneNumberId: '1', fetchImpl });
    assert.equal(client.configured(), false, String(fetchImpl));
    assert.match(client.problem(), /the fetch given to the WhatsApp client is not a function/);
    await fails(client.send(P.text(TO, 'Hi')), 'not_configured', { retryable: false, ambiguous: false });
    await fails(client.register('123456'), 'not_configured');
    await fails(client.numberState(), 'not_configured');
  }
  assert.equal(noNetwork.uses(), 0, 'a wrong fetchImpl reached for the real network');
  // With none given at all the client uses Node's own fetch (replaced in the tests by a guard that throws).
  const real = createClient({ accessToken: 'T', phoneNumberId: '1' });
  assert.equal(real.configured(), true);
  await fails(real.numberState(), 'network');
  assert.equal(noNetwork.uses(), 1, 'only the call just above reached the guard');
  USED_THE_GUARD_ON_PURPOSE += 1;
});

test('an odd time limit never breaks a call', async () => {
  const { fake } = setup();
  for (const timeoutMs of [Infinity, -5, 0, NaN, 'soon', 1e12, 2.5]) {
    const client = createClient({ accessToken: fake.accessToken, phoneNumberId: fake.phoneNumberId, fetchImpl: fake.fetch, timeoutMs });
    assert.match((await client.send(P.text(TO, 'Hi'))).id, /^wamid\./, String(timeoutMs));
  }
});

test('a retired Graph version is one setting away', async () => {
  const fake = createFakeMeta();
  const old = createClient({ accessToken: fake.accessToken, phoneNumberId: fake.phoneNumberId, fetchImpl: fake.fetch, graphVersion: 'v20.0' });
  assert.equal(old.graphVersion, 'v20.0');
  await fails(old.send(P.text(TO, 'Hi')), 'bad_request');
  const odd = createClient({ accessToken: fake.accessToken, phoneNumberId: fake.phoneNumberId, fetchImpl: fake.fetch, graphVersion: 'latest' });
  assert.equal(odd.graphVersion, DEFAULT_VERSION, 'a value that is not a version falls back to the default');
  // A version is the whole value, never a piece of a longer one: it becomes part of the address called.
  for (const bad of ['v27', 'v27.0/../me', 'xv27.0', 'v27.0.1', 'v2700.0', 'v27.0 x', 'V27.0']) {
    const c = createClient({ accessToken: fake.accessToken, phoneNumberId: fake.phoneNumberId, fetchImpl: fake.fetch, graphVersion: bad });
    assert.equal(c.graphVersion, DEFAULT_VERSION, bad);
  }
  const padded = createClient({ accessToken: fake.accessToken, phoneNumberId: fake.phoneNumberId, fetchImpl: fake.fetch, graphVersion: ' v26.0\n' });
  assert.equal(padded.graphVersion, 'v26.0');
});

test('a short token repeated in Meta\'s text is cut out every time, in any letter case', async () => {
  const fake = createFakeMeta();
  const token = 'Sh0rt-T0k9';
  const body = JSON.stringify({ error: {
    code: 190, message: `bad ${token} and ${token}, also ${token.toUpperCase()}`,
    error_data: { details: `${token}${token}` }, fbtrace_id: `${token}-${token}`,
  } });
  const client = createClient({ accessToken: token, phoneNumberId: fake.phoneNumberId, fetchImpl: answer(401, body) });
  await assert.rejects(client.send(P.text(TO, 'Hi')), (e) => {
    assert.equal(e.title, 'bad [removed] and [removed], also [removed]');
    assert.equal(e.details, '[removed][removed]');
    for (const field of [e.title, e.details, e.trace, e.message]) {
      assert.ok(!String(field).toLowerCase().includes(token.toLowerCase()), `the token is in ${field}`);
    }
    return true;
  });
});

// ─── no answer, or an unclear one ───────────────────────────────────────────

test('a send that got no answer may have gone through: it is not worth a blind second try', async () => {
  const { fake, client } = setup();
  fake.breakNetworkOnce('TypeError');
  await fails(client.send(P.text(TO, 'Hi', { opaque: 'out-7' })), 'network', { retryable: false, ambiguous: true, trackable: true });
  fake.breakNetworkOnce('TypeError');
  await fails(client.send(P.text(TO, 'Hi')), 'network', { ambiguous: true, trackable: false });
  // The very next call works: nothing is left broken.
  assert.match((await client.send(P.text(TO, 'Hi'))).id, /^wamid\./);
});

test('a lost answer is found again by the callback data on the delivery report', async () => {
  const { fake, client } = setup();
  fake.inbound.text(SAMPLE, 'Hi');
  fake.loseAnswerOnce();
  await fails(client.send(P.text(TO, 'Your request is confirmed.', { opaque: 'out-41' })), 'network', { ambiguous: true, retryable: false, trackable: true });
  // Meta took it all the same. A blind second send would have reached the customer twice.
  assert.equal(fake.sent.length, 1);
  const reports = fake.deliveryReports().flatMap((b) => W.parse(b).events);
  assert.deepEqual(reports.map((e) => [e.status, e.opaque]), [['sent', 'out-41'], ['delivered', 'out-41']]);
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
    assert.equal(e.retryable, false);
    assert.equal(e.title, 'no answer from Meta within 1 s');
    assert.ok(!everything(e).includes(fake.accessToken), 'the token is in the time-out error');
    return true;
  });
  // The limit that was asked for is the one that is kept ...
  const patient = createClient({ accessToken: fake.accessToken, phoneNumberId: fake.phoneNumberId, fetchImpl: never, timeoutMs: 150 });
  const started = Date.now();
  await assert.rejects(patient.send(P.text(TO, 'Hi')), { kind: 'network' });
  const waited = Date.now() - started;
  assert.ok(waited >= 140 && waited < 2000, `waited ${waited} ms for a limit of 150`);
  // ... and the one that is named, in whole seconds and never as zero.
  const atOnce = async () => { const e = new Error('aborted'); e.name = 'TimeoutError'; throw e; };
  for (const [timeoutMs, said] of [[2600, 'within 3 s'], [15000, 'within 15 s'], [400, 'within 1 s'], [undefined, 'within 15 s'], [Infinity, 'within 15 s'], [1e12, 'within 600 s']]) {
    const named = createClient({ accessToken: fake.accessToken, phoneNumberId: fake.phoneNumberId, fetchImpl: atOnce, timeoutMs });
    await assert.rejects(named.send(P.text(TO, 'Hi')), { title: `no answer from Meta ${said}` });
  }
  // An AbortError is the same silence under another name.
  const aborted = async () => { const e = new Error('aborted'); e.name = 'AbortError'; throw e; };
  await fails(createClient({ accessToken: fake.accessToken, phoneNumberId: fake.phoneNumberId, fetchImpl: aborted }).send(P.text(TO, 'Hi')), 'network', { ambiguous: true, title: 'no answer from Meta within 15 s' });
  // The same silence on a call that changes nothing is simply worth another try.
  await fails(client.numberState(), 'network', { ambiguous: false, retryable: true });
});

test('an answer whose body cannot be read in time is treated as no answer', async () => {
  const fake = createFakeMeta();
  const cutOff = async () => ({ ok: false, status: 500, async text() { const e = new Error('aborted'); e.name = 'TimeoutError'; throw e; } });
  const client = createClient({ accessToken: fake.accessToken, phoneNumberId: fake.phoneNumberId, fetchImpl: cutOff });
  await fails(client.send(P.text(TO, 'Hi')), 'network', { ambiguous: true, retryable: false });
});

test('an answer that is not Meta\'s own verdict is judged by its status', async () => {
  const fake = createFakeMeta();
  const mk = (status, text = '<html>Bad Gateway</html>') => createClient({ accessToken: fake.accessToken, phoneNumberId: fake.phoneNumberId, fetchImpl: answer(status, text) });
  // A gateway's 5xx says nothing about whether Meta took the message.
  await fails(mk(502).send(P.text(TO, 'Hi')), 'transient', { status: 502, ambiguous: true, retryable: false });
  await fails(mk(504).send(P.text(TO, 'Hi')), 'transient', { status: 504, ambiguous: true, retryable: false });
  // The same 5xx on a call that changes nothing is worth another try.
  await fails(mk(502).numberState(), 'transient', { ambiguous: false, retryable: true });
  await fails(mk(502).uploadMedia(jpeg()), 'transient', { ambiguous: false, retryable: true });
  // Below 500 the request was refused before it could be taken.
  await fails(mk(429).send(P.text(TO, 'Hi')), 'rate', { retryable: true, ambiguous: false });
  await fails(mk(403).send(P.text(TO, 'Hi')), 'auth', { retryable: false, ambiguous: false });
  await fails(mk(404).send(P.text(TO, 'Hi')), 'bad_request', { retryable: false, ambiguous: false });
  // 200 that cannot be read, or with no message id: Meta may have taken it.
  await fails(mk(200).send(P.text(TO, 'Hi')), 'bad_response', { ambiguous: true, retryable: false, status: 200 });
  await fails(mk(200, '[]').send(P.text(TO, 'Hi')), 'bad_response', { ambiguous: true });
  await fails(mk(200, 'null').send(P.text(TO, 'Hi')), 'bad_response', { ambiguous: true });
  await fails(mk(200, '{"messages":[{}]}').send(P.text(TO, 'Hi')), 'bad_response', { ambiguous: true });
  await fails(mk(200, '{"messages":[{"id":{"a":1}}]}').send(P.text(TO, 'Hi')), 'bad_response', { ambiguous: true });
  // The message is the FIRST entry: an answer in another shape is not searched for an id.
  await fails(mk(200, '{"messages":[null,{"id":"wamid.second"}]}').send(P.text(TO, 'Hi')), 'bad_response', { ambiguous: true });
});

test('Meta\'s own verdict stands whatever the status: an error on 200 is a failure, a coded 500 is not ambiguous', async () => {
  const fake = createFakeMeta();
  const mk = (status, body) => createClient({ accessToken: fake.accessToken, phoneNumberId: fake.phoneNumberId, fetchImpl: answer(status, JSON.stringify(body)) });
  await fails(mk(200, { error: { code: 131047, message: '(#131047) Re-engagement message' } }).send(P.text(TO, 'Hi')), 'window_closed', { code: 131047, retryable: false, ambiguous: false });
  await fails(mk(200, { error: { code: 131056 }, messages: [{ id: 'wamid.X' }] }).send(P.text(TO, 'Hi')), 'pair_rate', { retryable: true });
  await fails(mk(500, { error: { code: 131016, message: 'Service unavailable' } }).send(P.text(TO, 'Hi')), 'transient', { code: 131016, retryable: true, ambiguous: false });
  await fails(mk(500, { error: { code: 2, message: 'Service temporarily unavailable' } }).send(P.text(TO, 'Hi')), 'transient', { code: 2, retryable: true, ambiguous: false });
  // An error object with no code is still Meta's refusal, named by the status.
  await fails(mk(400, { error: { message: 'Unsupported post request' } }).send(P.text(TO, 'Hi')), 'bad_request', { code: null, ambiguous: false });
});

test('a 5xx that names none of Meta\'s codes is no verdict: the call may have gone through', async () => {
  const fake = createFakeMeta();
  const mk = (status, body) => createClient({ accessToken: fake.accessToken, phoneNumberId: fake.phoneNumberId, fetchImpl: answer(status, JSON.stringify(body)) });
  const codeless = [
    [502, { error: { code: 'UPSTREAM_TIMEOUT', message: 'upstream request timeout' } }],
    [500, { error: { message: 'An unexpected error has occurred.' } }],
    [503, { error: { code: null, message: 'x' } }],
  ];
  for (const [status, body] of codeless) {
    await fails(mk(status, body).send(P.text(TO, 'Hi')), 'transient', { code: null, ambiguous: true, retryable: false });
    await fails(mk(status, body).register('123456'), 'transient', { code: null, ambiguous: true, retryable: false });
    // On a call that changes nothing the same answer is simply worth another try.
    await fails(mk(status, body).numberState(), 'transient', { ambiguous: false, retryable: true });
  }
});

test('Meta\'s code is a whole number or digits; anything else is no code, and only a WaApiError ever comes out', async () => {
  const fake = createFakeMeta();
  const mk = (body) => createClient({ accessToken: fake.accessToken, phoneNumberId: fake.phoneNumberId, fetchImpl: answer(400, body) });
  for (const code of ['null', '""', '" "', '[]', '[190]', 'true', '"0x10"', '190.5', '-1', '"1e3"', '{"toString":1}', '{}', '1e400']) {
    await fails(mk(`{"error":{"code":${code},"message":"x"}}`).send(P.text(TO, 'Hi')), 'bad_request', { code: null, status: 400 });
    await fails(mk(`{"error":{"code":${code},"message":"x"}}`).register('123456'), 'bad_request', { code: null });
  }
  for (const [code, kind, n] of [['190', 'auth', 190], ['"190"', 'auth', 190], ['" 190 "', 'auth', 190], ['0', 'auth', 0], ['131056', 'pair_rate', 131056]]) {
    await fails(mk(`{"error":{"code":${code}}}`).send(P.text(TO, 'Hi')), kind, { code: n });
  }
  // Odd shapes around the code: still a WaApiError, named by the status.
  for (const body of ['{"error":[]}', '{"error":[{"code":190}]}', '{"error":"x"}', '{"error":{"message":{"toString":1},"code":131056,"error_data":"x","fbtrace_id":{}}}']) {
    await assert.rejects(mk(body).send(P.text(TO, 'Hi')), (e) => e instanceof WaApiError, body);
  }
  // A name that every object carries is not one of Meta's codes.
  assert.equal(kindOf('toString', 400), 'unknown');
  assert.equal(kindOf('constructor'), 'unknown');
});

test('a connection that was never made sent nothing: worth another try, on a send too', async () => {
  const fake = createFakeMeta();
  const failing = (code, where) => async () => {
    const e = new TypeError('fetch failed');
    if (where === 'cause') { e.cause = new Error(`connect ${code}`); e.cause.code = code; } else if (where === 'self') e.code = code;
    throw e;
  };
  const mk = (fetchImpl) => createClient({ accessToken: fake.accessToken, phoneNumberId: fake.phoneNumberId, fetchImpl });
  for (const code of ['ENOTFOUND', 'EAI_AGAIN', 'ECONNREFUSED', 'EHOSTUNREACH', 'ENETUNREACH', 'UND_ERR_CONNECT_TIMEOUT']) {
    for (const where of ['cause', 'self']) {
      await fails(mk(failing(code, where)).send(P.text(TO, 'Hi')), 'network', { retryable: true, ambiguous: false, title: 'could not connect to Meta; nothing was sent' });
      await fails(mk(failing(code, where)).register('123456'), 'network', { retryable: true, ambiguous: false });
    }
  }
  // A connection that broke later may have carried the message: not worth a blind second try.
  for (const code of ['ECONNRESET', 'EPIPE', 'ETIMEDOUT', 'UND_ERR_SOCKET', 'UND_ERR_HEADERS_TIMEOUT', 'UND_ERR_BODY_TIMEOUT', 'enotfound', '', undefined]) {
    await fails(mk(failing(code, 'cause')).send(P.text(TO, 'Hi')), 'network', { retryable: false, ambiguous: true, title: 'could not reach Meta' });
    await fails(mk(failing(code, 'cause')).numberState(), 'network', { retryable: true, ambiguous: false });
  }
  // A cause that is not an object, or a code that is not text, changes nothing.
  for (const cause of ['ENOTFOUND', 42, null, { code: 7 }, { code: ['ENOTFOUND'] }]) {
    const odd = async () => { const e = new TypeError('fetch failed'); e.cause = cause; throw e; };
    await fails(mk(odd).send(P.text(TO, 'Hi')), 'network', { ambiguous: true });
  }
  // A time-out that names such a code is still a time-out: the connection may have been made.
  const timedOut = async () => { const e = new Error('aborted'); e.name = 'TimeoutError'; e.cause = { code: 'ECONNREFUSED' }; throw e; };
  await fails(mk(timedOut).send(P.text(TO, 'Hi')), 'network', { ambiguous: true, retryable: false });
});

test('a message that cannot be written out is refused before anything is sent', async () => {
  const { fake, client } = setup();
  const token = fake.accessToken;
  const circular = P.text(TO, 'Hi'); circular.self = circular;
  const big = P.text(TO, 'Hi'); big.n = 10n;
  const telling = P.text(TO, 'Hi'); telling.toJSON = () => { throw new Error(`boom ${token}`); };
  const nothing = P.text(TO, 'Hi'); nothing.toJSON = () => undefined;
  for (const payload of [circular, big, telling, nothing]) {
    await assert.rejects(client.send(payload), (e) => {
      assert.ok(e instanceof WaApiError);
      assert.equal(e.kind, 'bad_request');
      assert.equal(e.retryable, false);
      assert.equal(e.ambiguous, false);
      assert.ok(!everything(e).includes(token));
      return true;
    });
  }
  assert.equal(fake.calls.length, 0, 'nothing was called');
});

test('a secret repeated in another form is cut out too: another letter case, a piece of it, twice, a PIN spaced out', async () => {
  const token = 'EAAJB-SECRET-TOKEN-0123456789';
  const said = async (message, details, call = (c) => c.send(P.text(TO, 'Hi'))) => {
    const client = createClient({
      accessToken: token, phoneNumberId: '106540352242922',
      fetchImpl: answer(400, JSON.stringify({ error: { message, code: 100, error_data: { details } } })),
    });
    let caught;
    try { await call(client); } catch (e) { caught = e; }
    assert.ok(caught instanceof WaApiError);
    return caught;
  };
  const clean = (e, why) => {
    const all = everything(e).toLowerCase();
    assert.ok(!all.includes('secret'), `${why}: ${e.title} | ${e.details}`);
    assert.ok(!all.includes('0123456789'), why);
  };
  clean(await said(`bad token ${token} and once more ${token}`, `${token}${token}`), 'twice');
  clean(await said(`bad token ${token.toLowerCase()}`, token.toUpperCase()), 'another letter case');
  clean(await said(`Malformed access token ${token.slice(0, 20)}...`, `ends in ...${token.slice(-14)}`), 'a piece of it');
  clean(await said(`token="${token.slice(3, 17)}"`, `[${token.slice(10)}]`), 'a piece in quotes or brackets');
  // The words around a secret stay readable.
  assert.equal((await said(`Malformed access token ${token.slice(0, 20)}... was sent`, '')).title, 'Malformed access token [removed] was sent');
  assert.equal((await said('(#100) Invalid parameter', 'to must be a number')).title, '(#100) Invalid parameter');
  // An error with no words of its own is named by its status, never left blank.
  assert.equal((await said(undefined, '')).title, 'HTTP 400');
  assert.equal((await said('', '')).title, 'HTTP 400');
  assert.equal((await said(42, '')).title, 'HTTP 400');
  // The PIN: as it is, twice, and with something between its digits.
  const pin = '482915';
  for (const text of [`pin ${pin} rejected, ${pin} again`, 'pin 4 8 2 9 1 5 rejected', 'pin 48-29-15', 'pin 482 915', 'PIN: 4.8.2.9.1.5',
    'pin 4 - 8 - 2 - 9 - 1 - 5', 'pin 4 8 2 9 1 5 and once more 4-8-2-9-1-5']) {
    const e = await said(text, text, (c) => c.register(pin));
    assert.ok(!/4\D{0,3}8\D{0,3}2\D{0,3}9\D{0,3}1\D{0,3}5/.test(everything(e)), `${text} -> ${e.title}`);
    assert.match(e.title, /\[removed\]/);
  }
  // Another number that merely contains other digits is left alone.
  assert.equal((await said('error 4829150 at 12:30', '', (c) => c.register('111111'))).title, 'error 4829150 at 12:30');
  // A PIN is a secret of the register call only.
  assert.equal((await said('code 482915', '')).title, 'code 482915');
});

test('kindOf and the pair back-off follow Meta\'s pages', () => {
  assert.equal(kindOf(131056, 400), 'pair_rate');
  assert.equal(kindOf(2, 400), 'transient');
  assert.equal(kindOf(2, undefined), 'transient');
  assert.equal(kindOf(null, 500), 'transient');
  assert.equal(kindOf(null, 401), 'auth');
  assert.equal(kindOf(null, 400), 'bad_request');
  assert.equal(kindOf(123456, 400), 'unknown');
  // Meta: "retry after 4^X seconds ... until successful". Five waits, then give up.
  const waits = [0, 1, 2, 3, 4].map(pairBackoffMs);
  assert.deepEqual(waits, [1000, 4000, 16000, 64000, 256000]);
  assert.deepEqual([5, 6, -1, 'x', NaN].map(pairBackoffMs), [null, null, null, null, null]);
  // A count given as text or with a fraction is the whole count below it.
  assert.deepEqual(['2', 0.9, 1.9, 4.99, -0.5].map(pairBackoffMs), [16000, 1000, 4000, 256000, null]);
  // One of Meta's codes says more than the HTTP status beside it.
  assert.equal(kindOf(131056, 429), 'pair_rate');
  assert.equal(kindOf(190, 429), 'auth');
  assert.equal(kindOf(131047, 500), 'window_closed');
  assert.equal(kindOf(null, 429), 'rate');
  assert.equal(kindOf(123456, 429), 'rate');
  assert.equal(kindOf(null, 403), 'auth');
  assert.equal(kindOf(null, 503), 'transient');
  assert.equal(kindOf(null, 499), 'bad_request');
  // A full burst of 45 is paid back at one per 6 seconds: the waits must outlast it.
  assert.ok(waits.reduce((a, b) => a + b, 0) >= 45 * 6000);
});

// ─── read receipts ──────────────────────────────────────────────────────────

test('a received message can be marked read; an unknown id cannot', async () => {
  const { fake, client } = setup();
  const body = fake.inbound.text(SAMPLE, 'Hi');
  const id = body.entry[0].changes[0].value.messages[0].id;
  assert.equal(await client.markRead(P.markRead(id, { typing: true })), true);
  await fails(client.markRead(P.markRead('wamid.NOT-RECEIVED')), 'bad_request', { code: 131009 });
  assert.equal(fake.sent.length, 0, 'a read receipt is not a message');
  // "Done" is Meta's own word for it, nothing less.
  const said = (text) => createClient({ accessToken: fake.accessToken, phoneNumberId: fake.phoneNumberId, fetchImpl: answer(200, text) });
  assert.equal(await said('{"success":true}').markRead(P.markRead(id)), true);
  for (const text of ['{"success":false}', '{}', '{"success":"true"}', '{"success":1}']) {
    assert.equal(await said(text).markRead(P.markRead(id)), false, text);
  }
  // A receipt that got no answer is simply worth another try: a second one does no harm.
  fake.breakNetworkOnce();
  await fails(client.markRead(P.markRead(id)), 'network', { retryable: true, ambiguous: false, trackable: null });
  fake.loseAnswerOnce();
  assert.equal(await client.markRead(P.markRead(id)), true, 'a lost answer is staged for a message, never for a receipt');
  await fails(client.send(P.text(TO, 'Hi')), 'network', { ambiguous: true });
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
  // Thirty days to the millisecond, and not one more.
  fake.now += 24 * 3600 * 1000;
  await client.send(P.image(TO, { id }));
  fake.now += 1;
  await fails(client.send(P.image(TO, { id })), 'media', { code: 131053 });
  fake.now += 24 * 3600 * 1000;
  await fails(client.send(P.image(TO, { id })), 'media', { code: 131053 });
});

test('an upload carries the file as Meta wants it, and only Meta\'s own id counts as done', async () => {
  const { fake, client } = setup();
  // What goes over the wire: the product, the type, and the file with its type and name.
  let form = null;
  const spy = async (url, init) => { form = init.body; return fake.fetch(url, init); };
  const spied = createClient({ accessToken: fake.accessToken, phoneNumberId: fake.phoneNumberId, fetchImpl: spy });
  await spied.uploadMedia({ bytes: Buffer.from('%PDF-1.4'), mime: 'application/pdf', filename: 'order.pdf' });
  assert.equal(form.get('messaging_product'), 'whatsapp');
  assert.equal(form.get('type'), 'application/pdf');
  assert.equal(form.get('file').type, 'application/pdf');
  assert.equal(form.get('file').name, 'order.pdf');
  assert.equal(form.get('file').size, 8);
  await spied.uploadMedia({ bytes: Buffer.from('x'), mime: 'text/plain' });
  assert.equal(form.get('file').name, 'file', 'a file with no name still has one');
  // A file may be far larger than a picture.
  const six = 6 * 1024 * 1024;
  assert.ok((await client.uploadMedia({ bytes: Buffer.alloc(six, 1), mime: 'application/pdf' })).id);
  await fails(client.uploadMedia({ bytes: Buffer.alloc(six, 1), mime: 'image/png' }), 'media');
  assert.ok((await client.uploadMedia({ bytes: Buffer.alloc(10, 1), mime: 'image/webp' })).id, 'a static WebP is a picture');
  // An answer without Meta's id is no upload; a repeat does no harm, but this answer will not improve.
  const said = (text) => createClient({ accessToken: fake.accessToken, phoneNumberId: fake.phoneNumberId, fetchImpl: answer(200, text) });
  for (const text of ['{}', '{"id":""}', '{"id":123}', '{"id":["1"]}', '{"id":null}', '[]']) {
    await fails(said(text).uploadMedia(jpeg()), 'bad_response', { retryable: false, ambiguous: false, trackable: null });
  }
  assert.deepEqual(await said('{"id":"900001"}').uploadMedia(jpeg()), { id: '900001' });
});

test('a file Meta would refuse never leaves the bot', async () => {
  const { fake, client } = setup();
  const before = fake.calls.length;
  await fails(client.uploadMedia({ bytes: Buffer.alloc(10), mime: 'image/gif' }), 'media');
  await fails(client.uploadMedia({ bytes: Buffer.alloc(10), mime: { toString: () => 'image/jpeg' } }), 'media');
  await fails(client.uploadMedia({ bytes: Buffer.alloc(0), mime: 'image/jpeg' }), 'media');
  await fails(client.uploadMedia({ bytes: 'not bytes', mime: 'image/jpeg' }), 'media');
  await fails(client.uploadMedia({ bytes: Buffer.alloc(5 * 1024 * 1024 + 1), mime: 'image/jpeg' }), 'media');
  await fails(client.uploadMedia(null), 'media');
  assert.equal(fake.calls.length, before, 'no call was made');
  // Exactly at the limit goes through.
  assert.ok((await client.uploadMedia({ bytes: Buffer.alloc(5 * 1024 * 1024), mime: 'image/png' })).id);
  assert.ok((await client.uploadMedia({ bytes: Buffer.alloc(10), mime: ' IMAGE/JPEG ' })).id);
});

test('a picture as a file: the bot refuses it by name; Meta would take it and call it unsupported', async () => {
  const { fake, client } = setup();
  const { id } = await client.uploadMedia(jpeg());
  assert.throws(() => P.document(TO, { id, filename: 'shade.jpg' }), { code: 'WA_PAYLOAD', field: 'file' });
  // With a misleading name it gets past the builder, and Meta accepts it.
  // The stand-in marks the record so a later test can see it happened.
  await client.send(P.document(TO, { id, filename: 'shade.pdf' }));
  assert.match(fake.lastSent().unsupported, /image\/jpeg sent as document/);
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
  // A PIN pasted with a space or a new line around it is the same PIN.
  const again = setup({ registered: false });
  assert.equal(await again.client.register(' 212834\n'), true);
  assert.equal(again.fake.pin, '212834');
});

test('a PIN that is not six digits is refused before any call, and never echoed', async () => {
  const { fake, client } = setup({ registered: false });
  for (const pin of ['12345', '1234567', '12a456', '', null, 123456, { toString: () => '123456' }]) {
    await assert.rejects(client.register(pin), (e) => {
      assert.equal(e.kind, 'registration');
      if (typeof pin === 'string' && pin) assert.ok(!everything(e).includes(pin));
      return true;
    });
  }
  assert.equal(fake.calls.length, 0);
});

test('a wrong PIN is a registration failure under either of Meta\'s codes, and the PIN is in no error', async () => {
  const { fake, client } = setup({ registered: false, pin: '212834' });
  await assert.rejects(client.register('999999'), (e) => {
    assert.equal(e.kind, 'registration');
    assert.equal(e.code, 133005);
    assert.ok(!everything(e).includes('999999'));
    return true;
  });
  // Meta's page gives 131031 for a restricted account AND for a PIN it could not match.
  const coded = createClient({
    accessToken: fake.accessToken, phoneNumberId: fake.phoneNumberId,
    fetchImpl: answer(400, JSON.stringify({ error: { code: 131031, message: '(#131031) Business Account locked', error_data: { details: 'the two-step pin included in the request is incorrect' } } })),
  });
  await assert.rejects(coded.register('999999'), (e) => {
    assert.equal(e.kind, 'registration');
    assert.equal(e.code, 131031);
    assert.match(e.title, /PIN/);
    assert.ok(!everything(e).includes('999999'));
    return true;
  });
  // On a send the same code keeps its other meaning.
  await fails(coded.send(P.text(TO, 'Hi')), 'restricted', { code: 131031 });
});

test('a register call that got no answer may have set the PIN: look before trying again', async () => {
  const { fake, client } = setup({ registered: false });
  fake.loseAnswerOnce();
  await fails(client.register('212834'), 'network', { ambiguous: true, retryable: false });
  // Meta allows 10 tries in 72 hours. The number's state settles it without spending one.
  assert.equal((await client.numberState()).status, 'CONNECTED');
  const unread = createClient({ accessToken: fake.accessToken, phoneNumberId: fake.phoneNumberId, fetchImpl: answer(200, '<html>ok</html>') });
  await fails(unread.register('212834'), 'bad_response', { ambiguous: true, retryable: false });
  const unsure = createClient({ accessToken: fake.accessToken, phoneNumberId: fake.phoneNumberId, fetchImpl: answer(200, '{"success":false}') });
  await fails(unsure.register('212834'), 'bad_response', { ambiguous: true });
});

test('the number\'s state is still read when Meta withholds the name status', async () => {
  const { fake, client } = setup();
  fake.nameStatusUnavailable = true;
  const state = await client.numberState();
  assert.equal(state.status, 'CONNECTED');
  assert.equal(state.nameStatus, '');
  assert.equal(fake.calls.length, 2, 'asked once with the field, once without');
});

test('an answer about the number that cannot be read is an error, not six blanks', async () => {
  const fake = createFakeMeta();
  const unread = createClient({ accessToken: fake.accessToken, phoneNumberId: fake.phoneNumberId, fetchImpl: answer(200, '<html>ok</html>') });
  await fails(unread.numberState(), 'bad_response', { ambiguous: false });
  const odd = createClient({ accessToken: fake.accessToken, phoneNumberId: fake.phoneNumberId, fetchImpl: answer(200, '{"status":{"a":1},"verified_name":7}') });
  assert.deepEqual(await odd.numberState(), { number: '', name: '', status: '', nameStatus: '', codeStatus: '', quality: '' });
  // A list is not an answer about the number, for any call.
  const list = createClient({ accessToken: fake.accessToken, phoneNumberId: fake.phoneNumberId, fetchImpl: answer(200, '[]') });
  await fails(list.numberState(), 'bad_response', { ambiguous: false, retryable: false });
  await fails(list.uploadMedia(jpeg()), 'bad_response', { ambiguous: false });
  await fails(list.register('123456'), 'bad_response', { ambiguous: true });
  await fails(list.markRead(P.markRead('wamid.1')), 'bad_response', { ambiguous: false });
  // Only a refusal of the name-status field is tried again without it; any other failure is not.
  let calls = 0;
  const refusing = (status, body) => async () => { calls += 1; return { ok: false, status, async text() { return JSON.stringify(body); } }; };
  const mk = (fetchImpl) => createClient({ accessToken: fake.accessToken, phoneNumberId: fake.phoneNumberId, fetchImpl });
  await fails(mk(refusing(401, { error: { code: 190 } })).numberState(), 'auth');
  assert.equal(calls, 1, 'an auth failure is not tried a second time');
  calls = 0;
  await fails(mk(refusing(500, { error: { code: 131016 } })).numberState(), 'transient');
  assert.equal(calls, 1);
  calls = 0;
  await fails(mk(refusing(400, { error: { code: 100 } })).numberState(), 'bad_request');
  assert.equal(calls, 2, 'a bad request is tried once more, without the field');
});

test('an answer that names an error it cannot spell out is no yes', async () => {
  const fake = createFakeMeta();
  const mk = (text) => createClient({ accessToken: fake.accessToken, phoneNumberId: fake.phoneNumberId, fetchImpl: answer(200, text) });
  for (const error of ['"x"', '["x"]', 'true', '7']) {
    const text = `{"error":${error},"messages":[{"id":"wamid.A"}],"success":true,"id":"1"}`;
    await fails(mk(text).send(P.text(TO, 'Hi')), 'bad_response', { ambiguous: true, retryable: false });
    await fails(mk(text).register('123456'), 'bad_response', { ambiguous: true });
    await fails(mk(text).uploadMedia(jpeg()), 'bad_response', { ambiguous: false, retryable: false });
  }
  // Nothing in the `error` slot is no error.
  for (const error of ['null', 'false', '0', '""']) {
    assert.equal((await mk(`{"error":${error},"messages":[{"id":"wamid.A"}]}`).send(P.text(TO, 'Hi'))).id, 'wamid.A');
  }
});

test('what an error says of itself: its words, and whether a failed send can be traced', async () => {
  const fake = createFakeMeta();
  const mk = (status, body) => createClient({ accessToken: fake.accessToken, phoneNumberId: fake.phoneNumberId, fetchImpl: answer(status, JSON.stringify(body)) });
  const caught = async (promise) => { try { await promise; } catch (e) { return e; } return null; };
  const titled = await caught(mk(401, { error: { code: 190, message: 'Invalid OAuth access token', error_data: { details: 'D' } } }).numberState());
  assert.equal(titled.message, 'WhatsApp call failed (auth 190): Invalid OAuth access token');
  assert.equal(titled.name, 'WaApiError');
  assert.equal(titled.trackable, null, 'only a send can be traced');
  const detailed = new WaApiError({ kind: 'media', details: 'only details' });
  assert.equal(detailed.message, 'WhatsApp call failed (media): only details');
  assert.equal(new WaApiError({ kind: 'network' }).message, 'WhatsApp call failed (network): network');
  assert.equal(new WaApiError({ kind: 'auth', code: 0 }).message, 'WhatsApp call failed (auth 0): auth');
  const bare = await caught(mk(404, {}).numberState());
  assert.equal(bare.message, 'WhatsApp call failed (bad_request): HTTP 404');
  assert.deepEqual([bare.code, bare.status, bare.title, bare.details, bare.trace], [null, 404, 'HTTP 404', '', '']);
  // An accepted call with no message id: possibly sent, and traceable only with callback data.
  const noId = mk(200, { messages: [] });
  assert.equal((await caught(noId.send(P.text(TO, 'Hi', { opaque: 'out-9' })))).trackable, true);
  assert.equal((await caught(noId.send(P.text(TO, 'Hi')))).trackable, false);
  assert.equal((await caught(mk(400, { error: { code: 100 } }).send(P.text(TO, 'Hi', { opaque: 'out-9' })))).trackable, true);
  // An answer that cannot be read is not worth a second try of the same call.
  assert.equal(new WaApiError({ kind: 'bad_response' }).retryable, false);
  assert.equal(new WaApiError({ kind: 'transient' }).retryable, true);
  assert.equal(new WaApiError({ kind: 'transient', ambiguous: true }).retryable, false);
  for (const kind of ['auth', 'restricted', 'payment', 'not_registered', 'template', 'media', 'bad_request', 'registration', 'window_closed', 'undeliverable', 'not_configured', 'unknown']) {
    assert.equal(new WaApiError({ kind }).retryable, false, kind);
  }
});

test('nothing in this file reached for the real network, but for the one test that shows the guard', () => {
  assert.equal(noNetwork.uses(), USED_THE_GUARD_ON_PURPOSE);
});
