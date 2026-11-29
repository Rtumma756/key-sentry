/**
 * KeySentry "Genie" — TALK ONLY (voice, no typing). English only.
 *
 * A rule-based answer engine plus the Live grounding (snapshot +
 * function tool) for the voice helper. Genie answers spoken questions
 * from the app's live state (the current scan's findings and totals,
 * the workspace plan and its caps, today's usage counters, the
 * candidate savings estimate) and from fixed how-to guidance. No API
 * key, no backend call, no cost, no LLM — and no LLM chat route:
 * Genie answers from real loaded data only and never invents a
 * number. When there is no scan yet, or a number is not loaded, it
 * says so.
 *
 * The engine serves two voice paths: Gemini Live (the snapshot +
 * getScanSnapshot tool feed the model) and the browser-voice fallback
 * (answerQuestion, spoken aloud). There is no text input, no typed
 * chat, and no persisted history — Talk transcripts live in memory
 * only and are discarded when the session ends.
 *
 * Masked keys only: Genie context carries `maskedKey` (prefix4) and
 * never the full credential value. Genie never unmasks, tests, or
 * vaults a key — stranger or otherwise — and never asks the user to
 * paste a live key into the chat.
 *
 * Pure functions, no browser APIs, so this file is unit-tested
 * directly (tests/genie.test.mjs). Erasable TypeScript only.
 */

export interface GenieFinding {
  provider: string;
  credType: string;
  severity: "high" | "medium";
  /** Masked key, prefix4 only — never a full credential value. */
  maskedKey: string;
  source: string;
  lineNumber: number;
}

export interface GenieMetrics {
  sourcesScanned: number;
  linesScanned: number;
  candidatesFound: number;
  duplicatesRemoved: number;
  scanTimeMs: number;
}

export interface GeniePlanLimits {
  scansPerDay: number | null;
  auditsPerDay: number | null;
  fingerprints: number | null;
  historyDays: number | null;
}

export interface GenieContext {
  hasScan: boolean;
  sourceLabel: string;
  findings: GenieFinding[];
  metrics: GenieMetrics | null;
  planId: string;
  planName: string;
  planLimits: GeniePlanLimits;
  scansUsedToday: number | null;
  scansLimitToday: number | null;
  auditsUsedToday: number | null;
  auditsLimitToday: number | null;
  /** Candidate savings estimate (expected scenario range), or null. */
  candidateSavingsUsd: { conservative: number; expected: number; worstCase: number } | null;
}

/** The one-line free-tier note shown in Talk mode when Live is configured. */
export const LIVE_FREE_NOTE =
  "Live voice runs on Gemini's free tier — Google may use audio to improve its products. A paid plan (about $0.84/month) keeps it private.";

export const SCORE_POLICY =
  "Scores run 0–100: 80+ is a confirmed leak, 50–79 needs a human review, and under 50 is excluded from the count entirely.";

/** Example spoken questions (shown as a static hint in the panel —
 * there are no chips: nothing here submits text). */
export interface Suggestion {
  id: string;
  label: string;
  q: string;
}

export const SUGGESTIONS: Suggestion[] = [
  { id: "scan", label: "What did my scan find?", q: "What did my scan find?" },
  { id: "fix", label: "How do I fix a leaked key?", q: "How do I fix a leaked key?" },
  { id: "score", label: "What does the score mean?", q: "What does the score mean?" },
  { id: "plan", label: "What are my plan limits?", q: "What are my plan limits?" },
  { id: "vault", label: "How does the vault work?", q: "How does the vault work?" },
];

const KNOWN_PROVIDERS = [
  "openai",
  "anthropic",
  "gemini",
  "google",
  "groq",
  "openrouter",
  "deepseek",
  "xai",
  "perplexity",
  "hugging face",
  "replicate",
  "together",
  "mistral",
  "cohere",
];

function usd(n: number): string {
  return `$${n.toLocaleString("en-US", { maximumFractionDigits: 2 })}`;
}

function byProvider(findings: GenieFinding[]): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const f of findings) counts[f.provider] = (counts[f.provider] ?? 0) + 1;
  return counts;
}

function topProvidersLine(findings: GenieFinding[]): string {
  const entries = Object.entries(byProvider(findings)).sort((a, b) => b[1] - a[1]);
  if (!entries.length) return "";
  return entries.map(([p, n]) => `${p} ${n}`).join(", ");
}

function maskedList(findings: GenieFinding[], max = 5): string {
  return findings
    .slice(0, max)
    .map((f) => `${f.provider} ${f.credType} — ${f.maskedKey} (${f.source}, line ${f.lineNumber})`)
    .join("\n");
}

function noScanYet(): string {
  return (
    "No scan has run yet in this session — paste code into the scanner and tap Scan, " +
    "scan a public GitHub repo, or tap “Try the demo” to see a sample scan with fake keys. " +
    "Then ask me again and I will read out what it found."
  );
}

function scanSummary(ctx: GenieContext): string {
  if (!ctx.hasScan || !ctx.metrics) return noScanYet();
  const m = ctx.metrics;
  const high = ctx.findings.filter((f) => f.severity === "high").length;
  const medium = ctx.findings.length - high;
  const top = topProvidersLine(ctx.findings);
  const lines = [
    `Your scan of ${ctx.sourceLabel} found ${ctx.findings.length} unique leaked key${ctx.findings.length === 1 ? "" : "s"} ` +
      `(${high} high severity, ${medium} medium) across ${m.sourcesScanned} source${m.sourcesScanned === 1 ? "" : "s"} ` +
      `and ${m.linesScanned.toLocaleString("en-US")} lines, in ${m.scanTimeMs} ms.`,
  ];
  if (m.candidatesFound > ctx.findings.length) {
    lines.push(
      `${m.candidatesFound} candidates were detected in total; ${m.duplicatesRemoved} duplicate${m.duplicatesRemoved === 1 ? "" : "s"} ` +
        `were collapsed into one finding each, so the same key found in several places is only counted once.`,
    );
  }
  if (top) lines.push(`By provider: ${top}.`);
  if (ctx.findings.length) {
    lines.push(`Top findings (keys shown masked, first 4 characters only):\n${maskedList(ctx.findings)}`);
    lines.push(
      "Treat every finding as compromised until it is revoked — even one that was only exposed briefly. " +
        "Ask me “How do I fix a leaked key?” for the steps.",
    );
  } else {
    lines.push("No leaked keys were found in what you scanned — nothing to fix from this scan.");
  }
  return lines.join("\n\n");
}

function providerAnswer(ctx: GenieContext, provider: string): string {
  if (!ctx.hasScan) return noScanYet();
  const hits = ctx.findings.filter((f) => f.provider.toLowerCase().includes(provider));
  if (!hits.length) {
    return (
      `No ${provider} keys were found in the current scan of ${ctx.sourceLabel}. ` +
      `The scan found ${ctx.findings.length} key${ctx.findings.length === 1 ? "" : "s"} in total` +
      (ctx.findings.length ? ` — by provider: ${topProvidersLine(ctx.findings)}.` : ".")
    );
  }
  const high = hits.filter((f) => f.severity === "high").length;
  const display = hits[0].provider;
  return (
    `The current scan found ${hits.length} ${display} key${hits.length === 1 ? "" : "s"} ` +
    `(${high} high severity):\n${maskedList(hits)}\n\n` +
    "Keys are shown masked, first 4 characters only — Genie never shows, tests, or stores a full key."
  );
}

function severityAnswer(ctx: GenieContext, severity: "high" | "medium"): string {
  if (!ctx.hasScan) return noScanYet();
  const hits = ctx.findings.filter((f) => f.severity === severity);
  if (!hits.length) {
    return `No ${severity}-severity findings in the current scan. The scan found ${ctx.findings.length} key${ctx.findings.length === 1 ? "" : "s"} in total.`;
  }
  return (
    `The current scan has ${hits.length} ${severity}-severity finding${hits.length === 1 ? "" : "s"}:\n${maskedList(hits)}\n\n` +
    (severity === "high"
      ? "High severity means a live, high-value credential pattern — revoke these first."
      : "Medium severity means a credential pattern worth reviewing — check each one before deciding it is safe.")
  );
}

function planAnswer(ctx: GenieContext): string {
  const l = ctx.planLimits;
  const fmt = (v: number | null) => (v === null ? "unlimited" : String(v));
  const lines = [
    `You are on the ${ctx.planName} plan.`,
    `Free-tier caps on this plan: ${fmt(l.scansPerDay)} scans per day (shared by pasted-code, repo and vibe scans), ` +
      `${fmt(l.auditsPerDay)} audits per day, ${fmt(l.fingerprints)} fingerprints, and ${fmt(l.historyDays)} days of audit history.`,
  ];
  if (ctx.scansUsedToday !== null && ctx.scansLimitToday !== null) {
    lines.push(`Today you have used ${ctx.scansUsedToday} of ${ctx.scansLimitToday} scans.`);
  } else if (ctx.scansUsedToday !== null) {
    lines.push(`Today you have used ${ctx.scansUsedToday} scans (no daily cap on this plan).`);
  }
  if (ctx.auditsUsedToday !== null && ctx.auditsLimitToday !== null) {
    lines.push(`Today you have used ${ctx.auditsUsedToday} of ${ctx.auditsLimitToday} audits.`);
  }
  lines.push(
    "The ladder is Free $0, Maker $19/month, Starter $49/month, Premium $99/month, Team $149/month, " +
      "Premium Plus $299/month, Business $499/month, and Enterprise (custom pricing). " +
      "See the Pricing page for what each tier unlocks.",
  );
  return lines.join("\n\n");
}

function savingsAnswer(ctx: GenieContext): string {
  if (!ctx.hasScan || !ctx.candidateSavingsUsd) return noScanYet();
  const s = ctx.candidateSavingsUsd;
  return (
    `For the ${ctx.findings.length} key${ctx.findings.length === 1 ? "" : "s"} in the current scan, the candidate savings estimate is ` +
    `${usd(s.expected)} expected (range ${usd(s.conservative)} conservative to ${usd(s.worstCase)} worst case). ` +
    "This is an estimate based on public pricing and documented abuse costs — not a verified loss. " +
    "Only keys you confirm are live and yours, then mark verified, count as owner-verified savings; " +
    "until then the verified side stays $0. See the Savings panel on this page for the full breakdown."
  );
}

type AnswerFn = (ctx: GenieContext) => string;

interface Intent {
  id: string;
  keywords: string[];
  answer: AnswerFn | string;
}

function fixed(text: string): AnswerFn {
  return () => text;
}

const INTENTS: Intent[] = [
  {
    id: "greeting",
    keywords: ["hello", "hi", "hey", "good morning", "good afternoon", "good evening"],
    answer: fixed(
      "Hello! I'm Genie, your helper for KeySentry. Ask me what your scan found, how to fix a leaked key, " +
        "what the score means, what your plan allows, or how the vault, fingerprints, vibe scan, and audit trail work. " +
        "What would you like to know?",
    ),
  },
  {
    id: "scan-summary",
    keywords: [
      "what did my scan find",
      "what did the scan find",
      "my scan",
      "scan find",
      "scan found",
      "findings",
      "how many keys",
      "any keys",
      "scan results",
      "results",
      "summary",
      "what was found",
    ],
    answer: scanSummary,
  },
  {
    id: "severity",
    keywords: ["high severity", "high-severity", "medium severity", "severe", "critical"],
    answer: (ctx) => severityAnswer(ctx, "high"),
  },
  {
    id: "score",
    keywords: ["score", "scoring", "80", "billable", "confidence", "review", "excluded", "confirmed leak"],
    answer: fixed(
      `${SCORE_POLICY} The score is a screening number, not a verdict — a key that scores 80 or higher counts as a confirmed leak ` +
        "for the savings estimate, 50–79 needs a human to review it, and anything under 50 is left out of the count entirely. " +
        "Ask me “What did my scan find?” to see the current scan's findings.",
    ),
  },
  {
    id: "plan",
    keywords: [
      "plan",
      "pricing",
      "price",
      "upgrade",
      "tier",
      "limits",
      "limit",
      "cap",
      "caps",
      "per day",
      "free tier",
      "how many scans can",
      "what am i on",
      "my plan",
    ],
    answer: planAnswer,
  },
  {
    id: "how-to-scan",
    keywords: [
      "how to scan",
      "how do i scan",
      "paste",
      "scan a repo",
      "github repo",
      "repo scan",
      "demo",
      "try the demo",
      "how does scanning work",
      "how does the scanner work",
    ],
    answer: fixed(
      "To scan: paste source code, a .env file, or a config file into the scanner box and tap Scan — pasted code never leaves your machine, " +
        "the scan runs entirely in your browser. You can also scan a public GitHub repo by pasting its URL, or tap “Try the demo” for a sample " +
        "scan with fake keys (16 findings from the planted keys). Detectors cover 13 providers — OpenAI, Anthropic, Google Gemini, Groq, " +
        "OpenRouter, DeepSeek, xAI, Perplexity, Hugging Face, Replicate, Together AI, Mistral, and Cohere. " +
        "On the Free plan you get 2 scans a day, shared across pasted-code, repo, and vibe scans.",
    ),
  },
  {
    id: "fix",
    keywords: [
      "fix",
      "revoke",
      "rotate",
      "remove it",
      "what do i do",
      "remediat",
      "git history",
      "scrub",
      "leaked",
      "compromised",
      "stolen",
    ],
    answer: fixed(
      "If a key leaked, treat it as compromised — even if it was only exposed briefly:\n" +
        "1. Revoke the key now at the provider's key settings (each finding links to its provider console).\n" +
        "2. Create a fresh key, store it in an environment variable or a secret manager, and update every service that used the old one.\n" +
        "3. Remove it from git history — deleting the file is not enough; rewrite history with git filter-repo or BFG, then force-push and tell collaborators to re-clone.\n" +
        "4. Move secrets out of code and add .env and credential files to .gitignore.\n" +
        "5. Turn on secret scanning with push protection so the next leak is blocked before it lands.",
    ),
  },
  {
    id: "vault",
    keywords: ["vault", "store in vault", "stored", "reveal", "store a key", "store my key"],
    answer: fixed(
      "The vault stores keys you own in encrypted form, so you can track what you verified. " +
        "From a finding, tap “Store in vault” — that is the only time a full key value ever leaves your browser, and it goes to the " +
        "server-side encrypted vault. You can reveal a stored key (admin passphrase required), rotate it, or delete it from the Vault section. " +
        "Genie never stores, reveals, or tests a key for you — and never vault a key that is not yours.",
    ),
  },
  {
    id: "fingerprints",
    keywords: ["fingerprint", "fingerprints", "match", "matches", "monitor", "monitoring", "watch"],
    answer: fixed(
      "Fingerprints let you watch for your own keys showing up again. Add a fingerprint of a key you own, and KeySentry checks new scans " +
        "against it — matches appear in the Fingerprint Matches section with their status, assignee, and history, so you can track each one " +
        "to resolution. The Free plan allows 5 fingerprints.",
    ),
  },
  {
    id: "vibe",
    keywords: ["vibe", "vibe scan", "vibe coder", "cursor", "windsurf", "copilot", "ai coding"],
    answer: fixed(
      "Vibe Scan checks code written by an AI coding assistant for leaked keys before it lands. " +
        "Paste the AI-generated code (or point it at a repo) and run a vibe scan — it uses the same detectors as a normal scan, " +
        "and the report can be shared. Vibe scans share the Free plan's 2-scans-a-day cap with pasted-code and repo scans.",
    ),
  },
  {
    id: "audit",
    keywords: ["audit", "audit trail", "timeline", "history", "audit log", "verify"],
    answer: fixed(
      "The audit trail records what happened to each finding and key — scans, vault actions, and detections — on a timeline you can " +
        "filter and export. The Audit page can also verify a report's integrity. How far back the timeline goes depends on your plan: " +
        "7 days on Free, 30 days on Maker and Starter, 60 on Premium, 90 on Team, 180 on Premium Plus, and 7 years on Business.",
    ),
  },
  {
    id: "agents",
    keywords: ["agent", "agents", "mcp", "identity", "agent identity"],
    answer: fixed(
      "Agent Identity gives each AI agent its own identity and scoped credentials, so a leaked agent key can be traced to the agent that held it " +
        "and revoked without touching anything else. The Agents page lists your agents and their keys; the MCP page exposes KeySentry to " +
        "AI assistants over the Model Context Protocol.",
    ),
  },
  {
    id: "savings",
    keywords: ["saving", "savings", "worth", "how much", "cost", "exposure", "dollars", "money"],
    answer: savingsAnswer,
  },
  {
    id: "privacy",
    keywords: [
      "privacy",
      "safe",
      "is my key safe",
      "do you store",
      "leaves my",
      "leaves the browser",
      "test my key",
      "check my key",
      "stranger",
      "someone else",
      "not mine",
      "not my key",
    ],
    answer: fixed(
      "Scanning is client-side: pasted code never leaves your machine, and data leaves your browser only for the optional public GitHub repo " +
        "fetch, or a finding you explicitly store in the encrypted vault. Keys in answers are always shown masked — first 4 characters only. " +
        "Genie never shows a full key, never tests a key to see if it is live, and never stores a key — especially not a key that is not yours. " +
        "If you find someone else's key, do not test it: revoke it only if it is yours, or report it to the owner or the provider.",
    ),
  },
  {
    id: "help",
    keywords: ["help", "how do i use", "how to use", "what can you", "guide", "what is keysentry", "what is this"],
    answer: fixed(
      "I can help with how to use KeySentry — scanning pasted code or a repo, reading your results, fixing a leaked key, the score policy, " +
        "your plan limits, the vault, fingerprints, vibe scan, audit trail, agents, and the savings estimate. " +
        "Try one of the suggestions below, or ask about a provider by name (for example, “How many OpenAI keys?”). " +
        "I answer from this app's own live data and never invent a number.",
    ),
  },
];

const FALLBACK =
  "I can help with how to use KeySentry — your scan results, fixing a leaked key, the score policy, your plan limits, " +
  "the vault, fingerprints, vibe scan, audit trail, agents, and the savings estimate. " +
  "Try one of the suggestions below, or ask about a provider by name (for example, “How many OpenAI keys?”).";

/** Find a provider the user is asking about — by name in the question. */
export function findProvider(text: string): string | null {
  const lower = text.toLowerCase();
  for (const p of KNOWN_PROVIDERS) {
    if (lower.includes(p)) return p;
  }
  return null;
}

/**
 * Answer a user question from the app's live data + fixed guidance.
 * Provider-specific questions are answered first (a named provider
 * beats a topic keyword); then the best keyword-matching intent; then
 * the fallback. Never invents a number: every figure comes from ctx.
 */
export function answerQuestion(text: string, ctx: GenieContext): string {
  const provider = findProvider(text);
  if (provider) return providerAnswer(ctx, provider);
  const lower = text.toLowerCase();
  let best: Intent | null = null;
  let bestHits = 0;
  for (const intent of INTENTS) {
    let hits = 0;
    for (const kw of intent.keywords) {
      if (kw && lower.includes(kw)) hits++;
    }
    if (hits > bestHits) {
      bestHits = hits;
      best = intent;
    }
  }
  if (best && bestHits > 0) {
    const fn = best.answer;
    return typeof fn === "function" ? fn(ctx) : fn;
  }
  return FALLBACK;
}

/* ---------------- Gemini Live grounding (Talk mode, live voice) ---------------- */

/**
 * Compact live snapshot for the Gemini Live session: the current scan's
 * totals and top providers, the plan and today's usage, the candidate
 * savings estimate, and the score policy. Seeded into the session
 * system instruction at connect and re-pushed when the scan or plan
 * data changes mid-conversation. Never invents numbers: when data is
 * missing it says so. Keys are masked (prefix4) — no full value ever
 * appears in a snapshot.
 */
export function buildLiveSnapshot(ctx: GenieContext): string {
  const lines: string[] = [];
  lines.push(`Plan: ${ctx.planName} (${ctx.planId}).`);
  const l = ctx.planLimits;
  const fmt = (v: number | null) => (v === null ? "unlimited" : String(v));
  lines.push(
    `Caps: ${fmt(l.scansPerDay)} scans/day, ${fmt(l.auditsPerDay)} audits/day, ` +
      `${fmt(l.fingerprints)} fingerprints, ${fmt(l.historyDays)} days audit history.`,
  );
  if (ctx.scansUsedToday !== null) {
    lines.push(
      `Scans used today: ${ctx.scansUsedToday}` +
        (ctx.scansLimitToday !== null ? ` of ${ctx.scansLimitToday}` : " (no daily cap)") +
        `.`,
    );
  }
  if (!ctx.hasScan || !ctx.metrics) {
    lines.push("No scan has run yet in this session.");
    return lines.join("\n");
  }
  const m = ctx.metrics;
  const high = ctx.findings.filter((f) => f.severity === "high").length;
  lines.push(
    `Current scan (${ctx.sourceLabel}): ${ctx.findings.length} unique leaked keys ` +
      `(${high} high severity), ${m.sourcesScanned} sources, ${m.linesScanned} lines, ${m.scanTimeMs} ms.`,
  );
  const top = topProvidersLine(ctx.findings);
  if (top) lines.push(`By provider: ${top}.`);
  if (ctx.findings.length) {
    lines.push(
      "Findings (masked, prefix4 only): " +
        ctx.findings
          .slice(0, 8)
          .map((f) => `${f.provider} ${f.credType} ${f.maskedKey} (${f.source} line ${f.lineNumber})`)
          .join("; "),
    );
  }
  if (ctx.candidateSavingsUsd) {
    const s = ctx.candidateSavingsUsd;
    lines.push(
      `Candidate savings estimate: ${usd(s.expected)} expected ` +
        `(range ${usd(s.conservative)}–${usd(s.worstCase)}). Estimate only, not a verified loss.`,
    );
  }
  lines.push(SCORE_POLICY);
  return lines.join("\n");
}

/**
 * System instruction for the Live session. The snapshot is the model's
 * only source of numbers — it must never invent a count, a score, or a
 * dollar figure, and must say when data is missing. Keys stay masked;
 * the model never unmasks, tests, or vaults a key.
 */
export function buildLiveSystemInstruction(snapshot: string): string {
  return [
    "You are Genie, the voice helper inside the KeySentry app (an AI API leaked-key scanner). Reply in English. Keep spoken replies short — one or two sentences where possible, plain numbers, no markdown, no lists unless asked.",
    "Use ONLY the numbers in the live snapshot below, and numbers returned by the getScanSnapshot tool. Never invent a count, a score, a provider total, or a dollar figure. If a number is missing or no scan has run yet, say so plainly instead of guessing.",
    "Keys are always masked — first 4 characters only. Never reveal, guess, test, or store a full key, and never ask the user to read a live key out loud. If the user asks about a key that is not theirs, do not test it: tell them to report it to the owner or the provider.",
    "Savings figures are estimates based on public pricing and documented abuse costs, never verified losses. Only keys the owner confirmed live and theirs count as owner-verified savings.",
    "If the user asks how to use a feature (scanning, fixing a leaked key, the score policy, plan limits, vault, fingerprints, vibe scan, audit trail, agents), explain the steps briefly.",
    `Live snapshot (data as stated inside it):\n${snapshot}`,
  ].join("\n\n");
}

/**
 * Execute the getScanSnapshot tool call client-side, against the
 * already-loaded app context — zero extra API cost. Returns a plain
 * JSON object the model can read. Masked keys only, never full values.
 */
export function executeScanSnapshot(
  ctx: GenieContext,
  args: Record<string, unknown>,
): Record<string, unknown> {
  const include = Array.isArray(args.include)
    ? (args.include as unknown[]).map(String)
    : null;
  const want = (section: string) => !include || include.includes(section);
  const out: Record<string, unknown> = {
    hasScan: ctx.hasScan,
    sourceLabel: ctx.sourceLabel,
    plan: ctx.planName,
  };
  if (typeof args.provider === "string" && args.provider) {
    const hits = ctx.findings.filter((f) =>
      f.provider.toLowerCase().includes(args.provider as string),
    );
    out.provider = args.provider;
    out.providerCount = hits.length;
    out.providerFindings = hits.slice(0, 8).map((f) => ({
      provider: f.provider,
      credType: f.credType,
      severity: f.severity,
      maskedKey: f.maskedKey,
      source: f.source,
      lineNumber: f.lineNumber,
    }));
  }
  if (want("findings")) {
    out.totalFindings = ctx.findings.length;
    out.highSeverity = ctx.findings.filter((f) => f.severity === "high").length;
    out.byProvider = byProvider(ctx.findings);
    out.metrics = ctx.metrics;
    out.findings = ctx.findings.slice(0, 8).map((f) => ({
      provider: f.provider,
      credType: f.credType,
      severity: f.severity,
      maskedKey: f.maskedKey,
      source: f.source,
      lineNumber: f.lineNumber,
    }));
  }
  if (want("plan")) {
    out.planLimits = ctx.planLimits;
    out.scansUsedToday = ctx.scansUsedToday;
    out.scansLimitToday = ctx.scansLimitToday;
    out.auditsUsedToday = ctx.auditsUsedToday;
    out.auditsLimitToday = ctx.auditsLimitToday;
  }
  if (want("savings")) {
    out.candidateSavingsUsd = ctx.candidateSavingsUsd;
    out.scorePolicy = SCORE_POLICY;
  }
  return out;
}
