import OwnerEvm
import WotsEvm

/-!
# Reading calldata the owner builds

The owner calls a verifier with 32-byte words and a signature, as the byte list `toU8 (words ++ sig)`. These lemmas
read that calldata back the way the verifiers' theorems name it: a calldata word (`WotsEvm.cdWord`), and the
one-time verifier's `bytes` argument (`WotsEvm.sigOf`).
-/

namespace Joint

open Jaune Blanc OwnerEvm

theorem toNat_toU8_be (x : Nat) : Bytes.toNat (toU8 (be 32 x)) = x % 2 ^ 256 := by
  rw [← toNat_toB256_of_le (by simp [toU8, be_length]), toB256_toU8_be, toNat_toB256']

theorem toU8_length (l : List Nat) : (toU8 l).length = l.length := List.length_map _

/-- The word at byte `k`, after `k` bytes of anything. -/
theorem cdw_at {sevm : Sevm} {a c : List Nat} {x k : Nat} (hk : a.length = k)
    (h : sevm.data = toU8 (a ++ (be 32 x ++ c))) : cdw sevm k = x % 2 ^ 256 := by
  unfold cdw
  rw [h, toU8_append, toU8_append, List.sliceD, List.drop_left' (by rw [toU8_length, hk]),
    List.takeD_eq_take (0 : UInt8) (by simp [toU8_length, be_length]),
    List.take_left' (by simp [toU8_length, be_length]),
    toNat_toU8_be]

/-- The verifiers' calldata word is the owner's. -/
theorem cdWord_eq (sevm : Sevm) {k : Nat} (hk : k < 2 ^ 256) : WotsEvm.cdWord sevm k = cdw sevm k := by
  unfold WotsEvm.cdWord
  rw [dataWord_eq, Nat.mod_eq_of_lt hk, toNat_toB256', Nat.mod_eq_of_lt (cdw_lt _ _)]

theorem cdWord_at {sevm : Sevm} {a c : List Nat} {x k : Nat} (hk : a.length = k) (hk' : k < 2 ^ 256)
    (h : sevm.data = toU8 (a ++ (be 32 x ++ c))) : WotsEvm.cdWord sevm k = x % 2 ^ 256 := by
  rw [cdWord_eq sevm hk', cdw_at hk h]

/-- The calldata of the owner's `computeRoot(params, seed, keyIndex, message, bytes)` call, read back. -/
theorem wots_reads {sevm : Sevm} {sel params sd index msg : Nat} {sig : List Nat} (hsig : sig.length < 2 ^ 32)
    (h : sevm.data = toU8 (be 4 sel ++ (be 32 params ++ (be 32 sd ++ (be 32 index ++ (be 32 msg ++
      (be 32 160 ++ (be 32 sig.length ++ sig)))))))) :
    WotsEvm.cdWord sevm 4 = params % 2 ^ 256 ∧ WotsEvm.cdWord sevm 36 = sd % 2 ^ 256 ∧
      WotsEvm.cdWord sevm 68 = index % 2 ^ 256 ∧ WotsEvm.cdWord sevm 100 = msg % 2 ^ 256 ∧
      WotsEvm.sigOf sevm = toU8 sig ∧ sevm.data.length = 196 + sig.length := by
  have hl : ∀ y, (be 32 y).length = 32 := fun y => be_length 32 y
  have h4 : (be 4 sel).length = 4 := be_length 4 sel
  have hr : ∀ (a1 c : List Nat) (y : Nat), a1 ++ (be 32 y ++ c) =
      be 4 sel ++ (be 32 params ++ (be 32 sd ++ (be 32 index ++ (be 32 msg ++ (be 32 160 ++
        (be 32 sig.length ++ sig)))))) →
      sevm.data = toU8 (a1 ++ (be 32 y ++ c)) := fun _ _ _ e => by rw [h, e]
  refine ⟨cdWord_at h4 (by norm_num) h, ?_, ?_, ?_, ?_, ?_⟩
  · exact cdWord_at (a := be 4 sel ++ be 32 params) (x := sd)
      (c := be 32 index ++ (be 32 msg ++ (be 32 160 ++ (be 32 sig.length ++ sig)))) (by simp [h4, hl]) (by norm_num)
      (hr _ _ _ (by simp only [List.append_assoc]))
  · exact cdWord_at (a := be 4 sel ++ be 32 params ++ be 32 sd) (x := index)
      (c := be 32 msg ++ (be 32 160 ++ (be 32 sig.length ++ sig))) (by simp [h4, hl]) (by norm_num)
      (hr _ _ _ (by simp only [List.append_assoc]))
  · exact cdWord_at (a := be 4 sel ++ be 32 params ++ be 32 sd ++ be 32 index) (x := msg)
      (c := be 32 160 ++ (be 32 sig.length ++ sig)) (by simp [h4, hl]) (by norm_num)
      (hr _ _ _ (by simp only [List.append_assoc]))
  · have hoff : WotsEvm.offOf sevm = 160 := by
      unfold WotsEvm.offOf
      rw [cdWord_at (a := be 4 sel ++ be 32 params ++ be 32 sd ++ be 32 index ++ be 32 msg) (x := 160)
        (c := be 32 sig.length ++ sig) (by simp [h4, hl]) (by norm_num) (hr _ _ _ (by simp only [List.append_assoc]))]
      norm_num
    have hlen : WotsEvm.lenOf sevm = sig.length := by
      unfold WotsEvm.lenOf
      rw [hoff, cdWord_at (a := be 4 sel ++ be 32 params ++ be 32 sd ++ be 32 index ++ be 32 msg ++ be 32 160)
        (x := sig.length) (c := sig) (by simp [h4, hl]) (by norm_num) (hr _ _ _ (by simp only [List.append_assoc]))]
      exact Nat.mod_eq_of_lt (by omega)
    unfold WotsEvm.sigOf
    rw [hoff, hlen, h]
    have hpre : (be 4 sel ++ (be 32 params ++ (be 32 sd ++ (be 32 index ++ (be 32 msg ++ (be 32 160 ++
        (be 32 sig.length ++ sig))))))) =
        (be 4 sel ++ be 32 params ++ be 32 sd ++ be 32 index ++ be 32 msg ++ be 32 160 ++ be 32 sig.length) ++ sig :=
      by simp only [List.append_assoc]
    rw [hpre, toU8_append, List.drop_left' (by simp [h4, hl]),
      List.take_of_length_le (by rw [toU8_length])]
  · rw [h, toU8_length]
    simp [h4, hl]
    omega

end Joint
