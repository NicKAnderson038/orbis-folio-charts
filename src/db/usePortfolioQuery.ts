import { useLiveQuery } from "@tanstack/react-db";
import { useEffect, useMemo, useState } from "react";

import type {
  AccountType,
  AggregatedPosition,
  Holding,
  PortfolioSnapshot,
  TickerMeta,
} from "../types/portfolio";
import type { SettingsRow } from "../schemas/portfolioSchema";
import {
  aggregatePositions,
  resolveActiveAccounts,
  toTickerMetaMap,
  totalMarketValue,
} from "./aggregate";
import { initCollections } from "./collections";
import type { Collections } from "./collections";

export interface PortfolioQueryResult {
  /** Aggregated rows for the active accounts, already percent-allocated and sorted. */
  positions: AggregatedPosition[];
  /** Raw holding rows (all accounts) — the shell needs them for Set/Add maths. */
  holdings: Holding[];
  /** Snapshot rows — carried through export, import and clear-all. */
  snapshots: PortfolioSnapshot[];
  /** The stored settings row, or null before the user has changed anything. */
  settingsRow: SettingsRow | null;
  /** Ticker metadata by upper-case ticker — the write path merges into these rows. */
  metaByTicker: Map<string, TickerMeta>;
  /** Sum of the filtered `marketValue`s — the header hero number. */
  filteredTotalValue: number;
  activeAccounts: AccountType[];
  /** No collection has published rows yet (bootstrap or IndexedDB hydration). */
  isLoading: boolean;
  /** Bootstrap finished and the live queries are serving rows. */
  isReady: boolean;
  /** The first load failed, e.g. an unreadable store. */
  isError: boolean;
}

/**
 * Memoised bootstrap result. `main.tsx` awaits `initCollections()` before it
 * renders, so in the app this is already populated on the first render; the
 * effect only matters for a component mounted before that gate, and for
 * remounts (StrictMode renders twice).
 */
let resolvedCollections: Collections | null = null;

export function useCollections(): { collections: Collections | null; failed: boolean } {
  const [collections, setCollections] = useState<Collections | null>(resolvedCollections);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    if (resolvedCollections) {
      setCollections(resolvedCollections);
      return;
    }

    let active = true;
    initCollections().then(
      (next) => {
        resolvedCollections = next;
        if (active) setCollections(next);
      },
      (error: unknown) => {
        // §13: storage unavailable (private mode, blocked upgrade) is not fatal,
        // but it must not read as an endless "loading" either.
        console.error("[orbis-folio] Storage unavailable — data will not persist", error);
        if (active) setFailed(true);
      },
    );

    return () => {
      active = false;
    };
  }, []);

  return { collections, failed };
}

/**
 * The single read path for the portfolio screen (SPEC §10): live rows from
 * `holdings`, `tickerMeta` and the localStorage-backed `settings`, folded
 * through the pure aggregation pipeline.
 *
 * No mirrored React state: every row change re-runs the query, then the
 * `useMemo`s re-derive positions. Percentages come out of `aggregatePositions`
 * already allocated, so consumers only format them.
 */
export function usePortfolioQuery(): PortfolioQueryResult {
  const { collections, failed } = useCollections();

  // Returning `undefined` disables the query until bootstrap resolves, which
  // keeps the hook order stable across the not-ready render.
  const holdingsQuery = useLiveQuery((q) =>
    collections ? q.from({ holdings: collections.holdings }) : undefined,
  );
  const tickerMetaQuery = useLiveQuery((q) =>
    collections ? q.from({ tickerMeta: collections.tickerMeta }) : undefined,
  );
  const snapshotsQuery = useLiveQuery((q) =>
    collections ? q.from({ snapshots: collections.snapshots }) : undefined,
  );
  const settingsQuery = useLiveQuery((q) =>
    collections ? q.from({ settings: collections.settings }) : undefined,
  );

  const metaByTicker = useMemo(
    () => toTickerMetaMap(tickerMetaQuery.data ?? []),
    [tickerMetaQuery.data],
  );
  const activeAccounts = useMemo(
    () => resolveActiveAccounts(settingsQuery.data),
    [settingsQuery.data],
  );
  const positions = useMemo(
    () => aggregatePositions(holdingsQuery.data ?? [], metaByTicker, activeAccounts),
    [holdingsQuery.data, metaByTicker, activeAccounts],
  );
  const filteredTotalValue = useMemo(() => totalMarketValue(positions), [positions]);

  const queries = [holdingsQuery, tickerMetaQuery, snapshotsQuery, settingsQuery];

  return {
    positions,
    holdings: holdingsQuery.data ?? [],
    snapshots: snapshotsQuery.data ?? [],
    settingsRow: settingsQuery.data?.[0] ?? null,
    metaByTicker,
    filteredTotalValue,
    activeAccounts,
    isLoading: !failed && (collections === null || queries.some((query) => query.isLoading)),
    isReady: !failed && collections !== null && queries.every((query) => query.isReady),
    isError: failed || queries.some((query) => query.isLoadingError || query.isCrashed),
  };
}
