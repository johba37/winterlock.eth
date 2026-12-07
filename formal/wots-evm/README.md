# The one-time verifier's bytecode in Lean

This is the bytecode half of the proof planned in `../wots/README.md`. The object is `WotsVerifierD6`'s runtime:
- 1,013 bytes, SHA-256 `98a8acfc1e71d80a20ffbbc9560c8f60ae357317f8cce05b7461f764e1d6ae14`;
- stored in `../wots/test/WotsVerifierD6.runtime.hex`;
- built from `contracts/src/WotsVerifierD6.sol` with the repository's settings; not deployed yet.

An earlier version of the same contract (1,010 bytes, SHA-256 `337db526…80c`, on Sepolia at
`0x23D0171DBC4384F61Ac31e66D53c107D494580D5`) had a branch in two loop bodies. It was changed so that every loop
iteration costs the same gas, for the exact-gas proof; the theorems below are about the 1,013 bytes.

The goal is to relate it to the specification `../wots/Wots/Spec.lean`, compiled here as the library `WotsSpec`. The
code runs on Jaune's EVM, and Blanc lifts the bytes. Both are pinned in `lake-manifest.json`:

| package | commit |
|---|---|
| Blanc | `251128de090c5b14c655d9be5dfbc7dd35076a92` |
| Jaune | `730aae6533a986edcc02910ca33216bf3da37f3f` |
| mathlib | v4.35.0 |
| Lean | 4.35.0 |

## Status

| | |
|---|---|
| Certificate of the bytes | **checked.** `Blanc.Lift.WotsVerifierD6.cert_check : Cert.check code cert = true`, decided by the kernel; axioms `propext`, `Classical.choice`, `Quot.sound` |
| Input checks of every successful call | **proved.** `WotsEvm.checks` (`WotsEvm/Checks.lean`); axioms `propext`, `Classical.choice`, `Quot.sound` |
| What a successful call returns | **proved.** `WotsEvm.returns` (`WotsEvm/Main.lean`); axioms `propext`, `Classical.choice`, `Quot.sound` |
| Liveness: a call the specification accepts succeeds, with its exact gas (Blanc's `Exact` bridge) | not started |

### What `WotsEvm.checks` states

**Premises:**
- the executing code is these bytes;
- the frame starts with an empty stack and memory, as every call frame does;
- the calldata is shorter than 2^64 bytes;
- Jaune's execution of the frame succeeds: `Exec 0 sevm pre (.ok post)`.

**Conclusions,** with `cdWord sevm k` the 32-byte calldata word at offset `k` as a number:
- **Value and selector:** no value was sent, and the selector is `0x1a926dff`.
- **Head:** the calldata has at least 164 bytes.
- **Parameter word:** `cdWord 4`, with its bits 24..31 cleared, is D6 (`0x1af00000418`).
- **Seed and key index:** the seed `cdWord 36` is below 2^128, and the key index `cdWord 68` is below 2^64.
- **The bytes argument:**
  - its offset `cdWord 132` is below 2^64, and `offset + 36 ≤ calldatasize`;
  - its length `cdWord (offset + 4)` is below 2^64, and `offset + length + 36 ≤ calldatasize`;
  - the length is at least 1,176;
  - the length minus 1,176 is a multiple of 24.

So every call that fails one of these checks reverts, which is the revert half of the specification for malformed
input. It says nothing yet about what a call that passes them returns.

**Proof:**
- **From execution to the lifted program:** Blanc's `lift_sound_noExec` with the checked certificate turns the
  execution into a run of the lifted program.
- **The walk:** Blanc's inversion steps walk that run from the first instruction through the eleven checks. A revert
  branch has no successful run.
- **Translation:** `WotsEvm/Words.lean` turns the words into numbers. It proves the value of a shifted word and signed
  less-than against a nonnegative operand; Jaune and Blanc state neither.

### Forks

The results hold on every fork Jaune models, from Frontier to Amsterdam (Glamsterdam). Blanc's general soundness
theorem needs a fork without state gas, but `lift_sound_noExec` needs none for a program with no call-family
instruction, and the kernel decides that this program has none (`WotsEvm.noExec`). On forks before Shanghai, `PUSH0` is
invalid, so no call succeeds there and the statements hold trivially.

Gas does not enter these statements: they are about calls that succeed, whatever they cost. Proving that a call
succeeds, with its exact gas, would depend on the fork's gas schedule.

### What `WotsEvm.returns` states

For a successful execution under the same premises as `checks`, with `H` any `Hashes` whose keccak256 is
`keccakWords` (keccak256 over the words' big-endian bytes, Jaune's `Bytes.keccak`): the frame's output is the 32-byte
word `w` with `sharedComputeRoot H params seed keyIndex message sig = .word w`, where:
- `params`, `seed`, `keyIndex` and `message` are calldata words 0 to 3;
- `sig` is the `bytes` argument as the ABI lays it out (`WotsEvm.sigOf`).

The specification's reverts never return a word, so a call the specification rejects cannot succeed.

**What it does not say:**
- **Liveness:** that a call the specification accepts succeeds. A call could still fail, for example by running out
  of gas; the theorem speaks only of calls that succeed.
- **Strictness:** the code is stricter than the specification on inputs the ABI rules out. It rejects a seed of
  2^128 or more, value sent, another selector, and `bytes` offsets or lengths outside the calldata (`checks`). On
  those inputs the specification may return a word, and the theorem claims nothing.
- **What it rests on:**
  - the EVM as Jaune defines it;
  - keccak256 as Jaune's `Bytes.keccak` computes it;
  - the Lean kernel.
- **Which bytes:** `code` is the certificate's copy of the hex file named above. That a deployed contract has these
  bytes must be checked outside Lean, with `eth_getCode` and the SHA-256 above.
- **Security:** nothing about WOTS+ or the Merkle tree as cryptography. The specification's own properties are
  proved in `../wots`.

**How it is put together:**
- **Contracts:** each of the four loops has an invariant, saying what the stack and memory hold at its head in the
  specification's terms. Each has a contract, saying what every run of the loop ends with.
- **Steps:** each loop's step is proved once. Blanc's loop rule turns the step into the contract.
- **Assembly:** the main theorem chains the contracts.
- **The first pass:** the lifter's copies of loop heads for a loop's first pass are the same trees as the loop's
  entry (`rfl`), so no first iteration is treated separately.

The certificate is Blanc's map of the code: 6 entries, 931 nodes, 4 loop heads (pc 0x1b5, 0x209, 0x26c, 0x311), no
internal calls, no external calls.
- **Who checks it:** Blanc's untrusted producer generates it. The Lean kernel checks it against the bytes, so the
  producer is not trusted.
- **What it gives:** a checked certificate lets Blanc's theorems carry facts about the lifted program over to Jaune's
  execution of the bytes.
- **What it does not give:** by itself, a checked certificate says nothing about what the code computes. That is
  what `checks` and `returns` add.

## Files

- `WotsD6/Cert.lean`, `WotsD6/Check.lean`: generated by `scripts/lift.sh`, not edited by hand. The script runs Blanc's
  producer and renames one import line, because Lake files every `Blanc.*` module under the Blanc package.
- `WotsEvm/Prog.lean`: the lifted program, `cert.prog`.
- `WotsEvm/Steps.lean`: an inversion step Blanc states without its value (`SLT`).
- `WotsEvm/Words.lean`: words as numbers (shifts, the sign bit, signed less-than, comparison results).
- `WotsEvm/Checks.lean`: the input checks of every successful call.
- `WotsEvm/Bridge.lean`: the values a call works with, named once (inputs, digest, digits, chain ends, leaf, path,
  result), and `Checked`, the input facts.
- `WotsEvm/Lemmas.lean`: masks as the specification's truncation, keccak256 of words in memory, values read from the
  `bytes` argument.
- `WotsEvm/Inv.lean`: the loops' invariants and contracts.
- `WotsEvm/Digits.lean`, `WotsEvm/DigitSum.lean`: the digest's digits and the digit-sum loop.
- `WotsEvm/Chain.lean`, `WotsEvm/Climb.lean`, `WotsEvm/Start.lean`: the chain loops, the Merkle climb, the walk to the
  first loop.
- `WotsEvm/Spec6.lean`: the specification's value at D6 (`spec_value`), and that only keccak256 matters
  (`sharedComputeRoot_hk`).
- `WotsEvm/Main.lean`: `WotsEvm.returns`.
- `WotsEvm.lean`: the proof's root. `test/axioms.lean` prints the axioms of the results.

## Building

```
lake update     # fetches Blanc, Jaune and mathlib; mathlib's own hook downloads its prebuilt files
LEAN_NUM_THREADS=1 lake build
```

**Memory:** `LEAN_NUM_THREADS=1` makes Lake compile one file at a time. Without it Lake runs one Lean process per core,
and Blanc's heavier files take several GiB each.

**Measured on one host, one file at a time, inside a 10 GiB cgroup:**
- the Blanc and Jaune files under the certificate check: 9 minutes, peak 2.5 GiB for the whole cgroup;
- `WotsD6.Check`: 7 seconds;
- Blanc's execution and loop toolkit (`Blanc.Lift.Sound`, `Exact`, `ExactWalk`, `Loop`, `WalkKitSupport`), 129 more
  files: 6 minutes;
- largest resident size of a single Lean process: 2.0 GiB, shared library files included;
- the proof files themselves: under a minute in all, peak under 0.5 GiB.

Some proof shapes blow up. `simp` over terms with a concrete range such as `List.range 48` ran checks into their
memory fences, so the proofs rewrite step by step (`rw`, with exponent equalities proved by `omega`).
