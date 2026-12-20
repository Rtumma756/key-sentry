// Server-only vault store: Vercel Postgres (free tier, Neon-backed).
//
// Tables are created on first use. The ciphertext is the only secret
// column; every read path that leaves this module strips it out, so list
// and audit responses are masked by construction. Full values are
// decrypted only inside the reveal route, after the admin check.
//
// No database? Every helper throws VaultNotConfigured and the routes
// answer 503 with setup instructions instead of failing open.

import { sql, type VercelPoolClient } from "@vercel/postgres";
import { VaultNotConfigured } from "./vault-crypto";
import {
  computeEventHash,
  GENESIS_PREV_HASH,
  type AuditEvent,
} from "./audit-redact";

export interface VaultEntryRow {
  id: string;
  provider: string;
  masked: string;
  fingerprint: string;
  source: string;
  file: string;
  line: number;
  severity: string;
  status: "active" | "rotated" | "expired";
  storedAt: string;
  rotatedAt: string | null;
}

export interface VaultAuditRow {
  id: number;
  entryId: string | null;
  action: string;
  actor: string;
  detail: string;
  createdAt: string;
  /** Hash-chain values ("" for rows written before chaining). */
  prevHash: string;
  eventHash: string;
}

export function isDbConfigured(): boolean {
  return Boolean(process.env.POSTGRES_URL || process.env.DATABASE_URL);
}

export function requireDbConfigured(): void {
  if (!isDbConfigured()) {
    throw new VaultNotConfigured(
      "No Postgres database is connected. In Vercel: Storage → Create → " +
        "Postgres (free tier), then redeploy.",
    );
  }
}

/**
 * Run `fn` inside a transaction holding a Postgres advisory lock, so
 * hash-chain appends are serialized across concurrent serverless
 * instances. Without this, two writers can both read the same last
 * event_hash and insert rows with the same prev_hash — forking the
 * chain. The lock is transaction-scoped (`pg_advisory_xact_lock`), so
 * it is released on COMMIT/ROLLBACK even if the instance dies.
 * One lock per transaction, so no lock-ordering deadlock is possible.
 */
export async function withChainLock<T>(
  lockName: string,
  fn: (client: VercelPoolClient) => Promise<T>,
): Promise<T> {
  const client = await sql.connect();
  try {
    await client.sql`BEGIN`;
    await client.sql`SELECT pg_advisory_xact_lock(hashtext(${lockName}))`;
    const result = await fn(client);
    await client.sql`COMMIT`;
    return result;
  } catch (err) {
    try {
      await client.sql`ROLLBACK`;
    } catch {
      // Connection already gone; the transaction (and lock) die with it.
    }
    throw err;
  } finally {
    client.release();
  }
}

/** Advisory-lock names, one per hash chain. */
export const VAULT_AUDIT_CHAIN_LOCK = "keysentry:vault_audit_chain";
export const AUDIT_EVENTS_CHAIN_LOCK = "keysentry:audit_events_chain";

export async function ensureVaultTables(): Promise<void> {
  requireDbConfigured();
  await sql`
    CREATE TABLE IF NOT EXISTS vault_entries (
      id TEXT PRIMARY KEY,
      provider TEXT NOT NULL,
      masked TEXT NOT NULL,
      fingerprint TEXT NOT NULL,
      source TEXT NOT NULL DEFAULT '',
      file_path TEXT NOT NULL DEFAULT '',
      line_no INTEGER NOT NULL DEFAULT 0,
      severity TEXT NOT NULL DEFAULT 'high',
      status TEXT NOT NULL DEFAULT 'active',
      iv TEXT NOT NULL,
      ciphertext TEXT NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      rotated_at TIMESTAMPTZ
    )`;
  await sql`
    CREATE TABLE IF NOT EXISTS vault_audit (
      id SERIAL PRIMARY KEY,
      entry_id TEXT,
      action TEXT NOT NULL,
      actor TEXT NOT NULL DEFAULT 'admin',
      detail TEXT NOT NULL DEFAULT '',
      created_at TIMESTAMPTZ NOT NULL DEFAULT now()
    )`;
  // Hash chain for the vault audit log (same scheme as the agent audit
  // trail: event_hash = sha256(canonical_json(event) + prev_hash)).
  // Added after launch, so existing rows chain on first use — see
  // backfillVaultAuditChain below.
  await sql`
    ALTER TABLE vault_audit ADD COLUMN IF NOT EXISTS prev_hash TEXT NOT NULL DEFAULT ''`;
  await sql`
    ALTER TABLE vault_audit ADD COLUMN IF NOT EXISTS event_hash TEXT NOT NULL DEFAULT ''`;
  await backfillVaultAuditChain();
  // One entry per distinct key (dedup by fingerprint, like the CLI).
  await sql`
    CREATE UNIQUE INDEX IF NOT EXISTS vault_entries_fingerprint_idx
    ON vault_entries (fingerprint)`;
}

function rowToEntry(row: Record<string, unknown>): VaultEntryRow {
  return {
    id: String(row.id),
    provider: String(row.provider),
    masked: String(row.masked),
    fingerprint: String(row.fingerprint),
    source: String(row.source ?? ""),
    file: String(row.file_path ?? ""),
    line: Number(row.line_no ?? 0),
    severity: String(row.severity ?? "high"),
    status: String(row.status ?? "active") as VaultEntryRow["status"],
    storedAt: String(row.created_at),
    rotatedAt: row.rotated_at ? String(row.rotated_at) : null,
  };
}

export async function listVaultEntries(): Promise<VaultEntryRow[]> {
  await ensureVaultTables();
  const { rows } = await sql`
    SELECT id, provider, masked, fingerprint, source, file_path, line_no,
           severity, status, created_at, rotated_at
    FROM vault_entries ORDER BY created_at DESC`;
  return rows.map(rowToEntry);
}

export async function insertVaultEntry(entry: {
  id: string;
  provider: string;
  masked: string;
  fingerprint: string;
  source: string;
  file: string;
  line: number;
  severity: string;
  iv: string;
  ciphertext: string;
}): Promise<void> {
  await ensureVaultTables();
  await sql`
    INSERT INTO vault_entries
      (id, provider, masked, fingerprint, source, file_path, line_no,
       severity, status, iv, ciphertext)
    VALUES (${entry.id}, ${entry.provider}, ${entry.masked},
            ${entry.fingerprint}, ${entry.source}, ${entry.file},
            ${entry.line}, ${entry.severity}, 'active',
            ${entry.iv}, ${entry.ciphertext})
    ON CONFLICT (fingerprint) DO NOTHING`;
}

/** Full row INCLUDING the sealed secret — reveal route only. */
export async function getVaultEntrySealed(
  id: string,
): Promise<{ entry: VaultEntryRow; iv: string; ciphertext: string } | null> {
  await ensureVaultTables();
  const { rows } = await sql`
    SELECT id, provider, masked, fingerprint, source, file_path, line_no,
           severity, status, created_at, rotated_at, iv, ciphertext
    FROM vault_entries WHERE id = ${id}`;
  if (rows.length === 0) return null;
  const row = rows[0];
  return {
    entry: rowToEntry(row),
    iv: String(row.iv),
    ciphertext: String(row.ciphertext),
  };
}

export async function setVaultEntryStatus(
  id: string,
  status: "rotated" | "expired",
): Promise<boolean> {
  await ensureVaultTables();
  const { rowCount } = await sql`
    UPDATE vault_entries
    SET status = ${status}, rotated_at = now()
    WHERE id = ${id}`;
  return (rowCount ?? 0) > 0;
}

/**
 * Permanently remove an entry (admin only, via the delete route).
 * Returns the provider name for the audit entry, or null when no such
 * entry exists. The row — ciphertext included — is deleted; nothing
 * about the key is returned to the caller.
 */
export async function deleteVaultEntry(id: string): Promise<string | null> {
  await ensureVaultTables();
  const { rows } = await sql`
    DELETE FROM vault_entries WHERE id = ${id} RETURNING provider`;
  return rows.length > 0 ? String(rows[0].provider) : null;
}

export async function insertAudit(
  entryId: string | null,
  action: string,
  actor: string,
  detail: string,
): Promise<void> {
  await ensureVaultTables();
  // Chain this entry onto the previous one. The hash covers the
  // entry's own fields plus prev_hash — the same scheme as the agent
  // audit trail (lib/audit-redact.ts). created_at is DB-generated so
  // it is not part of the hashed event. The read-last-hash + insert
  // runs under the chain advisory lock so concurrent writers cannot
  // fork the chain (same prev_hash twice).
  await withChainLock(VAULT_AUDIT_CHAIN_LOCK, async (client) => {
    const { rows: lastRows } = await client.sql`
      SELECT event_hash FROM vault_audit ORDER BY id DESC LIMIT 1`;
    const prevHash =
      lastRows.length > 0 && lastRows[0].event_hash
        ? String(lastRows[0].event_hash)
        : GENESIS_PREV_HASH;
    const event = {
      entry_id: entryId,
      action,
      actor,
      detail,
      prev_hash: prevHash,
    } as AuditEvent;
    const eventHash = computeEventHash(event, prevHash);
    await client.sql`
      INSERT INTO vault_audit (entry_id, action, actor, detail, prev_hash, event_hash)
      VALUES (${entryId}, ${action}, ${actor}, ${detail}, ${prevHash}, ${eventHash})`;
  });
}

/**
 * Chain rows written before hash-chaining existed (their event_hash
 * is ""). Walks the whole log in id order from the genesis hash and
 * updates only rows whose stored hashes differ from the recomputed
 * ones, so the pass is idempotent and never rewrites a correct row.
 * Runs inside ensureVaultTables, i.e. on first vault use after deploy.
 */
async function backfillVaultAuditChain(): Promise<void> {
  // Same chain lock as insertAudit: a backfill racing an insert could
  // otherwise rewrite hashes underneath the new row.
  await withChainLock(VAULT_AUDIT_CHAIN_LOCK, async (client) => {
    const { rows } = await client.sql`
      SELECT id, entry_id, action, actor, detail, prev_hash, event_hash
      FROM vault_audit ORDER BY id ASC`;
    let prevHash = GENESIS_PREV_HASH;
    for (const r of rows) {
      const event = {
        entry_id: r.entry_id ? String(r.entry_id) : null,
        action: String(r.action),
        actor: String(r.actor),
        detail: String(r.detail ?? ""),
        prev_hash: prevHash,
      } as AuditEvent;
      const eventHash = computeEventHash(event, prevHash);
      if (
        String(r.prev_hash ?? "") !== prevHash ||
        String(r.event_hash ?? "") !== eventHash
      ) {
        await client.sql`
          UPDATE vault_audit SET prev_hash = ${prevHash}, event_hash = ${eventHash}
          WHERE id = ${Number(r.id)}`;
      }
      prevHash = eventHash;
    }
  });
}

export async function listAudit(limit = 100): Promise<VaultAuditRow[]> {
  await ensureVaultTables();
  const { rows } = await sql`
    SELECT id, entry_id, action, actor, detail, created_at, prev_hash, event_hash
    FROM vault_audit ORDER BY created_at DESC, id DESC LIMIT ${limit}`;
  return rows.map((r) => ({
    id: Number(r.id),
    entryId: r.entry_id ? String(r.entry_id) : null,
    action: String(r.action),
    actor: String(r.actor),
    detail: String(r.detail ?? ""),
    createdAt: String(r.created_at),
    prevHash: String(r.prev_hash ?? ""),
    eventHash: String(r.event_hash ?? ""),
  }));
}
