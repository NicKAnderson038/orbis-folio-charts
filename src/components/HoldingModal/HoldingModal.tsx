import { useEffect, useId, useMemo, useRef, useState } from "react";
import { formatShares } from "../../lib/formatShares";
import type { ChangeEvent, FormEvent, ReactNode } from "react";

import type { HoldingFormValues } from "../../schemas/portfolioSchema";
import { ACCOUNT_TYPES } from "../../types/portfolio";
import type { AccountType } from "../../types/portfolio";
import { PERMISSION_DENIED_MESSAGE, VOICE_OFFLINE_TOOLTIP } from "../../voice/useVoiceTelemetry";
import type { VoiceTelemetry } from "../../voice/useVoiceTelemetry";
import { parseTranscript } from "../../voice/voiceParser";
import type { ParsedItem, TickerHint } from "../../voice/voiceParser";
import {
  applyParsedToField,
  applySharesMode,
  blurHoldingField,
  initialHoldingForm,
  updateHoldingField,
  validateHoldingForm,
} from "./holdingForm";
import type { HoldingFormDefaults, HoldingFormField, HoldingFormState } from "./holdingForm";

import styles from "./HoldingModal.module.css";

export interface HoldingModalProps {
  /** The modal is mounted only while `open`; state is re-seeded each open. */
  open: boolean;
  /**
   * Voice parser output (SPEC §9). Pre-fill only — nothing is committed until
   * the user saves, and every field stays editable.
   */
  parsed?: ParsedItem | null;
  defaults?: HoldingFormDefaults;
  /**
   * Current shares for account + ticker, used solely to preview the result of
   * add mode. Omit and the preview line is hidden.
   */
  existingShares?: (account: AccountType, ticker: string) => number | null;
  /** Shared dictation instance from `useVoiceTelemetry()` — enables field mics. */
  voice?: VoiceTelemetry;
  /** Known securities, so a spoken name resolves to a ticker. */
  voiceTickers?: readonly TickerHint[];
  title?: string;
  submitLabel?: string;
  onCancel: () => void;
  onSubmit: (values: HoldingFormValues) => void;
}

const ACCOUNT_LABELS: Readonly<Record<AccountType, string>> = {
  taxable: "Taxable",
  roth: "Roth IRA",
  traditional: "Traditional IRA",
};

const MODE_LABELS = {
  set: "Set",
  add: "Add",
} as const;

function MicIcon() {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      aria-hidden="true"
      focusable="false"
      className={styles.micIcon}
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

interface FieldProps {
  id: string;
  field: HoldingFormField;
  label: string;
  value: string;
  error?: string;
  hint?: ReactNode;
  placeholder?: string;
  inputMode?: "text" | "decimal" | "numeric";
  autoCapitalize?: "none" | "characters" | "words";
  maxLength?: number;
  numeric?: boolean;
  mic?: ReactNode;
  onChange: (field: HoldingFormField, value: string) => void;
  onBlur: (field: HoldingFormField) => void;
}

function TextField({
  id,
  field,
  label,
  value,
  error,
  hint,
  placeholder,
  inputMode = "text",
  autoCapitalize,
  maxLength,
  numeric = false,
  mic,
  onChange,
  onBlur,
}: FieldProps) {
  const errorId = `${id}-error`;
  const inputClass = [styles.input, numeric ? "numeric" : "", error ? styles.inputInvalid : ""]
    .filter(Boolean)
    .join(" ");

  return (
    <div className={styles.field}>
      <label className={styles.label} htmlFor={id}>
        {label}
      </label>
      <div className={styles.inputRow}>
        <input
          id={id}
          className={inputClass}
          type="text"
          inputMode={inputMode}
          autoCapitalize={autoCapitalize}
          autoComplete="off"
          autoCorrect="off"
          spellCheck={false}
          maxLength={maxLength}
          placeholder={placeholder}
          value={value}
          aria-invalid={error ? true : undefined}
          aria-describedby={error ? errorId : undefined}
          onChange={(event: ChangeEvent<HTMLInputElement>) => onChange(field, event.target.value)}
          onBlur={() => onBlur(field)}
        />
        {mic}
      </div>
      {error ? (
        <p className={styles.error} id={errorId} role="alert">
          {error}
        </p>
      ) : hint ? (
        <p className={styles.hint}>{hint}</p>
      ) : null}
    </div>
  );
}

/**
 * Single-holding editor (SPEC §5, §10).
 *
 * Validation follows §5: on blur and on submit, with a field's message cleared
 * the instant that field changes. Errors are inline and never block typing —
 * every input is a plain text field whose value is coerced by the schema at
 * validation time. Voice output arrives as pre-fill only.
 */
export function HoldingModal({
  open,
  parsed = null,
  defaults,
  existingShares,
  voice,
  voiceTickers,
  title = "Add Holding",
  submitLabel = "Save",
  onCancel,
  onSubmit,
}: HoldingModalProps) {
  const idPrefix = useId();
  const [form, setForm] = useState<HoldingFormState>(() => initialHoldingForm(parsed, defaults));
  const [dictatingField, setDictatingField] = useState<HoldingFormField | null>(null);

  const panelRef = useRef<HTMLDivElement>(null);
  const firstFieldRef = useRef<HTMLSelectElement>(null);
  const lastResultCountRef = useRef<number | null>(null);
  const dictationStartedRef = useRef(false);
  const wasOpen = useRef(false);

  const defaultAccount = defaults?.account;
  const defaultMode = defaults?.mode;

  // Re-seed on the closed → open transition so a second dictation never
  // inherits the first one's edits, while a parent that re-creates the parsed
  // object on every render cannot wipe what the user is typing.
  useEffect(() => {
    if (open && !wasOpen.current) {
      setForm(initialHoldingForm(parsed, { account: defaultAccount, mode: defaultMode }));
      setDictatingField(null);
      lastResultCountRef.current = null;
      dictationStartedRef.current = false;
    }
    wasOpen.current = open;
  }, [open, parsed, defaultAccount, defaultMode]);

  useEffect(() => {
    if (!open) return;
    const frame = requestAnimationFrame(() => firstFieldRef.current?.focus());
    return () => cancelAnimationFrame(frame);
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") onCancel();
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [open, onCancel]);

  const handleChange = (field: HoldingFormField, value: string) => {
    setForm((current) => updateHoldingField(current, field, value));
    if (dictatingField === field) setDictatingField(null);
  };

  const handleBlur = (field: HoldingFormField) => {
    setForm((current) => blurHoldingField(current, field));
  };

  // A field mic dictates into exactly one field: the transcript is parsed when
  // recognition stops and only that field is filled — never a write.
  useEffect(() => {
    if (!open || dictatingField === null || !voice) return;
    if (voice.isListening) {
      dictationStartedRef.current = true;
      return;
    }
    // The click has not turned into a live recogniser yet (start is async).
    if (!dictationStartedRef.current) return;

    dictationStartedRef.current = false;
    const transcript = voice.transcript.trim();
    // The counter, not the text: dictating "VOO" twice must fill twice, and the
    // transcript state does not change on a repeat.
    if (transcript && lastResultCountRef.current !== voice.resultCount) {
      lastResultCountRef.current = voice.resultCount;
      const [item] = parseTranscript(transcript, voiceTickers ?? []).items;
      if (item) {
        setForm((current) => applyParsedToField(current, dictatingField, item));
      }
    }
    // The attempt is over whether or not it produced words, so a later
    // dictation can never land in this field by accident.
    setDictatingField(null);
  }, [open, dictatingField, voice, voiceTickers, voice?.resultCount]);

  const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const result = validateHoldingForm(form);
    if (!result.valid || result.values === null) {
      setForm((current) => ({ ...current, errors: result.errors }));
      panelRef.current?.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus();
      return;
    }
    onSubmit(result.values);
  };

  const voiceReady =
    voice !== undefined && voice.availability === "ready" && voice.permission !== "denied";
  const voiceReason =
    voice === undefined
      ? undefined
      : voice.permission === "denied"
        ? PERMISSION_DENIED_MESSAGE
        : voice.availability === "unsupported"
          ? "Voice input is not available on this device"
          : voice.availability === "offline"
            ? VOICE_OFFLINE_TOOLTIP
            : undefined;

  const renderMic = (field: HoldingFormField, label: string) => {
    if (!voice) return undefined;
    const listening = dictatingField === field && voice.isListening;
    return (
      <button
        type="button"
        className={listening ? `${styles.mic} ${styles.micActive}` : styles.mic}
        onClick={() => {
          if (voice.isListening) {
            // One dictation at a time: finish whatever is running first so its
            // transcript is never replayed into this field.
            voice.stopListening();
            dictationStartedRef.current = false;
            setDictatingField(null);
            return;
          }
          // Remember the echo we already have; only a *new* final transcript
          // fills the field.
          lastResultCountRef.current = voice.resultCount;
          dictationStartedRef.current = false;
          setDictatingField(field);
          voice.dictate();
        }}
        disabled={!voiceReady}
        title={voiceReason ?? `Dictate ${label.toLowerCase()}`}
        aria-label={`Dictate ${label.toLowerCase()}`}
        aria-pressed={listening}
      >
        <MicIcon />
      </button>
    );
  };

  const existing = useMemo(() => {
    if (!existingShares || form.mode !== "add") return null;
    const ticker = form.ticker.trim().toUpperCase();
    if (ticker.length === 0) return null;
    return existingShares(form.account, ticker);
  }, [existingShares, form.mode, form.account, form.ticker]);

  const pendingShares = Number.parseFloat(form.shares);
  const previewShares =
    existing !== null && Number.isFinite(pendingShares) && pendingShares > 0
      ? applySharesMode(existing, pendingShares, form.mode)
      : null;

  const tickerId = `${idPrefix}-ticker`;
  const nameId = `${idPrefix}-name`;
  const sharesId = `${idPrefix}-shares`;
  const priceId = `${idPrefix}-price`;
  const targetId = `${idPrefix}-target`;
  const accountId = `${idPrefix}-account`;
  const titleId = `${idPrefix}-title`;
  const modeLabelId = `${idPrefix}-mode-label`;

  if (!open) return null;

  return (
    <div
      className={styles.scrim}
      onMouseDown={(event) => {
        // Only a click on the scrim itself closes; a drag out of an input does not.
        if (event.target === event.currentTarget) onCancel();
      }}
    >
      <div
        ref={panelRef}
        className={styles.panel}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
      >
        <header className={styles.header}>
          <h2 className={styles.title} id={titleId}>
            {title}
          </h2>
          <button type="button" className={styles.close} onClick={onCancel} aria-label="Close">
            ✕
          </button>
        </header>

        <form className={styles.form} onSubmit={handleSubmit} noValidate>
          <div className={styles.field}>
            <label className={styles.label} htmlFor={accountId}>
              Account
            </label>
            <select
              ref={firstFieldRef}
              id={accountId}
              className={styles.select}
              value={form.account}
              onChange={(event) => handleChange("account", event.target.value)}
              onBlur={() => handleBlur("account")}
              aria-invalid={form.errors.account ? true : undefined}
            >
              {ACCOUNT_TYPES.map((account) => (
                <option key={account} value={account}>
                  {ACCOUNT_LABELS[account]}
                </option>
              ))}
            </select>
            {form.errors.account ? (
              <p className={styles.error} role="alert">
                {form.errors.account}
              </p>
            ) : null}
          </div>

          <div className={styles.field}>
            <span className={styles.label} id={modeLabelId}>
              Mode
            </span>
            <div className={styles.segmented} role="group" aria-labelledby={modeLabelId}>
              {(Object.keys(MODE_LABELS) as Array<keyof typeof MODE_LABELS>).map((mode) => (
                <button
                  key={mode}
                  type="button"
                  className={
                    form.mode === mode
                      ? `${styles.segment} ${styles.segmentActive}`
                      : styles.segment
                  }
                  aria-pressed={form.mode === mode}
                  onClick={() => handleChange("mode", mode)}
                >
                  {MODE_LABELS[mode]}
                </button>
              ))}
            </div>
            <p className={styles.hint}>
              {form.mode === "add"
                ? "Adds to what this account already holds."
                : "Replaces the shares this account holds."}
            </p>
          </div>

          <TextField
            id={tickerId}
            field="ticker"
            label="Ticker"
            value={form.ticker}
            error={form.errors.ticker}
            placeholder="VOO"
            autoCapitalize="characters"
            maxLength={12}
            mic={renderMic("ticker", "Ticker")}
            hint={
              form.tickerUnresolved && form.ticker ? (
                <span className={styles.flag}>CHECK TICKER — confirm “{form.ticker}”</span>
              ) : undefined
            }
            onChange={handleChange}
            onBlur={handleBlur}
          />

          <TextField
            id={nameId}
            field="name"
            label="Name (optional)"
            value={form.name}
            error={form.errors.name}
            placeholder="Vanguard S&P 500 ETF"
            autoCapitalize="words"
            maxLength={100}
            mic={renderMic("name", "Name")}
            onChange={handleChange}
            onBlur={handleBlur}
          />

          <TextField
            id={sharesId}
            field="shares"
            label="Shares"
            value={form.shares}
            error={form.errors.shares}
            placeholder="10"
            inputMode="decimal"
            numeric
            mic={renderMic("shares", "Shares")}
            hint={
              previewShares !== null && existing !== null ? (
                <>
                  Currently {formatShares(existing)} → {formatShares(previewShares)} after save
                </>
              ) : undefined
            }
            onChange={handleChange}
            onBlur={handleBlur}
          />

          <TextField
            id={priceId}
            field="price"
            label="Price (optional)"
            value={form.price}
            error={form.errors.price}
            placeholder="410.50"
            inputMode="decimal"
            numeric
            onChange={handleChange}
            onBlur={handleBlur}
          />

          <TextField
            id={targetId}
            field="targetPct"
            label="Target % (optional)"
            value={form.targetPct}
            error={form.errors.targetPct}
            placeholder="25"
            inputMode="decimal"
            numeric
            onChange={handleChange}
            onBlur={handleBlur}
          />

          <footer className={styles.actions}>
            <button type="button" className={styles.secondary} onClick={onCancel}>
              Cancel
            </button>
            <button type="submit" className={styles.primary}>
              {submitLabel}
            </button>
          </footer>
        </form>
      </div>
    </div>
  );
}

export default HoldingModal;
