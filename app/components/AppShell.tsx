// App shell for the dashboard area (/app, /vibe, /agents, /audit):
// sidebar navigation + topbar with theme toggle. On narrow screens the
// sidebar becomes a slide-over drawer opened from the topbar.
"use client";

import { useState, type ReactNode } from "react";
import { usePathname } from "next/navigation";
import ThemeToggle from "./ThemeToggle";

const NAV = [
  { href: "/app", label: "Scanner" },
  { href: "/vibe", label: "Vibe scan" },
  { href: "/agents", label: "Agent identity" },
  { href: "/mcp", label: "MCP server" },
  { href: "/audit", label: "Audit trail" },
  { href: "/pricing", label: "Pricing" },
  { href: "/", label: "Home" },
];

function isActive(pathname: string, href: string): boolean {
  if (href === "/") return pathname === "/";
  return pathname === href || pathname.startsWith(`${href}/`);
}

export default function AppShell({ children }: { children: ReactNode }) {
  const pathname = usePathname();
  const [navOpen, setNavOpen] = useState(false);

  return (
    <div className={`shell${navOpen ? " shell-nav-open" : ""}`}>
      <aside className="shell-sidebar" aria-label="KeySentry sections">
        <div className="shell-brand">
          <a href="/app">KeySentry</a>
          <span className="client-badge">100% client-side</span>
        </div>
        <nav>
          {NAV.map((item) => (
            <a
              key={item.href}
              href={item.href}
              className={`shell-nav-link${isActive(pathname, item.href) ? " shell-nav-active" : ""}`}
              aria-current={isActive(pathname, item.href) ? "page" : undefined}
              onClick={() => setNavOpen(false)}
            >
              {item.label}
            </a>
          ))}
        </nav>
        <p className="shell-sidebar-note">
          Scanning runs in your browser. Keys are shown masked — first 4
          characters only.
        </p>
      </aside>
      <div
        className="shell-scrim"
        aria-hidden="true"
        onClick={() => setNavOpen(false)}
      />
      <div className="shell-body">
        <header className="shell-topbar">
          <button
            type="button"
            className="btn-small shell-menu-btn"
            onClick={() => setNavOpen((v) => !v)}
            aria-expanded={navOpen}
            aria-label={navOpen ? "Close navigation menu" : "Open navigation menu"}
          >
            ☰ Menu
          </button>
          <span className="shell-topbar-title">KeySentry</span>
          <span className="shell-topbar-spacer" />
          <ThemeToggle />
        </header>
        <div className="shell-content">{children}</div>
      </div>
    </div>
  );
}
