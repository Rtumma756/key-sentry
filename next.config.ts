import type { NextConfig } from "next";

// Security headers (Dec 21, 2026 audit fix). CSP notes:
// - script/style 'unsafe-inline': Next hydration + the inline theme-init
//   script and inline style attributes; no nonce infrastructure yet.
//   Everything else is locked to self.
// - connect-src: the optional client-side public GitHub repo scan
//   (api.github.com + raw.githubusercontent.com) and Genie Talk's
//   Gemini Live socket (generativelanguage.googleapis.com, https+wss).
// - media-src blob:/data: Genie TTS audio playback; microphone stays
//   same-origin only via Permissions-Policy (Genie Talk needs it).
const CONTENT_SECURITY_POLICY = [
  "default-src 'self'",
  "script-src 'self' 'unsafe-inline'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "font-src 'self' data:",
  "connect-src 'self' https://api.github.com https://raw.githubusercontent.com https://generativelanguage.googleapis.com wss://generativelanguage.googleapis.com",
  "media-src 'self' blob: data:",
  "worker-src 'self' blob:",
  "frame-ancestors 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "object-src 'none'",
].join("; ");

const SECURITY_HEADERS = [
  { key: "Content-Security-Policy", value: CONTENT_SECURITY_POLICY },
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "X-Frame-Options", value: "DENY" },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  {
    key: "Permissions-Policy",
    // Dec 28, 2026 Preview round 5: broad deny parity (Pilotfolio pattern);
    // microphone=(self) preserved for Genie Talk, billing stays OFF.
    value:
      "camera=(), microphone=(self), geolocation=(), payment=(), usb=(), bluetooth=(), serial=(), midi=(), display-capture=()",
  },
  {
    key: "Strict-Transport-Security",
    value: "max-age=63072000; includeSubDomains",
  },
  // Dec 28, 2026 Preview round 3: parity with the other production apps,
  // which already send COOP+CORP same-origin. No window.open/opener flow
  // exists in the app (checkout/portal are top-level navigations, billing
  // stays gated off), so same-origin does not break a popup return path.
  { key: "Cross-Origin-Opener-Policy", value: "same-origin" },
  { key: "Cross-Origin-Resource-Policy", value: "same-origin" },
];

const nextConfig: NextConfig = {
  poweredByHeader: false,
  async headers() {
    return [
      { source: "/:path*", headers: SECURITY_HEADERS },
      {
        // Dec 28, 2026 Preview round 6: every API response is sensitive or
        // per-user (vault reveal/rotate, billing session/plan, audit/match
        // exports, Genie ephemeral token/TTS) and none is cacheable by
        // design — no route sets a public/s-maxage Cache-Control. Billing
        // stays OFF; pages unchanged.
        source: "/api/:path*",
        headers: [{ key: "Cache-Control", value: "no-store" }],
      },
    ];
  },
};

export default nextConfig;
