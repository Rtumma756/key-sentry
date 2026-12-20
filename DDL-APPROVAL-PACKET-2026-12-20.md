# KeySentry vault_audit unique-index DDL — approval packet
Dec 20, 2026 (Beta; NO DDL run, NO promotion, NO deletion, read-only checks only)

Companions: `CHAIN-INTEGRITY-2026-12-19.md` (operative runbook),
`AUDIT-EVENTS-INDEX-SLICE-PREP-2026-12-19.md` (separate slice, not
this DDL), `PILOT-PREP-2026-12-19.md`, `QUALITY-BAR.md`.

## Recommendation (decision owed from Rakesh — smallest ask)

**Approve Option A as one conditional packet:** (1) a one-time
token-gated, counts-only diagnostic Preview deploy to run the fresh
hosted re-check + target-identity + index-catalog queries below;
(2) **only if** every expected value holds, the single
`vault_audit` DDL in this packet in the same session, immediately
after the re-check; (3) `pg_index` verification; (4) deletion of
the diagnostic deployments (old + new) after. Lock-branch
promotion to production remains a separate tester + approval gate.

- Option B: promote the advisory-lock branch first (independent
  tester pass + separate promotion approval), then re-check + DDL.
  Cleanest TOCTOU posture, slower, two approval rounds.
- Option C: do nothing. Production writers stay pre-lock and
  unprotected against a fork; the index is defence-in-depth, so
  this is survivable for pilot but leaves the known limit open.

Why A over B: the table is tiny (3 rows at last check), the
concurrent build itself fails loudly if a fork lands during it,
and the immediate re-check bounds the TOCTOU window to minutes.
Residual risk is stated under Risks; if Rakesh prefers zero
pre-lock DDL, B is the fallback and this packet still applies
unchanged after promotion.

## What was re-checked today (Dec 20, 2026, read-only)

Fresh hosted **row counts could not be re-run today** under the
read-only gates, for three independent reasons (all verified, not
assumed):

1. The DB connection is a Vercel **sensitive** env var:
   `get_project_env` for `POSTGRES_URL` (id `lnTgfR1gFR9zjwic`)
   returned an empty value (`decrypted: false`). No connection
   secret was printed or stored; there is no local `.env` and no
   Neon connector. Direct SELECT from the VM is therefore not
   available.
2. Every app route that touches these tables calls an
   `ensure*Tables()` first (`listAudit` → `ensureVaultTables` →
   CREATE/ALTER + `backfillVaultAuditChain` UPDATEs). Calling
   `/api/vault/audit`, `/api/audit`, `/api/posture`, etc. is
   **not** read-only, so none was called.
3. The only remaining read path is a diagnostic deployment, which
   is an external deploy and needs the approval asked above
   (same method as the Dec 19 check; route since removed).

So the last hosted numbers remain the Dec 20 03:47Z diagnostic:
`vault_audit` total 3, chained 3, unchained 0, distinct prev 3,
distinct event 3, fork groups 0, orphans 0; `audit_events` table
does not exist hosted. That diagnostic omitted genesis/NULL/empty
buckets, so it **cannot gate DDL** — `verdictFor` fails closed on
that stale shape (pinned by test). The fresh re-check in this
packet is mandatory, not a formality.

Fresh evidence gathered today (~14:34–14:36Z):

- Production `https://key-sentry-inky.vercel.app/` → 200.
  Production deployment `key-sentry-4hbxk33lk-rtumma756.vercel.app`,
  target `production`, READY, branch `main` @ `9bcb65b` (Dec 18).
  The advisory-lock code is **not** in `main`
  (`git merge-base --is-ancestor 3153d1a main` = false; no
  `withChainLock`/`pg_advisory` in `9bcb65b` lib/) — production
  writers are pre-lock, confirming the TOCTOU note.
- Lock Preview `key-sentry-1pqpsx11h-rtumma756.vercel.app`
  (`pilot-audit-chain-lock` @ `3153d1a`) → 200, READY.
  Chain-integrity Preview `key-sentry-2vtwbfz6a-rtumma756.vercel.app`
  (@ `635856c`) → 200; newest Preview
  `key-sentry-ojbhvdijt-rtumma756.vercel.app`
  (`pilot-chain-integrity-check` @ `06f195a`, Dec 20 04:00Z) → 200.
- Old diagnostic Preview
  `key-sentry-ewutzji9n-rtumma756.vercel.app` (@ `0814a1d`) still
  exists, READY, home 200; its `/api/chain-integrity` → **401**
  (route present, token-gated, unauthenticated; token destroyed,
  only SHA-256 in that commit). It was **not** deleted.
- Diagnostic-route **404 now verified** (owed item closed):
  `/api/chain-integrity` → 404 on `2vtwbfz6a`, on `ojbhvdijt`,
  and on production.
- Production runtime logs, last 50 min grouped by path: no log
  groups (Hobby retention is 1 hour, so this says nothing about
  the ~11 h since the diagnostic; it only shows no current
  production function traffic).
- Local QA: `npm test` exit 0, 196 ok checks, 0 failures
  (incl. 26 executed chain-integrity checks); `npx tsc --noEmit`
  exit 0. Working tree note: `lib/chain-integrity.ts`,
  `tests/chain-integrity.test.mjs`, `CHAIN-INTEGRITY-2026-12-19.md`
  carry uncommitted QA-fix changes beyond `06f195a`, and the
  audit-events prep doc is untracked — the `ojbhvdijt` Preview
  does not contain them. Commit/push is a separate step, not done
  here.

## Target-database confirmation (redacted, no secrets)

- Vercel project `key-sentry` (`prj_m0ykHss27VlRQBPpZ6iD00uvsdFs`,
  team `team_RioNrdga3Q1JDQxnbYBPW1HM`) owns
  `key-sentry-inky.vercel.app` plus the Preview hostnames above —
  one project for production and both Previews.
- One Neon integration configuration (`icfg_UHciOoU37nAPM1n05wrnEprc`,
  slug `neon`) on the team.
- Env metadata (values not read): every `POSTGRES_*` variable —
  including `POSTGRES_URL` (`lnTgfR1gFR9zjwic`),
  `POSTGRES_URL_NON_POOLING`, `POSTGRES_HOST`,
  `POSTGRES_NEON_PROJECT_ID` (`rNZXKXHkUxXui4eQ`),
  `POSTGRES_DATABASE`, `POSTGRES_USER` — is a **single record**
  with target `['preview', 'production']`, no branch scope,
  created 2026-11-19. There is no separate Preview database
  configuration: **Preview and production point at the same Neon
  database** by construction. (`VAULT_ENCRYPTION_KEY` /
  `VAULT_ADMIN_PASS` are production-only, which is why Preview
  vault routes fail closed while a direct-SQL diagnostic works.)
- Therefore the Dec 19 diagnostic numbers, and the fresh re-check
  in this packet when run from a Preview of this project, describe
  the production database, and the DDL target below is that same
  database. The diagnostic must still return identity evidence
  from inside the DB (next section) so this does not rest on env
  metadata alone.

## Exact DDL proposed (one statement; nothing else)

```sql
CREATE UNIQUE INDEX CONCURRENTLY vault_audit_prev_hash_uidx
  ON vault_audit (prev_hash) WHERE prev_hash <> '';
```

- No `IF NOT EXISTS`, deliberately (failed concurrent build leaves
  an INVALID index; `IF NOT EXISTS` would silently skip and forks
  would keep succeeding — proven locally, see runbook).
- `CONCURRENTLY`: no write lock held for the build; cannot run in
  a transaction block; one-off migration, not `ensure*Tables()`.
- `audit_events`: **no DDL in this packet.** The table does not
  exist hosted; its index is the separate first-creation slice in
  `AUDIT-EVENTS-INDEX-SLICE-PREP-2026-12-19.md` with its own
  approval. Do not run the statement above against it.
- Index presence today: no code path in production `main` or the
  Preview branches creates `vault_audit_prev_hash_uidx`
  (`ensureVaultTables` creates only `vault_entries_fingerprint_idx`),
  so it is absent by construction; the fresh re-check must still
  confirm absence in `pg_index` before creation (zero rows from
  the verification query), because hosted catalog state was not
  directly read today.

## Order of operations (only approved order)

1. Rakesh approves Option A (or B, after lock promotion).
2. Deploy the one-time diagnostic (token-gated, counts/identity/
   catalog only, no row content, token SHA-256 in code, token
   never committed — same pattern as Dec 19). It runs, read-only:
   - identity: `SELECT current_database(), current_schema(),
     to_regclass('vault_audit'), to_regclass('audit_events')`
     plus masked host / Neon project id fingerprint (hash only);
   - counts/forks/orphans: `chainCountsSql` / `chainForksSql` /
     `chainOrphansSql("vault_audit")` from `lib/chain-integrity.ts`
     (full SQL in the runbook), including `null_prev`, `null_event`,
     `empty_event`, `genesis_rows`;
   - index catalog: `indexVerificationSql("vault_audit")` —
     expect **zero rows** (index absent) before DDL;
   - `audit_events` existence via `to_regclass` (expect NULL;
     if it now exists, stop and re-scope per the audit-events
     prep doc before any deploy/DDL).
3. Gate: `total = chained`, `unchained = 0`, `null_prev = 0`,
   `null_event = 0`, `empty_event = 0`, `distinct_prev = chained`,
   `distinct_event = chained`, `genesis_rows = 1` (if chained > 0),
   fork query empty, orphans 0 — i.e. `verdictFor` indexReady.
   Any deviation: stop, investigate, never rewrite audit hashes.
   "Index-ready = duplicate-prev absence only, not chain
   validity/adjacency."
4. Immediately after a clean gate (same session, minutes not
   hours — this is the TOCTOU re-check), run the one DDL
   statement against the confirmed target DB. No other writes.
5. Verify with `indexVerificationSql("vault_audit")` +
   `indexVerificationOk`: exactly one row, `indisvalid`,
   `indisready`, `indisunique` all true, `indnatts = indnkeyatts
   = 1`, predicate exactly `(prev_hash <> ''::text)`,
   `index_columns = prev_hash`. Presence in `pg_indexes` alone
   proves nothing.
6. Remove the diagnostic route, redeploy Preview, verify
   `/api/chain-integrity` → 404 on the new Preview; then delete
   the old diagnostic deployment `ewutzji9n` and the new
   diagnostic deployment (deletion approval is part of Option A;
   until then, neither is deleted).
7. Post-create smoke (duplicate-prev insert rejected) only as a
   rolled-back probe, and only with its own approval; until then
   claim only "index created and verified".

## Locking, failure, rollback

- Build: `CONCURRENTLY` takes only brief share locks; on a 3-row
  table it is effectively instant. Writers are not blocked for
  the build duration.
- If a fork lands during the build (pre-lock production writer),
  creation fails and leaves an INVALID index: verify (step 5
  shows `indisvalid = f`), then
  `DROP INDEX CONCURRENTLY IF EXISTS vault_audit_prev_hash_uidx;`,
  investigate the fork, return to step 2. Never drop a **valid**
  index to make a fork insert succeed.
- Rollback of a successfully created index (if ever needed):
  same `DROP INDEX CONCURRENTLY` statement, as its own approved
  DDL. Leaving it in place is the recommended rollback state for
  any code revert — it only rejects forks.
- Backfill caveat: `backfillVaultAuditChain()` rewrites rows
  whose hashes differ, on every `ensureVaultTables()`. Under the
  index, a legacy rewrite can transiently collide and fail vault
  routes closed. Recovery: drop index → investigate tamper vs
  legacy import → backfill → re-check → recreate + verify. With
  `unchained = 0` confirmed at the gate, no rewrite is expected.
- No data migration, no row rewrites, no column changes in this
  packet; nothing to roll back in data.

## Risks

- TOCTOU (Option A): production writers are pre-lock until the
  lock branch is promoted. A concurrent vault write between
  re-check and DDL could fork; the concurrent build then fails
  loudly (invalid index, recovery above) rather than silently
  protecting nothing. A write after the index exists that would
  fork gets a unique-violation error — fail-closed, visible.
- Shared Preview/production DB: any Preview diagnostic runs
  against production data. Mitigated by counts-only output,
  token gate, immediate route removal + deployment deletion.
- Counts cannot prove chain validity/adjacency (disconnected
  cycle counterexample in the runbook). This packet claims
  duplicate-prev absence only.
- Hosted catalog state (existing indexes, `audit_events`
  existence) is inferred from code + Dec 19 diagnostic, not read
  today; step 2 closes that before DDL.
- Uncommitted working-tree QA fixes are not in the current
  Preview; the diagnostic deploy should be built from a committed
  tree so what runs is what was reviewed.

## QA verdict on this packet

Independent pass Dec 20: numbers cross-checked two ways where
possible — env/deployment/integration metadata from three separate
Vercel reads agree (one project, one Neon config, single
preview+production env records); HTTP statuses checked directly
(200/401/404 as above); lock absence in production proven from
git, not assumed; test suite + typecheck re-run green (196 ok,
tsc clean). Hosted row counts could **not** be re-run a second
way today (blocked, reasons above) — that is the one open
evidence item, and the packet gates DDL on closing it.
Verdict: **packet is approval-ready; DDL is not yet executable**
until Rakesh approves Option A/B and the fresh re-check passes.

## Remaining gates (in order)

1. Rakesh: approve Option A (recommended) or B. ← smallest decision
2. Fresh hosted re-check + identity + catalog (step 2) passes.
3. DDL + `pg_index` verification (steps 4–5).
4. Diagnostic route removal, 404 verify, diagnostic deployment
   deletions (old `ewutzji9n` + new).
5. Lock-branch promotion: independent-tester pass + separate
   promotion approval (unchanged, not part of this packet).
6. `audit_events` first-creation index slice: own build +
   approval per prep doc.
7. Stripe onboarding: Rakesh's own dashboard step; checkout
   stays honestly not-live until then. Nobody contacted.

## Execution record — Option A run Dec 20, 2026 (~14:57Z)

Approved by Rakesh Dec 20 9:44 a.m. EST. Executed same session:

- Diagnostic Preview `key-sentry-febw85pn7-rtumma756.vercel.app`
  (`dpl_5dzrJHNopAJTZ26i5GURFpWqku8X`, commit `8e228ba`, token
  SHA-256 only in code, token destroyed after). Unauthenticated 401.
- Fresh gate check 14:57:02Z + in-request re-gate 14:57:05Z:
  identity db `neondb`, schema `public`, `vault_audit` regclass
  present, `audit_events` regclass NULL, host/Neon-project
  fingerprints present, direct (non-pooling) host matches pooled
  family. Counts: total 3, chained 3, unchained 0, distinct_prev 3,
  distinct_event 3, null_prev 0, null_event 0, empty_event 0,
  genesis_rows 1, forks [], orphans 0, index catalog zero rows.
  `verdictFor` indexReady true (duplicate-prev absence only).
- Single DDL executed via token-gated execute mode on the direct
  connection, immediately after the in-request clean gate:
  `CREATE UNIQUE INDEX CONCURRENTLY vault_audit_prev_hash_uidx
  ON vault_audit (prev_hash) WHERE prev_hash <> ''` — success.
- `pg_index` verification (twice): exactly one row,
  indisvalid/indisready/indisunique true, indnatts=indnkeyatts=1,
  predicate `(prev_hash <> ''::text)`, index_columns `prev_hash`,
  `indexVerificationOk` true. Claim: "index created and verified"
  only — no duplicate-insert probe (own approval).
- Diagnostic route removed (commit `73cf6f0`), Preview
  `key-sentry-drldo8hh8-rtumma756.vercel.app`
  (`dpl_h8turJ2KYUiRNFcMy1bAUSef557i`) READY, home 200,
  `/api/chain-integrity` 404; production home 200, route 404.
- Deployment deletion NOT done: the Vercel connector exposes no
  delete/remove deployment operation. Old diagnostic
  `dpl_HT3Qwj6iKA9a3iswwy29YCzzGpV2`
  (key-sentry-ewutzji9n-rtumma756.vercel.app) and new diagnostic
  `dpl_5dzrJHNopAJTZ26i5GURFpWqku8X`
  (key-sentry-febw85pn7-rtumma756.vercel.app) still exist,
  token-gated 401, tokens destroyed. Deletion remains owed via
  Vercel dashboard/API access.
- Regression: `npm test` exit 0 (196 ok), `npx tsc --noEmit` clean.
- Remaining gates unchanged: lock-branch promotion (tester +
  separate approval), audit_events first-creation slice, Stripe
  onboarding (Rakesh), optional duplicate-insert probe approval,
  diagnostic deployment deletions. Nobody contacted.
