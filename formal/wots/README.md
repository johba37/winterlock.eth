# WotsVerifier in Lean

A specification of the one-time verifier (`contracts/src/WotsVerifier.sol`, deployed as `SharedWotsVerifier`), and
machine-checked proofs of properties of that specification, in Lean 4.

**Status.** Steps 1 and 2 below are done. Step 3, a proof that the deployed bytecode computes the specification, has
not started. Until it is done, nothing here says the deployed contract is correct. Its agreement with the
specification has only been tested.

For a second, smaller verifier, `WotsVerifierD6` (below; on Sepolia, not on mainnet), step 3 is done in `../wots-evm`: its bytecode
returns the specification's value on every call that returns; and on a fork with `PUSH0`, every call that passes its
input checks and has enough gas runs to the end, returns a value and uses exactly 49,843 gas plus 261 per path level
inside the verifier. Both statements are about the EVM as the Lean model Jaune defines it; `../wots-evm/README.md`
lists their premises. The value is a root for any well-formed input, valid signature or not: the owner contract
compares it with the stored root. The proofs are about what the code computes, not about the security of the scheme
or of keccak256.

| Step | What | State |
|---|---|---|
| 1 | Specification of `computeRoot` (`Wots/Spec.lean`) | written; tested against the deployed bytecode and the Python signer |
| 2 | Properties of the specification (`Wots/Properties.lean`) | proved |
| 3 | The deployed bytecode computes the specification | not started; for the D6-only verifier below, proved in `../wots-evm` |
| 4 | Security of the scheme | out of reach: it rests on the hash functions (see below) |

## The object

`test/SharedWotsVerifier.runtime.hex` is the runtime code at `0x272138c7D3b508bd510bE5166fbE2461561e410D` on
Sepolia, read at block 12,289,839:
- 2,484 bytes, SHA-256 of the file `b9614f89ed4ab6f7e49288b936985936fd3dd2e8913463ba7749966662a014f9`;
- byte for byte the build of main `26e4ac7`: solc 0.8.28, optimizer at 1,000,000 runs, legacy code generation (not
  via IR), EVM version prague, no metadata hash.

The legacy pipeline produces no Yul for the contract as a whole, so step 3 has to be about the bytecode itself.

## Step 1: the specification

`Wots/Spec.lean` depends on nothing but Lean's core library. It covers:
- the parameter word and the inputs the verifier refuses;
- the tweak, the digest, the message and checksum digits, and the target sum;
- the chains, the leaf and the climb up the tree;
- the deployed function `sharedComputeRoot`, which splits `sig` into signature and path.

Words are natural numbers. The two hash functions are parameters (`Hashes`), so nothing about keccak256 or SHA-256 is
assumed.

**Differential test.** `test/gen_cases.py` builds random calls across all 18 parameter sets (n ∈ {16, 24, 32},
log₂ w ∈ {2, 4, 8}, keccak256 or SHA-256). The cases cover:
- checksum encoding, target-sum hits and target-sum misses;
- paths of 0 to 69 levels and key indices up to 2⁶⁴ − 1;
- parameter words, key indices, lengths and seeds that must revert;
- 8 real D6 signatures from the Python signer, under a tree of height 3.

For each case the expected result comes from the deployed runtime code, run on a local anvil (Foundry 1.9.0, Prague).
For D6 the Python verifier must also agree, and real signatures must give their tree's root.
`WotsTest/Main.lean` then evaluates the specification on every case with executable keccak256 and SHA-256.
These are for the test only; no proof uses them.

Results so far:
- seed 1, 6 cases per set: 362 of 362 agree;
- seed 2, 40 cases per set: 2,198 of 2,198 agree (1,449 roots, 721 zeros, 28 reverts).

Two behaviours of the contract that the specification keeps:
- **Bits 24..31 of the parameter word are not read.** Words that differ only there are the same parameter set.
- **The verifier does not bound the path length.** The level goes into the tweak with a bitwise or, so from level 256
  it spills into the chain-index byte, and from level 65,536 into the index. This only matters for paths far longer
  than any caller accepts: the combined owner allows at most 40 levels. `fields_fit` states the bound.

One behaviour that the specification cannot express, because it lies below it:
- **The SHA-256 path ignores whether its precompile call succeeded.**
  - **What a failed call does:** in a chain step the call writes its output over the value it reads (line 256), so a
    failed call leaves the value where it was. That is a skipped step, which is what a forger wants: a value from a
    later position passes for a lower digit.
  - **Why it does not happen:** the precompile fails only when it runs out of gas, and the 63/64 rule then leaves the
    caller too little gas to finish. Step 3 must state this as two explicit facts:
    - gas only goes down within the call, and every later hash call costs at least as much as the failed one, so no
      hash call succeeds after one has failed for gas;
    - the rest of the function after any failed call costs more than the 1/64 of the gas that is left.
  - **A chain without a precompile at address 2** is a separate case. There the call succeeds without writing, so
    every "hash" is the old memory, and the result depends only on the tweaks. This fails closed: a stored root comes
    from a signer that used real SHA-256, so it does not match.
  - **Who this concerns:** neither case touches the deployed combined owner. It uses parameter set D6 (keccak256,
    n = 24, w = 16, target sum 431), so a proof for keccak256 with a target sum already covers what is in use.

## Step 2: what is proved

These theorems are in `Wots/Properties.lean`. Lean 4.22.0 and mathlib v4.22.0 check them.

| Theorem | Statement, in words |
|---|---|
| `no_domination` | Take two digests that the verifier accepts, under any valid parameter set, with different codewords. Then at some chain the second codeword's digit is lower than the first's. So a signature for a new digest needs a chain value from before the one an earlier signature revealed: it cannot be made from that signature by hashing forward. Checksum encoding gets this from the checksum, target-sum encoding from the fixed sum. |
| `trunc_eq_of_codeword_eq` | Equal codewords come only from digests that are equal in the `n` bytes the verifier keeps. The codeword is those bytes in base `w`. |
| `steps_constant` | With a target sum, the code hashes `len1 · (w − 1) − T` chain steps for every signature, accepted or not. This is the gas claim in the contract's header. The theorem is about `hashedDigits`, which restates `_encode`'s substitute digits. That the bytecode does the same is step 3. |
| `tweak_injective` | Two tweaks are equal only if all their fields are, while type, chain index and step fit a byte and the index fits 64 bits. |
| `fields_fit`, `Params.chains_le` | For every valid parameter set, chain indices stay below 133 and digits below `w ≤ 256`. So every tweak of a verification keeps its fields in range, for paths of at most 255 levels. |

`lake env lean test/axioms.lean` lists the axioms each theorem depends on. Each depends only on Lean's three standard
axioms (`propext`, `Classical.choice`, `Quot.sound`). There is no `sorry`, no `native_decide` or `bv_decide` (both
would trust the compiler), and no added axiom.

## What is not proved, and what is assumed

- **That the contract computes the specification.** This is step 3. Until then it is tested, not proved.
- **That the specification is what we mean.** No proof can show this. The specification is short, follows the
  contract's header, and agrees with the deployed code and the Python signer on every tested case.
- **The security of the scheme.**
  - It rests on properties of keccak256 or SHA-256 truncated to `n` bytes: hard to invert along a chain, and hard to
    find collisions for the digest, the leaf or a tree node.
  - The theorems hold for any hash function, so they assume none of this. They also prove none of it.
  - `no_domination` is the combinatorial step that turns "chains cannot be inverted" into "a one-time signature cannot
    be reused for another message". The rest of a security argument is not here.
- **That each key signs once.** This is the owner contract's job, outside this work.

## Running it

```sh
cd formal/wots
lake exe cache get        # prebuilt mathlib; do not build mathlib from source
lake build                # specification and proofs
lake env lean test/axioms.lean

# differential test: needs anvil and the signer's keccak backend (signer/requirements.txt)
lake build wots-test
python test/gen_cases.py 6 1 > test/cases.json
.lake/build/bin/wots-test test/cases.json
```

`check-proofs.py` runs the differential test on every push to main (its spec check).

## A prototype for a smaller proof: `WotsVerifierD6`

`contracts/src/WotsVerifierD6.sol` is a second verifier: `SharedWotsVerifier.computeRoot` for parameter set D6 only.
D6 is n = 24, w = 16, keccak256, target sum 431, the set the owner contracts use. It is deployed on Sepolia only (the
address is in `../wots-evm/README.md`) and unaudited. `WotsVerifier.sol` is unchanged.

**How it is written:** one block of assembly, with:
- no internal functions;
- fixed memory addresses;
- no precompile calls;
- memory expanded to its final size once, before the loops;
- no branch inside a loop body: the digits of a miss are chosen once, by arithmetic, and the climb orders each node
  pair by arithmetic on the address.

So every iteration of a loop costs the same gas, and the gas of a call depends only on the number of path levels. The
proof of exact gas in `../wots-evm` relies on that.

It keeps the selector and calldata of `IWotsVerifier.computeRoot`, and it reverts on any parameter word that does not
read as D6.

**Against the deployed verifier:**

| | deployed `SharedWotsVerifier` | `WotsVerifierD6` |
|---|---|---|
| runtime bytes | 2,484 | 1,013 |
| Blanc's lift: entries / internal calls / returns | 50 / 36 / 17 | 6 / 0 / 0 |
| Blanc's lift: nodes / loops / external calls | 2,268 / 10 / 4 | 931 / 4 / 0 |
| gas inside the verifier, real signature, path of 3 / 20 / 40 | 52,938 / 57,902 / 63,742 | 50,626 / 55,063 / 60,283 |

- **Build:** the runtime in `test/WotsVerifierD6.runtime.hex` comes from the repository's settings. The same settings
  rebuild `SharedWotsVerifier` byte for byte as deployed.
- **Lift counts:** from Blanc's untrusted producer, `scripts/lift/lift.py` at Blanc commit 251128d (main, 2026-11-15). Its self-check
  passes for both codes.
- **Gas:** measured on anvil through a call meter, with the cost of the call itself removed.
- **Gas, hit against miss:** in the deployed verifier a digest that misses the target sum costs about 3,000 gas more
  than a hit. In `WotsVerifierD6` a hit and a miss cost the same: 49,843 + 261 per path level in every measured call.
  So an estimate made with a dummy signature is exact for a real one with the same path length.

**Same results:** `test/diff_d6.py` runs both codes on anvil. For every call whose parameter word reads as D6 they
must return the same 32 bytes or both revert; revert data is not compared. The calls cover:
- real signatures of the Python signer, with paths of 3, 20 and 40 levels;
- digests that hit the target sum, with random chain values and paths of 0 to 69 levels, and digests that miss it;
- every revert condition;
- 16 kinds of malformed calldata: short, wrong selector, bad offsets and lengths, a value transfer.

Results:
- seed 3, 200 per kind: 454 of 454 calls agree, and 8 other parameter words revert in the prototype;
- seed 4, 1,000 per kind: 2,054 of 2,054 agree;
- the Lean specification agrees with the prototype on all 438 and 2,038 well-formed D6 cases of the two runs.

**What it changes:**
- It is a new contract at a new address, and the combined owner takes the verifier's address in its constructor. So
  adopting it changes the owner implementation's bytecode and address.
- Owners already deployed keep the old verifier.
- It covers D6 only.

## Step 3, planned

The plan is to prove that the 2,484 bytes above compute `sharedComputeRoot`:
- **Theorem:** for every calldata, if the call returns, its 32 bytes are the specification's result; every input the
  specification refuses reverts.
- **Semantics:** an executable EVM semantics in Lean.
- **Hashes:** uninterpreted functions, as here.
- **Gas:** the statement covers calls that return. Running out of gas is a revert.
- **SHA-256:** the code ignores a failed call to the precompile, which is safe because such a call leaves less than
  1/64 of the gas. Step 3 must either prove this or name it as an assumption.
