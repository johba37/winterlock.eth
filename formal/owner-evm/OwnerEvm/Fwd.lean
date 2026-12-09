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

The liveness direction builds a run of the lifted program forward, from a state whose gas is `G + c`, one
instruction at a time, with Blanc's `rx_*` steps. A step charging a numeral passes `G + (N - c)` on by Lean's
Nat-offset unification; a charge that is not a numeral is first split off the gas (`rx_split`, `Halts.split`).

What the walk proves is `Halts`: the run ends in STOP, in some state. The state after a call, after a storage access
(whose charge depends on the state) or after a write the walk stops looking into is only named on the way, so a
state named up front could not be the one the run ends in. `Halts.back` carries any forward step over; the steps that
name something new (`Halts.split`, `Halts.sload`, `Halts.sstore`, `Halts.withMem`, `Halts.mstoreIn`, and
`Halts.staticcall_code` in `FwdCall`) have their own form. The storage steps keep only bounds on what they charge.

`ADDRESS` has no forward step in Blanc; it is below. `ostep` takes one straight-line step; `hstep`/`hwalk` take them
in a `Halts` walk up to the first node `ostep` does not handle (a branch, a memory access, a hash, a storage access,
a call, a leaf); `hby t` takes the step `t` with its continuation left out; `hpay c` splits off the charge `c`.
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

/-- Every covered fork has `CHAINID`. -/
theorem rules_chainid {s : BenvStat} (h : CoveredFork s.fork) : s.rules.op.chainId = true :=
  h.cases (motive := fun f => (Fork.ruleSet f).op.chainId = true) rfl rfl rfl rfl

/-- `CHAINID`, on a fork that has it. -/
theorem rx_chainid (hc : sevm.benvStat.rules.op.chainId = true) (hroom : S.length < 1024)
    (k : SFunc.RunExact fs sevm (St b (sevm.benvStat.chainId.toB256 :: S) M G) f o) :
    SFunc.RunExact fs sevm (St b S M (G + 2)) (.next (.reg .chainid) f) o :=
  .next (Ninst.runCompiled_pushItem (devm := St b S M (G + 2)) (G := G) (cost := gBase)
    (by rintro ⟨⟩) (by simp only [Rinst.runCore, hc, ↓reduceIte]) rfl hroom) k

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

/-- A `JUMPI` into another function that falls through, its condition shown 0. -/
theorem rx_btz {d w : B256} {j : Nat} (hw : w = 0) (k : SFunc.RunExact fs sevm (St b S M G) f o) :
    SFunc.RunExact fs sevm (St b (d :: w :: S) M (G + 10)) (.branchTo f j) o := by
  subst hw; exact rx_branchTo_zero k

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

/-- `LOG3` of a window inside memory of a size known as a multiple of 32. -/
theorem rx_log3In {i sz t1 t2 t3 : B256} {i' sz' n c : Nat} (hstatic : sevm.isStatic = false) (hi : i.toNat = i')
    (hsz : sz.toNat = sz') (hn : M.size = n) (h32 : n % 32 = 0) (hin : i' + sz' ≤ n)
    (hc : gLog + gLogdata * sz' + gLogtopic * 3 = c)
    (k : SFunc.RunExact fs sevm (St (b.addLog ⟨sevm.currentTarget, [t1, t2, t3], (M.read i' sz').1⟩) S M G) f o) :
    SFunc.RunExact fs sevm (St b (i :: sz :: t1 :: t2 :: t3 :: S) M (G + c)) (.next (.reg (.log 3)) f) o := by
  refine rx_log3 hstatic ?_ (by rw [hi, hsz]) ?_ k
  · rw [St.extCost_eq hn, hi, hsz, memExtSize_of_le h32 hin, Nat.sub_self, Nat.add_zero]
    exact hc
  · rw [hi, hsz]
    exact Mem.read_snd_eq_self (by rw [hn]; exact memExtSize_of_le h32 hin)

/-- `LOG2` of a window inside memory of a size known as a multiple of 32. -/
theorem rx_log2In {i sz t1 t2 : B256} {i' sz' n c : Nat} (hstatic : sevm.isStatic = false) (hi : i.toNat = i')
    (hsz : sz.toNat = sz') (hn : M.size = n) (h32 : n % 32 = 0) (hin : i' + sz' ≤ n)
    (hc : gLog + gLogdata * sz' + gLogtopic * 2 = c)
    (k : SFunc.RunExact fs sevm (St (b.addLog ⟨sevm.currentTarget, [t1, t2], (M.read i' sz').1⟩) S M G) f o) :
    SFunc.RunExact fs sevm (St b (i :: sz :: t1 :: t2 :: S) M (G + c)) (.next (.reg (.log 2)) f) o := by
  refine rx_log2 hstatic ?_ (by rw [hi, hsz]) ?_ k
  · rw [St.extCost_eq hn, hi, hsz, memExtSize_of_le h32 hin, Nat.sub_self, Nat.add_zero]
    exact hc
  · rw [hi, hsz]
    exact Mem.read_snd_eq_self (by rw [hn]; exact memExtSize_of_le h32 hin)

end Steps

/-- Memory of `n` bytes (a multiple of 32) grown by an access of `L` bytes at `i`: a multiple of 32 again. -/
theorem memExtSize_32 {n : Nat} (h32 : n % 32 = 0) (i L : Nat) : memExtSize n i L % 32 = 0 := by
  unfold memExtSize
  split
  · exact h32
  · omega

/-- …and it covers the access. -/
theorem memExtSize_ge (n i L : Nat) : i + L ≤ memExtSize n i L ∨ L = 0 := by
  unfold memExtSize ceilDiv
  split
  · exact .inr ‹_›
  · left
    simp only [Nat.max_def]
    split_ifs <;> omega

/-- …and it is at least what was there. -/
theorem memExtSize_le {n : Nat} (h32 : n % 32 = 0) (i L : Nat) : n ≤ memExtSize n i L := by
  unfold memExtSize ceilDiv
  split
  · exact le_refl _
  · simp only [Nat.max_def]
    split_ifs <;> omega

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

section Halts

variable {fs : List SFunc} {sevm : Sevm} {b : Devm} {f : SFunc} {S : List B256} {M : Mem} {G : Nat}

/-- The run from `D` at `f` ends in STOP, in some state. The liveness walk proves this, rather than a run to a state
named up front: the state after a call, or after a charge that depends on the state, is only named on the way. -/
def Halts (fs : List SFunc) (sevm : Sevm) (D : Devm) (f : SFunc) : Prop :=
  ∃ p, SFunc.RunExact fs sevm D f (.halted p)

/-- A forward step, carried over to `Halts`. -/
theorem Halts.back {X Y : Devm} {f' : SFunc}
    (hs : ∀ p, SFunc.RunExact fs sevm X f' (.halted p) → SFunc.RunExact fs sevm Y f (.halted p))
    (h : Halts fs sevm X f') : Halts fs sevm Y f :=
  let ⟨p, hp⟩ := h
  ⟨p, hs p hp⟩

theorem Halts.stop {D : Devm} : Halts fs sevm D (.last .stop) := ⟨D, rx_stop⟩

/-- `RETURN` of a window inside memory of a size known as a multiple of 32 halts. -/
theorem Halts.returnIn {i sz : B256} {i' sz' n : Nat} (hi : i.toNat = i') (hsz : sz.toNat = sz') (hn : M.size = n)
    (h32 : n % 32 = 0) (hin : i' + sz' ≤ n) : Halts fs sevm (St b (i :: sz :: S) M G) (.last .return_) :=
  ⟨_, rx_return (by rw [St.extCost_eq hn, hi, hsz, memExtSize_of_le h32 hin, Nat.sub_self]) rfl⟩

/-- The gas split as `G' + c`, for a charge `c` the gas covers (see `rx_split`). -/
theorem Halts.split (c : Nat) (hc : c ≤ G) (k : ∀ G', G = G' + c → Halts fs sevm (St b S M (G' + c)) f) :
    Halts fs sevm (St b S M G) f :=
  let ⟨p, hp⟩ := k (G - c) (by omega)
  ⟨p, by rwa [Nat.sub_add_cancel hc] at hp⟩

/-- `SLOAD` paying its own charge, from gas that covers a cold read; what is left is between `G - 2100` and `G`. -/
theorem Halts.sload {k' : B256} (hfork : CoveredFork sevm.benvStat.fork) (hG : 2100 ≤ G) (hroom : S.length < 1024)
    (k : ∀ G', G' ≤ G → G ≤ G' + 2100 →
      Halts fs sevm (St (afterSload sevm b k') (b.getStorVal sevm.currentTarget k' :: S) M G') f) :
    Halts fs sevm (St b (k' :: S) M G) (.next (.reg .sload) f) := by
  have hc := sload_le sevm b k'
  obtain ⟨p, hp⟩ := k (G - sloadCost sevm b k') (by omega) (by omega)
  refine ⟨p, rx_split (sloadCost sevm b k') (by omega) fun G' hG' => ?_⟩
  obtain rfl : G' = G - sloadCost sevm b k' := by omega
  exact rx_sload_selC hfork rfl hroom hp

/-- `SSTORE` paying its own charge, from gas that covers a cold fresh set above the stipend; what is left is
between `G - 22100` and `G`. -/
theorem Halts.sstore {k' v : B256} (hfork : CoveredFork sevm.benvStat.fork) (hstatic : sevm.isStatic = false)
    (hG : 24401 ≤ G)
    (k : ∀ G', G' ≤ G → G ≤ G' + 22100 → Halts fs sevm (St (afterSstore sevm b k' v) S M G') f) :
    Halts fs sevm (St b (k' :: v :: S) M G) (.next (.reg .sstore) f) := by
  have hc := sstore_le sevm b k' v
  obtain ⟨p, hp⟩ := k (G - sstoreCost sevm b k' v) (by omega) (by omega)
  refine ⟨p, rx_split (sstoreCost sevm b k' v) (by omega) fun G' hG' => ?_⟩
  obtain rfl : G' = G - sstoreCost sevm b k' v := by omega
  exact rx_sstoreC hfork rfl (by simp only [gCallStipend]; omega) hstatic hp

/-- The memory named, with a fact about it (its size, what a window holds), so that later steps need not see its
contents. -/
theorem Halts.withMem {P : Mem → Prop} (hP : P M) (k : ∀ M', P M' → Halts fs sevm (St b S M' G) f) :
    Halts fs sevm (St b S M G) f :=
  k M hP

/-- `MSTORE` inside memory of a size known as a multiple of 32: 3 gas, the size kept. -/
theorem Halts.mstoreIn {i v : B256} {i' n : Nat} (hi : i.toNat = i') (hn : M.size = n) (h32 : n % 32 = 0)
    (hin : i' + 32 ≤ n) (k : ∀ M', M'.size = n → Halts fs sevm (St b S M' G) f) :
    Halts fs sevm (St b (i :: v :: S) M (G + 3)) (.next (.reg .mstore) f) :=
  let ⟨p, hp⟩ := k (M.write i' v.toBytes) (by simp only [Mem.size_write_word_at, hn, hin, ↓reduceIte])
  ⟨p, rx_mstoreN hi hn (by rw [memExtSize_of_le h32 hin, Nat.sub_self]) rfl hp⟩

end Halts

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
  | refine rx_chainid (by assumption) (by wroom) ?_
  | refine rx_gas (by wroom) ?_
  | refine rx_returndatasize (by wroom) ?_)

/-- Straight-line forward steps, up to the first one `ostep` does not take (or `n` of them). -/
syntax "owalk" (ppSpace num)? : tactic
macro_rules
  | `(tactic| owalk) => `(tactic| repeat ostep)
  | `(tactic| owalk $n) => `(tactic| iterate $n ostep)

/-- One straight-line step of a `Halts` walk. -/
macro "hstep" : tactic => `(tactic| refine Halts.back (fun _ h => by ostep; exact h) ?_)

/-- Straight-line steps of a `Halts` walk, up to the first one `ostep` does not take (or `n` of them). -/
syntax "hwalk" (ppSpace num)? : tactic
macro_rules
  | `(tactic| hwalk) => `(tactic| repeat hstep)
  | `(tactic| hwalk $n) => `(tactic| iterate $n hstep)

/-- A step of a `Halts` walk by a forward step `t` with its continuation left out. -/
macro "hby " t:term : tactic => `(tactic| refine Halts.back (fun _ h => $t h) ?_)

/-- Pay a charge `c` the gas covers, in a `Halts` walk. -/
macro "hpay " c:term : tactic => `(tactic| refine Halts.split $c (by omega) fun _ _ => ?_)

end OwnerEvm
