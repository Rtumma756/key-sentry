// Theme toggle: Light / Dark / System, persisted in localStorage.
// The theme is applied to <html data-theme="...">; the root layout runs
// a tiny inline script before paint so the saved choice applies without
// a flash. "system" follows the OS preference via the CSS media query.
"use client";

import { useEffect, useState } from "react";

const STORAGE_KEY = "keysentry-theme";

type Theme = "light" | "dark" | "system";

const ORDER: Theme[] = ["system", "light", "dark"];

const LABELS: Record<Theme, string> = {
  system: "System theme",
  light: "Light theme",
  dark: "Dark theme",
};

function applyTheme(theme: Theme) {
  document.documentElement.setAttribute("data-theme", theme);
}

export default function ThemeToggle() {
  const [theme, setTheme] = useState<Theme>("system");

  useEffect(() => {
    try {
      const saved = window.localStorage.getItem(STORAGE_KEY);
      if (saved === "light" || saved === "dark" || saved === "system") {
        setTheme(saved);
        applyTheme(saved);
      }
    } catch {
      // Storage unavailable: stay on system.
    }
  }, []);

  function cycle() {
    const next = ORDER[(ORDER.indexOf(theme) + 1) % ORDER.length];
    setTheme(next);
    applyTheme(next);
    try {
      window.localStorage.setItem(STORAGE_KEY, next);
    } catch {
      // Storage unavailable: the choice just doesn't persist.
    }
  }

  return (
    <button
      type="button"
      className="btn-small theme-toggle"
      onClick={cycle}
      aria-label={`Theme: ${LABELS[theme]}. Activate to change.`}
      title={`Theme: ${LABELS[theme]} (click to change)`}
    >
      <span aria-hidden="true">{theme === "dark" ? "☾" : theme === "light" ? "☀" : "◐"}</span>{" "}
      {theme === "system" ? "System" : theme === "light" ? "Light" : "Dark"}
    </button>
  );
}
