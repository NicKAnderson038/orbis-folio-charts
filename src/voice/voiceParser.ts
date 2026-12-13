/**
 * Pure voice-transcript parser (SPEC §9).
 *
 * Input: a transcript string produced by a speech recogniser (and optionally the
 * known `{ ticker, name }` universe from `tickerMeta`). Output: pre-fill values for
 * `holdingFormSchema` / `batchHoldingFormSchema` plus an optional filter command.
 *
 * Contract: this module NEVER writes anything and imports no browser API — no DOM,
 * no storage, no network. Everything here is a pure string → value transformation so
 * it can run in `bun test` without a browser. The user always confirms the values
 * through validated inputs.
 *
 * Resolution policy ("never guessed"): a ticker is only `resolved` when it came from
 * a security-name match, or when the spelled/literal candidate exists in the provided
 * ticker universe. Anything else stays a *candidate* with `unresolved: true`, which
 * the UI renders as `CHECK TICKER`.
 */
import { ACCOUNT_TYPES } from "../types/portfolio";
import type { AccountType } from "../types/portfolio";

export type VoiceMode = "set" | "add";

/** Minimal shape of a `TickerMeta` row the parser needs for name matching. */
export interface TickerHint {
  ticker: string;
  name: string;
}

export interface ParsedItem {
  /** Account phrase found in the utterance, `null` when none was spoken. */
  account: AccountType | null;
  /** Mode verb found ("add"/"bought"/"more" vs "set"/"total"/"now at"). */
  mode: VoiceMode | null;
  /** Ticker candidate — resolved, or a literal candidate when `unresolved`. */
  ticker: string | null;
  /** Security name, only when the ticker came from a name match. */
  name: string | null;
  /** Share count from a number phrase, `null` when none was spoken. */
  shares: number | null;
  /** True when the ticker could not be confirmed — the UI flags `CHECK TICKER`. */
  unresolved: boolean;
  /** Raw tokens that could not be resolved, for display next to the flag. */
  unresolvedTokens: string[];
}

export interface FilterCommand {
  activeAccounts: AccountType[];
}

export interface ParseResult {
  items: ParsedItem[];
  command?: FilterCommand;
}

/* ------------------------------------------------------------------ tokens -- */

interface Token {
  raw: string;
  lower: string;
}

const MIN_NAME_MATCH_CHARS = 6;
const MAX_TICKER_LENGTH = 12;

/** Split on everything that is not alphanumeric or a decimal point. */
function tokenize(text: string): Token[] {
  return (
    text
      // keep "1,000" as one number before commas become separators
      .replace(/(\d),(\d)/g, "$1$2")
      .split(/[^A-Za-z0-9.]+/)
      .map((piece) => piece.replace(/^\.+/, "").replace(/\.+$/, ""))
      .filter((piece) => piece.length > 0)
      .map((piece) => ({ raw: piece, lower: piece.toLowerCase() }))
  );
}

/* ------------------------------------------------------------ vocabulary -- */

const ONES: Readonly<Record<string, number>> = {
  zero: 0,
  one: 1,
  two: 2,
  three: 3,
  four: 4,
  five: 5,
  six: 6,
  seven: 7,
  eight: 8,
  nine: 9,
  ten: 10,
  eleven: 11,
  twelve: 12,
  thirteen: 13,
  fourteen: 14,
  fifteen: 15,
  sixteen: 16,
  seventeen: 17,
  eighteen: 18,
  nineteen: 19,
};

const TENS: Readonly<Record<string, number>> = {
  twenty: 20,
  thirty: 30,
  forty: 40,
  fifty: 50,
  sixty: 60,
  seventy: 70,
  eighty: 80,
  ninety: 90,
};

/**
 * Phonetic map for letters a recogniser spells out as words (SPEC §9). Applied only
 * to single-token tickers of length ≤ 4. Letters deliberately absent from the spec
 * list (PEE, EX, AITCH, …) are NOT mapped: an unmapped token stays unresolved
 * instead of being guessed.
 */
const PHONETIC: Readonly<Record<string, string>> = {
  cue: "Q",
  are: "R",
  you: "U",
  why: "Y",
  bee: "B",
  see: "C",
  gee: "G",
  jay: "J",
  kay: "K",
  ell: "L",
  emm: "M",
  ess: "S",
  tee: "T",
  vee: "V",
};

/** Filler words from SPEC §9 plus the connective noise a recogniser adds. */
const FILLER_WORDS: ReadonlySet<string> = new Set([
  "add",
  "buy",
  "buying",
  "bought",
  "more",
  "share",
  "shares",
  "of",
  "please",
  "and",
  "to",
  "then",
  "also",
  "another",
  "in",
  "into",
  "my",
  "the",
  "a",
  "an",
  "i",
  "me",
  "just",
  "some",
  "uh",
  "um",
  "set",
  "total",
  "now",
  "at",
]);

/** Small words that may sit inside a security name without breaking the match. */
const NAME_SKIPPABLE: ReadonlySet<string> = new Set(["and", "of", "the"]);

/** Account phrases, longest first so "roth ira" wins over "roth". */
const ACCOUNT_PHRASES: ReadonlyArray<{ words: readonly string[]; account: AccountType }> = [
  { words: ["roth", "ira"], account: "roth" },
  { words: ["traditional", "ira"], account: "traditional" },
  { words: ["trad", "ira"], account: "traditional" },
  { words: ["roth"], account: "roth" },
  { words: ["traditional"], account: "traditional" },
  { words: ["trad"], account: "traditional" },
  { words: ["taxable"], account: "taxable" },
  { words: ["brokerage"], account: "taxable" },
];

/** Mode verbs, longest first ("now at" before "at" is filler). */
const MODE_PHRASES: ReadonlyArray<{ words: readonly string[]; mode: VoiceMode }> = [
  { words: ["now", "at"], mode: "set" },
  { words: ["set"], mode: "set" },
  { words: ["total"], mode: "set" },
  { words: ["add"], mode: "add" },
  { words: ["bought"], mode: "add" },
  { words: ["buy"], mode: "add" },
  { words: ["more"], mode: "add" },
];

const COMMAND_VERBS: ReadonlySet<string> = new Set(["show", "display", "filter", "hide", "only"]);
const COMMAND_LEAD_FILLERS: ReadonlySet<string> = new Set(["please", "hey", "ok", "okay", "just"]);

const ACCOUNT_WORDS: Readonly<Record<string, AccountType>> = {
  roth: "roth",
  traditional: "traditional",
  trad: "traditional",
  taxable: "taxable",
  brokerage: "taxable",
};

/* --------------------------------------------------------------- numbers -- */

function isNumericToken(token: Token): boolean {
  return /^\d+(?:\.\d+)?$/.test(token.raw);
}

function isNumberWord(word: string): boolean {
  return (
    word in ONES ||
    word in TENS ||
    word === "hundred" ||
    word === "thousand" ||
    word === "point" ||
    word === "half"
  );
}

function isNumberStart(token: Token | undefined): boolean {
  if (!token) return false;
  return isNumericToken(token) || isNumberWord(token.lower);
}

/**
 * Read one number phrase starting at `start`:
 *   "three hundred" → 300, "twenty five" → 25, "fourteen point two five" → 14.25,
 *   "point two five" → 0.25, "a half" → 0.5, "three and a half" → 3.5.
 * Returns `null` when no number starts there.
 */
function parseNumberPhrase(
  tokens: Token[],
  used: boolean[],
  start: number,
): { value: number; end: number } | null {
  if (used[start]) return null;

  const lowerAt = (i: number): string | null => {
    const token = tokens[i];
    return token ? token.lower : null;
  };
  const numericAt = (i: number): number | null => {
    const token = tokens[i];
    return token && isNumericToken(token) ? Number(token.raw) : null;
  };

  let i = start;
  let current = 0;
  let thousands = 0;
  let fractional = "";
  let sawAny = false;
  let sawPoint = false;
  let half = false;

  // "a half" / "a hundred" — article used as the number one.
  if (lowerAt(i) === "a") {
    const next = lowerAt(i + 1);
    if (next === "half") return { value: 0.5, end: i + 2 };
    if (next === "hundred" || next === "thousand") i += 1;
    else return null;
  }

  while (i < tokens.length) {
    if (used[i]) break;
    const token = tokens[i]!;
    const word = token.lower;
    const numeric = numericAt(i);

    if (sawPoint) {
      if (numeric !== null) {
        fractional += String(numeric);
        sawAny = true;
        i += 1;
        continue;
      }
      const ones = ONES[word];
      if (ones !== undefined) {
        fractional += String(ones);
        sawAny = true;
        i += 1;
        continue;
      }
      const tens = TENS[word];
      if (tens !== undefined) {
        const nextWord = lowerAt(i + 1);
        const nextOnes = nextWord === null ? undefined : ONES[nextWord];
        // "point twenty five" is spoken as .25, not .205
        if (nextOnes !== undefined && nextOnes < 10) {
          fractional += String(tens + nextOnes);
          i += 2;
        } else {
          fractional += String(tens);
          i += 1;
        }
        sawAny = true;
        continue;
      }
      break;
    }

    if (numeric !== null) {
      if (!Number.isInteger(numeric)) {
        if (sawAny) break;
        return { value: numeric, end: i + 1 };
      }
      current += numeric;
      sawAny = true;
      i += 1;
      continue;
    }

    if (word === "point") {
      sawPoint = true;
      i += 1;
      continue;
    }
    if (word === "half") {
      half = true;
      sawAny = true;
      i += 1;
      break;
    }
    if (word === "hundred") {
      current = (current || 1) * 100;
      sawAny = true;
      i += 1;
      continue;
    }
    if (word === "thousand") {
      thousands += (current || 1) * 1000;
      current = 0;
      sawAny = true;
      i += 1;
      continue;
    }
    if (word === "and") {
      const next = lowerAt(i + 1);
      if (next === "half") {
        i += 1;
        continue;
      }
      if (next === "a" && lowerAt(i + 2) === "half") {
        i += 2;
        continue;
      }
      break;
    }

    const ones = ONES[word];
    if (ones !== undefined) {
      current += ones;
      sawAny = true;
      i += 1;
      continue;
    }
    const tens = TENS[word];
    if (tens !== undefined) {
      current += tens;
      sawAny = true;
      i += 1;
      continue;
    }
    break;
  }

  if (!sawAny && !sawPoint) return null;

  let value = thousands + current;
  if (sawPoint) value += fractional.length > 0 ? Number(`0.${fractional}`) : 0;
  if (half) value += 0.5;
  return { value, end: i };
}

/* -------------------------------------------------------------- commands -- */

function accountsIn(words: readonly string[]): AccountType[] {
  const found = new Set<AccountType>();
  for (const word of words) {
    const account = ACCOUNT_WORDS[word];
    if (account) found.add(account);
  }
  // canonical order keeps output stable regardless of the spoken order
  return ACCOUNT_TYPES.filter((account) => found.has(account));
}

/** "show all accounts", "show roth and traditional", "hide taxable". */
function parseCommand(tokens: Token[]): FilterCommand | undefined {
  const words = tokens.map((token) => token.lower);
  let i = 0;
  while (i < words.length && COMMAND_LEAD_FILLERS.has(words[i]!)) i += 1;

  const verb = words[i];
  if (verb === undefined || !COMMAND_VERBS.has(verb)) return undefined;
  const rest = words.slice(i + 1);

  if (rest.includes("all")) {
    const refersToAccounts = rest.some(
      (word) => word === "accounts" || word === "account" || word === "them" || word === "of",
    );
    return refersToAccounts ? { activeAccounts: [...ACCOUNT_TYPES] } : undefined;
  }

  const found = accountsIn(rest);
  if (found.length === 0) return undefined;

  if (verb === "hide") {
    const remaining = ACCOUNT_TYPES.filter((account) => !found.includes(account));
    return remaining.length > 0 ? { activeAccounts: [...remaining] } : undefined;
  }
  return { activeAccounts: found };
}

/* --------------------------------------------------------------- parsing -- */

function findLastAccount(tokens: Token[], used: boolean[]): AccountType | null {
  let account: AccountType | null = null;
  let i = 0;
  while (i < tokens.length) {
    const phrase = ACCOUNT_PHRASES.find(({ words }) =>
      words.every((word, k) => !used[i + k] && tokens[i + k]?.lower === word),
    );
    if (phrase) {
      for (let k = 0; k < phrase.words.length; k += 1) used[i + k] = true;
      account = phrase.account;
      i += phrase.words.length;
      continue;
    }
    i += 1;
  }
  return account;
}

function findLastMode(tokens: Token[], used: boolean[]): VoiceMode | null {
  let mode: VoiceMode | null = null;
  let i = 0;
  while (i < tokens.length) {
    const phrase = MODE_PHRASES.find(({ words }) =>
      words.every((word, k) => !used[i + k] && tokens[i + k]?.lower === word),
    );
    if (phrase) {
      for (let k = 0; k < phrase.words.length; k += 1) used[i + k] = true;
      mode = phrase.mode;
      i += phrase.words.length;
      continue;
    }
    i += 1;
  }
  return mode;
}

interface NameMatch {
  hint: TickerHint;
  start: number;
  end: number;
  length: number;
}

/**
 * Longest case-insensitive match of a security name (≥ 6 characters) wins.
 * Names are matched word-by-word so "Vanguard S&P 500 ETF" is found in
 * "vanguard s and p 500 etf", and a shorter name that is a prefix of a longer
 * one loses to the longer match.
 */
function findLongestNameMatch(
  tokens: Token[],
  used: boolean[],
  tickers: readonly TickerHint[],
): NameMatch | null {
  let best: NameMatch | null = null;

  for (const hint of tickers) {
    const nameWords = tokenize(hint.name)
      .map((token) => token.lower)
      .filter((word) => word !== "and");
    if (nameWords.length === 0) continue;

    for (let start = 0; start < tokens.length; start += 1) {
      if (used[start]) continue;
      let ti = start;
      let ni = 0;
      while (ti < tokens.length && ni < nameWords.length) {
        if (used[ti]) break;
        const word = tokens[ti]!.lower;
        if (word === nameWords[ni]) {
          ti += 1;
          ni += 1;
          continue;
        }
        // recognisers insert "and"/"of"/"the" inside names ("s and p 500")
        if (ni > 0 && NAME_SKIPPABLE.has(word)) {
          ti += 1;
          continue;
        }
        break;
      }
      if (ni === 0) continue;

      const length = tokens.slice(start, ti).reduce((sum, token) => sum + token.raw.length + 1, -1);
      if (length < MIN_NAME_MATCH_CHARS) continue;
      if (!best || length > best.length) best = { hint, start, end: ti, length };
    }
  }

  return best;
}

const NON_LETTER_WORDS: ReadonlySet<string> = new Set(["a", "i"]);

function isCollapsibleLetter(token: Token): boolean {
  return token.raw.length === 1 && /[A-Za-z]/.test(token.raw) && !NON_LETTER_WORDS.has(token.lower);
}

interface Candidate {
  ticker: string;
  start: number;
  end: number;
  confirmed: boolean;
}

/** Consecutive phonetic words, e.g. "cue cue cue" → QQQ, "double you" → W. */
function readPhoneticRun(
  tokens: Token[],
  used: boolean[],
  start: number,
): { letters: string; end: number } {
  let i = start;
  let letters = "";
  while (i < tokens.length && !used[i]) {
    const word = tokens[i]!.lower;
    if (word === "double" && tokens[i + 1]?.lower === "you" && !used[i + 1]) {
      letters += "W";
      i += 2;
    } else {
      const mapped = PHONETIC[word];
      if (mapped === undefined) break;
      letters += mapped;
      i += 1;
    }
    if (letters.length >= 5) break;
  }
  return { letters, end: i };
}

function findTickerCandidate(
  tokens: Token[],
  used: boolean[],
  tickerSet: ReadonlySet<string>,
): Candidate | null {
  const candidates: Candidate[] = [];

  // 1. literal tokens that exist in the known ticker universe
  for (let i = 0; i < tokens.length; i += 1) {
    if (used[i]) continue;
    const upper = tokens[i]!.raw.toUpperCase();
    if (upper.length <= MAX_TICKER_LENGTH && tickerSet.has(upper)) {
      candidates.push({ ticker: upper, start: i, end: i + 1, confirmed: true });
    }
  }

  // 2. collapsed single-letter runs: "V O O" / "V-O-O" / "V, O, O" → VOO
  let i = 0;
  while (i < tokens.length) {
    if (used[i] || !isCollapsibleLetter(tokens[i]!)) {
      i += 1;
      continue;
    }
    let end = i;
    const letters: string[] = [];
    while (end < tokens.length && !used[end] && isCollapsibleLetter(tokens[end]!)) {
      letters.push(tokens[end]!.raw.toUpperCase());
      end += 1;
    }
    if (letters.length >= 2 && letters.length <= 5) {
      const ticker = letters.join("");
      candidates.push({ ticker, start: i, end, confirmed: tickerSet.has(ticker) });
    }
    i = end;
  }

  // 3. phonetic spellings, only for single-token tickers of length ≤ 4
  i = 0;
  while (i < tokens.length) {
    const run = readPhoneticRun(tokens, used, i);
    if (run.letters.length >= 2 && run.letters.length <= 4) {
      candidates.push({
        ticker: run.letters,
        start: i,
        end: run.end,
        confirmed: tickerSet.has(run.letters),
      });
      i = Math.max(run.end, i + 1);
      continue;
    }
    i += 1;
  }

  // 4. all-uppercase literal tokens a recogniser echoed back ("MSFT")
  for (let j = 0; j < tokens.length; j += 1) {
    if (used[j]) continue;
    const raw = tokens[j]!.raw;
    const lower = raw.toLowerCase();
    if (/^[A-Z]{2,5}$/.test(raw) && !FILLER_WORDS.has(lower) && !isNumberWord(lower)) {
      candidates.push({ ticker: raw, start: j, end: j + 1, confirmed: tickerSet.has(raw) });
    }
  }

  return candidates.find((candidate) => candidate.confirmed) ?? candidates[0] ?? null;
}

function parseSegment(
  tokens: Token[],
  tickers: readonly TickerHint[],
  fallbackMode: VoiceMode | null,
): ParsedItem | null {
  const used = tokens.map(() => false);
  const tickerSet = new Set(tickers.map((hint) => hint.ticker.trim().toUpperCase()));

  // Name matching runs first so a name like "Vanguard Total Stock Market ETF"
  // is not cannibalised by the "total" mode verb.
  const nameMatch = findLongestNameMatch(tokens, used, tickers);
  const nameHint = nameMatch?.hint ?? null;
  if (nameMatch) {
    for (let i = nameMatch.start; i < nameMatch.end; i += 1) used[i] = true;
  }

  const account = findLastAccount(tokens, used);
  const mode = findLastMode(tokens, used) ?? fallbackMode;

  let ticker = nameHint ? nameHint.ticker.trim().toUpperCase() : null;
  let name: string | null = nameHint ? nameHint.name : null;
  let confirmed = nameHint !== null;
  let candidate = nameMatch === null ? findTickerCandidate(tokens, used, tickerSet) : null;

  if (candidate) {
    for (let i = candidate.start; i < candidate.end; i += 1) used[i] = true;
    ticker = candidate.ticker;
    confirmed = candidate.confirmed;
    if (confirmed) {
      const hint = tickers.find((entry) => entry.ticker.trim().toUpperCase() === ticker);
      name = hint ? hint.name : null;
    }
  }

  const shares = (() => {
    for (let i = 0; i < tokens.length; i += 1) {
      const parsed = parseNumberPhrase(tokens, used, i);
      if (parsed) {
        for (let k = i; k < parsed.end; k += 1) used[k] = true;
        return parsed.value;
      }
    }
    return null;
  })();

  // whatever is left over is an unconfirmed ticker candidate, never a guess
  const leftovers: string[] = [];
  for (let i = 0; i < tokens.length; i += 1) {
    if (used[i]) continue;
    const token = tokens[i]!;
    const word = token.lower;
    if (FILLER_WORDS.has(word) || isNumberWord(word) || isNumericToken(token)) continue;
    if (!/^[A-Za-z0-9.-]{1,12}$/.test(token.raw)) continue;
    leftovers.push(token.raw);
  }

  // A token nobody could resolve only counts as a ticker candidate when the
  // utterance actually carries a share count — otherwise it is recognition noise
  // ("show me", "hello there") and the segment is dropped.
  if (ticker === null && shares !== null && leftovers.length > 0) {
    const fallback = leftovers[0]!;
    ticker = fallback.toUpperCase();
    confirmed = false;
    candidate = null;
  }

  if (shares === null && ticker === null) return null;

  const unresolved = !confirmed;
  const unresolvedTokens = unresolved
    ? Array.from(
        new Set([
          ...(candidate
            ? tokens.slice(candidate.start, candidate.end).map((token) => token.raw)
            : []),
          ...leftovers,
        ]),
      )
    : [];

  return {
    account,
    mode,
    ticker,
    name,
    shares,
    unresolved,
    unresolvedTokens,
  };
}

/* ------------------------------------------------------------ item split -- */

const SPLIT_CONNECTORS: ReadonlySet<string> = new Set(["and", "then", "also"]);
const SPLIT_SKIPPABLE: ReadonlySet<string> = new Set([
  "add",
  "buy",
  "bought",
  "more",
  "another",
  "please",
  "then",
  "also",
  "i",
  "just",
  "in",
  "my",
  "roth",
  "traditional",
  "trad",
  "taxable",
  "brokerage",
  "ira",
]);

/**
 * "and" is a filler word, so a boundary is only a boundary when a new number
 * follows it: "… apple inc in my roth and five shares of voo …".
 */
function startsNewItem(tokens: Token[], start: number): boolean {
  const first = tokens[start]?.lower;
  if (first === "half") return false;
  if (first === "a" && tokens[start + 1]?.lower === "half") return false;

  let i = start;
  while (i < tokens.length) {
    const word = tokens[i]!.lower;
    if (!SPLIT_SKIPPABLE.has(word)) break;
    i += 1;
  }
  return isNumberStart(tokens[i]);
}

function splitSegments(tokens: Token[]): Token[][] {
  const segments: Token[][] = [[]];
  for (let i = 0; i < tokens.length; i += 1) {
    const token = tokens[i]!;
    if (i > 0 && SPLIT_CONNECTORS.has(token.lower) && startsNewItem(tokens, i + 1)) {
      segments.push([]);
      continue;
    }
    segments[segments.length - 1]!.push(token);
  }
  return segments.filter((segment) => segment.length > 0);
}

/* ------------------------------------------------------------------- API -- */

export function parseTranscript(
  transcript: string,
  tickers: readonly TickerHint[] = [],
): ParseResult {
  const tokens = tokenize(transcript ?? "");
  if (tokens.length === 0) return { items: [] };

  const command = parseCommand(tokens);
  if (command) return { items: [], command };

  const items: ParsedItem[] = [];
  // A mode verb spoken once governs the whole sentence: "add ten … and five …".
  let carriedMode: VoiceMode | null = null;
  for (const segment of splitSegments(tokens)) {
    const item = parseSegment(segment, tickers, carriedMode);
    if (!item) continue;
    carriedMode = item.mode ?? carriedMode;
    items.push(item);
  }

  return { items };
}
