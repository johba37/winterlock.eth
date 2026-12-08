#!/bin/sh
# Regenerates LsfV/Cert.lean and LsfV/Check.lean from the runtime bytes with Blanc's untrusted producer
# (scripts/lift/lift.py of the pinned Blanc package), then renames the one import of the certificate module:
# the producer derives it from the namespace, and Lake would look for a `Blanc.*` module in the Blanc package.
# The Lean namespace stays Blanc's convention, `Blanc.Lift.LeanSphincsFVerifier`.
# Usage, from formal/lsf-evm once its packages are fetched: scripts/lift.sh [report-dir]
set -eu
HEX=../lsf/LeanSphincsFVerifier.runtime.hex
SHA=aaca057ba0a17214f8faea340d36091346f2ab53c902ab5b66ddd767d47e3011
REPORT=${1:-$(mktemp -d)}
mkdir -p LsfV
python3 -I -B .lake/packages/blanc/scripts/lift/lift.py --blanc-root .lake/packages/blanc \
  --hex "$HEX" --sha256 "$SHA" --namespace Blanc.Lift.LeanSphincsFVerifier \
  --cert-out LsfV/Cert.lean --check-out LsfV/Check.lean --report-dir "$REPORT"
sed -i 's/^import Blanc\.Lift\.LeanSphincsFVerifier\.Cert$/import LsfV.Cert/' LsfV/Check.lean
