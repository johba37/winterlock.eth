import LsfEvm.Xmss

/-!
# The WOTS chains (entry 4, pc `0x2d8`; its step loop, entry 3, pc `0x34b`)

Chain `i` starts at its signature value and is hashed from its digit up to position 3; the end goes to memory at
`0x360 + 16 i`. After 64 chains, the leaf hash over P ‖ address and the 64 ends opens the XMSS loop.
-/

namespace LsfEvm

open Jaune Blanc Blanc.Lift Blanc.Lift.LeanSphincsFVerifier LeanSphincsF

/-! ## The specification side -/

theorem chOf_digit (sevm : Sevm) (i : Nat) :
    chOf sevm i (digit (xOf sevm) i) = val (sigOf sevm) (CHAINS_AT + 16 * i) := by
  unfold chOf
  rw [Nat.sub_self]
  rfl

theorem chOf_succ (sevm : Sevm) {i t : Nat} (h : digit (xOf sevm) i ≤ t) :
    chOf sevm i (t + 1) = th Hk (pOf sevm) CHAIN t i (idxOf sevm) (be 16 (chOf sevm i t)) := by
  unfold chOf
  rw [show t + 1 - digit (xOf sevm) i = (t - digit (xOf sevm) i) + 1 by omega, List.range_succ, List.foldl_append]
  simp only [List.foldl_cons, List.foldl_nil]
  rw [show digit (xOf sevm) i + (t - digit (xOf sevm) i) = t by omega]

theorem endOf_eq (sevm : Sevm) (i : Nat) : endOf sevm i = chOf sevm i 3 := rfl

theorem endsOf_succ (sevm : Sevm) (i : Nat) : endsOf sevm (i + 1) = endsOf sevm i ++ be 16 (endOf sevm i) := by
  unfold endsOf
  rw [List.range_succ, List.flatMap_append]
  simp only [List.flatMap_cons, List.flatMap_nil, List.append_nil]

theorem chOf_lt (sevm : Sevm) (hlen : sevm.data.length = 4724) {i : Nat} (hi : i < 64) (t : Nat) :
    chOf sevm i t < 2 ^ 128 := by
  unfold chOf
  apply foldl_th_lt _ (fun _ _ => th_lt _ _ _ _ _ _)
  rw [val_sigOf, val_cdN sevm (by unfold CHAINS_AT; omega)]
  have := toNat_lt' (sevm.data.sliceD (64 + (CHAINS_AT + 16 * i)) 16 0)
  rw [List.sliceD, List.takeD_length, show (256 : Nat) ^ 16 = 2 ^ 128 by norm_num] at this
  exact this

/-- Chain `i`'s start is the high half of the calldata word at 3284 + 16 i. -/
theorem chain_start (sevm : Sevm) (hlen : sevm.data.length = 4724) {i : Nat} (hi : i < 64) :
    val (sigOf sevm) (CHAINS_AT + 16 * i) = cdw sevm (3284 + i * 16) / 2 ^ 128 := by
  rw [val_sigOf, cdw_hi sevm (by omega), show 64 + (CHAINS_AT + 16 * i) = 3284 + i * 16 by unfold CHAINS_AT; omega]

/-- Digit `i` of the codeword, as the code cuts it from the word x ‖ 0: shift right by
248 − 8 (i / 4) + 2 (i % 4) (in the simp set's normal form) and keep two bits. -/
theorem digit_word (x i : Nat) (hi : i < 64) :
    x * 340282366920938463463374607431768211456 /
          2 ^ ((115792089237316195423570985008687907853269984665640564039457584007913129640184 - i * 2 / 8 * 8 +
              i % 4 * 2) %
            115792089237316195423570985008687907853269984665640564039457584007913129639936) %
        115792089237316195423570985008687907853269984665640564039457584007913129639936 % 4 =
      digit x i := by
  have e : (115792089237316195423570985008687907853269984665640564039457584007913129640184 - i * 2 / 8 * 8 +
      i % 4 * 2) % 115792089237316195423570985008687907853269984665640564039457584007913129639936 =
      128 + (8 * (15 - i / 4) + 2 * (i % 4)) := by omega
  rw [e, Nat.mod_mod_of_dvd _ (by norm_num), show (340282366920938463463374607431768211456 : Nat) = 2 ^ 128 by norm_num,
    Nat.pow_add, Nat.mul_comm x, Nat.mul_div_mul_left _ _ (by positivity)]
  unfold digit
  rw [be_getD 16 x (i / 4) (by omega), show 16 - 1 - i / 4 = 15 - i / 4 by omega, Nat.pow_add,
    ← Nat.div_div_eq_div_mul, show (256 : Nat) ^ (15 - i / 4) = 2 ^ (8 * (15 - i / 4)) by rw [Nat.pow_mul]]
  generalize x / 2 ^ (8 * (15 - i / 4)) = y
  have hs : i % 4 < 4 := Nat.mod_lt _ (by norm_num)
  generalize i % 4 = s at hs ⊢
  rcases s with _ | _ | _ | _ | s
  · simp only [Nat.mul_zero, Nat.pow_zero, Nat.div_one]; omega
  · simp only [Nat.zero_add, Nat.mul_one, Nat.pow_one, Nat.reducePow]; omega
  · simp only [Nat.zero_add, Nat.reduceAdd, Nat.reduceMul, Nat.reducePow]; omega
  · simp only [Nat.zero_add, Nat.reduceAdd, Nat.reduceMul, Nat.reducePow]; omega
  · omega

/-- Chain `i`'s start, as the code loads it: the high half of the calldata word at 3284 + 16 i. -/
theorem start_word (sevm : Sevm) (hlen : sevm.data.length = 4724) {i : Nat} (hi : i < 64) :
    cdw sevm (3284 + i * 16) / 340282366920938463463374607431768211456 * 340282366920938463463374607431768211456 =
      chOf sevm i (digit (xOf sevm) i) * 340282366920938463463374607431768211456 := by
  rw [chOf_digit, chain_start sevm hlen hi]
  norm_num

/-- The leaf hash: the word written at 0x340 and the 64 chain ends after it. -/
theorem kec_leaf {M : Mem} {img : Bytes} (hM : Mem.Wf M) (hR : Mem.Reads M img) {E : List Nat}
    (hE : img.sliceD 864 1024 0 = toU8 E) (W : Nat) :
    kec ((M.write 832 (Nat.toB256 W).toBytes).read 832 1056).1 = Hk (be 32 W ++ E) := by
  apply kec_w1 hM hR
  rw [show (1056 : Nat) = 32 + 1024 from rfl, slice_split, slice_write_word, slice_write_after _ _ (by omega),
    show 832 + 32 = 864 from rfl, hE, toU8_append]

theorem nodeOf_zero (sevm : Sevm) : nodeOf sevm 0 = leafOf sevm := rfl

/-! ## The step loop -/

set_option maxHeartbeats 4000000 in
theorem step_step {sevm : Sevm} {b d : Devm} {i t : Nat} {r : Seg} (hlen : sevm.data.length = 4724)
    (hI : InvStep sevm b i t d) (run : SFunc.RunCut prog sevm [3, 4, 2] d t_034b_c3 r) :
    Seg.LoopPost 3 (fun d => ∃ t, InvStep sevm b i t d)
      (fun r => ∃ d', r = .at 4 d' ∧ InvChain sevm b (i + 1) d') r := by
  obtain ⟨hi, hdt, ht, M, img, G, hM, hR, hE, rfl⟩ := hI
  have hidx := idxOf_lt sevm
  have hP := pOf_lt sevm hlen
  have hch := chOf_lt sevm hlen hi t
  have hS := sumOf_le sevm (i + 1)
  have hx : xOf sevm < 2 ^ 128 := th_lt _ _ _ _ _ _
  have hc0 := cdw_lt sevm 0
  unfold baseOf plOf at run
  unfold t_034b_c3 at run
  winv at run
  norm_words at run
  rcases ric_branch run with ⟨hz, _, run⟩ | ⟨hnz, _, run⟩
  · have hlt : t < 3 := by
      by_contra h
      simp only [h, ↓reduceIte] at hz
      exact absurd hz (by decide)
    unfold t_0355_c3 at run
    winv at run
    norm_words at run
    rw [kec15 hM, hash_hi _ (chOf sevm i (t + 1))] at run
    · obtain ⟨G', rfl⟩ := ric_jumpCut (by decide) run
      refine ⟨t + 1, hi, by omega, by omega, _, _, G', Mem.Wf.extend ((hM.write _ _).write _ _) 0 48,
        reads_read ((hR.write hM _ _).write (hM.write _ _) _ _) 0 48, ?_, rfl⟩
      rw [slice_write_after _ _ (by omega), slice_write_after _ _ (by omega)]
      exact hE
    rw [chOf_succ sevm hdt]
    unfold th
    congr 2
    rw [← be16_addrN CHAIN t i (idxOf sevm) (by unfold CHAIN; omega),
      ← be32_pair (pOf sevm) _ (addrN_lt CHAIN t _ _ (by unfold CHAIN; omega)), be32_take16]
    refine congrArg₂ (· ++ ·) (congrArg (be 32) ?_) (congrArg (be 16) ?_)
    · simp only [addrN, bsw3, CHAIN, Nat.reducePow]
      omega
    · norm_num
      omega
  · have h3 : t = 3 := by
      by_contra h
      simp only [show t < 3 by omega, ↓reduceIte] at hnz
      exact hnz (by decide)
    subst h3
    unfold t_039e_c3 at run
    winv at run
    norm_words at run
    rw [show 1 + i = i + 1 from Nat.add_comm 1 i] at run
    obtain ⟨G', rfl⟩ := ric_jumpCut (by decide) run
    refine ⟨_, rfl, by omega, _, _, _, G', hM.write _ _, hR.write hM _ _, ?_, rfl⟩
    have hch3 := chOf_lt sevm hlen hi 3
    rw [show 16 * (i + 1) = 16 * i + 16 by omega, slice_split, slice_write_before _ _ (by omega), hE,
      show 864 + 16 * i = i * 16 + 864 by omega, slice_write_word_prefix _ _ _ _ (by omega), be32_take16,
      endsOf_succ, endOf_eq, toU8_append]
    refine congrArg (toU8 (endsOf sevm i) ++ ·) (congrArg toU8 (congrArg (be 16) ?_))
    omega

theorem step_ok {sevm : Sevm} {b : Devm} (hlen : sevm.data.length = 4724) : StepOK sevm b :=
  fun i t d r hI run =>
    SFunc.RunCutP.loop (k := 3) (C := [4, 2]) prog_3 (by decide) (fun d => ∃ t, InvStep sevm b i t d)
      (fun r => ∃ d', r = .at 4 d' ∧ InvChain sevm b (i + 1) d')
      (fun _ ⟨_, hI⟩ _ run => step_step hlen hI run) d r ⟨t, hI⟩ run

set_option maxHeartbeats 4000000 in
theorem chain_step {sevm : Sevm} {b d : Devm} {i : Nat} {r : Seg} (hlen : sevm.data.length = 4724)
    (hI : InvChain sevm b i d) (run : SFunc.RunCut prog sevm [4, 2] d t_02d8_c4 r) :
    Seg.LoopPost 4 (fun d => ∃ i, InvChain sevm b i d) (Final sevm) r := by
  obtain ⟨hi, J1, M, img, G, hM, hR, hE, rfl⟩ := hI
  have hidx := idxOf_lt sevm
  have hP := pOf_lt sevm hlen
  have hS := sumOf_le sevm i
  have hx : xOf sevm < 2 ^ 128 := th_lt _ _ _ _ _ _
  have hc0 := cdw_lt sevm 0
  have hcs := cdw_lt sevm (3284 + i * 16)
  unfold baseOf plOf at run
  unfold t_02d8_c4 at run
  winv at run
  norm_words at run
  rcases ric_branch run with ⟨hz, _, run⟩ | ⟨hnz, _, run⟩
  · have hlt : i < 64 := by
      by_contra h
      simp only [h, ↓reduceIte] at hz
      exact absurd hz (by decide)
    unfold t_02e2_c4 at run
    winv 34 at run
    norm_words at run
    rw [digit_word _ _ hlt, start_word sevm hlen hlt, ← sumOf_succ, t_034b_c4_eq] at run
    obtain ⟨d', rfl, hC⟩ := step_ok hlen i (digit (xOf sevm) i) _ r
      ⟨hlt, le_refl _, by have := digit_lt (xOf sevm) i; omega, M, img, _, hM, hR, hE, rfl⟩ run
    exact ⟨i + 1, hC⟩
  · have h64 : i = 64 := by
      by_contra h
      simp only [show i < 64 by omega, ↓reduceIte] at hnz
      exact hnz (by decide)
    subst h64
    unfold t_03b1_c4 at run
    winv 16 at run
    norm_words at run
    rw [kec_leaf hM hR hE, hash_hi _ (nodeOf sevm 0), t_03f0_c4_eq] at run
    · exact loopPost_of_final sevm
        (xmss_ok hlen 0 _ r ⟨by omega, _, _, _, _, Mem.Wf.extend (hM.write _ _) 832 1056, rfl⟩ run)
    rw [nodeOf_zero]
    unfold leafOf wotsLeaf th
    congr 2
    rw [← be16_addrN LEAF 0 0 (idxOf sevm) (by unfold LEAF; omega),
      ← be32_pair (pOf sevm) _ (addrN_lt LEAF 0 _ _ (by unfold LEAF; omega))]
    refine congrArg₂ (· ++ ·) (congrArg (be 32) ?_) rfl
    simp only [addrN, bsw3, LEAF, Nat.reducePow]
    omega

theorem chain_ok {sevm : Sevm} {b : Devm} (hlen : sevm.data.length = 4724) : ChainOK sevm b :=
  fun i d r hI run =>
    SFunc.RunCutP.loop (k := 4) (C := [2]) prog_4 (by decide) (fun d => ∃ i, InvChain sevm b i d) (Final sevm)
      (fun _ ⟨_, hI⟩ _ run => chain_step hlen hI run) d r ⟨i, hI⟩ run

end LsfEvm
