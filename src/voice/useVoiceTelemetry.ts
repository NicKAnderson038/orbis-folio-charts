/**
 * Voice telemetry hook (SPEC §9, §10, §13).
 *
 * Wraps the two halves of the Web Speech API this app uses:
 *   - `SpeechRecognition` / `webkitSpeechRecognition` for dictation;
 *   - `speechSynthesis` for the read-aloud readout.
 *
 * Online-only rule (SPEC §9): Android Chrome streams recognition audio to a server
 * recogniser, so dictation fails with a `network` error when offline. Voice input is
 * therefore **online-only**; manual entry is the offline path. Read aloud is local
 * synthesis and stays available offline when the device has a TTS voice.
 *
 * Contract: the hook never writes. It surfaces the transcript plus pre-fill values
 * (`ParseResult` from the pure parser) and leaves confirmation to validated inputs.
 *
 * Everything the gate can exercise without a browser is exported as a pure helper:
 * `isVoiceSupported`, `voiceAvailability`, `buildReadoutText`. The hook itself only
 * touches `window` inside effects and event handlers.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { ACCOUNT_TYPES } from "../types/portfolio";
import type { AccountType, AggregatedPosition } from "../types/portfolio";
import { formatShares } from "../lib/formatShares";
import { parseTranscript } from "./voiceParser";
import type { ParseResult, TickerHint } from "./voiceParser";

/* ------------------------------------------------------------------- types -- */

export type VoiceAvailability = "ready" | "offline" | "unsupported";

export type VoicePermission = "unknown" | "granted" | "denied";

export interface VoiceSupport {
  recognition: boolean;
  synthesis: boolean;
}

/** Tooltip copy required by SPEC §9 for offline/absent recognition. */
export const VOICE_OFFLINE_TOOLTIP = "Voice needs a connection";

export const READ_ALOUD_UNAVAILABLE_TOOLTIP = "Read aloud is not available on this device";

export const PERMISSION_DENIED_MESSAGE = "Microphone permission denied — manual entry still works";

/**
 * The slice of `globalThis` the voice code probes. Presence is all that matters
 * here, so the fields stay `unknown` and the hook narrows them on use.
 */
export interface VoiceScope {
  SpeechRecognition?: unknown;
  webkitSpeechRecognition?: unknown;
  speechSynthesis?: unknown;
  SpeechSynthesisUtterance?: unknown;
}

/* Minimal structural types for the vendor API. TypeScript 5.9 ships the speech
 * result types (`SpeechRecognitionResultList`, …) but not `SpeechRecognition`
 * itself, and lib.dom's `SpeechSynthesis` is too broad for a no-DOM test. */

export interface SpeechRecognitionAlternativeLike {
  readonly transcript: string;
  readonly confidence?: number;
}

export interface SpeechRecognitionResultLike {
  readonly isFinal: boolean;
  readonly length: number;
  [index: number]: SpeechRecognitionAlternativeLike;
}

export interface SpeechRecognitionResultListLike {
  readonly length: number;
  [index: number]: SpeechRecognitionResultLike;
}

export interface SpeechRecognitionEventLike {
  resultIndex: number;
  results: SpeechRecognitionResultListLike;
}

export interface SpeechRecognitionErrorEventLike {
  error: string;
  message?: string;
}

export interface SpeechRecognitionLike {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  maxAlternatives: number;
  start(): void;
  stop(): void;
  abort(): void;
  onstart: (() => void) | null;
  onend: (() => void) | null;
  onresult: ((event: SpeechRecognitionEventLike) => void) | null;
  onerror: ((event: SpeechRecognitionErrorEventLike) => void) | null;
}

export interface SpeechRecognitionConstructorLike {
  new (): SpeechRecognitionLike;
}

export interface SpeechSynthesisUtteranceLike {
  text: string;
  lang: string;
  rate: number;
  pitch: number;
  volume: number;
  onend: (() => void) | null;
  onerror: ((event: unknown) => void) | null;
}

export interface SpeechSynthesisUtteranceConstructorLike {
  new (text?: string): SpeechSynthesisUtteranceLike;
}

export interface SpeechSynthesisLike {
  speak(utterance: SpeechSynthesisUtteranceLike): void;
  cancel(): void;
}

export interface VoiceTelemetryOptions {
  /** BCP-47 tag passed to both the recogniser and the utterance. */
  lang?: string;
  /** Keep the recogniser open across pauses (`SpeechRecognition.continuous`). */
  continuous?: boolean;
  /** Known securities, for name matching inside the parser. */
  tickers?: readonly TickerHint[];
  /** Final transcript plus its pre-fill values. Never a write. */
  onResult?: (transcript: string, parsed: ParseResult) => void;
  /** Recognition failure with the raw API error code, for inline messaging. */
  onError?: (message: string, code: string) => void;
}

export interface VoiceTelemetry {
  /** 'ready' | 'offline' | 'unsupported' — drives the disabled state. */
  availability: VoiceAvailability;
  supported: VoiceSupport;
  online: boolean;
  isListening: boolean;
  isSpeaking: boolean;
  permission: VoicePermission;
  /** Last final transcript (the echo in the control bar). */
  transcript: string;
  /** Increments on every final result — two identical dictations both count. */
  resultCount: number;
  /** In-progress words, replaced by `transcript` once a result is final. */
  interimTranscript: string;
  error: string | null;
  dictate: () => void;
  stopListening: () => void;
  speak: (text: string) => void;
  cancelSpeech: () => void;
  toggleReadAloud: (text: string) => void;
}

/* ---------------------------------------------------------- runtime probes -- */

function getVoiceScope(): VoiceScope {
  if (typeof globalThis === "undefined") return {};
  return globalThis as unknown as VoiceScope;
}

function getRecognitionConstructor(
  scope: VoiceScope = getVoiceScope(),
): SpeechRecognitionConstructorLike | null {
  const ctor = scope.SpeechRecognition ?? scope.webkitSpeechRecognition;
  return typeof ctor === "function" ? (ctor as unknown as SpeechRecognitionConstructorLike) : null;
}

function getSpeechSynthesis(scope: VoiceScope = getVoiceScope()): SpeechSynthesisLike | null {
  const synthesis = scope.speechSynthesis;
  if (!synthesis) return null;
  const candidate = synthesis as SpeechSynthesisLike;
  return typeof candidate.speak === "function" ? candidate : null;
}

function getUtteranceConstructor(
  scope: VoiceScope = getVoiceScope(),
): SpeechSynthesisUtteranceConstructorLike | null {
  const ctor = scope.SpeechSynthesisUtterance;
  return typeof ctor === "function"
    ? (ctor as unknown as SpeechSynthesisUtteranceConstructorLike)
    : null;
}

function readOnline(): boolean {
  if (typeof navigator === "undefined") return false;
  return navigator.onLine !== false;
}

/* ------------------------------------------------------------ pure helpers -- */

/**
 * Which halves of the Web Speech API this scope exposes.
 *
 * `recognition` is true for either the unprefixed or the Android-Chrome
 * `webkit`-prefixed constructor. `synthesis` needs both the engine and the
 * utterance constructor, since one is useless without the other.
 */
export function isVoiceSupported(scope: VoiceScope = getVoiceScope()): VoiceSupport {
  return {
    recognition: getRecognitionConstructor(scope) !== null,
    synthesis: getSpeechSynthesis(scope) !== null && getUtteranceConstructor(scope) !== null,
  };
}

export interface VoiceAvailabilityInput {
  online: boolean;
  supported: VoiceSupport;
}

/**
 * Overall dictation readiness.
 *
 * Precedence is `unsupported` > `offline` > `ready`: a missing API cannot be
 * fixed by reconnecting, and both states share the same tooltip and disabled
 * mic button (SPEC §9), so the more permanent cause wins.
 */
export function voiceAvailability({
  online,
  supported,
}: VoiceAvailabilityInput): VoiceAvailability {
  if (!supported.recognition) return "unsupported";
  if (!online) return "offline";
  return "ready";
}

export interface ReadoutOptions {
  /** SPEC §16 open decision 2: blur dollar values, keep share counts spoken. */
  privacyMode?: boolean;
  /** Accounts currently included by the filter. Defaults to all three. */
  activeAccounts?: readonly AccountType[];
}

/* --------------------------------------------------------- readout format -- */

/** `12.5`, `3`, `0.25` — trailing zeros stripped, never exponent notation. */
function formatUsd(value: number): string {
  if (!Number.isFinite(value)) return "$0.00";
  const [whole, cents] = Math.abs(value).toFixed(2).split(".");
  const grouped = (whole ?? "0").replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  return `${value < 0 ? "-" : ""}$${grouped}.${cents ?? "00"}`;
}

function joinWords(words: readonly string[]): string {
  if (words.length === 0) return "";
  if (words.length === 1) return words[0]!;
  return `${words.slice(0, -1).join(", ")} and ${words[words.length - 1]}`;
}

/**
 * Speech-ready summary of the aggregated positions.
 *
 * Always includes ticker, share count and allocation percentage. Dollar values
 * (per position and the filtered total) are omitted entirely in privacy mode;
 * share counts stay, per SPEC §16 (dollars blurred, shares visible).
 *
 * `activeAccounts` both filters the lines (a position must hold shares in at
 * least one active account) and, when it is a subset, is announced so the
 * listener knows which accounts the numbers describe.
 */
export function buildReadoutText(
  positions: readonly AggregatedPosition[],
  { privacyMode = false, activeAccounts }: ReadoutOptions = {},
): string {
  const accounts: readonly AccountType[] =
    activeAccounts && activeAccounts.length > 0 ? activeAccounts : ACCOUNT_TYPES;

  const visible = positions.filter(
    (position) =>
      Number.isFinite(position.totalShares) &&
      position.totalShares > 0 &&
      accounts.some((account) => (position.accountBreakdown[account] ?? 0) > 0),
  );

  if (visible.length === 0) return "No positions to read aloud.";

  const sentences: string[] = [
    `Portfolio readout: ${visible.length} ${visible.length === 1 ? "position" : "positions"}.`,
  ];

  if (accounts.length < ACCOUNT_TYPES.length) {
    sentences.push(`Showing ${joinWords(accounts)}.`);
  }

  for (const position of visible) {
    const ticker = position.ticker.trim().toUpperCase();
    const name = position.name.trim();
    const head = name.length > 0 && name.toUpperCase() !== ticker ? `${ticker}, ${name}` : ticker;

    const facts = [
      `${formatShares(position.totalShares)} shares`,
      `${
        Number.isFinite(position.allocationPct) ? position.allocationPct.toFixed(2) : "0.00"
      } percent`,
    ];
    if (!privacyMode && Number.isFinite(position.marketValue)) {
      facts.push(`worth ${formatUsd(position.marketValue)}`);
    }

    sentences.push(`${head}. ${facts.join(", ")}.`);
  }

  if (privacyMode) {
    sentences.push("Dollar values hidden.");
  } else {
    const total = visible.reduce(
      (sum, position) => sum + (Number.isFinite(position.marketValue) ? position.marketValue : 0),
      0,
    );
    sentences.push(`Total value ${formatUsd(total)}.`);
  }

  return sentences.join(" ");
}

/* ------------------------------------------------------------------- hook -- */

const DEFAULT_LANG = "en-US";

/** Stable empty universe so the tickers effect does not re-run every render. */
const EMPTY_TICKERS: readonly TickerHint[] = [];

const ERROR_MESSAGES: Readonly<Record<string, string>> = {
  network: VOICE_OFFLINE_TOOLTIP,
  "no-speech": "No speech detected — try again or use manual entry",
  "audio-capture": "No microphone found — use manual entry",
  "not-allowed": PERMISSION_DENIED_MESSAGE,
  "service-not-allowed": PERMISSION_DENIED_MESSAGE,
};

function messageForRecogniserError(code: string): string {
  return ERROR_MESSAGES[code] ?? `Voice input failed (${code}) — use manual entry`;
}

export function useVoiceTelemetry(options: VoiceTelemetryOptions = {}): VoiceTelemetry {
  const { lang = DEFAULT_LANG, continuous = false } = options;
  const tickers = options.tickers ?? EMPTY_TICKERS;

  const [online, setOnline] = useState<boolean>(() => readOnline());
  const [isListening, setIsListening] = useState(false);
  const [isSpeaking, setIsSpeaking] = useState(false);
  const [permission, setPermission] = useState<VoicePermission>("unknown");
  const [transcript, setTranscript] = useState("");
  /** Monotonic count of final results, so an identical repeat is observable. */
  const [resultCount, setResultCount] = useState(0);
  const [interimTranscript, setInterimTranscript] = useState("");
  const [error, setError] = useState<string | null>(null);

  const supported = useMemo(() => isVoiceSupported(), []);

  const recognitionRef = useRef<SpeechRecognitionLike | null>(null);
  const utteranceRef = useRef<SpeechSynthesisUtteranceLike | null>(null);
  const langRef = useRef(lang);
  const continuousRef = useRef(continuous);
  const tickersRef = useRef(tickers);
  const onResultRef = useRef(options.onResult);
  const onErrorRef = useRef(options.onError);

  useEffect(() => {
    langRef.current = lang;
  }, [lang]);

  useEffect(() => {
    continuousRef.current = continuous;
  }, [continuous]);

  useEffect(() => {
    tickersRef.current = tickers;
  }, [tickers]);

  useEffect(() => {
    onResultRef.current = options.onResult;
  }, [options.onResult]);

  useEffect(() => {
    onErrorRef.current = options.onError;
  }, [options.onError]);

  // Online/offline toggles the dictation gate without a reload (SPEC §13).
  useEffect(() => {
    if (typeof window === "undefined") return;
    const sync = () => setOnline(readOnline());
    sync();
    window.addEventListener("online", sync);
    window.addEventListener("offline", sync);
    return () => {
      window.removeEventListener("online", sync);
      window.removeEventListener("offline", sync);
    };
  }, []);

  // Never leave the mic or the speaker running after unmount.
  useEffect(() => {
    return () => {
      recognitionRef.current?.abort();
      recognitionRef.current = null;
      getSpeechSynthesis()?.cancel();
    };
  }, []);

  const stopListening = useCallback(() => {
    recognitionRef.current?.stop();
  }, []);

  const dictate = useCallback(() => {
    if (isListening) {
      stopListening();
      return;
    }

    const Recognition = getRecognitionConstructor();
    if (!Recognition) {
      setError(VOICE_OFFLINE_TOOLTIP);
      return;
    }
    if (!readOnline()) {
      setOnline(false);
      setError(VOICE_OFFLINE_TOOLTIP);
      return;
    }

    recognitionRef.current?.abort();

    const recognition = new Recognition();
    recognition.lang = langRef.current;
    recognition.continuous = continuousRef.current;
    recognition.interimResults = true;
    recognition.maxAlternatives = 1;

    recognition.onstart = () => {
      if (recognitionRef.current !== recognition) return;
      setIsListening(true);
      setError(null);
      setPermission("granted");
    };

    recognition.onresult = (event) => {
      if (recognitionRef.current !== recognition) return;
      let finalText = "";
      let interim = "";
      for (let i = event.resultIndex; i < event.results.length; i += 1) {
        const result = event.results[i];
        if (!result) continue;
        const alternative = result[0];
        if (!alternative) continue;
        if (result.isFinal) finalText += alternative.transcript;
        else interim += alternative.transcript;
      }

      if (interim.trim()) setInterimTranscript(interim.trim());

      const text = finalText.trim();
      if (text) {
        setTranscript(text);
        setResultCount((count) => count + 1);
        setInterimTranscript("");
        onResultRef.current?.(text, parseTranscript(text, tickersRef.current));
      }
    };

    recognition.onerror = (event) => {
      if (recognitionRef.current !== recognition) return;
      const code = event.error || "unknown";
      if (code === "aborted") return;
      if (code === "not-allowed" || code === "service-not-allowed") {
        setPermission("denied");
      }
      const message = messageForRecogniserError(code);
      setError(message);
      onErrorRef.current?.(message, code);
    };

    recognition.onend = () => {
      if (recognitionRef.current !== recognition) return;
      setIsListening(false);
      setInterimTranscript("");
    };

    recognitionRef.current = recognition;
    try {
      recognition.start();
    } catch {
      setError("Voice input is already running");
    }
  }, [isListening, stopListening]);

  const cancelSpeech = useCallback(() => {
    getSpeechSynthesis()?.cancel();
    utteranceRef.current = null;
    setIsSpeaking(false);
  }, []);

  const speak = useCallback((text: string) => {
    const trimmed = text.trim();
    if (!trimmed) return;

    const synthesis = getSpeechSynthesis();
    const Utterance = getUtteranceConstructor();
    if (!synthesis || !Utterance) {
      setError(READ_ALOUD_UNAVAILABLE_TOOLTIP);
      return;
    }

    synthesis.cancel();
    const utterance = new Utterance(trimmed);
    utterance.lang = langRef.current;
    utterance.rate = 1;
    utterance.pitch = 1;
    utterance.volume = 1;
    // Held in a ref: Chrome can collect an unreferenced utterance and never fire `onend`.
    utteranceRef.current = utterance;
    // Both handlers bail unless this is still the active utterance: a cancelled
    // utterance fires `onend` later and would otherwise flip `isSpeaking` false
    // while a newer utterance is speaking.
    utterance.onend = () => {
      if (utteranceRef.current !== utterance) return;
      utteranceRef.current = null;
      setIsSpeaking(false);
    };
    utterance.onerror = (event) => {
      if (utteranceRef.current !== utterance) return;
      utteranceRef.current = null;
      setIsSpeaking(false);
      // `cancel()` fires this too; only a real failure deserves the tooltip.
      const code = (event as { error?: string } | null)?.error;
      if (code !== "interrupted" && code !== "canceled") setError(READ_ALOUD_UNAVAILABLE_TOOLTIP);
    };

    setIsSpeaking(true);
    setError(null);
    try {
      synthesis.speak(utterance);
    } catch {
      utteranceRef.current = null;
      setIsSpeaking(false);
      setError(READ_ALOUD_UNAVAILABLE_TOOLTIP);
    }
  }, []);

  const toggleReadAloud = useCallback(
    (text: string) => {
      if (isSpeaking) cancelSpeech();
      else speak(text);
    },
    [isSpeaking, cancelSpeech, speak],
  );

  const availability = voiceAvailability({ online, supported });

  return {
    availability,
    supported,
    online,
    isListening,
    isSpeaking,
    permission,
    transcript,
    resultCount,
    interimTranscript,
    error,
    dictate,
    stopListening,
    speak,
    cancelSpeech,
    toggleReadAloud,
  };
}
