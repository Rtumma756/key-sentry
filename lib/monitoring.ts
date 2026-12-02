// Monitoring status — pure helpers, no network, no database.
//
// What the status view shows, computed from the data the app already
// stores (watched fingerprints + matches, both fingerprint hashes
// only — never key material):
//
//   * How many fingerprints are watched, how many matches are open.
//   * What changed in the last 24 hours: new sightings (first seen
//     recently) vs re-sightings (seen again recently, first seen
//     earlier) — a re-sighting means the key is still exposed.
//   * Last sighting: the most recent last_seen across all matches.
//     Labelled honestly — it is the last time a watched key was seen
//     in public code, not a sweep-run timestamp (sweep runs are not
//     recorded anywhere).
//   * Next sweep: the daily sweep runs on the Vercel cron in
//     vercel.json (`0 2 * * *`, ~02:00 UTC; Hobby fires within the
//     02:00–02:59 hour).
//
// This module imports no other project file (Node's type stripping,
// used by the test suite, cannot resolve extensionless imports).

/** Hour (UTC) the daily sweep is scheduled — vercel.json cron. */
export const SWEEP_HOUR_UTC = 2;

/** Plain-language schedule, matching the sweep route's own comment. */
export const SWEEP_SCHEDULE_LABEL =
  "Daily, around 02:00 UTC (within the 02:00–02:59 hour on the Hobby plan)";

/** Next 02:00 UTC after `now` (strictly after — at 02:00 exactly the
 * next run is tomorrow). */
export function nextSweepAt(now: Date = new Date()): Date {
  const next = new Date(now);
  next.setUTCHours(SWEEP_HOUR_UTC, 0, 0, 0);
  if (next.getTime() <= now.getTime()) {
    next.setUTCDate(next.getUTCDate() + 1);
  }
  return next;
}

export interface MatchLike {
  status: string;
  firstSeen: string;
  lastSeen: string;
}

export interface MonitoringSummary {
  total: number;
  open: number;
  newCount: number;
  resolved: number;
  /** First seen in the last 24h — a key newly spotted in public code. */
  newLast24h: number;
  /** Seen again in the last 24h, first seen earlier — still exposed. */
  resightedLast24h: number;
  /** Most recent last_seen across all matches, or null when none. */
  lastSeenAt: string | null;
  /** First_seen of the oldest still-open match, or null. */
  oldestOpenFirstSeen: string | null;
}

const DAY_MS = 24 * 60 * 60 * 1000;

export function summarizeMatches(
  matches: MatchLike[],
  now: Date = new Date(),
): MonitoringSummary {
  const cutoff = now.getTime() - DAY_MS;
  let open = 0;
  let newCount = 0;
  let resolved = 0;
  let newLast24h = 0;
  let resightedLast24h = 0;
  let lastSeenAt: string | null = null;
  let lastSeenMs = -Infinity;
  let oldestOpenFirstSeen: string | null = null;
  let oldestOpenMs = Infinity;
  for (const m of matches) {
    const first = Date.parse(m.firstSeen);
    const last = Date.parse(m.lastSeen);
    if (m.status === "resolved") resolved++;
    else {
      open++;
      if (m.status === "new") newCount++;
      if (Number.isFinite(first) && first < oldestOpenMs) {
        oldestOpenMs = first;
        oldestOpenFirstSeen = m.firstSeen;
      }
    }
    if (Number.isFinite(last) && last > lastSeenMs) {
      lastSeenMs = last;
      lastSeenAt = m.lastSeen;
    }
    if (Number.isFinite(first) && first >= cutoff) newLast24h++;
    else if (Number.isFinite(last) && last >= cutoff) resightedLast24h++;
  }
  return {
    total: matches.length,
    open,
    newCount,
    resolved,
    newLast24h,
    resightedLast24h,
    lastSeenAt,
    oldestOpenFirstSeen,
  };
}

/** Whole hours between an ISO timestamp and `now` (null when the
 * timestamp is missing or unparseable). */
export function hoursAgo(iso: string | null, now: Date = new Date()): number | null {
  if (!iso) return null;
  const t = Date.parse(iso);
  if (!Number.isFinite(t)) return null;
  return Math.max(0, Math.floor((now.getTime() - t) / (60 * 60 * 1000)));
}

/** "3h ago" / "2d ago" / "just now" for a timestamp, or "—" when none. */
export function agoLabel(iso: string | null, now: Date = new Date()): string {
  const h = hoursAgo(iso, now);
  if (h === null) return "—";
  if (h < 1) return "just now";
  if (h < 24) return `${h}h ago`;
  const d = Math.floor(h / 24);
  return `${d}d ago`;
}
