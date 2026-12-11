#!/bin/sh
# Regenerates OwnerV/Cert.lean and OwnerV/Check.lean from the runtime bytes with Blanc's untrusted producer
# (scripts/lift/lift.py of the pinned Blanc package), then renames the one import of the certificate module:
# the producer derives it from the namespace, and Lake would look for a `Blanc.*` module in the Blanc package.
# The Lean namespace stays Blanc's convention, `Blanc.Lift.AdminOwner`.
# The bytes: AdminOwner's deployedBytecode in contracts/out/AdminOwner.sol/AdminOwner.json after `forge build`.
# Usage, from formal/owner-evm once its packages are fetched: scripts/lift.sh [report-dir]
set -eu
HEX=AdminOwner.runtime.hex
SHA=229d08f69520868a14bb190640bdf8ea4f1bbebfba7eb760f3b77035878a1851
REPORT=${1:-$(mktemp -d)}
mkdir -p OwnerV
python3 -I -B .lake/packages/blanc/scripts/lift/lift.py --blanc-root .lake/packages/blanc \
  --hex "$HEX" --sha256 "$SHA" --namespace Blanc.Lift.AdminOwner \
  --cert-out OwnerV/Cert.lean --check-out OwnerV/Check.lean --report-dir "$REPORT"
sed -i 's/^import Blanc\.Lift\.AdminOwner\.Cert$/import OwnerV.Cert/' OwnerV/Check.lean
