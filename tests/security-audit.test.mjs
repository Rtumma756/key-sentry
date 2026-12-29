// Dec 21, 2026 audit/fix regression tests: HTTP guards (CSRF origin +
// body caps), security headers, no admin passphrase in query strings,
// rate limiting on vault/genie/billing routes, honest Beta + Stripe
// labels. Plain node, no network, no database.

import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import {
  crossSiteResponse,
  isSameOriginRequest,
  readJsonBodyCapped,
  readTextBodyCapped,
} from "../lib/http-guard.ts";

let passed = 0;
async function check(name, fn) {
  await fn();
  passed++;
  console.log(`ok ${passed} - ${name}`);
}
const src = (rel) => readFileSync(new URL(`../${rel}`, import.meta.url), "utf8");
const req = (headers = {}, body, method = "POST") =>
  new Request("https://key-sentry-inky.vercel.app/api/vault", {
    method,
    headers: { host: "key-sentry-inky.vercel.app", ...headers },
    body,
  });

await check("same-origin Origin passes, cross-site Origin refused", () => {
  assert.equal(
    isSameOriginRequest(req({ origin: "https://key-sentry-inky.vercel.app" })),
    true,
  );
  assert.equal(isSameOriginRequest(req({ origin: "https://evil.example" })), false);
  assert.equal(crossSiteResponse(req({ origin: "https://evil.example" })).status, 403);
});

await check("Sec-Fetch-Site cross-site refused; no origin signal passes (non-browser)", () => {
  assert.equal(isSameOriginRequest(req({ "sec-fetch-site": "cross-site" })), false);
  assert.equal(isSameOriginRequest(req({ "sec-fetch-site": "same-origin" })), true);
  assert.equal(isSameOriginRequest(req()), true);
  assert.equal(isSameOriginRequest(req({ origin: "not a url" })), false);
});

await check("JSON body under cap parses; empty body is null", async () => {
  const ok = await readJsonBodyCapped(req({}, JSON.stringify({ a: 1 })), 1024);
  assert.equal(ok.ok, true);
  assert.deepEqual(ok.body, { a: 1 });
  const empty = await readJsonBodyCapped(req({}, ""), 1024);
  assert.equal(empty.ok, true);
  assert.equal(empty.body, null);
});

await check("oversized JSON body answers 413 (declared and streamed)", async () => {
  const big = JSON.stringify({ x: "y".repeat(5000) });
  const declared = await readJsonBodyCapped(
    req({ "content-length": String(big.length) }, big),
    1024,
  );
  assert.equal(declared.ok, false);
  assert.equal(declared.response.status, 413);
  const streamed = await readJsonBodyCapped(req({}, big), 1024);
  assert.equal(streamed.ok, false);
  assert.equal(streamed.response.status, 413);
});

await check("malformed JSON answers 400; cross-site JSON answers 403", async () => {
  const bad = await readJsonBodyCapped(req({}, "{nope"), 1024);
  assert.equal(bad.response.status, 400);
  const cross = await readJsonBodyCapped(
    req({ origin: "https://evil.example" }, "{}"),
    1024,
  );
  assert.equal(cross.response.status, 403);
});

await check("raw text cap (webhook) keeps exact bytes under cap, 413 over", async () => {
  const ok = await readTextBodyCapped(req({}, '{"id":"evt_1"}'), 1024);
  assert.equal(ok.ok, true);
  assert.equal(ok.text, '{"id":"evt_1"}');
  const big = await readTextBodyCapped(req({}, "x".repeat(2048)), 1024);
  assert.equal(big.response.status, 413);
});

await check("security headers configured: CSP, nosniff, frame, referrer, permissions, HSTS, COOP, CORP", () => {
  const cfg = src("next.config.ts");
  for (const needle of [
    "Content-Security-Policy",
    "frame-ancestors 'none'",
    "object-src 'none'",
    "base-uri 'self'",
    "X-Content-Type-Options",
    "nosniff",
    "X-Frame-Options",
    "DENY",
    "Referrer-Policy",
    "Permissions-Policy",
    "microphone=(self)",
    "camera=(), microphone=(self), geolocation=(), payment=(), usb=(), bluetooth=(), serial=(), midi=(), display-capture=()",
    "Strict-Transport-Security",
    "Cross-Origin-Opener-Policy",
    "Cross-Origin-Resource-Policy",
    // Dec 28, 2026 Preview round 6: API responses no-store (vault/billing/token).
    'source: "/api/:path*"',
    '{ key: "Cache-Control", value: "no-store" }',
    // Genie Live + client-side GitHub scan stay reachable under CSP.
    "wss://generativelanguage.googleapis.com",
    "https://api.github.com",
  ]) {
    assert.ok(cfg.includes(needle), `next.config.ts missing ${needle}`);
  }
});

await check("no API route reads an unbounded body or a query-string passphrase", () => {
  const walk = (dir) =>
    readdirSync(new URL(`../${dir}`, import.meta.url), { withFileTypes: true })
      .flatMap((e) =>
        e.isDirectory() ? walk(`${dir}/${e.name}`) : [`${dir}/${e.name}`],
      );
  for (const rel of walk("app/api").filter((f) => f.endsWith(".ts"))) {
    const body = src(rel);
    assert.ok(!body.includes("await req.json()"), `${rel} unbounded req.json()`);
    assert.ok(!body.includes("await req.text()"), `${rel} unbounded req.text()`);
    assert.ok(
      !body.includes('searchParams.get("adminPass")'),
      `${rel} accepts adminPass in query string`,
    );
  }
});

await check("vault, genie, billing and read routes are rate-limited", () => {
  for (const rel of [
    "app/api/vault/route.ts",
    "app/api/vault/reveal/route.ts",
    "app/api/vault/delete/route.ts",
    "app/api/vault/rotate/route.ts",
    "app/api/vault/audit/route.ts",
    "app/api/genie-live-token/route.ts",
    "app/api/genie-tts/route.ts",
    "app/api/billing/checkout/route.ts",
    "app/api/billing/plan/route.ts",
    "app/api/billing/portal/route.ts",
    "app/api/billing/session/route.ts",
    "app/api/matches/assign/route.ts",
    "app/api/matches/export/route.ts",
    "app/api/posture/route.ts",
    "app/api/monitor/status/route.ts",
  ]) {
    assert.ok(src(rel).includes("checkRateLimit"), `${rel} not rate-limited`);
  }
  // Webhook + cron keep their own auth (signature / CRON_SECRET), no CSRF guard.
  assert.ok(src("app/api/billing/webhook/route.ts").includes("verifyWebhookSignature"));
  assert.ok(src("app/api/cron/sweep/route.ts").includes("CRON_SECRET"));
});

await check("honest labels: Beta pill, client-side, Stripe not onboarded", () => {
  assert.ok(src("app/page.tsx").includes('className="beta-badge"'));
  assert.ok(src("app/app/page.tsx").includes('className="beta-badge"'));
  assert.ok(src("app/page.tsx").includes("100% client-side"));
  const pricing = src("app/pricing/page.tsx");
  assert.ok(pricing.includes("finish Stripe onboarding"));
  assert.ok(pricing.includes("No payment can be taken"));
  assert.ok(pricing.includes("Currency decision still owed"));
  assert.ok(pricing.includes("keysentry-workspace-id"));
  const terms = src("app/terms/page.tsx");
  assert.ok(terms.includes("Beta draft, not legal advice"));
  assert.ok(terms.includes("Currency is not decided yet"));
});

console.log(`\nsecurity-audit: ${passed} checks passed`);
