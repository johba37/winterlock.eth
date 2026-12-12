#!/usr/bin/env bash
# Assembles the landing site as it is published at winterlock.eth:
#   index.html, fonts/         the landing page
#   design/                    the design system the pages load (Alpenglow, a copy of the private
#                              repository's), without its README.md and its reference page index.html
#   check/                     the exposure check (exposure/), built
#   wallet/                    the wallet overview page
#   hardware-wallet/           preorder announcements and offline signing options
#   security/                  the security overview page
#   docs/                      docs overview and glossary (copied from docs-site/)
#   how-it-works/              how Winterlock works, step by step
#   compare/                   how Winterlock compares with other post-quantum options
#   freeze/                    the freeze, a scenario page
#   freeze-or-fork/            freeze or fork: both scenarios and where they end, for users
#   proof/                     proofs: which parts of the core are proved in Lean
#   board/                     the board's firmware: the page, esptool-js, and the images that
#                              board/release.json names, checked against their SHA-256
#   extension/                 the browser extension's page and its privacy page; its zip stays on the GitHub release
#                              (eth.limo serves no .zip), checked there against release.json
# Usage: ./build-site.sh [out-dir]   (default: site-dist, which must not exist yet)
# For local copy review only, run ./build-site.sh --launch-preview <out-dir>.
# This omits the extension release and leaves the download button disabled.
# Needs Node and npm. The result is the folder to pin to IPFS; nothing else in the repository
# belongs in it. The board's images come from BOARD_IMAGES (default: build-release.sh's output
# folder) or else from the GitHub release. The extension's zip is checked on its GitHub release, so
# the site doesn't build until that release has it.
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
preview=false
if [[ "${1:-}" == --launch-preview ]]; then
  preview=true
  shift
  : "${1:?name a separate output directory for the launch preview}"
fi
out="${1:-$here/site-dist}"
if [ -e "$out" ]; then
  echo "$out exists already: remove it, or name another folder" >&2
  exit 1
fi
# The preview describes the future proof milestone. Keep the public build off
# until its last theorem references are available for the auditor table.
if ! $preview && grep -Fq 'proxy-proof-pending' "$here/proof/index.html"; then
  echo "Launch copy needs the signer proxy and creation code proofs. Use --launch-preview for local review." >&2
  exit 1
fi
(cd "$here/exposure" && npm ci --silent && npm run build --silent)
(cd "$here/board" && npm ci --silent)
mkdir -p "$out"
cp "$here/index.html" "$out/"
cp -r "$here/fonts" "$out/fonts"
cp -r "$here/design" "$out/design"
rm -f "$out/design/README.md"
if [ -d "$here/wallet" ]; then cp -r "$here/wallet" "$out/wallet"; fi
cp -r "$here/hardware-wallet" "$out/hardware-wallet"
if [ -d "$here/security" ]; then cp -r "$here/security" "$out/security"; fi
cp -r "$here/docs-site" "$out/docs"
cp -r "$here/how-it-works" "$out/how-it-works"
cp -r "$here/compare" "$out/compare"
cp -r "$here/freeze" "$out/freeze"
cp -r "$here/freeze-or-fork" "$out/freeze-or-fork"
cp -r "$here/proof" "$out/proof"
cp -r "$here/exposure/dist" "$out/check"
mkdir -p "$out/board"
cp "$here/board/index.html" "$here/board/flash.js" "$here/board/release.json" "$out/board/"
cp "$here/board/node_modules/esptool-js/bundle.js" "$out/board/esptool.js"
cp "$here/board/node_modules/esptool-js/LICENSE" "$out/board/esptool-js-LICENSE.txt"
node "$here/board/images.mjs" "$here/board/release.json" \
  "${BOARD_IMAGES:-$here/hardware/board-signer/firmware/target/release-image}" "$out/board"
mkdir -p "$out/extension"
cp "$here/extension/index.html" "$out/extension/"
mkdir -p "$out/extension/privacy"
cp "$here/extension/privacy/index.html" "$out/extension/privacy/"
if $preview; then
  printf 'User-agent: *\nDisallow: /\n' > "$out/robots.txt"
  echo "Local launch preview only. No extension download."
else
  node "$here/extension/zip.mjs" "$here/extension/release.json" "$out/extension/index.html" --render
  cp "$here/extension/release.json" "$out/extension/"
fi
echo "site in $out: $(find "$out" -type f | wc -l) files, $(du -sh "$out" | cut -f1)"
