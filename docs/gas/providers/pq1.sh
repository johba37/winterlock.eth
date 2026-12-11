# PQ1 (EthereumPhone/PQ1): PQSmartWallet as deployed on Ethereum mainnet (audit-freeze set of 2026-10-21) on
# EntryPoint v0.6, signed with the repository's own Python C10 signer. Sourced by run.sh.

PQ1_COMMIT=f2a6081414377f8056480b7e6f0abb0edee62504

pq1_prepare() {
  local d="$WORK/repos/pq1"
  clone_at "$d" https://github.com/EthereumPhone/PQ1 "$PQ1_COMMIT"
  export PQ1_SIGNER="$d/contracts/verification/scripts/independent_c10_signer.py" PQ1_SIGN="$HERE/providers/pq1-sign.py"
  # two keys from labels: a 32-byte secret seed and a 16-byte public seed each
  export PQ1_MASTER_SK=$(cast keccak "gas comparison: pq1 bootstrap")
  export PQ1_MASTER_PKSEED=0x$(cast keccak "gas comparison: pq1 bootstrap seed" | cut -c3-34)
  export PQ1_SLOT_SK=$(cast keccak "gas comparison: pq1 slot")
  export PQ1_SLOT_PKSEED=0x$(cast keccak "gas comparison: pq1 slot seed" | cut -c3-34)
}

pq1_setup() {
  # the deployment at the fork block is the one the repository records (deployments/eth-mainnet.json), byte for byte
  python3 -I -c 'import json,sys; d=json.load(open(sys.argv[1])); [print(k, d["contracts"][k], h) for k, h in d["runtimeCodehashes"].items()]' \
    "$WORK/repos/pq1/contracts/smart-wallet/deployments/eth-mainnet.json" | while read -r name addr hash; do
    [ "$(cast keccak "$(cast code "$addr" --rpc-url "$ANVIL")")" = "$hash" ] ||
      { log "pq1: $name at $addr is not the code PQ1 records"; exit 1; }
  done
  load < <(forge_lines "$(WL_DIR)" script/gas/Pq1Gas.s.sol:Pq1Gas "setup()")
  pq1_SENDER=$BUNDLER_KEY; pq1_HOLDER=$PQ1_ACCOUNT
  fund "$PQ1_ACCOUNT"
  # the first operation deploys the wallet (initCode, with the bootstrap key's signature) and approves the router
  load < <(pq1_build 0)
  send_tx "$BUNDLER_KEY" "$TO" 0 "$DATA" | check_ok
  [ "$(erc20_allowance "$PQ1_ACCOUNT")" != 0 ] || { log "pq1: the approval did not happen"; exit 1; }
}

pq1_build() {
  forge_lines "$(WL_DIR)" script/gas/Pq1Gas.s.sol:Pq1Gas "build(uint8)" "$1"
  echo VALUE=0
}
