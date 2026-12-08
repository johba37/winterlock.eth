import LsfEvm.Inv
import LsfEvm.Steps
import Blanc.Lift.WalkKitSupport
import Blanc.Lift.InvWalkOps

namespace LsfEvm

open Jaune Blanc Blanc.Lift Blanc.Lift.LeanSphincsFVerifier LeanSphincsF

set_option maxHeartbeats 4000000 in
/-- One pass through the XMSS loop's head: a level up the tree (back to the head), or, after 26 levels, the final
check and the return of the word 1. -/
theorem xmss_step {sevm : Sevm} {b d : Devm} {l : Nat} {r : Seg} (hlen : sevm.data.length = 4724)
    (hI : InvXmss sevm b l d) (run : SFunc.RunCut prog sevm [5, 4, 2] d t_03f0_c5 r) :
    Seg.LoopPost 5 (fun d => ∃ l, InvXmss sevm b l d) (Final sevm) r := by
  obtain ⟨hl, J1, J2, M, G, hM, rfl⟩ := hI
  have hidx := idxOf_lt sevm
  have hP := pOf_lt sevm hlen
  have hN := nodeOf_lt sevm l
  have hc0 := cdw_lt sevm 0
  have hcs := cdw_lt sevm (4308 + l * 16)
  have hi0 : idxOf sevm / 2 ^ l < 2 ^ 26 := Nat.lt_of_le_of_lt (Nat.div_le_self _ _) hidx
  have hi1 : idxOf sevm / 2 ^ (l + 1) < 2 ^ 26 := Nat.lt_of_le_of_lt (Nat.div_le_self _ _) hidx
  have hS : sumOf sevm 64 ≤ 192 := sumOf_le sevm 64
  unfold baseOf at run
  unfold t_03f0_c5 at run
  winv at run
  norm_words at run
  rcases ric_branch run with ⟨hz, _, run⟩ | ⟨hnz, _, run⟩
  · have hlt : l < 26 := by
      by_contra h
      simp only [h, ↓reduceIte] at hz
      exact absurd hz (by decide)
    have hsib := path_sib sevm hlen hlt
    unfold t_03fa_c5 at run
    winv at run
    norm_words at run
    rw [kec2 hM] at run
    rw [hash_hi _ (nodeOf sevm (l + 1))] at run
    · obtain ⟨G', rfl⟩ := ric_jumpCut (by decide) run
      refine ⟨l + 1, by omega, _, _, _, G', ?_, rfl⟩
      exact Mem.Wf.extend ((hM.write _ _).write _ _) 0 64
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
  · have hle : l = 26 := by
      by_contra h
      simp only [show l < 26 by omega, ↓reduceIte] at hnz
      exact hnz (by decide)
    subst hle
    unfold t_04b4_c5 at run
    winv at run
    norm_words at run
    rcases ric_branch run with ⟨hz, _, run⟩ | ⟨hnz, _, run⟩
    · exact (run.false_of_noOk (by decide)).elim
    · have hok : sumOf sevm 64 = 122 ∧ nodeOf sevm 26 * 340282366920938463463374607431768211456 =
          cdw sevm 0 / 340282366920938463463374607431768211456 * 340282366920938463463374607431768211456 := by
        by_contra h
        simp only [h, ↓reduceIte] at hnz
        exact hnz (by decide)
      unfold t_04e9_c5 at run
      winv at run
      obtain ⟨post, rfl, hout⟩ := ric_return run
      rw [show (Bytes.toB256 []).toNat = 0 by decide, show (Bytes.toB256 [32]).toNat = 32 by decide,
        Mem.read_write_word_of_wf hM, show Bytes.toB256 [1] = Nat.toB256 1 by decide] at hout
      refine loopPost_of_final sevm ⟨post, rfl, hout, ?_, ?_⟩
      · rw [← sumOf_64, hok.1]; rfl
      · have h2 := hok.2
        rw [rootOf_eq sevm hlen]
        have hN26 := nodeOf_lt sevm 26
        norm_num at h2 hN26 ⊢
        omega

theorem xmss_ok {sevm : Sevm} {b : Devm} (hlen : sevm.data.length = 4724) : XmssOK sevm b :=
  fun l d r hI run =>
    SFunc.RunCutP.loop (k := 5) (C := [4, 2]) prog_5 (by decide) (fun d => ∃ l, InvXmss sevm b l d) (Final sevm)
      (fun _ ⟨_, hI⟩ _ run => xmss_step hlen hI run) d r ⟨l, hI⟩ run

end LsfEvm
