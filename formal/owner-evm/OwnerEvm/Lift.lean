import OwnerV.Check
import OwnerEvm.Prog
import Blanc.Lift.Sound
import Blanc.Lift.StaticcallCapability
import Blanc.Lift.CallRestriction
import Blanc.Lift.InvWalkWorld

/-!
# From an execution of the bytes to a run of the lifted program

Blanc's soundness theorem for code whose only call is STATICCALL (`lift_sound_inM_staticcall`), at `AdminOwner`'s
certificate: a successful execution of the runtime bytes from pc 0 is a run of the lifted program, on any fork.
-/

namespace Blanc.Lift.AdminOwner

open Jaune Blanc Blanc.Lift

/-- Every external call in the lifted program is a STATICCALL. -/
theorem cert_execs_staticcall : ∀ f ∈ cert.prog, f.execsSatisfy Blanc.Lift.Xinst.isStaticcall = true := by
  intro f member
  simp only [Cert.prog, cert, List.map_cons, List.map_nil, List.mem_cons, List.not_mem_nil, or_false] at member
  rcases member with rfl | rfl | rfl | rfl | rfl | rfl
  all_goals decide +kernel

theorem lifted {sevm : Sevm} {pre post : Devm} (image : sevm.code = code) (run : Exec 0 sevm pre (.ok post)) :
    SProg.Run prog sevm pre post := by
  refine (lift_sound_inM_staticcall (allowed := Blanc.Lift.Xinst.isStaticcall) (Cert.checkedM_of_check cert_check)
    ⟨_, _, _, rfl, rfl, rfl, rfl⟩ image ?_ cert_execs_staticcall run).mono StepIn.toRun
  intro x admitted
  cases x <;> simp_all only [Blanc.Lift.Xinst.isStaticcall, Bool.false_eq_true]

end Blanc.Lift.AdminOwner
