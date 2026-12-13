import type { Holding, TickerMeta } from "../types/portfolio";
import { beginRefresh, endRefresh, isRefreshInFlight } from "./refreshGuard";
import { fetchQuotes } from "./marketData";
import type { QuoteFetcher, QuoteFetchStatus } from "./marketData";

/**
 * The orchestrator T4 never had: `fetchQuotes` does the HTTP work, this decides
 * when it runs and writes the result back without destroying user intent.
 *
 * Two invariants it exists to protect:
 *
 *  1. A manual price is sacred. `selectStaleTickers` already excludes
 *     `isManualOverride` rows, and the write path here only touches `name`,
 *     `price` and `updatedAt` — never `targetPct` (drift) and never the flag
 *     itself. Replacing the row wholesale would undo T10's merge fix.
 *  2. The import path must not run mid-refresh. The guard is taken here for the
 *     whole run and released in `finally`, including on a thrown error.
 */

/**
 * Narrow port so the write path is testable without a live collection.
 *
 * `update` takes the three fields a refresh is allowed to touch, not the whole
 * `TickerMeta`: a draft typed as the full row cannot be satisfied by the store's
 * `WritableObjectDeep` draft (its numeric fields widen to `unknown`), and typing it
 * this way also documents what the write must not clobber.
 */
export interface MetaDraft {
  price: number;
  name: string;
  updatedAt: number;
}

export interface MetaWriter {
  has(ticker: string): boolean;
  update(ticker: string, mutate: (draft: MetaDraft) => void): void;
  insert(row: TickerMeta): void;
}

export interface RefreshDeps {
  holdings: readonly Holding[];
  metaByTicker: Map<string, TickerMeta>;
  tickerMeta: MetaWriter;
  apiKey?: string;
  now?: number;
  forceRefresh?: boolean;
  /** Injected in tests; defaults to global fetch. */
  fetcher?: QuoteFetcher;
}

export interface RefreshOutcome {
  /** `"busy"` is this layer's own: a refresh was already running. */
  status: QuoteFetchStatus | "busy";
  updated: number;
  requested: number;
  /** Present for `rate-limited`: how long to wait before the next attempt. */
  retryAfterMs?: number;
  error?: string;
}

/** Message for the freshness pill / settings status line. */
export function refreshMessage(outcome: RefreshOutcome): string {
  switch (outcome.status) {
    case "busy":
      return "A refresh is already running.";
    case "no-api-key":
      return "Add a Twelve Data key in Settings to fetch live prices.";
    case "offline":
      return "Offline — showing cached prices.";
    case "rate-limited": {
      const minutes = Math.max(1, Math.round((outcome.retryAfterMs ?? 60_000) / 60_000));
      return `Rate limited — cached prices kept. Try again in about ${minutes} min.`;
    }
    case "error":
      return outcome.error ? `Refresh failed: ${outcome.error}` : "Refresh failed.";
    default:
      return outcome.updated > 0
        ? `Updated ${outcome.updated} ${outcome.updated === 1 ? "price" : "prices"}.`
        : "Everything is up to date.";
  }
}

export async function refreshPrices(deps: RefreshDeps): Promise<RefreshOutcome> {
  if (isRefreshInFlight()) return { status: "busy", updated: 0, requested: 0 };

  beginRefresh();
  try {
    const result = await fetchQuotes({
      holdings: [...deps.holdings],
      metaByTicker: deps.metaByTicker,
      apiKey: deps.apiKey,
      now: deps.now,
      forceRefresh: deps.forceRefresh,
      fetcher: deps.fetcher,
      // No chunk spacing delay in the app either way — fetchQuotes only sleeps
      // between chunks, and a multi-chunk refresh is the rare case.
    });

    let updated = 0;
    for (const update of result.updates) {
      const existing = deps.metaByTicker.get(update.ticker);
      if (existing) {
        if (existing.isManualOverride) continue; // belt and braces: never overwrite
        deps.tickerMeta.update(update.ticker, (draft) => {
          draft.price = update.price;
          draft.name = update.name || existing.name;
          draft.updatedAt = update.updatedAt;
        });
      } else {
        deps.tickerMeta.insert({
          ticker: update.ticker,
          name: update.name || update.ticker,
          price: update.price,
          updatedAt: update.updatedAt,
        });
      }
      updated += 1;
    }

    return {
      status: result.status,
      updated,
      requested: result.requestedTickers.length,
      retryAfterMs: result.retryAfterMs,
      error: result.error,
    };
  } finally {
    endRefresh();
  }
}
