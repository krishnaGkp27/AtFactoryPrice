'use strict';

/**
 * WA-1 — the stand-in for Meta is itself under test: every later WhatsApp
 * test trusts it to behave as the live platform does.
 */

const test = require('node:test');
const assert = require('node:assert/strict');

const { createFakeMeta, META_LIMITS } = require('../../../helpers/fakeMeta');
const { LIMITS } = require('../../../../src/services/whatsapp/limits');
const { createClient } = require('../../../../src/services/whatsapp/graphClient');
const P = require('../../../../src/services/whatsapp/payloads');
const W = require('../../../../src/services/whatsapp/webhook');

const TO = '+2348062562752';
const AMIB = { phone: '2348062562752', name: 'Amib International' };

function setup(opts) {
  const fake = createFakeMeta(opts);
  const client = createClient({ accessToken: fake.accessToken, phoneNumberId: fake.phoneNumberId, fetchImpl: fake.fetch });
  return { fake, client };
}

test('the stand-in\'s limits and the bot\'s limits are two lists that agree', () => {
  // Kept as two lists on purpose; this is the one place they are compared.
  const pairs = [
    ['TEXT', 'TEXT_BODY'], ['BTN_BODY', 'BUTTONS_BODY'], ['BTN_TITLE', 'BUTTON_TITLE'], ['BTN_ID', 'BUTTON_ID'],
    ['BTN_MAX', 'BUTTONS_MAX'], ['LIST_BODY', 'LIST_BODY'], ['LIST_BUTTON', 'LIST_BUTTON'], ['ROWS_MAX', 'LIST_ROWS_MAX'],
    ['SECTIONS_MAX', 'LIST_SECTIONS_MAX'], ['ROW_TITLE', 'ROW_TITLE'], ['ROW_DESC', 'ROW_DESCRIPTION'], ['ROW_ID', 'ROW_ID'],
    ['SECTION_TITLE', 'SECTION_TITLE'], ['CTA_BODY', 'CTA_BODY'], ['CTA_LABEL', 'CTA_LABEL'], ['HEADER', 'HEADER_TEXT'],
    ['FOOTER', 'FOOTER'], ['CAPTION', 'CAPTION'], ['IMAGE_BYTES', 'IMAGE_BYTES'], ['DOC_BYTES', 'DOCUMENT_BYTES'],
  ];
  for (const [theirs, ours] of pairs) {
    assert.equal(typeof META_LIMITS[theirs], 'number', theirs);
    assert.equal(META_LIMITS[theirs], LIMITS[ours], `${theirs} / ${ours}`);
  }
});

test('a message is accepted first and reported afterwards', async () => {
  const { fake, client } = setup();
  fake.openWindow(TO);
  const { id } = await client.send(P.text(TO, 'Hello'));
  const reports = fake.deliveryReports().flatMap((b) => W.parse(b).events);
  assert.deepEqual(reports.map((e) => [e.id, e.status, e.charged]), [[id, 'sent', false], [id, 'delivered', false]]);
  assert.deepEqual(fake.deliveryReports(), [], 'each message is reported once');
});

test('a person who writes opens their 24-hour window; it closes by itself', async () => {
  const { fake } = setup();
  assert.equal(fake.windowOpen(TO), false);
  fake.inbound.text(AMIB, 'Hi');
  assert.equal(fake.windowOpen(TO), true);
  fake.now += 23 * 3600 * 1000;
  assert.equal(fake.windowOpen(TO), true);
  fake.now += 2 * 3600 * 1000;
  assert.equal(fake.windowOpen(TO), false);
});

test('outside the window a free-form message fails after acceptance and a template goes through', async () => {
  const { fake, client } = setup({ enforceWindow: true });
  fake.addTemplate('supply_request_confirmed', { values: 2 });
  const free = await client.send(P.text(TO, 'Your request is confirmed.'));
  const tpl = await client.send(P.template(TO, { name: 'supply_request_confirmed', values: ['Amib', '202/201'] }));
  const events = fake.deliveryReports().flatMap((b) => W.parse(b).events);
  const byId = (id) => events.filter((e) => e.id === id);
  assert.deepEqual(byId(free.id).map((e) => e.status), ['failed']);
  assert.equal(byId(free.id)[0].errors[0].code, 131047);
  assert.deepEqual(byId(tpl.id).map((e) => e.status), ['sent', 'delivered']);
  assert.equal(byId(tpl.id)[1].charged, true, 'a utility template is charged inside or outside the window');
  assert.equal(byId(tpl.id)[1].pricing.category, 'utility');
});

test('with the window rule off, the stand-in reports every message delivered', async () => {
  const { fake, client } = setup();
  const { id } = await client.send(P.text(TO, 'Hello'));
  const events = fake.deliveryReports().flatMap((b) => W.parse(b).events);
  assert.deepEqual(events.map((e) => [e.id, e.status]), [[id, 'sent'], [id, 'delivered']]);
});

test('an injected failure is used once', async () => {
  const { fake, client } = setup();
  fake.failNext({ code: 131056, times: 2 });
  await assert.rejects(client.send(P.text(TO, '1')), { kind: 'pair_rate' });
  await assert.rejects(client.send(P.text(TO, '2')), { kind: 'pair_rate' });
  assert.match((await client.send(P.text(TO, '3'))).id, /^wamid\./);
  assert.equal(fake.sent.length, 1);
});

test('what the stand-in signs, the bot verifies; another secret does not pass', () => {
  const { fake } = setup();
  const good = fake.signed(fake.inbound.text(AMIB, 'Hi'));
  assert.equal(W.verifySignature(good.raw, good.headers['x-hub-signature-256'], fake.appSecret), true);
  const forged = fake.signed(fake.inbound.text(AMIB, 'Hi'), 'a-stranger-secret');
  assert.equal(W.verifySignature(forged.raw, forged.signature, fake.appSecret), false);
});

test('a call to another number id or without the token is refused', async () => {
  const { fake } = setup();
  const other = createClient({ accessToken: fake.accessToken, phoneNumberId: '999999999999999', fetchImpl: fake.fetch });
  await assert.rejects(other.send(P.text(TO, 'Hi')), { kind: 'bad_request', code: 100 });
  const noToken = createClient({ accessToken: 'x', phoneNumberId: fake.phoneNumberId, fetchImpl: fake.fetch });
  await assert.rejects(noToken.send(P.text(TO, 'Hi')), { kind: 'auth', code: 190 });
  assert.deepEqual(fake.calls.map((c) => c.authorized), [true, false]);
  assert.equal(fake.sent.length, 0);
});
