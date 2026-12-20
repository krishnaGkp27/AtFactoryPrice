'use strict';
/**
 * TRF-26 (spec 5g, section 6; build step 2) — what does NOT change.
 *
 *   valve off (Settings TRANSFER_LOOSE_THANS = 0; the default is 1 since
 *   build step 4): the tile and the typed line draw today's screens;
 *   purpose steps off with the valve on: `bt = valve && purpose steps`, so the
 *   old tile and the typed line are byte for byte the same as with it off;
 *   an ORDINARY transfer (a store that holds complete bales only) raised with
 *   the valve ON keeps today's words: its confirm card, its sent receipt and
 *   its dispatcher card are the same text as with the valve OFF.
 *
 * Driven through the real controller on a bot that refuses what Telegram
 * refuses. Made-up names and numbers only.
 */
process.env.ADMIN_IDS = '777,888';
process.env.EMPLOYEE_IDS = 'dd,rr';

const test = require('node:test');
const assert = require('node:assert/strict');
const F = require('../helpers/transferLooseFixture').setup();

const TODAY = F.dates.todayInLagos();
const msg = (text, uid = '777') => ({ from: { id: uid }, chat: { id: uid }, text });

/** The request id and its short reference are counted on: a second run gets the next number. */
const plainIds = (v) => String(v == null ? '' : v).replace(/TR-\d{8}-\d{3}/g, 'TR-ID').replace(/\d{2}[A-Z][a-z]{2}·\d{2}/g, 'REF');
/** Every screen drawn and every message sent, as text + keyboard. */
const record = (bot) => bot.calls
  .filter((c) => ['sendMessage', 'editMessageText'].includes(c.method))
  .map((c) => ({ text: plainIds(c.args.text), kb: F.labels(c), data: F.datas(c).map(plainIds) }));

test('the Settings cell: default 1 is on; 0 is off; blank and a failed read are the default (on); the test seam wins', async () => {
  // TRF-26 step 4 — the valve opened: the default turned from 0 to 1.
  F.reset();
  const { looseThans, looseThansOn } = F.transferFlow._internals;
  looseThans.force(null);
  const realGetAll = F.settingsRepository.getAll;
  try {
    assert.equal(F.settingsRepository.DEFAULTS.TRANSFER_LOOSE_THANS, 1, 'on since build step 4');
    assert.equal(await looseThansOn(), true);
    F.SETTINGS.TRANSFER_LOOSE_THANS = '0';
    assert.equal(await looseThansOn(), false, '0 is off');
    F.SETTINGS.TRANSFER_LOOSE_THANS = 'off';
    assert.equal(await looseThansOn(), false);
    F.SETTINGS.TRANSFER_LOOSE_THANS = '1';
    assert.equal(await looseThansOn(), true);
    F.SETTINGS.TRANSFER_LOOSE_THANS = '';
    assert.equal(await looseThansOn(), true, 'blank = the default');
    F.settingsRepository.getAll = async () => { throw new Error('Sheets down'); };
    assert.equal(await looseThansOn(), true, 'a failed read = the default');
    F.settingsRepository.getAll = realGetAll;
    F.SETTINGS.TRANSFER_LOOSE_THANS = '0';
    looseThans.force(true);
    assert.equal(await looseThansOn(), true, 'the test seam wins');
  } finally {
    F.settingsRepository.getAll = realGetAll;
    looseThans.force(null);
  }
});

test('valve off: the tile draws today\'s chips and quantity screen', async () => {
  F.reset({ loose: false });
  const bot = F.newBot();
  const tap = F.tapper(bot);
  await tap('act:transfer_stock');
  await tap('trf:wh:0');
  assert.ok(F.labels(F.screen(bot)).flat().every((t) => !/B \+|\dt\)/.test(t)), 'no B + t on a chip');
  assert.ok(F.labels(F.screen(bot)).flat().some((t) => /^9031-C · Cashmere \(9 bls\)$/.test(t)), 'an opened bale counts as a bale, as today');
  await F.tapChip(bot, '777', /^9031-C/);
  await F.tapChip(bot, '777', /^3 \(/);
  assert.match(F.visible(F.screen(bot)), /4 bale\(s\) available in Kano office\.\n\nHow many bales to transfer\?/);
  await tap('trf:qe'); // a B + t callback is not on this screen and does nothing
  assert.equal(F.sessionStore.get('777').step, 'qty');
  await tap('trf:qty:2');
  assert.deepEqual(F.sessionStore.get('777').lines, [{ design: '9031-C', shade: '3', qty: 2 }]);
  await tap('trf:dest:0');
  await tap('trf:u:stock');
  await tap('trf:send');
  assert.equal((await F.transfers())[0].actionJSON.unitMode, undefined, 'the row is not marked');
});

test('purpose steps off: the old tile and the typed line are the same with the valve on as with it off', async () => {
  const run = async (loose) => {
    F.reset({ loose });
    F.transferFlow._internals.purposeSteps.force(false);
    const bot = F.newBot();
    const tap = F.tapper(bot);
    await tap('act:transfer_stock');
    await tap('trf:wh:0');
    await F.tapChip(bot, '777', /^9031-C/);
    await F.tapChip(bot, '777', /^3 \(/);
    await tap('trf:qty:2');
    await tap('trf:dest:0');
    await tap('trf:send');
    await F.controller.handleMessage(bot, msg('Transfer 8801, 8803, 8815 to lagos'));
    await tap('trf:pl:go');
    const rows = (await F.transfers()).map((r) => r.actionJSON.lines);
    return { screens: record(bot), rows, bt: F.sessionStore.get('777') && F.sessionStore.get('777').bt };
  };
  const off = await run(false);
  const on = await run(true);
  assert.equal(on.bt, undefined, 'bt = valve && purpose steps');
  assert.deepEqual(on.screens, off.screens);
  assert.deepEqual(on.rows, off.rows);
  assert.ok(off.screens.length > 8);
});

test('section 6 — an ordinary transfer raised with the valve ON reads exactly as with it OFF', async () => {
  F.NAMES['9043-B'] = [{ number: 9, name: 'Gold' }];
  try {
    const run = async (loose) => {
      F.reset({ loose });
      const bot = F.newBot();
      const tap = F.tapper(bot);
      await tap('act:transfer_stock');
      await tap('trf:wh:0');
      await F.tapChip(bot, '777', /^9043-B/);
      await F.tapChip(bot, '777', /^9 /);
      // The quantity screen differs in form (B + t chips); the order does not.
      await tap(loose ? 'trf:qe' : 'trf:qty:2');
      await tap('trf:dest:0');
      await tap('trf:u:c:0');
      await tap(`trf:u:dd:${TODAY}`);
      const confirm = F.screen(bot);
      await tap('trf:send');
      const receipt = F.screen(bot);
      const dispatcher = F.sentTo(bot, 'dd').pop();
      const admin = F.sentTo(bot, '888').pop();
      const row = (await F.transfers())[0];
      F.checkKeyboards(bot);
      return {
        confirm: plainIds(F.textOf(confirm)), confirmKb: F.labels(confirm),
        receipt: plainIds(F.textOf(receipt)), receiptKb: F.labels(receipt),
        dispatcher: plainIds(F.textOf(dispatcher)), dispatcherKb: F.datas(dispatcher).map(plainIds),
        admin: plainIds(F.textOf(admin)),
        row,
      };
    };
    const off = await run(false);
    const on = await run(true);
    assert.equal(on.confirm, off.confirm);
    assert.deepEqual(on.confirmKb, off.confirmKb);
    assert.equal(on.receipt, off.receipt);
    assert.deepEqual(on.receiptKb, off.receiptKb);
    assert.equal(on.dispatcher, off.dispatcher);
    assert.deepEqual(on.dispatcherKb, off.dispatcherKb);
    assert.equal(on.admin, off.admin);
    assert.match(F.visible({ args: { text: on.receipt } }), /Kano office → Lagos · 2 bale\(s\)\n[\s\S]* • Shade 9 ×2/);
    // The ON row carries the mark and the colour name (D10), which no card of
    // an ordinary transfer prints.
    assert.equal(on.row.actionJSON.unitMode, 'bt');
    assert.deepEqual(on.row.actionJSON.lines, [{ design: '9043-B', shade: '9', qty: 2, shadeName: 'Gold' }]);
    assert.deepEqual(off.row.actionJSON.lines, [{ design: '9043-B', shade: '9', qty: 2 }]);
  } finally {
    delete F.NAMES['9043-B'];
  }
});
