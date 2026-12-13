import { describe, expect, test } from "vite-plus/test";
import { aggregatePositions, allocateCents } from "./aggregate";
import {
  buildQuoteUrl,
  chunkSymbols,
  parseQuotePayload,
  selectStaleTickers,
  cashMeta,
} from "./marketData";
import type { Holding, TickerMeta } from "./types";

const meta = (
  ticker: string,
  price: number,
  updatedAt = Date.now(),
  extra: Partial<TickerMeta> = {},
): TickerMeta => ({
  ticker,
  name: `${ticker} Fund`,
  price,
  updatedAt,
  ...extra,
});

describe("allocation rounding", () => {
  test("equal thirds sum to exactly 100.00", () => {
    const pcts = allocateCents([1, 1, 1], 3);
    expect(pcts.reduce((a, b) => a + b, 0)).toBeCloseTo(100, 10);
    expect(pcts.map((p) => p.toFixed(2))).toEqual(["33.34", "33.33", "33.33"]);
  });

  test("seven-way split still sums to 100.00", () => {
    const values = [1234.56, 987.65, 500, 250.25, 99.99, 12.34, 1.01];
    const total = values.reduce((a, b) => a + b, 0);
    const pcts = allocateCents(values, total);
    expect(pcts.reduce((a, b) => a + b, 0)).toBeCloseTo(100, 10);
  });

  test("zero total yields zeros, no NaN", () => {
    expect(allocateCents([0, 0], 0)).toEqual([0, 0]);
  });
});

describe("aggregation", () => {
  const holdings: Holding[] = [
    { id: "taxable:VOO", account: "taxable", ticker: "VOO", shares: 10 },
    { id: "roth:VOO", account: "roth", ticker: "voo", shares: 5.5 },
    { id: "traditional:SPAXX", account: "traditional", ticker: "SPAXX", shares: 500 },
  ];
  const metas = new Map<string, TickerMeta>([
    ["VOO", meta("VOO", 500)],
    ["SPAXX", meta("SPAXX", 1, Date.now(), { isManualOverride: true })],
  ]);

  test("groups by uppercase ticker across active accounts", () => {
    const out = aggregatePositions(holdings, metas, ["taxable", "roth", "traditional"]);
    const voo = out.find((p) => p.ticker === "VOO")!;
    expect(voo.totalShares).toBeCloseTo(15.5, 10);
    expect(voo.marketValue).toBeCloseTo(7750, 10);
    expect(voo.accountBreakdown).toEqual({ taxable: 10, roth: 5.5 });
  });

  test("filters to active accounts only and re-bases percentages", () => {
    const out = aggregatePositions(holdings, metas, ["traditional"]);
    expect(out).toHaveLength(1);
    expect(out[0]!.ticker).toBe("SPAXX");
    expect(out[0]!.allocationPct).toBe(100);
  });

  test("sorted by market value desc", () => {
    const out = aggregatePositions(holdings, metas, ["taxable", "traditional"]);
    expect(out.map((p) => p.ticker)).toEqual(["VOO", "SPAXX"]);
  });
});

describe("stale-ticker selection (1h TTL)", () => {
  const now = 1_700_000_000_000;
  const holdings: Holding[] = [
    { id: "roth:VOO", account: "roth", ticker: "VOO", shares: 1 },
    { id: "roth:SCHD", account: "roth", ticker: "SCHD", shares: 1 },
    { id: "roth:CASH", account: "roth", ticker: "CASH", shares: 1 },
    { id: "roth:QQQ", account: "roth", ticker: "QQQ", shares: 1 },
  ];
  const metas = new Map<string, TickerMeta>([
    ["VOO", meta("VOO", 500, now - 60_000)], // fresh
    ["SCHD", meta("SCHD", 80, now - 3_600_001)], // stale by 1ms
    ["QQQ", meta("QQQ", 400, now - 60_000, { isManualOverride: true })], // manual
  ]);

  test("skips fresh, excludes cash and manual overrides, picks only stale", () => {
    expect(selectStaleTickers(holdings, metas, now)).toEqual(["SCHD"]);
  });

  test("force refresh includes fresh but still excludes cash and manual", () => {
    expect(selectStaleTickers(holdings, metas, now, true).sort()).toEqual(["SCHD", "VOO"]);
  });

  test("uncached ticker is always stale", () => {
    const extra: Holding[] = [{ id: "roth:MSFT", account: "roth", ticker: "MSFT", shares: 2 }];
    expect(selectStaleTickers(extra, metas, now)).toEqual(["MSFT"]);
  });
});

describe("quote url + chunking", () => {
  test("builds the real endpoint, not a bare host", () => {
    const url = new URL(buildQuoteUrl(["voo", "aapl"], "abc 123/key"));
    expect(url.origin + url.pathname).toBe("https://api.twelvedata.com/quote");
    expect(url.searchParams.get("symbol")).toBe("VOO,AAPL");
    expect(url.searchParams.get("apikey")).toBe("abc 123/key");
  });

  test("chunks to the 8-credit Basic plan limit", () => {
    const tickers = Array.from({ length: 12 }, (_, i) => `T${i}`);
    const chunks = chunkSymbols(tickers);
    expect(chunks.map((c) => c.length)).toEqual([8, 4]);
  });

  test("empty key or empty symbols throws", () => {
    expect(() => buildQuoteUrl(["VOO"], "  ")).toThrow();
    expect(() => buildQuoteUrl([], "key")).toThrow();
  });
});

describe("quote payload parsing", () => {
  const now = 1_700_000_000_000;
  const existing = new Map<string, TickerMeta>([["VOO", meta("VOO", 500)]]);

  test("single-symbol shape", () => {
    const out = parseQuotePayload(
      { symbol: "aapl", name: "Apple Inc", close: "200.50" },
      now,
      existing,
    );
    expect(out).toEqual([{ ticker: "AAPL", name: "Apple Inc", price: 200.5, updatedAt: now }]);
  });

  test("multi-symbol keyed map, keeps existing name when omitted", () => {
    const out = parseQuotePayload(
      { VOO: { close: "505.25" }, QQQ: { name: "Invesco QQQ", close: 401.1 } },
      now,
      existing,
    );
    expect(out).toEqual([
      { ticker: "VOO", name: "VOO Fund", price: 505.25, updatedAt: now },
      { ticker: "QQQ", name: "Invesco QQQ", price: 401.1, updatedAt: now },
    ]);
  });

  test("per-symbol error is skipped, not fatal", () => {
    const out = parseQuotePayload(
      { VOO: { status: "error", message: "not found" }, QQQ: { close: "401.1" } },
      now,
      existing,
    );
    expect(out.map((u) => u.ticker)).toEqual(["QQQ"]);
  });

  test("top-level API error throws with code and message", () => {
    expect(() =>
      parseQuotePayload({ code: 429, status: "error", message: "rate limited" }, now, existing),
    ).toThrow(/429: rate limited/);
  });

  test("non-finite price is ignored", () => {
    expect(parseQuotePayload({ VOO: { close: "n/a" } }, now, existing)).toEqual([]);
  });
});

describe("cash defaults", () => {
  test("cash symbols lock to $1.00 and are manual overrides", () => {
    const m = cashMeta("spaxx", 1_700_000_000_000)!;
    expect(m.price).toBe(1);
    expect(m.isManualOverride).toBe(true);
    expect(cashMeta("VOO", 0)).toBeNull();
  });
});
