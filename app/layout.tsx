import type { Metadata } from "next";
import "./globals.css";
import { ToastProvider } from "./components/Toast";

export const metadata: Metadata = {
  title: "KeySentry — AI API Leaked-Key Scanner",
  description:
    "Paste code, find leaked AI API keys, fix them. Everything runs in your browser — pasted code never leaves your machine.",
};

// Applies the saved theme (light / dark / system) before first paint so
// there is no flash of the wrong theme. "system" (or nothing saved)
// follows the OS preference through the CSS media query.
const THEME_INIT_SCRIPT = `(function(){try{var t=localStorage.getItem('keysentry-theme')||'system';document.documentElement.setAttribute('data-theme',t);}catch(e){}})();`;

export default function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <html lang="en" suppressHydrationWarning>
      <head>
        <script dangerouslySetInnerHTML={{ __html: THEME_INIT_SCRIPT }} />
      </head>
      <body>
        <ToastProvider>{children}</ToastProvider>
      </body>
    </html>
  );
}
