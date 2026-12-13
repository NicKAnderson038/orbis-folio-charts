import { describe, expect, test } from "vite-plus/test";

import { tooltipLines } from "./tooltipLines";

describe("tooltipLines", () => {
  test("keeps a distinct security name", () => {
    expect(tooltipLines({ key: "VOO", label: "Vanguard S&P 500" })).toEqual({
      badge: "VOO",
      label: "Vanguard S&P 500",
    });
  });

  test("drops a name that only differs by case", () => {
    expect(tooltipLines({ key: "taxable", label: "Taxable" })).toEqual({ badge: "taxable" });
  });

  test("drops the ticker-as-name fallback", () => {
    expect(tooltipLines({ key: "VOO", label: "VOO" })).toEqual({ badge: "VOO" });
  });

  test("tolerates empty and padded values", () => {
    expect(tooltipLines({ key: "VOO", label: "  " })).toEqual({ badge: "VOO" });
    expect(tooltipLines({ key: " roth ", label: "Roth IRA" })).toEqual({
      badge: "roth",
      label: "Roth IRA",
    });
  });
});
