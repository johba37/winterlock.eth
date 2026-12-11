import Keylog.Run

/-!
# The phone's admin log

The phone, as an admin device, keeps an append-only file of records (signer key, owner, number, digest, request,
answer), one per line. A place is (signer, owner, number).
1. On a request it reads the file and refuses when a record at the place has another digest.
2. On its one worker thread it reads the file again, checks again, and signs.
3. It appends the answer's records. A file that isn't empty and doesn't end with a newline gets a newline first.
4. It shows the answer only after the write returned (fsync).
5. It can show a stored answer again; the same request again signs the same bytes and appends nothing.
6. At a start it parses every line and drops one that doesn't parse.

Two questions, two parts:
- `phone`: steps 1 to 5 are a signer of `Run.lean` that takes one request at a time and checks storage, so at most
  one digest per place leaves it (`phone_safe`, by `safe_of_exclusive`). Its check refuses when any record at the
  place has another digest, which only refuses more than the model's lookup. An update to new words also writes a
  record under the new key in the same append; that place is checked in the same step (read, not modelled).
- The file: `Run.lean` takes a completed append as durable, and a failed one as adding records. Here the file is
  bytes and a power cut can stop an append anywhere: it leaves any prefix of the bytes being written, any of them
  possibly zero (a filesystem may leave a zero-filled tail after a crash). A start reads lines, the last one too.
  - `found`: every record whose append completed is found at every later start.
  - `only_written`: every record found was in the file at the first start, or was written whole by an append,
    completed or cut.
  Both rest on the line format (`Format`): a line parses only if it is exactly a record's encoding, no record's
  encoding is a strict prefix of another's (the answer's CBOR is the last field, and the decoder refuses trailing
  bytes), and no encoding holds a newline or a zero byte (hex fields).
  Without the newline in step 3 the first fails: after a cut, the next record would continue the cut line, and
  the start would drop it (`without_newline_loses`).
-/

namespace Keylog

/-- The phone: one worker thread; it reads the file every time; a record only where the place is free (it checked on
the same thread just before); the answer shown once the write returned; it reads every record at a start. -/
def phone : Signer := ⟨.ifAbsent, .afterAppend, true, .storage, .firstWins, false⟩

theorem phone_safe {K V : Type} [DecidableEq K] [DecidableEq V] {s0 s : St K V} (h0 : Start phone s0)
    (hr : Reach phone s0 s) : Safe s :=
  safe_of_exclusive rfl (Or.inl rfl) h0 hr

namespace Lines

/-- The line format. Bytes are `Nat`s. -/
structure Format (R : Type) where
  enc : R → List Nat
  parse : List Nat → Option R
  nl : Nat
  zero : Nat
  parse_iff : ∀ l r, parse l = some r ↔ l = enc r
  enc_ne : ∀ r, enc r ≠ []
  nl_enc : ∀ r, nl ∉ enc r
  zero_enc : ∀ r, zero ∉ enc r
  /-- No encoding is a strict prefix of another. -/
  prefix_free : ∀ a b t, enc a ++ t = enc b → t = []
  nl_ne_zero : nl ≠ zero

variable {R : Type} (F : Format R)

/-- Reading bytes into lines: the closed lines, and the line still open. -/
def step (s : List (List Nat) × List Nat) (b : Nat) : List (List Nat) × List Nat :=
  if b = F.nl then (s.1 ++ [s.2], []) else (s.1, s.2 ++ [b])

def scan (bs : List Nat) : List (List Nat) × List Nat := bs.foldl (step F) ([], [])

/-- Every line of the file, the last one too. -/
def lines (bs : List Nat) : List (List Nat) := (scan F bs).1 ++ [(scan F bs).2]

/-- What a start finds. -/
def records (bs : List Nat) : List R := (lines F bs).filterMap F.parse

/-- The newline written first when the file isn't empty and doesn't end with one. -/
def fix (f : List Nat) : List Nat := if f.getLast? = none ∨ f.getLast? = some F.nl then [] else [F.nl]

/-- The lines of an append. -/
def body (rs : List R) : List Nat := rs.flatMap fun r => F.enc r ++ [F.nl]

/-- What a cut leaves of the bytes `w` being written: a prefix, any byte of it possibly `z`. -/
inductive Damaged (z : Nat) : List Nat → List Nat → Prop
  | nil (w : List Nat) : Damaged z [] w
  | cons (x y : Nat) (j w : List Nat) (h : x = y ∨ x = z) (hj : Damaged z j w) : Damaged z (x :: j) (y :: w)

structure St (R : Type) where
  file : List Nat
  /-- records whose append completed: their answers may have been shown -/
  done : List R
  /-- records of an append a cut stopped -/
  cut : List R

inductive Step : St R → St R → Prop
  | append (s : St R) (rs : List R) :
      Step s ⟨s.file ++ fix F s.file ++ body F rs, s.done ++ rs, s.cut⟩
  | cut (s : St R) (rs : List R) (j : List Nat) (hj : Damaged F.zero j (fix F s.file ++ body F rs)) :
      Step s ⟨s.file ++ j, s.done, s.cut ++ rs⟩

inductive Reach (s0 : St R) : St R → Prop
  | refl : Reach s0 s0
  | step {s s' : St R} : Reach s0 s → Step F s s' → Reach s0 s'

/-! ## Reading lines -/

variable {F}

theorem fold_no_nl (cl : List (List Nat)) (c x : List Nat) (hx : F.nl ∉ x) :
    x.foldl (step F) (cl, c) = (cl, c ++ x) := by
  induction x generalizing c with
  | nil => simp
  | cons b x ih =>
    have hb : b ≠ F.nl := fun h => hx (h ▸ List.mem_cons_self ..)
    have hx' : F.nl ∉ x := fun h => hx (List.mem_cons_of_mem _ h)
    simp only [List.foldl_cons, step, hb, ite_false]
    rw [ih _ hx']; simp

theorem fold_line (cl : List (List Nat)) (c x : List Nat) (hx : F.nl ∉ x) :
    (x ++ [F.nl]).foldl (step F) (cl, c) = (cl ++ [c ++ x], []) := by
  rw [List.foldl_append, fold_no_nl cl c x hx]; simp [step]

theorem fold_body (cl : List (List Nat)) (rs : List R) :
    (body F rs).foldl (step F) (cl, []) = (cl ++ rs.map F.enc, []) := by
  induction rs generalizing cl with
  | nil => simp [body]
  | cons r rs ih =>
    have : body F (r :: rs) = (F.enc r ++ [F.nl]) ++ body F rs := by simp [body]
    rw [this, List.foldl_append, fold_line cl [] _ (F.nl_enc r), ih]; simp

/-- Closed lines are never changed, only added to. -/
theorem fold_grows (s : List (List Nat) × List Nat) (x : List Nat) :
    ∃ new, (x.foldl (step F) s).1 = s.1 ++ new := by
  induction x generalizing s with
  | nil => exact ⟨[], by simp⟩
  | cons b x ih =>
    obtain ⟨new, h⟩ := ih (step F s b)
    simp only [List.foldl_cons]
    by_cases hb : b = F.nl
    · refine ⟨[s.2] ++ new, ?_⟩; rw [h]; simp [step, hb]
    · refine ⟨new, ?_⟩; rw [h]; simp [step, hb]

/-- The open line is empty exactly when nothing has been read since the last newline. -/
theorem open_nil (s : List (List Nat) × List Nat) (x : List Nat) :
    (x.foldl (step F) s).2 = [] ↔ (x = [] ∧ s.2 = []) ∨ x.getLast? = some F.nl := by
  induction x generalizing s with
  | nil => simp
  | cons b x ih =>
    rw [List.foldl_cons, ih]
    cases x with
    | nil =>
      by_cases hb : b = F.nl
      · simp [step, hb]
      · simp [step, hb]
    | cons c x =>
      have : (b :: c :: x).getLast? = (c :: x).getLast? := by simp [List.getLast?_cons_cons]
      rw [this]; simp

theorem fix_eq (f : List Nat) : fix F f = if (scan F f).2 = [] then [] else [F.nl] := by
  have h := open_nil (F := F) ([], []) f
  unfold fix scan
  by_cases he : f = []
  · subst he; simp
  · have hl : f.getLast? ≠ none := by simpa using he
    by_cases hn : f.getLast? = some F.nl
    · have : (f.foldl (step F) ([], [])).2 = [] := h.2 (Or.inr hn)
      simp [hn, this]
    · have : (f.foldl (step F) ([], [])).2 ≠ [] := fun h' => by
        rcases h.1 h' with ⟨h1, _⟩ | h1
        · exact he h1
        · exact hn h1
      simp [hl, hn, this]

/-! ## What a cut leaves -/

theorem Damaged.length_le {z : Nat} {j w : List Nat} (h : Damaged z j w) : j.length ≤ w.length := by
  induction h with
  | nil => simp
  | cons _ _ _ _ _ _ ih => simp; omega

/-- Without a `z` byte, a cut's bytes are a prefix of what was written. -/
theorem Damaged.prefix {z : Nat} {j w : List Nat} (h : Damaged z j w) (hz : z ∉ j) : ∃ t, j ++ t = w := by
  induction h with
  | nil w => exact ⟨w, rfl⟩
  | cons x y j w hx _ ih =>
    have hxz : x ≠ z := fun e => hz (e ▸ List.mem_cons_self ..)
    have hy : x = y := hx.resolve_right hxz
    obtain ⟨t, ht⟩ := ih (fun m => hz (List.mem_cons_of_mem _ m))
    exact ⟨t, by simp [hy, ht]⟩

/-- Its bytes are bytes of what was written, or `z`. -/
theorem Damaged.mem {z : Nat} {j w : List Nat} (h : Damaged z j w) {b : Nat} (hb : b ∈ j) : b ∈ w ∨ b = z := by
  induction h with
  | nil => simp at hb
  | cons x y j w hx _ ih =>
    rcases List.mem_cons.1 hb with rfl | hb
    · rcases hx with rfl | rfl
      · exact Or.inl (List.mem_cons_self ..)
      · exact Or.inr rfl
    · rcases ih hb with h | h
      · exact Or.inl (List.mem_cons_of_mem _ h)
      · exact Or.inr h

/-- A cut of `u ++ v` stops within `u`, or covers `u` whole and goes on into `v`. -/
theorem Damaged.split {z : Nat} {u v j : List Nat} (h : Damaged z j (u ++ v)) :
    Damaged z j u ∨ ∃ j1 j2, j = j1 ++ j2 ∧ Damaged z j1 u ∧ j1.length = u.length ∧ Damaged z j2 v := by
  induction u generalizing j with
  | nil => exact Or.inr ⟨[], j, rfl, .nil [], rfl, h⟩
  | cons y u ih =>
    cases h with
    | nil => exact Or.inl (.nil _)
    | cons x _ j _ hx hj =>
      rcases ih hj with h1 | ⟨j1, j2, rfl, h1, hl, h2⟩
      · exact Or.inl (.cons x y j u hx h1)
      · exact Or.inr ⟨x :: j1, j2, rfl, .cons x y j1 u hx h1, by simp [hl], h2⟩

/-- A cut of `u ++ v` no longer than `u` is a cut of `u`. -/
theorem Damaged.short {z : Nat} {u v j : List Nat} (h : Damaged z j (u ++ v)) (hl : j.length ≤ u.length) :
    Damaged z j u := by
  induction u generalizing j with
  | nil => cases j with
    | nil => exact .nil []
    | cons => simp at hl
  | cons y u ih =>
    cases h with
    | nil => exact .nil _
    | cons x _ j _ hx hj => exact .cons x y j u hx (ih hj (by simpa using hl))

/-- A cut that covers `u ++ [b]` whole ends with `b` or `z`. -/
theorem Damaged.last {z : Nat} {u j : List Nat} {b : Nat} (h : Damaged z j (u ++ [b]))
    (hl : j.length = u.length + 1) : ∃ j0 c, j = j0 ++ [c] ∧ Damaged z j0 u ∧ j0.length = u.length ∧ (c = b ∨ c = z) := by
  induction u generalizing j with
  | nil =>
    cases h with
    | nil => simp at hl
    | cons x _ j _ hx hj =>
      cases hj with
      | nil => exact ⟨[], x, rfl, .nil [], rfl, hx⟩
  | cons y u ih =>
    cases h with
    | nil => simp at hl
    | cons x _ j _ hx hj =>
      obtain ⟨j0, c, rfl, h0, hl0, hc⟩ := ih hj (by simpa using hl)
      exact ⟨x :: j0, c, rfl, .cons x y j0 u hx h0, by simp [hl0], hc⟩

/-! ## Which lines can parse -/

/-- A line a cut of `body rs` can leave: empty, holding a zero byte, or a prefix of one of the records. -/
def Fine (rs : List R) (l : List Nat) : Prop := l = [] ∨ F.zero ∈ l ∨ ∃ r ∈ rs, ∃ t, l ++ t = F.enc r

theorem Fine.mono {rs rs' : List R} (h : ∀ r ∈ rs, r ∈ rs') {l : List Nat} (hl : Fine (F := F) rs l) :
    Fine (F := F) rs' l := by
  rcases hl with h0 | h0 | ⟨r, hr, t, ht⟩
  · exact Or.inl h0
  · exact Or.inr (Or.inl h0)
  · exact Or.inr (Or.inr ⟨r, h r hr, t, ht⟩)

/-- A fine line that parses is one of the records. -/
theorem Fine.parse {rs : List R} {l : List Nat} (hl : Fine (F := F) rs l) {y : R} (hy : F.parse l = some y) :
    y ∈ rs := by
  have he := (F.parse_iff l y).1 hy
  rcases hl with h0 | h0 | ⟨r, hr, t, ht⟩
  · exact absurd (he ▸ h0) (F.enc_ne y)
  · exact absurd (he ▸ h0) (F.zero_enc y)
  · rw [he] at ht
    have t0 := F.prefix_free y r t ht
    rw [t0, List.append_nil] at ht
    have h1 : F.parse (F.enc r) = some r := (F.parse_iff _ _).2 rfl
    have h2 : F.parse (F.enc r) = some y := by rw [← ht]; exact (F.parse_iff _ _).2 rfl
    rw [h1] at h2; cases h2; exact hr

/-- Reading a cut of `body rs` from an open line that is empty or holds a zero byte: every line it closes, and the
line it leaves open, is fine. -/
theorem fold_cut (rs : List R) : ∀ (j : List Nat) (cl : List (List Nat)) (c : List Nat),
    (c = [] ∨ F.zero ∈ c) → Damaged F.zero j (body F rs) →
    ∃ new, (j.foldl (step F) (cl, c)).1 = cl ++ new ∧
      ∀ l ∈ new ++ [(j.foldl (step F) (cl, c)).2], Fine (F := F) rs l := by
  induction rs with
  | nil =>
    intro j cl c hc hj
    cases hj with
    | nil =>
      refine ⟨[], by simp, ?_⟩
      intro l hl; simp at hl; subst hl
      rcases hc with h | h
      · exact Or.inl h
      · exact Or.inr (Or.inl h)
  | cons r rs ih =>
    intro j cl c hc hj
    have hb : body F (r :: rs) = (F.enc r ++ [F.nl]) ++ body F rs := by simp [body]
    rw [hb] at hj
    -- a line `c ++ d` with `d` a cut of `enc r`
    have hline : ∀ d, Damaged F.zero d (F.enc r) → Fine (F := F) (r :: rs) (c ++ d) := by
      intro d hd
      rcases hc with rfl | hz
      · by_cases hzd : F.zero ∈ d
        · exact Or.inr (Or.inl (by simpa using hzd))
        · obtain ⟨t, ht⟩ := hd.prefix hzd
          exact Or.inr (Or.inr ⟨r, List.mem_cons_self .., t, by simpa using ht⟩)
      · exact Or.inr (Or.inl (List.mem_append_left _ hz))
    have hnl : ∀ d, Damaged F.zero d (F.enc r) → F.nl ∉ d := by
      intro d hd hm
      rcases hd.mem hm with h | h
      · exact F.nl_enc r h
      · exact F.nl_ne_zero h
    rcases hj.split with h1 | ⟨j1, j2, rfl, h1, hl1, h2⟩
    · -- the cut stops within the record's line
      by_cases hlen : j.length = (F.enc r).length + 1
      · obtain ⟨j0, c', rfl, h0, _, hc'⟩ := h1.last hlen
        rw [List.foldl_append, fold_no_nl cl c j0 (hnl j0 h0)]
        rcases hc' with rfl | rfl
        · refine ⟨[c ++ j0], by simp [step], ?_⟩
          intro l hl; simp [step] at hl
          rcases hl with rfl | rfl
          · exact hline j0 h0
          · exact Or.inl rfl
        · refine ⟨[], by simp [step, F.nl_ne_zero.symm], ?_⟩
          intro l hl; simp [step, F.nl_ne_zero.symm] at hl; subst hl
          exact Or.inr (Or.inl (by simp))
      · have hj0 : Damaged F.zero j (F.enc r) :=
          h1.short (by have := h1.length_le; simp at this; omega)
        rw [fold_no_nl cl c j (hnl j hj0)]
        exact ⟨[], by simp, fun l hl => by simp at hl; subst hl; exact hline j hj0⟩
    · -- the cut covers the record's line whole and goes on
      obtain ⟨j0, c', rfl, h0, _, hc'⟩ := h1.last (by simpa using hl1)
      rw [List.foldl_append, List.foldl_append, fold_no_nl cl c j0 (hnl j0 h0)]
      rcases hc' with rfl | rfl
      · have hs : List.foldl (step F) (cl, c ++ j0) [F.nl] = (cl ++ [c ++ j0], []) := by simp [step]
        rw [hs]
        obtain ⟨new, hn, hf⟩ := ih j2 (cl ++ [c ++ j0]) [] (Or.inl rfl) h2
        refine ⟨[c ++ j0] ++ new, by rw [hn]; simp, ?_⟩
        intro l hl
        simp only [List.mem_append, List.mem_singleton] at hl
        rcases hl with (rfl | hl) | hl
        · exact hline j0 h0
        · exact (hf l (List.mem_append_left _ hl)).mono (fun x hx => List.mem_cons_of_mem _ hx)
        · exact (hf l (by simp [hl])).mono (fun x hx => List.mem_cons_of_mem _ hx)
      · have hs : List.foldl (step F) (cl, c ++ j0) [F.zero] = (cl, c ++ j0 ++ [F.zero]) := by
          simp [step, F.nl_ne_zero.symm]
        rw [hs]
        obtain ⟨new, hn, hf⟩ := ih j2 cl (c ++ j0 ++ [F.zero]) (Or.inr (by simp)) h2
        exact ⟨new, hn, fun l hl => (hf l hl).mono (fun x hx => List.mem_cons_of_mem _ hx)⟩

/-! ## The file across appends and cuts -/

theorem parse_nil : F.parse [] = none := by
  cases h : F.parse [] with
  | none => rfl
  | some y => exact absurd ((F.parse_iff _ _).1 h).symm (F.enc_ne y)

theorem parse_enc (r : R) : F.parse (F.enc r) = some r := (F.parse_iff _ _).2 rfl

theorem enc_parse {r y : R} (h : F.parse (F.enc r) = some y) : y = r := by
  rw [parse_enc] at h; cases h; rfl

theorem scan_append (a b : List Nat) : scan F (a ++ b) = b.foldl (step F) (scan F a) := by
  simp [scan, List.foldl_append]

/-- After the newline an append writes first, the open line is empty and the closed lines are the old ones, with the
old open line if it wasn't empty. -/
theorem fold_fix (f : List Nat) :
    (fix F f).foldl (step F) (scan F f) =
      (if (scan F f).2 = [] then (scan F f).1 else (scan F f).1 ++ [(scan F f).2], []) := by
  rw [fix_eq]
  by_cases h : (scan F f).2 = []
  · simp only [h, ite_true, List.foldl_nil]; exact Prod.ext rfl h
  · simp [h, step]

/-- Every record whose append completed is found at every later start. -/
theorem found {s0 s : St R} (h0 : s0.done = []) (hr : Reach F s0 s) : ∀ r ∈ s.done, r ∈ records F s.file := by
  have inv : ∀ r ∈ s.done, F.enc r ∈ (scan F s.file).1 := by
    induction hr with
    | refl => intro r hr; rw [h0] at hr; simp at hr
    | @step s _ _ st ih =>
      cases st with
      | append rs =>
        intro r hr
        simp only [List.append_assoc, scan_append, List.foldl_append] at ⊢
        rw [fold_fix]
        rw [show (if (scan F s.file).2 = [] then (scan F s.file).1 else (scan F s.file).1 ++ [(scan F s.file).2],
            ([] : List Nat)) = ((if (scan F s.file).2 = [] then (scan F s.file).1
              else (scan F s.file).1 ++ [(scan F s.file).2]), []) from rfl, fold_body]
        simp only [List.mem_append] at hr
        rcases hr with hr | hr
        · have := ih r hr
          apply List.mem_append_left
          split <;> simp [this]
        · exact List.mem_append_right _ (List.mem_map_of_mem hr)
      | cut rs j _ =>
        intro r hr
        obtain ⟨new, hn⟩ := fold_grows (F := F) (scan F s.file) j
        rw [scan_append, hn]
        exact List.mem_append_left _ (ih r hr)
  intro r hr
  unfold records lines
  exact List.mem_filterMap.2 ⟨F.enc r, List.mem_append_left _ (inv r hr), parse_enc r⟩

/-- What a start may find in state `s`: a record of the first file, or one written whole. -/
def Ok (s0 s : St R) (y : R) : Prop := y ∈ records F s0.file ∨ y ∈ s.done ∨ y ∈ s.cut

/-- Every record found was in the file at the first start, or was written whole by an append, completed or cut. -/
theorem only_written {s0 s : St R} (hr : Reach F s0 s) :
    ∀ y ∈ records F s.file, Ok (F := F) s0 s y := by
  have inv : ∀ l ∈ lines F s.file, ∀ y, F.parse l = some y → Ok (F := F) s0 s y := by
    induction hr with
    | refl =>
      intro l hl y hy
      exact Or.inl (List.mem_filterMap.2 ⟨l, hl, hy⟩)
    | @step s _ _ st ih =>
      cases st with
      | append rs =>
        have grow : ∀ y, Ok (F := F) s0 s y → Ok (F := F) s0 ⟨s.file ++ fix F s.file ++ body F rs, s.done ++ rs, s.cut⟩ y :=
          fun y h => by rcases h with h | h | h
                        · exact Or.inl h
                        · exact Or.inr (Or.inl (List.mem_append_left _ h))
                        · exact Or.inr (Or.inr h)
        intro l hl y hy
        simp only [lines, List.append_assoc, scan_append, List.foldl_append] at hl
        rw [fold_fix] at hl
        rw [show (if (scan F s.file).2 = [] then (scan F s.file).1 else (scan F s.file).1 ++ [(scan F s.file).2],
            ([] : List Nat)) = ((if (scan F s.file).2 = [] then (scan F s.file).1
              else (scan F s.file).1 ++ [(scan F s.file).2]), []) from rfl, fold_body] at hl
        simp only [List.mem_append, List.mem_singleton, List.mem_map] at hl
        rcases hl with (hl | ⟨r, hr, rfl⟩) | rfl
        · apply grow
          refine ih l ?_ y hy
          unfold lines
          split at hl
          · exact List.mem_append_left _ hl
          · simp only [List.mem_append, List.mem_singleton] at hl
            rcases hl with hl | rfl
            · exact List.mem_append_left _ hl
            · exact List.mem_append_right _ (List.mem_singleton_self _)
        · have := enc_parse hy; subst this
          exact Or.inr (Or.inl (List.mem_append_right _ hr))
        · rw [parse_nil] at hy; cases hy
      | cut rs j hj =>
        have grow : ∀ y, Ok (F := F) s0 s y → Ok (F := F) s0 ⟨s.file ++ j, s.done, s.cut ++ rs⟩ y :=
          fun y h => by rcases h with h | h | h
                        · exact Or.inl h
                        · exact Or.inr (Or.inl h)
                        · exact Or.inr (Or.inr (List.mem_append_left _ h))
        have fromCut : ∀ l, Fine (F := F) rs l → ∀ y, F.parse l = some y →
            Ok (F := F) s0 ⟨s.file ++ j, s.done, s.cut ++ rs⟩ y :=
          fun l hl y hy => Or.inr (Or.inr (List.mem_append_right _ (hl.parse hy)))
        have old : ∀ l ∈ (scan F s.file).1, ∀ y, F.parse l = some y →
            Ok (F := F) s0 ⟨s.file ++ j, s.done, s.cut ++ rs⟩ y :=
          fun l hl y hy => grow y (ih l (List.mem_append_left _ hl) y hy)
        have oldOpen : ∀ y, F.parse (scan F s.file).2 = some y →
            Ok (F := F) s0 ⟨s.file ++ j, s.done, s.cut ++ rs⟩ y :=
          fun y hy => grow y (ih _ (List.mem_append_right _ (List.mem_singleton_self _)) y hy)
        intro l hl y hy
        unfold lines at hl
        rw [scan_append] at hl
        rw [fix_eq] at hj
        by_cases hc : (scan F s.file).2 = []
        · simp only [hc, ite_true, List.nil_append] at hj
          have hs : scan F s.file = ((scan F s.file).1, []) := Prod.ext rfl hc
          rw [hs] at hl
          obtain ⟨new, hn, hf⟩ := fold_cut rs j (scan F s.file).1 [] (Or.inl rfl) hj
          rw [hn] at hl
          simp only [List.mem_append] at hl
          rcases hl with (hl | hl) | hl
          · exact old l hl y hy
          · exact fromCut l (hf l (List.mem_append_left _ hl)) y hy
          · exact fromCut l (hf l (List.mem_append_right _ hl)) y hy
        · simp only [hc, ite_false] at hj
          cases hj with
          | nil =>
            simp only [List.foldl_nil, List.mem_append, List.mem_singleton] at hl
            rcases hl with hl | rfl
            · exact old l hl y hy
            · exact oldOpen y hy
          | cons x _ j' _ hx hj' =>
            have hs : scan F s.file = ((scan F s.file).1, (scan F s.file).2) := rfl
            rw [List.foldl_cons, hs] at hl
            rcases hx with rfl | rfl
            · have h1 : step F ((scan F s.file).1, (scan F s.file).2) F.nl =
                  ((scan F s.file).1 ++ [(scan F s.file).2], []) := by simp [step]
              rw [h1] at hl
              obtain ⟨new, hn, hf⟩ := fold_cut rs j' _ [] (Or.inl rfl) hj'
              rw [hn] at hl
              simp only [List.mem_append, List.mem_singleton] at hl
              rcases hl with ((hl | rfl) | hl) | hl
              · exact old l hl y hy
              · exact oldOpen y hy
              · exact fromCut l (hf l (List.mem_append_left _ hl)) y hy
              · exact fromCut l (hf l (by simp [hl])) y hy
            · have h1 : step F ((scan F s.file).1, (scan F s.file).2) F.zero =
                  ((scan F s.file).1, (scan F s.file).2 ++ [F.zero]) := by simp [step, F.nl_ne_zero.symm]
              rw [h1] at hl
              obtain ⟨new, hn, hf⟩ := fold_cut rs j' (scan F s.file).1 ((scan F s.file).2 ++ [F.zero])
                (Or.inr (by simp)) hj'
              rw [hn] at hl
              simp only [List.mem_append] at hl
              rcases hl with (hl | hl) | hl
              · exact old l hl y hy
              · exact fromCut l (hf l (List.mem_append_left _ hl)) y hy
              · exact fromCut l (hf l (List.mem_append_right _ hl)) y hy
  intro y hy
  obtain ⟨l, hl, hp⟩ := List.mem_filterMap.1 hy
  exact inv l hl y hp

/-! ## Without the newline first -/

/-- A small format: record `r` is the line `1, r + 11`; the newline is 10, the zero byte 0. -/
def exParse (l : List Nat) : Option Nat :=
  match l with
  | [a, x] => if a = 1 ∧ 11 ≤ x then some (x - 11) else none
  | _ => none

def ex : Format Nat where
  enc r := [1, r + 11]
  parse := exParse
  nl := 10
  zero := 0
  parse_iff l r := by
    match l with
    | [] => simp [exParse]
    | [_] => simp [exParse]
    | [a, x] =>
      show (if a = 1 ∧ 11 ≤ x then some (x - 11) else none) = some r ↔ [a, x] = [1, r + 11]
      simp only [List.cons.injEq, and_true]
      split
      · rename_i h
        obtain ⟨rfl, hx⟩ := h
        simp only [Option.some.injEq, true_and]; omega
      · rename_i h
        constructor
        · intro h'; cases h'
        · intro ⟨h1, h2⟩; exact absurd ⟨h1, by omega⟩ h
    | _ :: _ :: _ :: _ => simp [exParse]
  enc_ne r := by simp
  nl_enc r := by simp
  zero_enc r := by simp
  prefix_free a b t h := by simp at h; exact h.2
  nl_ne_zero := by decide

/-- Without the newline first: a cut leaves the first byte of record 0's line; record 1's append then completes,
and a start doesn't find it. With the newline first it does. -/
theorem without_newline_loses :
    Damaged ex.zero [1] (fix ex [] ++ body ex [0]) ∧
      1 ∉ records ex ([1] ++ body ex [1]) ∧ 1 ∈ records ex ([1] ++ fix ex [1] ++ body ex [1]) := by
  refine ⟨.cons 1 1 [] _ (Or.inl rfl) (.nil _), by decide, by decide⟩

end Lines

end Keylog
