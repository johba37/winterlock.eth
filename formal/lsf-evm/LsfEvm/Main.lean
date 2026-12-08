import LsfEvm.Start

/-!
# What every successful call means

`LsfEvm.returns`: if a call to `LeanSphincsFVerifier`'s runtime succeeds, the specification `LeanSphincsF.verifyCall`
accepts the call's calldata, with keccak256 (the EVM model's own) as the hash, and the output is the word 1.

The calldata is the public key (32 bytes: root ‖ P), the 32-byte message and the 4,660-byte signature.
-/

namespace LsfEvm

open Jaune Blanc Blanc.Lift Blanc.Lift.LeanSphincsFVerifier LeanSphincsF

theorem returns {sevm : Sevm} {pre post : Devm}
    (image : sevm.code = code) (fresh : Exec.FreshEntry sevm pre) (hL : sevm.data.length < 2 ^ 64)
    (run : Exec 0 sevm pre (.ok post)) :
    verifyCall Hk (sevm.data.map UInt8.toNat) = true ∧ post.output = (Nat.toB256 1).toBytes := by
  obtain ⟨hlen, d, hI, runC⟩ := start image fresh hL run
  obtain ⟨post', he, hout, hsum, hroot⟩ := fors_ok hlen 0 d _ hI runC
  cases he
  refine ⟨?_, hout⟩
  rw [show sevm.data.map UInt8.toNat = cdN sevm from rfl, verifyCall_eq hlen, hsum, hroot]
  simp

end LsfEvm
