// Regression (Preview round 10, 2026-12-29): a line carrying TWO
// secrets must report and mask BOTH. Before the fix the entropy
// fallback ran only when no provider-regex key was on the line and
// returned only its first hit, so a second generic secret was missed
// entirely and stayed in plaintext in maskLine() output (the finding
// contextLine rendered in the UI). The vibe scanner had the same
// single-fallback flaw, and its per-finding evidence masked only that
// finding's own match, leaking any other key on the same line.
//
//   node tests/multi-secret-line-r10-20261229.test.mjs
//
// All values are synthetic, built for this test — never real keys.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { maskLine, scanLine } from "../lib/detectors.ts";
import { scanLineWithPatterns, scanVibeFileSecrets } from "../lib/vibe-checks.ts";

const patterns = JSON.parse(
  readFileSync(new URL("../lib/detector-patterns.json", import.meta.url), "utf8"),
).detectors;

const G1 = "X9kQ2mZ8vB4nR7tY3uP6sA1dF5gH0jLw";
const G2 = "Q7wE9rT2yU5iO8pA3sD6fG1hJ4kLzXcV";
const REGEX_KEY = "sk-proj-" + "Qw7xK9mZ2vB4nR8tY5uP3sA6dF1gH0jL";
const GROQ_KEY = "gsk_" + "Qw7xK9mZ2vB4nR8tY5uP3sA6dF1gH0jL9x";

let passed = 0;
function check(name, fn) {
  fn();
  passed++;
  console.log(`ok - ${name}`);
}

check("two generic secrets on one line are both reported and masked", () => {
  const line = `api_key=${G1} secret=${G2}`;
  const matches = scanLine(line);
  assert.deepEqual(matches.map((m) => m.value), [G1, G2]);
  const masked = maskLine(line);
  assert.ok(!masked.includes(G1), "first generic secret leaked in maskLine");
  assert.ok(!masked.includes(G2), "second generic secret leaked in maskLine");
});

check("provider-regex key plus generic secret on one line: both kept, both masked", () => {
  const line = `OPENAI_API_KEY=${REGEX_KEY} secret=${G1}`;
  const matches = scanLine(line);
  assert.equal(matches.length, 2);
  assert.equal(matches[0].provider, "OpenAI");
  assert.equal(matches[0].via, "regex");
  assert.equal(matches[1].value, G1);
  const masked = maskLine(line);
  assert.ok(!masked.includes(REGEX_KEY), "regex key leaked in maskLine");
  assert.ok(!masked.includes(G1), "generic secret leaked in maskLine");
});

check("generic capture overlapping a regex key does not downgrade it", () => {
  // The generic pattern's charset includes '.', so its capture runs
  // past the regex key into the suffix; the provider match must win.
  const line = `OPENAI_API_KEY=${REGEX_KEY}.extra`;
  const matches = scanLine(line);
  assert.equal(matches.length, 1);
  assert.equal(matches[0].provider, "OpenAI");
  assert.equal(matches[0].via, "regex");
  assert.equal(matches[0].value, REGEX_KEY);
});

check("single generic secret and placeholder decoy behaviour unchanged", () => {
  assert.equal(scanLine(`secret=${G1}`).length, 1);
  const matches = scanLine(`api_key=YOUR_API_KEY_HERE secret=${G1}`);
  assert.deepEqual(matches.map((m) => m.value), [G1]);
});

check("vibe: two provider keys on one line, neither evidence leaks either key", () => {
  const line = `const a="${REGEX_KEY}"; const b="${GROQ_KEY}";`;
  const findings = scanVibeFileSecrets("x.js", line, patterns);
  assert.equal(findings.length, 2);
  for (const f of findings) {
    assert.ok(!f.evidence.includes(REGEX_KEY), "evidence leaked the OpenAI key");
    assert.ok(!f.evidence.includes(GROQ_KEY), "evidence leaked the Groq key");
  }
  const json = JSON.stringify(findings);
  assert.ok(!json.includes(REGEX_KEY) && !json.includes(GROQ_KEY));
});

check("vibe: regex key plus generic secret on one line both reported, evidence clean", () => {
  const line = `OPENAI_API_KEY=${REGEX_KEY} secret=${G1}`;
  assert.equal(scanLineWithPatterns(line, patterns).length, 2);
  const findings = scanVibeFileSecrets("x.js", line, patterns);
  assert.equal(findings.length, 2);
  for (const f of findings) {
    assert.ok(!f.evidence.includes(REGEX_KEY), "evidence leaked the regex key");
    assert.ok(!f.evidence.includes(G1), "evidence leaked the generic secret");
  }
});

console.log(`multi-secret-line-r10: ${passed} checks passed`);
