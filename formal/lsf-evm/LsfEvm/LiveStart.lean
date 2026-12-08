import LsfEvm.LiveFors
import LsfEvm.Start

/-!
# Liveness: from the first instruction to the first FORS tree

`mstore(0x40, 0x80)` expands the empty memory to 96 bytes (3 gas and 9 for the expansion), the value check, the
length check, the digest and the leaf index: 319 gas in all, to the FORS loop's head in a state satisfying
`JFors … 0`.
-/

namespace LsfEvm

open Jaune Blanc Blanc.Lift Blanc.Lift.LeanSphincsFVerifier LeanSphincsF

/-- Two stack slots carried over as they are. -/
theorem cons3_congr {a a' b c e e' : B256} {S S' : List B256} (ha : a = a') (he : e = e') (hS : S = S') :
    a :: b :: c :: e :: S = a' :: b :: c :: e' :: S' := by
  subst ha he hS
  rfl

set_option maxHeartbeats 4000000 in
/-- The start, forward: a call with no value and 4,724 bytes of calldata runs from the empty frame to the FORS loop's
head in 319 gas; the FORS loop's forward contract runs it to the end. -/
theorem start_x {sevm : Sevm} {pre : Devm} (fresh : Exec.FreshEntry sevm pre) (hlen : sevm.data.length = 4724)
    (hv : sevm.value = 0) (hR : Ready sevm) (hfors : ForsX sevm pre) {g : Nat}
    (hg : pre.gasLeft = g + forsS sevm 0 + mgap (fsz 0) + 319) :
    ∃ r, SFunc.RunExactCut prog sevm [] pre t_0000_c0 r ∧ FinalX g r := by
  have h0 := hR.push0
  have hsh := hR.shifts
  rw [← pre_eq_St fresh.1 fresh.2 hg.symm]
  have hs0 : (Mem.empty.write 64 (Bytes.toB256 [128]).toBytes).size = 96 := by
    rw [Mem.size_write_of_size (n := 0) rfl (by decide) (B256.length_toBytes _)]
    decide
  refine ex_prefix (d := St pre ?stk ?mem (g + forsS sevm 0 + mgap (fsz 0))) (t := t_0085_c2) (fun r k => ?pre)
    (hfors g 0 _ ?J)
  case pre =>
    unfold t_0000_c0
    cwalk
    refine rxc_mstore (c := 12) (M' := Mem.empty.write 64 (Bytes.toB256 [128]).toBytes)
      (by rw [St.extCost_eq (n := 0) rfl]; decide) (by rw [show (Bytes.toB256 [64]).toNat = 64 by decide]) ?_
    cwalk
    refine rxc_branch_succ ?_ ?_
    · rw [hv]
      decide
    unfold t_000f_c0
    cwalk
    refine rxc_branch_succ ?_ ?_
    · rw [hlen]
      decide
    unfold t_001d_c0
    cwalk
    refine fx_mstore (i' := 0) (by decide) hs0 (by decide) (by decide) ?_
    cwalk
    refine fx_mstore (i' := 32) (by decide) (size_w hs0 (by decide) (by decide) _) (by decide) (by decide) ?_
    cwalk
    refine fx_mstore (i' := 64) (by decide) (size_w (size_w hs0 (by decide) (by decide) _) (by decide) (by decide) _)
      (by decide) (by decide) ?_
    cwalk
    refine fx_keccak (i' := 0) (sz' := 80) (c := 48) (by decide) (by decide)
      (size_w (size_w (size_w hs0 (by decide) (by decide) _) (by decide) (by decide) _) (by decide) (by decide) _)
      (by decide) (by decide) (by decide) (by wroom) ?_
    cwalk 51
    rw [t_0085_c0_eq]
    exact k
  refine ⟨by omega, _, _, _, _, (((Mem.wf_empty.write _ _).write _ _).write _ _).write _ _,
    Blanc.Lift.Mem.reads_data _, rfl,
    size_w (size_w (size_w hs0 (by decide) (by decide) _) (by decide) (by decide) _) (by decide) (by decide) _,
    St_congr (cons3_congr ?_ ?_ ?_) rfl rfl⟩
  · norm_words
    rw [kec_digest (Mem.wf_empty.write _ _), digest_eq sevm hlen, idx_code]
  · decide
  simp only [baseOf]
  norm_words
  rw [kec_digest (Mem.wf_empty.write _ _), digest_eq sevm hlen, pl_word sevm hlen, p_word sevm hlen]
  rfl

end LsfEvm
