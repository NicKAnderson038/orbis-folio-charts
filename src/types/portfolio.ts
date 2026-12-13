export const ACCOUNT_TYPES = ["taxable", "roth", "traditional"] as const;
export type AccountType = (typeof ACCOUNT_TYPES)[number];

export const CASH_SYMBOLS = ["CASH", "SPAXX", "VMFXX", "FDRXX"] as const;
export const CASH_PRICE = 1;
export const CACHE_TTL_MS = 60 * 60 * 1000; // 3,600,000 ms
export const DB_NAME = "orbis-folio-db";
export const DB_VERSION = 1;
export const STORES = ["holdings", "tickerMeta", "snapshots"] as const;
export const SETTINGS_STORAGE_KEY = "orbis-folio-settings";

export interface Holding {
  id: string; // `${account}:${ticker}`
  account: AccountType;
  ticker: string;
  shares: number;
}

export interface TickerMeta {
  ticker: string;
  name: string;
  price: number;
  targetPct?: number;
  updatedAt: number;
  isManualOverride?: boolean;
}

export interface PortfolioSnapshot {
  date: string; // 'YYYY-MM-DD'
  totalValue: number;
  accountTotals: Record<AccountType, number>;
}

export interface AppSettings {
  id: "user-settings";
  activeAccounts: AccountType[];
  privacyMode: boolean;
  apiKey?: string;
}

export interface AggregatedPosition {
  ticker: string;
  name: string;
  totalShares: number;
  price: number;
  marketValue: number;
  allocationPct: number;
  targetPct?: number;
  driftPct?: number;
  accountBreakdown: Partial<Record<AccountType, number>>;
}

export const holdingId = (account: AccountType, ticker: string): string =>
  `${account}:${ticker.trim().toUpperCase()}`;

export const isCashSymbol = (ticker: string): boolean =>
  (CASH_SYMBOLS as readonly string[]).includes(ticker.trim().toUpperCase());
