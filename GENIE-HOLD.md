# Genie helper — HELD (do not build yet)

**Status (Nov 29, 2026): HELD.** Do not add Genie to this app yet. The
user tested Genie on IndiaInvest and the verdict was "very bad"
(language toggle didn't switch anything; speech recognition bad).
A separate redesign of the IndiaInvest Genie is in progress (two clean
modes — Type: text only; Talk: call-like live conversation with
silence-based turn-taking, pause recognition while speaking, big End
button — plus a working language toggle). Only once that redesigned
Genie is pushed and live-verified will a new pattern (commit hash +
what changed) arrive — build KeySentry's Genie from THAT pattern, not
from the old commit 6e3984e.

## KeySentry rule (user-confirmed Nov 29, 2026): ENGLISH ONLY

- English-only knowledge base. **No Telugu/Gujarati replies.**
- **No language toggle / switcher in the Genie panel.**
- English speech recognition (en-IN) and English TTS only.
- Only IndiaInvest keeps all three languages (EN/TE/GU with
  auto-detection). KeySentry does not.

## Earlier attempt (removed, do not restore)

A first Genie implementation (lib/genie.ts + components/Genie.tsx,
based on IndiaInvest commit 6e3984e) was written Nov 29, 2026 and
then deleted in full before the UI-pass push, per the hold
instruction. No Genie code remains in this repo. Do not restore it
from memory — wait for the redesigned pattern.
