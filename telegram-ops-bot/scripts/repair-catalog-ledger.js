#!/usr/bin/env node
'use strict';

/**
 * FIX-CATLEDGER — fill in the CatalogLedger rows that were written without
 * their id, size, recipient and date (every catalogue supply or loan
 * approved before the fix of 04-Dec-2026).
 *
 * What was wrong: the approval executor handed the ledger row over in one
 * spelling and the sheet writer read another, so the row landed as
 *
 *   LedgerId ''  ·  Design 77019  ·  CatalogSize ''  ·  Warehouse IDUMOTA
 *   Quantity 2   ·  Action supply ·  RecipientType '' · RecipientName ''
 *   Status active · DateOut ''    ·  … ·  CreatedAt 2026-07-15T10:00:00Z
 *
 * The bot reads only rows that carry an id, so it could not say who held a
 * catalogue, and ↩️ Return Catalog had nothing to offer. The REQUEST that
 * was approved still names everything; this script copies it back.
 *
 * How a blank row finds its request: same design, same place, same
 * quantity, same kind (supply / loan), approved within five minutes of the
 * row's own CreatedAt, and not already answered by another ledger row. A
 * request is used for one row only.
 *
 * What it writes, for each matched row and nothing else: LedgerId (a new
 * id), CatalogSize, RecipientType, RecipientName, DateOut (the day of
 * approval), RequestedBy, ApprovedBy, ApprovalRequestId. Design, place,
 * quantity, action, status, notes and CreatedAt are not touched. No row is
 * added, deleted or moved.
 *
 * What it never touches: a row that already has an id; a blank row with no
 * request to match (listed for you to look at).
 *
 * SAFETY: dry run by default — it reads both sheets, prints what it would
 * write and writes nothing. Only --commit writes.
 *
 *   node scripts/repair-catalog-ledger.js            # list only
 *   node scripts/repair-catalog-ledger.js --commit   # fill the rows in
 */

const path = require('path');
require('dotenv').config({ path: path.join(__dirname, '..', '.env') });

const MATCH_WINDOW_MS = 5 * 60 * 1000;
const KIND = { catalog_supply: 'supply', catalog_loan: 'loan' };

const text = (v) => String(v == null ? '' : v).trim();
const lower = (v) => text(v).toLowerCase();
const time = (v) => { const t = Date.parse(text(v)); return Number.isFinite(t) ? t : NaN; };

/**
 * Decide what the repair would write. Pure — exported so the matching rules
 * are pinned without a sheet.
 *
 * @param {{ledgerRows: Array<Array>, decided: Array<object>, mintId: () => string}} args
 *   ledgerRows: the raw CatalogLedger rows A2:P (arrays), in sheet order
 *   decided: approvalQueueRepository.getResolved() shape
 * @returns {{fill: Array<{rowIndex: number, cells: object, request: object, row: Array}>,
 *            unmatched: Array<{rowIndex: number, row: Array, why: string}>}}
 */
function planRepair({ ledgerRows, decided, mintId }) {
  const answered = new Set();
  for (const r of ledgerRows || []) {
    if (text(r && r[0]) && text(r[13])) answered.add(text(r[13]));
  }
  const pool = [];
  for (const q of decided || []) {
    if (!q || lower(q.status) !== 'approved') continue;
    const aj = q.actionJSON || {};
    const kind = KIND[lower(aj.action)];
    if (!kind || answered.has(text(q.requestId))) continue;
    if (!text(aj.design) || !text(aj.recipientName)) continue;
    pool.push({
      q, kind, used: false,
      design: lower(aj.design), place: lower(aj.warehouse), qty: parseInt(aj.quantity, 10) || 1,
      at: time(q.resolvedAt),
    });
  }
  const fill = [];
  const unmatched = [];
  (ledgerRows || []).forEach((row, i) => {
    const r = row || [];
    const rowIndex = i + 2;
    if (text(r[0])) return; // has an id: never touched
    if (!text(r[1])) return; // an empty line
    const kind = lower(r[5]);
    if (kind !== 'supply' && kind !== 'loan') {
      unmatched.push({ rowIndex, row: r, why: `the action is "${text(r[5]) || '(blank)'}", not a supply or a loan` });
      return;
    }
    const at = time(r[15]);
    const want = { design: lower(r[1]), place: lower(r[3]), qty: Number(r[4]) || 0 };
    const same = pool.filter((p) => !p.used && p.kind === kind
      && p.design === want.design && p.place === want.place && p.qty === want.qty);
    const near = same
      .filter((p) => Number.isFinite(at) && Number.isFinite(p.at) && Math.abs(p.at - at) <= MATCH_WINDOW_MS)
      .sort((a, b) => Math.abs(a.at - at) - Math.abs(b.at - at));
    if (!near.length) {
      unmatched.push({
        rowIndex, row: r,
        why: same.length
          ? `${same.length} approved request(s) fit the design, place and quantity, but none was approved within five minutes of this row`
          : 'no approved request fits the design, place and quantity',
      });
      return;
    }
    const hit = near[0];
    hit.used = true;
    const aj = hit.q.actionJSON;
    fill.push({
      rowIndex, row: r, request: hit.q,
      cells: {
        ledger_id: mintId(),
        catalog_size: text(aj.catalogSize),
        recipient_type: kind === 'loan' ? 'marketer' : 'customer',
        recipient_name: text(aj.recipientName),
        date_out: text(hit.q.resolvedAt),
        requested_by: text(hit.q.user),
        approved_by: text(hit.q.approver),
        approval_request_id: text(hit.q.requestId),
      },
    });
  });
  return { fill, unmatched };
}

/** The cell writes of one planned row (columns A, C, G, H, J, L, M, N). */
function writesFor(item) {
  const n = item.rowIndex;
  const c = item.cells;
  return [
    { range: `A${n}`, values: [[c.ledger_id]] },
    { range: `C${n}`, values: [[c.catalog_size]] },
    { range: `G${n}:H${n}`, values: [[c.recipient_type, c.recipient_name]] },
    { range: `J${n}`, values: [[c.date_out]] },
    { range: `L${n}:N${n}`, values: [[c.requested_by, c.approved_by, c.approval_request_id]] },
  ];
}

async function main() {
  const commit = process.argv.includes('--commit');
  const sheets = require('../src/repositories/sheetsClient');
  const ledgerRepo = require('../src/repositories/catalogLedgerRepository');
  const approvalQueueRepository = require('../src/repositories/approvalQueueRepository');

  const ledgerRows = await sheets.readRange(ledgerRepo.SHEET, 'A2:P');
  const decided = await approvalQueueRepository.getResolved();
  const { fill, unmatched } = planRepair({ ledgerRows, decided, mintId: ledgerRepo._internals.mintId });

  const blank = fill.length + unmatched.length;
  console.log(`CatalogLedger: ${ledgerRows.length} row(s); ${blank} without an id.`);
  console.log(`\nWould fill in ${fill.length} row(s):`);
  for (const f of fill) {
    const c = f.cells;
    console.log(`  row ${f.rowIndex}: ${text(f.row[1])} ×${text(f.row[4])} at ${text(f.row[3])} (${text(f.row[5])})`
      + ` -> ${c.recipient_type} ${c.recipient_name}, size ${c.catalog_size || '(none)'}, out ${c.date_out.slice(0, 10)}, request ${c.approval_request_id}`);
  }
  if (unmatched.length) {
    console.log(`\nLeft as they are, ${unmatched.length} row(s) — look at these by hand:`);
    for (const u of unmatched) {
      console.log(`  row ${u.rowIndex}: ${text(u.row[1])} ×${text(u.row[4])} at ${text(u.row[3])} (${text(u.row[5]) || 'no action'}, ${text(u.row[15]).slice(0, 10) || 'no date'}): ${u.why}`);
    }
  }
  if (!commit) {
    console.log('\nDry run: nothing was written. Run again with --commit to fill the rows in.');
    return;
  }
  if (!fill.length) { console.log('\nNothing to write.'); return; }
  // One batch: either every cell lands or the call fails as a whole.
  await sheets.batchUpdateRanges(ledgerRepo.SHEET, fill.flatMap(writesFor));
  console.log(`\nDone: ${fill.length} row(s) filled in. Open 📊 Catalog Tracker → By Customer to check.`);
}

if (require.main === module) {
  main().catch((e) => { console.error(`FAILED: ${e.message}`); process.exit(1); });
}

module.exports = { planRepair, writesFor, MATCH_WINDOW_MS };
