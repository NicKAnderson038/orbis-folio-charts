// @vitest-environment happy-dom
import { act, renderHook } from "@testing-library/react";
import { describe, expect, test } from "vite-plus/test";

import { useVoiceTelemetry } from "./useVoiceTelemetry";

import { ACCOUNT_TYPES } from "../types/portfolio";
import type { AggregatedPosition } from "../types/portfolio";
import {
  VOICE_OFFLINE_TOOLTIP,
  buildReadoutText,
  isVoiceSupported,
  voiceAvailability,
} from "./useVoiceTelemetry";

/*
 * Pure-helper coverage for T7. No component rendering, no DOM, no fetch — the
 * React hook itself is exercised by hand (mic disabled offline, parser output
 * fills the modal), per TASKS.md.
 */

const READY_SUPPORT = { recognition: true, synthesis: true } as const;

function position(overrides: Partial<AggregatedPosition> = {}): AggregatedPosition {
  return {
    ticker: "VOO",
    name: "Vanguard S&P 500 ETF",
    totalShares: 12.5,
    price: 410.5,
    marketValue: 5131.25,
    allocationPct: 33.34,
    accountBreakdown: { taxable: 5, roth: 7.5 },
    ...overrides,
  };
}

const APPLE = position({
  ticker: "AAPL",
  name: "Apple Inc.",
  totalShares: 3,
  price: 250,
  marketValue: 750,
  allocationPct: 66.66,
  accountBreakdown: { traditional: 3 },
});

/* ------------------------------------------------------- support detection -- */

describe("isVoiceSupported", () => {
  test("an empty scope has neither half of the API", () => {
    expect(isVoiceSupported({})).toEqual({ recognition: false, synthesis: false });
  });

  test("detects the unprefixed constructor", () => {
    const supported = isVoiceSupported({
      SpeechRecognition: class {},
      speechSynthesis: { speak() {}, cancel() {} },
      SpeechSynthesisUtterance: class {},
    });
    expect(supported).toEqual({ recognition: true, synthesis: true });
  });

  test("detects the Android Chrome webkit prefix", () => {
    const supported = isVoiceSupported({ webkitSpeechRecognition: class {} });
    expect(supported.recognition).toBe(true);
    expect(supported.synthesis).toBe(false);
  });

  test("synthesis needs the engine and the utterance constructor", () => {
    expect(isVoiceSupported({ speechSynthesis: { speak() {}, cancel() {} } })).toEqual({
      recognition: false,
      synthesis: false,
    });
    expect(isVoiceSupported({ SpeechSynthesisUtterance: class {} })).toEqual({
      recognition: false,
      synthesis: false,
    });
  });
});

/* -------------------------------------------------------- availability gate -- */

describe("voiceAvailability", () => {
  test("offline -> offline", () => {
    expect(voiceAvailability({ online: false, supported: READY_SUPPORT })).toBe("offline");
  });

  test("missing API -> unsupported, even while online", () => {
    expect(
      voiceAvailability({
        online: true,
        supported: isVoiceSupported({}),
      }),
    ).toBe("unsupported");
  });

  test("a missing API outranks offline (reconnecting cannot fix it)", () => {
    expect(
      voiceAvailability({
        online: false,
        supported: { recognition: false, synthesis: false },
      }),
    ).toBe("unsupported");
  });

  test("online with recognition -> ready", () => {
    expect(voiceAvailability({ online: true, supported: READY_SUPPORT })).toBe("ready");
  });

  test("read aloud alone does not make dictation ready", () => {
    expect(
      voiceAvailability({
        online: true,
        supported: { recognition: false, synthesis: true },
      }),
    ).toBe("unsupported");
  });

  test("the offline tooltip copy is the one the spec names", () => {
    expect(VOICE_OFFLINE_TOOLTIP).toBe("Voice needs a connection");
  });
});

/* ---------------------------------------------------------- readout text -- */

describe("buildReadoutText", () => {
  const positions = [position(), APPLE];

  test("includes ticker, shares and percentage", () => {
    const text = buildReadoutText(positions, {
      privacyMode: true,
      activeAccounts: [...ACCOUNT_TYPES],
    });

    expect(text).toContain("VOO");
    expect(text).toContain("12.5 shares");
    expect(text).toContain("33.34 percent");
    expect(text).toContain("AAPL");
    expect(text).toContain("3 shares");
    expect(text).toContain("66.66 percent");
    expect(text).toContain("2 positions");
  });

  test("privacy mode omits dollar values, per-position and total", () => {
    const text = buildReadoutText(positions, {
      privacyMode: true,
      activeAccounts: [...ACCOUNT_TYPES],
    });

    expect(text).not.toContain("$");
    expect(text).not.toContain("5,131");
    expect(text).not.toContain("5,881");
    expect(text).not.toContain("worth");
    expect(text).toContain("Dollar values hidden");
  });

  test("without privacy mode it speaks values and the filtered total", () => {
    const text = buildReadoutText(positions, { activeAccounts: [...ACCOUNT_TYPES] });

    expect(text).toContain("worth $5,131.25");
    expect(text).toContain("Total value $5,881.25");
    expect(text).not.toContain("Dollar values hidden");
  });

  test("filters to active accounts and announces the subset", () => {
    const text = buildReadoutText(positions, {
      privacyMode: true,
      activeAccounts: ["taxable"],
    });

    expect(text).toContain("VOO");
    expect(text).not.toContain("AAPL");
    expect(text).toContain("1 position.");
    expect(text).toContain("Showing taxable");
  });

  test("an empty portfolio still produces a sane sentence", () => {
    expect(buildReadoutText([], {})).toBe("No positions to read aloud.");
  });

  test("positions outside every active account are skipped", () => {
    const text = buildReadoutText(positions, {
      privacyMode: true,
      activeAccounts: ["roth"],
    });

    expect(text).toContain("VOO");
    expect(text).not.toContain("AAPL");
    expect(text).toContain("Showing roth");
  });

  test("a position with no name reads as the ticker alone", () => {
    const text = buildReadoutText([position({ name: "", totalShares: 4, allocationPct: 100 })], {
      privacyMode: true,
      activeAccounts: ["roth"],
    });

    expect(text).toContain("VOO. 4 shares, 100.00 percent.");
    expect(text).not.toContain("VOO,");
  });
});

/* ------------------------------------------------- repeat dictation (regression) -- */

/**
 * The modal fills a field when a dictation finishes. It used to compare the new
 * transcript against the previous one, so dictating the same words twice filled
 * the field once — the transcript state does not change on a repeat. The hook now
 * exposes a monotonic `resultCount`, and this pins the behaviour it relies on.
 */
class FakeRecognition {
  static last: FakeRecognition | null = null;
  lang = "";
  continuous = false;
  interimResults = false;
  maxAlternatives = 1;
  onresult: ((event: unknown) => void) | null = null;
  onerror: ((event: unknown) => void) | null = null;
  onend: (() => void) | null = null;
  onstart: (() => void) | null = null;

  constructor() {
    FakeRecognition.last = this;
  }

  start(): void {
    this.onstart?.();
  }

  stop(): void {
    this.onend?.();
  }

  abort(): void {}

  emitFinal(text: string): void {
    const alternative = [{ transcript: text, confidence: 1 }];
    const result = Object.assign([Object.assign(alternative, { transcript: text })], {
      isFinal: true,
    });
    this.onresult?.({ resultIndex: 0, results: [result] });
  }
}

describe("resultCount", () => {
  test("an identical repeated transcript still advances the counter", () => {
    const scope = globalThis as unknown as Record<string, unknown>;
    const before = scope.SpeechRecognition;
    scope.SpeechRecognition = FakeRecognition;

    try {
      const { result } = renderHook(() => useVoiceTelemetry());

      act(() => result.current.dictate());
      act(() => FakeRecognition.last?.emitFinal("VOO"));
      expect(result.current.transcript).toBe("VOO");
      expect(result.current.resultCount).toBe(1);

      // Same words again: the transcript does not change, the counter must.
      act(() => result.current.dictate());
      act(() => FakeRecognition.last?.emitFinal("VOO"));
      expect(result.current.transcript).toBe("VOO");
      expect(result.current.resultCount).toBe(2);
    } finally {
      if (before === undefined) delete scope.SpeechRecognition;
      else scope.SpeechRecognition = before;
    }
  });
});
