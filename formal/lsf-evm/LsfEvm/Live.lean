import LsfEvm.LiveStart
import LsfEvm.Jumps
import LsfEvm.Main
import Blanc.ExecDeterminism

/-!
# Every call the specification accepts succeeds, at an exact gas cost

`LsfEvm.succeeds`, the converse of `LsfEvm.returns`: a call of `LeanSphincsFVerifier`'s runtime whose calldata the
specification accepts (`LeanSphincsF.verifyCall Hk`, with keccak256 as Jaune computes it), with no value sent, on a fork
with `PUSH0` and the shifts (`Ready`), given 96,703 gas or more, succeeds: every execution of it ends in the same
successful result, which returns the word 1 and leaves exactly the gas above 96,703.

The gas is the same for every accepted call. Chain `i` takes `3 - digit i` steps, and the digits of an accepted
codeword add up to the target 122, so the chains take 64 · 3 − 122 = 70 steps in all (`total_gas`).

The run is built forward, loop by loop (`LiveXmss`, `LiveChain`, `LiveFors`, `LiveStart`), and lifted to the EVM
semantics by Blanc's exact-gas lifter, which also needs the certificate's jump destinations checked (`Jumps`).
-/

namespace LsfEvm

open Jaune Blanc Blanc.Lift Blanc.Lift.LeanSphincsFVerifier LeanSphincsF

theorem sumOf_mono (sevm : Sevm) {i : Nat} : ∀ j, i ≤ j → sumOf sevm i ≤ sumOf sevm j := by
  intro j hij
  induction j with
  | zero => rw [Nat.le_zero.mp hij]
  | succ j ih =>
    rcases Nat.lt_or_eq_of_le hij with h | h
    · rw [sumOf_succ]
      exact Nat.le_trans (ih (by omega)) (Nat.le_add_right _ _)
    · rw [h]

/-- The chain loop's instruction gas, with the steps counted through the digit sums. -/
theorem chainS_sum (sevm : Sevm) : ∀ j, j ≤ 64 →
    chainS sevm (64 - j) + 162 * (sumOf sevm 64 - sumOf sevm (64 - j)) = j * 682 + gChainExit + xmssS 0
  | 0, _ => by
    rw [Nat.sub_zero, chainS_64, Nat.sub_self]
    omega
  | j + 1, hj => by
    have hi : 64 - (j + 1) < 64 := by omega
    have e : 64 - (j + 1) + 1 = 64 - j := by omega
    have ih := chainS_sum sevm j (by omega)
    have hd := digit_lt (xOf sevm) (64 - (j + 1))
    have hs := sumOf_succ sevm (64 - (j + 1))
    rw [e] at hs
    have hm := sumOf_mono sevm (i := 64 - j) 64 (by omega)
    rw [chainS_lt sevm hi, e]
    unfold gChainBody gStep gStepExit
    omega

/-- **The total**, for a call whose digits add up to the target: 96,703 gas from the first instruction to the
return. -/
theorem total_gas (sevm : Sevm) (hsum : sumOf sevm 64 = 122) : forsS sevm 0 + mgap (fsz 0) + 319 = 96703 := by
  have h := chainS_sum sevm 64 le_rfl
  rw [Nat.sub_self, hsum, show sumOf sevm 0 = 0 from rfl] at h
  rw [show mgap (fsz 0) = 178 by decide]
  unfold forsS gTreeBody gNode gNodeExit gForsExit
  unfold gChainExit xmssS gXmss gXmssExit at h
  omega

theorem len_of_verifyCall {sevm : Sevm} (h : verifyCall Hk (sevm.data.map UInt8.toNat) = true) :
    sevm.data.length = 4724 := by
  unfold verifyCall at h
  rw [Bool.and_eq_true, beq_iff_eq, List.length_map] at h
  exact h.1

/-- **Liveness**: a call the specification accepts, with no value sent and 96,703 gas or more, on a fork with `PUSH0`
and the shifts, succeeds; every execution of it ends in the same result, which returns the word 1 and leaves exactly
the gas above 96,703. -/
theorem succeeds {sevm : Sevm} {pre : Devm} (image : sevm.code = code) (fresh : Exec.FreshEntry sevm pre)
    (hR : Ready sevm) (hv : sevm.value = 0) (hacc : verifyCall Hk (sevm.data.map UInt8.toNat) = true) {g : Nat}
    (hg : pre.gasLeft = g + 96703) :
    ∃ post, Nonempty (Exec 0 sevm pre (.ok post)) ∧ (∀ out, Exec 0 sevm pre out → out = .ok post) ∧
      post.output = (Nat.toB256 1).toBytes ∧ post.gasLeft = g := by
  have hlen := len_of_verifyCall hacc
  rw [show sevm.data.map UInt8.toNat = cdN sevm from rfl, verifyCall_eq hlen, Bool.and_eq_true, beq_iff_eq,
    beq_iff_eq] at hacc
  obtain ⟨hsum, hroot⟩ := hacc
  have hsum' : sumOf sevm 64 = 122 := hsum
  have hf := fors_x hlen hR (node_x hlen hR) (chain_x hlen hR (step_x hlen hR) (xmss_x (b := pre) hlen hR hsum' hroot))
  obtain ⟨r, run, post, rfl, hout, hgas⟩ := start_x fresh hlen hv hR hf (g := g)
    (by rw [hg, ← total_gas sevm hsum']; omega)
  have srun : SProg.RunExact prog sevm pre post :=
    ⟨t_0000_c0, rfl, SFunc.runExact_iff_runExactCut_nil.mpr run⟩
  obtain ⟨ex⟩ := lift_exact_noExec cert_check jumps_ok image noExec srun
  exact ⟨post, ⟨ex⟩, fun _ e => Exec.result_unique e ex, hout, hgas⟩

end LsfEvm
