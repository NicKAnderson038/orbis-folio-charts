// Must be first: installs globalThis.indexedDB / IDBKeyRange so `createIndexedDB`
// (which reads the factory lazily, at init time) opens a fake database.
import "fake-indexeddb/auto";

import { afterAll, beforeEach, describe, expect, test } from "vite-plus/test";

import { DB_NAME, DB_VERSION, SETTINGS_STORAGE_KEY, STORES } from "../types/portfolio";
import { initCollections, resetCollectionsForTests } from "./collections";

/**
 * Bun has no Web Storage, and `localStorageCollectionOptions` resolves
 * `window.localStorage` when the options are built — so a Map-backed shim
 * installed before `initCollections()` is what the settings collection gets.
 */
const memory = new Map<string, string>();

const localStorageShim = {
  getItem: (key: string) => memory.get(key) ?? null,
  setItem: (key: string, value: string) => {
    memory.set(key, value);
  },
  removeItem: (key: string) => {
    memory.delete(key);
  },
  clear: () => {
    memory.clear();
  },
  key: (index: number) => [...memory.keys()][index] ?? null,
  get length() {
    return memory.size;
  },
};

const globals = globalThis as unknown as Record<string, unknown>;
globals.window = {
  localStorage: localStorageShim,
  addEventListener: () => {},
  removeEventListener: () => {},
};

async function deleteDatabase(): Promise<void> {
  await resetCollectionsForTests();

  await new Promise<void>((resolve) => {
    const request = indexedDB.deleteDatabase(DB_NAME);
    const done = () => resolve();
    request.onsuccess = done;
    request.onerror = done;
    request.onblocked = done;
  });
}

/** Raw open, independent of the module under test. */
function openRaw(): Promise<IDBDatabase> {
  return new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open(DB_NAME);
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

describe("initCollections", () => {
  beforeEach(async () => {
    memory.clear();
    await deleteDatabase();
  });

  afterAll(async () => {
    await deleteDatabase();
  });

  test("creates one database containing all three stores", async () => {
    await initCollections();

    const raw = await openRaw();

    try {
      expect(raw.version).toBe(DB_VERSION);
      for (const store of STORES) {
        expect(raw.objectStoreNames.contains(store)).toBe(true);
      }
    } finally {
      raw.close();
    }
  });

  test("mounts each collection on its own store with its own key", async () => {
    const collections = await initCollections();

    expect(collections.holdings).not.toBe(collections.tickerMeta);
    expect(collections.settings).not.toBe(collections.holdings);

    const info = await collections.tickerMeta.utils.getDatabaseInfo();
    expect(info.name).toBe(DB_NAME);
    for (const store of STORES) {
      expect(info.objectStores).toContain(store);
    }
  });

  test("a second initCollections() reuses the first instance", async () => {
    const first = initCollections();
    const second = initCollections();

    expect(second).toBe(first);

    const [a, b] = await Promise.all([first, second]);
    expect(b).toBe(a);
    expect(b.db).toBe(a.db);
  });

  test("round-trips a row through each collection store", async () => {
    const first = await initCollections();

    await first.holdings
      .insert({ id: "roth:VOO", account: "roth", ticker: "VOO", shares: 1.5 })
      .when("settled");
    await first.tickerMeta
      .insert({
        ticker: "VOO",
        name: "Vanguard S&P 500 ETF",
        price: 612.34,
        updatedAt: 1_766_000_000_000,
      })
      .when("settled");
    await first.snapshots
      .insert({
        date: "2026-12-13",
        totalValue: 918.51,
        accountTotals: { taxable: 0, roth: 918.51, traditional: 0 },
      })
      .when("settled");

    await resetCollectionsForTests();

    const second = await initCollections();

    expect(await second.holdings.utils.exportData()).toHaveLength(1);
    expect(await second.holdings.utils.exportData()).toMatchObject([
      { id: "roth:VOO", shares: 1.5 },
    ]);
    expect(await second.tickerMeta.utils.exportData()).toMatchObject([
      { ticker: "VOO", price: 612.34 },
    ]);
    expect(await second.snapshots.utils.exportData()).toMatchObject([{ date: "2026-12-13" }]);
  });

  test("persists settings through localStorage and reloads them", async () => {
    const first = await initCollections();

    await first.settings
      .insert({ id: "user-settings", activeAccounts: ["roth"], privacyMode: true })
      .when("settled");

    const stored = memory.get(SETTINGS_STORAGE_KEY);
    expect(typeof stored).toBe("string");
    expect(stored).toContain('"privacyMode":true');
    expect(stored).toContain('"user-settings"');

    // Drop the live instance and bootstrap again on the same storage.
    await resetCollectionsForTests();
    const second = await initCollections();

    // localStorage collections hydrate on preload, not at construction.
    await second.settings.preload();

    expect(second.settings.get("user-settings")).toMatchObject({
      id: "user-settings",
      activeAccounts: ["roth"],
      privacyMode: true,
    });
  });
});
