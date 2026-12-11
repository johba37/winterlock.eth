import OwnerEvm.Call

/-!
# `update`

A successful `update(verifier, key, reset, signature, newSignature)` is the model's admin operation `update` its
arguments name (`updateOp`): the admin key's verifier accepted the operation's digest; the new key is the admin key
itself, or its own verifier accepted the same digest; words 0 and 1 hold the new key and the counter one higher; a
reset empties the slots.
-/

namespace OwnerEvm

open Jaune Blanc Blanc.Lift Blanc.Lift.AdminOwner

/-- The operation `update(verifier, key, reset, signature, newSignature)` asks for. -/
def updateOp (sevm : Sevm) : Owner.Op :=
  .update ⟨cdw sevm 4 % 2 ^ 160, cdw sevm 36⟩ (decide (¬cdw sevm 68 = 0))

/-- The update digest, as the code lays it out in memory. -/
theorem digest_update_code (owner number ver key c : Nat) :
    kec (toU8 (be 32 0x063e6325ca3bcc3aa2243aab7d437c235d02f6987f2aaa720d0c12cc17633a00) ++ (toU8 (be 32 owner) ++
      (toU8 (be 32 number) ++ (toU8 (be 32 ver) ++ (toU8 (be 32 key) ++
        toU8 (be 32 (if ¬c = 0 then 1 else 0))))))) =
      digest (.admin owner number (.update ⟨ver, key⟩ (decide (¬c = 0)))) := by
  simp only [← toU8_append, kec_toU8, digest, UPDATE_DOMAIN, decide_eq_true_eq, List.append_assoc]

/-- The end of `update`, from the jump both paths take: words 0 and 1 are written, a reset clears words 2, 4
and 6, and the log is emitted. -/
theorem update_tail {sevm : Sevm} {b post : Devm} {x0 x1 x2 num ak w96 ver : B256} {cnt reset key c4 : Nat}
    {S : List B256} {M : Mem} {G : Nat} (hS : ShanghaiOnwards sevm.benvStat.fork)
    (runC : SFunc.RunCut prog sevm []
      (St b (x0 :: x1 :: x2 :: num :: Nat.toB256 cnt :: ak :: w96 :: Nat.toB256 reset :: Nat.toB256 key :: ver ::
        Nat.toB256 c4 :: S) M G) t_0356_c1 (.done (.halted post))) :
    ∀ k, sto post sevm.currentTarget k =
      if ¬reset % 2 ^ 256 = 0 ∧ (k % 2 ^ 256 = 6 ∨ k % 2 ^ 256 = 4 ∨ k % 2 ^ 256 = 2) then 0
      else if k % 2 ^ 256 = 1 then key % 2 ^ 256
      else if k % 2 ^ 256 = 0 then
        (c4 * 2 ^ 96 % 2 ^ 256 / 2 ^ 96 * 2 ^ 96 + cnt + 1) % 2 ^ 256
      else sto b sevm.currentTarget k := by
  ow at runC
  obrto runC with hreset
  · ow at runC
    have hend := ric_stop runC
    clear runC
    onorm at hend hreset
    injection hend with hend
    injection hend with hend
    intro k
    rw [hend]
    simp only [sto_St, sto_addLog, sto_afterSstore, Nat.reducePow, Nat.reduceMod] at hreset ⊢
    split_ifs <;> first | rfl | omega
  · ow at runC
    have hend := ric_stop runC
    clear runC
    onorm at hend hreset
    injection hend with hend
    injection hend with hend
    intro k
    rw [hend]
    simp only [sto_St, sto_addLog, sto_afterSstore, Nat.reducePow, Nat.reduceMod] at hreset ⊢
    split_ifs <;> first | rfl | omega

set_option maxHeartbeats 1000000 in
theorem update_refines {sevm : Sevm} {pre post : Devm} {w : Owner.World} {e : Owner.Env}
    (image : sevm.code = code) (fresh : Exec.FreshEntry sevm pre) (fork : CoveredFork sevm.benvStat.fork)
    (sound : Sound w e sevm pre) (run : Exec 0 sevm pre (.ok post)) (hsel : selector sevm = 0xa272d2cb) :
    ∃ sig newSig, Owner.step w e (stateOf (sto pre sevm.currentTarget)) (.admin (updateOp sevm) sig newSig) =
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
  have hc36 := cdw_lt sevm 36
  have hσ0 := sto_lt pre sevm.currentTarget 0
  have hσ1 := sto_lt pre sevm.currentTarget 1
  unfold selector at hsel
  simp only [Nat.reducePow] at hsel hc0 hc4 hc36 hσ0 hσ1
  ow at runC
  obr runC with hv
  ow at runC
  rcases ric_branch runC with ⟨hd0, _, runC⟩ | ⟨hd0, _, runC⟩
  · exfalso
    onorm at hd0
    omega
  clear hd0 hv
  ow at runC
  rcases ric_branch runC with ⟨hd1, _, runC⟩ | ⟨hd1, _, runC⟩
  swap
  · exfalso
    onorm at hd1
    omega
  clear hd1
  ow at runC
  obr runC with hnum
  ow at runC
  okec at runC
  onorm at runC hnum
  mem_simp at runC
  ow at runC
  ocall runC with d1 flag out hpost hlen hans hcode
  ow at runC
  obr runC with hok
  ow at runC
  obr runC with hrds
  ow at runC
  obr runC with hone
  -- the admin key's verifier answered the word 1
  have h1 : flag = 1 := hpost.flag.resolve_left hok
  have hrds' := eqCheck_ne_zero hrds
  rw [hpost.returnData] at hrds'
  have hout32 : out.length = 32 := out_length hlen (by norm_num) (by rw [hrds']; rfl)
  have hone' := eqCheck_ne_zero hone
  onorm at hone'
  rw [List.take_of_length_le (Nat.le_of_eq hout32)] at hone'
  mem_simp at hone'
  have hout : out = toU8 (be 32 1) := word_out hout32 hone'
  have hans' := hans h1
  clear hans hone hone' hrds hrds' hok
  onorm at hans'
  mem_simp_kds at hans'
  rw [digest_update_code] at hans'
  have same : SameContracts pre (afterSload sevm (afterSload sevm pre (Nat.toB256 0)) (Nat.toB256 1)) :=
    ((SameContracts.refl pre).sload _).sload _
  have hver := sound.verify_admin same (sto pre sevm.currentTarget) _ (by rw [sliceD_length]; omega) hans' hout
  have same1 : SameContracts pre d1 := same.call hpost.stor hcode
  have hstor1 := sto_of_stor hpost.stor sevm.currentTarget
  clear hans' hcode same
  ow at runC
  obtain ⟨newSig, hnew, hσ'⟩ : ∃ newSig,
      Owner.newKeyOk w (stateOf (sto pre sevm.currentTarget))
        (.admin e.owner ((stateOf (sto pre sevm.currentTarget)).counter + 1)
          (.update ⟨cdw sevm 4 % 1461501637330902918203684832716283019655932542976, cdw sevm 36⟩
            (decide (¬cdw sevm 68 = 0)))) newSig
        (.update ⟨cdw sevm 4 % 1461501637330902918203684832716283019655932542976, cdw sevm 36⟩
          (decide (¬cdw sevm 68 = 0))) = true ∧
      ∀ k, sto post sevm.currentTarget k =
        if ¬(if ¬cdw sevm 68 = 0 then 1 else 0) % 2 ^ 256 = 0 ∧
            (k % 2 ^ 256 = 6 ∨ k % 2 ^ 256 = 4 ∨ k % 2 ^ 256 = 2) then 0
        else if k % 2 ^ 256 = 1 then cdw sevm 36 % 2 ^ 256
        else if k % 2 ^ 256 = 0 then
          (cdw sevm 4 * 2 ^ 96 % 2 ^ 256 / 2 ^ 96 * 2 ^ 96 + sto pre sevm.currentTarget 0 % 16777216 + 1) % 2 ^ 256
        else sto pre sevm.currentTarget k := by
    obrto runC with hsame
    · -- another key: its verifier is asked too
      clear hsame
      onorm at runC
      rw [List.take_of_length_le (Nat.le_of_eq hout32)] at runC
      ow at runC
      ocall runC with d2 flag2 out2 hpost2 hlen2 hans2 hcode2
      ow at runC
      obr runC with hok2
      ow at runC
      obr runC with hrds2
      ow at runC
      rcases ric_branchTo (by decide) rfl runC with ⟨hone2, _, runC⟩ | ⟨hone2, _, runC⟩
      · exact (SFunc.RunCutP.false_of_noOk runC (by decide)).elim
      have h2 : flag2 = 1 := hpost2.flag.resolve_left hok2
      have hrds2' := eqCheck_ne_zero hrds2
      rw [hpost2.returnData] at hrds2'
      have hout232 : out2.length = 32 := out_length hlen2 (by norm_num) (by rw [hrds2']; rfl)
      have hone2' := eqCheck_ne_zero hone2
      onorm at hone2'
      rw [List.take_of_length_le (Nat.le_of_eq hout232)] at hone2'
      mem_simp at hone2'
      have hout2 : out2 = toU8 (be 32 1) := word_out hout232 hone2'
      have hans2' := hans2 h2
      clear hans2 hone2 hone2' hrds2 hrds2' hok2 hcode2
      onorm at hans2'
      mem_simp_kds at hans2'
      rw [digest_update_code] at hans2'
      have hnewv := sound.verify_new same1 (sto pre sevm.currentTarget) _ _ _ (by rw [sliceD_length]; omega) hans2'
        hout2
      clear hans2'
      onorm at runC
      have hσ' := update_tail hS runC
      simp only [sto_of_stor hpost2.stor, hstor1, sto_afterSload] at hσ'
      exact ⟨_, newKeyOk_other hnewv, hσ'⟩
    · -- the admin key itself
      obtain ⟨hv, hk⟩ := eqCheck_and_ne_zero hsame
      onorm at hv hk runC
      have hσ' := update_tail hS runC
      simp only [hstor1, sto_afterSload] at hσ'
      refine ⟨[], newKeyOk_same ?_ ?_, hσ'⟩
      · show _ = sto pre sevm.currentTarget 0 / 2 ^ 96
        have := toB256_eq_of_lt (by omega) (by omega) hv
        omega
      · exact toB256_eq_of_lt (by norm_num; exact hc36) (by norm_num; exact hσ1) hk
  clear runC hpost same1 hstor1
  have hR : (¬(if ¬cdw sevm 68 = 0 then 1 else 0) % 2 ^ 256 = 0) ↔ ¬cdw sevm 68 = 0 := by
    by_cases h : cdw sevm 68 = 0
    · simp only [h, not_true_eq_false, ↓reduceIte, Nat.zero_mod]
    · simp only [h, not_false_eq_true, ↓reduceIte, iff_true]
      omega
  simp only [hR] at hσ'
  have hstate := stateOf_update (σ := sto pre sevm.currentTarget) (σ' := sto post sevm.currentTarget)
    (ver := cdw sevm 4 % 1461501637330902918203684832716283019655932542976) (key := cdw sevm 36)
    (W := cdw sevm 4 * 2 ^ 96 % 2 ^ 256 / 2 ^ 96 * 2 ^ 96 + sto pre sevm.currentTarget 0 % 16777216 + 1)
    (R := ¬cdw sevm 68 = 0) (by omega) (by norm_num; exact hc36) (by norm_num; omega) (by omega) hσ'
  exact ⟨_, _, step_admin hver hnew hstate⟩

end OwnerEvm
