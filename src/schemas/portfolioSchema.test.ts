import { describe, expect, test } from "vite-plus/test";
import type { z } from "zod";

import {
  ACCOUNT_TYPES,
  CACHE_TTL_MS,
  CASH_PRICE,
  CASH_SYMBOLS,
  DB_NAME,
  DB_VERSION,
  SETTINGS_STORAGE_KEY,
  STORES,
  holdingId,
  isCashSymbol,
} from "../types/portfolio";
import type { AppSettings, Holding, PortfolioSnapshot, TickerMeta } from "../types/portfolio";
import {
  accountSchema,
  backupPayloadSchema,
  batchHoldingFormSchema,
  holdingFormSchema,
  holdingSchema,
  priceSchema,
  settingsSchema,
  sharesSchema,
  snapshotSchema,
  targetPctSchema,
  tickerMetaSchema,
  tickerSchema,
} from "./portfolioSchema";

/** Parse and assert success, returning the (transformed) output. */
function accept<T extends z.ZodType>(schema: T, input: unknown): z.output<T> {
  const result = schema.safeParse(input);
  if (!result.success) {
    throw new Error(
      `expected input to be accepted, got: ${result.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join(" | ")}`,
    );
  }
  return result.data;
}

/** Parse and assert failure, returning `path: message` pairs. */
function reject(schema: z.ZodType, input: unknown): { path: string; message: string }[] {
  const result = schema.safeParse(input);
  if (result.success) {
    throw new Error(`expected input to be rejected, got: ${JSON.stringify(result.data)}`);
  }
  return result.error.issues.map((issue) => ({
    path: issue.path.join("."),
    message: issue.message,
  }));
}

const messages = (schema: z.ZodType, input: unknown): string[] =>
  reject(schema, input).map((issue) => issue.message);

describe("types module", () => {
  test("account types, cash symbols and storage constants match the spec", () => {
    expect(ACCOUNT_TYPES).toEqual(["taxable", "roth", "traditional"]);
    expect(CASH_SYMBOLS).toEqual(["CASH", "SPAXX", "VMFXX", "FDRXX"]);
    expect(CASH_PRICE).toBe(1);
    expect(CACHE_TTL_MS).toBe(3_600_000);
    expect(DB_NAME).toBe("orbis-folio-db");
    expect(DB_VERSION).toBe(1);
    expect(STORES).toEqual(["holdings", "tickerMeta", "snapshots"]);
    expect(SETTINGS_STORAGE_KEY).toBe("orbis-folio-settings");
  });

  test("holdingId normalises account-qualified tickers", () => {
    expect(holdingId("roth", " voo ")).toBe("roth:VOO");
    expect(holdingId("taxable", "brk.b")).toBe("taxable:BRK.B");
    expect(holdingId("roth", "")).toBe("roth:");
  });

  test("isCashSymbol is case- and whitespace-insensitive", () => {
    expect(isCashSymbol("spaxx")).toBe(true);
    expect(isCashSymbol(" CASH ")).toBe(true);
    expect(isCashSymbol("VMFXX")).toBe(true);
    expect(isCashSymbol("FDRXX")).toBe(true);
    expect(isCashSymbol("VOO")).toBe(false);
  });
});

describe("accountSchema", () => {
  test("accepts the three account types", () => {
    for (const account of ACCOUNT_TYPES) {
      expect(accept(accountSchema, account)).toBe(account);
    }
  });

  test("rejects an unknown account", () => {
    const issues = reject(accountSchema, "brokerage");
    expect(issues).toHaveLength(1);
    expect(issues[0]!.message).toBe(
      'Invalid option: expected one of "taxable"|"roth"|"traditional"',
    );
  });

  test("rejects non-string input", () => {
    expect(reject(accountSchema, 1).map((i) => i.message)).not.toContain("");
    expect(reject(accountSchema, 1)).toHaveLength(1);
  });
});

describe("tickerSchema", () => {
  test("trims and uppercases", () => {
    expect(accept(tickerSchema, " voo ")).toBe("VOO");
    expect(accept(tickerSchema, "aapl")).toBe("AAPL");
  });

  test("accepts dots and hyphens (BRK.B, BRK-B)", () => {
    expect(accept(tickerSchema, "brk.b")).toBe("BRK.B");
    expect(accept(tickerSchema, "BRK-B")).toBe("BRK-B");
    expect(accept(tickerSchema, "ABCDEFGHIJKL")).toBe("ABCDEFGHIJKL");
  });

  test("rejects an empty or whitespace-only ticker", () => {
    expect(messages(tickerSchema, "")).toContain("Ticker symbol is required");
    expect(messages(tickerSchema, "   ")).toContain("Ticker symbol is required");
  });

  test("rejects longer than 12 characters", () => {
    expect(messages(tickerSchema, "ABCDEFGHIJKLM")).toEqual(["Max 12 characters"]);
  });

  test("rejects illegal characters", () => {
    expect(messages(tickerSchema, "BRK B")).toEqual([
      "Only letters, numbers, dots, or hyphens allowed",
    ]);
    expect(messages(tickerSchema, "VOO!")).toEqual([
      "Only letters, numbers, dots, or hyphens allowed",
    ]);
    expect(messages(tickerSchema, "V/OO")).toEqual([
      "Only letters, numbers, dots, or hyphens allowed",
    ]);
  });
});

describe("sharesSchema", () => {
  test("coerces numeric strings, trims and keeps fractions", () => {
    expect(accept(sharesSchema, "10.5")).toBe(10.5);
    expect(accept(sharesSchema, " 2 ")).toBe(2);
    expect(accept(sharesSchema, 15.25)).toBe(15.25);
    expect(accept(sharesSchema, "0.001")).toBe(0.001);
  });

  test("renders the custom message for unparseable input (zod 4 `error` key)", () => {
    // Regression guard: with the 3.x `invalid_type_error` key zod 4 silently
    // ignores the message and reports "Invalid input: expected number, received NaN".
    expect(messages(sharesSchema, "abc")).toEqual(["Enter a valid share count"]);
    expect(messages(sharesSchema, "ten")).toEqual(["Enter a valid share count"]);
    expect(messages(sharesSchema, NaN)).toEqual(["Enter a valid share count"]);
  });

  test("rejects non-finite values", () => {
    expect(messages(sharesSchema, Infinity)).toEqual(["Enter a valid share count"]);
    expect(messages(sharesSchema, "1e999")).toEqual(["Enter a valid share count"]);
  });

  test("rejects zero and negative counts", () => {
    expect(messages(sharesSchema, 0)).toEqual(["Shares must be greater than 0"]);
    expect(messages(sharesSchema, -1)).toEqual(["Shares must be greater than 0"]);
    expect(messages(sharesSchema, "-0.5")).toEqual(["Shares must be greater than 0"]);
  });
});

describe("priceSchema", () => {
  test("coerces numeric strings", () => {
    expect(accept(priceSchema, "200.50")).toBe(200.5);
    expect(accept(priceSchema, 0)).toBe(0);
  });

  test("renders the custom message for unparseable input", () => {
    expect(messages(priceSchema, "abc")).toEqual(["Enter a valid price"]);
    expect(messages(priceSchema, Infinity)).toEqual(["Enter a valid price"]);
  });

  test("rejects negatives", () => {
    expect(messages(priceSchema, -1)).toEqual(["Price cannot be negative"]);
    expect(messages(priceSchema, "-0.01")).toEqual(["Price cannot be negative"]);
  });
});

describe("targetPctSchema", () => {
  test("accepts the 0-100 boundary", () => {
    expect(accept(targetPctSchema, "25.5")).toBe(25.5);
    expect(accept(targetPctSchema, 0)).toBe(0);
    expect(accept(targetPctSchema, 100)).toBe(100);
  });

  test("renders the custom message for unparseable input", () => {
    expect(messages(targetPctSchema, "abc")).toEqual(["Enter a valid percentage"]);
  });

  test("rejects out-of-range values", () => {
    expect(messages(targetPctSchema, -1)).toEqual(["Min 0%"]);
    expect(messages(targetPctSchema, 101)).toEqual(["Max 100%"]);
  });
});

describe("holdingFormSchema", () => {
  test("accepts a minimal set-mode holding and defaults name to an empty string", () => {
    const values = accept(holdingFormSchema, {
      account: "roth",
      mode: "set",
      ticker: "voo",
      shares: "3",
    });
    expect(values).toEqual({ account: "roth", mode: "set", ticker: "VOO", name: "", shares: 3 });
    expect(values.price).toBeUndefined();
    expect(values.targetPct).toBeUndefined();
  });

  test("accepts add mode with price, target and name", () => {
    const values = accept(holdingFormSchema, {
      account: "taxable",
      mode: "add",
      ticker: "BRK.B",
      name: "Berkshire Hathaway",
      shares: "1.5",
      price: "450.25",
      targetPct: "12.5",
    });
    expect(values).toEqual({
      account: "taxable",
      mode: "add",
      ticker: "BRK.B",
      name: "Berkshire Hathaway",
      shares: 1.5,
      price: 450.25,
      targetPct: 12.5,
    });
  });

  test("rejects an unknown mode with the enum message", () => {
    expect(
      messages(holdingFormSchema, { account: "roth", mode: "replace", ticker: "VOO", shares: 1 }),
    ).toEqual(['Invalid option: expected one of "set"|"add"']);
  });

  test("reports field-level errors for each invalid field", () => {
    const issues = reject(holdingFormSchema, {
      account: "brokerage",
      mode: "set",
      ticker: "VOO B",
      name: "x".repeat(101),
      shares: "abc",
      price: "abc",
      targetPct: 101,
    });
    expect(issues).toEqual([
      {
        path: "account",
        message: 'Invalid option: expected one of "taxable"|"roth"|"traditional"',
      },
      { path: "ticker", message: "Only letters, numbers, dots, or hyphens allowed" },
      { path: "name", message: "Name too long" },
      { path: "shares", message: "Enter a valid share count" },
      { path: "price", message: "Enter a valid price" },
      { path: "targetPct", message: "Max 100%" },
    ]);
  });

  test("requires ticker and shares", () => {
    const issues = reject(holdingFormSchema, { account: "roth", mode: "set" });
    expect(issues.map((i) => i.path)).toEqual(["ticker", "shares"]);
    expect(issues.map((i) => i.message)).toEqual([
      "Invalid input: expected string, received undefined",
      "Enter a valid share count",
    ]);
  });
});

describe("batchHoldingFormSchema", () => {
  test("accepts multiple items", () => {
    const values = accept(batchHoldingFormSchema, {
      items: [
        { account: "roth", mode: "set", ticker: "voo", shares: 10 },
        { account: "traditional", mode: "add", ticker: "schd", shares: "5.5" },
      ],
    });
    expect(values.items.map((item) => [item.ticker, item.shares])).toEqual([
      ["VOO", 10],
      ["SCHD", 5.5],
    ]);
  });

  test("rejects an empty item list with the custom message", () => {
    expect(messages(batchHoldingFormSchema, { items: [] })).toEqual(["Add at least one holding"]);
  });

  test("flags the offending row by index", () => {
    const issues = reject(batchHoldingFormSchema, {
      items: [
        { account: "roth", mode: "set", ticker: "voo", shares: 1 },
        { account: "roth", mode: "set", ticker: "qqq", shares: "abc" },
      ],
    });
    expect(issues).toEqual([{ path: "items.1.shares", message: "Enter a valid share count" }]);
  });
});

describe("holdingSchema", () => {
  test("accepts an entity row and matches the Holding interface", () => {
    const row: Holding = accept(holdingSchema, {
      id: "roth:VOO",
      account: "roth",
      ticker: "voo",
      shares: "2.5",
    });
    expect(row).toEqual({ id: "roth:VOO", account: "roth", ticker: "VOO", shares: 2.5 });
  });

  test("rejects a missing or empty id", () => {
    expect(reject(holdingSchema, { account: "roth", ticker: "VOO", shares: 1 })).toEqual([
      { path: "id", message: "Invalid input: expected string, received undefined" },
    ]);
    expect(reject(holdingSchema, { id: "", account: "roth", ticker: "VOO", shares: 1 })).toEqual([
      { path: "id", message: "Too small: expected string to have >=1 characters" },
    ]);
  });

  test("rejects bad account, ticker and shares", () => {
    const issues = reject(holdingSchema, { id: "x", account: "ira", ticker: "V O O", shares: 0 });
    expect(issues.map((i) => i.path)).toEqual(["account", "ticker", "shares"]);
    expect(issues.map((i) => i.message)).toEqual([
      'Invalid option: expected one of "taxable"|"roth"|"traditional"',
      "Only letters, numbers, dots, or hyphens allowed",
      "Shares must be greater than 0",
    ]);
  });
});

describe("tickerMetaSchema", () => {
  test("accepts a cached quote and matches the TickerMeta interface", () => {
    const meta: TickerMeta = accept(tickerMetaSchema, {
      ticker: "voo",
      name: " Vanguard S&P 500 ",
      price: "500.25",
      updatedAt: 1,
    });
    expect(meta).toEqual({ ticker: "VOO", name: "Vanguard S&P 500", price: 500.25, updatedAt: 1 });
  });

  test("accepts targetPct and isManualOverride", () => {
    const meta = accept(tickerMetaSchema, {
      ticker: "SPAXX",
      name: "Money Market",
      price: 1,
      targetPct: 5,
      updatedAt: 0,
      isManualOverride: true,
    });
    expect(meta).toEqual({
      ticker: "SPAXX",
      name: "Money Market",
      price: 1,
      targetPct: 5,
      updatedAt: 0,
      isManualOverride: true,
    });
  });

  test("rejects a missing updatedAt and a negative price", () => {
    expect(reject(tickerMetaSchema, { ticker: "VOO", name: "Vanguard", price: 500 })).toEqual([
      { path: "updatedAt", message: "Invalid input: expected number, received undefined" },
    ]);
    expect(
      reject(tickerMetaSchema, { ticker: "VOO", name: "Vanguard", price: -1, updatedAt: 1 }),
    ).toEqual([{ path: "price", message: "Price cannot be negative" }]);
  });
});

describe("snapshotSchema", () => {
  const valid = {
    date: "2026-12-13",
    totalValue: 10_000.55,
    accountTotals: { taxable: 4_000, roth: 6_000, traditional: 0.55 },
  };

  test("accepts a daily snapshot and matches the PortfolioSnapshot interface", () => {
    const snapshot: PortfolioSnapshot = accept(snapshotSchema, valid);
    expect(snapshot).toEqual(valid);
  });

  test("rejects a non-ISO date with the custom message", () => {
    expect(reject(snapshotSchema, { ...valid, date: "2026-1-01" })).toEqual([
      { path: "date", message: "Date must be YYYY-MM-DD" },
    ]);
    expect(reject(snapshotSchema, { ...valid, date: "13/12/2026" })).toEqual([
      { path: "date", message: "Date must be YYYY-MM-DD" },
    ]);
  });

  test("rejects negative totals and a missing account bucket", () => {
    expect(reject(snapshotSchema, { ...valid, totalValue: -1 })).toEqual([
      { path: "totalValue", message: "Too small: expected number to be >=0" },
    ]);
    expect(reject(snapshotSchema, { ...valid, accountTotals: { taxable: 1, roth: 2 } })).toEqual([
      {
        path: "accountTotals.traditional",
        message: "Invalid input: expected number, received undefined",
      },
    ]);
  });
});

describe("settingsSchema", () => {
  test("accepts user settings and matches the AppSettings interface", () => {
    const settings: AppSettings = accept(settingsSchema, {
      id: "user-settings",
      activeAccounts: ["taxable", "roth"],
      privacyMode: true,
      apiKey: "  key-123  ",
    });
    expect(settings.apiKey).toBe("key-123");
    expect(settings.activeAccounts).toEqual(["taxable", "roth"]);
  });

  test("accepts settings without an apiKey", () => {
    expect(
      accept(settingsSchema, { id: "user-settings", activeAccounts: ["roth"], privacyMode: false })
        .apiKey,
    ).toBeUndefined();
  });

  test("rejects an empty activeAccounts list with the custom message", () => {
    expect(
      reject(settingsSchema, { id: "user-settings", activeAccounts: [], privacyMode: false }),
    ).toEqual([{ path: "activeAccounts", message: "Select at least one account" }]);
  });

  test("rejects a wrong id literal", () => {
    expect(
      reject(settingsSchema, { id: "nope", activeAccounts: ["roth"], privacyMode: false }),
    ).toEqual([{ path: "id", message: 'Invalid input: expected "user-settings"' }]);
  });
});

describe("backupPayloadSchema", () => {
  const payload = {
    version: 1,
    exportedAt: "2026-12-13T00:00:00.000Z",
    holdings: [{ id: "roth:VOO", account: "roth", ticker: "voo", shares: 2.5 }],
    tickerMeta: [{ ticker: "VOO", name: "Vanguard S&P 500", price: 500, updatedAt: 1 }],
    snapshots: [
      {
        date: "2026-12-13",
        totalValue: 1250,
        accountTotals: { taxable: 0, roth: 1250, traditional: 0 },
      },
    ],
    settings: { id: "user-settings", activeAccounts: ["roth"], privacyMode: false },
  };

  test("accepts a full backup payload", () => {
    const parsed = accept(backupPayloadSchema, payload);
    expect(parsed.version).toBe(1);
    expect(parsed.holdings[0]!.ticker).toBe("VOO");
    expect(parsed.tickerMeta[0]!.ticker).toBe("VOO");
    expect(parsed.snapshots[0]!.date).toBe("2026-12-13");
    expect(parsed.settings.activeAccounts).toEqual(["roth"]);
  });

  test("strips an apiKey that a hand-edited file smuggles in", () => {
    const parsed = accept(backupPayloadSchema, {
      ...payload,
      settings: { ...payload.settings, apiKey: "live-key" },
    });
    expect("apiKey" in parsed.settings).toBe(false);
  });

  test("accepts a settings block with every optional key missing", () => {
    expect(accept(backupPayloadSchema, { ...payload, settings: {} }).settings).toEqual({});
  });

  test("rejects a version mismatch", () => {
    expect(reject(backupPayloadSchema, { ...payload, version: 2 })).toEqual([
      { path: "version", message: "Invalid input: expected 1" },
    ]);
  });

  test("rejects a payload with an invalid holding row, naming the path", () => {
    const issues = reject(backupPayloadSchema, {
      ...payload,
      holdings: [
        ...payload.holdings,
        { id: "roth:QQQ", account: "roth", ticker: "QQQ", shares: "abc" },
      ],
    });
    expect(issues).toEqual([{ path: "holdings.1.shares", message: "Enter a valid share count" }]);
  });

  test("rejects a missing settings block", () => {
    expect(reject(backupPayloadSchema, { ...payload, settings: undefined })).toEqual([
      { path: "settings", message: "Invalid input: expected object, received undefined" },
    ]);
  });
});
