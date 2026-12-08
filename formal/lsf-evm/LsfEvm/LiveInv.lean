import LsfEvm.Fwd

/-!
# Liveness: the loops' forward contracts, with exact gas

The converse of `Inv.lean`: from a state at a loop's head there is a run, cut at the enclosing loop heads, that ends
as stated, with an exact amount of gas left.

**Gas.** Each part of the code has a fixed instruction cost, read off the bytes (Jaune's static costs, the keccak
words included):

| part | gas |
|---|---|
| start: `mstore(0x40, 0x80)`, the value and length checks, the digest, the leaf index | `gStart` = 310 |
| a FORS tree's head test, its index, the leaf (26 + 421) | `gTreeBody` = 447 |
| one level of a FORS tree (head test 26, body 295) | `gNode` = 321 |
| a tree's last level test and the store of its tops (26 + 122) | `gNodeExit` = 148 |
| the FORS loop's last head test and the codeword (26 + 221) | `gForsExit` = 247 |
| a chain's head test and its digit (26 + 99) | `gChainBody` = 125 |
| one chain step (head test 26, body 136) | `gStep` = 162 |
| a chain's last step test and the store of its end (26 + 45) | `gStepExit` = 71 |
| the chain loop's last head test and the leaf (26 + 268) | `gChainExit` = 294 |
| one XMSS level (head test 26, body 298) | `gXmss` = 324 |
| the XMSS loop's last head test, the final check and the return (26 + 47 + 24) | `gXmssExit` = 97 |

Memory grows at five stores: `mstore(0x40, 0x80)` and the digest's words to 96 bytes, each tree's tops (`fsz`),
`mstore(0x300, …)` to 800, each chain's end (`csz`), up to 1,920 bytes (0x780). A head's gas includes the expansion
still to come, `mgap s`: the memory charge of 1,920 bytes less that of the size `s` at the head.

Chain `i` takes `3 - digit i` steps. `xmssS`, `chainS`, `stepS`, `forsS` and `nodeS` are the instruction gas a run
still needs at each loop head; each `J…` invariant says the frame has exactly `g` more than that and `mgap`, so the run
ends with `g`.
-/

namespace LsfEvm

open Jaune Blanc Blanc.Lift Blanc.Lift.LeanSphincsFVerifier LeanSphincsF

def gStart : Nat := 310
def gTreeBody : Nat := 447
def gNode : Nat := 321
def gNodeExit : Nat := 148
def gForsExit : Nat := 247
def gChainBody : Nat := 125
def gStep : Nat := 162
def gStepExit : Nat := 71
def gChainExit : Nat := 294
def gXmss : Nat := 324
def gXmssExit : Nat := 97

/-- The memory charge still to come at size `s`. -/
def mgap (s : Nat) : Nat := calculateMemoryGasCost 1920 - calculateMemoryGasCost s

/-- Memory size at the FORS loop's head before tree `k`. -/
def fsz (k : Nat) : Nat := if k = 0 then 96 else 32 * k + 128

/-- Memory size at the chain loop's head before chain `i`. -/
def csz (i : Nat) : Nat := if i = 0 then 800 else 32 * ((16 * i + 911) / 32)

section Gas

variable (sevm : Sevm)

/-- Instruction gas still needed at the XMSS head after `l` levels. -/
def xmssS (l : Nat) : Nat := (26 - l) * gXmss + gXmssExit

/-- Instruction gas still needed at the chain loop's head before chain `i`. -/
def chainS (i : Nat) : Nat :=
  if i < 64 then gChainBody + (3 - digit (xOf sevm) i) * gStep + gStepExit + chainS (i + 1)
  else gChainExit + xmssS 0
termination_by 64 - i

/-- Instruction gas still needed at chain `i`'s step head at position `t`. -/
def stepS (i t : Nat) : Nat := (3 - t) * gStep + gStepExit + chainS sevm (i + 1)

/-- Instruction gas still needed at the FORS loop's head before tree `k`. -/
def forsS (k : Nat) : Nat := (20 - k) * (gTreeBody + 8 * gNode + gNodeExit) + gForsExit + chainS sevm 0

/-- Instruction gas still needed at tree `k`'s level head at level `l`. -/
def nodeS (k l : Nat) : Nat := (8 - l) * gNode + gNodeExit + forsS sevm (k + 1)

theorem chainS_lt {i : Nat} (h : i < 64) :
    chainS sevm i = gChainBody + (3 - digit (xOf sevm) i) * gStep + gStepExit + chainS sevm (i + 1) := by
  rw [chainS]
  simp only [h, ↓reduceIte]

theorem chainS_64 : chainS sevm 64 = gChainExit + xmssS 0 := by
  rw [chainS]
  simp only [Nat.lt_irrefl, ↓reduceIte]

end Gas

section Invariants

variable (sevm : Sevm) (b : Devm) (g : Nat)

/-- Head of the FORS loop before tree `k`, with `g` gas to spare. -/
def JFors (k : Nat) (d : Devm) : Prop :=
  k ≤ 20 ∧ ∃ J1 J2 M img, Mem.Wf M ∧ Mem.Reads M img ∧ img.sliceD 128 (32 * k) 0 = toU8 (topsOf sevm k) ∧
    M.size = fsz k ∧
    d = St b ([Nat.toB256 (idxOf sevm), J1, J2, Nat.toB256 k, Nat.toB256 (plOf sevm), Nat.toB256 (dgOf sevm)] ++
      baseOf sevm) M (g + forsS sevm k + mgap (fsz k))

/-- Head of tree `k`'s level loop at level `l`, with `g` gas to spare. -/
def JNode (k l : Nat) (d : Devm) : Prop :=
  k < 20 ∧ l ≤ 8 ∧ ∃ M img, Mem.Wf M ∧ Mem.Reads M img ∧ img.sliceD 128 (32 * k) 0 = toU8 (topsOf sevm k) ∧
    M.size = fsz k ∧
    d = St b ([Nat.toB256 l, Nat.toB256 (fnOf sevm k l * 2 ^ 128), Nat.toB256 (160 * k), Nat.toB256 (idxOf sevm),
      Nat.toB256 (uOf sevm k), Nat.toB256 (leOf sevm k / 2 ^ (9 * (k % 7))), Nat.toB256 k, Nat.toB256 (plOf sevm),
      Nat.toB256 (dgOf sevm)] ++ baseOf sevm) M (g + nodeS sevm k l + mgap (fsz k))

/-- Head of the chain loop before chain `i`, with `g` gas to spare. -/
def JChain (i : Nat) (d : Devm) : Prop :=
  i ≤ 64 ∧ ∃ J1 M img, Mem.Wf M ∧ Mem.Reads M img ∧ img.sliceD 864 (16 * i) 0 = toU8 (endsOf sevm i) ∧
    M.size = csz i ∧
    d = St b ([Nat.toB256 (idxOf sevm), J1, Nat.toB256 i, Nat.toB256 (sumOf sevm i), Nat.toB256 (plOf sevm),
      Nat.toB256 (xOf sevm * 2 ^ 128)] ++ baseOf sevm) M (g + chainS sevm i + mgap (csz i))

/-- Head of chain `i`'s step loop at position `t`, with `g` gas to spare. -/
def JStep (i t : Nat) (d : Devm) : Prop :=
  i < 64 ∧ digit (xOf sevm) i ≤ t ∧ t ≤ 3 ∧ ∃ M img, Mem.Wf M ∧ Mem.Reads M img ∧
    img.sliceD 864 (16 * i) 0 = toU8 (endsOf sevm i) ∧ M.size = csz i ∧
    d = St b ([Nat.toB256 (chOf sevm i t * 2 ^ 128), Nat.toB256 (i * 16), Nat.toB256 (idxOf sevm), Nat.toB256 t,
      Nat.toB256 i, Nat.toB256 (sumOf sevm (i + 1)), Nat.toB256 (plOf sevm), Nat.toB256 (xOf sevm * 2 ^ 128)] ++
      baseOf sevm) M (g + stepS sevm i t + mgap (csz i))

/-- Head of the XMSS loop after `l` levels, with `g` gas to spare. -/
def JXmss (l : Nat) (d : Devm) : Prop :=
  l ≤ 26 ∧ ∃ J1 J2 M, Mem.Wf M ∧ M.size = 1920 ∧
    d = St b ([Nat.toB256 (idxOf sevm), J1, J2, Nat.toB256 (sumOf sevm 64), Nat.toB256 l,
      Nat.toB256 (nodeOf sevm l * 2 ^ 128)] ++ baseOf sevm) M (g + xmssS l)

/-- The end: the frame halts with the word 1 as output and `g` gas left. -/
def FinalX (r : Seg) : Prop :=
  ∃ post, r = .done (.halted post) ∧ post.output = (Nat.toB256 1).toBytes ∧ post.gasLeft = g

end Invariants

section Contracts

variable (sevm : Sevm) (b : Devm)

def XmssX : Prop :=
  ∀ g l d, JXmss sevm b g l d → ∃ r, SFunc.RunExactCut prog sevm [4, 2] d t_03f0_c5 r ∧ FinalX g r

def StepX : Prop :=
  ∀ g i t d, JStep sevm b g i t d →
    ∃ d', SFunc.RunExactCut prog sevm [4, 2] d t_034b_c3 (.at 4 d') ∧ JChain sevm b g (i + 1) d'

def ChainX : Prop :=
  ∀ g i d, JChain sevm b g i d → ∃ r, SFunc.RunExactCut prog sevm [2] d t_02d8_c4 r ∧ FinalX g r

def NodeX : Prop :=
  ∀ g k l d, JNode sevm b g k l d →
    ∃ d', SFunc.RunExactCut prog sevm [2] d t_017b_c1 (.at 2 d') ∧ JFors sevm b g (k + 1) d'

def ForsX : Prop :=
  ∀ g k d, JFors sevm b g k d → ∃ r, SFunc.RunExactCut prog sevm [] d t_0085_c2 r ∧ FinalX g r

end Contracts

end LsfEvm
