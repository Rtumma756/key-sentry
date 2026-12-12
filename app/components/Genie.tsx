"use client";

/**
 * KeySentry Genie — TALK ONLY (voice, no typing). English only.
 *
 * There is no Type mode: no text input, no typed messages, no
 * suggestion chips, no persisted chat history at all. Opening the
 * panel starts a Talk session; closing it (or End, or idle auto-end)
 * ends the session and discards everything said.
 *
 * TALK: a live call. Continuous recognition with interim results; the
 * user's turn ends on ~1.8s of silence after speech started, then
 * Genie answers out loud (the reply is also shown as text) and
 * listening resumes. While Genie speaks, recognition is PAUSED — it
 * never listens to its own voice. Chrome ends recognition on its own
 * (~60s / onend), so Talk auto-restarts listening while active.
 * Errors show a short friendly note and retry instead of dying
 * silently. One big "End" button stops everything and closes the
 * panel: cancels speech, aborts recognition, wipes the transcript.
 *
 * Talk voice is Gemini Live first (lib/genie-live.ts, free tier,
 * ephemeral token from /api/genie-live-token — the key never reaches
 * the browser), falling back to the Web Speech API when Live is not
 * set up, busy, or fails — and the panel always says which path is
 * active, in plain words. There is NO typing fallback: if no voice
 * path works, the panel shows a plain notice naming the reason.
 * Where the browser has no SpeechRecognition (e.g. iOS Safari), Talk
 * says so plainly. Real voice quality can only be confirmed on the
 * user's own phone.
 *
 * Grounding: the Live session is fed this app's own data — the
 * current scan's results, the score policy, plan caps, vault/audit
 * features — via the live snapshot plus the getScanSnapshot function
 * tool (lib/genie.ts). Browser-voice fallback answers come from the
 * same rule-based engine. No LLM chat route exists in this app.
 *
 * EPHEMERAL TALK (standing rule): Talk transcripts live in memory
 * only while the session runs and are discarded when it ends (End,
 * idle auto-end, or panel close) — they are NEVER written to
 * localStorage, sessionStorage, or any persisted store. Every Talk
 * session starts fresh with no prior conversation loaded.
 */
import { useEffect, useRef, useState } from "react";
import {
  answerQuestion,
  buildLiveSnapshot,
  buildLiveSystemInstruction,
  executeScanSnapshot,
  LIVE_FREE_NOTE,
  type GenieContext,
} from "@/lib/genie";
import { hasVoiceFor, pickVoice, speechLang } from "@/lib/voice";
import { toSpeakableChunks } from "@/lib/speakable";
import { playPcmAudio } from "@/lib/audio-playback";
import {
  GenieLiveSession,
  liveTools,
  type LiveFailureKind,
  type LiveVoiceState,
} from "@/lib/genie-live";

const MAX_MESSAGES = 50;
/** Silence after speech started that ends the user's turn in Talk mode. */
const SILENCE_MS = 1800;
/** Delay before restarting recognition after it ends on its own. */
const RESTART_MS = 400;
/** Consecutive recognition errors before auto-retry stops (tap the circle to retry). */
const MAX_AUTO_RETRIES = 3;

const TALK_NOTES = {
  micDenied:
    "Microphone access was denied — tap the circle to try again.",
  retry: "I didn't catch that — listening again…",
  unsupported:
    "This browser can't listen for voice here, so Talk can't start on this device.",
  cloudVoiceUnavailable:
    "No voice is available for English on this device right now, so this reply stays text-only.",
  fallbackNoKey:
    "Live voice isn't set up yet, so Talk is using your browser's voice instead.",
  fallbackRateLimited:
    "Live voice is busy right now (free-tier limit), so Talk is using your browser's voice instead.",
  fallbackFailed:
    "Live voice couldn't connect, so Talk is using your browser's voice instead.",
} as const;

type TalkNoteKey = keyof typeof TALK_NOTES;

interface Msg {
  id: number;
  role: "user" | "genie";
  text: string;
  /** Talk-mode turn: kept in memory only for the session, never
   * persisted — one person's Talk conversation must not be readable
   * by the next person who opens Genie on this device. */
  talk?: boolean;
}

interface RecognitionLike {
  lang: string;
  interimResults: boolean;
  continuous: boolean;
  maxAlternatives: number;
  onresult: ((e: SpeechRecognitionEventLike) => void) | null;
  onerror: ((e: { error: string }) => void) | null;
  onend: (() => void) | null;
  start: () => void;
  stop: () => void;
  abort: () => void;
}

interface SpeechRecognitionEventLike {
  resultIndex: number;
  results: ArrayLike<ArrayLike<{ transcript: string; isFinal: boolean }>>;
}

type RecognitionCtor = new () => RecognitionLike;

function getRecognitionCtor(): RecognitionCtor | null {
  if (typeof window === "undefined") return null;
  const w = window as unknown as {
    SpeechRecognition?: RecognitionCtor;
    webkitSpeechRecognition?: RecognitionCtor;
  };
  return w.SpeechRecognition ?? w.webkitSpeechRecognition ?? null;
}

/**
 * Voices load async — on iOS getVoices() is often empty on the first
 * call, so a reply must not conclude "no voice for this language"
 * until voiceschanged has had a chance to deliver the list.
 */
function getVoicesReady(): Promise<SpeechSynthesisVoice[]> {
  if (typeof window === "undefined" || !window.speechSynthesis) return Promise.resolve([]);
  const have = window.speechSynthesis.getVoices();
  if (have.length) return Promise.resolve(have);
  return new Promise((resolve) => {
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      window.speechSynthesis.removeEventListener("voiceschanged", onChange);
      resolve(window.speechSynthesis.getVoices());
    };
    const onChange = () => finish();
    window.speechSynthesis.addEventListener("voiceschanged", onChange);
    setTimeout(finish, 1500);
  });
}

function GenieLamp() {
  return (
    <svg width="22" height="22" viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <path
        d="M6 15c-1.5 0-2.5 1-2.5 2.2 0 .9.6 1.6 1.4 1.9C5.7 19.7 7 20 9 20h7.5c2.8 0 4.5-1.6 4.5-3.6 0-1.9-1.6-3.2-3.6-3.2-.3-2.3-1.6-4.3-3.5-5.4.3-.5.5-1.1.5-1.8 0-1.7-1.3-3-3-3s-3 1.3-3 3c0 .6.2 1.2.5 1.7C7.3 9.4 6.3 12 6 15Z"
        fill="currentColor"
      />
      <path d="M13.5 3.5c.8-.4 1.7-.6 2.5-.4M15.5 5.5c.6.3 1 .9 1.1 1.6" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
    </svg>
  );
}

/** Which voice path is actually talking right now. Shown in the Talk
 * screen in plain words, so the user always knows what he is talking
 * to: "live" = Gemini Live, "browser" = the device voice ("text" = no
 * path started yet, shown only while the session is connecting). */
type VoicePath = "live" | "browser" | "text";

export default function Genie({ ctx }: { ctx: GenieContext }) {
  const [open, setOpen] = useState(false);
  const [minimized, setMinimized] = useState(false);
  /** Talk turns for the CURRENT session only — in-memory, never
   * persisted. Talk is ephemeral: when the session ends (End button,
   * idle auto-end, mic-denied end, panel close, unmount) this list is
   * wiped, so a Talk conversation can never be read back by the next
   * person who opens Genie on this device. There is no persisted
   * Genie history at all in this app. */
  const [talkMessages, setTalkMessages] = useState<Msg[]>([]);
  const [thinking, setThinking] = useState(false);
  const [listening, setListening] = useState(false);
  const [speaking, setSpeaking] = useState(false);
  const [liveTranscript, setLiveTranscript] = useState("");
  const [talkUnsupported, setTalkUnsupported] = useState(false);
  const [talkNote, setTalkNote] = useState<TalkNoteKey | null>(null);
  const [micDenied, setMicDenied] = useState(false);
  const [voicePath, setVoicePath] = useState<VoicePath>("text");
  const [liveFreeExpanded, setLiveFreeExpanded] = useState(false);
  /** Live is configured (server key present), from a lightweight GET
   * on Talk entry that mints no token. The free-tier note shows
   * whenever this is true in Talk — even before mic permission is
   * granted, and even after a fallback to the browser voice. */
  const [liveConfigured, setLiveConfigured] = useState(false);

  const ctxRef = useRef(ctx);
  ctxRef.current = ctx;
  /** The panel is open, i.e. a Talk session is (or should be) live. */
  const openRef = useRef(false);
  const liveSessionRef = useRef<GenieLiveSession | null>(null);
  /** Which Talk engine is in use: "live" while a Live session is being
   * attempted or is running, "browser" after a Live fallback. The
   * mic-circle retry follows it — Live retries the Live session,
   * browser restarts recognition. */
  const talkEngineRef = useRef<"live" | "browser" | null>(null);
  /** Stop function for a cloud-TTS playback in progress. */
  const cloudAudioStopRef = useRef<(() => void) | null>(null);
  /** Accumulated Live transcripts for the current turn — flushed to the
   * chat as messages when the model finishes the turn (or on End). */
  const liveUserTextRef = useRef("");
  const liveModelTextRef = useRef("");
  /** Last snapshot pushed to the Live session, so scan refreshes only
   * push when the data actually changed. */
  const lastSnapshotRef = useRef("");
  const recognitionRef = useRef<RecognitionLike | null>(null);
  const utteranceRef = useRef<SpeechSynthesisUtterance | null>(null);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const speakTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const speakTokenRef = useRef(0);
  const silenceTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const restartTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const finalRef = useRef("");
  const interimRef = useRef("");
  const heardRef = useRef(false);
  const finalizingRef = useRef(false);
  const speakingRef = useRef(false);
  const micDeniedRef = useRef(false);
  const errCountRef = useRef(0);
  /** The no-voice / fallback note is sticky: it must survive the
   * listening resume that follows a text-only reply, and clear only on
   * the next finished turn, entering Talk, or End. (Without this,
   * startListening cleared it the moment it was set and the user never
   * saw it.) */
  const stickyNoteRef = useRef(false);
  const idRef = useRef(1);
  const messagesEndRef = useRef<HTMLDivElement | null>(null);

  // Warm the TTS voice list (client-only; keeps the server prerender
  // and the first client render in agreement).
  useEffect(() => {
    if (typeof window !== "undefined" && window.speechSynthesis) {
      window.speechSynthesis.getVoices();
      const onVoices = () => window.speechSynthesis.getVoices();
      window.speechSynthesis.addEventListener("voiceschanged", onVoices);
      return () => window.speechSynthesis.removeEventListener("voiceschanged", onVoices);
    }
    return undefined;
  }, []);

  // Scan data refreshed mid-conversation (Live Talk): push the new
  // snapshot into the session — only when the data actually changed,
  // so a re-render never spams the model.
  useEffect(() => {
    const live = liveSessionRef.current;
    if (!live || !openRef.current) return;
    const snapshot = buildLiveSnapshot(ctx);
    if (snapshot !== lastSnapshotRef.current) {
      lastSnapshotRef.current = snapshot;
      live.pushSnapshot(snapshot);
    }
  }, [ctx]);

  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: "smooth", block: "nearest" });
  }, [talkMessages, thinking, liveTranscript]);

  // Stop everything on unmount.
  useEffect(() => () => stopAll(), []); // eslint-disable-line react-hooks/exhaustive-deps

  /** Talk-only counterpart of a chat push: turns for the current Talk
   * session, kept in memory and wiped when the session ends. Never
   * persisted anywhere. */
  function pushTalkMsg(role: Msg["role"], text: string) {
    const id = idRef.current++;
    setTalkMessages((prev) => [
      ...prev.slice(-(MAX_MESSAGES - 1)),
      { id, role, text, talk: true },
    ]);
    return id;
  }

  /** Flush accumulated Live transcripts into the current Talk
   * session's in-memory list (user turn first, then Genie's spoken
   * reply) — so the user still sees what was said during the call.
   * In-memory only: never into any persisted store. The list is wiped
   * when the Talk session ends. No-op in browser Talk mode, where
   * turns already push messages directly. */
  function flushLiveTurn() {
    const user = liveUserTextRef.current.trim();
    const model = liveModelTextRef.current.trim();
    liveUserTextRef.current = "";
    liveModelTextRef.current = "";
    if (user) pushTalkMsg("user", user);
    if (model) pushTalkMsg("genie", model);
  }

  /** Cancel speech AND abort recognition, clear every voice timer. One tap ends all voice. */
  function stopAll() {
    // End of a Talk session: discard any un-flushed Live transcript
    // text and wipe the session's in-memory Talk turns. Talk is
    // ephemeral — nothing from it may survive into any persisted store
    // or be visible to the next person who opens Genie.
    liveUserTextRef.current = "";
    liveModelTextRef.current = "";
    setTalkMessages([]);
    liveSessionRef.current?.end();
    liveSessionRef.current = null;
    talkEngineRef.current = null;
    setVoicePath("text");
    setLiveFreeExpanded(false);
    cloudAudioStopRef.current?.();
    cloudAudioStopRef.current = null;
    setListening(false);
    setSpeaking(false);
    setMicDenied(false);
    micDeniedRef.current = false;
    setLiveTranscript("");
    setTalkNote(null);
    stickyNoteRef.current = false;
    finalRef.current = "";
    interimRef.current = "";
    heardRef.current = false;
    finalizingRef.current = false;
    speakingRef.current = false;
    errCountRef.current = 0;
    const rec = recognitionRef.current;
    recognitionRef.current = null;
    if (rec) {
      rec.onresult = null;
      rec.onerror = null;
      rec.onend = null;
      try {
        rec.abort();
      } catch {
        /* already stopped */
      }
    }
    utteranceRef.current = null;
    speakTokenRef.current++; // invalidate any in-flight chunk chain
    if (typeof window !== "undefined" && window.speechSynthesis) {
      try {
        window.speechSynthesis.cancel();
      } catch {
        /* ignore */
      }
    }
    for (const ref of [timerRef, speakTimerRef, silenceTimerRef, restartTimerRef]) {
      if (ref.current) {
        clearTimeout(ref.current);
        ref.current = null;
      }
    }
    setThinking(false);
  }

  function scheduleRestart(ms: number) {
    if (restartTimerRef.current) return;
    restartTimerRef.current = setTimeout(() => {
      restartTimerRef.current = null;
      startListening();
    }, ms);
  }

  /**
   * Cloud voice (Gemini TTS, server-side route /api/genie-tts): the
   * fallback when the device has no English voice. The key never
   * reaches the browser — the route returns audio only. If the cloud
   * voice is also unavailable (no key / 429), say so plainly and the
   * reply stays text-only. When a native voice DOES exist, this is
   * never called.
   */
  function speakViaCloud(text: string, onDone?: () => void, onNoVoice?: () => void) {
    const speakable = toSpeakableChunks(text).join(" ");
    fetch("/api/genie-tts", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text: speakable, lang: "en" }),
    })
      .then(async (res) => {
        if (!res.ok) throw new Error(`tts-${res.status}`);
        const data = (await res.json()) as { audio?: unknown; sampleRate?: unknown };
        if (typeof data?.audio !== "string" || !data.audio) throw new Error("tts-no-audio");
        setSpeaking(true);
        speakingRef.current = true;
        const stop = playPcmAudio(
          data.audio,
          typeof data.sampleRate === "number" ? data.sampleRate : 24000,
          () => {
            setSpeaking(false);
            speakingRef.current = false;
            cloudAudioStopRef.current = null;
            onDone?.();
          },
        );
        if (!stop) {
          setSpeaking(false);
          speakingRef.current = false;
          onDone?.();
          return;
        }
        cloudAudioStopRef.current = stop;
        if (typeof window !== "undefined") {
          (window as unknown as { __GENIE_CLOUD_TTS__?: unknown }).__GENIE_CLOUD_TTS__ = {
            played: true,
            lang: "en",
          };
        }
      })
      .catch(() => {
        stickyNoteRef.current = true;
        setTalkNote("cloudVoiceUnavailable");
        onNoVoice?.();
        onDone?.();
      });
  }

  /**
   * Speak a reply naturally: the written transcript keeps the full
   * answer, but the spoken version is first made speakable (numbers,
   * %, $ and acronyms expanded into words), then spoken sentence by
   * sentence as separate utterances with a short pause between them,
   * at a slightly slower rate (~0.9). The best English voice is picked
   * per utterance (Natural/Enhanced/Premium first). If the device has
   * no English voice at all, the cloud voice is tried first
   * (speakViaCloud — Gemini TTS, server-side); only if that is also
   * unavailable does the panel say so honestly and the reply stays
   * text-only. End/Stop invalidates the chunk token, so the chain
   * stops cleanly mid-reply.
   */
  function speak(text: string, onDone?: () => void, onNoVoice?: () => void) {
    if (typeof window === "undefined" || !window.speechSynthesis) {
      onDone?.();
      return;
    }
    try {
      window.speechSynthesis.cancel();
    } catch {
      /* ignore */
    }
    cloudAudioStopRef.current?.();
    cloudAudioStopRef.current = null;
    if (speakTimerRef.current) {
      clearTimeout(speakTimerRef.current);
      speakTimerRef.current = null;
    }
    const chunks = toSpeakableChunks(text);
    const token = ++speakTokenRef.current;
    // Voices may still be loading (on iOS getVoices() is often empty
    // at first) — wait for them before deciding the device has none.
    // If End/Stop lands while waiting, the token is stale and nothing speaks.
    void getVoicesReady().then((voices) => {
      if (token !== speakTokenRef.current) return; // stopped while waiting
      if (!hasVoiceFor(voices)) {
        // No native English voice — fall back to the cloud voice,
        // never fail silently.
        speakViaCloud(text, onDone, onNoVoice);
        return;
      }
      const rate = 0.9;
      let idx = 0;
      setSpeaking(true);
      speakingRef.current = true;
      const finish = () => {
        if (speakTimerRef.current) {
          clearTimeout(speakTimerRef.current);
          speakTimerRef.current = null;
        }
        setSpeaking(false);
        speakingRef.current = false;
        utteranceRef.current = null;
        onDone?.();
      };
      const speakNext = () => {
        if (token !== speakTokenRef.current) return; // stopped / superseded
        if (idx >= chunks.length) {
          finish();
          return;
        }
        const chunk = chunks[idx++];
        const utter = new SpeechSynthesisUtterance(chunk);
        utter.lang = speechLang();
        const voice = pickVoice(voices);
        if (voice) {
          try {
            utter.voice = voice;
          } catch {
            /* a foreign voice object (e.g. a test stub) is rejected — the
               utterance still speaks in the right language without it */
          }
        }
        utter.rate = rate;
        utter.pitch = 1;
        utteranceRef.current = utter;
        const startedAt = Date.now();
        let done = false;
        const next = () => {
          if (done) return;
          done = true;
          if (speakTimerRef.current) {
            clearTimeout(speakTimerRef.current);
            speakTimerRef.current = null;
          }
          // Short pause between sentences, then the next chunk.
          speakTimerRef.current = setTimeout(speakNext, 250);
        };
        // Safety timer: if the browser never fires onend (headless, or no
        // voice installed), move on after an estimated duration instead of
        // hanging the Talk loop. An onend/onerror within half a second of
        // starting is ignored as spurious.
        const estimateMs = Math.min(30000, Math.max(2000, (chunk.length / 12) * 1000));
        speakTimerRef.current = setTimeout(next, estimateMs);
        utter.onend = () => {
          if (Date.now() - startedAt < 500) return;
          next();
        };
        utter.onerror = () => {
          if (Date.now() - startedAt < 500) return;
          next();
        };
        try {
          window.speechSynthesis.speak(utter);
        } catch {
          next();
        }
      };
      speakNext();
    });
  }

  /** Browser-voice Talk: answer a heard question from the rule-based
   * engine (same grounding as the Live snapshot) and speak the reply. */
  function answer(text: string) {
    const currentCtx = ctxRef.current;
    setThinking(true);
    timerRef.current = setTimeout(() => {
      const reply = answerQuestion(text, currentCtx);
      setThinking(false);
      finalizingRef.current = false;
      setTalkNote(null); // any stale voice note is done once the reply lands
      pushTalkMsg("genie", reply);
      speak(reply, () => {
        // Talk loop: once the reply finishes, listen for the next turn.
        if (openRef.current) startListening();
      });
    }, 450);
  }

  /** Start one listening pass in Talk mode. Recognition is paused while Genie speaks. */
  function startListening() {
    if (!openRef.current) return;
    if (recognitionRef.current) return;
    if (micDeniedRef.current) return;
    const Ctor = getRecognitionCtor();
    if (!Ctor) {
      // No voice path works on this device (Live already failed or
      // was unavailable, and the browser cannot listen either) — say
      // so plainly. There is no typing fallback.
      setTalkUnsupported(true);
      setTalkNote("unsupported");
      return;
    }
    const rec: RecognitionLike = new Ctor();
    rec.lang = speechLang();
    rec.interimResults = true;
    rec.continuous = true;
    rec.maxAlternatives = 1;
    recognitionRef.current = rec;
    setListening(true);
    // A sticky note (no voice / fallback) survives the resume; a
    // transient note (e.g. the retry note) clears once listening is
    // live again.
    if (!stickyNoteRef.current) setTalkNote(null);
    rec.onresult = (e) => {
      let newFinal = "";
      let newInterim = "";
      for (let i = e.resultIndex; i < e.results.length; i++) {
        const r = e.results[i];
        const transcript = r[0]?.transcript ?? "";
        if (!transcript) continue;
        if (r[0]?.isFinal) newFinal += transcript;
        else newInterim += transcript;
      }
      if (newFinal) {
        finalRef.current = (finalRef.current + " " + newFinal).trim();
        errCountRef.current = 0;
      }
      if (newInterim) interimRef.current = newInterim;
      if (newFinal || newInterim) {
        heardRef.current = true;
        errCountRef.current = 0;
        setLiveTranscript((finalRef.current + " " + interimRef.current).trim());
        // Reset the silence clock on every bit of speech — the turn ends
        // only after SILENCE_MS with nothing heard.
        if (silenceTimerRef.current) clearTimeout(silenceTimerRef.current);
        silenceTimerRef.current = setTimeout(finalizeTurn, SILENCE_MS);
      }
    };
    rec.onerror = (e) => {
      recognitionRef.current = null;
      setListening(false);
      if (e.error === "aborted") return; // our own Stop/End — stay silent
      if (e.error === "not-allowed" || e.error === "service-not-allowed") {
        micDeniedRef.current = true;
        setMicDenied(true);
        // A sticky fallback notice (Live failed, Talk is on the browser
        // voice) must survive: the status line already says the mic is
        // denied, and wiping the note would hide why Talk fell back.
        if (!stickyNoteRef.current) setTalkNote("micDenied");
        return;
      }
      // no-speech / network / audio-capture: keep Talk alive, retry.
      errCountRef.current += 1;
      setTalkNote("retry");
      if (openRef.current && errCountRef.current < MAX_AUTO_RETRIES) {
        scheduleRestart(1000);
      }
    };
    rec.onend = () => {
      recognitionRef.current = null;
      setListening(false);
      // Chrome ends recognition on its own — restart while Talk is active,
      // unless we are mid-turn (speaking) or finalizing a turn.
      if (
        openRef.current &&
        !speakingRef.current &&
        !finalizingRef.current &&
        !micDeniedRef.current
      ) {
        scheduleRestart(RESTART_MS);
      }
    };
    try {
      rec.start();
    } catch {
      recognitionRef.current = null;
      setListening(false);
      setTalkNote("retry");
      if (openRef.current && errCountRef.current < MAX_AUTO_RETRIES) {
        scheduleRestart(1000);
      }
    }
  }

  /** Silence ended the user's turn: send what was heard to Genie. */
  function finalizeTurn() {
    if (silenceTimerRef.current) {
      clearTimeout(silenceTimerRef.current);
      silenceTimerRef.current = null;
    }
    const q = (finalRef.current + " " + interimRef.current).trim();
    finalRef.current = "";
    interimRef.current = "";
    heardRef.current = false;
    setLiveTranscript("");
    setTalkNote(null); // a finished turn clears any stale voice note
    stickyNoteRef.current = false;
    if (!q) {
      // Silence with no speech: just keep listening.
      if (openRef.current && !speakingRef.current) startListening();
      return;
    }
    if (!openRef.current) return;
    finalizingRef.current = true;
    // Stop recognition before Genie speaks — it must not hear its own voice.
    const rec = recognitionRef.current;
    recognitionRef.current = null;
    if (rec) {
      rec.onresult = null;
      rec.onerror = null;
      rec.onend = null;
      try {
        rec.abort();
      } catch {
        /* ignore */
      }
    }
    setListening(false);
    pushTalkMsg("user", q);
    answer(q);
  }

  /** Mint a Live token from the server route. The engine maps the
   * machine-readable error to its failure kinds. The key never
   * reaches the browser — the route returns a token only. */
  async function fetchLiveToken(
    model: string,
  ): Promise<{ token?: string; error?: string }> {
    try {
      const res = await fetch("/api/genie-live-token", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ model }),
      });
      if (!res.ok) {
        if (res.status === 503) return { error: "no-key" };
        if (res.status === 429) return { error: "rate-limited" };
        return { error: "unavailable" };
      }
      const data = (await res.json()) as { token?: unknown; model?: unknown };
      // Token lock (client side): only use a token the server locked
      // to exactly the model this session is about to connect with.
      if (typeof data?.token !== "string" || !data.token || data.model !== model)
        return { error: "unavailable" };
      return { token: data.token };
    } catch {
      return { error: "unavailable" };
    }
  }

  /** Live session failed (or the key isn't set up): say so plainly and
   * fall back to the browser voice — never a silent downgrade. If the
   * browser can't listen either, Talk says that instead. There is no
   * typing fallback. */
  function handleLiveFailure(kind: LiveFailureKind) {
    liveSessionRef.current = null;
    if (kind === "mic-denied") {
      micDeniedRef.current = true;
      setMicDenied(true);
      // Keep a sticky fallback notice if one is showing — the status
      // line already says the mic is denied.
      if (!stickyNoteRef.current) setTalkNote("micDenied");
      return; // talkEngineRef stays "live" — the circle retries Live
    }
    if (kind === "unsupported") {
      talkEngineRef.current = null;
      setTalkUnsupported(true);
      setTalkNote("unsupported");
      return;
    }
    talkEngineRef.current = "browser";
    setVoicePath("browser");
    const noteKey: TalkNoteKey =
      kind === "no-key"
        ? "fallbackNoKey"
        : kind === "rate-limited"
          ? "fallbackRateLimited"
          : "fallbackFailed";
    // The fallback notice must survive startListening() below (which
    // clears transient notes) — like the no-voice note, it is sticky
    // until the next finished turn. Without this the user never sees
    // why Talk is on the browser voice.
    stickyNoteRef.current = true;
    setTalkNote(noteKey);
    if (getRecognitionCtor()) {
      startListening();
    } else {
      setTalkUnsupported(true);
      setTalkNote("unsupported");
    }
  }

  /** Start a Gemini Live Talk session. Failures surface through
   * onFailure -> handleLiveFailure (plain-language fallback). */
  function startLiveTalk() {
    talkEngineRef.current = "live";
    setVoicePath("live");
    const snapshot = buildLiveSnapshot(ctxRef.current);
    lastSnapshotRef.current = snapshot;
    const session = new GenieLiveSession({
      fetchToken: fetchLiveToken,
      systemInstruction: buildLiveSystemInstruction(snapshot),
      tools: liveTools(),
      onToolCall: async (name, args) => {
        if (name !== "getScanSnapshot") return { error: "unknown_tool" };
        return executeScanSnapshot(ctxRef.current, args);
      },
      callbacks: {
        onState: (s: LiveVoiceState) => {
          if (s === "listening") {
            setListening(true);
            setSpeaking(false);
          } else if (s === "speaking") {
            setSpeaking(true);
            setListening(false);
          } else {
            setListening(false);
            setSpeaking(false);
          }
        },
        onUserTranscript: (text) => {
          liveUserTextRef.current = text;
          setLiveTranscript(text);
        },
        onModelTranscript: (text) => {
          liveModelTextRef.current = text;
        },
        onTurnComplete: (userText, modelText) => {
          // The turn is done: the accumulated transcripts become chat
          // messages (user first, then Genie's spoken reply).
          liveUserTextRef.current = userText;
          liveModelTextRef.current = modelText;
          setLiveTranscript("");
          setTalkNote(null);
          flushLiveTurn();
        },
        onFailure: (kind) => {
          if (!openRef.current) return;
          handleLiveFailure(kind);
        },
        onIdleEnd: () => {
          // ~60 s of silence: the session ended itself. Return to the
          // app — an open mic bills input, so staying in Talk is not
          // an option. The transcript is discarded with the session.
          closePanel();
        },
      },
    });
    liveSessionRef.current = session;
    void session.start();
  }

  /** Open the panel = start a Talk session. Every Talk session starts
   * fresh: no trace of any earlier Talk session is ever shown (the
   * list is wiped on session end too). */
  function openPanel() {
    openRef.current = true;
    setOpen(true);
    setMinimized(false);
    setTalkNote(null);
    stickyNoteRef.current = false;
    setTalkUnsupported(false);
    micDeniedRef.current = false;
    setMicDenied(false);
    errCountRef.current = 0;
    liveUserTextRef.current = "";
    liveModelTextRef.current = "";
    setLiveTranscript("");
    setTalkMessages([]);
    // Lightweight configured check (GET mints no token): the free-tier
    // note shows whenever Live is configured, even before the mic is
    // granted — a mic-denied browser must still see the Live path.
    setLiveConfigured(false);
    fetch("/api/genie-live-token", { method: "GET" })
      .then((r) => r.json())
      .then((d) => {
        if (openRef.current)
          setLiveConfigured((d as { configured?: unknown }).configured === true);
      })
      .catch(() => undefined);
    // Live first (Gemini, free tier). If the key isn't set up, the
    // free tier is busy, or the session fails, Talk falls back to the
    // browser voice and says so plainly — never a silent downgrade.
    startLiveTalk();
  }

  /** End the Talk session and close the panel. The transcript is
   * discarded — Talk is ephemeral. */
  function closePanel() {
    openRef.current = false;
    stopAll();
    setOpen(false);
  }

  const talkNoteText = talkNote ? TALK_NOTES[talkNote] : "";
  // When the mic is denied, the status must say so — it used to keep
  // saying "Listening…" while the note said otherwise.
  const talkStatus = talkUnsupported
    ? talkNoteText
    : micDenied
      ? "Microphone denied — tap the circle to retry"
      : thinking
        ? "Thinking…"
        : speaking
          ? "Genie is speaking…"
          : "Listening…";

  return (
    <>
      {!open && (
        <button
          type="button"
          className="genie-fab no-print"
          onClick={openPanel}
          aria-label="Talk to Genie"
          data-testid="genie-fab"
        >
          <GenieLamp />
          <span>Talk to Genie</span>
        </button>
      )}

      {open && (
        <section
          className={`genie-panel no-print ${minimized ? "genie-minimized" : ""}`}
          role="dialog"
          aria-label="Genie voice helper"
          data-testid="genie-panel"
        >
          <div className="genie-header">
            <span className="genie-header-title">
              <GenieLamp /> Genie
              <span className="genie-talk-badge">Talk</span>
            </span>
            <span className="genie-header-actions">
              <button
                type="button"
                className="genie-btn genie-btn-ghost"
                onClick={() => setMinimized((m) => !m)}
                aria-label="Minimize Genie"
                data-testid="genie-minimize"
              >
                {minimized ? "▢" : "—"}
              </button>
              <button
                type="button"
                className="genie-btn genie-btn-ghost"
                onClick={closePanel}
                aria-label="Close Genie"
                data-testid="genie-close"
              >
                ✕
              </button>
            </span>
          </div>

          {!minimized && (
            <>
              <div className="genie-talk-status" data-testid="genie-talk-status">
                <div className="genie-voice-path" data-testid="genie-voice-path">
                  {voicePath === "live"
                    ? "Live voice (Gemini)"
                    : voicePath === "browser"
                      ? "Browser voice"
                      : "Starting voice…"}
                </div>
                {liveConfigured && (
                  <div className="genie-live-note" data-testid="genie-live-free-note">
                    {LIVE_FREE_NOTE}{" "}
                    <button
                      type="button"
                      className="genie-live-more"
                      onClick={() => setLiveFreeExpanded((v) => !v)}
                      aria-expanded={liveFreeExpanded}
                      data-testid="genie-live-free-more"
                    >
                      Learn more
                    </button>
                    {liveFreeExpanded && (
                      <div className="genie-live-details">
                        The live voice session uses a short-lived token minted by this app&apos;s
                        server — the Gemini API key never reaches your browser. Talk conversations
                        are not saved: when the call ends, the transcript is discarded.
                      </div>
                    )}
                  </div>
                )}
                <button
                  type="button"
                  className={`genie-listen-circle ${listening ? "genie-listening-on" : speaking ? "genie-speaking-on" : micDenied ? "genie-mic-denied" : ""}`}
                  onClick={() => {
                    if (speaking) return;
                    if (micDeniedRef.current) {
                      // Tapping the circle retries the mic: clear the
                      // denied flag and start listening again. If the
                      // browser still refuses, onerror fires and the
                      // state comes back with its note. In Live mode
                      // the retry re-starts the Live session; after a
                      // Live fallback it restarts browser recognition.
                      micDeniedRef.current = false;
                      setMicDenied(false);
                      errCountRef.current = 0;
                      if (talkEngineRef.current === "live") {
                        startLiveTalk();
                      } else {
                        startListening();
                      }
                      return;
                    }
                    if (talkEngineRef.current === "live") {
                      if (!liveSessionRef.current) startLiveTalk();
                      return;
                    }
                    if (!listening) startListening();
                  }}
                  aria-label={talkStatus}
                  data-testid="genie-listen-circle"
                >
                  🎙️
                </button>
                <div className="genie-talk-state">{talkStatus}</div>
                <div className="genie-transcript" data-testid="genie-transcript">
                  {liveTranscript ? `“${liveTranscript}”` : " "}
                </div>
                {talkNoteText && !talkUnsupported && (
                  <div className="genie-talk-note" data-testid="genie-talk-note">
                    {talkNoteText}
                  </div>
                )}
                {talkUnsupported && (
                  <div className="genie-talk-note" data-testid="genie-talk-note">
                    {talkNoteText || "Talk can't start on this device — no voice path is available."}
                  </div>
                )}
              </div>

              <div className="genie-messages" data-testid="genie-messages">
                {talkMessages.length === 0 && !liveTranscript && !thinking && (
                  <div className="genie-hint">
                    Talk to Genie about your scan, your plan, or how to fix a leaked key — for
                    example, “What did my scan find?”
                  </div>
                )}
                {talkMessages.map((m) => (
                  <div key={m.id} className={`genie-msg ${m.role === "user" ? "genie-msg-user" : "genie-msg-genie"}`}>
                    <div className="genie-msg-text">{m.text}</div>
                  </div>
                ))}
                {thinking && (
                  <div className="genie-msg genie-msg-genie" data-testid="genie-thinking">
                    <div className="genie-msg-text">
                      <span className="genie-dots">
                        <span>.</span>
                        <span>.</span>
                        <span>.</span>
                      </span>{" "}
                      Thinking…
                    </div>
                  </div>
                )}
                <div ref={messagesEndRef} />
              </div>

              <button
                type="button"
                className="genie-btn genie-end"
                onClick={closePanel}
                data-testid="genie-end"
              >
                ■ End
              </button>
            </>
          )}
        </section>
      )}
    </>
  );
}
