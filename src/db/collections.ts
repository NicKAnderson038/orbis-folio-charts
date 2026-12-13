import {
  createCollection,
  createIndexedDB,
  indexedDBCollectionOptions,
  localStorageCollectionOptions,
} from "@tanstack/db";

import {
  holdingSchema,
  settingsSchema,
  snapshotSchema,
  tickerMetaSchema,
} from "../schemas/portfolioSchema";
import { DB_NAME, DB_VERSION, SETTINGS_STORAGE_KEY, STORES } from "../types/portfolio";

/**
 * One database, all stores created in a single upgrade transaction, THEN the
 * collections mounted on that shared IndexedDBInstance.
 *
 * `indexedDBCollectionOptions` never creates a database or a store for you
 * (it throws ObjectStoreNotFoundError at option-build time), so the order here
 * is load-bearing: no collection exists before `createIndexedDB` resolves.
 */
async function createCollections() {
  const db = await createIndexedDB({
    name: DB_NAME,
    version: DB_VERSION,
    stores: [...STORES],
  });

  const holdings = createCollection(
    indexedDBCollectionOptions({
      db,
      name: "holdings",
      schema: holdingSchema,
      getKey: (item) => item.id,
    }),
  );

  const tickerMeta = createCollection(
    indexedDBCollectionOptions({
      db,
      name: "tickerMeta",
      schema: tickerMetaSchema,
      getKey: (item) => item.ticker,
    }),
  );

  const snapshots = createCollection(
    indexedDBCollectionOptions({
      db,
      name: "snapshots",
      schema: snapshotSchema,
      getKey: (item) => item.date,
    }),
  );

  const settings = createCollection(
    localStorageCollectionOptions({
      storageKey: SETTINGS_STORAGE_KEY,
      schema: settingsSchema,
      getKey: (item) => item.id,
    }),
  );

  // Best effort: ask the browser to keep this origin's storage from being
  // evicted. Unsupported (Safari < 15.2, http) or denied promises are ignored —
  // persistence is an optimisation, never a requirement.
  if (typeof navigator !== "undefined" && navigator.storage?.persist) {
    void navigator.storage.persist().catch(() => false);
  }

  return { db, holdings, tickerMeta, snapshots, settings };
}

export type Collections = Awaited<ReturnType<typeof createCollections>>;

/**
 * Module-level singleton. `createCollection` throws when the same collection id
 * is created twice, so bootstrap must run exactly once per page load no matter
 * how many callers (main.tsx, tests, a Suspense boundary) ask for it.
 */
let initPromise: Promise<Collections> | null = null;

export function initCollections(): Promise<Collections> {
  initPromise ??= createCollections().catch((error: unknown) => {
    // A failed bootstrap must not poison every later caller: clear the memo so a
    // retry (e.g. after the user leaves private mode) can attempt it again.
    initPromise = null;
    throw error;
  });

  return initPromise;
}

/**
 * Test-only: forget the memoised bootstrap so the next `initCollections()`
 * builds a fresh database + collections. Waits for any in-flight bootstrap and
 * closes its connection so the database can be deleted between tests.
 */
export async function resetCollectionsForTests(): Promise<void> {
  const pending = initPromise;
  initPromise = null;

  if (!pending) return;

  const collections = await pending.catch(() => null);
  collections?.db.close();
}
