// Record one client-side scan against the free-tier daily scan cap.
// POST /api/usage/record-scan -> { used, limit, resetsAt } | 429 cap hit
//
// The main scanner (repo + pasted code) runs entirely in the browser,
// so unlike the server-side vibe scan it never touched the daily
// counter — the "0 of 2 free scans used today" badge stayed at 0 no
// matter how many repo/paste scans ran. The scanner calls this endpoint
// once per completed scan, and checks the counters first: the same
// `vibe-scans` key backs the counter, so repo, paste and vibe scans
// share one honest 2/day limit on Free. Enforcement happens here too
// (429 when already at the limit), so a stale client cannot bypass it.
//
// No body needed; the caller is identified by hashed IP, like the
// counters endpoint — no raw IP is ever stored.

import { NextResponse } from "next/server";
import { checkRateLimit } from "@/lib/rate-limit";
import { crossSiteResponse } from "@/lib/http-guard";
import { getPlan } from "@/lib/plans";
import { resolveWorkspacePlanId } from "@/lib/plan-enforcement";
import { enforceDailyCap } from "@/lib/plan-enforcement";
import {
  capHitResponse,
  recordDailyCount,
  scopeKeyForRequest,
  USAGE_KEY_VIBE_SCANS,
} from "@/lib/usage";

export const dynamic = "force-dynamic";

export async function POST(req: Request) {
  const crossSite = crossSiteResponse(req);
  if (crossSite) return crossSite;
  const limited = checkRateLimit(req, "mutate");
  if (limited) return limited;
  const planId = await resolveWorkspacePlanId("default");
  const plan = getPlan(planId);
  const scope = scopeKeyForRequest(req);
  const scanKey = `${USAGE_KEY_VIBE_SCANS}:${scope}`;
  const cap = await enforceDailyCap(
    "default",
    planId,
    "scans_per_day",
    scanKey,
  );
  if (!cap.allowed) {
    return capHitResponse(cap.message, cap.limit ?? 0, cap.used, cap.upgrade);
  }
  const used = await recordDailyCount(scanKey);
  return NextResponse.json({
    used,
    limit: plan.limits.scans_per_day,
    resetsAt: cap.resetsAt,
  });
}
