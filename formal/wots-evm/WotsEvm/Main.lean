import WotsEvm.Start
import WotsEvm.DigitSum
import WotsEvm.Chain
import WotsEvm.Climb
import WotsEvm.Spec6

/-!
# What every successful call returns

`WotsEvm.returns`: a successful execution of `WotsVerifierD6`'s runtime returns, as its 32-byte output, the word
the specification's `sharedComputeRoot` gives for the call's arguments, with keccak256 as the hash.
-/

namespace WotsEvm

open Jaune Blanc Blanc.Lift Blanc.Lift.WotsVerifierD6 Wots

theorem returns {sevm : Sevm} {pre post : Devm} (H : Hashes) (hk : H.keccak256 = keccakWords)
    (image : sevm.code = code) (fresh : Exec.FreshEntry sevm pre) (hL : sevm.data.length < 2 ^ 64)
    (run : Exec 0 sevm pre (.ok post)) :
    ∃ w, sharedComputeRoot H (cdWord sevm 4) (cdWord sevm 36) (cdWord sevm 68) (cdWord sevm 100) (sigOf sevm) =
        .word w ∧ post.output = (Nat.toB256 w).toBytes := by
  have hc := checked image fresh hL run
  obtain ⟨d, hI, runC⟩ := start image fresh hL run
  obtain ⟨post', he, hout⟩ :=
    digit_ok hc (chain_ok hc (climb_ok hc) (inner_ok hc)) 0 d _ hI runC
  cases he
  exact ⟨resultOf sevm, (sharedComputeRoot_hk hk hc).trans (spec_value hc), hout⟩

end WotsEvm
