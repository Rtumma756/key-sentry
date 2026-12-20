// Regression tests for the audit hash-chain serializing lock.
//
// Both chains (vault_audit in lib/vault-db.ts, audit_events in
// lib/audit-db.ts) append by reading the last event_hash and inserting
// a row chained to it. Without serialization, two concurrent writers
// read the same last hash and fork the chain (same prev_hash twice).
// QUALITY-BAR.md carried this as a known limit; the fix is a
// transaction-scoped Postgres advisory lock around read-last + insert.
//
// These checks pin the mechanism in source (same pattern as
// tests/ui-benchmark.test.mjs): the lock must wrap the read and the
// insert on the SAME pooled client, commit/rollback/release must be
// unconditional, and the two chains must use distinct lock names.
// The lock's runtime semantics were proven against a real local
// Postgres (concurrent writers, no fork) — see
// PILOT-PREP-2026-12-19.md. Hosted-DB verification is still owed
// before claiming the chain is production-hardened.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (p) => readFileSync(join(root, p), "utf8");
const vaultDb = read("lib/vault-db.ts");
const auditDb = read("lib/audit-db.ts");

let passed = 0;
function check(name, fn) {
  fn();
  passed++;
  console.log(`ok ${passed} - ${name}`);
}

check("withChainLock takes a transaction-scoped advisory lock", () => {
  assert.match(vaultDb, /await client\.sql`BEGIN`/);
  assert.match(
    vaultDb,
    /SELECT pg_advisory_xact_lock\(hashtext\(\$\{lockName\}\)\)/,
  );
  assert.match(vaultDb, /await client\.sql`COMMIT`/);
});

check("withChainLock rolls back on error and always releases", () => {
  assert.match(vaultDb, /await client\.sql`ROLLBACK`/);
  assert.match(vaultDb, /finally \{\s*client\.release\(\);/);
});

check("the two chains use distinct lock names", () => {
  assert.match(vaultDb, /VAULT_AUDIT_CHAIN_LOCK = "keysentry:vault_audit_chain"/);
  assert.match(vaultDb, /AUDIT_EVENTS_CHAIN_LOCK = "keysentry:audit_events_chain"/);
});

check("vault insertAudit reads last hash and inserts under the lock", () => {
  const body = vaultDb.slice(vaultDb.indexOf("export async function insertAudit"));
  assert.match(body, /withChainLock\(VAULT_AUDIT_CHAIN_LOCK, async \(client\)/);
  assert.match(body, /client\.sql`\s*SELECT event_hash FROM vault_audit/);
  assert.match(body, /client\.sql`\s*INSERT INTO vault_audit/);
  // No unlocked pool-level chain write left in insertAudit.
  assert.doesNotMatch(body, /await sql`\s*(SELECT event_hash|INSERT INTO vault_audit)/);
});

check("vault backfill runs under the same lock", () => {
  const body = vaultDb.slice(
    vaultDb.indexOf("async function backfillVaultAuditChain"),
    vaultDb.indexOf("export async function listAudit"),
  );
  assert.match(body, /withChainLock\(VAULT_AUDIT_CHAIN_LOCK, async \(client\)/);
  assert.match(body, /client\.sql`\s*UPDATE vault_audit/);
});

check("agent insertAuditEvent reads last hash and inserts under the lock", () => {
  const body = auditDb.slice(
    auditDb.indexOf("export async function insertAuditEvent"),
    auditDb.indexOf("export interface AuditListFilters"),
  );
  assert.match(body, /withChainLock\(AUDIT_EVENTS_CHAIN_LOCK, async \(client\)/);
  assert.match(body, /client\.sql`\s*SELECT event_hash FROM audit_events/);
  assert.match(body, /client\.sql`\s*INSERT INTO audit_events/);
  assert.doesNotMatch(body, /await sql`\s*(SELECT event_hash|INSERT INTO audit_events)/);
  // Idempotent re-ingest preserved: duplicate event_id inserts nothing.
  assert.match(body, /ON CONFLICT \(event_id\) DO NOTHING/);
});

console.log(`\nchain-lock: ${passed} checks passed`);
