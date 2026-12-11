/-!
# A device key's stateless signatures and their budget

What a device does with a request to sign a digest with its stateless key, and with a record of its storage, over any
digests `D`, with counts as natural numbers. `CodeTx.lean` proves that `device/src/stateless.rs`, as Aeneas translates
it (`Funs.lean`), computes exactly these functions.

The run model below (`Dev`, `Step`) runs them as the device runs them (the loop in `stateless.rs`'s header), with
writes that fail and leave anything behind, power cuts and restarts. `safe`: from a key with no signature given, in
every run, every digest the key signed is one of at most `limit` digests.
-/

namespace Device.Stateless

structure Budget (D : Type) where
  limit : Nat
  count : Nat
  last : Option D
  deriving DecidableEq, Repr

inductive Decision (D : Type) where
  | spent
  | write (d : D)
  | sign
  deriving DecidableEq, Repr

inductive Damage where
  | overBudget
  deriving DecidableEq, Repr

variable {D : Type} [DecidableEq D]

set_option linter.unusedSectionVars false

def Budget.new (limit : Nat) : Budget D := ⟨limit, 0, none⟩

def decide (b : Budget D) (d : D) : Decision D :=
  if b.last = some d then .sign
  else if b.count ≥ b.limit then .spent
  else .write d

def read (b : Budget D) (d : D) : Except Damage (Budget D) :=
  if b.count ≥ b.limit then .error .overBudget
  else .ok { b with count := b.count + 1, last := some d }

/-! ## The run model -/

def readAll (b : Budget D) : List D → Except Damage (Budget D)
  | [] => .ok b
  | d :: ds => match read b d with
    | .ok b' => readAll b' ds
    | .error e => .error e

theorem readAll_append (b : Budget D) (l1 l2 : List D) (b1 : Budget D) (h : readAll b l1 = .ok b1) :
    readAll b (l1 ++ l2) = readAll b1 l2 := by
  induction l1 generalizing b with
  | nil => cases h; rfl
  | cons x xs ih =>
    simp only [readAll, List.cons_append] at h ⊢
    split at h
    · next b' hr => exact ih b' h
    · cases h

theorem readAll_one (b : Budget D) (d : D) : readAll b [d] = read b d := by
  simp only [readAll]
  split <;> simp_all

/-- The device and its key: the budget as set up (`start`), the records in storage (`stored`: append-only), what the
device holds in memory (`mem`), whether a write failed since it started (`stopped`), whether a restart found a record
it refuses (`damaged`), and every digest the key signed (`out`). -/
structure Dev (D : Type) where
  start : Budget D
  stored : List D
  mem : Budget D
  stopped : Bool
  damaged : Bool
  out : List D

def Dev.new (limit : Nat) : Dev D := ⟨Budget.new limit, [], Budget.new limit, false, false, []⟩

/-- A step: `write` (the record `decide` names, completed and read in), `fail` (the write fails and leaves any records
behind; the device stops writing), `restart` (every stored record read again; damaged if `read` refuses one), and
`sign` (`decide` says sign). -/
inductive Step : Dev D → Dev D → Prop
  | write (d : Dev D) (dg r : D) (b' : Budget D) :
      d.damaged = false → d.stopped = false → decide d.mem dg = .write r → read d.mem r = .ok b' →
      Step d { d with stored := d.stored ++ [r], mem := b' }
  | fail (d : Dev D) (dg r : D) (junk : List D) :
      d.damaged = false → d.stopped = false → decide d.mem dg = .write r →
      Step d { d with stored := d.stored ++ junk, stopped := true }
  | restart (d : Dev D) (b' : Budget D) : d.damaged = false → readAll d.start d.stored = .ok b' →
      Step d { d with mem := b', stopped := false }
  | restartDamaged (d : Dev D) (e : Damage) : readAll d.start d.stored = .error e →
      Step d { d with damaged := true }
  | sign (d : Dev D) (dg : D) : d.damaged = false → decide d.mem dg = .sign →
      Step d { d with out := d.out ++ [dg] }

inductive Reach : Dev D → Dev D → Prop
  | refl (d : Dev D) : Reach d d
  | step {d d' d'' : Dev D} : Reach d d' → Step d' d'' → Reach d d''

/-! ## What `decide` and `read` give -/

theorem decide_sign {b : Budget D} {d : D} (h : decide b d = .sign) : b.last = some d := by
  simp only [decide] at h
  split at h
  · assumption
  · split at h <;> cases h

/-- A record `decide` names reads in. -/
theorem write_reads {b : Budget D} {d r : D} (h : decide b d = .write r) :
    r = d ∧ read b r = .ok { b with count := b.count + 1, last := some r } := by
  simp only [decide] at h
  split at h; · cases h
  split at h; · cases h
  cases h
  rename_i h2
  simp [read, h2]

/-- The caller's loop ends: once the record `decide` names is read in, `decide` signs. -/
theorem write_then_sign {b b' : Budget D} {d r : D} (h : decide b d = .write r) (hr : read b r = .ok b') :
    decide b' d = .sign := by
  obtain ⟨rfl, hr'⟩ := write_reads h
  rw [hr'] at hr
  cases hr
  simp [decide]

/-- Reading records from a budget whose count is within its limit: the limit stays, the count grows by one a record and
stays within the limit, and the last digest is one of the records, or was the last before. -/
theorem readAll_count {b b' : Budget D} {l : List D} (h : readAll b l = .ok b') (hb : b.count ≤ b.limit) :
    b'.limit = b.limit ∧ b'.count = b.count + l.length ∧ b'.count ≤ b'.limit ∧
      ∀ x, b'.last = some x → x ∈ l ∨ b.last = some x := by
  induction l generalizing b with
  | nil => cases h; exact ⟨rfl, rfl, hb, fun x hx => Or.inr hx⟩
  | cons y ys ih =>
    simp only [readAll] at h
    split at h
    · next b1 hr =>
      simp only [read] at hr
      split at hr; · cases hr
      cases hr
      rename_i hlt
      obtain ⟨h1, h2, h3, h4⟩ := ih h (by simp only; omega)
      refine ⟨h1, by simp only at h2; simp only [List.length_cons]; omega, h3, fun x hx => ?_⟩
      rcases h4 x hx with hm | hl
      · exact Or.inl (List.mem_cons_of_mem _ hm)
      · simp only [Option.some.injEq] at hl; exact Or.inl (hl ▸ List.mem_cons_self)
    · cases h

/-! ## The invariant -/

/-- The records read in so far (`seen`), at most `limit` of them, hold every digest the key signed. -/
structure Inv (d : Dev D) : Prop where
  start : d.start.count = 0 ∧ d.start.last = none
  seen : ∃ l : List D, l.length ≤ d.start.limit ∧ (∀ x ∈ d.out, x ∈ l) ∧
    (d.damaged = false → ∃ junk, d.stored = l ++ junk ∧ readAll d.start l = .ok d.mem ∧ (d.stopped = false → junk = []))

theorem inv_new (limit : Nat) : Inv (Dev.new limit : Dev D) where
  start := ⟨rfl, rfl⟩
  seen := ⟨[], by simp, by simp [Dev.new], fun _ => ⟨[], rfl, rfl, fun _ => rfl⟩⟩

/-- Reading from the budget as set up: the count is the records read, within the limit, and the last digest is one of
them. -/
theorem readAll_start {d : Dev D} (hs : d.start.count = 0 ∧ d.start.last = none) {l : List D} {b : Budget D}
    (h : readAll d.start l = .ok b) : l.length ≤ d.start.limit ∧ ∀ x, b.last = some x → x ∈ l := by
  obtain ⟨h1, h2, h3, h4⟩ := readAll_count h (by omega)
  refine ⟨by omega, fun x hx => ?_⟩
  rcases h4 x hx with hm | hl
  · exact hm
  · rw [hs.2] at hl; cases hl

theorem step_inv {d d' : Dev D} (hs : Step d d') (hi : Inv d) : Inv d' := by
  obtain ⟨l, hl, hout, hst⟩ := hi.seen
  cases hs with
  | write dg r b' hd hs0 _ hr =>
    obtain ⟨junk, hb, hrl, hj⟩ := hst hd
    have hj := hj hs0
    subst hj
    simp only [List.append_nil] at hb
    have hra : readAll d.start (l ++ [r]) = .ok b' := by rw [readAll_append _ _ _ _ hrl, readAll_one, hr]
    exact ⟨hi.start, l ++ [r], (readAll_start hi.start hra).1,
      fun x hx => List.mem_append_left _ (hout x hx), fun _ => ⟨[], by simp [hb], hra, fun _ => rfl⟩⟩
  | fail dg r junk hd hs0 _ =>
    obtain ⟨junk0, hb, hrl, hj⟩ := hst hd
    have hj := hj hs0
    subst hj
    exact ⟨hi.start, l, hl, hout, fun _ => ⟨junk, by simp [hb], hrl, fun h => by cases h⟩⟩
  | restart b' hd hr =>
    obtain ⟨junk, hb, hrl, _⟩ := hst hd
    exact ⟨hi.start, d.stored, (readAll_start hi.start hr).1,
      fun x hx => by rw [hb]; exact List.mem_append_left _ (hout x hx), fun _ => ⟨[], by simp, hr, fun _ => rfl⟩⟩
  | restartDamaged e _ =>
    exact ⟨hi.start, l, hl, hout, fun h => by cases h⟩
  | sign dg hd h =>
    obtain ⟨junk, hb, hrl, hj⟩ := hst hd
    have hlast := decide_sign h
    have hin := (readAll_start hi.start hrl).2 dg hlast
    refine ⟨hi.start, l, hl, fun x hx => ?_, fun _ => ⟨junk, hb, hrl, hj⟩⟩
    simp only [List.mem_append, List.mem_singleton] at hx
    rcases hx with hx | rfl
    · exact hout x hx
    · exact hin

theorem reach_inv {d d' : Dev D} (hr : Reach d d') (hi : Inv d) : Inv d' := by
  induction hr with
  | refl => exact hi
  | step _ hs ih => exact step_inv hs ih

/-- From a key with no signature given, whose budget is `limit`, in every run: every digest the key signed is one of at
most `limit` digests. -/
theorem safe (limit : Nat) {d : Dev D} (hr : Reach (Dev.new limit) d) :
    ∃ l : List D, l.length ≤ limit ∧ ∀ x ∈ d.out, x ∈ l := by
  have hs : d.start = Budget.new limit := by
    induction hr with
    | refl => rfl
    | step _ hs ih => cases hs <;> exact ih
  obtain ⟨l, hl, hout, _⟩ := (reach_inv hr (inv_new limit)).seen
  exact ⟨l, by rw [hs] at hl; exact hl, hout⟩

end Device.Stateless
