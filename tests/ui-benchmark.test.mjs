// UI/UX quality-benchmark regression tests (QUALITY-BAR.md).
//
//   node tests/ui-benchmark.test.mjs
//
// No test runner is configured for this project, so this file runs
// with plain node and uses node:assert (same pattern as
// tests/plan-comparison.test.mjs). No database, no network, no Stripe.
//
// Guards the Dec 5, 2026 DocketCA "Matter financial intelligence"
// benchmark as applied to KeySentry: no page widens past 390px, every
// table is contained, every bar value derives from its data, and no
// muted text sits directly on the photographic background. These are
// static source checks — the rendered 390px screenshots are verified
// by the headless audit (see QUALITY-BAR.md); these tests keep a later
// edit from silently reintroducing the fixed patterns.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const root = new URL("..", import.meta.url).pathname;
const read = (p) => readFileSync(`${root}${p}`, "utf8");
const css = read("app/globals.css");

let passed = 0;
function check(name, fn) {
  fn();
  passed++;
  console.log(`ok ${passed} - ${name}`);
}

// --- Savings scenario table: contained, never widens the page. ---
const scanner = read("app/app/page.tsx");
check("savings scenario table lives inside a .table-scroll", () => {
  const i = scanner.indexOf('<div className="table-scroll">');
  const j = scanner.indexOf('<table className="savings-table">', i);
  assert.ok(i !== -1 && j !== -1 && j > i, "table must follow its scroll wrapper");
});
check("savings table headers are short (fit 390px)", () => {
  assert.ok(!scanner.includes("<th>Keys abused</th>"), "long header must stay out");
  assert.ok(!scanner.includes("<th>Usage-bill savings</th>"), "long header must stay out");
  assert.ok(scanner.includes("<th>Abused</th>"));
  assert.ok(scanner.includes("<th>Savings</th>"));
});

check("savings table cells carry data-labels for the stacked mobile layout", () => {
  for (const label of ["Abused", "Throughput", "Window", "Savings"]) {
    assert.ok(scanner.includes(`data-label="${label}"`), `missing data-label ${label}`);
  }
  assert.ok(/\.savings-panel \.savings-table td::before\s*\{[^}]*attr\(data-label\)/.test(css),
    "stacked layout must render the data-labels");
});
const landing = read("app/page.tsx");
check("sweep bar width is computed from the counts, never typed in", () => {
  assert.ok(/SWEEP_HIGH_CONFIDENCE \/ SWEEP_KEYS_FOUND/.test(landing),
    "width must be HIGH/FOUND");
  assert.ok(!landing.includes('width: "77%"'), "hard-coded 77% must stay out");
});
check("sweep figures reconcile (467/604 rounds to 77%)", () => {
  const found = Number(landing.match(/SWEEP_KEYS_FOUND = (\d+)/)[1]);
  const high = Number(landing.match(/SWEEP_HIGH_CONFIDENCE = (\d+)/)[1]);
  assert.equal(found, 604);
  assert.equal(high, 467);
  assert.equal(Math.round((high / found) * 100), 77);
});

// --- Intro text: solid panel, never muted-on-photo. ---
for (const page of [
  "app/vibe/page.tsx",
  "app/agents/page.tsx",
  "app/pricing/page.tsx",
  "app/vibe/[id]/page.tsx",
  "app/billing/success/page.tsx",
  "app/billing/cancelled/page.tsx",
]) {
  check(`${page}: intro sits in a solid .app-header panel`, () => {
    assert.ok(read(page).includes('<header className="app-header">'),
      `${page} must panel its intro`);
  });
}

// --- Tables: every wide table is contained. ---
check("vibe report findings table lives inside a .table-scroll", () => {
  const s = read("app/vibe/[id]/page.tsx");
  const i = s.indexOf('<div className="table-scroll">');
  const j = s.indexOf("<table", i);
  assert.ok(i !== -1 && j !== -1 && j > i);
});
check("MCP tools table lives inside a .table-scroll", () => {
  const s = read("app/mcp/page.tsx");
  const i = s.indexOf('<div className="table-scroll">');
  const j = s.indexOf("<table", i);
  assert.ok(i !== -1 && j !== -1 && j > i);
});

// --- Audit timeline: long ids wrap instead of widening the page. ---
const audit = read("app/audit/page.tsx");
check("audit timeline lists carry the wrapping class", () => {
  assert.equal((audit.match(/className="ks-timeline"/g) || []).length, 3,
    "verify list, detections list and timeline ol");
});
check("timeline CSS wraps long unbroken strings", () => {
  assert.ok(/\.ks-timeline li\s*\{[^}]*overflow-wrap:\s*anywhere/.test(css));
});

// --- Carousel: button labels never wrap to two lines at 390px. ---
check("carousel buttons keep their label on one line", () => {
  assert.ok(/\.ks-carousel-btn\s*\{[^}]*white-space:\s*nowrap/.test(css));
});

check("premium hero: product mock is labelled example, trust strip present", () => {
  assert.ok(landing.includes("ks-product-mock"));
  assert.ok(landing.includes("EXAMPLE, NOT A REAL KEY"));
  assert.ok(landing.includes("ks-trust-strip"));
  assert.ok(css.includes("ks-premium-hero"));
});

console.log(`\nui-benchmark: ${passed} checks passed`);
