import { useEffect, useId, useRef, useState } from "react";
import type { ChangeEvent, FormEvent } from "react";

import type { BatchHoldingFormValues } from "../../schemas/portfolioSchema";
import { ACCOUNT_TYPES } from "../../types/portfolio";
import type { AccountType } from "../../types/portfolio";
import type { ParsedItem } from "../../voice/voiceParser";
import {
  batchRowsFromParsed,
  blurBatchRow,
  removeBatchRow,
  updateBatchRow,
  validateBatchRows,
} from "../HoldingModal/holdingForm";
import type {
  HoldingFormDefaults,
  HoldingFormField,
  HoldingFormState,
} from "../HoldingModal/holdingForm";

import styles from "./BatchReviewModal.module.css";

export interface BatchReviewModalProps {
  open: boolean;
  /** Parser output — one editable row per item, nothing written until Save All. */
  items: readonly ParsedItem[];
  defaults?: HoldingFormDefaults;
  title?: string;
  submitLabel?: string;
  onCancel: () => void;
  onSubmit: (values: BatchHoldingFormValues) => void;
}

const ACCOUNT_LABELS: Readonly<Record<AccountType, string>> = {
  taxable: "Taxable",
  roth: "Roth IRA",
  traditional: "Traditional IRA",
};

function rowHasErrors(row: HoldingFormState): boolean {
  return Object.keys(row.errors).length > 0;
}

/**
 * Batch confirmation of a multi-item dictation (SPEC §9, §10).
 *
 * Every parsed item becomes one editable row: account, mode, ticker, name,
 * shares, plus Remove. Save All validates the whole batch through
 * `batchHoldingFormSchema` as a unit — `items.<i>.<field>` issues are folded
 * back onto their row, so exactly the offending rows go magenta and nothing is
 * saved while any row is invalid.
 */
export function BatchReviewModal({
  open,
  items,
  defaults,
  title = "Review Holdings",
  submitLabel = "Save All",
  onCancel,
  onSubmit,
}: BatchReviewModalProps) {
  const idPrefix = useId();
  const [rows, setRows] = useState<HoldingFormState[]>(() => batchRowsFromParsed(items, defaults));
  const [formError, setFormError] = useState<string | null>(null);
  const wasOpen = useRef(false);
  const panelRef = useRef<HTMLDivElement>(null);

  const defaultAccount = defaults?.account;
  const defaultMode = defaults?.mode;

  // Seed on the closed → open transition, not on every render: a parent that
  // re-creates the `items` array must not wipe edits the user is making.
  useEffect(() => {
    if (open && !wasOpen.current) {
      setRows(batchRowsFromParsed(items, { account: defaultAccount, mode: defaultMode }));
      setFormError(null);
    }
    wasOpen.current = open;
  }, [open, items, defaultAccount, defaultMode]);

  useEffect(() => {
    if (!open) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") onCancel();
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [open, onCancel]);

  const handleChange = (index: number, field: HoldingFormField, value: string) => {
    setRows((current) => updateBatchRow(current, index, field, value));
    setFormError(null);
  };

  const handleBlur = (index: number, field: HoldingFormField) => {
    setRows((current) => blurBatchRow(current, index, field));
  };

  const handleRemove = (index: number) => {
    setRows((current) => removeBatchRow(current, index));
    setFormError(null);
  };

  const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const result = validateBatchRows(rows);
    // Always replace the stored errors with the fresh ones: row errors on a
    // failure, an empty map (clearing earlier highlights) on success.
    setRows((current) =>
      current.map((row, index) => ({ ...row, errors: result.rowErrors[index] ?? {} })),
    );
    setFormError(result.formError);

    if (!result.valid || result.values === null) {
      panelRef.current?.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus();
      return;
    }
    onSubmit(result.values);
  };

  if (!open) return null;

  const titleId = `${idPrefix}-title`;
  const invalidCount = rows.filter(rowHasErrors).length;

  return (
    <div
      className={styles.scrim}
      onMouseDown={(event) => {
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

        <p className={styles.subtitle} aria-live="polite">
          {rows.length === 0
            ? "No items to review."
            : `${rows.length} ${rows.length === 1 ? "item" : "items"} — edit anything the transcript got wrong.`}
          {invalidCount > 0 ? ` ${invalidCount} need attention.` : ""}
        </p>

        <form className={styles.form} onSubmit={handleSubmit} noValidate>
          <ol className={styles.rows}>
            {rows.map((row, index) => {
              const invalid = rowHasErrors(row);
              const rowId = (field: HoldingFormField) => `${idPrefix}-row-${index}-${field}`;
              const tickerErrorId = `${rowId("ticker")}-error`;
              const nameErrorId = `${rowId("name")}-error`;
              const sharesErrorId = `${rowId("shares")}-error`;

              return (
                <li
                  // Index-keyed on purpose: rows are addressed by index and a
                  // ticker-keyed key would remount the input mid-keystroke.
                  key={index}
                  className={invalid ? `${styles.row} ${styles.rowInvalid}` : styles.row}
                  data-invalid={invalid || undefined}
                >
                  <div className={styles.rowHeader}>
                    <span className={styles.rowIndex}>Item {index + 1}</span>
                    <button
                      type="button"
                      className={styles.remove}
                      onClick={() => handleRemove(index)}
                      aria-label={`Remove item ${index + 1}`}
                    >
                      Remove
                    </button>
                  </div>

                  <div className={styles.grid}>
                    <div className={styles.field}>
                      <label className={styles.label} htmlFor={rowId("account")}>
                        Account
                      </label>
                      <select
                        id={rowId("account")}
                        className={styles.select}
                        value={row.account}
                        onChange={(event: ChangeEvent<HTMLSelectElement>) =>
                          handleChange(index, "account", event.target.value)
                        }
                        onBlur={() => handleBlur(index, "account")}
                        aria-invalid={row.errors.account ? true : undefined}
                      >
                        {ACCOUNT_TYPES.map((account) => (
                          <option key={account} value={account}>
                            {ACCOUNT_LABELS[account]}
                          </option>
                        ))}
                      </select>
                      {row.errors.account ? (
                        <p className={styles.error} role="alert">
                          {row.errors.account}
                        </p>
                      ) : null}
                    </div>

                    <div className={styles.field}>
                      <label className={styles.label} htmlFor={rowId("mode")}>
                        Mode
                      </label>
                      <select
                        id={rowId("mode")}
                        className={styles.select}
                        value={row.mode}
                        onChange={(event: ChangeEvent<HTMLSelectElement>) =>
                          handleChange(index, "mode", event.target.value)
                        }
                        onBlur={() => handleBlur(index, "mode")}
                        aria-invalid={row.errors.mode ? true : undefined}
                      >
                        <option value="set">Set</option>
                        <option value="add">Add</option>
                      </select>
                      {row.errors.mode ? (
                        <p className={styles.error} role="alert">
                          {row.errors.mode}
                        </p>
                      ) : null}
                    </div>

                    <div className={styles.field}>
                      <label className={styles.label} htmlFor={rowId("ticker")}>
                        Ticker
                      </label>
                      <input
                        id={rowId("ticker")}
                        className={
                          row.errors.ticker
                            ? `${styles.input} ${styles.inputInvalid}`
                            : styles.input
                        }
                        type="text"
                        autoCapitalize="characters"
                        autoComplete="off"
                        autoCorrect="off"
                        spellCheck={false}
                        maxLength={12}
                        placeholder="VOO"
                        value={row.ticker}
                        aria-invalid={row.errors.ticker ? true : undefined}
                        aria-describedby={row.errors.ticker ? tickerErrorId : undefined}
                        onChange={(event) => handleChange(index, "ticker", event.target.value)}
                        onBlur={() => handleBlur(index, "ticker")}
                      />
                      {row.errors.ticker ? (
                        <p className={styles.error} id={tickerErrorId} role="alert">
                          {row.errors.ticker}
                        </p>
                      ) : row.tickerUnresolved && row.ticker ? (
                        <p className={styles.flag}>CHECK TICKER</p>
                      ) : null}
                    </div>

                    <div className={styles.field}>
                      <label className={styles.label} htmlFor={rowId("name")}>
                        Name
                      </label>
                      <input
                        id={rowId("name")}
                        className={
                          row.errors.name ? `${styles.input} ${styles.inputInvalid}` : styles.input
                        }
                        type="text"
                        autoComplete="off"
                        spellCheck={false}
                        maxLength={100}
                        placeholder="Optional"
                        value={row.name}
                        aria-invalid={row.errors.name ? true : undefined}
                        aria-describedby={row.errors.name ? nameErrorId : undefined}
                        onChange={(event) => handleChange(index, "name", event.target.value)}
                        onBlur={() => handleBlur(index, "name")}
                      />
                      {row.errors.name ? (
                        <p className={styles.error} id={nameErrorId} role="alert">
                          {row.errors.name}
                        </p>
                      ) : null}
                    </div>

                    <div className={styles.field}>
                      <label className={styles.label} htmlFor={rowId("shares")}>
                        Shares
                      </label>
                      <input
                        id={rowId("shares")}
                        className={[
                          styles.input,
                          styles.numeric,
                          row.errors.shares ? styles.inputInvalid : "",
                        ]
                          .filter(Boolean)
                          .join(" ")}
                        type="text"
                        inputMode="decimal"
                        autoComplete="off"
                        placeholder="10"
                        value={row.shares}
                        aria-invalid={row.errors.shares ? true : undefined}
                        aria-describedby={row.errors.shares ? sharesErrorId : undefined}
                        onChange={(event) => handleChange(index, "shares", event.target.value)}
                        onBlur={() => handleBlur(index, "shares")}
                      />
                      {row.errors.shares ? (
                        <p className={styles.error} id={sharesErrorId} role="alert">
                          {row.errors.shares}
                        </p>
                      ) : null}
                    </div>
                  </div>
                </li>
              );
            })}
          </ol>

          {formError ? (
            <p className={styles.formError} role="alert">
              {formError}
            </p>
          ) : null}

          <footer className={styles.actions}>
            <button type="button" className={styles.secondary} onClick={onCancel}>
              Cancel
            </button>
            <button type="submit" className={styles.primary} disabled={rows.length === 0}>
              {submitLabel}
            </button>
          </footer>
        </form>
      </div>
    </div>
  );
}

export default BatchReviewModal;
