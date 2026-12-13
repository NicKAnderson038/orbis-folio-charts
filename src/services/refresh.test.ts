import { describe, expect, test } from "vite-plus/test";

import type { Holding, TickerMeta } from "../types/portfolio";
import { refreshMessage, refreshPrices } from "./refresh";
import type { MetaWriter } from "./refresh";
import { isRefreshInFlight } from "./refreshGuard";

const NOW = 1_700_000_000_000;
const holdings: Holding[] = [{ id: "roth:VOO", account: "roth", ticker: "VOO", shares: 5 }];

/** Collects writes so a test can assert exactly what was touched. */
function fakeWriter(seed: Map<string, TickerMeta>): MetaWriter & { written: string[] } {
  const written: string[] = [];
  const rows = new Map(seed);
  return {
    written,
    has: (ticker) => rows.has(ticker),
    update: (ticker, mutate) => {
      const row = rows.get(ticker);
      if (!row) throw new Error(`update on missing ${ticker}`);
      mutate(row);
      // eslint-free: the draft carries the three fields a refresh may touch
      written.push(`update:${ticker}`);
    },
    insert: (row) => {
      rows.set(row.ticker, row);
      written.push(`insert:${row.ticker}`);
    },
  };
}

function okFetcher(payload: unknown) {
  return async () => ({ ok: true, status: 200, json: async () => payload });
}

describe("refreshPrices", () => {
  test("writes fetched prices and reports how many", async () => {
    const meta = new Map<string, TickerMeta>();
    const writer = fakeWriter(meta);

    const outcome = await refreshPrices({
      holdings,
      metaByTicker: meta,
      tickerMeta: writer,
      apiKey: "k",
      now: NOW,
      fetcher: okFetcher({ symbol: "VOO", name: "Vanguard S&P 500", close: "410.50" }),
    });

    expect(outcome.status).toBe("ok");
    expect(outcome.updated).toBe(1);
    expect(outcome.requested).toBe(1);
    expect(writer.written).toEqual(["insert:VOO"]);
  });

  test("a manual override is never fetched and never overwritten", async () => {
    const meta = new Map<string, TickerMeta>([
      ["VOO", { ticker: "VOO", name: "mine", price: 999, updatedAt: 1, isManualOverride: true }],
    ]);
    const writer = fakeWriter(meta);
    let called = false;

    const outcome = await refreshPrices({
      holdings,
      metaByTicker: meta,
      tickerMeta: writer,
      apiKey: "k",
      now: NOW,
      fetcher: async () => {
        called = true;
        return { ok: true, status: 200, json: async () => ({}) };
      },
    });

    expect(called).toBe(false);
    expect(outcome.updated).toBe(0);
    expect(writer.written).toEqual([]);
    expect(meta.get("VOO")?.price).toBe(999);
  });

  test("an existing row keeps its targetPct when a price lands", async () => {
    const meta = new Map<string, TickerMeta>([
      ["VOO", { ticker: "VOO", name: "Vanguard", price: 1, updatedAt: 1, targetPct: 40 }],
    ]);
    const writer = fakeWriter(meta);

    await refreshPrices({
      holdings,
      metaByTicker: meta,
      tickerMeta: writer,
      apiKey: "k",
      now: NOW,
      fetcher: okFetcher({ symbol: "VOO", name: "Vanguard", close: "410.50" }),
    });

    expect(writer.written).toEqual(["update:VOO"]);
    expect(meta.get("VOO")?.price).toBe(410.5);
    expect(meta.get("VOO")?.targetPct).toBe(40);
  });

  test("no key means no request and a message that says what to do", async () => {
    const meta = new Map<string, TickerMeta>();
    const outcome = await refreshPrices({
      holdings,
      metaByTicker: meta,
      tickerMeta: fakeWriter(meta),
      now: NOW,
      fetcher: async () => {
        throw new Error("should not be called");
      },
    });

    expect(outcome.status).toBe("no-api-key");
    expect(refreshMessage(outcome)).toMatch(/Add a Twelve Data key/i);
  });

  test("429 keeps cached prices and reports the backoff", async () => {
    const meta = new Map<string, TickerMeta>();
    const outcome = await refreshPrices({
      holdings,
      metaByTicker: meta,
      tickerMeta: fakeWriter(meta),
      apiKey: "k",
      now: NOW,
      fetcher: async () => ({ ok: false, status: 429, json: async () => ({}) }),
    });

    expect(outcome.status).toBe("rate-limited");
    expect(outcome.updated).toBe(0);
    expect(refreshMessage(outcome)).toMatch(/Rate limited/);
  });

  test("the refresh guard is released even when the request throws", async () => {
    const meta = new Map<string, TickerMeta>();
    const outcome = await refreshPrices({
      holdings,
      metaByTicker: meta,
      tickerMeta: fakeWriter(meta),
      apiKey: "k",
      now: NOW,
      fetcher: async () => {
        throw new Error("network");
      },
    });

    // A transport failure is reported as offline by fetchQuotes, not thrown.
    expect(outcome.status).toBe("offline");
    expect(isRefreshInFlight()).toBe(false);
  });
});
