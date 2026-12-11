'use strict';

require('../../helpers/noNetwork');

/**
 * DRV-1 §5 — the pure half of 📥 Photos from Drive (services/drivePhotos):
 * file name → design + page, order, the usable pictures, containers,
 * already-sent by status, the summary line. Made-up ids and names only.
 */

const test = require('node:test');
const assert = require('node:assert/strict');

const D = require('../../../src/services/drivePhotos');

const STOCK = ['9121', '90253-A', '9059-C', '77032', '9006 B'];

test('parseFileName: the contract cases', () => {
  assert.deepEqual(D.parseFileName('90253-A.jpg', STOCK), { design: '90253-A', page: null, base: '90253-A' });
  assert.deepEqual(D.parseFileName('9121-2.jpg', STOCK), { design: '9121', page: 2, base: '9121-2', mark: { before: '9121', page: 2 } });
  assert.deepEqual(D.parseFileName('9059-C-2.jpg', STOCK), { design: '9059-C', page: 2, base: '9059-C-2', mark: { before: '9059-C', page: 2 } });
  assert.deepEqual(D.parseFileName('77032.JPG', STOCK), { design: '77032', page: null, base: '77032' });
});

test('parseFileName: every page mark', () => {
  for (const name of ['9121-1.jpg', '9121_1.png', '9121 1.jpeg', '9121(1).jpg', '9121 (1).webp']) {
    const r = D.parseFileName(name, STOCK);
    assert.equal(r.design, '9121', name);
    assert.equal(r.page, 1, name);
  }
  assert.equal(D.parseFileName('9121-12.jpg', STOCK).page, 12, 'two digits');
});

test('parseFileName: letter case and inner spaces ignored; the stock spelling returned', () => {
  assert.equal(D.parseFileName('90253-a.jpg', STOCK).design, '90253-A');
  assert.equal(D.parseFileName('9006B-2.jpg', STOCK).design, '9006 B');
  assert.equal(D.parseFileName('9006b-2.jpg', STOCK).page, 2);
  assert.equal(D.parseFileName('  9059-c-3.jpg ', STOCK).design, '9059-C');
});

test('parseFileName: nothing is guessed', () => {
  const cases = ['IMG_2041.jpg', '91210.jpg', '9121-123.jpg', '9121-0.jpg', 'scan.png', '', null];
  for (const name of cases) {
    const r = D.parseFileName(name, STOCK);
    assert.equal(r.design, '', String(name));
    assert.equal(r.page, null, String(name));
  }
  assert.equal(D.parseFileName('IMG_2041.jpg', STOCK).base, 'IMG_2041');
  assert.equal(D.parseFileName('9121-2.jpg', []).design, '', 'no stock, no design');
  assert.equal(D.parseFileName('9121-2.jpg', new Set(['9121'])).page, 2, 'any iterable');
});

test('sortFiles: numbers compared as numbers; input untouched', () => {
  const files = [{ id: 'c', name: '9121-10.jpg' }, { id: 'a', name: '9121-2.jpg' }, { id: 'b', name: '9121-1.jpg' }, { id: 'd', name: '77032.jpg' }];
  const out = D.sortFiles(files);
  assert.deepEqual(out.map((f) => f.name), ['9121-1.jpg', '9121-2.jpg', '9121-10.jpg', '77032.jpg']);
  assert.equal(files[0].id, 'c', 'not sorted in place');
});

test('splitListing: JPEG / PNG / WebP up to 25 MB; the rest named with the reason', () => {
  const r = D.splitListing([
    { id: '1', name: 'b.jpg', mimeType: 'image/jpeg', size: '1000' },
    { id: '2', name: 'IMG_1.heic', mimeType: 'image/heic', size: '1000' },
    { id: '3', name: 'list.pdf', mimeType: 'application/pdf', size: '10' },
    { id: '4', name: 'huge.png', mimeType: 'image/png', size: String(D.MAX_BYTES + 1) },
    { id: '5', name: 'a.webp', mimeType: 'image/webp', size: String(D.MAX_BYTES) },
    { id: '6', name: 'c.png', mimeType: 'image/png' },
  ]);
  assert.deepEqual(r.pictures.map((f) => f.id), ['5', '1', '6']);
  assert.deepEqual(r.unusable, [
    { name: 'huge.png', why: 'over 25 MB' },
    { name: 'IMG_1.heic', why: 'not a JPEG, PNG or WebP picture' },
    { name: 'list.pdf', why: 'not a JPEG, PNG or WebP picture' },
  ]);
  assert.equal(D.MAX_BYTES, 25 * 1024 * 1024);
});

test('containersFor: distinct non-empty batches of the design, any status, one per spelling', () => {
  const rows = [
    { design: '9121', arrivalBatch: 'Dec26', status: 'available' },
    { design: '9121', arrivalBatch: 'DEC26', status: 'sold' },
    { design: '9121', arrivalBatch: 'Jul26', status: 'sold' },
    { design: '9121', arrivalBatch: '', status: 'available' },
    { design: '91210', arrivalBatch: 'Mar26', status: 'available' },
    { design: '90253-a', arrivalBatch: 'Dec26B', status: 'in_transit' },
  ];
  assert.deepEqual(D.containersFor('9121', rows), ['Dec26', 'Jul26']);
  assert.deepEqual(D.containersFor('90253-A', rows), ['Dec26B']);
  assert.deepEqual(D.containersFor('77032', rows), []);
  assert.deepEqual(D.containersFor('', rows), []);
  assert.deepEqual(D.containersFor('9121', null), []);
});

test('sourceNote / driveIdOf round trip', () => {
  const note = D.sourceNote({ id: 'FAKE_id-01', name: '9121-1.jpg' });
  assert.equal(note, 'drive:FAKE_id-01 · 9121-1.jpg');
  assert.equal(D.driveIdOf(note), 'FAKE_id-01');
  assert.equal(D.driveIdOf('typed by hand'), '');
  assert.equal(D.driveIdOf(''), '');
  assert.equal(D.driveIdOf(undefined), '');
});

test('sentFileIds: pending, active and replaced count; rejected / inactive does not', () => {
  const rows = [
    { status: 'pending', notes: 'drive:P1 · a.jpg' },
    { status: 'active', notes: 'drive:A1 · b.jpg' },
    { status: 'Replaced', notes: 'drive:R1 · c.jpg' },
    { status: 'inactive', notes: 'drive:I1 · d.jpg' },
    { status: 'rejected', notes: 'drive:X1 · e.jpg' },
    { status: 'active', notes: '' },
    null,
  ];
  assert.deepEqual([...D.sentFileIds(rows)].sort(), ['A1', 'P1', 'R1']);
  assert.equal(D.sentFileIds(null).size, 0);
});

test('summaryLine', () => {
  assert.equal(
    D.summaryLine({ design: '9121', container: 'Dec26', page: 1, shadeCount: 12, fileName: '9121-1.jpg' }),
    'Product photo: 9121 · Dec26 · page 1 · 12 shades — from Drive (9121-1.jpg)',
  );
  assert.equal(
    D.summaryLine({ design: '77032', container: '', page: null, shadeCount: 1, fileName: '77032.jpg' }),
    'Product photo: 77032 · all containers · 1 shade — from Drive (77032.jpg)',
  );
});

test('parseFileName (review D9): a page mark may have spaces around its dash', () => {
  for (const name of ['9121 - 2.jpg', '9121 -2.jpg', '9121- 2.JPG', '9059-C - 3.png']) {
    const r = D.parseFileName(name, STOCK);
    assert.ok(r.design, name);
    assert.ok(r.page >= 2, name);
  }
  assert.deepEqual(D.parseFileName('9121 - 2.jpg', STOCK), { design: '9121', page: 2, base: '9121 - 2', mark: { before: '9121', page: 2 } });
});

test('parseFileName (review D9): a name that fits two designs in stock sets no design and names both', () => {
  const stock = ['9121', '91212'];
  const r = D.parseFileName('9121 2.jpg', stock);
  assert.equal(r.design, '');
  assert.equal(r.page, null);
  assert.deepEqual(r.both, { whole: '91212', before: '9121', page: 2 });
  assert.deepEqual(r.mark, { before: '9121', page: 2 });
  // Only one reading in stock: that one.
  assert.equal(D.parseFileName('9121 2.jpg', ['91212']).design, '91212');
  assert.deepEqual(D.parseFileName('9121 2.jpg', ['9121']), { design: '9121', page: 2, base: '9121 2', mark: { before: '9121', page: 2 } });
  assert.equal(D.parseFileName('77032.jpg', STOCK).mark, undefined, 'no mark, no mark field');
});

test('pageForDesign (review D9): the typed design takes the page only when it is the part before the mark', () => {
  const r = D.parseFileName('9121 2.jpg', ['9121', '91212']);
  assert.equal(D.pageForDesign(r.mark, '9121'), 2);
  assert.equal(D.pageForDesign(r.mark, ' 9 121 '), 2);
  assert.equal(D.pageForDesign(r.mark, '91212'), null);
  assert.equal(D.pageForDesign(undefined, '9121'), null);
});
