import { useMemo, useState } from "react";

import { AccountFilter } from "./components/AccountFilter/AccountFilter";
import { BatchReviewModal } from "./components/BatchReviewModal/BatchReviewModal";
import { AllocationChart } from "./components/AllocationChart/AllocationChart";
import { HoldingModal } from "./components/HoldingModal/HoldingModal";
import { HoldingsList } from "./components/HoldingsList/HoldingsList";
import { SettingsDrawer } from "./components/SettingsDrawer/SettingsDrawer";
import { VoiceControlBar } from "./components/VoiceControlBar/VoiceControlBar";
import {
  backupFileName,
  buildBackup,
  parseBackup,
  serializeBackup,
  smuggledApiKey,
} from "./db/backup";
import { existingSharesFor, holdingFromForm } from "./db/holdingWrite";
import { useCollections, usePortfolioQuery } from "./db/usePortfolioQuery";
import { formatShares } from "./lib/formatShares";
import type { BatchHoldingFormValues, HoldingFormValues } from "./schemas/portfolioSchema";
import { ACCOUNT_TYPES } from "./types/portfolio";
import type { AccountType, AggregatedPosition } from "./types/portfolio";
import { refreshMessage, refreshPrices } from "./services/refresh";
import type { MetaDraft, MetaWriter } from "./services/refresh";
import { isRefreshInFlight } from "./services/refreshGuard";
import { selectStaleTickers } from "./services/marketData";
import { buildReadoutText, useVoiceTelemetry } from "./voice/useVoiceTelemetry";
import type { ParsedItem, TickerHint } from "./voice/voiceParser";

/* ------------------------------------------------------------------ format -- */

function formatUsd(value: number): string {
  const [whole, cents] = Math.abs(value).toFixed(2).split(".");
  const grouped = (whole ?? "0").replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  return `${value < 0 ? "-" : ""}$${grouped}.${cents ?? "00"}`;
}

/** Prefill payload for editing one account's slice of a ticker. */
function editPrefill(
  position: AggregatedPosition,
  account: AccountType,
  shares: number,
): ParsedItem {
  return {
    account,
    mode: "set",
    ticker: position.ticker,
    name: position.name.trim() || null,
    shares,
    unresolved: false,
    unresolvedTokens: [],
  };
}

/* -------------------------------------------------------------------- app -- */

/**
 * Portfolio screen: the read path (`usePortfolioQuery`), the two write paths
 * (holding modal, account filter -> settings row) and every consumer of them —
 * chart, holdings list, voice bar. Shell v1's throwaway table is gone.
 */
export default function App() {
  const portfolio = usePortfolioQuery();
  const voiceTickers: TickerHint[] = useMemo(
    () => [...portfolio.metaByTicker.values()].map(({ ticker, name }) => ({ ticker, name })),
    [portfolio.metaByTicker],
  );

  const voice = useVoiceTelemetry({
    tickers: voiceTickers,
    onResult: (_transcript, parsed) => {
      if (parsed.command) {
        handleActiveAccounts(parsed.command.activeAccounts);
        return;
      }
      if (parsed.items.length > 1) {
        setBatchItems(parsed.items);
        return;
      }
      const [item] = parsed.items;
      if (item) {
        setLastParsed(item);
        setPrefill(item);
        setAddOpen(true);
      }
    },
  });
  const { collections } = useCollections();

  const [addOpen, setAddOpen] = useState(false);
  const [prefill, setPrefill] = useState<ParsedItem | null>(null);
  /** Last successfully parsed dictation — the header button reuses its ticker. */
  const [lastParsed, setLastParsed] = useState<ParsedItem | null>(null);
  /** Multi-item utterances land here for review before anything is written. */
  const [batchItems, setBatchItems] = useState<ParsedItem[] | null>(null);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [settingsStatus, setSettingsStatus] = useState("");
  const [refreshing, setRefreshing] = useState(false);
  const [refreshNote, setRefreshNote] = useState("");

  const privacyMode = portfolio.settingsRow?.privacyMode ?? false;

  const readoutText = useMemo(
    () =>
      buildReadoutText(portfolio.positions, {
        activeAccounts: portfolio.activeAccounts,
        privacyMode,
      }),
    [portfolio.positions, portfolio.activeAccounts, privacyMode],
  );

  const { positions, filteredTotalValue, activeAccounts, settingsRow } = portfolio;
  const hasPositions = positions.length > 0;

  function handleActiveAccounts(next: AccountType[]): void {
    if (!collections || next.length === 0) return;
    if (settingsRow) {
      // Mutate the stored row: an apiKey must survive a filter change.
      collections.settings.update(settingsRow.id, (draft) => {
        draft.activeAccounts = next;
      });
      return;
    }
    collections.settings.insert({ id: "user-settings", activeAccounts: next, privacyMode: false });
  }

  function writeHolding(values: HoldingFormValues): void {
    if (!collections) {
      console.error("[orbis-folio] Storage unavailable — holding not saved");
      return;
    }
    const ticker = values.ticker.trim().toUpperCase();
    const existing = existingSharesFor(portfolio.holdings, values.account, ticker);
    const existingMeta = portfolio.metaByTicker.get(ticker) ?? null;
    const plan = holdingFromForm(values, existing, Date.now(), existingMeta);

    if (plan.meta) {
      const meta = plan.meta;
      // Replace, never clobber: a price edit must keep the stored targetPct (drift)
      // and the manual-override flag (otherwise market data overwrites the price).
      if (plan.updatesExistingMeta) {
        collections.tickerMeta.update(meta.ticker, (draft) => {
          draft.name = meta.name;
          draft.price = meta.price;
          draft.updatedAt = meta.updatedAt;
          if (meta.targetPct !== undefined) draft.targetPct = meta.targetPct;
          if (meta.isManualOverride !== undefined) draft.isManualOverride = meta.isManualOverride;
        });
      } else {
        collections.tickerMeta.insert(meta);
      }
    }

    if (existing !== null) {
      collections.holdings.update(plan.holding.id, (draft) => {
        draft.shares = plan.holding.shares;
      });
    } else {
      collections.holdings.insert(plan.holding);
    }
  }

  const staleCount = useMemo(
    () => selectStaleTickers([...portfolio.holdings], portfolio.metaByTicker, Date.now()).length,
    [portfolio.holdings, portfolio.metaByTicker],
  );

  async function handleRefresh(forceRefresh = false): Promise<void> {
    if (!collections) return;
    const writer: MetaWriter = {
      has: (ticker) => portfolio.metaByTicker.has(ticker),
      update: (ticker, mutate) =>
        collections.tickerMeta.update(ticker, (draft) => mutate(draft as unknown as MetaDraft)),
      insert: (row) => collections.tickerMeta.insert(row),
    };
    setRefreshing(true);
    setRefreshNote("Refreshing prices…");
    try {
      const outcome = await refreshPrices({
        holdings: portfolio.holdings,
        metaByTicker: portfolio.metaByTicker,
        tickerMeta: writer,
        apiKey: settingsRow?.apiKey,
        forceRefresh,
      });
      setRefreshNote(refreshMessage(outcome));
    } catch (error) {
      console.error("[orbis-folio] refresh failed", error);
      setRefreshNote("Refresh failed — cached prices kept.");
    } finally {
      setRefreshing(false);
    }
  }

  /**
   * Delete a position: every account row that holds the ticker, since the action lives
   * on the card rather than the account row. `tickerMeta` is deliberately left alone —
   * it survives a re-add, and deleting it would take the price with it.
   */
  async function deleteHolding(ticker: string): Promise<void> {
    if (!collections) return;
    const rows = portfolio.holdings.filter((row) => row.ticker === ticker);
    try {
      for (const row of rows) collections.holdings.delete(row.id);
    } catch (error) {
      console.error("[orbis-folio] delete failed", error);
      return;
    }
    // A queued dictation for the ticker that just vanished must not reopen prefilled.
    setLastParsed((current) =>
      current && typeof current.ticker === "string" && current.ticker.toUpperCase() === ticker
        ? null
        : current,
    );
    setPrefill(null);
  }

  function persistSettings(patch: {
    activeAccounts?: AccountType[];
    privacyMode?: boolean;
    apiKey?: string | null;
  }): void {
    if (!collections) return;
    if (settingsRow) {
      collections.settings.update(settingsRow.id, (draft) => {
        if (patch.activeAccounts) draft.activeAccounts = patch.activeAccounts;
        if (patch.privacyMode !== undefined) draft.privacyMode = patch.privacyMode;
        if (patch.apiKey === null) delete draft.apiKey;
        else if (patch.apiKey !== undefined) draft.apiKey = patch.apiKey;
      });
      return;
    }
    const row = {
      id: "user-settings" as const,
      activeAccounts: patch.activeAccounts ?? [...ACCOUNT_TYPES],
      privacyMode: patch.privacyMode ?? false,
      ...(patch.apiKey ? { apiKey: patch.apiKey } : {}),
    };
    collections.settings.insert(row);
  }

  function handleExport(): void {
    const payload = buildBackup({
      holdings: portfolio.holdings,
      tickerMeta: [...portfolio.metaByTicker.values()],
      snapshots: portfolio.snapshots,
      settings: settingsRow,
    });
    const blob = new Blob([serializeBackup(payload)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = backupFileName();
    anchor.click();
    // Deferred: revoking synchronously races the download in Firefox.
    window.setTimeout(() => URL.revokeObjectURL(url), 10_000);
    setSettingsStatus(`Exported ${payload.holdings.length} holdings.`);
  }

  async function handleImport(file: File): Promise<void> {
    if (!collections) return;

    // SPEC §12: a refresh in flight would write rows this import just replaced.
    if (isRefreshInFlight()) {
      setSettingsStatus("A price refresh is running — try importing again in a moment.");
      return;
    }

    let text: string;
    try {
      text = await file.text();
    } catch {
      setSettingsStatus("That file could not be read.");
      return;
    }

    const result = parseBackup(text);
    if (!result.ok) {
      setSettingsStatus(result.error);
      return;
    }

    try {
      // `importData` validates and replaces each store atomically; a failure keeps
      // the previous rows. The manual delete-then-insert loop this replaces could
      // lose the portfolio halfway through a quota error.
      await collections.holdings.utils.importData(result.payload.holdings);
      await collections.tickerMeta.utils.importData(result.payload.tickerMeta);
      await collections.snapshots.utils.importData(result.payload.snapshots);
      // Settings is localStorage-backed, so it has no importData: update the row and
      // keep the apiKey that is already on this device.
      persistSettings({
        activeAccounts: result.payload.settings.activeAccounts ?? [...ACCOUNT_TYPES],
        privacyMode: result.payload.settings.privacyMode ?? false,
      });
    } catch (error) {
      console.error("[orbis-folio] import failed", error);
      setSettingsStatus("Import failed — the previous data was kept.");
      return;
    }

    setSettingsStatus(
      smuggledApiKey(text)
        ? `Imported ${result.payload.holdings.length} holdings. The API key in that file was ignored.`
        : `Imported ${result.payload.holdings.length} holdings.`,
    );
  }

  function handleClearAll(): void {
    if (!collections) return;
    for (const holding of portfolio.holdings) collections.holdings.delete(holding.id);
    for (const ticker of portfolio.metaByTicker.keys()) collections.tickerMeta.delete(ticker);
    for (const snapshot of portfolio.snapshots) collections.snapshots.delete(snapshot.date);
    if (settingsRow) collections.settings.delete(settingsRow.id);
    setSettingsStatus("All local data cleared.");
    setSettingsOpen(false);
  }

  function handleSubmit(values: HoldingFormValues): void {
    writeHolding(values);
    setAddOpen(false);
    setPrefill(null);
    setLastParsed(null);
  }

  /** Batch save is all-or-nothing: the modal validated the rows as a unit. */
  function handleBatchSubmit(values: BatchHoldingFormValues): void {
    for (const row of values.items) writeHolding(row);
    setBatchItems(null);
  }

  function openEdit(position: AggregatedPosition): void {
    // The card is ticker-level, the modal is account-level: prefill the account the
    // user is most likely editing — the one holding the largest slice.
    const { account, shares } = ACCOUNT_TYPES.map((type) => ({
      account: type,
      shares: position.accountBreakdown[type] ?? 0,
    })).reduce((best, row) => (row.shares > best.shares ? row : best));
    setPrefill(editPrefill(position, account, shares));
    setAddOpen(true);
  }

  return (
    <div className="app-shell">
      <header className="app-header">
        <h1 className="app-title">Orbis Folio</h1>
        <div className="app-header-actions">
          <span className="app-pill" data-state={hasPositions ? "ready" : "idle"}>
            {hasPositions ? `${positions.length} POSITIONS` : "NO HOLDINGS"}
          </span>
          <button type="button" className="app-settings" onClick={() => setSettingsOpen(true)}>
            Settings
          </button>
        </div>
      </header>

      <main className="app-main">
        <section className="app-card">
          <p className="app-total numeric" data-numeric>
            {privacyMode ? "•••" : formatUsd(filteredTotalValue)}
          </p>
          <p className="app-hint">
            {hasPositions
              ? "Manual prices only until the market-data key is set."
              : "Add a holding to see the allocation."}
          </p>
          <div className="app-actions">
            <button
              type="button"
              className="app-add"
              onClick={() => {
                // Carry the last dictation over: dismissing the modal used to lose it.
                setPrefill(lastParsed);
                setAddOpen(true);
              }}
            >
              Add holding
            </button>
            <button
              type="button"
              className="app-refresh"
              onClick={() => void handleRefresh(false)}
              disabled={refreshing}
            >
              {refreshing ? "Refreshing…" : "Refresh"}
            </button>
            <span
              className="app-freshness"
              data-state={staleCount === 0 && hasPositions ? "fresh" : "stale"}
            >
              {!hasPositions
                ? "NO PRICES"
                : staleCount === 0
                  ? "PRICES CURRENT"
                  : `${staleCount} PRICE${staleCount === 1 ? "" : "S"} STALE`}
            </span>
          </div>
          {refreshNote ? (
            <p className="app-hint" role="status">
              {refreshNote}
            </p>
          ) : null}
        </section>

        <VoiceControlBar voice={voice} readoutText={readoutText} />

        <AccountFilter
          active={activeAccounts}
          onChange={handleActiveAccounts}
          refusalMessage="At least one account must stay active."
        />

        <AllocationChart
          positions={positions}
          activeAccounts={activeAccounts}
          total={filteredTotalValue}
          formatValue={formatUsd}
          privacyMode={privacyMode}
        />

        <section className="app-card">
          <h2 className="app-section-title">Holdings</h2>
          <HoldingsList
            positions={positions}
            formatValue={formatUsd}
            formatShares={formatShares}
            onEdit={openEdit}
            onDelete={(position) => {
              void deleteHolding(position.ticker);
            }}
            privacyMode={privacyMode}
          />
        </section>
      </main>

      <SettingsDrawer
        open={settingsOpen}
        onClose={() => setSettingsOpen(false)}
        apiKey={settingsRow?.apiKey ?? ""}
        privacyMode={privacyMode}
        status={settingsStatus}
        onSaveApiKey={(key) => {
          persistSettings({ apiKey: key.length > 0 ? key : null });
          setSettingsStatus(key.length > 0 ? "Key saved on this device." : "Key removed.");
        }}
        onTogglePrivacy={(next) => persistSettings({ privacyMode: next })}
        onExport={handleExport}
        onImport={handleImport}
        onClearAll={handleClearAll}
      />

      <BatchReviewModal
        open={batchItems !== null}
        items={batchItems ?? []}
        onCancel={() => setBatchItems(null)}
        onSubmit={handleBatchSubmit}
      />

      <HoldingModal
        open={addOpen}
        parsed={prefill}
        defaults={{ account: prefill?.account ?? ACCOUNT_TYPES[0] }}
        voice={voice}
        existingShares={(account, ticker) => existingSharesFor(portfolio.holdings, account, ticker)}
        onCancel={() => setAddOpen(false)}
        onSubmit={handleSubmit}
      />
    </div>
  );
}
