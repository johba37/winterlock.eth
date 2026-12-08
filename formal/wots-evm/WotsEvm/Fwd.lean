import WotsEvm.Inv
import Blanc.Lift.ExactWalkCut
import Blanc.Lift.ExactWalkCutOps
import Blanc.Lift.ExactWalkCallChild
import Blanc.Lift.Deploy
import Blanc.Lift.VyperCallee
import Blanc.Lift.PackedSha
import Blanc.Lift.WalkKit

/-!
# Forward steps for exact-gas cut runs

The liveness direction builds runs forward: `SFunc.RunExactCut prog sevm C d t r` from a state `d` whose gas is
`G + c`, one instruction at a time, with Blanc's `rxc_*` steps (`Blanc/Lift/ExactWalkCut.lean` and the files after
it). Each step charges a numeral, so a goal with gas `G + N` passes `G + (N - c)` on by Lean's Nat-offset
unification.

Blanc has no cut step for seven of the opcodes this runtime uses (`MUL`, `MOD`, `GT`, `SLT`, `SHR`, `CALLDATASIZE`,
`KECCAK256`); they are below, in the shape of their uncut `rx_*` twins.

`cwalk` runs the straight-line steps (pushes, `DUP`, `SWAP`, `POP`, `JUMPDEST`, arithmetic, comparisons, shifts,
calldata reads) until the tree's head is something else: a branch, a jump, a memory access, a hash, a return. The
side conditions are the stack room (Blanc's `wroom`) and, for `PUSH0` and the shifts, hypotheses in the context that
the fork has them (`sevm.benvStat.rules.op.push0 = true`, `….shifts = true`), found by `assumption`.
-/

namespace WotsEvm

open Jaune Blanc Blanc.Lift Blanc.Lift.WotsVerifierD6

section Steps

variable {fs : List SFunc} {sevm : Sevm} {C : List Nat} {b : Devm} {f : SFunc} {r : Seg}
  {S : List B256} {M : Mem} {G : Nat}

theorem rxc_mul {x y v : B256} (hv : x * y = v) (hroom : S.length < 1024)
    (k : SFunc.RunExactCut fs sevm C (St b (v :: S) M G) f r) :
    SFunc.RunExactCut fs sevm C (St b (x :: y :: S) M (G + 5)) (.next (.reg .mul) f) r :=
  rxc_binary (fn := (· * ·)) (c := gLow) (by rintro ⟨⟩) (fun _ => rfl) hv hroom k

theorem rxc_mod {x y v : B256} (hv : x % y = v) (hroom : S.length < 1024)
    (k : SFunc.RunExactCut fs sevm C (St b (v :: S) M G) f r) :
    SFunc.RunExactCut fs sevm C (St b (x :: y :: S) M (G + 5)) (.next (.reg .mod) f) r :=
  rxc_binary (fn := (· % ·)) (c := gLow) (by rintro ⟨⟩) (fun _ => rfl) hv hroom k

theorem rxc_gt {x y v : B256} (hv : B256.gtCheck x y = v) (hroom : S.length < 1024)
    (k : SFunc.RunExactCut fs sevm C (St b (v :: S) M G) f r) :
    SFunc.RunExactCut fs sevm C (St b (x :: y :: S) M (G + 3)) (.next (.reg .gt) f) r :=
  rxc_binary (fn := B256.gtCheck) (c := gVerylow) (by rintro ⟨⟩) (fun _ => rfl) hv hroom k

theorem rxc_slt {x y v : B256} (hv : B256.sltCheck x y = v) (hroom : S.length < 1024)
    (k : SFunc.RunExactCut fs sevm C (St b (v :: S) M G) f r) :
    SFunc.RunExactCut fs sevm C (St b (x :: y :: S) M (G + 3)) (.next (.reg .slt) f) r :=
  rxc_binary (fn := B256.sltCheck) (c := gVerylow) (by rintro ⟨⟩) (fun _ => rfl) hv hroom k

theorem rxc_shr {x y v : B256} (hv : y >>> x.toNat = v)
    (h_shifts : sevm.benvStat.rules.op.shifts = true) (hroom : S.length < 1024)
    (k : SFunc.RunExactCut fs sevm C (St b (v :: S) M G) f r) :
    SFunc.RunExactCut fs sevm C (St b (x :: y :: S) M (G + 3)) (.next (.reg .shr) f) r :=
  rxc_binary (fn := fun x y => y >>> x.toNat) (c := gVerylow) (by rintro ⟨⟩)
    (fun _ => by simp only [Rinst.runCore, h_shifts, ↓reduceIte]) hv hroom k

theorem rxc_calldatasize (hroom : S.length < 1024)
    (k : SFunc.RunExactCut fs sevm C (St b (sevm.data.length.toB256 :: S) M G) f r) :
    SFunc.RunExactCut fs sevm C (St b S M (G + 2)) (.next (.reg .calldatasize) f) r :=
  .next (Ninst.runCompiled_pushItem (devm := St b S M (G + 2)) (G := G) (cost := gBase)
    (by rintro ⟨⟩) rfl rfl hroom) k

theorem rxc_keccak {i sz v : B256} {c : Nat}
    (hc : gKeccak256 + gasKeccak256Word * ceilDiv sz.toNat 32
      + (St b (i :: sz :: S) M (G + c)).extCost [⟨i.toNat, sz.toNat⟩] = c)
    (hv : Bytes.keccak (M.read i.toNat sz.toNat).1 = v) (hM : (M.read i.toNat sz.toNat).2 = M)
    (hroom : S.length < 1024)
    (k : SFunc.RunExactCut fs sevm C (St b (v :: S) M G) f r) :
    SFunc.RunExactCut fs sevm C (St b (i :: sz :: S) M (G + c)) (.next (.reg .keccak256) f) r :=
  .next (Ninst.runCompiled_keccak256_of (devm := St b (i :: sz :: S) M (G + c)) (G := G) rfl hc
    hv hM rfl hroom) k

end Steps

/-! ## Memory at its final size

From the start on, memory has 1,696 bytes (0x6a0, 53 words) and every access lies inside it: no access expands it
and no write changes its size. -/

section Covered

variable {b : Devm} {S : List B256} {M : Mem} {G : Nat}

/-- An `MSTORE` or `MLOAD` inside the memory costs 3. -/
theorem mem_charge (hs : M.size = 1696) {i : Nat} (hi : i + 32 ≤ 1696) :
    gVerylow + (St b S M G).extCost [⟨i, 32⟩] = 3 :=
  charge_covered hs (by decide) hi

/-- A `KECCAK256` of `sz` bytes inside the memory costs `30 + 6` per word. -/
theorem keccak_charge (hs : M.size = 1696) {i sz : Nat} (hi : i + sz ≤ 1696) :
    gKeccak256 + gasKeccak256Word * ceilDiv sz 32 + (St b S M G).extCost [⟨i, sz⟩] = 30 + 6 * ceilDiv sz 32 := by
  rw [St.extCost_eq hs, memExtSize_of_le (by decide) hi, Nat.sub_self]
  rfl

/-- Writing a word inside the memory keeps its size. -/
theorem size_write (hs : M.size = 1696) {i : Nat} (hi : i + 32 ≤ 1696) (v : B256) :
    (M.write i v.toBytes).size = 1696 := by
  rw [Mem.size_write_of_size hs (by decide) (B256.length_toBytes v), memExtSize_of_le (by decide) hi]

/-- Reading inside the memory leaves it as it is. -/
theorem read_self (hs : M.size = 1696) {i sz : Nat} (hi : i + sz ≤ 1696) : (M.read i sz).2 = M :=
  Mem.read_snd_eq_self (by rw [hs]; exact memExtSize_of_le (by decide) hi)

end Covered

/-- One straight-line forward step under a cut (see the module doc). -/
macro "cstep" : tactic => `(tactic| first
  | refine rxc_dest ?_
  | refine rxc_push rfl (by wroom) ?_
  | refine rxc_push0 (by assumption) (by wroom) ?_
  | refine rxc_dup rfl (by wroom) ?_
  | refine rxc_swap rfl ?_
  | refine rxc_pop ?_
  | refine rxc_add (by wroom) ?_
  | refine rxc_sub' rfl (by wroom) ?_
  | refine rxc_mul rfl (by wroom) ?_
  | refine rxc_div rfl (by wroom) ?_
  | refine rxc_mod rfl (by wroom) ?_
  | refine rxc_lt rfl (by wroom) ?_
  | refine rxc_gt rfl (by wroom) ?_
  | refine rxc_slt rfl (by wroom) ?_
  | refine rxc_eq rfl (by wroom) ?_
  | refine rxc_iszero rfl (by wroom) ?_
  | refine rxc_and rfl (by wroom) ?_
  | refine rxc_or rfl (by wroom) ?_
  | refine rxc_not rfl (by wroom) ?_
  | refine rxc_shl rfl (by assumption) (by wroom) ?_
  | refine rxc_shr rfl (by assumption) (by wroom) ?_
  | refine rxc_calldataload (by wroom) ?_
  | refine rxc_calldatasize (by wroom) ?_
  | refine rxc_callvalue (by wroom) ?_)

/-- Straight-line forward steps under a cut, up to the first one `cstep` does not take (or `n` of them). -/
syntax "cwalk" (ppSpace num)? : tactic
macro_rules
  | `(tactic| cwalk) => `(tactic| repeat cstep)
  | `(tactic| cwalk $n) => `(tactic| iterate $n cstep)

end WotsEvm
