'use strict';

/**
 * WA-1 — the message bodies sent to Meta.
 *
 * Two promises are pinned here:
 *   - display text is CUT to Meta's limit (a cut label beats no answer);
 *   - structure is REFUSED (a 4th button, an 11th row, a clash of ids, two
 *     choices that read the same, an address that is not plainly a phone
 *     number or one of Meta's ids), because repairing it would hide a design,
 *     mis-route a tap or write to a stranger.
 * The shapes are compared with Meta's own examples, field for field.
 *
 * Every name and number here is made up.
 */

const noNetwork = require('../../../helpers/noNetwork');
const test = require('node:test');
const assert = require('node:assert/strict');

const P = require('../../../../src/services/whatsapp/payloads');

const TO = '+2348000000001';
const USER = 'NG.7Qm2x9Lk41Zt8Rb0';
const refuses = (fn, field) => assert.throws(fn, (e) => {
  assert.equal(e.code, 'WA_PAYLOAD');
  if (field) assert.equal(e.field, field);
  return true;
});

// ─── who it goes to ─────────────────────────────────────────────────────────

test('a number as a person wrote it is sent with its plus sign and country code', () => {
  assert.deepEqual(P.recipientOf('+234 800 000 0001'), { to: TO });
  assert.deepEqual(P.recipientOf('+234 (800) 000-0001'), { to: TO });
  assert.deepEqual(P.recipientOf({ phone: '+234-800-000-0001' }), { to: TO });
  assert.deepEqual(P.recipientOf('  +2348000000001\n'), { to: TO });
  assert.deepEqual(P.recipientOf('+1 (631) 555-1234'), { to: '+16315551234' });
  assert.deepEqual(P.recipientOf('+(234) 800 000 0001'), { to: TO });
  assert.deepEqual(P.recipientOf('+ 234 800 000 0001'), { to: TO });
  assert.deepEqual(P.recipientOf('+234 (800) (000) 0001'), { to: TO });
  // 8 to 15 digits, as numbers are.
  assert.deepEqual(P.recipientOf('+12345678'), { to: '+12345678' });
  assert.deepEqual(P.recipientOf('+123456789012345'), { to: '+123456789012345' });
  refuses(() => P.recipientOf('+1234567'), 'to');
  refuses(() => P.recipientOf('+1234567890123456'), 'to');
});

test('digits without a plus sign are taken only when the caller names them as Meta\'s own', () => {
  // The form of `wa_id` on every webhook: digits, country code included.
  assert.deepEqual(P.recipientOf({ waId: '2348000000001' }), { to: TO });
  assert.deepEqual(P.recipientOf({ waId: ' 2348000000001 ' }), { to: TO });
  assert.deepEqual(P.recipientOf({ waId: 2348000000001 }), { to: TO });
  assert.deepEqual(P.recipientOf({ waId: '12345678' }), { to: '+12345678' });
  assert.deepEqual(P.recipientOf({ waId: '123456789012345' }), { to: '+123456789012345' });
  // Meta's digits are digits and nothing else.
  for (const odd of ['1234567', '1234567890123456', '08000000001', '+2348000000001', '234 800 000 0001', '234-800-000-0001', '(234)8000000001',
    '234800000000１', '2.34806E+12', 'NG.7Qm2x9Lk41Zt8Rb0', 2348000000001.5, -2348000000001, 0, 1e21, true, {}, ['2348000000001']]) {
    refuses(() => P.recipientOf({ waId: odd }), 'to');
  }
  // The same digits with nothing said about them: where is their country code?
  // Meta's own example: (631) 555-1234 sent from an Indian number goes to +91 631 555 1234.
  for (const bare of ['2348000000001', '6315551234', '(631) 555-1234', '800 000 0001', 2348000000001, 8000000001]) {
    refuses(() => P.recipientOf(bare), 'to');
    refuses(() => P.recipientOf({ phone: bare }), 'to');
  }
  // A value that is not what it claims to be is refused, whatever stands beside it:
  // a wrong address is never swapped for the next one silently.
  refuses(() => P.recipientOf({ waId: 'not digits', phone: '+2348000000001' }), 'to');
  refuses(() => P.recipientOf({ waId: '0800', userId: USER }), 'to');
  refuses(() => P.recipientOf({ phone: '2348000000001', userId: USER }), 'to');
  // Each refusal says what is wrong, so the screen that asked can be put right.
  assert.throws(() => P.recipientOf('2348000000001'), /has no plus sign/);
  assert.throws(() => P.recipientOf('++2348000000001'), /plus sign in the wrong place/);
  assert.throws(() => P.recipientOf('+234+8000000001'), /plus sign in the wrong place/);
  assert.throws(() => P.recipientOf('+ (  ) 2348000000001'), /no country code after its plus sign|brackets/);
});

test('a number with a leading 0, or with a (0) in it, is refused', () => {
  refuses(() => P.recipientOf('08000000001'), 'to');
  refuses(() => P.recipientOf('+08000000001'), 'to');
  refuses(() => P.recipientOf('+0 800 000 0001'), 'to');
  // The 0 in brackets is dialled inside the country only; kept, it makes another number.
  refuses(() => P.recipientOf('+234 (0) 800 000 0001'), 'to');
  refuses(() => P.recipientOf('+234(0)8000000001'), 'to');
  refuses(() => P.recipientOf('+234 ( 0 ) 800 000 0001'), 'to');
  assert.deepEqual(P.recipientOf('+234 (800) 000 0001'), { to: TO }, 'other brackets are fine');
});

test('a value that is not plainly a phone number is refused, never repaired into one', () => {
  for (const odd of [
    '+234800000000１', // a digit from another script
    '+2348000000001/3',
    '+2.34806E+12',
    '+234.800.000.0001',
    '++2348000000001',
    '+2348000000001+',
    '+234+8000000001',
    'call +2348000000001',
    '+2348000000001 ext 5',
    '+',
    '+ ',
    '+()- ',
    '+-2348000000001',
    '+(234)-()800 000 0001',
    '+234 () 800 000 0001',
    '+234 ( ) 800 000 0001',
    '+234 (800 000 0001',
    '+234 800) 000 0001',
    '+)234(8000000001',
    '+234 ((800)) 000 0001',
    { phone: { toString: () => '+2348000000001' } },
    { phone: ['+2348000000001'] },
    { phone: true },
    { phone: 0, userId: USER },
    { phone: 2348000000001 },
  ]) refuses(() => P.recipientOf(odd), 'to');
});

test('one of Meta\'s ids is never taken for a phone number', () => {
  // A parent id from Meta's own page: its digits alone would be a valid number.
  assert.deepEqual(P.recipientOf('US.ENT.506847293015824'), { recipient: 'US.ENT.506847293015824' });
  assert.deepEqual(P.recipientOf('US.13491208655302741918'), { recipient: 'US.13491208655302741918' });
  assert.deepEqual(P.recipientOf(USER), { recipient: USER });
  assert.deepEqual(P.recipientOf(` ${USER}\n`), { recipient: USER });
  // The mistake a caller makes with a row that has no number: phone || id.
  const row = { phone: '', userId: 'US.ENT.506847293015824' };
  assert.deepEqual(P.text(row.phone || row.userId, 'Hello').recipient, 'US.ENT.506847293015824');
  assert.equal('to' in P.text(row.phone || row.userId, 'Hello'), false);
  // An id in a number's slot is a bug upstream and is refused.
  refuses(() => P.recipientOf({ phone: USER, userId: USER }), 'to');
  refuses(() => P.recipientOf({ waId: USER, userId: USER }), 'to');
});

test('a person with no phone number is addressed by Meta\'s id, in Meta\'s form only', () => {
  assert.deepEqual(P.recipientOf({ userId: USER }), { recipient: USER });
  assert.deepEqual(P.recipientOf({ phone: '', userId: USER }), { recipient: USER });
  assert.deepEqual(P.recipientOf({ waId: '', phone: null, userId: `  ${USER} ` }), { recipient: USER });
  // A cell with only white space in it holds nothing: the id stands.
  for (const blank of [' ', '\t\n', '\u00a0 ']) {
    assert.deepEqual(P.recipientOf({ phone: blank, userId: USER }), { recipient: USER });
    assert.deepEqual(P.recipientOf({ waId: blank, userId: USER }), { recipient: USER });
    assert.deepEqual(P.recipientOf({ waId: blank, phone: blank, userId: USER }), { recipient: USER });
    refuses(() => P.recipientOf({ waId: blank, phone: blank, userId: blank }), 'to');
  }
  // Anything else that is not a phone number is refused, even beside a good id.
  for (const odd of ['n/a', '-', '0800 000 0001', 'NG.abc']) {
    refuses(() => P.recipientOf({ phone: odd, userId: USER }), 'to');
    refuses(() => P.recipientOf({ waId: odd, userId: USER }), 'to');
  }
  // Meta's form: two capital letters, a period, 1 to 128 letters and digits; ENT. for a parent id.
  for (const odd of ['2348000000001', 'not an id', 'ng.abc', 'Ng.abc', 'NG.', 'NG.abc def', 'NG.abc-def', 'NG.abc.def', 'NGA.abc', 'N.abc', 'NGxabc', 'xNG.abc', 'NG.abcx\n.', `NG.${'a'.repeat(129)}`, 'NG.ENT.', 12345, true, { toString: () => USER }]) {
    refuses(() => P.recipientOf({ userId: odd }), 'to');
  }
  assert.deepEqual(P.recipientOf({ userId: `NG.${'a'.repeat(128)}` }), { recipient: `NG.${'a'.repeat(128)}` });
  assert.deepEqual(P.recipientOf({ userId: 'NG.a' }), { recipient: 'NG.a' });
  assert.deepEqual(P.recipientOf({ userId: 'NG.ENT.a' }), { recipient: 'NG.ENT.a' });
});

test('a number wins over the id when both are known, and Meta\'s own digits over a written number', () => {
  assert.deepEqual(P.recipientOf({ waId: '2348000000001', userId: USER }), { to: TO });
  assert.deepEqual(P.recipientOf({ phone: '+234 800 000 0001', userId: USER }), { to: TO });
  assert.deepEqual(P.recipientOf({ waId: '2348000000001', phone: '+234 800 000 0009', userId: USER }), { to: TO });
  assert.deepEqual(P.recipientOf({ waId: '', phone: '+234 800 000 0009', userId: USER }), { to: '+2348000000009' });
});

test('nobody to send to is refused, and the error names no number', () => {
  refuses(() => P.recipientOf(''), 'to');
  refuses(() => P.recipientOf('   '), 'to');
  refuses(() => P.recipientOf(null), 'to');
  refuses(() => P.recipientOf(undefined), 'to');
  refuses(() => P.recipientOf(false), 'to');
  refuses(() => P.recipientOf({}), 'to');
  refuses(() => P.recipientOf([]), 'to');
  refuses(() => P.recipientOf(['+2348000000001']), 'to');
  for (const input of ['08000000001', '+2348000000001/3', '(631) 555-1234', '+234 (0) 800 000 0001', { waId: '23480000000019999' }, { userId: 'ng.12345678' }]) {
    try { P.recipientOf(input); assert.fail('should refuse'); } catch (e) {
      assert.equal(e.code, 'WA_PAYLOAD');
      assert.ok(!/\d{4,}/.test(e.message), `no phone number in the error text: ${e.message}`);
    }
  }
});

// ─── text ───────────────────────────────────────────────────────────────────

test('a text message is Meta\'s shape', () => {
  assert.deepEqual(P.text(TO, 'Request sent. We will confirm your supply here.'), {
    messaging_product: 'whatsapp',
    recipient_type: 'individual',
    to: TO,
    type: 'text',
    text: { body: 'Request sent. We will confirm your supply here.' },
  });
});

test('a text keeps its new lines and is cut at 4,096 with a note', () => {
  const cuts = [];
  const out = P.text(TO, `line one\nline two\n${'x'.repeat(5000)}`, { cuts });
  assert.equal(out.text.body.length, 4096);
  assert.ok(out.text.body.startsWith('line one\nline two\n'));
  assert.ok(out.text.body.endsWith('…'));
  assert.deepEqual(cuts.map((c) => c.field), ['body']);
  assert.equal(cuts[0].max, 4096);
});

test('an empty text is refused', () => {
  refuses(() => P.text(TO, '   \n '), 'body');
  refuses(() => P.text(TO, false), 'body');
  refuses(() => P.text(TO, { toString: () => 'Hi' }), 'body');
});

test('the callback data rides the message, up to Meta\'s 512, and is never cut', () => {
  assert.equal(P.text(TO, 'Hi', { opaque: 'out-17' }).biz_opaque_callback_data, 'out-17');
  assert.equal(P.text(TO, 'Hi', { opaque: 'x'.repeat(512) }).biz_opaque_callback_data.length, 512);
  refuses(() => P.text(TO, 'Hi', { opaque: 'x'.repeat(513) }), 'opaque');
  assert.equal('biz_opaque_callback_data' in P.text(TO, 'Hi'), false);
  assert.equal(P.text(TO, 'Hi', { opaque: 41 }).biz_opaque_callback_data, '41');
  // It goes out exactly as given: the delivery report is matched on it, character for character.
  assert.equal(P.text(TO, 'Hi', { opaque: ' q:17 ' }).biz_opaque_callback_data, ' q:17 ');
  // Given in a form that cannot be sent it is refused, never quietly left out: it is the queue's
  // only way to find a delivery report after a lost answer.
  for (const odd of [{ outbox: 17 }, true, ['out-17'], 10n, NaN, () => 'out-17']) {
    refuses(() => P.text(TO, 'Hi', { opaque: odd }), 'opaque');
    refuses(() => P.template(TO, { name: 'n' }, { opaque: odd }), 'opaque');
  }
  for (const none of [undefined, null, '', '  ', false]) {
    assert.equal('biz_opaque_callback_data' in P.text(TO, 'Hi', { opaque: none }), false);
  }
});

// ─── picture and file ───────────────────────────────────────────────────────

test('a picture is sent by its uploaded id, with a caption', () => {
  assert.deepEqual(P.image(TO, { id: '1479537139650973', caption: '202/201' }), {
    messaging_product: 'whatsapp',
    recipient_type: 'individual',
    to: TO,
    type: 'image',
    image: { id: '1479537139650973', caption: '202/201' },
  });
});

test('a picture needs exactly one of id and link, and a link must be https', () => {
  refuses(() => P.image(TO, {}), 'picture');
  refuses(() => P.image(TO, { id: '1', link: 'https://x.test/a.jpg' }), 'picture');
  refuses(() => P.image(TO, { link: 'http://x.test/a.jpg' }), 'picture link');
  assert.deepEqual(P.image(TO, { link: 'https://x.test/a.jpg' }).image, { link: 'https://x.test/a.jpg' });
});

test('a caption is cut at 1,024, and no caption means none', () => {
  assert.equal(P.image(TO, { id: '1', caption: 'c'.repeat(2000) }).image.caption.length, 1024);
  for (const none of [false, null, undefined, '', '  ']) {
    assert.deepEqual(P.image(TO, { id: '1', caption: none }).image, { id: '1' });
  }
});

test('a file carries its name and caption', () => {
  assert.deepEqual(P.document(TO, { id: '1376223850470843', filename: 'order_abc123.pdf', caption: 'Your order confirmation (PDF)' }).document, {
    id: '1376223850470843',
    filename: 'order_abc123.pdf',
    caption: 'Your order confirmation (PDF)',
  });
  assert.deepEqual(P.document(TO, { id: '1', filename: false, caption: false }).document, { id: '1' });
  assert.equal(P.document(TO, { id: '1', caption: 'c'.repeat(2000) }).document.caption.length, 1024);
});

test('a picture is never sent as a file', () => {
  // Meta takes the call and then calls the result unsupported, so the bot refuses.
  for (const name of ['shade.jpg', 'Shade 3.JPEG', 'catalogue.png', 'page.webp']) {
    refuses(() => P.document(TO, { id: '1', filename: name }), 'file');
  }
  refuses(() => P.document(TO, { link: 'https://x.test/shade.jpg' }), 'file');
  // What follows a ? or a # is not the file: Meta itself advises a random query on a picture link.
  for (const link of [
    'https://x.test/p/k3J9xQ.jpg?v=2', 'https://x.test/p/k3J9xQ.jpg#full',
    'https://x.test/p/k3J9xQ.PNG?download=1', 'https://x.test/p/shade%2Ejpg', 'https://x.test/p/shade.jp%67?x=1',
  ]) {
    refuses(() => P.document(TO, { link }), 'file');
  }
  assert.equal(P.document(TO, { id: '1', filename: 'statement.pdf' }).document.filename, 'statement.pdf');
  // A PDF stays a PDF whatever its query mentions.
  assert.equal(P.document(TO, { link: 'https://x.test/statement.pdf?thumb=a.jpg' }).document.link, 'https://x.test/statement.pdf?thumb=a.jpg');
});

test('a picture ending is seen through trailing dots, and the less common endings count', () => {
  for (const name of ['shade.jpg.', 'shade.jpg. .', 'shade.jfif', 'shade.jpe', 'logo.svg', 'photo.avif', 'scan.TIFF', 'a.gif', 'a.bmp', 'a.heic', 'a.heif', 'a.tif']) {
    refuses(() => P.document(TO, { id: '1', filename: name }), 'file');
  }
  for (const name of ['jpg', 'jpg.pdf', 'pngs.pdf', 'a.jpgx', 'notes.txt', 'sheet.xlsx', 'a.pdf.']) {
    assert.equal(P.document(TO, { id: '1', filename: name }).document.filename, name);
  }
  // A fragment or a query that merely mentions a picture does not make a PDF one.
  assert.ok(P.document(TO, { link: 'https://x.test/a.pdf#page=2.png' }).document.link);
  assert.ok(P.document(TO, { link: 'https://x.test/a.pdf?next=b.jpg' }).document.link);
});

test('options given as nothing are no options, for every builder', () => {
  for (const none of [null, undefined, false, 0, '']) {
    assert.equal(P.text(TO, 'Hi', none).text.body, 'Hi');
    assert.equal('preview_url' in P.text(TO, 'Hi', none).text, false);
    assert.ok(P.image(TO, { link: 'https://x.test/a.jpg' }, none).image.link);
    assert.ok(P.document(TO, { id: '1' }, none).document.id);
    assert.ok(P.buttons(TO, { body: 'B', buttons: [{ id: 'a', title: 'A' }] }, none).interactive);
    assert.ok(P.list(TO, { body: 'B', button: 'Choose', rows: [{ id: 'a', title: 'A' }] }, none).interactive);
    assert.ok(P.linkButton(TO, { body: 'B', label: 'Open', url: 'https://x.test/1' }, none).interactive);
    assert.ok(P.contactRequest(TO, 'Share', none).interactive);
    assert.ok(P.template(TO, { name: 'n' }, none).template);
    assert.deepEqual(P.markRead('wamid.1', none), { messaging_product: 'whatsapp', status: 'read', message_id: 'wamid.1' });
  }
  assert.equal(P.text(TO, 'see https://x.test', { previewUrl: true }).text.preview_url, true);
  assert.equal('preview_url' in P.text(TO, 'see https://x.test', { previewUrl: false }).text, false);
});

test('a file name that is not text is left out, never printed as "true" or "[object Object]"', () => {
  for (const filename of [true, {}, ['a.pdf'], NaN, { toString() { throw new Error('boom'); } }]) {
    assert.deepEqual(P.document(TO, { id: '1', filename }).document, { id: '1' });
  }
  assert.equal(P.document(TO, { id: '1', filename: 2026 }).document.filename, '2026');
});

test('a very long file name is cut and keeps its ending', () => {
  const out = P.document(TO, { id: '1', filename: `${'n'.repeat(400)}.pdf` }).document.filename;
  assert.equal(out.length, 240);
  assert.ok(out.endsWith('….pdf'));
});

// ─── reply buttons ──────────────────────────────────────────────────────────

test('a buttons message is Meta\'s shape', () => {
  const out = P.buttons(TO, {
    header: { image: { id: '2762702990552401' } },
    body: '202/201 · 3 - Navy Blue (2B / 4B)',
    footer: 'AtFactoryPrice',
    buttons: [
      { id: 'req|202/201|3', title: 'Request this shade' },
      { id: 'full|202/201|3', title: 'Full picture' },
      { id: 'back|202/201', title: 'Back' },
    ],
  });
  assert.deepEqual(out, {
    messaging_product: 'whatsapp',
    recipient_type: 'individual',
    to: TO,
    type: 'interactive',
    interactive: {
      type: 'button',
      header: { type: 'image', image: { id: '2762702990552401' } },
      body: { text: '202/201 · 3 - Navy Blue (2B / 4B)' },
      footer: { text: 'AtFactoryPrice' },
      action: {
        buttons: [
          { type: 'reply', reply: { id: 'req|202/201|3', title: 'Request this shade' } },
          { type: 'reply', reply: { id: 'full|202/201|3', title: 'Full picture' } },
          { type: 'reply', reply: { id: 'back|202/201', title: 'Back' } },
        ],
      },
    },
  });
});

test('the opt-in question fits two buttons of at most 20 characters', () => {
  const out = P.buttons(TO, {
    body: 'AtFactoryPrice will send answers to your requests and documents for your orders to this WhatsApp number.\nReply STOP at any time to end them.',
    buttons: [{ id: 'optin:yes', title: 'Agree' }, { id: 'optin:no', title: 'No thanks' }],
  });
  assert.equal(out.interactive.action.buttons.length, 2);
  assert.ok(out.interactive.body.text.includes('\nReply STOP'));
});

test('a fourth button is refused, not dropped', () => {
  const four = [1, 2, 3, 4].map((n) => ({ id: `b${n}`, title: `Button ${n}` }));
  refuses(() => P.buttons(TO, { body: 'Pick', buttons: four }), 'buttons');
  refuses(() => P.buttons(TO, { body: 'Pick', buttons: [] }), 'buttons');
});

test('a long button label is cut to 20 and the cut is reported', () => {
  const cuts = [];
  const out = P.buttons(TO, { body: 'Pick', buttons: [{ id: 'a', title: 'Request this shade now please' }] }, { cuts });
  const title = out.interactive.action.buttons[0].reply.title;
  assert.ok(title.length <= 20);
  assert.equal(title, 'Request this shade…');
  assert.deepEqual(cuts, [{ field: 'button 1', max: 20, was: 29 }]);
});

test('two long buttons that would read the same are told apart by their endings', () => {
  const out = P.buttons(TO, {
    body: 'Pick',
    buttons: [
      { id: 'a', title: 'Request this shade in Navy' },
      { id: 'b', title: 'Request this shade in Black' },
    ],
  });
  const titles = out.interactive.action.buttons.map((b) => b.reply.title);
  assert.deepEqual(titles, ['Request th…e in Navy', 'Request th…in Black']);
  assert.ok(titles.every((t) => t.length <= 20));
});

test('two buttons that read the same are refused', () => {
  refuses(() => P.buttons(TO, { body: 'Pick', buttons: [{ id: 'a', title: 'Back' }, { id: 'b', title: 'Back' }] }), 'buttons');
  refuses(() => P.buttons(TO, { body: 'Pick', buttons: [{ id: 'a', title: 'Back' }, { id: 'b', title: ' Back\n' }] }), 'buttons');
  refuses(() => P.buttons(TO, { body: 'Pick', buttons: [{ id: 'a', title: 'x'.repeat(30) }, { id: 'b', title: 'x'.repeat(30) }] }), 'buttons');
  // A character nobody can see does not make two buttons different.
  for (const ghost of ['\u200b', '\u200d', '\u200e', '\ufe0f', '\u00ad']) {
    refuses(() => P.buttons(TO, { body: 'Pick', buttons: [{ id: 'a', title: 'Back' }, { id: 'b', title: `Back${ghost}` }] }), 'buttons');
  }
  // Letter case shows, so it does.
  assert.equal(P.buttons(TO, { body: 'Pick', buttons: [{ id: 'a', title: 'Back' }, { id: 'b', title: 'BACK' }] }).interactive.action.buttons.length, 2);
});

test('a button or row title that is not text is refused as empty, never printed as "true" or "[object Object]"', () => {
  const thrower = { toString() { throw new Error('boom'); } };
  for (const title of [true, NaN, {}, ['Navy', 'Blue'], new Date(0), thrower, null, undefined, '', 10n]) {
    refuses(() => P.buttons(TO, { body: 'Pick', buttons: [{ id: 'a', title }] }), 'button 1');
    refuses(() => P.list(TO, { body: 'B', button: 'Choose', rows: [{ id: 'a', title }] }), 'row 1');
  }
  assert.equal(P.buttons(TO, { body: 'Pick', buttons: [{ id: 'a', title: 9006 }] }).interactive.action.buttons[0].reply.title, '9006');
  assert.equal(P.list(TO, { body: 'B', button: 'Choose', rows: [{ id: 'a', title: 9006 }] }).interactive.action.sections[0].rows[0].title, '9006');
});

test('button ids are never cut: a long, empty or repeated id is refused', () => {
  refuses(() => P.buttons(TO, { body: 'Pick', buttons: [{ id: 'x'.repeat(257), title: 'One' }] }));
  refuses(() => P.buttons(TO, { body: 'Pick', buttons: [{ id: 'same', title: 'One' }, { id: 'same', title: 'Two' }] }), 'buttons');
  refuses(() => P.buttons(TO, { body: 'Pick', buttons: [{ id: '', title: 'One' }] }));
  refuses(() => P.buttons(TO, { body: 'Pick', buttons: [{ id: 'a', title: '' }] }), 'button 1');
  assert.equal(P.buttons(TO, { body: 'Pick', buttons: [{ id: 'x'.repeat(256), title: 'One' }] }).interactive.action.buttons[0].reply.id.length, 256);
});

test('a buttons message needs a body, cut at 1,024', () => {
  refuses(() => P.buttons(TO, { body: '', buttons: [{ id: 'a', title: 'One' }] }), 'body');
  const out = P.buttons(TO, { body: 'b'.repeat(1500), buttons: [{ id: 'a', title: 'One' }] });
  assert.equal(out.interactive.body.text.length, 1024);
});

test('a header or footer given as nothing is left out; a number is its text', () => {
  const base = { body: 'B', buttons: [{ id: 'a', title: 'A' }] };
  for (const none of [false, null, undefined, '', '   ']) {
    const i = P.buttons(TO, { ...base, header: none, footer: none }).interactive;
    assert.equal('header' in i, false);
    assert.equal('footer' in i, false);
  }
  // A design code held as a number is still a heading.
  assert.deepEqual(P.buttons(TO, { ...base, header: 9006 }).interactive.header, { type: 'text', text: '9006' });
  assert.deepEqual(P.buttons(TO, { ...base, header: { text: 9006 } }).interactive.header, { type: 'text', text: '9006' });
  assert.equal('header' in P.buttons(TO, { ...base, header: { text: false } }).interactive, false);
  refuses(() => P.buttons(TO, { ...base, header: ['x'] }), 'header');
  refuses(() => P.buttons(TO, { ...base, header: {} }), 'header');
  assert.equal(P.buttons(TO, { ...base, header: 'h'.repeat(100), footer: 'f'.repeat(100) }).interactive.header.text.length, 60);
  assert.equal(P.buttons(TO, { ...base, header: { text: 'h'.repeat(100) }, footer: 'f'.repeat(100) }).interactive.footer.text.length, 60);
});

// ─── list ───────────────────────────────────────────────────────────────────

test('a list is Meta\'s shape, with the design code as the row title', () => {
  const out = P.list(TO, {
    header: 'Your collection',
    body: 'Your collection · 14 designs',
    button: 'Choose a design',
    sectionTitle: 'Designs',
    rows: [
      { id: 'd|202/201', title: '202/201', description: '28B supplied of 48B allocated' },
      { id: 'd|9006', title: 9006, description: '12B supplied of 20B allocated' },
      { id: 'more|1', title: 'More designs' },
    ],
  });
  assert.deepEqual(out.interactive, {
    type: 'list',
    header: { type: 'text', text: 'Your collection' },
    body: { text: 'Your collection · 14 designs' },
    action: {
      button: 'Choose a design',
      sections: [{
        title: 'Designs',
        rows: [
          { id: 'd|202/201', title: '202/201', description: '28B supplied of 48B allocated' },
          { id: 'd|9006', title: '9006', description: '12B supplied of 20B allocated' },
          { id: 'more|1', title: 'More designs' },
        ],
      }],
    },
  });
  assert.equal(out.type, 'interactive');
});

test('ten rows go through; the eleventh is refused, not dropped', () => {
  const rows = (n) => Array.from({ length: n }, (_, i) => ({ id: `d|${i}`, title: `Design ${i}` }));
  assert.equal(P.list(TO, { body: 'B', button: 'Choose', rows: rows(10) }).interactive.action.sections[0].rows.length, 10);
  refuses(() => P.list(TO, { body: 'B', button: 'Choose', rows: rows(11) }), 'rows');
  refuses(() => P.list(TO, { body: 'B', button: 'Choose', rows: [] }), 'rows');
});

test('the ten-row limit counts every section together', () => {
  const rows = (p, n) => Array.from({ length: n }, (_, i) => ({ id: `${p}${i}`, title: `Row ${p}${i}` }));
  refuses(() => P.list(TO, {
    body: 'B', button: 'Choose',
    sections: [{ title: 'One', rows: rows('a', 6) }, { title: 'Two', rows: rows('b', 5) }],
  }), 'rows');
  const ok = P.list(TO, {
    body: 'B', button: 'Choose',
    sections: [{ title: 'One', rows: rows('a', 5) }, { title: 'Two', rows: rows('b', 5) }],
  });
  assert.deepEqual(ok.interactive.action.sections.map((s) => [s.title, s.rows.length]), [['One', 5], ['Two', 5]]);
  assert.equal(ok.interactive.action.sections[1].rows[0].id, 'b0');
  // More than ten sections, and a section with no rows, are refused too.
  refuses(() => P.list(TO, { body: 'B', button: 'Choose', sections: Array.from({ length: 11 }, (_, i) => ({ title: `S${i}`, rows: [{ id: `r${i}`, title: `R${i}` }] })) }), 'sections');
  refuses(() => P.list(TO, { body: 'B', button: 'Choose', sections: [{ title: 'One', rows: [] }] }), 'rows');
});

test('rows and sections together are refused, not half-used', () => {
  refuses(() => P.list(TO, { body: 'B', button: 'Choose', rows: [{ id: 'a', title: 'A' }], sections: [{ title: 'S', rows: [{ id: 'b', title: 'B' }] }] }), 'rows');
});

test('a row title is cut at 24 and its second line at 72', () => {
  const cuts = [];
  const out = P.list(TO, {
    body: 'B', button: 'Choose',
    rows: [{ id: 'r', title: 'A very long design code that runs on', description: 'd'.repeat(100) }],
  }, { cuts });
  const row = out.interactive.action.sections[0].rows[0];
  assert.ok(row.title.length <= 24);
  assert.equal(row.title, 'A very long design code…');
  assert.equal(row.description.length, 72);
  assert.deepEqual(cuts.map((c) => c.field), ['row 1', 'row 1 second line']);
});

test('two designs whose long codes start alike stay two different rows', () => {
  const out = P.list(TO, {
    body: 'B', button: 'Choose',
    rows: [
      { id: 'd|1', title: 'Cashmere Premium Blend 202/201' },
      { id: 'd|2', title: 'Cashmere Premium Blend 202/203' },
      { id: 'd|3', title: '9006' },
    ],
  });
  const titles = out.interactive.action.sections[0].rows.map((r) => r.title);
  assert.deepEqual(titles, ['Cashmere Pre…end 202/201', 'Cashmere Pre…end 202/203', '9006']);
  assert.ok(titles.every((t) => t.length <= 24));
});

test('two rows that read the same in all a person sees of them are refused', () => {
  const list = (spec) => P.list(TO, { body: 'B', button: 'Choose', ...spec });
  // The same title, and nothing else to go by.
  refuses(() => list({ rows: [{ id: 'a', title: '9006' }, { id: 'b', title: '9006' }] }), 'rows');
  refuses(() => list({ rows: [{ id: 'a', title: '9006', description: '3B left' }, { id: 'b', title: '9006', description: '3B  left' }] }), 'rows');
  refuses(() => list({ sections: [{ title: 'Mar26', rows: [{ id: 'a', title: '9006' }] }, { title: 'Mar26', rows: [{ id: 'b', title: '9006' }] }] }), 'rows');
  // A character nobody can see, or an accent typed another way, does not make two rows different.
  for (const [one, two] of [
    ['9006', '9006\u200b'], ['9006', '9006\u200e'], ['9006', '\u200d9006'], ['9006', '9006\ufe0f'],
    ['Navy', 'Na\u00advy'], ['caf\u00e9', 'cafe\u0301'], ['Navy Blue', 'Navy\u00a0Blue'],
  ]) {
    refuses(() => list({ rows: [{ id: 'a', title: one }, { id: 'b', title: two }] }), 'rows');
  }
});

test('rows a person can tell apart are built: by their heading, their second line or their letter case', () => {
  const list = (spec) => P.list(TO, { body: 'B', button: 'Choose', ...spec }).interactive.action.sections;
  // Meta asks for different ids only; the same design under two container headings is two rows.
  const byHeading = list({ sections: [{ title: 'Mar26', rows: [{ id: 'a', title: '9006' }] }, { title: 'Jul26', rows: [{ id: 'b', title: '9006' }] }] });
  assert.deepEqual(byHeading.map((sec) => [sec.title, sec.rows[0].title]), [['Mar26', '9006'], ['Jul26', '9006']]);
  const bySecondLine = list({ rows: [{ id: 'a', title: '9006', description: 'Mar26 container' }, { id: 'b', title: '9006', description: 'Jul26 container' }] });
  assert.deepEqual(bySecondLine[0].rows.map((r) => r.description), ['Mar26 container', 'Jul26 container']);
  assert.equal(list({ rows: [{ id: 'a', title: 'Navy' }, { id: 'b', title: 'NAVY' }] })[0].rows.length, 2);
  // The heading, the title and the second line are three things: "A / BC" is not "AB / C".
  assert.equal(list({ sections: [{ title: 'A', rows: [{ id: 'a', title: 'BC' }] }, { title: 'AB', rows: [{ id: 'b', title: 'C' }] }] }).length, 2);
  assert.equal(list({ rows: [{ id: 'a', title: 'Navy', description: 'Blue 3B' }, { id: 'b', title: 'Navy Blue', description: '3B' }] })[0].rows.length, 2);
  // Two long titles that differ only in the middle: the cut shows the place where they differ.
  const long = list({ rows: [
    { id: 'a', title: 'Cashmere Premium Blend Mar26 container 202/201' },
    { id: 'b', title: 'Cashmere Premium Blend Jul26 container 202/201' },
  ] });
  assert.deepEqual(long[0].rows.map((r) => r.title), ['…m Blend Mar26 containe…', '…m Blend Jul26 containe…']);
  const nearEnd = list({ rows: [
    { id: 'a', title: 'Cashmere Premium Blend 202/201 - Navy Blue' },
    { id: 'b', title: 'Cashmere Premium Blend 202/203 - Navy Blue' },
  ] });
  assert.deepEqual(nearEnd[0].rows.map((r) => r.title), ['…end 202/201 - Navy Blue', '…end 202/203 - Navy Blue']);
});

test('a row keeps its one line: new lines become spaces; no second line means none', () => {
  const out = P.list(TO, { body: 'B', button: 'Choose', rows: [{ id: 'r', title: 'Shade 3\nNavy', description: false }] });
  assert.deepEqual(out.interactive.action.sections[0].rows[0], { id: 'r', title: 'Shade 3 Navy' });
});

test('row ids are never cut: a long, empty or repeated id is refused', () => {
  refuses(() => P.list(TO, { body: 'B', button: 'Choose', rows: [{ id: 'x'.repeat(201), title: 'One' }] }));
  refuses(() => P.list(TO, { body: 'B', button: 'Choose', rows: [{ id: '', title: 'One' }] }));
  refuses(() => P.list(TO, { body: 'B', button: 'Choose', rows: [{ id: 'a', title: 'One' }, { id: 'a', title: 'Two' }] }), 'rows');
  refuses(() => P.list(TO, { body: 'B', button: 'Choose', sections: [{ title: 'S1', rows: [{ id: 'a', title: 'One' }] }, { title: 'S2', rows: [{ id: 'a', title: 'Two' }] }] }), 'rows');
  refuses(() => P.list(TO, { body: 'B', button: 'Choose', rows: [{ id: 'a', title: '' }] }), 'row 1');
  assert.equal(P.list(TO, { body: 'B', button: 'Choose', rows: [{ id: 'x'.repeat(200), title: 'One' }] }).interactive.action.sections[0].rows[0].id.length, 200);
});

test('a list takes a text header only: a picture header is refused', () => {
  refuses(() => P.list(TO, { body: 'B', button: 'Choose', header: { image: { id: '1' } }, rows: [{ id: 'a', title: 'One' }] }), 'header');
});

test('with no section title the list button\'s words are used; a long one is cut', () => {
  const out = P.list(TO, { body: 'B', button: 'Choose a shade', rows: [{ id: 'a', title: 'Shade 3' }] });
  assert.equal(out.interactive.action.sections[0].title, 'Choose a shade');
  assert.equal(P.list(TO, { body: 'B', button: 'Choose', sectionTitle: 's'.repeat(40), rows: [{ id: 'a', title: 'One' }] }).interactive.action.sections[0].title.length, 24);
  // A heading of nothing but white space is no heading, like an empty one.
  for (const blank of ['', '  ', '\n', null, false]) {
    assert.equal(P.list(TO, { body: 'B', button: 'Choose', sectionTitle: blank, rows: [{ id: 'a', title: 'One' }] }).interactive.action.sections[0].title, 'Choose');
    assert.equal(P.list(TO, { body: 'B', button: 'Choose', sections: [{ title: blank, rows: [{ id: 'a', title: 'One' }] }] }).interactive.action.sections[0].title, 'Choose');
  }
});

test('the list button is cut at 20, the body at 4,096, and a list needs both', () => {
  assert.equal(P.list(TO, { body: 'B', button: 'Choose one of your designs', rows: [{ id: 'a', title: 'One' }] }).interactive.action.button, 'Choose one of your…');
  assert.equal(P.list(TO, { body: 'B', button: 'x'.repeat(30), rows: [{ id: 'a', title: 'One' }] }).interactive.action.button.length, 20);
  assert.equal(P.list(TO, { body: 'b'.repeat(5000), button: 'Choose', rows: [{ id: 'a', title: 'One' }] }).interactive.body.text.length, 4096);
  refuses(() => P.list(TO, { body: 'B', button: '', rows: [{ id: 'a', title: 'One' }] }), 'list button');
  refuses(() => P.list(TO, { body: '', button: 'Choose', rows: [{ id: 'a', title: 'One' }] }), 'body');
});

// ─── link button, contact request ───────────────────────────────────────────

test('a link button is Meta\'s shape', () => {
  assert.deepEqual(P.linkButton(TO, {
    body: 'The full-quality picture of 202/201 · 3 - Navy Blue.',
    label: 'Open picture',
    url: 'https://ops.atfactoryprice.live/p/k3J9xQ',
  }).interactive, {
    type: 'cta_url',
    body: { text: 'The full-quality picture of 202/201 · 3 - Navy Blue.' },
    action: {
      name: 'cta_url',
      parameters: { display_text: 'Open picture', url: 'https://ops.atfactoryprice.live/p/k3J9xQ' },
    },
  });
});

test('a link must be https, the label is cut at 20 and the body at 1,024', () => {
  refuses(() => P.linkButton(TO, { body: 'B', label: 'Open', url: 'http://ops.atfactoryprice.live/p/1' }), 'link');
  refuses(() => P.linkButton(TO, { body: 'B', label: 'Open', url: 'not a link' }), 'link');
  refuses(() => P.linkButton(TO, { body: 'B', label: '', url: 'https://x.test/1' }), 'link button');
  assert.equal(P.linkButton(TO, { body: 'B', label: 'x'.repeat(40), url: 'https://x.test/1' }).interactive.action.parameters.display_text.length, 20);
  assert.equal(P.linkButton(TO, { body: 'b'.repeat(2000), label: 'Open', url: 'https://x.test/1' }).interactive.body.text.length, 1024);
});

test('a link is one plain https address: no spaces, no new lines, no login in it', () => {
  const link = (url) => P.linkButton(TO, { body: 'B', label: 'Open', url });
  for (const url of ['https://x.test/a b', 'https://x.te\nst/a', 'https://user:pw@x.test/a', 'https://', 'javascript:alert(1)', '', null, false, { toString: () => 'https://x.test/1' }]) {
    refuses(() => link(url), 'link');
  }
  assert.equal(link('  https://ops.atfactoryprice.live/p/k3J9xQ  ').interactive.action.parameters.url, 'https://ops.atfactoryprice.live/p/k3J9xQ');
  refuses(() => link(`https://x.test/${'a'.repeat(2000)}`), 'link');
});

test('the link button takes a picture header by link only', () => {
  // Meta's page for this message shows no media id, unlike the buttons message.
  refuses(() => P.linkButton(TO, { header: { image: { id: '1' } }, body: 'B', label: 'Open', url: 'https://x.test/1' }), 'header picture');
  assert.deepEqual(
    P.linkButton(TO, { header: { image: { link: 'https://x.test/h.png' } }, body: 'B', label: 'Open', url: 'https://x.test/1' }).interactive.header,
    { type: 'image', image: { link: 'https://x.test/h.png' } },
  );
  assert.deepEqual(P.linkButton(TO, { header: 'Full picture', body: 'B', label: 'Open', url: 'https://x.test/1' }).interactive.header, { type: 'text', text: 'Full picture' });
});

test('the share-contact request is Meta\'s shape', () => {
  assert.deepEqual(P.contactRequest({ userId: USER }, { body: 'Please share your number so we can find your account.' }), {
    messaging_product: 'whatsapp',
    recipient_type: 'individual',
    recipient: USER,
    type: 'interactive',
    interactive: {
      type: 'request_contact_info',
      body: { text: 'Please share your number so we can find your account.' },
      action: { name: 'request_contact_info' },
    },
  });
  refuses(() => P.contactRequest(TO, ''), 'body');
});

// ─── template ───────────────────────────────────────────────────────────────

test('template values are a list: one value given as bare text is refused, not dropped', () => {
  refuses(() => P.template(TO, { name: 'account_linked', values: 'Sample Textiles Ltd' }), 'template');
  refuses(() => P.template(TO, { name: 'account_linked', values: { 1: 'Sample Textiles Ltd' } }), 'template');
  refuses(() => P.template(TO, { name: 'account_linked', values: 7 }), 'template');
  assert.equal('components' in P.template(TO, { name: 'account_linked', values: null }).template, false);
  assert.equal('components' in P.template(TO, { name: 'account_linked', values: [] }).template, false);
});

test('a template carries its values in order', () => {
  assert.deepEqual(P.template(TO, {
    name: 'supply_request_confirmed',
    values: ['Sample Textiles Ltd', '202/201 · 3 - Navy Blue'],
  }), {
    messaging_product: 'whatsapp',
    recipient_type: 'individual',
    to: TO,
    type: 'template',
    template: {
      name: 'supply_request_confirmed',
      language: { code: 'en' },
      components: [{
        type: 'body',
        parameters: [
          { type: 'text', text: 'Sample Textiles Ltd' },
          { type: 'text', text: '202/201 · 3 - Navy Blue' },
        ],
      }],
    },
  });
});

test('a template value is one line, never empty, and cut at the bot\'s own 120', () => {
  const out = P.template(TO, { name: 'account_linked', values: ['Sample\nTextiles\t Ltd'] });
  assert.equal(out.template.components[0].parameters[0].text, 'Sample Textiles Ltd');
  refuses(() => P.template(TO, { name: 'account_linked', values: ['  '] }));
  refuses(() => P.template(TO, { name: 'account_linked', values: [false] }));
  assert.equal(P.template(TO, { name: 'account_linked', values: ['v'.repeat(300)] }).template.components[0].parameters[0].text.length, 120);
  assert.equal(P.template(TO, { name: 'account_linked', values: [9006] }).template.components[0].parameters[0].text, '9006');
});

test('a template with no values has no components', () => {
  assert.equal('components' in P.template(TO, { name: 'hello_world', language: 'en_US' }).template, false);
  assert.equal(P.template(TO, { name: 'hello_world', language: 'en_US' }).template.language.code, 'en_US');
});

test('a bad template name or language is refused', () => {
  refuses(() => P.template(TO, { name: 'Supply Request' }), 'template');
  refuses(() => P.template(TO, { name: '' }), 'template');
  refuses(() => P.template(TO, { name: 'ok_name', language: 'english' }), 'template');
});

// ─── read receipt, describe ─────────────────────────────────────────────────

test('a read receipt is Meta\'s shape, with or without typing', () => {
  assert.deepEqual(P.markRead('wamid.ABC'), { messaging_product: 'whatsapp', status: 'read', message_id: 'wamid.ABC' });
  assert.deepEqual(P.markRead('wamid.ABC', { typing: true }), {
    messaging_product: 'whatsapp', status: 'read', message_id: 'wamid.ABC', typing_indicator: { type: 'text' },
  });
  refuses(() => P.markRead(''));
  refuses(() => P.markRead({ toString: () => 'wamid.ABC' }));
});

test('describe names each kind and marks the template', () => {
  assert.deepEqual(P.describe(P.text(TO, 'Hi')), { kind: 'text', template: false });
  assert.deepEqual(P.describe(P.image(TO, { id: '1' })), { kind: 'picture', template: false });
  assert.deepEqual(P.describe(P.document(TO, { id: '1' })), { kind: 'file', template: false });
  assert.deepEqual(P.describe(P.buttons(TO, { body: 'B', buttons: [{ id: 'a', title: 'A' }] })), { kind: 'buttons', template: false });
  assert.deepEqual(P.describe(P.list(TO, { body: 'B', button: 'C', rows: [{ id: 'a', title: 'A' }] })), { kind: 'list', template: false });
  assert.deepEqual(P.describe(P.linkButton(TO, { body: 'B', label: 'Open', url: 'https://x.test/1' })), { kind: 'link', template: false });
  assert.deepEqual(P.describe(P.contactRequest(TO, 'Share')), { kind: 'contact_request', template: false });
  assert.deepEqual(P.describe(P.template(TO, { name: 'account_linked', values: ['A'] })), { kind: 'template', template: true, name: 'account_linked' });
  assert.deepEqual(P.describe(P.markRead('wamid.ABC')), { kind: 'read', template: false });
  assert.deepEqual(P.describe(null), { kind: 'unknown', template: false });
});

test('no builder changes what it was given', () => {
  const freeze = (o) => { Object.values(o).forEach((v) => { if (v && typeof v === 'object') freeze(v); }); return Object.freeze(o); };
  const to = freeze({ waId: '2348000000001', userId: USER });
  const spec = freeze({
    header: 'H', body: 'B', footer: 'F', button: 'Choose',
    buttons: [{ id: 'a', title: 'x'.repeat(40) }],
    rows: [{ id: 'r', title: 'y'.repeat(40), description: 'z'.repeat(100) }],
  });
  assert.doesNotThrow(() => P.buttons(to, spec));
  assert.doesNotThrow(() => P.list(to, spec));
  assert.doesNotThrow(() => P.linkButton(to, freeze({ body: 'B', label: 'Open', url: 'https://x.test/1' })));
  assert.doesNotThrow(() => P.template(to, freeze({ name: 'n', values: ['v'] })));
});

test('what was cut is reported with the field, the limit and the length it had', () => {
  const cuts = [];
  P.text(TO, 'x'.repeat(5000), { cuts });
  assert.deepEqual(cuts, [{ field: 'body', max: 4096, was: 5000 }]);

  const heading = 'A heading that is far too long for its line';
  const long = 'A very long design code that runs on';
  const listCuts = [];
  P.list(TO, {
    body: 'B', button: 'Choose',
    sections: [{ title: heading, rows: [
      { id: 'a', title: 'Shade 3\nNavy' }, // white space folded, nothing cut: not reported
      { id: 'b', title: long, description: 'd'.repeat(100) },
    ] }],
  }, { cuts: listCuts });
  assert.deepEqual(listCuts, [
    { field: 'row 2', max: 24, was: long.length },
    { field: 'section 1 title', max: 24, was: heading.length },
    { field: 'row 2 second line', max: 72, was: 100 },
  ]);

  const buttonCuts = [];
  P.buttons(TO, { body: 'B', buttons: [{ id: 'a', title: ' Yes \n' }, { id: 'b', title: 'x'.repeat(30) }] }, { cuts: buttonCuts });
  assert.deepEqual(buttonCuts, [{ field: 'button 2', max: 20, was: 30 }]);

  // Nothing cut, nothing noted; and with no list to note in, nothing breaks.
  const none = [];
  P.buttons(TO, { header: 'H', body: 'B', footer: 'F', buttons: [{ id: 'a', title: 'Yes' }] }, { cuts: none });
  assert.deepEqual(none, []);
  assert.doesNotThrow(() => P.text(TO, 'x'.repeat(5000), { cuts: 'not a list' }));
});

test('ids are sent exactly as given: never trimmed, and never only white space', () => {
  assert.equal(P.buttons(TO, { body: 'B', buttons: [{ id: ' a ', title: 'A' }] }).interactive.action.buttons[0].reply.id, ' a ');
  assert.equal(P.list(TO, { body: 'B', button: 'Choose', rows: [{ id: ' r|1 ', title: 'A' }] }).interactive.action.sections[0].rows[0].id, ' r|1 ');
  for (const blank of [' ', '\n', '\t ', '']) {
    refuses(() => P.buttons(TO, { body: 'B', buttons: [{ id: blank, title: 'A' }] }), 'button 1 id');
    refuses(() => P.list(TO, { body: 'B', button: 'Choose', rows: [{ id: blank, title: 'A' }] }), 'row 1 id');
  }
  assert.equal(P.buttons(TO, { body: 'B', buttons: [{ id: 0, title: 'A' }] }).interactive.action.buttons[0].reply.id, '0');
});

test('a web address carries no login and is sent in its normal form', () => {
  const link = (url) => P.linkButton(TO, { body: 'B', label: 'Open', url }).interactive.action.parameters.url;
  for (const url of ['https://user@x.test/', 'https://:pw@x.test/', 'https://user:pw@x.test/a']) refuses(() => link(url), 'link');
  assert.equal(link('HTTPS://X.test'), 'https://x.test/');
  assert.equal(link('  https://x.test/p/1?a=b#c  '), 'https://x.test/p/1?a=b#c');
  assert.equal(link(`https://x.test/${'a'.repeat(1985)}`).length, 2000);
  refuses(() => link(`https://x.test/${'a'.repeat(1986)}`), 'link');
});

test('a media id is trimmed; a header names text or a picture, never both', () => {
  assert.deepEqual(P.image(TO, { id: ' 1376223850470843 ' }).image, { id: '1376223850470843' });
  assert.deepEqual(P.image(TO, { link: ' https://x.test/a.jpg ' }).image, { link: 'https://x.test/a.jpg' });
  const spec = (header) => ({ header, body: 'B', buttons: [{ id: 'a', title: 'A' }] });
  const picture = { link: 'https://x.test/a.jpg' };
  refuses(() => P.buttons(TO, spec({ text: 'H', image: picture })), 'header');
  assert.deepEqual(P.buttons(TO, spec({ text: '', image: picture })).interactive.header, { type: 'image', image: picture });
  assert.deepEqual(P.buttons(TO, spec({ text: false, image: picture })).interactive.header, { type: 'image', image: picture });
  assert.deepEqual(P.buttons(TO, spec({ text: 'H' })).interactive.header, { type: 'text', text: 'H' });
  assert.deepEqual(P.buttons(TO, spec({ text: 'H', image: null })).interactive.header, { type: 'text', text: 'H' });
  assert.deepEqual(P.buttons(TO, spec({ text: 'H', image: false })).interactive.header, { type: 'text', text: 'H' });
  assert.deepEqual(P.buttons(TO, spec({ text: 'H', image: '' })).interactive.header, { type: 'text', text: 'H' });
  // On a list the same rule: a header naming both is refused for naming both.
  refuses(() => P.list(TO, { header: { text: 'Your collection', image: picture }, body: 'B', button: 'Choose', rows: [{ id: 'a', title: 'A' }] }), 'header');
  assert.equal(P.list(TO, { header: { text: 'Your collection', image: false }, body: 'B', button: 'Choose', rows: [{ id: 'a', title: 'A' }] }).interactive.header.text, 'Your collection');
  // A header of white space is no header.
  assert.equal('header' in P.buttons(TO, spec('  ')).interactive, false);
  assert.equal('header' in P.buttons(TO, spec({ text: ' ' })).interactive, false);
});

test('a footer is one line; a caption keeps its lines', () => {
  assert.equal(P.buttons(TO, { body: 'B', footer: 'a\n b', buttons: [{ id: 'a', title: 'A' }] }).interactive.footer.text, 'a b');
  assert.equal(P.image(TO, { id: '1', caption: ' line one\nline two ' }).image.caption, 'line one\nline two');
  assert.equal(P.document(TO, { id: '1', caption: 'line one\nline two' }).document.caption, 'line one\nline two');
  assert.equal(P.buttons(TO, { body: ' a\n\nb ', buttons: [{ id: 'a', title: 'A' }] }).interactive.body.text, 'a\n\nb');
  // Every label of a list and of a link button is one line as well.
  const list = P.list(TO, { body: 'B', button: 'Choose\na design', rows: [{ id: 'r', title: 'Navy', description: 'Navy Blue\n2B / 4B' }] });
  assert.equal(list.interactive.action.button, 'Choose a design');
  assert.equal(list.interactive.action.sections[0].rows[0].description, 'Navy Blue 2B / 4B');
  const link = P.linkButton(TO, { body: 'B', label: 'Open\nit', url: 'https://x.test/1' });
  assert.equal(link.interactive.action.parameters.display_text, 'Open it');
});

test('a header that shows nothing is no header, never an empty one', () => {
  // Meta refuses a header with empty text; these characters are never shown.
  for (const quiet of ['\u200B', '\u200B\u2060 ', '\uFEFF\u00AD']) {
    const out = P.buttons(TO, { header: quiet, body: 'B', buttons: [{ id: 'a', title: 'A' }] });
    assert.equal('header' in out.interactive, false, JSON.stringify(quiet));
    const viaText = P.buttons(TO, { header: { text: quiet }, body: 'B', buttons: [{ id: 'a', title: 'A' }] });
    assert.equal('header' in viaText.interactive, false, JSON.stringify(quiet));
  }
});

test('a file name: 240 characters stand, the 241st is cut, and a long tail after a dot is no ending', () => {
  const at240 = `${'n'.repeat(236)}.pdf`;
  assert.equal(P.document(TO, { id: '1', filename: at240 }).document.filename, at240);
  const cutName = P.document(TO, { id: '1', filename: `${'n'.repeat(237)}.pdf` }).document.filename;
  assert.equal(cutName.length, 240);
  assert.ok(cutName.endsWith('n….pdf'));
  // Ten characters from the last dot are an ending; more are part of the name.
  assert.ok(P.document(TO, { id: '1', filename: `${'n'.repeat(300)}.extension` }).document.filename.endsWith('….extension'));
  const noEnding = P.document(TO, { id: '1', filename: `${'n'.repeat(300)}.${'y'.repeat(30)}` }).document.filename;
  assert.equal(noEnding.length, 240);
  assert.ok(noEnding.endsWith('…'));
  assert.equal(P.document(TO, { id: '1', filename: ' my  order.pdf\n' }).document.filename, 'my order.pdf');
  // A cut file name is reported like every other cut; one that only had its spaces folded is not.
  const cuts = [];
  P.document(TO, { id: '1', filename: `${'n'.repeat(400)}.pdf`, caption: 'c'.repeat(2000) }, { cuts });
  assert.deepEqual(cuts, [{ field: 'file name', max: 240, was: 404 }, { field: 'caption', max: 1024, was: 2000 }]);
  const none = [];
  P.document(TO, { id: '1', filename: ' my  order.pdf\n' }, { cuts: none });
  assert.deepEqual(none, []);
});

test('a list: an empty sections list is no sections; ten sections go through; the eleventh is refused', () => {
  const rows = [{ id: 'a', title: 'A' }];
  const flat = P.list(TO, { body: 'B', button: 'Choose', sections: [], rows }).interactive.action.sections;
  assert.deepEqual(flat, [{ title: 'Choose', rows }]);
  const many = (n) => Array.from({ length: n }, (_, i) => ({ title: `S${i}`, rows: [{ id: `r${i}`, title: `Row ${i}` }] }));
  assert.equal(P.list(TO, { body: 'B', button: 'Choose', sections: many(10) }).interactive.action.sections.length, 10);
  refuses(() => P.list(TO, { body: 'B', button: 'Choose', sections: many(11) }), 'sections');
  refuses(() => P.list(TO, { body: 'B', button: 'Choose' }), 'rows');
  refuses(() => P.list(TO, { body: 'B', button: 'Choose', sections: [{ title: 'S', rows: [] }] }), 'rows');
});

test('a link button needs its body; the share-contact body is cut at 1,024', () => {
  refuses(() => P.linkButton(TO, { label: 'Open', url: 'https://x.test/1' }), 'body');
  refuses(() => P.linkButton(TO, { body: ' ', label: 'Open', url: 'https://x.test/1' }), 'body');
  refuses(() => P.linkButton(TO, { body: 'B', url: 'https://x.test/1' }), 'link button');
  assert.equal(P.contactRequest(TO, 'x'.repeat(5000)).interactive.body.text.length, 1024);
  assert.equal(P.contactRequest(TO, { body: 'x'.repeat(1024) }).interactive.body.text.length, 1024);
});

test('a template name and its language are in Meta\'s form', () => {
  const t = (name, language) => P.template(TO, { name, language }).template;
  assert.equal(t('a'.repeat(512)).name.length, 512);
  for (const name of ['a'.repeat(513), 'Account_Linked', 'account-linked', 'account linked', '', ' ']) refuses(() => t(name), 'template');
  assert.equal(t(' account_linked ').name, 'account_linked');
  assert.deepEqual(t('n').language, { code: 'en' });
  assert.deepEqual(t('n', 'en_US').language, { code: 'en_US' });
  assert.deepEqual(t('n', 'fil').language, { code: 'fil' });
  for (const language of ['en_us', 'EN', 'en-US', 'english', 'e', 'en_USA']) refuses(() => t('n', language), 'template');
});

test('a read receipt takes the id as it is, less the white space around it', () => {
  assert.equal(P.markRead(' wamid.HBgL \n').message_id, 'wamid.HBgL');
  for (const odd of ['', ' ', null, undefined, 42, {}]) refuses(() => P.markRead(odd), 'message id');
  assert.deepEqual(P.markRead('wamid.1', { typing: true }).typing_indicator, { type: 'text' });
  assert.equal('typing_indicator' in P.markRead('wamid.1', { typing: false }), false);
});

test('nothing in this file reached for the real network', () => {
  assert.equal(noNetwork.uses(), 0);
});
