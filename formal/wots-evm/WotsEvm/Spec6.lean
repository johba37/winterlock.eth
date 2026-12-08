import WotsEvm.Lemmas

/-!
# The specification's value at D6

`spec_value`: on a call that passed the checks, `sharedComputeRoot` with keccak256 returns `resultOf`.
`sharedComputeRoot_hk`: any `Hashes` with the same keccak256 gives the same result, since D6 hashes with keccak256
only.
-/

namespace WotsEvm

open Jaune Blanc Wots

theorem params_split (x : Nat) (hx : x < 2 ^ 256) :
    x &&& (2 ^ 256 - 1 - 0xff000000) = x / 2 ^ 32 * 2 ^ 32 + x % 2 ^ 24 := by
  have hm : (2 : Nat) ^ 256 - 1 - 0xff000000 = (2 ^ 224 - 1) <<< 32 ||| (2 ^ 24 - 1) := by decide
  have hlt : x % 2 ^ 24 < 2 ^ 32 := Nat.lt_of_lt_of_le (Nat.mod_lt _ (by positivity)) (by norm_num)
  have hr : x / 2 ^ 32 * 2 ^ 32 + x % 2 ^ 24 = (x >>> 32) <<< 32 ||| x % 2 ^ 24 := by
    rw [← Nat.shiftLeft_add_eq_or_of_lt hlt, Nat.shiftLeft_eq, Nat.shiftRight_eq_div_pow]
  rw [hm, hr]
  apply Nat.eq_of_testBit_eq
  intro i
  rw [Nat.testBit_and, Nat.testBit_or, Nat.testBit_or, Nat.testBit_shiftLeft, Nat.testBit_shiftLeft,
    Nat.testBit_two_pow_sub_one, Nat.testBit_two_pow_sub_one, Nat.testBit_shiftRight,
    Nat.testBit_mod_two_pow]
  by_cases h1 : i < 24
  · simp [h1, show ¬ (32 ≤ i) by omega]
  by_cases h2 : i < 32
  · simp [h1, show ¬ (32 ≤ i) by omega]
  rw [show 32 + (i - 32) = i by omega]
  by_cases h3 : i < 256
  · simp [h1, show 32 ≤ i by omega, show i - 32 < 224 by omega]
  · rw [Nat.testBit_lt_two_pow (lt_of_lt_of_le hx (Nat.pow_le_pow_right (by omega) (by omega)))]
    simp

theorem decode_p6 {sevm : Sevm} (hc : Checked sevm) : decodeParams (cdWord sevm 4) = some p6 := by
  have hx : cdWord sevm 4 < 2 ^ 256 := B256.toNat_lt _
  have h := hc.params
  rw [params_split _ hx] at h
  have h1 : cdWord sevm 4 % 2 ^ 8 = 24 := by omega
  have h2 : cdWord sevm 4 / 2 ^ 8 % 2 ^ 8 = 4 := by omega
  have h3 : cdWord sevm 4 / 2 ^ 16 % 2 ^ 8 = 0 := by omega
  have h4 : cdWord sevm 4 / 2 ^ 32 % 2 ^ 32 = 431 := by omega
  have h5 : cdWord sevm 4 < 2 ^ 64 := by omega
  unfold decodeParams
  rw [h1, h2, h3, h4]
  exact ite_eq_left ⟨h5, by decide, by decide⟩

/-! ## The specification at D6 -/

theorem valueAt_take {bs : List UInt8} {m off : Nat} (h : off + 24 ≤ m) :
    valueAt p6 (bs.take m) off = valueAt p6 bs off := by
  unfold valueAt
  rw [show p6.n = 24 from rfl, List.drop_take, List.take_take, Nat.min_eq_left (by omega)]

theorem valueAt_drop {bs : List UInt8} {m off : Nat} :
    valueAt p6 (bs.drop m) off = valueAt p6 bs (m + off) := by
  unfold valueAt
  rw [List.drop_drop]

theorem codeword_p6 (d : Nat) : codeword p6 d = messageDigits p6 d := by
  unfold codeword
  rw [show checksumDigits p6 (messageDigits p6 d) = [] from rfl, List.append_nil]

theorem spec_value {sevm : Sevm} (hc : Checked sevm) :
    sharedComputeRoot Hk (cdWord sevm 4) (seedOf sevm) (kiOf sevm) (msgOf sevm) (sigOf sevm) =
      .word (resultOf sevm) := by
  have hdec := decode_p6 hc
  have hlen : (sigOf sevm).length = lenOf sevm := by
    unfold sigOf; rw [List.length_take, List.length_drop]; have := hc.len_in; omega
  have hsb : p6.sigBytes = 1176 := rfl
  have hn : p6.n = 24 := rfl
  have hch : p6.chains = 48 := rfl
  have hge := hc.len_ge
  have hki := hc.ki_lt
  have hpw := hc.path_whole
  unfold sharedComputeRoot computeRoot
  rw [hdec]
  dsimp only
  rw [hsb]
  rw [ite_eq_right (show ¬ ((sigOf sevm).length < 1176) by rw [hlen]; omega)]
  rw [ite_eq_right (show ¬ (2 ^ 64 ≤ kiOf sevm ∨ (List.take 1176 (sigOf sevm)).length ≠ 1176 ∨
      (List.drop 1176 (sigOf sevm)).length % p6.n ≠ 0) by
    rw [List.length_take, List.length_drop, hlen, hn]; omega)]
  rw [valueAt_take (bs := sigOf sevm) (m := 1176) (off := 0) (by omega),
    show digest Hk p6 (seedOf sevm) (kiOf sevm) (msgOf sevm) (valueAt p6 (sigOf sevm) 0) = dgOf sevm from rfl,
    show accepted p6 (dgOf sevm) = acceptedOf sevm from rfl]
  unfold resultOf
  cases hacc : acceptedOf sevm
  · rfl
  · rw [ite_eq_left rfl, Bool.not_true, ite_eq_right Bool.false_ne_true]
    refine congrArg Result.word ?_
    unfold nodeAt
    have hsl : (sibsOf sevm).length ≤ nLOf sevm := by
      unfold sibsOf; rw [List.length_map, List.length_range]
    rw [List.take_of_length_le hsl]
    refine congrArg₂ (climb Hk p6 (seedOf sevm) (kiOf sevm) 0) ?_ ?_
    · unfold leafOf
      refine congrArg (leaf Hk p6 (seedOf sevm) (kiOf sevm)) ?_
      rw [hch]
      apply List.map_congr_left
      intro i hi
      rw [List.mem_range] at hi
      unfold endOf startOf aEff digitsOf
      rw [hacc, ite_eq_left rfl, codeword_p6, hn,
        valueAt_take (bs := sigOf sevm) (m := 1176) (off := 24 * (i + 1)) (by omega)]
    · rw [List.length_drop, hlen]
      unfold sibsOf nLOf
      rw [hn]
      apply List.map_congr_left
      intro l _
      exact valueAt_drop

section HashEq

variable {H : Hashes} (hh : p6.hash H = p6.hash Hk)
include hh

theorem digest_H : digest H p6 = digest Hk p6 := by
  funext s k m r; unfold digest; rw [hh]

theorem chainStep_H : chainStep H p6 = chainStep Hk p6 := by
  funext s k i j x; unfold chainStep; rw [hh]

theorem chain_H : chain H p6 = chain Hk p6 := by
  funext s k i j x n
  induction n generalizing j x with
  | zero => rfl
  | succ n ih => simp only [chain]; rw [chainStep_H hh, ih]

theorem chainEnd_H : chainEnd H p6 = chainEnd Hk p6 := by
  funext s k i a x; unfold chainEnd; rw [chain_H hh]

theorem leaf_H : leaf H p6 = leaf Hk p6 := by
  funext s k e; unfold leaf; rw [hh]

theorem node_H : node H p6 = node Hk p6 := by
  funext s l i a b; unfold node; rw [hh]

theorem climb_H : climb H p6 = climb Hk p6 := by
  funext s k l x sibs
  induction sibs generalizing l x with
  | nil => rfl
  | cons sib rest ih => simp only [climb]; rw [node_H hh, ih]

end HashEq

theorem sharedComputeRoot_hk {H : Hashes} (hk : H.keccak256 = keccakWords) {sevm : Sevm} (hc : Checked sevm) :
    sharedComputeRoot H (cdWord sevm 4) (seedOf sevm) (kiOf sevm) (msgOf sevm) (sigOf sevm) =
      sharedComputeRoot Hk (cdWord sevm 4) (seedOf sevm) (kiOf sevm) (msgOf sevm) (sigOf sevm) := by
  have hh : p6.hash H = p6.hash Hk := hk
  have hdec := decode_p6 hc
  unfold sharedComputeRoot computeRoot
  rw [hdec]
  dsimp only
  rw [digest_H hh, chainEnd_H hh, leaf_H hh, climb_H hh]

end WotsEvm
