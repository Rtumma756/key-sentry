// Standalone tests for the Stripe billing stub (lib/billing.ts) and
// the workspace-plan default (lib/billing-db.ts).
//
//   node tests/billing.test.mjs
//
// No test runner is configured for this project, so this file runs
// with plain node and uses node:assert (same pattern as
// tests/usage-limits.test.mjs). No Stripe SDK, no network calls to
// Stripe, no live database: the webhook signature vector is computed
// locally with node:crypto, and the plan default is covered through
// the pure defaultWorkspacePlan helper in lib/plans.ts that GET
// /api/billing/plan uses when no row exists (or no DB is configured).

import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import {
  BILLING_SETUP_INSTRUCTIONS,
  billingCurrencyConfig,
  billingNotConnectedResponse,
  BillingNotConfigured,
  buildCheckoutPayload,
  buildPortalPayload,
  checkoutPayloadToFormBody,
  friendlyCheckoutError,
  hasDedicatedWorkspaceSessionSecret,
  isBillingConfigured,
  isBillingLive,
  isBillingLiveRequested,
  liveBillingBlockedResponse,
  isCustomerWorkspaceId,
  isWebhookConfigured,
  portalPayloadToFormBody,
  priceIdForTier,
  pricePlaceholder,
  requireBillingConfigured,
  resolveWebhookPlanChange,
  tierForPriceId,
  verifyWebhookSignature,
} from "../lib/billing.ts";
import { defaultWorkspacePlan, getPlan } from "../lib/plans.ts";

let passed = 0;
function check(name, fn) {
  const result = fn();
  if (result instanceof Promise) {
    return result.then(() => {
      passed++;
      console.log(`ok - ${name}`);
    });
  }
  passed++;
  console.log(`ok - ${name}`);
}

// Save/restore the env vars these tests touch.
const ENV_KEYS = [
  "STRIPE_SECRET_KEY",
  "STRIPE_WEBHOOK_SECRET",
  "STRIPE_PRICE_STARTER",
  "STRIPE_PRICE_TEAM",
  "STRIPE_PRICE_BUSINESS",
  "KEYSENTRY_APP_URL",
  "KEYSENTRY_BILLING_LIVE",
  "KEYSENTRY_BILLING_CURRENCY",
  "KEYSENTRY_WORKSPACE_SESSION_SECRET",
];
const savedEnv = Object.fromEntries(
  ENV_KEYS.map((k) => [k, process.env[k]]),
);
function restoreEnv() {
  for (const k of ENV_KEYS) {
    if (savedEnv[k] === undefined) delete process.env[k];
    else process.env[k] = savedEnv[k];
  }
}
function clearBillingEnv() {
  for (const k of ENV_KEYS) delete process.env[k];
}

await check("checkout without env -> 503 billing_not_connected", async () => {
  clearBillingEnv();
  assert.equal(isBillingConfigured(), false);
  assert.equal(isWebhookConfigured(), false);
  assert.equal(isBillingLive(), false);
  const res = billingNotConnectedResponse();
  assert.equal(res.status, 503);
  const body = await res.json();
  assert.equal(body.error, "billing_not_connected");
  assert.match(body.message, /STRIPE_SECRET_KEY/);
  assert.match(body.message, /STRIPE_WEBHOOK_SECRET/);
  assert.equal(body.free_layer_unaffected, true);
  assert.match(BILLING_SETUP_INSTRUCTIONS, /redeploy/);
  assert.throws(() => requireBillingConfigured(), BillingNotConfigured);
  restoreEnv();
});

await check("live mode gated on dedicated session secret (fail-closed, dry-run unchanged)", async () => {
  clearBillingEnv();
  // Dry-run default: no flag -> not live, no block (routes dry-run).
  assert.equal(isBillingLiveRequested(), false);
  assert.equal(isBillingLive(), false);
  assert.equal(hasDedicatedWorkspaceSessionSecret(), false);
  assert.equal(liveBillingBlockedResponse(), null);
  // Flag set, dedicated secret missing: requested but NOT live, and
  // the explicit 503 block answers before any Stripe call.
  process.env.KEYSENTRY_BILLING_LIVE = "1";
  assert.equal(isBillingLiveRequested(), true);
  assert.equal(isBillingLive(), false);
  const blocked = liveBillingBlockedResponse();
  assert.equal(blocked.status, 503);
  const body = await blocked.json();
  assert.equal(body.error, "dedicated_workspace_session_secret_required");
  assert.match(body.message, /KEYSENTRY_WORKSPACE_SESSION_SECRET/);
  assert.match(body.message, /No charge was made/);
  assert.equal(body.free_layer_unaffected, true);
  // Too-short dedicated secret still fails closed (no fallback).
  process.env.KEYSENTRY_WORKSPACE_SESSION_SECRET = "too-short";
  assert.equal(hasDedicatedWorkspaceSessionSecret(), false);
  assert.equal(isBillingLive(), false);
  assert.equal(liveBillingBlockedResponse().status, 503);
  // Dedicated secret present (>= 32 chars): gate passes.
  process.env.KEYSENTRY_WORKSPACE_SESSION_SECRET =
    "test-dedicated-session-secret-0123456789";
  assert.equal(hasDedicatedWorkspaceSessionSecret(), true);
  assert.equal(isBillingLive(), true);
  assert.equal(liveBillingBlockedResponse(), null);
  // Secret present but flag unset: still dry-run, never live.
  delete process.env.KEYSENTRY_BILLING_LIVE;
  assert.equal(isBillingLive(), false);
  assert.equal(liveBillingBlockedResponse(), null);
  restoreEnv();
});

await check("checkout payload builder: correct Stripe fields per tier", () => {
  process.env.STRIPE_PRICE_STARTER = "price_test_starter";
  process.env.STRIPE_PRICE_TEAM = "price_test_team";
  process.env.STRIPE_PRICE_BUSINESS = "price_test_business";
  process.env.KEYSENTRY_APP_URL = "https://example.test";
  for (const [tier, priceId] of [
    ["starter", "price_test_starter"],
    ["team", "price_test_team"],
    ["business", "price_test_business"],
  ]) {
    const payload = buildCheckoutPayload(tier, { workspaceId: "ws_123e4567-e89b-12d3-a456-426614174000" });
    assert.equal(payload.mode, "subscription");
    assert.equal(payload.line_items.length, 1);
    assert.equal(payload.line_items[0].price, priceId);
    assert.equal(payload.line_items[0].quantity, 1);
    assert.equal(payload.metadata.tier, tier);
    assert.equal(payload.metadata.workspace_id, "ws_123e4567-e89b-12d3-a456-426614174000");
    assert.equal(payload.client_reference_id, "ws_123e4567-e89b-12d3-a456-426614174000");
    assert.equal(payload.subscription_data.metadata.workspace_id, "ws_123e4567-e89b-12d3-a456-426614174000");
    assert.equal(payload.subscription_data.metadata.tier, tier);
    assert.match(payload.success_url, /^https:\/\/example\.test\//);
    assert.match(payload.cancel_url, /^https:\/\/example\.test\//);
    // Automatic tax: Stripe Tax calculates tax from the buyer's
    // location at checkout (prices are tax-exclusive; CA GST/HST
    // registered Nov 21, 2026).
    assert.deepEqual(payload.automatic_tax, { enabled: true });
    // The wire encoding carries the same fields (bracket notation).
    const form = checkoutPayloadToFormBody(payload);
    assert.equal(form.get("mode"), "subscription");
    assert.equal(form.get("automatic_tax[enabled]"), "true");
    assert.equal(form.get("line_items[0][price]"), priceId);
    assert.equal(form.get("line_items[0][quantity]"), "1");
    assert.equal(form.get("metadata[tier]"), tier);
    assert.equal(form.get("client_reference_id"), payload.client_reference_id);
    assert.equal(
      form.get("subscription_data[metadata][workspace_id]"),
      payload.metadata.workspace_id,
    );
  }
  restoreEnv();
});

await check("checkout payload uses placeholders when prices unset", () => {
  clearBillingEnv();
  const payload = buildCheckoutPayload("starter", { workspaceId: "ws_123e4567-e89b-12d3-a456-426614174000" });
  assert.equal(
    payload.line_items[0].price,
    pricePlaceholder("starter"),
  );
  assert.equal(priceIdForTier("starter"), "price_starter_placeholder");
  restoreEnv();
});

await check("new checkout tiers have price placeholders", () => {
  clearBillingEnv();
  for (const tier of ["maker", "premium", "premium_plus"]) {
    assert.equal(
      priceIdForTier(tier),
      `price_${tier}_placeholder`,
      tier,
    );
    assert.equal(
      buildCheckoutPayload(tier, { workspaceId: "ws_123e4567-e89b-12d3-a456-426614174000" }).line_items[0].price,
      `price_${tier}_placeholder`,
      tier,
    );
  }
  restoreEnv();
});

await check("checkout payload rejects free, enterprise, unknown tiers", () => {
  const ws = { workspaceId: "ws_123e4567-e89b-12d3-a456-426614174000" };
  assert.throws(() => buildCheckoutPayload("free", ws), /nothing to buy/);
  assert.throws(() => buildCheckoutPayload("enterprise", ws), /custom pricing/);
  assert.throws(() => buildCheckoutPayload("bogus", ws), /Unknown tier/);
});

await check("tierForPriceId maps env prices back to tiers", () => {
  process.env.STRIPE_PRICE_STARTER = "price_test_starter";
  process.env.STRIPE_PRICE_TEAM = "price_test_team";
  assert.equal(tierForPriceId("price_test_starter"), "starter");
  assert.equal(tierForPriceId("price_test_team"), "team");
  assert.equal(tierForPriceId("price_nope"), null);
  assert.equal(tierForPriceId("price_starter_placeholder"), null);
  restoreEnv();
});

await check("webhook signature: known-good vector passes", () => {
  const secret = "whsec_test_secret";
  const rawBody = JSON.stringify({
    id: "evt_test",
    type: "checkout.session.completed",
  });
  const ts = Math.floor(Date.now() / 1000);
  const sig = createHmac("sha256", secret)
    .update(`${ts}.${rawBody}`)
    .digest("hex");
  const header = `t=${ts},v1=${sig}`;
  assert.equal(verifyWebhookSignature(rawBody, header, secret), true);
});

await check("webhook signature: tampered body, wrong secret, stale fail", () => {
  const secret = "whsec_test_secret";
  const rawBody = JSON.stringify({ id: "evt_test", type: "x" });
  const ts = Math.floor(Date.now() / 1000);
  const sig = createHmac("sha256", secret)
    .update(`${ts}.${rawBody}`)
    .digest("hex");
  const header = `t=${ts},v1=${sig}`;
  // Tampered body.
  assert.equal(
    verifyWebhookSignature(rawBody + " ", header, secret),
    false,
  );
  // Wrong secret.
  assert.equal(
    verifyWebhookSignature(rawBody, header, "whsec_wrong"),
    false,
  );
  // Stale timestamp (over the 5-minute tolerance).
  const oldTs = ts - 3600;
  const oldSig = createHmac("sha256", secret)
    .update(`${oldTs}.${rawBody}`)
    .digest("hex");
  assert.equal(
    verifyWebhookSignature(rawBody, `t=${oldTs},v1=${oldSig}`, secret),
    false,
  );
  // Malformed / missing header.
  assert.equal(verifyWebhookSignature(rawBody, "", secret), false);
  assert.equal(verifyWebhookSignature(rawBody, "t=abc,v1=zz", secret), false);
  assert.equal(verifyWebhookSignature("", header, secret), false);
});

await check("GET plan defaults to Free when no row exists", () => {
  // The route uses defaultWorkspacePlan when getWorkspacePlan returns
  // null (or the DB is unconfigured) — the Free default, never a crash.
  const row = defaultWorkspacePlan("default");
  assert.equal(row.plan, "free");
  assert.equal(row.workspaceId, "default");
  assert.equal(row.stripeCustomerId, null);
  assert.equal(getPlan(row.plan).id, "free");
  assert.equal(getPlan("bogus").id, "free");
  const other = defaultWorkspacePlan("acme");
  assert.equal(other.workspaceId, "acme");
  assert.equal(other.plan, "free");
});

await check("friendlyCheckoutError: plain language, never raw JSON", () => {
  // The exact Stripe failure seen live Nov 21, 2026: the account has
  // no payment methods activated for CAD (onboarding incomplete).
  const noMethods = friendlyCheckoutError(502, {
    error: "stripe_error",
    message:
      "No valid payment method types for this Checkout Session. Please " +
      "ensure that you have activated payment methods compatible with " +
      "your chosen currency in your dashboard.",
  });
  assert.match(noMethods, /payment methods/);
  assert.match(noMethods, /Stripe onboarding/);
  assert.match(noMethods, /No charge was made/);
  assert.doesNotMatch(noMethods, /[{"]/);
  // Another Stripe failure keeps Stripe's own sentence, as prose.
  const otherStripe = friendlyCheckoutError(502, {
    error: "stripe_error",
    message: "The price is invalid.",
  });
  assert.match(otherStripe, /Stripe couldn't start checkout/);
  assert.match(otherStripe, /The price is invalid/);
  assert.match(otherStripe, /No charge was made/);
  // Billing not connected (503 from the route).
  assert.match(
    friendlyCheckoutError(503, {
      error: "billing_not_connected",
      message: "set STRIPE_SECRET_KEY …",
    }),
    /Billing isn't connected yet/,
  );
  // Bad tier (400) and server errors stay generic.
  assert.match(
    friendlyCheckoutError(400, { error: "Unknown tier for checkout: x" }),
    /Checkout couldn't start/,
  );
  assert.match(
    friendlyCheckoutError(500, null),
    /checkout service had a problem/,
  );
  // The request never reaching the server (offline) is its own case.
  assert.match(
    friendlyCheckoutError(0, null),
    /Couldn't reach the checkout service/,
  );
});

await check("identity: shared/default/guessable workspace cannot check out", () => {
  assert.equal(isCustomerWorkspaceId("ws_123e4567-e89b-12d3-a456-426614174000"), true);
  for (const bad of ["default", "", "acme", "ws_short", undefined, null, 42]) {
    assert.equal(isCustomerWorkspaceId(bad), false, String(bad));
    assert.throws(
      () => buildCheckoutPayload("starter", { workspaceId: bad }),
      /workspace identity/,
      String(bad),
    );
  }
  assert.throws(() => buildCheckoutPayload("starter"), /workspace identity/);
  assert.throws(
    () =>
      buildCheckoutPayload("starter", {
        workspaceId: "ws_123e4567-e89b-12d3-a456-426614174000",
        customerEmail: "not-an-email",
      }),
    /email/,
  );
  const withEmail = buildCheckoutPayload("starter", {
    workspaceId: "ws_123e4567-e89b-12d3-a456-426614174000",
    customerEmail: "Buyer@Example.com",
  });
  assert.equal(withEmail.customer_email, "buyer@example.com");
  assert.equal(
    checkoutPayloadToFormBody(withEmail).get("customer_email"),
    "buyer@example.com",
  );
});

await check("currency: mismatch surfaced, existing default kept, decision owed", () => {
  clearBillingEnv();
  const cfg = billingCurrencyConfig();
  assert.equal(cfg.plans_currency, "USD"); // plans.json default kept
  assert.equal(cfg.display_claim_currency, "CAD");
  assert.equal(cfg.configured_currency, null);
  assert.equal(cfg.mismatch, true);
  assert.equal(cfg.decision_owed, true);
  assert.match(cfg.note, /decision owed/i);
  process.env.KEYSENTRY_BILLING_CURRENCY = "CAD";
  const cad = billingCurrencyConfig();
  assert.equal(cad.configured_currency, "CAD");
  assert.equal(cad.decision_owed, true); // still disagrees with plans.json
  process.env.KEYSENTRY_BILLING_CURRENCY = "bogus";
  assert.equal(billingCurrencyConfig().configured_currency, null);
  restoreEnv();
});

await check("portal payload: bound customer + return url, rejects unbound", () => {
  process.env.KEYSENTRY_APP_URL = "https://example.test";
  const payload = buildPortalPayload({ stripeCustomerId: "cus_abc123" });
  assert.equal(payload.customer, "cus_abc123");
  assert.equal(payload.return_url, "https://example.test/pricing");
  const form = portalPayloadToFormBody(payload);
  assert.equal(form.get("customer"), "cus_abc123");
  assert.equal(form.get("return_url"), "https://example.test/pricing");
  assert.throws(
    () => buildPortalPayload({ stripeCustomerId: "default" }),
    /No Stripe customer/,
  );
  restoreEnv();
});

await check("webhook resolution: paid plan never lands on shared workspace", () => {
  const ws = "ws_123e4567-e89b-12d3-a456-426614174000";
  const ok = resolveWebhookPlanChange({
    type: "checkout.session.completed",
    data: { object: { customer: "cus_1", metadata: { tier: "team", workspace_id: ws } } },
  });
  assert.deepEqual(ok, {
    action: "upsert", workspaceId: ws, tier: "team",
    status: "active", stripeCustomerId: "cus_1",
  });
  for (const meta of [{ tier: "team", workspace_id: "default" }, { tier: "team" }, undefined]) {
    const bad = resolveWebhookPlanChange({
      type: "checkout.session.completed",
      data: { object: { customer: "cus_1", metadata: meta } },
    });
    assert.equal(bad.action, "invalid");
    assert.match(bad.reason, /shared/);
  }
});

await check("webhook resolution: cancel downgrades, failure marks past_due", () => {
  const ws = "ws_123e4567-e89b-12d3-a456-426614174000";
  assert.deepEqual(
    resolveWebhookPlanChange({
      type: "customer.subscription.deleted",
      data: { object: { customer: "cus_1", metadata: { tier: "team", workspace_id: ws } } },
    }),
    { action: "downgrade", workspaceId: ws, tier: "free", status: "canceled",
       stripeCustomerId: "cus_1", needsCustomerLookup: false },
  );
  // No metadata: resolve by Stripe customer lookup in the route.
  const byCustomer = resolveWebhookPlanChange({
    type: "customer.subscription.deleted",
    data: { object: { customer: "cus_1" } },
  });
  assert.equal(byCustomer.action, "downgrade");
  assert.equal(byCustomer.needsCustomerLookup, true);
  const terminal = resolveWebhookPlanChange({
    type: "customer.subscription.updated",
    data: { object: { customer: "cus_1", status: "canceled",
      metadata: { tier: "team", workspace_id: ws } } },
  });
  assert.equal(terminal.action, "downgrade");
  assert.equal(terminal.tier, "free");
  const failed = resolveWebhookPlanChange({
    type: "invoice.payment_failed",
    data: { object: { customer: "cus_1" } },
  });
  assert.equal(failed.action, "past_due");
  assert.equal(failed.tier, null);
  assert.equal(failed.needsCustomerLookup, true);
  assert.equal(
    resolveWebhookPlanChange({ type: "charge.refunded", data: { object: {} } }).action,
    "ignore",
  );
});


restoreEnv();
console.log(`\nbilling: ${passed} checks passed`);
