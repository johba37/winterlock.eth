import WotsEvm.Inv
import WotsEvm.Lemmas
import WotsEvm.Digits

/-!
# The chains (entry 6, pc `0x1dd`) and their steps (entry 5, pc `0x254`)

One iteration of the chain loop from `Inv6 i`, for `i < 48`, picks chain `i`'s digit (or the dummy digit), loads
its start value and runs the step loop from `Inv5 i (aEff i)`, which ends back at the chain head with `Inv6 (i + 1)`.
At `i = 48` it hashes the leaf and enters the climb with `Inv7 0`.
-/

namespace WotsEvm

open Jaune Blanc Blanc.Lift Blanc.Lift.WotsVerifierD6 Wots

section Helpers

/-- Bits that do not overlap add. -/
theorem or_eq_add_of {a b k : Nat} (ha : 2 ^ k ∣ a) (hb : b < 2 ^ k) : a ||| b = a + b := by
  obtain ⟨c, rfl⟩ := ha
  exact (Nat.two_pow_add_eq_or_of_lt hb c).symm

/-- The tweak's fields as a sum, for field values that fit. -/
theorem tweak_eq {s t k c j : Nat} (ht : t < 256) (hk : k < 2 ^ 64) (hc : c < 256) (hj : j < 256) :
    tweak s t k c j = s * 2 ^ 128 + t * 2 ^ 120 + k * 2 ^ 56 + c * 2 ^ 48 + j * 2 ^ 40 := by
  unfold tweak
  simp only [Nat.shiftLeft_eq]
  rw [or_eq_add_of (a := s * 2 ^ 128) (b := t * 2 ^ 120) (k := 128) (by omega) (by omega),
    or_eq_add_of (a := s * 2 ^ 128 + t * 2 ^ 120) (b := k * 2 ^ 56) (k := 120) (by omega) (by omega),
    or_eq_add_of (a := s * 2 ^ 128 + t * 2 ^ 120 + k * 2 ^ 56) (b := c * 2 ^ 48) (k := 56) (by omega) (by omega),
    or_eq_add_of (a := s * 2 ^ 128 + t * 2 ^ 120 + k * 2 ^ 56 + c * 2 ^ 48) (b := j * 2 ^ 40) (k := 48)
      (by omega) (by omega)]

/-- One more step of a chain is one more `chainStep` at the end. -/
theorem chain_succ (H : Hashes) (p : Params) (s k i : Nat) :
    ∀ (n a x : Nat), chain H p s k i a x (n + 1) = chainStep H p s k i (a + n) (chain H p s k i a x n) := by
  intro n
  induction n with
  | zero => intro a x; rfl
  | succ n ih =>
    intro a x
    show chain H p s k i (a + 1) (chainStep H p s k i a x) (n + 1) = _
    rw [ih, show a + 1 + n = a + (n + 1) by omega]
    rfl

theorem chain_zero (H : Hashes) (p : Params) (s k i a x : Nat) : chain H p s k i a x 0 = x := rfl

/-- A word written into an image reads back. -/
theorem slice_write_self (img : Bytes) (n : Nat) (v : B256) :
    (Bytes.writeAt img n v.toBytes).sliceD n 32 0 = v.toBytes := by
  have h := Bytes.sliceD_writeAt img v.toBytes n
  rwa [B256.length_toBytes] at h

theorem or_or_shiftLeft' {a b c d k : Nat} (hb : b < 2 ^ k) (hd : d < 2 ^ k) :
    ((a <<< k ||| b) ||| (c <<< k ||| d)) = ((a ||| c) <<< k) ||| (b ||| d) := by
  apply Nat.eq_of_testBit_eq
  intro i
  simp only [Nat.testBit_or, Nat.testBit_shiftLeft]
  by_cases hi : k ≤ i
  · have hpow : (2 : Nat) ^ k ≤ 2 ^ i := Nat.pow_le_pow_right (by omega) hi
    rw [Nat.testBit_lt_two_pow (Nat.lt_of_lt_of_le hb hpow), Nat.testBit_lt_two_pow (Nat.lt_of_lt_of_le hd hpow)]
    simp only [ge_iff_le, hi, decide_true, Bool.true_and, Bool.or_false, Bool.or_self]
  · simp only [ge_iff_le, hi, decide_false, Bool.false_and, Bool.false_or]

/-- `B256.toNat` preserves bitwise `or` (Blanc proves it in a module this one does not import). -/
theorem b256_toNat_or (x y : B256) : (x ||| y).toNat = x.toNat ||| y.toNat := by
  show ((x.1 ||| y.1).toNat <<< 128) ||| (x.2 ||| y.2).toNat = _
  rw [B128.toNat_or, B128.toNat_or]
  exact (or_or_shiftLeft' (WotsEvm.B128.toNat_lt x.2) (WotsEvm.B128.toNat_lt y.2)).symm

theorem wf_read {M : Mem} (h : Mem.Wf M) (i n : Nat) : Mem.Wf (M.read i n).2 := Mem.Wf.extend h i n

theorem reads_read {M : Mem} {img : Bytes} (h : Mem.Reads M img) (i n : Nat) : Mem.Reads (M.read i n).2 img := h

/-- The two words a chain step hashes. -/
theorem hw_two {img : Bytes} {s w0 w1 : Nat}
    (h0 : img.sliceD s 32 0 = (Nat.toB256 w0).toBytes) (h1 : img.sliceD (s + 32) 32 0 = (Nat.toB256 w1).toBytes) :
    ∀ j (h : j < [w0, w1].length), img.sliceD (s + 32 * j) 32 0 = (Nat.toB256 [w0, w1][j]).toBytes := by
  intro j h
  match j, h with
  | 0, _ => exact h0
  | 1, _ => exact h1

variable {sevm : Sevm}

theorem endOf_eq (i : Nat) :
    endOf sevm i = chain Hk p6 (seedOf sevm) (kiOf sevm) i (aEff sevm i) (startOf sevm i) (15 - aEff sevm i) := rfl

theorem base_eq (hc : Checked sevm) : baseOf sevm = seedOf sevm * 2 ^ 128 + kiOf sevm * 2 ^ 56 := by
  have hk := hc.ki_lt
  unfold baseOf
  simp only [Nat.shiftLeft_eq]
  exact or_eq_add_of (k := 120) (by omega) (by omega)

theorem twOf_eq (hc : Checked sevm) {i j : Nat} (hi : i < 256) (hj : j < 256) :
    twOf sevm i j = seedOf sevm * 2 ^ 128 + kiOf sevm * 2 ^ 56 + i * 2 ^ 48 + j * 2 ^ 40 := by
  unfold twOf
  rw [tweak_eq (t := typeChain) (by decide) hc.ki_lt hi hj, show typeChain = 0 from rfl]
  omega

theorem twOf_toNat (hc : Checked sevm) {i j : Nat} (hi : i < 256) (hj : j < 256) :
    (Nat.toB256 (twOf sevm i j)).toNat = seedOf sevm * 2 ^ 128 + kiOf sevm * 2 ^ 56 + i * 2 ^ 48 + j * 2 ^ 40 := by
  have hs := hc.seed_lt
  have hk := hc.ki_lt
  rw [twOf_eq hc hi hj, B256.toNat_toB256_of_lt (by omega)]

/-- The code's `ti = or(base, shl(48, i))` is the tweak of step 0. -/
theorem w_ti (hc : Checked sevm) {i : Nat} (hi : i < 256) :
    (Nat.toB256 (baseOf sevm) ||| Nat.toB256 i <<< (Bytes.toB256 [48]).toNat) = Nat.toB256 (twOf sevm i 0) := by
  apply B256.toNat_inj
  have hs := hc.seed_lt
  have hk := hc.ki_lt
  have n48 : (Bytes.toB256 [48]).toNat = 48 := by decide
  rw [b256_toNat_or, B256.toNat_shiftLeft, n48, twOf_toNat hc hi (show 0 < 256 by decide), base_eq hc,
    B256.toNat_toB256_of_lt (show seedOf sevm * 2 ^ 128 + kiOf sevm * 2 ^ 56 < 2 ^ 256 by omega),
    B256.toNat_toB256_of_lt (show i < 2 ^ 256 by omega), Nat.shiftLeft_eq,
    Nat.mod_eq_of_lt (show i * 2 ^ 48 < 2 ^ 256 by omega)]
  refine (or_eq_add_of (k := 56) ?_ ?_).trans ?_ <;> omega

/-- The code's `tEnd = or(ti, shl(40, 15))` is the tweak of step 15. -/
theorem w_tEnd (hc : Checked sevm) {i : Nat} (hi : i < 256) :
    (Nat.toB256 (twOf sevm i 0) ||| Bytes.toB256 [15, 0, 0, 0, 0, 0]) = Nat.toB256 (twOf sevm i 15) := by
  apply B256.toNat_inj
  have n : (Bytes.toB256 [15, 0, 0, 0, 0, 0]).toNat = 15 * 2 ^ 40 := by decide
  rw [b256_toNat_or, n, twOf_toNat hc hi (show 0 < 256 by decide), twOf_toNat hc hi (show 15 < 256 by decide)]
  refine (or_eq_add_of (k := 48) ?_ ?_).trans ?_ <;> omega

/-- The code's first `t = or(ti, shl(40, a))` is the tweak of step `a`. -/
theorem w_t (hc : Checked sevm) {i a : Nat} (hi : i < 256) (ha : a < 256) :
    (Nat.toB256 (twOf sevm i 0) ||| Nat.toB256 a <<< (Bytes.toB256 [40]).toNat) = Nat.toB256 (twOf sevm i a) := by
  apply B256.toNat_inj
  have n40 : (Bytes.toB256 [40]).toNat = 40 := by decide
  rw [b256_toNat_or, B256.toNat_shiftLeft, n40, twOf_toNat hc hi (show 0 < 256 by decide), twOf_toNat hc hi ha,
    B256.toNat_toB256_of_lt (show a < 2 ^ 256 by omega), Nat.shiftLeft_eq,
    Nat.mod_eq_of_lt (show a * 2 ^ 40 < 2 ^ 256 by omega)]
  refine (or_eq_add_of (k := 48) ?_ ?_).trans ?_ <;> omega

/-- The code's `t := add(t, 0x10000000000)` moves the tweak one step on. -/
theorem w_step (hc : Checked sevm) {i j : Nat} (hi : i < 256) (hj : j + 1 < 256) :
    Nat.toB256 (twOf sevm i j) + Bytes.toB256 [1, 0, 0, 0, 0, 0] = Nat.toB256 (twOf sevm i (j + 1)) := by
  rw [show Bytes.toB256 [1, 0, 0, 0, 0, 0] = Nat.toB256 (2 ^ 40) by decide, Nat.toB256_add_toB256,
    twOf_eq hc hi (by omega), twOf_eq hc hi hj]
  exact congrArg Nat.toB256 (by omega)

/-- The code's `lt(t, tEnd)` compares the steps. -/
theorem tw_lt_iff (hc : Checked sevm) {i j k : Nat} (hi : i < 256) (hj : j < 256) (hk : k < 256) :
    Nat.toB256 (twOf sevm i j) < Nat.toB256 (twOf sevm i k) ↔ j < k := by
  rw [B256.lt_iff_toNat_lt_toNat, twOf_toNat hc hi hj, twOf_toNat hc hi hk]
  constructor <;> intro h <;> omega

theorem aEff_le {i : Nat} (hi : i < 48) : aEff sevm i ≤ 15 := by
  unfold aEff
  split_ifs
  · rw [digit_eq hi]
    exact Nat.le_of_lt_succ (Nat.mod_lt _ (by norm_num))
  all_goals omega

/-- The code's digit `and(shr(sub(252, shl(2, i)), d), 15)` is `aEff` when the digest is accepted. -/
theorem w_digit {i : Nat} (hi : i < 48) (hA : acceptedOf sevm = true) :
    (Nat.toB256 (dgOf sevm) >>> (Bytes.toB256 [252] - Nat.toB256 i <<< (Bytes.toB256 [2]).toNat).toNat &&&
      Bytes.toB256 [15]) = Nat.toB256 (aEff sevm i) := by
  apply B256.toNat_inj
  have n2 : (Bytes.toB256 [2]).toNat = 2 := by decide
  have n252 : (Bytes.toB256 [252]).toNat = 252 := by decide
  have n15 : (Bytes.toB256 [15]).toNat = 2 ^ 4 - 1 := by decide
  have hdg := dgOf_lt (sevm := sevm)
  have hsh : (Nat.toB256 i <<< (Bytes.toB256 [2]).toNat).toNat = 4 * i := by
    rw [n2, B256.toNat_shiftLeft, B256.toNat_toB256_of_lt (by omega), Nat.shiftLeft_eq]
    omega
  have hsub : (Bytes.toB256 [252] - Nat.toB256 i <<< (Bytes.toB256 [2]).toNat).toNat = 252 - 4 * i := by
    rw [B256.toNat_sub_eq_of_le _ _ (B256.le_iff_toNat_le_toNat.mpr (by rw [hsh, n252]; omega)), hsh, n252]
  have ha : aEff sevm i = dgOf sevm / 2 ^ (252 - 4 * i) % 16 := by
    unfold aEff
    rw [ite_eq_left hA, digit_eq hi]
  have hm : dgOf sevm / 2 ^ (252 - 4 * i) % 16 < 16 := Nat.mod_lt _ (by norm_num)
  rw [Blanc.B256.toNat_and, B256.toNat_shiftRight, hsub, n15, B256.toNat_toB256_of_lt hdg, ha,
    B256.toNat_toB256_of_lt (by omega), Nat.shiftRight_eq_div_pow, Nat.and_two_pow_sub_one_eq_mod]

/-- The code's dummy digit `add(mul(lt(i, 28), 15), mul(eq(i, 28), 11))` is `aEff` when the digest is not
accepted. -/
theorem w_dummy {i : Nat} (hi : i < 48) (hA : acceptedOf sevm = false) :
    B256.ltCheck (Nat.toB256 i) (Bytes.toB256 [28]) * Bytes.toB256 [15] +
      B256.eqCheck (Nat.toB256 i) (Bytes.toB256 [28]) * Bytes.toB256 [11] = Nat.toB256 (aEff sevm i) := by
  have hA' : ¬ (acceptedOf sevm = true) := by rw [hA]; decide
  have hlt28 : Nat.toB256 i < Bytes.toB256 [28] ↔ i < 28 := by
    rw [B256.lt_iff_toNat_lt_toNat, B256.toNat_toB256_of_lt (by omega),
      show (Bytes.toB256 [28]).toNat = 28 by decide]
  have heq28 : Nat.toB256 i = Bytes.toB256 [28] ↔ i = 28 := by
    rw [show Bytes.toB256 [28] = Nat.toB256 28 by decide]
    constructor
    · intro h
      have h' := congrArg B256.toNat h
      rwa [B256.toNat_toB256_of_lt (by omega), B256.toNat_toB256_of_lt (by omega)] at h'
    · rintro rfl
      rfl
  unfold aEff B256.ltCheck B256.eqCheck
  rw [ite_eq_right hA']
  by_cases h1 : i < 28
  · rw [ite_eq_left (hlt28.mpr h1), ite_eq_right (fun h => by have := heq28.mp h; omega), ite_eq_left h1]
    decide
  · rw [ite_eq_right (fun h => h1 (hlt28.mp h)), ite_eq_right h1]
    by_cases h2 : i = 28
    · rw [ite_eq_left (heq28.mpr h2), ite_eq_left h2]
      decide
    · rw [ite_eq_right (fun h => h2 (heq28.mp h)), ite_eq_right h2]
      decide

/-- The code's public-key tweak `or(base, shl(120, 1))`. -/
theorem w_pk (hc : Checked sevm) :
    (Nat.toB256 (baseOf sevm) ||| Bytes.toB256 [1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]) =
      Nat.toB256 (tweak (seedOf sevm) typePk (kiOf sevm) 0 0) := by
  have hs := hc.seed_lt
  have hk := hc.ki_lt
  have ht : @Eq Nat (tweak (seedOf sevm) typePk (kiOf sevm) 0 0)
      (seedOf sevm * 2 ^ 128 + 2 ^ 120 + kiOf sevm * 2 ^ 56) := by
    rw [tweak_eq (by decide) hk (by decide) (by decide), show typePk = 1 from rfl]
    omega
  rw [ht]
  apply B256.toNat_inj
  have n : (Bytes.toB256 [1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]).toNat = 2 ^ 120 := by decide
  have hb : baseOf sevm < 2 ^ 256 := by rw [base_eq hc]; omega
  rw [b256_toNat_or, n, B256.toNat_toB256_of_lt hb, B256.toNat_toB256_of_lt (by omega)]
  unfold baseOf
  rw [Nat.or_assoc, Nat.or_comm (kiOf sevm <<< 56), Nat.shiftLeft_eq, Nat.shiftLeft_eq,
    or_eq_add_of (a := 2 ^ 120) (b := kiOf sevm * 2 ^ 56) (k := 120) (by omega) (by omega),
    or_eq_add_of (a := seedOf sevm * 2 ^ 128) (b := 2 ^ 120 + kiOf sevm * 2 ^ 56) (k := 128) (by omega) (by omega)]
  omega

/-- The code's `div(pathLength, 24)` is the number of levels. -/
theorem w_levels (hc : Checked sevm) :
    Nat.toB256 (lenOf sevm - 1176) / Bytes.toB256 [24] = Nat.toB256 (nLOf sevm) := by
  apply B256.toNat_inj
  have hl := hc.len_lt
  rw [B256.toNat_div (by decide), B256.toNat_toB256_of_lt (by omega), show (Bytes.toB256 [24]).toNat = 24 by decide,
    B256.toNat_toB256_of_lt (by unfold nLOf; omega)]
  rfl

end Helpers

theorem inner_step {sevm : Sevm} {b d : Devm} {i j : Nat} {r : Seg} (hc : Checked sevm) (hI : Inv5 sevm b i j d)
    (run : SFunc.RunCut prog sevm [5, 6, 3] d t_0254_c5 r) :
    Seg.LoopPost 5 (fun d => ∃ j, Inv5 sevm b i j d) (fun r => ∃ d', r = .at 6 d' ∧ Inv6 sevm b (i + 1) d') r := by
  obtain ⟨hi, hja, hj, M, img, G, hM, hR, hE, hV, rfl⟩ := hI
  unfold t_0254_c5 at run
  winv at run
  rcases ric_branch run with ⟨hz, _, run⟩ | ⟨hnz, _, run⟩
  · -- `t < tEnd`: one step of the chain
    have hlt : j < 15 := (tw_lt_iff hc (by omega) (by omega) (by omega)).mp
      (B256.ltCheck_ne_zero_iff.mp (B256.eqCheck_eq_zero_iff.mp hz))
    unfold t_025d_c5 at run
    winv at run
    obtain ⟨G', rfl⟩ := ric_jumpCut (by decide) run
    have c0 : (Bytes.toB256 []).toNat = 0 := by decide
    have c32 : (Bytes.toB256 [32]).toNat = 32 := by decide
    have c64 : (Bytes.toB256 [64]).toNat = 64 := by decide
    have hM1 := Mem.Wf.write hM 0 (Nat.toB256 (twOf sevm i j)).toBytes
    have hR1 := Mem.Reads.write hM hR 0 (Nat.toB256 (twOf sevm i j)).toBytes
    have h0 : (Bytes.writeAt img 0 (Nat.toB256 (twOf sevm i j)).toBytes).sliceD 0 32 0 =
        (Nat.toB256 (twOf sevm i j)).toBytes := slice_write_self img 0 _
    have h1 : (Bytes.writeAt img 0 (Nat.toB256 (twOf sevm i j)).toBytes).sliceD (0 + 32) 32 0 =
        (Nat.toB256 (chain Hk p6 (seedOf sevm) (kiOf sevm) i (aEff sevm i) (startOf sevm i)
          (j - aEff sevm i))).toBytes := by
      rw [Bytes.readWord_writeAt_of_disjoint img (0 + 32) 0 _ (Or.inr (by omega))]
      exact hV
    have hh : ((M.write 0 (Nat.toB256 (twOf sevm i j)).toBytes).read 0 64).1.keccak &&& maskD6 =
        Nat.toB256 (chainStep Hk p6 (seedOf sevm) (kiOf sevm) i j
          (chain Hk p6 (seedOf sevm) (kiOf sevm) i (aEff sevm i) (startOf sevm i) (j - aEff sevm i))) :=
      hash_mask hR1 0 _ (hw_two h0 h1)
    have hstep : chain Hk p6 (seedOf sevm) (kiOf sevm) i (aEff sevm i) (startOf sevm i) (j + 1 - aEff sevm i) =
        chainStep Hk p6 (seedOf sevm) (kiOf sevm) i j
          (chain Hk p6 (seedOf sevm) (kiOf sevm) i (aEff sevm i) (startOf sevm i) (j - aEff sevm i)) := by
      rw [show j + 1 - aEff sevm i = (j - aEff sevm i) + 1 by omega, chain_succ,
        show aEff sevm i + (j - aEff sevm i) = j by omega]
    rw [← hstep] at hh
    rw [c0, c32, c64, w_step hc (by omega) (by omega), hh]
    have hW : Mem.Wf (((M.write 0 (Nat.toB256 (twOf sevm i j)).toBytes).read 0 64).2.write 32
        (Nat.toB256 (chain Hk p6 (seedOf sevm) (kiOf sevm) i (aEff sevm i) (startOf sevm i)
          (j + 1 - aEff sevm i))).toBytes) :=
      Mem.Wf.write (wf_read hM1 0 64) 32 _
    have hRd : Mem.Reads (((M.write 0 (Nat.toB256 (twOf sevm i j)).toBytes).read 0 64).2.write 32
        (Nat.toB256 (chain Hk p6 (seedOf sevm) (kiOf sevm) i (aEff sevm i) (startOf sevm i)
          (j + 1 - aEff sevm i))).toBytes)
        (Bytes.writeAt (Bytes.writeAt img 0 (Nat.toB256 (twOf sevm i j)).toBytes) 32
          (Nat.toB256 (chain Hk p6 (seedOf sevm) (kiOf sevm) i (aEff sevm i) (startOf sevm i)
            (j + 1 - aEff sevm i))).toBytes) :=
      Mem.Reads.write (wf_read hM1 0 64) (reads_read hR1 0 64) 32 _
    have hEnds : EndsIn sevm (Bytes.writeAt (Bytes.writeAt img 0 (Nat.toB256 (twOf sevm i j)).toBytes) 32
          (Nat.toB256 (chain Hk p6 (seedOf sevm) (kiOf sevm) i (aEff sevm i) (startOf sevm i)
            (j + 1 - aEff sevm i))).toBytes) i := by
      intro k hk
      rw [Bytes.readWord_writeAt_of_disjoint _ (160 + 32 * k) 32 _ (Or.inr (by omega)),
        Bytes.readWord_writeAt_of_disjoint img (160 + 32 * k) 0 _ (Or.inr (by omega))]
      exact hE k hk
    exact ⟨j + 1, hi, by omega, by omega, _, _, G', hW, hRd, hEnds, slice_write_self _ 32 _, rfl⟩
  · -- `t = tEnd`: the chain is done; store its end and go to the next chain
    have hj15 : j = 15 := by
      have h := B256.ltCheck_eq_zero_iff.mp (B256.eqCheck_ne_zero_iff.mp hnz)
      rw [tw_lt_iff hc (by omega) (by omega) (by omega)] at h
      omega
    subst hj15
    unfold t_0298_c5 at run
    winv at run
    obtain ⟨G', rfl⟩ := ric_jumpCut (by decide) run
    have c32 : (Bytes.toB256 [32]).toNat = 32 := by decide
    rw [← endOf_eq] at hV
    have hv : Bytes.toB256 (M.read 32 32).1 = Nat.toB256 (endOf sevm i) := by
      rw [hR.read 32 32, hV, B256.toB256_toBytes]
    have haddr : (Bytes.toB256 [160] + Nat.toB256 i <<< (Bytes.toB256 [5]).toNat).toNat = 160 + 32 * i := by
      have n5 : (Bytes.toB256 [5]).toNat = 5 := by decide
      have n160 : (Bytes.toB256 [160]).toNat = 160 := by decide
      rw [B256.toNat_add_mod, B256.toNat_shiftLeft, n5, n160, B256.toNat_toB256_of_lt (show i < 2 ^ 256 by omega),
        Nat.shiftLeft_eq]
      omega
    have e_i : Nat.toB256 i + Bytes.toB256 [1] = Nat.toB256 (i + 1) := by
      rw [show Bytes.toB256 [1] = Nat.toB256 1 by decide, Nat.toB256_add_toB256]
    have hEnds : EndsIn sevm (Bytes.writeAt img (160 + 32 * i) (Nat.toB256 (endOf sevm i)).toBytes) (i + 1) := by
      intro k hk
      rcases Nat.lt_succ_iff_lt_or_eq.mp hk with hk | rfl
      · rw [Bytes.readWord_writeAt_of_disjoint img (160 + 32 * k) (160 + 32 * i) _ (Or.inl (by omega))]
        exact hE k hk
      · exact slice_write_self img _ _
    rw [c32, hv, haddr, e_i]
    have hW : Mem.Wf ((M.read 32 32).2.write (160 + 32 * i) (Nat.toB256 (endOf sevm i)).toBytes) :=
      Mem.Wf.write (wf_read hM 32 32) _ _
    have hRd : Mem.Reads ((M.read 32 32).2.write (160 + 32 * i) (Nat.toB256 (endOf sevm i)).toBytes)
        (Bytes.writeAt img (160 + 32 * i) (Nat.toB256 (endOf sevm i)).toBytes) :=
      Mem.Reads.write (wf_read hM 32 32) (reads_read hR 32 32) _ _
    exact ⟨_, rfl, by omega, _, _, G', hW, hRd, hEnds, rfl⟩

theorem inner_ok {sevm : Sevm} {b : Devm} (hc : Checked sevm) : InnerOK sevm b :=
  fun i j d r hI run =>
    SFunc.RunCutP.loop (k := 5) (C := [6, 3]) prog_5 (by decide) (fun d => ∃ j, Inv5 sevm b i j d)
      (fun r => ∃ d', r = .at 6 d' ∧ Inv6 sevm b (i + 1) d')
      (fun _ ⟨_, hI⟩ _ run => inner_step hc hI run) d r ⟨j, hI⟩ run

/-- The join (entry 1, pc `0x20a`): with chain `i`'s digit on the stack, load the start value and run the step loop,
which ends at the chain head with `Inv6 (i + 1)`. -/
theorem join_step {sevm : Sevm} {b : Devm} {i : Nat} {M : Mem} {img : Bytes} {G : Nat} {r : Seg}
    (hc : Checked sevm) (hinner : InnerOK sevm b) (hi : i < 48) (hM : Mem.Wf M) (hR : Mem.Reads M img)
    (hE : EndsIn sevm img i)
    (run : SFunc.RunCut prog sevm [6, 3]
      (St b (Nat.toB256 (aEff sevm i) :: Nat.toB256 (1 - hitOf sevm) :: Nat.toB256 i :: Nat.toB256 (hitOf sevm) ::
        Nat.toB256 (dgOf sevm) :: tailOf sevm) M G) t_020a_c1 r) :
    Seg.LoopPost 6 (fun d => ∃ i, Inv6 sevm b i d) (Final sevm) r := by
  have ha := aEff_le (sevm := sevm) hi
  unfold t_020a_c1 at run
  winv 30 at run
  have c32 : (Bytes.toB256 [32]).toNat = 32 := by decide
  have e_addr : Nat.toB256 (offOf sevm) + Bytes.toB256 [24] * (Nat.toB256 i + Bytes.toB256 [1]) + Bytes.toB256 [36] =
      Nat.toB256 (offOf sevm + 36 + 24 * (i + 1)) := by
    rw [show Bytes.toB256 [24] = Nat.toB256 24 by decide, show Bytes.toB256 [1] = Nat.toB256 1 by decide,
      show Bytes.toB256 [36] = Nat.toB256 36 by decide, Nat.toB256_add_toB256 i 1, Nat.toB256_mul_toB256,
      Nat.toB256_add_toB256, Nat.toB256_add_toB256]
    exact congrArg Nat.toB256 (by omega)
  have hv : Sevm.dataWord sevm (Nat.toB256 (offOf sevm + 36 + 24 * (i + 1))) &&& maskD6 =
      Nat.toB256 (startOf sevm i) :=
    cd_value hc (by have := hc.len_ge; omega)
  rw [w_ti hc (by omega), w_tEnd hc (by omega), w_t hc (by omega) (by omega), c32, e_addr, hv, t_0254_c1_eq] at run
  have hW : Mem.Wf (M.write 32 (Nat.toB256 (startOf sevm i)).toBytes) := Mem.Wf.write hM 32 _
  have hRd : Mem.Reads (M.write 32 (Nat.toB256 (startOf sevm i)).toBytes)
      (Bytes.writeAt img 32 (Nat.toB256 (startOf sevm i)).toBytes) := Mem.Reads.write hM hR 32 _
  have hEnds : EndsIn sevm (Bytes.writeAt img 32 (Nat.toB256 (startOf sevm i)).toBytes) i := by
    intro k hk
    rw [Bytes.readWord_writeAt_of_disjoint img (160 + 32 * k) 32 _ (Or.inr (by omega))]
    exact hE k hk
  have hSl : (Bytes.writeAt img 32 (Nat.toB256 (startOf sevm i)).toBytes).sliceD 32 32 0 =
      (Nat.toB256 (chain Hk p6 (seedOf sevm) (kiOf sevm) i (aEff sevm i) (startOf sevm i)
        (aEff sevm i - aEff sevm i))).toBytes := by
    rw [Nat.sub_self, chain_zero]
    exact slice_write_self img 32 _
  obtain ⟨d', rfl, h6⟩ := hinner i (aEff sevm i) _ r ⟨hi, le_refl _, ha, _, _, _, hW, hRd, hEnds, hSl, rfl⟩ run
  exact ⟨i + 1, h6⟩

theorem chain_step {sevm : Sevm} {b d : Devm} {i : Nat} {r : Seg} (hc : Checked sevm)
    (hclimb : ClimbOK sevm b) (hinner : InnerOK sevm b) (hI : Inv6 sevm b i d)
    (run : SFunc.RunCut prog sevm [6, 3] d t_01dd_c6 r) :
    Seg.LoopPost 6 (fun d => ∃ i, Inv6 sevm b i d) (Final sevm) r := by
  obtain ⟨hi, M, img, G, hM, hR, hE, rfl⟩ := hI
  have n48 : (Bytes.toB256 [48]).toNat = 48 := by decide
  unfold t_01dd_c6 at run
  winv at run
  rcases ric_branch run with ⟨hz, _, run⟩ | ⟨hnz, _, run⟩
  · have hlt : i < 48 := by
      have h := B256.ltCheck_ne_zero_iff.mp (B256.eqCheck_eq_zero_iff.mp hz)
      rwa [B256.lt_iff_toNat_lt_toNat, B256.toNat_toB256_of_lt (by omega), n48] at h
    unfold t_01e7_c6 at run
    winv at run
    rcases ric_branchTo (by decide) prog_1 run with ⟨hz2, _, run⟩ | ⟨hnz2, _, run⟩
    · -- not accepted: the dummy digit
      have hA : acceptedOf sevm = false := by
        have h := B256.eqCheck_eq_zero_iff.mp hz2
        cases hA : acceptedOf sevm
        · rfl
        · exfalso
          apply h
          unfold hitOf
          rw [hA]
          decide
      unfold t_01f9_c6 at run
      winv 13 at run
      rw [w_dummy hlt hA] at run
      exact join_step hc hinner hlt hM hR hE run
    · -- accepted: the message digit
      have hA : acceptedOf sevm = true := by
        have h := B256.eqCheck_ne_zero_iff.mp hnz2
        cases hA : acceptedOf sevm
        · exfalso
          unfold hitOf at h
          rw [hA] at h
          exact absurd h (by decide)
        · rfl
      rw [w_digit hlt hA] at run
      exact join_step hc hinner hlt hM hR hE run
  · -- `i = 48`: hash the leaf and enter the climb
    have h48 : i = 48 := by
      have h := B256.ltCheck_eq_zero_iff.mp (B256.eqCheck_ne_zero_iff.mp hnz)
      rw [B256.lt_iff_toNat_lt_toNat, B256.toNat_toB256_of_lt (by omega), n48] at h
      omega
    subst h48
    unfold t_02b1_c6 at run
    winv 23 at run
    have c128 : (Bytes.toB256 [128]).toNat = 128 := by decide
    have c1568 : (Bytes.toB256 [6, 32]).toNat = 32 * 49 := by decide
    rw [c128, c1568, w_pk hc, t_02fd_c6_eq] at run
    have hR1 := Mem.Reads.write hM hR 128 (Nat.toB256 (tweak (seedOf sevm) typePk (kiOf sevm) 0 0)).toBytes
    have hw : ∀ j (h : j < (tweak (seedOf sevm) typePk (kiOf sevm) 0 0 :: (List.range 48).map (endOf sevm)).length),
        (Bytes.writeAt img 128 (Nat.toB256 (tweak (seedOf sevm) typePk (kiOf sevm) 0 0)).toBytes).sliceD
            (128 + 32 * j) 32 0 =
          (Nat.toB256 (tweak (seedOf sevm) typePk (kiOf sevm) 0 0 :: (List.range 48).map (endOf sevm))[j]).toBytes := by
      intro j h
      rcases j with _ | j
      · rw [List.getElem_cons_zero]
        exact slice_write_self img 128 _
      · have hj : j < 48 := by
          rw [List.length_cons, List.length_map, List.length_range] at h
          omega
        rw [List.getElem_cons_succ, List.getElem_map, List.getElem_range,
          Bytes.readWord_writeAt_of_disjoint img (128 + 32 * (j + 1)) 128 _ (Or.inr (by omega)),
          show 128 + 32 * (j + 1) = 160 + 32 * j by omega]
        exact hE j hj
    have hh := hash_mask hR1 128 _ hw
    have hlen : (tweak (seedOf sevm) typePk (kiOf sevm) 0 0 :: (List.range 48).map (endOf sevm)).length = 49 := by
      rw [List.length_cons, List.length_map, List.length_range]
    have hnode : nodeAt sevm 0 =
        p6.trunc (p6.hash Hk (tweak (seedOf sevm) typePk (kiOf sevm) 0 0 :: (List.range 48).map (endOf sevm))) := rfl
    rw [hlen, ← hnode] at hh
    rw [hh, show Bytes.toB256 [] = Nat.toB256 0 by decide, w_levels hc] at run
    have hW : Mem.Wf ((M.write 128 (Nat.toB256 (tweak (seedOf sevm) typePk (kiOf sevm) 0 0)).toBytes).read 128
        (32 * 49)).2 := wf_read (Mem.Wf.write hM 128 _) 128 (32 * 49)
    obtain ⟨post, rfl, hout⟩ := hclimb 0 _ r ⟨Nat.zero_le _, _, _, hW, rfl⟩ run
    exact ⟨post, rfl, hout⟩

theorem chain_ok {sevm : Sevm} {b : Devm} (hc : Checked sevm) (hclimb : ClimbOK sevm b)
    (hinner : InnerOK sevm b) : ChainOK sevm b :=
  fun i d r hI run =>
    SFunc.RunCutP.loop (k := 6) (C := [3]) prog_6 (by decide) (fun d => ∃ i, Inv6 sevm b i d) (Final sevm)
      (fun _ ⟨_, hI⟩ _ run => chain_step hc hclimb hinner hI run) d r ⟨i, hI⟩ run

end WotsEvm
