#!/bin/sh
# Publish the source to the public GitHub branch, without the internal docs.
#
#   sh scripts/publish-source.sh          # snapshot the current commit -> main
#
# The public repo keeps one linear history (`main`) and one generated branch
# (`gh-pages`). This rebuilds `main` from the current tree minus the working docs,
# as a child of the previous `main` commit, so the push is a fast-forward rather
# than a force-push. Uses a throw-away index: the working tree is never touched.
set -eu

cd "$(dirname "$0")/.."

BRANCH=${BRANCH:-public-src}
REMOTE=${REMOTE:-github}
DEST=${DEST:-main}
DROP=${DROP:-"SPEC.md TASKS.md AGENTS.md docs/gate.md"}

if ! git remote get-url "$REMOTE" >/dev/null 2>&1; then
  echo "[publish] no '$REMOTE' remote. Add one:" >&2
  echo "          git remote add github https://github.com/<you>/<repo>.git" >&2
  exit 1
fi

SHORT=$(git rev-parse --short HEAD)
GIT_INDEX_FILE=$(mktemp -u)
export GIT_INDEX_FILE

git read-tree HEAD
# shellcheck disable=SC2086
git rm --cached -q $DROP 2>/dev/null || true
TREE=$(git write-tree)

PARENT=$(git rev-parse --verify -q "$BRANCH" || true)
if [ -n "$PARENT" ]; then
  COMMIT=$(git commit-tree "$TREE" -p "$PARENT" -m "source: $SHORT ($(date -u +%Y-%m-%dT%H:%M:%SZ))")
else
  COMMIT=$(git commit-tree "$TREE" -m "source: $SHORT")
fi

unset GIT_INDEX_FILE
git branch -f "$BRANCH" "$COMMIT"

echo "[publish] $BRANCH = $COMMIT ($(git ls-tree -r --name-only "$BRANCH" | wc -l) files)"
git push "$REMOTE" "$BRANCH:$DEST"
