"use client";

// Pillar 2 — public vibe-scan report view: severity summary, findings
// table with masked values + fingerprints, plain-language fixes, and a
// "share this report" copy button. Masked-only, always.

import { use, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import AppShell from "../../components/AppShell";
import { useToast } from "../../components/Toast";

interface VibeFinding {
  id: string;
  title: string;
  severity: string;
  file: string;
  line: number;
  evidence: string;
  fix: string;
  masked: string | null;
  fingerprint: string | null;
  provider: string | null;
  confidence: number | null;
}

interface VibeReport {
  id: string;
  repoUrl: string;
  summary: { total: number; bySeverity: Record<string, number> };
  findings: VibeFinding[];
  filesScanned: number;
  createdAt: string;
}

export default function VibeReportPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = use(params);
  const [report, setReport] = useState<VibeReport | null>(null);
  const [error, setError] = useState("");
  const [copied, setCopied] = useState(false);
  const { pushToast } = useToast();
  const [sevFilter, setSevFilter] = useState("all");
  const [reportQuery, setReportQuery] = useState("");

  const visibleFindings = useMemo(() => {
    const q = reportQuery.trim().toLowerCase();
    return (report?.findings ?? []).filter(
      (f) =>
        (sevFilter === "all" || f.severity === sevFilter) &&
        (!q ||
          f.title.toLowerCase().includes(q) ||
          f.file.toLowerCase().includes(q) ||
          (f.provider ?? "").toLowerCase().includes(q)),
    );
  }, [report, sevFilter, reportQuery]);

  const severities = useMemo(
    () =>
      [...new Set((report?.findings ?? []).map((f) => f.severity))].sort(),
    [report],
  );

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const res = await fetch(`/api/vibe-scan/${id}`);
        const data = (await res.json()) as VibeReport & { error?: string };
        if (cancelled) return;
        if (!res.ok) {
          setError(data.error ?? "Report not found.");
          return;
        }
        setReport(data);
      } catch {
        if (!cancelled) setError("Could not load the report.");
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [id]);

  async function copyShareLink() {
    const url = window.location.href;
    try {
      await navigator.clipboard.writeText(url);
      setCopied(true);
      pushToast("Report link copied to clipboard.");
    } catch {
      setCopied(false);
      window.prompt("Copy this report link:", url);
    }
  }

  if (error) {
    return (
      <AppShell>
      <main style={{ maxWidth: 720, margin: "0 auto", padding: "2rem 1rem" }}>
        <header className="app-header">
          <h1>Report not found</h1>
          <p role="alert">{error}</p>
        </header>
        <p><Link href="/vibe">Run a new scan →</Link></p>
      </main>
      </AppShell>
    );
  }
  if (!report) {
    return (
      <AppShell>
      <main style={{ maxWidth: 720, margin: "0 auto", padding: "2rem 1rem" }}>
        <p>Loading report…</p>
      </main>
      </AppShell>
    );
  }

  return (
    <AppShell>
    <main style={{ maxWidth: 860, margin: "0 auto", padding: "2rem 1rem" }}>
      {/* Benchmark: intro text sits in the solid .app-header panel —
          the repo URL and summary directly on the photo wash out. */}
      <header className="app-header">
        <h1>Vibe-code security report</h1>
        <p>
          <strong>{report.repoUrl}</strong>
          <br />
          Scanned {new Date(report.createdAt).toLocaleString()} ·{" "}
          {report.filesScanned} files · {report.summary.total} finding(s)
        </p>
        <p>
          {Object.entries(report.summary.bySeverity)
            .map(([sev, n]) => `${sev}: ${n}`)
            .join(" · ") || "No issues found. 🎉"}
        </p>
      </header>
      <button
        onClick={copyShareLink}
        style={{
          padding: "0.5rem 0.9rem",
          borderRadius: "8px",
          border: "1px solid var(--border)",
          background: "var(--surface)",
          color: "var(--text)",
          cursor: "pointer",
          marginBottom: "1rem",
        }}
      >
        {copied ? "Link copied ✓" : "Share this report"}
      </button>
      <div className="table-toolbar" aria-label="Filter report findings">
        <label className="mask-toggle">
          Severity:
          <select
            value={sevFilter}
            onChange={(e) => setSevFilter(e.target.value)}
            aria-label="Report severity filter"
          >
            <option value="all">All</option>
            {severities.map((s) => (
              <option key={s} value={s}>
                {s}
              </option>
            ))}
          </select>
        </label>
        <input
          type="text"
          value={reportQuery}
          onChange={(e) => setReportQuery(e.target.value)}
          placeholder="Search issue, file, or provider…"
          aria-label="Search report findings"
          spellCheck={false}
          autoComplete="off"
        />
        <span className="char-count">
          {visibleFindings.length} of {report.findings.length} shown
        </span>
      </div>
      {report.findings.length === 0 ? (
        <p>No issues found in the scanned files.</p>
      ) : visibleFindings.length === 0 ? (
        <p className="muted">
          No findings match these filters.
        </p>
      ) : (
        /* Benchmark: 4-column findings table — scrolls inside the
           panel instead of widening the page past 390px. */
        <div className="table-scroll">
          <table
            className="savings-table data-table"
            style={{
              width: "100%",
              borderCollapse: "collapse",
              background: "var(--surface)",
            }}
          >
          <thead>
            <tr>
              <th style={{ textAlign: "left", padding: "0.5rem" }}>Severity</th>
              <th style={{ textAlign: "left", padding: "0.5rem" }}>Issue</th>
              <th style={{ textAlign: "left", padding: "0.5rem" }}>Where</th>
              <th style={{ textAlign: "left", padding: "0.5rem" }}>What to do</th>
            </tr>
          </thead>
          <tbody>
            {visibleFindings.map((f, i) => (
              <tr key={`${f.id}-${f.file}-${f.line}-${i}`}>
                <td style={{ padding: "0.5rem", verticalAlign: "top" }}>
                  <span
                    className={`severity-badge ${
                      f.severity === "critical" ? "high" : f.severity
                    }`}
                  >
                    {f.severity}
                  </span>
                </td>
                <td style={{ padding: "0.5rem", verticalAlign: "top" }}>
                  {f.title}
                  {f.masked ? (
                    <div>
                      <code>{f.masked}</code>
                      {f.fingerprint ? (
                        <span style={{ color: "var(--muted)" }}>
                          {" "}
                          · fingerprint {f.fingerprint}
                        </span>
                      ) : null}
                    </div>
                  ) : null}
                  {f.evidence ? (
                    <div style={{ color: "var(--muted)" }}>
                      <code>{f.evidence}</code>
                    </div>
                  ) : null}
                </td>
                <td style={{ padding: "0.5rem", verticalAlign: "top" }}>
                  <code>
                    {f.file}
                    {f.line ? `:${f.line}` : ""}
                  </code>
                </td>
                <td style={{ padding: "0.5rem", verticalAlign: "top" }}>
                  {f.fix}
                </td>
              </tr>
            ))}
          </tbody>
          </table>
        </div>
      )}
      <div className="page-note">
        <p style={{ margin: 0 }}>
          Masked values show only the first 4 characters; full keys are never
          shown. Fingerprints are SHA-256 (first 16 hex chars).
        </p>
        <p>
          <Link href="/vibe">Scan another repo →</Link>
        </p>
      </div>
    </main>
    </AppShell>
  );
}
