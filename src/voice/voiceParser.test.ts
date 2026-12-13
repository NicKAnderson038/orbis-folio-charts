import { describe, expect, test } from "vite-plus/test";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { parseTranscript } from "./voiceParser";
import type { ParsedItem, TickerHint } from "./voiceParser";

/** Ticker universe normally supplied from `tickerMeta`. */
const TICKERS: TickerHint[] = [
  { ticker: "VOO", name: "Vanguard S&P 500 ETF" },
  { ticker: "VTI", name: "Vanguard Total Stock Market ETF" },
  { ticker: "AAPL", name: "Apple Inc." },
  { ticker: "MSFT", name: "Microsoft Corporation" },
  { ticker: "QQQ", name: "Invesco QQQ Trust" },
  { ticker: "SPY", name: "SPDR S&P 500 ETF Trust" },
];

function firstItem(transcript: string, tickers: TickerHint[] = TICKERS): ParsedItem {
  const { items } = parseTranscript(transcript, tickers);
  expect(items.length).toBe(1);
  return items[0]!;
}

/* ----------------------------------------------------------------------------
 * Table-driven coverage of every rule in SPEC §9.
 * Each case asserts a partial `ParsedItem` (toMatchObject) or a full command.
 * -------------------------------------------------------------------------- */

interface ItemCase {
  name: string;
  transcript: string;
  expected: Partial<ParsedItem>;
}

const ITEM_CASES: ItemCase[] = [
  {
    name: 'number words become digits and "bought" means add',
    transcript: "i bought three hundred shares of apple inc",
    expected: {
      ticker: "AAPL",
      name: "Apple Inc.",
      shares: 300,
      mode: "add",
      account: null,
      unresolved: false,
    },
  },
  {
    name: "spoken decimals: fourteen point two five",
    transcript: "set fourteen point two five shares of apple inc in my roth ira",
    expected: { ticker: "AAPL", shares: 14.25, mode: "set", account: "roth", unresolved: false },
  },
  {
    name: "spoken decimals: point two five without an integer part",
    transcript: "add point two five shares of apple inc",
    expected: { ticker: "AAPL", shares: 0.25, mode: "add", unresolved: false },
  },
  {
    name: '"a half" becomes 0.5',
    transcript: "add a half share of apple inc",
    expected: { ticker: "AAPL", shares: 0.5, mode: "add", unresolved: false },
  },
  {
    name: '"and a half" continues the number phrase',
    transcript: "set three and a half shares of apple inc",
    expected: { shares: 3.5, mode: "set", ticker: "AAPL" },
  },
  {
    name: 'collapsed letters: "V O O" → VOO',
    transcript: "add V O O three shares in my roth",
    expected: { ticker: "VOO", shares: 3, account: "roth", mode: "add", unresolved: false },
  },
  {
    name: 'collapsed letters: "V-O-O" → VOO',
    transcript: "add V-O-O two shares",
    expected: { ticker: "VOO", shares: 2, unresolved: false },
  },
  {
    name: 'collapsed letters: "V, O, O" → VOO',
    transcript: "add V, O, O two shares",
    expected: { ticker: "VOO", shares: 2, unresolved: false },
  },
  {
    name: 'phonetic map: "cue cue cue" → QQQ',
    transcript: "add cue cue cue four shares in my roth",
    expected: { ticker: "QQQ", shares: 4, account: "roth", unresolved: false },
  },
  {
    name: 'phonetic map: "double you" → W',
    transcript: "add double you bee see two shares",
    expected: { ticker: "WBC" },
  },
  {
    name: 'fillers ("please", "shares of", "the") do not leak into the ticker',
    transcript: "please add five shares of the vanguard s and p 500 etf",
    expected: {
      ticker: "VOO",
      name: "Vanguard S&P 500 ETF",
      shares: 5,
      mode: "add",
      unresolved: false,
    },
  },
  {
    name: 'account phrase: "in my brokerage" → taxable',
    transcript: "ten shares of microsoft corporation in my brokerage",
    expected: { ticker: "MSFT", shares: 10, account: "taxable", unresolved: false },
  },
  {
    name: 'account phrase: "trad ira" → traditional',
    transcript: "add ten shares of microsoft corporation trad ira",
    expected: { ticker: "MSFT", account: "traditional", mode: "add" },
  },
  {
    name: 'mode verb "more" → add',
    transcript: "more five shares of voo in my roth",
    expected: { ticker: "VOO", shares: 5, mode: "add", account: "roth" },
  },
  {
    name: 'mode verb "now at" → set',
    transcript: "voo now at five shares",
    expected: { ticker: "VOO", shares: 5, mode: "set" },
  },
  {
    name: "longest security-name match wins (VTI over the VOO prefix)",
    transcript: "add five shares of vanguard total stock market etf",
    expected: { ticker: "VTI", name: "Vanguard Total Stock Market ETF", shares: 5 },
  },
  {
    name: "unknown token stays a literal candidate, flagged unresolved",
    transcript: "add five shares of zzzz in my roth",
    expected: {
      ticker: "ZZZZ",
      shares: 5,
      account: "roth",
      unresolved: true,
      unresolvedTokens: ["zzzz"],
    },
  },
  {
    name: "missing ticker is unresolved, not invented",
    transcript: "add five shares in my roth",
    expected: { ticker: null, shares: 5, account: "roth", unresolved: true },
  },
];

describe("parseTranscript — items (SPEC §9)", () => {
  for (const testCase of ITEM_CASES) {
    test(testCase.name, () => {
      const item = firstItem(testCase.transcript);
      expect(item).toMatchObject(testCase.expected);
    });
  }

  test("literal tickers are only resolved when the ticker universe confirms them", () => {
    const withoutUniverse = parseTranscript("add five shares of zzzz").items[0]!;
    expect(withoutUniverse.ticker).toBe("ZZZZ");
    expect(withoutUniverse.unresolved).toBe(true);

    const withUniverse = parseTranscript("add five shares of zzzz", [
      { ticker: "ZZZZ", name: "Zeta Holdings Corporation" },
    ]).items[0]!;
    expect(withUniverse.ticker).toBe("ZZZZ");
    expect(withUniverse.name).toBe("Zeta Holdings Corporation");
    expect(withUniverse.unresolved).toBe(false);
  });

  test("phonetic mapping is capped at four letters (five cues is not QQQQQ)", () => {
    const item = firstItem("add cue cue cue cue cue two shares");
    expect(item.ticker).not.toBe("QQQQQ");
    expect(item.unresolved).toBe(true);
  });

  test("multi-item sentence splits into one item per holding", () => {
    const { items, command } = parseTranscript(
      "add ten shares of apple inc in my roth and five shares of voo in taxable",
      TICKERS,
    );
    expect(command).toBeUndefined();
    expect(items).toHaveLength(2);
    expect(items[0]).toMatchObject({
      ticker: "AAPL",
      name: "Apple Inc.",
      shares: 10,
      account: "roth",
      mode: "add",
      unresolved: false,
    });
    expect(items[1]).toMatchObject({
      ticker: "VOO",
      shares: 5,
      account: "taxable",
      mode: "add",
      unresolved: false,
    });
  });

  test('a fractional "and a half" is not treated as an item boundary', () => {
    const { items } = parseTranscript("add three and a half shares of apple inc", TICKERS);
    expect(items).toHaveLength(1);
    expect(items[0]!.shares).toBe(3.5);
  });

  test("empty or filler-only transcripts produce no items", () => {
    expect(parseTranscript("", TICKERS)).toEqual({ items: [] });
    expect(parseTranscript("please add shares of", TICKERS).items).toEqual([]);
  });
});

describe("parseTranscript — filter commands (SPEC §9)", () => {
  test('"show roth and traditional"', () => {
    expect(parseTranscript("show roth and traditional")).toEqual({
      items: [],
      command: { activeAccounts: ["roth", "traditional"] },
    });
  });

  test('"show all accounts"', () => {
    expect(parseTranscript("show all accounts")).toEqual({
      items: [],
      command: { activeAccounts: ["taxable", "roth", "traditional"] },
    });
  });

  test('"hide taxable" complements the filter', () => {
    expect(parseTranscript("hide taxable")).toEqual({
      items: [],
      command: { activeAccounts: ["roth", "traditional"] },
    });
  });

  test('"show" without an account is not a command', () => {
    const result = parseTranscript("show me");
    expect(result.command).toBeUndefined();
    expect(result.items).toEqual([]);
  });
});

describe("purity (T6 constraint)", () => {
  test("parser source imports no browser API and performs no writes", () => {
    const source = readFileSync(
      fileURLToPath(new URL("./voiceParser.ts", import.meta.url)),
      "utf8",
    );
    for (const banned of [
      "document",
      "window",
      "localStorage",
      "sessionStorage",
      "indexedDB",
      "fetch(",
      "navigator",
    ]) {
      expect(source.includes(banned)).toBe(false);
    }
  });
});
