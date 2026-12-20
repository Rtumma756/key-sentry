// Read-only hash-chain integrity checks + unique-index proposal.
//
// Why: the advisory lock (lib/vault-db.ts withChainLock) serializes new
// appends, but rows written before the lock could already be forked
// (two rows sharing one prev_hash). A partial unique index on
// prev_hash would make a fork impossible at the DB level — but it must
// NOT be created blind:
//   1. If hosted rows already fork, CREATE UNIQUE INDEX fails; the
//      fork must be investigated first, never silently rewritten
//      (rewriting audit hashes destroys the tamper evidence).
//   2. backfillVaultAuditChain() rewrites prev_hash in id order; with
//      the index present, a legacy-row backfill can transiently
//      collide with a not-yet-updated row. Create the index only
//      after backfill is verified a no-op (unchained = 0, dup = 0),
//      and treat any future legacy import as index-drop/recreate.
//   3. prev_hash = '' marks pre-chain rows, so the index is partial
//      (WHERE prev_hash <> ''). The genesis prev (64 zeros) appears
//      exactly once in a healthy chain, so it stays inside the index.
//
// This module only defines the checks/DDL. Nothing here runs DDL;
// hosted migration needs separate approval.

export const CHAIN_TABLES = ["vault_audit", "audit_events"] as const;
export type ChainTable = (typeof CHAIN_TABLES)[number];

/** Runtime allowlist — the union type alone does not stop a cast. */
export function assertChainTable(table: string): asserts table is ChainTable {
  if (!(CHAIN_TABLES as readonly string[]).includes(table)) {
    throw new Error(`not a chain table: ${table}`);
  }
}

/** Aggregate fork/orphan counts for one chain table (read-only). */
export function chainCountsSql(table: ChainTable): string {
  assertChainTable(table);
  return `SELECT count(*)::int AS total,
    count(*) FILTER (WHERE prev_hash <> '')::int AS chained,
    count(*) FILTER (WHERE prev_hash = '')::int AS unchained,
    count(DISTINCT prev_hash) FILTER (WHERE prev_hash <> '')::int AS distinct_prev,
    count(DISTINCT event_hash) FILTER (WHERE event_hash <> '')::int AS distinct_event,
    count(*) FILTER (WHERE prev_hash IS NULL)::int AS null_prev,
    count(*) FILTER (WHERE prev_hash = repeat('0', 64))::int AS genesis_rows
    FROM ${table}`;
}

/** Duplicate prev_hash groups = forks. Hash truncated in output. */
export function chainForksSql(table: ChainTable): string {
  assertChainTable(table);
  return `SELECT left(prev_hash, 12) AS prev_prefix, count(*)::int AS c,
    min(id)::int AS min_id, max(id)::int AS max_id
    FROM ${table} WHERE prev_hash <> ''
    GROUP BY prev_hash HAVING count(*) > 1 ORDER BY c DESC`;
}

/** Rows whose prev_hash points at no stored event_hash (excl. genesis). */
export function chainOrphansSql(table: ChainTable): string {
  assertChainTable(table);
  return `SELECT count(*)::int AS c FROM ${table} a
    WHERE a.prev_hash <> '' AND a.prev_hash <> repeat('0', 64)
    AND NOT EXISTS (SELECT 1 FROM ${table} b WHERE b.event_hash = a.prev_hash)`;
}

/**
 * Proposed DDL — DO NOT RUN without approval + fork check = 0.
 * CONCURRENTLY avoids a write lock on the hosted table; it cannot run
 * inside a transaction block, so it is a one-off migration step, not
 * part of ensure*Tables() first-use DDL.
 */
export function uniquePrevHashIndexSql(table: ChainTable): string {
  assertChainTable(table);
  return `CREATE UNIQUE INDEX CONCURRENTLY IF NOT EXISTS ${table}_prev_hash_uidx
    ON ${table} (prev_hash) WHERE prev_hash <> ''`;
}

export interface ChainVerdict {
  table: ChainTable;
  total: number;
  chained: number;
  unchained: number;
  forkGroups: number;
  forkRows: number;
  orphanPrev: number;
  /** True only when the unique index can be created safely. */
  indexReady: boolean;
  reason: string;
}

export function verdictFor(
  table: ChainTable,
  counts: {
    total: number;
    chained: number;
    unchained: number;
    distinctPrev: number;
    distinctEvent: number;
    nullPrev: number;
    genesisRows: number;
  },
  forks: { c: number }[],
  orphanPrev: number,
): ChainVerdict {
  assertChainTable(table);
  const forkRows = forks.reduce((sum, f) => sum + f.c, 0);
  const problems: string[] = [];
  if (forks.length > 0)
    problems.push("FORKED: duplicate prev_hash groups — investigate, do not rewrite");
  if (counts.unchained > 0)
    problems.push("unchained legacy rows remain — backfill must verify no-op first");
  if (counts.nullPrev > 0)
    problems.push("NULL prev_hash rows exist — column nullability/schema drift");
  if (counts.total !== counts.chained + counts.unchained + counts.nullPrev)
    problems.push("count reconciliation failed (total != chained+unchained+null)");
  if (counts.distinctPrev !== counts.chained)
    problems.push("distinct prev_hash != chained rows");
  if (counts.distinctEvent !== counts.chained)
    problems.push("duplicate/missing event_hash values");
  if (counts.chained > 0 && counts.genesisRows !== 1)
    problems.push(`genesis rows = ${counts.genesisRows}, expected exactly 1`);
  if (orphanPrev > 0)
    problems.push("orphan prev_hash rows — chain linkage broken");
  return {
    table,
    total: counts.total,
    chained: counts.chained,
    unchained: counts.unchained,
    forkGroups: forks.length,
    forkRows,
    orphanPrev,
    indexReady: problems.length === 0,
    reason:
      problems.length === 0
        ? "counts reconcile, one genesis, no forks/orphans — index can be created (adjacency/hash recomputation not proven by counts)"
        : problems.join("; "),
  };
}
