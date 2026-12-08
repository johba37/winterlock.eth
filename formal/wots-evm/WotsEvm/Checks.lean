import WotsD6.Check
import WotsEvm.Prog
import WotsEvm.Steps
import WotsEvm.Words
import Blanc.ExecutionFrameEntry
import Blanc.Lift.Sound
import Blanc.Lift.InvWalk
import Blanc.Lift.InvWalkOps
import Blanc.Lift.WalkInvKit
import Blanc.Lift.WalkSteps
import Blanc.Lift.InvWalkWorld

namespace WotsEvm

open Jaune Blanc Blanc.Lift Blanc.Lift.WotsVerifierD6

/-- The 32-byte calldata word at byte offset `k` (zero past the end), as a number. -/
def cdWord (sevm : Sevm) (k : Nat) : Nat := (Sevm.dataWord sevm (Nat.toB256 k)).toNat

/-- The program has no call-family instruction, so Blanc's lifting theorem holds on every fork. -/
theorem noExec : ProgNoExec prog := progNoExec_of_all (by decide +kernel)

theorem checks {sevm : Sevm} {pre post : Devm}
    (image : sevm.code = code)
    (fresh : Exec.FreshEntry sevm pre) (hL : sevm.data.length < 2 ^ 64)
    (run : Exec 0 sevm pre (.ok post)) :
    sevm.value = 0 ∧
    cdWord sevm 0 >>> 224 = 0x1a926dff ∧
    164 ≤ sevm.data.length ∧
    cdWord sevm 4 &&& (2 ^ 256 - 1 - 0xff000000) = 0x1af00000418 ∧
    cdWord sevm 36 < 2 ^ 128 ∧
    cdWord sevm 68 < 2 ^ 64 ∧
    cdWord sevm 132 < 2 ^ 64 ∧
    cdWord sevm 132 + 36 ≤ sevm.data.length ∧
    cdWord sevm (cdWord sevm 132 + 4) < 2 ^ 64 ∧
    cdWord sevm 132 + cdWord sevm (cdWord sevm 132 + 4) + 36 ≤ sevm.data.length ∧
    1176 ≤ cdWord sevm (cdWord sevm 132 + 4) ∧
    (cdWord sevm (cdWord sevm 132 + 4) - 1176) % 24 = 0 := by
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
  have hval : sevm.value = 0 := eq_zero_of_iszero_ne_zero hw_val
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
  have c0 : Bytes.toB256 [] = Nat.toB256 0 := by decide
  have c4 : Bytes.toB256 [4] = Nat.toB256 4 := by decide
  have c36 : Bytes.toB256 [36] = Nat.toB256 36 := by decide
  have c68 : Bytes.toB256 [68] = Nat.toB256 68 := by decide
  have c132 : Bytes.toB256 [132] = Nat.toB256 132 := by decide
  have n4 : (Bytes.toB256 [4]).toNat = 4 := by decide
  have n24 : (Bytes.toB256 [24]).toNat = 24 := by decide
  have n35 : (Bytes.toB256 [35]).toNat = 35 := by decide
  have n36 : (Bytes.toB256 [36]).toNat = 36 := by decide
  have n64 : (Bytes.toB256 [64]).toNat = 64 := by decide
  have n128 : (Bytes.toB256 [128]).toNat = 128 := by decide
  have n160 : (Bytes.toB256 [160]).toNat = 160 := by decide
  have n224 : (Bytes.toB256 [224]).toNat = 224 := by decide
  have nsel : (Bytes.toB256 [26, 146, 109, 255]).toNat = 0x1a926dff := by decide
  have nm4 : (Bytes.toB256 [255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 252]).toNat = 2 ^ 256 - 4 := by decide
  have nmax64 : (Bytes.toB256 [255, 255, 255, 255, 255, 255, 255, 255]).toNat = 2 ^ 64 - 1 := by decide
  have nmask : (Bytes.toB256 [255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 0, 255, 255, 255]).toNat = 2 ^ 256 - 1 - 0xff000000 := by decide
  have nd6 : (Bytes.toB256 [1, 175, 0, 0, 4, 24]).toNat = 0x1af00000418 := by decide
  have n1176 : (Bytes.toB256 [4, 152]).toNat = 1176 := by decide
  have nm1176 : (Bytes.toB256 [255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 251, 104]).toNat = 2 ^ 256 - 1176 := by decide
  rw [c0] at h1
  rw [c36] at h3
  rw [c132] at h4 h5 h6 h7 h10 h11
  rw [c4] at h8
  rw [c68] at h9
  have hp256 : (2 : Nat) ^ 64 < 2 ^ 256 := by norm_num
  have hLt : (Nat.toB256 sevm.data.length).toNat = sevm.data.length :=
    B256.toNat_toB256_of_lt (by omega)
  -- the selector
  have e1 := congrArg B256.toNat (B256.eq_of_eqCheck_ne_zero h1)
  rw [B256.toNat_shiftRight, n224, nsel] at e1
  -- the head is long enough: `slt(calldatasize - 4, 160)` is false
  have e2 := B256.sltCheck_eq_zero (B256.eq_of_eqCheck_ne_zero h2)
  rw [B256.slt_iff (by rw [n160]; norm_num), B256.toNat_add_mod, hLt, nm4, n160] at e2
  have hL164 : 164 ≤ sevm.data.length := by
    by_cases h4' : 4 ≤ sevm.data.length
    · have : (sevm.data.length + (2 ^ 256 - 4)) % 2 ^ 256 = sevm.data.length - 4 := by
        rw [show sevm.data.length + (2 ^ 256 - 4) = (sevm.data.length - 4) + 2 ^ 256 by omega,
          Nat.add_mod_right, Nat.mod_eq_of_lt (by omega)]
      rw [this] at e2; omega
    · have : (sevm.data.length + (2 ^ 256 - 4)) % 2 ^ 256 = sevm.data.length + (2 ^ 256 - 4) :=
        Nat.mod_eq_of_lt (by omega)
      rw [this] at e2; omega
  have hcd : ∀ k, (Sevm.dataWord sevm (Nat.toB256 k)).toNat = cdWord sevm k := fun _ => rfl
  rw [hcd] at e1
  -- the seed fits 128 bits
  have e3 := congrArg B256.toNat (B256.eq_of_eqCheck_ne_zero h3)
  rw [B256.toNat_shiftRight, n128, B256.toNat_zero, Nat.shiftRight_eq_div_pow, Nat.div_eq_zero_iff_lt
    (Nat.two_pow_pos _), hcd] at e3
  -- the offset fits 64 bits
  have e4 := B256.gtCheck_eq_zero_iff.mp (B256.eq_of_eqCheck_ne_zero h4)
  rw [B256.lt_iff_toNat_lt_toNat, nmax64, hcd] at e4
  have hoff : cdWord sevm 132 < 2 ^ 64 := by omega
  -- the length word sits at `offset + 4`
  have eadd : Sevm.dataWord sevm (Nat.toB256 132) + Bytes.toB256 [4] = Nat.toB256 (cdWord sevm 132 + 4) := by
    apply B256.toNat_inj
    rw [B256.toNat_add_mod, n4, B256.toNat_toB256_of_lt (by omega), hcd]
    exact Nat.mod_eq_of_lt (by omega)
  rw [eadd] at h6 h7 h10 h11
  -- `slt(offset + 0x23, calldatasize)`
  have e5 := B256.sltCheck_ne_zero h5
  rw [B256.slt_iff (by rw [hLt]; omega), B256.toNat_add_mod, n35, hLt, hcd,
    Nat.mod_eq_of_lt (by omega)] at e5
  have e5' : cdWord sevm 132 + 36 ≤ sevm.data.length := by omega
  -- the length fits 64 bits
  have e6 := B256.gtCheck_eq_zero_iff.mp (B256.eq_of_eqCheck_ne_zero h6)
  rw [B256.lt_iff_toNat_lt_toNat, nmax64, hcd] at e6
  have hlen : cdWord sevm (cdWord sevm 132 + 4) < 2 ^ 64 := by omega
  -- `offset + length + 0x24 ≤ calldatasize`
  have e7 := B256.gtCheck_eq_zero_iff.mp (B256.eq_of_eqCheck_ne_zero h7)
  rw [B256.lt_iff_toNat_lt_toNat, hLt, B256.toNat_add_mod, B256.toNat_add_mod, n36, hcd, hcd,
    Nat.mod_eq_of_lt (by omega), Nat.mod_eq_of_lt (by omega)] at e7
  have e7' : cdWord sevm 132 + cdWord sevm (cdWord sevm 132 + 4) + 36 ≤ sevm.data.length := by omega
  -- the parameter word reads as D6
  have e8 := congrArg B256.toNat (B256.eq_of_eqCheck_ne_zero h8)
  rw [Blanc.B256.toNat_and, nmask, nd6, hcd] at e8
  -- the key index fits 64 bits
  have e9 := congrArg B256.toNat (B256.eq_of_eqCheck_ne_zero h9)
  rw [B256.toNat_shiftRight, n64, B256.toNat_zero, Nat.shiftRight_eq_div_pow, Nat.div_eq_zero_iff_lt
    (Nat.two_pow_pos _), hcd] at e9
  -- at least one signature
  have e10 := B256.ltCheck_eq_zero_iff.mp (B256.eq_of_eqCheck_ne_zero h10)
  rw [B256.lt_iff_toNat_lt_toNat, n1176, hcd] at e10
  have hsig : 1176 ≤ cdWord sevm (cdWord sevm 132 + 4) := by omega
  -- whole path nodes
  have e11 := congrArg B256.toNat (B256.eq_of_eqCheck_ne_zero h11)
  rw [B256.toNat_mod (by decide), B256.toNat_add_mod, nm1176, n24, B256.toNat_zero, hcd,
    show cdWord sevm (cdWord sevm 132 + 4) + (2 ^ 256 - 1176) =
      (cdWord sevm (cdWord sevm 132 + 4) - 1176) + 2 ^ 256 by omega,
    Nat.add_mod_right, Nat.mod_eq_of_lt (show cdWord sevm (cdWord sevm 132 + 4) - 1176 < 2 ^ 256 by omega)] at e11
  refine ⟨hval, ?_, hL164, ?_, ?_, ?_, hoff, e5', hlen, e7', hsig, ?_⟩
  · exact e1
  · exact e8
  · exact e3
  · exact e9
  · exact e11

end WotsEvm
