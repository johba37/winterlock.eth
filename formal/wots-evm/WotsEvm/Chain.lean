import WotsEvm.Inv
import WotsEvm.Lemmas

/-!
# The chains (entry 6, pc `0x1dd`) and their steps (entry 5, pc `0x254`)

One iteration of the chain loop from `Inv6 i`, for `i < 48`, picks chain `i`'s digit (or the dummy digit), loads
its start value and runs the step loop from `Inv5 i (aEff i)`, which ends back at the chain head with `Inv6 (i + 1)`.
At `i = 48` it hashes the leaf and enters the climb with `Inv7 0`.
-/

namespace WotsEvm

open Jaune Blanc Blanc.Lift Blanc.Lift.WotsVerifierD6 Wots

theorem inner_step {sevm : Sevm} {b d : Devm} {i j : Nat} {r : Seg} (hc : Checked sevm) (hI : Inv5 sevm b i j d)
    (run : SFunc.RunCut prog sevm [5, 6, 3] d t_0254_c5 r) :
    Seg.LoopPost 5 (fun d => ∃ j, Inv5 sevm b i j d) (fun r => ∃ d', r = .at 6 d' ∧ Inv6 sevm b (i + 1) d') r := by
  sorry

theorem inner_ok {sevm : Sevm} {b : Devm} (hc : Checked sevm) : InnerOK sevm b :=
  fun i j d r hI run =>
    SFunc.RunCutP.loop (k := 5) (C := [6, 3]) prog_5 (by decide) (fun d => ∃ j, Inv5 sevm b i j d)
      (fun r => ∃ d', r = .at 6 d' ∧ Inv6 sevm b (i + 1) d')
      (fun _ ⟨_, hI⟩ _ run => inner_step hc hI run) d r ⟨j, hI⟩ run

theorem chain_step {sevm : Sevm} {b d : Devm} {i : Nat} {r : Seg} (hc : Checked sevm)
    (hclimb : ClimbOK sevm b) (hinner : InnerOK sevm b) (hI : Inv6 sevm b i d)
    (run : SFunc.RunCut prog sevm [6, 3] d t_01dd_c6 r) :
    Seg.LoopPost 6 (fun d => ∃ i, Inv6 sevm b i d) (Final sevm) r := by
  sorry

theorem chain_ok {sevm : Sevm} {b : Devm} (hc : Checked sevm) (hclimb : ClimbOK sevm b)
    (hinner : InnerOK sevm b) : ChainOK sevm b :=
  fun i d r hI run =>
    SFunc.RunCutP.loop (k := 6) (C := [3]) prog_6 (by decide) (fun d => ∃ i, Inv6 sevm b i d) (Final sevm)
      (fun _ ⟨_, hI⟩ _ run => chain_step hc hclimb hinner hI run) d r ⟨i, hI⟩ run

end WotsEvm
