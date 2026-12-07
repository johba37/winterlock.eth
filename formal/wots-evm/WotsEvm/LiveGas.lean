import WotsEvm.LiveInv
import WotsEvm.Chain

/-!
# Exact gas: the total

The chains take `15 - aEff i` steps each, and `aEff i` is nibble `i` of the word the chains read their digits from
(`ddOf`: the digest on a hit, `missWord` on a miss). Those 48 nibbles add up to 431 either way: on a hit because the
digest is accepted, on a miss because `missWord` was chosen so. So the chains take 48 · 15 − 431 = 289 steps in all,
and a call costs `gStart + digitGas 0 = 49,843 + 261 · nLOf` gas, whatever the signature.
-/

namespace WotsEvm

open Jaune Blanc Wots

/-- The sum of the top `k` nibbles of `w`. -/
def nibSum (w : Nat) : Nat → Nat
  | 0 => 0
  | k + 1 => nibSum w k + w / 2 ^ (252 - 4 * k) % 16

variable {sevm : Sevm}

/-- The chain loop's remaining gas, with the steps counted through the nibble sums. -/
theorem chainGas_sum : ∀ k, k ≤ 48 → chainGas sevm (48 - k) + 118 * nibSum (ddOf sevm) 48 =
    k * 1983 + gChainExit + climbGas sevm 0 + 118 * nibSum (ddOf sevm) (48 - k)
  | 0, _ => by
    rw [Nat.sub_zero, chainGas_48]
    omega
  | k + 1, hk => by
    have hi : 48 - (k + 1) < 48 := by omega
    have e : 48 - (k + 1) + 1 = 48 - k := by omega
    have ih := chainGas_sum k (by omega)
    have hd := chain_ddDigit (sevm := sevm) hi
    have hlt : ddOf sevm / 2 ^ (252 - 4 * (48 - (k + 1))) % 16 < 16 := Nat.mod_lt _ (by norm_num)
    have hs : nibSum (ddOf sevm) (48 - k) =
        nibSum (ddOf sevm) (48 - (k + 1)) + ddOf sevm / 2 ^ (252 - 4 * (48 - (k + 1))) % 16 := by
      rw [← e]
      rfl
    rw [chainGas_lt sevm hi, e]
    unfold gChainBody gStep gStepExit
    omega

/-- On a hit the nibble sums are the digit sums. -/
theorem nibSum_dg : ∀ k, k ≤ 48 → nibSum (dgOf sevm) k = dsumOf sevm k
  | 0, _ => by simp only [nibSum, dsumOf, List.take_zero, List.sum_nil]
  | k + 1, hk => by
    rw [nibSum, nibSum_dg k (by omega), dsum_succ (by omega)]

theorem nibSum_miss : nibSum missWord 48 = 431 := by
  decide +kernel

/-- The 48 nibbles the chains read add up to 431, on a hit and on a miss. -/
theorem nibSum_dd : nibSum (ddOf sevm) 48 = 431 := by
  unfold ddOf
  split
  · next h => rw [nibSum_dg 48 le_rfl]; exact acceptedOf_iff.mp h
  · exact nibSum_miss

/-- **The total**: from the first instruction to the return, `49,843 + 261 · nLOf` gas. -/
theorem total_gas : gStart + digitGas sevm 0 = 49843 + 261 * nLOf sevm := by
  have h := chainGas_sum (sevm := sevm) 48 le_rfl
  rw [Nat.sub_self, nibSum_dd, show nibSum (ddOf sevm) 0 = 0 from rfl] at h
  unfold gChainExit climbGas gClimb gClimbExit at h
  unfold gStart digitGas gDigit gDigitExit
  omega

end WotsEvm
