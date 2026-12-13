import { useState } from "react";

import type { AccountType } from "../../types/portfolio";
import { ACCOUNT_LABELS, toggleAccount } from "../../lib/accountSlices";
import styles from "./AccountFilter.module.css";

export interface AccountFilterProps {
  active: readonly AccountType[];
  /** Called with the next set; never with an empty array. */
  onChange: (next: AccountType[]) => void;
  /** Shown when a deselect is refused because it would empty the filter. */
  refusalMessage?: string;
}

/**
 * The three neon account pills (SPEC §10).
 *
 * Deselecting the last active pill is refused rather than ignored silently: the
 * filter must never empty (the settings schema rejects it too), so the click is a
 * no-op and the caller can surface the reason.
 */
export function AccountFilter({ active, onChange, refusalMessage }: AccountFilterProps) {
  const [refused, setRefused] = useState(false);

  return (
    <>
      <div className={styles.filter} role="group" aria-label="Filter by account">
        {(["taxable", "roth", "traditional"] as const).map((account) => {
          const isActive = active.includes(account);
          return (
            <button
              key={account}
              type="button"
              className={isActive ? `${styles.pill} ${styles.on}` : styles.pill}
              aria-pressed={isActive}
              onClick={() => {
                const next = toggleAccount(active, account);
                if (next === null) {
                  // SPEC §10: the filter never empties. Say so instead of failing mute.
                  setRefused(true);
                  return;
                }
                setRefused(false);
                onChange(next);
              }}
            >
              {ACCOUNT_LABELS[account]}
            </button>
          );
        })}
      </div>
      <p className={styles.refusal} role="status">
        {refused && refusalMessage ? refusalMessage : ""}
      </p>
    </>
  );
}
