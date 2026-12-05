#!/usr/bin/env node
'use strict';

/**
 * FIX-CATSTOCK — list the catalogue stock that 🗂 Manage Catalog Stock was
 * given and never saved (every "➕ Add Catalog Stock" for a design + size +
 * place that had no row yet, before the fix of 04-Dec-2026).
 *
 * What was wrong: the tool handed a new row over in one spelling and the
 * sheet writer read another, so the row landed as
 *
 *   Design 77019 · CatalogSize '' · Warehouse IDUMOTA · 0 · 0 · 0 · 0
 *
 * while the admin was told "Added: 5 · New in-office total: 5". The size
 * and the quantity are in no sheet: they cannot be put back by a script.
 * This lists each such row with the day it was written, so the stock can be
 * entered again (📥 Catalogue Entry, or 🗂 Manage Catalog Stock).
 *
 * READ-ONLY: it reads the CatalogStock sheet and writes nothing. The rows
 * it lists are harmless and may be deleted by hand once the stock is
 * entered again; the bot does not show them on the catalogue list.
 *
 *   node scripts/list-unsaved-catalog-stock.js
 */

const path = require('path');
require('dotenv').config({ path: path.join(__dirname, '..', '.env') });

const text = (v) => String(v == null ? '' : v).trim();
const zero = (v) => !(parseFloat(v) > 0);

/**
 * The rows the fault left behind. Pure, so the rule is pinned without a sheet.
 * @param {Array<Array>} rows raw CatalogStock rows A2:H, in sheet order
 * @returns {Array<{rowIndex: number, design: string, place: string, day: string}>}
 */
function unsaved(rows) {
  const out = [];
  (rows || []).forEach((r, i) => {
    const design = text(r && r[0]);
    if (!design) return;
    if (text(r[1])) return; // a row with a size is a real catalogue
    if (!zero(r[3]) || !zero(r[4]) || !zero(r[5]) || !zero(r[6])) return; // something is on it: look at it by hand, not here
    out.push({ rowIndex: i + 2, design, place: text(r[2]), day: text(r[7]).slice(0, 10) });
  });
  return out;
}

async function main() {
  const sheets = require('../src/repositories/sheetsClient');
  const repo = require('../src/repositories/catalogStockRepository');
  const rows = await sheets.readRange(repo.SHEET, 'A2:H');
  const list = unsaved(rows);
  console.log(`CatalogStock: ${rows.length} row(s); ${list.length} written with no size and no quantity.`);
  if (!list.length) { console.log('Nothing was lost.'); return; }
  console.log('\nEnter this stock again (the size and the quantity typed then were not saved):');
  for (const u of list) console.log(`  row ${u.rowIndex}: design ${u.design} at ${u.place || '(no place)'}${u.day ? `, added ${u.day}` : ''}`);
  console.log('\nNothing was written. Once the stock is entered again, these rows may be deleted by hand.');
}

if (require.main === module) {
  main().catch((e) => { console.error(`FAILED: ${e.message}`); process.exit(1); });
}

module.exports = { unsaved };
