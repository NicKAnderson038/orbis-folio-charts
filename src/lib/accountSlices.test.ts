import { describe, expect, test } from "vite-plus/test";

import type { AggregatedPosition } from "../types/portfolio";
import { accountSlices, sliceColor, tickerSlices, toggleAccount } from "./accountSlices";

function position(overrides: Partial<AggregatedPosition> = {}): AggregatedPosition {
  return {
    ticker: "VOO",
    name: "Vanguard S&P 500",
    totalShares: 10,
    accountBreakdown: { taxable: 6, roth: 4 },
    marketValue: 1_000,
    allocationPct: 100,
    driftPct: 0,
    ...overrides,
  } as AggregatedPosition;
}

describe("toggleAccount", () => {
  test("removes an account that is active", () => {
    expect(toggleAccount(["taxable", "roth"], "roth")).toEqual(["taxable"]);
  });

  test("adds an account that is inactive, in canonical order", () => {
    expect(toggleAccount(["roth"], "taxable")).toEqual(["taxable", "roth"]);
  });

  test("refuses to empty the set (SPEC §10: never zero active)", () => {
    expect(toggleAccount(["roth"], "roth")).toBeNull();
  });

  test("is idempotent across a double toggle", () => {
    const once = toggleAccount(["taxable", "roth", "traditional"], "roth");
    expect(once).not.toBeNull();
    expect(toggleAccount(once ?? [], "roth")).toEqual(["taxable", "roth", "traditional"]);
  });
});

describe("accountSlices", () => {
  test("splits a position's value by its per-account shares", () => {
    const slices = accountSlices([position()], ["taxable", "roth"]);
    expect(slices.map((slice) => slice.key)).toEqual(["taxable", "roth"]);
    expect(slices[0]?.value).toBeCloseTo(600, 6);
    expect(slices[1]?.value).toBeCloseTo(400, 6);
    expect(slices[0]?.pct).toBeCloseTo(60, 6);
  });

  test("only the active accounts appear", () => {
    const slices = accountSlices([position()], ["roth"]);
    expect(slices).toHaveLength(1);
    expect(slices[0]?.key).toBe("roth");
  });

  test("a zero total yields zero percentages rather than NaN", () => {
    const slices = accountSlices([position({ marketValue: 0 })], ["taxable", "roth"]);
    expect(slices.every((slice) => slice.pct === 0)).toBe(true);
  });

  test("an empty portfolio yields zeroed slices for the active accounts", () => {
    const slices = accountSlices([], ["taxable", "roth", "traditional"]);
    expect(slices).toHaveLength(3);
    expect(slices.every((slice) => slice.value === 0 && slice.pct === 0)).toBe(true);
  });
});

describe("tickerSlices", () => {
  test("labels a slice with the name, falling back to the ticker", () => {
    const slices = tickerSlices([
      position(),
      position({ ticker: "QQQ", name: "qqq", marketValue: 1_000 }),
    ]);
    expect(slices[0]?.label).toBe("Vanguard S&P 500");
    expect(slices[1]?.label).toBe("QQQ");
  });

  test("percentages are the aggregate's rounded values, never re-derived", () => {
    // SPEC §8: the slice must show the largest-remainder value the aggregate
    // already rounded. A 1/3 split rounding to 33.34 / 33.33 / 33.33 must stay
    // that way in the tooltip rather than drift to 33.33 / 33.33 / 33.34.
    const slices = tickerSlices([
      position({ ticker: "A", marketValue: 750, allocationPct: 33.34 }),
      position({ ticker: "B", marketValue: 250, allocationPct: 33.33 }),
    ]);
    expect(slices[0]?.pct).toBe(33.34);
    expect(slices[1]?.pct).toBe(33.33);
  });
});

describe("sliceColor", () => {
  test("cycles through the palette", () => {
    expect(sliceColor(0)).toBe(sliceColor(6));
    expect(sliceColor(0)).not.toBe(sliceColor(1));
  });
});
