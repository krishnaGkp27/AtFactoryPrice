'use strict';

/**
 * WA-1 — reading what Meta sends: the address check, the proof that a POST
 * is Meta's, and one POST turned into a flat list of events.
 *
 * The bodies come from `test/helpers/fakeMeta.js`, which builds them in the
 * shapes on Meta's own pages.
 */

const test = require('node:test');
const assert = require('node:assert/strict');

const W = require('../../../../src/services/whatsapp/webhook');
const { createFakeMeta } = require('../../../helpers/fakeMeta');

const AMIB = { phone: '2348062562752', name: 'Amib International', userId: 'NG.13491208655302741918' };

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

test('a query key sent twice, or as an object, is never accepted', () => {
  // Express hands a repeated key over as a list. A list must not pass as the token.
  assert.equal(W.verifyHandshake({ 'hub.mode': 'subscribe', 'hub.verify_token': ['vibecoding'], 'hub.challenge': '1' }, 'vibecoding').ok, false);
  assert.equal(W.verifyHandshake({ 'hub.mode': ['subscribe'], 'hub.verify_token': 'vibecoding', 'hub.challenge': '1' }, 'vibecoding').ok, false);
  assert.equal(W.verifyHandshake({ 'hub.mode': 'subscribe', 'hub.verify_token': 'vibecoding', 'hub.challenge': ['1', '2'] }, 'vibecoding').ok, false);
  assert.equal(W.verifyHandshake({ 'hub.mode': 'subscribe', 'hub.verify_token': { toString: () => 'vibecoding' }, 'hub.challenge': '1' }, 'vibecoding').ok, false);
  assert.equal(W.verifyHandshake({ 'hub.mode': 'subscribe', 'hub.verify_token': 'vibecoding', 'hub.challenge': '1' }, ['vibecoding']).ok, false);
});

test('with no verify token configured the handshake accepts nothing', () => {
  const q = { 'hub.mode': 'subscribe', 'hub.verify_token': '', 'hub.challenge': '1' };
  assert.deepEqual(W.verifyHandshake(q, ''), { ok: false, reason: 'not_configured' });
  assert.deepEqual(W.verifyHandshake(q, undefined), { ok: false, reason: 'not_configured' });
});

// ─── the signature ──────────────────────────────────────────────────────────

test('a body signed with the app secret is accepted', () => {
  const fake = createFakeMeta();
  const { raw, signature } = fake.signed(fake.inbound.text(AMIB, 'Hi'));
  assert.equal(W.verifySignature(raw, signature, fake.appSecret), true);
  assert.equal(W.verifySignature(raw.toString('utf8'), signature, fake.appSecret), true);
  assert.equal(W.verifySignature(raw, signature.toUpperCase().replace('SHA256=', 'sha256='), fake.appSecret), true);
});

test('one changed byte, another secret or a missing header is refused', () => {
  const fake = createFakeMeta();
  const { raw, signature } = fake.signed(fake.inbound.text(AMIB, 'Hi'));
  const tampered = Buffer.from(raw.toString('utf8').replace('"Hi"', '"Ho"'), 'utf8');
  assert.equal(W.verifySignature(tampered, signature, fake.appSecret), false);
  assert.equal(W.verifySignature(raw, signature, 'another-secret'), false);
  assert.equal(W.verifySignature(raw, '', fake.appSecret), false);
  assert.equal(W.verifySignature(raw, undefined, fake.appSecret), false);
  assert.equal(W.verifySignature(raw, 'sha1=abcdef', fake.appSecret), false);
  assert.equal(W.verifySignature(raw, `${signature}00`, fake.appSecret), false);
  assert.equal(W.verifySignature(null, signature, fake.appSecret), false);
});

test('a body or a header that is not what a server hands over is refused, never thrown on', () => {
  const fake = createFakeMeta();
  const body = fake.inbound.text(AMIB, 'Hi');
  const { raw, signature } = fake.signed(body);
  // The body already parsed (a JSON reader ran first): not the raw bytes.
  assert.equal(W.verifySignature(body, signature, fake.appSecret), false);
  assert.equal(W.verifySignature(12345, signature, fake.appSecret), false);
  assert.equal(W.verifySignature(raw, [signature], fake.appSecret), false);
  assert.equal(W.verifySignature(raw, { toString: () => signature }, fake.appSecret), false);
  assert.equal(W.verifySignature(raw, signature, [fake.appSecret]), false);
  assert.equal(W.verifySignature(raw, ` ${signature} `, fake.appSecret), true, 'spaces around the header value are harmless');
});

test('with no app secret configured nothing is accepted', () => {
  const fake = createFakeMeta();
  const { raw } = fake.signed(fake.inbound.text(AMIB, 'Hi'));
  // Even a signature that IS the HMAC with an empty key.
  assert.equal(W.verifySignature(raw, W.sign(raw, ''), ''), false);
  assert.equal(W.verifySignature(raw, W.sign(raw, ''), undefined), false);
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
  const { ok, events } = W.parse(fake.inbound.text(AMIB, 'Hi AtFactoryPrice, please send my order updates here'));
  assert.equal(ok, true);
  assert.equal(events.length, 1);
  const e = events[0];
  assert.equal(e.kind, 'message');
  assert.equal(e.type, 'text');
  assert.equal(e.text, 'Hi AtFactoryPrice, please send my order updates here');
  assert.deepEqual(e.from, { phone: '2348062562752', userId: 'NG.13491208655302741918', name: 'Amib International', username: '' });
  assert.equal(e.phoneNumberId, fake.phoneNumberId);
  assert.equal(e.wabaId, fake.wabaId);
  assert.equal(e.at, fake.now);
  assert.equal(e.dedupeKey, `m:${e.id}`);
  assert.equal(e.reply, null);
});

test('parse reads the raw bytes as well as the parsed body', () => {
  const fake = createFakeMeta();
  const { raw } = fake.signed(fake.inbound.text(AMIB, 'Hi'));
  assert.equal(W.parse(raw).events[0].text, 'Hi');
  assert.equal(W.parse(raw.toString('utf8')).events[0].text, 'Hi');
});

test('a tapped reply button carries its id and the message it answered', () => {
  const fake = createFakeMeta();
  const e = W.parse(fake.inbound.button(AMIB, 'optin:yes', 'Agree', 'wamid.FAKE0007')).events[0];
  assert.equal(e.type, 'interactive');
  assert.deepEqual(e.reply, { via: 'button', id: 'optin:yes', title: 'Agree' });
  assert.equal(e.contextId, 'wamid.FAKE0007');
  assert.equal(e.text, '');
});

test('a chosen list row carries its id', () => {
  const fake = createFakeMeta();
  const e = W.parse(fake.inbound.list(AMIB, 'd|202/201', '202/201', '28B supplied of 48B allocated')).events[0];
  assert.deepEqual(e.reply, { via: 'list', id: 'd|202/201', title: '202/201' });
});

test('a button on a template answers in its own shape and is read the same way', () => {
  const fake = createFakeMeta();
  const e = W.parse(fake.inbound.templateButton(AMIB, 'open_collection', 'My Collection')).events[0];
  assert.equal(e.type, 'button');
  assert.deepEqual(e.reply, { via: 'template_button', id: 'open_collection', title: 'My Collection' });
});

test('a picture and a voice note are named, never read', () => {
  const fake = createFakeMeta();
  const pic = W.parse(fake.inbound.image(AMIB, 'see this')).events[0];
  assert.equal(pic.type, 'image');
  assert.equal(pic.media.kind, 'image');
  assert.equal(pic.media.mime, 'image/jpeg');
  assert.equal(pic.media.caption, 'see this');
  const voice = W.parse(fake.inbound.voice(AMIB)).events[0];
  assert.equal(voice.media.kind, 'voice');
});

test('a number is taken only from Meta\'s share-contact button', () => {
  const fake = createFakeMeta();
  const noPhone = { name: 'Sheena', userId: 'NG.555', username: 'sheena' };
  const asked = W.parse(fake.inbound.contactShared(noPhone, '2348062562752')).events[0];
  assert.equal(asked.type, 'contacts');
  assert.deepEqual(asked.contactRequest, { phone: '2348062562752' });
  assert.equal(asked.from.phone, '');
  assert.equal(asked.from.userId, 'NG.555');
  assert.equal(asked.from.username, 'sheena');
  // A card picked by hand from the phone book can be anybody's number.
  const byHand = W.parse(fake.inbound.contactCard(noPhone, '2348062562752')).events[0];
  assert.equal(byHand.contactRequest, null);
  assert.equal(byHand.sharedContacts, 1);
});

test('a person with a username arrives with Meta\'s id and no phone number', () => {
  const fake = createFakeMeta();
  const e = W.parse(fake.inbound.text({ name: 'Sheena', userId: 'NG.555', username: 'sheena' }, 'Hello')).events[0];
  assert.deepEqual(e.from, { phone: '', userId: 'NG.555', name: 'Sheena', username: 'sheena' });
});

test('a changed number is reported with the old id beside the new', () => {
  const fake = createFakeMeta();
  const e = W.parse(fake.inbound.changedNumber(AMIB, '2348011112222', 'NG.999')).events[0];
  assert.equal(e.type, 'system');
  assert.deepEqual(e.system, {
    type: 'user_changed_number',
    phone: '2348011112222',
    userId: 'NG.999',
    previousUserId: 'NG.13491208655302741918',
  });
});

test('a message type Meta cannot pass on is named with its error', () => {
  const fake = createFakeMeta();
  const e = W.parse(fake.inbound.unsupported(AMIB)).events[0];
  assert.equal(e.type, 'unsupported:poll');
  assert.equal(e.errors[0].code, 131051);
  assert.equal(e.errors[0].details, 'Message type is currently not supported.');
});

// ─── parse: delivery reports ────────────────────────────────────────────────

test('a delivery report says whether Meta charged the message', () => {
  const fake = createFakeMeta();
  const free = W.parse(fake.status('wamid.X1', 'delivered', { pricing: fake.pricing.freeTier })).events[0];
  assert.equal(free.kind, 'status');
  assert.equal(free.status, 'delivered');
  assert.equal(free.charged, false);
  assert.equal(free.pricing.subtype, 'free_tier');
  assert.equal(free.dedupeKey, 's:wamid.X1:delivered');

  const paid = W.parse(fake.status('wamid.X2', 'delivered', { pricing: fake.pricing.paidService })).events[0];
  assert.equal(paid.charged, true);
  assert.equal(paid.pricing.category, 'service');

  const marketing = W.parse(fake.status('wamid.X3', 'sent', { pricing: fake.pricing.marketing })).events[0];
  assert.equal(marketing.charged, true);
  assert.equal(marketing.pricing.category, 'marketing');

  const read = W.parse(fake.status('wamid.X4', 'read')).events[0];
  assert.equal(read.charged, null, 'Meta sends no price on a read report');
  assert.equal(read.pricing, null);
});

test('charged follows pricing.type, with billable only as the fallback', () => {
  assert.equal(W.chargedOf({ type: 'regular', billable: false }), true);
  assert.equal(W.chargedOf({ type: 'free_customer_service', billable: true }), false);
  assert.equal(W.chargedOf({ type: 'free_entry_point' }), false);
  assert.equal(W.chargedOf({ billable: true }), true);
  assert.equal(W.chargedOf({ billable: false }), false);
  assert.equal(W.chargedOf({}), null);
  assert.equal(W.chargedOf(null), null);
});

test('a failed report carries Meta\'s code and the bot\'s own callback data', async () => {
  const fake = createFakeMeta({ enforceWindow: true });
  const { createClient } = require('../../../../src/services/whatsapp/graphClient');
  const P = require('../../../../src/services/whatsapp/payloads');
  const client = createClient({ accessToken: fake.accessToken, phoneNumberId: fake.phoneNumberId, fetchImpl: fake.fetch });
  // Nobody wrote, so the window is closed; Meta accepts and then reports failure.
  const sent = await client.send(P.text('+2348062562752', 'Your request is confirmed.', { opaque: 'out-41' }));
  const [body] = fake.deliveryReports();
  const e = W.parse(body).events[0];
  assert.equal(e.id, sent.id);
  assert.equal(e.status, 'failed');
  assert.equal(e.errors[0].code, 131047);
  assert.equal(e.opaque, 'out-41');
  assert.equal(e.to.phone, '2348062562752');
});

// ─── parse: the rest ────────────────────────────────────────────────────────

test('one POST with many updates gives every event, in order', () => {
  const fake = createFakeMeta();
  const body = fake.batch(
    fake.inbound.text(AMIB, 'Hi'),
    fake.status('wamid.X1', 'sent', { pricing: fake.pricing.freeTier }),
    fake.status('wamid.X1', 'delivered', { pricing: fake.pricing.freeTier }),
    fake.inbound.button(AMIB, 'optin:yes', 'Agree'),
  );
  const { events } = W.parse(body);
  assert.deepEqual(events.map((e) => e.kind), ['message', 'status', 'status', 'message']);
  assert.equal(new Set(events.map((e) => e.dedupeKey)).size, 4);
});

test('the same update delivered twice has the same key', () => {
  const fake = createFakeMeta();
  const body = fake.inbound.text(AMIB, 'Hi');
  assert.equal(W.parse(body).events[0].dedupeKey, W.parse(JSON.parse(JSON.stringify(body))).events[0].dedupeKey);
  const st = fake.status('wamid.X1', 'delivered');
  assert.equal(W.parse(st).events[0].dedupeKey, W.parse(st).events[0].dedupeKey);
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
  assert.ok(e.dedupeKey.startsWith('a:message_template_status_update:'));
  assert.equal(e.wabaId, fake.wabaId);
});

test('an odd key in an account event cannot disturb the facts', () => {
  const fake = createFakeMeta();
  const raw = `{"object":"whatsapp_business_account","entry":[{"id":"${fake.wabaId}","time":1,"changes":[{"field":"account_update","value":{"event":"VERIFIED_ACCOUNT","__proto__":{"polluted":true},"constructor":"x"}}]}]}`;
  const e = W.parse(raw).events[0];
  assert.equal(e.facts.event, 'VERIFIED_ACCOUNT');
  assert.equal(e.facts.constructor, 'x');
  assert.equal(Object.prototype.hasOwnProperty.call(e.facts, '__proto__'), false);
  assert.equal({}.polluted, undefined);
});

test('a marketing stop set in WhatsApp is a preference event', () => {
  const fake = createFakeMeta();
  const body = fake.accountEvent('user_preferences', {
    messaging_product: 'whatsapp',
    metadata: { display_phone_number: fake.displayNumber, phone_number_id: fake.phoneNumberId },
    user_preferences: [{ wa_id: '2348062562752', user_id: 'NG.1', detail: 'User requested to stop marketing messages', category: 'marketing_messages', value: 'STOP', timestamp: 1795942800 }],
  });
  const e = W.parse(body).events[0];
  assert.equal(e.kind, 'preference');
  assert.deepEqual(e.who, { phone: '2348062562752', userId: 'NG.1' });
  assert.equal(e.category, 'marketing_messages');
  assert.equal(e.value, 'stop');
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
