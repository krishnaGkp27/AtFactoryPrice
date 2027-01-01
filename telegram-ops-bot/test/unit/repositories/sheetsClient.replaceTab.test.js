'use strict';

/**
 * TAG-1 — `sheetsClient.replaceTab`: a WHOLE tab rewritten from cell A1 as
 * ONE request that Google applies whole or not at all.
 *
 * Pinned here: the exact request list the client builds (the grid grown
 * first when the rows do not fit, then one updateCells over the whole grid,
 * so the old tail of a tab that got shorter is cleared with no blank rows
 * sent), each cell typed explicitly so text stays text, what is refused
 * before anything is read or sent, that a 503 is never sent a second time
 * and that a quota refusal still is.
 *
 * googleapis is stubbed at the module boundary before sheetsClient loads
 * (the way sheetsClient.atomicWrite.test.js does): no credentials, no network.
 */

process.env.GOOGLE_CREDENTIALS_JSON = JSON.stringify({ client_email: 'replace@test', private_key: 'not-a-key' });
process.env.GOOGLE_SHEET_ID = 'sheet-under-test';

const test = require('node:test');
const assert = require('node:assert/strict');
const { google } = require('googleapis');

const calls = [];        // every spreadsheets.batchUpdate
const gets = [];         // the `fields` of every spreadsheets.get
let answer = async () => ({ data: {} });
const tab = (sheetId, title, rowCount, columnCount) => ({ properties: { sheetId, title, gridProperties: { rowCount, columnCount } } });
let tabs = [tab(31, 'ShopTags', 1000, 26), tab(0, 'Customers', 500, 15)];
google.auth.GoogleAuth = class FakeGoogleAuth { async getClient() { return {}; } };
google.sheets = () => ({
  spreadsheets: {
    get: async (params) => { gets.push(params.fields); return { data: { sheets: tabs } }; },
    batchUpdate: async (params) => { calls.push(params); return answer(params); },
  },
});

const sheetsClient = require('../../../src/repositories/sheetsClient');
const { governor } = sheetsClient._internals;
governor.sleep = async () => {}; // the retry waits against this; no real seconds in a test

const str = (v) => ({ userEnteredValue: { stringValue: v } });
const num = (v) => ({ userEnteredValue: { numberValue: v } });
const HEADER = ['tag', 'status', 'customer_id'];
const requestsOf = (i = -1) => calls.at(i).requestBody.requests;

test.beforeEach(() => {
  calls.length = 0;
  gets.length = 0;
  answer = async () => ({ data: {} });
  tabs = [tab(31, 'ShopTags', 1000, 26), tab(0, 'Customers', 500, 15)];
});

test('a tab that fits: ONE request, one updateCells over the whole grid, and the old tail is cleared by the range', async () => {
  const out = await sheetsClient.replaceTab('ShopTags', [HEADER, ['T-0001', 'waiting', 'c1'], ['T-0002', 'approved', 'c2']]);
  assert.equal(calls.length, 1, 'ONE spreadsheets.batchUpdate');
  assert.equal(calls[0].spreadsheetId, 'sheet-under-test');
  assert.deepEqual(requestsOf(), [
    {
      updateCells: {
        // every allocated row and column of the tab: what the three rows do not cover, Google clears
        range: { sheetId: 31, startRowIndex: 0, endRowIndex: 1000, startColumnIndex: 0, endColumnIndex: 26 },
        rows: [
          { values: [str('tag'), str('status'), str('customer_id')] },
          { values: [str('T-0001'), str('waiting'), str('c1')] },
          { values: [str('T-0002'), str('approved'), str('c2')] },
        ],
        fields: 'userEnteredValue',
      },
    },
  ]);
  assert.deepEqual(out, { rows: 3, grew: 0 });
  assert.ok(gets.includes('sheets.properties(sheetId,title,gridProperties(rowCount,columnCount))'), 'the grid was read for this write');
});

test('the header alone (a snapshot that became empty): the same one request, every old row cleared', async () => {
  const out = await sheetsClient.replaceTab('ShopTags', [HEADER]);
  assert.equal(calls.length, 1);
  assert.deepEqual(requestsOf(), [{
    updateCells: {
      range: { sheetId: 31, startRowIndex: 0, endRowIndex: 1000, startColumnIndex: 0, endColumnIndex: 26 },
      rows: [{ values: [str('tag'), str('status'), str('customer_id')] }],
      fields: 'userEnteredValue',
    },
  }]);
  assert.deepEqual(out, { rows: 1, grew: 0 });
});

test('more rows than the grid holds: the rows are added FIRST, in the same request', async () => {
  tabs = [tab(31, 'ShopTags', 2, 26)];
  const rows = [HEADER, ['T-0001', 'a', 'c1'], ['T-0002', 'a', 'c2'], ['T-0003', 'a', 'c3'], ['T-0004', 'a', 'c4']];
  const out = await sheetsClient.replaceTab('ShopTags', rows);
  assert.equal(calls.length, 1, 'still ONE request');
  const reqs = requestsOf();
  assert.equal(reqs.length, 2);
  assert.deepEqual(reqs[0], { appendDimension: { sheetId: 31, dimension: 'ROWS', length: 3 } });
  assert.deepEqual(reqs[1].updateCells.range, { sheetId: 31, startRowIndex: 0, endRowIndex: 5, startColumnIndex: 0, endColumnIndex: 26 });
  assert.equal(reqs[1].updateCells.rows.length, 5);
  assert.equal(reqs[1].updateCells.fields, 'userEnteredValue');
  assert.deepEqual(out, { rows: 5, grew: 3 });
});

test('a row wider than the grid: the columns are added first', async () => {
  tabs = [tab(31, 'ShopTags', 1000, 3)];
  const out = await sheetsClient.replaceTab('ShopTags', [['a', 'b', 'c', 'd', 'e'], ['1', '2', '3', '4', '5']]);
  assert.equal(calls.length, 1);
  const reqs = requestsOf();
  assert.equal(reqs.length, 2);
  assert.deepEqual(reqs[0], { appendDimension: { sheetId: 31, dimension: 'COLUMNS', length: 2 } });
  assert.deepEqual(reqs[1].updateCells.range, { sheetId: 31, startRowIndex: 0, endRowIndex: 1000, startColumnIndex: 0, endColumnIndex: 5 });
  assert.deepEqual(out, { rows: 2, grew: 0 });
});

test('both too long and too wide: rows, then columns, then the cells, in that order', async () => {
  tabs = [tab(31, 'ShopTags', 1, 2)];
  await sheetsClient.replaceTab('ShopTags', [HEADER, ['T-0001', 'a', 'c1']]);
  assert.deepEqual(requestsOf().map((r) => Object.keys(r)[0]), ['appendDimension', 'appendDimension', 'updateCells']);
  assert.deepEqual(requestsOf()[0].appendDimension, { sheetId: 31, dimension: 'ROWS', length: 1 });
  assert.deepEqual(requestsOf()[1].appendDimension, { sheetId: 31, dimension: 'COLUMNS', length: 1 });
  assert.deepEqual(requestsOf()[2].updateCells.range, { sheetId: 31, startRowIndex: 0, endRowIndex: 2, startColumnIndex: 0, endColumnIndex: 3 });
});

test('the WIDEST row decides the width; a shorter row is sent as it is (Google clears the rest of its line)', async () => {
  tabs = [tab(31, 'ShopTags', 10, 2)];
  await sheetsClient.replaceTab('ShopTags', [['a', 'b'], ['1', '2', '3', '4'], ['x']]);
  const reqs = requestsOf();
  assert.deepEqual(reqs[0], { appendDimension: { sheetId: 31, dimension: 'COLUMNS', length: 2 } });
  assert.equal(reqs[1].updateCells.range.endColumnIndex, 4);
  assert.deepEqual(reqs[1].updateCells.rows.map((r) => r.values.length), [2, 4, 1]);
});

test('text stays text, whatever it looks like; an empty cell carries no value', async () => {
  await sheetsClient.replaceTab('ShopTags', [
    ['tag', 'customer_id', 'tagged_by', 'tagged_at', 'note', 'n'],
    ['T-0042', '0746', '8794000000', '31-Dec-2026 10:41', '=SUM(A1)', 7],
    ['T-0043', '10/11', '+2348000000000', '', null, undefined],
  ]);
  assert.deepEqual(requestsOf()[0].updateCells.rows, [
    { values: [str('tag'), str('customer_id'), str('tagged_by'), str('tagged_at'), str('note'), str('n')] },
    { values: [str('T-0042'), str('0746'), str('8794000000'), str('31-Dec-2026 10:41'), str('=SUM(A1)'), num(7)] },
    { values: [str('T-0043'), str('10/11'), str('+2348000000000'), {}, {}, {}] },
  ]);
});

test('a hole in a row is an empty cell, never a missing one', async () => {
  const sparse = ['T-0001'];
  sparse[2] = 'c1'; // index 1 is a hole
  await sheetsClient.replaceTab('ShopTags', [HEADER, sparse]);
  assert.deepEqual(requestsOf()[0].updateCells.rows[1], { values: [str('T-0001'), {}, str('c1')] });
});

test('a tab that does not exist stops the write before anything is sent', async () => {
  await assert.rejects(sheetsClient.replaceTab('NoSuchTab', [HEADER]), /The sheet "NoSuchTab" was not found in the workbook\./);
  assert.equal(calls.length, 0, 'nothing was sent');
});

test('an answer that does not name the tab\'s id stops the write: with no id Google takes the FIRST tab of the workbook', async () => {
  tabs = [tab(0, 'Customers', 500, 15), tab(undefined, 'ShopTags', 1000, 26)];
  await assert.rejects(sheetsClient.replaceTab('ShopTags', [HEADER]), /The sheet "ShopTags" was not found in the workbook\./);
  assert.equal(calls.length, 0, 'nothing was sent');
});

test('a tab that was deleted since the last write: the same refusal, nothing sent; made again, it is written', async () => {
  await sheetsClient.replaceTab('ShopTags', [HEADER]);
  calls.length = 0;
  tabs = [tab(0, 'Customers', 500, 15)]; // ShopTags is gone
  await assert.rejects(sheetsClient.replaceTab('ShopTags', [HEADER]), /The sheet "ShopTags" was not found in the workbook\./);
  assert.equal(calls.length, 0);
  tabs = [tab(77, 'ShopTags', 1000, 26), tab(0, 'Customers', 500, 15)]; // made again: a new id
  await sheetsClient.replaceTab('ShopTags', [HEADER]);
  assert.equal(requestsOf()[0].updateCells.range.sheetId, 77);
});

test('rows that are not a non-empty list of rows are refused before anything is read or sent', async () => {
  const refused = /replaceTab: rows must be a non-empty array of arrays \(row 1 is the header\)\./;
  const holed = [HEADER];
  holed[2] = ['T-0002']; // index 1 is a hole
  for (const bad of [[], null, undefined, 'tag,status', {}, [HEADER, 'T-0001'], [HEADER, null], holed]) {
    await assert.rejects(sheetsClient.replaceTab('ShopTags', bad), refused, JSON.stringify(bad));
  }
  await assert.rejects(sheetsClient.replaceTab('ShopTags', [[]]), /row 1 is the header and must name at least one column/);
  await assert.rejects(sheetsClient.replaceTab('ShopTags', [['', null, '  '], ['T-0001']]), /row 1 is the header and must name at least one column/);
  assert.equal(calls.length, 0, 'nothing was sent');
  assert.equal(gets.length, 0, 'and nothing was read');
});

test('a 503 is sent ONCE and handed to the caller: the request may have been applied', async () => {
  const err = Object.assign(new Error('The service is currently unavailable.'), { code: 503 });
  answer = async () => { throw err; };
  await assert.rejects(sheetsClient.replaceTab('ShopTags', [HEADER]), (e) => e === err);
  assert.equal(calls.length, 1, 'not sent a second time');
});

test('a quota refusal (nothing was written) is retried with the same request', async () => {
  let n = 0;
  answer = async () => { n += 1; if (n < 2) { const e = new Error('Quota exceeded'); e.code = 429; throw e; } return { data: {} }; };
  const out = await sheetsClient.replaceTab('ShopTags', [HEADER, ['T-0001', 'waiting', 'c1']]);
  assert.equal(calls.length, 2);
  assert.deepEqual(calls[1].requestBody.requests, calls[0].requestBody.requests);
  assert.deepEqual(out, { rows: 2, grew: 0 });
});

test('the tab is found by its name in the very read that gives its size: one read a write, and no id is kept', async () => {
  await sheetsClient.replaceTab('ShopTags', [HEADER]);
  gets.length = 0;
  await sheetsClient.replaceTab('ShopTags', [HEADER]);
  await sheetsClient.replaceTab('ShopTags', [HEADER]);
  assert.deepEqual(gets, Array(2).fill('sheets.properties(sheetId,title,gridProperties(rowCount,columnCount))'));
});

test('somebody renamed the tab and gave its name to another: the write goes to the tab that is called so NOW', async () => {
  await sheetsClient.replaceTab('ShopTags', [HEADER]);
  // tab 31 is kept as a copy, and a new tab has the name; or two names were swapped
  for (const now of [[tab(31, 'ShopTags 2027', 1000, 26), tab(90, 'ShopTags', 200, 20)], [tab(31, 'Customers', 1000, 26), tab(0, 'ShopTags', 500, 15)]]) {
    tabs = now;
    calls.length = 0;
    await sheetsClient.replaceTab('ShopTags', [HEADER]);
    const named = now.find((x) => x.properties.title === 'ShopTags').properties;
    assert.deepEqual(requestsOf()[0].updateCells.range, {
      sheetId: named.sheetId, startRowIndex: 0, endRowIndex: named.gridProperties.rowCount, startColumnIndex: 0, endColumnIndex: named.gridProperties.columnCount,
    }, 'never tab 31, whose rows would be erased');
  }
});

test('the request shapes are the ones the installed googleapis types name', (t) => {
  // Schema$Request.appendDimension / updateCells, Schema$AppendDimensionRequest { sheetId, dimension, length },
  // Schema$UpdateCellsRequest { range, rows, fields }, Schema$GridRange { sheetId, start/endRowIndex, start/endColumnIndex }
  const fs = require('fs');
  const path = require('path');
  const file = path.join(path.dirname(require.resolve('googleapis')), 'apis', 'sheets', 'v4.d.ts');
  if (!fs.existsSync(file)) { t.skip('the googleapis type definitions are not installed here'); return; }
  const types = fs.readFileSync(file, 'utf8');
  const block = (name) => {
    const at = types.indexOf(`export interface Schema$${name} {`);
    assert.ok(at >= 0, name);
    return types.slice(at, types.indexOf('\n    }', at));
  };
  for (const key of ['appendDimension?: Schema$AppendDimensionRequest', 'updateCells?: Schema$UpdateCellsRequest']) assert.ok(block('Request').includes(key), key);
  for (const key of ['dimension?:', 'length?:', 'sheetId?:']) assert.ok(block('AppendDimensionRequest').includes(key), key);
  for (const key of ['fields?:', 'range?: Schema$GridRange', 'rows?: Schema$RowData[]']) assert.ok(block('UpdateCellsRequest').includes(key), key);
  for (const key of ['sheetId?:', 'startRowIndex?:', 'endRowIndex?:', 'startColumnIndex?:', 'endColumnIndex?:']) assert.ok(block('GridRange').includes(key), key);
  assert.match(block('UpdateCellsRequest'), /If the data in rows does not cover the entire requested range, the fields matching those set in fields will be cleared/);
});
