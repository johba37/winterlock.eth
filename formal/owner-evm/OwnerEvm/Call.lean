import OwnerEvm.Lift
import OwnerEvm.Walk
import OwnerEvm.Model
import Blanc.ExecutionFrameEntry

/-!
# What the walks share

The checks after a verifier call (the call succeeded, it returned 32 bytes, the word is 1), turned into what
`Sound` asks for.
-/

namespace OwnerEvm

open Jaune Blanc Blanc.Lift

/-- A tested equality that held. -/
theorem eqCheck_ne_zero {x y : B256} (h : (x =? y) ≠ 0) : x = y := by
  by_contra hne
  apply h
  show B256.eqCheck x y = 0
  unfold B256.eqCheck
  rw [if_neg hne]

/-- A tested equality that failed. -/
theorem eqCheck_eq_zero {x y : B256} (h : (x =? y) = 0) : x ≠ y := by
  intro e
  have : B256.eqCheck x y = 0 := h
  unfold B256.eqCheck at this
  rw [if_pos e] at this
  exact absurd this (by decide)

/-- The length of the returned bytes, from the RETURNDATASIZE check. -/
theorem out_length {out : Bytes} {n : Nat} (hlen : out.length < 2 ^ 256) (hn : n < 2 ^ 256)
    (h : Nat.toB256 out.length = Nat.toB256 n) : out.length = n :=
  toB256_eq_of_lt hlen hn h

/-- Returned bytes of 32 that read as the word `v`. -/
theorem word_out {out : Bytes} {v : Nat} (hlen : out.length = 32) (h : Bytes.toB256 out = Nat.toB256 v) :
    out = toU8 (be 32 v) := by
  rw [← toBytes_toB256, ← h, Bytes.toBytes_toB256_of_length hlen]

/-- The admin key's verifier answered 1 to the digest of an operation, in the form the walks leave it. -/
theorem Sound.verify_admin {w : Owner.World} {e : Owner.Env} {sevm : Sevm} {pre b : Devm} (sound : Sound w e sevm pre)
    (same : SameContracts pre b) (σ : Nat → Nat) (op : Owner.Op) {sig out : Bytes}
    (ans : StaticAnswered sevm b (Nat.toB256 (σ 0 / 79228162514264337593543950336)).toAdr
      (toU8 (be 32 (σ 1)) ++ (toU8 (be 32 (digest (.admin (ownerOf sevm) (σ 0 % 16777216 + 1) op))) ++ sig)) out)
    (hout : out = toU8 (be 32 1)) :
    w.verify (stateOf σ).admin (.admin e.owner ((stateOf σ).counter + 1) op) (sig.map UInt8.toNat) = true := by
  have e96 : (79228162514264337593543950336 : Nat) = 2 ^ 96 := by norm_num
  have e24 : (16777216 : Nat) = 2 ^ 24 := by norm_num
  rw [e96, e24] at ans
  rw [sound.owner]
  exact sound.verify_of same ⟨σ 0 / 2 ^ 96, σ 1⟩ (.admin (ownerOf sevm) (σ 0 % 2 ^ 24 + 1) op) ans hout

/-- An admin operation whose signatures the world accepts, with the storage it leaves, is a step of the model. -/
theorem step_admin {w : Owner.World} {e : Owner.Env} {σ σ' : Nat → Nat} {op : Owner.Op} {sig newSig : Owner.Sig}
    (hver : w.verify (stateOf σ).admin (.admin e.owner ((stateOf σ).counter + 1) op) sig = true)
    (hnew : Owner.newKeyOk w (stateOf σ) (.admin e.owner ((stateOf σ).counter + 1) op) newSig op = true)
    (hstate : stateOf σ' = Owner.applyOp (stateOf σ) op) :
    ∃ c, Owner.step w e (stateOf σ) c = some (stateOf σ') := by
  refine ⟨.admin op sig newSig, ?_⟩
  show (if _ ∧ _ then some _ else none) = some _
  rw [if_pos ⟨hver, hnew⟩, hstate]

end OwnerEvm
