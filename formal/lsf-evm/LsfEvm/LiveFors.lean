import LsfEvm.LiveChain
import LsfEvm.Fors

/-!
# Liveness: the FORS trees (entry 2, pc `0x085`; the levels of one tree, entry 1, pc `0x17b`)

One level costs 321 gas; a tree's last level test and the store of its tops 148 and the memory expansion of that store
(`fsz`); a tree's head test, index and leaf 447. After 20 trees, the codeword (247 and the expansion to 800 bytes)
opens the chain loop.
-/

namespace LsfEvm

open Jaune Blanc Blanc.Lift Blanc.Lift.LeanSphincsFVerifier LeanSphincsF

theorem fsz_bounds {k : Nat} (hk : k ≤ 20) : fsz k % 32 = 0 ∧ 96 ≤ fsz k ∧ fsz k ≤ 768 := by
  unfold fsz
  split_ifs <;> omega

theorem fsz_succ (k : Nat) : memExtSize (fsz k) (128 + 32 * k) 32 = fsz (k + 1) := by
  unfold memExtSize ceilDiv fsz
  simp only [Nat.max_def]
  split_ifs <;> (try contradiction) <;> omega

theorem fsz_le_succ (k : Nat) : fsz k ≤ fsz (k + 1) := by
  unfold fsz
  split_ifs <;> (try contradiction) <;> omega

set_option maxHeartbeats 4000000 in
/-- One level of tree `k`, below level 8: 321 gas. -/
theorem node_iter {sevm : Sevm} {b d : Devm} {g k l : Nat} (hlen : sevm.data.length = 4724) (hR : Ready sevm)
    (hJ : JNode sevm b g k l d) (hl : l < 8) :
    ∃ d', SFunc.RunExactCut prog sevm [1, 2] d t_017b_c1 (.at 1 d') ∧ JNode sevm b g k (l + 1) d' := by
  obtain ⟨hk, -, M, img, hM, hRd, hE, hs, rfl⟩ := hJ
  have h0 := hR.push0
  have hsh := hR.shifts
  obtain ⟨hn, hge, -⟩ := fsz_bounds (Nat.le_of_lt hk)
  have hidx := idxOf_lt sevm
  have hP := pOf_lt sevm hlen
  have hN := fnOf_lt sevm k l
  have hu := uOf_lt sevm k
  have hc0 := cdw_lt sevm 0
  have hdg : dgOf sevm < 2 ^ 256 := Hk_lt _
  have hu0 : uOf sevm k / 2 ^ l < 512 := Nat.lt_of_le_of_lt (Nat.div_le_self _ _) hu
  have hu1 : uOf sevm k / 2 ^ (l + 1) < 512 := Nat.lt_of_le_of_lt (Nat.div_le_self _ _) hu
  have hcs := cdw_lt sevm (160 * k + l * 16 + 96)
  have hsib := fors_sib sevm hlen hk (l := l) (by omega)
  have hX : leOf sevm k / 2 ^ (9 * (k % 7)) < 2 ^ 64 :=
    Nat.lt_of_le_of_lt (Nat.div_le_self _ _) (leOf_lt sevm k)
  rw [show g + nodeS sevm k l + mgap (fsz k) = (g + nodeS sevm k (l + 1) + mgap (fsz k)) + 321 by
    unfold nodeS gNode; omega]
  refine ⟨?d, ?run, ?inv⟩
  case run =>
    unfold baseOf plOf t_017b_c1
    simp only [List.cons_append, List.nil_append]
    cwalk
    refine rxc_branch_zeroOf ?_ ?_
    · norm_words
      simp only [hl, ↓reduceIte]
    unfold t_0185_c1
    cwalk
    refine fx_mstore (i' := 0) (by decide) hs hn (by omega) ?_
    cwalk
    refine fx_mstore (i' := 32) (by decide) (size_w hs hn (by omega) _) hn (by omega) ?_
    cwalk
    refine fx_keccak (i' := 0) (sz' := 64) (c := 42) (by decide) (by decide)
      (size_w (size_w hs hn (by omega) _) hn (by omega) _) hn (by omega) (by decide) (by wroom) ?_
    cwalk
    refine rxc_jumpCut ?_
    decide
  refine ⟨hk, by omega, _, _, (hM.write _ _).write _ _, (hRd.write hM _ _).write (hM.write _ _) _ _, ?_,
    size_w (size_w hs hn (by omega) _) hn (by omega) _, St_congr ?_ rfl rfl⟩
  · rw [slice_write_after_w _ _ (by omega), slice_write_after_w _ _ (by omega)]
    exact hE
  simp only [baseOf, plOf, List.cons_append, List.nil_append, List.cons.injEq]
  norm_words
  refine ⟨trivial, ?_, trivial⟩
  rw [kec2 hM, hash_hi _ (fnOf sevm k (l + 1))]
  rw [fnOf_succ]
  unfold th
  congr 2
  rw [← be16_addrN FTS_NODE 0 _ (idxOf sevm) (by unfold FTS_NODE; omega),
    ← be32_pair (pOf sevm) _ (addrN_lt FTS_NODE 0 _ _ (by unfold FTS_NODE; omega))]
  have hv : val (sigOf sevm) (forsAt k + 16 + 16 * l) < 2 ^ 128 := by
    rw [hsib, Nat.div_lt_iff_lt_mul (by positivity)]; exact Nat.lt_of_lt_of_le hcs (by norm_num)
  rcases Nat.mod_two_eq_zero_or_one (uOf sevm k / 2 ^ l) with hb | hb
  · simp only [hb, pair, show ((0 : Nat) = 1) = False by simp, ↓reduceIte, ← be32_pair _ _ hv]
    norm_words
    refine congrArg₂ (· ++ ·) (congrArg (be 32) ?_) (congrArg (be 32) ?_)
    · exact fors_node_word hk hl hu1
    · omega
  · simp only [hb, pair, ↓reduceIte, ← be32_pair _ _ hN]
    norm_words
    refine congrArg₂ (· ++ ·) (congrArg (be 32) ?_) (congrArg (be 32) ?_)
    · exact fors_node_word hk hl hu1
    · omega

set_option maxHeartbeats 4000000 in
/-- A tree's last level test and the store of its tops at `0x80 + 32 k`: 148 gas and the expansion. -/
theorem node_exit {sevm : Sevm} {b d : Devm} {g k : Nat} (hlen : sevm.data.length = 4724) (hR : Ready sevm)
    (hJ : JNode sevm b g k 8 d) :
    ∃ d', SFunc.RunExactCut prog sevm [1, 2] d t_017b_c1 (.at 2 d') ∧ JFors sevm b g (k + 1) d' := by
  obtain ⟨hk, -, M, img, hM, hRd, hE, hs, rfl⟩ := hJ
  have h0 := hR.push0
  have hsh := hR.shifts
  obtain ⟨hn, hge, hle⟩ := fsz_bounds (Nat.le_of_lt hk)
  obtain ⟨-, -, hle'⟩ := fsz_bounds (show k + 1 ≤ 20 by omega)
  have m1 := mg_mono (fsz_le_succ k)
  have m2 := mg_mono (show fsz (k + 1) ≤ 1920 by omega)
  have hidx := idxOf_lt sevm
  have hu := uOf_lt sevm k
  have hdg : dgOf sevm < 2 ^ 256 := Hk_lt _
  have hcs := cdw_lt sevm (160 * k + 224)
  have hN8 := fnOf_lt sevm k 8
  have hX : leOf sevm k / 2 ^ (9 * (k % 7)) < 2 ^ 64 :=
    Nat.lt_of_le_of_lt (Nat.div_le_self _ _) (leOf_lt sevm k)
  rw [show g + nodeS sevm k 8 + mgap (fsz k) = ((g + forsS sevm (k + 1) + mgap (fsz (k + 1))) +
      (calculateMemoryGasCost (fsz (k + 1)) - calculateMemoryGasCost (fsz k))) + 148 by
    unfold nodeS gNodeExit mgap; omega]
  refine ⟨?d, ?run, ?inv⟩
  case run =>
    unfold baseOf t_017b_c1
    simp only [List.cons_append, List.nil_append]
    cwalk
    refine rxc_branch_succ ?_ ?_
    · norm_words
      decide
    unfold t_023b_c1
    cwalk
    refine fx_mstore_grow (i' := 128 + 32 * k) ?_ hs (by rw [fsz_succ]) ?_
    · norm_words
      omega
    cwalk
    refine rxc_jumpCut ?_
    decide
  refine ⟨by omega, Nat.toB256 (uOf sevm k), Nat.toB256 (leOf sevm k / 2 ^ (9 * (k % 7))), _, _, hM.write _ _,
    hRd.write hM _ _, ?_, by rw [Mem.size_write_of_size hs hn (B256.length_toBytes _), fsz_succ],
    St_congr ?_ rfl rfl⟩
  · have hsib : val (sigOf sevm) (forsAt k + 16 + 16 * 8) = cdw sevm (160 * k + 224) / 2 ^ 128 := by
      have := fors_sib sevm hlen hk (l := 8) le_rfl
      rwa [show 160 * k + 8 * 16 + 96 = 160 * k + 224 by omega] at this
    have hv : val (sigOf sevm) (forsAt k + 16 + 16 * 8) < 2 ^ 128 := by
      rw [hsib, Nat.div_lt_iff_lt_mul (by positivity)]; exact Nat.lt_of_lt_of_le hcs (by norm_num)
    have hsib' : val (sigOf sevm) (forsAt k + 16 + 128) = cdw sevm (160 * k + 224) / 2 ^ 128 := hsib
    rw [show 32 * (k + 1) = 32 * k + 32 by omega, slice_split, slice_write_before_w _ _ (by omega), hE]
    norm_words
    rw [slice_write_word, topsOf_succ, toU8_append]
    refine congrArg (toU8 (topsOf sevm k) ++ ·) (congrArg toU8 ?_)
    unfold forsTops
    change _ = pair (uOf sevm k / 2 ^ 8 % 2) (fnOf sevm k 8) (val (sigOf sevm) (forsAt k + 16 + 16 * 8))
    have hux := uOf_eq sevm k
    generalize leOf sevm k / 2 ^ (9 * (k % 7)) = X at hX hux ⊢
    have e1 : X / 2 / 128 % 2 = X / 256 % 2 := by omega
    have e2 : uOf sevm k / 2 ^ 8 % 2 = X / 256 % 2 := by rw [hux]; omega
    rw [e1, e2]
    rcases Nat.mod_two_eq_zero_or_one (X / 256) with hb | hb
    · simp only [hb, pair, show ((0 : Nat) = 1) = False by simp, ↓reduceIte, ← be32_pair _ _ hv]
      norm_words
      refine congrArg (be 32) ?_
      omega
    · simp only [hb, pair, ↓reduceIte, ← be32_pair _ _ hN8]
      norm_words
      refine congrArg (be 32) ?_
      omega
  simp only [baseOf, List.cons_append, List.nil_append, List.cons.injEq]
  norm_words
  exact ⟨trivial, trivial, trivial, trivial, trivial⟩

/-- **The level loop's forward contract.** -/
theorem node_x {sevm : Sevm} {b : Devm} (hlen : sevm.data.length = 4724) (hR : Ready sevm) : NodeX sevm b := by
  intro g k l0 d hJ
  have hl0 := hJ.2.1
  obtain ⟨r, run, d', rfl, hF⟩ := SFunc.RunExactCut.iterate (fs := prog) (sevm := sevm) (C := [2]) (k := 1)
    prog_1 (by decide) (fun m d => JNode sevm b g k (l0 + m) d) (8 - l0)
    (fun r => ∃ d', r = .at 2 d' ∧ JFors sevm b g (k + 1) d')
    (fun m hm d hJ => node_iter (l := l0 + m) hlen hR hJ (by omega))
    (fun d hJ => by
      rw [show l0 + (8 - l0) = 8 by omega] at hJ
      obtain ⟨d', run, hF⟩ := node_exit hlen hR hJ
      refine ⟨_, run, ?_, d', rfl, hF⟩
      intro d'' h
      injection h with h1
      exact absurd h1 (by decide)) d hJ
  exact ⟨d', run, hF⟩

set_option maxHeartbeats 4000000 in
/-- A tree below 20: its head test, its index and its leaf (447 gas), then the level loop's contract. -/
theorem fors_iter {sevm : Sevm} {b d : Devm} {g k : Nat} (hlen : sevm.data.length = 4724) (hR : Ready sevm)
    (hnode : NodeX sevm b) (hJ : JFors sevm b g k d) (hk : k < 20) :
    ∃ d', SFunc.RunExactCut prog sevm [2] d t_0085_c2 (.at 2 d') ∧ JFors sevm b g (k + 1) d' := by
  obtain ⟨-, J1, J2, M, img, hM, hRd, hE, hs, rfl⟩ := hJ
  have h0 := hR.push0
  have hsh := hR.shifts
  obtain ⟨hn, hge, -⟩ := fsz_bounds (Nat.le_of_lt hk)
  have hidx := idxOf_lt sevm
  have hP := pOf_lt sevm hlen
  have hc0 := cdw_lt sevm 0
  have hdg : dgOf sevm < 2 ^ 256 := Hk_lt _
  have hcs := cdw_lt sevm (80 + 160 * k)
  have hX : leOf sevm k / 2 ^ (9 * (k % 7)) < 2 ^ 64 :=
    Nat.lt_of_le_of_lt (Nat.div_le_self _ _) (leOf_lt sevm k)
  have hu := uOf_lt sevm k
  rw [show g + forsS sevm k + mgap (fsz k) = (g + nodeS sevm k 0 + mgap (fsz k)) + 447 by
    unfold nodeS forsS gTreeBody gNode gNodeExit; omega]
  refine ex_at (d := St b ?stk ?mem (g + nodeS sevm k 0 + mgap (fsz k))) (t := t_017b_c1) (fun r k => ?pre)
    (hnode g k 0 _ ?Jn)
  case pre =>
    unfold baseOf plOf t_0085_c2
    simp only [List.cons_append, List.nil_append]
    cwalk
    refine rxc_branch_zeroOf ?_ ?_
    · norm_words
      simp only [hk, ↓reduceIte]
    unfold t_008f_c2
    cwalk
    refine fx_mstore (i' := 0) (by decide) hs hn (by omega) ?_
    cwalk
    refine fx_mstore (i' := 32) (by decide) (size_w hs hn (by omega) _) hn (by omega) ?_
    cwalk
    refine fx_keccak (i' := 0) (sz' := 48) (c := 42) (by decide) (by decide)
      (size_w (size_w hs hn (by omega) _) hn (by omega) _) hn (by omega) (by decide) (by wroom) ?_
    cwalk 2
    rw [t_017b_c2_eq]
    exact k
  refine ⟨hk, by omega, _, _, (hM.write _ _).write _ _, (hRd.write hM _ _).write (hM.write _ _) _ _,
    by rw [slice_write_after_w _ _ (by omega), slice_write_after_w _ _ (by omega)]; exact hE,
    size_w (size_w hs hn (by omega) _) hn (by omega) _, St_congr ?_ rfl rfl⟩
  simp only [baseOf, plOf, List.cons_append, List.nil_append, List.cons.injEq]
  norm_words
  rw [le_code_k sevm hk]
  norm_words
  rw [← uOf_eq]
  refine ⟨trivial, ?_, trivial, trivial, rfl, trivial, trivial⟩
  have hls : val (sigOf sevm) (forsAt k) = cdw sevm (80 + 160 * k) / 2 ^ 128 := by
    rw [val_sigOf, cdw_hi sevm (by omega), show 64 + forsAt k = 80 + 160 * k by unfold forsAt; omega]
  rw [kec15 hM, hash_hi _ (fnOf sevm k 0)]
  rw [fnOf_zero]
  unfold th
  congr 2
  rw [← be16_addrN FTS_LEAF 0 _ (idxOf sevm) (by unfold FTS_LEAF; omega),
    ← be32_pair (pOf sevm) _ (addrN_lt FTS_LEAF 0 _ _ (by unfold FTS_LEAF; omega)), be32_take16]
  refine congrArg₂ (· ++ ·) (congrArg (be 32) (fors_leaf_word hk hu)) (congrArg (be 16) ?_)
  rw [hls]
  norm_num
  omega

set_option maxHeartbeats 4000000 in
/-- After 20 trees: the last head test and the codeword (247 gas, and 3 for the expansion to 800 bytes), then the
chain loop's contract. -/
theorem fors_exit {sevm : Sevm} {b d : Devm} {g : Nat} (hlen : sevm.data.length = 4724) (hR : Ready sevm)
    (hchain : ChainX sevm b) (hJ : JFors sevm b g 20 d) :
    ∃ r, SFunc.RunExactCut prog sevm [2] d t_0085_c2 r ∧ FinalX g r := by
  obtain ⟨-, J1, J2, M, img, hM, hRd, hE, hs, rfl⟩ := hJ
  have h0 := hR.push0
  have hsh := hR.shifts
  have hidx := idxOf_lt sevm
  have hP := pOf_lt sevm hlen
  have hc0 := cdw_lt sevm 0
  have hdg : dgOf sevm < 2 ^ 256 := Hk_lt _
  have hs' : M.size = 768 := hs
  have hE' : img.sliceD 128 640 0 = toU8 (topsOf sevm 20) := hE
  rw [show g + forsS sevm 20 + mgap (fsz 20) = ((g + chainS sevm 0 + mgap (csz 0)) +
      (calculateMemoryGasCost 800 - calculateMemoryGasCost 768)) + 247 by
    unfold forsS gForsExit
    rw [show mgap (fsz 20) = 114 by decide, show mgap (csz 0) = 111 by decide,
      show calculateMemoryGasCost 800 - calculateMemoryGasCost 768 = 3 by decide]
    omega]
  refine ex_prefix (d := St b ?stk ?mem (g + chainS sevm 0 + mgap (csz 0))) (t := t_02d8_c4) (fun r k => ?pre)
    (hchain g 0 _ ?J)
  case pre =>
    unfold baseOf plOf t_0085_c2
    simp only [List.cons_append, List.nil_append]
    cwalk
    refine rxc_branch_succ ?_ ?_
    · norm_words
      decide
    unfold t_0290_c2
    cwalk
    refine fx_mstore (i' := 96) (by decide) hs' (by decide) (by decide) ?_
    cwalk
    refine fx_mstore_grow (i' := 768) (by decide) (size_w hs' (by decide) (by decide) _) (by decide) ?_
    cwalk
    refine fx_keccak (i' := 96) (sz' := 676) (c := 162) (by decide) (by decide)
      (Mem.size_write_of_size (size_w hs' (by decide) (by decide) _) (by decide) (B256.length_toBytes _))
      (by decide) (by decide) (by decide) (by wroom) ?_
    cwalk 9
    rw [t_02d8_c2_eq]
    exact k
  refine ⟨by omega, J1, _, _, (hM.write _ _).write _ _, (hRd.write hM _ _).write (hM.write _ _) _ _, rfl,
    by rw [Mem.size_write_of_size (size_w hs' (by decide) (by decide) _) (by decide) (B256.length_toBytes _)]; decide,
    St_congr ?_ rfl rfl⟩
  simp only [baseOf, plOf, List.cons_append, List.nil_append, List.cons.injEq]
  norm_words
  refine ⟨trivial, trivial, trivial, rfl, trivial, ?_, trivial⟩
  rw [kec_enc hM hRd hE', hash_hi _ (xOf sevm)]
  unfold xOf codeword th
  congr 2
  rw [← be16_addrN ENC 0 0 (idxOf sevm) (by unfold ENC; omega),
    ← be32_pair (pOf sevm) _ (addrN_lt ENC 0 _ _ (by unfold ENC; omega)), List.append_assoc, counter_eq sevm hlen]
  refine congrArg₂ (· ++ ·) (congrArg (be 32) ?_) rfl
  simp only [addrN, bsw3, ENC, Nat.reducePow]
  omega

/-- **The FORS loop's forward contract.** -/
theorem fors_x {sevm : Sevm} {b : Devm} (hlen : sevm.data.length = 4724) (hR : Ready sevm)
    (hnode : NodeX sevm b) (hchain : ChainX sevm b) : ForsX sevm b := by
  intro g k0 d hJ
  have hk0 := hJ.1
  exact SFunc.RunExactCut.iterate (fs := prog) (sevm := sevm) (C := []) (k := 2) prog_2 (by decide)
    (fun m d => JFors sevm b g (k0 + m) d) (20 - k0) (FinalX g)
    (fun m hm d hJ => fors_iter (k := k0 + m) hlen hR hnode hJ (by omega))
    (fun d hJ => by
      rw [show k0 + (20 - k0) = 20 by omega] at hJ
      obtain ⟨r, run, hfin⟩ := fors_exit hlen hR hchain hJ
      refine ⟨r, run, ?_, hfin⟩
      rintro d' rfl
      obtain ⟨post, h, -⟩ := hfin
      cases h) d hJ

end LsfEvm
