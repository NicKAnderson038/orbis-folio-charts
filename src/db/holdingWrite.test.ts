import { describe, expect, test } from "vite-plus/test";

import type { HoldingFormValues } from "../schemas/portfolioSchema";
import type { TickerMeta } from "../types/portfolio";
import { existingSharesFor, holdingFromForm } from "./holdingWrite";

const NOW = 1_700_000_000_000;
const base: HoldingFormValues = {
  account: "roth",
  mode: "set",
  ticker: "voo",
  name: "",
  shares: 5,
};

const stored: TickerMeta = {
  ticker: "VOO",
  name: "Vanguard S&P 500",
  price: 410.5,
  targetPct: 40,
  updatedAt: 1,
  isManualOverride: true,
};

describe("holdingFromForm", () => {
  test("builds the SPEC §4 id from account + upper-cased ticker", () => {
    const { holding } = holdingFromForm(base, null, NOW);
    expect(holding).toEqual({ id: "roth:VOO", account: "roth", ticker: "VOO", shares: 5 });
  });

  test("set mode replaces the share count, add mode increments", () => {
    expect(holdingFromForm({ ...base, shares: 2 }, 5, NOW).holding.shares).toBe(2);
    expect(holdingFromForm({ ...base, mode: "add", shares: 2.5 }, 5, NOW).holding.shares).toBe(7.5);
  });

  test("add mode on a new holding is just the entered value", () => {
    expect(holdingFromForm({ ...base, mode: "add", shares: 2.5 }, null, NOW).holding.shares).toBe(
      2.5,
    );
  });

  test("a shares-only edit writes no meta row at all", () => {
    const plan = holdingFromForm({ ...base, shares: 9 }, 5, NOW, stored);
    expect(plan.meta).toBeUndefined();
    expect(plan.updatesExistingMeta).toBe(true);
  });

  test("a price edit keeps the stored targetPct and pins the manual override", () => {
    const plan = holdingFromForm({ ...base, price: 500 }, 5, NOW, stored);
    expect(plan.meta).toMatchObject({
      ticker: "VOO",
      price: 500,
      targetPct: 40,
      isManualOverride: true,
      updatedAt: NOW,
    });
    expect(plan.updatesExistingMeta).toBe(true);
  });

  test("a target-only edit keeps the stored price", () => {
    const plan = holdingFromForm({ ...base, targetPct: 55 }, 5, NOW, stored);
    expect(plan.meta).toMatchObject({ price: 410.5, targetPct: 55, isManualOverride: true });
  });

  test("a typed target without a price on a new ticker writes price 0", () => {
    const plan = holdingFromForm({ ...base, targetPct: 25 }, null, NOW, null);
    expect(plan.meta).toMatchObject({ price: 0, targetPct: 25 });
    expect(plan.updatesExistingMeta).toBe(false);
  });

  test("a new price on a new ticker inserts with the typed name", () => {
    const plan = holdingFromForm(
      { ...base, price: 101.25, name: "Vanguard S&P 500" },
      null,
      NOW,
      null,
    );
    expect(plan.meta).toMatchObject({
      ticker: "VOO",
      name: "Vanguard S&P 500",
      price: 101.25,
      isManualOverride: true,
    });
    expect(plan.updatesExistingMeta).toBe(false);
  });

  test("an empty typed name falls back to the stored name, then the ticker", () => {
    expect(holdingFromForm({ ...base, price: 1 }, 5, NOW, stored).meta?.name).toBe(
      "Vanguard S&P 500",
    );
    expect(holdingFromForm({ ...base, price: 1 }, null, NOW, null).meta?.name).toBe("VOO");
  });
});

describe("existingSharesFor", () => {
  const rows = [
    { id: "roth:VOO", account: "roth", ticker: "VOO", shares: 5 },
    { id: "taxable:VOO", account: "taxable", ticker: "VOO", shares: 9 },
  ] as const;

  test("matches on account and case-insensitive ticker", () => {
    expect(existingSharesFor(rows, "roth", "voo")).toBe(5);
    expect(existingSharesFor(rows, "taxable", " VOO ")).toBe(9);
  });

  test("a different account is a new row", () => {
    expect(existingSharesFor(rows, "traditional", "VOO")).toBeNull();
  });

  test("an empty portfolio is a new row", () => {
    expect(existingSharesFor([], "roth", "VOO")).toBeNull();
  });
});
