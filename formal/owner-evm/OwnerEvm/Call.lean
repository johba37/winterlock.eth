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

/-- Two tested equalities, joined by AND, that both held. -/
theorem eqCheck_and_ne_zero {x y u v : B256} (h : ((x =? y) &&& (u =? v)) ≠ 0) : x = y ∧ u = v := by
  have h' : (B256.eqCheck x y &&& B256.eqCheck u v) ≠ 0 := h
  unfold B256.eqCheck at h'
  by_cases h1 : x = y <;> by_cases h2 : u = v
  · exact ⟨h1, h2⟩
  · rw [if_pos h1, if_neg h2] at h'
    exact absurd (by decide) h'
  · rw [if_neg h1, if_pos h2] at h'
    exact absurd (by decide) h'
  · rw [if_neg h1, if_neg h2] at h'
    exact absurd (by decide) h'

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
    (same : SameContracts pre b) (σ : Nat → Nat) (op : Owner.Op) {sig out : Bytes} (hshort : sig.length < 2 ^ 32)
    (ans : StaticAnswered sevm b (Nat.toB256 (σ 0 / 79228162514264337593543950336)).toAdr
      (toU8 (be 32 (σ 1)) ++ (toU8 (be 32 (digest (.admin (ownerOf sevm) (σ 0 % 16777216 + 1) op))) ++ sig)) out)
    (hout : out = toU8 (be 32 1)) :
    w.verify (stateOf σ).admin (.admin e.owner ((stateOf σ).counter + 1) op) (sig.map UInt8.toNat) = true := by
  have e96 : (79228162514264337593543950336 : Nat) = 2 ^ 96 := by norm_num
  have e24 : (16777216 : Nat) = 2 ^ 24 := by norm_num
  rw [e96, e24] at ans
  rw [sound.owner]
  exact sound.verify_of same ⟨σ 0 / 2 ^ 96, σ 1⟩ (.admin (ownerOf sevm) (σ 0 % 2 ^ 24 + 1) op)
    (show (sig.map UInt8.toNat).length < 2 ^ 32 by rw [List.length_map]; exact hshort) ans hout

/-- Another key's verifier answered 1 to the same digest. -/
theorem Sound.verify_new {w : Owner.World} {e : Owner.Env} {sevm : Sevm} {pre b : Devm} (sound : Sound w e sevm pre)
    (same : SameContracts pre b) (σ : Nat → Nat) (ver key : Nat) (op : Owner.Op) {sig out : Bytes}
    (hshort : sig.length < 2 ^ 32)
    (ans : StaticAnswered sevm b (Nat.toB256 ver).toAdr
      (toU8 (be 32 key) ++ (toU8 (be 32 (digest (.admin (ownerOf sevm) (σ 0 % 16777216 + 1) op))) ++ sig)) out)
    (hout : out = toU8 (be 32 1)) :
    w.verify ⟨ver, key⟩ (.admin e.owner ((stateOf σ).counter + 1) op) (sig.map UInt8.toNat) = true := by
  have e24 : (16777216 : Nat) = 2 ^ 24 := by norm_num
  rw [e24] at ans
  rw [sound.owner]
  exact sound.verify_of same ⟨ver, key⟩ (.admin (ownerOf sevm) (σ 0 % 2 ^ 24 + 1) op)
    (show (sig.map UInt8.toNat).length < 2 ^ 32 by rw [List.length_map]; exact hshort) ans hout

/-- A slot key's verifier answered 1 to the digest of a message. -/
theorem Sound.verify_key {w : Owner.World} {e : Owner.Env} {sevm : Sevm} {pre b : Devm} (sound : Sound w e sevm pre)
    (same : SameContracts pre b) (ver key : Nat) (m : Owner.Signed) {sig out : Bytes}
    (hshort : ShortSig m (sig.map UInt8.toNat))
    (ans : StaticAnswered sevm b (Nat.toB256 ver).toAdr (toU8 (be 32 key) ++ (toU8 (be 32 (digest m)) ++ sig)) out)
    (hout : out = toU8 (be 32 1)) : w.verify ⟨ver, key⟩ m (sig.map UInt8.toNat) = true :=
  sound.verify_of same ⟨ver, key⟩ m hshort ans hout

/-- The Safe's `signedMessages(hash)` answered a word that is not zero. -/
theorem Sound.approved_of {w : Owner.World} {e : Owner.Env} {sevm : Sevm} {pre b : Devm} (sound : Sound w e sevm pre)
    (same : SameContracts pre b) (safe H : Nat) {out : Bytes}
    (ans : StaticAnswered sevm b (Nat.toB256 safe).toAdr (toU8 (be 4 0x5ae6bd37) ++ toU8 (be 32 H)) out)
    (hlen : out.length = 32) (hnz : ¬Bytes.toB256 out = Nat.toB256 0) : e.approved safe H = true := by
  have hv : out = toU8 (be 32 (Bytes.toB256 out).toNat) := word_out hlen (toB256_toNat _).symm
  refine sound.approved safe H (Bytes.toB256 out).toNat ?_ (B256.toNat_lt _) ⟨b, same, ?_⟩
  · intro h0
    apply hnz
    rw [← toB256_toNat (Bytes.toB256 out), h0]
  · rw [toU8_append, ← hv]
    exact ans

/-- The one-time verifier answered a tree's root to `computeRoot(params, seed, index, hash, signature)`. -/
theorem Sound.wots_of {w : Owner.World} {e : Owner.Env} {sevm : Sevm} {pre b : Devm} (sound : Sound w e sevm pre)
    (same : SameContracts pre b) (root chain owner safe : Nat) (i : Owner.Slot) (setting start index : Nat)
    (tx : Owner.SafeTx) {sig out : Bytes} (h0 : root ≠ 0) (hlt : root < 2 ^ 256) (hshort : sig.length < 2 ^ 32)
    (ans : StaticAnswered sevm b (Nat.toB256 1292540822331977486508637737771098368793375205074).toAdr
      (toU8 (be 4 445804031) ++ (toU8 (be 32 1851130905624) ++
        (toU8 (be 32 (seed chain owner safe i setting start)) ++ (toU8 (be 32 index) ++ (toU8 (be 32 tx.rest) ++
          (toU8 (be 32 160) ++ (toU8 (be 32 sig.length) ++ sig))))))) out)
    (hout : out = toU8 (be 32 root)) :
    w.wots root chain owner safe i setting start index tx (sig.map UInt8.toNat) = true := by
  refine sound.wots root chain owner safe i setting start index tx _ h0 hlt (by rw [List.length_map]; exact hshort)
    ⟨b, same, ?_⟩
  rw [← hout]
  simp only [toU8_append, toU8_map, List.length_map, List.append_assoc]
  exact ans

/-- An update to the admin key itself needs no second signature. -/
theorem newKeyOk_same {w : Owner.World} {s : Owner.State} {m : Owner.Signed} {ver key : Nat} {reset : Bool}
    (h1 : ver = s.admin.verifier) (h2 : key = s.admin.key) :
    Owner.newKeyOk w s m [] (.update ⟨ver, key⟩ reset) = true := by
  subst h1
  subst h2
  show (decide _ || _) = true
  rw [decide_eq_true rfl, Bool.true_or]

/-- An update to another key, with that key's signature. -/
theorem newKeyOk_other {w : Owner.World} {s : Owner.State} {m : Owner.Signed} {ver key : Nat} {reset : Bool}
    {sig : Owner.Sig} (h : w.verify ⟨ver, key⟩ m sig = true) :
    Owner.newKeyOk w s m sig (.update ⟨ver, key⟩ reset) = true := by
  show (decide _ || _) = true
  rw [h, Bool.or_true]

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
