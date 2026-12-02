// Plan comparison — the "Free vs paid at a glance" table on /pricing.
//
// Pure and data-driven: it takes plan definitions (the shape
// lib/plans.ts returns) and builds comparison rows from them, so the
// table can never disagree with the plan data — prices, limits and
// features are read, never typed out. Nothing here changes a price,
// a limit, or any billing behaviour; it only presents what the plans
// already say.
//
// This module imports no other project file (Node's type stripping,
// used by the test suite, cannot resolve extensionless imports); the
// pricing page passes getAllPlans() in, and the test passes the same
// live data and asserts the Free values and prices against it.

export interface PlanSummaryLike {
  id: string;
  name: string;
  price_label: string;
  price_monthly_usd: number | null;
  limits: {
    scans_per_day: number | null;
    repos: number | null;
    fingerprints: number | null;
    audit_timeline_days: number | null;
    seats: number | null;
    shareable_reports: number | null;
  };
  features: string[];
}

/** Columns of the comparison table — the five priced tiers. Enterprise
 * is custom pricing and stays out of the table, named in a note. */
export const COMPARISON_TIER_IDS = [
  "free",
  "maker",
  "starter",
  "team",
  "business",
] as const;

export interface ComparisonCell {
  /** Short cell text, e.g. "2 / day", "Unlimited", "✓". */
  text: string;
  /** True when the tier includes this row's capability. */
  included: boolean;
}

export interface ComparisonRow {
  id: string;
  label: string;
  cells: ComparisonCell[];
}

function limitCell(
  limit: number | null,
  singular: string,
  plural: string,
): ComparisonCell {
  if (limit === null) return { text: "Unlimited", included: true };
  return {
    text: `${limit} ${limit === 1 ? singular : plural}`,
    included: true,
  };
}

function dailyCell(limit: number | null): ComparisonCell {
  if (limit === null) return { text: "Unlimited", included: true };
  return { text: `${limit} / day`, included: true };
}

function featureCell(features: string[], feature: string): ComparisonCell {
  return features.includes(feature)
    ? { text: "✓ Included", included: true }
    : { text: "—", included: false };
}

function historyCell(days: number | null): ComparisonCell {
  if (days === null) return { text: "Unlimited", included: true };
  if (days >= 365) {
    const years = Math.round(days / 365);
    return {
      text: `${years}-year history`,
      included: true,
    };
  }
  return { text: `${days}-day history`, included: true };
}

function reportsCell(limit: number | null): ComparisonCell {
  if (limit === null) return { text: "Unlimited", included: true };
  return {
    text: `Latest ${limit} per type`,
    included: true,
  };
}

interface RowDef {
  id: string;
  label: string;
  cell: (tier: PlanSummaryLike) => ComparisonCell;
}

const ROW_DEFS: RowDef[] = [
  {
    id: "price",
    label: "Price",
    cell: (t) => ({ text: t.price_label, included: true }),
  },
  {
    id: "scans",
    label: "Scans per day",
    cell: (t) => dailyCell(t.limits.scans_per_day),
  },
  {
    id: "repos",
    label: "Repos",
    cell: (t) => limitCell(t.limits.repos, "repo", "repos"),
  },
  {
    id: "fingerprints",
    label: "Fingerprints watched",
    cell: (t) =>
      limitCell(t.limits.fingerprints, "fingerprint", "fingerprints"),
  },
  {
    id: "vibe-monitoring",
    label: "Vibe-code monitoring",
    cell: (t) => featureCell(t.features, "vibe_monitoring"),
  },
  {
    id: "fingerprint-monitoring",
    label: "Fingerprint monitoring + email alerts",
    cell: (t) => featureCell(t.features, "fingerprint_monitoring"),
  },
  {
    id: "history",
    label: "Audit history",
    cell: (t) => historyCell(t.limits.audit_timeline_days),
  },
  {
    id: "seats",
    label: "Team seats",
    cell: (t) => limitCell(t.limits.seats, "seat", "seats"),
  },
  {
    id: "reports",
    label: "Shareable reports",
    cell: (t) => reportsCell(t.limits.shareable_reports),
  },
];

/** Build the comparison rows for the given tiers (in column order).
 * Tiers not in COMPARISON_TIER_IDS are ignored; a missing tier
 * leaves a "—" column so the table never silently drops a plan. */
export function buildComparisonRows(
  tiers: PlanSummaryLike[],
): { columns: PlanSummaryLike[]; rows: ComparisonRow[] } {
  const columns = COMPARISON_TIER_IDS.map(
    (id) =>
      tiers.find((t) => t.id === id) ?? {
        id,
        name: id,
        price_label: "—",
        price_monthly_usd: null,
        limits: {
          scans_per_day: null,
          repos: null,
          fingerprints: null,
          audit_timeline_days: null,
          seats: null,
          shareable_reports: null,
        },
        features: [],
      },
  );
  const rows = ROW_DEFS.map((def) => ({
    id: def.id,
    label: def.label,
    cells: columns.map((tier) =>
      tier.price_label === "—" && def.id !== "price"
        ? { text: "—", included: false }
        : def.cell(tier),
    ),
  }));
  return { columns, rows };
}

/** One-line summary of what stays free, read from the Free tier. */
export function freeForeverLine(freeTier: PlanSummaryLike): string {
  const scans =
    freeTier.limits.scans_per_day === null
      ? "unlimited scans"
      : `${freeTier.limits.scans_per_day} scans a day`;
  const repos =
    freeTier.limits.repos === null
      ? "unlimited repos"
      : `${freeTier.limits.repos} repo`;
  const fps =
    freeTier.limits.fingerprints === null
      ? "unlimited fingerprints"
      : `${freeTier.limits.fingerprints} fingerprints`;
  return (
    `Free forever: the scanner, ${scans}, ${repos}, ${fps}, ` +
    `and a 7-day audit timeline — no account, no card.`
  );
}
