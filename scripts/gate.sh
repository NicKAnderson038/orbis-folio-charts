#!/bin/sh
# The single definition of "green" for this repo.
#
# Order matters, and it is deliberate: format -> lint -> typecheck -> test.
# The first three are mechanical and cheap; a diff that fails them is not worth a
# human's or a model's review time. Fixes belong in the worker's commit, never here:
# this script only CHECKS, so "green" always describes the tree that was committed.
#
#   sh scripts/gate.sh          # verify (used by hooks, CI, and before dispatch)
#   sh scripts/gate.sh --fix    # what a coding agent runs BEFORE committing
set -eu

cd "$(dirname "$0")/.."

fix=false
[ "${1:-}" = "--fix" ] && fix=true

stage() { printf '\n[gate] %s\n' "$*"; }

if $fix; then
  stage "0/5 auto-fix (agent side)"
  vp fmt --write
  vp lint --fix
fi

stage "1/5 format"
vp fmt --check

stage "2/5 lint (warnings are errors)"
vp lint --deny-warnings

stage "3/5 types"
vp check --no-fmt

# Canary: a gate that silently stops running the differential oracle is worse than
# no gate, because it still reports green.
test -f src/db/aggregate.diff.test.ts || {
  echo "[gate] FAIL: src/db/aggregate.diff.test.ts is missing — the oracle is not running" >&2
  exit 1
}

stage "4/5 tests (incl. differential oracle)"
out=$(vp test run 2>&1) || { printf '%s\n' "$out"; exit 1; }
printf '%s\n' "$out" | tail -4

count=$(printf '%s\n' "$out" | sed -n 's/.*Tests[[:space:]]\{1,\}\([0-9]\{1,\}\) passed.*/\1/p' | head -1)
[ -n "${count:-}" ] || { echo "[gate] FAIL: could not read the test count" >&2; exit 1; }
[ "$count" -ge 150 ] || {
  echo "[gate] FAIL: only $count tests ran (expected >= 150) — suite silently shrank" >&2
  exit 1
}

stage "5/5 build + bundle markers"
vp build >/tmp/gate-build.log 2>&1 || { tail -20 /tmp/gate-build.log; echo "[gate] FAIL: vp build"; exit 1; }
bundle=$(ls dist/assets/index-*.js 2>/dev/null | head -1)
[ -n "$bundle" ] || { echo "[gate] FAIL: no bundle produced"; exit 1; }
missing=0
while IFS= read -r marker; do
  case "$marker" in ''|'#'*) continue ;; esac
  grep -qF -- "$marker" "$bundle" || { echo "[gate] FAIL: bundle is missing '$marker' — feature not reachable"; missing=1; }
done < scripts/bundle-markers.txt
[ "$missing" -eq 0 ] || exit 1

# PWA artifacts are separate files, not bundle strings: an empty public/icons turns
# the install prompt into a broken manifest with no build error.
for f in dist/manifest.webmanifest dist/sw.js dist/icons/pwa-192x192.png dist/icons/pwa-512x512.png dist/icons/apple-touch-icon-180x180.png; do
  test -f "$f" || { echo "[gate] FAIL: missing PWA artifact $f"; exit 1; }
done

printf '\n[gate] PASS — %s tests, format/lint/types clean, bundle carries every marker\n' "$count"
