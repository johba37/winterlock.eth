import WotsEvm.Inv
import WotsEvm.Lemmas
import Blanc.WordArithmetic

/-!
# From the first instruction to the digit-sum loop

After the input checks (`WotsEvm.checks` walks the same code), the code hashes the message digest and enters the
digit-sum loop with `InvDigit 0`.
-/

namespace WotsEvm

open Jaune Blanc Blanc.Lift Blanc.Lift.WotsVerifierD6 Wots

theorem start {sevm : Sevm} {pre post : Devm}
    (image : sevm.code = code) (fresh : Exec.FreshEntry sevm pre) (hL : sevm.data.length < 2 ^ 64)
    (run : Exec 0 sevm pre (.ok post)) :
    ∃ d, InvDigit sevm pre 0 d ∧ SFunc.RunCut prog sevm [] d t_01b5_c1 (.done (.halted post)) := by
  have hc := checked image fresh hL run
  obtain ⟨f, hf, srun⟩ := lift_sound_noExec cert_check image noExec run
  have hf0 : prog[0]? = some t_0000_c0 := rfl
  rw [hf0] at hf
  cases hf
  rw [St.self fresh.1 fresh.2] at srun
  have runC := SFunc.Run.cut srun
  unfold t_0000_c0 at runC
  winv 7 at runC
  rcases ric_branch runC with ⟨-, _, runC⟩ | ⟨hw_val, _, runC⟩
  · exact (runC.false_of_noOk (by decide)).elim
  unfold t_000f_c0 at runC
  winv at runC
  rcases ric_branch runC with ⟨-, _, runC⟩ | ⟨h1, _, runC⟩
  · exact (runC.false_of_noOk (by decide)).elim
  unfold t_0023_c0 at runC
  winv at runC
  obtain ⟨_, s1, runC⟩ := ric_next runC
  obtain ⟨_, rfl⟩ := ri_slt_val s1
  winv at runC
  rcases ric_branch runC with ⟨-, _, runC⟩ | ⟨h2, _, runC⟩
  · exact (runC.false_of_noOk (by decide)).elim
  unfold t_0052_c0 at runC
  winv at runC
  rcases ric_branch runC with ⟨-, _, runC⟩ | ⟨h3, _, runC⟩
  · exact (runC.false_of_noOk (by decide)).elim
  unfold t_0062_c0 at runC
  winv at runC
  rcases ric_branch runC with ⟨-, _, runC⟩ | ⟨h4, _, runC⟩
  · exact (runC.false_of_noOk (by decide)).elim
  unfold t_0079_c0 at runC
  winv at runC
  obtain ⟨_, s1, runC⟩ := ric_next runC
  obtain ⟨_, rfl⟩ := ri_slt_val s1
  winv at runC
  rcases ric_branch runC with ⟨-, _, runC⟩ | ⟨h5, _, runC⟩
  · exact (runC.false_of_noOk (by decide)).elim
  unfold t_0087_c0 at runC
  winv at runC
  rcases ric_branch runC with ⟨-, _, runC⟩ | ⟨h6, _, runC⟩
  · exact (runC.false_of_noOk (by decide)).elim
  unfold t_00a0_c0 at runC
  winv at runC
  rcases ric_branch runC with ⟨-, _, runC⟩ | ⟨h7, _, runC⟩
  · exact (runC.false_of_noOk (by decide)).elim
  unfold t_00b1_c0 at runC
  winv at runC
  rcases ric_branch runC with ⟨-, _, runC⟩ | ⟨h8, _, runC⟩
  · exact (runC.false_of_noOk (by decide)).elim
  unfold t_00e6_c0 at runC
  winv at runC
  rcases ric_branch runC with ⟨-, _, runC⟩ | ⟨h9, _, runC⟩
  · exact (runC.false_of_noOk (by decide)).elim
  unfold t_00f6_c0 at runC
  winv at runC
  rcases ric_branch runC with ⟨-, _, runC⟩ | ⟨h10, _, runC⟩
  · exact (runC.false_of_noOk (by decide)).elim
  unfold t_0104_c0 at runC
  winv at runC
  rcases ric_branch runC with ⟨-, _, runC⟩ | ⟨h11, _, runC⟩
  · exact (runC.false_of_noOk (by decide)).elim
  unfold t_0136_c0 at runC
  winv 38 at runC
  -- numerals
  have n0 : (Bytes.toB256 []).toNat = 0 := by decide
  have n32 : (Bytes.toB256 [32]).toNat = 32 := by decide
  have n56 : (Bytes.toB256 [56]).toNat = 56 := by decide
  have n64 : (Bytes.toB256 [64]).toNat = 64 := by decide
  have n96 : (Bytes.toB256 [96]).toNat = 96 := by decide
  have n128 : (Bytes.toB256 [128]).toNat = 128 := by decide
  have n1664 : (Bytes.toB256 [6, 128]).toNat = 1664 := by decide
  rw [n0, n32, n56, n64, n96, n128, n1664] at runC
  -- the inputs
  have hs : Sevm.dataWord sevm (Bytes.toB256 [36]) = Nat.toB256 (seedOf sevm) := (toB256_toNat _).symm
  have hk : Sevm.dataWord sevm (Bytes.toB256 [68]) = Nat.toB256 (kiOf sevm) := (toB256_toNat _).symm
  have ho : Sevm.dataWord sevm (Bytes.toB256 [132]) = Nat.toB256 (offOf sevm) := (toB256_toNat _).symm
  have hm : Sevm.dataWord sevm (Bytes.toB256 [100]) = Nat.toB256 (msgOf sevm) := (toB256_toNat _).symm
  rw [hs, hk, ho, hm] at runC
  have h256 : (2 : Nat) ^ 64 < 2 ^ 256 := by norm_num
  have hsl := hc.seed_lt
  have hkl := hc.ki_lt
  have hol := hc.off_lt
  have hll := hc.len_lt
  have hlg := hc.len_ge
  have e4 : Nat.toB256 (offOf sevm) + Bytes.toB256 [4] = Nat.toB256 (offOf sevm + 4) := by
    rw [show Bytes.toB256 [4] = Nat.toB256 4 by decide, Nat.toB256_add_toB256]
  have e36 : Nat.toB256 (offOf sevm) + Bytes.toB256 [36] = Nat.toB256 (offOf sevm + 36 + 0) := by
    rw [show Bytes.toB256 [36] = Nat.toB256 36 by decide, Nat.toB256_add_toB256]
  rw [e4, e36] at runC
  have hl : Sevm.dataWord sevm (Nat.toB256 (offOf sevm + 4)) = Nat.toB256 (lenOf sevm) := (toB256_toNat _).symm
  have hR := cd_value hc (k := 0) (by omega)
  rw [hl, hR] at runC
  -- the stack words
  have eS : Nat.toB256 (seedOf sevm) <<< 128 = Nat.toB256 (seedOf sevm <<< 128) := by
    apply B256.toNat_inj
    have : seedOf sevm <<< 128 < 2 ^ 256 := by rw [Nat.shiftLeft_eq]; omega
    rw [B256.toNat_shiftLeft, B256.toNat_toB256_of_lt (by omega), B256.toNat_toB256_of_lt this,
      Nat.mod_eq_of_lt this]
  have eK : Nat.toB256 (kiOf sevm) <<< 56 = Nat.toB256 (kiOf sevm <<< 56) := by
    apply B256.toNat_inj
    have : kiOf sevm <<< 56 < 2 ^ 256 := by rw [Nat.shiftLeft_eq]; omega
    rw [B256.toNat_shiftLeft, B256.toNat_toB256_of_lt (by omega), B256.toNat_toB256_of_lt this,
      Nat.mod_eq_of_lt this]
  have hbase_lt : baseOf sevm < 2 ^ 256 := by
    unfold baseOf
    apply Nat.or_lt_two_pow <;> rw [Nat.shiftLeft_eq] <;> omega
  have eB : Nat.toB256 (seedOf sevm <<< 128) ||| Nat.toB256 (kiOf sevm <<< 56) = Nat.toB256 (baseOf sevm) := by
    apply B256.toNat_inj
    rw [B256.toNat_or, B256.toNat_toB256_of_lt (by rw [Nat.shiftLeft_eq]; omega),
      B256.toNat_toB256_of_lt (by rw [Nat.shiftLeft_eq]; omega), B256.toNat_toB256_of_lt hbase_lt]
    rfl
  have htw_lt : tweak (seedOf sevm) typeDigest (kiOf sevm) 0 0 < 2 ^ 256 := by
    unfold tweak typeDigest
    simp only [Nat.zero_shiftLeft, Nat.or_zero]
    apply Nat.or_lt_two_pow
    · apply Nat.or_lt_two_pow <;> rw [Nat.shiftLeft_eq] <;> omega
    · rw [Nat.shiftLeft_eq]; omega
  have eT : Nat.toB256 (baseOf sevm) ||| Bytes.toB256 [3, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] =
      Nat.toB256 (tweak (seedOf sevm) typeDigest (kiOf sevm) 0 0) := by
    apply B256.toNat_inj
    rw [B256.toNat_or, B256.toNat_toB256_of_lt hbase_lt, B256.toNat_toB256_of_lt htw_lt,
      show (Bytes.toB256 [3, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]).toNat = 3 <<< 120 by decide]
    unfold baseOf tweak typeDigest
    simp only [Nat.zero_shiftLeft, Nat.or_zero]
    rw [Nat.or_assoc, Nat.or_comm (kiOf sevm <<< 56), ← Nat.or_assoc]
  have eP : Nat.toB256 (lenOf sevm) +
      Bytes.toB256 [255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255,
        255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 251, 104] = Nat.toB256 (lenOf sevm - 1176) := by
    apply B256.toNat_inj
    rw [B256.toNat_add_mod, B256.toNat_toB256_of_lt (by omega), B256.toNat_toB256_of_lt (by omega),
      show (Bytes.toB256 [255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255,
        255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 251, 104]).toNat = 2 ^ 256 - 1176 by decide,
      show lenOf sevm + (2 ^ 256 - 1176) = lenOf sevm - 1176 + 2 ^ 256 by omega, Nat.add_mod_right,
      Nat.mod_eq_of_lt (by omega)]
  rw [eS, eK, eB, eT, eP] at runC
  -- the digest
  -- the free memory pointer, the expansion to 0x6a0, then the digest's input
  have hwf0 : Mem.Wf ((Mem.empty.write 64 (Bytes.toB256 [128]).toBytes).write 1664 (Bytes.toB256 []).toBytes) :=
    (Mem.wf_empty.write _ _).write _ _
  have hr0 := (Mem.reads_empty.write Mem.wf_empty 64 (Bytes.toB256 [128]).toBytes).write
    (Mem.wf_empty.write _ _) 1664 (Bytes.toB256 []).toBytes
  have hwf : Mem.Wf ((((((Mem.empty.write 64 (Bytes.toB256 [128]).toBytes).write 1664 (Bytes.toB256 []).toBytes).write 0
      (Nat.toB256 (tweak (seedOf sevm) typeDigest (kiOf sevm) 0 0)).toBytes).write 32
      (Nat.toB256 (valueAt p6 (sigOf sevm) 0)).toBytes).write 64 (Nat.toB256 (msgOf sevm)).toBytes)) :=
    ((hwf0.write _ _).write _ _).write _ _
  have hr := ((hr0.write hwf0 0 (Nat.toB256 (tweak (seedOf sevm) typeDigest (kiOf sevm) 0 0)).toBytes).write
    (hwf0.write _ _) 32 (Nat.toB256 (valueAt p6 (sigOf sevm) 0)).toBytes).write
    ((hwf0.write _ _).write _ _) 64 (Nat.toB256 (msgOf sevm)).toBytes
  have hd := hash_mask hr 0 [tweak (seedOf sevm) typeDigest (kiOf sevm) 0 0, valueAt p6 (sigOf sevm) 0, msgOf sevm]
    (by
      intro j hj
      match j, hj with
      | 0, _ =>
        rw [Bytes.readWord_writeAt_of_disjoint _ _ _ _ (by omega),
          Bytes.readWord_writeAt_of_disjoint _ _ _ _ (by omega), sliceD_word_same]
        rfl
      | 1, _ =>
        rw [Bytes.readWord_writeAt_of_disjoint _ _ _ _ (by omega), sliceD_word_same]
        rfl
      | 2, _ =>
        rw [sliceD_word_same]
        rfl)
  have hd' : (((((((Mem.empty.write 64 (Bytes.toB256 [128]).toBytes).write 1664 (Bytes.toB256 []).toBytes).write 0
      (Nat.toB256 (tweak (seedOf sevm) typeDigest (kiOf sevm) 0 0)).toBytes).write 32
      (Nat.toB256 (valueAt p6 (sigOf sevm) 0)).toBytes).write 64 (Nat.toB256 (msgOf sevm)).toBytes).read 0 96).1.keccak
      &&& maskD6) = Nat.toB256 (dgOf sevm) := hd
  rw [hd'] at runC
  rw [t_01b5_c0_eq, show Bytes.toB256 [] = Nat.toB256 0 by decide] at runC
  refine ⟨_, ⟨by omega, _, _, ?_, rfl⟩, runC⟩
  exact Mem.Wf.extend hwf 0 96

end WotsEvm
