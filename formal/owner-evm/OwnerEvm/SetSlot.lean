import OwnerEvm.Call

/-!
# `setSlot`

A successful `setSlot(slot, wasVerifier, wasKey, verifier, key, signature)` is the model's admin operation `set`
its arguments name (`setOp`): the admin key's verifier accepted the operation's digest and word 0 counts one more.
When the slot held the key the operation expects (or was empty, for the zero key), it now holds the new key with this
operation's number as its setting (or nothing, for the zero key); otherwise it is unchanged.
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

/-- The slot digest, as the code lays it out in memory. -/
theorem digest_set_code (owner number s wver wkey ver key : Nat) (hs : 1 ≤ s ∧ s ≤ 3)
    (hwempty : wkey = 0 → wver = 0) (hempty : key = 0 → ver = 0) :
    kec (toU8 (be 32 0xe08121938a3990a04d2dcd90d2c7926d8a0c03277465ab70f93c6d2b17d682e4) ++ (toU8 (be 32 owner) ++
      (toU8 (be 32 number) ++ (toU8 (be 32 s) ++ (toU8 (be 32 wver) ++ (toU8 (be 32 wkey) ++
        (toU8 (be 32 ver) ++ toU8 (be 32 key)))))))) =
      digest (.admin owner number (.set ⟨s - 1, by omega⟩ (optKey wver wkey) (optKey ver key))) := by
  have hs' : s - 1 + 1 = s := by omega
  simp only [← toU8_append, kec_toU8, digest, SLOT_DOMAIN, hs', optKey]
  by_cases hw : wkey = 0 <;> by_cases hk : key = 0
  · have := hwempty hw; have := hempty hk; subst_vars
    simp only [↓reduceIte, Option.elim, List.append_assoc]
  · have := hwempty hw; subst_vars
    simp only [hk, ↓reduceIte, Option.elim, List.append_assoc]
  · have := hempty hk; subst_vars
    simp only [hw, ↓reduceIte, Option.elim, List.append_assoc]
  · simp only [hw, hk, ↓reduceIte, Option.elim, List.append_assoc]

/-- The code's test of the slot against the key the operation expects, in the form the walk leaves it: zero exactly
when the slot (setting word `a`, key word `k`) does not hold the expected key (`wv`, `wk`; empty when `wk` is 0). -/
theorem slot_check {a k wv wk : Nat} (ha : a < 2 ^ 256) :
    (Nat.toB256 (if (if ¬a % 16777216 = 0 then 1 else 0) = (if ¬wk = 0 then 1 else 0) then 1 else 0) &&&
        (Nat.toB256 (if a % 16777216 = 0 then 1 else 0) |||
          Nat.toB256 ((if a / 79228162514264337593543950336 %
              115792089237316195423570985008687907853269984665640564039457584007913129639936 = wv then 1 else 0) &&&
            if k = wk then 1 else 0)) = Nat.toB256 0) ↔
      ¬ (heldOf a k).map Owner.Held.key = optKey wv wk := by
  have hd : a / 79228162514264337593543950336 %
      115792089237316195423570985008687907853269984665640564039457584007913129639936 =
      a / 79228162514264337593543950336 := Nat.mod_eq_of_lt (by omega)
  rw [hd]
  unfold heldOf optKey
  rcases Nat.eq_zero_or_pos wk with h2 | h2
  · subst h2
    by_cases h1 : a % 16777216 = 0 <;> by_cases h3 : a / 79228162514264337593543950336 = wv <;>
      by_cases h4 : k = 0 <;> simp [h1, h3, h4] <;> decide
  · have h2' : wk ≠ 0 := by omega
    by_cases h1 : a % 16777216 = 0 <;> by_cases h3 : a / 79228162514264337593543950336 = wv <;>
      by_cases h4 : k = wk <;> simp [h1, h2', h3, h4] <;> decide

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
  ocall runC with d1 flag out hpost hlen hans hcode
  ow at runC
  obr runC with hok
  ow at runC
  obr runC with hrds
  ow at runC
  obr runC with hone
  ow at runC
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
  have hs : 1 ≤ cdw sevm 4 ∧ cdw sevm 4 ≤ 3 := by omega
  have hwemp : cdw sevm 68 = 0 → cdw sevm 36 % 1461501637330902918203684832716283019655932542976 = 0 := by
    intro h0
    rw [h0] at hwempty
    by_contra hne
    rw [ite_eq_left hne] at hwempty
    omega
  have hemp : cdw sevm 132 = 0 → cdw sevm 100 % 1461501637330902918203684832716283019655932542976 = 0 := by
    intro h0
    rw [h0] at hempty
    by_contra hne
    rw [ite_eq_left hne] at hempty
    omega
  rw [show (Mem.empty.read 256 0).1 = [] from rfl, List.append_nil, digest_set_code _ _ _ _ _ _ _ hs hwemp hemp] at hans'
  have same : SameContracts pre (afterSload sevm (afterSload sevm pre (Nat.toB256 0)) (Nat.toB256 1)) :=
    ((SameContracts.refl pre).sload _).sload _
  have hver := sound.verify_admin same (sto pre sevm.currentTarget) _ (by rw [sliceD_length]; omega) hans' hout
  clear hans' hcode
  -- the slot's two words, read after word 0 was stored
  have hsl : ∀ j, j = cdw sevm 4 * 2 ∨ j = cdw sevm 4 * 2 + 1 →
      sto (afterSstore sevm d1 (Nat.toB256 0) (Nat.toB256 (sto pre sevm.currentTarget 0 + 1))) sevm.currentTarget j =
        sto pre sevm.currentTarget j := by
    intro j hj
    rw [sto_afterSstore, ite_eq_right (by omega), sto_of_stor hpost.stor, sto_afterSload, sto_afterSload]
  have h2s : 2 * cdw sevm 4 = cdw sevm 4 * 2 := Nat.mul_comm _ _
  rcases ric_branch runC with ⟨hm, _, runC⟩ | ⟨hm, _, runC⟩
  · -- the slot does not hold the expected key: only the number moves
    onorm at hm
    rw [hsl _ (.inl rfl), hsl _ (.inr rfl), slot_check (sto_lt _ _ _)] at hm
    ow at runC
    have hend := ric_stop runC
    clear runC
    onorm at hend
    injection hend with hend
    injection hend with hend
    have hσ' : ∀ k, sto post sevm.currentTarget k =
        if k % 2 ^ 256 = 0 % 2 ^ 256 then (sto pre sevm.currentTarget 0 + 1) % 2 ^ 256
        else sto pre sevm.currentTarget k := by
      intro k
      rw [hend]
      simp only [sto_St, sto_addLog, sto_afterSstore, sto_of_stor hpost.stor, sto_afterSload]
    clear hend hpost
    have hstate := stateOf_set_kept (σ := sto pre sevm.currentTarget) (σ' := sto post sevm.currentTarget)
      (s := cdw sevm 4) (wver := cdw sevm 36 % 1461501637330902918203684832716283019655932542976)
      (wkey := cdw sevm 68) (optKey (cdw sevm 100 % 1461501637330902918203684832716283019655932542976) (cdw sevm 132))
      hs (by norm_num; exact hσ0) (by norm_num; omega) (by rw [h2s]; exact hm) hσ'
    exact ⟨_, by rw [setOp_eq hs]; exact step_admin (newSig := []) hver rfl hstate⟩
  · -- the slot holds the expected key: it gets the new one
    onorm at hm
    rw [hsl _ (.inl rfl), hsl _ (.inr rfl), slot_check (sto_lt _ _ _), not_not] at hm
    ow at runC
    have hend := ric_stop runC
    clear runC
    onorm at hend
    injection hend with hend
    injection hend with hend
    obtain ⟨V, hσ', hV⟩ : ∃ V, (∀ k, sto post sevm.currentTarget k =
        if k % 2 ^ 256 = (cdw sevm 4 * 2 + 1) % 2 ^ 256 then cdw sevm 132 % 2 ^ 256
        else if k % 2 ^ 256 = cdw sevm 4 * 2 % 2 ^ 256 then V % 2 ^ 256
        else if k % 2 ^ 256 = 0 % 2 ^ 256 then (sto pre sevm.currentTarget 0 + 1) % 2 ^ 256
        else sto pre sevm.currentTarget k) ∧
        V = cdw sevm 100 % 1461501637330902918203684832716283019655932542976 * 2 ^ 96 +
          (sto pre sevm.currentTarget 0 % 2 ^ 24 + 1) * (if cdw sevm 132 = 0 then 0 else 1) := by
      refine ⟨?V, fun k => ?h1, ?h2⟩
      case h1 =>
        rw [hend]
        simp only [sto_St, sto_addLog, sto_afterSstore, sto_of_stor hpost.stor, sto_afterSload]
        with_reducible rfl
      case h2 =>
        by_cases hk : cdw sevm 132 = 0
        · simp only [hk, not_true_eq_false, ↓reduceIte]
          omega
        · simp only [hk, not_false_eq_true, ↓reduceIte]
          omega
    clear hend hpost
    have hstate := stateOf_set (σ := sto pre sevm.currentTarget) (σ' := sto post sevm.currentTarget)
      (s := cdw sevm 4) (wver := cdw sevm 36 % 1461501637330902918203684832716283019655932542976)
      (wkey := cdw sevm 68) (ver := cdw sevm 100 % 1461501637330902918203684832716283019655932542976)
      (key := cdw sevm 132) (V := V) hs (by omega) (by norm_num; exact hc132) (by norm_num; exact hσ0)
      (by norm_num; omega) hV hemp (by rw [h2s]; exact hm) hσ'
    exact ⟨_, by rw [setOp_eq hs]; exact step_admin (newSig := []) hver rfl hstate⟩

end OwnerEvm
