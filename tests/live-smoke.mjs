// Live smoke check for the deployed KeySentry app — QUALITY-BAR.md
// regression gate, live half.
//
//   node tests/live-smoke.mjs   (also via `npm run test:live`)
//
// Hits the production URL only (read-only GETs, no data written, no
// keys sent). Exits non-zero on any failed check. Requires network
// access to https://key-sentry-inky.vercel.app.
//
// Checks: homepage + /app return 200 and carry the expected content
// (free/no-account promise, score-policy wording, masked-key example).

const BASE = process.env.KEYSENTRY_URL ?? "https://key-sentry-inky.vercel.app";

let failures = 0;
function check(name, ok, detail = "") {
  console.log(`${ok ? "PASS" : "FAIL"} — ${name}${detail ? ` (${detail})` : ""}`);
  if (!ok) failures++;
}

async function fetchText(path) {
  const res = await fetch(`${BASE}${path}`, { redirect: "follow" });
  const text = await res.text();
  return { status: res.status, text };
}

const home = await fetchText("/");
check("homepage returns 200", home.status === 200, `HTTP ${home.status}`);
check("homepage promises free, no account, no card", /free, no account, no card/i.test(home.text));
check("homepage shows a masked-key example, never a full key", /sk-a…|never the full key/i.test(home.text));
check("homepage states the score is a screening number, not a verdict", /not a guarantee|best judgement|doesn't prove/i.test(home.text));

const app = await fetchText("/app");
check("scanner page /app returns 200", app.status === 200, `HTTP ${app.status}`);

if (failures > 0) {
  console.error(`LIVE SMOKE FAILED: ${failures} check(s) failed`);
  process.exit(1);
}
console.log("LIVE SMOKE OK");
