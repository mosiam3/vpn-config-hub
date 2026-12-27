#!/usr/bin/env bash
# Publish build outputs to the orphan `feeds` branch (force-pushed, so repo
# history never bloats). The feeds branch contains:
#   index.html        dashboard (when SITE_INDEX is set)
#   data.json  meta.json
#   sub/mix.txt  sub/base64.txt     <- the subscription files
# Public feeds contain only public-safe publish outputs. Raw state and private
# Telegram progress are kept out of the published branch.
#
# Env: STATE_DIR (default state), SITE_INDEX (default site/index.html),
#      FEEDS_BRANCH (default feeds), REMOTE (default origin)
set -euo pipefail

STATE_DIR="$(realpath "${STATE_DIR:-state}")"
PUBLISH_DIR="${STATE_DIR}/publish"
SITE_INDEX="$(realpath "${SITE_INDEX:-site/index.html}")"
BRANCH="${FEEDS_BRANCH:-feeds}"
REMOTE="${REMOTE:-origin}"

if [ ! -f "${PUBLISH_DIR}/data.json" ]; then
  echo "publish.sh: nothing to publish — run pipeline.mjs first (${PUBLISH_DIR}/data.json missing)" >&2
  exit 1
fi

TMP="$(mktemp -d)"
trap 'rm -rf "${TMP}"' EXIT
WT="${TMP}/wt"

# Clone existing feeds branch if it exists; otherwise start a fresh orphan.
if git clone --quiet --depth 1 --branch "${BRANCH}" "${REMOTE}" "${WT}" 2>/dev/null; then
  cd "${WT}"
  git rm -rf --quiet . >/dev/null 2>&1 || true
else
  mkdir -p "${WT}"
  cd "${WT}"
  git init --quiet -b "${BRANCH}"
  git remote add origin "${REMOTE}"
fi

# Copy fresh outputs in.
find . -mindepth 1 -not -path './.git*' -delete 2>/dev/null || true
cp -r "${PUBLISH_DIR}/." ./
[ -f "${SITE_INDEX}" ] && cp "${SITE_INDEX}" ./index.html || true

git config user.name "vpn-config-hub bot"
git config user.email "actions@users.noreply.github.com"
git add -A

if git diff --cached --quiet; then
  echo "publish.sh: feeds unchanged, nothing to push."
  exit 0
fi

git commit --quiet -m "feeds: update $(date -u +%FT%TZ)"
git push --quiet --force origin "${BRANCH}"
echo "publish.sh: feeds branch updated (${BRANCH})."
