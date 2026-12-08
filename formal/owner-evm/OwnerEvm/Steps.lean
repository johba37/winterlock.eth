import OwnerEvm.Mem
import Blanc.Lift.InvWalk
import Blanc.Lift.InvWalkOps
import Blanc.Lift.InvWalkWorld
import Blanc.Lift.WalkInvKit
import Blanc.Lift.WalkSteps
import Blanc.Lift.RunPWalk
import Blanc.Lift.StaticCall

/-! Inversion steps the walks need and Blanc does not state in this form. -/

namespace Blanc.Lift

open Jaune Blanc

variable {fs : List SFunc} {sevm : Sevm} {C : List Nat} {b : Devm} {S : List B256} {M : Mem} {G : Nat} {r : Seg}

/-- `CHAINID`, inverted. -/
theorem ri_chainid {d : Devm} (h : Ninst.Run sevm (St b S M G) (.reg .chainid) d) :
    ∃ G', d = St b (sevm.benvStat.chainId.toB256 :: S) M G' := by
  rcases of_run_reg h with ⟨pc, run⟩
  simp only [Rinst.run, Rinst.runCore] at run
  split at run
  · have hp := Devm.pushBurn_of_pushItem run
    have hs : d.stack = sevm.benvStat.chainId.toB256 :: S := by
      have := hp.stack
      simpa only [Stack.Push, Split, St.stack, List.cons_append, List.nil_append] using this
    have e := St.of_stackRel hp
    rw [hs] at e
    exact ⟨_, e⟩
  · cases run

/-- `STOP` ends the run in the state it is reached in. -/
theorem ric_stop {d : Devm} (run : SFunc.RunCut fs sevm C d (.last .stop) r) : r = .done (.halted d) := by
  cases run with
  | last h =>
    simp only [Linst.Run, Linst.run] at h
    cases h
    rfl

/-- `RETURN` ends the run with the memory window as output; storage and logs are the base's. -/
theorem ric_return {i sz : B256}
    (run : SFunc.RunCut fs sevm C (St b (i :: sz :: S) M G) (.last .return_) r) :
    ∃ post, r = .done (.halted post) ∧ post.output = (M.read i.toNat sz.toNat).1 ∧
      (∀ a, Devm.getStor post a = Devm.getStor b a) ∧ post.logs = b.logs := by
  cases run with
  | last h => exact ⟨_, rfl, ri_return h⟩

/-- A STATICCALL leaves the code of every account that has code. -/
theorem staticcall_code {g t ii is oi os : B256} {d : Devm}
    (h : Ninst.Run sevm (St b (g :: t :: ii :: is :: oi :: os :: S) M G) (.exec .staticcall) d) :
    ∀ a, (b.getCode a).toList ≠ [] → d.getCode a = b.getCode a := by
  obtain ⟨xl, filled, pc, step⟩ := h
  have slotCode : Xlot.Rel Devm.CodePreserve xl := by
    rcases xl with _ | ⟨evm, raw⟩
    · trivial
    · rcases filled with ⟨childRun⟩
      cases raw <;> exact Exec.preserves_getCode childRun
  exact Ninst.codePreserve_effectRec _ slotCode step

end Blanc.Lift
