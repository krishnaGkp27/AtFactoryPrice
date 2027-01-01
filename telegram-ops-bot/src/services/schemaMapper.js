/**
 * Schema mapper: detects existing sheets/columns, creates missing ones, seeds defaults.
 * Runs once on startup. Never renames or removes existing structures.
 */

const sheets = require('../repositories/sheetsClient');
const logger = require('../utils/logger');

const REQUIRED_SHEETS = {
  Chart_of_Accounts: {
    headers: ['account_code', 'account_name', 'account_type', 'parent_code', 'is_active'],
    seed: [
      ['1001', 'Cash', 'Asset', '1000', 'TRUE'],
      ['1002', 'Bank', 'Asset', '1000', 'TRUE'],
      ['1100', 'Customer Receivable', 'Asset', '1000', 'TRUE'],
      ['1200', 'Inventory Asset', 'Asset', '1000', 'TRUE'],
      ['2001', 'Supplier Payable', 'Liability', '2000', 'TRUE'],
      ['3001', 'Sales Revenue', 'Revenue', '3000', 'TRUE'],
      ['3002', 'Cost of Goods Sold', 'Expense', '3000', 'TRUE'],
      ['3003', 'Purchase Expense', 'Expense', '3000', 'TRUE'],
    ],
  },
  Ledger_Entries: {
    // CUS-1 Phase C — customer_id keys the entry to the customer ENTITY;
    // the narration keeps the human-readable name. End column per rules.
    // BANK-4 (owner's go, 17-Nov-2026) — column L `bank_account`: the bank
    // account a received payment landed in, on the Bank debit row. One
    // trailing header cell; the width heal below adds it to a live sheet.
    headers: ['entry_id', 'txn_id', 'date', 'account_code', 'ledger_name', 'debit', 'credit', 'narration', 'created_by', 'created_at', 'customer_id', 'bank_account'],
  },
  // SHT-1 (owner, 31-Aug-2026) — Stock_Ledger, UserPrefs, ShipmentEvents and
  // BankFeed were RETIRED, not migrated: each had no live reader, and two had
  // no writer either. They are deliberately absent from this registry so the
  // bootstrap stops recreating the tabs after the owner deletes them. Do not
  // re-add them; the facts they claimed to hold live elsewhere (movement
  // history in BaleMovements + stock_events, usage in the PG analytics
  // tables, integration calls in AuditLog).
  Customers: {
    // CUS-1 — `aliases` (JSON array string) holds former/typo spellings that
    // resolve to this customer after a merge. New column at END per rule 4.
    // CUS-3 (19-Oct-2026) — N `stores` (CSV of the stores the customer buys
    // from) and O `first_sale_at` (stamped once at the first approved sale).
    headers: ['customer_id', 'name', 'phone', 'address', 'category', 'credit_limit', 'outstanding_balance', 'payment_terms', 'notes', 'status', 'created_at', 'updated_at', 'aliases', 'stores', 'first_sale_at'],
  },
  Users: {
    // Column K = notification_prefs (JSON object string). Stores per-user
    // opt-in/opt-out flags for the Admin Activity Feed events. Empty means
    // "use default policy" (currently: preserve today's all-ON behavior).
    // Column L = store_sales_places (SSA-1): CSV of the places whose sales
    // this person may see in 🏬 Store Sales / 📒 Customer Supplies.
    headers: ['user_id', 'name', 'role', 'branch', 'access_level', 'status', 'created_at', 'department', 'warehouses', 'manages', 'notification_prefs', 'store_sales_places'],
  },
  Departments: {
    // MG-1: column G `warehouses` is a CSV of warehouse names this
    // department (when used as a marketing group) draws stock from.
    // Empty for non-marketing departments — harmless. resolveGroup()
    // in marketerOverlay.js keys "is this dept a marketing group?" on
    // whether this column is non-empty.
    headers: ['dept_id', 'dept_name', 'allowed_activities', 'status', 'created_at', 'parent_department', 'warehouses'],
    seed: [
      ['DEPT-001', 'Sales', 'supply_request,upload_receipt,my_orders,give_sample,supply_details,customer_details,add_customer_note', 'active', '', '', ''],
      ['DEPT-002', 'Dispatch', 'mark_order_delivered,my_orders', 'active', '', '', ''],
      ['DEPT-003', 'Admin', '__all__', 'active', '', '', ''],
    ],
  },
  Tasks: {
    headers: [
      'task_id', 'title', 'description', 'assigned_to', 'assigned_by',
      'status', 'created_at', 'submitted_at', 'completed_at',
      // TG-7.5 Phase C — track + timestamps + negotiated timeline.
      'track', 'priority', 'assigned_at', 'accepted_at',
      'proposed_hours', 'proposed_deadline', 'negotiation_rounds',
      'timeline_agreed_at', 'started_at', 'approved_at', 'last_event_at',
      // PTK-1 — Snap Task: the note photo the task was read from.
      'source_file_id',
      // TRM-1 — dual-admin armed automatic reminders ('1' = armed).
      'auto_remind',
    ],
  },
  // Money-side of the Tasks workflow. Kept in its own sheet so admin /
  // scrum-master Tasks views cannot leak incentive amounts. Only
  // config.access.financeIds users should be allowed to read this sheet
  // through the bot.
  Incentives: {
    headers: [
      'task_id', 'amount', 'currency', 'set_by', 'set_at',
      'doer_confirmed_at', 'paid_status', 'paid_at', 'paid_amount', 'notes',
    ],
  },
  // Append-only audit log; powers performance analysis (planned vs
  // actual duration, negotiation latency, Gantt timelines later).
  TaskEvents: {
    headers: [
      'event_id', 'task_id', 'event_type', 'from_status', 'to_status',
      'actor_user_id', 'at', 'meta_json',
    ],
  },
  Contacts: {
    // CNET-1a: cols H-L appended (node registry of the contact network).
    // customer_id backlinks Customers when the person IS a buyer.
    headers: ['contact_id', 'name', 'phone', 'type', 'address', 'notes', 'created_at',
      'whatsapp', 'customer_id', 'status', 'updated_by', 'updated_at'],
  },
  // CNET-1a — edge table of the contact network: one row per typed
  // relation between two Contacts rows (from=subordinate, to=boss for
  // relation subordinate_of). Raw business facts only (storage rule 5b).
  ContactLinks: {
    headers: ['link_id', 'from_contact_id', 'to_contact_id', 'relation',
      'notes', 'status', 'created_by', 'created_at'],
  },
  // Industry-standard customer ledger architecture (scalable for invoices, analytics, reports)
  Ledger_Customers: {
    headers: ['customer_id', 'customer_name', 'phone', 'credit_limit', 'created_at', 'status'],
  },
  LedgerTransactions: {
    headers: ['txn_id', 'timestamp', 'customer_id', 'txn_type', 'direction', 'amount', 'description', 'reference', 'created_by', 'status'],
  },
  LedgerBalanceCache: {
    headers: ['customer_id', 'balance', 'last_updated'],
  },
  Orders: {
    headers: [
      'order_id', 'design', 'shade', 'customer', 'quantity',
      'salesperson_id', 'salesperson_name', 'payment_status', 'scheduled_date',
      'status', 'created_by', 'created_at', 'accepted_at', 'delivered_at', 'reminder_sent',
    ],
  },
  Samples: {
    headers: [
      'sample_id', 'design', 'shade', 'sample_type', 'customer', 'quantity',
      'date_given', 'followup_date', 'status', 'updated_by',
      'created_at', 'updated_at', 'notes', 'reminder_sent',
    ],
  },
  CustomerFollowups: {
    headers: ['followup_id', 'customer', 'reason', 'followup_date', 'status', 'created_by', 'created_at', 'reminder_sent'],
  },
  CustomerNotes: {
    headers: ['note_id', 'customer', 'note', 'created_by', 'created_at'],
  },
  // WAU-2 — one row per design marked reconciled in a warehouse audit
  // (raw physical-count records; a reconciliation stays valid only while
  // current stock still equals the audited quantities).
  StockTakes: {
    // AUD-X2 — these MUST stay in step with stockTakesRepository.HEADERS.
    // The declaration stopped at 'audited_at' while the repository has
    // written 13 columns since WAU-3, so on a freshly bootstrapped sheet the
    // blind count itself (counted_bales/counted_bundles) landed under blank
    // header cells — the one number a stock audit exists to record, in an
    // unlabelled column. Appended at the end; no existing column moves.
    headers: ['stocktake_id', 'location', 'warehouse', 'design',
      'sheet_bales', 'sheet_bundles', 'sheet_yards',
      'result', 'auditor', 'audited_at',
      'counted_bales', 'counted_bundles', 'note'],
  },
  // INV-1a — one row per issued customer invoice (statement-style; line
  // items frozen as JSON at issue; token gates the /i/<token> web copy).
  // CUR-2 — the header list lives in invoicesRepository.HEADERS (its last
  // entry is the trailing `rate_multiplier` column W) so this bootstrap and
  // the repo's own ensureHeader can never disagree on the column count.
  Invoices: {
    headers: require('../repositories/invoicesRepository').HEADERS,
  },
  Receipts: {
    headers: [
      'receipt_id', 'customer', 'amount', 'bank_account',
      'uploaded_by_id', 'uploaded_by_name', 'telegram_file_id', 'file_type',
      'drive_file_id', 'drive_url', 'status', 'approved_by',
      'upload_date', 'created_at', 'notes',
    ],
  },
  ProductTypes: {
    headers: ['type_id', 'type_name', 'container_label', 'container_short', 'subunit_label', 'measure_unit', 'has_subunits', 'status'],
    seed: [
      ['fabric', 'Fabric Rolls', 'Bale', 'bls', 'Than', 'yards', 'yes', 'active'],
      ['garment', 'Garments', 'Box', 'box', 'Piece', 'pcs', 'yes', 'active'],
      ['innerwear', 'Innerwear', 'Carton', 'ctn', 'Dozen', 'pcs', 'yes', 'active'],
    ],
  },
  CatalogStock: {
    headers: ['Design', 'CatalogSize', 'Warehouse', 'TotalQty', 'InOfficeQty', 'WithCustomersQty', 'WithMarketersQty', 'UpdatedAt'],
  },
  CatalogLedger: {
    headers: ['LedgerId', 'Design', 'CatalogSize', 'Warehouse', 'Quantity', 'Action', 'RecipientType', 'RecipientName', 'Status', 'DateOut', 'DateReturned', 'RequestedBy', 'ApprovedBy', 'ApprovalRequestId', 'Notes', 'CreatedAt'],
  },
  // PAY-1 (owner, 14-Aug-2026) — money going OUT. Two raw records:
  // WHERE the business may send money (a payee account, dual-admin
  // approved before it can ever be picked), and the ledger of what was
  // asked for, approved, and actually transferred at the bank.
  PaymentAccounts: {
    headers: ['account_id', 'owner_name', 'owner_type', 'owner_telegram_id',
      'account_number', 'bank', 'status', 'registered_by',
      'approval_request_id', 'approved_by', 'created_at', 'notes'],
  },
  // PAY-2 (10-Sep-2026) — one source of truth for the column list (the
  // trailing entries are `reason`, column S, and since PAY-6 `paid_from`,
  // column T) so this bootstrap and the repo's own ensureHeader can never
  // disagree on the column count.
  PaymentRequests: {
    headers: require('../repositories/paymentRequestsRepository').HEADERS,
  },
  // LOC-1 (owner, 14-Aug-2026) — the register of PHYSICAL PLACES and the
  // city each sits in. Until now a warehouse was only a name on Inventory
  // rows: nothing recorded which location it belongs to, or whether it is a
  // warehouse or a (smaller, differently packaged) STORE. Annotation only —
  // names still come from Inventory + WAREHOUSE_LIST, and a place missing
  // here is bucketed as unassigned, never hidden.
  Locations: {
    headers: ['name', 'location', 'kind', 'status', 'notes', 'updated_by', 'updated_at'],
  },
  // SHP-1 — one GARMENT photo per (design, shade tab[, container]). Its own
  // master (not a DesignAssets column) so shade photos replace one at a time
  // and survive a page being replaced. Bytes live in Drive; the two Telegram
  // file_id columns are the send cache (same pattern as DesignAssets col I).
  DesignShadeAssets: {
    headers: require('../repositories/designShadeAssetsRepository').HEADERS,
  },
  Marketers: {
    headers: ['MarketerId', 'Name', 'Phone', 'Area', 'PersonPhotoFileId', 'PersonPhotoDriveId', 'CatalogPhotoFileId', 'CatalogPhotoDriveId', 'Status', 'ApprovedBy', 'ApprovalRequestId', 'Notes', 'CreatedAt'],
  },
  // MKT-2 — admin-controlled per-marketer design allocation. One row per
  // (marketer_id, design); allocated_qty is the bale quantity the admin has
  // released to that marketer. Powers the marketer's category-first
  // "My Products" view: only allocated designs (qty > 0) are visible.
  // A marketer×design allocation is a many-to-many fact — it cannot be
  // folded into Inventory (per-bale rows) or Users (one row per person)
  // without JSON blobs, so this is a genuinely necessary sheet.
  MarketerAllocations: {
    headers: ['marketer_id', 'marketer_name', 'design', 'allocated_qty', 'updated_by', 'updated_at', 'notes',
      // MYP-2 — shade-level allocation (end column).
      'shade'],
  },
  // BMV-1 (owner, 03-Aug-2026) — bale state history. The owner asked for
  // the transfer/received date to be filterable but explicitly refused new
  // Inventory columns ("don't add any unnecessary columns in inventory
  // sheet, but you can add in different sheet"), so the movement chain
  // lives here instead. One row per BALE per state change; `Current`
  // marks each bale's newest row, which makes "what is on the road and
  // since when" a one-filter answer. Append-only — rows are never deleted,
  // so the whole chain of every bale survives.
  BaleMovements: {
    headers: ['Timestamp', 'MovedOn', 'BaleNo', 'Design', 'Shade', 'Container',
      'Thans', 'FromState', 'ToState', 'Kind', 'Ref', 'User', 'Current'],
  },
  // P2 — Goods Receipt Note (GRN) header doc. Bales themselves go into the
  // Inventory sheet directly with grn_id back-pointer; this sheet groups
  // them per "delivery" for audit and supplier reconciliation.
  GoodsReceipts: {
    headers: [
      'grn_id', 'warehouse', 'supplier', 'supplier_id', 'po_id',
      'received_by', 'received_at', 'total_bales', 'total_yards',
      'photo_file_id', 'notes', 'status',
      // P2.5 — bulk-import provenance (CSV/XLSX). Empty for manual GRNs.
      'source', 'file_hash',
      // FILE-C1 — clickable Drive URL + readable Drive filename for any
      // non-manual receipt (bulk + photo OCR). Empty for interactive GRNs.
      'source_url', 'source_filename',
      // LANDED-COST C1 — landed-cost finalisation state. All 8 cols are
      // empty for a freshly-received GRN; populated when admin runs the
      // "Finalize Landed Cost" flow and the 2nd admin approves.
      //   lc_status: provisional | pending_approval | finalized
      //   lc_usd_per_yard: admin's USD-cost-per-yard input
      //   lc_charges_usd:  sum of ContainerCharges rows for this GRN
      //   lc_fx_rate:      FX rate locked from ForexRates at finalize time
      //   lc_ngn_per_yard: (usd_per_yard + charges_usd/total_yards) * fx_rate
      //   lc_finalized_at, lc_finalized_by, lc_request_id
      'lc_status', 'lc_usd_per_yard', 'lc_charges_usd', 'lc_fx_rate',
      'lc_ngn_per_yard', 'lc_finalized_at', 'lc_finalized_by', 'lc_request_id',
    ],
  },
  // P4 — Procurement Order header. Drafted before goods arrive; GRN flow
  // may optionally reference po_id so receipts auto-reconcile against the
  // PO's lines and advance its status.
  ProcurementOrders: {
    headers: [
      'po_id', 'supplier', 'supplier_id', 'expected_date', 'status',
      'created_by', 'created_at', 'updated_at', 'photo_file_id', 'notes',
    ],
  },
  ProcurementOrderLines: {
    headers: [
      'line_id', 'po_id', 'design', 'shade', 'qty_bales', 'qty_yards',
      'unit_price', 'received_bales', 'received_yards',
    ],
  },
  // USR-C2 — strangers who sent /start but aren't in the Users sheet yet.
  // Admin sees a notification with [Onboard] | [Ignore]; Onboard routes
  // into the dual-admin Add Employee flow (USR-C3).
  // IDR-1 (owner, 14-Aug-2026) — this sheet is also the TELEGRAM IDENTITY
  // REGISTER. The owner ruled that identity lives in ONE sheet and grows
  // by columns, never blobs, so J–N record what each account IS
  // (employee / customer / contact) instead of scattering a telegram_id
  // column across Customers, Contacts and Marketers. The width heal in
  // initialize() adds these to the live sheet on the next boot.
  PendingUsers: {
    headers: [
      'telegram_id', 'username', 'first_name', 'last_name',
      'arrived_at', 'status', 'last_notified_msg_id',
      'handled_by', 'handled_at',
      'link_type', 'link_id', 'link_name', 'linked_by', 'linked_at',
      'pinned_warehouse', // PIN-1 — admin warehouse override; blank = auto
    ],
  },
  // ATT-C1 — daily attendance log. One row per (date, telegram_id).
  // V1 stores only 'present' marks; missing rows imply not-yet-logged
  // (the C3 scheduler will later auto-stamp `not_logged` after the
  // configured cutoff so the next morning's report is clean).
  Attendance: {
    headers: [
      'date', 'telegram_id', 'employee_name', 'status',
      'location', 'logged_at', 'logged_via', 'marked_by', 'reason',
      // ATT-C4 verification (owner 19-Jul): shared GPS point, distance to
      // the location's anchor, and the check-in photo (+hash for same-day
      // duplicate detection). Appended at the end per sheet rules.
      'geo', 'distance_m', 'photo_file_id', 'photo_sha256',
    ],
  },
  // TG-INT 1.4 — manual FX rates entered by admin/finance. The forex
  // adapter's `manual` provider reads from this sheet: most recent
  // entry on/before the queried date wins. API providers (when wired)
  // can write back here too so we get a unified rate history.
  ForexRates: {
    headers: ['date', 'base', 'quote', 'rate', 'source', 'entered_by', 'entered_at', 'notes'],
  },
  // TG-INT 1.3 — courier tracking events. One row per status update.
  // Multiple rows per tracking_number form a chronological trail.
  // TG-INT 1.2 — raw bank-feed transactions before reconciliation.
  // Reconciler reads here, writes the match into Ledger_Entries.
  // TG-INT 1.1 — WhatsApp message templates registered with the
  // provider. Admin maintains this; bot uses it to know which template
  // names + variables are available for outbound.
  WhatsAppTemplates: {
    headers: ['template_id', 'name', 'language', 'category', 'body', 'variables', 'status', 'updated_at'],
  },
  // TG-INT 1.1 — outbound message log (one row per send attempt).
  // Reconciles to provider delivery webhooks when those land.
  WhatsAppOutbound: {
    headers: [
      'send_id', 'recipient_phone', 'template_name', 'variables_json',
      'status', 'provider', 'provider_message_id', 'cost_usd',
      'sent_at', 'delivered_at', 'error',
    ],
  },
  // LANDED-COST C1 — editable catalogue of import-charge types. Admin /
  // finance can add new types over time (Demurrage, Customs Duty, etc.)
  // without a code change. Seeded with the 7 common types named in the
  // owner brief (2026-05-21).
  LandedCostTypes: {
    headers: ['type_id', 'type_name', 'active', 'created_at', 'created_by', 'notes'],
    seed: [
      ['LCT-001', 'Container Clearance', 'TRUE', '', 'system', 'Port + handling fees'],
      ['LCT-002', 'Clearing Agent',      'TRUE', '', 'system', 'Customs broker / agent commission'],
      ['LCT-003', 'Logistics',           'TRUE', '', 'system', 'Port → warehouse transport'],
      ['LCT-004', 'Demurrage',           'TRUE', '', 'system', 'Container storage past free days'],
      ['LCT-005', 'Insurance',           'TRUE', '', 'system', 'Marine + transit cover'],
      ['LCT-006', 'Customs Duty',        'TRUE', '', 'system', 'Government import duty'],
      ['LCT-007', 'Bank Transfer Fee',   'TRUE', '', 'system', 'Foreign-wire / TT cost'],
    ],
  },
  // LANDED-COST C1 — itemised charges per GRN. The "Finalize Landed
  // Cost" flow appends one row per charge entered by the admin. The
  // sum is then allocated PER YARD across the GRN's bales.
  ContainerCharges: {
    headers: [
      'charge_id', 'grn_id', 'type_id', 'type_name',
      'amount_usd', 'entered_by', 'entered_at', 'notes',
    ],
  },
  // BUNDLE-SALE C1 — lookup table for colour-name → display-emoji and the
  // supplier's COLOUR NO (printed on each bale tag). Admin can append rows
  // over time without a code change. Bot falls back to a generic chip
  // when a shade isn't in the table.
  Shades: {
    headers: ['shade_id', 'shade_name', 'display_emoji', 'supplier_colour_no', 'active', 'aliases', 'created_at', 'notes'],
    seed: [
      ['SHD-001', 'Red',    '🔴', '', 'TRUE', 'red,crimson,maroon',  '', ''],
      ['SHD-002', 'Green',  '🟢', '', 'TRUE', 'green,olive,emerald', '', ''],
      ['SHD-003', 'Blue',   '🔵', '', 'TRUE', 'blue,navy,royal',     '', ''],
      ['SHD-004', 'Yellow', '🟡', '', 'TRUE', 'yellow,gold',         '', ''],
      ['SHD-005', 'Purple', '🟣', '', 'TRUE', 'purple,wine,violet',  '', ''],
      ['SHD-006', 'Orange', '🟠', '', 'TRUE', 'orange,peach',        '', ''],
      ['SHD-007', 'White',  '⚪', '', 'TRUE', 'white,cream,off-white','', ''],
      ['SHD-008', 'Black',  '⚫', '', 'TRUE', 'black,jet,blk',       '', ''],
      ['SHD-009', 'Brown',  '🟤', '', 'TRUE', 'brown,coffee,khaki',  '', ''],
      ['SHD-010', 'Pink',   '🌸', '', 'TRUE', 'pink,rose,fuchsia',   '', ''],
    ],
  },
  // BR-OPS C1 — single umbrella sheet for the branch managers' daily
  // routine (Abdul / Muhammad). Polymorphic via `kind`: daily_open,
  // camera_check, opening_cash, expense, sample_issued, receipt_logged,
  // customer_registered, marketer_registered, day_close. Detailed
  // entities (samples, receipts, customers, marketers) stay in their
  // own sheets — this sheet only stores pointers (ref_id) so the
  // daily timeline view + weekly finance roll-up read ONE place.
  // Adding a new daily-routine item later = new kind value, no new sheet.
  BranchOpsLog: {
    headers: [
      'op_id', 'date', 'branch', 'manager_id', 'manager_name',
      'kind', 'subject', 'amount', 'ref_id', 'photo_url',
      'status', 'approval_request_id', 'notes',
      'created_at', 'updated_at',
    ],
  },
  // TAG-1 — a snapshot of the sent shop tags, rewritten whole from the database
  // (shopTagSheet). The bot never reads it as data, and it holds no position.
  ShopTags: { headers: require('./shopTagSheet').HEADERS },
};

const AUDIT_EXTENDED_HEADERS = ['Module', 'ReferenceId'];

let schemaCache = null;

/**
 * SHEET-FIX-1 — label the columns a sheet WRITES but does not NAME.
 *
 * Append-only and prefix-guarded; see the call site for why this exists.
 * Never throws: a heal failure must not stop the bot from booting.
 *
 * @param {string} name    sheet/tab name
 * @param {string[]} want  the full header row the code writes
 */
async function healHeaderWidth(name, want) {
  if (!Array.isArray(want) || !want.length) return;
  try {
    const read = await sheets.readRange(name, `A1:${colLetter(want.length)}1`);
    const have = ((read && read[0]) || []).map((v) => String(v ?? '').trim());
    while (have.length && !have[have.length - 1]) have.pop();

    // An empty read is a FAILED read, not "no columns yet" (INV-HDR2):
    // treating it as empty would write the header from column A over
    // live data. The sheet exists — that is why we are here.
    if (!have.length) {
      logger.warn(`SchemaMapper: "${name}" header row read back empty — skipping width heal rather than writing over column A`);
      return;
    }
    if (have.length >= want.length) return;

    // Only ever ADD names past the end. If what is there disagrees with
    // what the code expects, a human reordered or renamed something and
    // this must not "correct" it (owner rule: never rename a column).
    const at = have.findIndex((h, i) => h !== want[i]);
    if (at !== -1) {
      logger.warn(`SchemaMapper: "${name}" header differs from the code's at column ${colLetter(at + 1)} ("${have[at]}" vs "${want[at]}") — left alone, needs a human look`);
      return;
    }

    const missing = want.slice(have.length);
    await sheets.updateRange(
      name,
      `${colLetter(have.length + 1)}1:${colLetter(want.length)}1`,
      [missing],
    );
    logger.info(`SchemaMapper: labelled ${missing.length} unnamed column(s) on "${name}" (${missing.join(', ')})`);
  } catch (e) {
    logger.warn(`SchemaMapper: could not heal "${name}" header width — ${e.message}`);
  }
}

/**
 * FIX-BOOTTAB (01-Jan-2027) — one missing tab. server.js starts every scheduler of the bot AFTER
 * initialize(): a tab that could not be created threw here, and until the next restart no reminder,
 * no digest and no nightly check ran. Google can also answer an error to a request that landed
 * (the client sends it again and is told the tab exists): the tab is there then. A tab that is
 * really not there is logged as an error, the start goes on, and the next start tries again.
 */
async function createSheet(name, def) {
  try {
    try {
      await sheets.addSheet(name);
    } catch (e) {
      const now = await sheets.getSheetNames();
      if (!now.includes(name)) throw e;
      logger.warn(`SchemaMapper: "${name}" was created although the answer was an error — ${e.message}`);
    }
    await sheets.updateRange(name, `A1:${colLetter(def.headers.length)}1`, [def.headers]);
    if (def.seed && def.seed.length) {
      await sheets.appendRows(name, def.seed);
      logger.info(`SchemaMapper: seeded ${def.seed.length} default rows into "${name}"`);
    }
  } catch (e) {
    logger.error(`SchemaMapper: sheet "${name}" could not be created, the start goes on without it — ${e.message}`);
  }
}

async function initialize() {
  logger.info('SchemaMapper: detecting existing sheets...');
  const existing = await sheets.getSheetNames();
  logger.info(`SchemaMapper: found sheets: ${existing.join(', ')}`);

  for (const [name, def] of Object.entries(REQUIRED_SHEETS)) {
    if (existing.includes(name)) {
      logger.info(`SchemaMapper: sheet "${name}" exists — reusing`);
    } else {
      logger.info(`SchemaMapper: creating sheet "${name}"`);
      await createSheet(name, def);
    }
  }

  // ── SHEET-FIX-1 (owner audit, 14-Aug-2026) — heal header WIDTH ────────
  //
  // Headers are written ONCE, at sheet creation. A sheet that already
  // existed keeps its original header row forever, so every column a later
  // feature added (CNET-1a's whatsapp…updated_at, CUS-1's aliases, the
  // ledger's customer_id) has been landing under a BLANK header. The
  // owner's full-workbook export showed the damage: Contacts 7 headers
  // over 12-wide data, Customers 12 over 13, Ledger_Entries 10 over 11.
  //
  // That gap is not cosmetic — it is what fed the Contacts staircase.
  // `values.append` detects a table, and a header narrower than the data
  // leaves a hole for detection to latch onto, so appends walked right
  // until four contacts sat outside the range every reader scans.
  //
  // Until now each instance was patched by hand-writing another block
  // below (Transactions, Users, Departments, Tasks, StockTakes, Inventory,
  // all after a bug). This loop is the general rule those blocks were
  // approximating, so the next added column heals itself.
  //
  // Three guards, each earned:
  //   - an EMPTY header read is a failed read, never "no columns" — the
  //     INV-HDR2 lesson: writing from column 1 would overwrite PackageNo;
  //   - APPEND-ONLY past the existing width. No cell that already has a
  //     name is ever rewritten (owner rule: never rename a column);
  //   - the existing header must be a strict PREFIX of the expected one.
  //     Anything else means a human reordered or renamed columns, and the
  //     sheet is left alone with a warning rather than "corrected".
  for (const [name, def] of Object.entries(REQUIRED_SHEETS)) {
    if (!existing.includes(name)) continue;
    await healHeaderWidth(name, def.headers);
  }
  // Repo-owned sheets that schemaMapper does not create still drift the
  // same way. Transactions carries CUS-1's `customer_id` in an unnamed
  // column S today (18 named headers, 19 written values).
  if (existing.includes('Transactions')) {
    await healHeaderWidth('Transactions', require('../repositories/transactionsRepository').HEADERS);
  }

  // Extend Transactions sheet with sale detail columns if missing
  if (existing.includes('Transactions')) {
    try {
      const txnHeader = await sheets.readRange('Transactions', 'A1:Q1');
      const h = txnHeader[0] || [];
      if (h.length < 15 && !h.includes('SalesDate')) {
        const extCols = ['SalesDate', 'Warehouse', 'CustomerName', 'SalesPerson', 'PaymentMode', 'SaleRefId'];
        const nextCol = colLetter(h.length + 1);
        const endCol = colLetter(h.length + extCols.length);
        await sheets.updateRange('Transactions', `${nextCol}1:${endCol}1`, [extCols]);
        logger.info('SchemaMapper: extended Transactions with sale detail columns');
      }
      if (h.length < 17 && !h.includes('PricePerYard')) {
        const nextCol = colLetter(h.length + 1);
        const endCol = colLetter(h.length + 2);
        await sheets.updateRange('Transactions', `${nextCol}1:${endCol}1`, [['PricePerYard', 'AmountPaid']]);
        logger.info('SchemaMapper: extended Transactions with PricePerYard, AmountPaid');
      }
    } catch (e) {
      logger.warn('SchemaMapper: could not extend Transactions —', e.message);
    }
  }

  if (existing.includes('Users')) {
    try {
      let userHeader = await sheets.readRange('Users', 'A1:Z1');
      let h = userHeader[0] || [];
      if (!h.includes('department')) {
        const nextCol = colLetter(h.length + 1);
        const endCol = colLetter(h.length + 2);
        await sheets.updateRange('Users', `${nextCol}1:${endCol}1`, [['department', 'warehouses']]);
        logger.info('SchemaMapper: extended Users with department, warehouses columns');
        userHeader = await sheets.readRange('Users', 'A1:Z1');
        h = userHeader[0] || [];
      }
      if (!h.includes('manages')) {
        const nextCol = colLetter(h.length + 1);
        await sheets.updateRange('Users', `${nextCol}1:${nextCol}1`, [['manages']]);
        logger.info('SchemaMapper: extended Users with manages column (TG-7.5)');
        userHeader = await sheets.readRange('Users', 'A1:Z1');
        h = userHeader[0] || [];
      }
      // T2 — per-user opt-in/out toggles for the Admin Activity Feed.
      if (!h.includes('notification_prefs')) {
        const nextCol = colLetter(h.length + 1);
        await sheets.updateRange('Users', `${nextCol}1:${nextCol}1`, [['notification_prefs']]);
        logger.info('SchemaMapper: extended Users with notification_prefs column (T2)');
        userHeader = await sheets.readRange('Users', 'A1:Z1');
        h = userHeader[0] || [];
      }
      // SSA-1 — the places whose sales a person may see (admin-granted).
      if (!h.includes('store_sales_places')) {
        const nextCol = colLetter(h.length + 1);
        await sheets.updateRange('Users', `${nextCol}1:${nextCol}1`, [['store_sales_places']]);
        logger.info('SchemaMapper: extended Users with store_sales_places column (SSA-1)');
      }
    } catch (e) {
      logger.warn('SchemaMapper: could not extend Users —', e.message);
    }
  }

  if (existing.includes('Departments')) {
    try {
      let deptHeader = await sheets.readRange('Departments', 'A1:Z1');
      let h = deptHeader[0] || [];
      if (!h.includes('parent_department')) {
        const nextCol = colLetter(h.length + 1);
        await sheets.updateRange('Departments', `${nextCol}1:${nextCol}1`, [['parent_department']]);
        logger.info('SchemaMapper: extended Departments with parent_department (TG-7.5)');
        deptHeader = await sheets.readRange('Departments', 'A1:Z1');
        h = deptHeader[0] || [];
      }
      // MG-1: marketing-group warehouses column (CSV of warehouse names).
      if (!h.includes('warehouses')) {
        const nextCol = colLetter(h.length + 1);
        await sheets.updateRange('Departments', `${nextCol}1:${nextCol}1`, [['warehouses']]);
        logger.info('SchemaMapper: extended Departments with warehouses (MG-1)');
      }
    } catch (e) {
      logger.warn('SchemaMapper: could not extend Departments —', e.message);
    }
  }

  // TG-7.5 Phase C: extend pre-existing Tasks sheet with the new
  // negotiation + timestamp columns. New deployments get the full
  // header via REQUIRED_SHEETS above; this branch is only hit when
  // the sheet already existed with the legacy 9-column header.
  if (existing.includes('Tasks')) {
    try {
      // TRM-1 (27-Aug-2026) — this list used to be the TG-7.5 columns
      // hardcoded, so every column added AFTER that (PTK-1 source_file_id,
      // TRM-1 auto_remind) landed on an existing sheet under a BLANK header
      // cell: exactly the AUD-X2 bug called out on StockTakes above. Deriving
      // it from the declared header means the next column is labelled too,
      // without anyone remembering to edit this line.
      const TASK_NEW_COLS = REQUIRED_SHEETS.Tasks.headers.slice();
      const taskHeader = await sheets.readRange('Tasks', 'A1:Z1');
      const h = taskHeader[0] || [];
      const missing = TASK_NEW_COLS.filter((c) => !h.includes(c));
      if (missing.length) {
        const startCol = colLetter(h.length + 1);
        const endCol = colLetter(h.length + missing.length);
        await sheets.updateRange('Tasks', `${startCol}1:${endCol}1`, [missing]);
        logger.info(`SchemaMapper: extended Tasks with ${missing.length} column(s) (${missing.join(', ')})`);
      }
    } catch (e) {
      logger.warn('SchemaMapper: could not extend Tasks —', e.message);
    }
  }

  // AUD-X2 — label the blind-count columns on an already-created StockTakes
  // sheet. WAU-3 grew the repository to 13 columns but left this bootstrap
  // at 10, and an existing sheet is only ever "reused" (headers are written
  // at creation time), so counted_bales/counted_bundles/note have been
  // landing under BLANK headers — the physical count a stock audit exists to
  // record, in an unnamed column.
  //
  // Deliberately narrow: it extends ONLY the pristine 10-column shape this
  // bug produces, and only past the existing header length. Row 1 only; no
  // data row is touched, and nothing here can reach any other sheet.
  if (existing.includes('StockTakes')) {
    try {
      const ST_COUNT_COLS = ['counted_bales', 'counted_bundles', 'note'];
      const stHeader = await sheets.readRange('StockTakes', 'A1:M1');
      const h = stHeader[0] || [];
      const missing = ST_COUNT_COLS.filter((c) => !h.includes(c));
      if (h.length === 10 && missing.length === ST_COUNT_COLS.length) {
        await sheets.updateRange('StockTakes', 'K1:M1', [ST_COUNT_COLS]);
        logger.info('SchemaMapper: labelled StockTakes blind-count columns (counted_bales, counted_bundles, note)');
      } else if (missing.length) {
        logger.warn(`SchemaMapper: StockTakes header is ${h.length} cols and missing ${missing.join(', ')} — left alone, needs a human look`);
      }
    } catch (e) {
      logger.warn('SchemaMapper: could not label StockTakes count columns —', e.message);
    }
  }

  if (existing.includes('Inventory')) {
    try {
      let invHeader = await sheets.readRange('Inventory', 'A1:Z1');
      let h = invHeader[0] || [];
      // INV-HDR2 — every column letter below is derived from h.length, so an
      // empty read does not mean "no columns yet", it means the next write
      // lands on A1 and overwrites PackageNo (and the five headers after it).
      // The sheet exists and is non-empty — that is why we are in this branch
      // — so an empty header row is a failed read, not a fact. Stand down.
      if (!h.length) {
        logger.warn('SchemaMapper: Inventory header read came back empty — skipping column extension rather than writing over A1');
        throw new Error('empty Inventory header read');
      }
      if (!h.includes('ProductType')) {
        const nextCol = colLetter(h.length + 1);
        await sheets.updateRange('Inventory', `${nextCol}1:${nextCol}1`, [['ProductType']]);
        logger.info('SchemaMapper: extended Inventory with ProductType column');
        invHeader = await sheets.readRange('Inventory', 'A1:Z1');
        h = invHeader[0] || [];
      }
      // P1 — composite-key foundation: bale_uid + addedAt + grn_id columns.
      // Existing rows are left empty; inventoryRepository.parseRow injects a
      // synthetic BAL-LEGACY-<rowIndex> bale_uid at read time, and
      // backfillLegacyBales() may be invoked to persist them in a single
      // batch when the operator is ready.
      // BUNDLE-SALE C1 — added optional `bin_location` so the bundle picker
      // can show "Bale 6035 · shelf K-3" alongside the than chips. Empty
      // for warehouses that don't track shelves; cheap to add.
      // ARRIVAL-BATCH C1 — added `arrival_batch` (e.g. "Mar26") so the
      // Supply/Bundle pickers can offer a "Select Container" step. Existing
      // rows stay empty until the one-time backfill stamps them "Mar26".
      // DCAT-1 — added `design_category` (Cashmere / Chinos / Gaberdine /
      // Senator / TR / …), stamped per DESIGN by the dual-admin Set Design
      // Category flow. Owner chose an Inventory column over a new sheet.
      const INV_NEW_COLS = ['bale_uid', 'addedAt', 'grn_id', 'bin_location', 'arrival_batch', 'design_category'];
      const missingInv = INV_NEW_COLS.filter((c) => !h.includes(c));
      if (missingInv.length) {
        const startCol = colLetter(h.length + 1);
        const endCol = colLetter(h.length + missingInv.length);
        await sheets.updateRange('Inventory', `${startCol}1:${endCol}1`, [missingInv]);
        logger.info(`SchemaMapper: extended Inventory with ${missingInv.length} P1 columns (${missingInv.join(', ')})`);
      }
    } catch (e) {
      logger.warn('SchemaMapper: could not extend Inventory —', e.message);
    }
  }

  // P2.5 — extend existing GoodsReceipts sheets with source + file_hash so
  // deployments created before Bulk Receive land can read/write bulk-import
  // rows without losing data. New deployments get them via REQUIRED_SHEETS.
  if (existing.includes('GoodsReceipts')) {
    try {
      const grnHeader = await sheets.readRange('GoodsReceipts', 'A1:Z1');
      const h = grnHeader[0] || [];
      // P2.5 added source + file_hash; FILE-C1 added source_url +
      // source_filename; LANDED-COST C1 added 8 landed-cost finalisation
      // columns. All three migrations run idempotently here — the
      // filter only appends columns the deployed sheet is missing.
      const GRN_NEW_COLS = [
        'source', 'file_hash', 'source_url', 'source_filename',
        'lc_status', 'lc_usd_per_yard', 'lc_charges_usd', 'lc_fx_rate',
        'lc_ngn_per_yard', 'lc_finalized_at', 'lc_finalized_by', 'lc_request_id',
      ];
      const missingGrn = GRN_NEW_COLS.filter((c) => !h.includes(c));
      if (missingGrn.length) {
        const startCol = colLetter(h.length + 1);
        const endCol = colLetter(h.length + missingGrn.length);
        await sheets.updateRange('GoodsReceipts', `${startCol}1:${endCol}1`, [missingGrn]);
        logger.info(`SchemaMapper: extended GoodsReceipts with ${missingGrn.length} column(s) (${missingGrn.join(', ')})`);
      }
    } catch (e) {
      logger.warn('SchemaMapper: could not extend GoodsReceipts —', e.message);
    }
  }

  // Seed BANK_LIST in Settings if not present
  if (existing.includes('Settings')) {
    try {
      const settingsRepo = require('../repositories/settingsRepository');
      // FIX-SETLIST — strict: a failed read seeds nothing (it would replace the list).
      const all = await settingsRepo.getAllStrict();
      if (!all.BANK_LIST) {
        await settingsRepo.set('BANK_LIST', 'GTBank,Zenith,FirstBank,Access,UBA');
        logger.info('SchemaMapper: seeded default BANK_LIST in Settings');
      }
    } catch (e) {
      logger.warn('SchemaMapper: could not seed BANK_LIST —', e.message);
    }
  }

  if (existing.includes('AuditLog')) {
    try {
      const headerRow = await sheets.readRange('AuditLog', 'A1:F1');
      const h = headerRow[0] || [];
      if (!h.includes('Module')) {
        const nextCol = colLetter(h.length);
        const endCol = colLetter(h.length + AUDIT_EXTENDED_HEADERS.length - 1);
        await sheets.updateRange('AuditLog', `${nextCol}1:${endCol}1`, [AUDIT_EXTENDED_HEADERS]);
        logger.info('SchemaMapper: extended AuditLog with Module, ReferenceId columns');
      }
    } catch (e) {
      logger.warn('SchemaMapper: could not extend AuditLog —', e.message);
    }
  }

  schemaCache = { existing, initialized: true };
  logger.info('SchemaMapper: initialization complete');
  return schemaCache;
}

const { columnLetter: colLetter } = require('../repositories/sheetsClient');

function getCache() { return schemaCache; }

module.exports = { initialize, getCache, REQUIRED_SHEETS };
