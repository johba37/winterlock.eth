import WotsEvm.Bridge
import Blanc.Lift.Loop
import Blanc.Lift.WalkSteps

/-!
# The loops' contracts

The runtime has four loops, each a Blanc certificate entry (the number after `t_…_c`):

| entry | pc | loop | counter | invariant |
|---|---|---|---|---|
| 1 | `0x1b5` | digit sum | `i`, 0..48 | `InvDigit` |
| 3 | `0x209` | chains | `i`, 0..48 | `InvChain` |
| 2 | `0x26c` | steps of chain `i` (inside the chain loop) | `j`, `aEff i`..15 | `InvStep` |
| 5 | `0x311` | Merkle climb | `l`, 0..`nLOf` | `InvClimb` |

Entry 4 (`0x3de`) returns `node * hit`. There are no joins: the loop bodies have no branches.

Below, `InvDigit`, `InvChain`, `InvStep` and `InvClimb` say what the stack and memory hold whenever control is at the head of
each loop, in terms of `WotsEvm.Bridge`'s values. `Final` is what every successful run ends with: the output is the
specification's word. The `…OK` propositions are each loop's contract: from its invariant, every run of the loop
(cut where its enclosing loops would re-enter) ends as stated. The steps and contracts are proved in `Climb.lean`,
`Chain.lean` and `DigitSum.lean`; `Main.lean` puts them together.

The lifter made copies of loop heads for the contexts they are reached from; the copies are the same trees
(`t_01b5_c0 = t_01b5_c1` and the others below hold by `rfl`), so the first iteration of each loop is a run of the
loop's own entry.
-/

namespace WotsEvm

open Jaune Blanc Blanc.Lift Blanc.Lift.WotsVerifierD6 Wots

theorem prog_1 : prog[1]? = some t_01b5_c1 := rfl
theorem prog_2 : prog[2]? = some t_026c_c2 := rfl
theorem prog_3 : prog[3]? = some t_0209_c3 := rfl
theorem prog_4 : prog[4]? = some t_03de_c4 := rfl
theorem prog_5 : prog[5]? = some t_0311_c5 := rfl

theorem t_01b5_c0_eq : t_01b5_c0 = t_01b5_c1 := rfl
theorem t_0209_c1_eq : t_0209_c1 = t_0209_c3 := rfl
theorem t_026c_c3_eq : t_026c_c3 = t_026c_c2 := rfl
theorem t_0311_c3_eq : t_0311_c3 = t_0311_c5 := rfl

section Inversion

variable {fs : List SFunc} {sevm : Sevm} {C : List Nat} {b : Devm} {S : List B256} {M : Mem} {G : Nat}
  {r : Seg}

/-- A goto into the cut list stops the run there. -/
theorem ric_jumpCut {k : Nat} {dd : B256} (hkC : k ∈ C)
    (run : SFunc.RunCut fs sevm C (St b (dd :: S) M G) (.jump k) r) :
    ∃ G', r = .at k (St b S M G') := by
  cases run with
  | jumpCut d0 _ h => exact ⟨_, congrArg (Seg.at k) (St.of_pop1 h).2⟩
  | jump _ hk' _ _ _ => exact absurd hkC hk'

/-- `RETURN` ends the run with the memory window as output. -/
theorem ric_return {i sz : B256}
    (run : SFunc.RunCut fs sevm C (St b (i :: sz :: S) M G) (.last .return_) r) :
    ∃ post, r = .done (.halted post) ∧ post.output = (M.read i.toNat sz.toNat).1 := by
  cases run with
  | last h => exact ⟨_, rfl, (ri_return h).1⟩

end Inversion

section Invariants

variable (sevm : Sevm) (b : Devm)

/-- The five words at the bottom of the stack from the digest on: seed and key index packed for the tweaks, the key
index, the path length in bytes, the argument offset, and the seed shifted into place. -/
def tailOf : List B256 :=
  [Nat.toB256 (baseOf sevm), Nat.toB256 (kiOf sevm), Nat.toB256 (lenOf sevm - 1176), Nat.toB256 (offOf sevm),
    Nat.toB256 (seedOf sevm <<< 128)]

/-- The word the code's constant `0xff…fb00…0` stands for: its digits (nibbles, most significant first) are 15 (28
times), 11, then 0 (19 times), which add up to 431. -/
def missWord : Nat := 0xffffffffffffffffffffffffffffb00000000000000000000000000000000000

/-- The word the chains take their digits from: the digest on a hit, `missWord` on a miss. -/
def ddOf : Nat := if acceptedOf sevm then dgOf sevm else missWord

/-- Chain `i`'s tweak at step `j`. -/
def twOf (i j : Nat) : Nat := tweak (seedOf sevm) typeChain (kiOf sevm) i j

/-- Head of the digit-sum loop, after `i` digits: `[i, sum of the first i digits, digest, …tail]`. -/
def InvDigit (i : Nat) (d : Devm) : Prop :=
  i ≤ 48 ∧ ∃ M G, Mem.Wf M ∧
    d = St b (Nat.toB256 i :: Nat.toB256 (dsumOf sevm i) :: Nat.toB256 (dgOf sevm) :: tailOf sevm) M G

/-- Chain `j`'s end is in memory at `0xa0 + 32 j`, for every chain before `i`. -/
def EndsIn (img : Bytes) (i : Nat) : Prop :=
  ∀ j < i, img.sliceD (160 + 32 * j) 32 0 = (Nat.toB256 (endOf sevm j)).toBytes

/-- Head of the chain loop, before chain `i`: `[i, hit, digits, …tail]`, chain ends `0..i-1` in memory. -/
def InvChain (i : Nat) (d : Devm) : Prop :=
  i ≤ 48 ∧ ∃ M img G, Mem.Wf M ∧ Mem.Reads M img ∧ EndsIn sevm img i ∧
    d = St b (Nat.toB256 i :: Nat.toB256 (hitOf sevm) :: Nat.toB256 (ddOf sevm) :: tailOf sevm) M G

/-- Head of the step loop of chain `i`, at step `j`: `[tweak at 15, tweak at j, i, hit, digits, …tail]`;
the chain's value after `j - aEff i` steps at `0x20`; earlier chain ends in memory. -/
def InvStep (i j : Nat) (d : Devm) : Prop :=
  i < 48 ∧ aEff sevm i ≤ j ∧ j ≤ 15 ∧ ∃ M img G, Mem.Wf M ∧ Mem.Reads M img ∧ EndsIn sevm img i ∧
    img.sliceD 32 32 0 =
      (Nat.toB256 (chain Hk p6 (seedOf sevm) (kiOf sevm) i (aEff sevm i) (startOf sevm i) (j - aEff sevm i))).toBytes ∧
    d = St b (Nat.toB256 (twOf sevm i 15) :: Nat.toB256 (twOf sevm i j) ::
      Nat.toB256 i :: Nat.toB256 (hitOf sevm) :: Nat.toB256 (ddOf sevm) :: tailOf sevm) M G

/-- Head of the climb, after `l` levels: `[hit, l, node, key index >> l, levels, offset, seed << 128]`. -/
def InvClimb (l : Nat) (d : Devm) : Prop :=
  l ≤ nLOf sevm ∧ ∃ M G, Mem.Wf M ∧
    d = St b [Nat.toB256 (hitOf sevm), Nat.toB256 l, Nat.toB256 (nodeAt sevm l), Nat.toB256 (kiOf sevm >>> l),
      Nat.toB256 (nLOf sevm), Nat.toB256 (offOf sevm), Nat.toB256 (seedOf sevm <<< 128)] M G

/-- The end of every successful run: the frame halts with the specification's word as output. -/
def Final (r : Seg) : Prop :=
  ∃ post, r = .done (.halted post) ∧ post.output = (Nat.toB256 (resultOf sevm)).toBytes

/-- The climb's contract, cut at the chain and digit-sum heads it runs inside. -/
def ClimbOK : Prop :=
  ∀ l d r, InvClimb sevm b l d → SFunc.RunCut prog sevm [3, 1] d t_0311_c5 r → Final sevm r

/-- The step loop's contract: it ends at the chain head with chain `i` done. -/
def InnerOK : Prop :=
  ∀ i j d r, InvStep sevm b i j d → SFunc.RunCut prog sevm [3, 1] d t_026c_c2 r →
    ∃ d', r = .at 3 d' ∧ InvChain sevm b (i + 1) d'

/-- The chain loop's contract, cut at the digit-sum head it runs inside. -/
def ChainOK : Prop :=
  ∀ i d r, InvChain sevm b i d → SFunc.RunCut prog sevm [1] d t_0209_c3 r → Final sevm r

/-- The digit-sum loop's contract. -/
def DigitOK : Prop :=
  ∀ i d r, InvDigit sevm b i d → SFunc.RunCut prog sevm [] d t_01b5_c1 r → Final sevm r

end Invariants

end WotsEvm
