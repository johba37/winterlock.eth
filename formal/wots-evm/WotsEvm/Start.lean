import WotsEvm.Inv
import WotsEvm.Lemmas

/-!
# From the first instruction to the digit-sum loop

After the input checks (`WotsEvm.checks` walks the same code), the code hashes the message digest and enters the
digit-sum loop with `Inv3 0`.
-/

namespace WotsEvm

open Jaune Blanc Blanc.Lift Blanc.Lift.WotsVerifierD6 Wots

theorem start {sevm : Sevm} {pre post : Devm}
    (image : sevm.code = code) (fresh : Exec.FreshEntry sevm pre) (hL : sevm.data.length < 2 ^ 64)
    (run : Exec 0 sevm pre (.ok post)) :
    ∃ d, Inv3 sevm pre 0 d ∧ SFunc.RunCut prog sevm [] d t_01b0_c3 (.done (.halted post)) := by
  sorry

end WotsEvm
