/**
 * Pure form logic for `HoldingModal` and `BatchReviewModal` (T8; SPEC §5, §9).
 *
 * Everything the two modals do that is worth testing lives here: seeding state
 * from a parsed voice item, per-field updates that clear only that field's
 * error, validation through the shared schemas, and the Set/Add share maths.
 * No React, no DOM, no collection access — `bun test` runs it directly.
 *
 * Validation is never re-implemented: the whole form is handed to
 * `holdingFormSchema` and the resulting Zod issues are bucketed by field, so
 * the inline messages are exactly the ones SPEC §5 pins down.
 */
import { batchHoldingFormSchema, holdingFormSchema } from "../../schemas/portfolioSchema";
import type { BatchHoldingFormValues, HoldingFormValues } from "../../schemas/portfolioSchema";
import { ACCOUNT_TYPES } from "../../types/portfolio";
import type { AccountType } from "../../types/portfolio";
import type { ParsedItem } from "../../voice/voiceParser";

export type HoldingFormMode = "set" | "add";

/** Every editable field, in display order. */
export const HOLDING_FORM_FIELDS = [
  "account",
  "mode",
  "ticker",
  "name",
  "shares",
  "price",
  "targetPct",
] as const;
export type HoldingFormField = (typeof HOLDING_FORM_FIELDS)[number];

/** One message per field — the first issue Zod reports for that field wins. */
export type HoldingFormErrors = Partial<Record<HoldingFormField, string>>;

export interface HoldingFormState {
  account: AccountType;
  mode: HoldingFormMode;
  ticker: string;
  name: string;
  /** Held as strings so typing is never blocked; coerced at validation. */
  shares: string;
  price: string;
  targetPct: string;
  /** Parser could not confirm the ticker → the UI flags `CHECK TICKER`. */
  tickerUnresolved: boolean;
  errors: HoldingFormErrors;
}

export interface HoldingFormDefaults {
  account?: AccountType;
  mode?: HoldingFormMode;
}

export const DEFAULT_ACCOUNT: AccountType = "taxable";

/**
 * `set` is the safe default: re-entering a position's total is idempotent,
 * whereas a default of `add` would silently double a holding the user meant to
 * correct. Voice can override it when the utterance said "add"/"bought"/"more".
 */
export const DEFAULT_MODE: HoldingFormMode = "set";

const FIELD_SET: ReadonlySet<string> = new Set(HOLDING_FORM_FIELDS);

export function isHoldingFormField(value: unknown): value is HoldingFormField {
  return typeof value === "string" && FIELD_SET.has(value);
}

function isAccountType(value: string): value is AccountType {
  return (ACCOUNT_TYPES as readonly string[]).includes(value);
}

export function emptyHoldingForm(): HoldingFormState {
  return {
    account: DEFAULT_ACCOUNT,
    mode: DEFAULT_MODE,
    ticker: "",
    name: "",
    shares: "",
    price: "",
    targetPct: "",
    tickerUnresolved: false,
    errors: {},
  };
}

/**
 * Initial state from a voice parser item (SPEC §9).
 *
 * The parser only ever supplies account / mode / ticker / name / shares, so
 * price and target start empty and every value stays editable. Nothing is
 * written: this is pre-fill, and the user still confirms through Save.
 */
export function initialHoldingForm(
  parsed: ParsedItem | null = null,
  defaults: HoldingFormDefaults = {},
): HoldingFormState {
  return {
    account: parsed?.account ?? defaults.account ?? DEFAULT_ACCOUNT,
    mode: parsed?.mode ?? defaults.mode ?? DEFAULT_MODE,
    ticker: parsed?.ticker ?? "",
    name: parsed?.name ?? "",
    shares: parsed?.shares === null || parsed?.shares === undefined ? "" : String(parsed.shares),
    price: "",
    targetPct: "",
    tickerUnresolved: parsed?.unresolved ?? false,
    errors: {},
  };
}

/**
 * Fill a single field from a parser item, for the modal's field-level mics.
 * Only the targeted field moves; a `null` parser value leaves the field alone
 * rather than wiping what the user typed.
 */
export function applyParsedToField(
  state: HoldingFormState,
  field: HoldingFormField,
  parsed: ParsedItem,
): HoldingFormState {
  switch (field) {
    case "account":
      return parsed.account ? updateHoldingField(state, field, parsed.account) : state;
    case "mode":
      return parsed.mode ? updateHoldingField(state, field, parsed.mode) : state;
    case "ticker":
      if (!parsed.ticker) return state;
      return {
        ...updateHoldingField(state, field, parsed.ticker),
        // A ticker the recogniser could not confirm keeps its CHECK TICKER flag.
        tickerUnresolved: parsed.unresolved,
      };
    case "name":
      return parsed.name ? updateHoldingField(state, field, parsed.name) : state;
    case "shares":
      return parsed.shares === null || parsed.shares === undefined
        ? state
        : updateHoldingField(state, field, String(parsed.shares));
    case "price":
    case "targetPct":
      // The parser never speaks a price or a target, so nothing to apply.
      return state;
  }
}

/**
 * Field update that clears *only* this field's error, the moment the value
 * changes (SPEC §5: "clear a field's error the moment that field changes").
 * Other fields keep their messages until they are edited, blurred or the form
 * is submitted — the user should not lose a ticker error by fixing shares.
 */
export function updateHoldingField(
  state: HoldingFormState,
  field: HoldingFormField,
  value: string,
): HoldingFormState {
  const next: HoldingFormState = { ...state };

  switch (field) {
    case "account":
      if (isAccountType(value)) next.account = value;
      break;
    case "mode":
      next.mode = value === "add" ? "add" : "set";
      break;
    case "ticker":
      next.ticker = value;
      // Typing confirms intent; the CHECK TICKER flag is a voice hint only.
      next.tickerUnresolved = false;
      break;
    case "name":
      next.name = value;
      break;
    case "shares":
      next.shares = value;
      break;
    case "price":
      next.price = value;
      break;
    case "targetPct":
      next.targetPct = value;
      break;
  }

  if (state.errors[field] !== undefined) {
    const errors = { ...state.errors };
    delete errors[field];
    next.errors = errors;
  }

  return next;
}

export interface HoldingFormValidation {
  valid: boolean;
  /** Coerced, schema-normalised values — only when `valid`. */
  values: HoldingFormValues | null;
  errors: HoldingFormErrors;
}

interface HoldingFormInput {
  account: AccountType;
  mode: HoldingFormMode;
  ticker: string;
  name: string;
  shares: string | undefined;
  price: string | undefined;
  targetPct: string | undefined;
}

/** Empty optional fields become `undefined` and are dropped by the schema. */
const optionalText = (value: string): string | undefined => {
  const trimmed = value.trim();
  return trimmed.length === 0 ? undefined : trimmed;
};

function toFormInput(state: HoldingFormState): HoldingFormInput {
  return {
    account: state.account,
    mode: state.mode,
    ticker: state.ticker,
    name: state.name,
    // `''` would coerce to 0 and read as "Shares must be greater than 0";
    // passing undefined keeps the schema's own "Enter a valid share count".
    shares: optionalText(state.shares),
    price: optionalText(state.price),
    targetPct: optionalText(state.targetPct),
  };
}

function bucketErrors(
  issues: readonly { path: PropertyKey[]; message: string }[],
): HoldingFormErrors {
  const errors: HoldingFormErrors = {};
  for (const issue of issues) {
    const field = issue.path[0];
    if (!isHoldingFormField(field)) continue;
    errors[field] ??= issue.message;
  }
  return errors;
}

/** Validate the whole form through `holdingFormSchema` (SPEC §5). */
export function validateHoldingForm(state: HoldingFormState): HoldingFormValidation {
  const result = holdingFormSchema.safeParse(toFormInput(state));
  if (result.success) return { valid: true, values: result.data, errors: {} };
  return { valid: false, values: null, errors: bucketErrors(result.error.issues) };
}

/** The message for one field, or `null` — used by blur and by the inline slot. */
export function validateHoldingField(
  state: HoldingFormState,
  field: HoldingFormField,
): string | null {
  return validateHoldingForm(state).errors[field] ?? null;
}

/**
 * Validate on blur (SPEC §5): recompute just the blurred field's error and
 * leave every other message untouched.
 */
export function blurHoldingField(
  state: HoldingFormState,
  field: HoldingFormField,
): HoldingFormState {
  const message = validateHoldingField(state, field);
  const errors = { ...state.errors };
  if (message === null) delete errors[field];
  else errors[field] = message;
  return { ...state, errors };
}

/** Guards against float noise when fractional shares are summed (0.1 + 0.2). */
const SHARES_PRECISION = 1_000_000;

function roundShares(value: number): number {
  return Math.round(value * SHARES_PRECISION) / SHARES_PRECISION;
}

/**
 * Resulting share count for a Set/Add submission.
 *
 *   set  → the entered value replaces whatever was held;
 *   add  → the entered value increments an existing holding;
 *   no existing holding (or `null`) → the entered value, either mode.
 *
 * Inputs are expected to be finite; anything else is treated as 0 so a bad
 * value can never turn a holding into NaN.
 */
export function applySharesMode(
  existingShares: number | null | undefined,
  input: number,
  mode: HoldingFormMode,
): number {
  const entered = Number.isFinite(input) ? input : 0;
  if (mode === "set" || existingShares === null || existingShares === undefined) return entered;
  const base = Number.isFinite(existingShares) ? existingShares : 0;
  return roundShares(base + entered);
}

/* ------------------------------------------------------------------ batch -- */

export function batchRowsFromParsed(
  items: readonly ParsedItem[],
  defaults: HoldingFormDefaults = {},
): HoldingFormState[] {
  return items.map((item) => initialHoldingForm(item, defaults));
}

export function updateBatchRow(
  rows: readonly HoldingFormState[],
  index: number,
  field: HoldingFormField,
  value: string,
): HoldingFormState[] {
  return rows.map((row, i) => (i === index ? updateHoldingField(row, field, value) : row));
}

export function blurBatchRow(
  rows: readonly HoldingFormState[],
  index: number,
  field: HoldingFormField,
): HoldingFormState[] {
  return rows.map((row, i) => (i === index ? blurHoldingField(row, field) : row));
}

export function removeBatchRow(
  rows: readonly HoldingFormState[],
  index: number,
): HoldingFormState[] {
  return rows.filter((_, i) => i !== index);
}

export interface BatchValidation {
  valid: boolean;
  values: BatchHoldingFormValues | null;
  /** Per-row field errors, same order as the rows. */
  rowErrors: HoldingFormErrors[];
  /** Row indices that need attention — drives the magenta highlight. */
  invalidRows: number[];
  /** Whole-batch message (e.g. an empty list); `null` when only rows failed. */
  formError: string | null;
}

/**
 * Save All validates the batch as one unit (SPEC §10): `items.<i>.<field>`
 * paths are folded back onto their row so the modal can highlight exactly the
 * rows that block the save.
 */
export function validateBatchRows(rows: readonly HoldingFormState[]): BatchValidation {
  const rowErrors: HoldingFormErrors[] = rows.map(() => ({}));
  const result = batchHoldingFormSchema.safeParse({ items: rows.map(toFormInput) });

  if (result.success) {
    return { valid: true, values: result.data, rowErrors, invalidRows: [], formError: null };
  }

  let formError: string | null = null;
  for (const issue of result.error.issues) {
    const [head, index, field] = issue.path;
    if (head !== "items" || typeof index !== "number" || !isHoldingFormField(field)) {
      formError ??= issue.message;
      continue;
    }
    const bucket = rowErrors[index];
    if (!bucket) continue;
    bucket[field] ??= issue.message;
  }

  const invalidRows = rowErrors.flatMap((errors, index) =>
    Object.keys(errors).length > 0 ? [index] : [],
  );

  return { valid: false, values: null, rowErrors, invalidRows, formError };
}
