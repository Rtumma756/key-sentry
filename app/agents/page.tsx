"use client";

// Agent identity dashboard (Pillar 1): which agent holds which
// credential, and how many of each agent's credentials are exposed.
// Everything shown is fingerprints + prefix4-masked values only —
// no raw key material ever reaches this page.

import { useEffect, useMemo, useState } from "react";
import CounterBadge from "../components/CounterBadge";
import AppShell from "../components/AppShell";
import SortableTh, { type SortDir } from "../components/SortableTh";

interface AgentCredential {
  provider: string;
  credentialType: string;
  fingerprint: string;
  masked: string;
  source: string;
  envVar: string;
}

interface Agent {
  id: number;
  name: string;
  type: string;
  configPath: string;
  repo: string;
  owner: string;
  credentials: AgentCredential[];
  exposedCount: number;
}

export default function AgentsPage() {
  const [agents, setAgents] = useState<Agent[]>([]);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  const [audits, setAudits] = useState<{
    used: number;
    limit: number | null;
  } | null>(null);
  const [planName, setPlanName] = useState("Free");
  const [agentQuery, setAgentQuery] = useState("");
  const [agentSort, setAgentSort] = useState("name");
  const [agentDir, setAgentDir] = useState<SortDir>("asc");

  const visibleAgents = useMemo(() => {
    const q = agentQuery.trim().toLowerCase();
    const list = agents.filter(
      (a) =>
        !q ||
        a.name.toLowerCase().includes(q) ||
        a.type.toLowerCase().includes(q) ||
        (a.owner ?? "").toLowerCase().includes(q) ||
        (a.repo ?? "").toLowerCase().includes(q),
    );
    const dir = agentDir === "asc" ? 1 : -1;
    return [...list].sort((a, b) => {
      if (agentSort === "type")
        return (a.type || "").localeCompare(b.type || "") * dir;
      if (agentSort === "exposed")
        return (a.exposedCount - b.exposedCount) * dir;
      return a.name.localeCompare(b.name) * dir;
    });
  }, [agents, agentQuery, agentSort, agentDir]);

  function handleAgentSort(key: string) {
    if (agentSort === key) {
      setAgentDir((d) => (d === "asc" ? "desc" : "asc"));
    } else {
      setAgentSort(key);
      setAgentDir(key === "exposed" ? "desc" : "asc");
    }
  }

  useEffect(() => {
    fetch("/api/agents")
      .then(async (res) => {
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || "Could not load agents.");
        setAgents(data.agents ?? []);
      })
      .catch((err: Error) => setError(err.message))
      .finally(() => setLoading(false));
    // Free-tier daily audit counter (2/day on Free) — best-effort;
    // the list still loads when the counters endpoint is down.
    fetch("/api/usage/counters")
      .then(async (res) => {
        if (!res.ok) return;
        const data = await res.json();
        setAudits(data.counters?.audits ?? null);
        if (typeof data.planName === "string") setPlanName(data.planName);
      })
      .catch(() => {});
  }, []);

  const totalCredentials = agents.reduce(
    (sum, a) => sum + a.credentials.length,
    0,
  );
  const totalExposed = agents.reduce((sum, a) => sum + a.exposedCount, 0);

  return (
    <AppShell>
    <main className="app">
      {/* Benchmark: intro text sits in the solid .app-header panel —
          muted grey directly on the photo background fails contrast. */}
      <header className="app-header">
        <h1>Agent Identity</h1>
        <p className="muted">
          Which agent holds which credential — registered from the CLI with{" "}
          <code>aiscan agents inventory --json</code> and{" "}
          <code>aiscan agents map --json</code>. Fingerprints and masked
          values only; no raw keys are stored or shown.
        </p>
      </header>
      {audits ? (
        <div style={{ marginBottom: "1rem" }}>
          <CounterBadge
            used={audits.used}
            limit={audits.limit}
            label="audits"
            planName={planName}
            suffix="Resets at midnight UTC"
          />
        </div>
      ) : null}
      {loading && <p className="progress-note">Loading agents…</p>}
      {error && <p className="error-banner">{error}</p>}
      {!loading && !error && (
        <>
          <p className="breakdown">
            <strong>
              {agents.length} agent(s) · {totalCredentials} credential(s) ·{" "}
              {totalExposed} exposed
            </strong>
          </p>
          {agents.length === 0 ? (
            <p className="muted">
              No agents registered yet. Run{" "}
              <code>aiscan agents inventory &lt;path&gt; --json</code> and
              POST the output to <code>/api/agents</code>.
            </p>
          ) : (
            <>
              <div className="table-toolbar" aria-label="Filter agents">
                <input
                  type="text"
                  value={agentQuery}
                  onChange={(e) => setAgentQuery(e.target.value)}
                  placeholder="Search name, type, owner, or repo…"
                  aria-label="Search agents"
                  spellCheck={false}
                  autoComplete="off"
                />
                <span className="char-count">
                  {visibleAgents.length} of {agents.length} shown
                </span>
              </div>
              {visibleAgents.length === 0 ? (
                <p className="muted">
                  No agents match this search.
                </p>
              ) : (
                <div className="table-scroll">
                  <table className="savings-table data-table">
                    <thead>
                      <tr>
                        <SortableTh
                          label="Agent"
                          sortKey="name"
                          currentSort={agentSort}
                          currentDir={agentDir}
                          onSort={handleAgentSort}
                        />
                        <SortableTh
                          label="Type"
                          sortKey="type"
                          currentSort={agentSort}
                          currentDir={agentDir}
                          onSort={handleAgentSort}
                        />
                        <th>Credentials</th>
                        <SortableTh
                          label="Exposed"
                          sortKey="exposed"
                          currentSort={agentSort}
                          currentDir={agentDir}
                          onSort={handleAgentSort}
                        />
                        <th>Owner</th>
                      </tr>
                    </thead>
                    <tbody>
                      {visibleAgents.map((agent) => (
                  <tr key={agent.id}>
                    <td>
                      {agent.name}
                      <br />
                      <span className="muted">{agent.configPath}</span>
                      {agent.repo && (
                        <>
                          <br />
                          <span className="muted">{agent.repo}</span>
                        </>
                      )}
                    </td>
                    <td>{agent.type || "—"}</td>
                    <td>
                      {agent.credentials.length === 0
                        ? "—"
                        : agent.credentials.map((cred, i) => (
                            <span key={i}>
                              {cred.provider}
                              {cred.fingerprint
                                ? ` ${cred.masked} (fp ${cred.fingerprint})`
                                : cred.envVar
                                  ? ` $${cred.envVar}`
                                  : ""}
                              <br />
                            </span>
                          ))}
                    </td>
                    <td>{agent.exposedCount}</td>
                    <td>{agent.owner || "unknown"}</td>
                  </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </>
          )}
        </>
      )}
    </main>
    </AppShell>
  );
}
