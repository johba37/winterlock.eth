# The leanSphincs-f verifier's bytecode in Lean

The object is `LeanSphincsFVerifier`'s runtime:
- 1,284 bytes, SHA-256 `aaca057ba0a17214f8faea340d36091346f2ab53c902ab5b66ddd767d47e3011`;
- stored in `../lsf/LeanSphincsFVerifier.runtime.hex`;
- built from `contracts/src/LeanSphincsFVerifier.sol` with the repository's settings; the contracts' test
  `test_runtimeIsTheLiftedBytes` checks that the compiled runtime has this SHA-256;
- not deployed.

The code was written for this proof: proof effort first, gas second. The proof covers these bytes only. The owner
contracts that would call the verifier are not proved.

The specification is `../lsf/LeanSphincsF/Spec.lean`, compiled here as the library `LsfSpec`. The code runs on
Jaune's EVM, and Blanc lifts the bytes. Both are pinned in `lake-manifest.json`, at the same commits as `../wots-evm`
(Blanc `251128de`, Jaune `730aae65`, mathlib v4.35.0, Lean 4.35.0).

## Status

| | |
|---|---|
| Certificate of the bytes | **checked.** `Blanc.Lift.LeanSphincsFVerifier.cert_check`, decided by the kernel; axioms `propext`, `Classical.choice`, `Quot.sound` |
| Every successful call is one the specification accepts, and returns the word 1 | **proved.** `LsfEvm.returns` (`LsfEvm/Main.lean`); axioms `propext`, `Classical.choice`, `Quot.sound` |
| Liveness: every call the specification accepts succeeds | not proved |
| Gas | not proved |

### What `LsfEvm.returns` states

**Premises:**
- the executing code is these bytes;
- the frame starts with an empty stack and memory, as every call frame does;
- the calldata is shorter than 2^64 bytes;
- Jaune's execution of the frame succeeds: `Exec 0 sevm pre (.ok post)`.

**Conclusions:**
- `LeanSphincsF.verifyCall Hk cd = true`, where `cd` is the calldata as byte values and `Hk` is keccak256 as Jaune's
  `Bytes.keccak` computes it, read as a big-endian number;
- the frame's output is the 32-byte word 1.

So a call succeeds only if the calldata is 4,724 bytes (key | message | signature) and the signature verifies under
the specification: the digits of the codeword add up to 122 and the XMSS root is the key's. Every other call reverts.
The theorem has no premise on the fork.

**What it does not say:**
- **Liveness:** that a call the specification accepts succeeds. The code reverts on value sent; the specification
  has no notion of value.
- **Gas.**
- **That the specification is leanSphincs-f:** the specification is our statement of the scheme. It agrees with the
  Rust core on every case tried (`../lsf/README.md`); that is a test, not a proof.
- **What it rests on:**
  - the EVM as Jaune defines it;
  - keccak256 as Jaune's `Bytes.keccak` computes it;
  - the Lean kernel.
- **Security:** nothing about the scheme as cryptography.

**How it is put together:**
- **Numbers:** `LsfEvm/Arith.lean` turns words into `Nat.toB256 e` for an arithmetic expression `e`, with the code's
  masks and shifts as division and remainder (the `norm_words` simp set). Hashes become `Hk` of the specification's
  byte strings (`LsfEvm/Mem.lean`).
- **The bridge:** `LsfEvm/Bridge.lean` names the specification's values for a call (key, digest, leaf index, FORS
  indices and tops, codeword, chain ends, XMSS nodes) and reduces `verifyCall` to the two final checks.
- **Contracts:** each of the five loops has an invariant, saying what the stack and memory hold at its head in the
  specification's terms, and a contract, saying what every run of the loop ends with (`LsfEvm/Inv.lean`):

  | entry | pc | loop | proof |
  |---|---|---|---|
  | 2 | `0x085` | FORS trees | `LsfEvm/Fors.lean` |
  | 1 | `0x17b` | levels of one FORS tree | `LsfEvm/Fors.lean` |
  | 4 | `0x2d8` | WOTS chains | `LsfEvm/Chain.lean` |
  | 3 | `0x34b` | steps of one chain | `LsfEvm/Chain.lean` |
  | 5 | `0x3f0` | XMSS levels | `LsfEvm/Xmss.lean` |
- **Steps:** each loop's step is proved once. Blanc's loop rule turns the step into the contract.
- **The start:** `LsfEvm/Start.lean` walks the input checks, the digest and the leaf index into the first loop.
- **Assembly:** `LsfEvm/Main.lean` chains them.

## Building

```
lake exe cache get              # mathlib's prebuilt files; Blanc, Jaune and mathlib at the manifest's commits
LEAN_NUM_THREADS=1 lake build
lake env lean test/axioms.lean  # the axioms of each result
```

Built in the development worktree on 8 December 2026 with `LEAN_NUM_THREADS=1`; each proof file took under 0.6 GiB
there. Not yet run in a fresh clone. `scripts/lift.sh` regenerates `LsfV/Cert.lean` and `LsfV/Check.lean` from the hex file.
