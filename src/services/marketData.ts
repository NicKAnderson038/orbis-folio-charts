import {
  CACHE_TTL_MS,
  CASH_PRICE,
  isCashSymbol,
  type Holding,
  type TickerMeta,
} from "../types/portfolio";

/** Ported from `spec/validated/marketData.ts` (SPEC §7). Pure except `fetchQuotes()`. */

export const QUOTE_BASE = "https://api.twelvedata.com/quote";
/** Free Basic plan is 8 API credits/minute and 1 credit per symbol. */
export const MAX_SYMBOLS_PER_REQUEST = 8;
/** Sequential chunk spacing — the per-minute credit cap is the binding constraint. */
export const CHUNK_SPACING_MS = 60_000;
/** Rate-limit backoff grows `60s * attempt`, capped at 15 minutes. */
export const RATE_LIMIT_BASE_BACKOFF_MS = 60_000;
export const RATE_LIMIT_MAX_BACKOFF_MS = 15 * 60_000;

export function buildQuoteUrl(tickers: string[], apiKey: string): string {
  if (!apiKey.trim()) throw new Error("Missing Twelve Data API key");
  const symbols = tickers.map((t) => t.trim().toUpperCase()).filter(Boolean);
  if (symbols.length === 0) throw new Error("No symbols to request");
  // Never string-concatenate: URL + searchParams does the encoding for us.
  const url = new URL(QUOTE_BASE);
  url.searchParams.set("symbol", symbols.join(","));
  url.searchParams.set("apikey", apiKey);
  return url.toString();
}

export function chunkSymbols(
  tickers: string[],
  maxPerRequest = MAX_SYMBOLS_PER_REQUEST,
): string[][] {
  if (!Number.isInteger(maxPerRequest) || maxPerRequest < 1) {
    throw new Error("maxPerRequest must be a positive integer");
  }
  const out: string[][] = [];
  for (let i = 0; i < tickers.length; i += maxPerRequest)
    out.push(tickers.slice(i, i + maxPerRequest));
  return out;
}

export function selectStaleTickers(
  holdings: Holding[],
  metaByTicker: Map<string, TickerMeta>,
  now: number,
  forceRefresh = false,
  ttlMs = CACHE_TTL_MS,
): string[] {
  const unique = [...new Set(holdings.map((h) => h.ticker.trim().toUpperCase()))];
  return unique.filter((ticker) => {
    if (isCashSymbol(ticker)) return false;
    const meta = metaByTicker.get(ticker);
    if (!meta) return true;
    if (meta.isManualOverride) return false;
    if (forceRefresh) return true;
    // `>=` not `>`: exactly one TTL old counts as stale.
    return now - meta.updatedAt >= ttlMs;
  });
}

export interface QuoteUpdate {
  ticker: string;
  name: string;
  price: number;
  updatedAt: number;
}

type QuoteRow = {
  symbol?: string | number;
  name?: string;
  close?: string | number;
  status?: string;
  code?: string | number;
  message?: string;
};

/** Normalizes both SingleQuoteResponse and MultiQuoteResponse shapes. */
export function parseQuotePayload(
  payload: unknown,
  now: number,
  existing: Map<string, TickerMeta>,
): QuoteUpdate[] {
  if (payload === null || typeof payload !== "object") return [];
  const root = payload as Record<string, unknown>;

  if (typeof root.code === "number" && root.status === "error") {
    throw new Error(
      `Twelve Data error ${String(root.code)}: ${typeof root.message === "string" ? root.message : "request failed"}`,
    );
  }

  const rows: Array<[string, QuoteRow]> = [];
  if (typeof root.symbol === "string") {
    rows.push([root.symbol, root as QuoteRow]);
  } else {
    for (const [key, value] of Object.entries(root)) {
      if (value && typeof value === "object") rows.push([key, value as QuoteRow]);
    }
  }

  const updates: QuoteUpdate[] = [];
  for (const [key, row] of rows) {
    const symbol = String(row.symbol ?? key)
      .trim()
      .toUpperCase();
    if (!symbol) continue;
    if (row.status === "error") continue; // per-symbol error: keep cached value
    const price =
      typeof row.close === "number" ? row.close : Number.parseFloat(String(row.close ?? ""));
    if (!Number.isFinite(price)) continue;
    const name =
      typeof row.name === "string" && row.name.trim()
        ? row.name.trim()
        : (existing.get(symbol)?.name ?? "");
    updates.push({ ticker: symbol, name, price, updatedAt: now });
  }
  return updates;
}

export function cashMeta(ticker: string, now: number): TickerMeta | null {
  const symbol = ticker.trim().toUpperCase();
  if (!isCashSymbol(symbol)) return null;
  return {
    ticker: symbol,
    name: "Money Market / Cash",
    price: CASH_PRICE,
    updatedAt: now,
    isManualOverride: true,
  };
}

/** Minimal response surface so tests can inject a plain object instead of a real `Response`. */
export interface QuoteResponseLike {
  ok: boolean;
  status: number;
  json(): Promise<unknown>;
}

export type QuoteFetcher = (url: string) => Promise<QuoteResponseLike>;

export type QuoteFetchStatus = "ok" | "offline" | "no-api-key" | "rate-limited" | "error";

export interface FetchQuotesResult {
  status: QuoteFetchStatus;
  /** Parsed price updates from whatever chunks did succeed. */
  updates: QuoteUpdate[];
  /** Symbols actually sent (post TTL/cash/manual filtering). */
  requestedTickers: string[];
  chunkCount: number;
  /** Present for `error` / `rate-limited`. */
  error?: string;
  /** Present for `rate-limited`: how long the caller should wait before retrying. */
  retryAfterMs?: number;
}

export interface FetchQuotesOptions {
  holdings: Holding[];
  metaByTicker: Map<string, TickerMeta>;
  apiKey?: string;
  /** Clock for TTL selection and `updatedAt`; defaults to `Date.now()`. */
  now?: number;
  forceRefresh?: boolean;
  /** Injected for tests; defaults to global `fetch`. */
  fetcher?: QuoteFetcher;
  /** Injected for tests so chunk spacing does not stall the suite. */
  sleep?: (ms: number) => Promise<void>;
  /** Injected for tests; defaults to `navigator.onLine`. */
  isOnline?: () => boolean;
  /** Consecutive rate-limit count, 1-based; drives the backoff. */
  attempt?: number;
}

const defaultFetcher: QuoteFetcher = (url) => fetch(url);

const defaultSleep = (ms: number): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, ms));

const defaultIsOnline = (): boolean =>
  typeof navigator === "undefined" || navigator.onLine !== false;

export function rateLimitBackoffMs(attempt = 1): number {
  const bounded = Math.max(1, Math.trunc(attempt));
  return Math.min(RATE_LIMIT_BASE_BACKOFF_MS * bounded, RATE_LIMIT_MAX_BACKOFF_MS);
}

const topLevelCode = (payload: unknown): unknown =>
  payload !== null && typeof payload === "object"
    ? (payload as Record<string, unknown>).code
    : undefined;

/**
 * Sequential chunked fetch of stale quotes (SPEC §7).
 *
 * - chunks of ≤ `MAX_SYMBOLS_PER_REQUEST`, spaced ≥60 s apart when more than one is needed;
 * - HTTP 429 or a top-level `code: 429` stops immediately and reports `rate-limited` (cached
 *   prices stay untouched);
 * - a network failure reports `offline` and keeps the cache;
 * - a top-level API error reports `error` with code + message for a single toast.
 */
export async function fetchQuotes(options: FetchQuotesOptions): Promise<FetchQuotesResult> {
  const {
    holdings,
    metaByTicker,
    apiKey,
    now = Date.now(),
    forceRefresh = false,
    fetcher = defaultFetcher,
    sleep = defaultSleep,
    isOnline = defaultIsOnline,
    attempt = 1,
  } = options;

  const base: FetchQuotesResult = {
    status: "ok",
    updates: [],
    requestedTickers: [],
    chunkCount: 0,
  };

  if (!apiKey?.trim()) return { ...base, status: "no-api-key" };
  if (!isOnline()) return { ...base, status: "offline" };

  const stale = selectStaleTickers(holdings, metaByTicker, now, forceRefresh);
  if (stale.length === 0) return base;

  const chunks = chunkSymbols(stale);
  const result: FetchQuotesResult = { ...base, requestedTickers: stale, chunkCount: chunks.length };

  for (let index = 0; index < chunks.length; index++) {
    const chunk = chunks[index]!;
    if (index > 0) await sleep(CHUNK_SPACING_MS);

    let response: QuoteResponseLike;
    try {
      response = await fetcher(buildQuoteUrl(chunk, apiKey));
    } catch {
      // Offline / DNS / CORS failure: serve whatever the collection already holds.
      return { ...result, status: "offline" };
    }

    if (response.status === 429) {
      return { ...result, status: "rate-limited", retryAfterMs: rateLimitBackoffMs(attempt) };
    }
    if (!response.ok) {
      return { ...result, status: "error", error: `Twelve Data HTTP ${response.status}` };
    }

    let payload: unknown;
    try {
      payload = await response.json();
    } catch {
      return { ...result, status: "error", error: "Twelve Data response was not valid JSON" };
    }

    try {
      result.updates.push(...parseQuotePayload(payload, now, metaByTicker));
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (topLevelCode(payload) === 429 || /\b429\b/.test(message)) {
        return {
          ...result,
          status: "rate-limited",
          error: message,
          retryAfterMs: rateLimitBackoffMs(attempt),
        };
      }
      return { ...result, status: "error", error: message };
    }
  }

  return result;
}
