import {
  PERMISSION_DENIED_MESSAGE,
  READ_ALOUD_UNAVAILABLE_TOOLTIP,
  VOICE_OFFLINE_TOOLTIP,
} from "../../voice/useVoiceTelemetry";
import type { VoiceTelemetry } from "../../voice/useVoiceTelemetry";

import styles from "./VoiceControlBar.module.css";

export interface VoiceControlBarProps {
  /** Return value of `useVoiceTelemetry()` — the bar is a pure view over it. */
  voice: VoiceTelemetry;
  /** Text the Read Aloud toggle speaks; normally `buildReadoutText(...)`. */
  readoutText?: string;
  className?: string;
}

const NOTHING_TO_READ = "Nothing to read aloud yet";
const PLACEHOLDER = "Say “add five shares of VOO in my Roth”";

function MicIcon() {
  return (
    <svg
      className={styles.micIcon}
      viewBox="0 0 24 24"
      fill="none"
      aria-hidden="true"
      focusable="false"
    >
      <path d="M12 3a3 3 0 0 0-3 3v6a3 3 0 0 0 6 0V6a3 3 0 0 0-3-3Z" fill="currentColor" />
      <path
        d="M5 11a7 7 0 0 0 14 0M12 18v3"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
      />
    </svg>
  );
}

/**
 * Voice dictation + read-aloud control bar (SPEC §10).
 *
 * Dictation is online-only (SPEC §9): offline or without the speech API the mic
 * button is disabled with the `Voice needs a connection` tooltip, and manual
 * entry stays available. Read aloud is local synthesis, so it is only gated on
 * the synthesis API — never on the network.
 */
export function VoiceControlBar({ voice, readoutText = "", className }: VoiceControlBarProps) {
  const unavailable = voice.availability !== "ready";
  const permissionDenied = voice.permission === "denied";

  const dictateDisabled = unavailable || permissionDenied;
  const dictateReason = unavailable
    ? VOICE_OFFLINE_TOOLTIP
    : permissionDenied
      ? PERMISSION_DENIED_MESSAGE
      : undefined;

  const hasReadout = readoutText.trim().length > 0;
  const readAloudDisabled = !voice.supported.synthesis || (!voice.isSpeaking && !hasReadout);
  const readAloudReason = !voice.supported.synthesis
    ? READ_ALOUD_UNAVAILABLE_TOOLTIP
    : !hasReadout && !voice.isSpeaking
      ? NOTHING_TO_READ
      : undefined;

  const dictateClass = voice.isListening
    ? `${styles.dictate} ${styles.dictateListening}`
    : styles.dictate;
  const readAloudClass = voice.isSpeaking
    ? `${styles.readAloud} ${styles.readAloudActive}`
    : styles.readAloud;

  return (
    <section
      className={[styles.bar, className].filter(Boolean).join(" ")}
      aria-label="Voice controls"
    >
      <div className={styles.controls}>
        <span className={styles.slot} title={dictateReason}>
          <button
            type="button"
            className={dictateClass}
            onClick={voice.dictate}
            disabled={dictateDisabled}
            aria-pressed={voice.isListening}
            aria-label={voice.isListening ? "Stop dictation" : "Start dictation"}
            title={dictateReason}
            data-state={unavailable ? voice.availability : voice.isListening ? "listening" : "idle"}
          >
            <MicIcon />
            <span>{voice.isListening ? "Listening" : "Dictate"}</span>
          </button>
        </span>

        <button
          type="button"
          className={readAloudClass}
          onClick={() => voice.toggleReadAloud(readoutText)}
          disabled={readAloudDisabled}
          aria-pressed={voice.isSpeaking}
          title={readAloudReason}
        >
          {voice.isSpeaking ? "Stop" : "Read Aloud"}
        </button>
      </div>

      <div className={styles.echo} aria-live="polite" aria-atomic="true">
        <span className={styles.echoLabel}>Transcript</span>
        {voice.interimTranscript ? (
          <span className={styles.interim}>{voice.interimTranscript}</span>
        ) : voice.transcript ? (
          <span className={styles.transcript}>{voice.transcript}</span>
        ) : (
          <span className={styles.placeholder}>{PLACEHOLDER}</span>
        )}
      </div>

      {voice.error ? (
        <p className={styles.error} role="status">
          {voice.error}
        </p>
      ) : dictateReason ? (
        <p className={styles.hint}>{dictateReason}</p>
      ) : null}
    </section>
  );
}
