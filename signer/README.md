# Python reference: the vector tools

This directory holds the Python reference for Winterlock's formats and the tools that write the shared test vectors from it. The Rust core (`core/`), the board's logic, the app's tests and the formal models check against these vectors. Every input is a fixed public test value, so a vector file changes only when its source does.

Until December 2026 this was also a signer: a command-line wallet for the earlier owners, owner v2 (`WinterlockOwner`) and the combined owner, with device keys, moves between machines, a WalletConnect bridge and live Sepolia runs. That signer left the repository with those owners (tag [`pre-cleanup-2026-12`](https://github.com/winterlock-eth/winterlock/tree/pre-cleanup-2026-12/signer), whose README is the guide to it). The browser extension, the board and the phone app work with AdminOwner (see the [README](../README.md)).

```sh
python3 -m venv signer/.venv && signer/.venv/bin/pip install -r signer/requirements.txt
cd signer && .venv/bin/python -m unittest      # the tests below; the build check skips until contracts/ is built
```

The commands below run from the repository's root.

## The tools: what each writes, and how to rerun it

| Tool | Writes | Rerun |
|---|---|---|
| `tools/core_vectors.py` | `core/tests/vectors/`: `phrase.json` (the word list, parser cases, check codes), `keys.json`, `leansphincs.json`, `wots.json`, `owner.json` (owner v2's digests, key indices, layouts and addresses), `safe.json` (SafeTx and SafeMessage hashes, amounts), `keylog.json` (sign requests and the key log's answers, which `formal/keylog` replays), `board.json`, `hbkd.json` (ERC-8499) and `erc8499.json` | `signer/.venv/bin/python signer/tools/core_vectors.py [OUT_DIR]` |
| `tools/lsfk_vectors.py` | `core/tests/vectors/leansphincs_f.json`, from the upstream leanSphincs-f signer `lsfk` (its docstring says how to build it) and the ERC-8499 seeds of `hbkd.py` | `signer/.venv/bin/python signer/tools/lsfk_vectors.py PATH_TO_LSFK` |
| `tools/gen_vectors.py` | `signer/tests/vectors/solidity.json`: known answers from the Solidity reference signers in `contracts/test/utils` (`tests/sol/SignerVectors.sol`, `tests/sol/SafeSignerHelper.sol`), on a local anvil. The `deployment` part (owner v2's predicted addresses) is carried over from the file it replaces: the script that predicted it left with WinterlockOwner | `forge build` in `contracts/`, then `signer/.venv/bin/python signer/tools/gen_vectors.py` (needs Foundry's `forge` and `anvil`) |
| `tools/pin_contracts.py` | `winterlock_signer/contracts.json`: the creation code of the verifiers and the standard owner, from `contracts/out`. The earlier owners' entries (WinterlockOwner, CombinedOwner and their factories) are carried over as pinned: owner v2's vector addresses derive from them | `forge build` in `contracts/`, then `signer/.venv/bin/python signer/tools/pin_contracts.py` |
| `tools/pin_safe_libs.py` | `winterlock_signer/safe_libs.json`: Safe v1.4.1's SignMessageLib and MultiSendCallOnly, from the release build `contracts/setup.sh` makes | `signer/.venv/bin/python signer/tools/pin_safe_libs.py` |

Each tool also writes a `commit` field: the last commit that changed its sources. A rerun with nothing else changed differs only there; leave that line as it was rather than commit it.

`tools/devchain.py` (a local anvil, deployments from build artifacts, Safe creation) serves `gen_vectors.py` and the app's and relayer's local chain (`app/e2e/local_chain.py`). `tools/bench.py` times the Python signing code; `core/examples/speed.rs` uses its inputs.

## Who else reads this directory

- `core/tests/common/mod.rs` and `core/tests/admin_owner.rs` read `winterlock_signer/contracts.json`; so do `exposure/test/admin.test.ts` and `app/e2e/local_chain.py`.
- `app/test/multisend-check.test.ts` reads `tests/vectors/safe_libs_canonical.json`; `app/src/lib/safe.ts` cites `winterlock_signer/safe_libs.json`.
- `app/e2e/local_chain.py` imports `owner`, `abi`, `ethtx`, `keccak` and `rpc`; the board's QEMU tools (`hardware/board-signer/tools/qemu_flows.py`, `qemu_update.py`) import `phrase` and `abi` and run with this virtualenv; `formal/wots/test/gen_cases.py` imports `keccak` and `wots`.

## The modules

`winterlock_signer/`: `abi`, `keccak` (a C-backed keccak256 when one is installed), `ethtx` (EIP-1559 transactions), `rpc`, `phrase` (BIP-39), `hbkd` (ERC-8499's hash-based key derivation) and `erc8499` (Winterlock's keys under it), `wots` and `leansphincs` (the signatures), `owner` (owner v2's formats and addresses), `safe` (SafeTx, signature blobs), `eip712`, `messages` and `safelibs` (messages and the Safe libraries a delegatecall may target), `keylog` (the key log, as `formal/keylog` models it), and `member`, `device` and `seedfile` (a signer home: `core_vectors.py` takes the member and device keys and the check codes from it). `member`'s messages still name the old command-line wallet's commands.

## The tests

`tests/`: `test_crypto` (WOTS and leanSphincs against the upstream known answers), `test_vectors` (against `solidity.json`), `test_hbkd`, `test_erc8499`, `test_phrase`, `test_keylog`, `test_messages` (typed data and personal messages against ethers' answers, and the Safe libraries against their release build) and `test_safe` (encodings, and `contracts.json` against the repository's build).
