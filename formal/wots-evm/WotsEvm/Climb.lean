import WotsEvm.Inv
import WotsEvm.Lemmas

/-!
# The Merkle climb (entry 7, pc `0x2fd`)

One iteration from `Inv7 l` either climbs one level (back to the head with `Inv7 (l + 1)`) or, at `l = nLOf`,
returns `node * hit` (`Final`).
-/

namespace WotsEvm

open Jaune Blanc Blanc.Lift Blanc.Lift.WotsVerifierD6 Wots

theorem climb_step {sevm : Sevm} {b d : Devm} {l : Nat} {r : Seg} (hc : Checked sevm) (hI : Inv7 sevm b l d)
    (run : SFunc.RunCut prog sevm [7, 6, 3] d t_02fd_c7 r) :
    Seg.LoopPost 7 (fun d => ∃ l, Inv7 sevm b l d) (Final sevm) r := by
  sorry

theorem climb_ok {sevm : Sevm} {b : Devm} (hc : Checked sevm) : ClimbOK sevm b :=
  fun l d r hI run =>
    SFunc.RunCutP.loop (k := 7) (C := [6, 3]) prog_7 (by decide) (fun d => ∃ l, Inv7 sevm b l d) (Final sevm)
      (fun _ ⟨_, hI⟩ _ run => climb_step hc hI run) d r ⟨l, hI⟩ run

end WotsEvm
