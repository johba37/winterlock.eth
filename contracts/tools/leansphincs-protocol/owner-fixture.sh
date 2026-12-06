#!/usr/bin/env bash
# Writes test/fixtures/leansphincs-protocol-owner.json: the owner keys' public keys and every signature the owner
# tests ask for (test/ProtocolKeyOwner.t.sol, test/integration/SafeProtocolKeyOwner.t.sol, and the combined owner's,
# test/CombinedOwner.t.sol and test/integration/SafeCombinedOwner.t.sol). A test that lacks one
# logs "SIGN <key>:<digest>" and fails; this script runs the tests, signs what they asked for with leanVM's signer
# (signer/, "owner" mode), and repeats until none asks. Run it after a change to a digest or to the order of the
# tests' deployments. The Safe suite needs setup.sh's Safe builds.
set -euo pipefail

here=$(cd "$(dirname "$0")" && pwd)
contracts=$(cd "$here/../.." && pwd)
out="$contracts/test/fixtures/leansphincs-protocol-owner.json"
keys=2

(cd "$here/signer" && cargo build --release --quiet)
signer="$here/signer/target/release/leansphincs-protocol-signer"

requests=()
"$signer" owner "$out" "$keys"
for round in 1 2 3 4 5 6 7 8; do
  asked=$(cd "$contracts" && forge test --match-contract 'ProtocolKeyOwner|CombinedOwner' -vv 2>&1 \
    | grep -o 'SIGN [0-9]*:0x[0-9a-f]\{64\}' | cut -d' ' -f2 | sort -u || true)
  new=()
  for r in $asked; do
    [[ " ${requests[*]} " == *" $r "* ]] || new+=("$r")
  done
  if [ ${#new[@]} -eq 0 ]; then
    echo "round $round: no new signatures asked; ${#requests[@]} in $out"
    exit 0
  fi
  requests+=("${new[@]}")
  echo "round $round: ${#new[@]} new, ${#requests[@]} in all"
  "$signer" owner "$out" "$keys" "${requests[@]}"
done
echo "still asking after 8 rounds" >&2
exit 1
