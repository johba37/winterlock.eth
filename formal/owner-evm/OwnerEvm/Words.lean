import Jaune.Basic
import Mathlib.Data.Nat.Bitwise
import Blanc.CommonProofs.MemImage

/-! # Shifts on Jaune's words, as numbers

`B128` and `B256` are pairs of halves; their shifts are defined half by half. These lemmas give the value of a
shifted word as the shifted number (`>>>`) or the shifted number cut to the word's width (`<<<`). -/

namespace OwnerEvm

open Jaune

theorem testBit_hiLo {h l w : Nat} (hl : l < 2 ^ w) (i : Nat) :
    ((h <<< w) ||| l).testBit i = if i < w then l.testBit i else h.testBit (i - w) := by
  rw [Nat.testBit_or, Nat.testBit_shiftLeft]
  by_cases hi : i < w
  · simp only [hi, ↓reduceIte, ge_iff_le, show ¬ w ≤ i by omega, decide_false, Bool.false_and,
      Bool.false_or]
  · simp only [hi, ↓reduceIte, ge_iff_le, show w ≤ i by omega, decide_true, Bool.true_and]
    rw [Nat.testBit_lt_two_pow (lt_of_lt_of_le hl (Nat.pow_le_pow_right (by omega) (by omega))),
      Bool.or_false]

theorem toNat_toUInt64_of_lt {k : Nat} (hk : k < 2 ^ 64) : k.toUInt64.toNat = k := by
  simpa [Nat.toUInt64] using hk

theorem B128.toNat_shiftRight (x : B128) (k : Nat) : (x >>> k).toNat = x.toNat >>> k := by
  obtain ⟨a, b⟩ := x
  show (B128.shiftRight (a, b) k).toNat = B128.toNat (a, b) >>> k
  apply Nat.eq_of_testBit_eq
  intro i
  have ha := UInt64.toNat_lt a
  have hb := UInt64.toNat_lt b
  simp only [B128.toNat]
  rw [Nat.testBit_shiftRight, testBit_hiLo hb]
  by_cases h0 : k = 0
  · subst h0; simp only [B128.shiftRight, ↓reduceIte, Nat.zero_add]; rw [testBit_hiLo hb]
  by_cases h64 : k < 64
  · simp only [B128.shiftRight, h0, h64, ↓reduceIte]
    rw [testBit_hiLo (UInt64.toNat_lt _), UInt64.toNat_shiftRight, UInt64.toNat_or,
      UInt64.toNat_shiftLeft, UInt64.toNat_shiftRight, toNat_toUInt64_of_lt (by omega),
      toNat_toUInt64_of_lt (by omega), Nat.mod_eq_of_lt h64, Nat.mod_eq_of_lt (by omega : 64 - k < 64)]
    by_cases hi : i < 64
    · simp only [hi, ↓reduceIte]
      rw [Nat.testBit_or, Nat.testBit_mod_two_pow, Nat.testBit_shiftLeft, Nat.testBit_shiftRight]
      by_cases hki : k + i < 64
      · simp [hi, hki, show ¬ (64 - k ≤ i) by omega]
      · rw [Nat.testBit_lt_two_pow (lt_of_lt_of_le hb (Nat.pow_le_pow_right (by omega) (by omega)))]
        simp only [hki, ↓reduceIte, hi, decide_true, ge_iff_le, show 64 - k ≤ i by omega, Bool.true_and,
          Bool.or_false]
        exact congrArg _ (by omega)
    · simp only [hi, ↓reduceIte, show ¬ (k + i < 64) by omega]
      rw [Nat.testBit_shiftRight]
      exact congrArg _ (by omega)
  by_cases h128 : k < 128
  · simp only [B128.shiftRight, h0, h64, h128, ↓reduceIte]
    rw [testBit_hiLo (UInt64.toNat_lt _), UInt64.toNat_shiftRight, toNat_toUInt64_of_lt (by omega),
      Nat.mod_eq_of_lt (by omega : k - 64 < 64)]
    simp only [show ¬ (k + i < 64) by omega, ↓reduceIte]
    by_cases hi : i < 64
    · simp only [hi, ↓reduceIte]; rw [Nat.testBit_shiftRight]; exact congrArg _ (by omega)
    · simp only [hi, ↓reduceIte, UInt64.toNat_zero, Nat.zero_testBit]
      rw [Nat.testBit_lt_two_pow (lt_of_lt_of_le ha (Nat.pow_le_pow_right (by omega) (by omega)))]
  · simp only [B128.shiftRight, h0, h64, h128, ↓reduceIte, show ¬ (k + i < 64) by omega]
    rw [Nat.testBit_lt_two_pow (lt_of_lt_of_le ha (Nat.pow_le_pow_right (by omega) (by omega)))]
    rw [testBit_hiLo (UInt64.toNat_lt _)]
    split <;> simp

theorem B128.toNat_lt (x : B128) : x.toNat < 2 ^ 128 := by
  obtain ⟨a, b⟩ := x
  simp only [B128.toNat]
  have ha := UInt64.toNat_lt a
  have hb := UInt64.toNat_lt b
  apply Nat.or_lt_two_pow
  · rw [Nat.shiftLeft_eq, show (2 : Nat) ^ 128 = 2 ^ 64 * 2 ^ 64 by norm_num]
    exact Nat.mul_lt_mul_of_pos_right ha (by positivity)
  · exact lt_trans hb (by norm_num)

theorem B128.toNat_shiftLeft (x : B128) (k : Nat) : (x <<< k).toNat = (x.toNat <<< k) % 2 ^ 128 := by
  obtain ⟨a, b⟩ := x
  show (B128.shiftLeft (a, b) k).toNat = (B128.toNat (a, b) <<< k) % 2 ^ 128
  apply Nat.eq_of_testBit_eq
  intro i
  have ha := UInt64.toNat_lt a
  have hb := UInt64.toNat_lt b
  have hbi : ∀ j, 64 ≤ j → b.toNat.testBit j = false := fun j hj =>
    Nat.testBit_lt_two_pow (lt_of_lt_of_le hb (Nat.pow_le_pow_right (by omega) hj))
  have hai : ∀ j, 64 ≤ j → a.toNat.testBit j = false := fun j hj =>
    Nat.testBit_lt_two_pow (lt_of_lt_of_le ha (Nat.pow_le_pow_right (by omega) hj))
  simp only [B128.toNat]
  rw [Nat.testBit_mod_two_pow, Nat.testBit_shiftLeft, testBit_hiLo hb]
  by_cases h0 : k = 0
  · subst h0
    simp only [B128.shiftRight, B128.shiftLeft, ↓reduceIte, Nat.sub_zero, ge_iff_le, Nat.zero_le, decide_true,
      Bool.true_and]
    rw [testBit_hiLo hb]
    by_cases hi : i < 128
    · simp [hi]
    · simp only [hi, decide_false, Bool.false_and, show ¬ i < 64 by omega, ↓reduceIte]; exact hai _ (by omega)
  by_cases h64 : k < 64
  · simp only [B128.shiftLeft, h0, h64, ↓reduceIte]
    rw [testBit_hiLo (UInt64.toNat_lt _), UInt64.toNat_shiftLeft, UInt64.toNat_or, UInt64.toNat_shiftLeft,
      UInt64.toNat_shiftRight, toNat_toUInt64_of_lt (by omega), toNat_toUInt64_of_lt (by omega),
      Nat.mod_eq_of_lt h64, Nat.mod_eq_of_lt (by omega : 64 - k < 64)]
    by_cases hi : i < 64
    · simp only [hi, ↓reduceIte, show i < 128 by omega, decide_true, Bool.true_and]
      rw [Nat.testBit_mod_two_pow, Nat.testBit_shiftLeft]
      by_cases hki : k ≤ i
      · simp [hi, hki, show i - k < 64 by omega]
      · simp [hki]
    · simp only [hi, ↓reduceIte]
      rw [Nat.testBit_or, Nat.testBit_mod_two_pow, Nat.testBit_shiftLeft, Nat.testBit_shiftRight]
      by_cases h128 : i < 128
      · by_cases hik : i - k < 64
        · simp [h128, show k ≤ i by omega, hik, show ¬ (k ≤ i - 64) by omega, show 64 - k + (i - 64) = i - k by omega]
        · simp only [h128, decide_true, ge_iff_le, show k ≤ i by omega, Bool.true_and, hik, ↓reduceIte,
            show i - 64 < 64 by omega, show k ≤ i - 64 by omega]
          rw [hbi _ (by omega), Bool.or_false]; exact congrArg _ (by omega)
      · simp only [h128, decide_false, Bool.false_and, show ¬ (i - 64 < 64) by omega, Bool.false_or]
        exact hbi _ (by omega)
  by_cases h128 : k < 128
  · simp only [B128.shiftLeft, h0, h64, h128, ↓reduceIte]
    rw [testBit_hiLo (UInt64.toNat_lt _), UInt64.toNat_shiftLeft, toNat_toUInt64_of_lt (by omega),
      Nat.mod_eq_of_lt (by omega : k - 64 < 64)]
    by_cases hi : i < 64
    · simp [hi, UInt64.toNat_zero, show ¬ (k ≤ i) by omega]
    · simp only [hi, ↓reduceIte]
      rw [Nat.testBit_mod_two_pow, Nat.testBit_shiftLeft]
      by_cases hi128 : i < 128
      · by_cases hki : k ≤ i
        · simp [hi128, hki, show i - 64 < 64 by omega, show k - 64 ≤ i - 64 by omega, show i - k < 64 by omega,
            show i - 64 - (k - 64) = i - k by omega]
        · simp [hki, show ¬ (k - 64 ≤ i - 64) by omega]
      · simp [hi128, show ¬ (i - 64 < 64) by omega]
  · simp only [B128.shiftLeft, h0, h64, h128, ↓reduceIte]
    rw [testBit_hiLo (UInt64.toNat_lt _)]
    by_cases hi : i < 128
    · simp [hi, show ¬ (k ≤ i) by omega]
    · simp [hi]

theorem B128.toNat_or (x y : B128) : (x ||| y).toNat = x.toNat ||| y.toNat := by
  obtain ⟨a, b⟩ := x
  obtain ⟨c, d⟩ := y
  show (B128.or (a, b) (c, d)).toNat = B128.toNat (a, b) ||| B128.toNat (c, d)
  simp only [B128.or, B128.toNat, UInt64.toNat_or, Nat.shiftLeft_or_distrib]
  apply Nat.eq_of_testBit_eq; intro i; simp only [Nat.testBit_or]; cases (a.toNat <<< 64).testBit i <;>
    cases (c.toNat <<< 64).testBit i <;> cases b.toNat.testBit i <;> cases d.toNat.testBit i <;> rfl

theorem B128.toNat_zero' : (0 : B128).toNat = 0 := rfl

theorem B256.toNat_shiftRight (x : B256) (k : Nat) : (x >>> k).toNat = x.toNat >>> k := by
  obtain ⟨a, b⟩ := x
  show (B256.shiftRight (a, b) k).toNat = B256.toNat (a, b) >>> k
  apply Nat.eq_of_testBit_eq
  intro i
  have ha := B128.toNat_lt a
  have hb := B128.toNat_lt b
  simp only [B256.toNat]
  rw [Nat.testBit_shiftRight, testBit_hiLo hb]
  by_cases h0 : k = 0
  · subst h0; simp only [B256.shiftRight, ↓reduceIte, Nat.zero_add]; rw [testBit_hiLo hb]
  by_cases h128 : k < 128
  · simp only [B256.shiftRight, h0, h128, ↓reduceIte]
    rw [testBit_hiLo (B128.toNat_lt _), B128.toNat_shiftRight, B128.toNat_or, B128.toNat_shiftLeft,
      B128.toNat_shiftRight]
    by_cases hi : i < 128
    · simp only [hi, ↓reduceIte]
      rw [Nat.testBit_or, Nat.testBit_mod_two_pow, Nat.testBit_shiftLeft, Nat.testBit_shiftRight]
      by_cases hki : k + i < 128
      · simp [hi, hki, show ¬ (128 - k ≤ i) by omega]
      · rw [Nat.testBit_lt_two_pow (lt_of_lt_of_le hb (Nat.pow_le_pow_right (by omega) (by omega)))]
        simp only [hki, ↓reduceIte, hi, decide_true, ge_iff_le, show 128 - k ≤ i by omega, Bool.true_and,
          Bool.or_false]
        exact congrArg _ (by omega)
    · simp only [hi, ↓reduceIte, show ¬ (k + i < 128) by omega]
      rw [Nat.testBit_shiftRight]
      exact congrArg _ (by omega)
  by_cases h256 : k < 256
  · simp only [B256.shiftRight, h0, h128, h256, ↓reduceIte]
    rw [testBit_hiLo (B128.toNat_lt _), B128.toNat_shiftRight]
    simp only [show ¬ (k + i < 128) by omega, ↓reduceIte]
    by_cases hi : i < 128
    · simp only [hi, ↓reduceIte]; rw [Nat.testBit_shiftRight]; exact congrArg _ (by omega)
    · simp only [hi, ↓reduceIte, B128.toNat_zero', Nat.zero_testBit]
      rw [Nat.testBit_lt_two_pow (lt_of_lt_of_le ha (Nat.pow_le_pow_right (by omega) (by omega)))]
  · simp only [B256.shiftRight, h0, h128, h256, ↓reduceIte, show ¬ (k + i < 128) by omega]
    rw [Nat.testBit_lt_two_pow (lt_of_lt_of_le ha (Nat.pow_le_pow_right (by omega) (by omega)))]
    rw [testBit_hiLo (B128.toNat_lt _)]
    split <;> simp [B128.toNat_zero']

theorem B256.toNat_shiftLeft (x : B256) (k : Nat) : (x <<< k).toNat = (x.toNat <<< k) % 2 ^ 256 := by
  obtain ⟨a, b⟩ := x
  show (B256.shiftLeft (a, b) k).toNat = (B256.toNat (a, b) <<< k) % 2 ^ 256
  apply Nat.eq_of_testBit_eq
  intro i
  have ha := B128.toNat_lt a
  have hb := B128.toNat_lt b
  have hbi : ∀ j, 128 ≤ j → b.toNat.testBit j = false := fun j hj =>
    Nat.testBit_lt_two_pow (lt_of_lt_of_le hb (Nat.pow_le_pow_right (by omega) hj))
  have hai : ∀ j, 128 ≤ j → a.toNat.testBit j = false := fun j hj =>
    Nat.testBit_lt_two_pow (lt_of_lt_of_le ha (Nat.pow_le_pow_right (by omega) hj))
  simp only [B256.toNat]
  rw [Nat.testBit_mod_two_pow, Nat.testBit_shiftLeft, testBit_hiLo hb]
  by_cases h0 : k = 0
  · subst h0
    simp only [B256.shiftLeft, ↓reduceIte, Nat.sub_zero, ge_iff_le, Nat.zero_le, decide_true, Bool.true_and]
    rw [testBit_hiLo hb]
    by_cases hi : i < 256
    · simp [hi]
    · simp only [hi, decide_false, Bool.false_and, show ¬ i < 128 by omega, ↓reduceIte]; exact hai _ (by omega)
  by_cases h128 : k < 128
  · simp only [B256.shiftLeft, h0, h128, ↓reduceIte]
    rw [testBit_hiLo (B128.toNat_lt _), B128.toNat_shiftLeft, B128.toNat_or, B128.toNat_shiftLeft,
      B128.toNat_shiftRight]
    by_cases hi : i < 128
    · simp only [hi, ↓reduceIte, show i < 256 by omega, decide_true, Bool.true_and]
      rw [Nat.testBit_mod_two_pow, Nat.testBit_shiftLeft]
      by_cases hki : k ≤ i
      · simp [hi, hki, show i - k < 128 by omega]
      · simp [hki]
    · simp only [hi, ↓reduceIte]
      rw [Nat.testBit_or, Nat.testBit_mod_two_pow, Nat.testBit_shiftLeft, Nat.testBit_shiftRight]
      by_cases h256 : i < 256
      · by_cases hik : i - k < 128
        · simp [h256, show k ≤ i by omega, hik, show ¬ (k ≤ i - 128) by omega,
            show 128 - k + (i - 128) = i - k by omega]
        · simp only [h256, decide_true, ge_iff_le, show k ≤ i by omega, Bool.true_and, hik, ↓reduceIte,
            show i - 128 < 128 by omega, show k ≤ i - 128 by omega]
          rw [hbi _ (by omega), Bool.or_false]; exact congrArg _ (by omega)
      · simp only [h256, decide_false, Bool.false_and, show ¬ (i - 128 < 128) by omega, Bool.false_or]
        exact hbi _ (by omega)
  by_cases h256 : k < 256
  · simp only [B256.shiftLeft, h0, h128, h256, ↓reduceIte]
    rw [testBit_hiLo (B128.toNat_lt _), B128.toNat_shiftLeft]
    by_cases hi : i < 128
    · simp [hi, B128.toNat_zero', show ¬ (k ≤ i) by omega]
    · simp only [hi, ↓reduceIte]
      rw [Nat.testBit_mod_two_pow, Nat.testBit_shiftLeft]
      by_cases hi256 : i < 256
      · by_cases hki : k ≤ i
        · simp [hi256, hki, show i - 128 < 128 by omega, show k - 128 ≤ i - 128 by omega,
            show i - k < 128 by omega, show i - 128 - (k - 128) = i - k by omega]
        · simp [hki, show ¬ (k - 128 ≤ i - 128) by omega]
      · simp [hi256, show ¬ (i - 128 < 128) by omega]
  · simp only [B256.shiftLeft, h0, h128, h256, ↓reduceIte]
    rw [testBit_hiLo (B128.toNat_lt _)]
    by_cases hi : i < 256
    · simp [hi, B128.toNat_zero', show ¬ (k ≤ i) by omega]
    · simp [hi, B128.toNat_zero']

/-! ## Signed comparison -/

theorem UInt64.highBit_eq (x : UInt64) : x.highBit = x.toNat.testBit 63 := by
  unfold UInt64.highBit
  have hc : (0x8000000000000000 : UInt64).toNat = 2 ^ 63 := rfl
  have key : (x &&& 0x8000000000000000).toNat = (x.toNat.testBit 63).toNat * 2 ^ 63 := by
    rw [UInt64.toNat_and, hc, Nat.and_two_pow]
  cases h : x.toNat.testBit 63
  · have : x &&& 0x8000000000000000 = 0 := UInt64.toNat_inj.mp (by rw [key, h]; rfl)
    simp [this]
  · have : x &&& 0x8000000000000000 ≠ 0 := fun e => by
      have := congrArg UInt64.toNat e; rw [key, h] at this; simp at this
    simp [this]

theorem testBit_iff_le {n i : Nat} (hn : n < 2 ^ (i + 1)) : n.testBit i = true ↔ 2 ^ i ≤ n := by
  have hp : 0 < 2 ^ i := Nat.two_pow_pos i
  have h2 : 2 ^ (i + 1) = 2 ^ i * 2 := Nat.pow_succ 2 i
  have hq : n / 2 ^ i < 2 := (Nat.div_lt_iff_lt_mul hp).mpr (by rw [Nat.mul_comm]; omega)
  have hd := Nat.div_add_mod n (2 ^ i)
  have hr := Nat.mod_lt n hp
  have ht := Nat.testBit_two_pow_mul_add (n / 2 ^ i) hr i
  rw [hd, if_neg (Nat.lt_irrefl i), Nat.sub_self] at ht
  rw [ht]
  rcases Nat.le_one_iff_eq_zero_or_eq_one.mp (Nat.lt_succ_iff.mp hq) with h | h
  · rw [h]
    simp only [Nat.zero_testBit, Bool.false_eq_true, false_iff, not_le]
    exact (Nat.div_eq_zero_iff_lt hp).mp h
  · rw [h]
    simp only [Nat.testBit_zero, Nat.mod_self, true_iff]
    have := (Nat.le_div_iff_mul_le hp).mp (show 1 ≤ n / 2 ^ i by rw [h])
    simpa using this

theorem B256.highBit_iff (x : B256) : x.highBit = true ↔ 2 ^ 255 ≤ x.toNat := by
  have hx : x.toNat.testBit 255 = x.1.1.toNat.testBit 63 := by
    simp only [B256.toNat]
    rw [testBit_hiLo (B128.toNat_lt x.2)]
    simp only [show ¬ (255 < 128) by omega, ↓reduceIte, B128.toNat]
    rw [testBit_hiLo (UInt64.toNat_lt x.1.2)]
    simp
  show UInt64.highBit x.1.1 = true ↔ _
  rw [UInt64.highBit_eq, ← hx, testBit_iff_le (B256.toNat_lt _)]

theorem B256.max_shiftRight_one : (B256.max >>> 1).toNat = 2 ^ 255 - 1 := by
  rw [B256.toNat_shiftRight, show B256.max.toNat = 2 ^ 256 - 1 from rfl]
  rw [Nat.shiftRight_eq_div_pow]; norm_num

theorem B256.and_low_toNat (x : B256) : (x &&& (B256.max >>> 1)).toNat = x.toNat % 2 ^ 255 := by
  rw [Blanc.B256.toNat_and, B256.max_shiftRight_one, Nat.and_two_pow_sub_one_eq_mod]

/-- Signed less-than against a nonnegative right operand: a negative left operand is less, a nonnegative one
compares by value. -/
theorem B256.slt_iff {x y : B256} (hy : y.toNat < 2 ^ 255) :
    B256.Slt x y ↔ (2 ^ 255 ≤ x.toNat ∨ x.toNat < y.toNat) := by
  have hyb : y.highBit = false := by
    cases h : y.highBit
    · rfl
    · exact absurd ((B256.highBit_iff y).mp h) (by omega)
  unfold B256.Slt
  simp only [hyb, B256.lt_iff_toNat_lt_toNat, B256.and_low_toNat]
  by_cases hx : 2 ^ 255 ≤ x.toNat
  · have : x.highBit = true := (B256.highBit_iff x).mpr hx
    simp only [this, Bool.false_lt_true, true_or, true_iff]
    exact Or.inl hx
  · have : x.highBit = false := by
      cases h : x.highBit
      · rfl
      · exact absurd ((B256.highBit_iff x).mp h) hx
    simp only [this, hx, false_or]
    rw [Nat.mod_eq_of_lt (by omega), Nat.mod_eq_of_lt hy]
    simp

/-! ## Comparison results and addition -/

theorem B256.toNat_add_mod (x y : B256) : (x + y).toNat = (x.toNat + y.toNat) % 2 ^ 256 := B256.toNat_add x y

theorem B256.sltCheck_eq_zero {x y : B256} (h : B256.sltCheck x y = 0) : ¬ B256.Slt x y := by
  unfold B256.sltCheck at h
  split_ifs at h with hs
  · exact absurd h (by decide)
  · exact hs

theorem B256.sltCheck_ne_zero {x y : B256} (h : B256.sltCheck x y ≠ 0) : B256.Slt x y := by
  unfold B256.sltCheck at h
  split_ifs at h with hs
  · exact hs
  · exact absurd rfl h

end OwnerEvm
