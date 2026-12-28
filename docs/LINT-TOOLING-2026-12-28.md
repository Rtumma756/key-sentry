# KeySentry — fix broken `next lint` tooling (Dec 28, 2026)

Local only. NOT promoted, no Preview. No billing/env/secret/Stripe
change: live billing stays OFF, dedicated session secret still
absent, secret-gate fail-closed (billing tests pass, incl.
"live mode gated on dedicated session secret (fail-closed)").
Beta label intact (security-audit label check passes).

- Base: `fa03454` (local test-only, stacked on secret-gate
  `1f02050`, production Dec 27)
- Branch: `keysentry-lint-tooling-20261228` (stacked, local)

## What was broken
`npm run lint` ran `next lint`, removed in Next 16 — it errored
with "Invalid project directory provided, no such directory:
.../lint". There was no ESLint config or dependency at all.

## Fix (same pattern as IndiaInvest, Dec 25)
- devDependencies: `eslint@^9.39.5`,
  `eslint-config-next@^16.4.6` (matches installed next 16.4.6;
  package-lock updated by npm: ESLint tree added, no packages
  removed, and two transitive data packages refreshed within
  their existing ranges by npm — baseline-browser-mapping
  2.11.38 -> 2.11.46, caniuse-lite 1.0.30001826 -> 1.0.30001835;
  no other version changes).
- `eslint.config.mjs` flat config: next core-web-vitals +
  typescript rulesets, standard global ignores.
- `lint` script: `next lint` -> `eslint .`

## First run and honest residuals
First run: 8 errors / 13 warnings, all pre-existing.
- Fixed outright: 2 `@next/next/no-html-link-for-pages`
  (`app/vibe/[id]/page.tsx` `<a href="/vibe">` -> `<Link>`,
  same destination, client-side nav) and 1 unused
  `eslint-disable` directive (`app/components/Genie.tsx`).
- Downgraded to warning (not silenced, still reported):
  `react-hooks/set-state-in-effect` — 6 intentional SSR-safe
  localStorage hydration/mount patterns (`app/app/page.tsx` x5,
  `ThemeToggle`); refactoring needs its own UAT round. Same
  precedent as IndiaInvest Dec 25.
- Left reported as warnings: 8 unused vars, 4 exhaustive-deps.

Result: `npm run lint` exits 0 — 0 errors, 18 warnings.
New code should not add to the count.

## Verification (builder, local)
- `npm run lint`: 0 errors, 18 warnings (was: hard error, no run)
- `npx tsc --noEmit`: pass
- `npm test`: full suite green, incl. billing 16 checks
  (fail-closed secret gate), security-audit 10 (Beta/Stripe-not-
  onboarded labels), guard-adversarial 4

## Owed (unchanged)
Stripe onboarding, CAD/USD, Terms, real sign-in, dedicated
session secret — owner decisions. Warning cleanup (hydration
patterns, unused vars) is a later UAT-backed slice. Rollback =
discard branch; nothing deployed.
