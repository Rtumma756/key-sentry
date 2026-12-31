// Regression (Preview round 11, 2026-12-30): the two non-blocking
// residuals from the round-10 independent tester.
//
// (1) JSON quoted-key form matched 0 secrets: {"api_key":"…"} — the
//     entropy fallback regex could not cross the closing quote after
//     the key name, so a generic secret in JSON config was missed
//     entirely and stayed in plaintext in maskLine() output.
// (2) classifyContext read the WHOLE line and returned the first
//     provider in list order, so two generics with different provider
//     contexts (mistral + cohere) were both labelled with the same
//     provider — the second secret's revoke-console link was wrong.
//
//   node tests/json-context-r11-20261230.test.mjs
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

let passed = 0;
function check(name, fn) {
  fn();
  passed++;
  console.log(`ok - ${name}`);
}

check("JSON quoted key: generic secret reported with exact span, masked", () => {
  const line = `{"api_key":"${G1}"}`;
  const matches = scanLine(line);
  assert.equal(matches.length, 1);
  assert.equal(matches[0].value, G1);
  assert.equal(line.slice(matches[0].start, matches[0].end), G1);
  assert.ok(!maskLine(line).includes(G1), "JSON secret leaked in maskLine");
});

check("JSON variants: spaced, single-quoted, secret/password keys", () => {
  for (const line of [
    `{ "api_key" : "${G1}" }`,
    `{'api_key': '${G1}'}`,
    `{"secret":"${G1}","other":1}`,
    `{"password": "${G1}"}`,
    `{"access_token":"${G1}"}`,
    `{"apiKey":"${G1}"}`,
    `{"API_KEY":"${G1}"}`,
  ]) {
    assert.deepEqual(scanLine(line).map((m) => m.value), [G1], line);
    assert.ok(!maskLine(line).includes(G1), `leaked: ${line}`);
  }
});

check("JSON placeholders / low entropy / non-secret keys stay unflagged", () => {
  for (const line of [
    `{"api_key":"YOUR_API_KEY_HERE_1234"}`,
    `{"api_key":"changeme-changeme-1234"}`,
    `{"api_key":"aaaaaaaaaaaaaaaaaaaa"}`,
    `{"api_key":"12345678901234567890"}`,
    `{"api_key":null}`,
    `{"api_key":"short"}`,
    `{"name":"${G1}"}`,
    `{"api_key_hint":"see the docs page for setup"}`,
  ]) {
    assert.deepEqual(scanLine(line), [], `false positive: ${line}`);
  }
});

check("two JSON provider keys: each labelled with its own provider + console", () => {
  const line = `{"mistral_api_key":"${G1}","cohere_api_key":"${G2}"}`;
  const matches = scanLine(line);
  assert.deepEqual(matches.map((m) => m.value), [G1, G2]);
  assert.deepEqual(matches.map((m) => m.provider), ["Mistral", "Cohere"]);
  assert.equal(matches[0].consoleUrl, "https://console.mistral.ai/api-keys");
  assert.equal(matches[1].consoleUrl, "https://dashboard.cohere.com/api-keys");
  const masked = maskLine(line);
  assert.ok(!masked.includes(G1) && !masked.includes(G2), "JSON secret leaked");
});

check("env-style two providers, both orders: per-match provider, no bleed", () => {
  let matches = scanLine(`MISTRAL_API_KEY=${G1} COHERE_API_KEY=${G2}`);
  assert.deepEqual(matches.map((m) => m.provider), ["Mistral", "Cohere"]);
  matches = scanLine(`COHERE_API_KEY=${G2} MISTRAL_API_KEY=${G1}`);
  assert.deepEqual(matches.map((m) => m.provider), ["Cohere", "Mistral"]);
  matches = scanLine(`mistral api_key=${G1} cohere api_key=${G2}`);
  assert.deepEqual(matches.map((m) => m.provider), ["Mistral", "Cohere"]);
});

check("provider context does not bleed to a neighbouring generic", () => {
  let matches = scanLine(`api_key=${G1} MISTRAL_API_KEY=${G2}`);
  assert.deepEqual(matches.map((m) => m.provider), ["Unknown (generic)", "Mistral"]);
  matches = scanLine(`MISTRAL_API_KEY=${G1} api_key=${G2}`);
  assert.deepEqual(matches.map((m) => m.provider), ["Mistral", "Unknown (generic)"]);
  assert.equal(matches[1].consoleUrl, "");
});

check("single-secret context behaviour preserved (leading and trailing)", () => {
  assert.equal(scanLine(`// mistral config\napi_key=${G1}`.split("\n")[1])[0].provider, "Unknown (generic)");
  assert.equal(scanLine(`mistral api_key=${G1}`)[0].provider, "Mistral");
  assert.equal(scanLine(`api_key=${G1} # mistral`)[0].provider, "Mistral");
  assert.equal(scanLine(`api_key=${G1}`)[0].provider, "Unknown (generic)");
  // A provider name inside the value itself is not context, and a
  // placeholder assignment's provider does not bleed to the next one.
  assert.equal(scanLine(`api_key=mistralX9kQ2mZ8vB4nR7tY3uP6`)[0].provider, "Unknown (generic)");
  const afterPlaceholder = scanLine(`MISTRAL_API_KEY=YOUR_API_KEY_HERE_1234 api_key=${G1}`);
  assert.deepEqual(afterPlaceholder.map((m) => m.provider), ["Unknown (generic)"]);
});

check("vibe: JSON two-provider line, findings carry own provider, evidence clean", () => {
  const line = `{"mistral_api_key":"${G1}","cohere_api_key":"${G2}"}`;
  assert.deepEqual(
    scanLineWithPatterns(line, patterns).map((m) => m.provider),
    ["Mistral", "Cohere"],
  );
  const findings = scanVibeFileSecrets("config.json", line, patterns);
  assert.equal(findings.length, 2);
  assert.deepEqual(findings.map((f) => f.provider), ["Mistral", "Cohere"]);
  for (const f of findings) {
    assert.ok(!f.evidence.includes(G1), "evidence leaked first JSON secret");
    assert.ok(!f.evidence.includes(G2), "evidence leaked second JSON secret");
  }
  assert.ok(findings[1].fix.includes("dashboard.cohere.com"), "wrong revoke link");
  const json = JSON.stringify(findings);
  assert.ok(!json.includes(G1) && !json.includes(G2));
});

check("vibe: JSON placeholder stays unflagged", () => {
  const line = `{"api_key":"YOUR_API_KEY_HERE_1234"}`;
  assert.deepEqual(scanLineWithPatterns(line, patterns), []);
  assert.deepEqual(scanVibeFileSecrets("config.json", line, patterns), []);
});

console.log(`json-context-r11: ${passed} checks passed`);
