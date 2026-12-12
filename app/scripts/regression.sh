#!/usr/bin/env bash
# Trusted offline browser checks. Run in a reviewed checkout with a local relayer build.
# A prebuilt relayer suffices. No private checkout, deploy credentials or live RPC are needed.
set -euo pipefail

tier="${1:-full}"
if [[ $tier != full && $tier != smoke && $tier != extension ]] || (( $# > 1 )); then
  echo 'usage: scripts/regression.sh [full|smoke|extension]' >&2
  exit 2
fi
if [[ ! -f ${RELAYER_BUILD:-} ]]; then
  echo 'Set RELAYER_BUILD to the trusted relayer build (dist/relayer.js).' >&2
  exit 1
fi
export RELAYER_BUILD
RELAYER_BUILD="$(realpath "$RELAYER_BUILD")"
cd "$(dirname "$0")/.."
export E2E_FORK_URL=state RELAYER_URL=http://127.0.0.1:9
unset E2E_PREVIEW E2E_DIR WINTERLOCK_ENV_FILE MAINNETS_ON CHAINS_ON
export VITE_WALLETCONNECT_PROJECT_ID='' VITE_SERVICE_PROXY='' SAFE_API_KEY=''
printf 'Browser regression (%s) at %s\n' "$tier" "$(git rev-parse HEAD)"
sha256sum "$RELAYER_BUILD"

# CI already built the Wasm and phone example. The local host can keep warm cargo and npm caches.
if [[ ${REGRESSION_PREPARED:-0} != 1 ]]; then
  npm ci --no-fund --no-audit --prefer-offline
  npm run wasm
  cargo build --locked --release -p winterlock-admin-tool --example phone
fi

# Use temporary packages. Leave the user's unpacked extension and local storage untouched.
scratch="$(mktemp -d)"
trap 'rm -rf "$scratch"' EXIT
export EXTENSION_DIR="$scratch/chromium" FIREFOX_EXTENSION_DIR="$scratch/firefox"
export COMPANION_PHONE=1
VIRTUAL_BOARD=1 ./node_modules/.bin/vite build --outDir "$EXTENSION_DIR" --emptyOutDir
node scripts/build-extension.mjs "$EXTENSION_DIR"
node scripts/manifests.mjs firefox "$EXTENSION_DIR" "$FIREFOX_EXTENSION_DIR"
node --input-type=module -e "import { ensureState } from './e2e/sepolia-state.ts'; await ensureState()"

# Reserve one worker for the packaged browsers. Independent app specs run
# alongside them. Each command has its own output directory and JSON and HTML reports.
packages() {
  # The same extension tests support Chromium's new headless mode. No X server or desktop captures.
  if [[ ${E2E_HEADLESS:-0} == 1 ]]; then
    env -u DISPLAY -u WAYLAND_DISPLAY node e2e/ci.ts extension
  else
    xvfb-run -a -s '-screen 0 1400x880x24' node e2e/ci.ts extension
  fi
}
if [[ $tier == extension ]]; then
  packages
  exit
fi
packages &
pid=$!
status=0
node e2e/ci.ts "$tier" --workers="${E2E_WORKERS:-3}" || status=1
wait "$pid" || status=1
exit "$status"
