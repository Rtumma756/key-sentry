// Billing checkout.
// POST /api/billing/checkout { tier, workspace_id, customer_email? }
//   -> a Stripe Checkout Session bound to that per-customer workspace
//   (ws_<uuid>). Missing/shared ("default") identity -> 400
//   identity_required, no charge: a paid plan must never land on a
//   workspace everyone shares.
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
  IDENTITY_REQUIRED_MESSAGE,
  isBillingConfigured,
  isBillingLive,
  isCustomerWorkspaceId,
} from "@/lib/billing";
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
      "POST /api/billing/checkout with { tier, workspace_id } — tier is maker, starter, premium, team, premium_plus, or business; workspace_id is your per-customer ws_<uuid> identity (the pricing page creates one in your browser). The shared 'default' workspace cannot check out.",
      "Cancel / payment method: POST /api/billing/portal with { workspace_id } (same gate). Terms/refund draft: /terms.",
      "Without STRIPE_SECRET_KEY the route answers 503 billing_not_connected and the free layer keeps working.",
      "With the key set but KEYSENTRY_BILLING_LIVE unset, it returns a dry-run of the exact Stripe payload.",
      "With KEYSENTRY_BILLING_LIVE=1 it creates a real Stripe Checkout Session.",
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
    ],
    billing_connected: isBillingConfigured(),
    billing_live: isBillingLive(),
    currency: billingCurrencyConfig(),
    identity:
      "Per-customer ws_<uuid> workspace id required; not a sign-in " +
      "yet — real accounts are still required before public live " +
      "charging.",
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
  const tier = typeof fields?.tier === "string" ? fields.tier : "";
  if (!tier) {
    return NextResponse.json(
      { error: "Missing tier — want { tier: 'maker' | 'starter' | 'premium' | 'team' | 'premium_plus' | 'business', workspace_id: 'ws_<uuid>' }." },
      { status: 400 },
    );
  }
  const workspaceId =
    typeof fields?.workspace_id === "string"
      ? fields.workspace_id
      : typeof fields?.workspaceId === "string"
        ? fields.workspaceId
        : "";
  if (!isCustomerWorkspaceId(workspaceId)) {
    return NextResponse.json(
      { error: "identity_required", message: IDENTITY_REQUIRED_MESSAGE },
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
