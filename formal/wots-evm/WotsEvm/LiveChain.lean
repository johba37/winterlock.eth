import WotsEvm.LiveInv
import WotsEvm.Chain

/-!
# Exact gas: the chain loop and its step loop, forward

`step_x` and `chain_x` prove the forward contracts `StepX` and `ChainX` of `LiveInv.lean`: from a state satisfying
the loop head's invariant, there is a run, cut at the enclosing loop heads, that uses exactly the gas the invariant
reserves and ends at the next invariant (or at the end).

Each part of the code is walked once on plain words (`lc_step_run`, `lc_step_exit`, `lc_chain_run`,
`lc_chain_exit`), with the word facts the code relies on as hypotheses. The iterations (`lc_step_iter`,
`lc_step_last`, `lc_chain_iter`, `lc_chain_last`) supply those facts from `Chain.lean` and fix the gas, and
`SFunc.RunExactCut.iterate` strings the iterations together.

Costs: one step 118 (head test 26, body 92), the step loop's exit 75 (26 + 49), a chain's head test and body up to
its step loop 138 (26 + 112), the chain loop's exit 408 (26 + 382, of which the leaf hash is 324).
-/

namespace WotsEvm

open Jaune Blanc Blanc.Lift Blanc.Lift.WotsVerifierD6 Wots

section Words

private theorem lc_c0 : (0 : B256).toNat = 0 := by decide
private theorem lc_c32 : (Bytes.toB256 [32]).toNat = 32 := by decide
private theorem lc_c64 : (Bytes.toB256 [64]).toNat = 64 := by decide
private theorem lc_c128 : (Bytes.toB256 [128]).toNat = 128 := by decide
private theorem lc_c1568 : (Bytes.toB256 [6, 32]).toNat = 32 * 49 := by decide

/-- A `KECCAK256` inside the memory, its cost as a numeral. -/
private theorem lc_kc {b : Devm} {S : List B256} {M : Mem} {G : Nat} {i sz : B256} {c : Nat}
    (hs : M.size = 1696) (hi : i.toNat + sz.toNat ≤ 1696) (hc : 30 + 6 * ceilDiv sz.toNat 32 = c) :
    gKeccak256 + gasKeccak256Word * ceilDiv sz.toNat 32 + (St b S M G).extCost [⟨i.toNat, sz.toNat⟩] = c :=
  (keccak_charge hs hi).trans hc

end Words

section Step

variable {sevm : Sevm} {b : Devm}

/-- One step of a chain on plain words: the head test passes, the step hashes `tweak ‖ value` into `0x20` and moves
the tweak on, and jumps back to the head. 118 gas. -/
private theorem lc_step_run (h0 : sevm.benvStat.rules.op.push0 = true)
    {M : Mem} {G : Nat} {t15 tj tj1 y : B256} {rest : List B256} (hrest : rest.length < 1000)
    (hs : M.size = 1696)
    (hz : B256.eqCheck (B256.ltCheck tj t15) 0 = 0)
    (hh : Bytes.keccak ((M.write 0 tj.toBytes).read 0 64).1 &&& maskD6 = y)
    (hadd : tj + Bytes.toB256 [1, 0, 0, 0, 0, 0] = tj1) :
    SFunc.RunExactCut prog sevm [2, 3, 1] (St b (t15 :: tj :: rest) M (G + 118)) t_026c_c2
      (.at 2 (St b (t15 :: tj1 :: rest) ((M.write 0 tj.toBytes).write 32 y.toBytes) G)) := by
  have hs1 : (M.write 0 tj.toBytes).size = 1696 := size_write hs (by norm_num) tj
  have hh' : Bytes.keccak ((M.write 0 tj.toBytes).read (0 : B256).toNat (Bytes.toB256 [64]).toNat).1 &&& maskD6 =
      y := by
    rw [lc_c0, lc_c64]
    exact hh
  unfold t_026c_c2 t_0275_c2
  cwalk
  refine rxc_branch_zeroOf hz ?_
  cwalk
  refine rxc_mstore (M' := M.write 0 tj.toBytes) (c := 3) (mem_charge hs (by decide)) (by rw [lc_c0]) ?_
  cwalk
  refine rxc_keccak (c := 42) (lc_kc hs1 (by decide) (by decide)) rfl (read_self hs1 (by decide)) (by wroom) ?_
  refine rxc_and hh' (by wroom) ?_
  cwalk
  refine rxc_mstore (M' := (M.write 0 tj.toBytes).write 32 y.toBytes) (c := 3) (mem_charge hs1 (by decide))
    (by rw [lc_c32]) ?_
  cwalk 2
  refine rxc_add' hadd (by wroom) ?_
  cwalk
  refine rxc_jumpCut ?_
  decide

/-- The step loop's exit on plain words: the head test fails, the chain's end is stored at `0xa0 + 32 i`, the chain
index moves on, and the run jumps to the chain head. 75 gas. -/
private theorem lc_step_exit (hsh : sevm.benvStat.rules.op.shifts = true)
    {M : Mem} {G a : Nat} {t15 tj iw iw1 e : B256} {rest : List B256} (hrest : rest.length < 1000)
    (hs : M.size = 1696)
    (hnz : B256.eqCheck (B256.ltCheck tj t15) 0 ≠ 0)
    (hv : Bytes.toB256 (M.read 32 32).1 = e)
    (haddr : (iw <<< (Bytes.toB256 [5]).toNat + Bytes.toB256 [160]).toNat = a) (ha : a + 32 ≤ 1696)
    (hi1 : Bytes.toB256 [1] + iw = iw1) :
    SFunc.RunExactCut prog sevm [2, 3, 1] (St b (t15 :: tj :: iw :: rest) M (G + 75)) t_026c_c2
      (.at 3 (St b (iw1 :: rest) (M.write a e.toBytes) G)) := by
  have hv' : Bytes.toB256 (M.read (Bytes.toB256 [32]).toNat 32).1 = e := by
    rw [lc_c32]
    exact hv
  unfold t_026c_c2 t_02b0_c2
  cwalk
  refine rxc_branch_succ hnz ?_
  cwalk
  refine rxc_mload (c := 3) (mem_charge hs (by decide)) hv' (read_self hs (by decide)) (by wroom) ?_
  cwalk
  refine rxc_mstore (M' := M.write a e.toBytes) (c := 3) (mem_charge hs (by rw [haddr]; exact ha))
    (by rw [haddr]) ?_
  refine rxc_push rfl (by wroom) ?_
  refine rxc_add' hi1 (by wroom) ?_
  cwalk
  refine rxc_jumpCut ?_
  decide

private theorem lc_rest_len : (Nat.toB256 (hitOf sevm) :: Nat.toB256 (ddOf sevm) :: tailOf sevm).length < 1000 := by
  simp only [tailOf, List.length_cons, List.length_nil]
  omega

/-- One iteration of the step loop: step `j < 15` of chain `i`, 118 gas. -/
private theorem lc_step_iter (hc : Checked sevm) (hR : Ready sevm) {g i j : Nat} {d : Devm}
    (hJ : JStep sevm b g i j d) (hj : j < 15) :
    ∃ d', SFunc.RunExactCut prog sevm [2, 3, 1] d t_026c_c2 (.at 2 d') ∧ JStep sevm b g i (j + 1) d' := by
  obtain ⟨hi, hja, -, M, img, hwf, hs, hr, hE, hV, rfl⟩ := hJ
  have hz : B256.eqCheck (B256.ltCheck (Nat.toB256 (twOf sevm i j)) (Nat.toB256 (twOf sevm i 15))) 0 = 0 :=
    B256.eqCheck_eq_zero_iff.mpr (B256.ltCheck_ne_zero_iff.mpr
      ((tw_lt_iff hc (by omega) (by omega) (by omega)).mpr hj))
  have hwf1 := Mem.Wf.write hwf 0 (Nat.toB256 (twOf sevm i j)).toBytes
  have hR1 := Mem.Reads.write hwf hr 0 (Nat.toB256 (twOf sevm i j)).toBytes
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
  have hEnds : EndsIn sevm (Bytes.writeAt (Bytes.writeAt img 0 (Nat.toB256 (twOf sevm i j)).toBytes) 32
        (Nat.toB256 (chain Hk p6 (seedOf sevm) (kiOf sevm) i (aEff sevm i) (startOf sevm i)
          (j + 1 - aEff sevm i))).toBytes) i := by
    intro k hk
    rw [Bytes.readWord_writeAt_of_disjoint _ (160 + 32 * k) 32 _ (Or.inr (by omega)),
      Bytes.readWord_writeAt_of_disjoint img (160 + 32 * k) 0 _ (Or.inr (by omega))]
    exact hE k hk
  refine ⟨_, ?_, hi, by omega, by omega, _, _, Mem.Wf.write hwf1 32 _,
    size_write (size_write hs (by norm_num) _) (by norm_num) _, Mem.Reads.write hwf1 hR1 32 _, hEnds,
    slice_write_self _ 32 _, rfl⟩
  rw [show g + stepGas sevm i j = g + stepGas sevm i (j + 1) + 118 by unfold stepGas gStep; omega]
  exact lc_step_run hR.push0 (by simp only [tailOf, List.length_cons, List.length_nil]; omega) hs hz hh
    (w_step hc (by omega) (by omega))

/-- The step loop's last head test and exit: chain `i` is done, 75 gas. -/
private theorem lc_step_last (hc : Checked sevm) (hR : Ready sevm) {g i : Nat} {d : Devm}
    (hJ : JStep sevm b g i 15 d) :
    ∃ d', SFunc.RunExactCut prog sevm [2, 3, 1] d t_026c_c2 (.at 3 d') ∧ JChain sevm b g (i + 1) d' := by
  obtain ⟨hi, -, -, M, img, hwf, hs, hr, hE, hV, rfl⟩ := hJ
  rw [← endOf_eq] at hV
  have hnz : B256.eqCheck (B256.ltCheck (Nat.toB256 (twOf sevm i 15)) (Nat.toB256 (twOf sevm i 15))) 0 ≠ 0 :=
    B256.eqCheck_ne_zero_iff.mpr (B256.ltCheck_eq_zero_iff.mpr
      (fun h => absurd ((tw_lt_iff hc (by omega) (by omega) (by omega)).mp h) (lt_irrefl 15)))
  have hv : Bytes.toB256 (M.read 32 32).1 = Nat.toB256 (endOf sevm i) := by
    rw [hr.read 32 32, hV, B256.toB256_toBytes]
  have haddr : (Nat.toB256 i <<< (Bytes.toB256 [5]).toNat + Bytes.toB256 [160]).toNat = 160 + 32 * i := by
    have n5 : (Bytes.toB256 [5]).toNat = 5 := by decide
    have n160 : (Bytes.toB256 [160]).toNat = 160 := by decide
    rw [B256.toNat_add_mod, B256.toNat_shiftLeft, n5, n160, B256.toNat_toB256_of_lt (show i < 2 ^ 256 by omega),
      Nat.shiftLeft_eq]
    omega
  have e_i : Bytes.toB256 [1] + Nat.toB256 i = Nat.toB256 (i + 1) := by
    rw [show Bytes.toB256 [1] = Nat.toB256 1 by decide, Nat.toB256_add_toB256, Nat.add_comm]
  have hEnds : EndsIn sevm (Bytes.writeAt img (160 + 32 * i) (Nat.toB256 (endOf sevm i)).toBytes) (i + 1) := by
    intro k hk
    rcases Nat.lt_succ_iff_lt_or_eq.mp hk with hk | rfl
    · rw [Bytes.readWord_writeAt_of_disjoint img (160 + 32 * k) (160 + 32 * i) _ (Or.inl (by omega))]
      exact hE k hk
    · exact slice_write_self img _ _
  refine ⟨_, ?_, by omega, _, _, Mem.Wf.write hwf _ _, size_write hs (by omega) _, Mem.Reads.write hwf hr _ _,
    hEnds, rfl⟩
  rw [show g + stepGas sevm i 15 = g + chainGas sevm (i + 1) + 75 by unfold stepGas gStep gStepExit; omega]
  exact lc_step_exit hR.shifts lc_rest_len hs hnz hv haddr (by omega) e_i

end Step

/-- **The step loop, forward.** From the head of the step loop of chain `i` at step `j`, the remaining
`15 - j` steps and the exit run to the chain head with chain `i` done, using exactly `stepGas i j` gas. -/
theorem step_x {sevm : Sevm} {b : Devm} (hc : Checked sevm) (hR : Ready sevm) : StepX sevm b := by
  intro g i j d hJ
  have hj : j ≤ 15 := hJ.2.2.1
  obtain ⟨r, hrun, d', rfl, hC⟩ := SFunc.RunExactCut.iterate (fs := prog) (sevm := sevm) (C := [3, 1]) prog_2
    (by decide) (fun m d => JStep sevm b g i (j + m) d) (15 - j)
    (fun r => ∃ d', r = .at 3 d' ∧ JChain sevm b g (i + 1) d')
    (fun m hm d hJ => by
      have hJ' : JStep sevm b g i (j + m) d := hJ
      exact lc_step_iter hc hR hJ' (show j + m < 15 by omega))
    (fun d hJ => by
      have hJ' : JStep sevm b g i (j + (15 - j)) d := hJ
      rw [show j + (15 - j) = 15 by omega] at hJ'
      obtain ⟨d', hrun, hC⟩ := lc_step_last hc hR hJ'
      refine ⟨.at 3 d', hrun, ?_, d', rfl, hC⟩
      intro d0 h
      exact Seg.noConfusion h (fun h1 _ => absurd h1 (by decide)))
    d hJ
  exact ⟨d', hrun, hC⟩


section ChainLoop

variable {sevm : Sevm} {b : Devm}

/-- A chain's head test and body on plain words: the tweaks of steps 0 and 15, the start value read from calldata
into `0x20`, the digit's tweak, then on into the step loop's head. 138 gas. -/
private theorem lc_chain_run (hsh : sevm.benvStat.rules.op.shifts = true) {M : Mem} {G : Nat} {r : Seg}
    {iw hw ddw bw kw lw ow sw t0 t15 sv fw ta : B256}
    (hz : B256.eqCheck (B256.ltCheck iw (Bytes.toB256 [48])) 0 = 0)
    (h_ti : (bw ||| iw <<< (Bytes.toB256 [48]).toNat) = t0)
    (h_te : (t0 ||| Bytes.toB256 [15, 0, 0, 0, 0, 0]) = t15)
    (h_sv : Sevm.dataWord sevm (ow + Bytes.toB256 [24] * (iw + Bytes.toB256 [1]) + Bytes.toB256 [36]) &&& maskD6 =
      sv)
    (h_f : (ddw >>> (Bytes.toB256 [252] - iw <<< (Bytes.toB256 [2]).toNat).toNat <<< (Bytes.toB256 [40]).toNat &&&
      Bytes.toB256 [15, 0, 0, 0, 0, 0]) = fw)
    (h_ta : (t0 ||| fw) = ta)
    (hs : M.size = 1696)
    (k : SFunc.RunExactCut prog sevm [3, 1] (St b [t15, ta, iw, hw, ddw, bw, kw, lw, ow, sw] (M.write 32 sv.toBytes) G)
      t_026c_c2 r) :
    SFunc.RunExactCut prog sevm [3, 1] (St b [iw, hw, ddw, bw, kw, lw, ow, sw] M (G + 138)) t_0209_c3 r := by
  unfold t_0209_c3 t_0213_c3
  cwalk
  refine rxc_branch_zeroOf hz ?_
  cwalk 4
  refine rxc_or h_ti (by wroom) ?_
  cwalk 2
  refine rxc_or h_te (by wroom) ?_
  cwalk 11
  refine rxc_and h_sv (by wroom) ?_
  cwalk 1
  refine rxc_mstore (M' := M.write 32 sv.toBytes) (c := 3) (mem_charge hs (by decide)) (by rw [lc_c32]) ?_
  cwalk 10
  refine rxc_and h_f (by wroom) ?_
  cwalk 1
  refine rxc_or h_ta (by wroom) ?_
  cwalk 2
  rw [t_026c_c3_eq]
  exact k

/-- The chain loop's exit on plain words: the head test fails, the leaf hash of the public-key tweak and the 48
chain ends, the climb's set-up, then on into the climb's head. 408 gas. -/
private theorem lc_chain_exit (h0 : sevm.benvStat.rules.op.push0 = true) {M : Mem} {G : Nat} {r : Seg}
    {iw hw ddw bw kw lw ow sw pk lf nl : B256}
    (hnz : B256.eqCheck (B256.ltCheck iw (Bytes.toB256 [48])) 0 ≠ 0)
    (h_pk : (bw ||| Bytes.toB256 [1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]) = pk)
    (h_lf : Bytes.keccak ((M.write 128 pk.toBytes).read 128 (32 * 49)).1 &&& maskD6 = lf)
    (h_nl : lw / Bytes.toB256 [24] = nl)
    (hs : M.size = 1696)
    (k : SFunc.RunExactCut prog sevm [3, 1] (St b [hw, 0, lf, kw, nl, ow, sw] (M.write 128 pk.toBytes) G)
      t_0311_c5 r) :
    SFunc.RunExactCut prog sevm [3, 1] (St b [iw, hw, ddw, bw, kw, lw, ow, sw] M (G + 408)) t_0209_c3 r := by
  have hs1 : (M.write 128 pk.toBytes).size = 1696 := size_write hs (by norm_num) pk
  have h_lf' : Bytes.keccak ((M.write 128 pk.toBytes).read (Bytes.toB256 [128]).toNat
      (Bytes.toB256 [6, 32]).toNat).1 &&& maskD6 = lf := by
    rw [lc_c128, lc_c1568]
    exact h_lf
  unfold t_0209_c3 t_02c6_c3
  cwalk
  refine rxc_branch_succ hnz ?_
  cwalk 4
  refine rxc_or h_pk (by wroom) ?_
  cwalk 1
  refine rxc_mstore (M' := M.write 128 pk.toBytes) (c := 3) (mem_charge hs (by decide)) (by rw [lc_c128]) ?_
  cwalk
  refine rxc_keccak (c := 324) (lc_kc hs1 (by decide) (by decide)) rfl (read_self hs1 (by decide)) (by wroom) ?_
  refine rxc_and h_lf' (by wroom) ?_
  cwalk 7
  refine rxc_div h_nl (by wroom) ?_
  cwalk 2
  rw [t_0311_c3_eq]
  exact k

/-- One iteration of the chain loop: chain `i < 48`'s head test and body (138 gas), then its step loop by `hstep`. -/
private theorem lc_chain_iter (hc : Checked sevm) (hR : Ready sevm) (hstep : StepX sevm b) {g i : Nat} {d : Devm}
    (hJ : JChain sevm b g i d) (hlt : i < 48) :
    ∃ d', SFunc.RunExactCut prog sevm [3, 1] d t_0209_c3 (.at 3 d') ∧ JChain sevm b g (i + 1) d' := by
  obtain ⟨-, M, img, hwf, hs, hr, hE, rfl⟩ := hJ
  have ha := aEff_le (sevm := sevm) hlt
  have hEnds : EndsIn sevm (Bytes.writeAt img 32 (Nat.toB256 (startOf sevm i)).toBytes) i := by
    intro k hk
    rw [Bytes.readWord_writeAt_of_disjoint img (160 + 32 * k) 32 _ (Or.inr (by omega))]
    exact hE k hk
  have hSl : (Bytes.writeAt img 32 (Nat.toB256 (startOf sevm i)).toBytes).sliceD 32 32 0 =
      (Nat.toB256 (chain Hk p6 (seedOf sevm) (kiOf sevm) i (aEff sevm i) (startOf sevm i)
        (aEff sevm i - aEff sevm i))).toBytes := by
    rw [Nat.sub_self, chain_zero]
    exact slice_write_self img 32 _
  obtain ⟨d', hrun, hC⟩ := hstep g i (aEff sevm i) _
    ⟨hlt, le_refl _, ha, _, _, Mem.Wf.write hwf 32 _, size_write hs (i := 32) (by norm_num) _,
      Mem.Reads.write hwf hr 32 _, hEnds, hSl, rfl⟩
  refine ⟨d', ?_, hC⟩
  have n48 : (Bytes.toB256 [48]).toNat = 48 := by decide
  have hz : B256.eqCheck (B256.ltCheck (Nat.toB256 i) (Bytes.toB256 [48])) 0 = 0 :=
    B256.eqCheck_eq_zero_iff.mpr (B256.ltCheck_ne_zero_iff.mpr (by
      rw [B256.lt_iff_toNat_lt_toNat, B256.toNat_toB256_of_lt (by omega), n48]
      exact hlt))
  have e_addr : Nat.toB256 (offOf sevm) + Bytes.toB256 [24] * (Nat.toB256 i + Bytes.toB256 [1]) +
      Bytes.toB256 [36] = Nat.toB256 (offOf sevm + 36 + 24 * (i + 1)) := by
    rw [show Bytes.toB256 [24] = Nat.toB256 24 by decide, show Bytes.toB256 [1] = Nat.toB256 1 by decide,
      show Bytes.toB256 [36] = Nat.toB256 36 by decide, Nat.toB256_add_toB256 i 1, Nat.toB256_mul_toB256,
      Nat.toB256_add_toB256, Nat.toB256_add_toB256]
    exact congrArg Nat.toB256 (by omega)
  have hsv : Sevm.dataWord sevm (Nat.toB256 (offOf sevm) + Bytes.toB256 [24] * (Nat.toB256 i + Bytes.toB256 [1]) +
      Bytes.toB256 [36]) &&& maskD6 = Nat.toB256 (startOf sevm i) := by
    rw [e_addr]
    exact cd_value hc (by have := hc.len_ge; omega)
  rw [show g + chainGas sevm i = g + stepGas sevm i (aEff sevm i) + 138 by
    rw [chainGas_lt sevm hlt]; unfold stepGas gChainBody gStep gStepExit; omega]
  exact lc_chain_run hR.shifts hz (w_ti hc (by omega)) (w_tEnd hc (by omega)) hsv (chain_tweakDigit hlt)
    (w_t hc (by omega) (by omega)) hs hrun

private theorem lc_toB256_zero : Nat.toB256 0 = 0 := by decide

/-- The chain loop's exit: the leaf hash and the climb's set-up (408 gas), then the climb by `hclimb`. -/
private theorem lc_chain_last (hc : Checked sevm) (hR : Ready sevm) (hclimb : ClimbX sevm b) {g : Nat} {d : Devm}
    (hJ : JChain sevm b g 48 d) :
    ∃ r, SFunc.RunExactCut prog sevm [3, 1] d t_0209_c3 r ∧ (∀ d, r ≠ .at 3 d) ∧ FinalX sevm g r := by
  obtain ⟨-, M, img, hwf, hs, hr, hE, rfl⟩ := hJ
  have hR1 := Mem.Reads.write hwf hr 128 (Nat.toB256 (tweak (seedOf sevm) typePk (kiOf sevm) 0 0)).toBytes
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
  obtain ⟨r, hrun, hF⟩ := hclimb g 0 _
    ⟨Nat.zero_le _, _, Mem.Wf.write hwf 128 _, size_write hs (i := 128) (by norm_num) _, rfl⟩
  refine ⟨r, ?_, ?_, hF⟩
  · have hnz : B256.eqCheck (B256.ltCheck (Nat.toB256 48) (Bytes.toB256 [48])) 0 ≠ 0 := by decide
    rw [lc_toB256_zero, Nat.shiftRight_zero] at hrun
    rw [show g + chainGas sevm 48 = g + climbGas sevm 0 + 408 by rw [chainGas_48]; unfold gChainExit; omega]
    exact lc_chain_exit hR.push0 hnz (w_pk hc) hh (w_levels hc) hs hrun
  · obtain ⟨post, rfl, -, -⟩ := hF
    intro d0 h
    exact Seg.noConfusion h

end ChainLoop

/-- **The chain loop, forward.** From the chain loop's head before chain `i`, the remaining chains (each with its
step loop by `hstep`), the leaf hash and the climb (by `hclimb`) run to the end, using exactly `chainGas i` gas. -/
theorem chain_x {sevm : Sevm} {b : Devm} (hc : Checked sevm) (hR : Ready sevm) (hclimb : ClimbX sevm b)
    (hstep : StepX sevm b) : ChainX sevm b := by
  intro g i d hJ
  have hi : i ≤ 48 := hJ.1
  exact SFunc.RunExactCut.iterate (fs := prog) (sevm := sevm) (C := [1]) prog_3 (by decide)
    (fun m d => JChain sevm b g (i + m) d) (48 - i) (FinalX sevm g)
    (fun m hm d hJ => by
      have hJ' : JChain sevm b g (i + m) d := hJ
      exact lc_chain_iter hc hR hstep hJ' (show i + m < 48 by omega))
    (fun d hJ => by
      have hJ' : JChain sevm b g (i + (48 - i)) d := hJ
      rw [show i + (48 - i) = 48 by omega] at hJ'
      exact lc_chain_last hc hR hclimb hJ')
    d hJ

end WotsEvm
