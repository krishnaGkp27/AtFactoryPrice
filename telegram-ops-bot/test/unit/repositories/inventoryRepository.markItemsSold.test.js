'use strict';

/**
 * QTA-1 — markItemsSold: every item of one approved sale in ONE Sheets
 * write (one read, one batchUpdate, one movement append), carrying the
 * guards of the per-item writers it replaces: never overwrite a than that
 * is not available (SEC-P2 C5), scope to the item's warehouse (TRF-INT4),
 * never claim one physical row twice, stamp the negotiated rate on the
 * unsold rest of each touched bale (updatePrice's contract; RET-9: a than
 * sold earlier keeps the rate of its own sale).
 */

const test = require('node:test');
const assert = require('node:assert/strict');

const sheets = require('../../../src/repositories/sheetsClient');
const inventoryRepo = require('../../../src/repositories/inventoryRepository');
const baleMovementLog = require('../../../src/services/baleMovementLog');

// Inventory columns A..V. A PackageNo, D Design, E Shade, F ThanNo, G Yards,
// H Status, I Warehouse, J Price, K DateReceived, L SoldTo, M SoldDate.
function invRow(pkg, thanNo, status, opts = {}) {
  return [pkg, '', '', opts.design || 'Rose', 'Red', String(thanNo), String(opts.yards || 30), status,
    opts.wh || 'IDUMOTA', String(opts.price || 100), '2026-01-01', opts.soldTo || '', opts.soldDate || '',
    '', '', '', 'fabric', `BAL-${pkg}-${thanNo}`, '2026-01-01', '', '', ''];
}

function withInventory(rows, fn) {
  const orig = { read: sheets.readRange, update: sheets.updateRange, batch: sheets.batchUpdateRanges, append: sheets.appendRows, record: baleMovementLog.record };
  const calls = { batch: [], update: [], record: [] };
  sheets.readRange = async () => rows.map((r) => [...r]);
  sheets.updateRange = async (sheet, range, values) => { calls.update.push({ sheet, range, values }); };
  sheets.batchUpdateRanges = async (sheet, updates) => { calls.batch.push({ sheet, updates }); };
  sheets.appendRows = async () => {};
  baleMovementLog.record = async (moved, m) => { calls.record.push({ moved, m }); return moved.length; };
  inventoryRepo.invalidateCache();
  return Promise.resolve(fn(calls)).finally(() => {
    sheets.readRange = orig.read; sheets.updateRange = orig.update; sheets.batchUpdateRanges = orig.batch;
    sheets.appendRows = orig.append; baleMovementLog.record = orig.record;
    inventoryRepo.invalidateCache();
  });
}

test('a package and a than sell in ONE batchUpdate and ONE movement append; totals per item come back', async () => {
  await withInventory([
    invRow('5804', 1, 'available'), invRow('5804', 2, 'available'), invRow('5804', 3, 'sold', { soldTo: 'OLD', soldDate: '2026-05-01' }),
    invRow('5611', 1, 'available', { design: 'Navy', yards: 37 }), invRow('5611', 2, 'available', { design: 'Navy', yards: 37 }),
  ], async (calls) => {
    const r = await inventoryRepo.markItemsSold(
      [{ type: 'package', packageNo: '5804', warehouse: 'IDUMOTA' }, { type: 'than', packageNo: '5611', thanNo: 2 }],
      'ABBA', '2026-08-19', { user: 'admin:777' });
    assert.equal(r.failed.length, 0);
    assert.deepEqual(r.applied.map((a) => [a.item.packageNo, a.rows.map((x) => x.thanNo)]), [['5804', [1, 2]], ['5611', [2]]]);
    assert.equal(r.rows.length, 3);
    assert.equal(r.rows[0].status, 'sold');
    assert.equal(r.rows[0].soldTo, 'ABBA');
    assert.equal(r.rows[0].soldDate, '2026-08-19');
    assert.equal(calls.update.length, 0, 'no single-range writes');
    assert.equal(calls.batch.length, 1, 'ONE batchUpdate for the whole sale');
    assert.equal(calls.batch[0].sheet, 'Inventory');
    // Row 2 = sheet row of 5804/1 (header is row 1): H2:P2 etc.
    assert.deepEqual(calls.batch[0].updates.map((u) => u.range), ['H2:P2', 'H3:P3', 'H6:P6']);
    assert.deepEqual(calls.batch[0].updates[0].values[0].slice(0, 6), ['sold', 'IDUMOTA', 100, '2026-01-01', 'ABBA', '2026-08-19']);
    assert.equal(calls.record.length, 1, 'ONE movement append');
    assert.equal(calls.record[0].moved.length, 3);
    // The log names the state each row LEAVES: it must get the rows as read,
    // not the flipped copies (else FromState reads "sold @ …" — 26-Sep-2026).
    assert.deepEqual(calls.record[0].moved.map((x) => [x.packageNo, x.thanNo, x.status]), [['5804', 1, 'available'], ['5804', 2, 'available'], ['5611', 2, 'available']]);
    assert.deepEqual(calls.record[0].m, { to: 'sold', on: '2026-08-19', kind: 'sale', ref: 'ABBA', user: 'admin:777' });
  });
});

test('the negotiated rate lands on the sold rows AND the unsold rest of each touched bale, in the same write; a than sold earlier keeps its own', async () => {
  await withInventory([
    invRow('5804', 1, 'available', { design: 'Rose' }), invRow('5804', 2, 'available', { design: 'Rose' }),
    invRow('5804', 3, 'sold', { design: 'Rose', soldTo: 'OLD' }), invRow('5804', 4, 'in_transit', { design: 'Rose' }),
    invRow('9001', 1, 'available', { design: 'Other' }),
  ], async (calls) => {
    const rateFor = (row) => (row.design === 'Rose' ? 1450 : 0);
    const r = await inventoryRepo.markItemsSold([{ type: 'than', packageNo: '5804', thanNo: 1 }], 'ABBA', '2026-08-19', { rateFor });
    assert.equal(r.rows[0].pricePerYard, 1450, 'the sold row carries the new rate');
    const u = calls.batch[0].updates;
    assert.equal(u[0].range, 'H2:P2');
    assert.equal(u[0].values[0][2], 1450);
    // Than 2 (on the shelf) and than 4 (on the road) take J + P; than 3, sold to OLD, does not; bale 9001 is untouched.
    assert.deepEqual(u.slice(1).map((x) => x.range), ['J3', 'P3', 'J5', 'P5']);
    assert.equal(u[1].values[0][0], 1450);
    assert.equal(u.some((x) => /4$|4:/.test(x.range)), false, 'a than sold earlier keeps the rate its buyer was charged');
    assert.equal(u.some((x) => /6$/.test(x.range)), false, 'an untouched bale gets no stamp');
  });
});

test('no rate → no extra stamps; a rate of 0 keeps the row\'s own price', async () => {
  await withInventory([invRow('5804', 1, 'available', { price: 120 })], async (calls) => {
    const r = await inventoryRepo.markItemsSold([{ type: 'than', packageNo: '5804', thanNo: 1 }], 'ABBA', '2026-08-19', { rateFor: () => 0 });
    assert.equal(r.rows[0].pricePerYard, 120);
    assert.equal(calls.batch[0].updates.length, 1);
  });
});

test('guards: a sold than is refused, a wrong warehouse is refused, an unknown type is refused, and a row is never claimed twice', async () => {
  await withInventory([
    invRow('5804', 1, 'sold', { soldTo: 'OLD' }),
    invRow('5805', 1, 'available', { wh: 'KETU' }),
    invRow('5806', 1, 'available'), invRow('5806', 2, 'available'),
  ], async (calls) => {
    const r = await inventoryRepo.markItemsSold([
      { type: 'than', packageNo: '5804', thanNo: 1 },
      { type: 'package', packageNo: '5805', warehouse: 'IDUMOTA' },
      { type: 'package', packageNo: '5806' },
      { type: 'than', packageNo: '5806', thanNo: 2 },
      { type: 'bale', packageNo: '5806' },
    ], 'ABBA', '2026-08-19');
    assert.deepEqual(r.failed.map((f) => [f.item.packageNo, f.reason]), [
      ['5804', 'not found or not available'],
      ['5805', 'not found or no available thans'],
      ['5806', 'not found or not available'],
      ['5806', 'unknown item type "bale"'],
    ]);
    assert.deepEqual(r.applied.map((a) => [a.item.packageNo, a.rows.length]), [['5806', 2]]);
    assert.equal(calls.batch.length, 1);
    assert.equal(calls.batch[0].updates.length, 2);
    // QTA-2 — each refusal carries the rows it FOUND (in the item's store),
    // so the executor can tell "this sale already took it" from "gone".
    assert.deepEqual(r.failed.map((f) => f.rows.map((x) => [x.packageNo, x.thanNo, x.status, x.soldTo])), [
      [['5804', 1, 'sold', 'OLD']],
      [],
      [['5806', 2, 'available', '']],
      [],
    ]);
  });
});

test('QTA-2: a bale whose thans are all sold comes back as a refusal carrying every one of those rows', async () => {
  await withInventory([
    invRow('771', 1, 'sold', { soldTo: 'AYUBAL ANSARI', soldDate: '2026-09-25', wh: 'KANO OFFICE' }),
    invRow('771', 2, 'sold', { soldTo: 'AYUBAL ANSARI', soldDate: '2026-09-25', wh: 'KANO OFFICE' }),
    invRow('771', 1, 'available', { wh: 'IDUMOTA' }),
  ], async (calls) => {
    const r = await inventoryRepo.markItemsSold([{ type: 'package', packageNo: '771', warehouse: 'Kano office' }], 'AYUBAL ANSARI', '2026-09-25');
    assert.equal(r.applied.length, 0);
    assert.deepEqual(r.failed[0].rows.map((x) => [x.thanNo, x.warehouse, x.soldTo, x.soldDate]),
      [[1, 'KANO OFFICE', 'AYUBAL ANSARI', '2026-09-25'], [2, 'KANO OFFICE', 'AYUBAL ANSARI', '2026-09-25']],
      'the same number in another store is not among them');
    assert.equal(calls.batch.length, 0);
  });
});

test('nothing applicable → nothing written, nothing logged', async () => {
  await withInventory([invRow('5804', 1, 'sold', { soldTo: 'OLD' })], async (calls) => {
    const r = await inventoryRepo.markItemsSold([{ type: 'than', packageNo: '5804', thanNo: 1 }], 'ABBA', '2026-08-19');
    assert.equal(r.rows.length, 0);
    assert.equal(r.failed.length, 1);
    assert.equal(calls.batch.length, 0);
    assert.equal(calls.record.length, 0);
  });
});

test('a mixed-spelling sale date is normalised once for every row', async () => {
  await withInventory([invRow('5804', 1, 'available'), invRow('5804', 2, 'available')], async (calls) => {
    const r = await inventoryRepo.markItemsSold([{ type: 'package', packageNo: '5804' }], 'ABBA', '19-08-2026');
    assert.ok(r.rows.every((x) => x.soldDate === '2026-08-19'));
    assert.ok(calls.batch[0].updates.every((u) => u.values[0][5] === '2026-08-19'));
  });
});

test('a than item\'s baleUid pins between same-numbered rows while it resolves, and falls back to number + warehouse when it is stale', async () => {
  // Two physical bales both printed 5804 (two containers): uids BAL-A and BAL-B.
  const rowA = invRow('5804', 1, 'available'); rowA[17] = 'BAL-A';
  const rowB = invRow('5804', 1, 'available'); rowB[17] = 'BAL-B';
  await withInventory([rowA, rowB], async (calls) => {
    const r = await inventoryRepo.markItemsSold([{ type: 'than', packageNo: '5804', thanNo: 1, baleUid: 'BAL-B' }], 'ABBA', '2026-08-19');
    assert.deepEqual(r.applied[0].rows.map((x) => x.baleUid), ['BAL-B'], 'the uid chose the second bale');
    assert.deepEqual(calls.batch[0].updates.map((u) => u.range), ['H3:P3']);
  });
  // A legacy positional uid the sheet no longer carries (row shift / column-R
  // backfill while the request was pending) must not orphan the item.
  await withInventory([invRow('5804', 1, 'available')], async (calls) => {
    const r = await inventoryRepo.markItemsSold([{ type: 'than', packageNo: '5804', thanNo: 1, baleUid: 'BAL-LEGACY-99' }], 'ABBA', '2026-08-19');
    assert.equal(r.failed.length, 0);
    assert.deepEqual(calls.batch[0].updates.map((u) => u.range), ['H2:P2']);
  });
});

test('two same-numbered bales sold from two warehouses in one request log ONE movement append PER warehouse', async () => {
  await withInventory([
    invRow('5804', 1, 'available', { wh: 'IDUMOTA' }), invRow('5804', 2, 'available', { wh: 'IDUMOTA' }),
    invRow('5804', 1, 'available', { wh: 'KANO OFFICE' }),
  ], async (calls) => {
    const r = await inventoryRepo.markItemsSold([
      { type: 'package', packageNo: '5804', warehouse: 'IDUMOTA' },
      { type: 'package', packageNo: '5804', warehouse: 'Kano office' },
    ], 'ABBA', '2026-08-19');
    assert.equal(r.rows.length, 3);
    assert.equal(calls.batch.length, 1, 'still ONE Inventory write');
    assert.equal(calls.record.length, 2, 'one movement append per warehouse');
    assert.deepEqual(calls.record.map((c) => [...new Set(c.moved.map((x) => x.warehouse))]), [['IDUMOTA'], ['KANO OFFICE']]);
    assert.deepEqual(inventoryRepo.groupByWarehouse([{ warehouse: 'a' }, { warehouse: 'A' }, { warehouse: 'b' }]).map((g) => g.length), [2, 1]);
  });
});

test('RET-9: what the request says about the sale goes out in the write that sells; a row with no id of its own gets one there', async () => {
  const noId = (pkg, n) => { const r = invRow(pkg, n, 'available', { wh: 'KANO OFFICE' }); r[17] = ''; r[18] = ''; return r; };
  const twice = (pkg, n) => { const r = invRow(pkg, n, 'available', { wh: 'KANO OFFICE' }); r[17] = 'COPIED'; return r; };
  const mark = (seen) => async () => (about) => { seen.push(about); return { sheet: 'ApprovalQueue', range: 'C5', values: [['the record']] }; };
  const doors = {
    markItemsSold: (opts) => inventoryRepo.markItemsSold([{ type: 'than', packageNo: '771', thanNo: 1, baleUid: 'BAL-LEGACY-2' }, { type: 'package', packageNo: '9999' }, { type: 'package', packageNo: '773' }], 'ABBA', '2026-08-19', { rateFor: () => 1450, ...opts }),
    markPackageSold: (opts) => inventoryRepo.markPackageSold('773', 'ABBA', '2026-08-19', { rate: 1450, ...opts }),
    markThanSold: (opts) => inventoryRepo.markThanSold('771', 1, 'ABBA', '2026-08-19', { rate: 1450, ...opts }),
  };
  const sells = { markItemsSold: ['771/1', '773/1', '773/2'], markPackageSold: ['773/1', '773/2'], markThanSold: ['771/1'] };
  for (const [door, sell] of Object.entries(doors)) {
    await withInventory([noId('771', 1), invRow('772', 1, 'available', { wh: 'KANO OFFICE' }), twice('773', 1), twice('773', 2)], async (calls) => {
      const seen = [];
      await sell({ mark: mark(seen) });
      assert.equal(calls.batch.length + calls.update.length, 1, `${door}: one write`);
      const { updates } = calls.batch[0];
      assert.deepEqual(updates.at(-1), { sheet: 'ApprovalQueue', range: 'C5', values: [['the record']] }, door);
      const given = updates.filter((u) => /^R\d+$/.test(u.range)).map((u) => [u.range, u.values[0][0]]);
      const at = { '771/1': 'R2', '773/1': 'R4', '773/2': 'R5' };
      assert.deepEqual(given.map(([range]) => range), sells[door].map((t) => at[t]), `${door}: each row that had none, or one another row has too`);
      assert.equal(new Set(given.map(([, uid]) => uid)).size, given.length);
      assert.ok(given.every(([, uid]) => /^BAL-\d{8}-77[13]-/.test(uid)), given.join());
      // The record is written from the rows as this write leaves them.
      const [about] = seen;
      assert.deepEqual(about.applied.flatMap((x) => x.rows).map((r) => [`${r.packageNo}/${r.thanNo}`, r.baleUid, r.pricePerYard, r.status, r.updatedAt === about.at]),
        sells[door].map((t, i) => [t, given[i][1], 1450, 'sold', true]), door);
      assert.equal(updates.find((u) => u.range === `H${given[0][0].slice(1)}:P${given[0][0].slice(1)}`).values[0][8], about.at, 'its stamp');
      if (door === 'markItemsSold') assert.deepEqual([about.applied.map((x) => x.item.packageNo), about.failed.map((x) => x.item.packageNo)], [['771', '773'], ['9999']]);
    });
    // Nothing to say, or it does not fit: the goods alone. An id that is a row's own stays.
    await withInventory([invRow('771', 1, 'available', { wh: 'KANO OFFICE' }), invRow('773', 1, 'available', { wh: 'KANO OFFICE' })], async (calls) => {
      await sell({ mark: async () => () => null });
      assert.deepEqual(calls.batch[0].updates.filter((u) => u.sheet || /^R/.test(u.range)), [], door);
    });
  }
});

test('RET-9: two sales at once: each reads its own request in its own turn, then the stock, then writes; a request that cannot be read sells nothing', async () => {
  await withInventory([invRow('771', 1, 'available'), invRow('772', 1, 'available')], async (calls) => {
    const seen = [];
    const read = sheets.readRange; const write = sheets.batchUpdateRanges;
    sheets.readRange = async (...a) => { seen.push('stock'); return read(...a); };
    sheets.batchUpdateRanges = async (sheet, updates) => { await new Promise((r) => setTimeout(r, 5)); seen.push(`write ${updates.at(-1).values[0][0]}`); return write(sheet, updates); };
    const sale = (bale) => inventoryRepo.markItemsSold([{ type: 'package', packageNo: bale }], 'ABBA', '2026-08-19',
      { mark: async () => { seen.push(`request ${bale}`); return () => ({ sheet: 'ApprovalQueue', range: 'C5', values: [[bale]] }); } });
    await Promise.all([sale('771'), sale('772')]);
    assert.deepEqual(seen, ['request 771', 'stock', 'write 771', 'request 772', 'stock', 'write 772']);
    const refused = async () => { throw new Error('Quota exceeded'); };
    for (const sell of [() => inventoryRepo.markItemsSold([{ type: 'package', packageNo: '771' }], 'ABBA', '2026-08-19', { mark: refused }),
      () => inventoryRepo.markPackageSold('771', 'ABBA', '2026-08-19', { mark: refused }), () => inventoryRepo.markThanSold('771', 1, 'ABBA', '2026-08-19', { mark: refused })]) {
      await assert.rejects(sell, /Quota exceeded/);
    }
    assert.equal(calls.batch.length, 2, 'the two sales alone');
  });
});

test('QTA-2 markRowsAvailable: the rows an earlier run flipped go back in ONE write, logged as kind restart per warehouse; a row that changed under us, or named twice, is skipped', async () => {
  const sold = (pkg, t, wh) => invRow(pkg, t, 'sold', { soldTo: 'AYUBAL ANSARI', soldDate: '2026-09-25', wh });
  await withInventory([
    sold('771', 1, 'KANO OFFICE'), sold('771', 2, 'KANO OFFICE'), sold('779', 1, 'IDUMOTA'),
    invRow('772', 1, 'available', { wh: 'KANO OFFICE' }), sold('773', 1, 'KANO OFFICE'),
  ], async (calls) => {
    const all = await inventoryRepo.getAll(true);
    const want = [
      all[0], all[1], all[2],
      { ...all[3] }, // 772/1 is available — not that sale's any more
      { ...all[4], soldTo: 'MUSA' }, // judged as Musa's but the sheet says Ayubal's — changed under us
      { ...all[0], rowIndex: 99 }, // a row that is not there
      all[1], // named twice — put back once
    ];
    const r = await inventoryRepo.markRowsAvailable(want, { user: 'approval:R-1', ref: 'Ayubal Ansari' });
    assert.deepEqual(r.restored.map((x) => [x.packageNo, x.thanNo, x.status, x.soldTo, x.soldDate, x.soldToPrior]),
      [['771', 1, 'available', '', '', 'AYUBAL ANSARI'], ['771', 2, 'available', '', '', 'AYUBAL ANSARI'], ['779', 1, 'available', '', '', 'AYUBAL ANSARI']]);
    assert.deepEqual(r.skipped.map((x) => [x.row.packageNo, x.reason]), [['772', 'no longer that sale\'s'], ['773', 'no longer that sale\'s'], ['771', 'row not found']]);
    assert.equal(calls.update.length, 0);
    assert.equal(calls.batch.length, 1, 'ONE write');
    assert.deepEqual(calls.batch[0].updates.map((u) => u.range), ['H2:P2', 'H3:P3', 'H4:P4']);
    assert.deepEqual(calls.batch[0].updates[0].values[0].slice(0, 6), ['available', 'KANO OFFICE', 100, '2026-01-01', '', '']);
    assert.equal(calls.record.length, 2, 'one movement append per warehouse');
    assert.deepEqual(calls.record.map((c) => [c.m.kind, c.m.ref, c.m.user, c.m.to, c.moved.map((x) => x.status)]),
      [['restart', 'Ayubal Ansari', 'approval:R-1', 'available', ['sold', 'sold']], ['restart', 'Ayubal Ansari', 'approval:R-1', 'available', ['sold']]]);
  });
  // Nothing to restore → nothing written, nothing logged.
  await withInventory([invRow('771', 1, 'available')], async (calls) => {
    const all = await inventoryRepo.getAll(true);
    const r = await inventoryRepo.markRowsAvailable([all[0]], {});
    assert.deepEqual({ restored: r.restored.length, skipped: r.skipped.length, batch: calls.batch.length, record: calls.record.length }, { restored: 0, skipped: 1, batch: 0, record: 0 });
  });
});
