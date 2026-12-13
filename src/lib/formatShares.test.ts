import { describe, expect, test } from "vite-plus/test";

import { formatShares } from "./formatShares";

describe("formatShares", () => {
  test("drops trailing zeros but keeps a plain integer as-is", () => {
    expect(formatShares(100)).toBe("100");
    expect(formatShares(12.5)).toBe("12.5");
    expect(formatShares(7.25)).toBe("7.25");
  });

  test("keeps four decimals of precision for ordinary fractions", () => {
    expect(formatShares(0.1234)).toBe("0.1234");
    expect(formatShares(1.00005)).toBe("1.0001");
  });

  test('never renders a nonzero holding as "0"', () => {
    // The regression: toFixed(4) gave "0.0000" -> "0" for anything under 0.00005.
    expect(formatShares(0.00001)).toBe("0.00001");
    expect(formatShares(0.000049)).toBe("0.000049");
    expect(formatShares(0.000001)).toBe("0.000001");
  });

  test("zero and non-finite values render as zero", () => {
    expect(formatShares(0)).toBe("0");
    expect(formatShares(-0)).toBe("0");
    expect(formatShares(Number.NaN)).toBe("0");
    expect(formatShares(Number.POSITIVE_INFINITY)).toBe("0");
  });

  test("keeps the sign when a negative value is formatted at all", () => {
    // `sharesSchema` rejects negatives, so this is only reachable defensively:
    // the point is that a tiny magnitude never collapses to a bare "0".
    expect(formatShares(-0.000001)).toBe("-0.000001");
  });
});
