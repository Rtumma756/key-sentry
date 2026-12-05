// MCP server page (/mcp) — what KeySentry's MCP server is, what it
// can answer, and how to connect to it.
//
// Honest scope, stated on the page itself: this web deployment does
// NOT host an MCP endpoint. The server is a local stdio program that
// ships with the CLI (github.com/Rtumma756/ai-key-scanner) and runs on
// your own machine, reading your local scan results and fingerprints.
// The web app cannot see your MCP queries — the 100/day Free cap is
// tracked locally by the server, in .key-sentry-mcp-usage.json.
//
// Facts come from the server itself (ai-key-scanner/mcp_server.py):
// read-only, stdlib only, three tools, fingerprints only (16 lowercase
// hex chars) — a raw key passed as an argument is refused and nothing
// of it is logged. Every tool call is appended to audit/audit.jsonl,
// hash-chained, with only argument KEY NAMES recorded.

import type { Metadata } from "next";
import AppShell from "../components/AppShell";

export const metadata: Metadata = {
  title: "KeySentry — MCP server",
  description:
    "Ask KeySentry from your AI agent: are my keys exposed? A read-only MCP server that runs on your machine and answers with fingerprints only — never raw keys.",
};

const CLI_URL = "https://github.com/Rtumma756/ai-key-scanner";

const CLIENT_CONFIG = `{
  "mcpServers": {
    "keysentry": {
      "command": "python3",
      "args": ["/path/to/ai-key-scanner/mcp_server.py"]
    }
  }
}`;

export default function McpPage() {
  return (
    <AppShell>
      <div className="app">
        <header className="app-header">
          <div className="brand-row">
            <h1>MCP server</h1>
            <span className="client-badge">Read-only</span>
          </div>
          <p className="tagline">
            Let your AI agent ask KeySentry: are my keys exposed?
          </p>
          <p className="privacy-note">
            <strong>Important:</strong> this website does not host an MCP
            endpoint — there is no remote server to connect to. The MCP
            server is a small program that ships with the KeySentry CLI and
            runs on your own machine, reading your local scan results and
            fingerprints. The web app cannot see your MCP queries.
          </p>
        </header>

        <section aria-label="What the MCP server does">
          <h2>What it answers</h2>
          <p className="section-sub">
            Three read-only tools, over MCP (stdio JSON-RPC). Every tool
            takes fingerprints only — 16 lowercase hex characters — never a
            raw key. A value that looks like a raw key is refused, and
            nothing of it is logged.
          </p>
          {/* Benchmark: the tools table scrolls inside the section
              instead of squeezing its columns at 390px. */}
          <div className="table-scroll">
            <table className="savings-table data-table">
            <thead>
              <tr>
                <th>Tool</th>
                <th>Arguments</th>
                <th>What it answers</th>
              </tr>
            </thead>
            <tbody>
              <tr>
                <td>
                  <code>exposure_check</code>
                </td>
                <td>
                  <code>fingerprint</code>
                </td>
                <td>
                  Has this fingerprint matched in your local scan results —
                  is the key exposed?
                </td>
              </tr>
              <tr>
                <td>
                  <code>fingerprint_check</code>
                </td>
                <td>
                  <code>fingerprint</code>
                </td>
                <td>
                  Is the fingerprint well-formed, and is it one you are
                  monitoring locally?
                </td>
              </tr>
              <tr>
                <td>
                  <code>posture_summary</code>
                </td>
                <td>—</td>
                <td>
                  Counts from your fingerprints and your latest local scan
                  results — your overall exposure at a glance.
                </td>
              </tr>
            </tbody>
          </table>
          </div>
          <p className="muted">
            The server never returns raw keys — only fingerprints and masked
            (first 4 characters) forms already present in your local results.
            Every tool call is appended to{" "}
            <code>audit/audit.jsonl</code>, hash-chained, with only argument
            key names recorded — never values.
          </p>
        </section>

        <section aria-label="How to connect">
          <h2>How to connect</h2>
          <ol style={{ margin: 0, paddingLeft: "1.25rem" }}>
            <li style={{ marginBottom: "0.75rem" }}>
              <strong>Get the CLI.</strong> Clone{" "}
              <a href={CLI_URL} target="_blank" rel="noreferrer">
                github.com/Rtumma756/ai-key-scanner
              </a>{" "}
              — the server is <code>mcp_server.py</code>, Python 3, standard
              library only, nothing to install.
            </li>
            <li style={{ marginBottom: "0.75rem" }}>
              <strong>Check it runs.</strong>{" "}
              <code>python3 mcp_server.py --selftest</code> runs the
              built-in self-test.
            </li>
            <li style={{ marginBottom: "0.75rem" }}>
              <strong>Point your MCP client at it.</strong> In your
              client&apos;s MCP settings (for example Claude Desktop&apos;s
              config file), add:
            </li>
          </ol>
          <pre
            className="context-line"
            style={{ whiteSpace: "pre-wrap", wordBreak: "break-all" }}
          >
            {CLIENT_CONFIG}
          </pre>
          <p className="muted">
            Replace <code>/path/to/ai-key-scanner</code> with the folder you
            cloned the CLI into. Optional flags:{" "}
            <code>--results-dir</code>, <code>--fingerprints</code>,{" "}
            <code>--audit-dir</code>.
          </p>
        </section>

        <section aria-label="MCP query limits">
          <h2>Limits</h2>
          <p style={{ margin: 0 }}>
            <strong>Free: 100 MCP queries a day.</strong> The count is kept
            locally by the server in{" "}
            <code>.key-sentry-mcp-usage.json</code> next to the server, and
            resets at midnight UTC. <strong>Maker and up: unlimited.</strong>{" "}
            When the Free cap is hit the server refuses further queries with
            the upgrade wording instead of answering.
          </p>
          <p style={{ margin: "0.75rem 0 0 0" }}>
            <a href="/pricing">See plans &amp; pricing →</a>
          </p>
        </section>
      </div>
    </AppShell>
  );
}
