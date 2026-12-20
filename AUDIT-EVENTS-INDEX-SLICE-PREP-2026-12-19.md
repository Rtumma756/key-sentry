# KeySentry audit_events prev_hash index — slice prep (design only)
Dec 19, 2026 (Beta; NOT implemented, no hosted DDL run or authorized)

Companion to `CHAIN-INTEGRITY-2026-12-19.md`. This doc prepares the
`audit_events` slice so it can be built in one approved round. It
changes no code: `lib/audit-db.ts` is untouched by this prep, and
nothing here runs DDL anywhere.

## Current state (verified in code + hosted check)

- Hosted: `audit_events` **does not exist** (Dec 19/20 diagnostic;
  ensure/ingest never ran hosted). Nothing to fork-check today, and
  the concurrent DDL in the main runbook must not be run against a
  non-existent table.
- `lib/audit-db.ts` `ensureAuditTables()` runs on every audit
  helper call (ingest, list, chained list, count, last-hash):
  `CREATE TABLE IF NOT EXISTS audit_events (...)` with
  `event_hash`/`prev_hash TEXT NOT NULL DEFAULT ''`, then three
  non-unique `CREATE INDEX IF NOT EXISTS` (agent/session/run).
  No transaction wraps the sequence; each statement is its own
  round trip through the pool.
- Appends already serialize under the advisory lock
  (`insertAuditEvent` + `AUDIT_EVENTS_CHAIN_LOCK`); duplicate
  `event_id` re-ingest is `ON CONFLICT (event_id) DO NOTHING` and
  does not advance the chain. The unique index is defence-in-depth
  behind that lock, exactly as for `vault_audit`.
- "Index-ready = duplicate-prev absence only, not chain
  validity/adjacency" (see main runbook) applies here unchanged.

## Decision: non-concurrent unique index in first-creation ensure

Create the partial unique index inside `ensureAuditTables()`,
immediately after the table creation, **without** `CONCURRENTLY`:

- At first creation the table is empty, so there is no write-lock
  duration concern; a plain `CREATE UNIQUE INDEX` is transactional
  and, unlike `CONCURRENTLY`, a failed build leaves **no invalid
  index behind** (the statement rolls back atomically).
- `CONCURRENTLY` cannot run in a transaction and is the wrong tool
  for first-use DDL that must complete before the first insert in
  the same request.
- Because `ensureAuditTables()` runs on every call, the create must
  be idempotent — but bare `IF NOT EXISTS` is the trap from the
  main runbook: a same-named invalid/non-unique/wrong-predicate
  index (e.g. left by a manual concurrent attempt) would be
  silently skipped and forks would succeed. So idempotency comes
  from **create-if-absent + verify-every-time + fail closed**:
  after the create statement, run `indexVerificationSql` and throw
  unless `indexVerificationOk` passes. A bad pre-existing index
  then bricks audit routes loudly instead of silently unprotecting
  the chain — the correct failure direction for an audit trail.
- Race: two concurrent first-use requests both run ensure. Table
  and index creation are `IF NOT EXISTS`; if the loser still gets
  an already-exists error from the index create (Postgres can raise
  it under a creation race despite `IF NOT EXISTS`), the sketch
  below treats only that specific error as "re-verify and proceed
  if verification passes"; every other error propagates.

## Exact patch sketch (for the approved slice; not applied)

File: `lib/audit-db.ts`. Two hunks.

Hunk 1 — imports (after the `vault-db` import block):

```ts
import {
  indexVerificationOk,
  indexVerificationSql,
} from "./chain-integrity";
```

Hunk 2 — at the end of `ensureAuditTables()`, after the
`audit_events_run_idx` statement:

```ts
  // Fork defence-in-depth behind the chain advisory lock: one row
  // per prev_hash (legacy '' rows excluded, genesis included once).
  // Non-concurrent: at first creation the table is empty, and a
  // failed build leaves no invalid index. IF NOT EXISTS alone would
  // silently skip a same-named invalid/non-unique index, so verify
  // in pg_index on every ensure and fail closed on any mismatch.
  try {
    await sql`
      CREATE UNIQUE INDEX IF NOT EXISTS audit_events_prev_hash_uidx
      ON audit_events (prev_hash) WHERE prev_hash <> ''`;
  } catch (err) {
    // Concurrent first-use race can raise already-exists despite
    // IF NOT EXISTS; only that error may fall through to the
    // verification below. Anything else (e.g. duplicate prev_hash
    // in a pre-existing forked table) must propagate.
    if ((err as { code?: string })?.code !== "42P07") throw err;
  }
  const { rows } = await sql.query(indexVerificationSql("audit_events"));
  if (!indexVerificationOk("audit_events", rows[0])) {
    throw new Error(
      "audit_events prev_hash unique index missing/invalid/non-unique " +
        "— failing closed; see CHAIN-INTEGRITY-2026-12-19.md recovery",
    );
  }
```

Notes on the sketch:

- `sql.query(text)` is available: the `@vercel/postgres` `sql`
  export is a `VercelPool` (pg `Pool` subclass). The verification
  SQL interpolates only the allowlisted table name
  (`assertChainTable` inside the helper); no user input.
- Cost: ensure already issues 4 DDL statements per call; this adds
  1 DDL + 1 catalog SELECT per call. Acceptable at pilot scale and
  consistent with the existing pattern. Optional later optimisation:
  memoize a successful verification per process — only on success,
  and only with a test, since it would stop detecting an index
  dropped/invalidated mid-process-lifetime.
- No change to `insertAuditEvent`: under the lock it always sets
  `prev_hash` to genesis (empty table) or the tail `event_hash`.
  Interactions to keep in mind (test list below): duplicate
  `event_id` re-ingest computes `prev_hash` = current tail, hits
  `ON CONFLICT (event_id) DO NOTHING`, and does not collide with
  the prev index; a tail row with `event_hash=''` makes the next
  append fall back to genesis `prev_hash`, which the index then
  rejects — fail closed, same recovery as the vault legacy-tail
  case. A genuine fork attempt (lock bypassed) raises a unique
  violation to the caller; it is **not** swallowed by the
  `ON CONFLICT (event_id)` clause, which arbitrates only
  `event_id`.

## Failure modes + rollback

| Scenario | Behaviour with sketch | Operator action |
|---|---|---|
| Fresh DB, first ingest | Table + indexes created empty, verification passes, insert proceeds | None |
| Table pre-exists, clean chain, no index (ingest started before slice deploys) | First ensure after deploy creates index (brief write lock; pilot-scale table), verification passes | None; re-check SQL first if table is large |
| Table pre-exists **forked** | `CREATE UNIQUE INDEX` fails (duplicate key), error propagates, all audit routes fail closed; no invalid index left | Investigate fork — never rewrite hashes; do not drop anything to force creation |
| Same-named invalid/non-unique/wrong-predicate (incl. narrowed, e.g. `AND false`)/composite-or-expression-key index pre-exists | Create is skipped, verification fails, ensure throws fail-closed | `DROP INDEX CONCURRENTLY IF EXISTS audit_events_prev_hash_uidx;` then next ensure recreates + verifies; investigate how it got there |
| Concurrent first-use race | Loser may get `42P07`, falls through to verification; proceeds only if index is valid+unique+right predicate | None |
| Crash between table create and index create | Next ensure retries index creation; no insert can have happened through the app before ensure completes in that request | None |
| Index later dropped/invalidated externally | Next ensure recreates (absent) or throws (invalid present) | Investigate; recovery as above |

Rollback of the slice itself: revert the code deploy. If the index
was created, leaving it in place is harmless (it only rejects
forks) and is the recommended rollback state; dropping it is a
separate approved DDL (`DROP INDEX CONCURRENTLY IF EXISTS
audit_events_prev_hash_uidx;` after `pg_index` verification) and
must never be done to make a fork insert succeed. There is no data
migration to roll back: the slice adds no columns and rewrites no
rows.

## Pre-deploy hosted re-check (when the slice is approved)

The table may exist by then (any ingest creates it). Before
deploying, read-only:

```sql
SELECT to_regclass('audit_events') AS audit_events_table;
```

- `NULL` → first-creation path applies as designed.
- Non-null → run the main runbook's re-check SQL with
  `audit_events` substituted (counts incl. `null_prev`,
  `null_event`, `empty_event`, `genesis_rows`; forks; orphans) and
  require the same expected values / `verdictFor("audit_events",
  ...)` index-ready before deploy. A forked pre-existing table
  means the deploy would brick audit routes on first ensure —
  investigate first, deploy after.

Also confirm target-database identity (Preview vs production) as
in the main runbook before treating any hosted result as
production evidence.

## Tests for the slice (build round must include)

Already in place from this prep (no new code needed):
`indexVerificationSql`/`indexVerificationOk` executed tests,
fail-closed verdict inputs, disconnected-cycle wording pin, in
`tests/chain-integrity.test.mjs`.

To add with the patch:

1. Source pins (extend `tests/chain-integrity.test.mjs` or audit
   tests): ensure contains the non-concurrent partial unique index
   statement, the verification call, and the fail-closed throw;
   no `CONCURRENTLY` in `lib/audit-db.ts`.
2. Local Postgres 16 synthetic (torn down after), driving the real
   `ensureAuditTables`/`insertAuditEvent` against it if the harness
   allows, otherwise the exact SQL sequence:
   - fresh ensure → index exists, verification row passes;
     second ensure idempotent;
   - genesis insert ok; second genesis-prev insert rejected;
     multiple `prev_hash=''` rows allowed (partial index);
   - fork insert (duplicate non-empty prev) rejected;
   - duplicate `event_id` re-ingest returns null, no error, chain
     not advanced;
   - pre-forked table → ensure throws, and `pg_index` shows **no**
     invalid index left behind;
   - same-named non-unique index pre-seeded → ensure throws
     (verification), drop → ensure succeeds;
   - same-named invalid index pre-seeded (concurrent build on
     forked data, then forks removed) → ensure throws;
   - same-named narrowed-predicate (`WHERE prev_hash <> '' AND
     false`) and composite/expression-key (`(prev_hash,
     lower(event_hash))`) indexes pre-seeded → ensure throws
     (exact-predicate + indnatts/indnkeyatts=1 check; both shapes
     proven to admit forks while weaker checks passed);
   - concurrent first-ensure from two connections → both complete,
     exactly one valid index.
3. `npm test` + `npx tsc --noEmit` green; regression suite per
   QUALITY-BAR; independent QA + live-browser UAT on Preview
   (ingest → timeline shows chained events; duplicate ingest
   idempotent) before any promotion ask.

## Explicitly not in this prep

- No `lib/audit-db.ts` edit, no DDL code that could run hosted, no
  deploy, no commit — design + sketch only, per approval gates.
- No change to the vault_audit runbook order; the two indexes are
  independent slices with independent approvals.
