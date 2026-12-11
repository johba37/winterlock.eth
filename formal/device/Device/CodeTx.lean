import Device.Code
import Device.OneTime
import Device.Stateless

/-!
# The one-time and stateless machines' code computes their specifications

`device/src/onetime.rs` and `device/src/stateless.rs`, as Aeneas translates them (`Funs.lean`), return without a panic
what `OneTime.lean` and `Stateless.lean` give, for every state a device holds.
-/

open Aeneas Aeneas.Std Result ControlFlow

namespace Device
open winterlock_device

/-! ## One tree of one-time keys -/

namespace OneTime

def tree' (t : onetime.Tree) : Tree Dig := ⟨t.start.val, t.nonces.val, ops' t.uses.val⟩

def use' (u : onetime.Use) : Use Dig := ⟨u.index.val, u.digest⟩

def refusal' : onetime.Refusal → Refusal
  | .Outside => .outside
  | .ThirdVersion => .thirdVersion

def decision' : onetime.Decision → Decision Dig
  | .Refuse w => .refuse (refusal' w)
  | .Write u => .write (use' u)
  | .Sign i => .sign i.val

def damage' : onetime.Damage → Damage
  | .Outside => .outside
  | .KeyTwice => .keyTwice

def out' : core.result.Result Unit onetime.Damage → onetime.Tree → Except Damage (Tree Dig)
  | .Ok (), t => .ok (tree' t)
  | .Err e, _ => .error (damage' e)

theorem used_eq_signed (l : List (Nat × Dig)) (i : Nat) : used l i = signed l i := by
  induction l with
  | nil => rfl
  | cons p ps ih => obtain ⟨a, b⟩ := p; simp [used, signed, ih]

theorem used_loop_spec (uses : Slice (U64 × Dig)) (n : U64) (i : Usize) (hi : i.val ≤ uses.length) :
    onetime.used_loop uses n i ⦃ r => r = used (ops' (uses.val.drop i.val)) n.val ⦄ := by
  unfold onetime.used_loop
  apply loop.spec_decr_nat (fun j : Usize => uses.length - j.val)
    (fun j => j.val ≤ uses.length ∧ used (ops' (uses.val.drop i.val)) n.val = used (ops' (uses.val.drop j.val)) n.val)
  · intro j ⟨h1, h2⟩
    unfold onetime.used_loop.body
    step*
    · have hj : j.val < uses.length := by scalar_tac
      rw [h2, used_eq_signed, signed_drop _ _ hj, ← i2_post]
      simp [*]
    · have hj : j.val < uses.length := by scalar_tac
      refine ⟨by scalar_tac, ?_, by scalar_tac⟩
      rw [h2, used_eq_signed, used_eq_signed, signed_drop _ _ hj, ← i2_post, i3_post]
      simp [*]
    · rw [h2, List.drop_eq_nil_of_le (by scalar_tac)]
      rfl
  · exact ⟨hi, rfl⟩

@[step]
theorem used_spec (uses : Slice (U64 × Dig)) (n : U64) :
    onetime.used uses n ⦃ r => r = used (ops' uses.val) n.val ⦄ := by
  unfold onetime.used
  apply WP.spec_mono (used_loop_spec uses n 0#usize (by simp))
  intro r h
  simpa using h

@[step]
theorem is_spec (o : Option Dig) (d : Dig) : onetime.is o d ⦃ r => r = Decidable.decide (o = some d) ⦄ := by
  unfold onetime.is
  cases o <;> simp [arr_eq]

theorem decide_spec (t : onetime.Tree) (n : U64) (d : Dig) (h : t.nonces.val ≤ 2 ^ 39) :
    onetime.decide t n d ⦃ r => decision' r = decide (tree' t) n.val d ⦄ := by
  unfold onetime.decide
  step*
  all_goals (try simp_all [decision', refusal', use', OneTime.decide, tree'])
  all_goals (split_ifs <;> first | rfl | (exfalso; omega))

/-- `read` gives what the specification's does, and leaves the tree as it was when it refuses. Its condition holds on
every device: `Usize.max` records don't fit in its memory. -/
theorem read_spec (t : onetime.Tree) (u : onetime.Use) (h : t.uses.length < Usize.max) :
    onetime.read t u ⦃ res t2 => out' res t2 = read (tree' t) (use' u) ∧ (∀ e, res = .Err e → t2 = t) ⦄ := by
  unfold onetime.read
  step*
  all_goals simp_all [out', damage', OneTime.read, tree', use', ops']

theorem new_spec (start nonces : U64) :
    onetime.Tree.new start nonces ⦃ o => o.map tree' = Tree.new start.val nonces.val ∧
      ∀ t, o = some t → t.uses.length = 0 ∧ t.nonces.val ≤ 2 ^ 39 ⦄ := by
  unfold onetime.Tree.new onetime.MAX_NONCES onetime.START_LIMIT
  step*
  all_goals simp_all [Tree.new, tree', ops']
  all_goals scalar_tac

end OneTime

/-! ## The stateless key's budget -/

namespace Stateless

def budget' (b : stateless.Budget) : Budget Dig := ⟨b.limit.val, b.count.val, b.last⟩

def decision' : stateless.Decision → Decision Dig
  | .Spent => .spent
  | .Write d => .write d
  | .Sign => .sign

def out' : core.result.Result Unit stateless.Damage → stateless.Budget → Except Damage (Budget Dig)
  | .Ok (), b => .ok (budget' b)
  | .Err .OverBudget, _ => .error .overBudget

theorem decide_spec (b : stateless.Budget) (d : Dig) :
    stateless.decide b d ⦃ r => decision' r = decide (budget' b) d ⦄ := by
  unfold stateless.decide
  step*
  all_goals simp_all [decision', Stateless.decide, budget']

theorem read_spec (b : stateless.Budget) (d : Dig) :
    stateless.read b d ⦃ res b2 => out' res b2 = read (budget' b) d ∧ (∀ e, res = .Err e → b2 = b) ⦄ := by
  unfold stateless.read
  step*
  all_goals simp_all [out', Stateless.read, budget']

theorem new_spec (limit : U64) : stateless.Budget.new limit ⦃ b => budget' b = Budget.new limit.val ⦄ := by
  unfold stateless.Budget.new
  simp [budget', Budget.new]

end Stateless

end Device
