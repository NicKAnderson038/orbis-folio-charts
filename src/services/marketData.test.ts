import { describe, expect, test } from "vite-plus/test";

import type { Holding, TickerMeta } from "../types/portfolio";
import {
  CHUNK_SPACING_MS,
  MAX_SYMBOLS_PER_REQUEST,
  QUOTE_BASE,
  RATE_LIMIT_MAX_BACKOFF_MS,
  buildQuoteUrl,
  cashMeta,
  chunkSymbols,
  fetchQuotes,
  parseQuotePayload,
  rateLimitBackoffMs,
  selectStaleTickers,
  type QuoteFetcher,
  type QuoteResponseLike,
} from "./marketData";

const NOW = 1_700_000_000_000;

const meta = (
  ticker: string,
  price: number,
  updatedAt = NOW,
  extra: Partial<TickerMeta> = {},
): TickerMeta => ({ ticker, name: `${ticker} Fund`, price, updatedAt, ...extra });

const holding = (ticker: string, account: Holding["account"] = "roth", shares = 1): Holding => ({
  id: `${account}:${ticker.trim().toUpperCase()}`,
  account,
  ticker,
  shares,
});

const jsonResponse = (payload: unknown, status = 200): QuoteResponseLike => ({
  ok: status >= 200 && status < 300,
  status,
  json: async () => payload,
});

const noSleep = async (): Promise<void> => {};

/** Fetcher that answers every chunk from a keyed map and records the request URLs. */
function recordingFetcher(
  log: string[] = [],
  payloadFor: (symbols: string[]) => unknown = (symbols) =>
    Object.fromEntries(symbols.map((symbol, index) => [symbol, { close: String(100 + index) }])),
): QuoteFetcher {
  return async (url) => {
    const symbols = (new URL(url).searchParams.get("symbol") ?? "").split(",").filter(Boolean);
    log.push(`fetch:${symbols.join(",")}`);
    return jsonResponse(payloadFor(symbols));
  };
}

describe("stale-ticker selection (1h TTL)", () => {
  const holdings: Holding[] = [holding("VOO"), holding("SCHD"), holding("CASH"), holding("QQQ")];
  const metas = new Map<string, TickerMeta>([
    ["VOO", meta("VOO", 500, NOW - 60_000)], // fresh
    ["SCHD", meta("SCHD", 80, NOW - 3_600_001)], // stale by 1ms
    ["QQQ", meta("QQQ", 400, NOW - 60_000, { isManualOverride: true })], // manual
  ]);

  test("skips fresh, excludes cash and manual overrides, picks only stale", () => {
    expect(selectStaleTickers(holdings, metas, NOW)).toEqual(["SCHD"]);
  });

  test("force refresh includes fresh but still excludes cash and manual", () => {
    expect(selectStaleTickers(holdings, metas, NOW, true).sort()).toEqual(["SCHD", "VOO"]);
  });

  test("uncached ticker is always stale", () => {
    expect(selectStaleTickers([holding("MSFT", "roth", 2)], metas, NOW)).toEqual(["MSFT"]);
  });

  test("TTL boundary is inclusive at exactly 3,600,000 ms", () => {
    const atEdge = new Map<string, TickerMeta>([["VOO", meta("VOO", 500, NOW - 3_600_000)]]);
    expect(selectStaleTickers([holding("VOO")], atEdge, NOW)).toEqual(["VOO"]);
    const justFresh = new Map<string, TickerMeta>([["VOO", meta("VOO", 500, NOW - 3_599_999)]]);
    expect(selectStaleTickers([holding("VOO")], justFresh, NOW)).toEqual([]);
  });

  test("duplicate tickers across accounts collapse to one symbol", () => {
    const holdings: Holding[] = [holding("VOO", "taxable"), holding(" voo ", "roth")];
    expect(selectStaleTickers(holdings, new Map(), NOW)).toEqual(["VOO"]);
  });
});

describe("quote url + chunking", () => {
  test("builds the real endpoint, not a bare host", () => {
    const url = new URL(buildQuoteUrl(["voo", "aapl"], "abc 123/key"));
    expect(url.origin + url.pathname).toBe(QUOTE_BASE);
    expect(url.origin + url.pathname).toBe("https://api.twelvedata.com/quote");
    expect(url.searchParams.get("symbol")).toBe("VOO,AAPL");
    expect(url.searchParams.get("apikey")).toBe("abc 123/key");
  });

  test("chunks to the 8-credit Basic plan limit", () => {
    const tickers = Array.from({ length: 12 }, (_, i) => `T${i}`);
    const chunks = chunkSymbols(tickers);
    expect(MAX_SYMBOLS_PER_REQUEST).toBe(8);
    expect(chunks.map((c) => c.length)).toEqual([8, 4]);
    expect(chunks.flat()).toEqual(tickers);
  });

  test("empty key or empty symbols throws", () => {
    expect(() => buildQuoteUrl(["VOO"], "  ")).toThrow(/Missing Twelve Data API key/);
    expect(() => buildQuoteUrl([], "key")).toThrow(/No symbols/);
  });
});

describe("quote payload parsing", () => {
  const existing = new Map<string, TickerMeta>([["VOO", meta("VOO", 500)]]);

  test("single-symbol shape", () => {
    const out = parseQuotePayload(
      { symbol: "aapl", name: "Apple Inc", close: "200.50" },
      NOW,
      existing,
    );
    expect(out).toEqual([{ ticker: "AAPL", name: "Apple Inc", price: 200.5, updatedAt: NOW }]);
  });

  test("multi-symbol keyed map, keeps existing name when omitted", () => {
    const out = parseQuotePayload(
      { VOO: { close: "505.25" }, QQQ: { name: "Invesco QQQ", close: 401.1 } },
      NOW,
      existing,
    );
    expect(out).toEqual([
      { ticker: "VOO", name: "VOO Fund", price: 505.25, updatedAt: NOW },
      { ticker: "QQQ", name: "Invesco QQQ", price: 401.1, updatedAt: NOW },
    ]);
  });

  test("per-symbol error is skipped, not fatal", () => {
    const out = parseQuotePayload(
      { VOO: { status: "error", message: "not found" }, QQQ: { close: "401.1" } },
      NOW,
      existing,
    );
    expect(out.map((u) => u.ticker)).toEqual(["QQQ"]);
  });

  test("top-level API error throws with code and message", () => {
    expect(() =>
      parseQuotePayload({ code: 429, status: "error", message: "rate limited" }, NOW, existing),
    ).toThrow(/429: rate limited/);
  });

  test("non-finite price is ignored", () => {
    expect(parseQuotePayload({ VOO: { close: "n/a" } }, NOW, existing)).toEqual([]);
    expect(parseQuotePayload({ VOO: { close: Number.NaN } }, NOW, existing)).toEqual([]);
    expect(parseQuotePayload({ VOO: {} }, NOW, existing)).toEqual([]);
  });

  test("non-object payload yields no updates", () => {
    expect(parseQuotePayload(null, NOW, existing)).toEqual([]);
    expect(parseQuotePayload("oops", NOW, existing)).toEqual([]);
  });
});

describe("cash defaults", () => {
  test("cash symbols lock to $1.00 and are manual overrides", () => {
    const m = cashMeta("spaxx", NOW)!;
    expect(m.price).toBe(1);
    expect(m.isManualOverride).toBe(true);
    expect(m.ticker).toBe("SPAXX");
    expect(cashMeta("VOO", 0)).toBeNull();
  });
});

describe("rate-limit backoff", () => {
  test("60s * attempt, capped at 15 minutes", () => {
    expect(rateLimitBackoffMs(1)).toBe(60_000);
    expect(rateLimitBackoffMs(3)).toBe(180_000);
    expect(rateLimitBackoffMs(15)).toBe(RATE_LIMIT_MAX_BACKOFF_MS);
    expect(rateLimitBackoffMs(99)).toBe(900_000);
  });
});

describe("fetchQuotes orchestration", () => {
  test("200 single-symbol response produces one price update", async () => {
    const log: string[] = [];
    const fetcher = recordingFetcher(log, () => ({
      symbol: "AAPL",
      name: "Apple Inc",
      close: "200.5",
    }));
    const result = await fetchQuotes({
      holdings: [holding("AAPL")],
      metaByTicker: new Map(),
      apiKey: "key",
      now: NOW,
      fetcher,
      sleep: noSleep,
      isOnline: () => true,
    });

    expect(result.status).toBe("ok");
    expect(result.chunkCount).toBe(1);
    expect(result.requestedTickers).toEqual(["AAPL"]);
    expect(result.updates).toEqual([
      { ticker: "AAPL", name: "Apple Inc", price: 200.5, updatedAt: NOW },
    ]);
    expect(log).toEqual(["fetch:AAPL"]);
  });

  test("200 multi-symbol responses: two chunks, 60s apart, updates merged", async () => {
    const log: string[] = [];
    const sleeps: number[] = [];
    const tickers = Array.from({ length: 12 }, (_, i) => `T${i}`);
    const fetcher = recordingFetcher(log, (symbols) =>
      Object.fromEntries(
        symbols.map((symbol) => [symbol, { close: String(100 + Number(symbol.slice(1))) }]),
      ),
    );

    const result = await fetchQuotes({
      holdings: tickers.map((ticker) => holding(ticker)),
      metaByTicker: new Map(),
      apiKey: "key",
      now: NOW,
      fetcher,
      sleep: async (ms) => {
        sleeps.push(ms);
        log.push(`sleep:${ms}`);
      },
      isOnline: () => true,
    });

    expect(result.status).toBe("ok");
    expect(result.chunkCount).toBe(2);
    expect(result.requestedTickers).toEqual(tickers);
    expect(result.updates.map((u) => u.ticker)).toEqual(tickers);
    expect(result.updates.map((u) => u.price)).toEqual(tickers.map((_, i) => 100 + i));
    expect(sleeps).toEqual([CHUNK_SPACING_MS]);
    expect(CHUNK_SPACING_MS).toBe(60_000);
    expect(log).toEqual([
      `fetch:${tickers.slice(0, 8).join(",")}`,
      `sleep:${CHUNK_SPACING_MS}`,
      `fetch:${tickers.slice(8).join(",")}`,
    ]);
  });

  test("single chunk never sleeps", async () => {
    const sleeps: number[] = [];
    const result = await fetchQuotes({
      holdings: [holding("VOO")],
      metaByTicker: new Map(),
      apiKey: "key",
      now: NOW,
      fetcher: recordingFetcher(),
      sleep: async (ms) => {
        sleeps.push(ms);
      },
      isOnline: () => true,
    });
    expect(result.status).toBe("ok");
    expect(sleeps).toEqual([]);
  });

  test("HTTP 429 stops the run, keeps the cache and reports a retry window", async () => {
    const log: string[] = [];
    const sleeps: number[] = [];
    const tickers = Array.from({ length: 12 }, (_, i) => `T${i}`);
    const fetcher: QuoteFetcher = async (url) => {
      log.push(url);
      return jsonResponse({ code: 429, status: "error", message: "rate limited" }, 429);
    };

    const result = await fetchQuotes({
      holdings: tickers.map((ticker) => holding(ticker)),
      metaByTicker: new Map(),
      apiKey: "key",
      now: NOW,
      fetcher,
      sleep: async (ms) => {
        sleeps.push(ms);
      },
      isOnline: () => true,
    });

    expect(result.status).toBe("rate-limited");
    expect(result.updates).toEqual([]); // nothing overwrites the 1h cache
    expect(result.retryAfterMs).toBe(60_000);
    expect(log).toHaveLength(1); // stopped after the first chunk
    expect(sleeps).toEqual([]);
    expect(result.chunkCount).toBe(2);
  });

  test("top-level code 429 in a 200 body is also rate-limited, with growing backoff", async () => {
    const result = await fetchQuotes({
      holdings: [holding("VOO")],
      metaByTicker: new Map(),
      apiKey: "key",
      now: NOW,
      attempt: 4,
      fetcher: async () => jsonResponse({ code: 429, status: "error", message: "rate limited" }),
      sleep: noSleep,
      isOnline: () => true,
    });
    expect(result.status).toBe("rate-limited");
    expect(result.retryAfterMs).toBe(240_000);
    expect(result.error).toMatch(/429/);
  });

  test("network failure reports offline and keeps prior cache", async () => {
    const result = await fetchQuotes({
      holdings: [holding("VOO"), holding("QQQ")],
      metaByTicker: new Map(),
      apiKey: "key",
      now: NOW,
      fetcher: async () => {
        throw new TypeError("Failed to fetch");
      },
      sleep: noSleep,
      isOnline: () => true,
    });
    expect(result.status).toBe("offline");
    expect(result.updates).toEqual([]);
    expect(result.chunkCount).toBe(1);
  });

  test("a failure on the second chunk keeps the first chunk updates", async () => {
    const tickers = Array.from({ length: 10 }, (_, i) => `T${i}`);
    let call = 0;
    const fetcher: QuoteFetcher = async (url) => {
      call++;
      if (call === 1) {
        const symbols = (new URL(url).searchParams.get("symbol") ?? "").split(",");
        return jsonResponse(Object.fromEntries(symbols.map((s) => [s, { close: "42" }])));
      }
      throw new TypeError("Failed to fetch");
    };

    const result = await fetchQuotes({
      holdings: tickers.map((ticker) => holding(ticker)),
      metaByTicker: new Map(),
      apiKey: "key",
      now: NOW,
      fetcher,
      sleep: noSleep,
      isOnline: () => true,
    });

    expect(result.status).toBe("offline");
    expect(result.updates.map((u) => u.ticker)).toEqual(tickers.slice(0, 8));
  });

  test("offline or missing key short-circuits without a request", async () => {
    let called = 0;
    const fetcher: QuoteFetcher = async () => {
      called++;
      return jsonResponse({});
    };

    const offline = await fetchQuotes({
      holdings: [holding("VOO")],
      metaByTicker: new Map(),
      apiKey: "key",
      now: NOW,
      fetcher,
      sleep: noSleep,
      isOnline: () => false,
    });
    expect(offline.status).toBe("offline");

    const noKey = await fetchQuotes({
      holdings: [holding("VOO")],
      metaByTicker: new Map(),
      apiKey: "   ",
      now: NOW,
      fetcher,
      sleep: noSleep,
      isOnline: () => true,
    });
    expect(noKey.status).toBe("no-api-key");

    const noKeyAtAll = await fetchQuotes({
      holdings: [holding("VOO")],
      metaByTicker: new Map(),
      now: NOW,
      fetcher,
      sleep: noSleep,
      isOnline: () => true,
    });
    expect(noKeyAtAll.status).toBe("no-api-key");
    expect(called).toBe(0);
  });

  test("nothing stale means no request at all", async () => {
    let called = 0;
    const result = await fetchQuotes({
      holdings: [holding("VOO"), holding("CASH")],
      metaByTicker: new Map([["VOO", meta("VOO", 500, NOW - 1_000)]]),
      apiKey: "key",
      now: NOW,
      fetcher: async () => {
        called++;
        return jsonResponse({});
      },
      sleep: noSleep,
      isOnline: () => true,
    });
    expect(result).toEqual({ status: "ok", updates: [], requestedTickers: [], chunkCount: 0 });
    expect(called).toBe(0);
  });

  test("forceRefresh requests fresh tickers but still skips cash and manual", async () => {
    const log: string[] = [];
    const result = await fetchQuotes({
      holdings: [holding("VOO"), holding("SCHD"), holding("CASH"), holding("QQQ")],
      metaByTicker: new Map([
        ["VOO", meta("VOO", 500, NOW - 1_000)],
        ["SCHD", meta("SCHD", 80, NOW - 1_000)],
        ["QQQ", meta("QQQ", 400, NOW - 1_000, { isManualOverride: true })],
      ]),
      apiKey: "key",
      now: NOW,
      forceRefresh: true,
      fetcher: recordingFetcher(log),
      sleep: noSleep,
      isOnline: () => true,
    });
    expect(result.status).toBe("ok");
    expect(result.requestedTickers).toEqual(["VOO", "SCHD"]);
    expect(log).toEqual(["fetch:VOO,SCHD"]);
  });

  test("top-level API error surfaces code + message as an error result", async () => {
    const result = await fetchQuotes({
      holdings: [holding("VOO")],
      metaByTicker: new Map(),
      apiKey: "key",
      now: NOW,
      fetcher: async () =>
        jsonResponse({ code: 401, status: "error", message: "apikey is invalid or missing" }),
      sleep: noSleep,
      isOnline: () => true,
    });
    expect(result.status).toBe("error");
    expect(result.error).toBe("Twelve Data error 401: apikey is invalid or missing");
  });
});
