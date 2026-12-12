# safu (BermudaBay/safu): Safu 2.0.5 as deployed on Ethereum mainnet, signed with its SDK's own signer.
# Sourced by run.sh.

SAFU_COMMIT=c6723efbafa430d38fa9f52101b059f23d432e34

safu_prepare() {
  local d="$WORK/repos/safu"
  clone_at "$d" https://github.com/BermudaBay/safu "$SAFU_COMMIT"
  # the SDK's dependencies only (viem, @scure/bip39), with no install scripts
  [ -d "$d/node_modules/viem" ] || (cd "$d" && npm ci --ignore-scripts --no-audit --no-fund -w sdk >/dev/null)
  export SAFU_SDK="$d/sdk/src" SAFU_SIGNER="$HERE/providers/safu-sign.mjs"
  export SAFU_SEED=$(cast keccak "gas comparison: safu")
}

safu_setup() {
  # the deployment at the fork block is the one safu's repository lists, byte for byte
  python3 -I -c 'import json,sys; [print(x["name"], x["address"], x["codehash"]) for x in json.load(open(sys.argv[1]))]' \
    "$WORK/repos/safu/contracts/deployments.json" | while read -r name addr hash; do
    [ "$(cast keccak "$(cast code "$addr" --rpc-url "$ANVIL")")" = "$hash" ] ||
      { log "safu: $name at $addr is not the code safu lists"; exit 1; }
  done
  load < <(forge_broadcast "$(WL_DIR)" script/gas/SafuGas.s.sol:SafuGas "setup()")
  safu_SENDER=$RELAYER_KEY; safu_HOLDER=$SAFU_SAFE
  fund "$SAFU_SAFE"
  load < <(safu_build 0)
  send_tx "$RELAYER_KEY" "$TO" 0 "$DATA" | check_ok
}

safu_build() {
  forge_lines "$(WL_DIR)" script/gas/SafuGas.s.sol:SafuGas "build(uint8)" "$1"
  echo VALUE=0
}
