'use strict';

/**
 * BCD-1 — where each than of a bale is (the pure half of the bale card).
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');

const places = require(path.join(__dirname, '../../../src/utils/baleCardPlaces'));

const than = (thanNo, status, warehouse, yards = 30) => ({ thanNo, status, warehouse, yards });

test('a bale in one store with nothing on the road is NOT split: no words are added', () => {
  const p = places.of([than(1, 'sold', 'Kano office'), than(2, 'available', 'Kano office')]);
  assert.equal(p.split, false);
  assert.equal(p.tailOf(than(2, 'available', 'Kano office')), '');
  assert.equal(p.iconOf(than(1, 'sold', 'Kano office')), '🔴');
  assert.equal(p.iconOf(than(2, 'available', 'Kano office')), '🟢');
  assert.equal(p.roadThans, 0);
});

test('one store written two ways (case, doubled spaces) is one store', () => {
  const p = places.of([than(1, 'sold', 'Kano office'), than(2, 'available', 'KANO  OFFICE ')]);
  assert.equal(p.split, false);
});

test('sold in one store, the rest on the shelf in another: split, each store named with its counts', () => {
  const rows = [
    than(3, 'sold', 'Kano office'), than(2, 'sold', 'Kano office'), than(4, 'sold', 'Kano office'),
    than(1, 'sold', 'Kano office'), than(5, 'available', 'Lagos'),
  ];
  const p = places.of(rows);
  assert.equal(p.split, true);
  assert.equal(p.line, 'Kano office (4 sold) · Lagos (1 on the shelf)');
  assert.equal(p.tailOf(rows[0]), ' · Kano office');
  assert.equal(p.tailOf(rows[4]), ' · Lagos');
  assert.equal(p.iconOf(rows[4]), '🟢');
  assert.equal(p.roadThans, 0);
});

test('a store that holds sold and shelf thans lists both; stores come in the order of the thans', () => {
  const p = places.of([
    than(1, 'available', 'Lagos'), than(2, 'sold', 'Kano office'), than(3, 'available', 'Kano office'),
  ]);
  assert.equal(p.line, 'Lagos (1 on the shelf) · Kano office (1 sold, 1 on the shelf)');
});

test('a than on the road: split, its own icon, worded with its destination, counted apart', () => {
  const rows = [than(1, 'sold', 'Kano office'), than(5, 'in_transit', 'Lagos', 30), than(6, 'in_transit', 'Lagos', 28)];
  const p = places.of(rows);
  assert.equal(p.split, true);
  assert.equal(p.line, 'Kano office (1 sold) · on the road to Lagos (2)');
  assert.equal(p.iconOf(rows[1]), '🚚');
  assert.equal(p.tailOf(rows[1]), ' · on the road to Lagos');
  assert.equal(p.roadThans, 2);
  assert.equal(p.roadYards, 58);
});

test('a whole bale on the road is split too (the card must not call it sold)', () => {
  const p = places.of([than(1, 'in_transit', 'Lagos'), than(2, 'in_transit', 'Lagos')]);
  assert.equal(p.split, true);
  assert.equal(p.line, 'on the road to Lagos (2)');
});

test('a status the card does not know is drawn red and named by its own word', () => {
  const rows = [than(1, 'damaged', 'Kano office'), than(2, 'available', 'Lagos'), than(3, '', 'Lagos')];
  const p = places.of(rows);
  assert.equal(p.iconOf(rows[0]), '🔴');
  assert.equal(p.line, 'Kano office (1 damaged) · Lagos (1 on the shelf, 1 no status)');
});

test('a than with no store does not split a one-store bale', () => {
  const p = places.of([than(1, 'sold', 'Kano office'), than(2, 'available', ''), than(3, 'available', '   ')]);
  assert.equal(p.split, false);
  assert.equal(p.tailOf(than(2, 'available', '')), '');
});

test('in a split bale a than with no store is named as such, never left blank', () => {
  const rows = [than(1, 'sold', 'Kano office'), than(2, 'available', 'Lagos'), than(3, 'available', '')];
  const p = places.of(rows);
  assert.equal(p.split, true);
  assert.equal(p.line, 'Kano office (1 sold) · Lagos (1 on the shelf) · store not recorded (1 on the shelf)');
  assert.equal(p.tailOf(rows[2]), ' · store not recorded');
});

test('a than on the road with no destination says so', () => {
  const rows = [than(1, 'sold', 'Kano office'), than(2, 'in_transit', '')];
  const p = places.of(rows);
  assert.equal(p.line, 'Kano office (1 sold) · on the road, destination not recorded (1)');
  assert.equal(p.tailOf(rows[1]), ' · on the road, destination not recorded');
});

test('each than line spells its store the way the Stores line does', () => {
  const rows = [than(1, 'sold', 'Kano office'), than(2, 'available', 'kano  OFFICE'), than(3, 'available', 'Lagos')];
  const p = places.of(rows);
  assert.equal(p.line, 'Kano office (1 sold, 1 on the shelf) · Lagos (1 on the shelf)');
  assert.equal(p.tailOf(rows[1]), ' · Kano office');
});

test('one than number in two stores: two bales carry the number, and the card says so', () => {
  const rows = [than(1, 'available', 'Lagos'), than(2, 'available', 'Lagos'), than(1, 'available', 'Kano office'), than(2, 'sold', 'Kano office')];
  const p = places.of(rows);
  assert.equal(p.twoBales, true);
  assert.equal(p.line, 'Lagos (2 on the shelf) · Kano office (1 sold, 1 on the shelf)\n⚠️ A than number repeats in two stores: two bales carry this number.');
});

test('a than number twice in ONE store, or different numbers in two stores, is not two bales', () => {
  assert.equal(places.of([than(1, 'available', 'Lagos'), than(1, 'sold', 'Lagos')]).twoBales, false);
  const p = places.of([than(1, 'sold', 'Kano office'), than(5, 'available', 'Lagos')]);
  assert.equal(p.twoBales, false);
  assert.doesNotMatch(p.line, /two bales/);
});

test('a destination with Markdown characters is escaped on the road too', () => {
  const rows = [than(1, 'in_transit', 'Shop_2')];
  const p = places.of(rows);
  assert.equal(p.line, 'on the road to Shop\\_2 (1)');
  assert.equal(p.tailOf(rows[0]), ' · on the road to Shop\\_2');
});

test('a store name with Markdown characters is escaped where it is printed', () => {
  const rows = [than(1, 'sold', 'Shop_2'), than(2, 'available', 'Main*store')];
  const p = places.of(rows);
  assert.equal(p.line, 'Shop\\_2 (1 sold) · Main\\*store (1 on the shelf)');
  assert.equal(p.tailOf(rows[0]), ' · Shop\\_2');
});

test('nothing, or a list with holes, does not throw', () => {
  assert.equal(places.of(undefined).split, false);
  assert.equal(places.of([null, than(1, 'available', 'Lagos')]).split, false);
});
