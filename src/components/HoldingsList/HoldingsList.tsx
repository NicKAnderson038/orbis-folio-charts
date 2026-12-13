import { useState } from "react";

import { ACCOUNT_LABELS } from "../../lib/accountSlices";
import { ACCOUNT_TYPES } from "../../types/portfolio";
import type { AccountType, AggregatedPosition } from "../../types/portfolio";
import styles from "./HoldingsList.module.css";

export interface HoldingsListProps {
  positions: readonly AggregatedPosition[];
  formatValue: (value: number) => string;
  formatShares: (value: number) => string;
  /** Edit one account's row for a ticker; opens the holding modal prefilled. */
  onEdit: (position: AggregatedPosition, account: AccountType, shares: number) => void;
  /** Delete one account's row. The caller decides what happens when it was the last. */
  onDelete: (position: AggregatedPosition, account: AccountType) => void;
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
  /** `${ticker}:${account}` of the row awaiting confirmation — deleting is not undoable. */
  const [confirming, setConfirming] = useState<string | null>(null);

  if (positions.length === 0) {
    return <p className={styles.empty}>No holdings yet.</p>;
  }

  return (
    <ul className={styles.list}>
      {positions.map((position) => {
        const drift = position.driftPct;
        const hasDrift = typeof drift === "number" && Number.isFinite(drift);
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
                {position.name.trim() ? (
                  <p className={styles.name}>{position.name.trim()}</p>
                ) : null}

                <ul className={styles.accounts}>
                  {ACCOUNT_TYPES.map((account) => {
                    const shares = position.accountBreakdown[account] ?? 0;
                    if (shares <= 0) return null;
                    const rowKey = `${position.ticker}:${account}`;
                    const isConfirming = confirming === rowKey;
                    return (
                      <li key={account} className={styles.accountRow}>
                        <span className={styles.accountName}>{ACCOUNT_LABELS[account]}</span>
                        <span className={`${styles.accountShares} numeric`} data-numeric>
                          {formatShares(shares)}
                        </span>
                        {isConfirming ? (
                          <>
                            <button
                              type="button"
                              className={styles.confirmDelete}
                              onClick={() => {
                                setConfirming(null);
                                onDelete(position, account);
                              }}
                            >
                              Delete
                            </button>
                            <button
                              type="button"
                              className={styles.edit}
                              onClick={() => setConfirming(null)}
                            >
                              Cancel
                            </button>
                          </>
                        ) : (
                          <>
                            <button
                              type="button"
                              className={styles.edit}
                              onClick={() => onEdit(position, account, shares)}
                            >
                              Edit
                            </button>
                            <button
                              type="button"
                              className={styles.delete}
                              onClick={() => setConfirming(rowKey)}
                            >
                              Delete
                            </button>
                          </>
                        )}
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
