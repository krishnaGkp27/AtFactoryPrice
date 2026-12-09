'use strict';

/**
 * PGN-1 — the one paging helper: the owner's grammar (◀ Back / Next ▶,
 * `page 2 of 4`), nothing drawn for a one-page list, absolute indexes.
 */

const test = require('node:test');
const assert = require('node:assert');

const pager = require('../../../src/utils/listPager');

const LIST = Array.from({ length: 70 }, (_, i) => `D${i + 1}`);
const cb = (n) => `x:pg:${n}`;

test('a list that fits one page: every item, no nav row, no page line', () => {
  const pg = pager.paginate(LIST.slice(0, 30), 0, 30);
  assert.strictEqual(pg.items.length, 30);
  assert.strictEqual(pg.pages, 1);
  assert.strictEqual(pg.page, 0);
  assert.strictEqual(pg.start, 0);
  assert.deepStrictEqual(pager.navRow(pg, cb), []);
  assert.strictEqual(pager.pageLine(pg), '');
  assert.strictEqual(pager.pageSuffix(pg), '');
});

test('an empty or missing list is one empty page, not an error', () => {
  for (const list of [[], null, undefined, 'nope']) {
    const pg = pager.paginate(list, 3, 30);
    assert.deepStrictEqual(pg.items, []);
    assert.strictEqual(pg.pages, 1);
    assert.strictEqual(pg.page, 0);
    assert.strictEqual(pg.total, 0);
    assert.deepStrictEqual(pager.navRow(pg, cb), []);
  }
});

test('first page: Next only; the page line counts from 1', () => {
  const pg = pager.paginate(LIST, 0, 30);
  assert.deepStrictEqual(pg.items, LIST.slice(0, 30));
  assert.strictEqual(pg.pages, 3);
  assert.strictEqual(pg.total, 70);
  assert.deepStrictEqual(pager.navRow(pg, cb), [{ text: 'Next ▶', callback_data: 'x:pg:1' }]);
  assert.strictEqual(pager.pageLine(pg), 'page 1 of 3');
  assert.strictEqual(pager.pageSuffix(pg), ' · page 1 of 3');
  assert.strictEqual(pager.pageSuffix(pg, '\n'), '\npage 1 of 3');
});

test('a middle page: Back then Next, in that order', () => {
  const pg = pager.paginate(LIST, 1, 30);
  assert.deepStrictEqual(pg.items, LIST.slice(30, 60));
  assert.strictEqual(pg.start, 30);
  assert.deepStrictEqual(pager.navRow(pg, cb), [
    { text: '◀ Back', callback_data: 'x:pg:0' },
    { text: 'Next ▶', callback_data: 'x:pg:2' },
  ]);
  assert.strictEqual(pager.pageLine(pg), 'page 2 of 3');
});

test('the last page: Back only, and it holds the remainder', () => {
  const pg = pager.paginate(LIST, 2, 30);
  assert.deepStrictEqual(pg.items, LIST.slice(60));
  assert.strictEqual(pg.items.length, 10);
  assert.deepStrictEqual(pager.navRow(pg, cb), [{ text: '◀ Back', callback_data: 'x:pg:1' }]);
});

test('every item is on exactly one page, at its absolute index', () => {
  const seen = [];
  const first = pager.paginate(LIST, 0, 12);
  for (let p = 0; p < first.pages; p += 1) {
    const pg = pager.paginate(LIST, p, 12);
    pg.items.forEach((item, i) => {
      assert.strictEqual(LIST[pg.start + i], item, 'start + i is the absolute index');
      seen.push(item);
    });
  }
  assert.deepStrictEqual(seen, LIST);
});

test('a page that no longer exists is clamped to the nearest one', () => {
  assert.strictEqual(pager.paginate(LIST, 99, 30).page, 2);
  assert.strictEqual(pager.paginate(LIST, -4, 30).page, 0);
  assert.strictEqual(pager.paginate(LIST, 'abc', 30).page, 0);
  assert.strictEqual(pager.paginate(LIST, NaN, 30).page, 0);
  assert.strictEqual(pager.paginate(LIST, '1', 30).page, 1, 'a page number out of a callback is a string');
  assert.strictEqual(pager.paginate(LIST, 1.9, 30).page, 1);
  // The list shrank under an old button: page 2 of what is now one page.
  const shrunk = pager.paginate(LIST.slice(0, 5), 2, 30);
  assert.strictEqual(shrunk.page, 0);
  assert.strictEqual(shrunk.items.length, 5);
});

test('a page size that is not a positive number falls back to one item a page', () => {
  for (const size of [0, -3, NaN, undefined, null, 'x']) {
    const pg = pager.paginate(['a', 'b'], 0, size);
    assert.strictEqual(pg.size, 1);
    assert.deepStrictEqual(pg.items, ['a']);
    assert.strictEqual(pg.pages, 2);
  }
});

test('an exact multiple has no empty last page', () => {
  const pg = pager.paginate(LIST.slice(0, 60), 5, 30);
  assert.strictEqual(pg.pages, 2);
  assert.strictEqual(pg.page, 1);
  assert.strictEqual(pg.items.length, 30);
});

test('the labels are the ones Customer Details draws', () => {
  assert.strictEqual(pager.PREV_LABEL, '◀ Back');
  assert.strictEqual(pager.NEXT_LABEL, 'Next ▶');
});

test('paginateWithin: a page ends at the line count OR where the room runs out, and no line is left off every page', () => {
  const { paginateWithin } = pager;
  const short = Array.from({ length: 70 }, (_, i) => `line ${i}`);
  const a = paginateWithin(short, 0, 31, 10000);
  assert.deepStrictEqual([a.items.length, a.pages, a.total, a.start], [31, 3, 70, 0], 'room to spare: the size decides, as paginate');
  assert.deepStrictEqual(paginateWithin(short, 2, 31, 10000).items, short.slice(62));

  // 30 lines of 100 characters in room for 1,000: ten lines cost 1,010, so nine a page.
  const long = Array.from({ length: 30 }, (_, i) => String(i).padStart(2, '0') + 'x'.repeat(98));
  const seen = [];
  const first = paginateWithin(long, 0, 31, 1000);
  assert.deepStrictEqual([first.items.length, first.pages], [9, 4]);
  for (let p = 0; p < first.pages; p += 1) {
    const pg = paginateWithin(long, p, 31, 1000);
    assert.ok(pg.items.join('\n').length <= 1000, `page ${p} fits`);
    assert.strictEqual(pg.start, seen.length, 'start is the absolute index of the first line');
    seen.push(...pg.items);
  }
  assert.deepStrictEqual(seen, long, 'every line is on exactly one page, in order');

  // One line longer than the room still gets a page of its own.
  const huge = ['a', 'y'.repeat(50), 'b'];
  assert.deepStrictEqual([0, 1, 2].map((p) => paginateWithin(huge, p, 31, 10).items), [['a'], ['y'.repeat(50)], ['b']]);

  // Clamped like paginate; an empty list is one empty page.
  assert.strictEqual(paginateWithin(short, 99, 31, 10000).page, 2);
  assert.strictEqual(paginateWithin(short, -4, 31, 10000).page, 0);
  assert.deepStrictEqual(paginateWithin([], 3, 31, 100), { items: [], page: 0, pages: 1, total: 0, start: 0, size: 31 });
});
