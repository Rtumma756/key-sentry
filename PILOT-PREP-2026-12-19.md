# KeySentry pilot prep — Dec 19, 2026 (Beta, Preview only)

Pilot #1 is Sravan (invite sent Nov 21, 2026; no outcome on record).
Nobody was contacted for this prep. No payments: Stripe is connected
but NOT onboarded — checkout does not work and the app says so.

## Slice shipped to Preview: audit-chain serializing lock

Branch `pilot-audit-chain-lock`. Closes the QUALITY-BAR known limit
"audit chain needs a serializing lock before production use":

- `lib/vault-db.ts`: `withChainLock()` — pooled client, `BEGIN`,
  `pg_advisory_xact_lock(hashtext(lockName))`, work, `COMMIT`;
  `ROLLBACK` on error, client always released. Transaction-scoped
  lock, so it is correct even through a transaction-mode pooler and
  is released if the instance dies.
- Vault chain: `insertAudit` and `backfillVaultAuditChain` run
  read-last-hash + insert/update under `keysentry:vault_audit_chain`.
- Agent chain: `insertAuditEvent` runs under
  `keysentry:audit_events_chain`; idempotent re-ingest
  (`ON CONFLICT (event_id) DO NOTHING`) preserved — a duplicate does
  not advance the chain.
- No detector, scoring, masking, billing, Genie, or UI logic touched.

## Evidence

- Baseline `npm test` green before changes; after: **exit 0, 170 ok
  checks** including new `tests/chain-lock.test.mjs` (6 checks, wired
  into `npm test`).
- `npx tsc --noEmit` clean; `npm run build` clean.
- Real Postgres 16 concurrency proof (local, synthetic, torn down):
  20 concurrent chain appends **with** the lock → 20 rows, 20
  distinct `prev_hash` (no fork); same writers **without** → 20 rows,
  5 distinct `prev_hash` (forked). This is the exact failure the lock
  prevents.
- Not proven: hosted-DB behaviour (Preview must not write to the
  production database to test this), real-mic Genie voice (phone
  item), pilot outcome.

## Pilot test packet (when the user says go — do not send unasked)

Link: Preview URL from this branch (production stays
https://key-sentry-inky.vercel.app until promotion is approved).
Free, no account, no card. Synthetic/fake keys only for the pilot.

1. Open `/app`, run the one-click demo scan → expect exactly
   16 findings, keys masked to first 4 characters.
2. Paste a synthetic leaked-key sample → finding shows provider,
   severity, score (≥80 = billable confirmed leak), remediation
   checklist; copy report → masked keys only.
3. Prevention flow: .gitignore checker + `.env.example` generator;
   Together/Mistral/Cohere named as not catchable by format.
4. Vault (admin passphrase): store a synthetic finding → reveal once
   (audit-logged) → rotate → remove; audit list shows the chain.
5. Pricing page: free tier real; checkout honestly says payments are
   not live yet. A pass is the honest note, not a charge.
6. Phone 390px: no overflow/clipping on landing, `/app`, pricing.

Pass = all six behave as written. Any full key visible anywhere
outside a vault reveal, any demo count ≠ 16, or any payment
pretending to succeed is a stop-the-pilot defect.

## Still blocked / owed (not this slice)

- Hosted-DB chain verification + check for any pre-lock fork in
  hosted rows; then consider a unique index on `prev_hash`.
- DB ingest counters unverified against live DB (QUALITY-BAR).
- Stripe onboarding is the user's own dashboard step; no checkout
  until then.
- Promotion Preview → production needs independent-tester pass +
  the user's separate approval. This slice is Preview only.
