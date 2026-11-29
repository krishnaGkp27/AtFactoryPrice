'use strict';

/**
 * WA-1 — the message bodies sent to Meta.
 *
 * Two promises are pinned here:
 *   - display text is CUT to Meta's limit (a cut label beats no answer);
 *   - structure is REFUSED (a 4th button, an 11th row, a clash of ids),
 *     because repairing it would hide a design or mis-route a tap.
 * The shapes are compared with Meta's own examples, field for field.
 */

const test = require('node:test');
const assert = require('node:assert/strict');

const P = require('../../../../src/services/whatsapp/payloads');

const TO = '+2348062562752';
const refuses = (fn, field) => assert.throws(fn, (e) => {
  assert.equal(e.code, 'WA_PAYLOAD');
  if (field) assert.equal(e.field, field);
  return true;
});

// ─── who it goes to ─────────────────────────────────────────────────────────

test('a phone number is sent with its plus sign and country code', () => {
  assert.deepEqual(P.recipientOf('+234 806 256 2752'), { to: '+2348062562752' });
  assert.deepEqual(P.recipientOf('2348062562752'), { to: '+2348062562752' });
  assert.deepEqual(P.recipientOf({ phone: '234-806-256-2752' }), { to: '+2348062562752' });
});

test('a local number without a country code is refused, never guessed', () => {
  refuses(() => P.recipientOf('08062562752'), 'to');
  refuses(() => P.recipientOf('12345'), 'to');
  refuses(() => P.recipientOf('1234567890123456'), 'to');
});

test('a person with no phone number is addressed by Meta\'s id', () => {
  assert.deepEqual(P.recipientOf({ userId: 'NG.13491208655302741918' }), { recipient: 'NG.13491208655302741918' });
});

test('the phone number wins when both are known', () => {
  assert.deepEqual(P.recipientOf({ phone: '2348062562752', userId: 'NG.1' }), { to: '+2348062562752' });
});

test('nobody to send to is refused, and the error names no number', () => {
  refuses(() => P.recipientOf(''), 'to');
  refuses(() => P.recipientOf({}), 'to');
  try { P.recipientOf('08062562752'); assert.fail('should refuse'); } catch (e) {
    assert.ok(!/\d{5,}/.test(e.message), 'no phone number in the error text');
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
});

test('the callback data rides the message and is never cut', () => {
  assert.equal(P.text(TO, 'Hi', { opaque: 'out-17' }).biz_opaque_callback_data, 'out-17');
  refuses(() => P.text(TO, 'Hi', { opaque: 'x'.repeat(257) }), 'opaque');
  assert.equal('biz_opaque_callback_data' in P.text(TO, 'Hi'), false);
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

test('a caption is cut at 1,024', () => {
  const out = P.image(TO, { id: '1', caption: 'c'.repeat(2000) });
  assert.equal(out.image.caption.length, 1024);
});

test('a file carries its name and caption', () => {
  assert.deepEqual(P.document(TO, { id: '1376223850470843', filename: 'order_abc123.pdf', caption: 'Your order confirmation (PDF)' }).document, {
    id: '1376223850470843',
    filename: 'order_abc123.pdf',
    caption: 'Your order confirmation (PDF)',
  });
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
  assert.equal(cuts[0].field, 'button 1');
});

test('two buttons that read the same after cutting are refused', () => {
  refuses(() => P.buttons(TO, {
    body: 'Pick',
    buttons: [
      { id: 'a', title: 'Request this shade in Navy' },
      { id: 'b', title: 'Request this shade in Black' },
    ],
  }), 'buttons');
});

test('button ids are never cut: a long or repeated id is refused', () => {
  refuses(() => P.buttons(TO, { body: 'Pick', buttons: [{ id: 'x'.repeat(257), title: 'One' }] }));
  refuses(() => P.buttons(TO, { body: 'Pick', buttons: [{ id: 'same', title: 'One' }, { id: 'same', title: 'Two' }] }), 'buttons');
  refuses(() => P.buttons(TO, { body: 'Pick', buttons: [{ id: '', title: 'One' }] }));
  assert.equal(P.buttons(TO, { body: 'Pick', buttons: [{ id: 'x'.repeat(256), title: 'One' }] }).interactive.action.buttons[0].reply.id.length, 256);
});

test('a buttons message needs a body, cut at 1,024', () => {
  refuses(() => P.buttons(TO, { body: '', buttons: [{ id: 'a', title: 'One' }] }), 'body');
  const out = P.buttons(TO, { body: 'b'.repeat(1500), buttons: [{ id: 'a', title: 'One' }] });
  assert.equal(out.interactive.body.text.length, 1024);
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
      { id: 'd|9006', title: '9006', description: '12B supplied of 20B allocated' },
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
  const rows = (p, n) => Array.from({ length: n }, (_, i) => ({ id: `${p}${i}`, title: `Row ${i}` }));
  refuses(() => P.list(TO, {
    body: 'B', button: 'Choose',
    sections: [{ title: 'One', rows: rows('a', 6) }, { title: 'Two', rows: rows('b', 5) }],
  }), 'rows');
  const ok = P.list(TO, {
    body: 'B', button: 'Choose',
    sections: [{ title: 'One', rows: rows('a', 5) }, { title: 'Two', rows: rows('b', 5) }],
  });
  assert.equal(ok.interactive.action.sections.length, 2);
});

test('a row title is cut at 24 and its second line at 72', () => {
  const cuts = [];
  const out = P.list(TO, {
    body: 'B', button: 'Choose',
    rows: [{ id: 'r', title: 'A very long design code that runs on', description: 'd'.repeat(100) }],
  }, { cuts });
  const row = out.interactive.action.sections[0].rows[0];
  assert.equal(row.title.length, 24);
  assert.ok(row.title.endsWith('…'));
  assert.equal(row.description.length, 72);
  assert.deepEqual(cuts.map((c) => c.field), ['row 1', 'row 1 second line']);
});

test('a row keeps its one line: new lines become spaces', () => {
  const out = P.list(TO, { body: 'B', button: 'Choose', rows: [{ id: 'r', title: 'Shade 3\nNavy' }] });
  assert.equal(out.interactive.action.sections[0].rows[0].title, 'Shade 3 Navy');
});

test('row ids are never cut: a long, empty or repeated id is refused', () => {
  refuses(() => P.list(TO, { body: 'B', button: 'Choose', rows: [{ id: 'x'.repeat(201), title: 'One' }] }));
  refuses(() => P.list(TO, { body: 'B', button: 'Choose', rows: [{ id: '', title: 'One' }] }));
  refuses(() => P.list(TO, { body: 'B', button: 'Choose', rows: [{ id: 'a', title: 'One' }, { id: 'a', title: 'Two' }] }), 'rows');
});

test('a list takes a text header only: a picture header is refused', () => {
  refuses(() => P.list(TO, { body: 'B', button: 'Choose', header: { image: { id: '1' } }, rows: [{ id: 'a', title: 'One' }] }), 'header');
});

test('with no section title the list button\'s words are used', () => {
  const out = P.list(TO, { body: 'B', button: 'Choose a shade', rows: [{ id: 'a', title: 'Shade 3' }] });
  assert.equal(out.interactive.action.sections[0].title, 'Choose a shade');
});

test('the list button is cut at 20 and a list needs one', () => {
  assert.equal(P.list(TO, { body: 'B', button: 'Choose one of your designs', rows: [{ id: 'a', title: 'One' }] }).interactive.action.button, 'Choose one of your…');
  assert.equal(P.list(TO, { body: 'B', button: 'x'.repeat(30), rows: [{ id: 'a', title: 'One' }] }).interactive.action.button.length, 20);
  refuses(() => P.list(TO, { body: 'B', button: '', rows: [{ id: 'a', title: 'One' }] }), 'list button');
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

test('a link must be https and the label is cut at 20', () => {
  refuses(() => P.linkButton(TO, { body: 'B', label: 'Open', url: 'http://ops.atfactoryprice.live/p/1' }), 'link');
  refuses(() => P.linkButton(TO, { body: 'B', label: 'Open', url: 'not a link' }), 'link');
  assert.equal(P.linkButton(TO, { body: 'B', label: 'Open the full-quality picture', url: 'https://x.test/1' }).interactive.action.parameters.display_text.length, 20);
});

test('a link is one plain https address: no spaces, no new lines, no login in it', () => {
  const link = (url) => P.linkButton(TO, { body: 'B', label: 'Open', url });
  for (const url of ['https://x.test/a b', 'https://x.te\nst/a', 'https://user:pw@x.test/a', 'https://', 'javascript:alert(1)', '', null]) {
    refuses(() => link(url), 'link');
  }
  assert.equal(link('  https://ops.atfactoryprice.live/p/k3J9xQ  ').interactive.action.parameters.url, 'https://ops.atfactoryprice.live/p/k3J9xQ');
  refuses(() => link(`https://x.test/${'a'.repeat(2000)}`), 'link');
});

test('the share-contact request is Meta\'s shape', () => {
  assert.deepEqual(P.contactRequest({ userId: 'NG.13491208655302741918' }, { body: 'Please share your number so we can find your account.' }), {
    messaging_product: 'whatsapp',
    recipient_type: 'individual',
    recipient: 'NG.13491208655302741918',
    type: 'interactive',
    interactive: {
      type: 'request_contact_info',
      body: { text: 'Please share your number so we can find your account.' },
      action: { name: 'request_contact_info' },
    },
  });
});

// ─── template ───────────────────────────────────────────────────────────────

test('a template carries its values in order', () => {
  assert.deepEqual(P.template(TO, {
    name: 'supply_request_confirmed',
    values: ['Amib International', '202/201 · 3 - Navy Blue'],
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
          { type: 'text', text: 'Amib International' },
          { type: 'text', text: '202/201 · 3 - Navy Blue' },
        ],
      }],
    },
  });
});

test('a template value is one line, never empty', () => {
  const out = P.template(TO, { name: 'account_linked', values: ['Amib\nInternational\t Ltd'] });
  assert.equal(out.template.components[0].parameters[0].text, 'Amib International Ltd');
  refuses(() => P.template(TO, { name: 'account_linked', values: ['  '] }));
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
