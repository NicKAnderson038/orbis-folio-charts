import { describe, expect, test } from "vite-plus/test";

import { ACCOUNT_TYPES } from "../types/portfolio";
import type { AccountType, AggregatedPosition, Holding, TickerMeta } from "../types/portfolio";
import {
  aggregatePositions,
  allocateCents,
  resolveActiveAccounts,
  toTickerMetaMap,
  totalMarketValue,
} from "./aggregate";

const ALL_ACCOUNTS: AccountType[] = [...ACCOUNT_TYPES];

const meta = (ticker: string, price: number, extra: Partial<TickerMeta> = {}): TickerMeta => ({
  ticker,
  name: `${ticker} Fund`,
  price,
  updatedAt: 1_766_000_000_000,
  ...extra,
});

const holding = (account: AccountType, ticker: string, shares: number): Holding => ({
  id: `${account}:${ticker.toUpperCase()}`,
  account,
  ticker,
  shares,
});

const metaMap = (rows: TickerMeta[]): Map<string, TickerMeta> => toTickerMetaMap(rows);

/** Sum of the allocated percentages in hundredths — the integer the allocation guarantees. */
const sumHundredths = (pcts: number[]): number =>
  pcts.reduce((sum, pct) => sum + Math.round(pct * 100), 0);

/** Every percentage must already be rounded to two decimals before it reaches the UI. */
const hasAtMostTwoDecimals = (pct: number): boolean =>
  Math.abs(pct * 100 - Math.round(pct * 100)) < 1e-9;

describe("allocateCents (largest remainder)", () => {
  test("three equal slices sum to exactly 100.00", () => {
    const pcts = allocateCents([1, 1, 1], 3);

    expect(pcts.map((pct) => pct.toFixed(2))).toEqual(["33.34", "33.33", "33.33"]);
    expect(sumHundredths(pcts)).toBe(10_000);
  });

  test("seven uneven slices sum to exactly 100.00 instead of 99.99/100.01", () => {
    const values = [1234.56, 987.65, 500, 250.25, 99.99, 12.34, 1.01];
    const total = values.reduce((sum, value) => sum + value, 0);
    const pcts = allocateCents(values, total);

    expect(sumHundredths(pcts)).toBe(10_000);
    expect(pcts.every(hasAtMostTwoDecimals)).toBe(true);
  });

  test("a zero total yields zeros, never NaN", () => {
    expect(allocateCents([0, 0], 0)).toEqual([0, 0]);
    expect(allocateCents([], 0)).toEqual([]);
  });
});

describe("aggregatePositions", () => {
  test("groups the same ticker across accounts by uppercase and builds the breakdown", () => {
    const holdings = [holding("taxable", "VOO", 10), holding("roth", "voo", 5.5)];
    const metas = metaMap([meta("VOO", 500)]);

    const positions = aggregatePositions(holdings, metas, ALL_ACCOUNTS);

    expect(positions).toHaveLength(1);
    const voo = positions[0]!;
    expect(voo.ticker).toBe("VOO");
    expect(voo.name).toBe("VOO Fund");
    expect(voo.totalShares).toBeCloseTo(15.5, 10);
    expect(voo.marketValue).toBeCloseTo(7750, 10);
    expect(voo.accountBreakdown).toEqual({ taxable: 10, roth: 5.5 });
    expect(voo.allocationPct).toBe(100);
  });

  test("a three-way split of the portfolio sums to exactly 100.00", () => {
    const holdings = [
      holding("taxable", "AAA", 1),
      holding("roth", "BBB", 1),
      holding("traditional", "CCC", 1),
    ];
    const metas = metaMap([meta("AAA", 1), meta("BBB", 1), meta("CCC", 1)]);

    const positions = aggregatePositions(holdings, metas, ALL_ACCOUNTS);
    const pcts = positions.map((position) => position.allocationPct);

    expect(sumHundredths(pcts)).toBe(10_000);
    expect(pcts.map((pct) => pct.toFixed(2))).toEqual(["33.34", "33.33", "33.33"]);
  });

  test("a seven-way split of the portfolio sums to exactly 100.00", () => {
    const prices = [1234.56, 987.65, 500, 250.25, 99.99, 12.34, 1.01];
    const tickers = ["AAA", "BBB", "CCC", "DDD", "EEE", "FFF", "GGG"];
    const holdings = tickers.map((ticker, index) => holding(ACCOUNT_TYPES[index % 3]!, ticker, 1));
    const metas = metaMap(tickers.map((ticker, index) => meta(ticker, prices[index]!)));

    const positions = aggregatePositions(holdings, metas, ALL_ACCOUNTS);
    const pcts = positions.map((position) => position.allocationPct);

    expect(positions).toHaveLength(7);
    expect(sumHundredths(pcts)).toBe(10_000);
    expect(pcts.reduce((sum, pct) => sum + pct, 0).toFixed(2)).toBe("100.00");
    // Allocated once: the stored values are already two-decimal, so no re-rounding drift.
    expect(pcts.every(hasAtMostTwoDecimals)).toBe(true);
    expect(totalMarketValue(positions)).toBeCloseTo(3085.8, 10);
  });

  test("inactive accounts are dropped before grouping and percentages re-base", () => {
    const holdings = [
      holding("taxable", "VOO", 10),
      holding("roth", "VOO", 5.5),
      holding("traditional", "SPAXX", 500),
    ];
    const metas = metaMap([meta("VOO", 500), meta("SPAXX", 1, { isManualOverride: true })]);

    const onlyTraditional = aggregatePositions(holdings, metas, ["traditional"]);
    expect(onlyTraditional).toHaveLength(1);
    expect(onlyTraditional[0]!.ticker).toBe("SPAXX");
    expect(onlyTraditional[0]!.totalShares).toBe(500);
    expect(onlyTraditional[0]!.allocationPct).toBe(100);
    expect(onlyTraditional[0]!.accountBreakdown).toEqual({ traditional: 500 });

    const taxableAndRoth = aggregatePositions(holdings, metas, ["taxable", "roth"]);
    expect(taxableAndRoth).toHaveLength(1);
    expect(taxableAndRoth[0]!.totalShares).toBeCloseTo(15.5, 10);
    expect(taxableAndRoth[0]!.allocationPct).toBe(100);
    expect(taxableAndRoth[0]!.accountBreakdown).toEqual({ taxable: 10, roth: 5.5 });

    const taxableAndTraditional = aggregatePositions(holdings, metas, ["taxable", "traditional"]);
    expect(sumHundredths(taxableAndTraditional.map((position) => position.allocationPct))).toBe(
      10_000,
    );
    expect(totalMarketValue(taxableAndTraditional)).toBeCloseTo(5500, 10);
  });

  test("an unknown ticker keeps its shares but has zero value and zero allocation", () => {
    const holdings = [holding("roth", "VOO", 10), holding("roth", "MSFT", 4)];
    const metas = metaMap([meta("VOO", 500)]);

    const positions = aggregatePositions(holdings, metas, ALL_ACCOUNTS);
    const msft = positions.find((position) => position.ticker === "MSFT")!;

    expect(msft.name).toBe("");
    expect(msft.price).toBe(0);
    expect(msft.totalShares).toBe(4);
    expect(msft.marketValue).toBe(0);
    expect(msft.allocationPct).toBe(0);
    // Not counted in the filtered total, so VOO still owns the whole portfolio.
    expect(totalMarketValue(positions)).toBeCloseTo(5000, 10);
    expect(positions.find((position) => position.ticker === "VOO")!.allocationPct).toBe(100);
  });

  test("a zero-value portfolio yields zeros everywhere, with no NaN", () => {
    const holdings = [holding("roth", "UNKNOWN", 3), holding("taxable", "ALSOUNKNOWN", 1)];
    const positions = aggregatePositions(holdings, new Map(), ALL_ACCOUNTS);

    expect(positions).toHaveLength(2);
    for (const position of positions) {
      expect(position.marketValue).toBe(0);
      expect(position.allocationPct).toBe(0);
      expect(Number.isNaN(position.allocationPct)).toBe(false);
      expect(Number.isNaN(position.driftPct ?? 0)).toBe(false);
    }
    expect(totalMarketValue(positions)).toBe(0);
    expect(aggregatePositions([], new Map(), ALL_ACCOUNTS)).toEqual([]);
  });

  test("sorts by market value desc, then ticker asc on a tie", () => {
    const holdings = [
      holding("roth", "ZZZ", 1),
      holding("roth", "BBB", 2),
      holding("roth", "AAA", 2),
      holding("roth", "BIG", 10),
    ];
    const metas = metaMap([meta("ZZZ", 10), meta("BBB", 10), meta("AAA", 10), meta("BIG", 100)]);

    const order = aggregatePositions(holdings, metas, ALL_ACCOUNTS).map(
      (position) => position.ticker,
    );

    expect(order).toEqual(["BIG", "AAA", "BBB", "ZZZ"]);
  });

  test("drift is allocated percentage minus target, and undefined without a target", () => {
    const holdings = [holding("taxable", "VOO", 3), holding("roth", "SCHD", 1)];
    const metas = metaMap([meta("VOO", 100, { targetPct: 60 }), meta("SCHD", 100)]);

    const positions = aggregatePositions(holdings, metas, ALL_ACCOUNTS);
    const voo = positions.find((position) => position.ticker === "VOO")!;
    const schd = positions.find((position) => position.ticker === "SCHD")!;

    expect(voo.allocationPct).toBe(75);
    expect(voo.driftPct).toBeCloseTo(15, 10);
    expect(schd.targetPct).toBeUndefined();
    expect(schd.driftPct).toBeUndefined();
  });

  test("accountBreakdown reports shares per active account only", () => {
    const holdings = [
      holding("taxable", "VOO", 1),
      holding("roth", "VOO", 2),
      holding("traditional", "VOO", 4),
    ];
    const positions = aggregatePositions(holdings, metaMap([meta("VOO", 10)]), ["taxable", "roth"]);

    const breakdown: AggregatedPosition["accountBreakdown"] = positions[0]!.accountBreakdown;
    expect(breakdown).toEqual({ taxable: 1, roth: 2 });
    expect(breakdown.traditional).toBeUndefined();
  });
});

describe("toTickerMetaMap", () => {
  test("keys rows by uppercase ticker so mixed-case holdings still resolve", () => {
    const rows = [meta("voo", 500), meta(" spaxx ", 1)];

    const byTicker = toTickerMetaMap(rows);

    expect([...byTicker.keys()]).toEqual(["VOO", "SPAXX"]);
    expect(byTicker.get("VOO")!.price).toBe(500);
    expect(byTicker.get("SPAXX")!.price).toBe(1);
  });
});

describe("resolveActiveAccounts", () => {
  test("missing settings means every account, never an empty portfolio", () => {
    expect(resolveActiveAccounts(undefined)).toEqual([...ACCOUNT_TYPES]);
    expect(resolveActiveAccounts([])).toEqual([...ACCOUNT_TYPES]);
  });

  test("keeps the stored subset in canonical account order", () => {
    expect(resolveActiveAccounts([{ activeAccounts: ["traditional", "taxable"] }])).toEqual([
      "taxable",
      "traditional",
    ]);
  });

  test("falls back to every account when the stored value is empty or stale", () => {
    expect(resolveActiveAccounts([{ activeAccounts: [] }])).toEqual([...ACCOUNT_TYPES]);

    const stale = [{ activeAccounts: ["nope", "roth"] as unknown as AccountType[] }];
    expect(resolveActiveAccounts(stale)).toEqual(["roth"]);
  });
});
