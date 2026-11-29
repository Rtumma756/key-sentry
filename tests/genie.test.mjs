// Standalone tests for the Genie rule engine + Live grounding
// (lib/genie.ts) and the voice helpers (lib/voice.ts,
// lib/speakable.ts). Genie is TALK ONLY — these tests cover the
// browser-voice fallback answers and the Live snapshot/tool, which
// are the same grounding both voice paths use.
//
//   node tests/genie.test.mjs
//
// No test runner is configured for this project, so this file runs
// with plain node and uses node:assert (same pattern as
// tests/plans.test.mjs). No database, no network, no Stripe, no key.

import assert from "node:assert/strict";
import {
  answerQuestion,
  buildLiveSnapshot,
  buildLiveSystemInstruction,
  executeScanSnapshot,
  findProvider,
  LIVE_FREE_NOTE,
  SCORE_POLICY,
  SUGGESTIONS,
} from "../lib/genie.ts";
import { hasVoiceFor, pickVoice, rankVoices, speechLang } from "../lib/voice.ts";
import { toSpeakableChunks, toSpeakableText } from "../lib/speakable.ts";

let passed = 0;
function check(name, fn) {
  fn();
  passed++;
  console.log(`ok - ${name}`);
}

/** A realistic scan context: the demo scan's shape (16 findings). */
function demoCtx() {
  const providers = [
    "OpenAI", "OpenAI", "OpenAI",
    "Anthropic", "Anthropic",
    "Gemini", "Groq", "OpenRouter", "DeepSeek", "xAI",
    "Perplexity", "Hugging Face", "Replicate",
    "Mistral", "Together AI", "Cohere",
  ];
  const findings = providers.map((provider, i) => ({
    provider,
    credType: "api_key",
    severity: i < 10 ? "high" : "medium",
    // Masked only — the full value is deliberately NOT in the ctx.
    maskedKey: `${provider.slice(0, 4).toLowerCase()}…abcd`,
    source: i < 14 ? "pasted code" : "demo.py",
    lineNumber: i + 3,
  }));
  return {
    hasScan: true,
    sourceLabel: "pasted code",
    findings,
    metrics: {
      sourcesScanned: 1,
      linesScanned: 42,
      candidatesFound: 17,
      duplicatesRemoved: 1,
      scanTimeMs: 12,
    },
    planId: "free",
    planName: "Free",
    planLimits: { scansPerDay: 2, auditsPerDay: 2, fingerprints: 5, historyDays: 7 },
    scansUsedToday: 1,
    scansLimitToday: 2,
    auditsUsedToday: 0,
    auditsLimitToday: 2,
    candidateSavingsUsd: { conservative: 1200.5, expected: 5400, worstCase: 21000 },
  };
}

function emptyCtx() {
  return {
    hasScan: false,
    sourceLabel: "pasted code",
    findings: [],
    metrics: null,
    planId: "free",
    planName: "Free",
    planLimits: { scansPerDay: 2, auditsPerDay: 2, fingerprints: 5, historyDays: 7 },
    scansUsedToday: 0,
    scansLimitToday: 2,
    auditsUsedToday: 0,
    auditsLimitToday: 2,
    candidateSavingsUsd: null,
  };
}

// The one string no Genie answer may ever contain: a full key value.
// The ctx carries masked keys only, so any leak would be a bug here.
const SECRET_VALUE = "sk-proj-TESTFAKE-7f3a9c1e5b2d4a6f8e0c1a2b3d4e5f6a7b8";

check("scan summary: real live numbers (16 findings, 10 high, 17 candidates, 1 duplicate)", () => {
  const a = answerQuestion("What did my scan find?", demoCtx());
  assert.match(a, /16 unique leaked keys/);
  assert.match(a, /10 high severity/);
  assert.match(a, /17 candidates/);
  assert.match(a, /1 duplicate/);
  assert.match(a, /42 lines/);
  assert.match(a, /pasted code/);
  assert.match(a, /OpenAI 3/);
  assert.doesNotMatch(a, /TESTFAKE/);
  assert.doesNotMatch(a, new RegExp(SECRET_VALUE));
});

check("provider question: counts + masked keys only", () => {
  const a = answerQuestion("How many OpenAI keys?", demoCtx());
  assert.match(a, /3 OpenAI keys/);
  assert.match(a, /first 4 characters only/);
  assert.doesNotMatch(a, new RegExp(SECRET_VALUE));
  const b = answerQuestion("Any Mistral keys?", demoCtx());
  assert.match(b, /1 Mistral key/);
  const c = answerQuestion("Any Stripe keys?", demoCtx());
  // "Stripe" is not a known provider — falls to the fallback, never invents.
  assert.match(c, /I can help with how to use KeySentry/);
});

check("no scan yet: says so instead of inventing numbers", () => {
  const a = answerQuestion("What did my scan find?", emptyCtx());
  assert.match(a, /No scan has run yet/);
  assert.match(a, /Try the demo/);
  const b = answerQuestion("How many OpenAI keys?", emptyCtx());
  assert.match(b, /No scan has run yet/);
});

check("score policy: 80+ / 50-79 / under 50", () => {
  const a = answerQuestion("What does the score mean?", demoCtx());
  assert.match(a, /80\+ is a confirmed leak/);
  assert.match(a, /50–79 needs a human review/);
  assert.match(a, /under 50 is excluded/);
  assert.equal(SCORE_POLICY.includes("80+"), true);
});

check("plan limits: Free caps + today's counters + ladder", () => {
  const a = answerQuestion("What are my plan limits?", demoCtx());
  assert.match(a, /Free plan/);
  assert.match(a, /2 scans per day/);
  assert.match(a, /2 audits per day/);
  assert.match(a, /5 fingerprints/);
  assert.match(a, /7 days of audit history/);
  assert.match(a, /used 1 of 2 scans/);
  assert.match(a, /Maker \$19\/month/);
  assert.match(a, /Enterprise \(custom pricing\)/);
});

check("savings: candidate estimate labelled estimate, never verified loss", () => {
  const a = answerQuestion("How much could these keys cost me?", demoCtx());
  assert.match(a, /\$5,400 expected/);
  assert.match(a, /range \$1,200\.5 conservative to \$21,000 worst case/);
  assert.match(a, /not a verified loss/);
  assert.match(a, /owner-verified savings/);
  const b = answerQuestion("How much could these keys cost me?", emptyCtx());
  assert.match(b, /No scan has run yet/);
});

check("fix guidance: revoke first, git history, never test a stranger's key", () => {
  const a = answerQuestion("How do I fix a leaked key?", demoCtx());
  assert.match(a, /Revoke the key now/);
  assert.match(a, /git filter-repo/);
  const b = answerQuestion("Is my key safe?", demoCtx());
  assert.match(b, /never tests a key/);
  assert.match(b, /first 4 characters only/);
});

check("vault / fingerprints / vibe / audit / agents how-tos", () => {
  assert.match(answerQuestion("How does the vault work?", demoCtx()), /Store in vault/);
  assert.match(answerQuestion("How does the vault work?", demoCtx()), /never vault a key that is not yours/);
  assert.match(answerQuestion("What is a fingerprint?", demoCtx()), /5 fingerprints/);
  assert.match(answerQuestion("What is vibe scan?", demoCtx()), /2-scans-a-day cap/);
  assert.match(answerQuestion("How does the audit trail work?", demoCtx()), /7 days on Free/);
  assert.match(answerQuestion("What are agents?", demoCtx()), /Agent Identity/);
});

check("how to scan: client-side, demo, providers, Free cap", () => {
  const a = answerQuestion("How do I scan a repo?", demoCtx());
  assert.match(a, /never leaves your machine/);
  assert.match(a, /16 findings/);
  assert.match(a, /13 providers/);
  assert.match(a, /2 scans a day/);
});

check("greeting + fallback stay in scope and English-only", () => {
  const g = answerQuestion("Hello", demoCtx());
  assert.match(g, /Hello! I'm Genie/);
  const f = answerQuestion("What is the weather on Mars?", demoCtx());
  assert.match(f, /I can help with how to use KeySentry/);
  for (const a of [g, f, answerQuestion("What did my scan find?", demoCtx())]) {
    assert.doesNotMatch(a, /[\u0c00-\u0c7f\u0a80-\u0aff]/); // no Telugu/Gujarati script
  }
});

check("suggestions are all answerable spoken questions", () => {
  assert.equal(SUGGESTIONS.length, 5);
  for (const s of SUGGESTIONS) {
    const a = answerQuestion(s.q, demoCtx());
    assert.notEqual(a, "", s.id);
    assert.doesNotMatch(a, /I can help with how to use KeySentry/, s.id);
  }
});

check("findProvider: names a provider, null otherwise", () => {
  assert.equal(findProvider("how many openai keys"), "openai");
  assert.equal(findProvider("tell me about hugging face"), "hugging face");
  assert.equal(findProvider("what is the weather"), null);
});

check("live snapshot: real numbers, masked keys, score policy, no full values", () => {
  const s = buildLiveSnapshot(demoCtx());
  assert.match(s, /16 unique leaked keys/);
  assert.match(s, /10 high severity/);
  assert.match(s, /OpenAI 3/);
  assert.match(s, /Free \(free\)/);
  assert.match(s, /Scans used today: 1 of 2/);
  assert.match(s, /\$5,400 expected/);
  assert.match(s, /80\+ is a confirmed leak/);
  assert.doesNotMatch(s, new RegExp(SECRET_VALUE));
  const empty = buildLiveSnapshot(emptyCtx());
  assert.match(empty, /No scan has run yet/);
});

check("live system instruction: English, never invent, never unmask/test", () => {
  const inst = buildLiveSystemInstruction(buildLiveSnapshot(demoCtx()));
  assert.match(inst, /Reply in English/);
  assert.match(inst, /Never invent a count/);
  assert.match(inst, /Never reveal, guess, test, or store a full key/);
  assert.match(inst, /16 unique leaked keys/);
});

check("scan snapshot tool: provider filter + sections, masked only", () => {
  const out = executeScanSnapshot(demoCtx(), { provider: "openai" });
  assert.equal(out.providerCount, 3);
  assert.equal(out.providerFindings.length, 3);
  for (const f of out.providerFindings) {
    assert.equal("value" in f, false);
    assert.match(f.maskedKey, /…/);
  }
  const plan = executeScanSnapshot(demoCtx(), { include: ["plan"] });
  assert.equal(plan.planLimits.scansPerDay, 2);
  assert.equal(plan.scansUsedToday, 1);
  assert.equal(plan.totalFindings, undefined);
  const full = executeScanSnapshot(demoCtx(), {});
  assert.equal(full.totalFindings, 16);
  assert.equal(full.byProvider.OpenAI, 3);
  assert.equal(JSON.stringify(full).includes(SECRET_VALUE), false);
});

check("free-tier note: exact wording", () => {
  assert.equal(
    LIVE_FREE_NOTE,
    "Live voice runs on Gemini's free tier — Google may use audio to improve its products. A paid plan (about $0.84/month) keeps it private.",
  );
});

check("voice: English only, Natural first, en-US", () => {
  assert.equal(speechLang(), "en-US");
  const voices = [
    { name: "Samantha", lang: "en-US", default: true },
    { name: "Google US English", lang: "en-US", default: false },
    { name: "Microsoft Natasha Online (Natural) - English (Australia)", lang: "en-AU", default: false },
    { name: "Google हिन्दी", lang: "hi-IN", default: false },
  ];
  const ranked = rankVoices(voices);
  assert.equal(ranked.length, 3); // Hindi excluded
  assert.match(ranked[0].name, /Natural/);
  assert.equal(pickVoice(voices).name, ranked[0].name);
  assert.equal(hasVoiceFor(voices), true);
  assert.equal(hasVoiceFor([{ name: "Google हिन्दी", lang: "hi-IN", default: false }]), false);
  assert.equal(pickVoice([]), null);
});

check("speakable: dollars, percents, scores become words", () => {
  assert.equal(toSpeakableText("The estimate is $5,400."), "The estimate is five thousand four hundred dollars.");
  assert.equal(toSpeakableText("Score 80+ out of 100."), "Score eighty plus out of one hundred.");
  assert.equal(toSpeakableText("16 keys, 10 high severity."), "sixteen keys, ten high severity.");
  assert.match(toSpeakableText("Use the API key."), /A P I/);
  const chunks = toSpeakableChunks("First sentence. Second sentence! Third?");
  assert.equal(chunks.length, 3);
});

console.log(`\ngenie: ${passed} checks passed`);
