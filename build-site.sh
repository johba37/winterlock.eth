#!/usr/bin/env bash
# Assembles the landing site as it is published at winterlock.eth:
#   index.html, fonts/, img/   the landing page
#   check/                     the exposure check (exposure/), built
#   freeze/                    the freeze, a scenario page
#   proof/                     proofs: which parts of the core are proved in Lean
#   board/                     the board's firmware: the page, esptool-js, and the images that
#                              board/release.json names, checked against their SHA-256
#   extension/                 the browser extension: the page, and the zip that
#                              extension/release.json names, checked against its SHA-256
# Usage: ./build-site.sh [out-dir]   (default: site-dist, which must not exist yet)
# Needs Node and npm. The result is the folder to pin to IPFS; nothing else in the repository
# belongs in it. The board's images come from BOARD_IMAGES (default: build-release.sh's output
# folder) or else from the GitHub release; the extension's zip from EXTENSION_ZIP (default: npm run
# extension:zip's output folder, app/release-extension) or else from its GitHub release.
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
out="${1:-$here/site-dist}"
if [ -e "$out" ]; then
  echo "$out exists already: remove it, or name another folder" >&2
  exit 1
fi
(cd "$here/exposure" && npm ci --silent && npm run build --silent)
(cd "$here/board" && npm ci --silent)
mkdir -p "$out"
cp "$here/index.html" "$out/"
cp -r "$here/fonts" "$out/fonts"
cp -r "$here/img" "$out/img"
cp -r "$here/freeze" "$out/freeze"
cp -r "$here/proof" "$out/proof"
cp -r "$here/exposure/dist" "$out/check"
mkdir -p "$out/board"
cp "$here/board/index.html" "$here/board/flash.js" "$here/board/release.json" "$out/board/"
cp "$here/board/node_modules/esptool-js/bundle.js" "$out/board/esptool.js"
cp "$here/board/node_modules/esptool-js/LICENSE" "$out/board/esptool-js-LICENSE.txt"
node "$here/board/images.mjs" "$here/board/release.json" \
  "${BOARD_IMAGES:-$here/hardware/board-signer/firmware/target/release-image}" "$out/board"
mkdir -p "$out/extension"
cp "$here/extension/index.html" "$here/extension/release.json" "$out/extension/"
node "$here/extension/zip.mjs" "$here/extension/release.json" \
  "${EXTENSION_ZIP:-$here/app/release-extension}" "$here/extension/index.html" "$out/extension"
echo "site in $out: $(find "$out" -type f | wc -l) files, $(du -sh "$out" | cut -f1)"
