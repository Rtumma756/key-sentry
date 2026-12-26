# KeySentry quality bar — the good aspects, kept

This file is the permanent record of what is good about KeySentry and
must never be lost to a new fix. The items are grouped the way the
product is built: detection, privacy, vault, scoring, monitoring,
billing, Genie, UI. Every item is covered by the regression suite
(`npm test` + `npm run test:live`), and no fix or update ships unless
the suite is green.
Last updated: Dec 5, 2026.

## Detection (never drop)

1. **Demo scan: 16 findings, 0 decoy hits.** The one-click demo sample
   (17 planted FAKE keys, 1 duplicate collapsed) must always produce
   exactly 16 findings, and the decoy lines (UUIDs, hashes,
   placeholders) must never be flagged. Mirrors the CLI prototype's
   fixture scorecard: 16 of 16 planted keys found, 0 false positives
   on the decoy set. (`tests/detectors.test.mjs`)
2. **15 detectors across 13 providers** — OpenAI (project, service
   account, legacy), Anthropic, Google Gemini, Groq, OpenRouter,
   DeepSeek, xAI, Perplexity, Hugging Face, Replicate, Together AI,
   Mistral, Cohere — plus a Shannon-entropy fallback (threshold 4.5)
   for generic `api_key|token|secret` assignments. Same patterns,
   ordering, overlap resolution and placeholder rules as the CLI
   prototype. Adding a provider is one entry in `lib/detectors.ts`.
   (`tests/detectors.test.mjs`)
3. **Scanning is client-side.** Pasted code and scanned files never
   leave the browser. The only network calls are the optional public
   GitHub repo scan (public GitHub API, unauthenticated) and a finding
   explicitly stored in the vault. Repo scans are capped at 25 files /
   200 KB each; the unauthenticated GitHub limit (60 requests/hour)
   is surfaced, not hidden.
4. **Prevention stays honest.** The 3-step "Prevent leaks" flow
   (.gitignore checker against the 6 secret-file rules, pre-commit
   hook, safe `.env.example` generator) honestly names the providers
   it cannot catch — Together AI, Mistral, Cohere have no fixed key
   format. (`tests/prevention.test.mjs`)

## Privacy and masking (never drop)

1. **Keys are masked everywhere** — on screen, in copied output, in
   reports, in the audit log, in Genie answers. Masked means first 4
   characters only (`sk-p…`); the full credential value is never
   rendered — except a vault reveal, which shows it once to an admin
   and audit-logs the reveal. (`tests/detectors.test.mjs`,
   `tests/audit.test.mjs`, `tests/genie.test.mjs`)
2. **The app never validates keys against provider APIs.** No "is this
   key live" check in the web app — that only happens in the CLI
   prototype with an explicit flag, for keys the user owns.
3. **Demo TESTFAKE keys never count** toward owner-verified savings,
   and rotated or expired vault entries don't count either.

## Vault (never drop)

1. **Encrypted at rest, admin-only to open.** AES-256-GCM (fresh
   12-byte nonce per entry), ciphertext only in Vercel Postgres
   (Neon). Reveal / rotate / remove all need the admin passphrase.
2. **Explicit consent only.** A full key leaves the browser only when
   the user clicks "Store in vault" on a finding. Nothing is stored
   automatically. Vault scope is keys from scans the user ran
   themselves — never keys found in other people's public code.
3. **Fails closed, never fails open.** Until the Postgres database,
   `VAULT_ENCRYPTION_KEY` and `VAULT_ADMIN_PASS` are all in place,
   the vault section says exactly what is missing and every vault
   route answers `503 Vault is not configured`.
4. **Append-only audit trail** of every store / reveal / rotate /
   remove — who/when/which finding, never the key.
   (`tests/audit.test.mjs`)
5. **Chain appends are serialized (Dec 19, 2026).** Both chains
   (vault audit + agent audit events) append under a
   transaction-scoped Postgres advisory lock
   (`pg_advisory_xact_lock`, distinct lock name per chain,
   `lib/vault-db.ts` `withChainLock`), so concurrent writers cannot
   fork the chain with duplicate `prev_hash`. Proven against a real
   local Postgres 16 (20 concurrent writers: 20/20 distinct
   `prev_hash` locked vs 5/20 unlocked) and pinned by
   `tests/chain-lock.test.mjs` in `npm test`. Still owed before
   claiming production-hardened: the same check against the hosted
   database, plus a check that no pre-lock fork already exists in
   hosted rows (a unique index on `prev_hash` is the follow-up once
   that is verified clean).

## Scoring (never drop)

1. **Score policy (user, Nov 21, 2026): ≥80 is a billable confirmed
   leak, 50–79 needs review, <50 is excluded.** The headline count
   uses ≥80 only (467/660 on the Nov 21 discovery run). Confidence
   runs 0–100. (`tests/genie.test.mjs`, `lib/genie.ts` SCORE_POLICY)
2. **A score is a screening number, not a verdict.** The UI says so
   plainly: a scan result does not prove a key is usable, or that
   nothing was missed — rotate any key that shows up.
3. **Discovery numbers are labelled as what they are.** Candidate
   savings ($7,006.83 / $371,799.20 / $2,968,998.90 on the Nov 19–20
   run over 604 distinct real-looking keys; 580/580 still exposed on
   the Nov 20 re-check) are "candidate" savings — liveness and paid
   billing unconfirmed. Owner-verified savings count vault-stored
   active entries only. Never present candidate savings as confirmed
   money saved.

## Monitoring (never drop)

1. **Daily sweep, ~02:00 UTC** (Vercel cron `0 2 * * *`; Hobby fires
   within the 02:00–02:59 hour). Fingerprint monitoring with
   confidence 0–100; the status view shows fingerprints watched,
   open matches, 24h changes (new sightings vs re-sightings), last
   sighting, and the next sweep. (`tests/monitoring.test.mjs`)
2. **A re-sighting never counts as new.** (`tests/monitoring.test.mjs`)

## Billing and caps (never drop)

1. **Free tier is real and enforced.** Per-IP daily caps, no raw IP
   stored (hashed), cap-hit 429 shape, free/paid tier limits as
   priced. (`tests/caps.test.mjs`, `tests/usage-limits.test.mjs`,
   `tests/plans.test.mjs`, `tests/plan-comparison.test.mjs`)
2. **Stripe is connected but NOT onboarded — checkout does not work.**
   Stripe connected Nov 21, 2026 (Atkins International, live mode,
   tax activated, 6 products created, CA GST/HST active; account
   `acct_1UeH0EHmcQjRYdI2`) — but charges/payouts/details are all
   false: the account is not onboarded for payments. Checkout fails
   until the user completes onboarding in the Stripe dashboard
   himself. The app must keep saying so honestly (the honest
   checkout note) and must never pretend a payment went through.
   (`tests/billing.test.mjs`, `tests/plan-comparison.test.mjs`)
3. **DB ingest is unverified** (build completed Nov 21, 2026). Do not
   claim the database-backed counters are proven until they are
   verified against a live database.
4. **Plan/checkout/portal are scoped to a signed workspace-session
   cookie (Dec 26, 2026, Preview).** The workspace id is issued
   server-side into a signed HttpOnly cookie
   (`POST /api/billing/session`, `lib/workspace-session.ts`); a
   workspace named by the caller in query/body is never trusted —
   no/tampered/expired cookie answers 401, a mismatched workspace
   answers 403. The cookie is not a sign-in account; real accounts
   and a dedicated `KEYSENTRY_WORKSPACE_SESSION_SECRET` are still
   required before public live charging.
   (`tests/workspace-session.test.mjs`)

## Genie (never drop)

1. **Talk only, English only (user, Nov 29, 2026).** No typing, no
   text input, no chips, no persisted chat history. Gemini Live
   first (`gemini-3.8-live`, ephemeral token — the key never reaches
   the browser), browser voice fallback, plain notice when no voice
   path works. No Telugu/Gujarati replies, no language toggle.
   (`tests/genie.test.mjs`)
2. **Talk is ephemeral.** Transcripts live in memory only, discarded
   on End / close / idle auto-end; every session starts fresh.
3. **Grounded in the app's own data, never invented.** Answers quote
   the live scan snapshot (results, totals, score policy, plan caps);
   with no report loaded, Genie says so plainly instead of inventing
   figures. Keys stay masked (prefix4) in every answer; Genie never
   unmasks, tests, or vaults a key. (`tests/genie.test.mjs`)
4. **Real mic capture / voice output can only be confirmed by the
   user on his own phone — never claim voice is working from a code
   check.** (Phone-test item.)

## UI (never drop)

1. **UI/UX upgrade live Nov 28, 2026 (commit `4d336c5`)** — app shell,
   theme toggle, toasts, modals, sortable tables, live scan progress,
   print-friendly reports — changed no detector / scoring / vault /
   billing / auth / audit logic. Future UI passes must keep that
   boundary: a UI change must not silently change scan results.
2. **Free, no account, no card** to start a scan. Landing page says
   so; the scanner lives at `/app`.
3. **Remediation on every finding** — expandable checklist (revoke,
   rotate, scrub git history, move to env vars, add to `.gitignore`,
   enable push protection) plus a "Copy remediation report" button
   that copies Markdown with masked keys only.
4. **Quality benchmark (user, Dec 5, 2026): the ChatGPT "Matter
   financial intelligence" dashboard** (see
   `~/workspace/docketca/DOCKETCA-MATTER-PAGE-REVIEW.md` and
   `~/workspace/docketca/DOCKETCA-FINANCIAL-INTELLIGENCE.md`) is the
   bar for every screen, dashboard, report and transition in
   KeySentry: clean typography and hierarchy, generous spacing,
   restrained colour (one accent + muted neutrals, colour never the
   only signal — severity always carries a text label too), a visible
   value on every bar and segment, every label fully legible at 390px
   (no truncated labels, no dropped chart labels, no clipped pills,
   no page overflow), every figure computed live from the underlying
   data (scan results, the savings model, `lib/plans.ts` — the
   landing sweep bars derive their widths from the recorded sweep
   counts, 467/604 ≈ 77%), smooth transitions between screens and
   states. Wide tables live in a `.table-scroll` container — the page
   itself never widens past 390px. Intro and muted text sits in a
   solid panel, never directly on the photographic background.
   (`tests/ui-benchmark.test.mjs`; rendered 390px + desktop
   screenshots in the headless audit.)

## Pilot (status, not a quality claim)

- Pilot #1 is Sravan; invite sent Nov 21, 2026 (admin passphrase
  pilot). No pilot outcome is on record yet — do not claim the pilot
  passed or that any user has confirmed the product end to end.

## Process rule (user, Dec 3, 2026)

New fixes must never compromise the basics. Regression test cases run
after EACH fix or any update to hold the good aspects above. The
suite is the gate: **no fix or update ships unless the regression
suite is green.**

Run it with:

```bash
npm test            # unit + rule tests (no network, no database)
npm run test:live   # live smoke: homepage + /app return 200 with the
                    # expected content on https://key-sentry-inky.vercel.app
npm run build       # production build / typecheck
```
