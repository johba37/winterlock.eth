# Ethlabs (ethlabs-org/PQAI-Accounts): SimpleSphincsAccount on mainnet's EntryPoint v0.8, built from its repository
# and signed with its reference signer. Sourced by run.sh.

ETHLABS_COMMIT=d4d93bcfccb1dc2e85bbdd462ac960af2152e344

ethlabs_prepare() {
  local d="$WORK/repos/ethlabs"
  clone_at "$d" https://github.com/ethlabs-org/PQAI-Accounts "$ETHLABS_COMMIT"
  submodules "$d"
  (cd "$d" && forge build -q)
  export ETHLABS_SIGNER="$d/signers/leansphincs-ethlib/leansphincs.py" ETHLABS_CACHE="$WORK/ethlabs-cache"
  export ETHLABS_SEED=$(cast keccak "gas comparison: ethlabs")
  export ETHLABS_RECOVERY=$(cast wallet address "$(key ethlabs-recovery)")
  mkdir -p "$ETHLABS_CACHE"
}

ethlabs_setup() {
  local out="$WORK/repos/ethlabs/out" helper proof ecdsa
  helper=$(deploy_artifact "$out/FrameOps.yul/FrameOps.json")
  proof=$(deploy_artifact "$out/LeanSphincsVerifier.sol/LeanSphincsProofVerifier.json")
  ecdsa=$(deploy_artifact "$out/EcdsaProofVerifier.sol/EcdsaProofVerifier.json")
  ETHLABS_FACTORY=$(deploy_artifact "$out/SimpleSphincsAccountFactory.sol/SimpleSphincsAccountFactory.json" \
    "constructor(address,address,address,address)" 0x4337084D9E255Ff0702461CF8895CE9E3b5Ff108 "$helper" "$proof" "$ecdsa")
  export ETHLABS_FACTORY
  load < <(forge_lines "$(WL_DIR)" script/gas/EthlabsGas.s.sol:EthlabsGas "setup()")
  ethlabs_SENDER=$BUNDLER_KEY; ethlabs_HOLDER=$ETHLABS_ACCOUNT
  fund "$ETHLABS_ACCOUNT"
  # the first operation deploys the account (initCode) and approves the router
  load < <(ethlabs_build 0)
  send_tx "$BUNDLER_KEY" "$TO" 0 "$DATA" | check_ok
  [ "$(erc20_allowance "$ETHLABS_ACCOUNT")" != 0 ] || { log "ethlabs: the approval did not happen"; exit 1; }
}

ethlabs_build() {
  forge_lines "$(WL_DIR)" script/gas/EthlabsGas.s.sol:EthlabsGas "build(uint8)" "$1"
  echo VALUE=0
}
