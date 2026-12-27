// Customer portal / cancel scaffold.
// POST /api/billing/portal with the signed HttpOnly
// workspace-session cookie -> Stripe Billing Portal session for the
// Stripe customer bound to the cookie's workspace, where the
// customer can cancel or update their payment method themselves.
//   * Stripe NOT connected: 503 billing_not_connected.
//   * Connected, KEYSENTRY_BILLING_LIVE != 1 (default): 200 dry-run
//     with the exact payload that would be POSTed — calls nothing,
//     cancels nothing.
//   * Connected + KEYSENTRY_BILLING_LIVE=1: creates a real portal
//     session. (Not enabled anywhere today; flipping live billing is
//     a separate owner approval.)
// Identity: the workspace is derived from the session cookie ONLY
// (POST /api/billing/session issues it) — no/tampered cookie -> 401,
// a body workspace_id that disagrees with the cookie -> 403, and the
// shared "default" workspace has no portal. The cookie is not
// sign-in; real auth is still required before public live charging.

import { NextResponse } from "next/server";
import { readJsonBodyCapped } from "@/lib/http-guard";
import { checkRateLimit } from "@/lib/rate-limit";
import { VaultNotConfigured } from "@/lib/vault-crypto";
import {
  billingCurrencyConfig,
  billingNotConnectedResponse,
  buildPortalPayload,
  hasDedicatedWorkspaceSessionSecret,
  isBillingConfigured,
  isBillingLive,
  isBillingLiveRequested,
  liveBillingBlockedResponse,
  portalPayloadToFormBody,
} from "@/lib/billing";
import { authorizeWorkspaceRequest } from "@/lib/workspace-session";
import { getWorkspacePlan } from "@/lib/billing-db";

export const dynamic = "force-dynamic";

const STRIPE_PORTAL_SESSIONS_URL =
  "https://api.stripe.com/v1/billing_portal/sessions";

export async function GET(req: Request) {
  const limited = checkRateLimit(req, "read");
  if (limited) return limited;
  return NextResponse.json({
    documentation:
      "KeySentry billing portal (cancel / payment method) — scaffold, " +
      "gated off by default.",
    how_it_works: [
      "POST /api/billing/portal with your signed workspace-session cookie (POST /api/billing/session issues it; the pricing page does this). No cookie answers 401; a mismatched workspace_id answers 403.",
      "Without STRIPE_SECRET_KEY the route answers 503 billing_not_connected.",
      "With the key set but KEYSENTRY_BILLING_LIVE unset, it returns a dry-run of the exact Stripe payload and cancels nothing.",
      "With KEYSENTRY_BILLING_LIVE=1 AND the dedicated KEYSENTRY_WORKSPACE_SESSION_SECRET (32+ chars) it creates a Stripe Billing Portal session; the flag without that secret fails closed (503 dedicated_workspace_session_secret_required). Cancelling there downgrades the plan via the customer.subscription.deleted webhook.",
    ],
    billing_connected: isBillingConfigured(),
    billing_live: isBillingLive(),
    billing_live_requested: isBillingLiveRequested(),
    dedicated_workspace_session_secret_configured:
      hasDedicatedWorkspaceSessionSecret(),
    currency: billingCurrencyConfig(),
  });
}

export async function POST(req: Request) {
  const limited = checkRateLimit(req, "mutate");
  if (limited) return limited;
  const parsedBody = await readJsonBodyCapped(req);
  if (!parsedBody.ok) return parsedBody.response;
  const body = parsedBody.body as {
    workspace_id?: unknown;
    workspaceId?: unknown;
  };
  const claimedWorkspaceId =
    typeof body?.workspace_id === "string"
      ? body.workspace_id
      : typeof body?.workspaceId === "string"
        ? body.workspaceId
        : null;
  const auth = authorizeWorkspaceRequest(req, claimedWorkspaceId);
  if (!auth.ok) return auth.response;
  const workspaceId = auth.workspaceId;
  if (!isBillingConfigured()) {
    return billingNotConnectedResponse();
  }
  // Live requested without the dedicated session secret: fail
  // closed (503) before any Stripe call. Dry-run (flag unset) is
  // unchanged — liveBillingBlockedResponse is null then.
  const liveBlocked = liveBillingBlockedResponse();
  if (liveBlocked) return liveBlocked;

  if (!isBillingLive()) {
    // Dry-run scaffold: no Stripe call, no DB read, nothing
    // cancelled. Placeholder customer keeps the exact payload shape
    // testable before onboarding / live approval.
    const payload = buildPortalPayload({
      stripeCustomerId: "cus_placeholder_dry_run",
    });
    return NextResponse.json({
      mode: "dry-run",
      workspace_id: workspaceId,
      customer_bound: null,
      payload,
      note:
        "Stripe is configured but KEYSENTRY_BILLING_LIVE is not 1, so " +
        "no portal session was created and nothing was cancelled. " +
        "The payload uses a placeholder customer id; live mode " +
        "resolves the Stripe customer bound to this workspace.",
    });
  }

  // Live only: resolve the Stripe customer bound to this workspace.
  let stripeCustomerId: string | null = null;
  try {
    const row = await getWorkspacePlan(workspaceId);
    stripeCustomerId = row?.stripeCustomerId ?? null;
  } catch (err) {
    if (!(err instanceof VaultNotConfigured)) {
      return NextResponse.json(
        { error: "Failed to look up this workspace's billing record." },
        { status: 500 },
      );
    }
  }

  if (!stripeCustomerId) {
    return NextResponse.json(
      {
        error: "no_stripe_customer",
        message:
          "No Stripe customer is bound to this workspace yet, so " +
          "there is no billing portal to open. Nothing was changed.",
      },
      { status: 404 },
    );
  }
  let payload;
  try {
    payload = buildPortalPayload({ stripeCustomerId });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Invalid customer." },
      { status: 400 },
    );
  }
  const res = await fetch(STRIPE_PORTAL_SESSIONS_URL, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${process.env.STRIPE_SECRET_KEY}`,
      "Content-Type": "application/x-www-form-urlencoded",
    },
    body: portalPayloadToFormBody(payload),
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
  return NextResponse.json({ mode: "live", workspace_id: workspaceId, session: data });
}
