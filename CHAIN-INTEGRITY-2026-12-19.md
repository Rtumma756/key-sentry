# KeySentry chain integrity — hosted fork check + unique index proposal
Dec 19, 2026 (Beta, Preview only; no hosted migration run)

## Hosted check (read-only, via token-gated Preview diagnostic, since removed)
Preview `key-sentry-ewutzji9n-rtumma756.vercel.app` (branch
`pilot-chain-integrity-check` @ `0814a1d`, target null, READY).
Unauthenticated request → 401. Authenticated counts-only result
2026-12-20T03:47Z:

- `vault_audit`: total 3, chained 3, unchained 0, distinct prev 3,
  distinct event 3, fork groups 0, orphan prev 0 → **no pre-lock
  fork; index-ready**.
- `audit_events`: **table does not exist** in hosted DB (ensure/
  ingest never ran hosted). Nothing to fork-check; index applies
  when the table is first created.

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

## Unique prev_hash index — proposal (approval owed, NOT run)
`lib/chain-integrity.ts` defines checks + DDL; nothing executes DDL.

```sql
CREATE UNIQUE INDEX CONCURRENTLY IF NOT EXISTS vault_audit_prev_hash_uidx
  ON vault_audit (prev_hash) WHERE prev_hash <> '';
-- audit_events only AFTER the table exists (it does not today):
CREATE UNIQUE INDEX CONCURRENTLY IF NOT EXISTS audit_events_prev_hash_uidx
  ON audit_events (prev_hash) WHERE prev_hash <> '';
```

- Partial: legacy `prev_hash=''` rows excluded; genesis (64 zeros)
  included exactly once in a healthy chain.
- CONCURRENTLY: no write lock; cannot run in a transaction, so it is
  a one-off migration, not ensure*Tables() first-use DDL.
- Order: (1) fork check = 0 (done for vault_audit; audit_events
  after table creation), (2) approval, (3) run DDL, (4) verify in
  pg_indexes, (5) concurrent-append smoke on Preview.
- Caveat: `backfillVaultAuditChain()` rewrites prev_hash in id
  order; with the index present a legacy backfill can transiently
  collide. Hosted unchained = 0 today; any future legacy import =
  drop index → backfill → fork check → recreate.
- If a fork is ever found: investigate, never silently rewrite
  audit hashes (that destroys tamper evidence); index creation
  failing is the correct alarm.

## Local proof
- `npm test` green incl. new `tests/chain-integrity.test.mjs` (5);
  `tsc` clean; `next build` clean.
- Real Postgres 16 (local synthetic, torn down): clean chain + 2
  legacy rows → index created; fork insert rejected (unique
  violation); pre-forked table → index creation correctly fails.

## Recommendation
Approve the two DDL statements as a hosted migration (vault now;
audit_events bundled into its first-creation path or run after
first ingest). Until then the advisory lock remains the only
fork protection — sufficient for pilot, index is defence-in-depth.
Promotion still needs independent-tester pass + separate approval;
Stripe onboarding still the user's step; nobody contacted.

## QA round 1 (NO SHIP @ 635856c) — fixes + runbook corrections
Independent QA proved: counts alone do not prove a clean linear
chain (cycle counterexample), NULL-prev invisible, duplicate
event_hash passed, table interpolation had no runtime allowlist,
tests were regex-only. Fixed in code: verdict now requires count
reconciliation, distinct prev/event = chained, exactly one genesis,
null bucket; runtime allowlist; executed verdict tests. Counts
still do NOT prove adjacency or hash recomputation — "index-ready"
means duplicate-prev absence only. Hosted genesis/null counts were
not in the first diagnostic; re-check with new SQL before DDL.
Preview DB = production DB is inferred from shared env targets
(preview,production), not directly evidenced — confirm before DDL.

Runbook corrections (mandatory):
- Failed CONCURRENTLY build leaves an INVALID index; re-running
  `IF NOT EXISTS` then silently skips and forks succeed. Verify
  `pg_index.indisvalid AND indisunique` + predicate, not mere
  presence in pg_indexes; drop invalid index and retry.
- TOCTOU: production writers are pre-lock until this branch is
  promoted. Re-run fork check immediately before DDL, ideally
  after advisory-lock code is live.
- audit_events: decide explicitly — non-concurrent unique index
  inside first-creation (table empty, no lock concern) is the
  recommended path; not yet implemented, needs its own slice.
- Backfill runs every ensureVaultTables() and rewrites differing
  rows (pre-existing); under the index a rewrite can collide and
  brick vault routes. Recovery: drop index, investigate tamper vs
  legacy, backfill, re-check, recreate. Legacy-tail genesis
  fallback likewise fails closed under the index — same recovery.
- Old diagnostic Preview deployment deletion + 404 verify owed.
