import { CACHE_TTL_MS, CASH_PRICE, isCashSymbol, type Holding, type TickerMeta } from "./types";

export const QUOTE_BASE = "https://api.twelvedata.com/quote";
/** Free Basic plan is 8 API credits/minute and 1 credit per symbol. */
export const MAX_SYMBOLS_PER_REQUEST = 8;

export function buildQuoteUrl(tickers: string[], apiKey: string): string {
  if (!apiKey.trim()) throw new Error("Missing Twelve Data API key");
  const symbols = tickers.map((t) => t.trim().toUpperCase()).filter(Boolean);
  if (symbols.length === 0) throw new Error("No symbols to request");
  const url = new URL(QUOTE_BASE);
  url.searchParams.set("symbol", symbols.join(","));
  url.searchParams.set("apikey", apiKey);
  return url.toString();
}

export function chunkSymbols(
  tickers: string[],
  maxPerRequest = MAX_SYMBOLS_PER_REQUEST,
): string[][] {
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

  if (typeof root.code === "number" && typeof root.status === "string" && root.status === "error") {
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
