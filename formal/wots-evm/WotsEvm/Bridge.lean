import Wots.Spec
import WotsEvm.Checks

/-!
# What the code computes, in the specification's terms

The values a successful call of `WotsVerifierD6` works with, named once so that the loop proofs and the final
theorem speak about the same things.

* **Inputs** (`seedOf` … `sigOf`): read from the calldata as the ABI lays it out.
* **Specification values** (`dgOf` … `resultOf`): the specification's (`Wots.Spec`) functions at the D6
  parameter set, with keccak256 over words (`keccakWords`) as the hash.
* **Dummy digits** (`aEff`): when the digest misses the target sum, the code still runs all 48 chains, with fixed
  digits, and multiplies the root by 0 at the end. `aEff` is the digit the code actually uses, so one description
  covers both cases.

`Checked sevm` collects what `WotsEvm.checks` proves of every successful call; the loop lemmas assume it.
-/

namespace WotsEvm

open Jaune Blanc Wots

/-- keccak256 over 32-byte words, hashed as their big-endian bytes one after the other: how the code hashes words
laid out in memory. Words are taken modulo 2²⁵⁶. -/
def keccakWords (ws : List Word) : Word :=
  (Bytes.keccak (ws.flatMap fun w => (Nat.toB256 w).toBytes)).toNat

/-- The specification's hash functions with keccak256 over words. D6 names keccak256, so the second field is never
used; the final theorem holds for any `Hashes` whose keccak256 is `keccakWords`. -/
def Hk : Hashes := ⟨keccakWords, keccakWords⟩

/-- The D6 parameter set: 24-byte values, w = 16, keccak256, target sum 431. -/
def p6 : Params := { n := 24, logW := 4, sha := false, targetSum := 431 }

section Inputs

variable (sevm : Sevm)

/-- The public seed: calldata word 1. -/
def seedOf : Nat := cdWord sevm 36
/-- The key index: calldata word 2. -/
def kiOf : Nat := cdWord sevm 68
/-- The message: calldata word 3. -/
def msgOf : Nat := cdWord sevm 100
/-- The offset of the `bytes` argument, relative to the arguments (after the selector). -/
def offOf : Nat := cdWord sevm 132
/-- The length of the `bytes` argument. -/
def lenOf : Nat := cdWord sevm (offOf sevm + 4)
/-- The `bytes` argument: signature, then the Merkle path. -/
def sigOf : List UInt8 := (sevm.data.drop (offOf sevm + 36)).take (lenOf sevm)
/-- The packed tweak fields every chain and leaf hash shares: seed and key index. -/
def baseOf : Nat := seedOf sevm <<< 128 ||| kiOf sevm <<< 56
/-- The number of path nodes. -/
def nLOf : Nat := (lenOf sevm - 1176) / 24

end Inputs

/-- Everything `WotsEvm.checks` proves of a successful call, by name. -/
structure Checked (sevm : Sevm) : Prop where
  value : sevm.value = 0
  selector : cdWord sevm 0 >>> 224 = 0x1a926dff
  head : 164 ≤ sevm.data.length
  params : cdWord sevm 4 &&& (2 ^ 256 - 1 - 0xff000000) = 0x1af00000418
  seed_lt : seedOf sevm < 2 ^ 128
  ki_lt : kiOf sevm < 2 ^ 64
  off_lt : offOf sevm < 2 ^ 64
  off_in : offOf sevm + 36 ≤ sevm.data.length
  len_lt : lenOf sevm < 2 ^ 64
  len_in : offOf sevm + lenOf sevm + 36 ≤ sevm.data.length
  len_ge : 1176 ≤ lenOf sevm
  path_whole : (lenOf sevm - 1176) % 24 = 0

section Values

variable (sevm : Sevm)

/-- The message digest, as the specification computes it. -/
def dgOf : Nat := digest Hk p6 (seedOf sevm) (kiOf sevm) (msgOf sevm) (valueAt p6 (sigOf sevm) 0)

/-- The 48 message digits. -/
def digitsOf : List Nat := messageDigits p6 (dgOf sevm)

/-- Whether the digits add up to the target sum. -/
def acceptedOf : Bool := accepted p6 (dgOf sevm)

/-- The code's `hit`: 1 if accepted, else 0. -/
def hitOf : Nat := if acceptedOf sevm then 1 else 0

/-- The sum of the first `i` digits: the digit-sum loop's accumulator after `i` iterations. -/
def dsumOf (i : Nat) : Nat := ((digitsOf sevm).take i).sum

/-- The digit chain `i` starts from: the message digit if accepted, else the code's fixed dummy digit
(15 for the first 28 chains, 11 for chain 28, 0 after). -/
def aEff (i : Nat) : Nat :=
  if acceptedOf sevm then (digitsOf sevm).getD i 0
  else if i < 28 then 15 else if i = 28 then 11 else 0

/-- The value chain `i` starts from: the signature's value `i + 1`. -/
def startOf (i : Nat) : Nat := valueAt p6 (sigOf sevm) (24 * (i + 1))

/-- The end of chain `i`, from digit `aEff i`. -/
def endOf (i : Nat) : Nat :=
  chainEnd Hk p6 (seedOf sevm) (kiOf sevm) i (aEff sevm i) (startOf sevm i)

/-- The leaf: the 48 chain ends compressed. -/
def leafOf : Nat := leaf Hk p6 (seedOf sevm) (kiOf sevm) ((List.range 48).map (endOf sevm))

/-- The Merkle path's sibling values, leaf level first. -/
def sibsOf : List Nat := (List.range (nLOf sevm)).map fun l => valueAt p6 (sigOf sevm) (1176 + 24 * l)

/-- The node after climbing `l` levels from the leaf. -/
def nodeAt (l : Nat) : Nat := climb Hk p6 (seedOf sevm) (kiOf sevm) 0 (leafOf sevm) ((sibsOf sevm).take l)

/-- What the call returns: the root if accepted, else 0. -/
def resultOf : Nat := if acceptedOf sevm then nodeAt sevm (nLOf sevm) else 0

end Values

/-- `Checked` from `checks`. -/
theorem checked {sevm : Sevm} {pre post : Devm}
    (image : sevm.code = Blanc.Lift.WotsVerifierD6.code)
    (fresh : Exec.FreshEntry sevm pre) (hL : sevm.data.length < 2 ^ 64)
    (run : Exec 0 sevm pre (.ok post)) : Checked sevm := by
  obtain ⟨h1, h2, h3, h4, h5, h6, h7, h8, h9, h10, h11, h12⟩ := checks image fresh hL run
  exact ⟨h1, h2, h3, h4, h5, h6, h7, h8, h9, h10, h11, h12⟩

/-- **The specification's value.** On a call that passed the checks, `sharedComputeRoot` with keccak256 returns
`resultOf`. -/
theorem spec_value {sevm : Sevm} (hc : Checked sevm) :
    sharedComputeRoot Hk (cdWord sevm 4) (seedOf sevm) (kiOf sevm) (msgOf sevm) (sigOf sevm) =
      .word (resultOf sevm) := by
  sorry

/-- D6 hashes with keccak256 only, so any `Hashes` with the same keccak256 gives the same result. -/
theorem sharedComputeRoot_hk {H : Hashes} (hk : H.keccak256 = keccakWords) {sevm : Sevm} (hc : Checked sevm) :
    sharedComputeRoot H (cdWord sevm 4) (seedOf sevm) (kiOf sevm) (msgOf sevm) (sigOf sevm) =
      sharedComputeRoot Hk (cdWord sevm 4) (seedOf sevm) (kiOf sevm) (msgOf sevm) (sigOf sevm) := by
  sorry

end WotsEvm
