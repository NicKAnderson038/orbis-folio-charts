import { useMemo, useState } from "react";
import { Cell, Pie, PieChart, ResponsiveContainer, Tooltip } from "recharts";

import { accountSlices, sliceColor, tickerSlices } from "../../lib/accountSlices";
import { tooltipLines } from "../../lib/tooltipLines";
import type { AccountSlice } from "../../lib/accountSlices";
import type { AccountType, AggregatedPosition } from "../../types/portfolio";
import styles from "./AllocationChart.module.css";

export type AllocationMode = "ticker" | "account";

export interface AllocationChartProps {
  positions: readonly AggregatedPosition[];
  activeAccounts: readonly AccountType[];
  /** Filtered total, shown in the middle of the donut. */
  total: number;
  formatValue: (value: number) => string;
  /** SPEC §16: dollars blurred (percentage stays readable). */
  privacyMode?: boolean;
}

interface TooltipPayload {
  active?: boolean;
  payload?: Array<{ payload?: AccountSlice }>;
  privacyMode?: boolean;
  /** The same formatter the rest of the app uses, so units never differ. */
  formatValue?: (value: number) => string;
}

/** Touch-friendly tooltip: ticker badge, full name, value and percentage. */
function SliceTooltip({ active, payload, privacyMode, formatValue }: TooltipPayload) {
  const slice = payload?.[0]?.payload;
  if (!active || !slice) return null;
  const lines = tooltipLines(slice);
  return (
    <div className={styles.tooltip}>
      <span className={styles.badge}>{lines.badge}</span>
      {lines.label ? <strong className={styles.tooltipLabel}>{lines.label}</strong> : null}
      {privacyMode ? null : (
        <span className={styles.tooltipRow}>
          {formatValue ? formatValue(slice.value) : slice.value.toFixed(2)}
        </span>
      )}
      <span className={styles.tooltipRow}>{slice.pct.toFixed(2)}%</span>
    </div>
  );
}

/**
 * Allocation donut (SPEC §10): By Ticker / By Account, fixed geometry, filtered
 * total centred, and slice colours cycled from the palette so any count renders.
 */
export function AllocationChart({
  positions,
  activeAccounts,
  total,
  formatValue,
  privacyMode = false,
}: AllocationChartProps) {
  const [mode, setMode] = useState<AllocationMode>("ticker");

  const slices = useMemo(
    () => (mode === "ticker" ? tickerSlices(positions) : accountSlices(positions, activeAccounts)),
    [mode, positions, activeAccounts],
  );

  const hasSlices = slices.some((slice) => slice.value > 0);

  return (
    <section className={styles.card} aria-label="Allocation">
      <div className={styles.modes} role="group" aria-label="Group allocation by">
        <button
          type="button"
          className={mode === "ticker" ? styles.modeOn : styles.mode}
          aria-pressed={mode === "ticker"}
          onClick={() => setMode("ticker")}
        >
          By Ticker
        </button>
        <button
          type="button"
          className={mode === "account" ? styles.modeOn : styles.mode}
          aria-pressed={mode === "account"}
          onClick={() => setMode("account")}
        >
          By Account
        </button>
      </div>

      <div className={styles.chartWrap}>
        {hasSlices ? (
          <ResponsiveContainer width="100%" height={240}>
            <PieChart>
              <Pie
                data={slices}
                dataKey="value"
                nameKey="label"
                innerRadius="64%"
                outerRadius="90%"
                paddingAngle={3}
                cornerRadius={6}
                stroke="none"
                isAnimationActive={false}
              >
                {slices.map((slice, index) => (
                  <Cell key={slice.key} fill={sliceColor(index)} />
                ))}
              </Pie>
              <Tooltip
                content={<SliceTooltip privacyMode={privacyMode} formatValue={formatValue} />}
                // Recharts positions the tooltip in its own wrapper: the stacking
                // order has to be raised there, not on the inner div.
                wrapperStyle={{ zIndex: 20, outline: "none" }}
              />
            </PieChart>
          </ResponsiveContainer>
        ) : (
          <p className={styles.empty}>Nothing to allocate yet.</p>
        )}

        <div className={styles.center} aria-hidden={!hasSlices}>
          <span className={styles.centerLabel}>Total</span>
          <strong className={`${styles.centerValue} numeric`} data-numeric>
            {privacyMode ? "•••" : formatValue(total)}
          </strong>
        </div>
      </div>
    </section>
  );
}
