# KeySentry chain integrity — hosted fork check + unique index runbook
Dec 19, 2026 (Beta, Preview only; no hosted migration run)

This is the single integrated runbook. QA round 1 corrections are
merged into the steps below; where earlier drafts of this file gave
different guidance (index DDL shape, step order, what "index-ready"
proves), this version supersedes them — do not follow any older copy.

## Definitions (read first)

- **Index-ready = duplicate-prev absence only, not chain
  validity/adjacency.** Counts cannot prove adjacency, connectivity,
  or hash recomputation. A disconnected cycle component (rows whose
  prev/event hashes point at each other) alongside a genesis chain
  reconciles perfectly in every count below — distinct prev/event =
  chained, exactly one genesis, zero forks/orphans — yet is not a
  single valid chain (proven on local Postgres 16, see Local proof).
  The unique index is still safe to create in that state, because no
  duplicate `prev_hash` exists to violate it. That is all the verdict
  in `lib/chain-integrity.ts` (`verdictFor`) claims, and its `reason`
  wording says so; a test pins that wording.
- The verdict **fails closed** on malformed inputs: NaN, negative,
  fractional, non-finite, mistyped, or missing counts/forks/orphan
  values (including a stale diagnostic shape missing the null/empty
  event buckets) yield `indexReady: false`, never a silent pass.
- Partial index: legacy `prev_hash=''` rows are excluded
  (`WHERE prev_hash <> ''`); genesis (64 zeros) is included exactly
  once in a healthy chain.

## Hosted check so far (read-only, diagnostic since removed)

Preview `key-sentry-ewutzji9n-rtumma756.vercel.app` (branch
`pilot-chain-integrity-check` @ `0814a1d`, target null, READY).
Unauthenticated request → 401. Authenticated counts-only result
2026-12-20T03:47Z:

- `vault_audit`: total 3, chained 3, unchained 0, distinct prev 3,
  distinct event 3, fork groups 0, orphan prev 0.
- `audit_events`: **table does not exist** in hosted DB (ensure/
  ingest never ran hosted).

Limits of that result — it does **not** by itself authorize DDL:

- Genesis-row, NULL-prev, NULL-event, and empty-event counts were
  not in that diagnostic. The hosted re-check SQL below (which
  includes all of them) must be run immediately before any DDL.
- Preview DB = production DB is inferred from shared env targets
  (preview,production), not directly evidenced. Confirm the target
  database identity explicitly before DDL.
- Production writers are pre-lock until this branch is promoted
  (TOCTOU): a fork could be written between check and DDL. Run the
  re-check immediately before DDL, ideally after the advisory-lock
  code is live in production or with writes paused.

Sensitive Vercel env values are not readable via the connector, so
the check ran inside a Preview deployment (same hosted DB) with a
one-time token (SHA-256 in code, token never committed); the route
was removed from HEAD immediately after; new Preview
`key-sentry-2vtwbfz6a-rtumma756.vercel.app` (@ `635856c`, READY,
home 200) no longer contains it in source. The OLD Preview
deployment still contains the token-gated route (deployments are
immutable); the one-time token was destroyed and only its SHA-256
is in that commit, so it is not practically callable — deleting
that old deployment needs Vercel access/approval and is owed.
Diagnostic-route 404 on the new Preview was not verified (approval
timeout on the check) — do not claim it.
No DDL, no writes, no row content returned.

## Hosted re-check SQL (read-only; run immediately before DDL)

These are exactly `chainCountsSql` / `chainForksSql` /
`chainOrphansSql("vault_audit")` from `lib/chain-integrity.ts`.
For `audit_events`, substitute the table name — but only after the
table exists (it does not today; see audit_events section).

```sql
SELECT count(*)::int AS total,
    count(*) FILTER (WHERE prev_hash <> '')::int AS chained,
    count(*) FILTER (WHERE prev_hash = '')::int AS unchained,
    count(DISTINCT prev_hash) FILTER (WHERE prev_hash <> '')::int AS distinct_prev,
    count(DISTINCT event_hash) FILTER (WHERE event_hash <> '')::int AS distinct_event,
    count(*) FILTER (WHERE prev_hash IS NULL)::int AS null_prev,
    count(*) FILTER (WHERE event_hash IS NULL)::int AS null_event,
    count(*) FILTER (WHERE event_hash = '')::int AS empty_event,
    count(*) FILTER (WHERE prev_hash = repeat('0', 64))::int AS genesis_rows
    FROM vault_audit;

SELECT left(prev_hash, 12) AS prev_prefix, count(*)::int AS c,
    min(id)::int AS min_id, max(id)::int AS max_id
    FROM vault_audit WHERE prev_hash <> ''
    GROUP BY prev_hash HAVING count(*) > 1 ORDER BY c DESC;

SELECT count(*)::int AS c FROM vault_audit a
    WHERE a.prev_hash <> '' AND a.prev_hash <> repeat('0', 64)
    AND NOT EXISTS (SELECT 1 FROM vault_audit b WHERE b.event_hash = a.prev_hash);
```

Expected before DDL (all must hold; feed the numbers to
`verdictFor`, which enforces the same rules and fails closed on
malformed input):

- `total = chained`, `unchained = 0`, `null_prev = 0`,
  `null_event = 0`, `empty_event = 0`
- `distinct_prev = chained`, `distinct_event = chained`
- `genesis_rows = 1` (when `chained > 0`)
- fork query returns **no rows**; orphan count `= 0`

If a fork (or null/empty hash) is found: stop, investigate, never
silently rewrite audit hashes — that destroys tamper evidence.
Index creation failing is the correct alarm.

## vault_audit unique index — runbook (approval owed, NOT run)

`lib/chain-integrity.ts` defines the checks + DDL strings; nothing
in the app executes DDL.

Order of operations (the only approved order):

1. Confirm the target database identity (Preview vs production —
   see limits above) and that advisory-lock code is live for
   production writers, or pause writes.
2. Run the hosted re-check SQL above, immediately before DDL.
   All expected values must hold.
3. Get explicit approval for the hosted DDL.
4. Create the index (one-off migration; `CONCURRENTLY` cannot run
   inside a transaction block, so this is not `ensure*Tables()`
   first-use DDL):

   ```sql
   CREATE UNIQUE INDEX CONCURRENTLY vault_audit_prev_hash_uidx
     ON vault_audit (prev_hash) WHERE prev_hash <> '';
   ```

   **No `IF NOT EXISTS` — deliberately.** A failed `CONCURRENTLY`
   build leaves an INVALID index behind; re-running a variant with
   `IF NOT EXISTS` would silently skip creation while forks keep
   succeeding (demonstrated locally: with the invalid index present
   a fork insert succeeded). Without it, a re-run fails loudly with
   "already exists", forcing step 5. Do not add it back.
5. Verify in `pg_index` — mere presence in `pg_indexes` proves
   nothing (invalid and non-unique indexes are listed there too).
   This is `indexVerificationSql("vault_audit")`:

   ```sql
   SELECT c.relname AS index_name,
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
       WHERE t.relname = 'vault_audit'
         AND c.relname = 'vault_audit_prev_hash_uidx'
         AND n.nspname = current_schema();
   ```

   Pass = exactly one row with `indisvalid = t`, `indisready = t`,
   `indisunique = t`, `indnatts = 1`, `indnkeyatts = 1`,
   `predicate = (prev_hash <> ''::text)` **exactly** (a narrowed
   predicate such as `... AND false` contains the right text yet
   protects nothing), `index_columns = prev_hash` (a composite/
   expression key such as `(prev_hash, lower(event_hash))` also
   reports `prev_hash` here — hence the key-count check).
   `indexVerificationOk` in `lib/chain-integrity.ts` encodes exactly
   this, fail-closed; both impostor shapes were proven locally to
   let fork inserts succeed while a substring/columns-only check
   passed (independent QA, Dec 19/20).
   Zero rows = index absent; do not proceed as if protected.
6. If verification shows `indisvalid = f` (failed concurrent
   build) or a wrong definition: drop the invalid index, then go
   back to step 2 (investigate why the build failed — a duplicate
   `prev_hash` means a fork exists) before retrying step 4:

   ```sql
   DROP INDEX CONCURRENTLY IF EXISTS vault_audit_prev_hash_uidx;
   ```

   Never drop a **valid** index to make a fork insert succeed.
7. Post-create smoke: confirm a duplicate-`prev_hash` insert is
   rejected. Prefer a rolled-back probe over writing synthetic
   audit rows into the hosted table; any probe that writes needs
   its own approval and cleanup plan. Until this is done, claim
   only "index created and verified", not "smoke-tested".

### Backfill caveat (applies after the index exists)

`backfillVaultAuditChain()` runs on every `ensureVaultTables()`
and rewrites rows whose stored hashes differ from recomputed ones
(pre-existing behaviour). Under the unique index such a rewrite
can transiently collide and brick vault routes; the legacy-tail
genesis fallback (tail `event_hash=''` → next prev = genesis)
likewise fails closed under the index. Recovery, in order: drop
the index (step 6 statement), investigate tamper vs legacy import,
run/verify backfill, re-run the re-check SQL (step 2), recreate
and re-verify (steps 4–5). Any future legacy import follows the
same drop → backfill → re-check → recreate path. Hosted
`unchained = 0` in the first diagnostic, so no backfill rewrite is
expected today — the re-check in step 2 is what proves it at DDL
time.

## audit_events — separate slice, not this DDL

The table does not exist hosted today, so there is nothing to
index and the concurrent DDL above must **not** be run against it
(it would fail, and a later table creation would not inherit it).
Recommended path, decided explicitly: a **non-concurrent** unique
index inside first-creation `ensureAuditTables()` (table starts
empty, no write-lock concern), with post-creation `pg_index`
verification that fails closed. Full design, exact patch sketch,
failure/rollback, and test list:
`AUDIT-EVENTS-INDEX-SLICE-PREP-2026-12-19.md`. Not implemented;
needs its own slice + approval. Until then the advisory lock is
the only fork protection for that chain.

## Local proof

- `tests/chain-integrity.test.mjs` (26 checks, executed verdict/SQL
  tests, not regex-only): clean/empty/cycle verdicts, null/empty
  event blocking, NaN/negative/fractional/non-finite/missing input
  fail-closed across every count field + forks + orphan, stale
  diagnostic shape blocked, disconnected-cycle reason wording
  pinned, DDL has no `IF NOT EXISTS`, verification SQL +
  `indexVerificationOk` true/false cases, runtime table allowlist.
- Real Postgres 16 (local synthetic, torn down), running the exact
  helper SQL strings: genesis chain + disconnected cycle counts
  reconcile (`4|4|0|4|4|0|0|0|1`, orphans 0) — the cycle is
  invisible to counts, hence the wording above; adding a NULL-prev
  and an empty-event row shows `null_prev=1, empty_event=1` while
  `distinct_event` still equals `chained`, hence the explicit
  buckets. Index created concurrently; verification row
  `indisvalid/indisready/indisunique = t`, predicate
  `(prev_hash <> ''::text)`, columns `prev_hash`; re-running create
  fails loudly ("already exists"); fork insert rejected (unique
  violation). Pre-forked table: concurrent create fails and leaves
  `indisvalid=f, indisready=f`; a fork insert then **succeeds**
  (the trap); drop-invalid → remove synthetic forks → recreate →
  verification passes again.
- `npm test` and `npx tsc --noEmit`: see the prep report for the
  run that accompanies this revision.

## Recommendation

Approve the `vault_audit` DDL only as the runbook above (target-DB
confirmation + immediate re-check + create without `IF NOT EXISTS`
+ `pg_index` verification), ideally after advisory-lock code is
live in production. Approve the `audit_events` first-creation
index as its own slice per the prep doc. Until then the advisory
lock remains the only fork protection — sufficient for pilot, the
index is defence-in-depth. Promotion still needs
independent-tester pass + separate approval; Stripe onboarding
still the user's step; nobody contacted. Old diagnostic Preview
deployment deletion + 404 verify still owed.

## QA round 1 (NO SHIP @ 635856c) — disposition

Independent QA proved: counts alone do not prove a clean linear
chain (cycle counterexample), NULL-prev was invisible, duplicate
`event_hash` passed, table interpolation had no runtime allowlist,
tests were regex-only. All corrections are integrated above and in
code (verdict reconciliation + genesis + null/empty buckets,
runtime allowlist, executed tests, fail-closed inputs,
disconnected-cycle wording, `IF NOT EXISTS` removal + `pg_index`
verification + invalid-index recovery, TOCTOU/backfill/audit_events
decisions). This section is history only; the runbook above is the
operative guidance.
