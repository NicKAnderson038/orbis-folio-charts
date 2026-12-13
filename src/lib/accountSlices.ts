import type { AccountType, AggregatedPosition } from "../types/portfolio";
import { ACCOUNT_TYPES } from "../types/portfolio";

/** Display names for the three account pills (SPEC §10). */
export const ACCOUNT_LABELS: Readonly<Record<AccountType, string>> = {
  taxable: "Taxable",
  roth: "Roth IRA",
  traditional: "Traditional IRA",
};

export interface AccountSlice {
  key: string;
  label: string;
  value: number;
  /** Share of the filtered total, 0–100, already rounded to hundredths. */
  pct: number;
}

/**
 * Toggle one account in the active set.
 *
 * Returns `null` when the toggle would empty the set: SPEC §10 says at least one
 * account is always active, so the caller must refuse rather than write an empty
 * array (the settings schema rejects it too).
 */
export function toggleAccount(
  active: readonly AccountType[],
  account: AccountType,
): AccountType[] | null {
  const next = active.includes(account)
    ? active.filter((candidate) => candidate !== account)
    : [...active, account];

  if (next.length === 0) return null;

  // Keep the canonical order so the pills and the persisted row never churn.
  return ACCOUNT_TYPES.filter((candidate) => next.includes(candidate));
}

/**
 * Split the aggregated positions by account, for the By Account pie.
 *
 * `accountBreakdown` holds shares per account and the aggregate has already
 * filtered to the active accounts, so a row's value divides proportionally by
 * shares — no prices are needed here and no re-rounding happens at render.
 */
export function accountSlices(
  positions: readonly AggregatedPosition[],
  active: readonly AccountType[],
): AccountSlice[] {
  const total = positions.reduce(
    (sum, position) => sum + (Number.isFinite(position.marketValue) ? position.marketValue : 0),
    0,
  );

  return ACCOUNT_TYPES.filter((account) => active.includes(account)).map((account) => {
    const value = positions.reduce((sum, position) => {
      const shares = position.accountBreakdown[account] ?? 0;
      if (!Number.isFinite(shares) || position.totalShares <= 0) return sum;
      return sum + (position.marketValue * shares) / position.totalShares;
    }, 0);

    return {
      key: account,
      label: ACCOUNT_LABELS[account],
      value,
      pct: total > 0 ? (value / total) * 100 : 0,
    };
  });
}

/** Split the aggregated positions by ticker, for the By Ticker pie. */
export function tickerSlices(positions: readonly AggregatedPosition[]): AccountSlice[] {
  return positions.map((position) => ({
    key: position.ticker,
    label:
      position.name.trim() && position.name.toUpperCase() !== position.ticker
        ? position.name.trim()
        : position.ticker,
    value: Number.isFinite(position.marketValue) ? position.marketValue : 0,
    // SPEC §8: format the largest-remainder value the aggregate already rounded.
    // Recomputing value/total here lets the tooltip read 99.99% where the holdings
    // list reads 100.00% for the same slice.
    pct: Number.isFinite(position.allocationPct) ? position.allocationPct : 0,
  }));
}

/** Shades for the slices; index-cycled so any slice count renders. */
export const SLICE_COLORS = [
  "var(--accent-1, #38f0c8)",
  "var(--accent-2, #7c5cff)",
  "var(--accent-3, #ff4d9d)",
  "var(--accent-4, #ffc85c)",
  "var(--accent-5, #4da3ff)",
  "var(--accent-6, #9dff5c)",
] as const;

export function sliceColor(index: number): string {
  return SLICE_COLORS[index % SLICE_COLORS.length] ?? SLICE_COLORS[0];
}
