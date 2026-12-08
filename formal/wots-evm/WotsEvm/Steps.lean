import Blanc.Lift.InvWalk

/-! Inversion steps the walk needs and Blanc does not state in this form. -/

namespace WotsEvm

open Jaune Blanc Blanc.Lift

variable {sevm : Sevm} {b : Devm} {S : List B256} {M : Mem} {G : Nat}

/-- `SLT`, inverted, with its value (Blanc's `ri_slt` forgets it). -/
theorem ri_slt_val {x y : B256} {d : Devm}
    (h : Ninst.Run sevm (St b (x :: y :: S) M G) (.reg .slt) d) :
    ∃ G', d = St b (B256.sltCheck x y :: S) M G' := by
  rcases of_run_reg h with ⟨pc, run⟩
  simp only [Rinst.run, Rinst.runCore] at run
  exact St.of_diff (v := B256.sltCheck) (Devm.diffBurn_of_applyBinary run)

end WotsEvm
