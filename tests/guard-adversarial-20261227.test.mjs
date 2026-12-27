// Dec 27, 2026 local test-only hardening (Preview/local, no prod code
// change, billing stays OFF, no secret/env change): adversarial edges
// of the HTTP guard — exact cap boundary, multi-chunk streamed JSON,
// unicode byte counting, origin host confusion. Plain node, no network.
import assert from "node:assert/strict";
import { isSameOriginRequest, readJsonBodyCapped, readTextBodyCapped } from "../lib/http-guard.ts";

let passed = 0;
async function check(name, fn) { await fn(); passed++; console.log(`ok ${passed} - ${name}`); }
const req = (headers = {}, body) =>
  new Request("https://key-sentry-inky.vercel.app/api/vault", {
    method: "POST", headers: { host: "key-sentry-inky.vercel.app", ...headers }, body,
  });

await check("cap boundary: exactly at cap parses, one byte over is 413", async () => {
  const atCap = JSON.stringify({ t: "x".repeat(100) });
  assert.equal((await readJsonBodyCapped(req({}, atCap), atCap.length)).ok, true);
  const over = await readJsonBodyCapped(req({}, atCap), atCap.length - 1);
  assert.equal(over.ok, false); assert.equal(over.response.status, 413);
});

await check("multi-chunk streamed JSON reassembles; cap trips mid-stream", async () => {
  const enc = new TextEncoder();
  const stream = (parts) => new ReadableStream({
    start(c) { for (const p of parts) c.enqueue(enc.encode(p)); c.close(); },
  });
  const okReq = new Request("https://key-sentry-inky.vercel.app/api/vault", {
    method: "POST", headers: { host: "key-sentry-inky.vercel.app" },
    body: stream(['{"a":', '"split-', 'chunk"}']), duplex: "half",
  });
  const ok = await readJsonBodyCapped(okReq, 1024);
  assert.equal(ok.ok, true); assert.deepEqual(ok.body, { a: "split-chunk" });
  const bigReq = new Request("https://key-sentry-inky.vercel.app/api/vault", {
    method: "POST", headers: { host: "key-sentry-inky.vercel.app" },
    body: stream(["x".repeat(600), "y".repeat(600)]), duplex: "half",
  });
  const big = await readJsonBodyCapped(bigReq, 1024);
  assert.equal(big.ok, false); assert.equal(big.response.status, 413);
});

await check("cap counts UTF-8 bytes, not characters (JSON + raw text)", async () => {
  const body = JSON.stringify({ t: "é".repeat(100) });
  const r = await readJsonBodyCapped(req({}, body), body.length);
  assert.equal(r.ok, false); assert.equal(r.response.status, 413);
  const raw = await readTextBodyCapped(req({}, "é".repeat(100)), 100);
  assert.equal(raw.ok, false); assert.equal(raw.response.status, 413);
});

await check("origin host confusion: subdomain, suffix, port, userinfo refused", () => {
  for (const origin of [
    "https://evil.key-sentry-inky.vercel.app",
    "https://key-sentry-inky.vercel.app.evil.example",
    "https://key-sentry-inky.vercel.app:8443",
    "https://key-sentry-inky.vercel.app@evil.example",
  ]) assert.equal(isSameOriginRequest(req({ origin })), false, origin);
  assert.equal(isSameOriginRequest(req({ origin: "https://key-sentry-inky.vercel.app" })), true);
});

console.log(`guard-adversarial-20261227: ${passed} passed`);
