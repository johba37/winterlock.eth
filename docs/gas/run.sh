#!/usr/bin/env bash
# Gas of two everyday transactions, measured the same way for every account, on a fork of Ethereum mainnet pinned to
# one block: 0.01 ETH to an EOA, and 100 USDC for WETH through Uniswap v3's SwapRouter02. README.md has the method.
#
#   ./run.sh                 everything: sources, builds, fork, setups, measurements, results.md
#   ./run.sh eoa safe_ecdsa  only these accounts (the fork, the calls and the shared setup are always prepared)
#
# Environment (all optional):
#   GAS_WORK         where sources and builds go (default: $TMPDIR/winterlock-gas-work); never inside a repository
#   GAS_FORK_RPC     an Ethereum mainnet RPC that serves state at old blocks (default: Tenderly's public gateway)
#   GAS_PORT         the local fork's port (default 18545)
#   WINTERLOCK_REPO  a clone of winterlock-eth/winterlock that has commit $WL_COMMIT (default: the clone this folder is in)
set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
export PATH="$HOME/.foundry/bin:$PATH"
WORK="${GAS_WORK:-${TMPDIR:-/tmp}/winterlock-gas-work}"
FORK_RPC="${GAS_FORK_RPC:-https://mainnet.gateway.tenderly.co}"
PORT="${GAS_PORT:-18545}"
WINTERLOCK_REPO="${WINTERLOCK_REPO:-$(cd "$HERE/../.." && pwd)}"
RAW="$HERE/raw"
REPS=3

# --- pins ---
BLOCK=26609324      # 2026-12-11 20:19:35 UTC, hash 0xbe9fccb8…ffd95
HARDFORK=osaka      # mainnet's rules at that block (Fusaka); anvil's default would be a later one
FOUNDRY_VERSION=1.10.1
WL_COMMIT=3eb1185488e570a8b564f289068a490c6f176263   # winterlock-eth/winterlock origin/main, 2026-12-11

# --- Ethereum mainnet ---
export USDC=0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48
export WETH=0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2
export ROUTER=0x68b3465833fb72A70ecDF485E0e4C7bD8665Fc45   # Uniswap v3 SwapRouter02
QUOTER=0x61fFE014bA17989E743c5F6cB21bF9697530B21e          # Uniswap v3 QuoterV2
USDC_BALANCE_SLOT=9   # FiatToken v2.2: balanceAndBlacklistStates
WETH_BALANCE_SLOT=3   # WETH9: balanceOf

# --- the roles: fixed keys made from labels, accounts that are empty on mainnet ---
key() { cast keccak "gas comparison: $1"; }
SETUP_KEY=$(key setup)          # deploys and pays for setups (each account gets one of its own: main)
EOA_KEY=$(key eoa)              # the reference EOA
SAFE_OWNER_KEY=$(key safe-owner)  # the ECDSA Safe's owner, who sends its transactions
RELAYER_KEY=$(key relayer)      # sends execTransaction for Safes whose owner has no EOA (Winterlock, safu)
BUNDLER_KEY=$(key bundler)      # sends handleOps; also its beneficiary
export SETUP_KEY SAFE_OWNER_KEY RELAYER_KEY BUNDLER_KEY
export RECIPIENT=$(cast wallet address $(key recipient))
export FEE_ACCOUNT=$(cast wallet address $(key fee-account))   # the relayer's fee account (Winterlock's refund)
export SEND_WEI=10000000000000000   # 0.01 ETH
SWAP_IN=100000000                   # 100 USDC
GAS_LIMIT=10000000                  # each measured transaction's gas limit (under EIP-7825's 16,777,216)
# Winterlock's refund: baseGas carries the quoted total less safeTxGas, in wei (gasPrice 1). Its value changes the
# gas only through its calldata bytes; this is the size of a quote at mainnet's prices (0.0002 ETH).
export WL_BASE_GAS_WEI=200000000000000

ANVIL=http://127.0.0.1:$PORT
log() { printf '%s %s\n' "$(date -u +%H:%M:%S)" "$*" >&2; }
rpc() { cast rpc --rpc-url "$ANVIL" "$@"; }

# ------------------------------------------------------------------------------------------------- sources and builds

# git clone at a commit into an empty directory of its own
clone_at() { # dir url commit
  if [ ! -d "$1/.git" ]; then
    mkdir -p "$1"
    git clone -q --filter=blob:none --no-checkout "$2" "$1"
  fi
  git -C "$1" -c advice.detachedHead=false checkout -q "$3"
}

# a project's submodules at the commits its tree pins (no scripts run)
submodules() { # dir
  git -C "$1" submodule update --init --recursive -q
}

prepare_winterlock() {
  local d="$WORK/winterlock"
  if [ ! -f "$d/.commit" ] || [ "$(cat "$d/.commit")" != "$WL_COMMIT" ]; then
    rm -rf "$d"; mkdir -p "$d"
    git -C "$WINTERLOCK_REPO" archive "$WL_COMMIT" contracts core | tar -x -C "$d"
    # the submodules at the commits WL_COMMIT's tree pins (git archive leaves them empty)
    git -C "$WINTERLOCK_REPO" ls-tree "$WL_COMMIT" contracts/lib/ | while read -r _ _ rev path; do
      local url
      url=$(git -C "$WINTERLOCK_REPO" config -f <(git -C "$WINTERLOCK_REPO" show "$WL_COMMIT:.gitmodules") \
        "submodule.$path.url")
      rmdir "$d/$path"
      clone_at "$d/$path" "$url" "$rev"
      submodules "$d/$path"
    done
    echo "$WL_COMMIT" > "$d/.commit"
  fi
  # this comparison's scripts go into a copy of Winterlock's own Foundry project, so AdminOwner and its verifiers
  # compile with the repository's settings (the CREATE2 addresses AdminOwner's code relies on depend on them)
  mkdir -p "$d/contracts/script/gas"
  cp "$HERE"/sol/*.sol "$d/contracts/script/gas/"
  (cd "$d/contracts" && forge build -q)
}

# Python for the providers' signers that need keccak (pycryptodome), in a venv of its own; their code runs with -I
prepare_python() {
  [ -x "$WORK/venv/bin/python" ] || python3 -m venv "$WORK/venv"
  "$WORK/venv/bin/python" -I -c 'import Crypto' 2>/dev/null ||
    "$WORK/venv/bin/pip" install -q --only-binary=:all: --no-deps pycryptodome==3.23.0
  export PYTHON="$WORK/venv/bin/python"
}

# the providers' parts: <name>_prepare, <name>_setup, <name>_build
for f in "$HERE"/providers/*.sh; do . "$f"; done

# ------------------------------------------------------------------------------------------------------------- fork

start_fork() {
  log "fork: block $BLOCK, $HARDFORK, $FORK_RPC"
  anvil --fork-url "$FORK_RPC" --fork-block-number "$BLOCK" --hardfork "$HARDFORK" --enable-tx-gas-limit \
    --port "$PORT" --silent --retries 10 --fork-retry-backoff 2000 > "$WORK/anvil.log" 2>&1 &
  ANVIL_PID=$!
  trap 'kill $ANVIL_PID 2>/dev/null || true' EXIT
  for _ in $(seq 120); do cast chain-id --rpc-url "$ANVIL" >/dev/null 2>&1 && break; sleep 0.5; done
  [ "$(cast chain-id --rpc-url "$ANVIL")" = 1 ] || { log "the fork did not start"; exit 1; }
}

set_balance() { rpc anvil_setBalance "$1" "$(cast to-hex "$2")" >/dev/null; }

set_word() { # contract slot value
  rpc anvil_setStorageAt "$1" "$2" "$(cast to-uint256 "$3")" >/dev/null
}

erc20_balance() { cast call --rpc-url "$ANVIL" "$1" "balanceOf(address)(uint256)" "$2" | awk '{print $1}'; }
erc20_allowance() { cast call --rpc-url "$ANVIL" "$USDC" "allowance(address,address)(uint256)" "$1" "$ROUTER" | awk '{print $1}'; }

# 1 ETH, 1,000 USDC and 0.01 WETH (so the swap credits a balance that exists, as every later swap does)
fund() { # address
  set_balance "$1" 1000000000000000000
  set_word "$USDC" "$(cast index address "$1" $USDC_BALANCE_SLOT)" 1000000000
  set_word "$WETH" "$(cast index address "$1" $WETH_BALANCE_SLOT)" 10000000000000000
  [ "$(erc20_balance $USDC "$1")" = 1000000000 ] || { log "USDC balance of $1 not set"; exit 1; }
  [ "$(erc20_balance $WETH "$1")" = 10000000000000000 ] || { log "WETH balance of $1 not set"; exit 1; }
}

common_setup() {
  local a
  for k in "$SETUP_KEY" "$EOA_KEY" "$SAFE_OWNER_KEY" "$RELAYER_KEY" "$BUNDLER_KEY"; do
    a=$(cast wallet address "$k")
    [ "$(cast codesize "$a" --rpc-url "$ANVIL")" = 0 ] || { log "$a has code on mainnet"; exit 1; }
    set_balance "$a" 100000000000000000000
  done
  set_balance "$RECIPIENT" 1000000000000000000
  set_balance "$FEE_ACCOUNT" 1000000000000000000
  # the calls, once for everyone
  CALL_APPROVE=$(cast calldata "approve(address,uint256)" "$ROUTER" "$(cast max-uint)")
  export CALL_APPROVE
  local quoted
  quoted=$(cast call --rpc-url "$ANVIL" "$QUOTER" \
    "quoteExactInputSingle((address,address,uint256,uint24,uint160))(uint256,uint160,uint32,uint256)" \
    "($USDC,$WETH,$SWAP_IN,500,0)" | head -1 | awk '{print $1}')
  SWAP_MIN_OUT=$(python3 -I -c "print($quoted * 995 // 1000)")   # 0.5% slippage on the quote at the fork block
  CALL_SWAP=$(cast calldata "exactInputSingle((address,address,uint24,address,uint256,uint256,uint160))" \
    "($USDC,$WETH,500,0x0000000000000000000000000000000000000001,$SWAP_IN,$SWAP_MIN_OUT,0)")
  export SWAP_MIN_OUT CALL_SWAP
  {
    echo "block=$BLOCK"
    echo "block_hash=$(cast block "$BLOCK" --rpc-url "$ANVIL" -f hash)"
    echo "block_time=$(cast block "$BLOCK" --rpc-url "$ANVIL" -f timestamp)"
    echo "hardfork=$(rpc anvil_nodeInfo | python3 -I -c 'import json,sys; print(json.load(sys.stdin)["hardFork"])')"
    echo "anvil=$(anvil --version | head -1)"
    echo "recipient=$RECIPIENT"
    echo "fee_account=$FEE_ACCOUNT"
    echo "swap_quote_out=$quoted"
    echo "swap_min_out=$SWAP_MIN_OUT"
    echo "call_approve=$CALL_APPROVE"
    echo "call_swap=$CALL_SWAP"
  } > "$RAW/fork.txt"
}

# ------------------------------------------------------------------------------------------- building and sending

# forge script in a project; prints the KEY=value lines the script logs
forge_lines() { # dir contract sig args...
  local dir=$1 target=$2 sig=$3; shift 3
  (cd "$dir" && forge script "$target" --sig "$sig" "$@" --rpc-url "$ANVIL" --ffi 2>&1) |
    sed -n 's/^ *\([A-Z][A-Z_0-9]*=.*\)$/\1/p'
}

forge_broadcast() { # dir contract sig args...
  local dir=$1 target=$2 sig=$3; shift 3
  (cd "$dir" && forge script "$target" --sig "$sig" "$@" --rpc-url "$ANVIL" --ffi --broadcast --slow --non-interactive \
    2>&1) > "$WORK/last-broadcast.log" || { tail -40 "$WORK/last-broadcast.log" >&2; return 1; }
  sed -n 's/^ *\([A-Z][A-Z_0-9]*=.*\)$/\1/p' "$WORK/last-broadcast.log"
}

# sends one transaction; prints its receipt (JSON)
send_tx() { # key to value data
  local args=(--rpc-url "$ANVIL" --private-key "$1" --gas-limit "$GAS_LIMIT" --json)
  [ "$3" != 0 ] && args+=(--value "$3")
  if [ "$4" = 0x ] || [ -z "$4" ]; then cast send "${args[@]}" "$2"; else cast send "${args[@]}" "$2" "$4"; fi
}

# deploys a contract from a Foundry artifact; prints its address
deploy_artifact() { # artifact.json [constructor-signature args...]
  local code
  code=$(python3 -I -c 'import json,sys; print(json.load(open(sys.argv[1]))["bytecode"]["object"])' "$1")
  shift
  cast send --rpc-url "$ANVIL" --private-key "$SETUP_KEY" --json --create "$code" "$@" |
    python3 -I -c 'import json,sys; r=json.load(sys.stdin); assert int(r["status"],16)==1; print(r["contractAddress"])'
}

# KEY=value lines into the environment
load() { while IFS= read -r l; do [ -n "$l" ] && export "${l?}"; done; }

# ------------------------------------------------------------------------------------------------------- accounts
# Each account has: <name>_setup (deploy, fund, approve the router through the account itself), <name>_build KIND
# (prints TO, VALUE, DATA and SIG_BYTES of the transaction that does KIND), its sender's key in <name>_SENDER and
# the address that holds its funds in <name>_HOLDER.

WL_DIR() { echo "$WORK/winterlock/contracts"; }

# --- the EOA
eoa_setup() {
  eoa_SENDER=$EOA_KEY; eoa_HOLDER=$(cast wallet address "$EOA_KEY")
  fund "$eoa_HOLDER"
  send_tx "$EOA_KEY" "$USDC" 0 "$CALL_APPROVE" >/dev/null
}
eoa_build() {
  case $1 in
    1) printf 'TO=%s\nVALUE=%s\nDATA=0x\nSIG_BYTES=65\n' "$RECIPIENT" "$SEND_WEI" ;;
    2) printf 'TO=%s\nVALUE=0\nDATA=%s\nSIG_BYTES=65\n' "$ROUTER" "$CALL_SWAP" ;;
  esac
}

# --- Safe v1.4.1 (SafeL2), one ECDSA owner who sends the transaction
safe_ecdsa_setup() {
  load < <(forge_broadcast "$(WL_DIR)" script/gas/SafeEcdsaGas.s.sol:SafeEcdsaGas "setup()")
  safe_ecdsa_SENDER=$SAFE_OWNER_KEY; safe_ecdsa_HOLDER=$SAFE_ECDSA
  fund "$SAFE_ECDSA"
  load < <(safe_ecdsa_build 0)
  send_tx "$SAFE_OWNER_KEY" "$TO" 0 "$DATA" | check_ok
}
safe_ecdsa_build() {
  forge_lines "$(WL_DIR)" script/gas/SafeEcdsaGas.s.sol:SafeEcdsaGas "build(uint8)" "$1"
  echo VALUE=0
}

# --- Winterlock: SafeL2 v1.4.1, one AdminOwner (second version), a one-time key from a tree of height 10
winterlock_setup() {
  load < <(forge_broadcast "$(WL_DIR)" script/gas/WinterlockGas.s.sol:WinterlockGas "setup()")
  fund "$WL_SAFE"
  load < <(winterlock_build_with 0 false)
  send_tx "$RELAYER_KEY" "$TO" 0 "$DATA" | check_ok
  for v in winterlock_bare winterlock_ext; do
    eval "${v}_SENDER=\$RELAYER_KEY; ${v}_HOLDER=\$WL_SAFE"
  done
}
winterlock_build_with() { # kind refund
  forge_lines "$(WL_DIR)" script/gas/WinterlockGas.s.sol:WinterlockGas "build(uint8,bool)" "$1" "$2"
  echo VALUE=0
}
winterlock_bare_build() { winterlock_build_with "$1" false; }
winterlock_ext_build() { winterlock_build_with "$1" true; }

# a receipt with status 1, else stop
check_ok() {
  python3 -I -c 'import json,sys; r=json.load(sys.stdin); s=r.get("status"); sys.exit(0 if s in ("0x1",1,"1") else 1)' ||
    { log "a setup transaction failed"; exit 1; }
}

# ----------------------------------------------------------------------------------------------------- measuring

# one measured transaction: build it, send it, check that it did what it should, keep its receipt
measure() { # account kind rep
  local acct=$1 kind=$2 rep=$3 name sender holder
  name=$([ "$kind" = 1 ] && echo send || echo swap)
  sender=$(eval echo "\$${acct}_SENDER"); holder=$(eval echo "\$${acct}_HOLDER")
  unset TO VALUE DATA SIG_BYTES
  "${acct}_build" "$kind" > "$WORK/build.env"
  load < "$WORK/build.env"
  local r0 u0 w0 f0
  r0=$(cast balance --rpc-url "$ANVIL" "$RECIPIENT"); u0=$(erc20_balance $USDC "$holder")
  w0=$(erc20_balance $WETH "$holder"); f0=$(cast balance --rpc-url "$ANVIL" "$FEE_ACCOUNT")
  local out="$RAW/receipts/$acct-$name-$rep.json"
  send_tx "$sender" "$TO" "$VALUE" "$DATA" > "$out"
  local r1 u1 w1 f1
  r1=$(cast balance --rpc-url "$ANVIL" "$RECIPIENT"); u1=$(erc20_balance $USDC "$holder")
  w1=$(erc20_balance $WETH "$holder"); f1=$(cast balance --rpc-url "$ANVIL" "$FEE_ACCOUNT")
  local ok=1
  if [ "$kind" = 1 ]; then
    [ "$(python3 -I -c "print($r1 - $r0)")" = "$SEND_WEI" ] || ok=0
  else
    [ "$(python3 -I -c "print($u0 - $u1)")" = "$SWAP_IN" ] || ok=0
    [ "$(python3 -I -c "print(int($w1 - $w0 >= $SWAP_MIN_OUT))")" = 1 ] || ok=0
  fi
  local refund
  refund=$(python3 -I -c "print($f1 - $f0)")
  printf '%s\n' "$DATA" > "$RAW/calldata/$acct-$name-$rep.hex"
  python3 -I - "$out" "$acct" "$name" "$rep" "$ok" "${SIG_BYTES:-}" "$refund" "$RAW/calldata/$acct-$name-$rep.hex" \
    >> "$RAW/measurements.tsv" <<'PY'
import json, sys
path, acct, name, rep, ok, sig, refund, cdfile = sys.argv[1:]
r = json.load(open(path))
status = int(r["status"], 16) if isinstance(r["status"], str) else r["status"]
gas = int(r["gasUsed"], 16) if isinstance(r["gasUsed"], str) else r["gasUsed"]
data = open(cdfile).read().strip()
d = bytes.fromhex(data[2:]) if data not in ("", "0x") else b""
zeros = d.count(0)
# EIP-7623's floor for this calldata: 21,000 + 10 per token, a token per zero byte and four per other byte
floor = 21_000 + 10 * (zeros + 4 * (len(d) - zeros))
print("\t".join(map(str, [acct, name, rep, gas, status, ok, len(d), sig, refund, r["transactionHash"], zeros, floor])))
PY
  [ "$ok" = 1 ] || log "CHECK FAILED: $acct $name $rep did not do what it should (see $out)"
  log "$acct $name #$rep: $(tail -1 "$RAW/measurements.tsv" | cut -f4) gas"
}

ALL_ACCOUNTS=(eoa safe_ecdsa winterlock_bare winterlock_ext safu ethlabs zknox pq1)

main() {
  local wanted=("$@")
  [ ${#wanted[@]} -eq 0 ] && wanted=("${ALL_ACCOUNTS[@]}")
  mkdir -p "$WORK" "$RAW/receipts" "$RAW/calldata"
  [ "$(forge --version | sed -n 's/^forge Version: \([0-9.]*\).*/\1/p')" = "$FOUNDRY_VERSION" ] ||
    log "warning: Foundry is not $FOUNDRY_VERSION"
  local t0=$SECONDS
  prepare_winterlock
  prepare_python
  local setups=()
  for a in "${wanted[@]}"; do
    case $a in winterlock_bare|winterlock_ext) a=winterlock ;; esac
    [[ " ${setups[*]} " == *" $a "* ]] || setups+=("$a")
  done
  for s in "${setups[@]}"; do
    if declare -F "${s}_prepare" >/dev/null; then log "prepare: $s"; "${s}_prepare"; fi
  done
  start_fork
  common_setup
  : > "$RAW/measurements.tsv"
  for s in "${setups[@]}"; do
    # a deployer of its own per account, so its CREATE addresses (and so its hashes and signatures) are the same
    # whichever accounts run with it
    SETUP_KEY=$(key "setup $s"); export SETUP_KEY
    set_balance "$(cast wallet address "$SETUP_KEY")" 100000000000000000000
    log "setup: $s"; "${s}_setup"
  done
  local snap
  snap=$(rpc evm_snapshot | tr -d '"')
  for a in "${wanted[@]}"; do
    for kind in 1 2; do
      rpc evm_revert "$snap" >/dev/null; snap=$(rpc evm_snapshot | tr -d '"')
      for rep in $(seq $REPS); do measure "$a" "$kind" "$rep"; done
    done
  done
  python3 -I "$HERE/summarize.py" "$RAW" > "$HERE/results.md"
  log "done in $((SECONDS - t0)) s: $HERE/results.md"
}

# GAS_SOURCE_ONLY=1: define everything, run nothing (to drive single steps by hand)
[ "${GAS_SOURCE_ONLY:-}" = 1 ] || main "$@"
