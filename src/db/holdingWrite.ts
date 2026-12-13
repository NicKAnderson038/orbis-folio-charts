import type { HoldingFormValues } from "../schemas/portfolioSchema";
import type { Holding, TickerMeta } from "../types/portfolio";
import { applySharesMode } from "../components/HoldingModal/holdingForm";

/**
 * Pure translation from a validated `holdingFormSchema` payload to the rows the
 * shell writes: the holding, and — only when the user actually typed a price or a
 * target — the `tickerMeta` row that gives it a market value.
 *
 * `existingMeta` is load-bearing. Without it, an edit that changed only the price
 * replaced the whole meta row and silently dropped `targetPct` (drift went to "—")
 * and `isManualOverride` (the next market-data refresh then overwrote the price the
 * user had pinned by hand). A shares-only edit must not touch meta at all.
 */

export type MetaWrite = Pick<
  TickerMeta,
  "ticker" | "name" | "price" | "targetPct" | "updatedAt" | "isManualOverride"
>;

export interface HoldingWritePlan {
  holding: Holding;
  /** Present only when the form carried a price or a target. */
  meta?: MetaWrite;
  /** True when the meta row already exists, so the caller updates instead of inserting. */
  updatesExistingMeta: boolean;
}

export function holdingFromForm(
  values: HoldingFormValues,
  existingShares: number | null,
  now: number,
  existingMeta?: TickerMeta | null,
): HoldingWritePlan {
  const ticker = values.ticker.trim().toUpperCase();
  const account = values.account;
  const shares = applySharesMode(existingShares, values.shares, values.mode);

  const holding: Holding = { id: `${account}:${ticker}`, account, ticker, shares };
  const updatesExistingMeta = existingMeta != null;

  const hasPrice = values.price !== undefined;
  const hasTarget = values.targetPct !== undefined;

  // Shares-only edit: leave the meta row alone, including its `updatedAt`.
  if (!hasPrice && !hasTarget) return { holding, updatesExistingMeta };

  const typedName = values.name?.trim() ?? "";
  const meta: MetaWrite = {
    ticker,
    name: typedName || existingMeta?.name || ticker,
    price: hasPrice ? (values.price as number) : (existingMeta?.price ?? 0),
    updatedAt: now,
    // A typed price is a manual override: market data must stop overwriting it.
    isManualOverride: hasPrice ? true : existingMeta?.isManualOverride,
  };

  const targetPct = hasTarget ? values.targetPct : existingMeta?.targetPct;
  if (targetPct !== undefined) meta.targetPct = targetPct;

  return { holding, meta, updatesExistingMeta };
}

/** Shares already held for this account+ticker, or null when it is a new row. */
export function existingSharesFor(
  holdings: readonly Holding[],
  account: string,
  ticker: string,
): number | null {
  const wanted = ticker.trim().toUpperCase();
  const row = holdings.find(
    (holding) => holding.account === account && holding.ticker.trim().toUpperCase() === wanted,
  );
  return row ? row.shares : null;
}
