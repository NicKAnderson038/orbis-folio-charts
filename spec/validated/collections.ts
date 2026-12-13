import {
  createCollection,
  createIndexedDB,
  indexedDBCollectionOptions,
  localStorageCollectionOptions,
} from "@tanstack/db";
import { DB_NAME, DB_VERSION, SETTINGS_STORAGE_KEY, STORES } from "./types";
import { holdingSchema, settingsSchema, snapshotSchema, tickerMetaSchema } from "./schemas";

/**
 * One database, all stores created in a single upgrade transaction, THEN collections.
 * mounted on a shared IndexedDBInstance — `indexedDBCollectionOptions` never creates
 * a database or store for you, and the store name key is `name`, not `store`.
 */
export async function initCollections() {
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

  if (typeof navigator !== "undefined" && navigator.storage?.persist) {
    void navigator.storage.persist().catch(() => false);
  }

  return { db, holdings, tickerMeta, snapshots, settings };
}

export type Collections = Awaited<ReturnType<typeof initCollections>>;
