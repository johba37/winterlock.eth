import Owner.Model

/-!
# Properties of the owner's state machine

Every theorem here is about the model in `Owner.Model`, on any world (any answers of the verifiers) and any chain.
None is about a contract's code: `../owner-evm` proves `AdminOwner`'s bytes against this model, and `../joint` joins
that proof to the verifiers'.
-/

namespace Owner

variable {w : World} {e : Env}

/-! ## What one call does -/

/-- An admin call that succeeds carried the admin key's signature of (owner, number, operation), where the number is
the counter's value plus one, and for an update the new key's condition; the new state is the operation applied. -/
theorem step_admin {s s' : State} {op : Op} {sig newSig : Sig}
    (h : step w e s (.admin op sig newSig) = some s') :
    w.verify s.admin (.admin e.owner (s.counter + 1) op) sig = true ∧
      newKeyOk w s (.admin e.owner (s.counter + 1) op) newSig op = true ∧ s' = applyOp s op := by
  simp only [step] at h
  split at h
  · rename_i hc
    exact ⟨hc.1, hc.2, (Option.some.inj h).symm⟩
  · simp at h

/-- An enrolment that succeeds found a key in the slot, and carried that key's signature of the tree for the
slot's setting on this chain; only the tree of this Safe and slot changes. -/
theorem step_enrol {s s' : State} {safe : Nat} {i : Slot} {root height start : Nat} {sig : Sig}
    (h : step w e s (.enrol safe i root height start sig) = some s') :
    ∃ hd, s.slots i = some hd ∧ height ≠ 0 ∧ startOk (s.trees safe i) hd.setting start = true ∧
      w.verify hd.key (.tree e.chain e.owner safe i hd.setting root height start) sig = true ∧
      s' = { s with trees := setTree s.trees safe i ⟨root, hd.setting, start, height⟩ } := by
  simp only [step] at h
  split at h
  · simp at h
  · rename_i hd hslot
    split at h
    · rename_i hc
      exact ⟨hd, hslot, hc.1, hc.2.1, hc.2.2, (Option.some.inj h).symm⟩
    · simp at h

theorem applyOp_trees (s : State) (op : Op) : (applyOp s op).trees = s.trees := by
  cases op <;> rfl

theorem applyOp_counter (s : State) (op : Op) : (applyOp s op).counter = s.counter + 1 := by
  cases op <;> rfl

/-- What a set leaves in a slot: what the slot held before, or a key marked with the operation's number. -/
theorem applyOp_set_slot {s : State} {j : Slot} {was k : Option Key} {i : Slot} {hd : Held}
    (hi : (applyOp s (.set j was k)).slots i = some hd) : s.slots i = some hd ∨ hd.setting = s.counter + 1 := by
  simp only [applyOp] at hi
  split at hi
  · simp only [setSlot] at hi
    split at hi
    · cases k with
      | none => simp at hi
      | some key => simp at hi; subst hi; exact Or.inr rfl
    · exact Or.inl hi
  · exact Or.inl hi

/-! ## Keys -/

/-- Two states with the same admin key, counter and slots. Trees are left out: they belong to one chain. -/
def SameKeys (s t : State) : Prop := s.admin = t.admin ∧ s.counter = t.counter ∧ s.slots = t.slots

theorem SameKeys.refl (s : State) : SameKeys s s := ⟨rfl, rfl, rfl⟩

theorem SameKeys.trans {s t u : State} (h1 : SameKeys s t) (h2 : SameKeys t u) : SameKeys s u :=
  ⟨h1.1.trans h2.1, h1.2.1.trans h2.2.1, h1.2.2.trans h2.2.2⟩

/-- **No device key reaches the admin key.** An enrolment, the only call a device key signs, leaves the admin key,
the counter and every slot as they were. -/
theorem enrol_keeps_keys {s s' : State} {safe : Nat} {i : Slot} {root height start : Nat} {sig : Sig}
    (h : step w e s (.enrol safe i root height start sig) = some s') : SameKeys s' s := by
  obtain ⟨hd, -, -, -, -, rfl⟩ := step_enrol h
  exact ⟨rfl, rfl, rfl⟩

/-- **Only the admin key changes keys.** A call that changes the admin key, the counter or a slot is an admin
operation that carries the current admin key's signature of (owner, number, operation). -/
theorem keys_change_only_by_admin {s s' : State} {c : Call} (h : step w e s c = some s') (hne : ¬ SameKeys s' s) :
    ∃ op sig newSig, c = .admin op sig newSig ∧
      w.verify s.admin (.admin e.owner (s.counter + 1) op) sig = true := by
  cases c with
  | admin op sig newSig => exact ⟨op, sig, newSig, rfl, (step_admin h).1⟩
  | enrol safe i root height start sig => exact absurd (enrol_keeps_keys h) hne

/-- What a set does to the slots: if slot `j` holds the key `was` (`none`: is empty), slot `j` takes the set's key
and every other slot stays; otherwise every slot stays. -/
theorem applyOp_set_slots (s : State) (j : Slot) (was k : Option Key) :
    (applyOp s (.set j was k)).slots =
      if (s.slots j).map Held.key = was then setSlot s.slots j (k.map fun key => ⟨key, s.counter + 1⟩) else s.slots :=
  rfl

/-- **A set changes only the slot it expects.** An admin call that changes what slot `i` holds is either a set of
slot `i` whose signed operation names the key slot `i` held (`none` for an empty slot), or a reset update. So a set
never replaces or removes a key that its signed operation did not name, whatever state the owner is in and whatever
the client believed when it planned the operation. (A reset update empties every slot.) -/
theorem slot_changes_as_expected {s s' : State} {c : Call} {i : Slot} (h : step w e s c = some s')
    (hne : s'.slots i ≠ s.slots i) :
    (∃ k sig newSig, c = .admin (.set i ((s.slots i).map Held.key) k) sig newSig ∧
        w.verify s.admin (.admin e.owner (s.counter + 1) (.set i ((s.slots i).map Held.key) k)) sig = true) ∨
      ∃ key sig newSig, c = .admin (.update key true) sig newSig ∧
        w.verify s.admin (.admin e.owner (s.counter + 1) (.update key true)) sig = true := by
  cases c with
  | enrol safe j root height start sig => exact absurd (by rw [(enrol_keeps_keys h).2.2]) hne
  | admin op sig newSig =>
    obtain ⟨hv, -, rfl⟩ := step_admin h
    cases op with
    | set j was k =>
      rw [applyOp_set_slots] at hne
      by_cases hm : (s.slots j).map Held.key = was
      · rw [ite_eq_left hm] at hne
        by_cases hij : i = j
        · subst hij; subst hm
          exact Or.inl ⟨k, sig, newSig, rfl, hv⟩
        · exact absurd (by simp only [setSlot, ite_eq_right hij]) hne
      · rw [ite_eq_right hm] at hne
        exact absurd rfl hne
    | update key reset =>
      cases reset with
      | true => exact Or.inr ⟨key, sig, newSig, rfl, hv⟩
      | false => exact absurd rfl hne

/-- An update to another admin key carried that key's signature of the same message. -/
theorem new_admin_key_signed {s s' : State} {key : Key} {reset : Bool} {sig newSig : Sig}
    (h : step w e s (.admin (.update key reset) sig newSig) = some s') (hne : key ≠ s.admin) :
    w.verify key (.admin e.owner (s.counter + 1) (.update key reset)) newSig = true := by
  have h2 := (step_admin h).2.1
  simp only [newKeyOk, Bool.or_eq_true, decide_eq_true_eq] at h2
  exact h2.resolve_left hne

/-! ## The counter -/

/-- **Each number applies once, in order.** An admin operation raises the counter by exactly one. It was signed
for the counter's new value (`step_admin`), so it does not apply again. -/
theorem counter_admin {s s' : State} {op : Op} {sig newSig : Sig}
    (h : step w e s (.admin op sig newSig) = some s') : s'.counter = s.counter + 1 := by
  obtain ⟨-, -, rfl⟩ := step_admin h
  exact applyOp_counter s op

theorem counter_le_step {s s' : State} {c : Call} (h : step w e s c = some s') : s.counter ≤ s'.counter := by
  cases c with
  | admin op sig newSig => have := counter_admin h; omega
  | enrol safe i root height start sig => have := (enrol_keeps_keys h).2.1; omega

/-- The counter never goes down. -/
theorem Steps.counter_le {s s' : State} (h : Steps w e s s') : s.counter ≤ s'.counter := by
  induction h with
  | refl => exact Nat.le_refl _
  | tail c _ hstep ih => exact Nat.le_trans ih (counter_le_step hstep)

/-! ## An invariant -/

/-- Every setting in use is a number already given out (from 1 up to the counter), and a stored tree's setting is
not above its slot's. -/
structure Inv (s : State) : Prop where
  slot_pos : ∀ i hd, s.slots i = some hd → 0 < hd.setting
  slot_le : ∀ i hd, s.slots i = some hd → hd.setting ≤ s.counter
  tree_pos : ∀ a i t, s.trees a i = some t → 0 < t.setting
  tree_le_counter : ∀ a i t, s.trees a i = some t → t.setting ≤ s.counter
  tree_le : ∀ a i t hd, s.trees a i = some t → s.slots i = some hd → t.setting ≤ hd.setting

theorem inv_init (k : Key) : Inv (init k) := by
  refine ⟨?_, ?_, ?_, ?_, ?_⟩
  · intro i hd h; simp [init] at h
  · intro i hd h; simp [init] at h
  · intro a i t h; simp [init] at h
  · intro a i t h; simp [init] at h
  · intro a i t hd h; simp [init] at h

theorem inv_step {s s' : State} {c : Call} (hinv : Inv s) (h : step w e s c = some s') : Inv s' := by
  cases c with
  | admin op sig newSig =>
    obtain ⟨-, -, rfl⟩ := step_admin h
    cases op with
    | set j was k =>
      refine ⟨?_, ?_, hinv.tree_pos, ?_, ?_⟩
      · intro i hd hi
        rcases applyOp_set_slot hi with h | h
        · exact hinv.slot_pos i hd h
        · rw [h]; exact Nat.succ_pos _
      · intro i hd hi
        rw [applyOp_counter]
        rcases applyOp_set_slot hi with h | h
        · exact Nat.le_succ_of_le (hinv.slot_le i hd h)
        · rw [h]; exact Nat.le_refl _
      · intro a i t ht
        exact Nat.le_succ_of_le (hinv.tree_le_counter a i t ht)
      · intro a i t hd ht hi
        rw [applyOp_trees] at ht
        rcases applyOp_set_slot hi with h | h
        · exact hinv.tree_le a i t hd ht h
        · rw [h]; exact Nat.le_succ_of_le (hinv.tree_le_counter a i t ht)
    | update key reset =>
      refine ⟨?_, ?_, hinv.tree_pos, ?_, ?_⟩
      · intro i hd hi
        simp only [applyOp] at hi
        cases reset with
        | true => simp at hi
        | false => exact hinv.slot_pos i hd hi
      · intro i hd hi
        simp only [applyOp] at hi ⊢
        cases reset with
        | true => simp at hi
        | false => exact Nat.le_succ_of_le (hinv.slot_le i hd hi)
      · intro a i t ht
        exact Nat.le_succ_of_le (hinv.tree_le_counter a i t ht)
      · intro a i t hd ht hi
        simp only [applyOp] at ht hi
        cases reset with
        | true => simp at hi
        | false => exact hinv.tree_le a i t hd ht hi
  | enrol safe j root height start sig =>
    obtain ⟨hj, hslot, -, -, -, rfl⟩ := step_enrol h
    refine ⟨hinv.slot_pos, hinv.slot_le, ?_, ?_, ?_⟩
    · intro a i t ht
      simp only [setTree] at ht
      split at ht
      · cases ht
        exact hinv.slot_pos j hj hslot
      · exact hinv.tree_pos a i t ht
    · intro a i t ht
      simp only [setTree] at ht
      split at ht
      · cases ht
        exact hinv.slot_le j hj hslot
      · exact hinv.tree_le_counter a i t ht
    · intro a i t hd ht hi
      simp only [setTree] at ht
      split at ht
      · rename_i hc
        cases ht
        obtain ⟨-, rfl⟩ := hc
        rw [hslot] at hi
        cases hi
        exact Nat.le_refl _
      · exact hinv.tree_le a i t hd ht hi

theorem inv_steps {s s' : State} (hinv : Inv s) (hs : Steps w e s s') : Inv s' := by
  induction hs with
  | refl => exact hinv
  | tail c _ hstep ih => exact inv_step ih hstep

/-- The invariant holds in every state a new owner can reach. -/
theorem inv_reachable {k : Key} {s : State} (hs : Steps w e (init k) s) : Inv s :=
  inv_steps (inv_init k) hs

/-! ## What counts for a Safe -/

/-- **The admin key authorizes nothing for a Safe.** The owner's answer depends on the slots and the trees only:
two states that agree on them give the same answer, whatever their admin keys and counters. -/
theorem counts_of_slots_trees {s s' : State} (hs : s.slots = s'.slots) (ht : s.trees = s'.trees) (q : Query) :
    counts w e s q = counts w e s' q := by
  cases q <;> simp [counts, txCounts, messageCounts, hs, ht]

/-- Slot `i` holds a key put there by admin operation `n`. -/
def Holds (s : State) (i : Slot) (n : Nat) : Prop := ∃ hd, s.slots i = some hd ∧ hd.setting = n

/-- A transaction that counts was signed by a one-time key of the slot's tree for this Safe, the tree was enrolled
under the setting the slot holds now, and the key's index is the one that belongs to the transaction's nonce. -/
theorem tx_counts {s : State} {safe : Nat} {i : Slot} {which : Fin 2} {tx : SafeTx} {sig : Sig}
    (h : txCounts w e s safe i which tx sig = true) :
    ∃ t, s.trees safe i = some t ∧ Holds s i t.setting ∧ t.start ≤ tx.nonce ∧
      tx.nonce - t.start < 2 ^ (t.height - 1) ∧
      w.wots t.root e.chain e.owner safe i t.setting t.start ((tx.nonce - t.start) * 2 + which.val) tx sig
        = true := by
  unfold txCounts at h
  split at h
  · rename_i hd t hslot htree
    simp only [Bool.and_eq_true, decide_eq_true_eq] at h
    exact ⟨t, htree, ⟨hd, hslot, h.1.1.symm⟩, h.1.2.1, h.1.2.2, h.2⟩
  · simp at h

/-- A message that counts was signed by the key the slot holds now, for the setting the slot holds now. -/
theorem message_counts {s : State} {safe : Nat} {i : Slot} {hash : Nat} {sig : Sig}
    (h : messageCounts w e s safe i hash sig = true) :
    ∃ hd, s.slots i = some hd ∧ w.verify hd.key (.message e.chain e.owner safe i hd.setting hash) sig = true := by
  unfold messageCounts at h
  split at h
  · rename_i hd hslot
    exact ⟨hd, hslot, h⟩
  · simp at h

/-! ## Clearing is final -/

theorem not_holds_step {s s' : State} {c : Call} {i : Slot} {n : Nat} (h : step w e s c = some s')
    (hn : n ≤ s.counter) (hnot : ¬ Holds s i n) : ¬ Holds s' i n := by
  cases c with
  | admin op sig newSig =>
    obtain ⟨-, -, rfl⟩ := step_admin h
    rintro ⟨hd, hi, rfl⟩
    cases op with
    | set j was k =>
      rcases applyOp_set_slot hi with h | h
      · exact hnot ⟨hd, h, rfl⟩
      · rw [h] at hn; exact Nat.not_succ_le_self _ hn
    | update key reset =>
      simp only [applyOp] at hi
      cases reset with
      | true => simp at hi
      | false => exact hnot ⟨hd, hi, rfl⟩
  | enrol safe j root height start sig =>
    have hk := (enrol_keeps_keys h).2.2
    rintro ⟨hd, hi, rfl⟩
    rw [hk] at hi
    exact hnot ⟨hd, hi, rfl⟩

/-- A setting whose number is used up and which slot `i` does not hold is never held by slot `i` again. -/
theorem cleared_stays_cleared {s s' : State} {i : Slot} {n : Nat} (hs : Steps w e s s') (hn : n ≤ s.counter)
    (hnot : ¬ Holds s i n) : ¬ Holds s' i n := by
  induction hs with
  | refl => exact hnot
  | tail c hst hstep ih => exact not_holds_step hstep (Nat.le_trans hn hst.counter_le) ih

/-- **Clearing is final.** If slot `i` held setting `n` in some state, and no longer holds it in a later state,
it never holds it again. -/
theorem left_setting_never_returns {s0 s1 s2 : State} {i : Slot} {n : Nat} (hinv : Inv s0) (hheld : Holds s0 i n)
    (h01 : Steps w e s0 s1) (hgone : ¬ Holds s1 i n) (h12 : Steps w e s1 s2) : ¬ Holds s2 i n := by
  obtain ⟨hd, hi, rfl⟩ := hheld
  exact cleared_stays_cleared h12 (Nat.le_trans (hinv.slot_le i hd hi) h01.counter_le) hgone

/-- So no transaction counts through a tree of a setting the slot has left... -/
theorem tx_of_left_setting {s : State} {safe : Nat} {i : Slot} {which : Fin 2} {tx : SafeTx} {sig : Sig} {t : Tree}
    (ht : s.trees safe i = some t) (hnot : ¬ Holds s i t.setting) : txCounts w e s safe i which tx sig = false := by
  cases hc : txCounts w e s safe i which tx sig with
  | false => rfl
  | true =>
    obtain ⟨t', ht', hholds, -⟩ := tx_counts hc
    rw [ht] at ht'
    cases ht'
    exact absurd hholds hnot

/-- ...and no message counts that a key signed for a setting the slot has left. -/
theorem message_of_left_setting {s : State} {safe : Nat} {i : Slot} {hash : Nat} {sig : Sig}
    (h : messageCounts w e s safe i hash sig = true) :
    ∃ n, Holds s i n ∧ ∃ key, w.verify key (.message e.chain e.owner safe i n hash) sig = true := by
  obtain ⟨hd, hslot, hv⟩ := message_counts h
  exact ⟨hd.setting, ⟨hd, hslot, rfl⟩, hd.key, hv⟩

/-! ## A reset ends every device -/

theorem slots_step {s s' : State} {c : Call} {i : Slot} {hd : Held} (h : step w e s c = some s')
    (hi : s'.slots i = some hd) : s.slots i = some hd ∨ hd.setting = s.counter + 1 := by
  cases c with
  | admin op sig newSig =>
    obtain ⟨-, -, rfl⟩ := step_admin h
    cases op with
    | set j was k => exact applyOp_set_slot hi
    | update key reset =>
      simp only [applyOp] at hi
      cases reset with
      | true => simp at hi
      | false => exact Or.inl hi
  | enrol safe j root height start sig =>
    have hk := (enrol_keeps_keys h).2.2
    rw [hk] at hi
    exact Or.inl hi

/-- What a slot holds later, it held before, or it was put there by an operation numbered above the earlier
counter. -/
theorem slots_later {s s' : State} (hs : Steps w e s s') :
    ∀ (i : Slot) (hd : Held), s'.slots i = some hd → s.slots i = some hd ∨ s.counter < hd.setting := by
  induction hs with
  | refl => exact fun i hd hi => Or.inl hi
  | tail c hst hstep ih =>
    intro i hd hi
    cases slots_step hstep hi with
    | inl hprev => exact ih i hd hprev
    | inr heq => exact Or.inr (by have := hst.counter_le; omega)

/-- **A reset ends every device.** After a reset update, every key a slot ever holds was put there by a later
operation: its setting is above the reset's number, the old counter plus one. With `tx_counts` and `message_counts`, everything that counts
for a Safe after a reset was signed under a setting made after it. -/
theorem reset_ends_devices {s s1 s' : State} {key : Key} {sig newSig : Sig}
    (h : step w e s (.admin (.update key true) sig newSig) = some s1) (hs : Steps w e s1 s')
    {i : Slot} {hd : Held} (hi : s'.slots i = some hd) : s.counter + 1 < hd.setting := by
  obtain ⟨-, -, rfl⟩ := step_admin h
  cases slots_later hs i hd hi with
  | inl hprev => simp [applyOp] at hprev
  | inr hlt => simpa [applyOp] using hlt

/-! ## One-time keys stay one-time -/

/-- Within a tree, a one-time key's index belongs to one Safe nonce and one of that nonce's two keys. -/
theorem key_index_inj {start n1 n2 : Nat} {w1 w2 : Fin 2} (h1 : start ≤ n1) (h2 : start ≤ n2)
    (h : (n1 - start) * 2 + w1.val = (n2 - start) * 2 + w2.val) : n1 = n2 ∧ w1 = w2 := by
  have := w1.isLt
  have := w2.isLt
  exact ⟨by omega, Fin.ext (by omega)⟩

/-- `t.Before t'`: `t'` has a later setting, or the same setting and a later first nonce. -/
def Tree.Before (t t' : Tree) : Prop := t.setting < t'.setting ∨ (t.setting = t'.setting ∧ t.start < t'.start)

theorem Tree.Before.trans {a b c : Tree} (h1 : a.Before b) (h2 : b.Before c) : a.Before c := by
  unfold Tree.Before at *
  omega

/-- Two trees in this order differ in setting or first nonce, the two fields of a tree's seed that change within
one chain, owner, Safe and slot. -/
theorem Tree.Before.seed_ne {t t' : Tree} (h : t.Before t') : ¬ (t.setting = t'.setting ∧ t.start = t'.start) := by
  unfold Tree.Before at h
  omega

/-- An enrolment replaces the Safe's tree for the slot by a later one. -/
theorem enrol_grows {s s' : State} {safe : Nat} {i : Slot} {root height start : Nat} {sig : Sig} (hinv : Inv s)
    (h : step w e s (.enrol safe i root height start sig) = some s') :
    ∃ t', s'.trees safe i = some t' ∧ ∀ t, s.trees safe i = some t → t.Before t' := by
  obtain ⟨hd, hslot, -, hstart, -, rfl⟩ := step_enrol h
  refine ⟨⟨root, hd.setting, start, height⟩, by simp [setTree], ?_⟩
  intro t ht
  have hle := hinv.tree_le safe i t hd ht hslot
  rw [ht] at hstart
  simp only [startOk, decide_eq_true_eq] at hstart
  unfold Tree.Before
  simp only
  omega

theorem trees_step {s s' : State} {c : Call} {a : Nat} {i : Slot} {t : Tree} (hinv : Inv s)
    (h : step w e s c = some s') (ht : s.trees a i = some t) :
    ∃ t', s'.trees a i = some t' ∧ (t' = t ∨ t.Before t') := by
  cases c with
  | admin op sig newSig =>
    obtain ⟨-, -, rfl⟩ := step_admin h
    exact ⟨t, by rw [applyOp_trees]; exact ht, Or.inl rfl⟩
  | enrol safe j root height start sig =>
    by_cases hc : a = safe ∧ i = j
    · obtain ⟨rfl, rfl⟩ := hc
      obtain ⟨t', ht', hb⟩ := enrol_grows hinv h
      exact ⟨t', ht', Or.inr (hb t ht)⟩
    · obtain ⟨hd, -, -, -, -, rfl⟩ := step_enrol h
      exact ⟨t, by simp [setTree, hc, ht], Or.inl rfl⟩

/-- A Safe's tree for a slot is never removed, and whatever replaces it is later in the order. -/
theorem trees_later {s s' : State} {a : Nat} {i : Slot} (hinv : Inv s) (hs : Steps w e s s') :
    ∀ t, s.trees a i = some t → ∃ t', s'.trees a i = some t' ∧ (t' = t ∨ t.Before t') := by
  induction hs with
  | refl => exact fun t ht => ⟨t, ht, Or.inl rfl⟩
  | tail c hst hstep ih =>
    intro t ht
    obtain ⟨t1, ht1, h1⟩ := ih t ht
    obtain ⟨t2, ht2, h2⟩ := trees_step (inv_steps hinv hst) hstep ht1
    refine ⟨t2, ht2, ?_⟩
    cases h1 with
    | inl heq =>
      subst heq
      exact h2
    | inr hb =>
      cases h2 with
      | inl heq => subst heq; exact Or.inr hb
      | inr hb2 => exact Or.inr (hb.trans hb2)

/-- **No tree seed is used twice.** Two enrolments for the same Safe and slot, at different moments, store trees
that differ in setting or first nonce. A tree's seed names the chain, the owner, the Safe, the slot, the setting and
the first nonce, so no two enrolled trees share a seed. -/
theorem seed_never_reused {s s1 s2 s3 : State} {a : Nat} {i : Slot} {r1 h1 st1 r2 h2 st2 : Nat} {sig1 sig2 : Sig}
    (hinv : Inv s) (e1 : step w e s (.enrol a i r1 h1 st1 sig1) = some s1) (hs : Steps w e s1 s2)
    (e2 : step w e s2 (.enrol a i r2 h2 st2 sig2) = some s3) :
    ∃ t1 t3, s1.trees a i = some t1 ∧ s3.trees a i = some t3 ∧
      ¬ (t1.setting = t3.setting ∧ t1.start = t3.start) := by
  have hinv1 := inv_step hinv e1
  obtain ⟨t1, ht1, -⟩ := enrol_grows hinv e1
  obtain ⟨t2, ht2, h12⟩ := trees_later hinv1 hs t1 ht1
  obtain ⟨t3, ht3, h23⟩ := enrol_grows (inv_steps hinv1 hs) e2
  refine ⟨t1, t3, ht1, ht3, ?_⟩
  have hb : t1.Before t3 := by
    cases h12 with
    | inl heq => subst heq; exact h23 _ ht2
    | inr hb => exact hb.trans (h23 t2 ht2)
  exact hb.seed_ne

/-! ## Who enrolled a tree -/

/-- In `s`, every tree of a Safe whose setting its slot still holds was enrolled with a signature by the key the
slot holds. -/
def EnrolledBySlot (w : World) (e : Env) (s : State) : Prop :=
  ∀ a i t hd, s.trees a i = some t → s.slots i = some hd → hd.setting = t.setting →
    ∃ sig, w.verify hd.key (.tree e.chain e.owner a i t.setting t.root t.height t.start) sig = true

theorem enrolledBySlot_step {s s' : State} {c : Call} (hinv : Inv s) (h : EnrolledBySlot w e s)
    (hs : step w e s c = some s') : EnrolledBySlot w e s' := by
  intro a i t hd ht hi hset
  cases c with
  | admin op sig newSig =>
    rcases slots_step hs hi with hprev | hnew
    · obtain ⟨-, -, rfl⟩ := step_admin hs
      rw [applyOp_trees] at ht
      exact h a i t hd ht hprev hset
    · obtain ⟨-, -, rfl⟩ := step_admin hs
      rw [applyOp_trees] at ht
      have := hinv.tree_le_counter a i t ht
      omega
  | enrol safe j root height start sig =>
    obtain ⟨hd0, hslot0, -, -, hver, rfl⟩ := step_enrol hs
    simp only [setTree] at ht hi
    by_cases hc : a = safe ∧ i = j
    · obtain ⟨rfl, rfl⟩ := hc
      simp only [and_self, ite_true, Option.some.injEq] at ht
      subst ht
      rw [hslot0, Option.some.injEq] at hi
      subst hi
      exact ⟨sig, hver⟩
    · simp only [hc, ite_false] at ht
      exact h a i t hd ht hi hset

/-- **A slot's key enrolled every tree of its setting.** In every state a new owner reaches, a Safe's tree whose
setting the slot still holds was enrolled with a signature by the key the slot holds now, of the tree's fields on
this chain for this owner. -/
theorem enrolledBySlot_reachable {k : Key} {s : State} (hs : Steps w e (init k) s) : EnrolledBySlot w e s := by
  induction hs with
  | refl => intro a i t hd ht; simp [init] at ht
  | tail c hst hstep ih => exact enrolledBySlot_step (inv_reachable hst) ih hstep

/-- **A transaction that counts went through a tree the slot's key enrolled**, in a state a new owner reaches: the
Safe's tree for the slot has the slot's setting, the slot's key signed the tree's enrolment, the tree covers the
transaction's nonce, and the one-time verifier accepts the signature for the key that belongs to the nonce. -/
theorem tx_counts_enrolled {k : Key} {s : State} (hs : Steps w e (init k) s) {safe : Nat} {i : Slot}
    {which : Fin 2} {tx : SafeTx} {sig : Sig} (h : txCounts w e s safe i which tx sig = true) :
    ∃ t hd, s.trees safe i = some t ∧ s.slots i = some hd ∧ hd.setting = t.setting ∧
      (∃ esig, w.verify hd.key (.tree e.chain e.owner safe i t.setting t.root t.height t.start) esig = true) ∧
      t.start ≤ tx.nonce ∧ tx.nonce - t.start < 2 ^ (t.height - 1) ∧
      w.wots t.root e.chain e.owner safe i t.setting t.start ((tx.nonce - t.start) * 2 + which.val) tx sig
        = true := by
  obtain ⟨t, ht, ⟨hd, hi, hset⟩, hst, hlt, hw⟩ := tx_counts h
  exact ⟨t, hd, ht, hi, hset, enrolledBySlot_reachable hs safe i t hd ht hi hset, hst, hlt, hw⟩

/-- A call does the same on two environments with the same chain and owner: Safe approvals play no part in a
step. -/
theorem step_env {e' : Env} (hc : e.chain = e'.chain) (ho : e.owner = e'.owner) (s : State) (c : Call) :
    step w e s c = step w e' s c := by
  obtain ⟨c1, o1, a1⟩ := e
  obtain ⟨c2, o2, a2⟩ := e'
  simp only at hc ho
  subst hc ho
  cases c <;> rfl

theorem Steps.env {e' : Env} (hc : e.chain = e'.chain) (ho : e.owner = e'.owner) {s s' : State}
    (h : Steps w e s s') : Steps w e' s s' := by
  induction h with
  | refl => exact .refl _
  | tail c _ hstep ih => exact .tail c ih (by rw [← step_env hc ho]; exact hstep)

/-! ## The same operations give the same keys on every chain -/

theorem newKeyOk_congr {s t : State} (ha : s.admin = t.admin) (m : Signed) (newSig : Sig) (op : Op) :
    newKeyOk w s m newSig op = newKeyOk w t m newSig op := by
  cases op <;> simp [newKeyOk, ha]

theorem applyOp_sameKeys {s t : State} (hk : SameKeys s t) (op : Op) : SameKeys (applyOp s op) (applyOp t op) := by
  obtain ⟨ha, hc, hsl⟩ := hk
  cases op <;> simp [SameKeys, applyOp, ha, hc, hsl]

/-- An admin call that succeeds on one chain succeeds on any chain where the owner has the same address and the
same keys, and leaves the same keys there. The chain plays no part. -/
theorem admin_any_chain {e' : Env} {s t s' : State} {op : Op} {sig newSig : Sig} (ho : e.owner = e'.owner)
    (hk : SameKeys s t) (h : step w e s (.admin op sig newSig) = some s') :
    ∃ t', step w e' t (.admin op sig newSig) = some t' ∧ SameKeys s' t' := by
  obtain ⟨hv, hn, rfl⟩ := step_admin h
  refine ⟨applyOp t op, ?_, applyOp_sameKeys hk op⟩
  obtain ⟨ha, hc, -⟩ := hk
  rw [newKeyOk_congr ha] at hn
  rw [ha, hc, ho] at hv
  rw [hc, ho] at hn
  simp [step, hv, hn]

/-- Whether a call is an admin operation. -/
def Call.isAdmin : Call → Bool
  | .admin .. => true
  | .enrol .. => false

/-- **Same operations, same keys.** Take any calls that succeeded on one chain. On another chain where the owner
has the same address and started with the same keys, the admin operations among them succeed in the same order,
with the same signatures, and end with the same admin key, counter and slots. -/
theorem replay {e' : Env} (ho : e.owner = e'.owner) :
    ∀ (cs : List Call) (s t s' : State), SameKeys s t → run w e s cs = some s' →
      ∃ t', run w e' t (cs.filter Call.isAdmin) = some t' ∧ SameKeys s' t' := by
  intro cs
  induction cs with
  | nil =>
    intro s t s' hk h
    simp only [run] at h
    cases h
    exact ⟨t, rfl, hk⟩
  | cons c cs ih =>
    intro s t s' hk h
    simp only [run] at h
    split at h
    · simp at h
    · rename_i u hu
      cases c with
      | admin op sig newSig =>
        obtain ⟨t1, ht1, hk1⟩ := admin_any_chain ho hk hu
        obtain ⟨t', ht', hk'⟩ := ih u t1 s' hk1 h
        refine ⟨t', ?_, hk'⟩
        simp only [List.filter, Call.isAdmin, run, ht1]
        exact ht'
      | enrol safe i root height start sig =>
        obtain ⟨t', ht', hk'⟩ := ih u t s' ((enrol_keeps_keys hu).trans hk) h
        refine ⟨t', ?_, hk'⟩
        simp only [List.filter, Call.isAdmin]
        exact ht'

/-- A new chain: the admin operations of any run of a new owner replay on a new owner with the same first admin
key and the same address. -/
theorem replay_new_chain {e' : Env} (ho : e.owner = e'.owner) {k : Key} {cs : List Call} {s' : State}
    (h : run w e (init k) cs = some s') :
    ∃ t', run w e' (init k) (cs.filter Call.isAdmin) = some t' ∧ SameKeys s' t' :=
  replay ho cs (init k) (init k) s' (SameKeys.refl _) h

end Owner
