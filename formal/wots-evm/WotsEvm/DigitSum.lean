import WotsEvm.Inv
import WotsEvm.Lemmas
import WotsEvm.Digits

/-!
# The digit sum (entry 1, pc `0x1b5`)

One iteration from `InvDigit i`, for `i < 48`, adds digit `i` (back to the head with `InvDigit (i + 1)`). At `i = 48`
it compares the sum with 431 and enters the chain loop with `InvChain 0`.
-/

namespace WotsEvm

open Jaune Blanc Blanc.Lift Blanc.Lift.WotsVerifierD6 Wots

theorem digit_step {sevm : Sevm} {b d : Devm} {i : Nat} {r : Seg} (_hc : Checked sevm)
    (hchain : ChainOK sevm b) (hI : InvDigit sevm b i d) (run : SFunc.RunCut prog sevm [1] d t_01b5_c1 r) :
    Seg.LoopPost 1 (fun d => ∃ i, InvDigit sevm b i d) (Final sevm) r := by
  obtain ⟨hi, M, G, hM, rfl⟩ := hI
  have n48 : (Bytes.toB256 [48]).toNat = 48 := by decide
  unfold t_01b5_c1 at run
  winv at run
  rcases ric_branch run with ⟨hz, _, run⟩ | ⟨hnz, _, run⟩
  · -- `i < 48`: add digit `i` and go round
    have hlt : i < 48 := by
      have h := B256.ltCheck_ne_zero_iff.mp (B256.eqCheck_eq_zero_iff.mp hz)
      rwa [B256.lt_iff_toNat_lt_toNat, B256.toNat_toB256_of_lt (by omega), n48] at h
    unfold t_01bf_c1 at run
    winv at run
    obtain ⟨G', rfl⟩ := ric_jumpCut (by decide) run
    have e_i : Nat.toB256 i + Bytes.toB256 [1] = Nat.toB256 (i + 1) := by
      rw [show Bytes.toB256 [1] = Nat.toB256 1 by decide, Nat.toB256_add_toB256]
    have e_s : Nat.toB256 (dsumOf sevm i) +
        (Nat.toB256 (dgOf sevm) >>> (Bytes.toB256 [252] - Nat.toB256 i <<< (Bytes.toB256 [2]).toNat).toNat &&&
          Bytes.toB256 [15]) = Nat.toB256 (dsumOf sevm (i + 1)) := by
      apply B256.toNat_inj
      have n2 : (Bytes.toB256 [2]).toNat = 2 := by decide
      have n252 : (Bytes.toB256 [252]).toNat = 252 := by decide
      have n15 : (Bytes.toB256 [15]).toNat = 2 ^ 4 - 1 := by decide
      have hdg := dgOf_lt (sevm := sevm)
      have hds := dsum_le (sevm := sevm) (i := i) (by omega)
      have hds1 := dsum_le (sevm := sevm) (i := i + 1) (by omega)
      have hsh : (Nat.toB256 i <<< (Bytes.toB256 [2]).toNat).toNat = 4 * i := by
        rw [n2, B256.toNat_shiftLeft, B256.toNat_toB256_of_lt (by omega), Nat.shiftLeft_eq]
        omega
      have hsub : (Bytes.toB256 [252] - Nat.toB256 i <<< (Bytes.toB256 [2]).toNat).toNat = 252 - 4 * i := by
        rw [B256.toNat_sub_eq_of_le _ _ (B256.le_iff_toNat_le_toNat.mpr (by rw [hsh, n252]; omega)), hsh, n252]
      have hm : dgOf sevm / 2 ^ (252 - 4 * i) % 2 ^ 4 < 16 := Nat.mod_lt _ (by norm_num)
      rw [B256.toNat_add_mod, Blanc.B256.toNat_and, B256.toNat_shiftRight, hsub, n15,
        B256.toNat_toB256_of_lt hdg, B256.toNat_toB256_of_lt (by omega), B256.toNat_toB256_of_lt (by omega),
        dsum_succ hlt, Nat.shiftRight_eq_div_pow, Nat.and_two_pow_sub_one_eq_mod, Nat.mod_eq_of_lt (by omega)]
    rw [e_i, e_s]
    exact ⟨i + 1, hlt, M, G', hM, rfl⟩
  · -- `i = 48`: compare the sum with 431 and enter the chain loop
    have h48 : i = 48 := by
      have h := B256.ltCheck_eq_zero_iff.mp (B256.eqCheck_ne_zero_iff.mp hnz)
      rw [B256.lt_iff_toNat_lt_toNat, B256.toNat_toB256_of_lt (by omega), n48] at h
      omega
    subst h48
    unfold t_01d9_c1 at run
    winv 14 at run
    have hds := dsum_le (sevm := sevm) (i := 48) (le_refl _)
    have ehit : (Bytes.toB256 [1, 175] =? Nat.toB256 (dsumOf sevm 48)) = Nat.toB256 (hitOf sevm) := by
      unfold hitOf
      by_cases h : acceptedOf sevm = true
      · simp only [h, ↓reduceIte]
        rw [acceptedOf_iff.mp h]
        decide
      · simp only [h, Bool.false_eq_true, ↓reduceIte]
        have hne : Bytes.toB256 [1, 175] ≠ Nat.toB256 (dsumOf sevm 48) := by
          intro heq
          have e := congrArg B256.toNat heq
          rw [B256.toNat_toB256_of_lt (by omega), show (Bytes.toB256 [1, 175]).toNat = 431 by decide] at e
          exact h (acceptedOf_iff.mpr e.symm)
        rw [B256.eqCheck_eq_zero_iff.mpr hne]
        decide
    -- the digits the chains start from, chosen without a branch
    have emiss : Bytes.toB256 [255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 176, 0, 0, 0, 0,
        0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] = Nat.toB256 missWord := by decide
    have edd : Bytes.toB256 [255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 176, 0, 0, 0, 0,
          0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] * (Nat.toB256 (hitOf sevm) =? 0) +
        Nat.toB256 (hitOf sevm) * Nat.toB256 (dgOf sevm) = Nat.toB256 (ddOf sevm) := by
      rw [emiss]
      unfold hitOf ddOf
      by_cases h : acceptedOf sevm = true
      · simp only [h, ↓reduceIte]
        rw [show (Nat.toB256 1 =? 0) = Nat.toB256 0 by decide, Nat.toB256_mul_toB256, Nat.toB256_mul_toB256,
          Nat.toB256_add_toB256, Nat.mul_zero, Nat.zero_add, Nat.one_mul]
      · simp only [h, Bool.false_eq_true, ↓reduceIte]
        rw [show (Nat.toB256 0 =? 0) = Nat.toB256 1 by decide, Nat.toB256_mul_toB256, Nat.toB256_mul_toB256,
          Nat.toB256_add_toB256, Nat.mul_one, Nat.zero_mul, Nat.add_zero]
    rw [ehit, edd, show Bytes.toB256 [] = Nat.toB256 0 by decide, t_0209_c1_eq] at run
    obtain ⟨post, rfl, hout⟩ := hchain 0 _ r
      ⟨by omega, M, M.data.toList, _, hM, Mem.reads_data M, fun j hj => absurd hj (by omega), rfl⟩ run
    exact ⟨post, rfl, hout⟩

theorem digit_ok {sevm : Sevm} {b : Devm} (hc : Checked sevm) (hchain : ChainOK sevm b) : DigitOK sevm b :=
  fun i d r hI run =>
    SFunc.RunCutP.loop (k := 1) (C := []) prog_1 (by decide) (fun d => ∃ i, InvDigit sevm b i d) (Final sevm)
      (fun _ ⟨_, hI⟩ _ run => digit_step hc hchain hI run) d r ⟨i, hI⟩ run

end WotsEvm
