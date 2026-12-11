import Device.Spec

/-!
# What the rules keep over a device's life

`Spec.lean` decides one request and reads one record. Here they run as the device runs them (`device/src/admin.rs`,
the loop in its header), with everything that can happen between: writes that fail and leave anything behind, power
cuts, restarts that read the storage again, the move to new words, finishing or abandoning it.

The device (`Dev`): the generation it runs (`start`, the state its records are read from; `stored`, the records in
its storage), what it holds in memory (`mem`), whether a write failed since it started (`stopped`: it writes nothing
more until a restart), whether a restart found a record it refuses (`damaged`: it signs nothing more), the new words
it made and holds (`made`), and every signature that left it (`out`). `used` is every key it has held, kept for the
statement only.

A step (`Step`):
- `newWords`: it makes new words whose key it has never held (fresh randomness); `dropWords`: it drops them.
- `write`: `decide` names a record; the write completes and is read back; `read` takes it.
- `fail`: `decide` names a record; the write fails, and leaves any records at all behind it (`junk`: a torn record, a
  header without its body, garbage that reads as records); the device stops writing.
- `restart`: it reads every stored record again from the generation's start: what it wrote, then whatever failed
  writes left. If `read` refuses one, the device is damaged.
- `signOp`, `signNewKey`, `signMove`: `decide` says sign; the current key signs the digest, and for a move the new
  key does too, if the device holds it.
- `switch`: `decide` says switch (Finish); the device starts the new key's generation, whose records are
  `switched`, and drops its copy of the old key. The new generation is taken to be written whole or not at all: the
  storage's commit, not modelled here.

Proved (`safe`): from a device just set up, in every run, every key signs at most one digest per number, and every
signature is for one owner: what formal/owner takes as given of the admin key, for this device's signatures. It
holds for one setup: words recovered on another device, or after an erase, start an empty log.
-/

namespace Device

variable {O D K : Type} [DecidableEq O] [DecidableEq D] [DecidableEq K]

set_option linter.unusedSectionVars false

/-- Reads records in order. -/
def readAll (s : St O D K) : List (Rec O D K) → Except Damage (St O D K)
  | [] => .ok s
  | r :: rs => match read s r with
    | .ok s' => readAll s' rs
    | .error e => .error e

theorem readAll_append (s : St O D K) (l1 l2 : List (Rec O D K)) (s1 : St O D K) (h : readAll s l1 = .ok s1) :
    readAll s (l1 ++ l2) = readAll s1 l2 := by
  induction l1 generalizing s with
  | nil => cases h; rfl
  | cons r rs ih =>
    simp only [readAll, List.cons_append] at h ⊢
    split at h
    · next s' hr => exact ih s' h
    · cases h

/-- A signature that left the device. -/
structure Sig (O D K : Type) where
  key : K
  owner : O
  number : Nat
  digest : D
  deriving DecidableEq, Repr

structure Dev (O D K : Type) where
  start : St O D K
  stored : List (Rec O D K)
  mem : St O D K
  stopped : Bool
  damaged : Bool
  made : Option K
  used : List K
  out : List (Sig O D K)

/-- A device just set up with `key`, whose own owner is `owner`. -/
def Dev.new (key : K) (owner : O) : Dev O D K :=
  ⟨St.new key owner, [], St.new key owner, false, false, none, [key], []⟩

inductive Step : Dev O D K → Dev O D K → Prop
  | newWords (d : Dev O D K) (k : K) : d.damaged = false → k ∉ d.used →
      Step d { d with made := some k, used := k :: d.used }
  | dropWords (d : Dev O D K) : Step d { d with made := none }
  | write (d : Dev O D K) (a : Ask O D K) (r : Rec O D K) (s' : St O D K) :
      d.damaged = false → d.stopped = false → decide d.mem a = .write r → read d.mem r = .ok s' →
      Step d { d with stored := d.stored ++ [r], mem := s' }
  | fail (d : Dev O D K) (a : Ask O D K) (r : Rec O D K) (junk : List (Rec O D K)) :
      d.damaged = false → d.stopped = false → decide d.mem a = .write r →
      Step d { d with stored := d.stored ++ junk, stopped := true }
  | restart (d : Dev O D K) (s' : St O D K) : d.damaged = false → readAll d.start d.stored = .ok s' →
      Step d { d with mem := s', stopped := false }
  | restartDamaged (d : Dev O D K) (e : Damage) : readAll d.start d.stored = .error e →
      Step d { d with damaged := true }
  | signOp (d : Dev O D K) (o : O) (n : Nat) (dg : D) : d.damaged = false → decide d.mem (.op o n dg) = .sign →
      Step d { d with out := d.out ++ [⟨d.mem.key, o, n, dg⟩] }
  | signNewKey (d : Dev O D K) (o : O) (n : Nat) (dg : D) : d.damaged = false →
      decide d.mem (.asNewKey o n dg) = .sign →
      Step d { d with out := d.out ++ [⟨d.mem.key, o, n, dg⟩] }
  | signMove (d : Dev O D K) (o : O) (n : Nat) (dg : D) (k : K) : d.damaged = false →
      decide d.mem (.move o n dg k) = .sign → d.made = some k →
      Step d { d with out := d.out ++ [⟨d.mem.key, o, n, dg⟩, ⟨k, o, n, dg⟩] }
  | switch (d : Dev O D K) (n : Nat) (k : K) (m : Move D K) (o' : O) (s' : St O D K) :
      d.damaged = false → d.stopped = false → decide d.mem (.finish n k) = .switch m → d.made = some m.key →
      readAll (St.new m.key o') (switched d.mem.owner m) = .ok s' →
      Step d { d with start := St.new m.key o', stored := switched d.mem.owner m, mem := s', stopped := false,
                      made := none }

inductive Reach : Dev O D K → Dev O D K → Prop
  | refl (d : Dev O D K) : Reach d d
  | step {d d' d'' : Dev O D K} : Reach d d' → Step d' d'' → Reach d d''

/-! ## The lookup -/

theorem signed_append_some (l m : List (Nat × D)) (n : Nat) (x : D) (h : signed l n = some x) :
    signed (l ++ m) n = some x := by
  induction l with
  | nil => simp [signed] at h
  | cons p ps ih =>
    obtain ⟨a, b⟩ := p
    simp only [signed, List.cons_append] at h ⊢
    split at h
    · simp_all
    · simp_all

theorem signed_append_none (l : List (Nat × D)) (n : Nat) (x : D) (h : signed l n = none) :
    signed (l ++ [(n, x)]) n = some x := by
  induction l with
  | nil => simp [signed]
  | cons p ps ih =>
    obtain ⟨a, b⟩ := p
    simp only [signed, List.cons_append] at h ⊢
    split at h
    · cases h
    · simp_all

theorem ne_nil_of_signed {l : List (Nat × D)} {n : Nat} {x : D} (h : signed l n = some x) : l ≠ [] := by
  rintro rfl; simp [signed] at h

/-! ## What `decide` and `read` give -/

/-- A pending move is in the log and named among the moved keys, and isn't to the device's own key. -/
def Good (s : St O D K) : Prop :=
  ∀ m, s.moving = some m → m.key ∈ s.moved ∧ m.key ≠ s.key ∧ signed s.ops m.number = some m.digest

theorem good_new (k : K) (o : O) : Good (St.new k o : St O D K) := by
  intro m h; simp [St.new] at h

theorem byNumber_sign {ops : List (Nat × D)} {n : Nat} {d : D} (h : (byNumber ops n d : Decision O D K) = .sign) :
    signed ops n = some d := by
  unfold byNumber at h
  split at h
  · next d' hd => split at h <;> simp_all
  · cases h

theorem decide_op_sign {s : St O D K} {o : O} {n : Nat} {d : D} (h : decide s (.op o n d) = .sign) :
    o = s.owner ∧ signed s.ops n = some d := by
  simp only [decide] at h
  split at h
  · cases h
  · split at h
    · cases h
    · exact ⟨by simpa using ‹¬o ≠ s.owner›, byNumber_sign h⟩

theorem decide_newKey_sign {s : St O D K} {o : O} {n : Nat} {d : D} (h : decide s (.asNewKey o n d) = .sign) :
    o = s.owner ∧ signed s.ops n = some d := by
  simp only [decide] at h
  split at h
  · cases h
  · split at h
    · split at h
      · cases h
      · split at h <;> cases h
    · split at h
      · cases h
      · rename_i hn
        exact ⟨Classical.byContradiction fun hc => hn (Or.inl hc), byNumber_sign h⟩

theorem decide_move_sign {s : St O D K} {o : O} {n : Nat} {d : D} {k : K} (h : decide s (.move o n d k) = .sign) :
    s.moving = some ⟨n, d, k⟩ ∧ o = s.owner := by
  simp only [decide] at h
  split at h
  · next m hm =>
    split at h
    · next hc =>
      obtain ⟨h1, h2, h3, h4⟩ := hc
      subst h2 h3 h4
      exact ⟨hm, h1⟩
    · cases h
  · split at h
    · cases h
    · split at h
      · cases h
      · split at h <;> cases h

theorem decide_finish_switch {s : St O D K} {n : Nat} {k : K} {m : Move D K} (h : decide s (.finish n k) = .switch m) :
    s.moving = some m := by
  simp only [decide] at h
  split at h
  · next m' hm => split at h <;> simp_all
  · split at h <;> cases h

/-- What a record read in changes, for the properties below. -/
theorem read_ok {s s' : St O D K} {r : Rec O D K} (h : read s r = .ok s') :
    s'.key = s.key ∧ (∀ n x, signed s.ops n = some x → signed s'.ops n = some x) ∧
    (s.ops ≠ [] → s'.ops ≠ [] ∧ s'.owner = s.owner) ∧ (∀ k, k ∈ s.moved → k ∈ s'.moved) := by
  cases r with
  | op n d =>
    simp only [read] at h
    split at h; · cases h
    split at h; · cases h
    cases h
    refine ⟨rfl, fun n x hx => signed_append_some _ _ _ _ hx, fun _ => ⟨by simp, rfl⟩, fun _ hk => hk⟩
  | adopt o n =>
    simp only [read] at h
    split at h; · cases h
    split at h; · cases h
    cases h
    refine ⟨rfl, fun n x hx => hx, fun hne => absurd (by simpa using ‹¬s.ops ≠ []›) hne, fun _ hk => hk⟩
  | move n d k =>
    simp only [read] at h
    split at h; · cases h
    split at h; · cases h
    split at h; · cases h
    cases h
    refine ⟨rfl, fun n x hx => signed_append_some _ _ _ _ hx, fun _ => ⟨by simp, rfl⟩, fun _ hk => by simp [hk]⟩
  | abandon =>
    simp only [read] at h
    split at h; · cases h
    cases h
    exact ⟨rfl, fun _ _ hx => hx, fun hne => ⟨hne, rfl⟩, fun _ hk => hk⟩

theorem read_good {s s' : St O D K} {r : Rec O D K} (hg : Good s) (h : read s r = .ok s') : Good s' := by
  cases r with
  | op n d =>
    simp only [read] at h
    split at h; · cases h
    split at h; · cases h
    cases h
    intro m hm
    simp_all
  | adopt o n =>
    simp only [read] at h
    split at h; · cases h
    split at h; · cases h
    cases h
    intro m hm
    obtain ⟨h1, h2, h3⟩ := hg m hm
    exact absurd (by simpa using ‹¬s.ops ≠ []›) (ne_nil_of_signed h3)
  | move n d k =>
    simp only [read] at h
    split at h; · cases h
    split at h; · cases h
    split at h; · cases h
    next hk hn =>
    cases h
    intro m hm
    simp only [Option.some.injEq] at hm
    subst hm
    simp only [not_or] at hk
    refine ⟨by simp, hk.1, signed_append_none _ _ _ (by simpa using hn)⟩
  | abandon =>
    simp only [read] at h
    split at h; · cases h
    cases h
    intro m hm; cases hm

/-! ## The caller's loop -/

/-- A record `decide` names reads without a refusal: the read after the device's own write never finds damage. -/
theorem write_reads {s : St O D K} {a : Ask O D K} {r : Rec O D K} (h : decide s a = .write r) :
    ∃ s', read s r = .ok s' := by
  cases a with
  | op o n d =>
    simp only [decide] at h
    split at h; · cases h
    split at h; · cases h
    next hm _ =>
    unfold byNumber at h
    split at h
    · split at h <;> cases h
    · next hn => cases h; simp_all [read]
  | asNewKey o n d =>
    simp only [decide] at h
    split at h; · cases h
    next hm =>
    split at h
    · next ha =>
      split at h; · cases h
      split at h; · cases h
      next hops => cases h; simp_all [read]
    · split at h; · cases h
      unfold byNumber at h
      split at h
      · split at h <;> cases h
      · next hn => cases h; simp_all [read]
  | move o n d k =>
    simp only [decide] at h
    split at h
    · split at h <;> cases h
    · next hm =>
      split at h; · cases h
      split at h; · cases h
      next hk =>
      split at h; · cases h
      next hn => cases h; simp_all [read]
  | finish n k =>
    simp only [decide] at h
    split at h
    · split at h <;> cases h
    · split at h <;> cases h
  | abandon n =>
    simp only [decide] at h
    split at h
    · next m hm =>
      split at h
      · cases h; simp [read, hm]
      · cases h
    · cases h

/-- The caller's loop ends: after at most two writes, `decide` names no more. -/
theorem writes_end {s s1 s2 : St O D K} {a : Ask O D K} {r1 r2 r3 : Rec O D K}
    (h1 : decide s a = .write r1) (hr1 : read s r1 = .ok s1) (h2 : decide s1 a = .write r2)
    (hr2 : read s1 r2 = .ok s2) : decide s2 a ≠ .write r3 := by
  intro h3
  have hw1 := write_reads h1
  cases a with
  | op o n d =>
    simp only [decide] at h1 h2
    split at h1; · cases h1
    split at h1; · cases h1
    unfold byNumber at h1
    split at h1
    · split at h1 <;> cases h1
    · next hm ho _ hn =>
      cases h1
      have hs1 : s1 = { s with ops := s.ops ++ [(n, d)] } := by
        simp only [read, hn, Option.isSome_none] at hr1; simp_all
      subst hs1
      simp_all [byNumber, signed_append_none]
  | asNewKey o n d =>
    simp only [decide] at h1 h2 h3
    split at h1; · cases h1
    next hm =>
    split at h1
    · next ha =>
      split at h1; · cases h1
      split at h1; · cases h1
      next ho hops =>
      cases h1
      have hs1 : s1 = { s with owner := o, adopted := some n } := by
        simp only [read, ha, Option.isSome_none] at hr1; simp_all
      subst hs1
      have hops' : s.ops = [] := by simpa using hops
      simp only [hm, hops', Bool.false_eq_true, ite_false, byNumber, signed] at h2
      simp at h2
      subst h2
      have hs2 : s2 = { s with owner := o, adopted := some n, ops := [(n, d)] } := by
        simp only [read, hops', signed] at hr2; simp_all
      subst hs2
      simp_all [byNumber, signed]
    · split at h1; · cases h1
      unfold byNumber at h1
      split at h1
      · split at h1 <;> cases h1
      · next hn =>
        cases h1
        have hs1 : s1 = { s with ops := s.ops ++ [(n, d)] } := by
          simp only [read, hn, Option.isSome_none] at hr1; simp_all
        subst hs1
        simp_all [byNumber, signed_append_none]
  | move o n d k =>
    simp only [decide] at h1 h2
    split at h1
    · split at h1 <;> cases h1
    · next hm =>
      split at h1; · cases h1
      split at h1; · cases h1
      split at h1; · cases h1
      next ho hk hn =>
      cases h1
      have hs1 : s1 = { s with ops := s.ops ++ [(n, d)], moving := some ⟨n, d, k⟩, moved := s.moved ++ [k] } := by
        simp only [read, hm, hn, Option.isSome_none] at hr1; simp_all
      subst hs1
      simp_all
  | finish n k =>
    simp only [decide] at h1
    split at h1
    · split at h1 <;> cases h1
    · split at h1 <;> cases h1
  | abandon n =>
    simp only [decide] at h1 h2
    split at h1
    · next m hm =>
      split at h1
      · cases h1
        have hs1 : s1 = { s with moving := none } := by
          simp only [read, hm] at hr1; simp_all
        subst hs1
        simp_all
      · cases h1
    · cases h1

/-! ## The invariant -/

/-- Where a signature stands now: for the device's owner; by a key it held; if by its current key, in its log; else
the pending move's update, by its new key, or by a key that signs no more (the device doesn't hold it, or it is among
the moved keys and not the pending one). -/
def FitsAt (mem : St O D K) (made : Option K) (used : List K) (e : Sig O D K) : Prop :=
  e.owner = mem.owner ∧ e.key ∈ used ∧
  (e.key = mem.key → signed mem.ops e.number = some e.digest) ∧
  (e.key ≠ mem.key → mem.moving = some ⟨e.number, e.digest, e.key⟩ ∨ made ≠ some e.key ∨
    (e.key ∈ mem.moved ∧ ∀ m, mem.moving = some m → m.key ≠ e.key))

def Fits (d : Dev O D K) (e : Sig O D K) : Prop := FitsAt d.mem d.made d.used e

/-- At most one digest per key and number. -/
def OnePer (l : List (Sig O D K)) : Prop :=
  ∀ e1 ∈ l, ∀ e2 ∈ l, e1.key = e2.key → e1.number = e2.number → e1.digest = e2.digest

structure Inv (d : Dev O D K) : Prop where
  stored : d.damaged = false → ∃ base junk, d.stored = base ++ junk ∧ readAll d.start base = .ok d.mem ∧
    (d.stopped = false → junk = [])
  good : Good d.mem
  key_used : d.mem.key ∈ d.used
  made_used : ∀ k, d.made = some k → k ∈ d.used
  fits : ∀ e ∈ d.out, Fits d e
  nonempty : d.out ≠ [] → d.mem.ops ≠ []
  one : OnePer d.out

theorem inv_new (key : K) (owner : O) : Inv (Dev.new key owner : Dev O D K) where
  stored := fun _ => ⟨[], [], rfl, rfl, fun _ => rfl⟩
  good := good_new key owner
  key_used := by simp [Dev.new, St.new]
  made_used := by simp [Dev.new]
  fits := by simp [Dev.new]
  nonempty := by simp [Dev.new]
  one := by simp [Dev.new, OnePer]

/-! ## Reading keeps it -/

theorem read_fits {s s' : St O D K} {r : Rec O D K} {made : Option K} {used : List K} {e : Sig O D K}
    (hf : FitsAt s made used e) (hg : Good s) (hne : s.ops ≠ []) (h : read s r = .ok s') : FitsAt s' made used e := by
  obtain ⟨ho, hu, hc, hn⟩ := hf
  cases r with
  | op n d =>
    simp only [read] at h
    split at h; · cases h
    split at h; · cases h
    next hm _ =>
    cases h
    simp only [Option.isSome_iff_ne_none, ne_eq, Decidable.not_not] at hm
    refine ⟨ho, hu, fun hk => signed_append_some _ _ _ _ (hc hk), fun hk => ?_⟩
    rcases hn hk with h1 | h1 | h1
    · rw [hm] at h1; cases h1
    · exact Or.inr (Or.inl h1)
    · exact Or.inr (Or.inr h1)
  | adopt o n =>
    simp [read, hne] at h
    split at h <;> cases h
  | move n d k =>
    simp only [read] at h
    split at h; · cases h
    split at h; · cases h
    split at h; · cases h
    next hm hk _ =>
    cases h
    simp only [Option.isSome_iff_ne_none, ne_eq, Decidable.not_not] at hm
    simp only [not_or] at hk
    refine ⟨ho, hu, fun he => signed_append_some _ _ _ _ (hc he), fun he => ?_⟩
    rcases hn he with h1 | h1 | h1
    · rw [hm] at h1; cases h1
    · exact Or.inr (Or.inl h1)
    · refine Or.inr (Or.inr ⟨by simp [h1.1], fun m hm' => ?_⟩)
      simp only [Option.some.injEq] at hm'
      subst hm'
      intro hke
      simp only at hke
      exact hk.2 (by rw [hke]; exact h1.1)
  | abandon =>
    simp only [read] at h
    split at h; · cases h
    cases h
    refine ⟨ho, hu, hc, fun he => ?_⟩
    rcases hn he with h1 | h1 | h1
    · exact Or.inr (Or.inr ⟨(hg _ h1).1, fun m hm => by cases hm⟩)
    · exact Or.inr (Or.inl h1)
    · exact Or.inr (Or.inr ⟨h1.1, fun m hm => by cases hm⟩)

/-- Reading records keeps the key, `Good`, a log that isn't empty, the owner of such a log, and where each signature
stands. -/
theorem readAll_keeps {s s' : St O D K} {rs : List (Rec O D K)} {made : Option K} {used : List K}
    {out : List (Sig O D K)} (h : readAll s rs = .ok s') (hg : Good s) (hne : out ≠ [] → s.ops ≠ [])
    (hf : ∀ e ∈ out, FitsAt s made used e) :
    s'.key = s.key ∧ Good s' ∧ (out ≠ [] → s'.ops ≠ []) ∧ ∀ e ∈ out, FitsAt s' made used e := by
  induction rs generalizing s with
  | nil => cases h; exact ⟨rfl, hg, hne, hf⟩
  | cons r rs ih =>
    simp only [readAll] at h
    split at h
    · next s1 hr =>
      obtain ⟨hk, _, hown, _⟩ := read_ok hr
      have hne1 : out ≠ [] → s1.ops ≠ [] := fun ho => (hown (hne ho)).1
      have hf1 : ∀ e ∈ out, FitsAt s1 made used e :=
        fun e he => read_fits (hf e he) hg (hne (List.ne_nil_of_mem he)) hr
      obtain ⟨hk', hg', hne', hf'⟩ := ih h (read_good hg hr) hne1 hf1
      exact ⟨hk'.trans hk, hg', hne', hf'⟩
    · cases h

theorem readAll_one (s : St O D K) (r : Rec O D K) : readAll s [r] = read s r := by
  simp only [readAll]
  split <;> simp_all

theorem readAll_switched (k : K) (o' o : O) (m : Move D K) :
    readAll (St.new k o') (switched o m) = .ok (⟨k, o, some m.number, [(m.number, m.digest)], none, []⟩ : St O D K) := by
  simp [readAll, switched, read, St.new, signed]

/-! ## Signing keeps it -/

theorem onePer_append {l : List (Sig O D K)} {x : Sig O D K} (h : OnePer l)
    (hx : ∀ e ∈ l, e.key = x.key → e.number = x.number → e.digest = x.digest) : OnePer (l ++ [x]) := by
  intro e1 h1 e2 h2 hk hn
  simp only [List.mem_append, List.mem_singleton] at h1 h2
  rcases h1 with h1 | rfl <;> rcases h2 with h2 | rfl
  · exact h e1 h1 e2 h2 hk hn
  · exact hx e1 h1 hk hn
  · exact (hx e2 h2 hk.symm hn.symm).symm
  · rfl

/-- A signature by the current key of a digest in its log fits, and agrees with every other. -/
theorem sign_current {d : Dev O D K} (hi : Inv d) {o : O} {n : Nat} {dg : D} (ho : o = d.mem.owner)
    (hs : signed d.mem.ops n = some dg) :
    (∀ e ∈ d.out, e.key = d.mem.key → e.number = n → e.digest = dg) ∧ Fits d ⟨d.mem.key, o, n, dg⟩ := by
  refine ⟨fun e he hk hn => ?_, ⟨ho, hi.key_used, fun _ => hs, fun h => absurd rfl h⟩⟩
  have := (hi.fits e he).2.2.1 hk
  rw [hn, hs] at this
  exact (Option.some.inj this).symm

/-! ## Every step keeps it -/

theorem step_inv {d d' : Dev O D K} (hs : Step d d') (hi : Inv d) : Inv d' := by
  cases hs with
  | newWords k _ hk =>
    refine ⟨hi.stored, hi.good, List.mem_cons_of_mem _ hi.key_used, ?_, ?_, hi.nonempty, hi.one⟩
    · intro k' hk'; simp only [Option.some.injEq] at hk'; subst hk'; exact List.mem_cons_self
    · intro e he
      obtain ⟨ho, hu, hc, hn⟩ := hi.fits e he
      refine ⟨ho, List.mem_cons_of_mem _ hu, hc, fun hne => ?_⟩
      rcases hn hne with h1 | h1 | h1
      · exact Or.inl h1
      · refine Or.inr (Or.inl ?_)
        simp only [ne_eq, Option.some.injEq]
        intro hke; subst hke; exact hk hu
      · exact Or.inr (Or.inr h1)
  | dropWords =>
    refine ⟨hi.stored, hi.good, hi.key_used, by simp, ?_, hi.nonempty, hi.one⟩
    intro e he
    obtain ⟨ho, hu, hc, hn⟩ := hi.fits e he
    exact ⟨ho, hu, hc, fun _ => Or.inr (Or.inl (by simp))⟩
  | write a r s' hd hst _ hr =>
    obtain ⟨base, junk, hb, hrb, hj⟩ := hi.stored hd
    have hj := hj hst
    subst hj
    simp only [List.append_nil] at hb
    obtain ⟨hk, _, hown, _⟩ := read_ok hr
    refine ⟨fun _ => ⟨d.stored ++ [r], [], by simp, ?_, fun _ => rfl⟩, read_good hi.good hr, hk ▸ hi.key_used,
      hi.made_used, fun e he => read_fits (hi.fits e he) hi.good (hi.nonempty (List.ne_nil_of_mem he)) hr,
      fun ho => (hown (hi.nonempty ho)).1, hi.one⟩
    rw [readAll_append _ _ _ _ (hb ▸ hrb), readAll_one, hr]
  | fail a r junk hd hst _ =>
    obtain ⟨base, junk0, hb, hrb, hj⟩ := hi.stored hd
    have hj := hj hst
    subst hj
    exact ⟨fun _ => ⟨base, junk, by simp [hb], hrb, fun h => by cases h⟩, hi.good, hi.key_used, hi.made_used,
      hi.fits, hi.nonempty, hi.one⟩
  | restart s' hd hr =>
    obtain ⟨base, junk, hb, hrb, _⟩ := hi.stored hd
    rw [hb, readAll_append _ _ _ _ hrb] at hr
    obtain ⟨hk, hg, hne, hf⟩ := readAll_keeps hr hi.good hi.nonempty hi.fits
    refine ⟨fun _ => ⟨d.stored, [], by simp, ?_, fun _ => rfl⟩, hg, hk ▸ hi.key_used, hi.made_used, hf, hne,
      hi.one⟩
    rw [hb, readAll_append _ _ _ _ hrb, hr]
  | restartDamaged e _ =>
    exact ⟨(fun h => by cases h), hi.good, hi.key_used, hi.made_used, hi.fits, hi.nonempty, hi.one⟩
  | signOp o n dg _ h =>
    obtain ⟨ho, hs⟩ := decide_op_sign h
    obtain ⟨hagree, hfit⟩ := sign_current hi ho hs
    refine ⟨hi.stored, hi.good, hi.key_used, hi.made_used, ?_, fun _ => ne_nil_of_signed hs,
      onePer_append hi.one hagree⟩
    intro e he
    simp only [List.mem_append, List.mem_singleton] at he
    rcases he with he | rfl
    · exact hi.fits e he
    · exact hfit
  | signNewKey o n dg _ h =>
    obtain ⟨ho, hs⟩ := decide_newKey_sign h
    obtain ⟨hagree, hfit⟩ := sign_current hi ho hs
    refine ⟨hi.stored, hi.good, hi.key_used, hi.made_used, ?_, fun _ => ne_nil_of_signed hs,
      onePer_append hi.one hagree⟩
    intro e he
    simp only [List.mem_append, List.mem_singleton] at he
    rcases he with he | rfl
    · exact hi.fits e he
    · exact hfit
  | signMove o n dg k _ h hmade =>
    obtain ⟨hm, ho⟩ := decide_move_sign h
    obtain ⟨hkm, hkne, hs⟩ := hi.good _ hm
    simp only at hkm hkne hs
    obtain ⟨hagree, hfit⟩ := sign_current hi ho hs
    have hfit1 : Fits d ⟨k, o, n, dg⟩ :=
      ⟨ho, hi.made_used k hmade, fun h => absurd h hkne, fun _ => Or.inl hm⟩
    have hagree1 : ∀ e ∈ d.out ++ [⟨d.mem.key, o, n, dg⟩], e.key = k → e.number = n → e.digest = dg := by
      intro e he hk hn
      simp only [List.mem_append, List.mem_singleton] at he
      rcases he with he | rfl
      · obtain ⟨_, _, _, hnf⟩ := hi.fits e he
        rcases hnf (hk ▸ hkne) with h1 | h1 | h1
        · rw [hm] at h1; simp only [Option.some.injEq, Move.mk.injEq] at h1; exact h1.2.1.symm
        · exact absurd (hk ▸ hmade) h1
        · exact absurd (hk ▸ rfl) (h1.2 _ hm)
      · exact absurd hk.symm hkne
    refine ⟨hi.stored, hi.good, hi.key_used, hi.made_used, ?_, fun _ => ne_nil_of_signed hs, ?_⟩
    · intro e he
      simp only [List.mem_append, List.mem_cons, List.not_mem_nil, or_false] at he
      rcases he with he | rfl | rfl
      · exact hi.fits e he
      · exact hfit
      · exact hfit1
    · have := onePer_append (x := ⟨k, o, n, dg⟩) (onePer_append hi.one hagree) hagree1
      simpa using this
  | switch n k m o' s' hd hst h hmade hr =>
    have hm := decide_finish_switch h
    obtain ⟨_, hkne, _⟩ := hi.good _ hm
    rw [readAll_switched] at hr
    cases hr
    refine ⟨fun _ => ⟨switched d.mem.owner m, [], by simp, readAll_switched _ _ _ _, fun _ => rfl⟩,
      (fun m' hm' => by cases hm'), hi.made_used _ hmade, (by simp), ?_, (fun _ => by simp), hi.one⟩
    intro e he
    obtain ⟨ho, hu, hc, hnf⟩ := hi.fits e he
    refine ⟨ho, hu, fun hk => ?_, fun _ => Or.inr (Or.inl (by simp))⟩
    simp only at hk
    rcases hnf (hk ▸ hkne) with h1 | h1 | h1
    · rw [hm] at h1
      simp only [Option.some.injEq] at h1
      subst h1
      simp [signed]
    · exact absurd (hk ▸ hmade) h1
    · exact absurd hk.symm (h1.2 _ hm)

theorem reach_inv {d d' : Dev O D K} (hr : Reach d d') (hi : Inv d) : Inv d' := by
  induction hr with
  | refl => exact hi
  | step _ hs ih => exact step_inv hs ih

/-- From a device just set up, in every run: every key signs at most one digest per number, and every signature is
for one owner. -/
theorem safe (key : K) (owner : O) {d : Dev O D K} (hr : Reach (Dev.new key owner) d) :
    OnePer d.out ∧ ∀ e1 ∈ d.out, ∀ e2 ∈ d.out, e1.owner = e2.owner := by
  have hi := reach_inv hr (inv_new key owner)
  exact ⟨hi.one, fun e1 h1 e2 h2 => (hi.fits e1 h1).1.trans (hi.fits e2 h2).1.symm⟩

end Device
