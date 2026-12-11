import OwnerEvm.Call

/-!
# `setSlot`

A successful `setSlot(slot, verifier, key, signature)` is the model's admin operation `set` its arguments name
(`setOp`): the admin key's verifier accepted the operation's digest, word 0 counts one more, and the slot holds the
key with this operation's number as its setting (or nothing, for the zero key).
-/

namespace OwnerEvm

open Jaune Blanc Blanc.Lift Blanc.Lift.AdminOwner

/-- The operation `setSlot(slot, wasVerifier, wasKey, verifier, key, signature)` asks for: slot `slot - 1` of the
model, expected to hold (wasVerifier, wasKey) or to be empty when that key is 0, and given (verifier, key) or
emptied when that key is 0. -/
def setOp (sevm : Sevm) : Owner.Op :=
  .set ⟨(cdw sevm 4 - 1) % 3, Nat.mod_lt _ (by decide)⟩ (optKey (cdw sevm 36 % 2 ^ 160) (cdw sevm 68))
    (optKey (cdw sevm 100 % 2 ^ 160) (cdw sevm 132))

theorem setOp_eq {sevm : Sevm} (hs : 1 ≤ cdw sevm 4 ∧ cdw sevm 4 ≤ 3) :
    setOp sevm = .set ⟨cdw sevm 4 - 1, by omega⟩ (optKey (cdw sevm 36 % 2 ^ 160) (cdw sevm 68))
      (optKey (cdw sevm 100 % 2 ^ 160) (cdw sevm 132)) := by
  simp only [setOp, Nat.mod_eq_of_lt (show cdw sevm 4 - 1 < 3 by omega)]

set_option maxHeartbeats 1000000 in
theorem setSlot_refines {sevm : Sevm} {pre post : Devm} {w : Owner.World} {e : Owner.Env}
    (image : sevm.code = code) (fresh : Exec.FreshEntry sevm pre) (fork : CoveredFork sevm.benvStat.fork)
    (sound : Sound w e sevm pre) (run : Exec 0 sevm pre (.ok post)) (hsel : selector sevm = 0x8acdb3b6) :
    ∃ sig, Owner.step w e (stateOf (sto pre sevm.currentTarget)) (.admin (setOp sevm) sig []) =
      some (stateOf (sto post sevm.currentTarget)) := by
  have hS : ShanghaiOnwards sevm.benvStat.fork := fork.shanghaiOnwards
  obtain ⟨f, hf, srun⟩ := lifted image run
  have hf0 : prog[0]? = some t_0000_c0 := rfl
  rw [hf0] at hf
  cases hf
  rw [St.self fresh.1 fresh.2] at srun
  have runC := SFunc.Run.cut srun
  clear srun
  have hc0 := cdw_lt sevm 0
  have hc4 := cdw_lt sevm 4
  have hc68 := cdw_lt sevm 68
  have hc132 := cdw_lt sevm 132
  have hσ0 := sto_lt pre sevm.currentTarget 0
  unfold selector at hsel
  simp only [Nat.reducePow] at hsel hc0 hc4 hc68 hc132 hσ0
  ow at runC
  obr runC with hv
  ow at runC
  rcases ric_branch runC with ⟨hd0, _, runC⟩ | ⟨hd0, _, runC⟩
  swap
  · exfalso
    onorm at hd0
    omega
  clear hd0 hv
  ow at runC
  obr runC with hslot
  ow at runC
  obr runC with hwempty
  ow at runC
  obr runC with hempty
  ow at runC
  obr runC with hnum
  ow at runC
  okec at runC
  onorm at runC hslot hwempty hempty hnum
  mem_simp at runC
  ow at runC
  trace_state
  sorry

end OwnerEvm
