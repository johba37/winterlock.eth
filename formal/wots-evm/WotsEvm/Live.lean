import WotsEvm.LiveStart
import WotsEvm.LiveDigit
import WotsEvm.LiveChain
import WotsEvm.LiveClimb
import WotsEvm.LiveGas
import WotsEvm.Jumps
import WotsEvm.Main
import Blanc.ExecDeterminism

/-!
# Every call that passes the checks succeeds, at an exact gas cost

`WotsEvm.succeeds`, the converse of `WotsEvm.checks` and `WotsEvm.returns`: a call of `WotsVerifierD6`'s runtime
whose inputs pass the code's checks (`Checked`), on a fork with `PUSH0` and the shifts (`Ready`), given
`49,843 + 261 · nLOf` gas or more, succeeds: every execution of it ends in the same successful result, which returns
the specification's word and leaves exactly the gas above that amount. `nLOf` is the number of path nodes, the
signature's length less 1,176, divided by 24.

The run is built forward, loop by loop (`LiveStart`, `LiveDigit`, `LiveChain`, `LiveClimb`), and lifted to the EVM
semantics by Blanc's exact-gas lifter, which also needs the certificate's jump destinations checked (`Jumps`).
-/

namespace WotsEvm

open Jaune Blanc Blanc.Lift Blanc.Lift.WotsVerifierD6 Wots

theorem succeeds {sevm : Sevm} {pre : Devm} (H : Hashes) (hk : H.keccak256 = keccakWords)
    (image : sevm.code = code) (fresh : Exec.FreshEntry sevm pre) (hL : sevm.data.length < 2 ^ 64)
    (hc : Checked sevm) (hR : Ready sevm) {g : Nat} (hg : pre.gasLeft = g + 49843 + 261 * nLOf sevm) :
    ∃ post w, Nonempty (Exec 0 sevm pre (.ok post)) ∧ (∀ out, Exec 0 sevm pre out → out = .ok post) ∧
      sharedComputeRoot H (cdWord sevm 4) (cdWord sevm 36) (cdWord sevm 68) (cdWord sevm 100) (sigOf sevm) =
        .word w ∧
      post.output = (Nat.toB256 w).toBytes ∧ post.gasLeft = g := by
  have hdigit : DigitX sevm pre := digit_x hR (chain_x hc hR (climb_x hc hR) (step_x hc hR))
  have hg' : pre.gasLeft = g + gStart + digitGas sevm 0 := by
    have := total_gas (sevm := sevm)
    omega
  obtain ⟨r, run, post, rfl, hout, hgas⟩ := start_x fresh hL hc hR hdigit hg'
  have srun : SProg.RunExact prog sevm pre post :=
    ⟨t_0000_c0, rfl, SFunc.runExact_iff_runExactCut_nil.mpr run⟩
  obtain ⟨ex⟩ := lift_exact_noExec cert_check jumps_ok image noExec srun
  exact ⟨post, resultOf sevm, ⟨ex⟩, fun _ e => Exec.result_unique e ex,
    (sharedComputeRoot_hk hk hc).trans (spec_value hc), hout, hgas⟩

end WotsEvm
