// Stripe billing — CONNECTED Nov 21, 2026 (Atkins international,
// live mode). Stripe Tax active (head office Suite 3101, 1 Quarrington
// Lane, North York, ON M3C 0S4; CA GST/HST registered; default tax code
// txcd_10103001, tax-exclusive prices). buildCheckoutPayload returns
// the exact request body that IS POSTed to api.stripe.com/v1/checkout
// /sessions once STRIPE_SECRET_KEY exists and KEYSENTRY_BILLING_LIVE=1;
// the checkout route only performs that POST when live. verifyWebhook
// Signature implements Stripe's v1 HMAC-SHA256 scheme with node:crypto.
//
// Env vars (names only — values are never logged or stored here):
//   STRIPE_SECRET_KEY      secret key (sk_...) — enables live checkout
//   STRIPE_WEBHOOK_SECRET  webhook signing secret (whsec_...)
//   STRIPE_PRICE_MAKER / STRIPE_PRICE_STARTER / STRIPE_PRICE_PREMIUM /
//   STRIPE_PRICE_TEAM / STRIPE_PRICE_PREMIUM_PLUS / STRIPE_PRICE_BUSINESS
//                          Price IDs (price_...) per paid tier
//   KEYSENTRY_APP_URL      public app URL for success/cancel redirects
//   KEYSENTRY_BILLING_LIVE=1  request live mode (default off). Live
//                          mode additionally requires the dedicated
//                          KEYSENTRY_WORKSPACE_SESSION_SECRET (>= 32
//                          chars): with the flag set but that secret
//                          missing/too short, checkout/portal fail
//                          closed (503) and Stripe is never called —
//                          a fallback-derived session cookie is
//                          enough for Preview/dry-run, never for a
//                          real charge. Dry-run is unchanged.
//   KEYSENTRY_BILLING_CURRENCY  CAD or USD once the owner decides
//                          (unset = decision still owed; live checkout
//                          refuses to run while currencies disagree)
//
// Identity (Dec 24, 2026 Preview fix; Dec 26 plan-read scoping):
// there is still no sign-in, so checkout/plan/portal are bound to a
// per-customer workspace id (ws_<uuid>) issued SERVER-side into a
// signed HttpOnly cookie by POST /api/billing/session (see
// lib/workspace-session.ts). Routes derive the workspace from that
// cookie only — a workspace id named by the caller is never trusted
// (401 without the cookie, 403 when it disagrees with the cookie).
// The shared "default" workspace can never check out, and the
// webhook never applies a paid plan to it. The cookie is NOT real
// authentication — real sign-in is still required before public
// live charging (see STRIPE-ONBOARDING-READINESS-2026-12-24.md).

import { createHmac, timingSafeEqual } from "node:crypto";
import plansData from "./plans.json" with { type: "json" };

/** Paid tiers that have a checkout. Free has nothing to buy;
 * Enterprise is custom pricing (out of scope for this stub). */
export const CHECKOUT_TIERS = [
  "maker",
  "starter",
  "premium",
  "team",
  "premium_plus",
  "business",
] as const;
export type CheckoutTier = (typeof CHECKOUT_TIERS)[number];

const PRICE_ENV: Record<CheckoutTier, string> = {
  maker: "STRIPE_PRICE_MAKER",
  starter: "STRIPE_PRICE_STARTER",
  premium: "STRIPE_PRICE_PREMIUM",
  team: "STRIPE_PRICE_TEAM",
  premium_plus: "STRIPE_PRICE_PREMIUM_PLUS",
  business: "STRIPE_PRICE_BUSINESS",
};

/** Placeholder Price ID used when the env var is unset — clearly not
 * a real Stripe ID, so a dry-run payload can never charge anyone. */
export function pricePlaceholder(tier: CheckoutTier): string {
  return `price_${tier}_placeholder`;
}

export function priceIdForTier(tier: CheckoutTier): string {
  return process.env[PRICE_ENV[tier]] || pricePlaceholder(tier);
}

export function isPriceConfigured(tier: CheckoutTier): boolean {
  return Boolean(process.env[PRICE_ENV[tier]]);
}

export function isBillingConfigured(): boolean {
  return Boolean(process.env.STRIPE_SECRET_KEY);
}

export function isWebhookConfigured(): boolean {
  return Boolean(process.env.STRIPE_WEBHOOK_SECRET);
}

/** True only when the dedicated workspace-session secret is set
 * and long enough (>= 32 chars). Same check as
 * hasDedicatedWorkspaceSessionSecret in lib/workspace-session.ts,
 * duplicated here (like the workspace-id shape above) so this
 * module stays importable by plain-node tests; kept in sync by
 * tests/workspace-session.test.mjs. Reveals nothing about the
 * secret's value. */
export function hasDedicatedWorkspaceSessionSecret(): boolean {
  const dedicated =
    process.env.KEYSENTRY_WORKSPACE_SESSION_SECRET?.trim();
  return Boolean(dedicated && dedicated.length >= 32);
}

/** The operator asked for live mode (flag only). This alone never
 * authorizes a Stripe call — see isBillingLive. */
export function isBillingLiveRequested(): boolean {
  return process.env.KEYSENTRY_BILLING_LIVE === "1";
}

/** Effective live mode: the flag is set AND the dedicated
 * workspace-session secret is present (>= 32 chars). Without the
 * dedicated secret the session cookie is signed with a key derived
 * from an unrelated fallback secret; that is fine for Preview and
 * dry-run, but a real charge/portal session must be bound to an
 * identity protected by its own secret. Fail-closed: any doubt
 * reads as not live, and the routes answer the explicit 503 from
 * liveBillingBlockedResponse instead of silently dry-running. */
export function isBillingLive(): boolean {
  return isBillingLiveRequested() && hasDedicatedWorkspaceSessionSecret();
}

/** The fail-closed answer when live mode was requested but the
 * dedicated session secret is missing/too short, or null when live
 * mode was not requested (dry-run proceeds exactly as before) or
 * the gate passes. Routes return this before any Stripe call. */
export function liveBillingBlockedResponse(): Response | null {
  if (!isBillingLiveRequested() || hasDedicatedWorkspaceSessionSecret()) {
    return null;
  }
  return new Response(
    JSON.stringify({
      error: "dedicated_workspace_session_secret_required",
      message:
        "Live billing is blocked: KEYSENTRY_BILLING_LIVE=1 also " +
        "requires the dedicated KEYSENTRY_WORKSPACE_SESSION_SECRET " +
        "(32+ characters) so the workspace identity a charge is " +
        "bound to is signed with its own secret, not a fallback. " +
        "Set it in Vercel → Settings → Environment Variables, then " +
        "redeploy. No charge was made and nothing was changed; " +
        "the free layer is unaffected.",
      free_layer_unaffected: true,
    }),
    { status: 503, headers: { "Content-Type": "application/json" } },
  );
}

export function appBaseUrl(): string {
  return (
    process.env.KEYSENTRY_APP_URL || "https://key-sentry-inky.vercel.app"
  ).replace(/\/$/, "");
}

/** Per-customer workspace identity: ws_ + a UUID (or other long
 * unguessable token). Short/guessable ids and the shared "default"
 * workspace are rejected so a purchase can never land on a workspace
 * everyone shares. */
const CUSTOMER_WORKSPACE_RE = /^ws_[A-Za-z0-9_-]{16,80}$/;

export function isCustomerWorkspaceId(value: unknown): value is string {
  return typeof value === "string" && CUSTOMER_WORKSPACE_RE.test(value);
}

export const IDENTITY_REQUIRED_MESSAGE =
  "Checkout needs your own workspace identity first, so a paid plan " +
  "is bound to you and not to a shared workspace. Reload the pricing " +
  "page (it starts a signed workspace session in this browser) and " +
  "try again — no charge was made. Note: this browser session is " +
  "not a sign-in yet; real accounts are still required before " +
  "public live charging.";

export interface BillingCurrencyConfig {
  /** Currency recorded in lib/plans.json (existing default, kept). */
  plans_currency: string;
  /** Currency the pricing copy historically claimed. */
  display_claim_currency: string;
  /** Owner's decision via KEYSENTRY_BILLING_CURRENCY, or null. */
  configured_currency: string | null;
  mismatch: boolean;
  decision_owed: boolean;
  note: string;
}

/** Surface the USD/CAD mismatch instead of silently deciding it.
 * plans.json says USD, pricing copy said CAD, and the currency of
 * the Stripe Prices is unverified. Until the owner sets
 * KEYSENTRY_BILLING_CURRENCY and plans/display/Stripe Prices all
 * agree, decision_owed stays true and live checkout refuses to run. */
export function billingCurrencyConfig(): BillingCurrencyConfig {
  const plansCurrency = String(
    (plansData as { currency?: unknown }).currency ?? "USD",
  ).toUpperCase();
  const displayClaim = "CAD";
  const raw = (process.env.KEYSENTRY_BILLING_CURRENCY ?? "")
    .trim()
    .toUpperCase();
  const configured = raw === "CAD" || raw === "USD" ? raw : null;
  const mismatch =
    plansCurrency !== displayClaim ||
    (configured !== null && configured !== plansCurrency);
  const decisionOwed = configured === null || mismatch;
  return {
    plans_currency: plansCurrency,
    display_claim_currency: displayClaim,
    configured_currency: configured,
    mismatch,
    decision_owed: decisionOwed,
    note: decisionOwed
      ? `Currency decision owed by the owner: plan data says ${plansCurrency}, ` +
        `pricing copy said ${displayClaim}, Stripe Price currency is ` +
        "unverified. Existing default kept; no currency was chosen here. " +
        "Set KEYSENTRY_BILLING_CURRENCY and align plans.json, pricing " +
        "copy and Stripe Prices before live checkout."
      : `Currency aligned at ${configured}.`,
  };
}

/** Typed error raised when billing is not configured. Routes answer
 * 503 billing_not_connected instead of crashing. */
export class BillingNotConfigured extends Error {
  code = "billing_not_connected";
  constructor(message?: string) {
    super(
      message ??
        "Stripe billing is not connected. Set STRIPE_SECRET_KEY (and " +
          "STRIPE_WEBHOOK_SECRET for webhooks) in Vercel → Settings → " +
          "Environment Variables, then redeploy. The free layer is " +
          "unaffected.",
    );
    this.name = "BillingNotConfigured";
  }
}

export function requireBillingConfigured(): void {
  if (!isBillingConfigured()) throw new BillingNotConfigured();
}

export function requireWebhookConfigured(): void {
  if (!isWebhookConfigured()) {
    throw new BillingNotConfigured(
      "Stripe webhook signing is not configured. Set " +
        "STRIPE_WEBHOOK_SECRET in Vercel → Settings → Environment " +
        "Variables, then redeploy.",
    );
  }
}

/** Setup instructions returned with every 503 billing_not_connected,
 * so the operator (and the dashboard banner) always know the next
 * step. The free layer is unaffected — this is never a dead end. */
export const BILLING_SETUP_INSTRUCTIONS =
  "Stripe billing is not connected. To connect it: in Vercel, set " +
  "STRIPE_SECRET_KEY and STRIPE_WEBHOOK_SECRET (from the Stripe " +
  "dashboard), plus STRIPE_PRICE_MAKER, STRIPE_PRICE_STARTER, " +
  "STRIPE_PRICE_PREMIUM, STRIPE_PRICE_TEAM, STRIPE_PRICE_PREMIUM_PLUS " +
  "and STRIPE_PRICE_BUSINESS (the Price IDs for the $19 / $49 / $99 / " +
  "$149 / $299 / $499 tiers), then redeploy. Until then the free layer " +
  "keeps working exactly as before — no checkout, no charges.";

export function billingNotConnectedResponse(): Response {
  return new Response(
    JSON.stringify({
      error: "billing_not_connected",
      message: BILLING_SETUP_INSTRUCTIONS,
      free_layer_unaffected: true,
    }),
    { status: 503, headers: { "Content-Type": "application/json" } },
  );
}

/** Plain-language message for a failed checkout POST, for the
 * pricing page to show the user — never raw JSON, never a stack
 * trace. `status` is the HTTP status of the checkout response (0
 * when the request never reached the server); `data` is the parsed
 * JSON body, if any. Every branch says no charge was made, because
 * a failed session creation never charges anyone. */
export function friendlyCheckoutError(
  status: number,
  data: unknown,
): string {
  if (status === 0) {
    return (
      "Couldn't reach the checkout service. Check your connection " +
      "and try again — no charge was made."
    );
  }
  const body =
    data !== null && typeof data === "object"
      ? (data as { error?: unknown; message?: unknown })
      : {};
  if (body.error === "billing_not_connected") {
    return (
      "Billing isn't connected yet, so checkout is unavailable. " +
      "The free plan keeps working — no charge was made."
    );
  }
  if (body.error === "stripe_error") {
    const stripeMessage =
      typeof body.message === "string" ? body.message : "";
    if (stripeMessage.includes("No valid payment method types")) {
      return (
        "Checkout isn't available yet — the Stripe account still " +
        "needs payment methods enabled. The account owner needs to " +
        "finish Stripe onboarding first. No charge was made."
      );
    }
    if (stripeMessage) {
      return `Stripe couldn't start checkout: ${stripeMessage} No charge was made.`;
    }
    return (
      "Stripe couldn't start checkout. Please try again — no charge " +
      "was made."
    );
  }
  if (status >= 500) {
    return (
      "The checkout service had a problem. Please try again in a " +
      "moment — no charge was made."
    );
  }
  return "Checkout couldn't start. Please try again — no charge was made.";
}

export interface CheckoutPayload {
  mode: "subscription";
  line_items: [{ price: string; quantity: 1 }];
  success_url: string;
  cancel_url: string;
  metadata: { tier: CheckoutTier; workspace_id: string };
  /** Stripe echoes this back on the session; bound to the buyer. */
  client_reference_id: string;
  /** Carried onto the subscription so later updated/deleted events
   * still know which workspace they belong to. */
  subscription_data: {
    metadata: { tier: CheckoutTier; workspace_id: string };
  };
  customer_email?: string;
  allow_promotion_codes: boolean;
  /** Stripe Tax: tax is calculated automatically from the buyer's
   * location at checkout (prices are tax-exclusive). Requires Stripe
   * Tax active with a CA GST/HST registration — done Nov 21, 2026. */
  automatic_tax: { enabled: true };
}

/**
 * The exact request body that would be POSTed to
 * api.stripe.com/v1/checkout/sessions for `tier` (form-encoded on the
 * wire — see checkoutPayloadToFormBody). Throws for Free (nothing to
 * buy) and Enterprise (custom pricing, no self-serve checkout).
 */
export function buildCheckoutPayload(
  tier: string,
  opts: { workspaceId?: string; customerEmail?: string } = {},
): CheckoutPayload {
  if (tier === "free") {
    throw new Error("The Free plan ($0) has no checkout — nothing to buy.");
  }
  if (tier === "enterprise") {
    throw new Error(
      "Enterprise is custom pricing — contact us instead of checking out.",
    );
  }
  if (!(CHECKOUT_TIERS as readonly string[]).includes(tier)) {
    throw new Error(`Unknown tier for checkout: ${tier}`);
  }
  const checkoutTier = tier as CheckoutTier;
  if (!isCustomerWorkspaceId(opts.workspaceId)) {
    throw new Error(IDENTITY_REQUIRED_MESSAGE);
  }
  const workspaceId = opts.workspaceId;
  const email = opts.customerEmail?.trim().toLowerCase();
  if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    throw new Error("That email address doesn't look valid — no charge was made.");
  }
  const base = appBaseUrl();
  return {
    mode: "subscription",
    line_items: [{ price: priceIdForTier(checkoutTier), quantity: 1 }],
    success_url: `${base}/billing/success?session_id={CHECKOUT_SESSION_ID}`,
    cancel_url: `${base}/billing/cancelled`,
    metadata: { tier: checkoutTier, workspace_id: workspaceId },
    client_reference_id: workspaceId,
    subscription_data: {
      metadata: { tier: checkoutTier, workspace_id: workspaceId },
    },
    ...(email ? { customer_email: email } : {}),
    allow_promotion_codes: true,
    automatic_tax: { enabled: true },
  };
}

/** Encode a checkout payload the way Stripe expects it:
 * application/x-www-form-urlencoded with bracket notation. */
export function checkoutPayloadToFormBody(
  payload: CheckoutPayload,
): URLSearchParams {
  const body = new URLSearchParams();
  body.set("mode", payload.mode);
  body.set("line_items[0][price]", payload.line_items[0].price);
  body.set("line_items[0][quantity]", "1");
  body.set("success_url", payload.success_url);
  body.set("cancel_url", payload.cancel_url);
  body.set("metadata[tier]", payload.metadata.tier);
  body.set("metadata[workspace_id]", payload.metadata.workspace_id);
  body.set("client_reference_id", payload.client_reference_id);
  body.set(
    "subscription_data[metadata][tier]",
    payload.subscription_data.metadata.tier,
  );
  body.set(
    "subscription_data[metadata][workspace_id]",
    payload.subscription_data.metadata.workspace_id,
  );
  if (payload.customer_email) {
    body.set("customer_email", payload.customer_email);
  }
  body.set("allow_promotion_codes", "true");
  body.set("automatic_tax[enabled]", "true");
  return body;
}

/** Map a Stripe Price ID back to its tier (env-configured prices).
 * Returns null for unknown/placeholder prices. */
export function tierForPriceId(priceId: string): CheckoutTier | null {
  for (const tier of CHECKOUT_TIERS) {
    if (process.env[PRICE_ENV[tier]] && process.env[PRICE_ENV[tier]] === priceId) {
      return tier;
    }
  }
  return null;
}

// --- Webhook signature verification (Stripe v1 scheme) --------------

/** Parse a Stripe-Signature header: "t=<ts>,v1=<hex>,v1=<hex>". */
export function parseStripeSignatureHeader(
  header: string,
): { timestamp: number | null; signatures: string[] } {
  let timestamp: number | null = null;
  const signatures: string[] = [];
  for (const part of header.split(",")) {
    const [key, ...rest] = part.split("=");
    const value = rest.join("=");
    if (key === "t") {
      const parsed = Number.parseInt(value, 10);
      timestamp = Number.isFinite(parsed) ? parsed : null;
    } else if (key === "v1" && value) {
      signatures.push(value);
    }
  }
  return { timestamp, signatures };
}

const WEBHOOK_TOLERANCE_SECONDS = 300; // Stripe's 5-minute window

/**
 * Verify a Stripe webhook signature (v1 HMAC-SHA256 scheme).
 * expected = HMAC_SHA256(secret, "<unix ts>.<raw body>"), compared in
 * constant time against any v1 signature in the header; the timestamp
 * must be within the tolerance window. Returns false (never throws)
 * for a missing/malformed header, a bad signature, or a stale event.
 */
export function verifyWebhookSignature(
  rawBody: string,
  signatureHeader: string,
  secret: string,
  toleranceSeconds: number = WEBHOOK_TOLERANCE_SECONDS,
  nowMs: number = Date.now(),
): boolean {
  if (!rawBody || !signatureHeader || !secret) return false;
  const { timestamp, signatures } = parseStripeSignatureHeader(signatureHeader);
  if (timestamp === null || signatures.length === 0) return false;
  if (Math.abs(nowMs / 1000 - timestamp) > toleranceSeconds) return false;
  const signedPayload = `${timestamp}.${rawBody}`;
  const expected = createHmac("sha256", secret)
    .update(signedPayload, "utf8")
    .digest("hex");
  for (const sig of signatures) {
    let a: Buffer;
    let b: Buffer;
    try {
      a = Buffer.from(sig, "hex");
      b = Buffer.from(expected, "hex");
    } catch {
      continue;
    }
    if (a.length === b.length && timingSafeEqual(a, b)) return true;
  }
  return false;
}

// --- Customer portal / cancel scaffold ------------------------------
// POST /api/billing/portal creates a Stripe Billing Portal session
// (self-serve cancel / payment-method update) for the Stripe
// customer bound to a workspace. Same gate as checkout: not
// configured -> 503, configured but not live -> dry-run payload,
// only KEYSENTRY_BILLING_LIVE=1 calls Stripe. Nothing here cancels
// anything by itself; the customer acts inside Stripe's portal and
// the resulting subscription.deleted webhook downgrades the plan.

export interface PortalPayload {
  customer: string;
  return_url: string;
}

export function buildPortalPayload(opts: {
  stripeCustomerId: string;
  returnUrl?: string;
}): PortalPayload {
  if (!/^cus_[A-Za-z0-9_-]+$/.test(opts.stripeCustomerId)) {
    throw new Error(
      "No Stripe customer is bound to this workspace yet, so there " +
        "is no billing portal to open. Nothing was changed.",
    );
  }
  return {
    customer: opts.stripeCustomerId,
    return_url: opts.returnUrl ?? `${appBaseUrl()}/pricing`,
  };
}

export function portalPayloadToFormBody(
  payload: PortalPayload,
): URLSearchParams {
  const body = new URLSearchParams();
  body.set("customer", payload.customer);
  body.set("return_url", payload.return_url);
  return body;
}

// --- Webhook plan-change resolution (pure, unit-tested) -------------

export type WebhookPlanChange =
  | {
      action: "upsert";
      workspaceId: string;
      tier: string;
      status: string;
      stripeCustomerId: string | null;
    }
  | {
      action: "downgrade";
      workspaceId: string | null;
      tier: "free";
      status: string;
      stripeCustomerId: string | null;
      needsCustomerLookup: boolean;
    }
  | {
      action: "past_due";
      workspaceId: string | null;
      tier: null;
      status: "past_due";
      stripeCustomerId: string | null;
      needsCustomerLookup: boolean;
    }
  | { action: "ignore"; reason: string }
  | { action: "invalid"; reason: string };

const TERMINAL_SUBSCRIPTION_STATUSES = new Set([
  "canceled",
  "unpaid",
  "incomplete_expired",
]);

/**
 * Decide what a verified Stripe event means for workspace_plans.
 * A paid plan is NEVER applied to the shared "default" workspace:
 * events without a valid per-customer workspace id are invalid
 * (or, for cancel/dunning where Stripe may omit metadata, resolved
 * by Stripe customer id lookup in the route).
 */
export function resolveWebhookPlanChange(event: {
  type?: string;
  data?: { object?: Record<string, unknown> };
}): WebhookPlanChange {
  const type = event.type ?? "";
  const obj = event.data?.object ?? {};
  const meta = obj.metadata as Record<string, unknown> | undefined;
  const workspaceId = isCustomerWorkspaceId(meta?.workspace_id)
    ? meta.workspace_id
    : null;
  const stripeCustomerId =
    typeof obj.customer === "string" ? obj.customer : null;
  const metaTier = typeof meta?.tier === "string" ? meta.tier : null;

  if (type === "checkout.session.completed") {
    if (!workspaceId) {
      return {
        action: "invalid",
        reason:
          "checkout.session.completed without a per-customer " +
          "workspace_id; refusing to apply a paid plan to a shared " +
          "workspace.",
      };
    }
    if (!metaTier) return { action: "invalid", reason: "No tier in session metadata." };
    return {
      action: "upsert",
      workspaceId,
      tier: metaTier,
      status: "active",
      stripeCustomerId,
    };
  }

  if (type === "customer.subscription.updated") {
    const status = typeof obj.status === "string" ? obj.status : "active";
    if (TERMINAL_SUBSCRIPTION_STATUSES.has(status)) {
      return {
        action: "downgrade",
        workspaceId,
        tier: "free",
        status,
        stripeCustomerId,
        needsCustomerLookup: workspaceId === null,
      };
    }
    if (!workspaceId) {
      return {
        action: "invalid",
        reason:
          "customer.subscription.updated without a per-customer " +
          "workspace_id; refusing to apply a paid plan to a shared " +
          "workspace.",
      };
    }
    let tier = metaTier;
    if (!tier) {
      const items = obj.items as
        | { data?: { price?: { id?: string } }[] }
        | undefined;
      const priceId = items?.data?.[0]?.price?.id;
      tier = typeof priceId === "string" ? tierForPriceId(priceId) : null;
    }
    if (!tier) return { action: "invalid", reason: "Could not determine the tier from this event." };
    return { action: "upsert", workspaceId, tier, status, stripeCustomerId };
  }

  if (type === "customer.subscription.deleted") {
    if (!workspaceId && !stripeCustomerId) {
      return { action: "invalid", reason: "Subscription deleted with no workspace or customer to downgrade." };
    }
    return {
      action: "downgrade",
      workspaceId,
      tier: "free",
      status: "canceled",
      stripeCustomerId,
      needsCustomerLookup: workspaceId === null,
    };
  }

  if (type === "invoice.payment_failed") {
    if (!workspaceId && !stripeCustomerId) {
      return { action: "ignore", reason: "Payment failed with no workspace or customer to mark past_due." };
    }
    return {
      action: "past_due",
      workspaceId,
      tier: null,
      status: "past_due",
      stripeCustomerId,
      needsCustomerLookup: workspaceId === null,
    };
  }

  return { action: "ignore", reason: `Unhandled event type: ${type || "(none)"}` };
}
