#!/bin/sh
# Regenerates WotsD6/Cert.lean and WotsD6/Check.lean from the runtime bytes with Blanc's untrusted producer
# (scripts/lift/lift.py of the pinned Blanc package), then renames the one import of the certificate module:
# the producer derives it from the namespace, and Lake would look for a `Blanc.*` module in the Blanc package.
# The Lean namespace stays Blanc's convention, `Blanc.Lift.WotsVerifierD6`, where the certificate's terms resolve.
# Usage, from formal/wots-evm after `lake update`: scripts/lift.sh [report-dir]
set -eu
HEX=../wots/test/WotsVerifierD6.runtime.hex
SHA=337db526f43616a0a2dd50a1dade18abb7c26f94270e88aec08cb0c27489280c
REPORT=${1:-$(mktemp -d)}
mkdir -p WotsD6
python3 -I -B .lake/packages/blanc/scripts/lift/lift.py --blanc-root .lake/packages/blanc \
  --hex "$HEX" --sha256 "$SHA" --namespace Blanc.Lift.WotsVerifierD6 \
  --cert-out WotsD6/Cert.lean --check-out WotsD6/Check.lean --report-dir "$REPORT"
sed -i 's/^import Blanc\.Lift\.WotsVerifierD6\.Cert$/import WotsD6.Cert/' WotsD6/Check.lean
