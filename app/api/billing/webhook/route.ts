// Stripe webhook.
// POST /api/billing/webhook — Stripe posts subscription events here.
//   * No STRIPE_WEBHOOK_SECRET: 503 billing_not_connected.
//   * Bad signature: 400 invalid_signature (nothing is applied).
//   * checkout.session.completed / customer.subscription.updated:
//     upsert workspace_plans for the per-customer workspace in the
//     metadata. Events naming the shared "default" workspace (or no
//     workspace) are rejected — a paid plan is never applied to a
//     workspace everyone shares.
//   * customer.subscription.deleted (cancel via portal or Stripe):
//     downgrade that workspace to Free / canceled.
//   * invoice.payment_failed (dunning): mark past_due, keep the tier
//     until Stripe cancels the subscription.
//   * Any other event type: 200 { received: true, ignored: true }.
// Plan changes come ONLY via this webhook — no route sets a plan
// directly. No network calls to Stripe are made here; the signature
// is verified locally with node:crypto. Resolution logic is the pure
// resolveWebhookPlanChange in lib/billing.ts (unit-tested).

import { NextResponse } from "next/server";
import { readTextBodyCapped } from "@/lib/http-guard";
import { VaultNotConfigured } from "@/lib/vault-crypto";
import {
  billingNotConnectedResponse,
  isWebhookConfigured,
  resolveWebhookPlanChange,
  verifyWebhookSignature,
} from "@/lib/billing";
import { getPlanId, type PlanId } from "@/lib/plans";
import {
  getWorkspacePlan,
  getWorkspacePlanByStripeCustomerId,
  upsertWorkspacePlan,
} from "@/lib/billing-db";

export const dynamic = "force-dynamic";

type StripeEvent = {
  type?: string;
  data?: { object?: Record<string, unknown> };
};

export async function POST(req: Request) {
  if (!isWebhookConfigured()) {
    return billingNotConnectedResponse();
  }
  const capped = await readTextBodyCapped(req, 1024 * 1024);
  if (!capped.ok) return capped.response;
  const rawBody = capped.text;
  const signature = req.headers.get("stripe-signature") ?? "";
  const secret = process.env.STRIPE_WEBHOOK_SECRET ?? "";
  if (!verifyWebhookSignature(rawBody, signature, secret)) {
    return NextResponse.json(
      { error: "invalid_signature" },
      { status: 400 },
    );
  }
  let event: StripeEvent;
  try {
    event = JSON.parse(rawBody) as StripeEvent;
  } catch {
    return NextResponse.json(
      { error: "Invalid JSON body." },
      { status: 400 },
    );
  }

  const change = resolveWebhookPlanChange(event);
  if (change.action === "ignore") {
    return NextResponse.json({
      received: true,
      ignored: true,
      reason: change.reason,
    });
  }
  if (change.action === "invalid") {
    return NextResponse.json({ error: change.reason }, { status: 400 });
  }

  try {
    // Cancel/dunning events may carry no workspace metadata; resolve
    // the workspace from the Stripe customer bound at checkout.
    let workspaceId = change.workspaceId;
    let existingPlan: string | null = null;
    if (!workspaceId && change.stripeCustomerId) {
      const bound = await getWorkspacePlanByStripeCustomerId(
        change.stripeCustomerId,
      );
      if (!bound) {
        return NextResponse.json({
          received: true,
          ignored: true,
          reason:
            "No workspace is bound to this Stripe customer; nothing " +
            "to update.",
        });
      }
      workspaceId = bound.workspaceId;
      existingPlan = bound.plan;
    }
    if (!workspaceId) {
      return NextResponse.json(
        { error: "Could not determine the workspace for this event." },
        { status: 400 },
      );
    }

    let tier: PlanId;
    if (change.action === "past_due") {
      // Keep the current tier while dunning runs; Stripe's eventual
      // subscription.deleted is what downgrades to Free.
      if (existingPlan === null) {
        existingPlan =
          (await getWorkspacePlan(workspaceId))?.plan ?? "free";
      }
      tier = getPlanId(existingPlan);
    } else {
      tier = getPlanId(change.tier);
    }

    const row = await upsertWorkspacePlan(
      workspaceId,
      tier,
      change.stripeCustomerId,
      change.status,
    );
    return NextResponse.json({
      received: true,
      action: change.action,
      workspace: row.workspaceId,
      plan: row.plan,
      status: row.status,
    });
  } catch (err) {
    if (err instanceof VaultNotConfigured) {
      return NextResponse.json(
        {
          error:
            "Billing database is not configured: no Postgres database " +
            "is connected. In Vercel: Storage → Create → Postgres " +
            "(free tier), then redeploy.",
        },
        { status: 503 },
      );
    }
    return NextResponse.json(
      { error: "Failed to record the plan change." },
      { status: 500 },
    );
  }
}
