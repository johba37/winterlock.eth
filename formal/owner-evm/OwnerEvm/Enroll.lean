import OwnerEvm.Call

/-!
# `enroll`

A successful `enroll(safe, slot, root, height, start, signature)` is the model's call `enrol` its arguments name
(`enrolOf`): the slot holds a key, that key's verifier accepted the tree's digest, a tree of the same setting gives
way only to a later first nonce, and the tree's word holds root, setting, first nonce and height.
-/

namespace OwnerEvm

open Jaune Blanc Blanc.Lift Blanc.Lift.AdminOwner

/-- The call `enroll(safe, slot, root, height, start, signature)` asks for, with the key's signature `sig`: a tree
for the Safe and slot `slot - 1` of the model. -/
def enrolOf (sevm : Sevm) (sig : Owner.Sig) : Owner.Call :=
  .enrol (cdw sevm 4 % 2 ^ 160) ⟨(cdw sevm 36 - 1) % 3, Nat.mod_lt _ (by decide)⟩ (cdw sevm 68) (cdw sevm 100)
    (cdw sevm 132) sig

theorem enrolOf_eq {sevm : Sevm} {sig : Owner.Sig} (hs : 1 ≤ cdw sevm 36 ∧ cdw sevm 36 ≤ 3) :
    enrolOf sevm sig = .enrol (cdw sevm 4 % 2 ^ 160) ⟨cdw sevm 36 - 1, by omega⟩ (cdw sevm 68) (cdw sevm 100)
      (cdw sevm 132) sig := by
  simp only [enrolOf, Nat.mod_eq_of_lt (show cdw sevm 36 - 1 < 3 by omega)]

/-- The tree digest, as the code lays it out in memory. -/
theorem digest_tree_code (chain owner safe s setting root height start : Nat) (hs : 1 ≤ s ∧ s ≤ 3) :
    kec (toU8 (be 32 0x30af24ad8fc6629885e3754df8208ea74d61a763c4c53ddf7a188ca391b7ded4) ++
      (toU8 (be 32 chain) ++ (toU8 (be 32 owner) ++ (toU8 (be 32 safe) ++ (toU8 (be 32 s) ++
        (toU8 (be 32 setting) ++ (toU8 (be 32 root) ++ (toU8 (be 32 height) ++ toU8 (be 32 start))))))))) =
      digest (.tree chain owner safe ⟨s - 1, by omega⟩ setting root height start) := by
  have hs' : s - 1 + 1 = s := by omega
  simp only [← toU8_append, kec_toU8, digest, TREE_DOMAIN, hs', List.append_assoc]

set_option maxHeartbeats 1000000 in
theorem enroll_refines {sevm : Sevm} {pre post : Devm} {w : Owner.World} {e : Owner.Env}
    (image : sevm.code = code) (fresh : Exec.FreshEntry sevm pre) (fork : CoveredFork sevm.benvStat.fork)
    (sound : Sound w e sevm pre) (run : Exec 0 sevm pre (.ok post)) (hsel : selector sevm = 0x811adf4f) :
    ∃ sig, Owner.step w e (stateOf (sto pre sevm.currentTarget)) (enrolOf sevm sig) =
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
  have hc36 := cdw_lt sevm 36
  have hc68 := cdw_lt sevm 68
  have hc100 := cdw_lt sevm 100
  have hc132 := cdw_lt sevm 132
  unfold selector at hsel
  simp only [Nat.reducePow] at hsel hc0 hc36 hc68 hc100 hc132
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
  · exfalso
    onorm at hd1
    omega
  clear hd1
  ow at runC
  rcases ric_branch runC with ⟨hd2, _, runC⟩ | ⟨hd2, _, runC⟩
  swap
  · exfalso
    onorm at hd2
    omega
  clear hd2
  ow at runC
  obr runC with hslot
  ow at runC
  obr runC with hroot
  ow at runC
  obr runC with hheight
  ow at runC
  obr runC with hstart
  ow at runC
  obr runC with hsetting
  ow at runC
  onorm at runC hslot hroot hheight hstart hsetting
  -- within one setting a tree's first nonce only grows; both ways on, the run is at the same place
  obtain ⟨hold, G', runC⟩ :
      (¬sto pre sevm.currentTarget
            (cdw sevm 4 % 1461501637330902918203684832716283019655932542976 * 256 + cdw sevm 36 +
              57896044618658097711785492504343953926634992332820282019728792003956564819968) /
            1099511627776 % 16777216 = sto pre sevm.currentTarget (cdw sevm 36 * 2) % 16777216 ∨
        sto pre sevm.currentTarget
            (cdw sevm 4 % 1461501637330902918203684832716283019655932542976 * 256 + cdw sevm 36 +
              57896044618658097711785492504343953926634992332820282019728792003956564819968) /
            256 % 4294967296 < cdw sevm 132) ∧
      ∃ G', SFunc.RunCut prog sevm [] (St _ _ _ G') t_046e_c3 (Seg.done (Outcome.halted post)) := by
    obrto runC with hset
    · ow at runC
      rcases ric_branchTo (by decide) rfl runC with ⟨hgt, _, runC⟩ | ⟨hgt, _, runC⟩
      · exact (SFunc.RunCutP.false_of_noOk runC (by decide)).elim
      onorm at hgt
      exact ⟨.inr (by omega), _, runC⟩
    · onorm at hset
      exact ⟨.inl (by omega), _, runC⟩
  ow at runC
  okec at runC
  onorm at runC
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
  -- the slot key's verifier answered the word 1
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
  have hs : 1 ≤ cdw sevm 36 ∧ cdw sevm 36 ≤ 3 := by omega
  rw [digest_tree_code _ _ _ _ _ _ _ _ hs] at hans'
  have same : SameContracts pre
      (afterSload sevm
        (afterSload sevm (afterSload sevm pre (Nat.toB256 (cdw sevm 36 * 2)))
          (Nat.toB256
            (cdw sevm 4 % 1461501637330902918203684832716283019655932542976 * 256 + cdw sevm 36 +
              57896044618658097711785492504343953926634992332820282019728792003956564819968)))
        (Nat.toB256 (cdw sevm 36 * 2 + 1))) :=
    (((SameContracts.refl pre).sload _).sload _).sload _
  have hver := sound.verify_key same (sto pre sevm.currentTarget (cdw sevm 36 * 2) / 79228162514264337593543950336)
    (sto pre sevm.currentTarget (cdw sevm 36 * 2 + 1))
    (.tree (chainOf sevm) (ownerOf sevm) (cdw sevm 4 % 1461501637330902918203684832716283019655932542976)
      ⟨cdw sevm 36 - 1, by omega⟩ (sto pre sevm.currentTarget (cdw sevm 36 * 2) % 16777216) (cdw sevm 68)
      (cdw sevm 100) (cdw sevm 132))
    (show (List.map UInt8.toNat _).length < 2 ^ 32 by rw [List.length_map, sliceD_length]; omega) hans' hout
  rw [← sound.chain, ← sound.owner] at hver
  clear hans' hcode
  -- the storage after the call
  injection hend with hend
  injection hend with hend
  have hσ' : ∀ k, sto post sevm.currentTarget k =
      if k % 2 ^ 256 =
          (cdw sevm 4 % 1461501637330902918203684832716283019655932542976 * 256 + cdw sevm 36 +
            57896044618658097711785492504343953926634992332820282019728792003956564819968) % 2 ^ 256 then
        (cdw sevm 68 + (sto pre sevm.currentTarget (cdw sevm 36 * 2) % 16777216 * 1099511627776 +
          (cdw sevm 132 * 256 + cdw sevm 100))) % 2 ^ 256
      else sto pre sevm.currentTarget k := by
    intro k
    rw [hend]
    simp only [sto_St, sto_addLog, sto_afterSstore, sto_of_stor hpost.stor, sto_afterSload]
  clear hend hpost
  have h := step_enrol (σ := sto pre sevm.currentTarget) (σ' := sto post sevm.currentTarget)
    (safe := cdw sevm 4 % 1461501637330902918203684832716283019655932542976) (s := cdw sevm 36)
    (root := cdw sevm 68) (height := cdw sevm 100) (start := cdw sevm 132) hs (by omega) (by omega)
    (by norm_num; exact hc68) (by omega) (by omega) (by norm_num; exact hsetting) (by omega)
    (by norm_num; exact hold) (by norm_num; exact hver) (by omega) hσ'
  exact ⟨_, by rw [enrolOf_eq hs]; exact h⟩

end OwnerEvm
