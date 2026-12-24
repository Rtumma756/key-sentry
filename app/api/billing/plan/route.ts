// Current workspace plan.
// GET /api/billing/plan?workspace=ws_<uuid> -> { workspace, plan, ... }.
// Only a per-customer workspace id reads a stored (possibly paid)
// plan. Missing/shared ("default") identity always reads Free with
// identity_bound: false — a paid plan bound to one customer is never
// reported as everyone's plan. Defaults to Free when no row exists
// or no database is configured, so the dashboard never breaks
// because billing is unconfigured. Plan changes come ONLY via the
// Stripe webhook — this route never sets a plan.

import { NextResponse } from "next/server";
import { checkRateLimit } from "@/lib/rate-limit";
import { VaultNotConfigured } from "@/lib/vault-crypto";
import {
  billingCurrencyConfig,
  isBillingConfigured,
  isBillingLive,
  isCustomerWorkspaceId,
} from "@/lib/billing";
import { getPlan } from "@/lib/plans";
import {
  defaultWorkspacePlan,
  getWorkspacePlan,
} from "@/lib/billing-db";

export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  const limited = checkRateLimit(req, "read");
  if (limited) return limited;
  const requested = new URL(req.url).searchParams.get("workspace") ?? "";
  const identityBound = isCustomerWorkspaceId(requested);
  const workspaceId = identityBound ? requested : "default";
  let row = defaultWorkspacePlan(workspaceId);
  try {
    if (identityBound) {
      row = (await getWorkspacePlan(workspaceId)) ?? row;
    }
  } catch (err) {
    // No database configured (or DB unreachable): stay on the Free
    // default. Billing being unconfigured must never break the read.
    if (!(err instanceof VaultNotConfigured)) {
      return NextResponse.json(
        { error: "Failed to read the workspace plan." },
        { status: 500 },
      );
    }
  }
  const plan = getPlan(row.plan);
  return NextResponse.json({
    workspace: row.workspaceId,
    plan: plan.id,
    name: plan.name,
    price: plan.price_label,
    limits: plan.limits,
    features: plan.features,
    status: row.status,
    identity_bound: identityBound,
    billing_connected: isBillingConfigured(),
    billing_live: isBillingLive(),
    currency: billingCurrencyConfig(),
  });
}
