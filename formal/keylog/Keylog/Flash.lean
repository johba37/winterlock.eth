/-!
# The board's flash log

`Run.lean` takes a completed append as durable: a restart finds every record whose write completed, and a failed
write can only add records (`log ++ junk`). On the board the log is an append-only area of NOR flash
(`hardware/board-signer/logic/src/store/log.rs`), and the board reads it back at each start by a scan. This file
models that scan and the board's appends, and asks when the scan at a restart finds what the board wrote.

The flash, in 4-byte words (`Word`), addressed by word. A record:
```text
  h0           type, 0xA5, payload length (two bytes)
  h1           the bitwise complement of h0
  payload      n words
  crc          a checksum of h0, h1 and the payload
```
The scan (`Part.step`, one step at a time; `Part.Scan`, from the start to where it stops), as `Log::scan` does it:
two blank words where a header would be end the log; a header that isn't valid is skipped one word at a time; a
valid header whose record wouldn't fit is skipped one word; a valid header with a bad checksum is skipped by its
length; a valid record is found and the scan goes on after it. The checksum is any function (`Part.crc`): every
result here holds for each.

The board (`BStep`): an append that completes leaves its record in the flash exactly (`Holds`: `Log::append` reads
the whole record back) and moves the append position past it; an append that fails may leave anything at or after
the append position (a torn word, a word the flash ignored, a header without its body, garbage), and a power cut is
such a failure followed by a restart; a restart scans the flash. Nothing before the append position is written
again. A failed append can leave the log `broken`: then, if the board stops (`stops`), it writes nothing more until
a restart.

- `restart_finds`: a board that stops after a failed append finds, at every restart, what it found at its last
  start, then every record it appended since, in order, then whatever a failed write left. That is `Run.lean`'s
  `restart` (`log ++ junk`).
- `goes_on_loses`: a board that goes on after a failed append can lose a completed record: the flash ignores a
  header's write, the board appends its next record after it, and the scan at the next start stops at the blank
  header.

Lengths are counted in words here; `Log` counts the payload in bytes and pads it to a word, which changes no step of
the scan. Erasing the log (`Log::wipe`, `Store::open` on a partition whose first sector is blank) is not modelled.
-/

namespace Keylog.Flash

/-- A 4-byte flash word. -/
structure Word where
  b0 : UInt8
  b1 : UInt8
  b2 : UInt8
  b3 : UInt8
  deriving DecidableEq, Repr

/-- Erased flash. -/
def Word.blank : Word := ⟨0xFF, 0xFF, 0xFF, 0xFF⟩

def Word.compl (w : Word) : Word := ⟨~~~w.b0, ~~~w.b1, ~~~w.b2, ~~~w.b3⟩

/-- The header's second byte. -/
def MARK : UInt8 := 0xA5

/-- A record's type and payload. -/
structure Rec where
  ty : UInt8
  payload : List Word
  deriving DecidableEq, Repr

/-- A record's first header word. -/
def Rec.h0 (r : Rec) : Word :=
  ⟨r.ty, MARK, UInt8.ofNat (r.payload.length / 256), UInt8.ofNat (r.payload.length % 256)⟩

/-- A valid header: the mark, and the complement after it. Its type and payload length. -/
def parse (h0 h1 : Word) : Option (UInt8 × Nat) :=
  if h1 = h0.compl ∧ h0.b1 = MARK then some (h0.b0, h0.b2.toNat * 256 + h0.b3.toNat) else none

/-- `n` words from `a`. -/
def read (f : Nat → Word) (a : Nat) : Nat → List Word
  | 0 => []
  | n + 1 => f a :: read f (a + 1) n

/-- A partition: its size in words, and the checksum. -/
structure Part where
  size : Nat
  crc : List Word → Word

variable (P : Part)

/-- One step of the scan at `p`: `none` where it stops; else what it found there, if anything, and where it goes
on. -/
def Part.step (f : Nat → Word) (p : Nat) : Option (Option Rec × Nat) :=
  if p + 2 ≤ P.size then
    if f p = Word.blank ∧ f (p + 1) = Word.blank then none
    else match parse (f p) (f (p + 1)) with
      | none => some (none, p + 1)
      | some (ty, n) =>
        if p + 3 + n ≤ P.size then
          if f (p + 2 + n) = P.crc (f p :: f (p + 1) :: read f (p + 2) n) then
            some (some ⟨ty, read f (p + 2) n⟩, p + 3 + n)
          else some (none, p + 3 + n)
        else some (none, p + 1)
  else none

/-- The scan goes from `a` to `c`, finding `rs` on the way. -/
inductive Part.Path (Q : Part) (f : Nat → Word) : Nat → List Rec → Nat → Prop
  | refl (a : Nat) : Part.Path Q f a [] a
  | skip {a b c : Nat} {rs : List Rec} : Q.step f a = some (none, b) → Part.Path Q f b rs c → Part.Path Q f a rs c
  | visit {a b c : Nat} {r : Rec} {rs : List Rec} :
      Q.step f a = some (some r, b) → Part.Path Q f b rs c → Part.Path Q f a (r :: rs) c

/-- The scan from the start finds `rs` and stops at `e`, the append position it sets. -/
def Part.Scan (f : Nat → Word) (rs : List Rec) (e : Nat) : Prop := P.Path f 0 rs e ∧ P.step f e = none

/-- The flash holds record `r` at `e`. -/
def Part.Holds (f : Nat → Word) (e : Nat) (r : Rec) : Prop :=
  f e = r.h0 ∧ f (e + 1) = r.h0.compl ∧ read f (e + 2) r.payload.length = r.payload ∧
    f (e + 2 + r.payload.length) = P.crc (r.h0 :: r.h0.compl :: r.payload)

/-! ## The scan -/

variable {P}

theorem read_congr {f g : Nat → Word} {a n : Nat} (h : ∀ i, a ≤ i → i < a + n → g i = f i) :
    read g a n = read f a n := by
  induction n generalizing a with
  | zero => rfl
  | succ n ih =>
    simp only [read]
    rw [h a (Nat.le_refl a) (by omega), ih (fun i h1 h2 => h i (by omega) (by omega))]

theorem step_some {f : Nat → Word} {p q : Nat} {o : Option Rec} (h : P.step f p = some (o, q)) :
    q ≤ P.size ∧ (o = none ∧ q = p + 1 ∨ p + 3 ≤ q) := by
  unfold Part.step at h
  split at h
  · split at h
    · cases h
    · split at h
      · cases h; refine ⟨by omega, Or.inl ⟨rfl, rfl⟩⟩
      · split at h
        · split at h
          · cases h; exact ⟨by omega, Or.inr (by omega)⟩
          · cases h; exact ⟨by omega, Or.inr (by omega)⟩
        · cases h; refine ⟨by omega, Or.inl ⟨rfl, rfl⟩⟩
  · cases h

theorem step_lt {f : Nat → Word} {p q : Nat} {o : Option Rec} (h : P.step f p = some (o, q)) : p < q := by
  rcases (step_some h).2 with ⟨_, rfl⟩ | h <;> omega

/-- A step reads the words from `p` up to where it goes on, and the word after `p`. -/
theorem step_congr {f g : Nat → Word} {p q : Nat} {o : Option Rec} (h : P.step f p = some (o, q))
    (hin : ∀ i, p ≤ i → i < q → g i = f i) (h1 : g (p + 1) = f (p + 1)) : P.step g p = some (o, q) := by
  have h0 : g p = f p := hin p (Nat.le_refl p) (step_lt h)
  unfold Part.step at h ⊢
  rw [h0, h1]
  split at h
  · rename_i hs
    simp only [hs, ite_true]
    split at h
    · cases h
    · rename_i hb
      simp only [hb, ite_false]
      split at h
      · exact h
      · rename_i ty n hp
        split at h
        · rename_i hl
          simp only [hl, ite_true]
          have hq : q = p + 3 + n := by split at h <;> (cases h; rfl)
          subst hq
          have hr : read g (p + 2) n = read f (p + 2) n := read_congr (fun i h1 h2 => hin i (by omega) (by omega))
          have hc : g (p + 2 + n) = f (p + 2 + n) := hin _ (by omega) (by omega)
          rw [hr, hc]; exact h
        · rename_i hl
          simp only [hl, ite_false]; exact h
  · cases h

/-- A valid header has the complement of the mark in its second word's second byte, so the mark there makes a
header at `p` invalid: a scan that skipped `p` one word goes on skipping it when a record is written at `p + 1`. -/
theorem step_mark {f g : Nat → Word} {p : Nat} {o : Option Rec} (h : P.step f p = some (o, p + 1))
    (hm : (g (p + 1)).b1 = MARK) : P.step g p = some (none, p + 1) := by
  have hs : p + 2 ≤ P.size := by
    unfold Part.step at h; split at h
    · assumption
    · cases h
  unfold Part.step
  have hb : ¬ (g p = Word.blank ∧ g (p + 1) = Word.blank) := by
    rintro ⟨_, h2⟩; rw [h2] at hm; simp [Word.blank, MARK] at hm
  have hp : parse (g p) (g (p + 1)) = none := by
    unfold parse
    have : ¬ (g (p + 1) = (g p).compl ∧ (g p).b1 = MARK) := by
      rintro ⟨h2, h3⟩
      rw [h2] at hm; simp only [Word.compl] at hm; rw [h3] at hm
      revert hm; decide
    simp [this]
  simp only [hs, ite_true, hb, ite_false, hp]

theorem Part.Path.le {f : Nat → Word} {a c : Nat} {rs : List Rec} (h : P.Path f a rs c) : a ≤ c := by
  induction h with
  | refl => exact Nat.le_refl _
  | skip hs _ ih => exact Nat.le_trans (Nat.le_of_lt (step_lt hs)) ih
  | visit hs _ ih => exact Nat.le_trans (Nat.le_of_lt (step_lt hs)) ih

theorem Part.Path.self {f : Nat → Word} {a : Nat} {rs : List Rec} (h : P.Path f a rs a) : rs = [] := by
  cases h with
  | refl => rfl
  | skip hs w => have := step_lt hs; have := w.le; omega
  | visit hs w => have := step_lt hs; have := w.le; omega

theorem Part.Path.trans {f : Nat → Word} {a b c : Nat} {rs rs' : List Rec} (h : P.Path f a rs b)
    (h' : P.Path f b rs' c) : P.Path f a (rs ++ rs') c := by
  induction h with
  | refl => exact h'
  | skip hs _ ih => exact .skip hs (ih h')
  | visit hs _ ih => exact .visit hs (ih h')

/-- The scan is a function of the flash: two paths that end where the scan stops are the same. -/
theorem Part.Path.det {f : Nat → Word} {a c c' : Nat} {rs rs' : List Rec} (h : P.Path f a rs c)
    (hc : P.step f c = none) (h' : P.Path f a rs' c') (hc' : P.step f c' = none) : rs = rs' ∧ c = c' := by
  induction h generalizing rs' with
  | refl a =>
    cases h' with
    | refl => exact ⟨rfl, rfl⟩
    | skip hs _ => rw [hc] at hs; cases hs
    | visit hs _ => rw [hc] at hs; cases hs
  | skip hs w ih =>
    cases h' with
    | refl => rw [hc'] at hs; cases hs
    | skip hs' w' => rw [hs] at hs'; cases hs'; exact ih hc w'
    | visit hs' _ => rw [hs] at hs'; cases hs'
  | visit hs w ih =>
    cases h' with
    | refl => rw [hc'] at hs; cases hs
    | skip hs' _ => rw [hs] at hs'; cases hs'
    | visit hs' w' =>
      rw [hs] at hs'; cases hs'
      obtain ⟨h1, h2⟩ := ih hc w'
      exact ⟨by rw [h1], h2⟩

/-- From anywhere, the scan goes on until it stops. -/
theorem Part.Path.exists (f : Nat → Word) (a : Nat) : ∃ rs c, P.Path f a rs c ∧ P.step f c = none := by
  suffices h : ∀ m a, P.size - a ≤ m → ∃ rs c, P.Path f a rs c ∧ P.step f c = none from h _ a (Nat.le_refl _)
  intro m
  induction m with
  | zero =>
    intro a ha
    have : P.step f a = none := by
      cases hs : P.step f a with
      | none => rfl
      | some x => have := step_some hs; have := step_lt hs; omega
    exact ⟨[], a, .refl a, this⟩
  | succ m ih =>
    intro a ha
    cases hs : P.step f a with
    | none => exact ⟨[], a, .refl a, hs⟩
    | some x =>
      obtain ⟨o, b⟩ := x
      have hb := step_some hs
      have hlt := step_lt hs
      obtain ⟨rs, c, w, hc⟩ := ih b (by omega)
      cases o with
      | none => exact ⟨rs, c, .skip hs w, hc⟩
      | some r => exact ⟨r :: rs, c, .visit hs w, hc⟩

/-- A scan that comes through `p` having found `L` finds `L` first. -/
theorem scan_of_path {f : Nat → Word} {p : Nat} {L F : List Rec} {e : Nat} (hp : P.Path f 0 L p)
    (hs : P.Scan f F e) : ∃ junk, F = L ++ junk := by
  obtain ⟨rs, c, w, hc⟩ := Part.Path.exists (P := P) f p
  exact ⟨rs, (Part.Path.det (hp.trans w) hc hs.1 hs.2).1.symm⟩

/-! ## Writing after the append position -/

/-- A flash that differs only at or after `b` still takes the scan through what it found before `b`; it may stop
one word short of `b`. -/
theorem Part.Path.frame {f g : Nat → Word} {a b : Nat} {L : List Rec} (h : P.Path f a L b)
    (hg : ∀ i, i < b → g i = f i) : ∃ p, P.Path g a L p := by
  induction h with
  | refl a => exact ⟨a, .refl a⟩
  | @skip a q c rs hs w ih =>
    by_cases hq : q < c
    · have hs' := step_congr hs (fun i _ h2 => hg i (by omega)) (hg _ (by have := step_lt hs; omega))
      obtain ⟨p, hp⟩ := ih hg
      exact ⟨p, .skip hs' hp⟩
    · have : q = c := Nat.le_antisymm w.le (by omega)
      subst this
      have hrs := w.self; subst hrs; exact ⟨a, .refl a⟩
  | @visit a q c r rs hs w ih =>
    have h3 := (step_some hs).2
    have hq := w.le
    have hs' := step_congr hs (fun i _ h2 => hg i (by omega)) (hg _ (by rcases h3 with ⟨h, _⟩ | h; cases h; omega))
    obtain ⟨p, hp⟩ := ih hg
    exact ⟨p, .visit hs' hp⟩

/-- The same, when the word at `b` now carries the mark (a record's header): the scan still comes to `b`. -/
theorem Part.Path.frame_mark {f g : Nat → Word} {a b : Nat} {L : List Rec} (h : P.Path f a L b)
    (hg : ∀ i, i < b → g i = f i) (hm : (g b).b1 = MARK) : P.Path g a L b := by
  induction h with
  | refl a => exact .refl a
  | @skip a q c rs hs w ih =>
    by_cases hq : q < c
    · have hs' := step_congr hs (fun i _ h2 => hg i (by omega)) (hg _ (by have := step_lt hs; omega))
      exact .skip hs' (ih hg hm)
    · have : q = c := Nat.le_antisymm w.le (by omega)
      subst this
      have hrs := w.self; subst hrs
      rcases (step_some hs).2 with ⟨_, rfl⟩ | h3
      · exact .skip (step_mark hs hm) (.refl _)
      · exact .skip (step_congr hs (fun i _ h2 => hg i h2) (hg _ (by omega))) (.refl _)
  | @visit a q c r rs hs w ih =>
    have h3 := (step_some hs).2
    have hq := w.le
    have hs' := step_congr hs (fun i _ h2 => hg i (by omega)) (hg _ (by rcases h3 with ⟨h, _⟩ | h; cases h; omega))
    exact .visit hs' (ih hg hm)

theorem parse_h0 (r : Rec) (hn : r.payload.length < 65536) :
    parse r.h0 r.h0.compl = some (r.ty, r.payload.length) := by
  unfold parse
  have : r.h0.b1 = MARK := rfl
  simp only [this, and_true, ite_true]
  simp only [Rec.h0, UInt8.toNat_ofNat', Option.some.injEq, Prod.mk.injEq, true_and]
  omega

/-- A record the flash holds is found there. -/
theorem step_holds {f : Nat → Word} {e : Nat} {r : Rec} (h : P.Holds f e r) (hn : r.payload.length < 65536)
    (hz : e + 3 + r.payload.length ≤ P.size) : P.step f e = some (some r, e + 3 + r.payload.length) := by
  obtain ⟨h0, h1, hb, hc⟩ := h
  have hs : e + 2 ≤ P.size := by omega
  have hnb : ¬ (f e = Word.blank ∧ f (e + 1) = Word.blank) := by
    rintro ⟨h2, _⟩; rw [h0] at h2; revert h2; simp [Rec.h0, Word.blank, MARK]
  unfold Part.step
  rw [ite_eq_left hs, ite_eq_right hnb, h0, h1, parse_h0 r hn]
  dsimp only
  rw [ite_eq_left hz, hb, hc, ite_eq_left rfl]

/-- An append that completes at the end of what the scan found: the scan finds it too, and comes to the new end. -/
theorem Part.Path.append {f g : Nat → Word} {e : Nat} {L : List Rec} {r : Rec} (h : P.Path f 0 L e)
    (hg : ∀ i, i < e → g i = f i) (hh : P.Holds g e r) (hn : r.payload.length < 65536)
    (hz : e + 3 + r.payload.length ≤ P.size) : P.Path g 0 (L ++ [r]) (e + 3 + r.payload.length) :=
  (h.frame_mark hg (by rw [hh.1]; rfl)).trans (.visit (step_holds hh hn hz) (.refl _))

/-! ## The board -/

/-- The board's log, and what the proof follows: what the last start found (`found`), and the records appended
since and read back (`done`). -/
structure Board where
  flash : Nat → Word
  /-- The append position. -/
  e : Nat
  found : List Rec
  done : List Rec
  /-- An append failed since the last start. -/
  broken : Bool

variable (P)

/-- A board's steps; `stops`: after a failed append it writes nothing until a restart. -/
inductive BStep (stops : Bool) : Board → Board → Prop
  /-- An append that completes: read back, the record is in the flash at the append position. -/
  | ok (b : Board) (r : Rec) (g : Nat → Word) (hs : stops = true → b.broken = false)
      (hn : r.payload.length < 65536) (hz : b.e + 3 + r.payload.length ≤ P.size)
      (hg : ∀ i, i < b.e → g i = b.flash i) (hh : P.Holds g b.e r) :
      BStep stops b { b with flash := g, e := b.e + 3 + r.payload.length, done := b.done ++ [r] }
  /-- An append that fails, or a power cut during one: anything at or after the append position may have
  changed, and the append position moves on by any amount. -/
  | fail (b : Board) (g : Nat → Word) (t : Nat) (hs : stops = true → b.broken = false)
      (hg : ∀ i, i < b.e → g i = b.flash i) :
      BStep stops b { b with flash := g, e := b.e + t, broken := true }
  /-- A start: the scan. -/
  | restart (b : Board) (F : List Rec) (e : Nat) (h : P.Scan b.flash F e) :
      BStep stops b ⟨b.flash, e, F, [], false⟩

inductive BReach (stops : Bool) (b0 : Board) : Board → Prop
  | refl : BReach stops b0 b0
  | step {b b' : Board} : BReach stops b0 b → BStep P stops b b' → BReach stops b0 b'

/-- A start: the scan of whatever the flash holds. -/
def BStart (b : Board) : Prop := P.Scan b.flash b.found b.e ∧ b.done = [] ∧ b.broken = false

variable {P}

/-- A board that stops after a failed append finds at every restart what its last start found, then every record
it has appended since, then whatever a failed write left. -/
theorem restart_finds {b0 b : Board} (h0 : BStart P b0) (hr : BReach P true b0 b) {F : List Rec} {e : Nat}
    (hs : P.Scan b.flash F e) : ∃ junk, F = b.found ++ b.done ++ junk := by
  have inv : (b.broken = false → P.Path b.flash 0 (b.found ++ b.done) b.e) ∧
      ∃ p, P.Path b.flash 0 (b.found ++ b.done) p := by
    clear hs
    induction hr with
    | refl =>
      have hp : P.Path b0.flash 0 (b0.found ++ b0.done) b0.e := by rw [h0.2.1, List.append_nil]; exact h0.1.1
      exact ⟨fun _ => hp, _, hp⟩
    | @step b1 b2 _ st ih =>
      cases st with
      | ok r g hst hn hz hg hh =>
        have hp := (ih.1 (hst rfl)).append hg hh hn hz
        rw [List.append_assoc] at hp
        exact ⟨fun _ => hp, _, hp⟩
      | fail g t hst hg =>
        obtain ⟨p, hp⟩ := (ih.1 (hst rfl)).frame hg
        exact ⟨(fun h => nomatch h), p, hp⟩
      | restart F' e' h =>
        have hp : P.Path b1.flash 0 (F' ++ []) e' := by rw [List.append_nil]; exact h.1
        exact ⟨fun _ => hp, _, hp⟩
  obtain ⟨p, hp⟩ := inv.2
  exact scan_of_path hp hs

/-- A board that goes on after a failed append can lose a record it appended: the flash ignores the write of a
record's header, the board appends the next record after it and reads it back, and the next start's scan stops at
the blank header. -/
theorem goes_on_loses (hs : 8 ≤ P.size) :
    ∃ b0 b, BStart P b0 ∧ BReach P false b0 b ∧ b.done ≠ [] ∧ P.Scan b.flash [] 0 := by
  let blank : Nat → Word := fun _ => Word.blank
  let r : Rec := ⟨2, [⟨1, 2, 3, 4⟩]⟩
  let g : Nat → Word := fun i =>
    if i = 4 then r.h0 else if i = 5 then r.h0.compl else if i = 6 then ⟨1, 2, 3, 4⟩
    else if i = 7 then P.crc (r.h0 :: r.h0.compl :: r.payload) else Word.blank
  have stop0 : ∀ f : Nat → Word, f 0 = Word.blank → f 1 = Word.blank → P.step f 0 = none := by
    intro f h0 h1; unfold Part.step; simp [h0, h1]
  let b0 : Board := ⟨blank, 0, [], [], false⟩
  let b1 : Board := ⟨blank, 4, [], [], true⟩
  let b2 : Board := ⟨g, 8, [], [r], true⟩
  have st1 : BStep P false b0 b1 := BStep.fail b0 blank 4 (by simp) (fun _ _ => rfl)
  have hh : P.Holds g 4 r := by
    refine ⟨by simp [g], by simp [g], ?_, by simp [g, r]⟩
    simp [g, r, read]
  have st2 : BStep P false b1 b2 := BStep.ok b1 r g (by simp) (by simp [r]) (by simp [b1, r]; omega)
    (fun i hi => by
      simp only [b1] at hi
      have h4 : i ≠ 4 := by omega
      have h5 : i ≠ 5 := by omega
      have h6 : i ≠ 6 := by omega
      have h7 : i ≠ 7 := by omega
      simp [g, b1, blank, h4, h5, h6, h7]) hh
  refine ⟨b0, b2, ⟨⟨.refl 0, stop0 blank rfl rfl⟩, rfl, rfl⟩, .step (.step .refl st1) st2, by simp [b2],
    .refl 0, stop0 g (by simp [g]) (by simp [g])⟩

end Keylog.Flash
