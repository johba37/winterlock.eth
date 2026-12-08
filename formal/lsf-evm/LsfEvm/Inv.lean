import LsfEvm.Bridge
import LsfEvm.Prog
import Blanc.Lift.Loop
import Blanc.Lift.WalkSteps
import Blanc.Lift.InvWalk

/-!
# The loops' contracts

The runtime has five loops, each a Blanc certificate entry:

| entry | pc | loop | counter | invariant |
|---|---|---|---|---|
| 2 | `0x085` | FORS trees | `k`, 0..20 | `InvFors` |
| 1 | `0x17b` | levels of tree `k` (inside entry 2) | `l`, 0..8 | `InvNode` |
| 4 | `0x2d8` | WOTS chains | `i`, 0..64 | `InvChain` |
| 3 | `0x34b` | steps of chain `i` (inside entry 4) | `t`, digit..3 | `InvStep` |
| 5 | `0x3f0` | XMSS levels | `l`, 0..26 | `InvXmss` |

Each invariant says what the stack and memory hold at the loop's head, in terms of `LsfEvm.Bridge`'s values. Slots
the code leaves stale at a head (`J1`, `J2`) are left unnamed. `Final` is what every successful run ends with: the
output is the word 1, the digits add up to the target and the XMSS root is the key's. The `…OK` propositions are the
loops' contracts.
-/

namespace LsfEvm

open Jaune Blanc Blanc.Lift Blanc.Lift.LeanSphincsFVerifier LeanSphincsF

theorem prog_1 : prog[1]? = some t_017b_c1 := rfl
theorem prog_2 : prog[2]? = some t_0085_c2 := rfl
theorem prog_3 : prog[3]? = some t_034b_c3 := rfl
theorem prog_4 : prog[4]? = some t_02d8_c4 := rfl
theorem prog_5 : prog[5]? = some t_03f0_c5 := rfl

theorem t_0085_c0_eq : t_0085_c0 = t_0085_c2 := rfl
theorem t_017b_c2_eq : t_017b_c2 = t_017b_c1 := rfl
theorem t_02d8_c2_eq : t_02d8_c2 = t_02d8_c4 := rfl
theorem t_034b_c4_eq : t_034b_c4 = t_034b_c3 := rfl
theorem t_03f0_c4_eq : t_03f0_c4 = t_03f0_c5 := rfl

section Inversion

variable {fs : List SFunc} {sevm : Sevm} {C : List Nat} {b : Devm} {S : List B256} {M : Mem} {G : Nat}
  {r : Seg}

/-- `RETURN` ends the run with the memory window as output. -/
theorem ric_return {i sz : B256}
    (run : SFunc.RunCut fs sevm C (St b (i :: sz :: S) M G) (.last .return_) r) :
    ∃ post, r = .done (.halted post) ∧ post.output = (M.read i.toNat sz.toNat).1 := by
  cases run with
  | last h => exact ⟨_, rfl, (ri_return h).1⟩

end Inversion

section Values

variable (sevm : Sevm)

/-- The word P ‖ lo = idx, the start of every FORS, chain, encoding and leaf hash's first word. -/
def plOf : Nat := pOf sevm * 2 ^ 128 + bsw4 (idxOf sevm) * 2 ^ 96

/-- The little-endian u64 tree `k`'s index is cut from. -/
def leOf (k : Nat) : Nat := ofLe (slice (be 32 (dgOf sevm)) (8 * (k / 7)) 8)

/-- Tree `k`'s node at level `l`. -/
def fnOf (k l : Nat) : Nat := forsNode Hk (pOf sevm) (sigOf sevm) (idxOf sevm) k (uOf sevm k) l

/-- Chain `i`'s value at position `t` (from its digit on). -/
def chOf (i t : Nat) : Nat :=
  (List.range (t - digit (xOf sevm) i)).foldl
    (fun v s => th Hk (pOf sevm) CHAIN (digit (xOf sevm) i + s) i (idxOf sevm) (be 16 v))
    (val (sigOf sevm) (CHAINS_AT + 16 * i))

/-- The four words at the bottom of every head's stack, from the code's `pl` (or its slot) down. -/
def baseOf : List B256 := [Nat.toB256 (pOf sevm * 2 ^ 128), Nat.toB256 (cdw sevm 0)]

end Values

section Invariants

variable (sevm : Sevm) (b : Devm)

/-- Head of the FORS loop, after `k` trees: their tops are in memory from 0x80. -/
def InvFors (k : Nat) (d : Devm) : Prop :=
  k ≤ 20 ∧ ∃ J1 J2 M img G, Mem.Wf M ∧ Mem.Reads M img ∧ img.sliceD 128 (32 * k) 0 = toU8 (topsOf sevm k) ∧
    d = St b ([Nat.toB256 (idxOf sevm), J1, J2, Nat.toB256 k, Nat.toB256 (plOf sevm), Nat.toB256 (dgOf sevm)] ++
      baseOf sevm) M G

/-- Head of tree `k`'s level loop, at level `l`. -/
def InvNode (k l : Nat) (d : Devm) : Prop :=
  k < 20 ∧ l ≤ 8 ∧ ∃ M img G, Mem.Wf M ∧ Mem.Reads M img ∧ img.sliceD 128 (32 * k) 0 = toU8 (topsOf sevm k) ∧
    d = St b ([Nat.toB256 l, Nat.toB256 (fnOf sevm k l * 2 ^ 128), Nat.toB256 (160 * k), Nat.toB256 (idxOf sevm),
      Nat.toB256 (uOf sevm k), Nat.toB256 (leOf sevm k / 2 ^ (9 * (k % 7))), Nat.toB256 k, Nat.toB256 (plOf sevm),
      Nat.toB256 (dgOf sevm)] ++ baseOf sevm) M G

/-- Head of the chain loop, before chain `i`: the ends of the chains before it are in memory from 0x360. -/
def InvChain (i : Nat) (d : Devm) : Prop :=
  i ≤ 64 ∧ ∃ J1 M img G, Mem.Wf M ∧ Mem.Reads M img ∧ img.sliceD 864 (16 * i) 0 = toU8 (endsOf sevm i) ∧
    d = St b ([Nat.toB256 (idxOf sevm), J1, Nat.toB256 i, Nat.toB256 (sumOf sevm i), Nat.toB256 (plOf sevm),
      Nat.toB256 (xOf sevm * 2 ^ 128)] ++ baseOf sevm) M G

/-- Head of chain `i`'s step loop, at position `t`. -/
def InvStep (i t : Nat) (d : Devm) : Prop :=
  i < 64 ∧ digit (xOf sevm) i ≤ t ∧ t ≤ 3 ∧ ∃ M img G, Mem.Wf M ∧ Mem.Reads M img ∧
    img.sliceD 864 (16 * i) 0 = toU8 (endsOf sevm i) ∧
    d = St b ([Nat.toB256 (chOf sevm i t * 2 ^ 128), Nat.toB256 (i * 16), Nat.toB256 (idxOf sevm), Nat.toB256 t,
      Nat.toB256 i, Nat.toB256 (sumOf sevm (i + 1)), Nat.toB256 (plOf sevm), Nat.toB256 (xOf sevm * 2 ^ 128)] ++
      baseOf sevm) M G

/-- Head of the XMSS loop, after `l` levels. -/
def InvXmss (l : Nat) (d : Devm) : Prop :=
  l ≤ 26 ∧ ∃ J1 J2 M G, Mem.Wf M ∧
    d = St b ([Nat.toB256 (idxOf sevm), J1, J2, Nat.toB256 (sumOf sevm 64), Nat.toB256 l,
      Nat.toB256 (nodeOf sevm l * 2 ^ 128)] ++ baseOf sevm) M G

/-- The end of every successful run: the output is the word 1, and the signature checks out. -/
def Final (r : Seg) : Prop :=
  ∃ post, r = .done (.halted post) ∧ post.output = (Nat.toB256 1).toBytes ∧
    digitSum (xOf sevm) = TARGET ∧ nodeOf sevm 26 = rootOf sevm

def XmssOK : Prop := ∀ l d r, InvXmss sevm b l d → SFunc.RunCut prog sevm [4, 2] d t_03f0_c5 r → Final sevm r

def StepOK : Prop := ∀ i t d r, InvStep sevm b i t d → SFunc.RunCut prog sevm [4, 2] d t_034b_c3 r →
  ∃ d', r = .at 4 d' ∧ InvChain sevm b (i + 1) d'

def ChainOK : Prop := ∀ i d r, InvChain sevm b i d → SFunc.RunCut prog sevm [2] d t_02d8_c4 r → Final sevm r

def NodeOK : Prop := ∀ k l d r, InvNode sevm b k l d → SFunc.RunCut prog sevm [2] d t_017b_c1 r →
  ∃ d', r = .at 2 d' ∧ InvFors sevm b (k + 1) d'

def ForsOK : Prop := ∀ k d r, InvFors sevm b k d → SFunc.RunCut prog sevm [] d t_0085_c2 r → Final sevm r

theorem loopPost_of_final {k : Nat} {I : Devm → Prop} {r : Seg} (h : Final sevm r) :
    Seg.LoopPost k I (Final sevm) r := by
  obtain ⟨post, rfl, h⟩ := h
  exact ⟨post, rfl, h⟩

end Invariants

end LsfEvm
