import { describe, expect, test } from "vite-plus/test";

import type { Holding, PortfolioSnapshot, TickerMeta } from "../types/portfolio";
import {
  backupFileName,
  buildBackup,
  exportableSettings,
  parseBackup,
  serializeBackup,
  smuggledApiKey,
} from "./backup";

const NOW = new Date("2026-03-04T05:06:07.000Z");

const holding: Holding = { id: "roth:VOO", account: "roth", ticker: "VOO", shares: 5 };
const meta: TickerMeta = {
  ticker: "VOO",
  name: "Vanguard S&P 500",
  price: 410.5,
  updatedAt: 1,
  targetPct: 40,
};
const snapshot: PortfolioSnapshot = {
  date: "2026-03-04",
  totalValue: 2_052.5,
  accountTotals: { taxable: 0, roth: 2_052.5, traditional: 0 },
};

const settings = {
  id: "user-settings" as const,
  activeAccounts: ["roth" as const],
  privacyMode: true,
  apiKey: "SUPER-SECRET-KEY",
};

const source = {
  holdings: [holding],
  tickerMeta: [meta],
  snapshots: [snapshot],
  settings,
};

describe("buildBackup", () => {
  test("never exports the apiKey", () => {
    const payload = buildBackup(source, NOW);
    expect(JSON.stringify(payload)).not.toContain("SUPER-SECRET-KEY");
    expect(payload.settings).toEqual({
      id: "user-settings",
      activeAccounts: ["roth"],
      privacyMode: true,
    });
    expect("apiKey" in (payload.settings ?? {})).toBe(false);
  });

  test("carries every row and a versioned timestamp", () => {
    const payload = buildBackup(source, NOW);
    expect(payload.version).toBe(1);
    expect(payload.exportedAt).toBe("2026-03-04T05:06:07.000Z");
    expect(payload.holdings).toEqual([holding]);
    expect(payload.tickerMeta).toEqual([meta]);
    expect(payload.snapshots).toEqual([snapshot]);
  });

  test("an empty portfolio still exports a valid payload", () => {
    const payload = buildBackup(
      { holdings: [], tickerMeta: [], snapshots: [], settings: null },
      NOW,
    );
    expect(payload.settings).toEqual({});
    expect(parseBackup(serializeBackup(payload)).ok).toBe(true);
  });
});

describe("exportableSettings", () => {
  test("drops the apiKey and keeps the rest", () => {
    expect(exportableSettings(settings)).toEqual({
      id: "user-settings",
      activeAccounts: ["roth"],
      privacyMode: true,
    });
  });

  test("null settings export as an empty block", () => {
    expect(exportableSettings(null)).toEqual({});
  });
});

describe("parseBackup", () => {
  test("round-trips its own export", () => {
    const text = serializeBackup(buildBackup(source, NOW));
    const result = parseBackup(text);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.payload.holdings).toEqual([holding]);
      expect(result.payload.settings).toEqual({
        id: "user-settings",
        activeAccounts: ["roth"],
        privacyMode: true,
      });
    }
  });

  test("strips an apiKey a hand-edited file smuggles back in", () => {
    const payload = { ...buildBackup(source, NOW), settings: { ...settings } };
    const text = JSON.stringify(payload);
    const result = parseBackup(text);

    // Zod strips unknown keys instead of rejecting, which is the safe outcome:
    // the import succeeds and the credential never reaches storage.
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(JSON.stringify(result.payload)).not.toContain("SUPER-SECRET-KEY");
      expect("apiKey" in (result.payload.settings ?? {})).toBe(false);
    }
    // …but the file is still flagged so the UI can say the key was ignored.
    expect(smuggledApiKey(text)).toBe(true);
  });

  test("rejects a version it does not understand", () => {
    const payload = { ...buildBackup(source, NOW), version: 2 };
    const result = parseBackup(JSON.stringify(payload));
    expect(result.ok).toBe(false);
  });

  test("rejects an invalid holding row instead of importing junk", () => {
    const payload = buildBackup(source, NOW);
    const broken = { ...payload, holdings: [{ ...holding, shares: -5 }] };
    const result = parseBackup(JSON.stringify(broken));
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).toMatch(/holdings/i);
  });

  test("lists every bad field, not just the first", () => {
    const payload = buildBackup(source, NOW);
    const broken = {
      ...payload,
      version: 9,
      holdings: [{ ...holding, shares: -5 }],
    };
    const result = parseBackup(JSON.stringify(broken));
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error).toContain("version");
      expect(result.error).toContain("holdings");
    }
  });

  test("reports malformed JSON plainly", () => {
    const result = parseBackup("{not json");
    expect(result).toEqual({ ok: false, error: "That file is not valid JSON." });
  });

  test("does not treat a missing apiKey as smuggled", () => {
    const text = serializeBackup(buildBackup(source, NOW));
    expect(smuggledApiKey(text)).toBe(false);
  });
});

describe("backupFileName", () => {
  test("matches the SPEC §12 shape: YYYYMMDD-HHmmss", () => {
    expect(backupFileName(NOW)).toBe("orbis-folio-backup-20260304-050607.json");
  });
});
