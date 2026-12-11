import Keylog.Run

/-!
# The phone's admin log

The phone, as an admin device, keeps a file of records (signer key, owner, number, digest, request, answer, check),
one per line. A place is (signer, owner, number). On its one worker thread, for each request:
1. It reads the log. If it is damaged, the phone signs nothing.
2. It refuses when a record at the place has another digest.
3. It signs.
4. It writes the whole new log: every record it read, then the answer's records, to a temporary file, which it
   syncs, renames over the log, and then syncs the folder.
5. It shows the answer only after all of that returned.
A stored answer can be shown again, and the same request again signs the same bytes and writes nothing.

Two questions, two parts:
- `phone`: steps 1 to 5 are a signer of `Run.lean` that takes one request at a time and checks storage, so at most
  one digest per place leaves it (`phone_safe`, by `safe_of_exclusive`). Its check refuses when any record at the
  place has another digest, which only refuses more than the model's lookup. An update to new words also writes a
  record under the new key in the same write; that place is checked in the same step (read, not modelled).
- The file (`File`): `Run.lean` takes a completed write as durable, and a failed one as adding records. Here the log
  is bytes: the record lines, then an end line with their count and a hash of them. A write builds the whole new text
  from what it read, a cut may leave anything in the temporary file, and the rename is atomic. A start reads the log
  only, and anything but a text the phone writes reads as damaged.
  - `File.reads`: the log always reads; what it reads holds every record whose answer was shown, and only records
    of the first log or ones a write wrote whole.
  - `File.exact`: a file reads only if it is exactly the text of what it reads.
  - `File.truncated`, `File.removed`: a log cut short anywhere, or with one record's line taken out, reads as damaged.
  - `File.flip`: one changed byte in a log reads as damaged, or two different line bodies have the same check.
  - `File.marked_has_log`, `File.deleted`: the phone writes a marker once the log exists (the empty log first). So
    without a fault a missing log never reads as damaged, and a log deleted once the marker is there does.
  - `File.damaged_stays`: a log that reads as damaged stays so; no write starts from it.
-/

namespace Keylog

/-- The phone: one worker thread; it reads the log every time; a record only where the place is free (it checked on
the same thread just before); the answer shown once the write returned; it reads every record at a start. -/
def phone : Signer := ⟨.ifAbsent, .afterAppend, true, .storage, .firstWins, false⟩

theorem phone_safe {K V : Type} [DecidableEq K] [DecidableEq V] {s0 s : St K V} (h0 : Start phone s0)
    (hr : Reach phone s0 s) : Safe s :=
  safe_of_exclusive rfl (Or.inl rfl) h0 hr

namespace File

/-- The line format. Bytes are `Nat`s. A record's line is its body, then its check: in the app the body is
"signer owner number digest request answer" and the check is " 0x" and the keccak-256 of the body in hex. The end line
is "end", the count and the keccak-256 of the record lines (`endl`). -/
structure Format (R : Type) where
  body : R → List Nat
  check : List Nat → List Nat
  parse : List Nat → Option R
  nl : Nat
  endl : List Nat → Nat → List Nat
  /-- A line reads only as the record whose line it is exactly. -/
  parse_iff : ∀ l r, parse l = some r ↔ l = body r ++ check (body r)
  nl_body : ∀ r, nl ∉ body r
  nl_check : ∀ b, nl ∉ check b
  nl_endl : ∀ b n, nl ∉ endl b n
  /-- Every check has the same length. -/
  check_len : ∀ b b', (check b).length = (check b').length
  /-- No line is a strict prefix of another: lines have a fixed number of fields, and the check is the last one. -/
  prefix_free : ∀ a b t, body a ++ check (body a) ++ t = body b ++ check (body b) → t = []
  /-- A record's line starts "0x", the end line "end". -/
  endl_not_line : ∀ r t b n, body r ++ check (body r) ++ t ≠ endl b n
  /-- The end line holds the count. -/
  endl_count : ∀ b n b' n', endl b n = endl b' n' → n = n'

variable {R : Type} (F : Format R)

/-- A record's line, without its newline. -/
def enc (r : R) : List Nat := F.body r ++ F.check (F.body r)

/-- The record lines of a log. -/
def lines (rs : List R) : List Nat := rs.flatMap fun r => enc F r ++ [F.nl]

/-- The text the phone writes. -/
def text (rs : List R) : List Nat := lines F rs ++ (F.endl (lines F rs) rs.length ++ [F.nl])

/-- Reading record lines, with the line read so far: every line must read. -/
def go (cur : List Nat) : List Nat → Option (List R)
  | [] => if cur = [] then some [] else none
  | b :: bs => if b = F.nl then (F.parse cur).bind fun r => (go [] bs).map (r :: ·) else go (cur ++ [b]) bs

/-- A text that ends with a newline, split before its last line: what comes before, and the last line. -/
def split (t : List Nat) : Option (List Nat × List Nat) :=
  match t.reverse with
  | [] => none
  | b :: s =>
    if b = F.nl then some ((s.dropWhile (· != F.nl)).reverse, (s.takeWhile (· != F.nl)).reverse) else none

/-- What a read finds: the records, or `none`, damaged. -/
def read (t : List Nat) : Option (List R) :=
  (split F t).bind fun be => (go F [] be.1).bind fun L => if be.2 = F.endl be.1 L.length then some L else none

/-- Reading the log, with the marker: a missing file is the empty log (never written, or the app's data cleared)
unless the marker is there, which the phone writes once a log exists. -/
def readLog : Option (List Nat) → Bool → Option (List R)
  | some t, _ => read F t
  | none, m => if m then none else some []

/-- The files: the log (`none`: missing), the temporary file the next log is written to, and the marker. -/
structure St (R : Type) where
  log : Option (List Nat)
  temp : List Nat
  mark : Bool
  /-- records whose answers were shown -/
  shown : List R
  /-- records written whole whose answers weren't shown -/
  unshown : List R

/-- A write reads the log; if it reads, it writes the records it read and the new ones. -/
inductive Step : St R → St R → Prop
  /-- cut before the rename: the temporary file holds anything -/
  | cut (s : St R) (t : List Nat) : Step s ⟨s.log, t, s.mark, s.shown, s.unshown⟩
  /-- renamed, but cut, or failed, before the answer was shown -/
  | renamed (s : St R) (rs new : List R) (h : readLog F s.log s.mark = some rs) :
      Step s ⟨some (text F (rs ++ new)), [], s.mark, s.shown, s.unshown ++ new⟩
  /-- the write returned and the answer was shown -/
  | done (s : St R) (rs new : List R) (h : readLog F s.log s.mark = some rs) :
      Step s ⟨some (text F (rs ++ new)), [], s.mark, s.shown ++ new, s.unshown⟩
  /-- the marker is written, once the log exists (the empty log is written first) -/
  | marked (s : St R) (h : s.log ≠ none) : Step s ⟨s.log, s.temp, true, s.shown, s.unshown⟩

inductive Reach (s0 : St R) : St R → Prop
  | refl : Reach s0 s0
  | step {s s' : St R} : Reach s0 s → Step F s s' → Reach s0 s'

/-! ## Reading -/

variable {F}

theorem nl_enc (r : R) : F.nl ∉ enc F r := by
  intro h
  rcases List.mem_append.1 h with h | h
  · exact F.nl_body r h
  · exact F.nl_check _ h

theorem parse_enc (r : R) : F.parse (enc F r) = some r := (F.parse_iff _ _).2 rfl

theorem enc_inj {a b : R} (h : enc F a = enc F b) : a = b := by
  have h1 := parse_enc (F := F) a
  rw [h, parse_enc] at h1
  cases h1; rfl

theorem enc_prefix {a b : R} {t : List Nat} (h : enc F a ++ t = enc F b) : t = [] := F.prefix_free a b t h

theorem endl_ne (r : R) (b : List Nat) (n : Nat) : F.endl b n ≠ enc F r := fun h =>
  F.endl_not_line r [] b n (by rw [List.append_nil]; exact h.symm)

theorem lines_nil : lines F [] = [] := rfl

theorem lines_cons (r : R) (L : List R) : lines F (r :: L) = enc F r ++ F.nl :: lines F L := by simp [lines]

theorem lines_append (A B : List R) : lines F (A ++ B) = lines F A ++ lines F B := by simp [lines]

theorem go_app (c x rest : List Nat) (hx : F.nl ∉ x) : go F c (x ++ rest) = go F (c ++ x) rest := by
  induction x generalizing c with
  | nil => simp
  | cons b x ih =>
    have hb : b ≠ F.nl := fun h => hx (h ▸ List.mem_cons_self ..)
    rw [List.cons_append, go, ite_eq_right hb, ih _ (fun h => hx (List.mem_cons_of_mem _ h))]
    simp

theorem go_line (l rest : List Nat) (hl : F.nl ∉ l) :
    go F [] (l ++ F.nl :: rest) = (F.parse l).bind fun r => (go F [] rest).map (r :: ·) := by
  rw [go_app [] l _ hl, List.nil_append, go, ite_eq_left rfl]

theorem go_lines (L : List R) : go F [] (lines F L) = some L := by
  induction L with
  | nil => rfl
  | cons r L ih => rw [lines_cons, go_line _ _ (nl_enc r), parse_enc]; simp [ih]

theorem go_some (c B : List Nat) (L : List R) (h : go F c B = some L) : c ++ B = lines F L := by
  induction B generalizing c L with
  | nil =>
    unfold go at h
    by_cases hc : c = []
    · rw [ite_eq_left hc] at h; cases h; simp [hc, lines_nil]
    · rw [ite_eq_right hc] at h; cases h
  | cons b B ih =>
    unfold go at h
    by_cases hb : b = F.nl
    · rw [ite_eq_left hb] at h
      cases hp : F.parse c with
      | none => rw [hp] at h; cases h
      | some r =>
        rw [hp] at h
        cases hg : go F [] B with
        | none => rw [hg] at h; cases h
        | some L0 =>
          rw [hg] at h; cases h
          have h1 := ih [] L0 hg
          rw [List.nil_append] at h1
          rw [lines_cons, ← h1, hb, (F.parse_iff c r).1 hp]
          rfl
    · rw [ite_eq_right hb] at h
      have := ih _ _ h
      simpa using this

theorem lines_rev (L : List R) : (lines F L).reverse = [] ∨ ∃ s, (lines F L).reverse = F.nl :: s := by
  induction L with
  | nil => exact Or.inl rfl
  | cons r L ih =>
    right
    rw [lines_cons]
    rcases ih with h | ⟨s, h⟩
    · exact ⟨(enc F r).reverse, by simp [List.reverse_append, h]⟩
    · exact ⟨s ++ F.nl :: (enc F r).reverse, by simp [List.reverse_append, h]⟩

theorem split_eq (B e : List Nat) (hB : B.reverse = [] ∨ ∃ s, B.reverse = F.nl :: s) (he : F.nl ∉ e) :
    split F (B ++ (e ++ [F.nl])) = some (B, e) := by
  have hr : (B ++ (e ++ [F.nl])).reverse = F.nl :: (e.reverse ++ B.reverse) := by simp [List.reverse_append]
  have hp : ∀ a ∈ e.reverse, (a != F.nl) = true := by
    intro a ha
    have : a ≠ F.nl := fun h' => he (h' ▸ List.mem_reverse.1 ha)
    simpa using this
  have ht : (B.reverse).takeWhile (· != F.nl) = [] := by
    rcases hB with h | ⟨s, h⟩ <;> rw [h] <;> simp
  have hd : (B.reverse).dropWhile (· != F.nl) = B.reverse := by
    rcases hB with h | ⟨s, h⟩ <;> rw [h] <;> simp
  unfold split
  rw [hr]
  simp only [List.takeWhile_append_of_pos hp, List.dropWhile_append_of_pos hp, ht, hd,
    List.append_nil, List.reverse_reverse, ↓reduceIte]

theorem split_some {t B e : List Nat} (h : split F t = some (B, e)) : t = B ++ (e ++ [F.nl]) ∧ F.nl ∉ e := by
  unfold split at h
  cases ht : t.reverse with
  | nil => rw [ht] at h; cases h
  | cons b s =>
    rw [ht] at h
    dsimp only at h
    by_cases hb : b = F.nl
    · rw [ite_eq_left hb] at h
      cases h
      constructor
      · have h1 : t = (b :: s).reverse := by rw [← ht, List.reverse_reverse]
        rw [h1, hb, List.reverse_cons, ← List.append_assoc, ← List.reverse_append, List.takeWhile_append_dropWhile]
      · intro hm
        have := List.all_eq_true.1 (List.all_takeWhile (p := (· != F.nl)) (l := s)) _ (List.mem_reverse.1 hm)
        simp at this
    · rw [ite_eq_right hb] at h; cases h

theorem read_text (L : List R) : read F (text F L) = some L := by
  unfold read text
  rw [split_eq _ _ (lines_rev L) (F.nl_endl _ _)]
  simp [go_lines]

/-- A file reads only if it is exactly the text of what it reads. -/
theorem exact {t : List Nat} {L : List R} (h : read F t = some L) : t = text F L := by
  unfold read at h
  cases hs : split F t with
  | none => rw [hs] at h; cases h
  | some be =>
    obtain ⟨B, e⟩ := be
    rw [hs] at h
    obtain ⟨rfl, _⟩ := split_some hs
    simp only [Option.bind_some] at h
    cases hg : go F [] B with
    | none => rw [hg] at h; cases h
    | some L0 =>
      rw [hg] at h
      simp only [Option.bind_some] at h
      by_cases he : e = F.endl B L0.length
      · rw [ite_eq_left he] at h; cases h
        have hB := go_some [] B _ hg
        rw [List.nil_append] at hB
        rw [he, hB]; rfl
      · rw [ite_eq_right he] at h; cases h

/-- Two texts that split the same way at their newlines are the same lines. -/
theorem cut_nl {x y x' y' : List Nat} (hx : F.nl ∉ x) (hx' : F.nl ∉ x') (h : x ++ F.nl :: y = x' ++ F.nl :: y') :
    x = x' ∧ y = y' := by
  induction x generalizing x' with
  | nil =>
    cases x' with
    | nil => simp at h; exact ⟨rfl, h⟩
    | cons a x' =>
      simp only [List.nil_append, List.cons_append, List.cons.injEq] at h
      exact absurd (h.1 ▸ List.mem_cons_self ..) hx'
  | cons a x ih =>
    cases x' with
    | nil =>
      simp only [List.nil_append, List.cons_append, List.cons.injEq] at h
      exact absurd (h.1 ▸ List.mem_cons_self ..) hx
    | cons a' x' =>
      simp only [List.cons_append, List.cons.injEq] at h
      obtain ⟨h1, h2⟩ := ih (fun m => hx (List.mem_cons_of_mem _ m)) (fun m => hx' (List.mem_cons_of_mem _ m)) h.2
      exact ⟨by rw [h.1, h1], h2⟩

/-- Record lines, then a line `e` that isn't a record's: that is how a text ends, and where. -/
theorem uniq (A A' : List R) (e e' s : List Nat) (he : F.nl ∉ e) (he' : F.nl ∉ e') (hr : ∀ r, e ≠ enc F r)
    (h : lines F A ++ (e ++ F.nl :: s) = lines F A' ++ (e' ++ [F.nl])) : A = A' ∧ e = e' ∧ s = [] := by
  induction A generalizing A' with
  | nil =>
    cases A' with
    | nil =>
      simp only [lines_nil, List.nil_append] at h
      obtain ⟨h1, h2⟩ := cut_nl he he' h
      exact ⟨rfl, h1, h2⟩
    | cons a' A' =>
      simp only [lines_nil, List.nil_append, lines_cons, List.append_assoc, List.cons_append] at h
      exact absurd (cut_nl he (nl_enc a') h).1 (hr a')
  | cons a A ih =>
    cases A' with
    | nil =>
      simp only [lines_nil, List.nil_append, lines_cons, List.append_assoc, List.cons_append] at h
      have h2 := (cut_nl (nl_enc a) he' h).2
      simp at h2
    | cons a' A' =>
      simp only [lines_cons, List.append_assoc, List.cons_append] at h
      obtain ⟨h1, h2⟩ := cut_nl (nl_enc a) (nl_enc a') h
      obtain ⟨hA, he1, hs⟩ := ih A' h2
      exact ⟨by rw [enc_inj h1, hA], he1, hs⟩

/-! ## The log across writes and cuts -/

/-- The log always reads. What it reads holds every record whose answer was shown, and only records of the first
log or ones a write wrote whole. -/
theorem reads {s0 s : St R} {L0 : List R} (h0 : readLog F s0.log s0.mark = some L0)
    (hs : s0.shown = []) (hr : Reach F s0 s) :
    ∃ L, readLog F s.log s.mark = some L ∧ (∀ r ∈ s.shown, r ∈ L) ∧
      ∀ r ∈ L, r ∈ L0 ∨ r ∈ s.shown ∨ r ∈ s.unshown := by
  induction hr with
  | refl => exact ⟨L0, h0, by simp [hs], fun r hr => Or.inl hr⟩
  | @step s1 _ _ st ih =>
    obtain ⟨L, hL, hsh, hin⟩ := ih
    cases st with
    | cut t => exact ⟨L, hL, hsh, hin⟩
    | marked h =>
      refine ⟨L, ?_, hsh, hin⟩
      cases hl : s1.log with
      | none => exact absurd hl h
      | some t => rw [hl] at hL; exact hL
    | renamed rs new h =>
      rw [hL] at h; cases h
      refine ⟨L ++ new, read_text _, fun r hr => List.mem_append_left _ (hsh r hr), fun r hr => ?_⟩
      rcases List.mem_append.1 hr with hr | hr
      · rcases hin r hr with h | h | h
        · exact Or.inl h
        · exact Or.inr (Or.inl h)
        · exact Or.inr (Or.inr (List.mem_append_left _ h))
      · exact Or.inr (Or.inr (List.mem_append_right _ hr))
    | done rs new h =>
      rw [hL] at h; cases h
      refine ⟨L ++ new, read_text _, fun r hr => ?_, fun r hr => ?_⟩
      · rcases List.mem_append.1 hr with hr | hr
        · exact List.mem_append_left _ (hsh r hr)
        · exact List.mem_append_right _ hr
      · rcases List.mem_append.1 hr with hr | hr
        · rcases hin r hr with h | h | h
          · exact Or.inl h
          · exact Or.inr (Or.inl (List.mem_append_left _ h))
          · exact Or.inr (Or.inr h)
        · exact Or.inr (Or.inl (List.mem_append_right _ hr))

/-- The marker is there only once the log is: without a fault, a missing log never reads as damaged. -/
theorem marked_has_log {s0 s : St R} (h0 : s0.mark = true → s0.log ≠ none) (hr : Reach F s0 s) :
    s.mark = true → s.log ≠ none := by
  induction hr with
  | refl => exact h0
  | step _ st ih =>
    cases st with
    | cut t => exact ih
    | marked h => exact fun _ => h
    | renamed rs new h => intro _ h'; cases h'
    | done rs new h => intro _ h'; cases h'

/-! ## Damage -/

/-- A log deleted once the marker is there reads as damaged. -/
theorem deleted : readLog F none true = none := rfl

/-- A log that reads as damaged stays as it is: no write starts from it, so the phone signs nothing more. -/
theorem damaged_stays {s s' : St R} (h : readLog F s.log s.mark = none) (hr : Reach F s s') :
    readLog F s'.log s'.mark = none := by
  induction hr with
  | refl => exact h
  | @step s1 _ _ st ih =>
    cases st with
    | cut t => exact ih
    | marked hl =>
      cases hs : s1.log with
      | none => exact absurd hs hl
      | some t => rw [hs] at ih; exact ih
    | renamed rs new h' => rw [ih] at h'; cases h'
    | done rs new h' => rw [ih] at h'; cases h'

/-- A log cut short anywhere, to nothing too, reads as damaged. -/
theorem truncated (L : List R) (t s : List Nat) (hs : s ≠ []) (h : t ++ s = text F L) : read F t = none := by
  cases hrd : read F t with
  | none => rfl
  | some L' =>
    exfalso
    rw [exact hrd] at h
    unfold text at h
    cases s with
    | nil => exact hs rfl
    | cons b s =>
      have h2 : lines F L' ++ (F.endl (lines F L') L'.length ++ F.nl :: (b :: s)) =
          lines F L ++ (F.endl (lines F L) L.length ++ [F.nl]) := by rw [← h]; simp
      have := (uniq _ _ _ _ _ (F.nl_endl _ _) (F.nl_endl _ _) (fun r => endl_ne r _ _) h2).2.2
      cases this

/-- A log with one record's line taken out reads as damaged. -/
theorem removed (L1 L2 : List R) (r : R) :
    read F (lines F L1 ++ lines F L2 ++
      (F.endl (lines F (L1 ++ r :: L2)) (L1 ++ r :: L2).length ++ [F.nl])) = none := by
  cases hrd : read F (lines F L1 ++ lines F L2 ++
      (F.endl (lines F (L1 ++ r :: L2)) (L1 ++ r :: L2).length ++ [F.nl])) with
  | none => rfl
  | some L' =>
    exfalso
    have h := exact hrd
    unfold text at h
    rw [← lines_append] at h
    obtain ⟨hL, he, _⟩ := uniq _ _ _ _ _ (F.nl_endl _ _) (F.nl_endl _ _) (fun r => endl_ne r _ _) h.symm
    have := F.endl_count _ _ _ _ he
    rw [hL, List.length_append, List.length_append, List.length_cons] at this
    exact Nat.succ_ne_self _ (Nat.add_left_cancel this).symm

/-- A byte of a log's record lines is a byte of a record's line, or the newline after one. -/
theorem locate (L : List R) (u v : List Nat) (x : Nat) (h : lines F L = u ++ x :: v) :
    ∃ L1 r L2, L = L1 ++ r :: L2 ∧
      ((∃ p q, enc F r = p ++ x :: q ∧ u = lines F L1 ++ p ∧ v = q ++ F.nl :: lines F L2) ∨
        (x = F.nl ∧ u = lines F L1 ++ enc F r ∧ v = lines F L2)) := by
  induction L generalizing u with
  | nil => cases u <;> simp [lines] at h
  | cons r L ih =>
    rw [lines_cons] at h
    rcases List.append_eq_append_iff.1 h with ⟨a, hu, ha⟩ | ⟨c, he, hc⟩
    · cases a with
      | nil =>
        simp only [List.nil_append, List.cons.injEq] at ha
        obtain ⟨rfl, rfl⟩ := ha
        exact ⟨[], r, L, rfl, Or.inr ⟨rfl, by simp [hu, lines], rfl⟩⟩
      | cons y a =>
        simp only [List.cons_append, List.cons.injEq] at ha
        obtain ⟨rfl, ha⟩ := ha
        obtain ⟨L1, r', L2, hL, hx⟩ := ih a ha
        refine ⟨r :: L1, r', L2, by rw [hL]; rfl, ?_⟩
        rcases hx with ⟨p, q, he, hu', hv⟩ | ⟨hxn, hu', hv⟩
        · exact Or.inl ⟨p, q, he, by rw [hu, hu', lines_cons]; simp, hv⟩
        · exact Or.inr ⟨hxn, by rw [hu, hu', lines_cons]; simp, hv⟩
    · cases c with
      | nil =>
        simp only [List.append_nil] at he
        simp only [List.nil_append, List.cons.injEq] at hc
        obtain ⟨rfl, rfl⟩ := hc
        exact ⟨[], r, L, rfl, Or.inr ⟨rfl, by simp [he, lines], rfl⟩⟩
      | cons y c =>
        simp only [List.cons_append, List.cons.injEq] at hc
        obtain ⟨rfl, rfl⟩ := hc
        exact ⟨[], r, L, rfl, Or.inl ⟨u, c, he, by simp [lines], rfl⟩⟩

/-- A byte of a log's text is a byte of a record's line, the newline after one, a byte of the end line, or the last
newline. -/
theorem locateText (L : List R) (u v : List Nat) (x : Nat) (h : text F L = u ++ x :: v) :
    (∃ L1 r L2 p q, L = L1 ++ r :: L2 ∧ enc F r = p ++ x :: q ∧ u = lines F L1 ++ p ∧
        v = q ++ F.nl :: (lines F L2 ++ (F.endl (lines F L) L.length ++ [F.nl]))) ∨
    (∃ L1 r L2, L = L1 ++ r :: L2 ∧ x = F.nl ∧ u = lines F L1 ++ enc F r ∧
        v = lines F L2 ++ (F.endl (lines F L) L.length ++ [F.nl])) ∨
    (∃ e1 e2, F.endl (lines F L) L.length = e1 ++ x :: e2 ∧ u = lines F L ++ e1 ∧ v = e2 ++ [F.nl]) ∨
    (x = F.nl ∧ u = lines F L ++ F.endl (lines F L) L.length ∧ v = []) := by
  unfold text at h
  rcases List.append_eq_append_iff.1 h with ⟨a, hu, ha⟩ | ⟨c, hl, hc⟩
  · rcases List.append_eq_append_iff.1 ha with ⟨a2, ha2, h2⟩ | ⟨c2, he2, hc2⟩
    · cases a2 with
      | nil =>
        simp only [List.nil_append, List.cons.injEq] at h2
        obtain ⟨rfl, rfl⟩ := h2
        exact Or.inr (Or.inr (Or.inr ⟨rfl, by rw [hu, ha2, List.append_nil], rfl⟩))
      | cons y a2 => simp at h2
    · cases c2 with
      | nil =>
        simp only [List.nil_append, List.cons.injEq] at hc2
        obtain ⟨rfl, rfl⟩ := hc2
        exact Or.inr (Or.inr (Or.inr ⟨rfl, by rw [hu, he2, List.append_nil], rfl⟩))
      | cons y c2 =>
        simp only [List.cons_append, List.cons.injEq] at hc2
        obtain ⟨rfl, rfl⟩ := hc2
        exact Or.inr (Or.inr (Or.inl ⟨a, c2, he2, hu, rfl⟩))
  · cases c with
    | nil =>
      simp only [List.append_nil] at hl
      simp only [List.nil_append] at hc
      cases hE : F.endl (lines F L) L.length with
      | nil =>
        rw [hE] at hc
        simp only [List.nil_append, List.cons.injEq] at hc
        obtain ⟨rfl, rfl⟩ := hc
        exact Or.inr (Or.inr (Or.inr ⟨rfl, by rw [hl, List.append_nil], rfl⟩))
      | cons y E1 =>
        rw [hE] at hc
        simp only [List.cons_append, List.cons.injEq] at hc
        obtain ⟨rfl, rfl⟩ := hc
        exact Or.inr (Or.inr (Or.inl ⟨[], E1, rfl, by rw [hl, List.append_nil], rfl⟩))
    | cons y c =>
      simp only [List.cons_append, List.cons.injEq] at hc
      obtain ⟨rfl, rfl⟩ := hc
      obtain ⟨L1, r, L2, hL, hx⟩ := locate L u c x hl
      rcases hx with ⟨p, q, he, hu, hv⟩ | ⟨hxn, hu, hv⟩
      · exact Or.inl ⟨L1, r, L2, p, q, hL, he, hu, by rw [hv]; simp⟩
      · exact Or.inr (Or.inl ⟨L1, r, L2, hL, hxn, hu, by rw [hv]⟩)

/-- One changed byte in a log reads as damaged, or two different line bodies have the same check. -/
theorem flip (L : List R) (u v : List Nat) (x c : Nat) (h : text F L = u ++ x :: v) (hc : c ≠ x) :
    read F (u ++ c :: v) = none ∨ ∃ b b', b ≠ b' ∧ F.check b = F.check b' := by
  cases hrd : read F (u ++ c :: v) with
  | none => exact Or.inl rfl
  | some L' =>
    have ht := exact hrd
    unfold text at ht
    have hE' : F.nl ∉ F.endl (lines F L') L'.length := F.nl_endl _ _
    have hE'r : ∀ r, F.endl (lines F L') L'.length ≠ enc F r := fun r => endl_ne r _ _
    have hE : F.nl ∉ F.endl (lines F L) L.length := F.nl_endl _ _
    rcases locateText L u v x h with ⟨L1, r, L2, p, q, hL, he, rfl, rfl⟩ | ⟨L1, r, L2, hL, rfl, rfl, rfl⟩ |
      ⟨e1, e2, hEx, rfl, rfl⟩ | ⟨rfl, rfl, rfl⟩
    · -- a byte of `r`'s line
      have hp : F.nl ∉ p := fun m => nl_enc r (he ▸ List.mem_append_left _ m)
      have hq : F.nl ∉ q := fun m => nl_enc r (he ▸ List.mem_append_right _ (List.mem_cons_of_mem _ m))
      by_cases hcn : c = F.nl
      · -- the line ends early: what is left of it isn't a record's line
        subst hcn
        exfalso
        have hpr : ∀ r', p ≠ enc F r' := fun r' hp' => by
          have := enc_prefix (F := F) (a := r') (b := r) (t := x :: q) (by rw [← hp', he])
          cases this
        have h2 : lines F L1 ++ (p ++ F.nl :: (q ++ F.nl :: (lines F L2 ++
            (F.endl (lines F L) L.length ++ [F.nl])))) = lines F L' ++ (F.endl (lines F L') L'.length ++ [F.nl]) := by
          rw [← ht]; simp
        have := (uniq _ _ _ _ _ hp hE' hpr h2).2.2
        simp at this
      · have hl : F.nl ∉ p ++ c :: q := by
          intro m; rcases List.mem_append.1 m with m | m
          · exact hp m
          · rcases List.mem_cons.1 m with m | m
            · exact hcn m.symm
            · exact hq m
        cases hpp : F.parse (p ++ c :: q) with
        | none =>
          -- the changed line isn't a record's line
          exfalso
          have hmr : ∀ r', p ++ c :: q ≠ enc F r' := fun r' h' => by rw [h', parse_enc] at hpp; cases hpp
          have h2 : lines F L1 ++ ((p ++ c :: q) ++ F.nl :: (lines F L2 ++
              (F.endl (lines F L) L.length ++ [F.nl]))) =
              lines F L' ++ (F.endl (lines F L') L'.length ++ [F.nl]) := by
            rw [← ht]; simp
          have := (uniq _ _ _ _ _ hl hE' hmr h2).2.2
          simp at this
        | some r' =>
          -- it is another record's line: its check is the same, over another body
          right
          have he' := (F.parse_iff _ r').1 hpp
          have hr : F.body r ++ F.check (F.body r) = p ++ x :: q := he
          have hr' : F.body r' ++ F.check (F.body r') = p ++ c :: q := he'.symm
          have hlen : (F.body r).length = (F.body r').length := by
            have h1 := congrArg List.length hr
            have h2 := congrArg List.length hr'
            simp only [List.length_append, List.length_cons] at h1 h2
            have := F.check_len (F.body r) (F.body r')
            omega
          by_cases hn : p.length < (F.body r).length
          · refine ⟨F.body r, F.body r', fun hb => ?_, ?_⟩
            · have : p ++ x :: q = p ++ c :: q := by rw [← hr, ← hr', hb]
              simp at this; exact hc this.symm
            · have d1 := congrArg (List.drop (F.body r).length) hr
              have d2 := congrArg (List.drop (F.body r').length) hr'
              rw [List.drop_left] at d1 d2
              rw [d1, d2, ← hlen, List.drop_append, List.drop_append,
                List.drop_eq_nil_of_le (Nat.le_of_lt hn)]
              obtain ⟨k, hk⟩ : ∃ k, (F.body r).length - p.length = k + 1 :=
                ⟨_, (Nat.succ_pred_eq_of_pos (Nat.sub_pos_of_lt hn)).symm⟩
              rw [hk]; rfl
          · exfalso
            have hle : (F.body r).length ≤ p.length := Nat.le_of_not_lt hn
            have t1 := congrArg (List.take (F.body r).length) hr
            have t2 := congrArg (List.take (F.body r').length) hr'
            rw [List.take_left] at t1 t2
            rw [← hlen] at t2
            rw [List.take_append_of_le_length hle] at t1 t2
            have hb : F.body r = F.body r' := by rw [t1, t2]
            have : p ++ x :: q = p ++ c :: q := by rw [← hr, ← hr', hb]
            simp at this; exact hc this.symm
    · -- the newline after `r`'s line: it joins the next line
      exfalso
      cases L2 with
      | nil =>
        have hm : F.nl ∉ enc F r ++ c :: F.endl (lines F L) L.length := by
          intro m; rcases List.mem_append.1 m with m | m
          · exact nl_enc r m
          · rcases List.mem_cons.1 m with m | m
            · exact hc m.symm
            · exact hE m
        have hmr : ∀ r', enc F r ++ c :: F.endl (lines F L) L.length ≠ enc F r' := fun r' h' => by
          cases enc_prefix h'
        have h2 : lines F L1 ++ ((enc F r ++ c :: F.endl (lines F L) L.length) ++ F.nl :: []) =
            lines F L' ++ (F.endl (lines F L') L'.length ++ [F.nl]) := by
          rw [← ht]; simp [lines_nil]
        have := (uniq _ _ _ _ _ hm hE' hmr h2).2.1
        exact F.endl_not_line r (c :: F.endl (lines F L) L.length) _ _ this
      | cons r2 L3 =>
        have hm : F.nl ∉ enc F r ++ c :: enc F r2 := by
          intro m; rcases List.mem_append.1 m with m | m
          · exact nl_enc r m
          · rcases List.mem_cons.1 m with m | m
            · exact hc m.symm
            · exact nl_enc r2 m
        have hmr : ∀ r', enc F r ++ c :: enc F r2 ≠ enc F r' := fun r' h' => by cases enc_prefix h'
        have h2 : lines F L1 ++ ((enc F r ++ c :: enc F r2) ++ F.nl :: (lines F L3 ++
            (F.endl (lines F L) L.length ++ [F.nl]))) = lines F L' ++ (F.endl (lines F L') L'.length ++ [F.nl]) := by
          rw [← ht, lines_cons]; simp
        have := (uniq _ _ _ _ _ hm hE' hmr h2).2.2
        simp at this
    · -- a byte of the end line
      exfalso
      have he1 : F.nl ∉ e1 := fun m => hE (hEx ▸ List.mem_append_left _ m)
      have he2 : F.nl ∉ e2 := fun m => hE (hEx ▸ List.mem_append_right _ (List.mem_cons_of_mem _ m))
      by_cases hcn : c = F.nl
      · subst hcn
        cases hpp : F.parse e1 with
        | some r'' =>
          have := (F.parse_iff _ _).1 hpp
          exact F.endl_not_line r'' (x :: e2) (lines F L) L.length (by rw [hEx, this])
        | none =>
          have hmr : ∀ r', e1 ≠ enc F r' := fun r' h' => by rw [h', parse_enc] at hpp; cases hpp
          have h2 : lines F L ++ (e1 ++ F.nl :: (e2 ++ [F.nl])) =
              lines F L' ++ (F.endl (lines F L') L'.length ++ [F.nl]) := by rw [← ht]; simp
          have := (uniq _ _ _ _ _ he1 hE' hmr h2).2.2
          simp at this
      · have hm : F.nl ∉ e1 ++ c :: e2 := by
          intro m; rcases List.mem_append.1 m with m | m
          · exact he1 m
          · rcases List.mem_cons.1 m with m | m
            · exact hcn m.symm
            · exact he2 m
        have h2 : lines F L' ++ (F.endl (lines F L') L'.length ++ F.nl :: []) =
            lines F L ++ ((e1 ++ c :: e2) ++ [F.nl]) := by rw [← ht]; simp
        obtain ⟨hLL, hEm, _⟩ := uniq _ _ _ _ _ hE' hm hE'r h2
        rw [hLL, hEx] at hEm
        simp at hEm
        exact hc hEm.symm
    · -- the last newline
      exfalso
      have := congrArg List.getLast? ht
      simp at this
      exact hc this

/-! ## The assumptions hold together

A small format, so that the theorems above are about something: record `r` is the line `2, r + 3, 5` (body `2, r + 3`,
check `5`), the end line `1, n + 3`, the newline 0. -/

def exParse (l : List Nat) : Option Nat :=
  match l with
  | [a, y, c] => if a = 2 ∧ c = 5 ∧ 3 ≤ y then some (y - 3) else none
  | _ => none

def ex : Format Nat where
  body r := [2, r + 3]
  check _ := [5]
  parse := exParse
  nl := 0
  endl _ n := [1, n + 3]
  parse_iff l r := by
    match l with
    | [] => simp [exParse]
    | [_] => simp [exParse]
    | [_, _] => simp [exParse]
    | [a, y, c] =>
      show (if a = 2 ∧ c = 5 ∧ 3 ≤ y then some (y - 3) else none) = some r ↔ [a, y, c] = [2, r + 3] ++ [5]
      simp only [List.cons_append, List.nil_append, List.cons.injEq, and_true]
      split
      · rename_i hc
        obtain ⟨rfl, rfl, hy⟩ := hc
        simp only [Option.some.injEq]
        constructor
        · intro h; exact ⟨trivial, by omega, trivial⟩
        · rintro ⟨-, h, -⟩; omega
      · rename_i hc
        constructor
        · intro h; cases h
        · rintro ⟨rfl, rfl, rfl⟩; exact absurd ⟨rfl, rfl, by omega⟩ hc
    | _ :: _ :: _ :: _ :: _ => simp [exParse]
  nl_body r := by simp
  nl_check _ := by simp
  nl_endl _ n := by simp
  check_len _ _ := rfl
  prefix_free a b t h := by simp at h; exact h.2
  endl_not_line r t b n := by simp
  endl_count b n b' n' h := by simp at h; exact h

example : read ex (text ex [4, 7]) = some [4, 7] := by decide
/-- one changed byte in the second record's check -/
example : read ex ((text ex [4, 7]).set 6 6) = none := by decide
/-- one changed byte in the second record's body: here every check is the same, so it reads as another record; the
app's check, a hash of the body, is what stops this (`flip`) -/
example : read ex ((text ex [4, 7]).set 5 11) = some [4, 8] := by decide
/-- the second record's line taken out -/
example : read ex ((text ex [4, 7]).take 4 ++ (text ex [4, 7]).drop 8) = none := by decide

end File

end Keylog
