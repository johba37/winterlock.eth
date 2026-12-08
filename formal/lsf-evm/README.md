# The leanSphincs-f verifier's bytecode in Lean

The object is `LeanSphincsFVerifier`'s runtime:
- 1,284 bytes, SHA-256 `aaca057ba0a17214f8faea340d36091346f2ab53c902ab5b66ddd767d47e3011`;
- stored in `../lsf/LeanSphincsFVerifier.runtime.hex`;
- built from `contracts/src/LeanSphincsFVerifier.sol` with the repository's settings; the contracts' test
  `test_runtimeIsTheLiftedBytes` checks that the compiled runtime has this SHA-256;
- on Sepolia at `0x065259C4799A415065184B1e4d622517859A2adf` (CREATE2 through the deterministic proxy, salt
  `keccak256("Winterlock.leansphincs-f-verifier.v1")`). The code there was read back on 8 December 2026: these
  1,284 bytes. Not on mainnet.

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
| Liveness: every call the specification accepts succeeds, with its exact gas | **proved.** `LsfEvm.succeeds` (`LsfEvm/Live.lean`); axioms `propext`, `Classical.choice`, `Quot.sound` |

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
- **Liveness:** that a call the specification accepts succeeds. That is `succeeds`, below.
- **Gas.** Neither the gas a successful call uses nor what a failing call costs.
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

### What `LsfEvm.succeeds` states

**Premises:**
- the executing code is these bytes;
- the frame starts with an empty stack and memory, as every call frame does;
- the specification accepts the calldata: `LeanSphincsF.verifyCall Hk cd = true`, as in `returns`;
- no value is sent;
- the fork has `PUSH0` and the shifts (`Ready`; in Jaune, Shanghai and later);
- the frame has `g + 96,703` gas, for some `g`.

**Conclusions:** there is a successful execution `Exec 0 sevm pre (.ok post)`, and every execution of the frame ends
in that same result (Blanc's `Exec.result_unique`). Its output is the 32-byte word 1, and it leaves exactly `g` gas.

So with `returns`: on these forks, a call with no value, 96,703 gas or more and calldata shorter than 2^64 bytes
succeeds exactly when the specification accepts its calldata. The gas used inside the verifier is 96,703 for every accepted call: chain `i` takes `3 - xᵢ`
steps, where `xᵢ` is digit `i` of the codeword, and the digits of an accepted codeword add up to 122, so the 64 chains
take 64 · 3 − 122 = 70 steps in all (`LsfEvm.total_gas`). The figure is the same on every fork the theorem covers;
it has no other premise on the fork.

**What it does not say:**
- **Calls with less gas:** nothing about a call given less than 96,703. The contracts' test `test_exactGasOfTheProof`
  runs the ten test signatures with 96,703 gas (each verifies) and with 96,702 (each fails). That is a test on
  Foundry's EVM, not a proof.
- **The cost of the call itself:** the gas is the frame's own. The calling instruction's cost, memory for the
  arguments and the transaction's intrinsic cost are outside it.
- **Calls the specification rejects:** that none succeeds is `returns`; how they fail and what they cost is not
  stated.
- What `returns` does not say about the specification, the model and security holds here too.

**How it is put together:**
- **Forward contracts:** for each loop (`LsfEvm/LiveInv.lean`): from a state satisfying its invariant, with exactly
  the gas the rest of the call needs, there is a run to the end that returns the word 1. The invariants are the safety
  invariants with the memory's size and the remaining gas added. Memory grows during the run, to 1,920 bytes; its
  expansion costs 187 gas in all, counted at each loop head as the part not yet paid.
- **Steps** (`LsfEvm/Fwd.lean` for the instructions): each loop iteration is walked forward once, with its gas.

  | piece | gas | proof |
  |---|---|---|
  | the start: checks, digest, leaf index (with the first 96 bytes of memory) | 319 | `LsfEvm/LiveStart.lean` |
  | a FORS tree's index and leaf | 447 | `LsfEvm/LiveFors.lean` |
  | a FORS level | 321 | `LsfEvm/LiveFors.lean` |
  | a FORS tree's top, stored | 148 | `LsfEvm/LiveFors.lean` |
  | the codeword | 247 | `LsfEvm/LiveFors.lean` |
  | a chain's set-up and exit | 125 + 71 | `LsfEvm/LiveChain.lean` |
  | a chain step | 162 | `LsfEvm/LiveChain.lean` |
  | the chain ends' hash | 294 | `LsfEvm/LiveChain.lean` |
  | an XMSS level | 324 | `LsfEvm/LiveXmss.lean` |
  | the root check and return | 97 | `LsfEvm/LiveXmss.lean` |

  Blanc's loop rule (`SFunc.RunExactCut.iterate`) turns an iteration into the contract.
- **The total:** 319 + 20 · (447 + 8 · 321 + 148) + 247 + 64 · (125 + 71) + 70 · 162 + 294 + 26 · 324 + 97 + 178 =
  96,703, where 178 is the memory expansion after the first 96 bytes.
- **Lifting:** Blanc's exact-gas lifter `lift_exact_noExec` turns the run into Jaune's execution. It needs the
  certificate's jump destinations checked (`LsfEvm/Jumps.lean`, one kernel decision per entry).

## Building

```
lake exe cache get              # mathlib's prebuilt files; Blanc, Jaune and mathlib at the manifest's commits
LEAN_NUM_THREADS=1 lake build
lake env lean test/axioms.lean  # the axioms of each result
```

Run as above in a fresh clone of main (817fd37) on 8 December 2026: 19 minutes on one core from `lake exe cache get`
to the axioms, at most 2.6 GiB of memory. mathlib's files came prebuilt (here from the local cache); Blanc and Jaune
were compiled. Every result depends on `propext`, `Classical.choice` and `Quot.sound` only (`LsfEvm.noExec` not
even on `Classical.choice`). `scripts/lift.sh` regenerates `LsfV/Cert.lean` and `LsfV/Check.lean` from the hex file.
