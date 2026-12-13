import type { AccountSlice } from "./accountSlices";

export interface TooltipLines {
  badge: string;
  /** Second line, only when it says something the badge does not. */
  label?: string;
}

/**
 * What the donut tooltip should print (SPEC §10: ticker badge above the name).
 *
 * The badge always shows the key (ticker, or the account for a By Account slice).
 * The name line is suppressed when it would repeat the badge case-insensitively —
 * otherwise By Account reads "taxable" above "Taxable", and a position with no
 * name reads "VOO" above "VOO".
 */
export function tooltipLines(slice: Pick<AccountSlice, "key" | "label">): TooltipLines {
  const badge = slice.key.trim();
  const label = slice.label.trim();
  if (!label || label.toUpperCase() === badge.toUpperCase()) return { badge };
  return { badge, label };
}
