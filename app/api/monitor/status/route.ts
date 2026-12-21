// Monitoring status.
// GET /api/monitor/status -> counts and schedule for the monitoring
// status view on /app: how many fingerprints are watched, how many
// matches are open, what changed in the last 24 hours (new sightings
// vs re-sightings), the last sighting time, and the next scheduled
// sweep. Counts and fingerprint hashes only — no key material, and
// no new outbound calls: it reads the same Postgres tables the
// fingerprint and matches panels already use.
//
// The sweep itself is not timestamped anywhere, so "last sighting"
// is the most recent last_seen across matches — the last time a
// watched key was seen in public code — never presented as a
// sweep-run time.

import { NextResponse } from "next/server";
import { checkRateLimit } from "@/lib/rate-limit";
import { VaultNotConfigured } from "@/lib/vault-crypto";
import { listFingerprints, listMatches } from "@/lib/fingerprints-db";
import { featureAllowed, upgradePrompt } from "@/lib/plans";
import { resolveWorkspacePlanId } from "@/lib/plan-enforcement";
import {
  nextSweepAt,
  summarizeMatches,
  SWEEP_SCHEDULE_LABEL,
} from "@/lib/monitoring";

export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  const limited = checkRateLimit(req, "read");
  if (limited) return limited;
  try {
    const planId = await resolveWorkspacePlanId("default");
    const autoMonitoring = featureAllowed(planId, "fingerprint_monitoring");
    const [fingerprints, matches] = await Promise.all([
      listFingerprints(),
      listMatches(),
    ]);
    const summary = summarizeMatches(matches);
    return NextResponse.json({
      configured: true,
      watched: fingerprints.length,
      ...summary,
      nextSweepAt: nextSweepAt().toISOString(),
      sweepSchedule: SWEEP_SCHEDULE_LABEL,
      autoMonitoring,
      upgrade: autoMonitoring
        ? null
        : upgradePrompt(planId, "fingerprint_monitoring"),
    });
  } catch (err) {
    if (err instanceof VaultNotConfigured) {
      return NextResponse.json(
        {
          error:
            "Fingerprint monitoring is not configured: no Postgres database " +
            "is connected. In Vercel: Storage → Create → Postgres (free tier), " +
            "then redeploy.",
        },
        { status: 503 },
      );
    }
    return NextResponse.json(
      { error: "Monitoring status failed." },
      { status: 500 },
    );
  }
}
