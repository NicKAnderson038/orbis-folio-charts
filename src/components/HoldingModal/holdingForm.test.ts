import { describe, expect, test } from "vite-plus/test";

import type { ParsedItem } from "../../voice/voiceParser";
import {
  applyParsedToField,
  applySharesMode,
  batchRowsFromParsed,
  blurBatchRow,
  blurHoldingField,
  emptyHoldingForm,
  initialHoldingForm,
  removeBatchRow,
  updateBatchRow,
  updateHoldingField,
  validateBatchRows,
  validateHoldingField,
  validateHoldingForm,
} from "./holdingForm";

/*
 * Pure-logic coverage for T8. No component rendering, no DOM, no test library
 * beyond `bun:test` — the modals only call these functions, so the behaviours
 * TASKS.md gates on (blur clears the error, invalid submit blocks save, add
 * mode increments) are asserted here, at the level they are implemented.
 */

function parsedItem(overrides: Partial<ParsedItem> = {}): ParsedItem {
  return {
    account: null,
    mode: null,
    ticker: null,
    name: null,
    shares: null,
    unresolved: false,
    unresolvedTokens: [],
    ...overrides,
  };
}

/* --------------------------------------------------------------- seeding -- */

describe("initialHoldingForm", () => {
  test("pre-fills every field the parser supplies, leaving price and target empty", () => {
    const state = initialHoldingForm(
      parsedItem({
        account: "roth",
        mode: "add",
        ticker: "VOO",
        name: "Vanguard S&P 500 ETF",
        shares: 2.5,
      }),
    );

    expect(state.account).toBe("roth");
    expect(state.mode).toBe("add");
    expect(state.ticker).toBe("VOO");
    expect(state.name).toBe("Vanguard S&P 500 ETF");
    expect(state.shares).toBe("2.5");
    expect(state.price).toBe("");
    expect(state.targetPct).toBe("");
    expect(state.errors).toEqual({});
  });

  test("falls back to the defaults for an empty or absent parsed item", () => {
    const bare = initialHoldingForm(null, { account: "traditional", mode: "add" });
    expect(bare).toEqual({
      account: "traditional",
      mode: "add",
      ticker: "",
      name: "",
      shares: "",
      price: "",
      targetPct: "",
      tickerUnresolved: false,
      errors: {},
    });

    // Defaults are safe: set mode is idempotent, taxable is the first account.
    expect(emptyHoldingForm().mode).toBe("set");
    expect(emptyHoldingForm().account).toBe("taxable");
  });

  test("keeps the parser values when no defaults are passed", () => {
    const state = initialHoldingForm(parsedItem({ account: "roth", mode: "set" }), {
      account: "taxable",
      mode: "add",
    });
    expect(state.account).toBe("roth");
    expect(state.mode).toBe("set");
  });

  test("flags an unresolved ticker for the CHECK TICKER badge", () => {
    const state = initialHoldingForm(
      parsedItem({ ticker: "XQZ", shares: 4, unresolved: true, unresolvedTokens: ["xqz"] }),
    );
    expect(state.ticker).toBe("XQZ");
    expect(state.tickerUnresolved).toBe(true);
    expect(state.shares).toBe("4");
  });
});

describe("applyParsedToField", () => {
  const empty = emptyHoldingForm();

  test("fills a single field and leaves the rest of the form alone", () => {
    const withShares = applyParsedToField(empty, "shares", parsedItem({ shares: 7.25 }));
    expect(withShares.shares).toBe("7.25");
    expect(withShares.ticker).toBe("");
    expect(withShares.name).toBe("");

    const withTicker = applyParsedToField(withShares, "ticker", parsedItem({ ticker: "SCHD" }));
    expect(withTicker.ticker).toBe("SCHD");
    expect(withTicker.shares).toBe("7.25");
    // Nothing was validated or committed: still just form state.
    expect(withTicker.errors).toEqual({});
  });

  test("a null parser value never wipes what the user typed", () => {
    const typed = updateHoldingField(empty, "name", "My holding");
    expect(applyParsedToField(typed, "name", parsedItem({ name: null })).name).toBe("My holding");
    expect(applyParsedToField(typed, "shares", parsedItem({ shares: null })).shares).toBe("");
  });

  test("an unresolved ticker keeps the CHECK TICKER flag it was dictated with", () => {
    const state = applyParsedToField(
      empty,
      "ticker",
      parsedItem({ ticker: "XQZ", unresolved: true }),
    );
    expect(state.ticker).toBe("XQZ");
    expect(state.tickerUnresolved).toBe(true);

    const confirmed = applyParsedToField(empty, "ticker", parsedItem({ ticker: "VOO" }));
    expect(confirmed.tickerUnresolved).toBe(false);
  });

  test("price and target are untouched because the parser never supplies them", () => {
    const state = applyParsedToField(empty, "price", parsedItem({ shares: 3, ticker: "VOO" }));
    expect(state.price).toBe("");
    expect(applyParsedToField(empty, "targetPct", parsedItem({ shares: 3 })).targetPct).toBe("");
  });
});

/* --------------------------------------------------------------- editing -- */

describe("updateHoldingField and blurHoldingField", () => {
  test("blur validates that field and shows the shares message", () => {
    const state = blurHoldingField(emptyHoldingForm(), "shares");
    expect(state.errors.shares).toBe("Enter a valid share count");
    expect(Object.keys(state.errors)).toEqual(["shares"]);
  });

  test("editing shares clears the shares error and only that error", () => {
    const invalid = blurHoldingField(
      updateHoldingField(blurHoldingField(emptyHoldingForm(), "ticker"), "shares", "abc"),
      "shares",
    );
    expect(invalid.errors).toEqual({
      ticker: "Ticker symbol is required",
      shares: "Enter a valid share count",
    });

    const edited = updateHoldingField(invalid, "shares", "3");
    expect(edited.errors.shares).toBeUndefined();
    // The untouched ticker keeps its message.
    expect(edited.errors.ticker).toBe("Ticker symbol is required");
    expect(edited.shares).toBe("3");
  });

  test("editing a field with no error leaves the error map untouched", () => {
    const state = blurHoldingField(emptyHoldingForm(), "shares");
    const edited = updateHoldingField(state, "name", "Vanguard");
    expect(edited.errors).toEqual({ shares: "Enter a valid share count" });
  });

  test("editing the ticker confirms it and drops the CHECK TICKER flag", () => {
    const state = initialHoldingForm(parsedItem({ ticker: "XQZ", unresolved: true }));
    const edited = updateHoldingField(state, "ticker", "XQZ ");
    expect(edited.tickerUnresolved).toBe(false);
    expect(edited.ticker).toBe("XQZ ");
  });

  test("account and mode values are narrowed, not stored blindly", () => {
    const base = emptyHoldingForm();
    expect(updateHoldingField(base, "account", "brokerage").account).toBe("taxable");
    expect(updateHoldingField(base, "account", "roth").account).toBe("roth");
    expect(updateHoldingField(base, "mode", "add").mode).toBe("add");
    expect(updateHoldingField(base, "mode", "replace").mode).toBe("set");
  });

  test("validateHoldingField reports one field without touching the form", () => {
    const state = updateHoldingField(emptyHoldingForm(), "price", "-1");
    expect(validateHoldingField(state, "price")).toBe("Price cannot be negative");
    expect(validateHoldingField(state, "shares")).toBe("Enter a valid share count");
    expect(state.errors).toEqual({});
    // An empty optional price is valid.
    expect(validateHoldingField(emptyHoldingForm(), "price")).toBeNull();
    expect(validateHoldingField(emptyHoldingForm(), "targetPct")).toBeNull();
  });
});

/* ------------------------------------------------------------ validation -- */

describe("validateHoldingForm", () => {
  test("returns coerced values for a valid form and drops empty optionals", () => {
    const state = {
      ...initialHoldingForm(parsedItem({ account: "roth", mode: "add" })),
      ticker: " voo ",
      shares: "2.5",
    };
    const result = validateHoldingForm(state);
    expect(result.valid).toBe(true);
    expect(result.errors).toEqual({});
    expect(result.values).toEqual({
      account: "roth",
      mode: "add",
      ticker: "VOO",
      name: "",
      shares: 2.5,
    });
    expect(result.values?.price).toBeUndefined();
    expect(result.values?.targetPct).toBeUndefined();
  });

  test("an empty price or target is optional, not coerced to zero", () => {
    const state = updateHoldingField(
      { ...emptyHoldingForm(), ticker: "VOO", shares: "1" },
      "price",
      "",
    );
    const result = validateHoldingForm(state);
    expect(result.valid).toBe(true);
    expect(result.values?.price).toBeUndefined();
  });

  test("coerces the optional numeric fields when they are filled", () => {
    const result = validateHoldingForm({
      ...emptyHoldingForm(),
      ticker: "VOO",
      shares: "1",
      price: "410.50",
      targetPct: "25",
    });
    expect(result.values?.price).toBe(410.5);
    expect(result.values?.targetPct).toBe(25);
  });

  test("surfaces the invalid shares message and blocks the save", () => {
    const missing = validateHoldingForm({ ...emptyHoldingForm(), ticker: "VOO" });
    expect(missing.valid).toBe(false);
    expect(missing.values).toBeNull();
    expect(missing.errors.shares).toBe("Enter a valid share count");

    const unparseable = validateHoldingForm({
      ...emptyHoldingForm(),
      ticker: "VOO",
      shares: "ten",
    });
    expect(unparseable.errors.shares).toBe("Enter a valid share count");

    const zero = validateHoldingForm({ ...emptyHoldingForm(), ticker: "VOO", shares: "0" });
    expect(zero.errors.shares).toBe("Shares must be greater than 0");
  });

  test("reports one message per invalid field", () => {
    const result = validateHoldingForm({
      ...emptyHoldingForm(),
      ticker: "",
      name: "x".repeat(101),
      shares: "1",
      price: "abc",
      targetPct: "101",
    });
    expect(result.valid).toBe(false);
    expect(result.errors).toEqual({
      ticker: "Ticker symbol is required",
      name: "Name too long",
      price: "Enter a valid price",
      targetPct: "Max 100%",
    });
  });
});

/* ------------------------------------------------------------ share maths -- */

describe("applySharesMode", () => {
  test("add mode increments an existing holding", () => {
    expect(applySharesMode(10, 5, "add")).toBe(15);
    expect(applySharesMode(2.5, 0.5, "add")).toBe(3);
  });

  test("set mode replaces the existing holding", () => {
    expect(applySharesMode(10, 5, "set")).toBe(5);
    expect(applySharesMode(2.5, 40, "set")).toBe(40);
  });

  test("with no existing holding both modes take the entered value", () => {
    expect(applySharesMode(null, 5, "add")).toBe(5);
    expect(applySharesMode(null, 5, "set")).toBe(5);
    expect(applySharesMode(undefined, 5.5, "add")).toBe(5.5);
  });

  test("fractional sums do not leak float noise", () => {
    expect(applySharesMode(0.1, 0.2, "add")).toBe(0.3);
    expect(applySharesMode(0.001, 0.002, "add")).toBe(0.003);
  });
});

/* ----------------------------------------------------------------- batch -- */

describe("batch rows", () => {
  const items = [
    parsedItem({ account: "roth", mode: "set", ticker: "VOO", shares: 10 }),
    parsedItem({ account: "traditional", mode: "add", ticker: "SCHD", shares: 5.5 }),
  ];

  test("builds one row per parsed item", () => {
    const rows = batchRowsFromParsed(items);
    expect(rows).toHaveLength(2);
    expect(rows.map((row) => [row.account, row.mode, row.ticker, row.shares])).toEqual([
      ["roth", "set", "VOO", "10"],
      ["traditional", "add", "SCHD", "5.5"],
    ]);
  });

  test("updates and blurs touch only the addressed row", () => {
    const rows = batchRowsFromParsed(items);
    const edited = updateBatchRow(rows, 1, "shares", "abc");
    expect(edited[0]).toBe(rows[0]);
    expect(edited[1]!.shares).toBe("abc");

    const blurred = blurBatchRow(edited, 1, "shares");
    expect(blurred[1]!.errors.shares).toBe("Enter a valid share count");
    expect(blurred[0]!.errors).toEqual({});

    // Fixing the value clears just that row's shares error.
    const fixed = updateBatchRow(blurred, 1, "shares", "6");
    expect(fixed[1]!.errors).toEqual({});
  });

  test("removes a row by index", () => {
    const rows = batchRowsFromParsed(items);
    expect(removeBatchRow(rows, 0).map((row) => row.ticker)).toEqual(["SCHD"]);
  });
});

describe("validateBatchRows", () => {
  function batchItems(): ParsedItem[] {
    return [
      parsedItem({ account: "roth", mode: "set", ticker: "VOO", shares: 10 }),
      parsedItem({ account: "traditional", mode: "add", ticker: "SCHD", shares: 5.5 }),
    ];
  }

  test("accepts a clean batch and returns the coerced values", () => {
    const result = validateBatchRows(batchRowsFromParsed(batchItems()));
    expect(result.valid).toBe(true);
    expect(result.formError).toBeNull();
    expect(result.invalidRows).toEqual([]);
    expect(result.values?.items.map((item) => [item.ticker, item.shares])).toEqual([
      ["VOO", 10],
      ["SCHD", 5.5],
    ]);
  });

  test("rejects one bad row and reports which row and field", () => {
    const rows = updateBatchRow(batchRowsFromParsed(batchItems()), 1, "shares", "abc");
    const result = validateBatchRows(rows);

    expect(result.valid).toBe(false);
    expect(result.values).toBeNull();
    expect(result.formError).toBeNull();
    // Row 1 is the offender; the clean row 0 stays clear.
    expect(result.invalidRows).toEqual([1]);
    expect(result.rowErrors[1]).toEqual({ shares: "Enter a valid share count" });
    expect(result.rowErrors[0]).toEqual({});
  });

  test("flags every offending row and field when several are wrong", () => {
    let rows = batchRowsFromParsed(batchItems());
    rows = updateBatchRow(rows, 0, "ticker", "");
    rows = updateBatchRow(rows, 1, "shares", "-2");

    const result = validateBatchRows(rows);
    expect(result.invalidRows).toEqual([0, 1]);
    expect(result.rowErrors[0]).toEqual({ ticker: "Ticker symbol is required" });
    expect(result.rowErrors[1]).toEqual({ shares: "Shares must be greater than 0" });
  });

  test("an empty batch fails as a unit with the form-level message", () => {
    const result = validateBatchRows([]);
    expect(result.valid).toBe(false);
    expect(result.formError).toBe("Add at least one holding");
    expect(result.invalidRows).toEqual([]);
    expect(result.values).toBeNull();
  });
});
