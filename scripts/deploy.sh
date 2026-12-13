#!/bin/sh
# Publish the built site to GitHub Pages.
#
#   sh scripts/deploy.sh            # gate, build, publish
#   sh scripts/deploy.sh --skip-gate
#
# The GitHub repo (`NicKAnderson038/orbis-folio-charts`) holds ONLY the built site on
# the `gh-pages` branch — source, spec and history stay private. That is why this
# script exists instead of a normal `git push`: the public branch is generated, never
# edited by hand, and always the output of a gate-passing tree.
set -eu

cd "$(dirname "$0")/.."

REPO_SLUG=${REPO_SLUG:-NicKAnderson038/orbis-folio-charts}
PAGES_URL=${PAGES_URL:-https://nickanderson038.github.io/orbis-folio-charts/}
PUBLISH_DIR=${PUBLISH_DIR:-/tmp/orbis-publish}

[ "${1:-}" = "--skip-gate" ] || sh scripts/gate.sh

SOURCE_SHA=$(git rev-parse --short HEAD)

echo "[deploy] building"
vp build >/tmp/orbis-deploy-build.log 2>&1 || { tail -20 /tmp/orbis-deploy-build.log; exit 1; }

echo "[deploy] staging $PUBLISH_DIR"
rm -rf "$PUBLISH_DIR"
mkdir -p "$PUBLISH_DIR"
cp -R dist/. "$PUBLISH_DIR"/

# QR for the README: regenerate every deploy so it can never point at a stale URL.
if command -v qrencode >/dev/null 2>&1; then
  qrencode -o "$PUBLISH_DIR/qr.png" -s 8 -m 2 -l M "$PAGES_URL"
else
  echo "[deploy] WARN: qrencode not installed — keeping the existing qr.png" >&2
fi

cp deploy/README.md "$PUBLISH_DIR/README.md"
cd "$PUBLISH_DIR"

git init -q -b gh-pages .
git add -A
git -c user.name="orbis-folio-deploy" \
    -c user.email="nicholasanderson@users.noreply.github.com" \
    commit -q -m "deploy: $SOURCE_SHA at $(date -u +%Y-%m-%dT%H:%M:%SZ)"
git remote add origin "https://github.com/$REPO_SLUG.git" 2>/dev/null || true
git push --force origin gh-pages

echo "[deploy] pushed. Pages: $PAGES_URL"
echo "[deploy] first publish takes ~1 min; check with:"
echo "         gh api repos/$REPO_SLUG/pages/builds/latest -q .status"
