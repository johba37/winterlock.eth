import LsfEvm.LiveInv
import LsfEvm.Xmss

namespace LsfEvm

open Jaune Blanc Blanc.Lift Blanc.Lift.LeanSphincsFVerifier LeanSphincsF

set_option maxHeartbeats 4000000 in
theorem xmss_iter {sevm : Sevm} {b : Devm} {l : Nat} {J1 J2 : B256} {M : Mem} {G : Nat}
    (hlen : sevm.data.length = 4724) (hR : Ready sevm) (hlt : l < 26) (hM : Mem.Wf M) (hs : M.size = 1920) :
    ∃ d', SFunc.RunExactCut prog sevm [5, 4, 2]
      (St b ([Nat.toB256 (idxOf sevm), J1, J2, Nat.toB256 (sumOf sevm 64), Nat.toB256 l,
        Nat.toB256 (nodeOf sevm l * 2 ^ 128)] ++ baseOf sevm) M (G + 324)) t_03f0_c5 (.at 5 d') ∧
      ∃ J1' J2' M', Mem.Wf M' ∧ M'.size = 1920 ∧
        d' = St b ([Nat.toB256 (idxOf sevm), J1', J2', Nat.toB256 (sumOf sevm 64), Nat.toB256 (l + 1),
          Nat.toB256 (nodeOf sevm (l + 1) * 2 ^ 128)] ++ baseOf sevm) M' G := by
  have h0 := hR.push0
  have hsh := hR.shifts
  refine ⟨?d, ?run, ?inv⟩
  case run =>
    unfold baseOf t_03f0_c5
    simp only [List.cons_append, List.nil_append]
    cwalk
    refine rxc_branch_zeroOf ?_ ?_
    · norm_words
      simp only [hlt, ↓reduceIte]
    unfold t_03fa_c5
    cwalk
    refine fx_mstore (i' := 0) (by decide) hs (by decide) (by decide) ?_
    cwalk
    have hs1 : ∀ v : B256, (M.write 0 v.toBytes).size = 1920 := size_w hs (by decide) (by decide)
    refine fx_mstore (i' := 32) (by decide) (hs1 _) (by decide) (by decide) ?_
    have hs2 : ∀ v w : B256, ((M.write 0 v.toBytes).write 32 w.toBytes).size = 1920 :=
      fun v => size_w (hs1 v) (by decide) (by decide)
    cwalk
    refine fx_keccak (i' := 0) (sz' := 64) (c := 42) (by decide) (by decide) (hs2 _ _) (by decide) (by decide)
      (by decide) (by wroom) ?_
    cwalk
    refine rxc_jumpCut ?_
    decide
  refine ⟨Nat.toB256 l + Bytes.toB256 [1], Nat.toB256 (idxOf sevm) >>> (Nat.toB256 l).toNat, _,
    (hM.write _ _).write _ _, size_w (size_w hs (by decide) (by decide) _) (by decide) (by decide) _,
    St_congr ?_ rfl rfl⟩
  have hidx := idxOf_lt sevm
  have hP := pOf_lt sevm hlen
  have hN := nodeOf_lt sevm l
  have hc0 := cdw_lt sevm 0
  have hcs := cdw_lt sevm (4308 + l * 16)
  have hi0 : idxOf sevm / 2 ^ l < 2 ^ 26 := Nat.lt_of_le_of_lt (Nat.div_le_self _ _) hidx
  have hi1 : idxOf sevm / 2 ^ (l + 1) < 2 ^ 26 := Nat.lt_of_le_of_lt (Nat.div_le_self _ _) hidx
  have hsib := path_sib sevm hlen hlt
  simp only [baseOf, List.cons_append, List.nil_append, List.cons.injEq]
  refine ⟨trivial, trivial, trivial, trivial, ?_, ?_, trivial⟩
  · norm_words
  norm_words
  rw [kec2 hM, hash_hi _ (nodeOf sevm (l + 1))]
  rw [nodeOf_succ]
  unfold th
  congr 2
  rw [← be16_addrN NODE 0 (l + 1) (idxOf sevm / 2 ^ (l + 1)) (by unfold NODE; omega),
    ← be32_pair (pOf sevm) _ (addrN_lt NODE 0 _ _ (by unfold NODE; omega))]
  have hv : val (sigOf sevm) (PATH_AT + 16 * l) < 2 ^ 128 := by
    rw [hsib, Nat.div_lt_iff_lt_mul (by positivity)]; exact Nat.lt_of_lt_of_le hcs (by norm_num)
  rcases Nat.mod_two_eq_zero_or_one (idxOf sevm / 2 ^ l) with hb | hb
  · simp only [hb, pair, show ((0 : Nat) = 1) = False by simp, ↓reduceIte, ← be32_pair _ _ hv]
    norm_words
    refine congrArg₂ (· ++ ·) (congrArg (be 32) ?_) (congrArg (be 32) ?_) <;>
      (try simp only [addrN, bsw4, bsw3, NODE, Nat.reducePow]) <;>
      (generalize idxOf sevm / 2 ^ (l + 1) = j at hi1 ⊢; omega)
  · simp only [hb, pair, ↓reduceIte, ← be32_pair _ _ hN]
    norm_words
    refine congrArg₂ (· ++ ·) (congrArg (be 32) ?_) (congrArg (be 32) ?_) <;>
      (try simp only [addrN, bsw4, bsw3, NODE, Nat.reducePow]) <;>
      (generalize idxOf sevm / 2 ^ (l + 1) = j at hi1 ⊢; omega)

set_option maxHeartbeats 4000000 in
theorem xmss_exit {sevm : Sevm} {b : Devm} {J1 J2 : B256} {M : Mem} {g : Nat}
    (hlen : sevm.data.length = 4724) (hR : Ready sevm) (hsum : sumOf sevm 64 = 122)
    (hroot : nodeOf sevm 26 = rootOf sevm) (hM : Mem.Wf M) (hs : M.size = 1920) :
    ∃ r, SFunc.RunExactCut prog sevm [5, 4, 2]
      (St b ([Nat.toB256 (idxOf sevm), J1, J2, Nat.toB256 (sumOf sevm 64), Nat.toB256 26,
        Nat.toB256 (nodeOf sevm 26 * 2 ^ 128)] ++ baseOf sevm) M (g + 97)) t_03f0_c5 r ∧ FinalX g r := by
  have h0 := hR.push0
  have hsh := hR.shifts
  have hc0 := cdw_lt sevm 0
  have hN := nodeOf_lt sevm 26
  have hroot' := rootOf_eq sevm hlen
  refine ⟨?r, ?run, ?fin⟩
  case run =>
    unfold baseOf t_03f0_c5
    simp only [List.cons_append, List.nil_append]
    cwalk
    refine rxc_branch_succ ?_ ?_
    · norm_words
      decide
    unfold t_04b4_c5
    cwalk
    refine rxc_branch_succ ?_ ?_
    · norm_words
      rw [ite_eq_left_of_eq_true _ _ (eq_true ⟨hsum, by rw [hroot, hroot']; norm_num⟩)]
      decide
    unfold t_04e9_c5
    cwalk
    refine fx_mstore (i' := 0) (by decide) hs (by decide) (by decide) ?_
    cwalk
    refine rxc_return_any (i := 0) (sz := Bytes.toB256 [32]) (S := []) St.stack ?_
    rw [St.extCost_eq (size_w (i := 0) hs (by decide) (by decide) (Bytes.toB256 [1])),
      show (0 : B256).toNat = 0 by decide, show (Bytes.toB256 [32]).toNat = 32 by decide,
      memExtSize_of_le (by decide) (by decide), Nat.sub_self]
  case fin =>
    refine ⟨_, rfl, ?_, (returnPost_facts _ _ _ _).2.2.2⟩
    rw [(returnPost_facts _ _ _ _).1]
    show ((M.write 0 (Bytes.toB256 [1]).toBytes).read (0 : B256).toNat (Bytes.toB256 [32]).toNat).1 = _
    rw [show (0 : B256).toNat = 0 by decide, show (Bytes.toB256 [32]).toNat = 32 by decide,
      Mem.read_write_word_of_wf hM, show Bytes.toB256 [1] = Nat.toB256 1 by decide]

/-- **The XMSS loop's forward contract**, for a call the specification accepts. -/
theorem xmss_x {sevm : Sevm} {b : Devm} (hlen : sevm.data.length = 4724) (hR : Ready sevm)
    (hsum : sumOf sevm 64 = 122) (hroot : nodeOf sevm 26 = rootOf sevm) : XmssX sevm b := by
  intro g l0 d hJ
  have hl0 := hJ.1
  refine SFunc.RunExactCut.iterate (fs := prog) (sevm := sevm) (C := [4, 2]) (k := 5) prog_5 (by decide)
    (fun m d => JXmss sevm b g (l0 + m) d) (26 - l0) (FinalX g) ?_ ?_ d hJ
  · intro m hm d hJ
    obtain ⟨-, J1, J2, M, hM, hs, rfl⟩ := hJ
    have hlt : l0 + m < 26 := by omega
    obtain ⟨d', run, J1', J2', M', hM', hs', rfl⟩ :=
      xmss_iter (b := b) (J1 := J1) (J2 := J2) (G := g + xmssS (l0 + m + 1)) hlen hR hlt hM hs
    refine ⟨_, ?_, ⟨by omega, J1', J2', M', hM', hs', rfl⟩⟩
    rw [show g + xmssS (l0 + m) = g + xmssS (l0 + m + 1) + 324 by unfold xmssS gXmss; omega]
    exact run
  · intro d hJ
    obtain ⟨-, J1, J2, M, hM, hs, rfl⟩ := hJ
    rw [show l0 + (26 - l0) = 26 by omega, show g + xmssS 26 = g + 97 from rfl]
    obtain ⟨r, run, hfin⟩ := xmss_exit (b := b) (J1 := J1) (J2 := J2) (g := g) hlen hR hsum hroot hM hs
    refine ⟨r, run, ?_, hfin⟩
    rintro d' rfl
    obtain ⟨post, h, -⟩ := hfin
    cases h

end LsfEvm
