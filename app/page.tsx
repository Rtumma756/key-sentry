// Landing page (/) — the public face of KeySentry.
//
// Above the fold: one line saying what the app does, one line how to
// start, one prominent "Get started" button. Everything else lives in
// a swipeable carousel below the fold — one card at a time (Previous /
// Next, dots, touch swipe, arrow keys). Short lines and small visuals
// (flow diagrams, a bar chart from the sweep figures) instead of walls
// of text; disclaimers are one line with an expandable "Learn more".
//
// UI only: every figure, price and link is unchanged — the sweep
// figures, the score policy and the plan list come from the same
// sources as before (Nov 21, 2026 sweep; lib/plans.ts). The example
// key in the hero is fake and labelled as such.

import type { Metadata } from "next";
import type { ReactNode } from "react";
import { getAllPlans } from "@/lib/plans";
import ThemeToggle from "./components/ThemeToggle";
import Carousel, { type CarouselItem } from "./components/Carousel";

export const metadata: Metadata = {
  title: "KeySentry — Stop worrying about leaked AI API keys",
  description:
    "A leaked AI API key is someone else's bill on your account. KeySentry finds leaked AI API keys in public code and watches the keys you own — hashes only, so your keys never leave your machine. Free to start.",
};

const CLI_URL = "https://github.com/Rtumma756/ai-key-scanner";
const FEEDBACK_URL = "https://github.com/Rtumma756/key-sentry/issues";

/** Individual: solo use. Team: shared use. (Same split as /pricing.) */
const INDIVIDUAL_IDS = ["free", "maker"];

/** One-line disclaimer + collapsed "Learn more" — every landing
 * slide carries one. Short lines only; the detail stays hidden
 * until the reader asks for it. */
function SlideDisclaimer({ line, children }: { line: string; children: ReactNode }) {
  return (
    <div>
      <p className="muted" style={{ margin: "0.75rem 0 0 0", fontSize: "0.9rem" }}>
        {line}
      </p>
      <details className="ks-learn-more" style={{ marginTop: "0.25rem" }}>
        <summary>Learn more</summary>
        <p>{children}</p>
      </details>
    </div>
  );
}

/** Nov 21, 2026 sweep — recorded results (see QUALITY-BAR.md).
 * These are the sweep's own figures, kept in one place so the bars,
 * the values and the text can never drift apart: every bar width is
 * computed from these counts, never typed in. The dollar figures are
 * the sweep's recorded modelled exposure (candidate savings, not
 * money recovered) — the sweep data itself is not stored in the app,
 * so they are recorded constants, not computed here. */
const SWEEP_KEYS_FOUND = 604;
const SWEEP_HIGH_CONFIDENCE = 467;
const SWEEP_EXPECTED_EXPOSURE_USD = 371799.2;
const SWEEP_RANGE_LOW_USD = 7006.83;
const SWEEP_RANGE_HIGH_USD = 2968998.9;
const fmtUsd = (n: number) =>
  `$${n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

/** First sentence of a tier summary — keeps the pricing slide to one
 * short line per tier. Also keeps internal notes (e.g. the
 * billing-stub note on Enterprise) off the public landing; the full
 * details live on /pricing. Limits and prices are unchanged. */
function firstSentence(summary: string): string {
  const i = summary.indexOf(". ");
  return i === -1 ? summary : summary.slice(0, i + 1);
}

/** Small card used inside carousel cards — one bold lead, one short line. */
function MiniCard({ lead, text }: { lead: string; text: string }) {
  return (
    <div className="ks-mini-card">
      <strong>{lead}</strong>
      <p>{text}</p>
    </div>
  );
}

/** Flow diagram: labelled boxes joined by arrows. Wraps vertically on mobile. */
function FlowDiagram({ steps }: { steps: string[] }) {
  return (
    <div className="ks-flow" role="img" aria-label={steps.join(" → ")}>
      {steps.map((s, i) => (
        <span key={s} className="ks-flow-step">
          {i > 0 && <span className="ks-flow-arrow" aria-hidden="true">→</span>}
          <span className="ks-flow-box">{s}</span>
        </span>
      ))}
    </div>
  );
}

export default function LandingPage() {
  const plans = getAllPlans();
  const individual = plans.filter((t) => INDIVIDUAL_IDS.includes(t.id));
  const team = plans.filter((t) => !INDIVIDUAL_IDS.includes(t.id));

  const cards: CarouselItem[] = [
    {
      title: "See a leak",
      body: (
        <div>
          <div className="ks-before-after">
            <div className="ks-ba-col">
              <p className="ks-ba-label ks-ba-bad">IN PUBLIC CODE — EXAMPLE, NOT A REAL KEY</p>
              <div className="context-line" style={{ margin: 0, whiteSpace: "pre-wrap", wordBreak: "break-all" }}>
                {`// config.js — pushed to a public repo
const client = new OpenAI({
  apiKey: "sk-ant-EXAMPLE0000000000000000",
});`}
              </div>
              <p className="ks-ba-note">Anyone can copy it. Every call is billed to you.</p>
            </div>
            <div className="ks-ba-arrow" aria-hidden="true">→</div>
            <div className="ks-ba-col">
              <p className="ks-ba-label ks-ba-good">WHAT KEYSENTRY SHOWS YOU</p>
              <div className="finding-card severity-high" style={{ margin: 0 }}>
                <div className="finding-head">
                  <h3>Anthropic API key</h3>
                  <span className="severity-badge high">Confirmed leak · Score 92</span>
                </div>
                <p className="finding-meta">
                  Shown as <code>sk-a…</code> only — never the full key.
                </p>
                <p style={{ margin: "0 0 0 0", fontSize: "0.9rem" }}>
                  1. Rotate the key. 2. Remove it from the repo. Done.
                </p>
              </div>
              <p className="ks-ba-note">You hear it from KeySentry — not from next month&apos;s invoice.</p>
            </div>
          </div>
          <SlideDisclaimer line="Results are an automated scan — not a guarantee.">
            A scan result is the detector&apos;s best judgement, scored
            0–100. It doesn&apos;t prove a key is usable, or that
            nothing was missed — rotate any key that shows up, and
            check the score.
          </SlideDisclaimer>
        </div>
      ),
    },
    {
      title: "What a leak costs",
      body: (
        <div>
          <FlowDiagram steps={["Your API key", "Ends up in public code", "Someone else's bill"]} />
          <div className="ks-mini-grid">
            <MiniCard lead="Their usage, your bill." text="API usage on a stolen key is billed to the key's owner — you." />
            <MiniCard lead="It keeps working until you rotate it." text="A leaked key stays usable. Deleting the commit doesn't revoke it." />
            <MiniCard lead="You hear about it last." text="Without monitoring, the first sign of a leak is often the invoice." />
          </div>
          <SlideDisclaimer line="What a leak costs varies by provider and usage — there is no fixed figure.">
            The point is who pays: usage on a stolen key is billed to
            the key&apos;s owner, and a leaked key stays usable until
            it&apos;s rotated.
          </SlideDisclaimer>
        </div>
      ),
    },
    {
      title: "What the sweep found",
      body: (
        <div>
          {/* Bar chart of the sweep figures — the app's own numbers.
              Bar widths derive from the counts above (high-confidence
              share = 467/604 ≈ 77%), so the chart can never disagree
              with the values printed on it. */}
          <div className="ks-bars" role="img" aria-label={`Sweep results: ${SWEEP_KEYS_FOUND} real-looking keys found, ${SWEEP_HIGH_CONFIDENCE} of them high-confidence leaks`}>
            <div className="ks-bar-row">
              <span className="ks-bar-label">Real-looking keys found</span>
              <span className="ks-bar-track"><span className="ks-bar-fill" style={{ width: "100%" }} /></span>
              <strong className="ks-bar-value">{SWEEP_KEYS_FOUND.toLocaleString()}</strong>
            </div>
            <div className="ks-bar-row">
              <span className="ks-bar-label">High-confidence leaks (score 80+)</span>
              <span className="ks-bar-track"><span className="ks-bar-fill ks-bar-fill-high" style={{ width: `${Math.round((SWEEP_HIGH_CONFIDENCE / SWEEP_KEYS_FOUND) * 100)}%` }} /></span>
              <strong className="ks-bar-value">{SWEEP_HIGH_CONFIDENCE.toLocaleString()}</strong>
            </div>
          </div>
          <p style={{ margin: "0.75rem 0 0 0" }}>
            <strong>{fmtUsd(SWEEP_EXPECTED_EXPOSURE_USD)}</strong> expected exposure if those keys were used.{" "}
            Range: <strong>{fmtUsd(SWEEP_RANGE_LOW_USD)} – {fmtUsd(SWEEP_RANGE_HIGH_USD)}</strong>.
          </p>
          <p className="muted" style={{ margin: "0.5rem 0 0 0" }}>
            From the Nov 21, 2026 sweep of public code.
          </p>
          <SlideDisclaimer line="Candidate savings are modelled exposure — not money recovered.">
            Modelled exposure if a stolen key were used, not money
            recovered; owner-verified savings so far: $0. Scores: 80
            and up is a confirmed leak, 50–79 needs review, under 50
            is excluded from the count.
          </SlideDisclaimer>
        </div>
      ),
    },
    {
      title: "From leak to fixed",
      body: (
        <div>
          <FlowDiagram steps={["1 · It leaks", "2 · Found", "3 · You're alerted", "4 · No more worry"]} />
          <div className="ks-mini-grid">
            <MiniCard lead="It leaks." text="A key slips into public code — a commit, a gist, or code your AI agent wrote." />
            <MiniCard lead="KeySentry finds it." text="Scan any public repo or paste code. Or register your keys by fingerprint, and the nightly sweep watches for them." />
            <MiniCard lead="You're alerted." text="An email alert and a dashboard match, masked to the first 4 characters, with plain steps to rotate the key." />
            <MiniCard lead="You stop worrying." text="Set it up once. Monitoring runs on its own." />
          </div>
          <SlideDisclaimer line="A detector can miss a leak. Rotate any exposed key right away.">
            Monitoring catches most leaks, not all of them. Rotation is
            the fix — KeySentry finds and watches; it can&apos;t
            un-leak a key.
          </SlideDisclaimer>
        </div>
      ),
    },
    {
      title: "How it protects you",
      body: (
        <div>
          <FlowDiagram steps={["Your key", "One-way hash", "Fingerprint only"]} />
          <div className="ks-mini-grid">
            <MiniCard lead="Hashes only." text="Your key never leaves your machine — only its one-way hash." />
            <MiniCard lead="Masked reports." text="Found keys show as the first 4 characters only." />
            <MiniCard lead="Never tested." text="We never call a found key, unmask it, or store it." />
            <MiniCard lead="Scored, not guessed." text="0–100 score: 80+ confirmed leak, 50–79 review, under 50 excluded." />
          </div>
          <SlideDisclaimer line="Protection limits the damage — it doesn't make a leak impossible.">
            Your keys stay hashed and masked, and KeySentry never
            tests, unmasks, or stores a found key. But a detector can
            miss a leak, so rotate anything exposed.
          </SlideDisclaimer>
        </div>
      ),
    },
    {
      title: "Pricing",
      body: (
        <div>
          <p style={{ margin: "0 0 1rem 0" }}>
            Start free. Pay when you need monitoring, more repos, or team seats.
          </p>
          <h3 style={{ margin: "0 0 0.5rem 0", fontSize: "1rem" }}>Individual</h3>
          <div style={{ display: "grid", gap: "0.5rem", marginBottom: "1rem" }}>
            {individual.map((t) => (
              <p key={t.id} style={{ margin: 0 }}>
                <strong>{t.name}</strong> — {t.price_label}.{" "}
                <span className="muted">{firstSentence(t.summary)}</span>
              </p>
            ))}
          </div>
          <h3 style={{ margin: "0 0 0.5rem 0", fontSize: "1rem" }}>Team</h3>
          <div style={{ display: "grid", gap: "0.5rem" }}>
            {team.map((t) => (
              <p key={t.id} style={{ margin: 0 }}>
                <strong>{t.name}</strong> — {t.price_label}.{" "}
                <span className="muted">{firstSentence(t.summary)}</span>
              </p>
            ))}
          </div>
          <p style={{ margin: "1rem 0 0 0" }}>
            <a href="/pricing">See full plans &amp; pricing →</a>
          </p>
          <SlideDisclaimer line="Currency (CAD vs USD) to be confirmed before paid checkout opens. Cancel anytime once live.">
            Applicable tax is calculated automatically at checkout.
          </SlideDisclaimer>
        </div>
      ),
    },
    {
      title: "Questions",
      body: (
        <div>
          <details className="ks-learn-more" open>
            <summary>What counts as a leak?</summary>
            <p>A key that scores 80 or higher is a confirmed leak. Scores of 50–79 need a human review, and anything under 50 is excluded from the count entirely.</p>
          </details>
          <details className="ks-learn-more">
            <summary>What happens when one of my keys shows up publicly?</summary>
            <p>You get an email alert (on paid plans) and the match appears on your dashboard with steps to rotate the key. The report shows only the first 4 characters of the key.</p>
          </details>
          <details className="ks-learn-more">
            <summary>Do you store my API keys?</summary>
            <p>No. You register a one-way hash — a fingerprint — of the key. The key itself never leaves your machine, and it cannot be recovered from the fingerprint.</p>
          </details>
          <details className="ks-learn-more">
            <summary>How is this different from GitHub&apos;s secret scanning?</summary>
            <p>GitHub&apos;s scanner covers GitHub repos. KeySentry is built for AI API keys: it scans any public code you paste or point it at, watches your own keys by fingerprint, and scores every finding so you only chase real leaks.</p>
          </details>
          <details className="ks-learn-more">
            <summary>Is the free tier really free?</summary>
            <p>Yes. No account, no card. Free covers 2 scans a day — repo, pasted code, or vibe, all sharing the same limit — 2 identity audits a day, 5 fingerprints, and 7 days of audit history.</p>
          </details>
          <SlideDisclaimer line="KeySentry finds and watches — it can't un-leak a key.">
            If a key is exposed, rotate it first. Scanning and
            monitoring help you catch the next leak sooner; they
            don&apos;t replace rotation.
          </SlideDisclaimer>
        </div>
      ),
    },
  ];

  return (
    <div className="app landing">
      <header className="app-header">
        <div className="brand-row">
          <h1>KeySentry</h1>
          <span className="client-badge">100% client-side</span>
          <span className="beta-badge" title="KeySentry is in beta: free to use, still being hardened">Beta</span>
          <span style={{ marginLeft: "auto", display: "flex", gap: "1rem", alignItems: "center" }}>
            <a href="/pricing">Pricing</a>
            <a href="/app">Open the scanner</a>
            <ThemeToggle />
          </span>
        </div>
      </header>

      {/* Mobile-only photo band: the page background photo is
          effectively invisible on phones (solid panels cover the
          viewport; iOS Safari renders page backgrounds differently),
          so the first screen gets a real photo element instead.
          Same existing image, no text, no scrim. Desktop: hidden. */}
      <div className="photo-band" aria-hidden="true" />

      {/* Hero — above the fold: one what-it-does line, one how-to
          line, one prominent Get started button. Nothing else. */}
      <section className="landing-hero ks-premium-hero">
        <div className="ks-hero-copy">
          <p className="ks-eyebrow"><span aria-hidden="true">◆</span> Hashes only · Masked reports · Never tested</p>
          <h1>
            A leaked API key is someone else&apos;s bill on your account.
          </h1>
          <p className="ks-hero-sub">
            KeySentry finds leaked AI API keys in seconds.
          </p>
          <p className="ks-hero-sub">
            Paste code or a repo link to start — free, no account, no card.
          </p>
          <div className="action-row ks-hero-actions">
            <a href="/app" className="btn-primary ks-hero-cta">
              Get started
            </a>
            <a href="/pricing" className="ks-hero-secondary">See pricing</a>
          </div>
          <p className="ks-hero-note">Scanning runs in your browser. Keys are shown masked — first 4 characters only.</p>
        </div>
        {/* Real product UI, example data only — same labelled example
            finding as the carousel below, never a real key. */}
        <div className="ks-product-mock" aria-label="Example KeySentry finding, not a real key">
          <div className="ks-mock-chrome" aria-hidden="true">
            <span /><span /><span />
            <strong>KeySentry scanner</strong>
            <em>Example</em>
          </div>
          <div className="ks-mock-body">
            <p className="ks-mock-kicker">IN PUBLIC CODE — EXAMPLE, NOT A REAL KEY</p>
            <div className="finding-card severity-high ks-mock-finding">
              <div className="finding-head">
                <h3>Anthropic API key</h3>
                <span className="severity-badge high">Confirmed leak · Score 92</span>
              </div>
              <p className="finding-meta">
                Shown as <code>sk-a…</code> only — never the full key.
              </p>
              <div className="ks-score-row">
                <span>Confidence</span>
                <span className="ks-score-track" aria-hidden="true"><span style={{ width: "92%" }} /></span>
                <strong>92 / 100</strong>
              </div>
              <ol className="ks-mock-steps">
                <li>Rotate the key.</li>
                <li>Remove it from the repo.</li>
                <li>Done.</li>
              </ol>
            </div>
            <div className="ks-mock-stats">
              <div><strong>80+</strong><span>Confirmed leak</span></div>
              <div><strong>50–79</strong><span>Needs review</span></div>
              <div><strong>&lt;50</strong><span>Excluded</span></div>
            </div>
          </div>
        </div>
      </section>

      <ul className="ks-trust-strip" aria-label="How KeySentry protects you">
        <li><span aria-hidden="true">⬡</span><div><strong>Hashes only</strong><small>Your key never leaves your machine</small></div></li>
        <li><span aria-hidden="true">◉</span><div><strong>Masked reports</strong><small>First 4 characters only</small></div></li>
        <li><span aria-hidden="true">⬢</span><div><strong>Never tested</strong><small>Found keys are never called</small></div></li>
        <li><span aria-hidden="true">◆</span><div><strong>Scored 0–100</strong><small>80+ confirmed, 50–79 review</small></div></li>
      </ul>

      {/* Everything else, one card at a time. */}
      <div style={{ marginTop: "2rem" }}>
        <Carousel items={cards} label="About KeySentry" />
      </div>

      {/* Closing CTA — a text link, not a second button: the hero
          holds the landing's one "Get started" button. */}
      <section
        style={{
          margin: "2.5rem 0 0 0",
          textAlign: "center",
          background: "var(--accent-bg)",
        }}
      >
        <h2 style={{ margin: "0 0 0.5rem 0", fontSize: "1.4rem" }}>
          Set it up once. Then stop worrying about leaked keys.
        </h2>
        <p style={{ margin: "0 0 1rem 0", color: "var(--muted)" }}>
          Register your keys, and KeySentry keeps watch.{" "}
          <a href="/app">Open the scanner →</a>
        </p>
      </section>

      <footer
        style={{
          margin: "2.5rem 0 0 0",
          paddingTop: "1rem",
          borderTop: "1px solid var(--border)",
          fontSize: "0.9rem",
          color: "var(--muted)",
          display: "flex",
          gap: "1rem",
          flexWrap: "wrap",
        }}
      >
        <a href="/app">Open the scanner</a>
        <a href="/pricing">Plans &amp; pricing</a>
        <a href="/mcp">MCP server</a>
        <a href={CLI_URL} target="_blank" rel="noreferrer">
          CLI on GitHub
        </a>
        <a href={FEEDBACK_URL} target="_blank" rel="noreferrer">
          Report an issue
        </a>
      </footer>
    </div>
  );
}
