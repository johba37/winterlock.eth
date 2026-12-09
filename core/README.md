# winterlock-core

The Python signer's cryptography and key rules in Rust, `no_std` with `alloc`, for the browser (WebAssembly), the ESP32 board and native tests. Python (`signer/winterlock_signer`) stays the reference: the tests read vectors that it writes and match them byte for byte. Design: `docs/notes/signer-app.md`, "The core".

## What's in

| Module | What | Python |
|---|---|---|
| `keccak` | keccak256: a small sponge over Keccak-f[1600] from `tiny-keccak` (default) or RustCrypto (`sha3` feature: the `keccak` crate that `sha3` is built on). With both features, `set_backend` picks one at run time. `count` counts permutations. | `keccak.py` |
| `phrase` | 24 BIP-39 words ↔ the 32-byte seed (entropy, SHA-256 checksum), the forgiving parser and its named errors, the pairing check code | `phrase.py`, `member.check_code` |
| `leansphincs` | pruned keys (b = 10 for members and devices), leaves over any range, a key from leaves, sign, verify; a signature in parts (randomizer candidates and FORS trees over any split, then `finish`) for a board's two cores | `leansphincs.py` |
| `leansphincs_f` | leanSphincs-f, the second stateless key type (decisions D16): 4,660-byte signatures, about 37K permutations per signature. Pruned keys (b = 13), stored as one level of the kept subtree (1,024 nodes of level 3, 16 KiB); kept nodes over any range, a key from them, sign, verify, a signature in parts. Nothing uses it yet outside the core. | none: `lsfk`, the Rust signer of SPHINCs-, is the reference |
| `wots` | D6: leaves over any range, trees and paths, the cache format, `verify_root`, signing only from a key log record | `wots.py` |
| `derive` | the member key, device keys, tree secret seeds, the gas key: under ERC-8499 (`derive::erc8499`, the signer app's since 2026-11-14; feature `hbkd`), and the command-line signer's earlier derivation | `erc8499.py`, `member.py` |
| `hbkd` | ERC-8499 (Hash-Based Key Derivation from BIP-39): BIP-39's seed, the root, stateless and stateful seeds, application secrets, SLH-DSA seeds (feature `hbkd`, on by default) | `hbkd.py` |
| `admin` | AdminOwner's admin key: from 12 words, the digests it signs (slot settings, updates), the owner's address, the CBOR payloads between an online device and the offline admin device, and the admin device's signing | none: AdminOwner.sol's header and its proof's definitions are the reference |
| `admin_owner` | AdminOwner's device side: a slot key's tree place and seed, the tree and message digests, the transaction and message signatures and their parsers, the owner's calls (`setSlot`, `update`, `enroll`), its storage words | none: as `admin`; `tests/vectors/admin_owner.json` holds the proof's values |
| `stateless` | the two stateless key types behind one interface, and a signature checked before it is released | `owner.stateless_sign` |
| `safe` | SafeTx (fields in, 320-byte words, EIP-712 hash), SafeMessage, EIP-191 | `safe.py`, `messages.py`, `eip712.personal_hash` |
| `keylog` | key indices, the one-time key rules over a storage trait, and `MemoryLog`, a model of it | `keylog.py` (`pick_slot`, `record_sign`), `owner.key_index` |
| `u256`, `hex`, `abi` | amounts shown exactly, EIP-55 addresses, words, the labelled PRF, CREATE2 | `abi.py`, `safe.fmt_eth` |

Nothing inside is random, reads a clock or does I/O: seeds, tree salts and phrase entropy are parameters.

**Out:** RPC, Safe's Transaction Service, WalletConnect, EIP-712 typed data in general, screens, encryption at rest, the rest of the key log (identity, trees, certificates, device records, moves). These differ between the browser and the board.

## The key log's storage contract

The platform implements `keylog::KeyLogStore`: look up the hash that one-time key `k` of a tree (chain, Safe, root) signed, and append a use.

- `append_use` returns `Ok` only once the use is **durable**: written and flushed (an fsync, a committed IndexedDB transaction, a flash write read back).
- `keylog::record` (or `pick_slot`, then `record_sign`) checks the rules and appends. It returns a `Recorded`, and only a `Recorded` signs a one-time key (`wots::sign_recorded`, `admin_owner::sign_transaction`). So the record exists before the signature does; a crash can lose a signature, never its record.
- The rules: a key signs one hash only; the same hash again returns the slot that signed it, without appending. Slot 0 first, slot 1 for a second, different hash at the nonce, then refused (`ThirdVersion`). A key that signed another hash is refused (`KeyReused`). A failing store refuses (`Store`).
- Stateless signatures have no one-time key. They count against the key's budget, so a platform records them before signing too, as the Python signer does.

## Testing

```sh
./check.sh          # all three targets
cargo test          # native only
```

`check.sh` runs the tests natively with each keccak backend, in WebAssembly under Node (`wasm32-unknown-unknown` and wasm-bindgen-cli 0.2.130 for `wasm-bindgen-test-runner`), and builds the crate for `xtensa-esp32-none-elf` (espup's toolchain, `cargo +esp`).

The vectors in `tests/vectors/` come from `signer/tools/core_vectors.py` (run it with the signer's virtualenv). The tests also check the upstream leanSphincs-keccak known answers (`contracts/test/fixtures/leansphincs-keccak-kat.json`) and derive the leanSphincs-f key verifier's address from its pinned creation code in `signer/winterlock_signer/contracts.json`.

`tests/vectors/leansphincs_f.json` comes from `signer/tools/lsfk_vectors.py`, which runs `lsfk` (SPHINCs- at `61b63f1`; the script says how to build it) and takes the ERC-8499 seeds from the Python signer. `tests/lsfk_vectors.rs` matches it byte for byte, and the upstream leanSphincs-f known answers (`contracts/test/fixtures/leansphincs-f-keccak-kat.json`).

`cargo run --release --example speed` times the operations natively, with the inputs of `signer/tools/bench.py`.

`cargo run --release --example f_counts --features count` counts the permutations of both stateless key types: a key, and the mean over many signatures. `cargo run --release --example f_fixture` writes core-made leanSphincs-f signatures for the contracts' test (`contracts/test/fixtures/leansphincs-f-core.json`).

## Differences from Python

- **Fewer permutations, same outputs.** A WOTS randomizer and the leanSphincs WOTS+C counter absorb their constant first blocks once per signature, not once per try: 2 permutations per WOTS try instead of 3, 1 per WOTS+C try instead of 6.
- **Tree heights.** A tree with real leaves above height 20 is refused (the Python signer refuses those too, in `member.new_tree`, but `wots.Tree` allows 40).
- **Chain ids** are u64.
