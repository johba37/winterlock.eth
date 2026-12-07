import WotsEvm.Inv
import WotsEvm.Lemmas

/-!
# The digit sum (entry 3, pc `0x1b0`)

One iteration from `Inv3 i`, for `i < 48`, adds digit `i` (back to the head with `Inv3 (i + 1)`). At `i = 48` it
compares the sum with 431 and enters the chain loop with `Inv6 0`.
-/

namespace WotsEvm

open Jaune Blanc Blanc.Lift Blanc.Lift.WotsVerifierD6 Wots

theorem digit_step {sevm : Sevm} {b d : Devm} {i : Nat} {r : Seg} (hc : Checked sevm)
    (hchain : ChainOK sevm b) (hI : Inv3 sevm b i d) (run : SFunc.RunCut prog sevm [3] d t_01b0_c3 r) :
    Seg.LoopPost 3 (fun d => ∃ i, Inv3 sevm b i d) (Final sevm) r := by
  sorry

theorem digit_ok {sevm : Sevm} {b : Devm} (hc : Checked sevm) (hchain : ChainOK sevm b) : DigitOK sevm b :=
  fun i d r hI run =>
    SFunc.RunCutP.loop (k := 3) (C := []) prog_3 (by decide) (fun d => ∃ i, Inv3 sevm b i d) (Final sevm)
      (fun _ ⟨_, hI⟩ _ run => digit_step hc hchain hI run) d r ⟨i, hI⟩ run

end WotsEvm
