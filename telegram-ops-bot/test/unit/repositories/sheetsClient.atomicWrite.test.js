'use strict';

/**
 * CAT-E1 (04-Dec-2026) — `sheetsClient.atomicWrite`: several writes, to one
 * sheet or several, as ONE request that Google applies whole or not at all.
 *
 * Pinned here: the exact request the client builds (rows appended after the
 * last row with data, cells written from a top-left cell, each cell typed
 * explicitly so nothing is re-read as a number, a date or a formula), that a
 * 503 is never sent a second time, and that a quota refusal still is.
 *
 * googleapis is stubbed at the module boundary before sheetsClient loads:
 * no credentials, no network.
 */

process.env.GOOGLE_CREDENTIALS_JSON = JSON.stringify({ client_email: 'atomic@test', private_key: 'not-a-key' });
process.env.GOOGLE_SHEET_ID = 'sheet-under-test';

const test = require('node:test');
const assert = require('node:assert/strict');
const { google } = require('googleapis');

const calls = [];
let gets = 0;
let answer = async () => ({ data: {} });
let tabs = [{ properties: { sheetId: 11, title: 'CatalogStock' } }, { properties: { sheetId: 22, title: 'CatalogLedger' } }, { properties: { sheetId: 0, title: 'ApprovalQueue' } }];
google.auth.GoogleAuth = class FakeGoogleAuth { async getClient() { return {}; } };
google.sheets = () => ({
  spreadsheets: {
    get: async () => { gets += 1; return { data: { sheets: tabs } }; },
    batchUpdate: async (params) => { calls.push(params); return answer(params); },
  },
});

const sheetsClient = require('../../../src/repositories/sheetsClient');
const { governor, exactCell } = sheetsClient._internals;
governor.sleep = async () => {}; // the retry waits against this; no real seconds in a test

const str = (v) => ({ userEnteredValue: { stringValue: v } });
const num = (v) => ({ userEnteredValue: { numberValue: v } });

test('one request: rows appended to two sheets, cells written on two, in the order given', async () => {
  calls.length = 0;
  await sheetsClient.atomicWrite([
    { sheet: 'CatalogLedger', append: [['CLG-1', 7001, 'Big', 'Store One', 2, 'supply', 'customer', 'First Buyer']] },
    null,
    { sheet: 'CatalogStock', append: [['0746', 'Small', 'Store One', 1, 1, 0, 0, '2026-12-04T10:00:00.000Z']] },
    { sheet: 'CatalogStock', row: 5, col: 4, values: [[7, 3, 4, 0, '2026-12-04T10:00:00.000Z']] },
    { sheet: 'ApprovalQueue', row: 12, col: 3, values: [['{"action":"catalog_entry"}']] },
  ]);
  assert.equal(calls.length, 1, 'ONE request');
  assert.equal(calls[0].spreadsheetId, 'sheet-under-test');
  assert.deepEqual(calls[0].requestBody.requests, [
    { appendCells: { sheetId: 22, fields: 'userEnteredValue', rows: [{ values: [str('CLG-1'), num(7001), str('Big'), str('Store One'), num(2), str('supply'), str('customer'), str('First Buyer')] }] } },
    { appendCells: { sheetId: 11, fields: 'userEnteredValue', rows: [{ values: [str('0746'), str('Small'), str('Store One'), num(1), num(1), num(0), num(0), str('2026-12-04T10:00:00.000Z')] }] } },
    { updateCells: { start: { sheetId: 11, rowIndex: 4, columnIndex: 3 }, fields: 'userEnteredValue', rows: [{ values: [num(7), num(3), num(4), num(0), str('2026-12-04T10:00:00.000Z')] }] } },
    { updateCells: { start: { sheetId: 0, rowIndex: 11, columnIndex: 2 }, fields: 'userEnteredValue', rows: [{ values: [str('{"action":"catalog_entry"}')] }] } },
  ]);
});

test('each cell is typed explicitly: text stays text, whatever it looks like', () => {
  assert.deepEqual(exactCell('0746'), str('0746'));
  assert.deepEqual(exactCell('10/11'), str('10/11'));
  assert.deepEqual(exactCell('=SUM(A1)'), str('=SUM(A1)'), 'a string is never a formula');
  assert.deepEqual(exactCell('+2348000000000'), str('+2348000000000'));
  assert.deepEqual(exactCell(0), num(0));
  assert.deepEqual(exactCell(true), { userEnteredValue: { boolValue: true } });
  for (const empty of ['', null, undefined, NaN, Infinity]) assert.deepEqual(exactCell(empty), {}, String(empty));
});

test('the tab ids are read once and kept; a tab that does not exist stops the write before anything is sent', async () => {
  calls.length = 0;
  const before = gets;
  await sheetsClient.atomicWrite([{ sheet: 'CatalogStock', append: [['x']] }]);
  await sheetsClient.atomicWrite([{ sheet: 'CatalogLedger', append: [['y']] }]);
  assert.equal(gets, before, 'no second look-up for tabs already known');
  await assert.rejects(sheetsClient.atomicWrite([{ sheet: 'CatalogStock', append: [['x']] }, { sheet: 'NoSuchTab', append: [['y']] }]), /The sheet "NoSuchTab" was not found in the workbook\./);
  assert.equal(calls.length, 2, 'nothing was sent for the request that names a missing tab');
});

test('nothing to write sends nothing; a cell write without a place is refused', async () => {
  calls.length = 0;
  await sheetsClient.atomicWrite([]);
  await sheetsClient.atomicWrite([null, { sheet: 'CatalogStock', append: [] }]);
  assert.equal(calls.length, 0);
  await assert.rejects(sheetsClient.atomicWrite([{ sheet: 'CatalogStock', values: [[1]] }]), /needs a row and a column/);
  assert.equal(calls.length, 0);
});

test('a 503 is sent ONCE and handed to the caller: the request may have been applied', async () => {
  calls.length = 0;
  const err = Object.assign(new Error('The service is currently unavailable.'), { code: 503 });
  answer = async () => { throw err; };
  await assert.rejects(sheetsClient.atomicWrite([{ sheet: 'CatalogStock', append: [['x']] }]), (e) => e === err);
  assert.equal(calls.length, 1, 'not sent a second time');
  answer = async () => ({ data: {} });
});

test('a quota refusal (nothing was written) is retried, as for every other write', async () => {
  calls.length = 0;
  let n = 0;
  answer = async () => { n += 1; if (n < 2) { const e = new Error('Quota exceeded'); e.code = 429; throw e; } return { data: {} }; };
  await sheetsClient.atomicWrite([{ sheet: 'CatalogStock', append: [['x']] }]);
  assert.equal(calls.length, 2);
  answer = async () => ({ data: {} });
});

test('after a failed write the tab ids are read afresh (a tab deleted and made again has a new id)', async () => {
  calls.length = 0;
  answer = async () => { throw Object.assign(new Error('No grid with id: 11'), { code: 400 }); };
  await assert.rejects(sheetsClient.atomicWrite([{ sheet: 'CatalogStock', append: [['x']] }]));
  answer = async () => ({ data: {} });
  tabs = [{ properties: { sheetId: 77, title: 'CatalogStock' } }];
  const before = gets;
  await sheetsClient.atomicWrite([{ sheet: 'CatalogStock', append: [['x']] }]);
  assert.equal(gets, before + 1);
  assert.equal(calls.at(-1).requestBody.requests[0].appendCells.sheetId, 77);
});
