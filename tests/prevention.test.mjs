// Standalone tests for leak prevention (lib/prevention.ts).
//
//   node tests/prevention.test.mjs
//
// No test runner is configured for this project, so this file runs
// with plain node and uses node:assert (same pattern as
// tests/plans.test.mjs). No database, no network, no Stripe.
//
// The hook test derives its expectations from the live detector list
// (lib/detectors.ts): if a provider gains a fixed-prefix detector,
// the hook must gain the prefix too — the test fails until it does.

import assert from "node:assert/strict";
import {
  buildEnvExample,
  buildPrecommitHook,
  checkGitignore,
  checkRepoHygiene,
  envExampleProviders,
  GITIGNORE_RULES,
  hookPrefixes,
  hookUncatchableProviders,
  HOOK_INSTALL_STEPS,
  literalPrefix,
} from "../lib/prevention.ts";
import { DETECTORS, scanLine } from "../lib/detectors.ts";

let passed = 0;
function check(name, fn) {
  fn();
  passed++;
  console.log(`ok - ${name}`);
}

check(".gitignore: empty file covers nothing, suggests all 6 lines", () => {
  const r = checkGitignore("");
  assert.equal(r.covered, 0);
  assert.equal(r.total, GITIGNORE_RULES.length);
  assert.equal(r.missing.length, GITIGNORE_RULES.length);
  assert.deepEqual(r.suggestedAdditions, [
    ".env",
    ".env.*",
    "*.pem",
    "*.key",
    "*.p12",
    "*credentials*",
  ]);
});

check(".gitignore: a complete file covers all 6 rules", () => {
  const r = checkGitignore(
    [
      "# secrets",
      ".env",
      ".env.*",
      "*.pem",
      "*.key",
      "*.p12",
      "*.pfx",
      "*credentials*",
      "",
      "node_modules/",
    ].join("\n"),
  );
  assert.equal(r.covered, 6);
  assert.equal(r.missing.length, 0);
  assert.deepEqual(r.suggestedAdditions, []);
});

check(".gitignore: comments and blank lines are ignored", () => {
  const r = checkGitignore("# just a comment\n\n# .env is mentioned here\n");
  assert.equal(r.covered, 0);
  assert.deepEqual(r.negated, []);
});

check(".gitignore: a negated line never counts as coverage", () => {
  const r = checkGitignore("!.env\n*.pem\n");
  assert.equal(r.covered, 1);
  assert.ok(r.missing.some((m) => m.id === "env"));
  assert.deepEqual(r.negated, ["!.env"]);
});

check(".gitignore: .env* covers both .env rules", () => {
  const r = checkGitignore(".env*\n");
  assert.equal(r.covered, 2);
  assert.ok(!r.missing.some((m) => m.id === "env"));
  assert.ok(!r.missing.some((m) => m.id === "env-variant"));
});

check(".gitignore: a scoped dir/.env line covers the .env rule", () => {
  const r = checkGitignore("config/.env\n");
  assert.ok(r.checks.find((c) => c.rule.id === "env")?.covered);
});

check("literalPrefix: takes the fixed head of a pattern, empty without one", () => {
  assert.equal(literalPrefix("sk-proj-[A-Za-z0-9_-]{20,}"), "sk-proj-");
  assert.equal(literalPrefix("sk-(?!proj-|svcacct-)[A-Za-z0-9]{48}"), "sk-");
  assert.equal(literalPrefix("AIza[0-9A-Za-z\\-_]{35}"), "AIza");
  assert.equal(literalPrefix("(?<![A-Za-z0-9])[a-f0-9]{64}(?![A-Za-z0-9])"), "");
  assert.equal(literalPrefix("gsk_[A-Za-z0-9]{20,}"), "gsk_");
});

check("hook: prefixes and uncatchable providers match the live detector list", () => {
  // Expected prefixes derived from DETECTORS itself: the hook table
  // in lib/prevention.ts must stay in sync with the scanner.
  const expected = new Set();
  const expectedUncatchable = [];
  for (const det of DETECTORS) {
    if (det.pattern === null) {
      if (!expectedUncatchable.includes(det.provider)) {
        expectedUncatchable.push(det.provider);
      }
      continue;
    }
    const prefix = literalPrefix(det.pattern.source);
    if (prefix.length >= 3) expected.add(prefix);
    else if (!expectedUncatchable.includes(det.provider)) {
      expectedUncatchable.push(det.provider);
    }
  }
  assert.deepEqual([...hookPrefixes()].sort(), [...expected].sort());
  assert.deepEqual(
    [...hookUncatchableProviders()].sort(),
    expectedUncatchable.sort(),
  );
  // Together AI has no fixed prefix; Mistral/Cohere are entropy-only.
  assert.ok(hookUncatchableProviders().includes("Together AI"));
  assert.ok(hookUncatchableProviders().includes("Mistral"));
  assert.ok(hookUncatchableProviders().includes("Cohere"));
  const hook = buildPrecommitHook();
  for (const p of hookPrefixes()) assert.ok(hook.includes(p), `hook missing ${p}`);
  assert.ok(hook.includes(".git/hooks/pre-commit"));
  assert.ok(hook.includes("chmod +x"));
  for (const provider of hookUncatchableProviders()) {
    assert.ok(hook.includes(provider), `hook must name ${provider} as uncatchable`);
  }
  assert.equal(HOOK_INSTALL_STEPS.length, 3);
});

check("repo hygiene: committed .env files flagged, .env.example recognised", () => {
  const h = checkRepoHygiene(
    [
      "src/index.ts",
      ".env",
      "config/.env.local",
      ".env.example",
      "README.md",
    ],
    null,
  );
  assert.equal(h.hasGitignore, false);
  assert.deepEqual(h.envFiles, [".env", "config/.env.local"]);
  assert.equal(h.hasEnvExample, true);
  assert.equal(h.gitignoreChecked, false);
  assert.ok(h.warnings.some((w) => w.includes("2 .env files committed")));
  assert.ok(h.warnings.some((w) => w.includes("No .gitignore")));
});

check("repo hygiene: clean repo warns about nothing", () => {
  const h = checkRepoHygiene(
    ["src/index.ts", ".gitignore", ".env.example"],
    ".env\n.env.*\n*.pem\n*.key\n*.p12\n*credentials*\n",
  );
  assert.equal(h.hasGitignore, true);
  assert.deepEqual(h.envFiles, []);
  assert.equal(h.hasEnvExample, true);
  assert.equal(h.gitignore?.covered, 6);
  assert.deepEqual(h.warnings, []);
});

check("repo hygiene: a thin .gitignore is flagged with the missing rules", () => {
  const h = checkRepoHygiene([".gitignore", "src/a.ts"], ".env\n");
  assert.ok(
    h.warnings.some((w) => w.includes("covers 1 of 6 secret-file rules")),
  );
  assert.ok(h.warnings.some((w) => w.includes("*.pem")));
});

check(".env.example: one placeholder line per known provider, unknown skipped", () => {
  const text = buildEnvExample(["OpenAI", "Groq", "Not A Provider"]);
  assert.ok(text.includes("OPENAI_API_KEY=your-openai-api-key-here"));
  assert.ok(text.includes("GROQ_API_KEY=your-groq-api-key-here"));
  assert.ok(!text.includes("Not A Provider"));
  assert.equal(envExampleProviders().length, 13);
});

check(".env.example: the real detectors find zero findings in it", () => {
  const text = buildEnvExample(envExampleProviders());
  const found = text
    .split("\n")
    .flatMap((line) => scanLine(line));
  assert.deepEqual(found, []);
});

console.log(`prevention: ${passed} checks passed`);
