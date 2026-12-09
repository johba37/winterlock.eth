import OwnerV.Check
import Blanc.Lift.Exact

/-! The certificate's jump destinations are valid (`Cert.jumpsOk`), which Blanc's exact-gas lifter needs and the
safety lifter does not: one kernel decision per entry, over the same code tries as `OwnerV/Check.lean`. -/

namespace Blanc.Lift.AdminOwner

open Jaune

theorem jumps_0 :
    jumpsOkNode code (Cert.entries cert) t_0000_c0 [] = true := by
  rw [← jumpsOkNodeT_eq codeTries]
  decide +kernel

theorem jumps_1 :
    jumpsOkNode code (Cert.entries cert) t_02cb_c1 [.unk, .unk, .unk, .unk, .unk, .unk, .unk, .unk, .unk, .unk, .unk, .unk, .unk] = true := by
  rw [← jumpsOkNodeT_eq codeTries]
  decide +kernel

theorem jumps_2 :
    jumpsOkNode code (Cert.entries cert) t_0312_c2 [.unk, .unk, .unk, .unk, .unk, .unk, .unk, .unk, .unk, .unk] = true := by
  rw [← jumpsOkNodeT_eq codeTries]
  decide +kernel

theorem jumps_3 :
    jumpsOkNode code (Cert.entries cert) t_046e_c3 [.unk, .unk, .unk, .unk, .unk, .unk, .unk, .unk, .unk, .unk, .unk, .unk] = true := by
  rw [← jumpsOkNodeT_eq codeTries]
  decide +kernel

theorem jumps_4 :
    jumpsOkNode code (Cert.entries cert) t_05a2_c4 [.unk, .unk, .unk] = true := by
  rw [← jumpsOkNodeT_eq codeTries]
  decide +kernel

theorem jumps_5 :
    jumpsOkNode code (Cert.entries cert) t_0698_c5 [.unk, .unk, .unk, .unk, .unk, .unk] = true := by
  rw [← jumpsOkNodeT_eq codeTries]
  decide +kernel

theorem jumps_ok : Cert.jumpsOk code cert = true := by
  unfold Cert.jumpsOk
  rw [List.all_eq_true]
  intro p hp
  simp only [cert, List.mem_cons, List.not_mem_nil, or_false] at hp
  rcases hp with rfl | rfl | rfl | rfl | rfl | rfl
  · exact jumps_0
  · exact jumps_1
  · exact jumps_2
  · exact jumps_3
  · exact jumps_4
  · exact jumps_5

end Blanc.Lift.AdminOwner
