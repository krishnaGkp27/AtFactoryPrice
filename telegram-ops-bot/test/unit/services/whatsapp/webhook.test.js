'use strict';

/**
 * WA-1 — reading what Meta sends: the address check, the proof that a POST
 * is Meta's, and one POST turned into a flat list of events.
 *
 * The bodies come from `test/helpers/fakeMeta.js`, which builds them in the
 * shapes on Meta's own pages. Every name and number here is made up.
 */

const noNetwork = require('../../../helpers/noNetwork');
const test = require('node:test');
const assert = require('node:assert/strict');

const W = require('../../../../src/services/whatsapp/webhook');
const { createFakeMeta } = require('../../../helpers/fakeMeta');

const SAMPLE = { phone: '2348000000001', name: 'Sample Textiles Ltd', userId: 'NG.7Qm2x9Lk41Zt8Rb0' };
const OTHER = { phone: '2348000000002', name: 'Other Fabrics', userId: 'NG.B4n8Vt2Yq6Wc1Mz5' };
const NO_PHONE = { name: 'Sheena', userId: 'NG.Us3rN4meOnly0001', username: 'sheena' };

const flip = (hex, at) => `${hex.slice(0, at)}${hex[at] === '0' ? '1' : '0'}${hex.slice(at + 1)}`;

// ─── the address check ──────────────────────────────────────────────────────

test('the handshake answers the challenge when the token matches', () => {
  assert.deepEqual(
    W.verifyHandshake({ 'hub.mode': 'subscribe', 'hub.verify_token': 'vibecoding', 'hub.challenge': '1158201444' }, 'vibecoding'),
    { ok: true, challenge: '1158201444' },
  );
  // Some servers hand the query over as a nested object.
  assert.deepEqual(
    W.verifyHandshake({ hub: { mode: 'subscribe', verify_token: 'vibecoding', challenge: '42' } }, 'vibecoding'),
    { ok: true, challenge: '42' },
  );
});

test('the handshake refuses a wrong token, a wrong mode and a missing challenge', () => {
  const q = { 'hub.mode': 'subscribe', 'hub.verify_token': 'vibecoding', 'hub.challenge': '1' };
  assert.equal(W.verifyHandshake({ ...q, 'hub.verify_token': 'guess' }, 'vibecoding').reason, 'wrong_token');
  assert.equal(W.verifyHandshake({ ...q, 'hub.verify_token': '' }, 'vibecoding').reason, 'wrong_token');
  assert.equal(W.verifyHandshake({ ...q, 'hub.mode': 'unsubscribe' }, 'vibecoding').reason, 'wrong_mode');
  assert.equal(W.verifyHandshake({ ...q, 'hub.challenge': '' }, 'vibecoding').reason, 'no_challenge');
  assert.equal(W.verifyHandshake(null, 'vibecoding').ok, false);
});

test('a token that is almost right is refused', () => {
  const q = { 'hub.mode': 'subscribe', 'hub.challenge': '1' };
  for (const near of ['vibecodin', 'vibecoding2', 'v', 'Vibecoding', 'vibecodinG', 'ibecoding', 'vibe coding']) {
    assert.deepEqual(W.verifyHandshake({ ...q, 'hub.verify_token': near }, 'vibecoding'), { ok: false, reason: 'wrong_token' }, near);
  }
});

test('every character of the token counts, wherever it is changed', () => {
  const token = 'vibecoding-2026-Kano';
  const q = (t) => ({ 'hub.mode': 'subscribe', 'hub.verify_token': t, 'hub.challenge': '1' });
  assert.equal(W.verifyHandshake(q(token), token).ok, true);
  for (let at = 0; at < token.length; at++) {
    const near = `${token.slice(0, at)}${token[at] === 'x' ? 'y' : 'x'}${token.slice(at + 1)}`;
    assert.deepEqual(W.verifyHandshake(q(near), token), { ok: false, reason: 'wrong_token' }, `character ${at} changed`);
  }
});

test('a query key sent twice, or as an object, is never accepted', () => {
  // Express hands a repeated key over as a list. A list must not pass as the token.
  assert.equal(W.verifyHandshake({ 'hub.mode': 'subscribe', 'hub.verify_token': ['vibecoding'], 'hub.challenge': '1' }, 'vibecoding').ok, false);
  assert.equal(W.verifyHandshake({ 'hub.mode': ['subscribe'], 'hub.verify_token': 'vibecoding', 'hub.challenge': '1' }, 'vibecoding').ok, false);
  assert.equal(W.verifyHandshake({ 'hub.mode': 'subscribe', 'hub.verify_token': 'vibecoding', 'hub.challenge': ['1', '2'] }, 'vibecoding').ok, false);
  assert.equal(W.verifyHandshake({ 'hub.mode': 'subscribe', 'hub.verify_token': { toString: () => 'vibecoding' }, 'hub.challenge': '1' }, 'vibecoding').ok, false);
  assert.equal(W.verifyHandshake({ 'hub.mode': 'subscribe', 'hub.verify_token': 'vibecoding', 'hub.challenge': '1' }, ['vibecoding']).ok, false);
});

test('with no verify token configured the handshake accepts nothing', () => {
  const q = (token) => ({ 'hub.mode': 'subscribe', 'hub.verify_token': token, 'hub.challenge': '1' });
  assert.deepEqual(W.verifyHandshake(q(''), ''), { ok: false, reason: 'not_configured' });
  assert.deepEqual(W.verifyHandshake(q(''), undefined), { ok: false, reason: 'not_configured' });
  // A variable holding only a space or a new line is not a token.
  assert.deepEqual(W.verifyHandshake(q(' '), ' '), { ok: false, reason: 'not_configured' });
  assert.deepEqual(W.verifyHandshake(q('\n'), '\n'), { ok: false, reason: 'not_configured' });
  // Nor is one that only looks empty: characters that do not show.
  for (const ghost of ['\u200b', '\ufeff', '\u200b \u2060', '\u00a0', '\u2028']) {
    assert.deepEqual(W.verifyHandshake(q(ghost), ghost), { ok: false, reason: 'not_configured' }, `U+${ghost.codePointAt(0).toString(16)}`);
  }
});

test('a stray space or new line around the saved token does not lock Meta out', () => {
  const q = { 'hub.mode': 'subscribe', 'hub.verify_token': 'vibecoding', 'hub.challenge': '7' };
  assert.deepEqual(W.verifyHandshake(q, ' vibecoding\n'), { ok: true, challenge: '7' });
  assert.deepEqual(W.verifyHandshake({ ...q, 'hub.verify_token': 'vibecoding ' }, 'vibecoding'), { ok: true, challenge: '7' });
  // A pasted value often ends in a character that does not show.
  assert.deepEqual(W.verifyHandshake(q, 'vibecoding\u200b'), { ok: true, challenge: '7' });
  assert.deepEqual(W.verifyHandshake(q, '\ufeffvibecoding'), { ok: true, challenge: '7' });
  // Inside the word it is part of the word.
  assert.equal(W.verifyHandshake(q, 'vibe\u200bcoding').ok, false);
});

// ─── the signature ──────────────────────────────────────────────────────────

test('a body signed with the app secret is accepted', () => {
  const fake = createFakeMeta();
  const { raw, signature } = fake.signed(fake.inbound.text(SAMPLE, 'Hi'));
  assert.equal(W.verifySignature(raw, signature, fake.appSecret), true);
  assert.equal(W.verifySignature(raw.toString('utf8'), signature, fake.appSecret), true);
  assert.equal(W.verifySignature(raw, signature.toUpperCase().replace('SHA256=', 'sha256='), fake.appSecret), true);
  assert.equal(W.verifySignature(raw, ` ${signature} `, fake.appSecret), true, 'spaces around the header value are harmless');
});

test('one changed byte, another secret or a missing header is refused', () => {
  const fake = createFakeMeta();
  const { raw, signature } = fake.signed(fake.inbound.text(SAMPLE, 'Hi'));
  const tampered = Buffer.from(raw.toString('utf8').replace('"Hi"', '"Ho"'), 'utf8');
  assert.equal(W.verifySignature(tampered, signature, fake.appSecret), false);
  assert.equal(W.verifySignature(raw, signature, 'another-secret'), false);
  assert.equal(W.verifySignature(raw, '', fake.appSecret), false);
  assert.equal(W.verifySignature(raw, undefined, fake.appSecret), false);
  assert.equal(W.verifySignature(raw, 'sha1=abcdef', fake.appSecret), false);
  assert.equal(W.verifySignature(raw, `${signature}00`, fake.appSecret), false);
  assert.equal(W.verifySignature(null, signature, fake.appSecret), false);
});

test('a signature that is almost right is refused: every digit counts', () => {
  const fake = createFakeMeta();
  const { raw, signature } = fake.signed(fake.inbound.text(SAMPLE, 'Hi'));
  const hex = signature.slice('sha256='.length);
  assert.equal(hex.length, 64);
  for (let at = 0; at < 64; at++) {
    assert.equal(W.verifySignature(raw, `sha256=${flip(hex, at)}`, fake.appSecret), false, `digit ${at} changed`);
  }
  assert.equal(W.verifySignature(raw, `sha256=${hex.slice(0, 63)}`, fake.appSecret), false, 'one digit short');
  assert.equal(W.verifySignature(raw, `sha256=${hex}`, fake.appSecret), true);
});

test('a body or a header that is not what a server hands over is refused, never thrown on', () => {
  const fake = createFakeMeta();
  const body = fake.inbound.text(SAMPLE, 'Hi');
  const { raw, signature } = fake.signed(body);
  // The body already parsed (a JSON reader ran first): not the raw bytes.
  assert.equal(W.verifySignature(body, signature, fake.appSecret), false);
  assert.equal(W.verifySignature(12345, signature, fake.appSecret), false);
  assert.equal(W.verifySignature(raw, [signature], fake.appSecret), false);
  assert.equal(W.verifySignature(raw, { toString: () => signature }, fake.appSecret), false);
  assert.equal(W.verifySignature(raw, signature, [fake.appSecret]), false);
});

test('with no app secret configured nothing is accepted', () => {
  const fake = createFakeMeta();
  const { raw } = fake.signed(fake.inbound.text(SAMPLE, 'Hi'));
  // Even a signature that IS the HMAC with that empty or blank key.
  for (const blank of ['', ' ', '\n', '\t ']) {
    assert.equal(W.verifySignature(raw, W.sign(raw, blank), blank), false, JSON.stringify(blank));
  }
  assert.equal(W.verifySignature(raw, W.sign(raw, ''), undefined), false);
  assert.equal(W.verifySignature(raw, W.sign(raw, ''), null), false);
  // A secret that only LOOKS empty is no secret either.
  for (const ghost of ['\u200b', '\ufeff', ' \u200b\n', '\u2060\u200d', '\u00a0', '\u2028']) {
    assert.equal(W.verifySignature(raw, W.sign(raw, ghost), ghost), false, `U+${ghost.codePointAt(0).toString(16)}`);
  }
});

test('a secret saved with a stray new line still accepts Meta\'s genuine signature', () => {
  const fake = createFakeMeta({ appSecret: 'abc123' });
  const { raw, signature } = fake.signed(fake.inbound.text(SAMPLE, 'Hi'));
  assert.equal(W.verifySignature(raw, signature, 'abc123\n'), true);
  assert.equal(W.verifySignature(raw, signature, '  abc123 '), true);
  assert.equal(W.verifySignature(raw, signature, 'abc123\u200b'), true, 'a pasted zero-width space at the end');
  assert.equal(W.verifySignature(raw, signature, 'abc\u200b123'), false, 'inside the secret it is part of it');
});

test('the signature is made over the bytes exactly as they arrived', () => {
  const fake = createFakeMeta();
  const { raw, signature } = fake.signed(fake.inbound.text(SAMPLE, 'Hi'));
  // A byte more at either end is another body.
  assert.equal(W.verifySignature(Buffer.concat([Buffer.from(' '), raw]), signature, fake.appSecret), false);
  assert.equal(W.verifySignature(Buffer.concat([raw, Buffer.from('\n')]), signature, fake.appSecret), false);
  assert.equal(W.verifySignature(` ${raw.toString('utf8')}`, signature, fake.appSecret), false);
  // Bytes that are not valid text are signed as bytes, never as what they decode to.
  const odd = Buffer.concat([Buffer.from('{"a":"'), Buffer.from([0xff, 0xfe, 0xc3]), Buffer.from('"}')]);
  const oddSignature = W.sign(odd, fake.appSecret);
  assert.equal(W.verifySignature(odd, oddSignature, fake.appSecret), true);
  assert.equal(W.verifySignature(odd.toString('utf8'), oddSignature, fake.appSecret), false, 'decoded and encoded again it is another body');
  assert.equal(W.verifySignature(Buffer.from(odd.toString('utf8'), 'utf8'), oddSignature, fake.appSecret), false);
  // A body handed over as text is signed as its UTF-8 bytes.
  const words = '{"text":"caf\u00e9 \u{1F600} \u20a6500"}';
  assert.equal(W.verifySignature(words, W.sign(Buffer.from(words, 'utf8'), fake.appSecret), fake.appSecret), true);
  assert.equal(W.verifySignature(words, W.sign(Buffer.from(words, 'latin1'), fake.appSecret), fake.appSecret), false);
});

test('a body that was parsed and written again does not pass as the original', () => {
  const fake = createFakeMeta();
  const raw = Buffer.from('{"object":"whatsapp_business_account",  "entry":[]}', 'utf8');
  const signature = W.sign(raw, fake.appSecret);
  assert.equal(W.verifySignature(raw, signature, fake.appSecret), true);
  const rewritten = Buffer.from(JSON.stringify(JSON.parse(raw.toString('utf8'))), 'utf8');
  assert.equal(W.verifySignature(rewritten, signature, fake.appSecret), false);
});

// ─── parse: what a person sends ─────────────────────────────────────────────

test('a text message becomes one message event', () => {
  const fake = createFakeMeta();
  const { ok, events } = W.parse(fake.inbound.text(SAMPLE, 'Hi AtFactoryPrice, please send my order updates here'));
  assert.equal(ok, true);
  assert.equal(events.length, 1);
  const e = events[0];
  assert.equal(e.kind, 'message');
  assert.equal(e.type, 'text');
  assert.equal(e.text, 'Hi AtFactoryPrice, please send my order updates here');
  assert.deepEqual(e.from, { phone: '2348000000001', userId: 'NG.7Qm2x9Lk41Zt8Rb0', name: 'Sample Textiles Ltd', username: '' });
  assert.equal(e.phoneNumberId, fake.phoneNumberId);
  assert.equal(e.wabaId, fake.wabaId);
  assert.equal(e.at, fake.now);
  assert.equal(e.dedupeKey, `m:${e.id}`);
  assert.equal(e.reply, null);
});

test('parse reads the raw bytes as well as the parsed body', () => {
  const fake = createFakeMeta();
  const { raw } = fake.signed(fake.inbound.text(SAMPLE, 'Hi'));
  assert.equal(W.parse(raw).events[0].text, 'Hi');
  assert.equal(W.parse(raw.toString('utf8')).events[0].text, 'Hi');
  // The bytes are UTF-8: an accent, a naira sign and an emoji arrive as they were typed.
  const words = 'caf\u00e9 \u20a6500 \u{1F600}';
  const marked = fake.signed(fake.inbound.text({ ...SAMPLE, name: 'Ad\u00e9 Stores' }, words)).raw;
  const e = W.parse(marked).events[0];
  assert.equal(e.text, words);
  assert.equal(e.from.name, 'Ad\u00e9 Stores');
});

test('a tapped reply button carries its id and the message it answered', () => {
  const fake = createFakeMeta();
  const e = W.parse(fake.inbound.button(SAMPLE, 'optin:yes', 'Agree', 'wamid.FAKE0007')).events[0];
  assert.equal(e.type, 'interactive');
  assert.deepEqual(e.reply, { via: 'button', id: 'optin:yes', title: 'Agree' });
  assert.equal(e.contextId, 'wamid.FAKE0007');
  assert.equal(e.text, '');
});

test('a chosen list row carries its id', () => {
  const fake = createFakeMeta();
  const e = W.parse(fake.inbound.list(SAMPLE, 'd|202/201', '202/201', '28B supplied of 48B allocated')).events[0];
  assert.deepEqual(e.reply, { via: 'list', id: 'd|202/201', title: '202/201' });
  assert.equal(e.text, '');
});

test('a button on a template answers in its own shape and is read the same way', () => {
  const fake = createFakeMeta();
  const e = W.parse(fake.inbound.templateButton(SAMPLE, 'My Collection')).events[0];
  assert.equal(e.type, 'button');
  assert.deepEqual(e.reply, { via: 'template_button', id: 'My Collection', title: 'My Collection' });
  const custom = W.parse(fake.inbound.templateButton(SAMPLE, 'My Collection', 'open_collection')).events[0];
  assert.deepEqual(custom.reply, { via: 'template_button', id: 'open_collection', title: 'My Collection' });
  // Meta's page shows the template's own message id as the context of the tap.
  const answered = W.parse(fake.inbound.templateButton(SAMPLE, 'My Collection', 'open_collection', 'wamid.TEMPLATE1')).events[0];
  assert.equal(answered.contextId, 'wamid.TEMPLATE1');
  assert.equal(e.contextId, 'wamid.FAKE0000');
});

test('a picture and a voice note are named, never read as typed words', () => {
  const fake = createFakeMeta();
  const pic = W.parse(fake.inbound.image(SAMPLE, 'STOP')).events[0];
  assert.equal(pic.type, 'image');
  assert.equal(pic.media.kind, 'image');
  assert.equal(pic.media.mime, 'image/jpeg');
  assert.equal(pic.media.caption, 'STOP');
  assert.equal(pic.text, '', 'a caption is not the person typing STOP');
  assert.equal(pic.reply, null);
  const voice = W.parse(fake.inbound.voice(SAMPLE)).events[0];
  assert.equal(voice.media.kind, 'voice');
  assert.equal(voice.text, '');
});

test('a number is taken only from Meta\'s share-contact button', () => {
  const fake = createFakeMeta();
  const asked = W.parse(fake.inbound.contactShared(NO_PHONE, '2348000000001')).events[0];
  assert.equal(asked.type, 'contacts');
  assert.deepEqual(asked.contactRequest, { phone: '2348000000001', written: '+2348000000001' });
  assert.equal(asked.from.phone, '');
  assert.equal(asked.from.userId, 'NG.Us3rN4meOnly0001');
  assert.equal(asked.from.username, 'sheena');
  // A card picked by hand from the phone book can be anybody's number.
  const byHand = W.parse(fake.inbound.contactCard(NO_PHONE, '2348000000001')).events[0];
  assert.equal(byHand.contactRequest, null);
  assert.equal(byHand.sharedContacts, 1);
});

test('the share-contact answer counts only as the one card of its message', () => {
  const fake = createFakeMeta();
  const card = (origin, number) => ({ origin, phones: [{ phone: `+${number}`, wa_id: number, type: 'CELL' }] });
  const withCards = (cards) => {
    const body = fake.inbound.contactShared(NO_PHONE, '2348000000001');
    body.entry[0].changes[0].value.messages[0].contacts = cards;
    return W.parse(body).events[0];
  };
  // A second card beside it: which is the person's own? Neither is taken.
  const two = withCards([card('contact_request', '2348000000001'), card('other', '2348000000002')]);
  assert.equal(two.contactRequest, null);
  assert.equal(two.sharedContacts, 2);
  assert.equal(withCards([card('other', '2348000000002'), card('contact_request', '2348000000001')]).contactRequest, null);
  assert.equal(withCards([]).contactRequest, null);
  // Meta's own digits for the number, and the number as the card shows it, are kept apart.
  const differ = withCards([{ origin: 'contact_request', phones: [{ phone: '+234 800 000 0009', wa_id: '2348000000001', type: 'CELL' }] }]);
  assert.deepEqual(differ.contactRequest, { phone: '2348000000001', written: '+234 800 000 0009' });
  const noWaId = withCards([{ origin: 'contact_request', phones: [{ phone: '+234 800 000 0009' }] }]);
  // With no id from Meta there are no digits of Meta's: only what the card shows, for the builder to judge.
  assert.deepEqual(noWaId.contactRequest, { phone: '', written: '+234 800 000 0009' });
  assert.deepEqual(withCards([{ origin: 'contact_request', phones: [{ phone: ' 0800 000 0009 ' }] }]).contactRequest, { phone: '', written: '0800 000 0009' });
  assert.equal(withCards([{ origin: 'contact_request', phones: [{}] }]).contactRequest, null);
  assert.equal(withCards([{ origin: 'contact_request' }]).contactRequest, null);
});

test('a person with a username arrives with Meta\'s id and no phone number', () => {
  const fake = createFakeMeta();
  const e = W.parse(fake.inbound.text(NO_PHONE, 'Hello')).events[0];
  assert.deepEqual(e.from, { phone: '', userId: 'NG.Us3rN4meOnly0001', name: 'Sheena', username: 'sheena' });
});

// ─── parse: who a message is from ───────────────────────────────────────────

test('two people in one update: each message is given its own sender', () => {
  const fake = createFakeMeta();
  const body = fake.together(fake.inbound.text(SAMPLE, 'from the first'), fake.inbound.text(NO_PHONE, 'from the second'), fake.inbound.button(OTHER, 'optin:yes', 'Agree'));
  const value = body.entry[0].changes[0].value;
  assert.equal(value.contacts.length, 3);
  const [a, b, c] = W.parse(body).events;
  assert.deepEqual(a.from, { phone: '2348000000001', userId: 'NG.7Qm2x9Lk41Zt8Rb0', name: 'Sample Textiles Ltd', username: '' });
  // The person with no number is never lent the first contact's number.
  assert.deepEqual(b.from, { phone: '', userId: 'NG.Us3rN4meOnly0001', name: 'Sheena', username: 'sheena' });
  assert.deepEqual(c.from, { phone: '2348000000002', userId: 'NG.B4n8Vt2Yq6Wc1Mz5', name: 'Other Fabrics', username: '' });
  // The same whatever order Meta lists the contacts in.
  value.contacts.reverse();
  assert.deepEqual(W.parse(body).events.map((e) => e.from.name), ['Sample Textiles Ltd', 'Sheena', 'Other Fabrics']);
});

test('a contact that is somebody else is never lent to a message', () => {
  const fake = createFakeMeta();
  const body = fake.inbound.text(SAMPLE, 'Hi');
  const value = body.entry[0].changes[0].value;
  // The update's only contact names another person.
  value.contacts = [{ profile: { name: 'Victim Ltd' }, wa_id: '2348000000009', user_id: 'NG.V1ct1mAccount0001' }];
  assert.deepEqual(W.parse(body).events[0].from, { phone: '2348000000001', userId: 'NG.7Qm2x9Lk41Zt8Rb0', name: '', username: '' });
  // Same phone, another id: the id stands against it.
  value.contacts = [{ profile: { name: 'Victim Ltd' }, wa_id: '2348000000001', user_id: 'NG.V1ct1mAccount0001' }];
  assert.deepEqual(W.parse(body).events[0].from, { phone: '2348000000001', userId: 'NG.7Qm2x9Lk41Zt8Rb0', name: '', username: '' });
  // A message with a phone only, and a contact for another phone.
  delete value.messages[0].from_user_id;
  value.contacts = [{ profile: { name: 'Victim Ltd' }, wa_id: '2348000000009', user_id: 'NG.V1ct1mAccount0001' }];
  assert.deepEqual(W.parse(body).events[0].from, { phone: '2348000000001', userId: '', name: '', username: '' });
});

test('what the message itself says of its sender always stands', () => {
  const fake = createFakeMeta();
  const body = fake.inbound.text(SAMPLE, 'Hi');
  const value = body.entry[0].changes[0].value;
  // The contact is the same person by Meta's id but lists another number: the message's own number stands.
  value.contacts = [{ profile: { name: 'Sample Textiles Ltd' }, wa_id: '2348000000007', user_id: 'NG.7Qm2x9Lk41Zt8Rb0' }];
  assert.deepEqual(W.parse(body).events[0].from, { phone: '2348000000001', userId: 'NG.7Qm2x9Lk41Zt8Rb0', name: 'Sample Textiles Ltd', username: '' });
  // Two contacts: one shares the message's NUMBER under another id, one carries the message's ID. The id decides.
  value.contacts = [
    { profile: { name: 'Wrong Person' }, wa_id: '2348000000001', user_id: 'NG.B4n8Vt2Yq6Wc1Mz5' },
    { profile: { name: 'Right Person' }, wa_id: '2348000000005', user_id: 'NG.7Qm2x9Lk41Zt8Rb0' },
  ];
  assert.deepEqual(W.parse(body).events[0].from, { phone: '2348000000001', userId: 'NG.7Qm2x9Lk41Zt8Rb0', name: 'Right Person', username: '' });
  // A contact that names nobody (no number, no id) proves nothing about a message that carries an id.
  value.contacts = [{ profile: { name: 'Anybody' } }];
  assert.deepEqual(W.parse(body).events[0].from, { phone: '2348000000001', userId: 'NG.7Qm2x9Lk41Zt8Rb0', name: '', username: '' });
  delete value.messages[0].from;
  assert.deepEqual(W.parse(body).events[0].from, { phone: '', userId: 'NG.7Qm2x9Lk41Zt8Rb0', name: '', username: '' });
});

test('a contact for the same person adds what the message did not carry', () => {
  const fake = createFakeMeta();
  const body = fake.inbound.text(SAMPLE, 'Hi');
  const value = body.entry[0].changes[0].value;
  // An older shape: the message has the phone only; the contact, matched on it, gives the id and the name.
  delete value.messages[0].from_user_id;
  assert.deepEqual(W.parse(body).events[0].from, { phone: '2348000000001', userId: 'NG.7Qm2x9Lk41Zt8Rb0', name: 'Sample Textiles Ltd', username: '' });
  // A message that names nobody takes the update's only contact.
  delete value.messages[0].from;
  assert.deepEqual(W.parse(body).events[0].from, { phone: '2348000000001', userId: 'NG.7Qm2x9Lk41Zt8Rb0', name: 'Sample Textiles Ltd', username: '' });
  // With two contacts and no id on the message there is no telling: nobody.
  value.contacts.push({ profile: { name: 'Other Fabrics' }, wa_id: '2348000000002', user_id: 'NG.B4n8Vt2Yq6Wc1Mz5' });
  assert.deepEqual(W.parse(body).events[0].from, { phone: '', userId: '', name: '', username: '' });
});

test('a changed number arrives as Meta sends it: no contact, the old number as sender', () => {
  const fake = createFakeMeta();
  fake.person(SAMPLE);
  const body = fake.inbound.changedNumber(SAMPLE, '2348000000077', 'NG.N3wIdAfterChange01');
  const value = body.entry[0].changes[0].value;
  assert.equal('contacts' in value, false);
  assert.equal('from_user_id' in value.messages[0], false);
  const e = W.parse(body).events[0];
  assert.equal(e.type, 'system');
  assert.deepEqual(e.system, {
    type: 'user_changed_number',
    phone: '2348000000077',
    userId: 'NG.N3wIdAfterChange01',
    previousUserId: 'NG.7Qm2x9Lk41Zt8Rb0',
  });
  // The account is found by the OLD number or by previousUserId, never by from.userId.
  assert.deepEqual(e.from, { phone: '2348000000001', userId: '', name: '', username: '' });
  assert.equal(fake.windowOpen('2348000000077'), false, 'a notice from Meta is not the person writing');
});

test('a changed id with no number to share names the person by the old id alone', () => {
  const fake = createFakeMeta();
  fake.person(NO_PHONE);
  const e = W.parse(fake.inbound.changedUserId(NO_PHONE, 'NG.Us3rN4meOnly0002')).events[0];
  assert.equal(e.type, 'system');
  assert.deepEqual(e.system, { type: 'user_changed_user_id', phone: '', userId: 'NG.Us3rN4meOnly0002', previousUserId: 'NG.Us3rN4meOnly0001' });
  assert.deepEqual(e.from, { phone: '', userId: '', name: '', username: '' });
});

test('one of Meta\'s own notices never borrows the identity of a person in the same update', () => {
  const fake = createFakeMeta();
  fake.person(NO_PHONE);
  // A customer's text and a notice about somebody else, folded into one update with one contact.
  const body = fake.together(fake.inbound.text(SAMPLE, 'Hi'), fake.inbound.changedUserId(NO_PHONE, 'NG.Us3rN4meOnly0002'));
  const value = body.entry[0].changes[0].value;
  assert.equal(value.contacts.length, 1);
  assert.equal(value.messages.length, 2);
  const [text, notice] = W.parse(body).events;
  assert.equal(text.from.name, 'Sample Textiles Ltd');
  assert.equal(notice.type, 'system');
  assert.deepEqual(notice.from, { phone: '', userId: '', name: '', username: '' });
  assert.equal(notice.system.previousUserId, 'NG.Us3rN4meOnly0001');
  // Alone in its update beside one contact (a shape Meta does not send): still nobody's.
  const alone = fake.inbound.changedUserId({ name: 'X', userId: 'NG.Xx00000000000001' }, 'NG.Xx00000000000002');
  alone.entry[0].changes[0].value.contacts = [{ profile: { name: 'Sample Textiles Ltd' }, wa_id: '2348000000001', user_id: SAMPLE.userId }];
  assert.deepEqual(W.parse(alone).events[0].from, { phone: '', userId: '', name: '', username: '' });
});

test('a message that names nobody takes the only contact only when it is the only message', () => {
  const contact = { profile: { name: 'Sample Textiles Ltd' }, wa_id: '2348000000001', user_id: SAMPLE.userId };
  const nameless = (id) => ({ id, timestamp: '1795942800', type: 'text', text: { body: 'x' } });
  const parse = (messages) => W.parse({ object: 'whatsapp_business_account', entry: [{ id: '1', changes: [{ field: 'messages', value: { contacts: [contact], messages } }] }] }).events;
  assert.equal(parse([nameless('wamid.1')])[0].from.name, 'Sample Textiles Ltd');
  assert.deepEqual(parse([nameless('wamid.1'), nameless('wamid.2')]).map((e) => e.from.name), ['', '']);
  // A message that names somebody by id alone is never given a stranger's contact.
  const [e] = parse([{ ...nameless('wamid.3'), from_user_id: 'NG.An0therPerson00001' }]);
  assert.deepEqual(e.from, { phone: '', userId: 'NG.An0therPerson00001', name: '', username: '' });
});

test('a message type Meta cannot pass on is named with its error', () => {
  const fake = createFakeMeta();
  const e = W.parse(fake.inbound.unsupported(SAMPLE)).events[0];
  assert.equal(e.type, 'unsupported:poll');
  assert.equal(e.errors[0].code, 131051);
  assert.equal(e.errors[0].details, 'Message type is currently not supported.');
});

// ─── parse: delivery reports ────────────────────────────────────────────────

test('a delivery report says whether the message is of a kind Meta bills', () => {
  const fake = createFakeMeta();
  const free = W.parse(fake.status('wamid.X1', 'delivered', { pricing: fake.pricing.freeTier })).events[0];
  assert.equal(free.kind, 'status');
  assert.equal(free.status, 'delivered');
  assert.equal(free.billable, false);
  assert.equal(free.pricing.subtype, 'free_tier');
  assert.equal(free.dedupeKey, 's:wamid.X1:delivered');

  const paid = W.parse(fake.status('wamid.X2', 'delivered', { pricing: fake.pricing.paidService })).events[0];
  assert.equal(paid.billable, true);
  assert.equal(paid.pricing.category, 'service');

  const read = W.parse(fake.status('wamid.X4', 'read')).events[0];
  assert.equal(read.billable, null, 'this report carried no price');
  assert.equal(read.pricing, null);
  assert.equal('charged' in read, false, 'a report never claims the message was charged');
});

test('a price on a sent report means billable, not charged: Meta charges on delivery', () => {
  const fake = createFakeMeta();
  const sent = W.parse(fake.status('wamid.X3', 'sent', { pricing: fake.pricing.marketing })).events[0];
  assert.equal(sent.status, 'sent');
  assert.equal(sent.billable, true);
  assert.equal(sent.pricing.category, 'marketing');
  assert.equal('charged' in sent, false);
});

test('billable follows pricing.type, with Meta\'s retiring flag only as the fallback', () => {
  assert.equal(W.billableOf({ type: 'regular', billable: false }), true);
  assert.equal(W.billableOf({ type: 'free_customer_service', billable: true }), false);
  assert.equal(W.billableOf({ type: 'free_entry_point' }), false);
  assert.equal(W.billableOf({ type: 'free_group_customer_service' }), false);
  assert.equal(W.billableOf({ billable: true }), true);
  assert.equal(W.billableOf({ billable: false }), false);
  assert.equal(W.billableOf({}), null);
  assert.equal(W.billableOf(null), null);
  assert.equal(W.billableOf({ type: { toString: 1 } }), null);
});

test('a report names the person by the same id their messages carry', () => {
  const fake = createFakeMeta();
  fake.inbound.text(SAMPLE, 'Hi');
  const e = W.parse(fake.status('wamid.NONE', 'delivered', { to: '+2348000000001' })).events[0];
  assert.deepEqual(e.to, { phone: '2348000000001', userId: 'NG.7Qm2x9Lk41Zt8Rb0' });
});

test('a failed report carries Meta\'s code and the bot\'s own callback data', async () => {
  const fake = createFakeMeta();
  const { createClient } = require('../../../../src/services/whatsapp/graphClient');
  const P = require('../../../../src/services/whatsapp/payloads');
  const client = createClient({ accessToken: fake.accessToken, phoneNumberId: fake.phoneNumberId, fetchImpl: fake.fetch });
  // Nobody wrote, so the window is closed; Meta accepts and then reports failure.
  const sent = await client.send(P.text('+2348000000001', 'Your request is confirmed.', { opaque: 'out-41' }));
  const [body] = fake.deliveryReports();
  const e = W.parse(body).events[0];
  assert.equal(e.id, sent.id);
  assert.equal(e.status, 'failed');
  assert.equal(e.errors[0].code, 131047);
  assert.equal(e.opaque, 'out-41');
  assert.equal(e.to.phone, '2348000000001');
  assert.equal(e.billable, null);
});

// ─── parse: the rest ────────────────────────────────────────────────────────

test('one POST with many updates gives every event, in order', () => {
  const fake = createFakeMeta();
  const body = fake.batch(
    fake.inbound.text(SAMPLE, 'Hi'),
    fake.status('wamid.X1', 'sent'),
    fake.status('wamid.X1', 'delivered', { pricing: fake.pricing.freeTier }),
    fake.inbound.button(SAMPLE, 'optin:yes', 'Agree'),
  );
  const { events } = W.parse(body);
  assert.deepEqual(events.map((e) => e.kind), ['message', 'status', 'status', 'message']);
  assert.equal(new Set(events.map((e) => e.dedupeKey)).size, 4);
});

test('the same update delivered twice has the same key; two different updates never share one', () => {
  const fake = createFakeMeta();
  const again = (body) => W.parse(JSON.parse(JSON.stringify(body))).events[0].dedupeKey;
  const key = (body) => W.parse(body).events[0].dedupeKey;

  const message = fake.inbound.text(SAMPLE, 'Hi');
  assert.ok(key(message));
  assert.equal(key(message), again(message));
  assert.notEqual(key(message), key(fake.inbound.text(SAMPLE, 'Hi')));

  const delivered = fake.status('wamid.X1', 'delivered');
  assert.equal(key(delivered), again(delivered));
  assert.notEqual(key(delivered), key(fake.status('wamid.X1', 'read')));
  assert.notEqual(key(delivered), key(fake.status('wamid.X2', 'delivered')));

  const approved = fake.accountEvent('message_template_status_update', { event: 'APPROVED', message_template_name: 'account_linked' });
  const paused = fake.accountEvent('message_template_status_update', { event: 'PAUSED', message_template_name: 'account_linked' });
  assert.match(key(approved), /^a:message_template_status_update:[0-9a-f]{24}$/);
  assert.equal(key(approved), again(approved));
  assert.notEqual(key(approved), key(paused));
  // The same decision reported at another time is another event.
  fake.now += 60000;
  assert.notEqual(key(approved), key(fake.accountEvent('message_template_status_update', { event: 'APPROVED', message_template_name: 'account_linked' })));

  const pref = (value, at) => fake.accountEvent('user_preferences', {
    user_preferences: [{ wa_id: '2348000000001', user_id: SAMPLE.userId, category: 'marketing_messages', value, timestamp: at }],
  });
  assert.match(key(pref('stop', 1795942800)), /^p:[0-9a-f]{24}$/);
  assert.equal(key(pref('stop', 1795942800)), again(pref('stop', 1795942800)));
  assert.notEqual(key(pref('stop', 1795942800)), key(pref('resume', 1795942800)));
  assert.notEqual(key(pref('stop', 1795942800)), key(pref('stop', 1795942900)));
});

test('an id that is not text is no id and gives no key; a very long one gives a short key', () => {
  const base = (id, status = 'sent') => ({ object: 'whatsapp_business_account', entry: [{ id: '1', changes: [{ field: 'messages', value: { messages: [{ id, type: 'text', text: { body: 'x' } }], statuses: [{ id, status }] } }] }] });
  // Meta's ids are text. A yes/no or a number must not pass for the text that spells it.
  for (const odd of [{ a: 1 }, { b: 2 }, ['x'], null, true, false, 1, 0, 1.5]) {
    const [m, s] = W.parse(base(odd)).events;
    assert.equal(m.id, '', JSON.stringify(odd));
    assert.equal(s.id, '');
    assert.equal(m.dedupeKey, '');
    assert.equal(s.dedupeKey, '');
  }
  assert.equal(W.parse(base('true')).events[0].dedupeKey, 'm:true');
  assert.equal(W.parse(base('1')).events[0].dedupeKey, 'm:1');
  const long = W.parse(base('w'.repeat(5000))).events;
  assert.match(long[0].dedupeKey, /^m:h[0-9a-f]{40}$/);
  assert.match(long[1].dedupeKey, /^s:h[0-9a-f]{40}:sent$/);
  assert.notEqual(long[0].dedupeKey, W.parse(base('v'.repeat(5000))).events[0].dedupeKey);
  // An id of exactly 200 characters stands as it is; one more and it is hashed.
  assert.equal(W.parse(base('w'.repeat(200))).events[0].dedupeKey, `m:${'w'.repeat(200)}`);
  assert.match(W.parse(base('w'.repeat(201))).events[0].dedupeKey, /^m:h[0-9a-f]{40}$/);
});

test('a key is never long, and two different updates never join into the same key', () => {
  const report = (id, status) => W.parse({ object: 'whatsapp_business_account', entry: [{ id: '1', changes: [{ field: 'messages', value: { statuses: [{ id, status }] } }] }] }).events[0].dedupeKey;
  // The separator inside an id or a status word must not let two pairs read alike.
  assert.notEqual(report('a:delivered', 'read'), report('a', 'delivered:read'));
  assert.notEqual(report('a', 'b:c'), report('a:b', 'c'));
  assert.notEqual(report('a b', 'read'), report('a', 'b read'));
  assert.equal(report('wamid.X1', 'DELIVERED'), 's:wamid.X1:delivered');
  // A status word of any length gives a short key.
  assert.ok(report('wamid.A', 'x'.repeat(2500000)).length < 100);
  assert.notEqual(report('wamid.A', 'x'.repeat(300)), report('wamid.A', 'y'.repeat(300)));
  // A report with no status word has no key.
  assert.equal(report('wamid.A', ''), '');
  assert.equal(report('wamid.A', undefined), '');
});

test('a value that cannot be written out has no key, never a key shared with another', () => {
  const deep = (leaf) => { let v = { leaf }; for (let i = 0; i < 20000; i++) v = { v }; return v; };
  const account = (value) => W.parse({ object: 'whatsapp_business_account', entry: [{ id: '1', time: 1795942800, changes: [{ field: 'account_update', value }] }] }).events[0];
  assert.throws(() => JSON.stringify(deep(1)), RangeError, 'the fixture is too deep to write out');
  assert.equal(account(deep(1)).dedupeKey, '');
  assert.equal(account(deep(2)).dedupeKey, '');
  const pref = (extra) => W.parse({ object: 'whatsapp_business_account', entry: [{ id: '1', changes: [{ field: 'user_preferences', value: { user_preferences: [{ wa_id: '2348000000001', value: 'stop', extra }] } }] }] }).events[0];
  assert.equal(pref(deep(1)).dedupeKey, '');
  assert.equal(pref(deep(2)).dedupeKey, '');
  assert.match(pref('x').dedupeKey, /^p:[0-9a-f]{24}$/);
});

test('a time that is not a plausible time is no time, so storing the event can never fail on it', () => {
  const at = (timestamp) => {
    const body = { object: 'whatsapp_business_account', entry: [{ id: '1', changes: [{ field: 'messages', value: { messages: [{ id: 'wamid.T', timestamp, type: 'text', text: { body: 'x' } }], statuses: [{ id: 'wamid.T', status: 'sent', timestamp }] } }] }] };
    const [m, s] = W.parse(body).events;
    assert.equal(m.at, s.at);
    return m.at;
  };
  assert.equal(at('1795942800'), 1795942800000);
  assert.equal(at(1795942800), 1795942800000);
  assert.equal(at('1795942800.25'), 1795942800250);
  assert.equal(at(978307200), 978307200000, 'the first second of 2001');
  assert.equal(at(4102444799), 4102444799000, 'the last second of 2099');
  for (const odd of ['1e308', 1e308, '99999999999999999', '1795942800000', 978307199, 4102444800, 0, -5, '', ' ', 'soon', NaN, Infinity, null, undefined, true, {}, [1795942800]]) {
    assert.equal(at(odd), null, `timestamp ${JSON.stringify(odd)}`);
  }
  // Whatever comes back can be written as a date.
  for (const good of ['1795942800', 978307200, 4102444799]) {
    assert.doesNotThrow(() => new Date(at(good)).toISOString());
  }
});

test('a tapped id and the callback data are text or nothing', () => {
  const fake = createFakeMeta();
  const tap = fake.inbound.button(SAMPLE, 'optin:yes', 'Agree');
  tap.entry[0].changes[0].value.messages[0].interactive.button_reply.id = 42;
  assert.deepEqual(W.parse(tap).events[0].reply, { via: 'button', id: '', title: 'Agree' });
  const row = fake.inbound.list(SAMPLE, 'd|1', '9006');
  row.entry[0].changes[0].value.messages[0].interactive.list_reply.id = 7;
  assert.equal(W.parse(row).events[0].reply.id, '');
  row.entry[0].changes[0].value.messages[0].context.id = 7;
  assert.equal(W.parse(row).events[0].contextId, '');
  const report = fake.status('wamid.X1', 'delivered');
  report.entry[0].changes[0].value.statuses[0].biz_opaque_callback_data = 41;
  assert.equal(W.parse(report).events[0].opaque, '');
  report.entry[0].changes[0].value.statuses[0].recipient_user_id = 5;
  assert.equal(W.parse(report).events[0].to.userId, '');
  // The same for the ids inside one of Meta's notices and inside a preference.
  const notice = fake.inbound.changedUserId(NO_PHONE, 'NG.Us3rN4meOnly0002');
  notice.entry[0].changes[0].value.messages[0].system.user_id = 12;
  notice.entry[0].changes[0].value.messages[0].system.previous_user_id = 34;
  assert.deepEqual([W.parse(notice).events[0].system.userId, W.parse(notice).events[0].system.previousUserId], ['', '']);
  const pref = fake.accountEvent('user_preferences', { user_preferences: [{ wa_id: 2348000000001, user_id: 99, category: 'marketing_messages', value: 'stop' }] });
  assert.deepEqual(W.parse(pref).events[0].who, { phone: '2348000000001', userId: '' });
});

test('a template decision is an account event with its plain facts', () => {
  const fake = createFakeMeta();
  const body = fake.accountEvent('message_template_status_update', {
    event: 'APPROVED', message_template_id: 1689556908129832, message_template_name: 'supply_request_confirmed',
    message_template_language: 'en', reason: 'NONE', other_info: { title: 'x' },
  });
  const e = W.parse(body).events[0];
  assert.equal(e.kind, 'account');
  assert.equal(e.field, 'message_template_status_update');
  assert.deepEqual(e.facts, {
    event: 'APPROVED', message_template_id: 1689556908129832, message_template_name: 'supply_request_confirmed',
    message_template_language: 'en', reason: 'NONE',
  });
  assert.equal(e.wabaId, fake.wabaId);
  // The whole value is passed on beside the flat facts: a nested part is not lost.
  assert.deepEqual(e.value.other_info, { title: 'x' });
});

test('a message of a kind the bot does not read is named by its type and borrows nothing from another kind', () => {
  const fake = createFakeMeta();
  const body = fake.inbound.text(SAMPLE, 'x');
  const m = body.entry[0].changes[0].value.messages[0];
  delete m.text;
  m.type = 'location';
  m.location = { latitude: 6.45, longitude: 3.39 };
  // Parts that belong to other kinds, present by mistake: none of them is read.
  m.system = { type: 'user_changed_number', wa_id: '2348000000055' };
  m.button = { payload: 'P', text: 'Yes' };
  const e = W.parse(body).events[0];
  assert.equal(e.type, 'location');
  assert.equal(e.system, null, 'only a system message has a system part');
  assert.equal(e.reply, null);
  assert.equal(e.media, null);
  assert.equal(e.text, '');
  assert.equal(e.from.userId, SAMPLE.userId);
});

test('an odd key in an account event cannot disturb the facts', () => {
  const fake = createFakeMeta();
  const raw = `{"object":"whatsapp_business_account","entry":[{"id":"${fake.wabaId}","time":1,"changes":[{"field":"account_update","value":{"event":"VERIFIED_ACCOUNT","__proto__":"polluted","constructor":"x"}}]}]}`;
  const e = W.parse(raw).events[0];
  assert.equal(e.facts.event, 'VERIFIED_ACCOUNT');
  assert.equal(e.facts.constructor, 'x');
  assert.equal(Object.getPrototypeOf(e.facts), Object.prototype);
  assert.equal(Object.prototype.hasOwnProperty.call(e.facts, '__proto__'), false);
  assert.equal({}.polluted, undefined);
});

test('an error Meta reports about the account is passed on every time it occurs', () => {
  const fake = createFakeMeta();
  const errors = [{ code: 130429, title: 'Rate limit hit', message: 'Rate limit hit', error_data: { details: 'Message failed to send because there were too many messages sent from this phone number in a short period of time' } }];
  const alone = W.parse(fake.valueErrors(errors)).events;
  assert.equal(alone.length, 1);
  assert.equal(alone[0].kind, 'account');
  assert.equal(alone[0].field, 'messages.errors');
  // It says which number and which account it is about, as every event does.
  assert.equal(alone[0].phoneNumberId, fake.phoneNumberId);
  assert.equal(alone[0].wabaId, fake.wabaId);
  assert.deepEqual(alone[0].value.errors, [{ code: 130429, title: 'Rate limit hit', details: errors[0].error_data.details }]);
  // No once-only key: the same error tomorrow is a new event, not a repeat to drop.
  assert.equal(alone[0].dedupeKey, '');
  // Reported also when the same update carries a delivery report.
  const beside = W.parse(fake.valueErrors(errors, fake.status('wamid.X1', 'delivered'))).events;
  assert.deepEqual(beside.map((e) => e.kind), ['status', 'account']);
  assert.equal(beside[1].field, 'messages.errors');
});

test('a marketing stop set in WhatsApp is a preference event', () => {
  const fake = createFakeMeta();
  const body = fake.accountEvent('user_preferences', {
    messaging_product: 'whatsapp',
    metadata: { display_phone_number: fake.displayNumber, phone_number_id: fake.phoneNumberId },
    user_preferences: [{ wa_id: '2348000000001', user_id: 'NG.1', detail: 'User requested to stop marketing messages', category: 'marketing_messages', value: 'STOP', timestamp: 1795942800 }],
  });
  const e = W.parse(body).events[0];
  assert.equal(e.kind, 'preference');
  assert.deepEqual(e.who, { phone: '2348000000001', userId: 'NG.1' });
  assert.equal(e.category, 'marketing_messages');
  assert.equal(e.value, 'stop');
  assert.equal(e.at, 1795942800000);
  assert.equal(e.phoneNumberId, fake.phoneNumberId);
});

test('a body that is not WhatsApp\'s is answered and skipped', () => {
  assert.deepEqual(W.parse({ object: 'page', entry: [{ id: '1' }] }), { ok: true, foreign: true, events: [] });
});

test('parse never throws on a body it cannot read', () => {
  assert.deepEqual(W.parse('not json at all'), { ok: false, reason: 'not_json', events: [] });
  assert.deepEqual(W.parse(Buffer.from('{"object":')), { ok: false, reason: 'not_json', events: [] });
  assert.deepEqual(W.parse(null), { ok: false, reason: 'not_an_object', events: [] });
  assert.deepEqual(W.parse([]), { ok: false, reason: 'not_an_object', events: [] });
  assert.deepEqual(W.parse(42), { ok: false, reason: 'not_an_object', events: [] });
  // Right envelope, nonsense inside: every level is tolerated.
  const odd = {
    object: 'whatsapp_business_account',
    entry: [null, 7, { id: 5, changes: 'x' }, { changes: [null, { field: 'messages' }, { field: 'messages', value: { messages: [null, 'x', {}], statuses: [null, {}] } }] }],
  };
  const out = W.parse(odd);
  assert.equal(out.ok, true);
  assert.equal(out.events.filter((e) => e.kind === 'message').length, 3);
  assert.equal(out.events.filter((e) => e.kind === 'status').length, 2);
  for (const e of out.events) assert.equal(e.dedupeKey, '', 'an update with no id has no key');
});

test('an object where text or a number was expected never sinks the POST', () => {
  // `String()` of such an object throws; every field Meta sends as text is covered.
  const trap = { toString: 1, valueOf: 1 };
  const good = { id: 'wamid.GOOD', timestamp: '1795942800', from: '2348000000001', from_user_id: 'NG.7Qm2x9Lk41Zt8Rb0', type: 'text', text: { body: 'hello' } };
  const body = {
    object: 'whatsapp_business_account',
    entry: [{
      id: trap,
      time: trap,
      changes: [
        { field: trap, value: { messages: [good] } },
        {
          field: 'messages',
          value: {
            metadata: { phone_number_id: trap, display_phone_number: trap },
            contacts: [{ profile: { name: trap, username: trap }, wa_id: trap, user_id: trap }, trap],
            messages: [
              good,
              { id: trap, timestamp: trap, from: trap, from_user_id: trap, type: trap },
              { id: 'm2', type: 'text', text: { body: trap } },
              { id: 'm3', type: 'interactive', interactive: { type: trap, button_reply: { id: trap, title: trap } } },
              { id: 'm4', type: 'contacts', contacts: [{ origin: trap, phones: [{ wa_id: trap, phone: trap }] }] },
              { id: 'm5', type: 'system', system: { type: trap, wa_id: trap, user_id: trap, previous_user_id: trap } },
              { id: 'm6', type: 'image', image: { id: trap, mime_type: trap, caption: trap } },
              { id: 'm7', type: 'text', text: trap, context: trap, errors: [{ code: trap, title: trap, error_data: { details: trap } }, trap] },
            ],
            statuses: [
              { id: trap, status: trap, timestamp: trap, recipient_id: trap, recipient_user_id: trap, pricing: { type: trap, category: trap, billable: trap }, errors: trap, biz_opaque_callback_data: trap },
              { id: 'wamid.S1', status: 'delivered', pricing: trap },
            ],
            errors: [{ code: trap, title: trap }],
          },
        },
        { field: 'user_preferences', value: { user_preferences: [{ wa_id: trap, user_id: trap, category: trap, value: trap, timestamp: trap }] } },
        { field: 'account_update', value: { event: trap, nested: { deep: trap } } },
      ],
    }],
  };
  let out;
  assert.doesNotThrow(() => { out = W.parse(JSON.stringify(body)); });
  assert.equal(out.ok, true);
  const texts = out.events.filter((e) => e.kind === 'message').map((e) => e.text);
  assert.equal(texts[0], 'hello', 'the good message beside the odd ones is still read');
  assert.ok(out.events.some((e) => e.kind === 'status' && e.id === 'wamid.S1' && e.status === 'delivered'));
  assert.ok(out.events.some((e) => e.kind === 'account' && e.field === 'messages.errors'));
  assert.ok(out.events.some((e) => e.kind === 'preference'));
  assert.ok(out.events.some((e) => e.kind === 'account' && e.field === 'account_update'));
  for (const e of out.events) assert.equal(typeof e.dedupeKey, 'string');
});

test('one POST is read up to a ceiling, in good time, however it is stuffed', () => {
  const n = 16000;
  const contacts = Array.from({ length: n }, (_, i) => ({ profile: { name: `P${i}` }, wa_id: String(2348000000000 + i), user_id: `NG.Bulk${i}` }));
  const messages = Array.from({ length: n }, (_, i) => ({ id: `wamid.${i}`, from: String(2348000000000 + i), from_user_id: `NG.Bulk${i}`, type: 'text', text: { body: 'x' } }));
  const body = { object: 'whatsapp_business_account', entry: [{ id: '1', changes: [{ field: 'messages', value: { contacts, messages } }] }] };
  const started = process.hrtime.bigint();
  const out = W.parse(body);
  const ms = Number(process.hrtime.bigint() - started) / 1e6;
  assert.equal(out.truncated, true);
  assert.equal(out.events.length, W.MAX_EVENTS);
  assert.equal(W.MAX_EVENTS, 2000);
  assert.equal(out.events[1999].from.name, 'P1999');
  assert.ok(ms < 3000, `read in ${Math.round(ms)} ms`);
  // Contacts that match none of the messages are looked up once, not once per message.
  const strangers = Array.from({ length: 200000 }, (_, i) => ({ profile: { name: `S${i}` }, wa_id: String(2349000000000 + i), user_id: `NG.Stranger${i}` }));
  const t0 = process.hrtime.bigint();
  const crowded = W.parse({ object: 'whatsapp_business_account', entry: [{ id: '1', changes: [{ field: 'messages', value: { contacts: strangers, messages: messages.slice(0, 2000) } }] }] });
  const crowdedMs = Number(process.hrtime.bigint() - t0) / 1e6;
  assert.equal(crowded.events.length, 2000);
  assert.equal(crowded.events[0].from.name, '', 'no stranger\'s name is lent');
  assert.ok(crowdedMs < 1500, `read in ${Math.round(crowdedMs)} ms`);
  // The contacts of one update are read up to the same ceiling as its events: the 2,001st is not looked at.
  const late = [...strangers.slice(0, W.MAX_EVENTS), { profile: { name: 'P0' }, wa_id: messages[0].from, user_id: messages[0].from_user_id }];
  const lateOut = W.parse({ object: 'whatsapp_business_account', entry: [{ id: '1', changes: [{ field: 'messages', value: { contacts: late, messages: messages.slice(0, 1) } }] }] });
  assert.equal(lateOut.events[0].from.name, '');
  assert.equal(W.parse({ object: 'whatsapp_business_account', entry: [{ id: '1', changes: [{ field: 'messages', value: { contacts: late.slice(1), messages: messages.slice(0, 1) } }] }] }).events[0].from.name, 'P0');
  // Meta's own worst case, 1,000 updates, is read whole.
  const whole = W.parse({ object: 'whatsapp_business_account', entry: [{ id: '1', changes: [{ field: 'messages', value: { contacts: contacts.slice(0, 1000), messages: messages.slice(0, 1000) } }] }] });
  assert.equal(whole.events.length, 1000);
  assert.equal('truncated' in whole, false);
});

test('lists inside one update are read up to a ceiling: twenty errors, one card', () => {
  assert.equal(W.MAX_ERRORS, 20);
  const many = Array.from({ length: 5000 }, (_, i) => ({ code: 131000 + i, title: `E${i}` }));
  const body = { object: 'whatsapp_business_account', entry: [{ id: '1', changes: [{ field: 'messages', value: {
    messages: [{ id: 'wamid.1', type: 'unsupported', errors: many }, { id: 'wamid.2', type: 'contacts', contacts: Array.from({ length: 100000 }, () => 0) }],
    statuses: [{ id: 'wamid.3', status: 'failed', errors: many }],
    errors: many,
  } }] }] };
  const events = W.parse(body).events;
  assert.deepEqual(events.map((e) => (e.errors || e.value.errors).length), [20, 0, 20, 20]);
  assert.equal(events[0].errors[19].code, 131019);
  assert.equal(events[1].sharedContacts, 100000);
  assert.equal(events[1].contactRequest, null);
});

test('one update that cannot be read is skipped alone, and counted', () => {
  const fake = createFakeMeta();
  const good = fake.inbound.text(SAMPLE, 'Hi').entry[0].changes[0].value.messages[0];
  const trap = { id: 'wamid.TRAP', get type() { throw new Error('boom'); } };
  const body = { object: 'whatsapp_business_account', entry: [{ id: '1', changes: [{ field: 'messages', value: { messages: [good, trap, { ...good, id: 'wamid.AFTER' }] } }] }] };
  const out = W.parse(body);
  assert.equal(out.ok, true);
  assert.deepEqual(out.events.map((e) => e.id), [good.id, 'wamid.AFTER']);
  assert.equal(out.skipped, 1);
  assert.equal('skipped' in W.parse(fake.inbound.text(SAMPLE, 'Hi')), false);
});

test('a number where Meta sends text is read as that text; a yes/no is never text', () => {
  const one = (message) => W.parse({ object: 'whatsapp_business_account', entry: [{ id: 1, changes: [{ field: 'messages', value: { metadata: { phone_number_id: 106540352242922 }, messages: [message] } }] }] }).events[0];
  const e = one({ id: 'wamid.N', from: 2348000000001, type: 'text', text: { body: 5 } });
  assert.equal(e.from.phone, '2348000000001');
  assert.equal(e.text, '5');
  assert.equal(e.phoneNumberId, '106540352242922');
  assert.equal(e.wabaId, '1');
  assert.equal(one({ id: 'wamid.B', type: 'text', text: { body: true } }).text, '', 'never the word "true"');
  assert.equal(one({ id: 'wamid.B', type: true }).type, 'unknown');
  assert.equal(one({ id: 'wamid.B', type: 'text', text: { body: NaN } }).text, '');
});

test('a phone number is kept as its digits, whatever is written around them', () => {
  const fake = createFakeMeta();
  const body = fake.inbound.text(SAMPLE, 'Hi');
  const value = body.entry[0].changes[0].value;
  // Meta's own page shows the sender both as 16505551234 and as +16505551234.
  value.messages[0].from = '+234 800-000 0001';
  assert.equal(W.parse(body).events[0].from.phone, '2348000000001');
  // A contact written with its plus sign is still the contact of that number.
  delete value.messages[0].from_user_id;
  value.messages[0].from = '2348000000001';
  value.contacts = [{ profile: { name: 'Sample Textiles Ltd' }, wa_id: '+234 800 000 0001' }];
  assert.deepEqual(W.parse(body).events[0].from, { phone: '2348000000001', userId: '', name: 'Sample Textiles Ltd', username: '' });
  const report = fake.status('wamid.X1', 'delivered');
  report.entry[0].changes[0].value.statuses[0].recipient_id = '+234 800 000 0001';
  assert.equal(W.parse(report).events[0].to.phone, '2348000000001');
});

test('digits are taken only from what is written as a number', () => {
  const fake = createFakeMeta();
  const from = (value) => {
    const body = fake.inbound.text({ name: 'X', userId: 'NG.Xx00000000000009' }, 'Hi');
    body.entry[0].changes[0].value.messages[0].from = value;
    return W.parse(body).events[0].from.phone;
  };
  assert.equal(from('2348000000001'), '2348000000001');
  assert.equal(from('+2348000000001'), '2348000000001');
  assert.equal(from(' +234 (800) 000-0001 '), '2348000000001');
  // One of Meta's ids, a group's id or any other text has no number in it, whatever digits it holds.
  for (const odd of ['NG.13491208655302741918', 'US.ENT.506847293015824', 'Y2FwaV9ncm91cDoxNzA1NTU1MDEzOQ', 'call 2348000000001', '2348000000001x', '23480.00000001', '-2348000000001', '+', '()', '']) {
    assert.equal(from(odd), '', JSON.stringify(odd));
  }
});

test('the handshake says "not configured" before anything else, and hands the challenge back as it came', () => {
  assert.deepEqual(W.verifyHandshake({ 'hub.mode': 'unsubscribe', 'hub.verify_token': 'x', 'hub.challenge': '1' }, ''), { ok: false, reason: 'not_configured' });
  assert.deepEqual(W.verifyHandshake({}, ''), { ok: false, reason: 'not_configured' });
  assert.deepEqual(W.verifyHandshake({ 'hub.mode': 'unsubscribe', 'hub.verify_token': 'x', 'hub.challenge': '1' }, 'x'), { ok: false, reason: 'wrong_mode' });
  assert.deepEqual(W.verifyHandshake({ 'hub.mode': 'subscribe', 'hub.verify_token': 'x', 'hub.challenge': '' }, 'x'), { ok: false, reason: 'no_challenge' });
  for (const challenge of ['0012abc', ' 7 ', '1e3', '<b>']) {
    assert.deepEqual(W.verifyHandshake({ 'hub.mode': 'subscribe', 'hub.verify_token': 'x', 'hub.challenge': challenge }, 'x'), { ok: true, challenge });
  }
  // The nested form some servers make of the same query.
  assert.deepEqual(W.verifyHandshake({ hub: { mode: 'subscribe', verify_token: 'x', challenge: '9' } }, 'x'), { ok: true, challenge: '9' });
});

test('an error from Meta: its code a number or nothing, its title Meta\'s title or else its message', () => {
  const fake = createFakeMeta();
  const body = fake.inbound.unsupported(SAMPLE);
  body.entry[0].changes[0].value.messages[0].errors = [
    { code: 'abc', title: 'T', message: 'M', error_data: { details: 'D' } },
    { code: ' ', message: 'M only' },
    { code: '131051' },
    { code: 131047, title: '', message: '' },
    { code: null, title: 7 },
    'not an object',
  ];
  assert.deepEqual(W.parse(body).events[0].errors, [
    { code: null, title: 'T', details: 'D' },
    { code: null, title: 'M only', details: '' },
    { code: 131051, title: '', details: '' },
    { code: 131047, title: '', details: '' },
    { code: null, title: '7', details: '' },
    { code: null, title: '', details: '' },
  ]);
});

test('billable reads the price type whatever its letter case', () => {
  assert.equal(W.billableOf({ type: 'REGULAR' }), true);
  assert.equal(W.billableOf({ type: 'Regular', billable: false }), true);
  assert.equal(W.billableOf({ type: 'Free_Entry_Point', billable: true }), false);
  assert.equal(W.billableOf({ type: 'free_customer_service' }), false);
  assert.equal(W.billableOf({ type: 'something_new', billable: true }), true);
  assert.equal(W.billableOf({ type: 'something_new', billable: 'yes' }), null);
  assert.equal(W.billableOf({ type: 'something_new' }), null);
  assert.equal(W.billableOf(null), null);
  assert.equal(W.billableOf('regular'), null);
});

test('a sticker, a file and a video are named with what Meta says of them', () => {
  const fake = createFakeMeta();
  const of = (type, part) => {
    const body = fake.inbound.text(SAMPLE, 'x');
    body.entry[0].changes[0].value.messages[0] = { ...body.entry[0].changes[0].value.messages[0], type, text: undefined, [type]: part };
    return W.parse(body).events[0];
  };
  assert.deepEqual(of('sticker', { id: '70001', mime_type: 'image/webp' }).media, { kind: 'sticker', id: '70001', mime: 'image/webp', caption: '', filename: '' });
  assert.deepEqual(of('document', { id: '70002', mime_type: 'application/pdf', filename: 'order.pdf', caption: 'see this' }).media,
    { kind: 'document', id: '70002', mime: 'application/pdf', caption: 'see this', filename: 'order.pdf' });
  assert.deepEqual(of('video', { id: '70003', mime_type: 'video/mp4' }).media, { kind: 'video', id: '70003', mime: 'video/mp4', caption: '', filename: '' });
  // An audio message is a voice note only when Meta says so.
  assert.equal(of('audio', { id: '70004', mime_type: 'audio/mpeg' }).media.kind, 'audio');
  assert.equal(of('audio', { id: '70004', mime_type: 'audio/ogg', voice: false }).media.kind, 'audio');
  assert.equal(of('audio', { id: '70004', mime_type: 'audio/ogg', voice: 'true' }).media.kind, 'audio');
  assert.equal(of('audio', { id: '70004', mime_type: 'audio/ogg', voice: true }).media.kind, 'voice');
  // None of them is ever the person's typed words; a media id that is not text is no id.
  assert.equal(of('document', { id: 70002, caption: 'STOP' }).text, '');
  assert.equal(of('document', { id: 70002 }).media.id, '');
  assert.equal(of('location', { latitude: 1 }).media, null);
});

test('a message with no type, or an answer of a kind the bot does not know, is named and carries no text', () => {
  const fake = createFakeMeta();
  const body = fake.inbound.text(SAMPLE, 'typed words');
  const m = body.entry[0].changes[0].value.messages[0];
  delete m.type;
  const untyped = W.parse(body).events[0];
  assert.equal(untyped.type, 'unknown');
  assert.equal(untyped.text, '');
  m.type = 'interactive';
  m.interactive = { type: 'nfm_reply', nfm_reply: { name: 'flow', response_json: '{}' } };
  const flow = W.parse(body).events[0];
  assert.equal(flow.type, 'interactive:nfm_reply');
  assert.equal(flow.reply, null);
  m.interactive = {};
  assert.equal(W.parse(body).events[0].type, 'interactive:unknown');
  m.type = 'unsupported';
  delete m.unsupported;
  assert.equal(W.parse(body).events[0].type, 'unsupported:unknown');
});

test('the first of two contacts with one id is the one used, and a contact with the message\'s number and no id is the same person', () => {
  const fake = createFakeMeta();
  const body = fake.inbound.text(SAMPLE, 'Hi');
  const value = body.entry[0].changes[0].value;
  value.contacts = [
    { profile: { name: 'First' }, wa_id: '2348000000001', user_id: SAMPLE.userId },
    { profile: { name: 'Second' }, wa_id: '2348000000001', user_id: SAMPLE.userId },
  ];
  assert.equal(W.parse(body).events[0].from.name, 'First');
  // Matched on the number alone: the first one listed.
  delete value.messages[0].from_user_id;
  value.contacts = [{ profile: { name: 'First' }, wa_id: '2348000000001' }, { profile: { name: 'Second' }, wa_id: '2348000000001' }];
  assert.equal(W.parse(body).events[0].from.name, 'First');
  // The message carries an id, the contact with its number carries none: nothing stands against it.
  value.messages[0].from_user_id = SAMPLE.userId;
  value.contacts = [{ profile: { name: 'Sample Textiles Ltd', username: 'sample' }, wa_id: '2348000000001' }];
  assert.deepEqual(W.parse(body).events[0].from, { phone: '2348000000001', userId: SAMPLE.userId, name: 'Sample Textiles Ltd', username: 'sample' });
});

test('the share-contact answer reads the first number of its card', () => {
  const fake = createFakeMeta();
  const body = fake.inbound.contactShared(NO_PHONE, '2348000000001');
  body.entry[0].changes[0].value.messages[0].contacts[0].phones.push({ phone: '+234 800 000 0002', wa_id: '2348000000002', type: 'WORK' });
  assert.deepEqual(W.parse(body).events[0].contactRequest, { phone: '2348000000001', written: '+2348000000001' });
});

test('a report says whether it is about a group, and its price block is read field by field', () => {
  const fake = createFakeMeta();
  const report = fake.status('wamid.X1', 'delivered', { pricing: { billable: true, pricing_model: 'PMP', type: 'regular', category: 'utility', subtype: 'x' } });
  const s = report.entry[0].changes[0].value.statuses[0];
  let e = W.parse(report).events[0];
  assert.equal(e.group, false);
  assert.deepEqual(e.pricing, { type: 'regular', category: 'utility', subtype: 'x', model: 'PMP' });
  s.recipient_type = 'individual';
  assert.equal(W.parse(report).events[0].group, false);
  s.recipient_type = 'group';
  assert.equal(W.parse(report).events[0].group, true);
  // For a group Meta puts the group's id where a person's number stands: it is never read as a number.
  s.recipient_id = 'Y2FwaV9ncm91cDoxNzA1NTU1MDEzOToxMjAzNjM0MDQ2OTQyMzM4MjAZD';
  assert.deepEqual(W.parse(report).events[0].to, { phone: '', userId: s.recipient_user_id });
  assert.match(s.recipient_user_id, /^NG\./);
  s.recipient_id = '2348000000001';
  assert.equal(W.parse(report).events[0].to.phone, '', 'a group report names no person\'s number, whatever stands there');
  delete s.recipient_type;
  assert.equal(W.parse(report).events[0].to.phone, '2348000000001');
  s.pricing = ['regular'];
  e = W.parse(report).events[0];
  assert.equal(e.pricing, null);
  assert.equal(e.billable, null);
  s.timestamp = '1795942800';
  assert.equal(W.parse(report).events[0].at, 1795942800000);
});

test('the plain facts of an account event keep text, numbers and yes/no, and nothing else', () => {
  assert.deepEqual(W.scalarsOf({ event: 'APPROVED', id: 12, banned: false, flagged: true, nested: { a: 1 }, list: [1], none: null }),
    { event: 'APPROVED', id: 12, banned: false, flagged: true });
  assert.deepEqual(W.scalarsOf(null), {});
  assert.deepEqual(W.scalarsOf(['x']), {});
});

test('a list where Meta sends a list, or anything else: read or passed over, never thrown on', () => {
  const wrap = (value) => ({ object: 'whatsapp_business_account', entry: [{ id: '1', changes: [{ field: 'messages', value }] }] });
  for (const odd of [{ a: 1 }, 'text', 5, true, { length: 3 }, { 0: { id: 'wamid.X' }, length: 1 }]) {
    for (const key of ['messages', 'statuses', 'contacts', 'errors']) {
      assert.deepEqual(W.parse(wrap({ [key]: odd })), { ok: true, events: [] }, `${key} = ${JSON.stringify(odd)}`);
    }
    assert.deepEqual(W.parse({ object: 'whatsapp_business_account', entry: odd }), { ok: true, events: [] });
    assert.deepEqual(W.parse({ object: 'whatsapp_business_account', entry: [{ id: '1', changes: odd }] }), { ok: true, events: [] });
    assert.deepEqual(W.parse({ object: 'whatsapp_business_account', entry: [{ id: '1', changes: [{ field: 'user_preferences', value: { user_preferences: odd } }] }] }), { ok: true, events: [] });
    const card = W.parse(wrap({ messages: [{ id: 'wamid.C', type: 'contacts', contacts: odd, errors: odd }] })).events[0];
    assert.equal(card.sharedContacts, 0);
    assert.deepEqual(card.errors, []);
  }
});

test('nothing in this file reached for the real network', () => {
  assert.equal(noNetwork.uses(), 0);
});
