// Current workspace plan, scoped to the caller's workspace session.
// GET /api/billing/plan -> { workspace, plan, ... } for the workspace
// in the signed HttpOnly session cookie (POST /api/billing/session
// issues it). The workspace is derived from the cookie ONLY:
//   * no / tampered / expired cookie -> 401, even when a well-formed
//     ?workspace=ws_<uuid> is supplied (that was the pre-Dec 26
//     defect: any caller naming a workspace id read its plan);
//   * a ?workspace= that disagrees with the cookie -> 403;
//   * a matching or absent ?workspace= reads the cookie's own plan.
// Defaults to Free when no row exists or no database is configured,
// so the dashboard never breaks because billing is unconfigured.
// Plan changes come ONLY via the Stripe webhook — this route never
// sets a plan.

import { NextResponse } from "next/server";
import { checkRateLimit } from "@/lib/rate-limit";
import { VaultNotConfigured } from "@/lib/vault-crypto";
import {
  billingCurrencyConfig,
  isBillingConfigured,
  isBillingLive,
} from "@/lib/billing";
import { authorizeWorkspaceRequest } from "@/lib/workspace-session";
import { getPlan } from "@/lib/plans";
import {
  defaultWorkspacePlan,
  getWorkspacePlan,
} from "@/lib/billing-db";

export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  const limited = checkRateLimit(req, "read");
  if (limited) return limited;
  const params = new URL(req.url).searchParams;
  const claimed = params.get("workspace") ?? params.get("workspace_id");
  const auth = authorizeWorkspaceRequest(req, claimed);
  if (!auth.ok) return auth.response;
  const workspaceId = auth.workspaceId;
  let row = defaultWorkspacePlan(workspaceId);
  try {
    row = (await getWorkspacePlan(workspaceId)) ?? row;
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
    identity_bound: true,
    identity: "signed HttpOnly workspace-session cookie",
    billing_connected: isBillingConfigured(),
    billing_live: isBillingLive(),
    currency: billingCurrencyConfig(),
  });
}
