import { z } from "zod";

import { ACCOUNT_TYPES } from "../types/portfolio";

/**
 * Zod 4 note: the 3.x params `invalid_type_error` / `required_error` are accepted
 * but SILENTLY IGNORED. Use the single `error` key, or a bare message string.
 * (Verified on zod 4.6.7: with `invalid_type_error` the message comes back as
 * "Invalid input: expected number, received NaN".)
 */
export const accountSchema = z.enum(ACCOUNT_TYPES);

export const tickerSchema = z
  .string()
  .trim()
  .min(1, "Ticker symbol is required")
  .max(12, "Max 12 characters")
  .regex(/^[A-Za-z0-9.-]+$/, "Only letters, numbers, dots, or hyphens allowed")
  .transform((val) => val.toUpperCase());

export const sharesSchema = z.coerce
  .number({ error: "Enter a valid share count" })
  .positive("Shares must be greater than 0")
  .finite();

export const priceSchema = z.coerce
  .number({ error: "Enter a valid price" })
  .nonnegative("Price cannot be negative")
  .finite();

export const targetPctSchema = z.coerce
  .number({ error: "Enter a valid percentage" })
  .min(0, "Min 0%")
  .max(100, "Max 100%");

export const holdingFormSchema = z.object({
  account: accountSchema,
  mode: z.enum(["set", "add"]),
  ticker: tickerSchema,
  name: z.string().trim().max(100, "Name too long").optional().default(""),
  shares: sharesSchema,
  price: priceSchema.optional(),
  targetPct: targetPctSchema.optional(),
});
export type HoldingFormValues = z.infer<typeof holdingFormSchema>;

export const batchHoldingFormSchema = z.object({
  items: z.array(holdingFormSchema).min(1, "Add at least one holding"),
});
export type BatchHoldingFormValues = z.infer<typeof batchHoldingFormSchema>;

export const holdingSchema = z.object({
  id: z.string().min(1),
  account: accountSchema,
  ticker: tickerSchema,
  shares: sharesSchema,
});
export type HoldingRow = z.infer<typeof holdingSchema>;

export const tickerMetaSchema = z.object({
  ticker: tickerSchema,
  name: z.string().trim().max(100),
  price: priceSchema,
  targetPct: targetPctSchema.optional(),
  updatedAt: z.number().int().nonnegative(),
  isManualOverride: z.boolean().optional(),
});
export type TickerMetaRow = z.infer<typeof tickerMetaSchema>;

export const snapshotSchema = z.object({
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Date must be YYYY-MM-DD"),
  totalValue: z.number().nonnegative(),
  accountTotals: z.object({
    taxable: z.number().nonnegative(),
    roth: z.number().nonnegative(),
    traditional: z.number().nonnegative(),
  }),
});
export type SnapshotRow = z.infer<typeof snapshotSchema>;

export const settingsSchema = z.object({
  id: z.literal("user-settings"),
  activeAccounts: z.array(accountSchema).min(1, "Select at least one account"),
  privacyMode: z.boolean(),
  apiKey: z.string().trim().optional(),
});
export type SettingsRow = z.infer<typeof settingsSchema>;

/** Backup payload: settings are exported WITHOUT the API key. */
export const backupPayloadSchema = z.object({
  version: z.literal(1),
  exportedAt: z.string(),
  holdings: z.array(holdingSchema),
  tickerMeta: z.array(tickerMetaSchema),
  snapshots: z.array(snapshotSchema),
  settings: settingsSchema
    .omit({ apiKey: true })
    .partial({ activeAccounts: true, privacyMode: true, id: true }),
});
export type BackupPayload = z.infer<typeof backupPayloadSchema>;
