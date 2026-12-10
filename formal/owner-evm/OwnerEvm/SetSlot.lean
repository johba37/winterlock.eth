import OwnerEvm.Call

/-!
# `setSlot`

A successful `setSlot(slot, verifier, key, signature)` is the model's admin operation `set` its arguments name
(`setOp`): the admin key's verifier accepted the operation's digest, word 0 counts one more, and the slot holds the
key with this operation's number as its setting (or nothing, for the zero key).
-/

namespace OwnerEvm

open Jaune Blanc Blanc.Lift Blanc.Lift.AdminOwner

/-- The operation `setSlot(slot, verifier, key, signature)` asks for: slot `slot - 1` of the model, emptied when the
key is 0. -/
def setOp (sevm : Sevm) : Owner.Op :=
  .set ⟨(cdw sevm 4 - 1) % 3, Nat.mod_lt _ (by decide)⟩
    (if cdw sevm 68 = 0 then none else some ⟨cdw sevm 36 % 2 ^ 160, cdw sevm 68⟩)

theorem setOp_eq {sevm : Sevm} (hs : 1 ≤ cdw sevm 4 ∧ cdw sevm 4 ≤ 3) :
    setOp sevm = .set ⟨cdw sevm 4 - 1, by omega⟩
      (if cdw sevm 68 = 0 then none else some ⟨cdw sevm 36 % 2 ^ 160, cdw sevm 68⟩) := by
  simp only [setOp, Nat.mod_eq_of_lt (show cdw sevm 4 - 1 < 3 by omega)]

/-- The slot digest, as the code lays it out in memory. -/
theorem digest_set_code (owner number s ver key : Nat) (hs : 1 ≤ s ∧ s ≤ 3) (hempty : key = 0 → ver = 0) :
    kec (toU8 (be 32 0x915586842cb1fde5f13adc96c9fddbefd48b4d4b80211d855975867e21d23dec) ++ (toU8 (be 32 owner) ++
      (toU8 (be 32 number) ++ (toU8 (be 32 s) ++ (toU8 (be 32 ver) ++ toU8 (be 32 key)))))) =
      digest (.admin owner number (.set ⟨s - 1, by omega⟩ (if key = 0 then none else some ⟨ver, key⟩))) := by
  have hs' : s - 1 + 1 = s := by omega
  simp only [← toU8_append, kec_toU8, digest, SLOT_DOMAIN, hs']
  by_cases hk : key = 0
  · have := hempty hk
    subst hk
    subst this
    simp only [↓reduceIte, Option.elim, List.append_assoc]
  · simp only [hk, ↓reduceIte, Option.elim, List.append_assoc]

set_option maxHeartbeats 1000000 in
theorem setSlot_refines {sevm : Sevm} {pre post : Devm} {w : Owner.World} {e : Owner.Env}
    (image : sevm.code = code) (fresh : Exec.FreshEntry sevm pre) (fork : CoveredFork sevm.benvStat.fork)
    (sound : Sound w e sevm pre) (run : Exec 0 sevm pre (.ok post)) (hsel : selector sevm = 0xc9e164a0) :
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
  have hσ0 := sto_lt pre sevm.currentTarget 0
  unfold selector at hsel
  simp only [Nat.reducePow] at hsel hc0 hc4 hc68 hσ0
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
  obr runC with hempty
  ow at runC
  obr runC with hnum
  ow at runC
  okec at runC
  onorm at runC hslot hempty hnum
  mem_simp at runC
  ow at runC
  ocall runC with d1 flag out hpost hlen hans hcode
  ow at runC
  obr runC with hok
  ow at runC
  obr runC with hrds
  ow at runC
  obr runC with hone
  ow at runC
  have hend := ric_stop runC
  clear runC
  -- the admin key's verifier answered the word 1
  have h1 : flag = 1 := hpost.flag.resolve_left hok
  have hrds' := eqCheck_ne_zero hrds
  rw [hpost.returnData] at hrds'
  have hout32 : out.length = 32 := out_length hlen (by norm_num) (by rw [hrds']; rfl)
  have hone' := eqCheck_ne_zero hone
  onorm at hone' hend
  rw [List.take_of_length_le (Nat.le_of_eq hout32)] at hone'
  mem_simp at hone'
  have hout : out = toU8 (be 32 1) := word_out hout32 hone'
  have hans' := hans h1
  clear hans hone hone' hrds hrds' hok
  onorm at hans'
  mem_simp_kds at hans'
  have hs : 1 ≤ cdw sevm 4 ∧ cdw sevm 4 ≤ 3 := by omega
  have hemp : cdw sevm 68 = 0 → cdw sevm 36 % 1461501637330902918203684832716283019655932542976 = 0 := by
    intro h0
    rw [h0] at hempty
    by_contra hne
    rw [if_pos hne] at hempty
    omega
  rw [digest_set_code _ _ _ _ _ hs hemp] at hans'
  have same : SameContracts pre (afterSload sevm (afterSload sevm pre (Nat.toB256 0)) (Nat.toB256 1)) :=
    ((SameContracts.refl pre).sload _).sload _
  have hver := sound.verify_admin same (sto pre sevm.currentTarget) _ (by rw [sliceD_length]; omega) hans' hout
  clear hans' hcode
  -- the storage after the call
  injection hend with hend
  injection hend with hend
  obtain ⟨V, hσ', hV⟩ : ∃ V, (∀ k, sto post sevm.currentTarget k =
      if k % 2 ^ 256 = (cdw sevm 4 * 2 + 1) % 2 ^ 256 then cdw sevm 68 % 2 ^ 256
      else if k % 2 ^ 256 = cdw sevm 4 * 2 % 2 ^ 256 then V % 2 ^ 256
      else if k % 2 ^ 256 = 0 % 2 ^ 256 then (sto pre sevm.currentTarget 0 + 1) % 2 ^ 256
      else sto pre sevm.currentTarget k) ∧
      V = cdw sevm 36 % 1461501637330902918203684832716283019655932542976 * 2 ^ 96 +
        (sto pre sevm.currentTarget 0 % 2 ^ 24 + 1) * (if cdw sevm 68 = 0 then 0 else 1) := by
    refine ⟨?V, fun k => ?h1, ?h2⟩
    case h1 =>
      rw [hend]
      simp only [sto_St, sto_addLog, sto_afterSstore, sto_of_stor hpost.stor, sto_afterSload]
      with_reducible rfl
    case h2 =>
      by_cases hk : cdw sevm 68 = 0
      · simp only [hk, not_true_eq_false, ↓reduceIte]
        omega
      · simp only [hk, not_false_eq_true, ↓reduceIte]
        omega
  clear hend hpost
  have hstate := stateOf_set (σ := sto pre sevm.currentTarget) (σ' := sto post sevm.currentTarget)
    (s := cdw sevm 4) (ver := cdw sevm 36 % 1461501637330902918203684832716283019655932542976)
    (key := cdw sevm 68) (V := V) hs (by omega) (by norm_num; exact hc68) (by norm_num; exact hσ0)
    (by norm_num; omega) hV hemp hσ'
  exact ⟨_, by rw [setOp_eq hs]; exact step_admin (newSig := []) hver rfl hstate⟩

end OwnerEvm
