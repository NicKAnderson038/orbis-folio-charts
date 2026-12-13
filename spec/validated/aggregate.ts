import type { AccountType, AggregatedPosition, Holding, TickerMeta } from "./types";

/**
 * Display rounding: percentages are allocated in hundredths with largest-remainder,
 * so they sum to exactly 100.00 instead of drifting with independent toFixed(2).
 */
export function allocateCents(values: number[], total: number): number[] {
  if (total <= 0 || values.length === 0) return values.map(() => 0);
  const exact = values.map((v) => (v / total) * 10000);
  const floors = exact.map((v) => Math.floor(v));
  let remainder = 10000 - floors.reduce((a, b) => a + b, 0);
  const order = exact
    .map((v, i) => ({ i, frac: v - Math.floor(v) }))
    .sort((a, b) => b.frac - a.frac);
  const cents = [...floors];
  for (const { i } of order) {
    if (remainder <= 0) break;
    const current = cents[i];
    if (current === undefined) continue;
    cents[i] = current + 1;
    remainder -= 1;
  }
  return cents.map((c) => c / 100);
}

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

  for (const h of holdings) {
    if (!active.has(h.account)) continue;
    const ticker = h.ticker.trim().toUpperCase();
    const entry = grouped.get(ticker) ?? { shares: 0, breakdown: {} };
    entry.shares += h.shares;
    entry.breakdown[h.account] = (entry.breakdown[h.account] ?? 0) + h.shares;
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

  const totalValue = raw.reduce((sum, p) => sum + p.marketValue, 0);
  const pcts = allocateCents(
    raw.map((p) => p.marketValue),
    totalValue,
  );

  return raw
    .map((p, i) => ({
      ...p,
      allocationPct: pcts[i] ?? 0,
      driftPct: p.targetPct === undefined ? undefined : (pcts[i] ?? 0) - p.targetPct,
    }))
    .sort((a, b) => b.marketValue - a.marketValue || a.ticker.localeCompare(b.ticker));
}
