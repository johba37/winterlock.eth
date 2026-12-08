import LsfEvm.Fors
import LsfV.Check
import Blanc.ExecutionFrameEntry
import Blanc.Lift.Sound
import Blanc.Lift.WalkInvKit
import Blanc.Lift.InvWalkWorld

/-!
# From the first instruction to the FORS loop

The code checks that no value is sent and that the calldata is 4724 bytes long (else it reverts), hashes the message
digest, cuts the leaf index from it and enters the FORS loop with `InvFors 0`.
-/

namespace LsfEvm

open Jaune Blanc Blanc.Lift Blanc.Lift.LeanSphincsFVerifier LeanSphincsF

theorem noExec : ProgNoExec prog := progNoExec_of_all (by decide +kernel)

/-- The digest hash: the words at 0, 0x20 and the high half of the word at 0x40. -/
theorem kec_digest {M : Mem} (hM : Mem.Wf M) (w0 w1 w2 : Nat) :
    kec ((((M.write 0 (Nat.toB256 w0).toBytes).write 32 (Nat.toB256 w1).toBytes).write 64
      (Nat.toB256 w2).toBytes).read 0 80).1 = Hk (be 32 w0 ++ be 32 w1 ++ (be 32 w2).take 16) := by
  apply kec_w3 hM (Blanc.Lift.Mem.reads_data M)
  rw [show (80 : Nat) = 32 + 48 from rfl, slice_split, show (48 : Nat) = 32 + 16 from rfl, slice_split,
    slice_write_before _ _ (by omega), slice_write_before _ _ (by omega), slice_write_word,
    show (0 : Nat) + 32 = 32 from rfl, slice_write_before _ _ (by omega), slice_write_word,
    show (32 : Nat) + 32 = 64 from rfl, slice_write_word_prefix _ _ _ _ (by omega), toU8_append, toU8_append,
    List.append_assoc]

/-- The digest hash's input, as the code writes it, is the specification's. -/
theorem digest_eq (sevm : Sevm) (hlen : sevm.data.length = 4724) :
    Hk (be 32 (cdw sevm 0 * 340282366920938463463374607431768211456 + 221360928884514619392) ++ be 32 (cdw sevm 32) ++
      (be 32 (cdw sevm 64)).take 16) = dgOf sevm := by
  unfold dgOf digest
  congr 1
  have hc0 := cdw_lt sevm 0
  have hp := pOf_eq sevm hlen
  rw [← be_mod 32, show (cdw sevm 0 * 340282366920938463463374607431768211456 + 221360928884514619392) % 256 ^ 32 =
      pOf sevm * 2 ^ 128 + addrN MSG 0 0 0 by simp only [addrN, bsw4, bsw3, MSG]; norm_num; omega,
    be32_pair _ _ (addrN_lt _ _ _ _ (by unfold MSG; omega)), be16_addrN _ _ _ _ (by unfold MSG; omega),
    ← List.take_of_length_le (l := be 32 (cdw sevm 32)) (i := 32) (by rw [be_length]),
    take_be_cdw sevm (by omega) (by omega), take_be_cdw sevm (by omega) (by omega), slice_sigOf]
  rfl

/-- The leaf index, as the code assembles it from digest bytes 24..27. -/
theorem idx_code (sevm : Sevm) :
    dgOf sevm / 72057594037927936 % 256 + dgOf sevm / 281474976710656 % 256 * 256 +
        (dgOf sevm / 1099511627776 % 256 * 65536 + dgOf sevm / 4294967296 % 256 % 4 * 16777216) = idxOf sevm := by
  unfold idxOf leafIndex
  rw [← le_code _ _ (by omega)]
  simp only [Nat.reduceSub, Nat.reduceAdd, Nat.reducePow]
  omega

theorem bsw4_bytes {a b c e : Nat} (ha : a < 256) (hb : b < 256) (hc : c < 256) (he : e < 256) :
    bsw4 (a + b * 256 + (c * 65536 + e * 16777216)) = a * 16777216 + b * 65536 + (c * 256 + e) := by
  have h0 : (a + b * 256 + (c * 65536 + e * 16777216)) % 256 = a := by omega
  have h1 : (a + b * 256 + (c * 65536 + e * 16777216)) / 2 ^ 8 % 256 = b := by norm_num; omega
  have h2 : (a + b * 256 + (c * 65536 + e * 16777216)) / 2 ^ 16 % 256 = c := by norm_num; omega
  have h3 : (a + b * 256 + (c * 65536 + e * 16777216)) / 2 ^ 24 % 256 = e := by norm_num; omega
  unfold bsw4
  rw [h0, h1, h2, h3]
  norm_num
  omega

theorem pl_mod (d B : Nat) :
    (d * 340282366920938463463374607431768211456 + B * 79228162514264337593543950336) % 2 ^ 256 =
      (d % 2 ^ 128 * 2 ^ 128 + B * 2 ^ 96) % 2 ^ 256 := by
  omega

/-- The word P ‖ leaf index the code keeps for the FORS, chain, encoding and leaf hashes. -/
theorem pl_word (sevm : Sevm) (hlen : sevm.data.length = 4724) :
    Nat.toB256 (cdw sevm 0 * 340282366920938463463374607431768211456 +
      (dgOf sevm / 72057594037927936 % 256 * 16777216 + dgOf sevm / 281474976710656 % 256 * 65536 +
          (dgOf sevm / 1099511627776 % 256 * 256 + dgOf sevm / 4294967296 % 256 % 4)) *
        79228162514264337593543950336) = Nat.toB256 (plOf sevm) := by
  apply toB256_congr
  unfold plOf
  rw [pOf_eq sevm hlen, ← idx_code]
  have hc0 := cdw_lt sevm 0
  have ha : dgOf sevm / 72057594037927936 % 256 < 256 := Nat.mod_lt _ (by norm_num)
  have hb : dgOf sevm / 281474976710656 % 256 < 256 := Nat.mod_lt _ (by norm_num)
  have hc : dgOf sevm / 1099511627776 % 256 < 256 := Nat.mod_lt _ (by norm_num)
  have he : dgOf sevm / 4294967296 % 256 % 4 < 4 := Nat.mod_lt _ (by norm_num)
  generalize dgOf sevm / 72057594037927936 % 256 = a at ha ⊢
  generalize dgOf sevm / 281474976710656 % 256 = b at hb ⊢
  generalize dgOf sevm / 1099511627776 % 256 = c at hc ⊢
  generalize dgOf sevm / 4294967296 % 256 % 4 = e at he ⊢
  rw [bsw4_bytes ha hb hc (by omega)]
  exact pl_mod _ _

theorem p_word (sevm : Sevm) (hlen : sevm.data.length = 4724) :
    Nat.toB256 (cdw sevm 0 * 340282366920938463463374607431768211456) =
      Nat.toB256 (pOf sevm * 340282366920938463463374607431768211456) := by
  apply toB256_congr
  rw [pOf_eq sevm hlen]
  omega

set_option maxHeartbeats 4000000 in
theorem start {sevm : Sevm} {pre post : Devm}
    (image : sevm.code = code) (fresh : Exec.FreshEntry sevm pre) (hL : sevm.data.length < 2 ^ 64)
    (run : Exec 0 sevm pre (.ok post)) :
    sevm.data.length = 4724 ∧
      ∃ d, InvFors sevm pre 0 d ∧ SFunc.RunCut prog sevm [] d t_0085_c2 (.done (.halted post)) := by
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
  unfold t_001d_c0 at runC
  winv 73 at runC
  norm_words at runC
  have hlen : sevm.data.length = 4724 := by
    norm_words at h1
    by_contra h
    simp only [h, ↓reduceIte] at h1
    exact h1 (by decide)
  rw [kec_digest (Mem.wf_empty.write _ _), digest_eq sevm hlen, idx_code, pl_word sevm hlen, p_word sevm hlen,
    t_0085_c0_eq] at runC
  exact ⟨hlen, _, ⟨by omega, _, _, _, _, _, Mem.Wf.extend ((((Mem.wf_empty.write _ _).write _ _).write _ _).write _ _)
    0 80, Blanc.Lift.Mem.reads_data _, rfl, rfl⟩, runC⟩

end LsfEvm
