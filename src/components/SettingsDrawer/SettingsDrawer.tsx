import { useEffect, useState } from "react";

import styles from "./SettingsDrawer.module.css";

export interface SettingsDrawerProps {
  open: boolean;
  onClose: () => void;
  /** Stored key, shown masked. Empty string when none is set. */
  apiKey: string;
  privacyMode: boolean;
  /** Empty when the last save failed (e.g. a rejected import). */
  status: string;
  onSaveApiKey: (key: string) => void;
  onTogglePrivacy: (next: boolean) => void;
  onExport: () => void;
  onImport: (file: File) => void;
  onClearAll: () => void;
}

/**
 * Settings drawer (SPEC §10, §12, §16).
 *
 * The API key is held in the drawer's own state and only leaves it on Save; it is
 * rendered as a password field and never echoed back into the DOM as plain text.
 * Import takes a file, not a paste, so a huge payload cannot be dropped into a
 * textarea; the parse/merge lives in `db/backup.ts` and is unit tested there.
 */
export function SettingsDrawer({
  open,
  onClose,
  apiKey,
  privacyMode,
  status,
  onSaveApiKey,
  onTogglePrivacy,
  onExport,
  onImport,
  onClearAll,
}: SettingsDrawerProps) {
  const [draftKey, setDraftKey] = useState(apiKey);
  const [confirmClear, setConfirmClear] = useState(false);

  // Re-seed when the stored key changes underneath (import, clear, first load).
  useEffect(() => {
    setDraftKey(apiKey);
  }, [apiKey]);

  useEffect(() => {
    if (!open) setConfirmClear(false);
  }, [open]);

  if (!open) return null;

  return (
    <div className={styles.scrim} role="presentation" onClick={onClose}>
      <aside
        className={styles.drawer}
        role="dialog"
        aria-modal="true"
        aria-label="Settings"
        onClick={(event) => event.stopPropagation()}
      >
        <header className={styles.header}>
          <h2 className={styles.title}>Settings</h2>
          <button
            type="button"
            className={styles.close}
            onClick={onClose}
            aria-label="Close settings"
          >
            ×
          </button>
        </header>

        <label className={styles.field}>
          <span className={styles.label}>Twelve Data API key</span>
          <input
            type="password"
            className={styles.input}
            value={draftKey}
            placeholder="paste your key"
            autoComplete="off"
            spellCheck={false}
            onChange={(event) => setDraftKey(event.target.value)}
          />
        </label>
        <button
          type="button"
          className={styles.primary}
          onClick={() => onSaveApiKey(draftKey.trim())}
        >
          Save key
        </button>
        <p className={styles.hint}>
          Stored on this device only. It is never written into an export.
        </p>

        <label className={styles.toggle}>
          <input
            type="checkbox"
            checked={privacyMode}
            onChange={(event) => onTogglePrivacy(event.target.checked)}
          />
          <span>Privacy mode — hide dollar values</span>
        </label>

        <hr className={styles.rule} />

        <button type="button" className={styles.secondary} onClick={onExport}>
          Export JSON
        </button>

        <label className={styles.secondary}>
          Import JSON
          <input
            type="file"
            accept="application/json,.json"
            className={styles.file}
            onChange={(event) => {
              const file = event.target.files?.[0];
              if (file) onImport(file);
              event.target.value = "";
            }}
          />
        </label>

        {confirmClear ? (
          <div className={styles.confirm}>
            <p className={styles.warn}>Delete every holding, price and setting on this device?</p>
            <button type="button" className={styles.danger} onClick={onClearAll}>
              Yes, clear all data
            </button>
            <button
              type="button"
              className={styles.secondary}
              onClick={() => setConfirmClear(false)}
            >
              Cancel
            </button>
          </div>
        ) : (
          <button type="button" className={styles.danger} onClick={() => setConfirmClear(true)}>
            Clear all data
          </button>
        )}

        <p className={styles.status} role="status">
          {status}
        </p>
      </aside>
    </div>
  );
}
