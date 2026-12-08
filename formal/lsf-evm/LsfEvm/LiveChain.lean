import LsfEvm.LiveXmss
import LsfEvm.Chain

/-!
# Liveness: the WOTS chains (entry 4, pc `0x2d8`; its step loop, entry 3, pc `0x34b`)

One step costs 162 gas; a chain's last step test and the store of its end 71 and the memory expansion of that store
(`csz`); a chain's head test and its digit 125. After 64 chains, the leaf hash (294) opens the XMSS loop.
-/

namespace LsfEvm

open Jaune Blanc Blanc.Lift Blanc.Lift.LeanSphincsFVerifier LeanSphincsF

theorem csz_bounds {i : Nat} (hi : i ≤ 64) : csz i % 32 = 0 ∧ 800 ≤ csz i ∧ csz i ≤ 1920 := by
  unfold csz
  split_ifs <;> omega

theorem csz_succ (i : Nat) : memExtSize (csz i) (864 + 16 * i) 32 = csz (i + 1) := by
  unfold memExtSize ceilDiv csz
  simp only [Nat.max_def]
  split_ifs <;> (try contradiction) <;> omega

theorem csz_le_succ (i : Nat) : csz i ≤ csz (i + 1) := by
  unfold csz
  split_ifs <;> (try contradiction) <;> omega

set_option maxHeartbeats 4000000 in
/-- One chain step, below position 3: 162 gas. -/
theorem step_iter {sevm : Sevm} {b d : Devm} {g i t : Nat} (hlen : sevm.data.length = 4724) (hR : Ready sevm)
    (hJ : JStep sevm b g i t d) (ht : t < 3) :
    ∃ d', SFunc.RunExactCut prog sevm [3, 4, 2] d t_034b_c3 (.at 3 d') ∧ JStep sevm b g i (t + 1) d' := by
  obtain ⟨hi, hdt, -, M, img, hM, hRd, hE, hs, rfl⟩ := hJ
  have h0 := hR.push0
  have hsh := hR.shifts
  obtain ⟨hn, hge, -⟩ := csz_bounds (Nat.le_of_lt hi)
  have hidx := idxOf_lt sevm
  have hP := pOf_lt sevm hlen
  have hch := chOf_lt sevm hlen hi t
  have hS := sumOf_le sevm (i + 1)
  have hx : xOf sevm < 2 ^ 128 := th_lt _ _ _ _ _ _
  have hc0 := cdw_lt sevm 0
  rw [show g + stepS sevm i t + mgap (csz i) = (g + stepS sevm i (t + 1) + mgap (csz i)) + 162 by
    unfold stepS gStep; omega]
  refine ⟨?d, ?run, ?inv⟩
  case run =>
    unfold baseOf plOf t_034b_c3
    simp only [List.cons_append, List.nil_append]
    cwalk
    refine rxc_branch_zeroOf ?_ ?_
    · norm_words
      simp only [ht, ↓reduceIte]
    unfold t_0355_c3
    cwalk
    refine fx_mstore (i' := 0) (by decide) hs hn (by omega) ?_
    cwalk
    refine fx_mstore (i' := 32) (by decide) (size_w hs hn (by omega) _) hn (by omega) ?_
    cwalk
    refine fx_keccak (i' := 0) (sz' := 48) (c := 42) (by decide) (by decide)
      (size_w (size_w hs hn (by omega) _) hn (by omega) _) hn (by omega) (by decide) (by wroom) ?_
    cwalk
    refine rxc_jumpCut ?_
    decide
  refine ⟨hi, by omega, by omega, _, _, (hM.write _ _).write _ _, (hRd.write hM _ _).write (hM.write _ _) _ _, ?_,
    size_w (size_w hs hn (by omega) _) hn (by omega) _, St_congr ?_ rfl rfl⟩
  · rw [slice_write_after_w _ _ (by omega), slice_write_after_w _ _ (by omega)]
    exact hE
  simp only [baseOf, plOf, List.cons_append, List.nil_append, List.cons.injEq]
  refine ⟨?_, trivial, trivial, by norm_words, trivial⟩
  norm_words
  rw [kec15 hM, hash_hi _ (chOf sevm i (t + 1))]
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

set_option maxHeartbeats 4000000 in
/-- A chain's last step test and the store of its end at `0x360 + 16 i`: 71 gas and the expansion. -/
theorem step_exit {sevm : Sevm} {b d : Devm} {g i : Nat} (hlen : sevm.data.length = 4724) (hR : Ready sevm)
    (hJ : JStep sevm b g i 3 d) :
    ∃ d', SFunc.RunExactCut prog sevm [3, 4, 2] d t_034b_c3 (.at 4 d') ∧ JChain sevm b g (i + 1) d' := by
  obtain ⟨hi, -, -, M, img, hM, hRd, hE, hs, rfl⟩ := hJ
  have h0 := hR.push0
  have hsh := hR.shifts
  obtain ⟨hn, hge, hle⟩ := csz_bounds (Nat.le_of_lt hi)
  obtain ⟨-, -, hle'⟩ := csz_bounds (show i + 1 ≤ 64 by omega)
  have m1 := mg_mono (csz_le_succ i)
  have m2 := mg_mono hle'
  have hS := sumOf_le sevm (i + 1)
  rw [show g + stepS sevm i 3 + mgap (csz i) = ((g + chainS sevm (i + 1) + mgap (csz (i + 1))) +
      (calculateMemoryGasCost (csz (i + 1)) - calculateMemoryGasCost (csz i))) + 71 by
    unfold stepS gStepExit mgap; omega]
  refine ⟨?d, ?run, ?inv⟩
  case run =>
    unfold baseOf t_034b_c3
    simp only [List.cons_append, List.nil_append]
    cwalk
    refine rxc_branch_succ ?_ ?_
    · norm_words
      decide
    unfold t_039e_c3
    cwalk
    refine fx_mstore_grow (i' := 864 + 16 * i) ?_ hs (by rw [csz_succ]) ?_
    · norm_words
      omega
    cwalk
    refine rxc_jumpCut ?_
    decide
  refine ⟨by omega, Nat.toB256 3, _, _, hM.write _ _, hRd.write hM _ _, ?_,
    by rw [Mem.size_write_of_size hs hn (B256.length_toBytes _), csz_succ], St_congr ?_ rfl rfl⟩
  · have hch3 := chOf_lt sevm hlen hi 3
    rw [show 16 * (i + 1) = 16 * i + 16 by omega, slice_split, slice_write_before _ _ (by omega), hE,
      slice_write_word_prefix _ _ _ _ (by omega), be32_take16, endsOf_succ, endOf_eq, toU8_append]
    refine congrArg (toU8 (endsOf sevm i) ++ ·) (congrArg toU8 (congrArg (be 16) ?_))
    omega
  simp only [baseOf, List.cons_append, List.nil_append, List.cons.injEq]
  refine ⟨trivial, trivial, ?_, trivial⟩
  norm_words
  rw [Nat.add_comm]

/-- **The step loop's forward contract.** -/
theorem step_x {sevm : Sevm} {b : Devm} (hlen : sevm.data.length = 4724) (hR : Ready sevm) : StepX sevm b := by
  intro g i t0 d hJ
  have ht0 := hJ.2.2.1
  obtain ⟨r, run, d', rfl, hC⟩ := SFunc.RunExactCut.iterate (fs := prog) (sevm := sevm) (C := [4, 2]) (k := 3)
    prog_3 (by decide) (fun m d => JStep sevm b g i (t0 + m) d) (3 - t0)
    (fun r => ∃ d', r = .at 4 d' ∧ JChain sevm b g (i + 1) d')
    (fun m hm d hJ => step_iter (t := t0 + m) hlen hR hJ (by omega))
    (fun d hJ => by
      rw [show t0 + (3 - t0) = 3 by omega] at hJ
      obtain ⟨d', run, hC⟩ := step_exit hlen hR hJ
      refine ⟨_, run, ?_, d', rfl, hC⟩
      intro d'' h
      injection h with h1
      exact absurd h1 (by decide)) d hJ
  exact ⟨d', run, hC⟩

set_option maxHeartbeats 4000000 in
/-- A chain below 64: its head test and digit (125 gas), then the step loop's contract. -/
theorem chain_iter {sevm : Sevm} {b d : Devm} {g i : Nat} (hlen : sevm.data.length = 4724) (hR : Ready sevm)
    (hstep : StepX sevm b) (hJ : JChain sevm b g i d) (hi : i < 64) :
    ∃ d', SFunc.RunExactCut prog sevm [4, 2] d t_02d8_c4 (.at 4 d') ∧ JChain sevm b g (i + 1) d' := by
  obtain ⟨-, J1, M, img, hM, hRd, hE, hs, rfl⟩ := hJ
  have h0 := hR.push0
  have hsh := hR.shifts
  have hidx := idxOf_lt sevm
  have hS := sumOf_le sevm i
  have hx : xOf sevm < 2 ^ 128 := th_lt _ _ _ _ _ _
  have hc0 := cdw_lt sevm 0
  have hcs := cdw_lt sevm (3284 + i * 16)
  have hdl := digit_lt (xOf sevm) i
  obtain ⟨d', run, hC⟩ := hstep g i (digit (xOf sevm) i) _
    ⟨hi, le_refl _, by omega, M, img, hM, hRd, hE, hs, rfl⟩
  refine ⟨d', ?_, hC⟩
  rw [show g + chainS sevm i + mgap (csz i) = (g + stepS sevm i (digit (xOf sevm) i) + mgap (csz i)) + 125 by
    rw [chainS_lt sevm hi]; unfold stepS gChainBody; omega]
  unfold baseOf t_02d8_c4
  simp only [List.cons_append, List.nil_append]
  cwalk
  refine rxc_branch_zeroOf ?_ ?_
  · norm_words
    simp only [hi, ↓reduceIte]
  unfold t_02e2_c4
  cwalk
  rw [t_034b_c4_eq]
  refine rxc_congr (St_congr ?_ rfl rfl) run
  simp only [baseOf, List.cons_append, List.nil_append, List.cons.injEq]
  norm_words
  rw [digit_word _ _ hi, start_word sevm hlen hi, ← sumOf_succ]
  exact ⟨rfl, trivial, trivial, rfl, trivial, rfl, trivial⟩

set_option maxHeartbeats 4000000 in
/-- After 64 chains: the last head test and the leaf hash (294 gas), then the XMSS loop's contract. -/
theorem chain_exit {sevm : Sevm} {b d : Devm} {g : Nat} (hlen : sevm.data.length = 4724) (hR : Ready sevm)
    (hxmss : XmssX sevm b) (hJ : JChain sevm b g 64 d) :
    ∃ r, SFunc.RunExactCut prog sevm [4, 2] d t_02d8_c4 r ∧ FinalX g r := by
  obtain ⟨-, J1, M, img, hM, hRd, hE, hs, rfl⟩ := hJ
  have h0 := hR.push0
  have hsh := hR.shifts
  have hidx := idxOf_lt sevm
  have hP := pOf_lt sevm hlen
  have hS := sumOf_le sevm 64
  have hx : xOf sevm < 2 ^ 128 := th_lt _ _ _ _ _ _
  have hc0 := cdw_lt sevm 0
  have hs' : M.size = 1920 := hs
  have hE' : img.sliceD 864 1024 0 = toU8 (endsOf sevm 64) := hE
  rw [show g + chainS sevm 64 + mgap (csz 64) = (g + xmssS 0) + 294 by
    rw [chainS_64, show mgap (csz 64) = 0 from Nat.sub_self _]; unfold gChainExit; omega]
  refine ex_prefix (d := St b ?stk ?mem (g + xmssS 0)) (t := t_03f0_c5) (fun r k => ?pre) (hxmss g 0 _ ?J)
  case pre =>
    unfold baseOf t_02d8_c4
    simp only [List.cons_append, List.nil_append]
    cwalk
    refine rxc_branch_succ ?_ ?_
    · norm_words
      decide
    unfold t_03b1_c4
    cwalk
    refine fx_mstore (i' := 832) (by decide) hs' (by decide) (by decide) ?_
    cwalk
    refine fx_keccak (i' := 832) (sz' := 1056) (c := 228) (by decide) (by decide)
      (size_w hs' (by decide) (by decide) _) (by decide) (by decide) (by decide) (by wroom) ?_
    cwalk 6
    rw [t_03f0_c4_eq]
    exact k
  refine ⟨by omega, J1, Nat.toB256 64, _, hM.write _ _, size_w hs' (by decide) (by decide) _, St_congr ?_ rfl rfl⟩
  simp only [baseOf, plOf, List.cons_append, List.nil_append, List.cons.injEq]
  norm_words
  refine ⟨trivial, trivial, trivial, trivial, trivial, ?_, trivial⟩
  rw [kec_leaf hM hRd hE', hash_hi _ (nodeOf sevm 0)]
  rw [nodeOf_zero]
  unfold leafOf wotsLeaf th
  congr 2
  rw [← be16_addrN LEAF 0 0 (idxOf sevm) (by unfold LEAF; omega),
    ← be32_pair (pOf sevm) _ (addrN_lt LEAF 0 _ _ (by unfold LEAF; omega))]
  refine congrArg₂ (· ++ ·) (congrArg (be 32) ?_) rfl
  simp only [addrN, bsw3, LEAF, Nat.reducePow]
  omega

/-- **The chain loop's forward contract.** -/
theorem chain_x {sevm : Sevm} {b : Devm} (hlen : sevm.data.length = 4724) (hR : Ready sevm)
    (hstep : StepX sevm b) (hxmss : XmssX sevm b) : ChainX sevm b := by
  intro g i0 d hJ
  have hi0 := hJ.1
  exact SFunc.RunExactCut.iterate (fs := prog) (sevm := sevm) (C := [2]) (k := 4) prog_4 (by decide)
    (fun m d => JChain sevm b g (i0 + m) d) (64 - i0) (FinalX g)
    (fun m hm d hJ => chain_iter (i := i0 + m) hlen hR hstep hJ (by omega))
    (fun d hJ => by
      rw [show i0 + (64 - i0) = 64 by omega] at hJ
      obtain ⟨r, run, hfin⟩ := chain_exit hlen hR hxmss hJ
      refine ⟨r, run, ?_, hfin⟩
      rintro d' rfl
      obtain ⟨post, h, -⟩ := hfin
      cases h) d hJ

end LsfEvm
