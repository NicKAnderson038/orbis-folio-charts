import type { BackupPayload } from "../schemas/portfolioSchema";
import { backupPayloadSchema } from "../schemas/portfolioSchema";
import type { AppSettings, Holding, PortfolioSnapshot, TickerMeta } from "../types/portfolio";

/**
 * Backup payloads (SPEC §12).
 *
 * The export NEVER carries the API key: `backupPayloadSchema` omits it from
 * settings, so a shared JSON file cannot leak a credential. Import is the same
 * schema, and because Zod strips unknown keys rather than rejecting, a hand-edited
 * file with an `apiKey` smuggled into the settings block imports fine but the key is
 * dropped — it never reaches storage. `smuggledApiKey()` lets the UI mention it.
 *
 * Pure on purpose — the caller reads the collections and writes them back; this
 * module never touches storage, so the round-trip is testable without a browser.
 */

export interface BackupSource {
  holdings: readonly Holding[];
  tickerMeta: readonly TickerMeta[];
  snapshots: readonly PortfolioSnapshot[];
  /** The stored settings row, or null when the user has never changed anything. */
  settings: AppSettings | null;
}

/** The settings block an export may contain: identity and preferences, no apiKey. */
export function exportableSettings(settings: AppSettings | null): BackupPayload["settings"] {
  if (!settings) return {};
  return {
    id: settings.id,
    activeAccounts: settings.activeAccounts,
    privacyMode: settings.privacyMode,
  };
}

export function buildBackup(source: BackupSource, now: Date = new Date()): BackupPayload {
  return {
    version: 1,
    exportedAt: now.toISOString(),
    holdings: [...source.holdings],
    tickerMeta: [...source.tickerMeta],
    snapshots: [...source.snapshots],
    settings: exportableSettings(source.settings),
  };
}

export type ImportResult = { ok: true; payload: BackupPayload } | { ok: false; error: string };

export function parseBackup(text: string): ImportResult {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return { ok: false, error: "That file is not valid JSON." };
  }

  const parsed = backupPayloadSchema.safeParse(raw);
  if (!parsed.success) {
    // SPEC §12: list the field paths. One error per attempt hides the rest of a
    // file that is wrong in several places.
    const issues = parsed.error.issues.slice(0, 6).map((issue) => {
      const path = issue.path.join(".");
      return path ? `${path}: ${issue.message}` : issue.message;
    });
    const more = parsed.error.issues.length > issues.length ? " …" : "";
    return { ok: false, error: `Invalid backup file — ${issues.join("; ")}${more}` };
  }

  return { ok: true, payload: parsed.data };
}

/**
 * Detect the common hand-edit: an apiKey in the settings block. Import strips it
 * silently, so this exists purely so the UI can say "the key was ignored" instead
 * of leaving the user believing their credential was restored.
 */
export function smuggledApiKey(text: string): boolean {
  try {
    const raw = JSON.parse(text) as { settings?: { apiKey?: unknown } };
    return raw?.settings?.apiKey !== undefined;
  } catch {
    return false;
  }
}

/** SPEC §12: `orbis-folio-backup-YYYYMMDD-HHmmss.json`, UTC, lexically sortable. */
export function backupFileName(now: Date = new Date()): string {
  const iso = now.toISOString();
  const date = iso.slice(0, 10).replace(/-/g, "");
  const time = iso.slice(11, 19).replace(/:/g, "");
  return `orbis-folio-backup-${date}-${time}.json`;
}

export function serializeBackup(payload: BackupPayload): string {
  return `${JSON.stringify(payload, null, 2)}\n`;
}
