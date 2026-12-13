/**
 * Share-count formatting shared by the read-aloud text and the modals.
 *
 * `toFixed(4)` alone renders every holding below 0.00005 as "0", which is a lie
 * for a real (if small) position: `buildReadoutText` keeps rows on
 * `totalShares > 0`, so "0 shares" would be spoken for something the user holds.
 * Below the 4-decimal floor we widen to enough significant digits instead.
 */
export function formatShares(value: number): string {
  if (!Number.isFinite(value) || value === 0) return "0";

  const absolute = Math.abs(value);
  const decimals = absolute >= 0.0001 ? 4 : Math.min(10, Math.ceil(-Math.log10(absolute)) + 1);

  return value
    .toFixed(decimals)
    .replace(/\.?0+$/, "")
    .replace(/-0$/, "0");
}
