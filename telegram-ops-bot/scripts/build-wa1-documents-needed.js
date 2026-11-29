#!/usr/bin/env node
'use strict';

/**
 * WA-1 — rebuild docs/WA-1_DOCUMENTS_NEEDED.pdf from its HTML source.
 *
 * The page is the list of company papers the owner forwards to whoever holds
 * them, for Meta's business verification. Edit the .html, then run:
 *
 *   node scripts/build-wa1-documents-needed.js
 *
 * It needs Playwright with a Chromium it can launch (present in the cloud
 * sessions; not a dependency of the bot). No network, no credentials.
 * The scale keeps the list on one A4 sheet; the script fails if it spills.
 */

const path = require('path');
const fs = require('fs');

const HTML = path.resolve(__dirname, '..', 'docs', 'WA-1_DOCUMENTS_NEEDED.html');
const PDF = path.resolve(__dirname, '..', 'docs', 'WA-1_DOCUMENTS_NEEDED.pdf');
const SCALE = 0.94;

async function main() {
  let chromium;
  try { ({ chromium } = require('playwright')); } catch (_) {
    console.error('Playwright is not available here. Run this in a cloud session, or print the .html to PDF from a browser at 94% scale.');
    process.exit(2);
  }
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    await page.goto(`file://${HTML}`);
    await page.pdf({ path: PDF, format: 'A4', printBackground: true, preferCSSPageSize: true, scale: SCALE });
  } finally {
    await browser.close();
  }
  // One sheet is the point of the page: count the page objects in the file.
  const pages = (fs.readFileSync(PDF, 'latin1').match(/\/Type\s*\/Page[^s]/g) || []).length;
  console.log(`${path.relative(process.cwd(), PDF)}: ${pages} page(s), ${fs.statSync(PDF).size} bytes`);
  if (pages !== 1) {
    console.error('The list no longer fits one A4 sheet. Shorten the text or lower SCALE.');
    process.exit(1);
  }
}

main().catch((e) => { console.error(e.message); process.exit(1); });
