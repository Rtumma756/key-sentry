// Chain-integrity checks + unique prev_hash index proposal.
// Pins: partial index (legacy '' rows excluded, genesis included),
// CONCURRENTLY (no write lock, not in ensure*Tables), fork/orphan
// detection SQL, and verdict gating (index only when provably safe).
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const src = readFileSync(join(root, "lib/chain-integrity.ts"), "utf8");

let passed = 0;
function check(name, fn) {
  fn();
  passed++;
  console.log(`ok ${passed} - ${name}`);
}

check("index DDL is partial unique + CONCURRENTLY for both tables", () => {
  assert.match(src, /CREATE UNIQUE INDEX CONCURRENTLY IF NOT EXISTS \$\{table\}_prev_hash_uidx/);
  assert.match(src, /ON \$\{table\} \(prev_hash\) WHERE prev_hash <> ''/);
  assert.match(src, /CHAIN_TABLES = \["vault_audit", "audit_events"\]/);
});

check("fork SQL groups duplicate prev_hash, truncates hash output", () => {
  assert.match(src, /GROUP BY prev_hash HAVING count\(\*\) > 1/);
  assert.match(src, /left\(prev_hash, 12\)/);
});

check("orphan SQL excludes genesis and empty prev", () => {
  assert.match(src, /repeat\('0', 64\)/);
  assert.match(src, /NOT EXISTS/);
});

check("verdict blocks index on fork / unchained / orphan", () => {
  assert.match(src, /FORKED: duplicate prev_hash/);
  assert.match(src, /unchained legacy rows remain/);
  assert.match(src, /orphan prev_hash rows/);
});

check("no DDL is executed by this module", () => {
  assert.doesNotMatch(src, /sql`|sql\.query|@vercel\/postgres/);
});

console.log(`\nchain-integrity: ${passed} checks passed`);

// Executed verdict/SQL tests (not regex-only).
const { verdictFor, chainCountsSql, uniquePrevHashIndexSql } =
  await import("../lib/chain-integrity.ts");
const clean = { total: 3, chained: 3, unchained: 0, distinctPrev: 3, distinctEvent: 3, nullPrev: 0, genesisRows: 1 };
check("verdict: clean reconciled counts index-ready", () => {
  assert.equal(verdictFor("vault_audit", clean, [], 0).indexReady, true);
});
check("verdict: cycle/no-genesis blocked", () => {
  assert.equal(verdictFor("vault_audit", { ...clean, genesisRows: 0 }, [], 0).indexReady, false);
});
check("verdict: NULL prev + reconciliation blocked", () => {
  assert.equal(verdictFor("vault_audit", { total: 3, chained: 2, unchained: 0, distinctPrev: 2, distinctEvent: 2, nullPrev: 1, genesisRows: 1 }, [], 0).indexReady, false);
});
check("verdict: duplicate event_hash blocked", () => {
  assert.equal(verdictFor("vault_audit", { ...clean, distinctEvent: 2 }, [], 0).indexReady, false);
});
check("runtime allowlist rejects crafted table", () => {
  assert.throws(() => chainCountsSql("vault_audit; DROP TABLE x"), /not a chain table/);
  assert.match(uniquePrevHashIndexSql("audit_events"), /audit_events_prev_hash_uidx/);
});
console.log(`\nchain-integrity executed: ${passed} checks total`);
