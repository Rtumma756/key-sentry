// Standalone tests for the plan comparison table (lib/plan-comparison.ts).
//
//   node tests/plan-comparison.test.mjs
//
// No test runner is configured for this project, so this file runs
// with plain node and uses node:assert (same pattern as
// tests/monitoring.test.mjs). No database, no network, no Stripe.
//
// The table is built from the live plan data (lib/plans.ts), so these
// tests assert the table shows the real Free limits and the real
// prices — a price or limit change in plans.json must show up here,
// and the table must never invent a value.

import assert from "node:assert/strict";
import { getAllPlans } from "../lib/plans.ts";
import {
  buildComparisonRows,
  COMPARISON_TIER_IDS,
  freeForeverLine,
} from "../lib/plan-comparison.ts";

let passed = 0;
function check(name, fn) {
  fn();
  passed++;
  console.log(`ok - ${name}`);
}

const { columns, rows } = buildComparisonRows(getAllPlans());
const cell = (rowId, tierId) => {
  const row = rows.find((r) => r.id === rowId);
  const idx = columns.findIndex((c) => c.id === tierId);
  return row.cells[idx];
};

check("columns: the five priced tiers in order, enterprise excluded", () => {
  assert.deepEqual([...COMPARISON_TIER_IDS], [
    "free",
    "maker",
    "starter",
    "team",
    "business",
  ]);
  assert.deepEqual(
    columns.map((c) => c.id),
    ["free", "maker", "starter", "team", "business"],
  );
  assert.ok(!columns.some((c) => c.id === "enterprise"));
});

check("prices: the table shows the real prices, unchanged", () => {
  assert.deepEqual(
    columns.map((c) => c.price_label),
    ["$0", "$19/mo", "$49/mo", "$149/mo", "$499/mo"],
  );
  assert.deepEqual(
    columns.map((c) => c.price_monthly_usd),
    [0, 19, 49, 149, 499],
  );
  assert.equal(cell("price", "free").text, "$0");
  assert.equal(cell("price", "maker").text, "$19/mo");
});

check("free tier: the table shows the real free limits", () => {
  assert.equal(cell("scans", "free").text, "2 / day");
  assert.equal(cell("repos", "free").text, "1 repo");
  assert.equal(cell("fingerprints", "free").text, "5 fingerprints");
  assert.equal(cell("history", "free").text, "7-day history");
  assert.equal(cell("seats", "free").text, "1 seat");
  assert.equal(cell("reports", "free").text, "Latest 2 per type");
  assert.equal(cell("vibe-monitoring", "free").text, "—");
  assert.equal(cell("vibe-monitoring", "free").included, false);
  assert.equal(cell("fingerprint-monitoring", "free").text, "—");
});

check("paid tiers: unlimited where the plan says unlimited", () => {
  assert.equal(cell("scans", "maker").text, "Unlimited");
  assert.equal(cell("repos", "team").text, "Unlimited");
  assert.equal(cell("fingerprints", "starter").text, "25 fingerprints");
  assert.equal(cell("history", "team").text, "90-day history");
  assert.equal(cell("history", "business").text, "7-year history");
  assert.equal(cell("vibe-monitoring", "maker").text, "✓ Included");
  assert.equal(cell("fingerprint-monitoring", "starter").text, "✓ Included");
  assert.equal(cell("reports", "maker").text, "Unlimited");
});

check("free-forever line: read from the free tier, not typed out", () => {
  const free = getAllPlans().find((t) => t.id === "free");
  const line = freeForeverLine(free);
  assert.ok(line.includes("2 scans a day"));
  assert.ok(line.includes("1 repo"));
  assert.ok(line.includes("5 fingerprints"));
  assert.ok(line.includes("Free forever"));
});

check("missing tier: a gap leaves a dash, never a invented value", () => {
  const partial = buildComparisonRows(
    getAllPlans().filter((t) => t.id !== "starter"),
  );
  const idx = partial.columns.findIndex((c) => c.id === "starter");
  assert.equal(partial.columns[idx].price_label, "—");
  assert.equal(
    partial.rows.find((r) => r.id === "scans").cells[idx].text,
    "—",
  );
});

console.log(`plan-comparison: ${passed} checks passed`);
