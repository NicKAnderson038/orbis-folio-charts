import { describe, expect, test } from "vite-plus/test";

import * as reference from "../../spec/validated/aggregate";
import { ACCOUNT_TYPES } from "../types/portfolio";
import type { AccountType, Holding, TickerMeta } from "../types/portfolio";
import { aggregatePositions, allocateCents } from "./aggregate";

/*
 * Differential oracle (T5).
 *
 * The gate's other tests assert what the worker believed the spec says. This one
 * asserts that the shipped implementation and the hand-validated reference in
 * `spec/validated/aggregate.ts` cannot disagree: same inputs, same outputs, over a
 * seeded pseudo-random corpus. A port that drifts fails here even when its own
 * tests pass, which is the whole point — self-written expectations are not an
 * oracle.
 *
 * Seeded on purpose: a failure is reproducible from the reported case, and the
 * corpus is identical on every run.
 */

/** mulberry32 — small, deterministic, good enough for corpus generation. */
function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const ACCOUNTS: AccountType[] = [...ACCOUNT_TYPES];
const TICKERS = ["voo", "VOO", " aapl ", "MSFT", "qqq", ""];

describe("allocateCents matches the validated reference", () => {
  test("600 randomised vectors agree exactly", () => {
    const rand = rng(0x5eed);
    for (let case_ = 0; case_ < 600; case_ += 1) {
      const length = Math.floor(rand() * 7);
      const values = Array.from({ length }, () => {
        const roll = rand();
        if (roll < 0.1) return 0;
        if (roll < 0.15) return -rand() * 100;
        return rand() * 10_000;
      });
      const total = values.reduce((a, b) => a + b, 0);
      expect(allocateCents(values, total), `case ${case_} input=${JSON.stringify(values)}`).toEqual(
        reference.allocateCents(values, total),
      );
    }
  });

  test("degenerate totals behave identically", () => {
    const cases: Array<[number[], number]> = [
      [[], 0],
      [[100], 100],
      [[0, 0], 0],
      [[1, 1, 1], 3],
      [[10, 20, 70], 100],
      [[0.1, 0.2, 0.7], 1],
    ];
    for (const [values, total] of cases) {
      expect(allocateCents(values, total), JSON.stringify(values)).toEqual(
        reference.allocateCents(values, total),
      );
    }
  });
});

describe("aggregatePositions matches the validated reference", () => {
  test("300 randomised portfolios agree exactly", () => {
    const rand = rng(0xb0a7);
    const pick = <T>(items: T[]): T => items[Math.floor(rand() * items.length)] as T;

    for (let case_ = 0; case_ < 300; case_ += 1) {
      const holdingCount = Math.floor(rand() * 12);
      const holdings: Holding[] = Array.from({ length: holdingCount }, () => {
        const account = pick(ACCOUNTS);
        const ticker = pick(TICKERS);
        return {
          id: `${account}:${ticker}`,
          account,
          ticker,
          shares: rand() < 0.1 ? 0 : rand() * 100,
        };
      });

      const metaByTicker = new Map<string, TickerMeta>(
        TICKERS.map((raw) => {
          const ticker = raw.trim().toUpperCase();
          return [
            ticker,
            { ticker, name: `${ticker} Fund`, price: rand() * 500, updatedAt: 0 } as TickerMeta,
          ];
        }),
      );
      const activeAccounts = ACCOUNTS.filter(() => rand() < 0.7);

      const ours = aggregatePositions(holdings, metaByTicker, activeAccounts);
      // The reference declares its own structurally identical types in ../../spec/validated/types.
      const theirs = reference.aggregatePositions(
        holdings as unknown as Parameters<typeof reference.aggregatePositions>[0],
        metaByTicker as unknown as Parameters<typeof reference.aggregatePositions>[1],
        activeAccounts as unknown as Parameters<typeof reference.aggregatePositions>[2],
      );

      expect(ours, `case ${case_} active=${activeAccounts.join(",")}`).toEqual(theirs);
    }
  });
});
