// Standalone tests for monitoring status (lib/monitoring.ts).
//
//   node tests/monitoring.test.mjs
//
// No test runner is configured for this project, so this file runs
// with plain node and uses node:assert (same pattern as
// tests/prevention.test.mjs). No database, no network, no Stripe.

import assert from "node:assert/strict";
import {
  agoLabel,
  hoursAgo,
  nextSweepAt,
  summarizeMatches,
  SWEEP_HOUR_UTC,
  SWEEP_SCHEDULE_LABEL,
} from "../lib/monitoring.ts";

let passed = 0;
function check(name, fn) {
  fn();
  passed++;
  console.log(`ok - ${name}`);
}

check("sweep schedule: daily 02:00 UTC", () => {
  assert.equal(SWEEP_HOUR_UTC, 2);
  assert.ok(SWEEP_SCHEDULE_LABEL.includes("02:00 UTC"));
});

check("nextSweepAt: before 02:00 UTC is today, after is tomorrow", () => {
  assert.equal(
    nextSweepAt(new Date("2026-12-03T01:30:00Z")).toISOString(),
    "2026-12-03T02:00:00.000Z",
  );
  assert.equal(
    nextSweepAt(new Date("2026-12-03T02:30:00Z")).toISOString(),
    "2026-12-04T02:00:00.000Z",
  );
  // Exactly 02:00 means the run for today already started — next is tomorrow.
  assert.equal(
    nextSweepAt(new Date("2026-12-03T02:00:00Z")).toISOString(),
    "2026-12-04T02:00:00.000Z",
  );
});

const NOW = new Date("2026-12-03T12:00:00Z");
const MATCHES = [
  // New in the last 24h (first seen 2h ago).
  { status: "new", firstSeen: "2026-12-03T10:00:00Z", lastSeen: "2026-12-03T10:00:00Z" },
  // Re-sighted in the last 24h (first seen 5 days ago, seen again 1h ago).
  { status: "acknowledged", firstSeen: "2026-11-28T09:00:00Z", lastSeen: "2026-12-03T11:00:00Z" },
  // Old open match, untouched for days.
  { status: "new", firstSeen: "2026-11-20T09:00:00Z", lastSeen: "2026-11-25T09:00:00Z" },
  // Resolved — counts toward total, never toward open.
  { status: "resolved", firstSeen: "2026-11-15T09:00:00Z", lastSeen: "2026-11-16T09:00:00Z" },
];

check("summarizeMatches: open/new/resolved split and 24h changes", () => {
  const s = summarizeMatches(MATCHES, NOW);
  assert.equal(s.total, 4);
  assert.equal(s.open, 3);
  assert.equal(s.newCount, 2);
  assert.equal(s.resolved, 1);
  assert.equal(s.newLast24h, 1);
  assert.equal(s.resightedLast24h, 1);
  assert.equal(s.lastSeenAt, "2026-12-03T11:00:00Z");
  assert.equal(s.oldestOpenFirstSeen, "2026-11-20T09:00:00Z");
});

check("summarizeMatches: empty list is all zeros and nulls", () => {
  const s = summarizeMatches([], NOW);
  assert.deepEqual(s, {
    total: 0,
    open: 0,
    newCount: 0,
    resolved: 0,
    newLast24h: 0,
    resightedLast24h: 0,
    lastSeenAt: null,
    oldestOpenFirstSeen: null,
  });
});

check("summarizeMatches: a re-sighting never counts as new", () => {
  const s = summarizeMatches(
    [
      { status: "new", firstSeen: "2026-11-01T09:00:00Z", lastSeen: "2026-12-03T11:30:00Z" },
    ],
    NOW,
  );
  assert.equal(s.newLast24h, 0);
  assert.equal(s.resightedLast24h, 1);
});

check("agoLabel: just now, hours, days, missing", () => {
  assert.equal(agoLabel("2026-12-03T11:45:00Z", NOW), "just now");
  assert.equal(agoLabel("2026-12-03T09:00:00Z", NOW), "3h ago");
  assert.equal(agoLabel("2026-12-01T12:00:00Z", NOW), "2d ago");
  assert.equal(agoLabel(null, NOW), "—");
  assert.equal(agoLabel("not-a-date", NOW), "—");
  assert.equal(hoursAgo(null, NOW), null);
});

console.log(`monitoring: ${passed} checks passed`);
