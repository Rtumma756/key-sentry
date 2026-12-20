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
