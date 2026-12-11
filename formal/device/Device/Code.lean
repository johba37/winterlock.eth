import Device.Funs
import Device.Spec

open Aeneas Aeneas.Std Result ControlFlow

namespace Device
open winterlock_device

/-! ## The code's values, read as the specification's -/

abbrev Owner := Aeneas.Std.Array U8 20#usize
abbrev Dig := Aeneas.Std.Array U8 32#usize

def ops' (l : List (U64 × Dig)) : List (Nat × Dig) := l.map fun p => (p.1.val, p.2)

def mv' (m : admin.Move) : Move Dig Dig := ⟨m.number.val, m.digest, m.key⟩

def st' (s : admin.State) : St Owner Dig Dig :=
  ⟨s.key, s.owner, s.adopted.map (·.val), ops' s.ops.val, s.moving.map mv', s.moved.val, s.fresh⟩

def rec' : admin.Record → Rec Owner Dig Dig
  | .Op n d => .op n.val d
  | .Adopt o n => .adopt o n.val
  | .Pending k => .pending k
  | .Move n d k => .move n.val d k
  | .Abandon => .abandon
  | .Switch => .switch

def ask' : admin.Ask → Ask Owner Dig Dig
  | .Op o n d => .op o n.val d
  | .AsNewKey o n d => .asNewKey o n.val d
  | .NewWords k => .newWords k
  | .Move o n d k => .move o n.val d k
  | .Finish n k => .finish n.val k
  | .Abandon n => .abandon n.val

def refusal' : admin.Refusal → Refusal
  | .OtherOwner => .otherOwner
  | .AlreadyAdmin => .alreadyAdmin
  | .SignedForOwn => .signedForOwn
  | .AdoptedOnce => .adoptedOnce
  | .NumberUsed => .numberUsed
  | .Moving => .moving
  | .NotMoving => .notMoving
  | .KeyUsed => .keyUsed
  | .NotFresh => .notFresh

def decision' : admin.Decision → Decision Owner Dig Dig
  | .Refuse w => .refuse (refusal' w)
  | .Write r => .write (rec' r)
  | .Sign => .sign
  | .Done => .done

def damage' : admin.Damage → Damage
  | .NumberTwice => .numberTwice
  | .AdoptedTwice => .adoptedTwice
  | .AdoptedLate => .adoptedLate
  | .WhileMoving => .whileMoving
  | .MoveTwice => .moveTwice
  | .NothingToAbandon => .nothingToAbandon
  | .KeyTwice => .keyTwice
  | .NotFresh => .notFresh
  | .NothingToSwitch => .nothingToSwitch

/-- What `read` returns, with the state it leaves, as the specification's result. -/
def out' : core.result.Result Unit admin.Damage → admin.State → Except Damage (St Owner Dig Dig)
  | .Ok (), s => .ok (st' s)
  | .Err e, _ => .error (damage' e)

/-! ## Facts about the library -/

theorem if_pos' {c : Prop} [Decidable c] {α : Type} {t e : α} (h : c) : (if c then t else e) = t := by simp [h]

/-- `List.allM` of a pure equality test over two lists of one length: whether they are equal. -/
theorem allM_zip {α : Type} [DecidableEq α] (f : α × α → Result Bool) (hf : ∀ p, f p = ok (Decidable.decide (p.1 = p.2))) :
    ∀ l1 l2 : List α, l1.length = l2.length → List.allM f (List.zip l1 l2) = ok (Decidable.decide (l1 = l2)) := by
  intro l1
  induction l1 with
  | nil => intro l2 h; cases l2 <;> simp_all; rfl
  | cons x xs ih =>
    intro l2 h
    cases l2 with
    | nil => simp at h
    | cons y ys =>
      simp only [List.length_cons, Nat.add_right_cancel_iff] at h
      simp only [List.zip_cons_cons, List.allM, hf]
      by_cases hxy : x = y
      · simp [hxy, ih ys h]
      · simp [hxy]; rfl

theorem arr_eq {n : Usize} (a b : Aeneas.Std.Array U8 n) :
    core.array.equality.PartialEqArray.eq core.cmp.PartialEqU8 a b = ok (Decidable.decide (a = b)) := by
  unfold core.array.equality.PartialEqArray.eq
  rw [if_pos' (by simp), allM_zip _ (fun ⟨x, y⟩ => by simp [UScalar.eq_equiv]) _ _ (by simp)]
  simp [Array.eq_iff]

theorem arr_ne {n : Usize} (a b : Aeneas.Std.Array U8 n) :
    core.array.equality.PartialEqArray.ne core.cmp.PartialEqU8 a b = ok (Decidable.decide (a ≠ b)) := by
  simp [core.array.equality.PartialEqArray.ne, arr_eq]

@[step]
theorem arr_eq_spec {n : Usize} (a b : Aeneas.Std.Array U8 n) :
    core.array.equality.PartialEqArray.eq core.cmp.PartialEqU8 a b ⦃ r => r = Decidable.decide (a = b) ⦄ := by
  simp [arr_eq]

@[step]
theorem arr_ne_spec {n : Usize} (a b : Aeneas.Std.Array U8 n) :
    core.array.equality.PartialEqArray.ne core.cmp.PartialEqU8 a b ⦃ r => r = Decidable.decide (a ≠ b) ⦄ := by
  simp [arr_ne]

/-! ## The lookup -/

theorem signed_drop (l : List (U64 × Dig)) (j : Nat) (hj : j < l.length) (n : U64) :
    signed (ops' (l.drop j)) n.val = if l[j].1 = n then some l[j].2 else signed (ops' (l.drop (j + 1))) n.val := by
  rw [List.drop_eq_getElem_cons hj]
  simp only [ops', List.map_cons, signed]
  simp [UScalar.eq_equiv]

theorem signed_loop_spec (ops : Slice (U64 × Dig)) (n : U64) (i : Usize) (hi : i.val ≤ ops.length) :
    admin.signed_loop ops n i ⦃ r => r = signed (ops' (ops.val.drop i.val)) n.val ⦄ := by
  unfold admin.signed_loop
  apply loop.spec_decr_nat (fun j : Usize => ops.length - j.val)
    (fun j => j.val ≤ ops.length ∧ signed (ops' (ops.val.drop i.val)) n.val = signed (ops' (ops.val.drop j.val)) n.val)
  · intro j ⟨h1, h2⟩
    unfold admin.signed_loop.body
    step*
    · have hj : j.val < ops.length := by scalar_tac
      rw [h2, signed_drop _ _ hj, ← i2_post]
      simp [*]
    · have hj : j.val < ops.length := by scalar_tac
      refine ⟨by scalar_tac, ?_, by scalar_tac⟩
      rw [h2, signed_drop _ _ hj, ← i2_post, i3_post]
      simp [*]
    · rw [h2, List.drop_eq_nil_of_le (by scalar_tac)]
      rfl
  · exact ⟨hi, rfl⟩

@[simp]
theorem deref_val {T : Type} (v : alloc.vec.Vec T) : (alloc.vec.Vec.deref v).val = v.val := by
  simp [alloc.vec.Vec.deref]

@[step]
theorem signed_spec (ops : Slice (U64 × Dig)) (n : U64) :
    admin.signed ops n ⦃ r => r = signed (ops' ops.val) n.val ⦄ := by
  unfold admin.signed
  apply WP.spec_mono (signed_loop_spec ops n 0#usize (by simp))
  intro r h
  simpa using h

theorem named_loop_spec (keys : Slice Dig) (key : Dig) (i : Usize) (hi : i.val ≤ keys.length) :
    admin.named_loop keys key i ⦃ r => r = Decidable.decide (key ∈ keys.val.drop i.val) ⦄ := by
  unfold admin.named_loop
  apply loop.spec_decr_nat (fun j : Usize => keys.length - j.val)
    (fun j => j.val ≤ keys.length ∧ (key ∈ keys.val.drop i.val ↔ key ∈ keys.val.drop j.val))
  · intro j ⟨h1, h2⟩
    unfold admin.named_loop.body
    step*
    · have hj : j.val < keys.length := by scalar_tac
      have := (h2.trans (by rw [List.drop_eq_getElem_cons hj]; exact List.mem_cons)).mpr (Or.inl (by simp_all))
      simp [this]
    · have hj : j.val < keys.length := by scalar_tac
      refine ⟨by scalar_tac, ?_, by scalar_tac⟩
      rw [h2, List.drop_eq_getElem_cons hj, List.mem_cons, i2_post]
      have : key ≠ keys.val[j.val] := fun h => by simp_all
      simp [this]
    · have : key ∉ keys.val.drop i.val := by
        rw [h2, List.drop_eq_nil_of_le (by scalar_tac)]; simp
      simp [this]
  · exact ⟨hi, Iff.rfl⟩

@[step]
theorem named_spec (keys : Slice Dig) (key : Dig) :
    admin.named keys key ⦃ r => r = Decidable.decide (key ∈ keys.val) ⦄ := by
  unfold admin.named
  apply WP.spec_mono (named_loop_spec keys key 0#usize (by simp))
  intro r h
  simpa using h

@[step]
theorem is_fresh_spec (f : Option Dig) (key : Dig) :
    admin.is_fresh f key ⦃ r => r = Decidable.decide (f = some key) ⦄ := by
  unfold admin.is_fresh
  cases f <;> simp [arr_eq]

@[step]
theorem by_number_spec (ops : Slice (U64 × Dig)) (n : U64) (d : Dig) :
    admin.by_number ops n d ⦃ r => decision' r = byNumber (ops' ops.val) n.val d ⦄ := by
  unfold admin.by_number
  step*
  all_goals (try simp_all [decision', rec', refusal', byNumber])
  all_goals (rw [← o_post]; try simp_all)

/-! ## The code computes the specification -/

theorem decide_spec (s : admin.State) (a : admin.Ask) :
    admin.decide s a ⦃ d => decision' d = decide (st' s) (ask' a) ⦄ := by
  unfold admin.decide
  cases a <;> simp only [ask'] <;> step*
  all_goals (try simp_all [decision', rec', refusal', mv', Device.decide, st', ops'])
  all_goals rw [← o_post]

/-- `read` gives what the specification's does, and leaves the state as it was when it refuses. Its conditions hold on
every device: `Usize.max` records don't fit in its memory. -/
theorem read_spec (s : admin.State) (r : admin.Record) (h : s.ops.length < Usize.max)
    (h' : s.moved.length < Usize.max) :
    admin.read s r ⦃ res s2 => out' res s2 = read (st' s) (rec' r) ∧ (∀ e, res = .Err e → s2 = s) ⦄ := by
  unfold admin.read
  cases r <;> simp only [rec'] <;> step*
  all_goals simp_all [out', damage', Device.read, st', ops', mv']

theorem new_spec (key : Dig) (owner : Owner) :
    admin.State.new key owner ⦃ s => st' s = St.new key owner ∧ s.ops.length = 0 ∧ s.moved.length = 0 ⦄ := by
  unfold admin.State.new
  simp [st', St.new, ops']

end Device
