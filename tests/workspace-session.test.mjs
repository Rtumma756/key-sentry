// Regression tests for the Dec 26, 2026 plan-read scoping fix:
// the workspace for plan/checkout/portal comes ONLY from a signed
// HttpOnly workspace-session cookie. Naming a well-formed
// ws_<uuid> in the query string or body must read/change nothing.
//
//   node tests/workspace-session.test.mjs
//
// Plain node, no network, no database (same pattern as
// tests/billing.test.mjs). Route handlers import next/server and
// the @/ alias, so — like the existing suite — the decision logic
// is tested through the pure lib/workspace-session.ts helpers the
// routes call, plus source assertions that the routes actually
// wire those helpers in and never trust a caller-named workspace.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  authorizeWorkspaceRequest,
  hasDedicatedWorkspaceSessionSecret as sessionHasDedicatedSecret,
  isWorkspaceSessionConfigured,
  newWorkspaceId,
  readWorkspaceSession,
  WORKSPACE_SESSION_COOKIE,
  workspaceSessionCookie,
} from "../lib/workspace-session.ts";
import {
  billingNotConnectedResponse,
  hasDedicatedWorkspaceSessionSecret as billingHasDedicatedSecret,
  isBillingConfigured,
  isBillingLive,
  isBillingLiveRequested,
  isCustomerWorkspaceId,
  liveBillingBlockedResponse,
} from "../lib/billing.ts";
import { defaultWorkspacePlan, getPlan } from "../lib/plans.ts";

let passed = 0;
async function check(name, fn) {
  await fn();
  passed++;
  console.log(`ok - ${name}`);
}

const ENV_KEYS = [
  "KEYSENTRY_WORKSPACE_SESSION_SECRET",
  "VAULT_ENCRYPTION_KEY",
  "STRIPE_WEBHOOK_SECRET",
  "CRON_SECRET",
  "GEMINI_API_KEY",
  "STRIPE_SECRET_KEY",
  "KEYSENTRY_BILLING_LIVE",
];
const savedEnv = Object.fromEntries(ENV_KEYS.map((k) => [k, process.env[k]]));
function clearEnv() {
  for (const k of ENV_KEYS) delete process.env[k];
}
function restoreEnv() {
  for (const k of ENV_KEYS) {
    if (savedEnv[k] === undefined) delete process.env[k];
    else process.env[k] = savedEnv[k];
  }
}
const src = (rel) =>
  readFileSync(new URL(`../${rel}`, import.meta.url), "utf8");
const req = (headers = {}) =>
  new Request("https://key-sentry-inky.vercel.app/api/billing/plan", {
    headers,
  });
const cookieHeader = (setCookie) => setCookie.split(";")[0];

clearEnv();
process.env.KEYSENTRY_WORKSPACE_SESSION_SECRET =
  "test-workspace-session-secret-0123456789abcdef";

const ownWorkspace = newWorkspaceId();
const otherWorkspace = newWorkspaceId();
const ownCookie = workspaceSessionCookie(ownWorkspace, req());

await check("workspace id shape agrees with lib/billing.ts", () => {
  for (const v of [ownWorkspace, "ws_123e4567-e89b-12d3-a456-426614174000"]) {
    assert.equal(isCustomerWorkspaceId(v), true, v);
    assert.ok(workspaceSessionCookie(v, req()), v);
  }
  for (const v of ["default", "ws_short", "", "acme"]) {
    assert.equal(isCustomerWorkspaceId(v), false, v);
    assert.equal(workspaceSessionCookie(v, req()), null, v);
  }
});

await check("session cookie: signed, HttpOnly, SameSite=Lax, Secure on https", () => {
  assert.match(ownWorkspace, /^ws_[0-9a-f-]{36}$/);
  assert.ok(ownCookie.startsWith(`${WORKSPACE_SESSION_COOKIE}=v1.${ownWorkspace}.`));
  assert.match(ownCookie, /HttpOnly/);
  assert.match(ownCookie, /SameSite=Lax/);
  assert.match(ownCookie, /Path=\//);
  assert.match(ownCookie, /Secure/);
  assert.match(ownCookie, /Max-Age=\d+/);
  // Plain-http local dev omits Secure so the cookie still works.
  const local = workspaceSessionCookie(
    ownWorkspace,
    new Request("http://localhost:3000/api/billing/session"),
  );
  assert.doesNotMatch(local, /Secure/);
  assert.match(local, /HttpOnly/);
});

await check("unauthenticated plan read -> 401, query workspace ignored", async () => {
  // No cookie at all.
  let auth = authorizeWorkspaceRequest(req(), null);
  assert.equal(auth.ok, false);
  assert.equal(auth.response.status, 401);
  assert.equal((await auth.response.json()).error, "workspace_session_required");
  // The original defect: a well-formed ?workspace=ws_<uuid> with no
  // session must NOT read that workspace's plan.
  auth = authorizeWorkspaceRequest(req(), ownWorkspace);
  assert.equal(auth.ok, false);
  assert.equal(auth.response.status, 401);
  auth = authorizeWorkspaceRequest(req(), "default");
  assert.equal(auth.response.status, 401);
});

await check("valid cookie reads own plan; matching/absent claim ok", () => {
  const headers = { cookie: cookieHeader(ownCookie) };
  for (const claim of [null, undefined, "", ownWorkspace]) {
    const auth = authorizeWorkspaceRequest(req(headers), claim);
    assert.equal(auth.ok, true, String(claim));
    assert.equal(auth.workspaceId, ownWorkspace);
  }
  // The plan the route would then read is this workspace's own row
  // (Free default when no row exists — never another workspace's).
  const row = defaultWorkspacePlan(ownWorkspace);
  assert.equal(row.workspaceId, ownWorkspace);
  assert.equal(getPlan(row.plan).id, "free");
  assert.equal(readWorkspaceSession(req(headers)).workspaceId, ownWorkspace);
});

await check("cross-workspace claim -> 403 (query and body shapes)", async () => {
  const headers = { cookie: cookieHeader(ownCookie) };
  for (const claim of [otherWorkspace, "default", "ws_short"]) {
    const auth = authorizeWorkspaceRequest(req(headers), claim);
    assert.equal(auth.ok, false, claim);
    assert.equal(auth.response.status, 403, claim);
    assert.equal(
      (await auth.response.json()).error,
      "cross_workspace_forbidden",
    );
  }
});

await check("tampered / forged / expired cookie -> 401", () => {
  const value = cookieHeader(ownCookie).split("=").slice(1).join("=");
  const [version, ws, exp, sig] = value.split(".");
  const tampered = [
    // Signature flipped.
    `${WORKSPACE_SESSION_COOKIE}=${version}.${ws}.${exp}.${sig.slice(0, -1)}${sig.endsWith("A") ? "B" : "A"}`,
    // Workspace swapped under the original signature (claim attack).
    `${WORKSPACE_SESSION_COOKIE}=${version}.${otherWorkspace}.${exp}.${sig}`,
    // Expiry extended under the original signature.
    `${WORKSPACE_SESSION_COOKIE}=${version}.${ws}.${Number(exp) + 999999}.${sig}`,
    // Unsigned bare workspace id as the cookie value.
    `${WORKSPACE_SESSION_COOKIE}=${ownWorkspace}`,
    // Garbage.
    `${WORKSPACE_SESSION_COOKIE}=not-a-session`,
  ];
  for (const cookie of tampered) {
    const auth = authorizeWorkspaceRequest(req({ cookie }), null);
    assert.equal(auth.ok, false, cookie);
    assert.equal(auth.response.status, 401, cookie);
    assert.equal(readWorkspaceSession(req({ cookie })), null);
  }
  // Expired but correctly signed.
  const past = Date.now() - 200 * 24 * 60 * 60 * 1000;
  const expired = workspaceSessionCookie(ownWorkspace, req(), past);
  const auth = authorizeWorkspaceRequest(
    req({ cookie: cookieHeader(expired) }),
    null,
  );
  assert.equal(auth.ok, false);
  assert.equal(auth.response.status, 401);
  // Signed under a different secret.
  process.env.KEYSENTRY_WORKSPACE_SESSION_SECRET =
    "another-workspace-session-secret-0123456789";
  const foreign = authorizeWorkspaceRequest(
    req({ cookie: cookieHeader(ownCookie) }),
    null,
  );
  assert.equal(foreign.ok, false);
  assert.equal(foreign.response.status, 401);
  process.env.KEYSENTRY_WORKSPACE_SESSION_SECRET =
    "test-workspace-session-secret-0123456789abcdef";
});

await check("no signing secret -> fail closed 503, free layer unaffected", async () => {
  clearEnv();
  assert.equal(isWorkspaceSessionConfigured(), false);
  assert.equal(workspaceSessionCookie(ownWorkspace, req()), null);
  // Cookie present but unverifiable: 503, never a plan read.
  const auth = authorizeWorkspaceRequest(
    req({ cookie: cookieHeader(ownCookie) }),
    null,
  );
  assert.equal(auth.ok, false);
  assert.equal(auth.response.status, 503);
  const body = await auth.response.json();
  assert.equal(body.error, "workspace_session_not_configured");
  assert.equal(body.free_layer_unaffected, true);
  // No cookie still answers plain 401.
  assert.equal(authorizeWorkspaceRequest(req(), null).response.status, 401);
  // A too-short dedicated secret fails closed instead of falling back.
  process.env.KEYSENTRY_WORKSPACE_SESSION_SECRET = "short";
  process.env.GEMINI_API_KEY = "fallback-key-material-0123456789";
  assert.equal(isWorkspaceSessionConfigured(), false);
  // Fallback derivation from an existing server secret works when
  // the dedicated secret is unset (Preview has no dedicated secret).
  delete process.env.KEYSENTRY_WORKSPACE_SESSION_SECRET;
  assert.equal(isWorkspaceSessionConfigured(), true);
  const fallbackCookie = workspaceSessionCookie(ownWorkspace, req());
  assert.equal(
    authorizeWorkspaceRequest(req({ cookie: cookieHeader(fallbackCookie) }), null)
      .ok,
    true,
  );
  clearEnv();
  process.env.KEYSENTRY_WORKSPACE_SESSION_SECRET =
    "test-workspace-session-secret-0123456789abcdef";
});

await check("checkout stays fail-closed: session gate, then not-connected/dry-run", async () => {
  clearEnv();
  process.env.KEYSENTRY_WORKSPACE_SESSION_SECRET =
    "test-workspace-session-secret-0123456789abcdef";
  // No session: checkout/portal authorization refuses before any
  // Stripe gate is reached.
  assert.equal(authorizeWorkspaceRequest(req(), ownWorkspace).response.status, 401);
  // With a session but Stripe not connected: 503, no charge path.
  assert.equal(isBillingConfigured(), false);
  assert.equal(isBillingLive(), false);
  const res = billingNotConnectedResponse();
  assert.equal(res.status, 503);
  assert.equal((await res.json()).free_layer_unaffected, true);
  // Route wiring: checkout + portal derive the workspace from the
  // cookie, keep the dry-run default, and never trust the body id.
  for (const rel of [
    "app/api/billing/checkout/route.ts",
    "app/api/billing/portal/route.ts",
  ]) {
    const body = src(rel);
    assert.ok(body.includes("authorizeWorkspaceRequest"), rel);
    assert.ok(body.includes("claimedWorkspaceId"), rel);
    assert.ok(body.includes("isBillingLive()"), rel);
    // Live mode is code-gated on the dedicated session secret:
    // both Stripe-calling routes consult the fail-closed block
    // before the dry-run/live branch.
    assert.ok(body.includes("liveBillingBlockedResponse()"), rel);
    assert.ok(
      body.indexOf("liveBillingBlockedResponse()") <
        body.indexOf("if (!isBillingLive())"),
      rel,
    );
    assert.ok(body.includes('"dry-run"'), rel);
    assert.ok(!body.includes("isCustomerWorkspaceId(workspaceId)"), rel);
  }
});

await check("portal gated: same session authorization as plan/checkout", () => {
  const headers = { cookie: cookieHeader(ownCookie) };
  assert.equal(authorizeWorkspaceRequest(req(), null).response.status, 401);
  assert.equal(
    authorizeWorkspaceRequest(req(headers), otherWorkspace).response.status,
    403,
  );
  assert.equal(authorizeWorkspaceRequest(req(headers), null).ok, true);
  const portal = src("app/api/billing/portal/route.ts");
  assert.ok(portal.includes("authorizeWorkspaceRequest"));
  assert.ok(portal.includes("billingNotConnectedResponse()"));
});

await check("routes wire the cookie scope; caller-named workspace never trusted", () => {
  const plan = src("app/api/billing/plan/route.ts");
  assert.ok(plan.includes("authorizeWorkspaceRequest"));
  assert.ok(plan.includes("auth.workspaceId"));
  assert.ok(!plan.includes('identityBound ? requested : "default"'));
  const session = src("app/api/billing/session/route.ts");
  assert.ok(session.includes("newWorkspaceId()"));
  assert.ok(session.includes("workspace_claim_not_allowed"));
  assert.ok(session.includes("Set-Cookie"));
  assert.ok(session.includes("checkRateLimit"));
  // UI callers: dashboard names no workspace in the query string;
  // pricing starts the server session instead of inventing an id.
  const app = src("app/app/page.tsx");
  assert.ok(!app.includes("/api/billing/plan?workspace="));
  const pricing = src("app/pricing/page.tsx");
  assert.ok(pricing.includes("/api/billing/session"));
  assert.ok(!pricing.includes("crypto.randomUUID"));
  assert.ok(pricing.includes("keysentry-workspace-id"));
});

await check("fallback-signed cookie works for dry-run but can never go live", async () => {
  clearEnv();
  // Fallback derivation only (no dedicated secret): cookie issues
  // and authorizes, exactly as Preview needs today.
  process.env.GEMINI_API_KEY = "fallback-secret-material-0123456789";
  assert.equal(isWorkspaceSessionConfigured(), true);
  const fallbackCookie = workspaceSessionCookie(ownWorkspace, req());
  assert.equal(
    authorizeWorkspaceRequest(req({ cookie: cookieHeader(fallbackCookie) }), null).ok,
    true,
  );
  // Even with the live flag flipped, effective live stays off and
  // checkout/portal answer the 503 block — Stripe is never called.
  process.env.KEYSENTRY_BILLING_LIVE = "1";
  // The duplicated dedicated-secret checks (billing + session)
  // must agree in every env shape.
  assert.equal(billingHasDedicatedSecret(), sessionHasDedicatedSecret());
  assert.equal(billingHasDedicatedSecret(), false);
  assert.equal(isBillingLiveRequested(), true);
  assert.equal(isBillingLive(), false);
  const blocked = liveBillingBlockedResponse();
  assert.equal(blocked.status, 503);
  assert.equal(
    (await blocked.json()).error,
    "dedicated_workspace_session_secret_required",
  );
  clearEnv();
  process.env.KEYSENTRY_WORKSPACE_SESSION_SECRET =
    "test-workspace-session-secret-0123456789abcdef";
  assert.equal(billingHasDedicatedSecret(), sessionHasDedicatedSecret());
  assert.equal(billingHasDedicatedSecret(), true);
  process.env.KEYSENTRY_WORKSPACE_SESSION_SECRET = "too-short";
  assert.equal(billingHasDedicatedSecret(), sessionHasDedicatedSecret());
  assert.equal(billingHasDedicatedSecret(), false);
  process.env.KEYSENTRY_WORKSPACE_SESSION_SECRET =
    "test-workspace-session-secret-0123456789abcdef";
});

restoreEnv();
console.log(`\nworkspace-session: ${passed} checks passed`);
