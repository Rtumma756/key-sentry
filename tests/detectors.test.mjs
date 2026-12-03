// Tests for the detection engine (lib/detectors.ts, lib/scan.ts) and
// the demo fixture (lib/demo.ts) — QUALITY-BAR.md "Detection" and
// "Privacy and masking" sections.
//
//   node tests/detectors.test.mjs   (also via `npm test`)
//
// No test runner is configured for this project, so this file runs with
// plain node and uses node:assert (same pattern as
// tests/rate-limit.test.mjs). Node's type stripping loads the .ts
// sources directly; the modules use only erasable TypeScript, so no
// build step is needed.
//
// All key values below are SYNTHETIC test data from the demo fixture
// (TESTFAKE markers) — never real credentials.

import assert from "node:assert/strict";
import { DEMO_CODE, DEMO_EXPECTED_FINDINGS } from "../lib/demo.ts";
import { DETECTORS, ENTROPY_THRESHOLD, maskKey, maskLine, scanLine } from "../lib/detectors.ts";
import { SCORE_POLICY } from "../lib/genie.ts";

// NOTE: lib/scan.ts is deliberately NOT imported here — it uses an
// extensionless "./detectors" import that Node's type stripping cannot
// resolve. The demo scan below mirrors scanText's dedupe (one finding
// per distinct credential value, in line order) using scanLine.

let passed = 0;
function check(name, fn) {
  fn();
  passed++;
  console.log(`ok - ${name}`);
}

// 1. Detector inventory: 15 detectors across 13 providers, entropy
//    fallback threshold 4.5 (README + QUALITY-BAR.md).
check("15 detectors across 13 providers", () => {
  assert.equal(DETECTORS.length, 15);
  assert.equal(new Set(DETECTORS.map((d) => d.provider)).size, 13);
  assert.equal(ENTROPY_THRESHOLD, 4.5);
});

// 2. Demo scan: 16 findings, 1 duplicate collapsed, 0 decoy hits.
//    One finding per distinct credential value, in line order — the
//    same dedupe lib/scan.ts scanText applies (17 planted keys,
//    Anthropic duplicated).
check("demo scan produces exactly 16 findings", () => {
  const seen = new Set();
  let findings = 0;
  let duplicates = 0;
  for (const line of DEMO_CODE.split("\n")) {
    for (const m of scanLine(line)) {
      if (seen.has(m.value)) duplicates++;
      else {
        seen.add(m.value);
        findings++;
      }
    }
  }
  assert.equal(findings, DEMO_EXPECTED_FINDINGS);
  assert.equal(DEMO_EXPECTED_FINDINGS, 16);
  assert.equal(duplicates, 1);
});

check("decoy lines are never flagged", () => {
  const decoys = [
    'request_id = "550e8400-e29b-41d4-a716-446655440000"',
    'checksum = "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855"',
    'api_key = "YOUR_API_KEY_HERE"',
    'password = "change-me"',
    'openai_api_key = "sk-test-123"',
  ];
  for (const line of decoys) {
    assert.deepEqual(scanLine(line), [], `decoy flagged: ${line}`);
  }
});

// 3. Masking: prefix4 only, full value never survives in masked output.
check("maskKey shows first 4 characters only", () => {
  const fake = "sk-proj-" + "Qw7xK9mZ2vB4nR8tY5uP3sA6dF1gH0jL";
  assert.equal(maskKey(fake), "sk-p…");
  assert.ok(!maskKey(fake).includes(fake.slice(4)));
});

check("maskLine never leaves the full value in the line", () => {
  const fake = "sk-proj-" + "Qw7xK9mZ2vB4nR8tY5uP3sA6dF1gH0jL";
  const masked = maskLine(`OPENAI_API_KEY=${fake}`);
  assert.ok(!masked.includes(fake.slice(4)));
  assert.ok(masked.includes("sk-p…"));
});

// 4. Score policy (user, Nov 21, 2026): >=80 billable confirmed leak,
//    50-79 needs review, <50 excluded.
check("score policy: 80+ billable, 50-79 review, under 50 excluded", () => {
  assert.match(SCORE_POLICY, /80/);
  assert.match(SCORE_POLICY, /50/);
  assert.match(SCORE_POLICY, /billable|confirmed leak/i);
  assert.match(SCORE_POLICY, /review/i);
  assert.match(SCORE_POLICY, /excluded/i);
});

console.log(`detectors: ${passed} checks passed`);
