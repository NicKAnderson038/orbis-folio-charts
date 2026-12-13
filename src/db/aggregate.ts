import { ACCOUNT_TYPES } from "../types/portfolio";
import type {
  AccountType,
  AggregatedPosition,
  AppSettings,
  Holding,
  TickerMeta,
} from "../types/portfolio";

/**
 * Ported from `spec/validated/aggregate.ts` (SPEC §8). Pure: no collection,
 * React or network dependency, so the whole pipeline is unit-testable.
 */

/** 100.00% expressed in hundredths — one "cent" of a percentage point. */
const TOTAL_HUNDREDTHS = 10_000;

/**
 * Largest-remainder allocation to hundredths.
 *
 * Percentages are allocated once, here, and stored already rounded on the
 * position; the UI only formats with `.toFixed(2)`. Rounding each slice
 * independently is what drifts a three-way split to 100.01%.
 *
 * The floors leave fewer than `values.length` hundredths over, and those go one
 * each to the largest fractional remainders (ties keep input order via the
 * stable sort), so the result sums to exactly 100.00 whenever `total > 0`.
 * A zero/negative total yields all zeros — never NaN.
 */
export function allocateCents(values: number[], total: number): number[] {
  if (total <= 0 || values.length === 0) return values.map(() => 0);

  const exact = values.map((value) => (value / total) * TOTAL_HUNDREDTHS);
  const floors = exact.map((value) => Math.floor(value));

  let remainder = TOTAL_HUNDREDTHS - floors.reduce((sum, value) => sum + value, 0);
  const byFractionDesc = exact
    .map((value, index) => ({ index, fraction: value - Math.floor(value) }))
    .sort((a, b) => b.fraction - a.fraction);

  const cents = [...floors];
  for (const { index } of byFractionDesc) {
    if (remainder <= 0) break;
    const current = cents[index];
    if (current === undefined) continue;
    cents[index] = current + 1;
    remainder -= 1;
  }

  return cents.map((value) => value / 100);
}

/**
 * Holdings for the active accounts only → one row per uppercase ticker, joined
 * with cached price metadata.
 *
 * - Inactive accounts are dropped *before* grouping, so both the shares and the
 *   re-based percentages describe the filtered portfolio (SPEC §8).
 * - A ticker with no `TickerMeta` (or a meta whose price is still unknown) is
 *   kept with `price: 0` and `marketValue: 0`, so the list can flag it
 *   `NO PRICE` instead of silently dropping the holding.
 * - Sort is `marketValue` desc, then ticker asc, giving a stable display order
 *   for ties (including the all-unknown, all-zero case).
 */
export function aggregatePositions(
  holdings: Holding[],
  metaByTicker: Map<string, TickerMeta>,
  activeAccounts: AccountType[],
): AggregatedPosition[] {
  const active = new Set(activeAccounts);
  const grouped = new Map<
    string,
    { shares: number; breakdown: Partial<Record<AccountType, number>> }
  >();

  for (const holding of holdings) {
    if (!active.has(holding.account)) continue;

    const ticker = holding.ticker.trim().toUpperCase();
    const entry = grouped.get(ticker) ?? { shares: 0, breakdown: {} };
    entry.shares += holding.shares;
    entry.breakdown[holding.account] = (entry.breakdown[holding.account] ?? 0) + holding.shares;
    grouped.set(ticker, entry);
  }

  const raw = [...grouped.entries()].map(([ticker, entry]) => {
    const meta = metaByTicker.get(ticker);
    const price = meta?.price ?? 0;
    return {
      ticker,
      name: meta?.name ?? "",
      totalShares: entry.shares,
      price,
      marketValue: entry.shares * price,
      targetPct: meta?.targetPct,
      accountBreakdown: entry.breakdown,
    };
  });

  const totalValue = raw.reduce((sum, position) => sum + position.marketValue, 0);
  const allocationPcts = allocateCents(
    raw.map((position) => position.marketValue),
    totalValue,
  );

  return raw
    .map((position, index) => {
      const allocationPct = allocationPcts[index] ?? 0;
      return {
        ...position,
        allocationPct,
        driftPct: position.targetPct === undefined ? undefined : allocationPct - position.targetPct,
      };
    })
    .sort((a, b) => b.marketValue - a.marketValue || a.ticker.localeCompare(b.ticker));
}

/** Total of the *filtered* positions — the hero number in the header. */
export function totalMarketValue(positions: AggregatedPosition[]): number {
  return positions.reduce((sum, position) => sum + position.marketValue, 0);
}

/**
 * Index the live `tickerMeta` rows by uppercase ticker for `aggregatePositions`.
 * Holdings are upper-cased before grouping, so the lookup key must be too.
 */
export function toTickerMetaMap(rows: Iterable<TickerMeta>): Map<string, TickerMeta> {
  const byTicker = new Map<string, TickerMeta>();
  for (const row of rows) byTicker.set(row.ticker.trim().toUpperCase(), row);
  return byTicker;
}

/**
 * Settings row -> active accounts.
 *
 * Missing settings (fresh install, cleared storage) means "everything is on",
 * and SPEC §10 forbids the account filter from ever reaching zero, so an empty
 * or stale value falls back to all three rather than an empty portfolio.
 * Unknown values are dropped instead of widening the `AccountType` union.
 */
export function resolveActiveAccounts(
  rows: Array<Pick<AppSettings, "activeAccounts">> | undefined,
): AccountType[] {
  const stored = rows?.[0]?.activeAccounts ?? [];
  const active = ACCOUNT_TYPES.filter((account) => stored.includes(account));
  return active.length > 0 ? active : [...ACCOUNT_TYPES];
}
