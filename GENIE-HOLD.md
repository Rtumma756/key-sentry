# Genie helper — BUILT (Talk only)

**Status (Nov 29, 2026): BUILT — Talk only, English only.** The
redesigned IndiaInvest Genie pattern (two modes, Type + Talk) was the
starting point, but the user then directed **Talk only in every app**
— no typing anywhere. KeySentry's Genie was built to that direction
from the start: there is no Type mode, no text input, no chips, no
persisted chat history at all.

## What was built

- Floating "Talk to Genie" button on the Scanner app (`/app` only —
  the landing page has no live scan data). Opening the panel starts a
  Talk session; End / close / idle auto-end ends it and discards the
  transcript.
- Voice: Gemini Live first (`gemini-4-live` primary, `gemini-3.8-live` seamless fallback, then TTS/browser, free tier, ephemeral
  token from `/api/genie-live-token` — `bidiGenerateContentSetup` +
  `fieldMask`, never `liveConnectConstraints`), browser voice
  (Web Speech, en-US) as fallback. No typing fallback: if no voice
  path works, the panel shows a plain notice naming the reason.
- Grounding: Live snapshot + `getScanSnapshot` function tool fed by
  this app's own data (scan results and totals, score policy 80+ /
  50–79 / under 50, plan caps, vault/audit/fingerprint/vibe/agent
  features, candidate savings estimate). Browser-voice fallback
  answers come from the same rule-based engine (`lib/genie.ts`).
  No LLM chat route — rule-based only.
- Talk is ephemeral: transcripts live in memory only, never in
  localStorage/sessionStorage or any persisted store; every session
  starts fresh. Verified by a scripted stubbed-Live Talk turn, End,
  reload, and a storage sweep.
- English only — no language toggle, no Telugu/Gujarati anywhere.
- Keys stay masked (prefix4) in every Genie answer and in the Live
  snapshot/tool; Genie never unmasks, tests, or vaults a key.
- Free-tier note in Talk when Live is configured, with Learn more.
- One robustness fix vs the IndiaInvest engine: a 5 s timeout on the
  AudioWorklet load — a hung worklet (seen in headless Chromium)
  falls through to the ScriptProcessor path instead of wedging Talk.

## KeySentry rule (user-confirmed Nov 29, 2026): ENGLISH ONLY

- English-only knowledge base. **No Telugu/Gujarati replies.**
- **No language toggle / switcher in the Genie panel.**
- English speech recognition (en-US) and English TTS only.
- Only IndiaInvest keeps all three languages (EN/TE/GU with
  auto-detection). KeySentry does not.

## Earlier attempt (removed, do not restore)

A first Genie implementation (lib/genie.ts + components/Genie.tsx,
based on IndiaInvest commit 6e3984e) was written Nov 29, 2026 and
then deleted in full before the UI-pass push, per the hold
instruction. No Genie code remains in this repo. Do not restore it
from memory — wait for the redesigned pattern.
