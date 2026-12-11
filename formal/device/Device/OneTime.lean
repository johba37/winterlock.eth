/-!
# One tree of one-time keys

What a device does with a request to sign a digest at a nonce with one tree of one-time (WOTS) keys, and with a record
of the tree's storage, over any digests `D`, with numbers as natural numbers. `CodeTx.lean` proves that
`device/src/onetime.rs`, as Aeneas translates it (`Funs.lean`), computes exactly these functions.

A tree covers `nonces` nonces from `start`, two keys each: nonce `n` has keys `(n - start) · 2` and the one after it.
Its log holds what each key signed.

The run model below (`Dev`, `Step`) runs them as the device runs them (the loop in `onetime.rs`'s header), with what
can happen between: writes that fail and leave anything behind, power cuts, restarts that read the storage again.
`safe`: from a tree just made, in every run, every key signs at most one digest, and every signature given for a request
at a nonce (the nonce the request states) is by one of that nonce's two keys, so at most two digests are signed at a
nonce (`two_per_nonce`). It is about one tree:
that two trees share no key is the caller's (their secrets differ: each tree has its own random salt).
-/

namespace Device.OneTime

/-- What the device knows about one tree. -/
structure Tree (D : Type) where
  start : Nat
  nonces : Nat
  uses : List (Nat × D)
  deriving DecidableEq, Repr

/-- A record: key `index` signs `digest`. -/
structure Use (D : Type) where
  index : Nat
  digest : D
  deriving DecidableEq, Repr

inductive Refusal where
  | outside | thirdVersion
  deriving DecidableEq, Repr

inductive Decision (D : Type) where
  | refuse (why : Refusal)
  | write (u : Use D)
  | sign (index : Nat)
  deriving DecidableEq, Repr

inductive Damage where
  | outside | keyTwice
  deriving DecidableEq, Repr

variable {D : Type} [DecidableEq D]

set_option linter.unusedSectionVars false

/-- The digest key `i` signed: the first record of it. -/
def used : List (Nat × D) → Nat → Option D
  | [], _ => none
  | (j, d) :: l, i => if j = i then some d else used l i

/-- A tree of `nonces` nonces from `start`, as AdminOwner takes one: 1 to 2^39 nonces (1 to 40 levels), a first nonce
below 2^32. -/
def Tree.new (start nonces : Nat) : Option (Tree D) :=
  if nonces = 0 ∨ nonces > 2 ^ 39 ∨ start ≥ 2 ^ 32 then none else some ⟨start, nonces, []⟩

def decide (t : Tree D) (n : Nat) (d : D) : Decision D :=
  if n < t.start then .refuse .outside
  else if n - t.start ≥ t.nonces then .refuse .outside
  else
    let a := used t.uses ((n - t.start) * 2)
    let b := used t.uses ((n - t.start) * 2 + 1)
    if a = some d then .sign ((n - t.start) * 2)
    else if b = some d then .sign ((n - t.start) * 2 + 1)
    else if a = none then .write ⟨(n - t.start) * 2, d⟩
    else if b = none then .write ⟨(n - t.start) * 2 + 1, d⟩
    else .refuse .thirdVersion

def read (t : Tree D) (u : Use D) : Except Damage (Tree D) :=
  if u.index / 2 ≥ t.nonces then .error .outside
  else if (used t.uses u.index).isSome then .error .keyTwice
  else .ok { t with uses := t.uses ++ [(u.index, u.digest)] }

/-! ## The run model -/

/-- Reads records in order. -/
def readAll (t : Tree D) : List (Use D) → Except Damage (Tree D)
  | [] => .ok t
  | u :: us => match read t u with
    | .ok t' => readAll t' us
    | .error e => .error e

theorem readAll_append (t : Tree D) (l1 l2 : List (Use D)) (t1 : Tree D) (h : readAll t l1 = .ok t1) :
    readAll t (l1 ++ l2) = readAll t1 l2 := by
  induction l1 generalizing t with
  | nil => cases h; rfl
  | cons u us ih =>
    simp only [readAll, List.cons_append] at h ⊢
    split at h
    · next t' hr => exact ih t' h
    · cases h

theorem readAll_one (t : Tree D) (u : Use D) : readAll t [u] = read t u := by
  simp only [readAll]
  split <;> simp_all

/-- A signature that left the device: key `index` signed `digest` for a transaction at `nonce`. -/
structure Sig (D : Type) where
  nonce : Nat
  index : Nat
  digest : D
  deriving DecidableEq, Repr

/-- The device and one of its trees: the tree as made (`start`), its records in storage (`stored`: append-only), what
the device holds in memory (`mem`), whether a write failed since it started (`stopped`: it writes nothing more until a
restart), whether a restart found a record it refuses (`damaged`: it signs nothing more), and every signature that left
it (`out`). -/
structure Dev (D : Type) where
  start : Tree D
  stored : List (Use D)
  mem : Tree D
  stopped : Bool
  damaged : Bool
  out : List (Sig D)

/-- A tree just made. -/
def Dev.new (t : Tree D) : Dev D := ⟨t, [], t, false, false, []⟩

/-- A step:
- `write`: `decide` names a record; the write completes and is read back; `read` takes it.
- `fail`: `decide` names a record; the write fails and leaves any records at all behind it (`junk`); the device stops
  writing.
- `restart`: it reads every stored record again from the start. If `read` refuses one, the device is damaged.
- `sign`: `decide` says sign with a key; that key signs the digest. -/
inductive Step : Dev D → Dev D → Prop
  | write (d : Dev D) (n : Nat) (dg : D) (u : Use D) (t' : Tree D) :
      d.damaged = false → d.stopped = false → decide d.mem n dg = .write u → read d.mem u = .ok t' →
      Step d { d with stored := d.stored ++ [u], mem := t' }
  | fail (d : Dev D) (n : Nat) (dg : D) (u : Use D) (junk : List (Use D)) :
      d.damaged = false → d.stopped = false → decide d.mem n dg = .write u →
      Step d { d with stored := d.stored ++ junk, stopped := true }
  | restart (d : Dev D) (t' : Tree D) : d.damaged = false → readAll d.start d.stored = .ok t' →
      Step d { d with mem := t', stopped := false }
  | restartDamaged (d : Dev D) (e : Damage) : readAll d.start d.stored = .error e →
      Step d { d with damaged := true }
  | sign (d : Dev D) (n : Nat) (dg : D) (i : Nat) : d.damaged = false → decide d.mem n dg = .sign i →
      Step d { d with out := d.out ++ [⟨n, i, dg⟩] }

inductive Reach : Dev D → Dev D → Prop
  | refl (d : Dev D) : Reach d d
  | step {d d' d'' : Dev D} : Reach d d' → Step d' d'' → Reach d d''

/-! ## The lookup -/

theorem used_append_some (l m : List (Nat × D)) (i : Nat) (x : D) (h : used l i = some x) :
    used (l ++ m) i = some x := by
  induction l with
  | nil => simp [used] at h
  | cons p ps ih =>
    obtain ⟨a, b⟩ := p
    simp only [used, List.cons_append] at h ⊢
    split at h <;> simp_all

theorem used_append_none (l : List (Nat × D)) (i : Nat) (x : D) (h : used l i = none) :
    used (l ++ [(i, x)]) i = some x := by
  induction l with
  | nil => simp [used]
  | cons p ps ih =>
    obtain ⟨a, b⟩ := p
    simp only [used, List.cons_append] at h ⊢
    split at h
    · cases h
    · simp_all

/-! ## What `decide` and `read` give -/

/-- `decide` signs only with a key of the nonce that signed this digest. -/
theorem decide_sign {t : Tree D} {n : Nat} {dg : D} {i : Nat} (h : decide t n dg = .sign i) :
    used t.uses i = some dg ∧ t.start ≤ n ∧ i / 2 = n - t.start := by
  simp only [decide] at h
  split at h; · cases h
  split at h; · cases h
  rename_i h1 h2
  split at h
  · cases h; refine ⟨by assumption, by omega, by omega⟩
  split at h
  · cases h; refine ⟨by assumption, by omega, by omega⟩
  split at h; · cases h
  split at h <;> cases h

/-- `decide` looks only at the tree's place and the nonce's two keys: a caller may ask it over those two records alone
(as `core/src/keylog.rs`'s `pick_slot` does, with the records its store finds for them). -/
theorem decide_two {t t' : Tree D} {n : Nat} (d : D) (hs : t'.start = t.start) (hn : t'.nonces = t.nonces)
    (h0 : used t'.uses ((n - t.start) * 2) = used t.uses ((n - t.start) * 2))
    (h1 : used t'.uses ((n - t.start) * 2 + 1) = used t.uses ((n - t.start) * 2 + 1)) :
    decide t' n d = decide t n d := by
  simp only [decide, hs, hn, h0, h1]

/-- A record `decide` names is for a key of the nonce that signed nothing, and the request's digest. -/
theorem decide_write {t : Tree D} {n : Nat} {dg : D} {u : Use D} (h : decide t n dg = .write u) :
    used t.uses u.index = none ∧ u.digest = dg ∧ u.index / 2 < t.nonces := by
  simp only [decide] at h
  split at h; · cases h
  split at h; · cases h
  split at h; · cases h
  split at h; · cases h
  split at h
  · cases h; refine ⟨by assumption, rfl, by simp only; omega⟩
  split at h
  · cases h; refine ⟨by assumption, rfl, by simp only; omega⟩
  · cases h

/-- A record `decide` names reads in. -/
theorem write_reads {t : Tree D} {n : Nat} {dg : D} {u : Use D} (h : decide t n dg = .write u) :
    read t u = .ok { t with uses := t.uses ++ [(u.index, u.digest)] } := by
  obtain ⟨hu, _, hn⟩ := decide_write h
  simp [read, hu, Nat.not_le.mpr hn]

/-- The caller's loop ends: once the record `decide` names is read in, `decide` signs with its key. -/
theorem write_then_sign {t : Tree D} {n : Nat} {dg : D} {u : Use D} (h : decide t n dg = .write u) :
    decide { t with uses := t.uses ++ [(u.index, u.digest)] } n dg = .sign u.index := by
  obtain ⟨hu, _, _⟩ := decide_write h
  simp only [decide] at h ⊢
  split at h; · cases h
  split at h; · cases h
  rename_i h1 h2
  simp only [h1, h2, ite_false]
  have hk : ∀ i x, used t.uses i = some x → used (t.uses ++ [(u.index, u.digest)]) i = some x :=
    fun i x hx => used_append_some _ _ _ _ hx
  split at h; · cases h
  split at h; · cases h
  rename_i ha hb
  split at h
  · cases h
    simp only [used_append_none _ _ _ hu, ite_true]
  split at h
  · cases h
    cases hx : used t.uses ((n - t.start) * 2) with
    | none => simp_all
    | some x =>
      have : x ≠ dg := fun e => ha (by rw [hx, e])
      simp [hk _ _ hx, used_append_none _ _ _ hu, this]
  · cases h

/-- Reading a record keeps the tree's place and what its keys signed. -/
theorem read_keeps {t t' : Tree D} {u : Use D} (h : read t u = .ok t') :
    t'.start = t.start ∧ t'.nonces = t.nonces ∧ ∀ i x, used t.uses i = some x → used t'.uses i = some x := by
  simp only [read] at h
  split at h; · cases h
  split at h; · cases h
  cases h
  exact ⟨rfl, rfl, fun i x hx => used_append_some _ _ _ _ hx⟩

theorem readAll_keeps {t t' : Tree D} {us : List (Use D)} (h : readAll t us = .ok t') :
    t'.start = t.start ∧ t'.nonces = t.nonces ∧ ∀ i x, used t.uses i = some x → used t'.uses i = some x := by
  induction us generalizing t with
  | nil => cases h; exact ⟨rfl, rfl, fun _ _ hx => hx⟩
  | cons u us ih =>
    simp only [readAll] at h
    split at h
    · next t1 hr =>
      obtain ⟨a1, b1, c1⟩ := read_keeps hr
      obtain ⟨a2, b2, c2⟩ := ih h
      exact ⟨a2.trans a1, b2.trans b1, fun i x hx => c2 i x (c1 i x hx)⟩
    · cases h

/-! ## The invariant -/

/-- At most one digest per key. -/
def OnePer (l : List (Sig D)) : Prop :=
  ∀ e1 ∈ l, ∀ e2 ∈ l, e1.index = e2.index → e1.digest = e2.digest

structure Inv (d : Dev D) : Prop where
  stored : d.damaged = false → ∃ base junk, d.stored = base ++ junk ∧ readAll d.start base = .ok d.mem ∧
    (d.stopped = false → junk = [])
  start : d.mem.start = d.start.start
  fits : ∀ e ∈ d.out, used d.mem.uses e.index = some e.digest
  nonce : ∀ e ∈ d.out, d.start.start ≤ e.nonce ∧ e.index / 2 = e.nonce - d.start.start
  one : OnePer d.out

theorem inv_new (t : Tree D) : Inv (Dev.new t) where
  stored := fun _ => ⟨[], [], rfl, rfl, fun _ => rfl⟩
  start := rfl
  fits := by simp [Dev.new]
  nonce := by simp [Dev.new]
  one := by simp [Dev.new, OnePer]

theorem step_inv {d d' : Dev D} (hs : Step d d') (hi : Inv d) : Inv d' := by
  cases hs with
  | write n dg u t' hd hst _ hr =>
    obtain ⟨base, junk, hb, hrb, hj⟩ := hi.stored hd
    have hj := hj hst
    subst hj
    simp only [List.append_nil] at hb
    obtain ⟨hst', _, hk⟩ := read_keeps hr
    refine ⟨fun _ => ⟨d.stored ++ [u], [], by simp, ?_, fun _ => rfl⟩, hst'.trans hi.start,
      fun e he => hk _ _ (hi.fits e he), hi.nonce, hi.one⟩
    rw [readAll_append _ _ _ _ (hb ▸ hrb), readAll_one, hr]
  | fail n dg u junk hd hst _ =>
    obtain ⟨base, junk0, hb, hrb, hj⟩ := hi.stored hd
    have hj := hj hst
    subst hj
    exact ⟨fun _ => ⟨base, junk, by simp [hb], hrb, fun h => by cases h⟩, hi.start, hi.fits, hi.nonce, hi.one⟩
  | restart t' hd hr =>
    obtain ⟨base, junk, hb, hrb, _⟩ := hi.stored hd
    have hr' := hr
    rw [hb, readAll_append _ _ _ _ hrb] at hr
    obtain ⟨hst', _, hk⟩ := readAll_keeps hr
    refine ⟨fun _ => ⟨d.stored, [], by simp, hr', fun _ => rfl⟩, hst'.trans hi.start,
      fun e he => hk _ _ (hi.fits e he), hi.nonce, hi.one⟩
  | restartDamaged e _ =>
    exact ⟨(fun h => by cases h), hi.start, hi.fits, hi.nonce, hi.one⟩
  | sign n dg i _ h =>
    obtain ⟨hu, hn, hidx⟩ := decide_sign h
    refine ⟨hi.stored, hi.start, ?_, ?_, ?_⟩
    · intro e he
      simp only [List.mem_append, List.mem_singleton] at he
      rcases he with he | rfl
      · exact hi.fits e he
      · exact hu
    · intro e he
      simp only [List.mem_append, List.mem_singleton] at he
      rcases he with he | rfl
      · exact hi.nonce e he
      · rw [hi.start] at hn hidx; exact ⟨hn, hidx⟩
    · intro e1 h1 e2 h2 hk
      simp only [List.mem_append, List.mem_singleton] at h1 h2
      have hx : ∀ e ∈ d.out, e.index = i → e.digest = dg := fun e he hi' => by
        have := hi.fits e he; rw [hi', hu] at this; exact (Option.some.inj this).symm
      rcases h1 with h1 | rfl <;> rcases h2 with h2 | rfl
      · exact hi.one e1 h1 e2 h2 hk
      · exact hx e1 h1 hk
      · exact (hx e2 h2 hk.symm).symm
      · rfl

theorem reach_inv {d d' : Dev D} (hr : Reach d d') (hi : Inv d) : Inv d' := by
  induction hr with
  | refl => exact hi
  | step _ hs ih => exact step_inv hs ih

/-- From a tree just made, in every run: every key signs at most one digest, and every signature given for a request at a
nonce is by one of that nonce's two keys. -/
theorem safe (t : Tree D) {d : Dev D} (hr : Reach (Dev.new t) d) :
    OnePer d.out ∧ ∀ e ∈ d.out, t.start ≤ e.nonce ∧ e.index / 2 = e.nonce - t.start := by
  have hi := reach_inv hr (inv_new t)
  have hs : d.start = t := by
    clear hi
    induction hr with
    | refl => rfl
    | step _ hs ih => cases hs <;> exact ih
  exact ⟨hi.one, fun e he => hs ▸ hi.nonce e he⟩

/-- So at a nonce, of any three signatures two are of one digest: at most two digests are signed at a nonce. -/
theorem two_per_nonce (t : Tree D) {d : Dev D} (hr : Reach (Dev.new t) d) {e1 e2 e3 : Sig D}
    (h1 : e1 ∈ d.out) (h2 : e2 ∈ d.out) (h3 : e3 ∈ d.out) (hn12 : e1.nonce = e2.nonce) (hn13 : e1.nonce = e3.nonce) :
    e1.digest = e2.digest ∨ e1.digest = e3.digest ∨ e2.digest = e3.digest := by
  obtain ⟨one, hn⟩ := safe t hr
  obtain ⟨a1, b1⟩ := hn e1 h1
  obtain ⟨a2, b2⟩ := hn e2 h2
  obtain ⟨a3, b3⟩ := hn e3 h3
  have : e1.index = e2.index ∨ e1.index = e3.index ∨ e2.index = e3.index := by omega
  rcases this with h | h | h
  · exact Or.inl (one e1 h1 e2 h2 h)
  · exact Or.inr (Or.inl (one e1 h1 e3 h3 h))
  · exact Or.inr (Or.inr (one e2 h2 e3 h3 h))

end Device.OneTime
