import Owner.Props

/-!
# A state is its admin operations

On the admin key, the counter and the slots, every state a run reaches is the admin operations of its calls applied
in order, each signed by the admin key of the state before it, at that state's next number (`run_ops`, and
`steps_ops` for `Steps`); an update to another key also by that key. Enrolments change none of the three.

Where a slot's key came from (`applyAll_slot`): a key a slot holds after some operations, from a state where the slot
held something else, was named by the set operation whose number the slot's setting records.

`../device` (`AdminChains`) uses these to compare two chains, and `../joint` (`Joint.keys_valid`) to follow the owner's
keys back to the first admin key under the key verifier's specification.
-/

namespace Owner

variable {w : World} {e : Env}

/-- The admin operations `ops`, applied in order from `s`. -/
def applyAll (s : State) (ops : List Op) : State := ops.foldl applyOp s

/-- The admin operations among some calls, in order. -/
def adminOps : List Call → List Op
  | [] => []
  | .admin op _ _ :: cs => op :: adminOps cs
  | .enrol .. :: cs => adminOps cs

/-- What a successful admin call of `op` from `s` carried, for owner `o`: the admin key's signature of `op` at the
next number, and for an update to another key, that key's signature of the same message. -/
def OpSigned (w : World) (o : Nat) (s : State) (op : Op) : Prop :=
  (∃ sig, w.verify s.admin (.admin o (s.counter + 1) op) sig = true) ∧
    ∃ newSig, newKeyOk w s (.admin o (s.counter + 1) op) newSig op = true

/-- Each of `ops` was signed in turn from `s`: the one at index `j` as `OpSigned` asks, in the state the first `j`
give. -/
def OpsSigned (w : World) (o : Nat) (s : State) (ops : List Op) : Prop :=
  ∀ j op, ops[j]? = some op → OpSigned w o (applyAll s (ops.take j)) op

theorem sameKeys_symm {s t : State} (h : SameKeys s t) : SameKeys t s := ⟨h.1.symm, h.2.1.symm, h.2.2.symm⟩

theorem applyAll_nil (s : State) : applyAll s [] = s := rfl

theorem applyAll_cons (s : State) (op : Op) (ops : List Op) :
    applyAll s (op :: ops) = applyAll (applyOp s op) ops := rfl

theorem applyAll_append (s : State) (l1 l2 : List Op) : applyAll s (l1 ++ l2) = applyAll (applyAll s l1) l2 := by
  simp [applyAll, List.foldl_append]

theorem applyAll_sameKeys {s t : State} (h : SameKeys s t) (ops : List Op) :
    SameKeys (applyAll s ops) (applyAll t ops) := by
  induction ops generalizing s t with
  | nil => exact h
  | cons op ops ih => exact ih (applyOp_sameKeys h op)

theorem applyAll_counter (s : State) (ops : List Op) : (applyAll s ops).counter = s.counter + ops.length := by
  induction ops generalizing s with
  | nil => rfl
  | cons op ops ih =>
    rw [applyAll_cons, ih, applyOp_counter, List.length_cons]; omega

theorem opSigned_congr {o : Nat} {s t : State} (h : SameKeys s t) {op : Op} :
    OpSigned w o s op → OpSigned w o t op := by
  rintro ⟨⟨sig, hv⟩, ⟨newSig, hn⟩⟩
  refine ⟨⟨sig, by rw [← h.1, ← h.2.1]; exact hv⟩, ⟨newSig, ?_⟩⟩
  rw [← h.2.1, ← newKeyOk_congr h.1]
  exact hn

theorem opsSigned_congr {o : Nat} {s t : State} (h : SameKeys s t) {ops : List Op} :
    OpsSigned w o s ops → OpsSigned w o t ops :=
  fun hs j op hj => opSigned_congr (applyAll_sameKeys h _) (hs j op hj)

theorem opsSigned_nil (o : Nat) (s : State) : OpsSigned w o s [] := by
  intro j op hj; simp at hj

/-- The first operation signed from `s`, and the rest in turn from the state it gives. -/
theorem opsSigned_cons {o : Nat} {s : State} {op : Op} {ops : List Op} :
    OpsSigned w o s (op :: ops) ↔ OpSigned w o s op ∧ OpsSigned w o (applyOp s op) ops := by
  constructor
  · intro h
    refine ⟨h 0 op rfl, fun j op' hj => ?_⟩
    have := h (j + 1) op' (by simpa using hj)
    simpa [List.take_succ_cons, applyAll_cons] using this
  · rintro ⟨h0, hr⟩ j op' hj
    cases j with
    | zero =>
      simp only [List.getElem?_cons_zero, Option.some.injEq] at hj
      subst hj
      exact h0
    | succ j =>
      simp only [List.getElem?_cons_succ] at hj
      simpa [List.take_succ_cons, applyAll_cons] using hr j op' hj

/-- The operations signed from `s`, then one more signed in the state they give. -/
theorem opsSigned_snoc {o : Nat} {s : State} {ops : List Op} {op : Op} (hs : OpsSigned w o s ops)
    (h : OpSigned w o (applyAll s ops) op) : OpsSigned w o s (ops ++ [op]) := by
  intro j op' hj
  by_cases hl : j < ops.length
  · rw [List.getElem?_append_left hl] at hj
    rw [List.take_append_of_le_length (Nat.le_of_lt hl)]
    exact hs j op' hj
  · have hlt : j < ops.length + 1 := by
      have := (List.getElem?_eq_some_iff.1 hj).1
      simpa using this
    have hj' : j = ops.length := by omega
    subst hj'
    simp only [List.getElem?_append_right (Nat.le_refl _), Nat.sub_self, List.getElem?_cons_zero,
      Option.some.injEq] at hj
    subst hj
    rw [List.take_left' rfl]
    exact h

/-- An admin call that succeeds is its operation, signed as `OpSigned` asks. -/
theorem step_opSigned {s s' : State} {op : Op} {sig newSig : Sig} (h : step w e s (.admin op sig newSig) = some s') :
    OpSigned w e.owner s op ∧ s' = applyOp s op := by
  obtain ⟨hv, hn, rfl⟩ := step_admin h
  exact ⟨⟨⟨sig, hv⟩, ⟨newSig, hn⟩⟩, rfl⟩

/-- **A run is its admin operations.** On the admin key, the counter and the slots, a run is the admin operations of
its calls applied in order, each signed in turn. -/
theorem run_ops : ∀ (cs : List Call) (s s' : State), run w e s cs = some s' →
    SameKeys s' (applyAll s (adminOps cs)) ∧ OpsSigned w e.owner s (adminOps cs) := by
  intro cs
  induction cs with
  | nil =>
    intro s s' h
    simp only [run] at h
    cases h
    exact ⟨SameKeys.refl _, opsSigned_nil _ _⟩
  | cons c cs ih =>
    intro s s' h
    simp only [run] at h
    split at h
    · simp at h
    · rename_i u hu
      obtain ⟨hk, hs⟩ := ih u s' h
      cases c with
      | admin op sig newSig =>
        obtain ⟨hsig, rfl⟩ := step_opSigned hu
        exact ⟨hk, opsSigned_cons.2 ⟨hsig, hs⟩⟩
      | enrol safe i root height start sig =>
        have he := enrol_keeps_keys hu
        exact ⟨hk.trans (applyAll_sameKeys he _), opsSigned_congr he hs⟩

/-- **Steps are their admin operations.** `run_ops` for `Steps`: some admin operations, each signed in turn, give
the admin key, counter and slots that the steps reach. -/
theorem steps_ops {s s' : State} (h : Steps w e s s') :
    ∃ ops, SameKeys s' (applyAll s ops) ∧ OpsSigned w e.owner s ops := by
  induction h with
  | refl => exact ⟨[], SameKeys.refl _, opsSigned_nil _ _⟩
  | tail c _ hstep ih =>
    obtain ⟨ops, hk, hs⟩ := ih
    cases c with
    | admin op sig newSig =>
      obtain ⟨hsig, rfl⟩ := step_opSigned hstep
      refine ⟨ops ++ [op], ?_, opsSigned_snoc hs (opSigned_congr hk hsig)⟩
      rw [applyAll_append]
      exact applyOp_sameKeys hk op
    | enrol safe i root height start sig =>
      exact ⟨ops, (enrol_keeps_keys hstep).trans hk, hs⟩

/-- What one operation leaves in a slot: what the slot held, or a key the operation named, a set of that slot, marked
with the operation's number. -/
theorem applyOp_slot {s : State} {op : Op} {i : Slot} {hd : Held} (hi : (applyOp s op).slots i = some hd) :
    s.slots i = some hd ∨ (hd.setting = s.counter + 1 ∧ ∃ was, op = .set i was (some hd.key)) := by
  cases op with
  | set j was k =>
    simp only [applyOp] at hi
    split at hi
    · simp only [setSlot] at hi
      split at hi
      · rename_i hij
        subst hij
        cases k with
        | none => simp at hi
        | some key =>
          simp only [Option.map_some, Option.some.injEq] at hi
          subst hi
          exact Or.inr ⟨rfl, was, rfl⟩
      · exact Or.inl hi
    · exact Or.inl hi
  | update key reset =>
    simp only [applyOp] at hi
    cases reset with
    | true => simp at hi
    | false => exact Or.inl hi

/-- **A slot's key was named by the operation its setting numbers.** A key a slot holds after `ops` from `s` is
what the slot held in `s`, or the set of that slot naming the key is the operation numbered by the slot's setting:
`ops[hd.setting - s.counter - 1]`, above `s`'s counter. -/
theorem applyAll_slot {i : Slot} {hd : Held} : ∀ (ops : List Op) (s : State), (applyAll s ops).slots i = some hd →
    s.slots i = some hd ∨
      (s.counter < hd.setting ∧ ∃ was, ops[hd.setting - s.counter - 1]? = some (.set i was (some hd.key))) := by
  intro ops
  induction ops with
  | nil => intro s hi; exact Or.inl hi
  | cons op ops ih =>
    intro s hi
    rw [applyAll_cons] at hi
    rcases ih (applyOp s op) hi with h1 | ⟨hlt, was, hw⟩
    · rcases applyOp_slot h1 with h2 | ⟨hset, was, rfl⟩
      · exact Or.inl h2
      · refine Or.inr ⟨by omega, was, ?_⟩
        rw [hset, show s.counter + 1 - s.counter - 1 = 0 by omega]
        rfl
    · rw [applyOp_counter] at hlt hw
      refine Or.inr ⟨by omega, was, ?_⟩
      rw [show hd.setting - s.counter - 1 = (hd.setting - (s.counter + 1) - 1) + 1 by omega]
      simpa using hw

end Owner
