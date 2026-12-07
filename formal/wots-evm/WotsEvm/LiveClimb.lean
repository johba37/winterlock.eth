import WotsEvm.LiveInv
import WotsEvm.Climb

/-!
# Exact gas: the Merkle climb (entry 5, pc `0x311`) and the return (entry 4)

One level below `nLOf` costs 261 gas (`climb_iter`): the node tweak written at 0, the node so far and the sibling at
0x20 and 0x40 in the order bit `l` of the key index gives, the 96 bytes hashed. The bit is split on first, so the two
store addresses are numerals. At `nLOf` the last head test, the jump to the return and the return cost 61
(`climb_exit`); the frame halts with `node * hit`, the specification's word.
-/

namespace WotsEvm

open Jaune Blanc Blanc.Lift Blanc.Lift.WotsVerifierD6 Wots

/-- The climb's stack after `l` levels. -/
abbrev climbStack (sevm : Sevm) (l : Nat) : List B256 :=
  [Nat.toB256 (hitOf sevm), Nat.toB256 l, Nat.toB256 (nodeAt sevm l), Nat.toB256 (kiOf sevm >>> l),
    Nat.toB256 (nLOf sevm), Nat.toB256 (offOf sevm), Nat.toB256 (seedOf sevm <<< 128)]

set_option maxHeartbeats 1000000 in
/-- **One level**, below `nLOf`: 261 gas. -/
theorem climb_iter {sevm : Sevm} {b : Devm} {l : Nat} {M : Mem} {G : Nat} (hc : Checked sevm) (hR : Ready sevm)
    (hlt : l < nLOf sevm) (hM : Mem.Wf M) (hs : M.size = 1696) :
    ∃ M', Mem.Wf M' ∧ M'.size = 1696 ∧
      SFunc.RunExactCut prog sevm [5, 3, 1] (St b (climbStack sevm l) M (G + 261)) t_0311_c5
        (.at 5 (St b (climbStack sevm (l + 1)) M' G)) := by
  have h0 := hR.push0
  have hsh := hR.shifts
  have hlen := hc.len_lt
  have hki := hc.ki_lt
  have hnL : nLOf sevm = (lenOf sevm - 1176) / 24 := rfl
  have hnL64 : nLOf sevm < 2 ^ 64 := by omega
  have hki0 : kiOf sevm >>> l < 2 ^ 256 := by
    rw [Nat.shiftRight_eq_div_pow]
    exact Nat.lt_of_le_of_lt (Nat.div_le_self _ _) (by omega)
  have hki1 : kiOf sevm >>> (l + 1) < 2 ^ 256 := by
    rw [Nat.shiftRight_eq_div_pow]
    exact Nat.lt_of_le_of_lt (Nat.div_le_self _ _) (by omega)
  have hcond : (Nat.toB256 l <? Nat.toB256 (nLOf sevm)) ≠ 0 := by
    apply B256.ltCheck_ne_zero_iff.mpr
    rwa [B256.lt_iff_toNat_lt_toNat, B256.toNat_toB256_of_lt (by omega), B256.toNat_toB256_of_lt (by omega)]
  have e_l1 : Nat.toB256 l + Bytes.toB256 [1] = Nat.toB256 (l + 1) := by
    rw [show Bytes.toB256 [1] = Nat.toB256 1 by decide, Nat.toB256_add_toB256]
  have e_idx : Nat.toB256 (kiOf sevm >>> l) >>> (Bytes.toB256 [1]).toNat =
      Nat.toB256 (kiOf sevm >>> (l + 1)) := by
    apply B256.toNat_inj
    rw [B256.toNat_shiftRight, show (Bytes.toB256 [1]).toNat = 1 by decide, B256.toNat_toB256_of_lt hki0,
      B256.toNat_toB256_of_lt hki1, Nat.shiftRight_add]
  have e_addr : Nat.toB256 (offOf sevm) + Nat.toB256 l * Bytes.toB256 [24] + Bytes.toB256 [4, 188] =
      Nat.toB256 (offOf sevm + 36 + (1176 + 24 * l)) := by
    rw [show Bytes.toB256 [24] = Nat.toB256 24 by decide, show Bytes.toB256 [4, 188] = Nat.toB256 1212 by decide,
      Nat.toB256_mul_toB256, Nat.toB256_add_toB256, Nat.toB256_add_toB256,
      show offOf sevm + l * 24 + 1212 = offOf sevm + 36 + (1176 + 24 * l) by omega]
  have e_sib := cd_value hc (k := 1176 + 24 * l) (by omega)
  have n0' : (0 : B256).toNat = 0 := by decide
  have n96 : (Bytes.toB256 [96]).toNat = 96 := by decide
  rcases Nat.mod_two_eq_zero_or_one (kiOf sevm >>> l) with hbit | hbit1
  · -- bit `l` is 0: the node so far is the left child, at 0x20
    have a32 : (Bytes.toB256 [32] + Bytes.toB256 []).toNat = 32 := by decide
    have a64 : (Bytes.toB256 [64] - Bytes.toB256 []).toNat = 64 := by decide
    have hs3 : (((M.write 0 (Nat.toB256 (tweak (seedOf sevm) typeNode (kiOf sevm >>> (l + 1)) 0 (l + 1))).toBytes).write
        32 (Nat.toB256 (nodeAt sevm l)).toBytes).write 64
        (Nat.toB256 (valueAt p6 (sigOf sevm) (1176 + 24 * l))).toBytes).size = 1696 :=
      size_write (size_write (size_write hs (by decide) _) (by decide) _) (by decide) _
    have e_node : Nat.toB256 (p6.trunc (p6.hash Hk [tweak (seedOf sevm) typeNode (kiOf sevm >>> (l + 1)) 0 (l + 1),
        nodeAt sevm l, valueAt p6 (sigOf sevm) (1176 + 24 * l)])) = Nat.toB256 (nodeAt sevm (l + 1)) := by
      rw [nodeAt_succ hlt, ite_eq_left hbit]
      rfl
    refine ⟨_, ((hM.write _ _).write _ _).write _ _, hs3, ?_⟩
    unfold t_0311_c5
    cwalk
    refine rxc_branch_succ hcond ?_
    unfold t_031f_c5
    cwalk
    rw [e_l1, node_tweak_eq hc.seed_lt hki (by omega), e_idx]
    refine rxc_mstore (c := 3) (mem_charge hs (by decide)) rfl ?_
    cwalk
    rw [climb_off_even hki0 hbit]
    refine rxc_mstore (c := 3) (mem_charge (size_write hs (by decide) _) (by decide)) rfl ?_
    cwalk
    rw [e_addr, e_sib]
    refine rxc_mstore (c := 3) (mem_charge (size_write (size_write hs (by decide) _) (by decide) _) (by decide))
      rfl ?_
    rw [n0', a32, a64]
    cwalk
    refine rxc_keccak (c := 48) ((keccak_charge hs3 (by decide)).trans (by decide)) rfl
      (read_self hs3 (by decide)) (by wroom) ?_
    cwalk
    rw [n0', n96, hash3 hM, e_node, e_l1]
    refine rxc_jumpCut ?_
    decide
  · -- bit `l` is 1: the node so far is the right child, at 0x40
    have hbit : kiOf sevm >>> l % 2 ≠ 0 := by omega
    have a64 : (Bytes.toB256 [32] + Bytes.toB256 [32]).toNat = 64 := by decide
    have a32 : (Bytes.toB256 [64] - Bytes.toB256 [32]).toNat = 32 := by decide
    have hs3 : (((M.write 0 (Nat.toB256 (tweak (seedOf sevm) typeNode (kiOf sevm >>> (l + 1)) 0 (l + 1))).toBytes).write
        64 (Nat.toB256 (nodeAt sevm l)).toBytes).write 32
        (Nat.toB256 (valueAt p6 (sigOf sevm) (1176 + 24 * l))).toBytes).size = 1696 :=
      size_write (size_write (size_write hs (by decide) _) (by decide) _) (by decide) _
    have e_node : Nat.toB256 (p6.trunc (p6.hash Hk [tweak (seedOf sevm) typeNode (kiOf sevm >>> (l + 1)) 0 (l + 1),
        valueAt p6 (sigOf sevm) (1176 + 24 * l), nodeAt sevm l])) = Nat.toB256 (nodeAt sevm (l + 1)) := by
      rw [nodeAt_succ hlt, ite_eq_right hbit]
      rfl
    refine ⟨_, ((hM.write _ _).write _ _).write _ _, hs3, ?_⟩
    unfold t_0311_c5
    cwalk
    refine rxc_branch_succ hcond ?_
    unfold t_031f_c5
    cwalk
    rw [e_l1, node_tweak_eq hc.seed_lt hki (by omega), e_idx]
    refine rxc_mstore (c := 3) (mem_charge hs (by decide)) rfl ?_
    cwalk
    rw [climb_off_odd hki0 hbit1]
    refine rxc_mstore (c := 3) (mem_charge (size_write hs (by decide) _) (by decide)) rfl ?_
    cwalk
    rw [e_addr, e_sib]
    refine rxc_mstore (c := 3) (mem_charge (size_write (size_write hs (by decide) _) (by decide) _) (by decide))
      rfl ?_
    rw [n0', a64, a32]
    cwalk
    refine rxc_keccak (c := 48) ((keccak_charge hs3 (by decide)).trans (by decide)) rfl
      (read_self hs3 (by decide)) (by wroom) ?_
    cwalk
    rw [n0', n96, climb_hash3_swap hM, e_node, e_l1]
    refine rxc_jumpCut ?_
    decide

/-- **The end**, at `nLOf` levels: the last head test, the jump to the return and the return, 61 gas. -/
theorem climb_exit {sevm : Sevm} {b : Devm} {M : Mem} {g : Nat} (hR : Ready sevm) (hM : Mem.Wf M)
    (hs : M.size = 1696) :
    ∃ r, SFunc.RunExactCut prog sevm [5, 3, 1] (St b (climbStack sevm (nLOf sevm)) M (g + 61)) t_0311_c5 r ∧
      FinalX sevm g r := by
  have h0 := hR.push0
  have hsh := hR.shifts
  have hcond : (Nat.toB256 (nLOf sevm) <? Nat.toB256 (nLOf sevm)) = 0 := by
    apply B256.ltCheck_eq_zero_iff.mpr
    exact lt_irrefl _
  have eres : Nat.toB256 (nodeAt sevm (nLOf sevm)) * Nat.toB256 (hitOf sevm) = Nat.toB256 (resultOf sevm) := by
    rw [Nat.toB256_mul_toB256]
    unfold resultOf hitOf
    by_cases h : acceptedOf sevm = true
    · simp only [h, ↓reduceIte, Nat.mul_one]
    · simp only [h, Bool.false_eq_true, ↓reduceIte, Nat.mul_zero]
  have hs1 : (M.write (0 : B256).toNat (Nat.toB256 (nodeAt sevm (nLOf sevm)) * Nat.toB256 (hitOf sevm)).toBytes).size
      = 1696 := size_write hs (by decide) _
  refine ⟨?r, ?run, ?fin⟩
  case run =>
    unfold t_0311_c5
    cwalk
    refine rxc_branch_zeroOf hcond ?_
    unfold t_031a_c5
    cwalk
    refine rxc_jump prog_4 (by decide) ?_
    unfold t_03de_c4
    cwalk
    refine rxc_mstore (c := 3) (mem_charge hs (by decide)) rfl ?_
    cwalk
    refine rxc_return_any (i := 0) (sz := Bytes.toB256 [32]) (S := climbStack sevm (nLOf sevm)) St.stack ?_
    · rw [St.extCost_eq hs1, memExtSize_of_le (by decide) (by decide), Nat.sub_self]
  case fin =>
    refine ⟨_, rfl, ?_, ?_⟩
    swap
    · rw [(returnPost_facts _ _ _ _).2.2.2]
      rfl
    rw [(returnPost_facts _ _ _ _).1]
    rw [St.memory, show (Bytes.toB256 [32]).toNat = 32 by decide, Mem.read_write_word_of_wf hM, eres]

/-- **The climb's contract.** -/
theorem climb_x {sevm : Sevm} {b : Devm} (hc : Checked sevm) (hR : Ready sevm) : ClimbX sevm b := by
  intro g l0 d hJ
  have hl0 := hJ.1
  refine SFunc.RunExactCut.iterate (fs := prog) (sevm := sevm) (C := [3, 1]) (k := 5) prog_5 (by decide)
    (fun m d => JClimb sevm b g (l0 + m) d) (nLOf sevm - l0) (FinalX sevm g) ?_ ?_ d hJ
  · intro m hm d hJ
    obtain ⟨-, M, hM, hs, rfl⟩ := hJ
    have hlt : l0 + m < nLOf sevm := by omega
    obtain ⟨M', hM', hs', run⟩ := climb_iter (b := b) (G := g + climbGas sevm (l0 + m + 1)) hc hR hlt hM hs
    refine ⟨_, ?_, ⟨by omega, M', hM', hs', rfl⟩⟩
    rw [show g + climbGas sevm (l0 + m) = (g + climbGas sevm (l0 + m + 1)) + 261 by
      unfold climbGas gClimb; omega]
    exact run
  · intro d hJ
    obtain ⟨-, M, hM, hs, rfl⟩ := hJ
    rw [show l0 + (nLOf sevm - l0) = nLOf sevm by omega,
      show g + climbGas sevm (nLOf sevm) = g + 61 by unfold climbGas gClimbExit; simp only [Nat.sub_self, Nat.zero_mul,
        Nat.zero_add]]
    obtain ⟨r, run, hfin⟩ := climb_exit (b := b) (g := g) hR hM hs
    refine ⟨r, run, ?_, hfin⟩
    rintro d' rfl
    obtain ⟨post, h, -⟩ := hfin
    cases h

end WotsEvm
