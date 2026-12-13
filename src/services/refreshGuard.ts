/**
 * One in-flight refresh, app-wide (SPEC §12: import must never run while a price
 * refresh is running — the refresh would write rows the import just replaced).
 *
 * Nothing calls `beginRefresh()` yet: `fetchQuotes` is not wired to the UI, so the
 * guard is honest today (`isRefreshInFlight()` is false) and becomes load-bearing the
 * moment the market-data refresh lands. The import path already checks it.
 */
let inFlight = false;

export function beginRefresh(): void {
  inFlight = true;
}

export function endRefresh(): void {
  inFlight = false;
}

export function isRefreshInFlight(): boolean {
  return inFlight;
}
