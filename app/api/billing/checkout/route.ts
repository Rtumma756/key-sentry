// Billing checkout.
// POST /api/billing/checkout { tier, customer_email? } with the
// signed HttpOnly workspace-session cookie (POST
// /api/billing/session issues it) -> a Stripe Checkout Session bound
// to the cookie's per-customer workspace. The workspace is derived
// from the cookie ONLY: no/tampered cookie -> 401, a body
// workspace_id that disagrees with the cookie -> 403, no charge
// either way — a paid plan must never land on a workspace everyone
// shares, or on someone else's workspace.
//   * Stripe NOT connected (no STRIPE_SECRET_KEY): 503
//     billing_not_connected with setup instructions — the free layer is
//     unaffected, never a dead end.
//   * Connected, KEYSENTRY_BILLING_LIVE != 1 (default): 200 dry-run
//     with the exact payload that would be POSTed to Stripe, so the
//     path is testable without charging anyone.
//   * Connected + KEYSENTRY_BILLING_LIVE=1: the payload is POSTed to
//     api.stripe.com/v1/checkout/sessions and Stripe's response is
//     returned.
// GET /api/billing/checkout -> documentation for the checkout flow
// (API docs only — the dashboard UpgradeBanner links to /pricing,
// where each paid tier has a working checkout button).

import { NextResponse } from "next/server";
import { readJsonBodyCapped } from "@/lib/http-guard";
import { checkRateLimit } from "@/lib/rate-limit";
import {
  billingCurrencyConfig,
  billingNotConnectedResponse,
  buildCheckoutPayload,
  CHECKOUT_TIERS,
  checkoutPayloadToFormBody,
  hasDedicatedWorkspaceSessionSecret,
  isBillingConfigured,
  isBillingLive,
  isBillingLiveRequested,
  liveBillingBlockedResponse,
} from "@/lib/billing";
import { authorizeWorkspaceRequest } from "@/lib/workspace-session";
import { getAllPlans } from "@/lib/plans";

export const dynamic = "force-dynamic";

const STRIPE_CHECKOUT_SESSIONS_URL =
  "https://api.stripe.com/v1/checkout/sessions";

export async function GET(req: Request) {
  const limited = checkRateLimit(req, "read");
  if (limited) return limited;
  return NextResponse.json({
    documentation:
      "KeySentry billing checkout — gated off/dry-run until the owner " +
      "finishes Stripe onboarding, decides currency, and separately " +
      "approves live billing.",
    tiers: getAllPlans().map((t) => ({
      id: t.id,
      name: t.name,
      price: t.price_label,
      summary: t.summary,
    })),
    checkout_tiers: [...CHECKOUT_TIERS],
    how_it_works: [
      "POST /api/billing/session first (the pricing page does this): the server issues your per-customer ws_<uuid> workspace into a signed HttpOnly cookie. A workspace id you supply yourself is never adopted.",
      "POST /api/billing/checkout with { tier } — tier is maker, starter, premium, team, premium_plus, or business. The workspace comes from the session cookie only; no cookie answers 401 and a mismatched workspace_id answers 403. The shared 'default' workspace cannot check out.",
      "Cancel / payment method: POST /api/billing/portal (same session gate). Terms/refund draft: /terms.",
      "Without STRIPE_SECRET_KEY the route answers 503 billing_not_connected and the free layer keeps working.",
      "With the key set but KEYSENTRY_BILLING_LIVE unset, it returns a dry-run of the exact Stripe payload.",
      "With KEYSENTRY_BILLING_LIVE=1 AND the dedicated KEYSENTRY_WORKSPACE_SESSION_SECRET (32+ chars) it creates a real Stripe Checkout Session; the flag without that secret fails closed (503 dedicated_workspace_session_secret_required) and Stripe is never called.",
      "A completed checkout is applied by the Stripe webhook (POST /api/billing/webhook) — no route sets a plan directly.",
    ],
    env_vars: [
      "STRIPE_SECRET_KEY",
      "STRIPE_WEBHOOK_SECRET",
      "STRIPE_PRICE_MAKER",
      "STRIPE_PRICE_STARTER",
      "STRIPE_PRICE_PREMIUM",
      "STRIPE_PRICE_TEAM",
      "STRIPE_PRICE_PREMIUM_PLUS",
      "STRIPE_PRICE_BUSINESS",
      "KEYSENTRY_APP_URL",
      "KEYSENTRY_BILLING_LIVE",
      "KEYSENTRY_BILLING_CURRENCY",
      "KEYSENTRY_WORKSPACE_SESSION_SECRET",
    ],
    billing_connected: isBillingConfigured(),
    billing_live: isBillingLive(),
    billing_live_requested: isBillingLiveRequested(),
    dedicated_workspace_session_secret_configured:
      hasDedicatedWorkspaceSessionSecret(),
    currency: billingCurrencyConfig(),
    identity:
      "Signed HttpOnly workspace-session cookie required (POST " +
      "/api/billing/session); not a sign-in yet — real accounts " +
      "are still required before public live charging.",
  });
}

export async function POST(req: Request) {
  const limited = checkRateLimit(req, "mutate");
  if (limited) return limited;
  const parsedBody = await readJsonBodyCapped(req);
  if (!parsedBody.ok) return parsedBody.response;
  const body: unknown = parsedBody.body;
  const fields = body as {
    tier?: unknown;
    workspace_id?: unknown;
    workspaceId?: unknown;
    customer_email?: unknown;
  };
  const claimedWorkspaceId =
    typeof fields?.workspace_id === "string"
      ? fields.workspace_id
      : typeof fields?.workspaceId === "string"
        ? fields.workspaceId
        : null;
  const auth = authorizeWorkspaceRequest(req, claimedWorkspaceId);
  if (!auth.ok) return auth.response;
  const workspaceId = auth.workspaceId;
  const tier = typeof fields?.tier === "string" ? fields.tier : "";
  if (!tier) {
    return NextResponse.json(
      { error: "Missing tier — want { tier: 'maker' | 'starter' | 'premium' | 'team' | 'premium_plus' | 'business' } with your workspace-session cookie." },
      { status: 400 },
    );
  }
  let payload;
  try {
    payload = buildCheckoutPayload(tier, {
      workspaceId,
      customerEmail:
        typeof fields?.customer_email === "string"
          ? fields.customer_email
          : undefined,
    });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Invalid tier." },
      { status: 400 },
    );
  }
  if (!isBillingConfigured()) {
    return billingNotConnectedResponse();
  }
  // Live requested without the dedicated session secret: fail
  // closed (503) before any Stripe call. Dry-run (flag unset) is
  // unchanged — liveBillingBlockedResponse is null then.
  const liveBlocked = liveBillingBlockedResponse();
  if (liveBlocked) return liveBlocked;
  if (!isBillingLive()) {
    // Dry-run (default): return the exact payload, call nothing.
    return NextResponse.json({
      mode: "dry-run",
      tier,
      workspace_id: workspaceId,
      currency: billingCurrencyConfig(),
      payload,
      note:
        "Stripe is configured but KEYSENTRY_BILLING_LIVE is not 1, so no " +
        "call was made. Set KEYSENTRY_BILLING_LIVE=1 to create a real " +
        "Checkout Session.",
    });
  }
  // Currency guard: never charge while plan data, pricing copy and
  // the owner's currency decision disagree (USD vs CAD is still
  // owed). Refusing here means an accidental live flip cannot bill
  // anyone in the wrong currency.
  const currency = billingCurrencyConfig();
  if (currency.decision_owed) {
    return NextResponse.json(
      {
        error: "currency_decision_owed",
        message:
          "Live checkout is blocked until the owner decides CAD vs " +
          "USD and plan data, pricing copy and Stripe Prices agree. " +
          "No charge was made.",
        currency,
      },
      { status: 503 },
    );
  }
  // Live path — the only place api.stripe.com is ever called.
  // Automatic tax is on in the payload (Stripe Tax, CA GST/HST
  // registered Nov 21, 2026); prices are tax-exclusive.
  const res = await fetch(STRIPE_CHECKOUT_SESSIONS_URL, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${process.env.STRIPE_SECRET_KEY}`,
      "Content-Type": "application/x-www-form-urlencoded",
    },
    body: checkoutPayloadToFormBody(payload),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const message =
      typeof (data as { error?: { message?: unknown } })?.error?.message ===
      "string"
        ? (data as { error: { message: string } }).error.message
        : `Stripe answered HTTP ${res.status}.`;
    return NextResponse.json(
      { error: "stripe_error", message },
      { status: 502 },
    );
  }
  return NextResponse.json({
    mode: "live",
    tier,
    workspace_id: workspaceId,
    session: data,
  });
}
