/**
 * Risk evaluation for inventory and financial actions.
 * Sale/supply and ledger-impacting actions ALWAYS require approval:
 *   Employee → Admin approval
 *   Admin → 2nd Admin approval
 * Other write actions: employees need admin approval, admins execute directly.
 */

const settingsRepository = require('../repositories/settingsRepository');
const config = require('../config');
const auth = require('../middlewares/auth');
const logger = require('../utils/logger');

const WRITE_ACTIONS = [
  // CUS-1 Phase E — merging moves ledger identity (owner sign-off 29-Jul).
  'merge_customers',
  'sell_than', 'sell_package', 'sell_batch', 'sell_mixed', 'sell',
  // RET-4 — `return_thans` is the multi-than return card (one request,
  // several ticked thans of one bale). Tap-flow only: it is deliberately
  // absent from the intentParser enum (smoke S4 lints enum -> policy).
  'return_than', 'return_package', 'return_thans', 'revert_sale_bundle',
  // RET-5 — the typed multi-bale return (one request, many bales, each
  // than credited to its own buyer). Tap/typed-local only — not in the enum.
  'return_bundle',
  'update_price',
  'add', 'add_stock',
  'record_payment',
  'add_customer',
  'add_contact',
  'transfer_than', 'transfer_package', 'transfer_batch',
  // Bank management — settings writes, admin only in controller
  'add_bank', 'remove_bank',
  // RMV-1 — taking a customer out of circulation, and putting them back.
  // A status flip, never a deletion (§14): history is never rewritten.
  'remove_customer', 'restore_customer',
  // User management — admin only in controller
  'add_user',
  // P2 — Goods Receipt Note (admin executes directly; employee routes
  // through admin approval).
  'receive_goods',
  // P2.5 — Bulk Receive (CSV/XLSX upload). Always dual-admin gated; see
  // ALWAYS_APPROVAL_ACTIONS below.
  'bulk_receive_goods',
  // TG-INT 1.4 — admin/finance sets a manual FX rate. Direct write for
  // admins; employees would need approval (rare — finance role only in
  // practice).
  'set_forex_rate',
  // TG-INT 1.1 — single-recipient WhatsApp send (transactional). Direct
  // for admins; broadcasts to many recipients use the always-approval
  // action below.
  'notify_wholesaler',
  // BR-OPS C1 — branch manager submits a daily office-expense batch
  // (water, fuel, sundries). Single-admin sign-off for V1 (just you).
  // Flip to ALWAYS_APPROVAL_ACTIONS when finance joins the chain.
  'record_office_expense',
  // CNET-1b (owner-locked spec §5-2): staff add a person/relation to the
  // contact network; one non-requester admin approves.
  'add_contact_link',
  // CNET-1b.1 — staff propose phone/whatsapp/address/note corrections on
  // an existing contact; one non-requester admin approves.
  'update_contact_info',
  // APR-2 — reminder on/off/cadence change (see ALWAYS list below).
  'set_reminder_config',
  // BKP-3 — releasing a backup on demand (see ALWAYS list below).
  'release_backup',
  // EDB-3 — switching two bales on the stock sheet (see ALWAYS list below).
  'switch_bales',
  // EDB-4 — a sale entered on the wrong bale (see ALWAYS list below).
  'move_bale_sales',
  'remove_warehouse', 'restore_warehouse', // WH-R1 — remove / restore a warehouse (two admins)
  // AUD-D2 — the unit a store's audit report arrives in (see ALWAYS list below).
  'set_audit_unit',
];

// Actions that ALWAYS go through the approval queue, regardless of whether
// the requester is an admin. Admin → 2nd-admin gate; employee → admin gate.
// Returns and full-bundle reverts belong here because they modify approved
// sales (inventory state + customer ledger) and a single admin should never
// be able to roll those back unilaterally.
//
// Warehouse mutations (add/rename) live here because the user explicitly
// asked for dual-admin sign-off on every structural change to warehouses
// (theft history made loose ad-hoc edits costly). The existing approval
// queue + admin-broadcast pipeline enforces approver != requester
// automatically (requireApproval excludes admin requesters from the
// notification list — see telegramController.js requireApproval).
const ALWAYS_APPROVAL_ACTIONS = [
  'merge_customers',
  'sell_than', 'sell_package', 'sell_batch', 'sell_mixed', 'sell',
  // RET-4 — the multi-than return card (one request, several thans).
  'return_than', 'return_package', 'return_thans', 'revert_sale_bundle',
  'return_bundle', // RET-5
  'record_payment', 'update_price', 'supply_request',
  // P2 — dual-admin gate for warehouse structural changes.
  'add_warehouse', 'rename_warehouse',
  // P2.5 — Bulk Receive uploads can land hundreds of rows in one stroke.
  // Always dual-admin to ensure a 2nd pair of eyes on the parsed summary
  // (file_hash + bale count + warehouse) before any Inventory write.
  'bulk_receive_goods',
  // USR-C3 — in-bot user onboarding. Adding someone to the active-users
  // roster grants them access to the bot (sheet-driven auth list), so
  // every add_user goes through dual-admin approval. USR-C3b reserves a
  // tighter SUPER_ADMIN gate for the special case of promoting to admin.
  'add_user',
  // USR-C3b — promoting an existing user to admin grants approval power,
  // including the power to approve add_user. To prevent two colluding
  // admins from minting a third, this action additionally requires the
  // APPROVER to be in SUPER_ADMIN_IDS (env-only, no in-bot path).
  'promote_admin',
  // USR-C4 — flipping status=inactive revokes a user's bot access. Dual-
  // admin to prevent a single hostile admin from locking out a colleague.
  'deactivate_user',
  // TG-INT 1.2 — admin confirms a bank-feed → ledger reconciliation
  // match. Always dual-admin: incorrect matches cascade into wrong
  // customer balances and supplier payment confirmations.
  'confirm_bank_reconciliation',
  // TG-INT 1.1 — outbound WhatsApp broadcast to multiple recipients
  // (e.g. wholesaler price update). Always dual-admin to prevent any
  // single admin from blasting incorrect / unauthorised messages.
  'broadcast_wholesalers',
  // DCAT-1 — design → product-category mapping (Cashmere / Chinos / …).
  // Owner mandated 2-admin sign-off (Jul 2026): the label shows on every
  // sales/stock screen, so a wrong label misleads the whole team.
  'set_design_category',
  // EDB-1 (owner, 02-Sep-2026) — the bale card edited in place to match
  // the physical goods (design / shade / indent / yards per than / an
  // extra than). Rewrites rows the sheet already holds — some of them
  // sold — so two admins sign against the label photo.
  'edit_bale',
  // LANDED-COST C1 — finalize a GRN's landed cost (USD cost-per-yard +
  // container charges + FX rate). Sealing wrong numbers cascades into
  // every margin report + sales decision, so always dual-admin.
  'finalize_landed_cost',
  // TRM-1 (owner, 27-Aug-2026) — ARMING automatic reminders for one task.
  // "the last door of reminder will only go through it once gets approved
  // through two admin gateways". Arming is what the two admins sign: once
  // armed the task nudges its doer on the Settings cadence until it stops
  // being their move. Disarming (⏹ Stop reminders) is deliberately NOT
  // gated — quieting a nudge is always safe, only applying the pressure
  // needs two signatures.
  'task_reminder_enable',
  // RMV-1 (owner, 16-Aug-2026) — removing a person, and restoring one.
  // Removal decides who may still be sold to and whose money surfaces
  // stay live; restoring one puts them back. Both always need two admins,
  // and both are in DUAL_ADMIN_ACTIONS below — §14 forbids the PAY-1
  // shape where a comment claimed two admins and the matrix returned one.
  'remove_customer', 'restore_customer',
  // PAY-1 (owner mandate, 14-Aug-2026): "all the financially related
  // transactions go through Dual Admin for now. This includes the first
  // one." Registering a payee account decides WHERE money may be sent —
  // a wrong number here is an unrecoverable transfer to a stranger — and
  // a payment request is the money itself. Both always need two admins,
  // whatever the amount; the ₦50,000 threshold only badges a request.
  'register_payment_account', 'request_payment',
  // TV-2 — switch a warehouse's supply-screen display unit (bales ⇄ thans,
  // Settings THAN_VISIBILITY_WAREHOUSES). Admins + managers may request;
  // an admin (≠ an admin requester) must approve before it applies.
  'set_unit_display',
  // DUAL-1 (owner mandate 12-Jul-2026, specs/DUAL-1_TWO_ADMIN_APPROVAL.md):
  // every Inventory write + finance action goes through the queue — admins
  // no longer execute these directly. The legacy transfer_* queue path is
  // gated; the staged Transfer Stock flow (TRF) is not (dispatcher+receiver
  // already review). set_forex_rate has no bot write path yet — listed so
  // the gate exists the day one ships. sale_bundle/give_sample queue
  // unconditionally from their tap flows; listed to keep DUAL ⊆ ALWAYS.
  'add', 'add_stock',
  'transfer_than', 'transfer_package', 'transfer_batch',
  'receive_goods',
  'set_forex_rate',
  'add_bank', 'remove_bank',
  'record_office_expense',
  'sale_bundle', 'give_sample',
  // CNET-1b — single non-requester admin (NOT dual): the network is the
  // commercial customer web, but a link is cheap to reverse (deactivate).
  'add_contact_link',
  'update_contact_info',
  // CNET audit fix (owner instruction 17-Jul-2026, "every addition goes
  // for approval"): the legacy NL add_contact let ADMINS write the
  // phonebook directly with free-text data. Now every add_contact queues
  // like the cn: paths — one non-requester admin reviews.
  'add_contact',
  // APR-2 (owner mandate 14-Jul; spec APR-2_REMINDER_CONTROLS.md is the
  // sign-off trail): reminder toggles always go through approval —
  // managers may request, a different admin approves (TV-2 semantics).
  'set_reminder_config',
  // BKP-3 (owner, 19-Nov-2026: "This backup job should never be happening
  // alone to a single admin. It may cause risk to the company data, so make
  // it available only through two admins.") — a backup on demand hands the
  // whole workbook and the database records to a chat. It is a request one
  // admin raises and a DIFFERENT admin approves; nothing on a sheet changes.
  // Tap-flow only (the 💾 Backup tile) — never in the intentParser enum.
  'release_backup',
  // EDB-3 (owner, 15-Dec-2026: "I need to switch the two bales with their
  // bale number since the content inside the bale for them is incorrect …
  // Since this is a sensitive operation, make sure everything goes
  // correctly"; on the final proposal, which named this new request type:
  // "All other looks good. Go ahead") — the numbers of two bales exchanged
  // on the stock sheet (Inventory column A of both bales' rows, nothing
  // else). One admin asks from inside ✏️ Edit Bale's number step, a
  // DIFFERENT admin approves against a photo of each bale. A type of its
  // own, so the number-correction path (edit_bale) never sees a switch.
  // Tap-flow only — never in the intentParser enum.
  'switch_bales',
  // EDB-4 (owner, 20-Dec-2026: "make a one-step door for 'sale entered on
  // the wrong bail,' through which I can replace the bail number exactly.
  // Everything else takes place by itself (internally) with proper logging";
  // on the rule and the layout: "Go ahead with the build and deploy") — the
  // sales entered on bale W are moved to bale R: for each sold than of W,
  // the rows W/k and R/k exchange Inventory column A, nothing else. One
  // admin asks from inside ✏️ Edit Bale's number step, a DIFFERENT admin
  // approves against a photo of W still packed. A type of its own, so
  // neither the number correction (edit_bale) nor the switch (switch_bales)
  // ever sees it. Tap-flow only — never in the intentParser enum.
  'move_bale_sales',
  'remove_warehouse', 'restore_warehouse', // WH-R1 — remove / restore a warehouse (two admins)
  // AUD-D2 (owner, 05-Dec-2026: "Make a thumb rule which will only get
  // toggled for any store by two admin approvals"; on the layout shown to
  // him, which named this new request type: "Go with all your
  // recommendations") — moving ONE store's audit report between bales and
  // thans (Settings AUDIT_UNIT.<store>). One admin asks, a DIFFERENT admin
  // approves; it changes the view the admins' audit delta card arrives in
  // and nothing else. Tap-flow only (🔍 Warehouse Audit → the store) —
  // never in the intentParser enum.
  'set_audit_unit',
];

/**
 * DUAL-1 — actions that must involve TWO admins before execution:
 * an employee request needs two distinct admin signoffs; an admin request
 * counts the requester as the first admin, so one OTHER admin approves
 * (self-approval is already blocked by the SEC-P1 H1 guard). Signoffs
 * accumulate in the ApprovalQueue row's ActionJSON (`approvals: [...]`),
 * no sheet schema change. Every entry here MUST also be in
 * ALWAYS_APPROVAL_ACTIONS (unit test pins the invariant).
 */
const DUAL_ADMIN_ACTIONS = [
  // CUS-1 Phase E — two admins must see a merge before ledger identity moves.
  'merge_customers',
  // Inventory writes.
  // DUAL-1a (owner amendment 14-Jul-2026): the SALE family dropped back to
  // single-admin approval — two-admin latency was blocking live sales
  // (customers waiting on a 2nd admin). Sales stay in
  // ALWAYS_APPROVAL_ACTIONS, so one non-requester admin still signs off.
  // Returns/reverts stay dual (they roll back approved sales).
  'give_sample',
  // RET-4 — the multi-than return card (one request, several thans).
  'return_than', 'return_package', 'return_thans', 'revert_sale_bundle',
  'return_bundle', // RET-5
  'add', 'add_stock',
  'transfer_than', 'transfer_package', 'transfer_batch',
  'receive_goods', 'bulk_receive_goods',
  // Finance
  'record_payment', 'update_price', 'set_forex_rate',
  'add_bank', 'remove_bank',
  'record_office_expense', 'finalize_landed_cost',
  'confirm_bank_reconciliation',
  // PAY-1 (owner mandate 14-Aug-2026, repaired 16-Aug-2026): "Account
  // registration will go through dual admin approval. All other
  // financial-related transactions will also follow the same." Both
  // actions were added to ALWAYS_APPROVAL_ACTIONS with a comment there
  // claiming they needed two admins — but they were never listed HERE,
  // so requiredAdminApprovals() returned 1 and a single tap registered a
  // payee account or released a payment. The comment was true; the code
  // was not.
  'register_payment_account', 'request_payment',
  // RMV-1 (owner, 16-Aug-2026) — taking a person out of circulation, and
  // putting them back. `deactivate_user` is the EXISTING employee door and
  // stays the only one; it joins this list rather than being duplicated by
  // a second removal action, because two doors doing one job is the very
  // thing the owner's standing rule forbids. Without it the two-admin gate
  // on the customer side would be theatre: one admin could reach the same
  // outcome through the employee door.
  'remove_customer', 'restore_customer', 'deactivate_user',
  // TRM-1 — listed here as well as in ALWAYS_APPROVAL_ACTIONS: §14 forbids
  // the PAY-1 shape where a comment claimed two admins and the matrix
  // returned one. Two DISTINCT admins arm a task's reminders.
  'task_reminder_enable',
  // EDB-1 — the owner's ruling: "dual admin approval for the above correction".
  'edit_bale',
  // BKP-3 — two admins behind every backup on demand. Only an admin can
  // raise one, so in practice the requester is the first admin and one
  // OTHER admin approves; the executor and offsiteBackup.run both refuse a
  // pair that is not two different ADMIN_IDS admins (the sole-admin
  // self-approval the queue otherwise allows does not apply to a backup).
  'release_backup',
  // EDB-3 — two admins behind a bale switch. Only an admin can raise one
  // (✏️ Edit Bale is admin-only), so the requester is the first admin and
  // one OTHER admin approves; the executor (services/baleSwitch.applyApproved)
  // refuses a pair that is not two different ADMIN_IDS admins, so the
  // sole-admin self-approval the queue otherwise allows switches nothing.
  'switch_bales',
  // EDB-4 — two admins behind a sale moved to another bale, on the same
  // terms as the switch: the executor (services/baleSaleMove.applyApproved)
  // refuses a pair that is not two different ADMIN_IDS admins.
  'move_bale_sales',
  // WH-ADD2 (owner, 20-Dec-2026: "Add Warehouse moves to two admins as well") —
  // an employee's request needs two admins; an admin's own needs one other admin.
  'add_warehouse',
  'remove_warehouse', 'restore_warehouse', // WH-R1 — remove / restore a warehouse (two admins)
  // AUD-D2 — two admins behind a store's audit report unit. Only an admin
  // can raise one, so the requester is the first admin and one OTHER admin
  // approves; the executor (services/auditUnit.applyApproved) refuses a
  // pair that is not two different admins, so the sole-admin self-approval
  // the queue otherwise allows does not move a store either.
  'set_audit_unit',
];

/**
 * DUAL-1 — how many distinct admin APPROVAL TAPS a request needs.
 * Pure so tests can pin the matrix; callers supply the admin headcount.
 *
 * @param {object} p
 * @param {string} p.action
 * @param {boolean} p.requesterIsAdmin  requester counts as the 1st admin
 * @param {number} p.adminCount  distinct admins able to approve (i.e.
 *   excluding an admin requester). Degrades the requirement instead of
 *   deadlocking a 1-admin deployment — mirrors the update_price
 *   "Only 1 admin configured — auto-approved" precedent.
 * @returns {number} required approval taps (>= 1)
 */
function requiredAdminApprovals({ action, requesterIsAdmin, adminCount, dual }) {
  // ACA-1 — `dual: true`: the caller has established two admins through
  // needsTwoAdmins() below (a request the fixed list does not name).
  if (!dual && !DUAL_ADMIN_ACTIONS.includes(action)) return 1;
  if (requesterIsAdmin) return 1;
  const available = Number.isFinite(adminCount) ? adminCount : 2;
  return Math.max(1, Math.min(2, available));
}

/**
 * ACA-1 (owner, 27-Nov-2026) — does THIS request need two admins? The fixed
 * list above, or a request that creates a customer while the owner's
 * Settings switch ADD_CUSTOMER_APPROVALS says 2 (services/customerApprovals).
 * Takes the request's actionJSON, because for a contact request the answer
 * depends on where it lands (customer / phonebook / network), not on the
 * action code alone. The one question the DUAL-1 gate and the requester's
 * cards ask; requiredAdminApprovals({ ..., dual: true }) then counts.
 */
function needsTwoAdmins(aj) {
  const action = aj && aj.action;
  if (DUAL_ADMIN_ACTIONS.includes(action)) return true;
  return require('../services/customerApprovals').twoAdminsNow(aj);
}

/**
 * USR-C3b — actions whose APPROVAL is restricted further: only super-
 * admins (env SUPER_ADMIN_IDS) can tap Approve. Regular admins can still
 * see the request in their queue but the approve handler rejects them.
 */
const SUPER_ADMIN_APPROVAL_ACTIONS = ['promote_admin'];

async function getThresholds() {
  const settings = await settingsRepository.getAll();
  return {
    deductionLimit: Number(settings.RISK_THRESHOLD) || config.risk.defaultDeductionLimit,
    lowStockThreshold: Number(settings.LOW_STOCK_THRESHOLD) || config.risk.defaultLowStockThreshold,
  };
}

/**
 * Evaluate risk for any action.
 * Sale/supply/payment/price actions ALWAYS need approval (even admins → 2nd admin).
 * Other write actions: employee → admin approval; admin → safe.
 */
async function evaluate(params) {
  const { action, userId } = params;

  const isAdm = userId && auth.isAdmin(userId);
  logger.info(`Risk evaluate: action=${action}, userId=${userId}, isAdmin=${isAdm}`);

  if (ALWAYS_APPROVAL_ACTIONS.includes(action)) {
    // DUAL-1: employee requests on dual actions need two admin signoffs;
    // an admin requester counts as the first, so "2nd admin" reads right.
    const isDual = DUAL_ADMIN_ACTIONS.includes(action);
    const who = isAdm ? '2nd admin' : (isDual ? 'two-admin' : 'admin');
    return {
      risk: 'approval_required',
      reason: `All ${formatAction(action)} operations require ${who} approval.`,
    };
  }

  if (isAdm) {
    return { risk: 'safe' };
  }

  if (WRITE_ACTIONS.includes(action)) {
    return {
      risk: 'approval_required',
      reason: `All ${formatAction(action)} operations require admin approval.`,
    };
  }

  return { risk: 'safe' };
}

function formatAction(action) {
  const map = {
    sell_than: 'sale', sell_package: 'sale', sell_batch: 'sale', sell_mixed: 'sale', sell: 'sale',
    return_than: 'return', return_package: 'return', return_thans: 'return', return_bundle: 'return', revert_sale_bundle: 'sale revert',
    update_price: 'price update', add: 'stock addition', add_stock: 'stock addition',
    record_payment: 'payment', add_customer: 'customer creation', add_contact: 'contact creation',
    transfer_than: 'transfer', transfer_package: 'transfer', transfer_batch: 'transfer',
    receive_goods: 'goods receipt', add_warehouse: 'warehouse creation', rename_warehouse: 'warehouse rename',
    bulk_receive_goods: 'bulk goods receipt',
    set_forex_rate: 'forex rate update',
    set_design_category: 'design category update',
    task_reminder_enable: 'task reminder arming', // TRM-1
    notify_wholesaler: 'wholesaler notification',
    broadcast_wholesalers: 'wholesaler broadcast',
    confirm_bank_reconciliation: 'bank reconciliation confirmation',
    finalize_landed_cost: 'landed cost finalization',
    record_office_expense: 'office expense batch',
    add_contact_link: 'contact-network addition',
    update_contact_info: 'contact detail update',
    set_reminder_config: 'reminder on/off/cadence change',
    release_backup: 'backup release', // BKP-3
    switch_bales: 'bale switch', // EDB-3
    move_bale_sales: 'sale correction', // EDB-4
    remove_warehouse: 'warehouse removal', restore_warehouse: 'warehouse restore', // WH-R1
    set_audit_unit: 'audit report unit change', // AUD-D2
  };
  return map[action] || action.replace(/_/g, ' ');
}

module.exports = {
  evaluate, getThresholds, requiredAdminApprovals, needsTwoAdmins,
  WRITE_ACTIONS, ALWAYS_APPROVAL_ACTIONS, SUPER_ADMIN_APPROVAL_ACTIONS,
  DUAL_ADMIN_ACTIONS,
};
