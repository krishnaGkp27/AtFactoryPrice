'use strict';

/**
 * TRF-26 — one store, made-up stock and people, for the tests of the order
 * screens in complete bales (B) and loose thans (t), driven through the REAL
 * controller with a bot that refuses what Telegram refuses.
 *
 * Set process.env.ADMIN_IDS / EMPLOYEE_IDS before requiring this file (auth
 * reads them at load). Every name and number here is made up.
 *
 * Kano office holds (each bale 5 thans, a sold than makes the bale "opened"):
 *   9031-C  3 Gray       8801, 8802 complete · 8803 (4 left) · 8810 (2 left)  → 2B + 6t
 *           6 Black      8805 complete · 8806 (4 left)                         → 1B + 4t
 *           1 White      8815 (3 left)                                         → 3t
 *           2 Off White  8816 (3 left)                                         → 3t
 *           5 Navy       8817 (3 left)                                         → 3t
 *   9043-B  9            8830, 8831 complete                                   → 2B
 *   77001   4            7001 (3 left)                                         → 3t
 * Lagos holds one bale of 9006 (so it is a destination with stock).
 */

const path = require('path');
const { createFakeBot } = require('./fakeBot');
const telegramMarkdown = require('./telegramMarkdown');
const { createFakeSheets } = require('./fakeSheets');
const { installFakeSheets, installFakeIntent, loadController, SRC } = require('./controllerHarness');
const { cb } = require('./charFixture');

const QUEUE_HEADER = ['requestId', 'user', 'actionJSON', 'riskReason', 'status', 'createdAt', 'resolvedAt', 'approver'];

function setup() {
  const fakeSheets = createFakeSheets({ ApprovalQueue: [QUEUE_HEADER], Settings: [['key', 'value']] });
  installFakeSheets(fakeSheets);
  installFakeIntent(() => ({ action: 'unknown', confidence: 0 }));
  const controller = loadController();
  const S = (p) => require(path.join(SRC, p));
  const sessionStore = S('utils/sessionStore');
  const inventoryRepository = S('repositories/inventoryRepository');
  const usersRepository = S('repositories/usersRepository');
  const customersRepository = S('repositories/customersRepository');
  const settingsRepository = S('repositories/settingsRepository');
  const productTypesRepo = S('repositories/productTypesRepository');
  const designAssetsRepo = S('repositories/designAssetsRepository');
  const designCategoriesRepository = S('repositories/designCategoriesRepository');
  const approvalQueueRepository = S('repositories/approvalQueueRepository');
  const auditLogRepository = S('repositories/auditLogRepository');
  const transferFlow = S('flows/transferFlow');
  const dates = S('utils/dates');
  const fmtDate = S('utils/formatDate');
  const { shortTransferRef } = S('services/approvalCards');

  productTypesRepo.getLabels = async () => ({ container_label: 'Bale', container_short: 'bls', subunit_label: 'Than', measure_unit: 'yards' });
  productTypesRepo.pluralize = (label, n) => (n === 1 ? label : `${label}s`);
  auditLogRepository.append = async () => {};

  const PEOPLE = [
    { user_id: 'dd', name: 'Dispatcher D', role: 'employee', status: 'active', warehouses: ['Kano office'] },
    { user_id: 'rr', name: 'Receiver R', role: 'employee', status: 'active', warehouses: ['Lagos'] },
    { user_id: '777', name: 'Admin One', role: 'admin', status: 'active' },
    { user_id: '888', name: 'Admin Two', role: 'admin', status: 'active' },
  ];
  usersRepository.getAll = async () => PEOPLE;
  usersRepository.findByUserId = async (id) => PEOPLE.find((u) => String(u.user_id) === String(id)) || null;

  const CUSTOMERS = [{ customer_id: 'CUST-0001', name: 'Customer A', status: 'Active', stores: ['Lagos'], first_sale_at: '2026-01-05' }];
  customersRepository.getAll = async () => CUSTOMERS.map((c) => ({ ...c, stores: [...c.stores] }));

  const SETTINGS = {};
  settingsRepository.getAll = async () => ({ ...settingsRepository.DEFAULTS, ...SETTINGS });

  // The catalogue colour names (D10). 9043-B and 77001 name none.
  const NAMES = {
    '9031-C': [{ number: 1, name: 'White' }, { number: 2, name: 'Off White' }, { number: 3, name: 'Gray' }, { number: 5, name: 'Navy' }, { number: 6, name: 'Black' }],
  };
  const assetOf = async (design) => (NAMES[String(design).toUpperCase()] ? { shades: NAMES[String(design).toUpperCase()] } : null);
  designAssetsRepo.findActive = assetOf;
  designAssetsRepo.findLatest = assetOf;
  designCategoriesRepository.getMap = async () => new Map([['9031-C', 'Cashmere']]);

  let seq = 1;
  const STORE = [];
  /** `thans` rows of one bale, the first `sold` of them sold. */
  function bale(pkg, design, shade, wh, thans = 5, sold = 0, container = 'Dec26') {
    for (let t = 1; t <= thans; t += 1) {
      seq += 1;
      STORE.push({
        rowIndex: seq, baleUid: `U-${pkg}-${t}`, packageNo: String(pkg), thanNo: String(t), design, shade,
        warehouse: wh, status: t <= sold ? 'sold' : 'available', arrivalBatch: container, productType: 'fabric', yards: 30, pricePerYard: 0,
      });
    }
  }
  function stock() {
    STORE.length = 0;
    seq = 1;
    bale(8801, '9031-C', '3', 'Kano office');
    bale(8802, '9031-C', '3', 'Kano office');
    bale(8803, '9031-C', '3', 'Kano office', 5, 1);
    bale(8810, '9031-C', '3', 'Kano office', 5, 3);
    bale(8805, '9031-C', '6', 'Kano office');
    bale(8806, '9031-C', '6', 'Kano office', 5, 1);
    bale(8815, '9031-C', '1', 'Kano office', 5, 2);
    bale(8816, '9031-C', '2', 'Kano office', 5, 2);
    bale(8817, '9031-C', '5', 'Kano office', 5, 2);
    bale(8830, '9043-B', '9', 'Kano office');
    bale(8831, '9043-B', '9', 'Kano office');
    bale(7001, '77001', '4', 'Kano office', 5, 2);
    bale(900, '9006', '3', 'Lagos', 1);
  }
  inventoryRepository.getAll = async () => JSON.parse(JSON.stringify(STORE));

  function reset({ loose = true } = {}) {
    for (const u of PEOPLE) sessionStore.clear(u.user_id);
    fakeSheets._store.set('ApprovalQueue', [QUEUE_HEADER]);
    for (const k of Object.keys(SETTINGS)) delete SETTINGS[k];
    stock();
    transferFlow._internals.purposeSteps.force(null);
    transferFlow._internals.looseThans.force(loose);
    transferFlow.setNewCustomerDoor(null);
  }

  const newBot = () => telegramMarkdown.strict(createFakeBot());
  const kbRows = (call) => ((((call || {}).args || {}).opts || {}).reply_markup || {}).inline_keyboard || [];
  const labels = (call) => kbRows(call).map((r) => r.map((b) => b.text));
  const datas = (call) => kbRows(call).flat().map((b) => b.callback_data);
  const textOf = (call) => (call && call.args && call.args.text) || '';
  const visible = (call) => telegramMarkdown.parse(textOf(call)).text;
  /** The last screen drawn in `uid`'s chat. */
  function screen(bot, uid = '777') {
    const mine = bot.calls.filter((c) => (c.method === 'editMessageText' && String((c.args.opts || {}).chat_id) === String(uid))
      || (c.method === 'sendMessage' && String(c.args.chatId) === String(uid)));
    return mine[mine.length - 1];
  }
  const sentTo = (bot, id) => bot.callsTo('sendMessage').filter((c) => String(c.args.chatId) === String(id));
  const tapper = (bot, uid = '777') => (data) => controller.handleCallbackQuery(bot, cb(data, uid));
  async function tapChip(bot, uid, re) {
    const b = kbRows(screen(bot, uid)).flat().find((x) => re.test(x.text));
    if (b) await controller.handleCallbackQuery(bot, cb(b.callback_data, uid));
    return !!b;
  }
  /** Every button of every keyboard the bot drew: callback data within 64 bytes, at most 100 buttons. */
  function checkKeyboards(bot) {
    for (const c of bot.calls) {
      const rows = kbRows(c);
      const flat = rows.flat();
      if (flat.length > 100) throw new Error(`${flat.length} buttons on one keyboard`);
      for (const b of flat) {
        if (b.callback_data !== undefined && Buffer.byteLength(String(b.callback_data)) > 64) throw new Error(`callback over 64 bytes: ${b.callback_data}`);
      }
    }
  }
  /** The text lines of a card as a person reads them, blank lines left out. */
  const shownLines = (call) => visible(call).split('\n').filter((l) => l.trim() !== '');
  async function transfers() {
    return (await approvalQueueRepository.getAllPending()).filter((r) => r.actionJSON.action === 'transfer_stock');
  }

  return {
    controller, fakeSheets, sessionStore, inventoryRepository, approvalQueueRepository, transferFlow, settingsRepository,
    STORE, SETTINGS, PEOPLE, NAMES, CUSTOMERS, bale, stock, reset,
    newBot, kbRows, labels, datas, textOf, visible, screen, sentTo, tapper, tapChip, checkKeyboards, shownLines, transfers,
    dates, fmtDate, shortTransferRef, cb,
  };
}

module.exports = { setup };
