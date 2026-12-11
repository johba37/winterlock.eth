import Device.Spec

/-!
# What the rules keep over a device's life

`Spec.lean` decides one request and reads one record. Here they run as the device runs them (`device/src/admin.rs`,
the loop in its header), with everything that can happen between: writes that fail and leave anything behind, power
cuts, restarts that read the storage again, new words, moves to them, finished or abandoned.

The device (`Dev`): the state it was set up with (`start`), the records in its storage (`stored`: one log, append-only),
what it holds in memory (`mem`), whether a write failed since it started (`stopped`: it writes nothing more until a
restart), whether a restart found a record it refuses (`damaged`: it signs nothing more), and every signature that left
it (`out`).

A step (`Step`):
- `write`: `decide` names a record; the write completes and is read back; `read` takes it. New words, a move, its
  finish (the switch to the new key) and its abandon are such writes.
- `fail`: `decide` names a record; the write fails, and leaves any records at all behind it (`junk`: a torn record, a
  header without its body, garbage that reads as records); the device stops writing.
- `restart`: it reads every stored record again from the start: what it wrote, then whatever failed writes left. If
  `read` refuses one, the device is damaged.
- `signOp`, `signNewKey`: `decide` says sign; the current key signs the digest.
- `signMoveCurrent`, `signMoveNew`: `decide` says sign a move; the current key signs its digest, or the move's new key
  does, each on its own, in any order, any number of times.

Proved (`safe`): from a device just set up, in every run of this model, every key signs at most one digest per number,
and every signature is for one owner. No step assumes the new words' key is new to the device: every key that signed
is the device's key or one of the keys it moved to or away from, and the rules refuse new words, and a move, to those.
It holds for one setup: words recovered on another device, or after an erase, start an empty log.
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

theorem readAll_one (s : St O D K) (r : Rec O D K) : readAll s [r] = read s r := by
  simp only [readAll]
  split <;> simp_all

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
  out : List (Sig O D K)

/-- A device just set up with `key`, whose own owner is `owner`. -/
def Dev.new (key : K) (owner : O) : Dev O D K :=
  ⟨St.new key owner, [], St.new key owner, false, false, []⟩

inductive Step : Dev O D K → Dev O D K → Prop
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
  | signMoveCurrent (d : Dev O D K) (o : O) (n : Nat) (dg : D) (k : K) : d.damaged = false →
      decide d.mem (.move o n dg k) = .sign →
      Step d { d with out := d.out ++ [⟨d.mem.key, o, n, dg⟩] }
  | signMoveNew (d : Dev O D K) (o : O) (n : Nat) (dg : D) (k : K) : d.damaged = false →
      decide d.mem (.move o n dg k) = .sign →
      Step d { d with out := d.out ++ [⟨k, o, n, dg⟩] }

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

/-- A pending move is in the log, its key is among the moved keys, isn't the device's key, and is the key of the new
words recorded last (whose seed the device keeps with that record). -/
def Good (s : St O D K) : Prop :=
  ∀ m, s.moving = some m →
    m.key ∈ s.moved ∧ m.key ≠ s.key ∧ signed s.ops m.number = some m.digest ∧ s.fresh = some m.key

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
      · split at h
        · cases h
        · split at h <;> cases h

/-- What a record read in keeps: a log that isn't empty stays so, with its owner. -/
theorem read_ops {s s' : St O D K} {r : Rec O D K} (h : read s r = .ok s') :
    s.ops ≠ [] → s'.ops ≠ [] ∧ s'.owner = s.owner := by
  intro hne
  cases r with
  | op n d =>
    simp only [read] at h
    split at h; · cases h
    split at h; · cases h
    cases h; exact ⟨by simp, rfl⟩
  | adopt o n =>
    simp [read, hne] at h
    split at h <;> cases h
  | pending k =>
    simp only [read] at h
    split at h; · cases h
    split at h; · cases h
    cases h; exact ⟨hne, rfl⟩
  | move n d k =>
    simp only [read] at h
    split at h; · cases h
    split at h; · cases h
    split at h; · cases h
    split at h; · cases h
    cases h; exact ⟨by simp, rfl⟩
  | abandon =>
    simp only [read] at h
    split at h; · cases h
    cases h; exact ⟨hne, rfl⟩
  | switch =>
    simp only [read] at h
    split at h
    · cases h; exact ⟨by simp, rfl⟩
    · cases h

theorem read_good {s s' : St O D K} {r : Rec O D K} (hg : Good s) (h : read s r = .ok s') : Good s' := by
  cases r with
  | op n d =>
    simp only [read] at h
    split at h; · cases h
    split at h; · cases h
    next hm _ =>
    cases h
    intro m hm'
    simp_all
  | adopt o n =>
    simp only [read] at h
    split at h; · cases h
    split at h; · cases h
    cases h
    intro m hm
    obtain ⟨_, _, h3, _⟩ := hg m hm
    exact absurd (by simpa using ‹¬s.ops ≠ []›) (ne_nil_of_signed h3)
  | pending k =>
    simp only [read] at h
    split at h; · cases h
    split at h; · cases h
    cases h
    intro m hm
    simp_all
  | move n d k =>
    simp only [read] at h
    split at h; · cases h
    split at h; · cases h
    split at h; · cases h
    split at h; · cases h
    next hf hk hn =>
    cases h
    intro m hm
    simp only [Option.some.injEq] at hm
    subst hm
    simp only [not_or] at hk
    refine ⟨by simp, hk.1, signed_append_none _ _ _ (by simpa using hn), by simpa using hf⟩
  | abandon =>
    simp only [read] at h
    split at h; · cases h
    cases h
    intro m hm; cases hm
  | switch =>
    simp only [read] at h
    split at h
    · cases h; intro m hm; cases hm
    · cases h

/-! ## The caller's loop -/

/-- A record `decide` names reads without a refusal: the read after the device's own write never finds damage. -/
theorem write_reads {s : St O D K} {a : Ask O D K} {r : Rec O D K} (h : decide s a = .write r) :
    ∃ s', read s r = .ok s' := by
  cases a with
  | op o n d =>
    simp only [decide] at h
    split at h; · cases h
    split at h; · cases h
    unfold byNumber at h
    split at h
    · split at h <;> cases h
    · cases h; simp_all [read]
  | asNewKey o n d =>
    simp only [decide] at h
    split at h; · cases h
    split at h
    · split at h; · cases h
      split at h; · cases h
      cases h; simp_all [read]
    · split at h; · cases h
      unfold byNumber at h
      split at h
      · split at h <;> cases h
      · cases h; simp_all [read]
  | newWords k =>
    simp only [decide] at h
    split at h; · cases h
    split at h; · cases h
    split at h
    · split at h
      · cases h
      · cases h; simp_all [read]
    · cases h; simp_all [read]
  | move o n d k =>
    simp only [decide] at h
    split at h
    · split at h <;> cases h
    · split at h; · cases h
      split at h; · cases h
      split at h; · cases h
      split at h; · cases h
      cases h; simp_all [read]
  | finish n k =>
    simp only [decide] at h
    split at h
    · next m hm =>
      split at h
      · cases h; simp [read, hm]
      · cases h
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
  cases a with
  | op o n d =>
    simp only [decide] at h1 h2
    split at h1; · cases h1
    split at h1; · cases h1
    unfold byNumber at h1
    split at h1
    · split at h1 <;> cases h1
    · next hn =>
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
  | newWords k =>
    simp only [decide] at h1 h2
    split at h1; · cases h1
    next hm =>
    split at h1; · cases h1
    next hk =>
    have hw : r1 = .pending k := by
      split at h1
      · split at h1 <;> cases h1; rfl
      · cases h1; rfl
    subst hw
    have hs1 : s1 = { s with fresh := some k } := by
      simp only [read] at hr1; simp_all
    subst hs1
    simp_all
  | move o n d k =>
    simp only [decide] at h1 h2
    split at h1
    · split at h1 <;> cases h1
    · next hm =>
      split at h1; · cases h1
      split at h1; · cases h1
      split at h1; · cases h1
      split at h1; · cases h1
      next ho hf hk hn =>
      cases h1
      have hs1 : s1 = { s with ops := s.ops ++ [(n, d)], moving := some ⟨n, d, k⟩, moved := s.moved ++ [k] } := by
        simp only [read, hm, hn, Option.isSome_none] at hr1; simp_all
      subst hs1
      simp_all
  | finish n k =>
    simp only [decide] at h1 h2
    split at h1
    · next m hm =>
      split at h1
      · next hc =>
        cases h1
        obtain ⟨hn, hk⟩ := hc
        have hs1 : s1 = ⟨m.key, s.owner, some m.number, [(m.number, m.digest)], none, s.moved ++ [s.key], none⟩ := by
          simp only [read, hm] at hr1; simp_all
        subst hs1 hn hk
        simp at h2
      · cases h1
    · split at h1 <;> cases h1
  | abandon n =>
    simp only [decide] at h1 h2
    split at h1
    · next m hm =>
      split at h1
      · cases h1
        have hs1 : s1 = { s with moving := none, fresh := none } := by
          simp only [read, hm] at hr1; simp_all
        subst hs1
        simp_all
      · cases h1
    · cases h1

/-! ## The invariant -/

/-- Where a signature stands now: for the device's owner; if by the device's key, in its log; else by one of its moved
keys, and if by the pending move's key, the pending move's digest under its number. -/
def Fits (s : St O D K) (e : Sig O D K) : Prop :=
  e.owner = s.owner ∧
  (e.key = s.key → signed s.ops e.number = some e.digest) ∧
  (e.key ≠ s.key → e.key ∈ s.moved ∧ ∀ m, s.moving = some m → m.key = e.key → e.number = m.number ∧ e.digest = m.digest)

/-- At most one digest per key and number. -/
def OnePer (l : List (Sig O D K)) : Prop :=
  ∀ e1 ∈ l, ∀ e2 ∈ l, e1.key = e2.key → e1.number = e2.number → e1.digest = e2.digest

structure Inv (d : Dev O D K) : Prop where
  stored : d.damaged = false → ∃ base junk, d.stored = base ++ junk ∧ readAll d.start base = .ok d.mem ∧
    (d.stopped = false → junk = [])
  good : Good d.mem
  fits : ∀ e ∈ d.out, Fits d.mem e
  nonempty : d.out ≠ [] → d.mem.ops ≠ []
  one : OnePer d.out

theorem inv_new (key : K) (owner : O) : Inv (Dev.new key owner : Dev O D K) where
  stored := fun _ => ⟨[], [], rfl, rfl, fun _ => rfl⟩
  good := good_new key owner
  fits := by simp [Dev.new]
  nonempty := by simp [Dev.new]
  one := by simp [Dev.new, OnePer]

/-! ## Reading keeps it -/

theorem read_fits {s s' : St O D K} {r : Rec O D K} {e : Sig O D K}
    (hf : Fits s e) (hg : Good s) (hne : s.ops ≠ []) (h : read s r = .ok s') : Fits s' e := by
  obtain ⟨ho, hc, hn⟩ := hf
  cases r with
  | op n d =>
    simp only [read] at h
    split at h; · cases h
    split at h; · cases h
    next hm _ =>
    cases h
    simp only [Option.isSome_iff_ne_none, ne_eq, Decidable.not_not] at hm
    refine ⟨ho, fun hk => signed_append_some _ _ _ _ (hc hk), fun hk => ⟨(hn hk).1, fun m hm' => ?_⟩⟩
    rw [hm] at hm'; cases hm'
  | adopt o n =>
    simp [read, hne] at h
    split at h <;> cases h
  | pending k =>
    simp only [read] at h
    split at h; · cases h
    split at h; · cases h
    cases h
    exact ⟨ho, hc, hn⟩
  | move n d k =>
    simp only [read] at h
    split at h; · cases h
    split at h; · cases h
    split at h; · cases h
    split at h; · cases h
    next hm _ hk _ =>
    cases h
    simp only [Option.isSome_iff_ne_none, ne_eq, Decidable.not_not] at hm
    simp only [not_or] at hk
    refine ⟨ho, fun he => signed_append_some _ _ _ _ (hc he), fun he => ⟨by simp [(hn he).1], fun m hm' hke => ?_⟩⟩
    simp only [Option.some.injEq] at hm'
    subst hm'
    simp only at hke
    exact absurd (hke ▸ (hn he).1) hk.2
  | abandon =>
    simp only [read] at h
    split at h; · cases h
    cases h
    exact ⟨ho, hc, fun he => ⟨(hn he).1, fun m hm => by cases hm⟩⟩
  | switch =>
    simp only [read] at h
    split at h
    · next m hm =>
      cases h
      obtain ⟨_, hkne, _, _⟩ := hg m hm
      refine ⟨ho, fun hk => ?_, fun hk => ⟨?_, fun m' hm' => by cases hm'⟩⟩
      · simp only at hk
        have hne' : e.key ≠ s.key := hk ▸ hkne
        obtain ⟨h1, h2⟩ := (hn hne').2 m hm hk.symm
        simp [signed, h1, h2]
      · by_cases hks : e.key = s.key
        · simp [hks]
        · simp [(hn hks).1]
    · cases h

/-- Reading records keeps `Good`, a log that isn't empty, and where each signature stands. -/
theorem readAll_keeps {s s' : St O D K} {rs : List (Rec O D K)} {out : List (Sig O D K)}
    (h : readAll s rs = .ok s') (hg : Good s) (hne : out ≠ [] → s.ops ≠ []) (hf : ∀ e ∈ out, Fits s e) :
    Good s' ∧ (out ≠ [] → s'.ops ≠ []) ∧ ∀ e ∈ out, Fits s' e := by
  induction rs generalizing s with
  | nil => cases h; exact ⟨hg, hne, hf⟩
  | cons r rs ih =>
    simp only [readAll] at h
    split at h
    · next s1 hr =>
      have hne1 : out ≠ [] → s1.ops ≠ [] := fun ho => (read_ops hr (hne ho)).1
      have hf1 : ∀ e ∈ out, Fits s1 e := fun e he => read_fits (hf e he) hg (hne (List.ne_nil_of_mem he)) hr
      exact ih h (read_good hg hr) hne1 hf1
    · cases h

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

/-- One more signature that fits and agrees with every other keeps the invariant. -/
theorem inv_sign {d : Dev O D K} (hi : Inv d) (x : Sig O D K) (hfit : Fits d.mem x)
    (hagree : ∀ e ∈ d.out, e.key = x.key → e.number = x.number → e.digest = x.digest) (hops : d.mem.ops ≠ []) :
    Inv { d with out := d.out ++ [x] } := by
  refine ⟨hi.stored, hi.good, ?_, fun _ => hops, onePer_append hi.one hagree⟩
  intro e he
  simp only [List.mem_append, List.mem_singleton] at he
  rcases he with he | rfl
  · exact hi.fits e he
  · exact hfit

/-- A signature by the device's key of a digest in its log. -/
theorem sign_current {d : Dev O D K} (hi : Inv d) {o : O} {n : Nat} {dg : D} (ho : o = d.mem.owner)
    (hs : signed d.mem.ops n = some dg) : Inv { d with out := d.out ++ [⟨d.mem.key, o, n, dg⟩] } := by
  refine inv_sign hi _ ⟨ho, fun _ => hs, fun h => absurd rfl h⟩ (fun e he hk hn => ?_) (ne_nil_of_signed hs)
  have := (hi.fits e he).2.1 hk
  rw [hn, hs] at this
  exact (Option.some.inj this).symm

/-! ## Every step keeps it -/

theorem step_inv {d d' : Dev O D K} (hs : Step d d') (hi : Inv d) : Inv d' := by
  cases hs with
  | write a r s' hd hst _ hr =>
    obtain ⟨base, junk, hb, hrb, hj⟩ := hi.stored hd
    have hj := hj hst
    subst hj
    simp only [List.append_nil] at hb
    refine ⟨fun _ => ⟨d.stored ++ [r], [], by simp, ?_, fun _ => rfl⟩, read_good hi.good hr,
      fun e he => read_fits (hi.fits e he) hi.good (hi.nonempty (List.ne_nil_of_mem he)) hr,
      fun ho => (read_ops hr (hi.nonempty ho)).1, hi.one⟩
    rw [readAll_append _ _ _ _ (hb ▸ hrb), readAll_one, hr]
  | fail a r junk hd hst _ =>
    obtain ⟨base, junk0, hb, hrb, hj⟩ := hi.stored hd
    have hj := hj hst
    subst hj
    exact ⟨fun _ => ⟨base, junk, by simp [hb], hrb, fun h => by cases h⟩, hi.good, hi.fits, hi.nonempty, hi.one⟩
  | restart s' hd hr =>
    obtain ⟨base, junk, hb, hrb, _⟩ := hi.stored hd
    rw [hb, readAll_append _ _ _ _ hrb] at hr
    obtain ⟨hg, hne, hf⟩ := readAll_keeps hr hi.good hi.nonempty hi.fits
    refine ⟨fun _ => ⟨d.stored, [], by simp, ?_, fun _ => rfl⟩, hg, hf, hne, hi.one⟩
    rw [hb, readAll_append _ _ _ _ hrb, hr]
  | restartDamaged e _ =>
    exact ⟨(fun h => by cases h), hi.good, hi.fits, hi.nonempty, hi.one⟩
  | signOp o n dg _ h =>
    obtain ⟨ho, hs⟩ := decide_op_sign h
    exact sign_current hi ho hs
  | signNewKey o n dg _ h =>
    obtain ⟨ho, hs⟩ := decide_newKey_sign h
    exact sign_current hi ho hs
  | signMoveCurrent o n dg k _ h =>
    obtain ⟨hm, ho⟩ := decide_move_sign h
    exact sign_current hi ho (hi.good _ hm).2.2.1
  | signMoveNew o n dg k _ h =>
    obtain ⟨hm, ho⟩ := decide_move_sign h
    obtain ⟨hkm, hkne, hs, _⟩ := hi.good _ hm
    simp only at hkm hkne hs
    refine inv_sign hi _ ⟨ho, fun h => absurd h hkne, fun _ => ⟨hkm, fun m hm' hk => ?_⟩⟩ (fun e he hk hn => ?_)
      (ne_nil_of_signed hs)
    · rw [hm] at hm'; cases hm'; exact ⟨rfl, rfl⟩
    · simp only at hk hn ⊢
      obtain ⟨_, _, hnf⟩ := hi.fits e he
      exact ((hnf (hk ▸ hkne)).2 _ hm hk.symm).2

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

/-- While a move is pending, its key is the key of the new words recorded last: the store's guarantee that the seed it
keeps with that record is the one a move's second half, and the switch, use. -/
theorem pending_fresh (key : K) (owner : O) {d : Dev O D K} (hr : Reach (Dev.new key owner) d) {m : Move D K}
    (hm : d.mem.moving = some m) : d.mem.fresh = some m.key :=
  ((reach_inv hr (inv_new key owner)).good m hm).2.2.2

end Device
