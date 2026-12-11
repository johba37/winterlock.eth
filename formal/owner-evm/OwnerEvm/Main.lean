import OwnerEvm.SetSlot
import OwnerEvm.Update
import OwnerEvm.Enroll
import OwnerEvm.Query

/-!
# What every successful call means

`OwnerEvm.refines`: when a call to `AdminOwner`'s runtime bytes succeeds, on Prague, Osaka, BPO1 or BPO2, then
either

- the owner's storage after the call is the model's state after one step from its state before the call
  (`setSlot`, `update`, `enroll`), or
- every account's storage is as it was, the call returns its own selector, and a query that counts in the model is
  about the hash asked (`isValidSignature`, both forms): Safe's EIP-712 hash, on this chain and for the query's
  Safe, of a transaction with the query's nonce or of a message.

The one assumption is `Sound`: the model's world accepts at least what the contracts on the chain accept. The query's
Safe is the one its signature names; who calls is not part of the statement.

The theorem is about one call. That what holds for the model (`../owner`) holds for the owner's storage over time is
a step outside Lean: it also needs the proxy to start each owner as the model does and to pass every call to these
bytes, `Sound` at every call, and that nothing else changes this storage.
-/

namespace OwnerEvm

open Jaune Blanc Blanc.Lift Blanc.Lift.AdminOwner

/-- A call with none of the five selectors reverts. -/
theorem selector_cases {sevm : Sevm} {pre post : Devm} (image : sevm.code = code)
    (fresh : Exec.FreshEntry sevm pre) (fork : CoveredFork sevm.benvStat.fork) (run : Exec 0 sevm pre (.ok post)) :
    selector sevm = 0x8acdb3b6 ∨ selector sevm = 0xa272d2cb ∨ selector sevm = 0x811adf4f ∨
      selector sevm = 0x1626ba7e ∨ selector sevm = 0x20c13b0b := by
  have hS : ShanghaiOnwards sevm.benvStat.fork := fork.shanghaiOnwards
  by_contra hno
  unfold selector at hno
  obtain ⟨f, hf, srun⟩ := lifted image run
  have hf0 : prog[0]? = some t_0000_c0 := rfl
  rw [hf0] at hf
  cases hf
  rw [St.self fresh.1 fresh.2] at srun
  have runC := SFunc.Run.cut srun
  clear srun
  have hc0 := cdw_lt sevm 0
  simp only [Nat.reducePow, not_or] at hno hc0
  obtain ⟨n1, n2, n3, n4, n5⟩ := hno
  ow at runC
  obr runC with hv
  ow at runC
  rcases ric_branch runC with ⟨hd, _, runC⟩ | ⟨hd, _, runC⟩
  · onorm at hd
    omega
  ow at runC
  rcases ric_branch runC with ⟨hd, _, runC⟩ | ⟨hd, _, runC⟩
  · onorm at hd
    omega
  ow at runC
  rcases ric_branch runC with ⟨hd, _, runC⟩ | ⟨hd, _, runC⟩
  · onorm at hd
    omega
  ow at runC
  obrto runC with hd
  · onorm at hd
    ow at runC
    rcases ric_branch runC with ⟨hd', _, runC⟩ | ⟨hd', _, runC⟩
    · exact (SFunc.RunCutP.false_of_noOk runC (by decide)).elim
    · onorm at hd'
      omega
  · onorm at hd
    omega

/-- Every successful call of the owner's bytes is a step of the model, or a query that counts in it. -/
theorem refines {sevm : Sevm} {pre post : Devm} {w : Owner.World} {e : Owner.Env}
    (image : sevm.code = code) (fresh : Exec.FreshEntry sevm pre) (fork : CoveredFork sevm.benvStat.fork)
    (sound : Sound w e sevm pre) (run : Exec 0 sevm pre (.ok post)) :
    (∃ c, Owner.step w e (stateOf (sto pre sevm.currentTarget)) c = some (stateOf (sto post sevm.currentTarget))) ∨
      ((∀ a, Devm.getStor post a = Devm.getStor pre a) ∧ post.output = toU8 (be 32 (selector sevm * 2 ^ 224)) ∧
        ∃ q, Owner.counts w e (stateOf (sto pre sevm.currentTarget)) q = true ∧ About e.chain q (asked sevm)) := by
  rcases selector_cases image fresh fork run with h | h | h | h | h
  · obtain ⟨_, h⟩ := setSlot_refines image fresh fork sound run h
    exact .inl ⟨_, h⟩
  · obtain ⟨_, _, h⟩ := update_refines image fresh fork sound run h
    exact .inl ⟨_, h⟩
  · obtain ⟨_, h⟩ := enroll_refines image fresh fork sound run h
    exact .inl ⟨_, h⟩
  · exact .inr (query_refines image fresh fork sound run (.inl h))
  · exact .inr (query_refines image fresh fork sound run (.inr h))

end OwnerEvm
