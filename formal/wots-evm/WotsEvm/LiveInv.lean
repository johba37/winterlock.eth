import WotsEvm.Fwd

/-!
# Exact gas: the loops' forward contracts

The liveness direction: every call that passes the input checks succeeds when it has enough gas, uses exactly
`49,843 + 261 · levels` gas, and returns the specification's word. It is built forward, the converse of `Inv.lean`.

**Gas.** Each part of the code has one fixed cost, read off the bytes (Jaune's static costs). No access expands memory
after the start, which expands it once to 1,696 bytes (0x6a0). The parts:

| part | gas |
|---|---|
| start: checks, digest, memory expansion (to the digit-sum head) | `gStart` = 708 |
| one digit-sum iteration (head test 26, body 63) | `gDigit` = 89 |
| digit sum's last head test and exit (26 + 42) | `gDigitExit` = 68 |
| a chain's head test and body up to its step loop (26 + 112) | `gChainBody` = 138 |
| one chain step (head test 26, body 92) | `gStep` = 118 |
| the step loop's last head test and its exit to the chain head (26 + 49) | `gStepExit` = 75 |
| the chain loop's last head test, the leaf hash and the climb's set-up (26 + 382) | `gChainExit` = 408 |
| one climb level (head test 26, body 235) | `gClimb` = 261 |
| the climb's last head test, the jump to the return, the return (26 + 13 + 22) | `gClimbExit` = 61 |

Chain `i` takes `15 - aEff i` steps. `climbGas`, `chainGas`, `stepGas` and `digitGas` are the gas a run still needs
at each loop head; each `J…` invariant says the frame has exactly `g` more than that, so the run ends with `g`.

**Contracts.** `ClimbX`, `StepX`, `ChainX` and `DigitX` are the forward twins of `ClimbOK`, `InnerOK`, `ChainOK` and
`DigitOK`: from a state satisfying the invariant there is a run, cut at the enclosing loop heads, that ends as stated.
Their proofs take the inner loops' contracts as hypotheses, so they can be written independently.
-/

namespace WotsEvm

open Jaune Blanc Blanc.Lift Blanc.Lift.WotsVerifierD6 Wots

def gStart : Nat := 708
def gDigit : Nat := 89
def gDigitExit : Nat := 68
def gChainBody : Nat := 138
def gStep : Nat := 118
def gStepExit : Nat := 75
def gChainExit : Nat := 408
def gClimb : Nat := 261
def gClimbExit : Nat := 61

/-- The fork has the two opcode families the code uses beyond Frontier's: `PUSH0` (Shanghai) and the shifts
(Constantinople). -/
structure Ready (sevm : Sevm) : Prop where
  push0 : sevm.benvStat.rules.op.push0 = true
  shifts : sevm.benvStat.rules.op.shifts = true

section Gas

variable (sevm : Sevm)

/-- Gas still needed at the climb's head after `l` levels. -/
def climbGas (l : Nat) : Nat := (nLOf sevm - l) * gClimb + gClimbExit

/-- Gas still needed at the chain loop's head before chain `i`. -/
def chainGas (i : Nat) : Nat :=
  if i < 48 then gChainBody + (15 - aEff sevm i) * gStep + gStepExit + chainGas (i + 1)
  else gChainExit + climbGas sevm 0
termination_by 48 - i

/-- Gas still needed at the step loop's head of chain `i` at step `j`. -/
def stepGas (i j : Nat) : Nat := (15 - j) * gStep + gStepExit + chainGas sevm (i + 1)

/-- Gas still needed at the digit sum's head after `i` digits. -/
def digitGas (i : Nat) : Nat := (48 - i) * gDigit + gDigitExit + chainGas sevm 0

theorem chainGas_lt {i : Nat} (h : i < 48) :
    chainGas sevm i = gChainBody + (15 - aEff sevm i) * gStep + gStepExit + chainGas sevm (i + 1) := by
  rw [chainGas]
  simp only [h, ↓reduceIte]

theorem chainGas_48 : chainGas sevm 48 = gChainExit + climbGas sevm 0 := by
  rw [chainGas]
  simp only [lt_self_iff_false, ↓reduceIte]

end Gas

section Invariants

variable (sevm : Sevm) (b : Devm) (g : Nat)

/-- Head of the digit sum after `i` digits, with `g` gas to spare. -/
def JDigit (i : Nat) (d : Devm) : Prop :=
  i ≤ 48 ∧ ∃ M, Mem.Wf M ∧ M.size = 1696 ∧
    d = St b (Nat.toB256 i :: Nat.toB256 (dsumOf sevm i) :: Nat.toB256 (dgOf sevm) :: tailOf sevm) M
      (g + digitGas sevm i)

/-- Head of the chain loop before chain `i`, with `g` gas to spare. -/
def JChain (i : Nat) (d : Devm) : Prop :=
  i ≤ 48 ∧ ∃ M img, Mem.Wf M ∧ M.size = 1696 ∧ Mem.Reads M img ∧ EndsIn sevm img i ∧
    d = St b (Nat.toB256 i :: Nat.toB256 (hitOf sevm) :: Nat.toB256 (ddOf sevm) :: tailOf sevm) M
      (g + chainGas sevm i)

/-- Head of the step loop of chain `i` at step `j`, with `g` gas to spare. -/
def JStep (i j : Nat) (d : Devm) : Prop :=
  i < 48 ∧ aEff sevm i ≤ j ∧ j ≤ 15 ∧ ∃ M img, Mem.Wf M ∧ M.size = 1696 ∧ Mem.Reads M img ∧
    EndsIn sevm img i ∧
    img.sliceD 32 32 0 =
      (Nat.toB256 (chain Hk p6 (seedOf sevm) (kiOf sevm) i (aEff sevm i) (startOf sevm i) (j - aEff sevm i))).toBytes ∧
    d = St b (Nat.toB256 (twOf sevm i 15) :: Nat.toB256 (twOf sevm i j) ::
      Nat.toB256 i :: Nat.toB256 (hitOf sevm) :: Nat.toB256 (ddOf sevm) :: tailOf sevm) M (g + stepGas sevm i j)

/-- Head of the climb after `l` levels, with `g` gas to spare. -/
def JClimb (l : Nat) (d : Devm) : Prop :=
  l ≤ nLOf sevm ∧ ∃ M, Mem.Wf M ∧ M.size = 1696 ∧
    d = St b [Nat.toB256 (hitOf sevm), Nat.toB256 l, Nat.toB256 (nodeAt sevm l), Nat.toB256 (kiOf sevm >>> l),
      Nat.toB256 (nLOf sevm), Nat.toB256 (offOf sevm), Nat.toB256 (seedOf sevm <<< 128)] M (g + climbGas sevm l)

/-- The end: the frame halts with the specification's word as output and `g` gas left. -/
def FinalX (r : Seg) : Prop :=
  ∃ post, r = .done (.halted post) ∧ post.output = (Nat.toB256 (resultOf sevm)).toBytes ∧ post.gasLeft = g

end Invariants

section Contracts

variable (sevm : Sevm) (b : Devm)

/-- From the climb's head, the climb and the return run to the end. -/
def ClimbX : Prop :=
  ∀ g l d, JClimb sevm b g l d → ∃ r, SFunc.RunExactCut prog sevm [3, 1] d t_0311_c5 r ∧ FinalX sevm g r

/-- From the step loop's head, the rest of chain `i` runs back to the chain loop's head. -/
def StepX : Prop :=
  ∀ g i j d, JStep sevm b g i j d →
    ∃ d', SFunc.RunExactCut prog sevm [3, 1] d t_026c_c2 (.at 3 d') ∧ JChain sevm b g (i + 1) d'

/-- From the chain loop's head, the rest runs to the end. -/
def ChainX : Prop :=
  ∀ g i d, JChain sevm b g i d → ∃ r, SFunc.RunExactCut prog sevm [1] d t_0209_c3 r ∧ FinalX sevm g r

/-- From the digit sum's head, the rest runs to the end. -/
def DigitX : Prop :=
  ∀ g i d, JDigit sevm b g i d → ∃ r, SFunc.RunExactCut prog sevm [] d t_01b5_c1 r ∧ FinalX sevm g r

end Contracts

end WotsEvm
