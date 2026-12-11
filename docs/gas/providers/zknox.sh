# ZKNox (ZKNoxHQ/pq-wallet): the hybrid ECDSA + ML-DSA-44 account as an ERC-4337 clone on mainnet's EntryPoint v0.8,
# built from its repository and signed with its Python ML-DSA signer. Sourced by run.sh.

ZKNOX_COMMIT=fe74304d9e9b732b65acd041ec3b57902c5fae6b
# ZKNoxHQ/NTT, the polyntt package ETHDILITHIUM's pythonref/requirements.txt installs from main (unpinned there):
# main at the time of measuring, read in place
ZKNOX_NTT_COMMIT=3ac5f5dc0b204e91df4f68e347ade2bd4a82bb37

zknox_prepare() {
  local d="$WORK/repos/zknox"
  clone_at "$d" https://github.com/ZKNoxHQ/pq-wallet "$ZKNOX_COMMIT"
  # the submodules the contracts use, at the commits the tree pins (the Safe ones are not needed here)
  git -C "$d" submodule update --init -q lib/ETHDILITHIUM lib/ETHFALCON lib/InterfaceVerifier lib/account-abstraction \
    lib/forge-std lib/openzeppelin-contracts lib/sstore2
  clone_at "$WORK/repos/zknox-ntt" https://github.com/ZKNoxHQ/NTT "$ZKNOX_NTT_COMMIT"
  (cd "$d/contracts" && forge build -q src/ZKNOX_PQFactory7702.sol ../lib/ETHDILITHIUM/src/ZKNOX_dilithium.sol \
    ../lib/InterfaceVerifier/src/VerifierECDSAk1.sol)
  export ZKNOX_SIGN="$HERE/providers/zknox-sign.py" ZKNOX_PYTHONREF="$d/lib/ETHDILITHIUM/pythonref"
  export ZKNOX_NTT="$WORK/repos/zknox-ntt/assets/pythonref"
  export ZKNOX_PQ_SEED=$(cast keccak "gas comparison: zknox ml-dsa") ZKNOX_ECDSA_KEY=$(key zknox-ecdsa)
}

zknox_setup() {
  local d="$WORK/repos/zknox" out helper runtime k1 mldsa
  out="$d/contracts/out"
  # the Keccak-f[1600] helper the verifier pins by codehash, deployed as the tests deploy it
  runtime=$(tr -d ' \n' < "$d/lib/ETHDILITHIUM/test/f1600_170.hex")
  helper=$(cast send --rpc-url "$ANVIL" --private-key "$SETUP_KEY" --json \
    --create "0x61$(printf '%04x' $((${#runtime} / 2)))8061000b5f395ff3$runtime" |
    python3 -I -c 'import json,sys; r=json.load(sys.stdin); assert int(r["status"],16)==1; print(r["contractAddress"])')
  k1=$(deploy_artifact "$out/VerifierECDSAk1.sol/ECDSAk1Verifier.json")
  mldsa=$(deploy_artifact "$out/ZKNOX_dilithium.sol/ZKNOX_dilithium.json" "constructor(address)" "$helper")
  ZKNOX_FACTORY=$(deploy_artifact "$out/ZKNOX_PQFactory7702.sol/ZKNOX_PQFactory7702.json" \
    "constructor(address,address,address,string)" 0x4337084D9E255Ff0702461CF8895CE9E3b5Ff108 "$k1" "$mldsa" "gas comparison")
  export ZKNOX_FACTORY
  load < <(forge_broadcast "$(WL_DIR)" script/gas/ZknoxGas.s.sol:ZknoxGas "setup()")
  zknox_SENDER=$BUNDLER_KEY; zknox_HOLDER=$ZKNOX_ACCOUNT
  fund "$ZKNOX_ACCOUNT"
  load < <(zknox_build 0)
  send_tx "$BUNDLER_KEY" "$TO" 0 "$DATA" | check_ok
  [ "$(erc20_allowance "$ZKNOX_ACCOUNT")" != 0 ] || { log "zknox: the approval did not happen"; exit 1; }
}

zknox_build() {
  forge_lines "$(WL_DIR)" script/gas/ZknoxGas.s.sol:ZknoxGas "build(uint8)" "$1"
  echo VALUE=0
}
