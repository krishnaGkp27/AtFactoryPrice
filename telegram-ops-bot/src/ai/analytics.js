/**
 * Analytics for Package/Than inventory — aggregation by design, shade, warehouse, customer.
 */

const inventoryRepository = require('../repositories/inventoryRepository');
const stockBuckets = require('../utils/stockBuckets');
const { fmtQty } = require('../utils/format');
// CUR-1 — side B: values print bare via money.sale; one legend line at most,
// and none while saleLegend() is ''.
const money = require('../utils/money');
const { shadeWord } = require('../utils/shadeWords'); // MIX-1 — a no-shade group reads "Mixed"

function legendLine() {
  const l = money.saleLegend();
  return l ? `\n_${l}_` : '';
}

/** Stock summary grouped by design+shade. */
async function stockByDesign() {
  const all = await inventoryRepository.getAll();
  const map = new Map();
  all.forEach((r) => {
    const key = `${r.design}|${r.shade}`;
    if (!map.has(key)) map.set(key, { design: r.design, shade: r.shade, total: 0, available: 0, sold: 0, inTransit: 0, other: 0, totalYards: 0, availableYards: 0, soldYards: 0, inTransitYards: 0, value: 0, availPkgs: new Set(), soldPkgs: new Set(), inTransitPkgs: new Set() });
    const g = map.get(key);
    g.total++;
    g.totalYards += r.yards;
    // STK-B1 — a bale mid-transfer is NOT a sale, and an unrecognised status
    // is not one either. Both used to land in `sold` via a bare else.
    const b = stockBuckets.bucketOf(r);
    if (b === stockBuckets.AVAILABLE) { g.available++; g.availableYards += r.yards; g.value += r.yards * r.pricePerYard; g.availPkgs.add(r.packageNo); }
    else if (b === stockBuckets.IN_TRANSIT) { g.inTransit++; g.inTransitYards += r.yards; g.inTransitPkgs.add(r.packageNo); }
    else if (b === stockBuckets.SOLD) { g.sold++; g.soldYards += r.yards; g.soldPkgs.add(r.packageNo); }
    else { g.other++; }
  });
  return Array.from(map.values()).map((g) => ({ ...g, availPkgs: g.availPkgs.size, soldPkgs: g.soldPkgs.size, inTransitPkgs: g.inTransitPkgs.size }));
}

/** Stock summary grouped by warehouse. */
async function stockByWarehouse() {
  const all = await inventoryRepository.getAll();
  const map = new Map();
  all.forEach((r) => {
    if (!map.has(r.warehouse)) map.set(r.warehouse, { warehouse: r.warehouse, total: 0, available: 0, availableYards: 0, value: 0, availPkgs: new Set() });
    const g = map.get(r.warehouse);
    g.total++;
    if (r.status === 'available') { g.available++; g.availableYards += r.yards; g.value += r.yards * r.pricePerYard; g.availPkgs.add(r.packageNo); }
  });
  return Array.from(map.values()).map((g) => ({ ...g, availPkgs: g.availPkgs.size }));
}

/** Who bought a specific design (or all designs). */
async function customerAnalysis(design) {
  const all = await inventoryRepository.getAll();
  const sold = all.filter((r) => r.status === 'sold' && r.soldTo);
  const filtered = design ? sold.filter((r) => r.design.toUpperCase() === design.toUpperCase()) : sold;
  const map = new Map();
  filtered.forEach((r) => {
    const key = r.soldTo;
    if (!map.has(key)) map.set(key, { customer: key, thans: 0, yards: 0, value: 0, designs: new Set(), pkgs: new Set() });
    const g = map.get(key);
    g.thans++;
    g.yards += r.yards;
    g.value += r.yards * r.pricePerYard;
    g.designs.add(`${r.design} ${r.shade}`);
    g.pkgs.add(r.packageNo);
  });
  return Array.from(map.values()).map((c) => ({ ...c, designs: Array.from(c.designs), pkgs: c.pkgs.size }));
}

/** Fast moving: designs with most sold thans. */
async function fastMoving() {
  const byDesign = await stockByDesign();
  return byDesign.filter((d) => d.sold > 0).sort((a, b) => b.soldYards - a.soldYards).slice(0, 10);
}

/** Dead stock: designs with no sales (all thans available). */
async function deadStock() {
  const byDesign = await stockByDesign();
  return byDesign.filter((d) => d.sold === 0 && d.total > 0);
}

/**
 * Human-readable analysis summary. Optionally filter by design/shade.
 */
async function getAnalysisSummary(design, shade) {
  const all = await inventoryRepository.getAll();
  const totalThans = all.length;
  const available = all.filter((r) => r.status === 'available');
  const sold = all.filter((r) => r.status === 'sold');
  const totalAvailYards = available.reduce((s, r) => s + r.yards, 0);
  const totalSoldYards = sold.reduce((s, r) => s + r.yards, 0);
  const stockValue = available.reduce((s, r) => s + r.yards * r.pricePerYard, 0);
  const salesValue = sold.reduce((s, r) => s + r.yards * r.pricePerYard, 0);

  const designs = await stockByDesign();
  const warehouses = await stockByWarehouse();

  const availPkgs = new Set(available.map((r) => r.packageNo)).size;
  const soldPkgs = new Set(sold.map((r) => r.packageNo)).size;
  const totalPkgs = new Set(all.map((r) => r.packageNo)).size;

  let text = `📊 *Inventory Analysis*\n\n`;
  text += `*Total:* ${totalPkgs} packages (${fmtQty(totalThans)} thans), ${fmtQty(totalAvailYards + totalSoldYards)} yards\n`;
  text += `*Available:* ${availPkgs} packages (${fmtQty(available.length)} thans), ${fmtQty(totalAvailYards)} yards (${money.sale(stockValue)})\n`;
  text += `*Sold:* ${soldPkgs} packages (${fmtQty(sold.length)} thans), ${fmtQty(totalSoldYards)} yards (${money.sale(salesValue)})\n\n`;

  text += `*By Design (top 5):*\n`;
  designs.sort((a, b) => b.availableYards - a.availableYards);
  designs.slice(0, 5).forEach((d) => {
    text += `  ${d.design} ${shadeWord(d.shade)}: ${d.availPkgs} pkgs (${fmtQty(d.available)} thans), ${fmtQty(d.availableYards)} yds avail | ${d.soldPkgs} pkgs sold\n`;
  });

  if (warehouses.length > 1) {
    text += `\n*By Warehouse:*\n`;
    warehouses.forEach((w) => {
      text += `  ${w.warehouse || 'Unassigned'}: ${w.availPkgs} pkgs (${w.available} thans), ${fmtQty(w.availableYards)} yds (${money.sale(w.value)})\n`;
    });
  }

  const topCustomers = await customerAnalysis(design);
  if (topCustomers.length) {
    text += `\n*Top Buyers${design ? ' for ' + design : ''}:*\n`;
    topCustomers.sort((a, b) => b.yards - a.yards);
    topCustomers.slice(0, 5).forEach((c) => {
      text += `  ${c.customer}: ${c.pkgs} pkgs (${c.thans} thans), ${fmtQty(c.yards)} yds, ${money.sale(c.value)}\n`;
    });
  }

  return text + legendLine();
}

module.exports = {
  stockByDesign,
  stockByWarehouse,
  customerAnalysis,
  fastMoving,
  deadStock,
  getAnalysisSummary,
};
