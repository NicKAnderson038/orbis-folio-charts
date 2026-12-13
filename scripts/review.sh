#!/bin/sh
# Ask an independent reviewer (DeepSeek V4 Pro) for a verdict on a diff.
#
#   sh scripts/review.sh <base> [<tip>]      default tip = HEAD
#
# Exit: 0 = PASS, 1 = FAIL (blocking findings), 2 = reviewer unavailable/error.
#
# The reviewer is given the diff, the spec, and the gate output — and is told not
# to repeat what the machines already proved (format, lint, types, tests). Its job
# is the judgement a test cannot make: does this diff do what the spec says, and
# does it break anything the tests do not cover.
#
# Same-vendor caveat: the workers run deepseek-flash and this runs deepseek-v4-pro.
# A different vendor would be a stronger check; this is still a separate context
# that did not write the code.
set -u

BASE=${1:?usage: review.sh <base> [tip]}
TIP=${2:-HEAD}
MODEL=${REVIEW_MODEL:-deepseek-v4-pro}
PROVIDER=${REVIEW_PROVIDER:-deepseek}
MAX_DIFF_CHARS=${MAX_DIFF_CHARS:-120000}

cd "$(dirname "$0")/.." || exit 2

diff_text=$(git diff --no-color "$BASE...$TIP" 2>/dev/null) || {
  echo "[review] cannot diff $BASE...$TIP" >&2
  exit 2
}
[ -n "$diff_text" ] || { echo "[review] empty diff — nothing to review"; exit 0; }

diff_chars=$(printf '%s' "$diff_text" | wc -c)
diffstat=$(git diff --stat "$BASE...$TIP" | tail -1)
changed=$(git diff --name-only "$BASE...$TIP" | head -40)

if [ "$diff_chars" -gt "$MAX_DIFF_CHARS" ]; then
  printf '%s' "$diff_text" | head -c "$MAX_DIFF_CHARS" > /tmp/review-diff.txt
  truncated="The diff below is TRUNCATED at $MAX_DIFF_CHARS characters. Judge only what you can read and say plainly what you could not see."
else
  printf '%s' "$diff_text" > /tmp/review-diff.txt
  truncated=""
fi

spec_section=""
[ -f SPEC.md ] && spec_section=$(head -c 24000 SPEC.md)

prompt=/tmp/review-prompt.md
{
  cat <<'PROMPT'
You are a strict code reviewer. You did not write this code and you owe it no
benefit of the doubt. Be terse: no praise, no summary of what the diff does,
no restating the diff back.

A deterministic gate has ALREADY enforced, and you must not report:
  - formatting or style (Oxfmt)
  - lint findings (Oxlint, type-aware)
  - type errors (tsc)
  - whether the existing tests pass (Vitest)
Report only what those checks cannot catch.

Look for, in priority order:
  1. Behaviour that contradicts the specification below.
  2. Correctness bugs on inputs the tests do not cover (empty, zero, negative,
     duplicate, out-of-order, concurrent, offline, malformed API payloads).
  3. Data-integrity and money/rounding errors; anything that could persist a
     wrong value or lose user data.
  4. Security: secrets in code or logs, unvalidated external input, unsafe eval,
     credential handling.
  5. Error handling that silently swallows a failure the user would need to know
     about.
Do NOT report: naming taste, file layout, "consider adding tests" with no
specific missing case, or anything you cannot point at in the diff.

Each finding: `file:line — what is wrong — the concrete input or sequence that
triggers it — why the spec or the code's own contract says otherwise`.
If you are unsure whether something is a real defect, say so and mark it
ADVISORY instead of BLOCKING. Never invent a line number.

Before you report that a VALUE is wrong (unfiltered, stale, unrounded, unscaled,
double-counted), you must trace where that value is produced, not just where it is
read. Grep its producer and its callers and state the trace in one line, e.g.
`trace: positions come from aggregatePositions(..., activeAccounts) in
src/db/usePortfolioQuery.ts:101, so totalShares is already re-based`. A finding
whose trace you did not do is ADVISORY and must say `trace: not verified`. Reporting
a value as unfiltered when its producer already filtered it is the most damaging
error you can make here: it blocks correct code and provokes a fix that double-
filters it.

`VERDICT` and `BLOCKING` must agree: FAIL if and only if the count is above zero.

End your reply with exactly these two lines and nothing after them:
VERDICT: PASS
BLOCKING: <count>
PROMPT

  printf '\n## Diffstat\n%s\n\n## Files changed\n%s\n\n' "$diffstat" "$changed"
  [ -n "$truncated" ] && printf '## Note\n%s\n\n' "$truncated"
  printf '## Specification (SPEC.md)\n\n%s\n\n' "${spec_section:-<no SPEC.md>}"
  printf '## Diff (%s...%s)\n\n```diff\n' "$BASE" "$TIP"
  cat /tmp/review-diff.txt
  printf '\n```\n'
} > "$prompt"

out=$(timeout 600 hermes chat -Q --provider "$PROVIDER" -m "$MODEL" --query-file "$prompt" 2>&1)
status=$?
if [ $status -ne 0 ] || [ -z "$out" ]; then
  echo "[review] reviewer unavailable (exit $status) — treating as NOT PASSED" >&2
  printf '%s\n' "$out" | tail -5 >&2
  exit 2
fi

# Drop the trailing session_id line the CLI appends in quiet mode.
report=$(printf '%s\n' "$out" | grep -v '^session_id: ')
printf '%s\n' "$report" > /tmp/review-report.md

verdict=$(printf '%s\n' "$report" | sed -n 's/^VERDICT:[[:space:]]*\(PASS\|FAIL\).*/\1/p' | tail -1)
blocking=$(printf '%s\n' "$report" | sed -n 's/^BLOCKING:[[:space:]]*\([0-9]\{1,\}\).*/\1/p' | tail -1)

if [ -z "$verdict" ]; then
  echo "[review] reviewer produced no VERDICT line — treating as NOT PASSED" >&2
  printf '%s\n' "$report" | tail -20 >&2
  exit 2
fi

echo "[review] verdict=$verdict blocking=${blocking:-?} (report: /tmp/review-report.md)"

# The count is authoritative: a run that says PASS while listing blocking findings
# (observed once) must not be read as a pass.
if [ "${blocking:-0}" != 0 ] && [ "$verdict" = PASS ]; then
  echo "[review] verdict line disagrees with the count — treating as FAIL" >&2
  verdict=FAIL
fi

[ "$verdict" = PASS ] && [ "${blocking:-0}" = 0 ] && exit 0
printf '%s\n' "$report" | sed -n '1,120p'
exit 1
