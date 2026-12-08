import WotsEvm.LiveInv
import WotsEvm.Start

/-!
# Exact gas: from the first instruction to the digit-sum loop

The forward twin of `Start.lean`: a call whose inputs pass the checks (`Checked`) runs from the empty frame through
the ABI and parameter checks, the memory expansion and the digest hash to the digit-sum head, in exactly
`gStart` = 708 gas (402 for the checks, 306 for the rest), and arrives in a state satisfying `JDigit … 0`.

Memory: `mstore(0x40, 0x80)` expands the empty memory to 96 bytes (12 gas), `mstore(0x680, 0)` expands it to
1,696 bytes (158 gas); the later word writes at 0, 32 and 64 and the keccak of bytes 0..96 lie inside it.
-/

namespace WotsEvm

open Jaune Blanc Blanc.Lift Blanc.Lift.WotsVerifierD6 Wots

section Steps

variable {fs : List SFunc} {sevm : Sevm} {C : List Nat} {b : Devm} {f : SFunc} {r : Seg}
  {S : List B256} {M : Mem} {G : Nat}

/-- `MSTORE` at an offset known as a number, over a memory of known size. -/
private theorem ls_mstore {i v : B256} {i' n c : Nat} {M' : Mem} (hi : i.toNat = i') (hn : M.size = n)
    (hc : 3 + (calculateMemoryGasCost (memExtSize n i' 32) - calculateMemoryGasCost n) = c)
    (hw : M.write i' v.toBytes = M')
    (k : SFunc.RunExactCut fs sevm C (St b S M' G) f r) :
    SFunc.RunExactCut fs sevm C (St b (i :: v :: S) M (G + c)) (.next (.reg .mstore) f) r :=
  rxc_mstore (by rw [hi, St.extCost_eq hn]; exact hc) (by rw [hi]; exact hw) k

/-- `KECCAK256` of a window inside a memory of 1,696 bytes. -/
private theorem ls_keccak {i sz v : B256} {i' sz' c : Nat} (hi : i.toNat = i') (hsz : sz.toNat = sz')
    (hn : M.size = 1696) (hin : i' + sz' ≤ 1696) (hc : 30 + 6 * ceilDiv sz' 32 = c)
    (hv : Bytes.keccak (M.read i' sz').1 = v) (hroom : S.length < 1024)
    (k : SFunc.RunExactCut fs sevm C (St b (v :: S) M G) f r) :
    SFunc.RunExactCut fs sevm C (St b (i :: sz :: S) M (G + c)) (.next (.reg .keccak256) f) r :=
  rxc_keccak (by rw [hi, hsz, keccak_charge hn hin]; exact hc) (by rw [hi, hsz]; exact hv)
    (by rw [hi, hsz]; exact read_self hn hin) hroom k

end Steps

private theorem ls_sltCheck_eq_zero {x y : B256} (h : ¬ B256.Slt x y) : B256.sltCheck x y = 0 := by
  unfold B256.sltCheck
  simp only [h, ↓reduceIte]

private theorem ls_sltCheck_ne_zero {x y : B256} (h : B256.Slt x y) : B256.sltCheck x y ≠ 0 := by
  unfold B256.sltCheck
  simp only [h, ↓reduceIte]
  exact B256.one_ne_zero

/-! ## The memory -/

section Memory

variable (sevm : Sevm)

/-- After `mstore(0x40, 0x80)`. -/
private def ls_m0 : Mem := Mem.empty.write 64 (Bytes.toB256 [128]).toBytes
/-- After `mstore(0x680, 0)`: the final size. -/
private def ls_m1 : Mem := ls_m0.write 1664 (0 : B256).toBytes
/-- After the digest's tweak at 0. -/
private def ls_m2 : Mem := ls_m1.write 0 (Nat.toB256 (tweak (seedOf sevm) typeDigest (kiOf sevm) 0 0)).toBytes
/-- After the signature's first value at 32. -/
private def ls_m3 : Mem := (ls_m2 sevm).write 32 (Nat.toB256 (valueAt p6 (sigOf sevm) 0)).toBytes
/-- After the message at 64: the memory at the digit-sum head. -/
private def ls_mem : Mem := (ls_m3 sevm).write 64 (Nat.toB256 (msgOf sevm)).toBytes

private theorem ls_m0_size : ls_m0.size = 96 := by
  unfold ls_m0
  rw [Mem.size_write_word_aligned (by decide) (by decide)]
  rfl

private theorem ls_m1_size : ls_m1.size = 1696 := by
  unfold ls_m1
  rw [Mem.size_write_word_aligned (by rw [ls_m0_size]) (by decide), ls_m0_size]
  rfl

private theorem ls_m2_size : (ls_m2 sevm).size = 1696 := size_write ls_m1_size (by decide) _
private theorem ls_m3_size : (ls_m3 sevm).size = 1696 := size_write (ls_m2_size sevm) (by decide) _
private theorem ls_mem_size : (ls_mem sevm).size = 1696 := size_write (ls_m3_size sevm) (by decide) _

private theorem ls_mem_wf : Mem.Wf (ls_mem sevm) := by
  unfold ls_mem ls_m3 ls_m2 ls_m1 ls_m0
  exact ((((Mem.wf_empty.write _ _).write _ _).write _ _).write _ _).write _ _

/-- The digest: the masked keccak of the three words at 0..96. -/
private theorem ls_mem_hash :
    Bytes.keccak ((ls_mem sevm).read 0 96).1 &&& maskD6 = Nat.toB256 (dgOf sevm) := by
  have hwf0 : Mem.Wf ls_m1 := by
    unfold ls_m1 ls_m0
    exact (Mem.wf_empty.write _ _).write _ _
  have hr0 : Mem.Reads ls_m1
      (Bytes.writeAt (Bytes.writeAt [] 64 (Bytes.toB256 [128]).toBytes) 1664 (0 : B256).toBytes) := by
    unfold ls_m1 ls_m0
    exact (Mem.reads_empty.write Mem.wf_empty 64 (Bytes.toB256 [128]).toBytes).write
      (Mem.wf_empty.write _ _) 1664 (0 : B256).toBytes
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
  exact hd

end Memory

/-! ## The walk -/

/-- The input checks: from the first instruction to the digest's set-up (`0x136`), 402 gas. -/
private theorem ls_checks {sevm : Sevm} {b : Devm} {r : Seg} (hc : Checked sevm) (hR : Ready sevm)
    (hL : sevm.data.length < 2 ^ 64) {G : Nat}
    (k : SFunc.RunExactCut prog sevm [] (St b [Nat.toB256 (kiOf sevm), Nat.toB256 (lenOf sevm - 1176),
      Nat.toB256 (offOf sevm), Nat.toB256 (seedOf sevm)] ls_m0 G) t_0136_c0 r) :
    SFunc.RunExactCut prog sevm [] (St b [] Mem.empty (G + 402)) t_0000_c0 r := by
  have h0 := hR.push0
  have hsh := hR.shifts
  have n4 : (Bytes.toB256 [4]).toNat = 4 := by decide
  have n24 : (Bytes.toB256 [24]).toNat = 24 := by decide
  have n35 : (Bytes.toB256 [35]).toNat = 35 := by decide
  have n36 : (Bytes.toB256 [36]).toNat = 36 := by decide
  have n64 : (Bytes.toB256 [64]).toNat = 64 := by decide
  have n128 : (Bytes.toB256 [128]).toNat = 128 := by decide
  have n160 : (Bytes.toB256 [160]).toNat = 160 := by decide
  have n224 : (Bytes.toB256 [224]).toNat = 224 := by decide
  have nsel : (Bytes.toB256 [26, 146, 109, 255]).toNat = 0x1a926dff := by decide
  have nm4 : (Bytes.toB256 [255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255,
      255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 252]).toNat = 2 ^ 256 - 4 := by decide
  have nmax64 : (Bytes.toB256 [255, 255, 255, 255, 255, 255, 255, 255]).toNat = 2 ^ 64 - 1 := by decide
  have nmask : (Bytes.toB256 [255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255,
      255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 0, 255, 255, 255]).toNat =
      2 ^ 256 - 1 - 0xff000000 := by decide
  have nd6 : (Bytes.toB256 [1, 175, 0, 0, 4, 24]).toNat = 0x1af00000418 := by decide
  have n1176 : (Bytes.toB256 [4, 152]).toNat = 1176 := by decide
  have hz : (0 : B256) = Nat.toB256 0 := by decide
  have c4 : Bytes.toB256 [4] = Nat.toB256 4 := by decide
  have hp : (2 : Nat) ^ 64 < 2 ^ 256 := by norm_num
  have hsl := hc.seed_lt
  have hkl := hc.ki_lt
  have hol := hc.off_lt
  have hll := hc.len_lt
  have hlg := hc.len_ge
  have hoi := hc.off_in
  have hli := hc.len_in
  have hhd := hc.head
  have hLt : (Nat.toB256 sevm.data.length).toNat = sevm.data.length := B256.toNat_toB256_of_lt (by omega)
  have hs : Sevm.dataWord sevm (Bytes.toB256 [36]) = Nat.toB256 (seedOf sevm) := (toB256_toNat _).symm
  have hk : Sevm.dataWord sevm (Bytes.toB256 [68]) = Nat.toB256 (kiOf sevm) := (toB256_toNat _).symm
  have ho : Sevm.dataWord sevm (Bytes.toB256 [132]) = Nat.toB256 (offOf sevm) := (toB256_toNat _).symm
  have e4 : Nat.toB256 (offOf sevm) + Bytes.toB256 [4] = Nat.toB256 (offOf sevm + 4) := by
    rw [c4, Nat.toB256_add_toB256]
  have hl : Sevm.dataWord sevm (Nat.toB256 (offOf sevm + 4)) = Nat.toB256 (lenOf sevm) := (toB256_toNat _).symm
  have eP : Nat.toB256 (lenOf sevm) +
      Bytes.toB256 [255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255,
        255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 251, 104] = Nat.toB256 (lenOf sevm - 1176) := by
    apply B256.toNat_inj
    rw [B256.toNat_add_mod, B256.toNat_toB256_of_lt (by omega), B256.toNat_toB256_of_lt (by omega),
      show (Bytes.toB256 [255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255,
        255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 251, 104]).toNat = 2 ^ 256 - 1176 by decide,
      show lenOf sevm + (2 ^ 256 - 1176) = lenOf sevm - 1176 + 2 ^ 256 by omega, Nat.add_mod_right,
      Nat.mod_eq_of_lt (by omega)]
  -- 0x00: the free memory pointer, `callvalue == 0`
  unfold t_0000_c0
  cwalk
  refine ls_mstore (n := 0) (c := 12) (M' := ls_m0) n64 rfl (by decide) rfl ?_
  cwalk
  refine rxc_branch_succ (B256.eqCheck_ne_zero_iff.mpr hc.value) ?_
  -- 0x0f: the selector
  unfold t_000f_c0
  cwalk
  refine rxc_branch_succ (B256.eqCheck_ne_zero_iff.mpr ?_) ?_
  · apply B256.toNat_inj
    rw [B256.toNat_shiftRight, n224, nsel, hz]
    exact hc.selector
  -- 0x23: `calldatasize - 4 ≥ 160`
  unfold t_0023_c0
  cwalk
  refine rxc_branch_succ (B256.eqCheck_ne_zero_iff.mpr (ls_sltCheck_eq_zero ?_)) ?_
  · rw [B256.slt_iff (by rw [n160]; norm_num), B256.toNat_add_mod, hLt, nm4, n160]
    have e : (sevm.data.length + (2 ^ 256 - 4)) % 2 ^ 256 = sevm.data.length - 4 := by
      rw [show sevm.data.length + (2 ^ 256 - 4) = (sevm.data.length - 4) + 2 ^ 256 by omega,
        Nat.add_mod_right, Nat.mod_eq_of_lt (by omega)]
    rw [e]
    omega
  -- 0x52: the seed fits 128 bits
  unfold t_0052_c0
  cwalk
  rw [hs]
  refine rxc_branch_succ (B256.eqCheck_ne_zero_iff.mpr ?_) ?_
  · apply B256.toNat_inj
    rw [B256.toNat_shiftRight, n128, B256.toNat_toB256_of_lt (by omega), B256.toNat_zero,
      Nat.shiftRight_eq_div_pow]
    exact Nat.div_eq_of_lt hsl
  -- 0x62: the offset fits 64 bits
  unfold t_0062_c0
  cwalk
  rw [ho]
  refine rxc_branch_succ (B256.eqCheck_ne_zero_iff.mpr (B256.gtCheck_eq_zero_of_toNat_le ?_)) ?_
  · rw [B256.toNat_toB256_of_lt (by omega), nmax64]
    omega
  -- 0x79: `offset + 0x23 < calldatasize`
  unfold t_0079_c0
  cwalk
  refine rxc_branch_succ (ls_sltCheck_ne_zero ?_) ?_
  · rw [B256.slt_iff (by rw [hLt]; omega), B256.toNat_add_mod, B256.toNat_toB256_of_lt (by omega), n35, hLt,
      Nat.mod_eq_of_lt (by omega)]
    right
    omega
  -- 0x87: the length fits 64 bits
  unfold t_0087_c0
  cwalk
  rw [e4, hl]
  refine rxc_branch_succ (B256.eqCheck_ne_zero_iff.mpr (B256.gtCheck_eq_zero_of_toNat_le ?_)) ?_
  · rw [B256.toNat_toB256_of_lt (by omega), nmax64]
    omega
  -- 0xa0: `offset + length + 0x24 ≤ calldatasize`
  unfold t_00a0_c0
  cwalk
  refine rxc_branch_succ (B256.eqCheck_ne_zero_iff.mpr (B256.gtCheck_eq_zero_of_toNat_le ?_)) ?_
  · rw [B256.toNat_add_mod, B256.toNat_add_mod, n36, B256.toNat_toB256_of_lt (show offOf sevm < 2 ^ 256 by omega),
      B256.toNat_toB256_of_lt (show lenOf sevm < 2 ^ 256 by omega), hLt,
      Nat.mod_eq_of_lt (show offOf sevm + lenOf sevm < 2 ^ 256 by omega),
      Nat.mod_eq_of_lt (show offOf sevm + lenOf sevm + 36 < 2 ^ 256 by omega)]
    omega
  -- 0xb1: the parameter word reads as D6
  unfold t_00b1_c0
  cwalk
  refine rxc_branch_succ (B256.eqCheck_ne_zero_iff.mpr ?_) ?_
  · apply B256.toNat_inj
    rw [Blanc.B256.toNat_and, nmask, nd6, c4]
    exact hc.params
  -- 0xe6: the key index fits 64 bits
  unfold t_00e6_c0
  cwalk
  rw [hk]
  refine rxc_branch_succ (B256.eqCheck_ne_zero_iff.mpr ?_) ?_
  · apply B256.toNat_inj
    rw [B256.toNat_shiftRight, n64, B256.toNat_toB256_of_lt (by omega), B256.toNat_zero,
      Nat.shiftRight_eq_div_pow]
    exact Nat.div_eq_of_lt hkl
  -- 0xf6: at least one signature
  unfold t_00f6_c0
  cwalk
  refine rxc_branch_succ (B256.eqCheck_ne_zero_iff.mpr (B256.ltCheck_eq_zero_of_toNat_le ?_)) ?_
  · rw [B256.toNat_toB256_of_lt (by omega), n1176]
    omega
  -- 0x104: whole path nodes
  unfold t_0104_c0
  cwalk
  rw [eP]
  refine rxc_branch_succ (B256.eqCheck_ne_zero_iff.mpr ?_) ?_
  · apply B256.toNat_inj
    rw [B256.toNat_mod (by decide), B256.toNat_toB256_of_lt (by omega), n24, B256.toNat_zero]
    exact hc.path_whole
  exact k

/-- From `0x136`: the packed tweak fields, the expansion to 1,696 bytes, the digest hash, to the digit-sum head,
306 gas. -/
private theorem ls_digest {sevm : Sevm} {b : Devm} {r : Seg} (hc : Checked sevm) (hR : Ready sevm) {G : Nat}
    (k : SFunc.RunExactCut prog sevm [] (St b (0 :: 0 :: Nat.toB256 (dgOf sevm) :: tailOf sevm) (ls_mem sevm) G)
      t_01b5_c1 r) :
    SFunc.RunExactCut prog sevm [] (St b [Nat.toB256 (kiOf sevm), Nat.toB256 (lenOf sevm - 1176),
      Nat.toB256 (offOf sevm), Nat.toB256 (seedOf sevm)] ls_m0 (G + 306)) t_0136_c0 r := by
  have h0 := hR.push0
  have hsh := hR.shifts
  have n32 : (Bytes.toB256 [32]).toNat = 32 := by decide
  have n56 : (Bytes.toB256 [56]).toNat = 56 := by decide
  have n64 : (Bytes.toB256 [64]).toNat = 64 := by decide
  have n96 : (Bytes.toB256 [96]).toNat = 96 := by decide
  have n128 : (Bytes.toB256 [128]).toNat = 128 := by decide
  have n1664 : (Bytes.toB256 [6, 128]).toNat = 1664 := by decide
  have hm : Sevm.dataWord sevm (Bytes.toB256 [100]) = Nat.toB256 (msgOf sevm) := (toB256_toNat _).symm
  have h256 : (2 : Nat) ^ 64 < 2 ^ 256 := by norm_num
  have hsl := hc.seed_lt
  have hkl := hc.ki_lt
  have hol := hc.off_lt
  have hlg := hc.len_ge
  have e36 : Nat.toB256 (offOf sevm) + Bytes.toB256 [36] = Nat.toB256 (offOf sevm + 36 + 0) := by
    rw [show Bytes.toB256 [36] = Nat.toB256 36 by decide, Nat.toB256_add_toB256]
  have hV := cd_value hc (k := 0) (by omega)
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
  unfold t_0136_c0
  -- the packed seed and key index, then the expansion to 0x6a0
  cwalk
  rw [n128, n56, eS, eK, eB]
  refine ls_mstore (n := 96) (c := 158) (M' := ls_m1) n1664 ls_m0_size (by decide) rfl ?_
  -- the digest's tweak at 0
  cwalk
  rw [eT]
  refine ls_mstore (n := 1696) (c := 3) (M' := ls_m2 sevm) B256.toNat_zero ls_m1_size (by decide) rfl ?_
  -- the signature's first value at 32
  cwalk
  rw [e36, hV]
  refine ls_mstore (n := 1696) (c := 3) (M' := ls_m3 sevm) n32 (ls_m2_size sevm) (by decide) rfl ?_
  -- the message at 64
  cwalk
  rw [hm]
  refine ls_mstore (n := 1696) (c := 3) (M' := ls_mem sevm) n64 (ls_m3_size sevm) (by decide) rfl ?_
  -- the digest
  cwalk
  refine ls_keccak (c := 48) B256.toNat_zero n96 (ls_mem_size sevm) (by norm_num) (by decide) rfl (by wroom) ?_
  refine rxc_and (v := Nat.toB256 (dgOf sevm)) (ls_mem_hash sevm) (by wroom) ?_
  cwalk
  rw [t_01b5_c0_eq]
  exact k

/-- The start, forward: a call that passes the checks runs from the empty frame to the digit-sum head in exactly
`gStart` gas, in a state satisfying `JDigit … 0`; the digit-sum loop's forward contract runs it to the end. -/
theorem start_x {sevm : Sevm} {pre : Devm} (fresh : Exec.FreshEntry sevm pre) (hL : sevm.data.length < 2 ^ 64)
    (hc : Checked sevm) (hR : Ready sevm) {g : Nat} (hdigit : DigitX sevm pre)
    (hg : pre.gasLeft = g + gStart + digitGas sevm 0) :
    ∃ r, SFunc.RunExactCut prog sevm [] pre t_0000_c0 r ∧ FinalX sevm g r := by
  have hJ : JDigit sevm pre g 0
      (St pre (Nat.toB256 0 :: Nat.toB256 (dsumOf sevm 0) :: Nat.toB256 (dgOf sevm) :: tailOf sevm) (ls_mem sevm)
        (g + digitGas sevm 0)) :=
    ⟨by omega, ls_mem sevm, ls_mem_wf sevm, ls_mem_size sevm, rfl⟩
  obtain ⟨r, hrun, hfin⟩ := hdigit g 0 _ hJ
  have hstk : (Nat.toB256 0 :: Nat.toB256 (dsumOf sevm 0) :: Nat.toB256 (dgOf sevm) :: tailOf sevm) =
      (0 :: 0 :: Nat.toB256 (dgOf sevm) :: tailOf sevm) := by
    have hd : dsumOf sevm 0 = 0 := by simp only [dsumOf, List.take_zero, List.sum_nil]
    rw [hd, show Nat.toB256 0 = (0 : B256) by decide]
  rw [hstk] at hrun
  have hwalk := ls_checks hc hR hL (ls_digest hc hR hrun)
  rw [show g + digitGas sevm 0 + 306 + 402 = g + digitGas sevm 0 + 708 by omega,
    pre_eq_St fresh.1 fresh.2 (by rw [hg]; unfold gStart; omega)] at hwalk
  exact ⟨r, hwalk, hfin⟩

end WotsEvm
