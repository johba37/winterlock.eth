import WotsEvm.LiveInv
import WotsEvm.Lemmas
import WotsEvm.Digits

/-!
# Exact gas: the digit sum (entry 1, pc `0x1b5`)

One iteration below 48 adds digit `i` in 89 gas (`digit_iter`). At 48 the loop's last head test and its exit, 68 gas,
compute `hit` and the digit word `ddOf` and enter the chain loop (`ChainX`).
-/

namespace WotsEvm

open Jaune Blanc Blanc.Lift Blanc.Lift.WotsVerifierD6 Wots

section Words

variable {sevm : Sevm}

theorem ld_succ (i : Nat) : Nat.toB256 i + Bytes.toB256 [1] = Nat.toB256 (i + 1) := by
  rw [show Bytes.toB256 [1] = Nat.toB256 1 by decide, Nat.toB256_add_toB256]

theorem ld_sum {i : Nat} (hlt : i < 48) : Nat.toB256 (dsumOf sevm i) +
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

theorem ld_more {i : Nat} (hlt : i < 48) : ((Nat.toB256 i <? Bytes.toB256 [48]) =? 0) = 0 := by
  apply B256.eqCheck_eq_zero_iff.mpr
  apply B256.ltCheck_ne_zero_iff.mpr
  rw [B256.lt_iff_toNat_lt_toNat, B256.toNat_toB256_of_lt (by omega), show (Bytes.toB256 [48]).toNat = 48 by decide]
  exact hlt

theorem ld_hit : (Bytes.toB256 [1, 175] =? Nat.toB256 (dsumOf sevm 48)) = Nat.toB256 (hitOf sevm) := by
  have hds := dsum_le (sevm := sevm) (i := 48) (le_refl _)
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

theorem ld_dd : Bytes.toB256 [255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 176, 0, 0, 0, 0,
      0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] * (Nat.toB256 (hitOf sevm) =? 0) +
    Nat.toB256 (hitOf sevm) * Nat.toB256 (dgOf sevm) = Nat.toB256 (ddOf sevm) := by
  rw [show Bytes.toB256 [255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 176, 0, 0, 0, 0,
    0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] = Nat.toB256 missWord by decide]
  unfold hitOf ddOf
  by_cases h : acceptedOf sevm = true
  · simp only [h, ↓reduceIte]
    rw [show (Nat.toB256 1 =? 0) = Nat.toB256 0 by decide, Nat.toB256_mul_toB256, Nat.toB256_mul_toB256,
      Nat.toB256_add_toB256, Nat.mul_zero, Nat.zero_add, Nat.one_mul]
  · simp only [h, Bool.false_eq_true, ↓reduceIte]
    rw [show (Nat.toB256 0 =? 0) = Nat.toB256 1 by decide, Nat.toB256_mul_toB256, Nat.toB256_mul_toB256,
      Nat.toB256_add_toB256, Nat.mul_one, Nat.zero_mul, Nat.add_zero]

end Words

/-- **One iteration**, below 48: digit `i` added, 89 gas. -/
theorem digit_iter {sevm : Sevm} {b : Devm} {i : Nat} {M : Mem} {G : Nat} (hR : Ready sevm) (hi : i < 48) :
    SFunc.RunExactCut prog sevm [1]
      (St b (Nat.toB256 i :: Nat.toB256 (dsumOf sevm i) :: Nat.toB256 (dgOf sevm) :: tailOf sevm) M (G + 89))
      t_01b5_c1
      (.at 1 (St b (Nat.toB256 (i + 1) :: Nat.toB256 (dsumOf sevm (i + 1)) :: Nat.toB256 (dgOf sevm) :: tailOf sevm)
        M G)) := by
  have h0 := hR.push0
  have hsh := hR.shifts
  have hT : (tailOf sevm).length = 5 := rfl
  unfold t_01b5_c1
  cwalk
  refine rxc_branch_zeroOf (ld_more hi) ?_
  unfold t_01bf_c1
  cwalk
  rw [ld_sum hi, ld_succ]
  refine rxc_jumpCut ?_
  decide

/-- **The digit sum's contract**, given the chain loop's. -/
theorem digit_x {sevm : Sevm} {b : Devm} (hR : Ready sevm) (hchain : ChainX sevm b) : DigitX sevm b := by
  intro g i0 d hJ
  have hi0 := hJ.1
  refine SFunc.RunExactCut.iterate (fs := prog) (sevm := sevm) (C := []) (k := 1) prog_1 (by decide)
    (fun m d => JDigit sevm b g (i0 + m) d) (48 - i0) (FinalX sevm g) ?_ ?_ d hJ
  · intro m hm d hJ
    obtain ⟨-, M, hM, hs, rfl⟩ := hJ
    have hlt : i0 + m < 48 := by omega
    refine ⟨_, ?_, ⟨by omega, M, hM, hs, rfl⟩⟩
    rw [show g + digitGas sevm (i0 + m) = (g + digitGas sevm (i0 + m + 1)) + 89 by
      unfold digitGas gDigit; omega]
    exact digit_iter hR hlt
  · intro d hJ
    obtain ⟨-, M, hM, hs, rfl⟩ := hJ
    have h0 := hR.push0
    have hsh := hR.shifts
    have hT : (tailOf sevm).length = 5 := rfl
    rw [show i0 + (48 - i0) = 48 by omega]
    obtain ⟨r, hrun, hfin⟩ := hchain g 0
      (St b (Nat.toB256 0 :: Nat.toB256 (hitOf sevm) :: Nat.toB256 (ddOf sevm) :: tailOf sevm) M
        (g + chainGas sevm 0))
      ⟨by omega, M, M.data.toList, hM, hs, Mem.reads_data M, fun j hj => absurd hj (by omega), rfl⟩
    refine ⟨r, ?_, ?_, hfin⟩
    · rw [show g + digitGas sevm 48 = (g + chainGas sevm 0) + 68 by unfold digitGas gDigitExit; omega]
      unfold t_01b5_c1
      cwalk
      refine rxc_branch_succ (by decide) ?_
      unfold t_01d9_c1
      cwalk 14
      rw [ld_hit, ld_dd, show (0 : B256) = Nat.toB256 0 by decide, t_0209_c1_eq]
      exact hrun
    · rintro d' rfl
      obtain ⟨post, h, -⟩ := hfin
      cases h

end WotsEvm
