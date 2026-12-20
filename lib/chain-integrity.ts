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
// "index-ready" means duplicate-prev absence ONLY. Counts cannot prove
// chain validity, adjacency, connectivity, or hash recomputation: a
// disconnected cycle component (rows whose prev/event hashes point at
// each other) alongside a genesis chain reconciles perfectly in every
// count here — distinct prev/event, one genesis, zero orphans — yet is
// not a single valid chain. The unique index is still safe to create
// in that state (no duplicate prev_hash exists to violate it), which
// is all indexReady claims.
//
// This module only defines the checks/DDL. Nothing here runs DDL;
// hosted migration needs separate approval. Full runbook:
// CHAIN-INTEGRITY-2026-12-19.md.

export const CHAIN_TABLES = ["vault_audit", "audit_events"] as const;
export type ChainTable = (typeof CHAIN_TABLES)[number];

/** Runtime allowlist — the union type alone does not stop a cast. */
export function assertChainTable(table: string): asserts table is ChainTable {
  if (!(CHAIN_TABLES as readonly string[]).includes(table)) {
    throw new Error(`not a chain table: ${table}`);
  }
}

/**
 * Aggregate fork/orphan counts for one chain table (read-only).
 * Includes every bucket the verdict needs: NULL prev, NULL event,
 * empty event, and genesis rows — a re-check that omits any of these
 * (as the first hosted diagnostic did) cannot gate DDL.
 */
export function chainCountsSql(table: ChainTable): string {
  assertChainTable(table);
  return `SELECT count(*)::int AS total,
    count(*) FILTER (WHERE prev_hash <> '')::int AS chained,
    count(*) FILTER (WHERE prev_hash = '')::int AS unchained,
    count(DISTINCT prev_hash) FILTER (WHERE prev_hash <> '')::int AS distinct_prev,
    count(DISTINCT event_hash) FILTER (WHERE event_hash <> '')::int AS distinct_event,
    count(*) FILTER (WHERE prev_hash IS NULL)::int AS null_prev,
    count(*) FILTER (WHERE event_hash IS NULL)::int AS null_event,
    count(*) FILTER (WHERE event_hash = '')::int AS empty_event,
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
 *
 * Deliberately NO "IF NOT EXISTS": a failed CONCURRENTLY build leaves
 * an INVALID index behind, and re-running with IF NOT EXISTS would
 * silently skip creation while forks keep succeeding. Without it, a
 * re-run fails loudly (already exists), forcing the operator through
 * indexVerificationSql below: valid+unique+right predicate = done;
 * invalid = dropInvalidPrevHashIndexSql, investigate, re-check, retry.
 */
export function uniquePrevHashIndexSql(table: ChainTable): string {
  assertChainTable(table);
  return `CREATE UNIQUE INDEX CONCURRENTLY ${table}_prev_hash_uidx
    ON ${table} (prev_hash) WHERE prev_hash <> ''`;
}

/**
 * Verify the index actually protects the chain — mere presence in
 * pg_indexes proves nothing (an invalid or non-unique index is listed
 * there too). Returns zero rows when the index does not exist.
 */
export function indexVerificationSql(table: ChainTable): string {
  assertChainTable(table);
  return `SELECT c.relname AS index_name,
    i.indisvalid, i.indisready, i.indisunique,
    i.indnatts, i.indnkeyatts,
    pg_get_expr(i.indpred, i.indrelid) AS predicate,
    (SELECT string_agg(a.attname, ',' ORDER BY a.attname)
       FROM pg_attribute a
       WHERE a.attrelid = i.indrelid AND a.attnum = ANY (i.indkey)
    ) AS index_columns,
    pg_get_indexdef(c.oid) AS index_def
    FROM pg_index i
    JOIN pg_class c ON c.oid = i.indexrelid
    JOIN pg_class t ON t.oid = i.indrelid
    JOIN pg_namespace n ON n.oid = t.relnamespace
    WHERE t.relname = '${table}'
      AND c.relname = '${table}_prev_hash_uidx'
      AND n.nspname = current_schema()`;
}

/**
 * Recovery for a failed CONCURRENTLY build ONLY: run after
 * indexVerificationSql shows indisvalid = false (or a wrong
 * definition), then investigate, re-run the fork check, and retry
 * uniquePrevHashIndexSql. Never drop a valid index to make a fork
 * insert succeed.
 */
export function dropInvalidPrevHashIndexSql(table: ChainTable): string {
  assertChainTable(table);
  return `DROP INDEX CONCURRENTLY IF EXISTS ${table}_prev_hash_uidx`;
}

/**
 * Pure check of one indexVerificationSql row. Fail-closed: anything
 * missing, mistyped, invalid, non-unique, wrong-column, or with the
 * wrong partial predicate is not protection.
 *
 * The predicate must match EXACTLY (anchored), not merely contain
 * `prev_hash <> ''`: a same-named index with a narrowed predicate
 * (`... AND false`, `... AND prev_hash <> 'abc'`) contains that text
 * yet protects nothing — proven on local Postgres 16, where fork
 * inserts succeeded under such an index while a substring check
 * passed. Likewise indnatts/indnkeyatts must both be 1: a unique
 * index on (prev_hash, lower(event_hash)) reports index_columns =
 * "prev_hash" (the expression key has no pg_attribute row) yet does
 * not stop duplicate prev_hash. An INCLUDE column also fails here —
 * over-strict, but our DDL has none and fail-closed is the point.
 */
export function indexVerificationOk(table: ChainTable, row: unknown): boolean {
  assertChainTable(table);
  if (row === null || typeof row !== "object") return false;
  const r = row as Record<string, unknown>;
  return (
    r.index_name === `${table}_prev_hash_uidx` &&
    r.indisvalid === true &&
    r.indisready === true &&
    r.indisunique === true &&
    r.indnatts === 1 &&
    r.indnkeyatts === 1 &&
    r.index_columns === "prev_hash" &&
    typeof r.predicate === "string" &&
    /^\(?\s*\(?"?prev_hash"?\)?(::text)?\s*<>\s*''(::text)?\s*\)?$/.test(
      r.predicate,
    )
  );
}

export interface ChainCounts {
  total: number;
  chained: number;
  unchained: number;
  distinctPrev: number;
  distinctEvent: number;
  nullPrev: number;
  nullEvent: number;
  emptyEvent: number;
  genesisRows: number;
}

export interface ChainVerdict {
  table: ChainTable;
  total: number;
  chained: number;
  unchained: number;
  forkGroups: number;
  forkRows: number;
  orphanPrev: number;
  /**
   * True only when duplicate-prev absence is established, i.e. the
   * unique index can be created. NOT a claim of chain validity,
   * adjacency, connectivity, or hash correctness (see header).
   */
  indexReady: boolean;
  reason: string;
}

const COUNT_FIELDS = [
  "total",
  "chained",
  "unchained",
  "distinctPrev",
  "distinctEvent",
  "nullPrev",
  "nullEvent",
  "emptyEvent",
  "genesisRows",
] as const;

/** A count is usable only as a finite, non-negative integer. */
function isValidCount(value: unknown): value is number {
  return (
    typeof value === "number" &&
    Number.isFinite(value) &&
    Number.isInteger(value) &&
    value >= 0
  );
}

const INDEX_READY_SCOPE =
  "index-ready = duplicate-prev absence only, not chain validity/adjacency";

export function verdictFor(
  table: ChainTable,
  counts: ChainCounts,
  forks: { c: number }[],
  orphanPrev: number,
): ChainVerdict {
  assertChainTable(table);

  // Fail closed on malformed inputs. NaN/Infinity/negative/fractional/
  // missing counts must never reach the comparisons below: NaN makes
  // every `>`/`!==` check lie in one direction or the other (e.g.
  // orphanPrev = NaN passes `orphanPrev > 0` as false), and a stale
  // diagnostic shape missing nullEvent/emptyEvent would otherwise
  // look clean. Types do not stop runtime callers, so validate here.
  const rawCounts: Record<string, unknown> =
    counts !== null && typeof counts === "object"
      ? (counts as unknown as Record<string, unknown>)
      : {};
  const invalid: string[] = [];
  for (const field of COUNT_FIELDS) {
    if (!isValidCount(rawCounts[field])) invalid.push(`counts.${field}`);
  }
  let forkRows = 0;
  if (!Array.isArray(forks)) {
    invalid.push("forks (not an array)");
  } else {
    forks.forEach((fork, i) => {
      // A fork group is HAVING count(*) > 1, so c must be an integer >= 2.
      if (
        fork === null ||
        typeof fork !== "object" ||
        !isValidCount((fork as { c?: unknown }).c) ||
        (fork as { c: number }).c < 2
      ) {
        invalid.push(`forks[${i}].c`);
      } else {
        forkRows += (fork as { c: number }).c;
      }
    });
  }
  if (!isValidCount(orphanPrev)) invalid.push("orphanPrev");

  const base = {
    table,
    total: rawCounts.total as number,
    chained: rawCounts.chained as number,
    unchained: rawCounts.unchained as number,
    forkGroups: Array.isArray(forks) ? forks.length : 0,
    forkRows,
    orphanPrev,
  };

  if (invalid.length > 0) {
    return {
      ...base,
      indexReady: false,
      reason:
        `invalid input (${invalid.join(", ")}) — fail closed, ` +
        `re-run the hosted re-check SQL; ${INDEX_READY_SCOPE}`,
    };
  }

  const problems: string[] = [];
  if (forks.length > 0)
    problems.push("FORKED: duplicate prev_hash groups — investigate, do not rewrite");
  if (counts.unchained > 0)
    problems.push("unchained legacy rows remain — backfill must verify no-op first");
  if (counts.nullPrev > 0)
    problems.push("NULL prev_hash rows exist — column nullability/schema drift");
  if (counts.nullEvent > 0)
    problems.push("NULL event_hash rows exist — column nullability/schema drift");
  if (counts.emptyEvent > 0)
    problems.push("empty event_hash rows exist — unchained/broken rows remain");
  if (counts.total !== counts.chained + counts.unchained + counts.nullPrev)
    problems.push("count reconciliation failed (total != chained+unchained+null)");
  if (counts.distinctPrev !== counts.chained)
    problems.push("distinct prev_hash != chained rows");
  if (counts.distinctEvent !== counts.chained)
    problems.push("duplicate/missing event_hash values");
  if (counts.chained > 0 && counts.genesisRows !== 1)
    problems.push(`genesis rows = ${counts.genesisRows}, expected exactly 1`);
  if (counts.chained === 0 && counts.genesisRows !== 0)
    problems.push(`genesis rows = ${counts.genesisRows} with no chained rows — inconsistent counts`);
  if (orphanPrev > counts.chained)
    problems.push("orphan count exceeds chained rows — inconsistent counts");
  else if (orphanPrev > 0)
    problems.push("orphan prev_hash rows — chain linkage broken");

  return {
    ...base,
    indexReady: problems.length === 0,
    reason:
      problems.length === 0
        ? `${INDEX_READY_SCOPE}: counts reconcile, one genesis, no forks/orphans/null/empty hashes, so the unique index can be created. ` +
          "This does NOT prove chain validity, adjacency, connectivity, or hash recomputation — " +
          "counts cannot exclude a disconnected cycle component alongside the genesis chain"
        : `${problems.join("; ")} — not index-ready (${INDEX_READY_SCOPE})`,
  };
}
