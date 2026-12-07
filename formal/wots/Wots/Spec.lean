/-!
# Specification of `WotsVerifier.computeRoot`

What `contracts/src/WotsVerifier.sol` computes, and what the deployed `SharedWotsVerifier` returns, written as
plainly as possible. Nothing here is about the EVM: words are natural numbers below 2²⁵⁶, byte strings are lists of
bytes, and the two hash functions are left abstract. Every statement proved about this specification holds for any
hash functions, so nothing about keccak256 or SHA-256 is assumed.

The verifier takes a WOTS+ one-time signature under a Merkle tree of one-time keys and returns the tree root the
signature implies, or 0 when the digest's digits miss the target sum. The caller compares the result with the root it
stores. Inputs it cannot verify make it revert.

The names follow the contract's header comment:

* `n` is the hash size in bytes (16, 24 or 32), `logW` is log₂ of the Winternitz parameter `w` (2, 4 or 8), the hash
  is keccak256 or SHA-256, and a target sum `T` of 0 selects checksum encoding.
* Values are `n` bytes, kept in the high bytes of a 32-byte word with the low bytes zero ("truncated").
* Every hash input starts with a 32-byte tweak; values follow as whole words.
-/

namespace Wots

/-- A 32-byte EVM word, read as a big-endian natural number (below 2²⁵⁶ wherever it matters). -/
abbrev Word := Nat

/-- The two hash functions a parameter set can name. Each takes a sequence of 32-byte words, hashed as their
big-endian bytes one after the other, to a 32-byte word. Left abstract on purpose. -/
structure Hashes where
  keccak256 : List Word → Word
  sha256 : List Word → Word

/-! ## Parameters -/

/-- How many base-`w` digits `m` has, at least one: divide by `w` until the rest is below `w`. (`fuel` only makes
the recursion structural; `m` steps are always enough.) -/
def numDigits (w m : Nat) : Nat := go m m
where
  go : (fuel m : Nat) → Nat
    | 0, _ => 1
    | fuel + 1, m => if 2 ≤ w ∧ w ≤ m then go fuel (m / w) + 1 else 1

/-- A decoded parameter set. -/
structure Params where
  /-- hash size in bytes -/
  n : Nat
  /-- log₂ of the Winternitz parameter -/
  logW : Nat
  /-- `true`: SHA-256 (precompile 2); `false`: keccak256 -/
  sha : Bool
  /-- 0: checksum encoding; `T > 0`: the message digits must add up to exactly `T`, and there is no checksum -/
  targetSum : Nat
  deriving DecidableEq, Repr

namespace Params

variable (p : Params)

/-- The Winternitz parameter: digits run from 0 to `w - 1`, chains have `w - 1` steps. -/
def w : Nat := 2 ^ p.logW

/-- Number of message digits: `8n / log₂ w`. -/
def len1 : Nat := 8 * p.n / p.logW

/-- The largest digit sum of a message: every digit `w - 1`. -/
def maxSum : Nat := p.len1 * (p.w - 1)

/-- Number of checksum digits: as many base-`w` digits as `maxSum` has; none with a target sum. -/
def len2 : Nat := if p.targetSum = 0 then numDigits p.w p.maxSum else 0

/-- Number of hash chains: message digits plus checksum digits. -/
def chains : Nat := p.len1 + p.len2

/-- Signature length in bytes: the randomizer `R` and one value per chain. -/
def sigBytes : Nat := p.n * (1 + p.chains)

/-- The parameter sets the contract accepts (`checkParams`). -/
def Valid : Prop :=
  (p.n = 16 ∨ p.n = 24 ∨ p.n = 32) ∧ (p.logW = 2 ∨ p.logW = 4 ∨ p.logW = 8) ∧ p.targetSum ≤ p.maxSum

instance : Decidable p.Valid := by unfold Valid; infer_instance

/-- The hash function the set names. -/
def hash (H : Hashes) : List Word → Word := if p.sha then H.sha256 else H.keccak256

/-- Keep the first `n` bytes of a word and zero the rest. -/
def trunc (x : Word) : Word := x / 2 ^ (256 - 8 * p.n) * 2 ^ (256 - 8 * p.n)

end Params

/-- The packed parameter word of `WotsVerifier.encodeParams`:
`n | logW << 8 | hashFn << 16 | targetSum << 32`, with nothing above bit 63 and `hashFn` 0 or 1.
Bits 24..31 are not read by the contract, so they are ignored here too. -/
def decodeParams (word : Word) : Option Params :=
  let p : Params :=
    { n := word % 2 ^ 8
      logW := word / 2 ^ 8 % 2 ^ 8
      sha := word / 2 ^ 16 % 2 ^ 8 == 1
      targetSum := word / 2 ^ 32 % 2 ^ 32 }
  if word < 2 ^ 64 ∧ word / 2 ^ 16 % 2 ^ 8 ≤ 1 ∧ p.Valid then some p else none

/-! ## Tweaks -/

/-- The 32-byte tweak that starts every hash input:

```
bits 255..128  public seed (128 bits)
bits 127..120  type: 0 chain step, 1 public-key compression, 2 tree node, 3 message digest
bits 119..56   key index (chain, pk, digest) or parent node index (tree)
bits  55..48   chain index
bits  47..40   chain step or tree level
```

Written with bitwise or, as the contract builds it; `Properties.lean` shows the fields never overlap for the values
the verifier uses. -/
def tweak (seed type index chain step : Nat) : Word :=
  seed <<< 128 ||| type <<< 120 ||| index <<< 56 ||| chain <<< 48 ||| step <<< 40

/-- Tweak types. -/
def typeChain : Nat := 0
def typePk : Nat := 1
def typeNode : Nat := 2
def typeDigest : Nat := 3

/-! ## Bytes -/

/-- A byte string read as a big-endian number. -/
def beNat (bs : List UInt8) : Nat := bs.foldl (fun acc b => acc * 256 + b.toNat) 0

/-- The `n` bytes of `bs` at offset `off` as a value: a word with these bytes on top and zeros below. -/
def valueAt (p : Params) (bs : List UInt8) (off : Nat) : Word :=
  beNat ((bs.drop off).take p.n) * 2 ^ (256 - 8 * p.n)

/-! ## Digits -/

/-- The last `k` base-`w` digits of `x`, most significant first. -/
def toDigits (w k x : Nat) : List Nat := (List.range k).map fun i => x / w ^ (k - 1 - i) % w

/-- The message digest: `trunc(H(tweak(seed, 3, keyIndex) ‖ R ‖ message))`. -/
def digest (H : Hashes) (p : Params) (seed keyIndex message R : Word) : Word :=
  p.trunc (p.hash H [tweak seed typeDigest keyIndex 0 0, R, message])

/-- The message digits: the first `8n` bits of the digest in base `w`, most significant first. -/
def messageDigits (p : Params) (d : Word) : List Nat := toDigits p.w p.len1 (d / 2 ^ (256 - 8 * p.n))

/-- The checksum digits of message digits `m`: `Σ (w - 1 - mᵢ)` in base `w`, most significant first (none with a
target sum). -/
def checksumDigits (p : Params) (m : List Nat) : List Nat := toDigits p.w p.len2 (p.maxSum - m.sum)

/-- The digits a signature reveals, one per chain: message digits, then checksum digits. -/
def codeword (p : Params) (d : Word) : List Nat :=
  messageDigits p d ++ checksumDigits p (messageDigits p d)

/-- Whether a digest is accepted: always with checksum encoding; with a target sum, if the message digits add up to
exactly the target. -/
def accepted (p : Params) (d : Word) : Bool :=
  p.targetSum == 0 || (messageDigits p d).sum == p.targetSum

/-! ## Chains, leaf, tree -/

/-- One step of chain `i` of key `keyIndex`, from position `j` to `j + 1`: `trunc(H(tweak(seed, 0, keyIndex, i, j) ‖ x))`. -/
def chainStep (H : Hashes) (p : Params) (seed keyIndex i j : Nat) (x : Word) : Word :=
  p.trunc (p.hash H [tweak seed typeChain keyIndex i j, x])

/-- `steps` steps of chain `i` from position `j`. -/
def chain (H : Hashes) (p : Params) (seed keyIndex i : Nat) : (j : Nat) → (x : Word) → (steps : Nat) → Word
  | _, x, 0 => x
  | j, x, s + 1 => chain H p seed keyIndex i (j + 1) (chainStep H p seed keyIndex i j x) s

/-- The end of chain `i`, from the value `x` the signature reveals at position `a` to position `w - 1`. -/
def chainEnd (H : Hashes) (p : Params) (seed keyIndex i a : Nat) (x : Word) : Word :=
  chain H p seed keyIndex i a x (p.w - 1 - a)

/-- The leaf: the chain ends compressed, `trunc(H(tweak(seed, 1, keyIndex) ‖ end₀ ‖ … ‖ end_{len-1}))`. -/
def leaf (H : Hashes) (p : Params) (seed keyIndex : Nat) (ends : List Word) : Word :=
  p.trunc (p.hash H (tweak seed typePk keyIndex 0 0 :: ends))

/-- A tree node at `level` with parent index `index`: `trunc(H(tweak(seed, 2, index, 0, level) ‖ left ‖ right))`. -/
def node (H : Hashes) (p : Params) (seed level index : Nat) (left right : Word) : Word :=
  p.trunc (p.hash H [tweak seed typeNode index 0 level, left, right])

/-- Climb from `x` at level `l` (key `keyIndex`'s ancestor at that level) along the siblings, leaf level first. At
each level, bit `l` of the key index says whether the node is the right child. -/
def climb (H : Hashes) (p : Params) (seed keyIndex : Nat) : (l : Nat) → (x : Word) → (siblings : List Word) → Word
  | _, x, [] => x
  | l, x, sib :: rest =>
    let parent := keyIndex >>> (l + 1)
    let up := if keyIndex >>> l % 2 = 0 then node H p seed (l + 1) parent x sib
              else node H p seed (l + 1) parent sib x
    climb H p seed keyIndex (l + 1) up rest

/-! ## The verifier -/

/-- What a call returns: a revert, or a 32-byte word. -/
inductive Result where
  | revert
  | word (w : Word)
  deriving DecidableEq, Repr

/-- `WotsVerifier.computeRoot(params, seed, keyIndex, message, sig, path)`.

Reverts on a parameter word it does not accept, a key index of more than 64 bits, a signature of the wrong length,
or a path that is not whole values. Otherwise returns 0 if the digest misses the target sum, and else the root that
the signature and path imply. -/
def computeRoot (H : Hashes) (params seed keyIndex message : Word) (sig path : List UInt8) : Result :=
  match decodeParams params with
  | none => .revert
  | some p =>
    if 2 ^ 64 ≤ keyIndex ∨ sig.length ≠ p.sigBytes ∨ path.length % p.n ≠ 0 then .revert
    else
      let d := digest H p seed keyIndex message (valueAt p sig 0)
      if !accepted p d then .word 0
      else
        let a := codeword p d
        let ends := (List.range p.chains).map fun i =>
          chainEnd H p seed keyIndex i (a.getD i 0) (valueAt p sig (p.n * (i + 1)))
        let siblings := (List.range (path.length / p.n)).map fun l => valueAt p path (p.n * l)
        .word (climb H p seed keyIndex 0 (leaf H p seed keyIndex ends) siblings)

/-- `SharedWotsVerifier.computeRoot(params, seed, keyIndex, message, sig)`, the deployed function: `sig` is the
signature followed by the path, split where the parameter set's signature length ends. -/
def sharedComputeRoot (H : Hashes) (params seed keyIndex message : Word) (sig : List UInt8) : Result :=
  match decodeParams params with
  | none => .revert
  | some p =>
    if sig.length < p.sigBytes then .revert
    else computeRoot H params seed keyIndex message (sig.take p.sigBytes) (sig.drop p.sigBytes)

end Wots
