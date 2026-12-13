import { useState } from "react";

import { ACCOUNT_LABELS } from "../../lib/accountSlices";
import { ACCOUNT_TYPES } from "../../types/portfolio";
import type { AggregatedPosition } from "../../types/portfolio";
import styles from "./HoldingsList.module.css";

export interface HoldingsListProps {
  positions: readonly AggregatedPosition[];
  formatValue: (value: number) => string;
  formatShares: (value: number) => string;
  /** Edit a position; the caller picks the account row to prefill. */
  onEdit: (position: AggregatedPosition) => void;
  /** Delete a position — every account row that holds the ticker. */
  onDelete: (position: AggregatedPosition) => void;
  /** SPEC §16: blurred dollars, visible shares. */
  privacyMode?: boolean;
}

/**
 * Holdings cards (SPEC §10): a card per ticker that expands to the security name,
 * the per-account breakdown with Edit per row, and drift against the target.
 */
export function HoldingsList({
  positions,
  formatValue,
  formatShares,
  onEdit,
  onDelete,
  privacyMode = false,
}: HoldingsListProps) {
  /** Ticker whose card is awaiting confirmation — deleting is not undoable. */
  const [confirming, setConfirming] = useState<string | null>(null);

  if (positions.length === 0) {
    return <p className={styles.empty}>No holdings yet.</p>;
  }

  return (
    <ul className={styles.list}>
      {positions.map((position) => {
        const drift = position.driftPct;
        const hasDrift = typeof drift === "number" && Number.isFinite(drift);
        const isConfirming = confirming === position.ticker;
        return (
          <li key={position.ticker}>
            <details className={styles.card}>
              <summary className={styles.summary}>
                <span className={styles.ticker}>{position.ticker}</span>
                <span className={`${styles.shares} numeric`} data-numeric>
                  {formatShares(position.totalShares)}
                </span>
                <span className={`${styles.value} numeric`} data-numeric>
                  {privacyMode ? "•••" : formatValue(position.marketValue)}
                </span>
                <span className={`${styles.pct} numeric`} data-numeric>
                  {position.allocationPct.toFixed(2)}%
                </span>
              </summary>

              <div className={styles.body}>
                <div className={styles.cardActions}>
                  <button type="button" className={styles.edit} onClick={() => onEdit(position)}>
                    Edit
                  </button>
                  {isConfirming ? (
                    // One button, not a pair: clicking it is the confirmation.
                    <button
                      type="button"
                      className={styles.confirmDelete}
                      onClick={() => {
                        setConfirming(null);
                        onDelete(position);
                      }}
                    >
                      Confirm delete
                    </button>
                  ) : (
                    <button
                      type="button"
                      className={styles.delete}
                      onClick={() => setConfirming(position.ticker)}
                    >
                      Delete
                    </button>
                  )}
                </div>

                {position.name.trim() ? (
                  <p className={styles.name}>{position.name.trim()}</p>
                ) : null}

                <ul className={styles.accounts}>
                  {ACCOUNT_TYPES.map((account) => {
                    const shares = position.accountBreakdown[account] ?? 0;
                    if (shares <= 0) return null;
                    return (
                      <li key={account} className={styles.accountRow}>
                        <span className={styles.accountName}>{ACCOUNT_LABELS[account]}</span>
                        <span className={`${styles.accountShares} numeric`} data-numeric>
                          {formatShares(shares)}
                        </span>
                      </li>
                    );
                  })}
                </ul>

                <p className={styles.drift}>
                  Drift {hasDrift ? `${drift > 0 ? "+" : ""}${drift.toFixed(2)}%` : "—"}
                </p>
              </div>
            </details>
          </li>
        );
      })}
    </ul>
  );
}
