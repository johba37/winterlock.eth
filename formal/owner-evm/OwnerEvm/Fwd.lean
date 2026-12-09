import OwnerEvm.StaticChild
import OwnerEvm.Jumps
import OwnerEvm.Lift
import Blanc.Lift.ExactWalk
import Blanc.Lift.ExactWalkOps
import Blanc.Lift.ExactWalkMemory
import Blanc.Lift.ExactWalkSolc
import Blanc.Lift.ExactWalkCutOps
import Blanc.Lift.WalkSteps
import Blanc.Lift.CreationOps
import Blanc.Lift.WalkKit

/-!
# Forward steps for the owner's exact runs

The liveness direction builds a run of the lifted program forward, `SFunc.RunExact prog sevm d t o`, from a state
whose gas is `G + c`, one instruction at a time, with Blanc's `rx_*` steps. A step charging a numeral passes
`G + (N - c)` on by Lean's Nat-offset unification; a step whose charge depends on the state (SLOAD, SSTORE, memory
growth by a length from the calldata) takes the charge as a variable with its defining equation (Blanc's
`rx_sload_selC`, `rx_sstoreC`), so the gas expression names the charges in the order they are paid.

`ADDRESS` has no forward step in Blanc; it is below. `ostep` takes one straight-line step, `owalk` takes them up to
the first node it does not handle (a branch, a memory access, a hash, a storage access, a call, a leaf).
-/

namespace OwnerEvm

open Jaune Blanc Blanc.Lift

section Steps

variable {fs : List SFunc} {sevm : Sevm} {b : Devm} {f : SFunc} {o : Outcome} {S : List B256} {M : Mem} {G : Nat}

/-- `ADDRESS`. -/
theorem rx_address (hroom : S.length < 1024)
    (k : SFunc.RunExact fs sevm (St b (sevm.currentTarget.toB256 :: S) M G) f o) :
    SFunc.RunExact fs sevm (St b S M (G + 2)) (.next (.reg .address) f) o :=
  .next (Ninst.runCompiled_pushItem (devm := St b S M (G + 2)) (G := G) (cost := gBase)
    (by rintro ⟨⟩) rfl rfl hroom) k

/-- The gas split as `G' + c`, for a charge `c` the gas covers: a step whose charge is not a numeral (or a run of
numeral charges summed up front) then takes it by Nat-offset unification. The walk keeps how `G` was split. -/
theorem rx_split (c : Nat) (hc : c ≤ G)
    (k : ∀ G', G = G' + c → SFunc.RunExact fs sevm (St b S M (G' + c)) f o) :
    SFunc.RunExact fs sevm (St b S M G) f o := by
  have h := k (G - c) (by omega)
  rwa [Nat.sub_add_cancel hc] at h

/-- A `JUMPI` that falls through, its condition shown 0. -/
theorem rx_bz {d w : B256} {g : SFunc} (hw : w = 0) (k : SFunc.RunExact fs sevm (St b S M G) f o) :
    SFunc.RunExact fs sevm (St b (d :: w :: S) M (G + 10)) (.branch f g) o := by
  subst hw; exact rx_branch_zero k

/-- A `JUMPI` that jumps, its condition shown not 0. -/
theorem rx_bs {d w : B256} {g : SFunc} (hw : w ≠ 0) (k : SFunc.RunExact fs sevm (St b S M G) g o) :
    SFunc.RunExact fs sevm (St b (d :: w :: S) M (G + 10)) (.branch f g) o :=
  rx_branch_succ hw k

/-- `MSTORE` at an offset known as a number, over a memory of known size; the charge is what the growth costs. -/
theorem rx_mstoreN {i v : B256} {i' n c : Nat} {M' : Mem} (hi : i.toNat = i') (hn : M.size = n)
    (hc : 3 + (calculateMemoryGasCost (memExtSize n i' 32) - calculateMemoryGasCost n) = c)
    (hw : M.write i' v.toBytes = M')
    (k : SFunc.RunExact fs sevm (St b S M' G) f o) :
    SFunc.RunExact fs sevm (St b (i :: v :: S) M (G + c)) (.next (.reg .mstore) f) o :=
  rx_mstore (by rw [hi, St.extCost_eq hn]; exact hc) (by rw [hi]; exact hw) k

/-- `KECCAK256` of a window inside memory of a size known as a multiple of 32. -/
theorem rx_keccakN {i sz v : B256} {i' sz' n c : Nat} (hi : i.toNat = i') (hsz : sz.toNat = sz') (hn : M.size = n)
    (h32 : n % 32 = 0) (hin : i' + sz' ≤ n) (hc : 30 + 6 * ceilDiv sz' 32 = c)
    (hv : Bytes.keccak (M.read i' sz').1 = v) (hroom : S.length < 1024)
    (k : SFunc.RunExact fs sevm (St b (v :: S) M G) f o) :
    SFunc.RunExact fs sevm (St b (i :: sz :: S) M (G + c)) (.next (.reg .keccak256) f) o := by
  refine rx_keccak ?_ (by rw [hi, hsz]; exact hv) ?_ hroom k
  · rw [hi, hsz, St.extCost_eq hn, memExtSize_of_le h32 hin, Nat.sub_self, Nat.add_zero]
    exact hc
  · rw [hi, hsz]
    exact Mem.read_snd_eq_self (by rw [hn]; exact memExtSize_of_le h32 hin)

/-- `MLOAD` inside memory of a size known as a multiple of 32. -/
theorem rx_mloadN {i v : B256} {i' n : Nat} (hi : i.toNat = i') (hn : M.size = n) (h32 : n % 32 = 0)
    (hin : i' + 32 ≤ n) (hv : Bytes.toB256 (M.read i' 32).1 = v) (hroom : S.length < 1024)
    (k : SFunc.RunExact fs sevm (St b (v :: S) M G) f o) :
    SFunc.RunExact fs sevm (St b (i :: S) M (G + 3)) (.next (.reg .mload) f) o := by
  refine rx_mload ?_ (by rw [hi]; exact hv) ?_ hroom k
  · rw [hi, St.extCost_eq hn, memExtSize_of_le h32 hin, Nat.sub_self]
    rfl
  · rw [hi]
    exact Mem.read_snd_eq_self (by rw [hn]; exact memExtSize_of_le h32 hin)

end Steps

/-- Pay a charge `c` the gas covers, as far as `omega` sees from the context: the goal's gas becomes `G' + c`. -/
macro "opay " c:term : tactic => `(tactic| refine rx_split $c (by omega) fun _ _ => ?_)

/-- An `SLOAD`'s charge is at most a cold read (as Blanc's `sloadCost_le`, whose module this build does not have). -/
theorem sload_le (sevm : Sevm) (b : Devm) (k : B256) : sloadCost sevm b k ≤ 2100 := by
  unfold sloadCost
  split <;> decide

/-- An `SSTORE`'s charge is at most a cold access and a fresh set (as Blanc's `sstoreCost_le_lit`). -/
theorem sstore_le (sevm : Sevm) (d : Devm) (k v : B256) : sstoreCost sevm d k v ≤ 22100 := by
  have h2 : sstoreValueCost (d.getOrigStorVal sevm sevm.currentTarget k) (d.getStorVal sevm.currentTarget k) v ≤
      gasStorageSet := by
    unfold sstoreValueCost
    split_ifs <;> decide
  unfold sstoreCost
  simp only [gasColdSload, gasStorageSet] at h2 ⊢
  split <;> omega

/-- One straight-line forward step. -/
macro "ostep" : tactic => `(tactic| first
  | refine rx_dest ?_
  | refine rx_push rfl (by wroom) ?_
  | refine rx_push0 (by assumption) (by wroom) ?_
  | refine rx_dup rfl (by wroom) ?_
  | refine rx_swap rfl ?_
  | refine rx_pop ?_
  | refine rx_add (by wroom) ?_
  | refine rx_sub (by wroom) ?_
  | refine rx_mul rfl (by wroom) ?_
  | refine rx_lt rfl (by wroom) ?_
  | refine rx_gt rfl (by wroom) ?_
  | refine rx_eq rfl (by wroom) ?_
  | refine rx_iszero rfl (by wroom) ?_
  | refine rx_and rfl (by wroom) ?_
  | refine rx_or rfl (by wroom) ?_
  | refine rx_shl rfl (by assumption) (by wroom) ?_
  | refine rx_shr rfl (by assumption) (by wroom) ?_
  | refine rx_calldataload (by wroom) ?_
  | refine rx_callvalue (by wroom) ?_
  | refine rx_address (by wroom) ?_
  | refine rx_gas (by wroom) ?_
  | refine rx_returndatasize (by wroom) ?_)

/-- Straight-line forward steps, up to the first one `ostep` does not take (or `n` of them). -/
syntax "owalk" (ppSpace num)? : tactic
macro_rules
  | `(tactic| owalk) => `(tactic| repeat ostep)
  | `(tactic| owalk $n) => `(tactic| iterate $n ostep)

end OwnerEvm
