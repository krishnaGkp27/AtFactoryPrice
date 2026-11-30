'use strict';

/**
 * WA-1 — the stand-in for Meta is itself under test: every later WhatsApp
 * test trusts it to behave as the live platform does.
 *
 * Every name and number here is made up.
 */

const noNetwork = require('../../../helpers/noNetwork');
const test = require('node:test');
const assert = require('node:assert/strict');

const { createFakeMeta, META_LIMITS } = require('../../../helpers/fakeMeta');
const { LIMITS } = require('../../../../src/services/whatsapp/limits');
const { createClient } = require('../../../../src/services/whatsapp/graphClient');
const P = require('../../../../src/services/whatsapp/payloads');
const W = require('../../../../src/services/whatsapp/webhook');

const TO = '+2348000000001';
const USER = 'NG.7Qm2x9Lk41Zt8Rb0';
const SAMPLE = { phone: '2348000000001', name: 'Sample Textiles Ltd', userId: USER };

function setup(opts) {
  const fake = createFakeMeta(opts);
  const client = createClient({ accessToken: fake.accessToken, phoneNumberId: fake.phoneNumberId, fetchImpl: fake.fetch });
  return { fake, client };
}
const eventsOf = (bodies) => bodies.flatMap((b) => W.parse(b).events);

test('the stand-in\'s limits and the bot\'s limits are two lists that agree', () => {
  // Kept as two lists on purpose; this is the one place they are compared.
  const pairs = [
    ['TEXT', 'TEXT_BODY'], ['BTN_BODY', 'BUTTONS_BODY'], ['BTN_TITLE', 'BUTTON_TITLE'], ['BTN_ID', 'BUTTON_ID'],
    ['BTN_MAX', 'BUTTONS_MAX'], ['LIST_BODY', 'LIST_BODY'], ['LIST_BUTTON', 'LIST_BUTTON'], ['ROWS_MAX', 'LIST_ROWS_MAX'],
    ['SECTIONS_MAX', 'LIST_SECTIONS_MAX'], ['ROW_TITLE', 'ROW_TITLE'], ['ROW_DESC', 'ROW_DESCRIPTION'], ['ROW_ID', 'ROW_ID'],
    ['SECTION_TITLE', 'SECTION_TITLE'], ['CTA_BODY', 'CTA_BODY'], ['CTA_LABEL', 'CTA_LABEL'], ['HEADER', 'HEADER_TEXT'],
    ['FOOTER', 'FOOTER'], ['CAPTION', 'CAPTION'], ['IMAGE_BYTES', 'IMAGE_BYTES'], ['DOC_BYTES', 'DOCUMENT_BYTES'],
    ['OPAQUE', 'OPAQUE_DATA'],
  ];
  for (const [theirs, ours] of pairs) {
    assert.equal(typeof META_LIMITS[theirs], 'number', theirs);
    assert.equal(META_LIMITS[theirs], LIMITS[ours], `${theirs} / ${ours}`);
  }
});

// ─── one person, one record ─────────────────────────────────────────────────

test('one person carries one id: on their message, on the report, on the window', async () => {
  const { fake, client } = setup();
  const inbound = W.parse(fake.inbound.text(SAMPLE, 'Hi')).events[0];
  assert.equal(inbound.from.userId, USER);
  const { id } = await client.send(P.text(TO, 'Hello'));
  const [sent, delivered] = eventsOf(fake.deliveryReports());
  assert.deepEqual(sent.to, { phone: '2348000000001', userId: USER });
  assert.deepEqual(delivered.to, { phone: '2348000000001', userId: USER });
  assert.equal(delivered.id, id);
  // The window is the person's, whichever address is asked about.
  assert.equal(fake.windowOpen(TO), true);
  assert.equal(fake.windowOpen('2348000000001'), true);
  assert.equal(fake.windowOpen(USER), true);
  assert.equal(fake.windowOpen({ userId: USER }), true);
  // Closing one person's window closes nobody else's.
  fake.openWindow('+2348000000002');
  fake.closeWindow(USER);
  assert.equal(fake.windowOpen(TO), false);
  assert.equal(fake.windowOpen('+2348000000002'), true);
});

test('a template registered with no values takes none', async () => {
  const { fake, client } = setup();
  fake.addTemplate('hello_world');
  assert.match((await client.send(P.template(TO, { name: 'hello_world' }))).id, /^wamid\./);
  await assert.rejects(client.send(P.template(TO, { name: 'hello_world', values: ['one too many'] })), { kind: 'template' });
});

test('a person given without an id is minted one that is not their phone number', () => {
  const { fake } = setup();
  const e = W.parse(fake.inbound.text({ phone: '2348000000005', name: 'No Id Given' }, 'Hi')).events[0];
  assert.match(e.from.userId, /^NG\.[A-Za-z0-9]+$/);
  assert.notEqual(e.from.userId.replace(/\D/g, ''), '2348000000005');
  // And the same id the next time they write.
  assert.equal(W.parse(fake.inbound.text({ phone: '2348000000005' }, 'Again')).events[0].from.userId, e.from.userId);
});

test('a reply to the id on a person\'s own message reaches their open window', async () => {
  const { fake, client } = setup();
  const inbound = W.parse(fake.inbound.text({ phone: '2348000000005', name: 'No Id Given' }, 'Hi')).events[0];
  const { id } = await client.send(P.text({ userId: inbound.from.userId }, 'Hello'));
  assert.deepEqual(eventsOf(fake.deliveryReports()).map((e) => [e.id, e.status]), [[id, 'sent'], [id, 'delivered']]);
});

test('a changed number moves the person, not the window of a stranger', async () => {
  const { fake, client } = setup();
  fake.inbound.text(SAMPLE, 'Hi');
  fake.inbound.changedNumber(SAMPLE, '2348000000077', 'NG.N3wIdAfterChange01');
  assert.equal(fake.windowOpen('+2348000000077'), true, 'the same person, still inside their 24 hours');
  assert.equal(fake.windowOpen(TO), false, 'the old number is nobody now');
  const { id } = await client.send(P.text('+2348000000077', 'Hello'));
  const [, delivered] = eventsOf(fake.deliveryReports());
  assert.deepEqual([delivered.id, delivered.to.userId], [id, 'NG.N3wIdAfterChange01']);
});

// ─── accept first, report afterwards ────────────────────────────────────────

test('a message is accepted first and reported afterwards, once', async () => {
  const { fake, client } = setup();
  fake.openWindow(TO);
  const { id } = await client.send(P.text(TO, 'Hello'));
  const reports = eventsOf(fake.deliveryReports());
  assert.deepEqual(reports.map((e) => [e.id, e.status]), [[id, 'sent'], [id, 'delivered']]);
  assert.deepEqual(fake.deliveryReports(), [], 'each message is reported once');
});

test('the price rides on one report of a message, and which one is a choice', async () => {
  const one = async (options) => {
    const { fake, client } = setup();
    fake.openWindow(TO);
    await client.send(P.text(TO, 'Hello'));
    return eventsOf(fake.deliveryReports(options)).map((e) => [e.status, e.billable]);
  };
  assert.deepEqual(await one(), [['sent', null], ['delivered', false]]);
  assert.deepEqual(await one({ pricingOn: 'sent' }), [['sent', false], ['delivered', null]]);
  assert.deepEqual(await one({ pricingOn: 'both' }), [['sent', false], ['delivered', false]]);
  assert.deepEqual(await one({ read: true }), [['sent', null], ['delivered', false], ['read', null]]);
  // Delivered and read at the same moment: Meta sends no `delivered`.
  assert.deepEqual(await one({ skipDelivered: true }), [['sent', null], ['read', false]]);
  const { fake } = setup();
  assert.deepEqual(await one({ pricing: fake.pricing.paidService }), [['sent', null], ['delivered', true]]);
});

test('a person who writes opens their 24-hour window; it closes by itself', async () => {
  const { fake } = setup();
  assert.equal(fake.windowOpen(TO), false);
  fake.inbound.text(SAMPLE, 'Hi');
  assert.equal(fake.windowOpen(TO), true);
  fake.now += 23 * 3600 * 1000;
  assert.equal(fake.windowOpen(TO), true);
  fake.now += 2 * 3600 * 1000;
  assert.equal(fake.windowOpen(TO), false);
});

test('the window is 24 hours to the millisecond, however it was opened', async () => {
  const day = 24 * 3600 * 1000;
  for (const open of [(fake) => fake.inbound.text(SAMPLE, 'Hi'), (fake) => fake.openWindow(TO)]) {
    const { fake, client } = setup({ pairModel: 'off' });
    open(fake);
    fake.now += day - 1;
    assert.equal(fake.windowOpen(TO), true);
    const inTime = await client.send(P.text(TO, 'in time'));
    assert.equal(fake.lastSent().window, true);
    assert.equal(fake.lastSent().at, fake.now, 'a record carries the time it was accepted');
    fake.now += 1;
    assert.equal(fake.windowOpen(TO), false);
    const late = await client.send(P.text(TO, 'one millisecond late'));
    assert.equal(fake.lastSent().window, false);
    assert.deepEqual(eventsOf(fake.deliveryReports()).map((e) => [e.id, e.status]),
      [[inTime.id, 'sent'], [inTime.id, 'delivered'], [late.id, 'failed']]);
  }
});

test('the register of people: one record each, learned as they are seen', () => {
  const fake = createFakeMeta();
  // A person given with nothing but a name is a person of their own, with an id of their own.
  const a = fake.person({ name: 'A' });
  const b = fake.person({ name: 'B' });
  assert.notEqual(a, b);
  assert.deepEqual([a.userId, b.userId], ['NG.Fk0001x9Qz', 'NG.Fk0002x9Qz']);
  assert.equal(fake.person({}).name, 'Test Person');
  // A string is a number, or one of Meta's ids.
  const byNumber = fake.person('+234 800 000 0005');
  assert.equal(byNumber.phone, '2348000000005');
  assert.equal(fake.person('2348000000005'), byNumber);
  const byId = fake.person(USER);
  assert.deepEqual([byId.userId, byId.phone], [USER, '']);
  // A string that is neither is a new person, never the first one who has no number.
  assert.notEqual(fake.person('no digits here'), byId);
  assert.notEqual(fake.person(''), a);
  // Seen again with more, the same record learns it.
  const again = fake.person({ userId: USER, name: 'Sample Textiles Ltd', username: 'sample', phone: '+234 800 000 0001' });
  assert.equal(again, byId);
  assert.deepEqual([byId.name, byId.username, byId.phone], ['Sample Textiles Ltd', 'sample', '2348000000001']);
  assert.equal(fake.person(TO), byId, 'and is found by the number it learned');
  // A sighting with no name does not blank one.
  fake.person({ userId: USER });
  assert.deepEqual([byId.name, byId.username, byId.phone], ['Sample Textiles Ltd', 'sample', '2348000000001']);
});

test('the register refuses what cannot be, loudly: two people in one address, a second id, a second number', () => {
  const fake = createFakeMeta();
  fake.person(SAMPLE);
  fake.person({ phone: '2348000000002', userId: 'NG.B4n8Vt2Yq6Wc1Mz5', name: 'Other Fabrics' });
  // One person's id with another person's number.
  assert.throws(() => fake.person({ userId: USER, phone: '2348000000002' }), /fakeMeta: .*two different people/);
  // A known number under a new id: that is a SIM that changed hands, and has its own helper.
  assert.throws(() => fake.inbound.text({ phone: '2348000000001', userId: 'NG.Str4ng3rNewOwner1', name: 'New Owner' }, 'Hi'), /fakeMeta: .*simChanged/);
  assert.equal(fake.person(TO).name, 'Sample Textiles Ltd', 'the record was not renamed on the way');
  // A known id at a new number: that is a changed number, and has its own fixture.
  assert.throws(() => fake.person({ userId: USER, phone: '2348000000009' }), /fakeMeta: .*changedNumber/);
  assert.equal(fake.person(USER).phone, '2348000000001');
  // A "number" with no digit in it tells the register nothing, and blanks nothing.
  fake.person({ userId: USER, phone: 'no digits here' });
  assert.equal(fake.person(USER).phone, '2348000000001');
});

test('an id the stand-in made up makes way for the person\'s real one', async () => {
  const { fake, client } = setup();
  // The number is met first with no id (a window opened, a message sent, a report staged) ...
  fake.openWindow(TO);
  await client.send(P.text(TO, 'Hi'));
  const minted = fake.person(TO).userId;
  assert.match(minted, /^NG\.Fk\d{4}x9Qz$/);
  // ... and when the person writes, their messages carry their own id, on the same record.
  const e = W.parse(fake.inbound.text(SAMPLE, 'Hello')).events[0];
  assert.equal(e.from.userId, USER);
  assert.equal(fake.person(TO), fake.person(USER));
  assert.equal(fake.person(TO).minted, false);
  // An id that was given is never swapped for another.
  assert.throws(() => fake.person({ phone: TO, userId: 'NG.An0therId000000001' }), /simChanged/);
});

test('a SIM that changed hands: the same number, a new person, the old id retired', async () => {
  const { fake, client } = setup();
  fake.addTemplate('account_linked', { values: 1 });
  fake.inbound.text(SAMPLE, 'Hi');
  assert.equal(fake.windowOpen(TO), true);
  const next = fake.simChanged(TO, 'NG.N3wH0lder00000001', 'New Holder');
  assert.deepEqual([next.phone, next.userId, next.name], ['2348000000001', 'NG.N3wH0lder00000001', 'New Holder']);
  assert.equal(fake.windowOpen(TO), false, 'the new holder has written nothing');
  // The number now arrives under the new id: the event spec section 7 is about.
  const e = W.parse(fake.inbound.text({ phone: TO }, 'Who is this?')).events[0];
  assert.deepEqual(e.from, { phone: '2348000000001', userId: 'NG.N3wH0lder00000001', name: 'New Holder', username: '' });
  // The old id is gone: nothing can be staged for it, and nothing can be sent to it.
  assert.throws(() => fake.person(USER), /retired/);
  assert.throws(() => fake.inbound.text(SAMPLE, 'Hi'), /retired/);
  await assert.rejects(client.send(P.template({ userId: USER }, { name: 'account_linked', values: ['A'] })), { kind: 'undeliverable', code: 131026 });
  assert.equal(fake.sent.length, 0);
  // A number nobody was known at simply gets its first holder; an id in use cannot be given twice.
  assert.equal(fake.simChanged('+234 800 000 0007').phone, '2348000000007');
  assert.throws(() => fake.simChanged('2348000000008', 'NG.N3wH0lder00000001'), /nobody has had/);
  assert.throws(() => fake.simChanged('2348000000008', USER), /nobody has had/);
  assert.throws(() => fake.simChanged(''), /needs the number/);
});

test('an id the stand-in makes up after a SIM change is nobody else\'s, and not the retired one', () => {
  const fake = createFakeMeta();
  const first = fake.person('2348000000041').userId;
  const second = fake.person('2348000000042').userId;
  const holder = fake.simChanged('2348000000041');
  assert.equal(holder.minted, true);
  assert.equal(new Set([first, second, holder.userId]).size, 3, 'two people share one made-up id');
  assert.equal(fake.person('2348000000042').userId, second);
  assert.throws(() => fake.person(first), /retired/);
});

test('after a changed number or a changed id, the old id is retired', async () => {
  const { fake, client } = setup();
  fake.addTemplate('account_linked', { values: 1 });
  fake.inbound.text(SAMPLE, 'Hi');
  fake.inbound.changedNumber(SAMPLE, '2348000000055', 'NG.Aft3rNumberChange1');
  assert.throws(() => fake.person(USER), /retired/);
  await assert.rejects(client.send(P.template({ userId: USER }, { name: 'account_linked', values: ['A'] })), { code: 131026 });
  assert.equal(fake.person('2348000000055').userId, 'NG.Aft3rNumberChange1');
  assert.match((await client.send(P.template({ userId: 'NG.Aft3rNumberChange1' }, { name: 'account_linked', values: ['A'] }))).id, /^wamid\./);
  fake.inbound.changedUserId('NG.Aft3rNumberChange1', 'NG.Aft3rIdChange00001');
  assert.throws(() => fake.person('NG.Aft3rNumberChange1'), /retired/);
  assert.equal(fake.person('NG.Aft3rIdChange00001').phone, '2348000000055');
  // A number that changes while the id stays: the id is still the person's, and still works.
  fake.inbound.changedNumber('NG.Aft3rIdChange00001', '2348000000077', 'NG.Aft3rIdChange00001');
  assert.equal(fake.person('NG.Aft3rIdChange00001').phone, '2348000000077');
  // A notice that names the same id again retires nothing.
  fake.inbound.changedUserId('NG.Aft3rIdChange00001', 'NG.Aft3rIdChange00001');
  assert.equal(fake.person('NG.Aft3rIdChange00001').phone, '2348000000077');
});

test('fixtures are in Meta\'s shapes: times as text, and no number where the person shares none', () => {
  const fake = createFakeMeta();
  const sheena = { name: 'Sheena', userId: 'NG.Us3rN4meOnly0001', username: 'sheena' };
  const value = fake.inbound.text(sheena, 'Hi').entry[0].changes[0].value;
  assert.equal(typeof value.messages[0].timestamp, 'string');
  assert.equal('from' in value.messages[0], false);
  assert.equal('wa_id' in value.contacts[0], false);
  assert.equal(value.contacts[0].profile.username, 'sheena');
  assert.equal(typeof fake.status('wamid.X', 'sent').entry[0].changes[0].value.statuses[0].timestamp, 'string');
  // A person with a number has both.
  const known = fake.inbound.text(SAMPLE, 'Hi').entry[0].changes[0].value;
  assert.equal(known.messages[0].from, '2348000000001');
  assert.equal(known.contacts[0].wa_id, '2348000000001');
  // Meta's notice of a changed id: no sender at all, and the stand-in's record moves to the new id.
  const notice = fake.inbound.changedUserId(sheena, 'NG.Us3rN4meOnly0002').entry[0].changes[0].value;
  assert.equal('from' in notice.messages[0], false);
  assert.equal('contacts' in notice, false);
  assert.equal(fake.person('NG.Us3rN4meOnly0002').name, 'Sheena');
  assert.equal(fake.person('NG.Us3rN4meOnly0002').username, 'sheena');
});

test('a report names the person by id, except a failed one for a message sent to a number', async () => {
  const { fake, client } = setup();
  fake.inbound.text(SAMPLE, 'Hi');
  const toNumber = await client.send(P.text(TO, 'to the number'));
  const toId = await client.send(P.text({ userId: USER }, 'to the id'));
  const status = (id, word) => fake.status(id, word).entry[0].changes[0].value;
  assert.equal(status(toNumber.id, 'delivered').statuses[0].recipient_user_id, USER);
  assert.equal('recipient_user_id' in status(toNumber.id, 'failed').statuses[0], false);
  assert.equal(status(toId.id, 'failed').statuses[0].recipient_user_id, USER);
  assert.equal('contacts' in status(toId.id, 'failed'), false);
  assert.equal(status(toId.id, 'sent').contacts.length, 1);
  // A report for a message the stand-in never saw is about the number given, as if sent to it.
  assert.equal('recipient_user_id' in status('wamid.UNKNOWN', 'failed').statuses[0], false);
});

test('together() folds the reports of its bodies as well as their messages', async () => {
  const { fake, client } = setup();
  const text = fake.inbound.text(SAMPLE, 'Hi');
  const { id } = await client.send(P.text(TO, 'Hello'));
  const [sent, delivered] = fake.deliveryReports();
  const value = fake.together(text, sent, delivered).entry[0].changes[0].value;
  assert.equal(value.messages.length, 1);
  assert.deepEqual(value.statuses.map((s) => [s.id, s.status]), [[id, 'sent'], [id, 'delivered']]);
  assert.equal('statuses' in fake.together(text, fake.inbound.text(SAMPLE, 'again')).entry[0].changes[0].value, false);
  assert.deepEqual(W.parse(fake.together(text, sent, delivered)).events.map((e) => e.kind), ['message', 'status', 'status']);
});

test('with a number and an id both given, the number is the address, as on Meta\'s page', async () => {
  const { fake, client } = setup();
  fake.inbound.text(SAMPLE, 'Hi');
  const both = { ...P.text(TO, 'Hi'), recipient: 'NG.S0me0neElse000001' };
  const out = await client.send(both);
  assert.equal(fake.lastSent().to, TO);
  assert.equal(fake.lastSent().person.userId, USER);
  assert.deepEqual([out.waId, out.userId], ['2348000000001', '']);
});

test('a lost answer is lost once: the next send is answered', async () => {
  const { fake, client } = setup();
  fake.openWindow(TO);
  fake.loseAnswerOnce();
  await assert.rejects(client.send(P.text(TO, 'lost')), { kind: 'network' });
  assert.match((await client.send(P.text(TO, 'answered'))).id, /^wamid\./);
  assert.equal(fake.sent.length, 2);
  fake.breakNetworkOnce();
  await assert.rejects(client.send(P.text(TO, 'never arrived')), { kind: 'network' });
  assert.match((await client.send(P.text(TO, 'arrived'))).id, /^wamid\./);
  assert.equal(fake.sent.length, 3);
});

test('by default a free-form message to a closed window fails after acceptance; a template goes through', async () => {
  const { fake, client } = setup();
  fake.addTemplate('supply_request_confirmed', { values: 2 });
  const free = await client.send(P.text(TO, 'Your request is confirmed.'));
  const tpl = await client.send(P.template(TO, { name: 'supply_request_confirmed', values: ['Sample Textiles Ltd', '202/201'] }));
  const events = eventsOf(fake.deliveryReports());
  const byId = (id) => events.filter((e) => e.id === id);
  assert.deepEqual(byId(free.id).map((e) => e.status), ['failed']);
  assert.equal(byId(free.id)[0].errors[0].code, 131047);
  assert.deepEqual(byId(tpl.id).map((e) => e.status), ['sent', 'delivered']);
  assert.equal(byId(tpl.id)[1].billable, true, 'a utility template is billed inside or outside the window');
  assert.equal(byId(tpl.id)[1].pricing.category, 'utility');
});

test('the window rule can be switched off for a test that is not about it', async () => {
  const { fake, client } = setup({ enforceWindow: false });
  const { id } = await client.send(P.text(TO, 'Hello'));
  assert.deepEqual(eventsOf(fake.deliveryReports()).map((e) => [e.id, e.status]), [[id, 'sent'], [id, 'delivered']]);
});

// ─── Meta's limit of messages to one person ─────────────────────────────────

test('by default, to one person: a burst of up to 45, then nothing until the burst is paid back', async () => {
  // Meta: "a burst of 20 requires a ~2-minute wait before sending more to that user".
  const { fake, client } = setup();
  assert.equal(fake.pairModel, 'strict', 'the default is the reading of the page\'s own example');
  for (let i = 0; i < 20; i++) await client.send(P.text(TO, `m${i}`));
  // Another person is not held back by this one's burst.
  assert.match((await client.send(P.text('+2348000000002', 'Hi'))).id, /^wamid\./);
  fake.now += 7000;
  await assert.rejects(client.send(P.text(TO, 'burst over, debt unpaid')), { kind: 'pair_rate', code: 131056, retryable: true });
  fake.now += 112999;
  await assert.rejects(client.send(P.text(TO, 'one millisecond early')), { kind: 'pair_rate' });
  fake.now += 1;
  assert.match((await client.send(P.text(TO, 'two minutes after the burst began'))).id, /^wamid\./);
  assert.equal(fake.sent.filter((s) => s.to === TO).length, 21);
});

test('by default: the 46th of one burst is refused, and a full burst costs 270 seconds', async () => {
  const { fake, client } = setup();
  for (let i = 0; i < 45; i++) await client.send(P.text(TO, `m${i}`));
  await assert.rejects(client.send(P.text(TO, 'm45')), { kind: 'pair_rate' });
  fake.now += 269999;
  await assert.rejects(client.send(P.text(TO, 'one millisecond early')), { kind: 'pair_rate' });
  fake.now += 1;
  assert.match((await client.send(P.text(TO, '45 x 6 seconds after the burst began'))).id, /^wamid\./);
});

test('by default: one message every 6 seconds is never refused, and one a second early is', async () => {
  const { fake, client } = setup();
  for (let i = 0; i < 100; i++) {
    assert.match((await client.send(P.text(TO, `m${i}`))).id, /^wamid\./);
    fake.now += 6000;
  }
  const again = setup();
  await again.client.send(P.text(TO, 'first'));
  again.fake.now += 6000;
  await again.client.send(P.text(TO, 'second, on time'));
  await again.client.send(P.text(TO, 'third, at once: a burst of two begins'));
  again.fake.now += 6000;
  await assert.rejects(again.client.send(P.text(TO, 'six seconds later: the two are not paid back yet')), { kind: 'pair_rate' });
  again.fake.now += 6000;
  assert.match((await again.client.send(P.text(TO, 'twelve seconds after the two'))).id, /^wamid\./);
});

test('the per-person limit can be switched off, and no third reading can be asked for', async () => {
  const { fake, client } = setup({ pairModel: 'off' });
  for (let i = 0; i < 60; i++) await client.send(P.text(TO, `m${i}`));
  assert.equal(fake.sent.length, 60);
  for (const odd of ['bucket', 'lenient', 'Strict', true]) assert.throws(() => createFakeMeta({ pairModel: odd }), /pairModel/);
});

// ─── staging failures ───────────────────────────────────────────────────────

test('an injected failure is used once, and only by a message', async () => {
  const { fake, client } = setup();
  const inbound = fake.inbound.text(SAMPLE, 'Hi');
  const id = inbound.entry[0].changes[0].value.messages[0].id;
  fake.failNext({ code: 131056, times: 2 });
  // A read receipt in between does not use one up.
  assert.equal(await client.markRead(P.markRead(id)), true);
  await assert.rejects(client.send(P.text(TO, '1')), { kind: 'pair_rate' });
  await assert.rejects(client.send(P.text(TO, '2')), { kind: 'pair_rate' });
  assert.match((await client.send(P.text(TO, '3'))).id, /^wamid\./);
  assert.equal(fake.sent.length, 1);
});

test('a dead network loses the message; a lost answer does not', async () => {
  const { fake, client } = setup();
  fake.openWindow(TO);
  fake.breakNetworkOnce();
  await assert.rejects(client.send(P.text(TO, 'never arrived', { opaque: 'out-1' })), { kind: 'network', ambiguous: true });
  assert.equal(fake.sent.length, 0);
  assert.deepEqual(fake.deliveryReports(), []);
  fake.loseAnswerOnce();
  await assert.rejects(client.send(P.text(TO, 'arrived, answer lost', { opaque: 'out-2' })), { kind: 'network', ambiguous: true });
  assert.equal(fake.sent.length, 1);
  assert.deepEqual(eventsOf(fake.deliveryReports()).map((e) => [e.status, e.opaque]), [['sent', 'out-2'], ['delivered', 'out-2']]);
});

// ─── templates ──────────────────────────────────────────────────────────────

test('only an APPROVED template can be sent', async () => {
  const { fake, client } = setup();
  for (const status of ['ARCHIVED', 'DELETED', 'IN_APPEAL', 'LIMIT_EXCEEDED', 'PENDING', 'PENDING_DELETION', 'REJECTED', 'approved']) {
    fake.addTemplate('account_linked', { values: 1, status });
    await assert.rejects(client.send(P.template(TO, { name: 'account_linked', values: ['A'] })), { kind: 'template', code: 132001 }, status);
  }
  fake.addTemplate('account_linked', { values: 1, status: 'PAUSED' });
  await assert.rejects(client.send(P.template(TO, { name: 'account_linked', values: ['A'] })), { code: 132015 });
  fake.addTemplate('account_linked', { values: 1, status: 'DISABLED' });
  await assert.rejects(client.send(P.template(TO, { name: 'account_linked', values: ['A'] })), { code: 132016 });
  assert.equal(fake.sent.length, 0);
  fake.addTemplate('account_linked', { values: 1 });
  assert.equal((await client.send(P.template(TO, { name: 'account_linked', values: ['A'] }))).status, 'accepted');
});

test('Meta\'s word for the acceptance comes with a template only', async () => {
  const { fake, client } = setup();
  fake.addTemplate('account_linked', { values: 1 });
  fake.openWindow(TO);
  const raw = async (payload) => JSON.parse(await (await fake.fetch(`https://graph.facebook.com/${fake.version}/${fake.phoneNumberId}/messages`, {
    method: 'POST', headers: { Authorization: `Bearer ${fake.accessToken}`, 'Content-Type': 'application/json' }, body: JSON.stringify(payload),
  })).text());
  // Meta's own example answers for a text, a list and a picture carry the id and nothing else.
  for (const payload of [P.text(TO, 'x'), P.buttons(TO, { body: 'B', buttons: [{ id: 'a', title: 'A' }] }), P.contactRequest(TO, 'Share')]) {
    const answer = await raw(payload);
    assert.deepEqual(Object.keys(answer.messages[0]), ['id']);
    assert.equal((await client.send(payload)).status, '');
  }
  assert.deepEqual(Object.keys((await raw(P.template(TO, { name: 'account_linked', values: ['A'] }))).messages[0]), ['id', 'message_status']);
});

test('a picture link sent as a file is accepted, as Meta accepts it, and marked unsupported', async () => {
  const { fake, client } = setup();
  fake.openWindow(TO);
  const byHand = (link) => ({ messaging_product: 'whatsapp', recipient_type: 'individual', to: TO, type: 'document', document: { link } });
  await client.send(byHand('https://x.test/p/shade.jpg?v=2'));
  assert.equal(fake.lastSent().unsupported, 'a picture link sent as document');
  await client.send(byHand('https://x.test/p/shade.PNG#full'));
  assert.equal(fake.lastSent().unsupported, 'a picture link sent as document');
  await client.send(byHand('https://x.test/p/statement.pdf?thumb=a.jpg'));
  assert.equal(fake.lastSent().unsupported, '');
  // The builder never makes the first two: it refuses them.
  assert.throws(() => P.document(TO, { link: 'https://x.test/p/shade.jpg?v=2' }), { code: 'WA_PAYLOAD' });
});

test('the stand-in itself refuses an upload or a register call Meta would refuse', async () => {
  // The client checks these before it calls, so the stand-in's own checks are driven by hand here.
  const { fake } = setup({ registered: false });
  const call = async (path, init) => {
    const res = await fake.fetch(`https://graph.facebook.com/${fake.version}/${fake.phoneNumberId}/${path}`, {
      method: 'POST', ...init, headers: { Authorization: `Bearer ${fake.accessToken}`, ...(init.headers || {}) },
    });
    return { status: res.status, body: JSON.parse(await res.text()) };
  };
  const form = (fields) => { const f = new FormData(); for (const [k, v] of Object.entries(fields)) f.append(k, v); return f; };
  const file = (bytes, type) => new Blob([Buffer.alloc(bytes, 1)], { type });
  const upload = async (fields) => call('media', { body: form(fields) });
  assert.equal((await upload({ messaging_product: 'whatsapp', type: 'image/jpeg', file: file(10, 'image/jpeg') })).status, 200);
  for (const [name, fields, code] of [
    ['no product', { type: 'image/jpeg', file: file(10, 'image/jpeg') }, 131008],
    ['no file', { messaging_product: 'whatsapp', type: 'image/jpeg' }, 131008],
    ['a type Meta does not take', { messaging_product: 'whatsapp', type: 'image/gif', file: file(10, 'image/gif') }, 131053],
    ['a picture over 5 MB', { messaging_product: 'whatsapp', type: 'image/png', file: file(5 * 1024 * 1024 + 1, 'image/png') }, 131053],
  ]) {
    const out = await upload(fields);
    assert.equal(out.status, 400, name);
    assert.equal(out.body.error.code, code, name);
  }
  assert.equal((await upload({ messaging_product: 'whatsapp', type: 'application/pdf', file: file(5 * 1024 * 1024 + 1, 'application/pdf') })).status, 200, 'a file may be larger than a picture');
  assert.equal(fake.media.size, 2);
  const json = (body) => ({ headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  for (const [name, body, code] of [
    ['no product', { pin: '123456' }, 131008],
    ['a PIN of five digits', { messaging_product: 'whatsapp', pin: '12345' }, 131009],
    ['a PIN of seven digits', { messaging_product: 'whatsapp', pin: '1234567' }, 131009],
    ['a PIN with a letter', { messaging_product: 'whatsapp', pin: '12345a' }, 131009],
    ['no PIN', { messaging_product: 'whatsapp' }, 131009],
  ]) {
    const out = await call('register', json(body));
    assert.equal(out.status, 400, name);
    assert.equal(out.body.error.code, code, name);
    assert.equal(fake.registered, false, name);
  }
  assert.deepEqual((await call('register', json({ messaging_product: 'whatsapp', pin: '123456' }))).body, { success: true });
  assert.equal(fake.registered, true);
});

test('a parent id as the recipient is refused: the stand-in does not model it', async () => {
  const { fake, client } = setup();
  const parent = 'NG.ENT.11815799212886844830';
  assert.deepEqual(P.text(parent, 'x').recipient, parent, 'the builder takes it: Meta does');
  await assert.rejects(client.send(P.text(parent, 'x')), (e) => e.code === 131009 && /parent id/.test(e.details));
  assert.equal(fake.sent.length, 0);
});

test('a username rides on the delivered and read reports only', async () => {
  const { fake, client } = setup();
  const sheena = { name: 'Sheena', userId: 'NG.Us3rN4meOnly0001', username: 'sheena' };
  fake.inbound.text(sheena, 'Hi');
  await client.send(P.text({ userId: sheena.userId }, 'Hello'));
  const reports = fake.deliveryReports({ read: true }).map((b) => b.entry[0].changes[0].value);
  assert.deepEqual(reports.map((v) => [v.statuses[0].status, v.contacts[0].profile.username]),
    [['sent', undefined], ['delivered', 'sheena'], ['read', 'sheena']]);
});

test('a held template is reported only once Meta lets it go, or drops it', async () => {
  const { fake, client } = setup();
  fake.addTemplate('account_linked', { values: 1, hold: true });
  const a = await client.send(P.template(TO, { name: 'account_linked', values: ['A'] }));
  assert.equal(a.status, 'held_for_quality_assessment');
  assert.deepEqual(fake.deliveryReports(), []);
  fake.releaseHeld();
  assert.deepEqual(eventsOf(fake.deliveryReports()).map((e) => [e.id, e.status]), [[a.id, 'sent'], [a.id, 'delivered']]);
  const b = await client.send(P.template(TO, { name: 'account_linked', values: ['B'] }));
  assert.deepEqual(eventsOf(fake.dropHeld()).map((e) => [e.id, e.status, e.errors[0].code]), [[b.id, 'failed', 132015]]);
  assert.deepEqual(fake.dropHeld(), []);
});

// ─── the rest ───────────────────────────────────────────────────────────────

test('Meta\'s other header kinds on a buttons message are accepted, by link', async () => {
  const { fake, client } = setup();
  const p = P.buttons(TO, { body: 'B', buttons: [{ id: 'a', title: 'A' }] });
  p.interactive.header = { type: 'document', document: { link: 'https://x.test/a.pdf' } };
  await client.send(p);
  p.interactive.header = { type: 'video', video: { link: 'https://x.test/a.mp4' } };
  await client.send(p);
  p.interactive.header = { type: 'audio', audio: { link: 'https://x.test/a.mp3' } };
  await assert.rejects(client.send(p), { code: 131009 });
  assert.equal(fake.sent.length, 2);
});

test('what the stand-in signs, the bot verifies; another secret does not pass', () => {
  const { fake } = setup();
  const good = fake.signed(fake.inbound.text(SAMPLE, 'Hi'));
  assert.equal(W.verifySignature(good.raw, good.headers['x-hub-signature-256'], fake.appSecret), true);
  const forged = fake.signed(fake.inbound.text(SAMPLE, 'Hi'), 'a-stranger-secret');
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

test('the stand-in\'s door: the token in Meta\'s form, the right kind of body, a known address', async () => {
  const { fake } = setup();
  fake.openWindow(TO);
  const at = (path) => `https://graph.facebook.com/${fake.version}/${fake.phoneNumberId}${path}`;
  const post = async (path, headers, body) => {
    const res = await fake.fetch(at(path), { method: 'POST', headers, body });
    return { ok: res.ok, status: res.status, body: JSON.parse(await res.text()) };
  };
  const json = { 'Content-Type': 'application/json' };
  const good = { Authorization: `Bearer ${fake.accessToken}` };
  const text = JSON.stringify(P.text(TO, 'Hi'));
  const accepted = await post('/messages', { ...good, ...json }, text);
  assert.deepEqual([accepted.ok, accepted.status], [true, 200]);
  // The token alone, or under another word, is not Meta's form.
  for (const Authorization of [fake.accessToken, `Token ${fake.accessToken}`, `bearer ${fake.accessToken}`, `Bearer ${fake.accessToken} x`, '']) {
    const out = await post('/messages', { Authorization, ...json }, text);
    assert.deepEqual([out.ok, out.status, out.body.error.code], [false, 401, 190], Authorization);
  }
  // A message is JSON; an upload is a form; neither takes the other.
  const form = new FormData();
  form.append('messaging_product', 'whatsapp');
  form.append('type', 'image/jpeg');
  form.append('file', new Blob([Buffer.alloc(4, 1)], { type: 'image/png' }), 'a.jpg');
  assert.equal((await post('/messages', good, form)).body.error.code, 131009);
  assert.equal((await post('/media', { ...good, ...json }, '{"messaging_product":"whatsapp"}')).body.error.code, 131009);
  const uploaded = await post('/media', good, form);
  assert.equal(uploaded.status, 200);
  assert.equal(fake.media.get(uploaded.body.id).mime, 'image/jpeg', 'the type is the one the form names');
  // An address the stand-in does not know is refused, never answered "done".
  for (const path of ['/unknown', '/messages/extra', '/register/now', '/media/extra', '/media/']) {
    const out = await post(path, { ...good, ...json }, '{}');
    assert.deepEqual([out.ok, out.status, out.body.error.code], [false, 400, 100], path);
  }
  const wrongMethod = await fake.fetch(at('/messages'), { method: 'GET', headers: good });
  assert.equal(wrongMethod.status, 400);
  // The number's own address answers a read only: a POST to it is not "the state".
  const posted = await post('', { ...good, ...json }, '{}');
  assert.deepEqual([posted.ok, posted.status, posted.body.error.code], [false, 400, 100]);
  assert.equal('display_phone_number' in posted.body, false);
  assert.equal(fake.sent.length, 1);
});

test('the same update with two people folds into one value with both contacts', () => {
  const { fake } = setup();
  const body = fake.together(fake.inbound.text(SAMPLE, 'one'), fake.inbound.text({ phone: '2348000000002', name: 'Other Fabrics' }, 'two'));
  assert.equal(body.entry.length, 1);
  assert.equal(body.entry[0].changes.length, 1);
  const value = body.entry[0].changes[0].value;
  assert.deepEqual(value.contacts.map((c) => c.wa_id), ['2348000000001', '2348000000002']);
  assert.deepEqual(value.messages.map((m) => m.text.body), ['one', 'two']);
});

test('nothing in this file reached for the real network', () => {
  assert.equal(noNetwork.uses(), 0);
});
