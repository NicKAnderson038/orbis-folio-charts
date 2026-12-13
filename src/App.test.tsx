// @vitest-environment happy-dom
import "fake-indexeddb/auto";

import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, test } from "vite-plus/test";

import App from "./App";

/*
 * Shell smoke test — the acceptance the unit suite cannot give.
 *
 * T7 and T8 both shipped modules that were correct, tested and *unreachable*: no
 * consumer mounted them, so the bundle tree-shook them away and the app stayed a
 * 21-line scaffold. This test walks the same path a user does: the app renders,
 * a holding is entered through the modal, it lands in IndexedDB via the live
 * collection, the aggregate re-derives, and the row plus the hero total appear.
 *
 * If someone unwires the shell again, this fails — which `vp test` alone would not.
 */

afterEach(() => {
  cleanup();
});

/** IndexedDB round-trips are async and the suite runs in parallel: allow real time. */
const SETTLE = { timeout: 8000, interval: 50 };

describe("App shell", () => {
  test("renders the empty state with the voice bar, filter, chart and list", async () => {
    render(<App />);
    expect(await screen.findByText("NO HOLDINGS")).toBeTruthy();
    expect(screen.getByRole("button", { name: /read aloud/i })).toBeTruthy();
    // T9 surfaces
    expect(screen.getByRole("button", { name: "Taxable" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "By Ticker" })).toBeTruthy();
    expect(screen.getByText("Nothing to allocate yet.")).toBeTruthy();
    expect(screen.getByText("No holdings yet.")).toBeTruthy();
  });

  test("the account filter refuses to empty, and groups the chart by account", async () => {
    render(<App />);
    const taxable = (await screen.findByRole("button", { name: "Taxable" })) as HTMLButtonElement;
    expect(taxable.getAttribute("aria-pressed")).toBe("true");

    // Toggling off every pill is refused: SPEC §10 keeps at least one active.
    fireEvent.click(taxable);
    fireEvent.click(screen.getByRole("button", { name: "Roth IRA" }));
    fireEvent.click(screen.getByRole("button", { name: "Traditional IRA" }));
    const stillActive = [
      taxable,
      screen.getByRole("button", { name: "Roth IRA" }),
      screen.getByRole("button", { name: "Traditional IRA" }),
    ].filter((button) => button.getAttribute("aria-pressed") === "true");
    expect(stillActive.length).toBeGreaterThanOrEqual(1);

    const byAccount = screen.getByRole("button", { name: "By Account" });
    fireEvent.click(byAccount);
    await waitFor(() => expect(byAccount.getAttribute("aria-pressed")).toBe("true"), SETTLE);
  });

  test("adding a holding through the modal updates the table and the hero total", async () => {
    render(<App />);
    fireEvent.click(await screen.findByRole("button", { name: /add holding/i }));

    const ticker = (await screen.findByPlaceholderText("VOO")) as HTMLInputElement;
    fireEvent.change(ticker, { target: { value: "VOO" } });
    fireEvent.change(screen.getByPlaceholderText("10"), { target: { value: "10" } });
    fireEvent.change(screen.getByPlaceholderText("410.50"), { target: { value: "100" } });

    fireEvent.click(screen.getByRole("button", { name: /^save$/i }));

    // The write goes through the live collection; the aggregate re-derives.
    await waitFor(() => {
      expect(screen.getAllByText("VOO").length).toBeGreaterThan(0);
    }, SETTLE);

    const total = document.querySelector(".app-total");
    await waitFor(() => expect(total?.textContent).toBe("$1,000.00"), SETTLE);

    // 100% of a single position, allocated by largest remainder.
    expect(screen.getByText("100.00%")).toBeTruthy();
    expect(screen.getByText("1 POSITIONS")).toBeTruthy();
  });
});

/* ------------------------------------------------- batch dictation (T10 wiring) -- */

/**
 * `BatchReviewModal` was shipped in T8 and mounted by nothing. A multi-item
 * utterance now opens it: the rows are reviewed as a unit and Save All writes each
 * one. Drives the real path with a fake recogniser — no speech APIs in happy-dom.
 */
class BatchRecognition {
  static last: BatchRecognition | null = null;
  lang = "";
  continuous = false;
  interimResults = false;
  maxAlternatives = 1;
  onresult: ((event: unknown) => void) | null = null;
  onerror: ((event: unknown) => void) | null = null;
  onend: (() => void) | null = null;
  onstart: (() => void) | null = null;

  constructor() {
    BatchRecognition.last = this;
  }

  start(): void {
    this.onstart?.();
  }

  stop(): void {
    this.onend?.();
  }

  abort(): void {}

  say(text: string): void {
    const alternative = Object.assign([{ transcript: text, confidence: 1 }], { transcript: text });
    this.onresult?.({ resultIndex: 0, results: [Object.assign([alternative], { isFinal: true })] });
  }
}

test("a two-item dictation opens the batch review and saves every row", async () => {
  const scope = globalThis as unknown as Record<string, unknown>;
  const before = scope.SpeechRecognition;
  scope.SpeechRecognition = BatchRecognition;

  try {
    render(<App />);
    fireEvent.click(await screen.findByRole("button", { name: /start dictation/i }));
    act(() => {
      BatchRecognition.last?.say("add five shares of VOO and three shares of QQQ");
      BatchRecognition.last?.onend?.();
    });

    expect(await screen.findByText("Review Holdings")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: /save all/i }));

    await waitFor(() => {
      expect(screen.getAllByText("VOO").length).toBeGreaterThan(0);
      expect(screen.getAllByText("QQQ").length).toBeGreaterThan(0);
    }, SETTLE);
  } finally {
    if (before === undefined) delete scope.SpeechRecognition;
    else scope.SpeechRecognition = before;
  }
});

/* ------------------------------------------------------------- settings (T10) -- */

test("the settings drawer saves a key, toggles privacy and clears data", async () => {
  render(<App />);
  fireEvent.click(await screen.findByRole("button", { name: /^settings$/i }));

  const drawer = await screen.findByRole("dialog", { name: "Settings" });
  expect(drawer).toBeTruthy();

  // The key field is a password input: the credential is never echoed as text.
  const keyField = screen.getByLabelText(/twelve data api key/i) as HTMLInputElement;
  expect(keyField.type).toBe("password");
  fireEvent.change(keyField, { target: { value: "demo-key-123" } });
  fireEvent.click(screen.getByRole("button", { name: /save key/i }));
  await waitFor(
    () => expect(drawer.textContent ?? "").toContain("Key saved on this device."),
    SETTLE,
  );

  // Privacy mode must mask the dollars the user can SEE, not just the spoken text.
  // Earlier tests in this file share the fake IndexedDB, so do not assume a total:
  // assert only that a dollar figure is showing and then gets masked.
  const hero = document.querySelector(".app-total");
  expect(hero?.textContent).toMatch(/^\$/);
  const privacy = screen.getByLabelText(/privacy mode/i) as HTMLInputElement;
  fireEvent.click(privacy);
  await waitFor(() => expect(privacy.checked).toBe(true), SETTLE);
  await waitFor(() => expect(hero?.textContent).toBe("•••"), SETTLE);

  // Clear-all is two-step, then the drawer reports and closes.
  fireEvent.click(screen.getByRole("button", { name: /clear all data/i }));
  fireEvent.click(screen.getByRole("button", { name: /yes, clear all data/i }));
  await waitFor(
    () => expect(screen.queryByRole("dialog", { name: "Settings" })).toBeNull(),
    SETTLE,
  );
});

test("a dismissed dictation is not lost: Add holding reuses its ticker", async () => {
  const scope = globalThis as unknown as Record<string, unknown>;
  const before = scope.SpeechRecognition;
  scope.SpeechRecognition = BatchRecognition;

  try {
    render(<App />);
    fireEvent.click(await screen.findByRole("button", { name: /start dictation/i }));
    act(() => {
      BatchRecognition.last?.say("five shares of msft");
      BatchRecognition.last?.onend?.();
    });

    // The dictation opens the modal prefilled; dismiss it.
    const ticker = (await screen.findByPlaceholderText("VOO")) as HTMLInputElement;
    await waitFor(() => expect(ticker.value).toBe("MSFT"), SETTLE);
    fireEvent.click(screen.getByRole("button", { name: /^cancel$/i }));
    await waitFor(() => expect(screen.queryByPlaceholderText("VOO")).toBeNull(), SETTLE);

    // Re-opening from the header must carry the ticker, not start blank.
    fireEvent.click(screen.getByRole("button", { name: /add holding/i }));
    const reopened = (await screen.findByPlaceholderText("VOO")) as HTMLInputElement;
    expect(reopened.value).toBe("MSFT");
  } finally {
    if (before === undefined) delete scope.SpeechRecognition;
    else scope.SpeechRecognition = before;
  }
});

/* --------------------------------------------------------------- live prices (T10+) -- */

test("saving a key and pressing Refresh fetches prices into the list", async () => {
  const realFetch = globalThis.fetch;
  const calls: string[] = [];
  // Stub the transport, not the service: refresh.ts -> fetchQuotes -> fetch.
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    calls.push(url);
    const symbol = new URL(url).searchParams.get("symbol") ?? "VOO";
    return {
      ok: true,
      status: 200,
      json: async () => ({ symbol, name: `${symbol} Fund`, close: "250.00" }),
    } as unknown as Response;
  }) as typeof fetch;

  try {
    render(<App />);

    // A holding to price.
    fireEvent.click(await screen.findByRole("button", { name: /add holding/i }));
    fireEvent.change((await screen.findByPlaceholderText("VOO")) as HTMLInputElement, {
      target: { value: "QQQ" },
    });
    fireEvent.change(screen.getByPlaceholderText("10") as HTMLInputElement, {
      target: { value: "2" },
    });
    fireEvent.click(screen.getByRole("button", { name: /^save$/i }));

    // A key, then refresh.
    fireEvent.click(await screen.findByRole("button", { name: /^settings$/i }));
    fireEvent.change(screen.getByLabelText(/twelve data api key/i) as HTMLInputElement, {
      target: { value: "live-key" },
    });
    fireEvent.click(screen.getByRole("button", { name: /save key/i }));
    fireEvent.click(screen.getByRole("button", { name: /close settings/i }));
    fireEvent.click(screen.getByRole("button", { name: /^refresh$/i }));

    await waitFor(() => expect(calls.length).toBeGreaterThan(0), SETTLE);
    // $250 x 2 shares = $500.00 somewhere on the page.
    await waitFor(() => expect(document.body.textContent ?? "").toContain("$500.00"), SETTLE);
  } finally {
    globalThis.fetch = realFetch;
  }
});

test("a holding can be deleted, and cancelling deletes nothing", async () => {
  const addHolding = async (ticker: string, shares: string) => {
    fireEvent.click(await screen.findByRole("button", { name: /add holding/i }));
    fireEvent.change((await screen.findByPlaceholderText("VOO")) as HTMLInputElement, {
      target: { value: ticker },
    });
    fireEvent.change(screen.getByPlaceholderText("10") as HTMLInputElement, {
      target: { value: shares },
    });
    fireEvent.click(screen.getByRole("button", { name: /^save$/i }));
    await waitFor(() => expect(screen.queryByPlaceholderText("VOO")).toBeNull(), SETTLE);
  };

  render(<App />);
  await addHolding("SPY", "1");
  await addHolding("IWM", "2");

  // Both cards are present, collapsed; open the IWM one.
  const iwm = await screen.findByText("IWM");
  const details = iwm.closest("details") as HTMLElement | null;
  if (!details) throw new Error("IWM card not found");
  fireEvent.click(details.querySelector("summary") as HTMLElement);

  // Delete asks for confirmation; cancelling leaves the row alone.
  // (Indexed access is `T | undefined` under noUncheckedIndexedAccess, so unwrap it.)
  const [askDelete] = within(details).getAllByRole("button", { name: /^delete$/i });
  if (!askDelete) throw new Error("Delete button missing");
  fireEvent.click(askDelete);
  fireEvent.click(within(details).getByRole("button", { name: /^cancel$/i }));
  expect(screen.queryByText("IWM")).not.toBeNull();

  // Now confirm.
  const [askDeleteAgain] = within(details).getAllByRole("button", { name: /^delete$/i });
  if (!askDeleteAgain) throw new Error("Delete button missing");
  fireEvent.click(askDeleteAgain);
  // In confirm mode the row shows exactly one Delete (the confirm) plus Cancel.
  fireEvent.click(within(details).getByRole("button", { name: /^delete$/i }));

  await waitFor(() => expect(screen.queryByText("IWM")).toBeNull(), SETTLE);
  expect(screen.queryByText("SPY")).not.toBeNull();
});
