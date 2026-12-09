import Keylog.Log

/-!
# Requests that overlap, writes that fail, crashes

The rules (`Rules.lean`) read a log and say what to add to it. On a real signer the reading, the durable write and
the signature are separate steps: other requests can run between them, a write can fail, and the power can fail or
the process end at any point. This file runs requests as such steps and asks which signers can let one name go out
with two values.

A name is a one-time key and its value the hash it signs; or a name is an admin operation's number and its value
the operation's digest (the board's `record_admin_op`; `formal/owner` assumes the admin key signs one operation per
number). The file is about any names and values.

The state: the log as stored (`log`), what the running signer holds of it in memory (`mem`), the requests in flight,
and every signature that has left (`out`). A request:
1. `check`: reads the log (from memory or from storage, as the signer does) and goes on only if it holds no record
   of the name or holds this value for it (what `recordSign` checks; with the same value nothing is appended);
2. `append`: adds its record to storage and to memory; once the step is done the record is durable (fsync, a
   committed IndexedDB transaction, a flash write read back);
3. `release`: its signature leaves the signer.
It can end at any step without a signature (`drop`), or with a write that failed (`fail`). A failed write may still
have left records in storage: the one it was writing, whole (an fsync that failed after the write), or a torn one
read back as anything. The signer's memory doesn't hold them. A `restart` (a crash, a power cut, the end of a
command) reads storage again; a torn write may have left records there too. A signer that refuses a log holding two
records of one name (`Opens.refuses`) is `damaged` after such a restart and signs nothing. Nothing ever leaves
storage: it is never rolled back or replaced.

What makes a signer safe (`Safe`: no name goes out with two values):
- `safe_of_readBack`: it reads storage back after the write and signs only if storage holds this value for the name;
- `safe_of_storage_ifAbsent`: it checks storage, and storage refuses a record for a name it holds;
- `safe_of_exclusive`: one request at a time, and it checks storage, or memory in a signer that stops at a failed
  write;
- `safe_of_refuses`: it checks memory, takes one request at a time or has its memory refuse a second record, and
  refuses a log that holds two records of one name.
What goes wrong:
- `unsafe_overlapping`: requests that overlap, with none of the three defences: two requests find the name free;
- `unsafe_memory_firstWins`: a signer that checks memory, goes on after a failed write, and reads the first of two
  records at its next start: a write that failed but left its record lets the name sign another value now, and the
  failed value after a restart.
-/

namespace Keylog

/-- How a signer appends a record. -/
inductive Append where
  /-- The record is appended. -/
  | plain
  /-- The record is refused if what the signer checks already holds the name. -/
  | ifAbsent
  deriving DecidableEq, Repr

/-- When a signer lets a signature leave. -/
inductive Release where
  /-- Once its own record is durable, or the log held the value already. -/
  | afterAppend
  /-- Only if storage, read again, holds this value for the name. -/
  | readBack
  deriving DecidableEq, Repr

/-- What a signer's check reads. -/
inductive Reads where
  /-- What it holds in memory: the log as read at start, and its own appends since. -/
  | memory
  /-- Storage itself, every time. -/
  | storage
  deriving DecidableEq, Repr

/-- What a signer does at start with a log that holds two records of one name. -/
inductive Opens where
  /-- Reads it; a lookup takes the first record. -/
  | firstWins
  /-- Refuses to sign anything. -/
  | refuses
  deriving DecidableEq, Repr

structure Signer where
  append : Append
  release : Release
  /-- One request at a time. -/
  exclusive : Bool
  reads : Reads
  opens : Opens
  /-- A failed write ends the process: what follows starts again from storage. -/
  failStops : Bool
  deriving DecidableEq, Repr

inductive Phase where
  /-- Checked; `fresh` when the log held no record of the name, so a record must be appended. -/
  | checked (fresh : Bool)
  /-- Its record is durable. -/
  | appended
  deriving DecidableEq, Repr

structure Req (K V : Type) where
  name : K
  val : V
  phase : Phase
  deriving DecidableEq

structure St (K V : Type) where
  /-- The log as stored. -/
  log : List (K × V)
  /-- What the running signer holds of it. -/
  mem : List (K × V)
  /-- It found two records of one name at its last start and refuses everything. -/
  damaged : Bool
  /-- Requests in flight. -/
  reqs : List (Req K V)
  /-- Every signature that has left the signer: its name and value. -/
  out : List (K × V)

variable {K V : Type} [DecidableEq K] [DecidableEq V]

set_option linter.unusedSectionVars false

/-- What the signer's check reads. -/
def Signer.seen (p : Signer) (s : St K V) : List (K × V) :=
  match p.reads with
  | .memory => s.mem
  | .storage => s.log

/-- No two records of one name. -/
def Names (l : List (K × V)) : Prop := (l.map Prod.fst).Nodup

inductive Step (p : Signer) : St K V → St K V → Prop
  | check (s : St K V) (k : K) (v : V) (hd : s.damaged = false)
      (hx : p.exclusive = true → s.reqs = [])
      (hk : lookup (p.seen s) k = none ∨ lookup (p.seen s) k = some v) :
      Step p s { s with reqs := s.reqs ++ [⟨k, v, .checked (lookup (p.seen s) k).isNone⟩] }
  | append (s : St K V) (r : Req K V) (hr : r ∈ s.reqs) (hp : r.phase = .checked true)
      (ha : p.append = .ifAbsent → lookup (p.seen s) r.name = none) :
      Step p s { s with log := s.log ++ [(r.name, r.val)], mem := s.mem ++ [(r.name, r.val)],
                        reqs := s.reqs.erase r ++ [{ r with phase := .appended }] }
  | release (s : St K V) (r : Req K V) (hr : r ∈ s.reqs) (hp : r.phase = .appended ∨ r.phase = .checked false)
      (hb : p.release = .readBack → lookup s.log r.name = some r.val) :
      Step p s { s with reqs := s.reqs.erase r, out := s.out ++ [(r.name, r.val)] }
  | drop (s : St K V) (r : Req K V) (hr : r ∈ s.reqs) :
      Step p s { s with reqs := s.reqs.erase r }
  | fail (s : St K V) (r : Req K V) (hr : r ∈ s.reqs) (junk : List (K × V)) (hs : p.failStops = false) :
      Step p s { s with log := s.log ++ junk, reqs := s.reqs.erase r }
  | restart (s : St K V) (junk : List (K × V)) (hn : p.opens = .refuses → Names (s.log ++ junk)) :
      Step p s { log := s.log ++ junk, mem := s.log ++ junk, damaged := false, reqs := [], out := s.out }
  | restartDamaged (s : St K V) (junk : List (K × V)) (ho : p.opens = .refuses) (hn : ¬ Names (s.log ++ junk)) :
      Step p s { log := s.log ++ junk, mem := s.log ++ junk, damaged := true, reqs := [], out := s.out }

/-- The states a signer reaches from `s0`. -/
inductive Reach (p : Signer) (s0 : St K V) : St K V → Prop
  | refl : Reach p s0 s0
  | step {s s' : St K V} : Reach p s0 s → Step p s s' → Reach p s0 s'

/-- A start: any log (from an earlier life, torn records and all), read into memory; nothing in flight, nothing
signed yet; a signer that refuses a log with two records of one name is damaged if it has them. -/
def Start (p : Signer) (s : St K V) : Prop :=
  s.reqs = [] ∧ s.out = [] ∧ s.mem = s.log ∧ (s.damaged = false → p.opens = .refuses → Names s.log)

/-- No name has gone out with two values. -/
def Safe (s : St K V) : Prop := ∀ a ∈ s.out, ∀ b ∈ s.out, a.1 = b.1 → a.2 = b.2

/-- An invariant of every step is one of every reachable state. -/
theorem Reach.inv {p : Signer} {s0 s : St K V} (I : St K V → Prop) (h0 : I s0)
    (hs : ∀ s s', I s → Step p s s' → I s') (hr : Reach p s0 s) : I s := by
  induction hr with
  | refl => exact h0
  | step _ st ih => exact hs _ _ ih st

/-! ## Lemmas -/

/-- Every signature that left is the value `l` has for its name. -/
def Found (l : List (K × V)) (out : List (K × V)) : Prop := ∀ a ∈ out, lookup l a.1 = some a.2

theorem Found.safe {s : St K V} {l : List (K × V)} (h : Found l s.out) : Safe s := by
  intro a ha b hb he
  have h1 := h a ha; have h2 := h b hb
  rw [he, h2] at h1; exact (Option.some.inj h1).symm

theorem Found.grow {l out : List (K × V)} (h : Found l out) (m : List (K × V)) : Found (l ++ m) out :=
  fun a ha => lookup_append_of_some m (h a ha)

theorem Found.add {l out : List (K × V)} (h : Found l out) {k : K} {v : V} (hk : lookup l k = some v) :
    Found l (out ++ [(k, v)]) := by
  intro a ha
  simp only [List.mem_append, List.mem_singleton] at ha
  rcases ha with ha | rfl
  · exact h a ha
  · exact hk

/-- What a request knows about `l`: once its record is durable, or when it found its value there, `l` has that
value for its name. -/
def Known (l : List (K × V)) (reqs : List (Req K V)) : Prop :=
  ∀ r ∈ reqs, (r.phase = .appended ∨ r.phase = .checked false) → lookup l r.name = some r.val

/-- With one request at a time, a request that must append still finds its name free in `l`. -/
def Alone (l : List (K × V)) (reqs : List (Req K V)) : Prop :=
  reqs.length ≤ 1 ∧ ∀ r ∈ reqs, r.phase = .checked true → lookup l r.name = none

theorem Known.grow {l : List (K × V)} {reqs : List (Req K V)} (h : Known l reqs) (m : List (K × V)) :
    Known (l ++ m) reqs := fun r hr hp => lookup_append_of_some m (h r hr hp)

theorem Known.erase {l : List (K × V)} {reqs : List (Req K V)} (h : Known l reqs) (r : Req K V) :
    Known l (reqs.erase r) := fun q hq hp => h q (List.mem_of_mem_erase hq) hp

theorem Known.check {l : List (K × V)} {reqs : List (Req K V)} (h : Known l reqs) {k : K} {v : V}
    (hk : lookup l k = none ∨ lookup l k = some v) :
    Known l (reqs ++ [⟨k, v, .checked (lookup l k).isNone⟩]) := by
  intro r hr hp
  simp only [List.mem_append, List.mem_singleton] at hr
  rcases hr with hr | rfl
  · exact h r hr hp
  · simp only [Phase.checked.injEq, reduceCtorEq, false_or] at hp
    rcases hk with hk | hk
    · rw [hk] at hp; simp at hp
    · exact hk

theorem Known.append {l : List (K × V)} {reqs : List (Req K V)} (h : Known l reqs) (r : Req K V)
    (hf : lookup l r.name = none) :
    Known (l ++ [(r.name, r.val)]) (reqs.erase r ++ [{ r with phase := .appended }]) := by
  intro q hq hp
  simp only [List.mem_append, List.mem_singleton] at hq
  rcases hq with hq | rfl
  · exact lookup_append_of_some _ (h q (List.mem_of_mem_erase hq) hp)
  · exact lookup_append_new hf

theorem eq_single_of_mem {l : List (Req K V)} {r : Req K V} (hl : l.length ≤ 1) (hr : r ∈ l) : l = [r] := by
  match l, hl, hr with
  | [a], _, hr => simp at hr; rw [hr]

theorem Alone.erase {l : List (K × V)} {reqs : List (Req K V)} (h : Alone l reqs) (r : Req K V) :
    Alone l (reqs.erase r) :=
  ⟨Nat.le_trans List.length_erase_le h.1, fun q hq hp => h.2 q (List.mem_of_mem_erase hq) hp⟩

/-- With one request, a failed write that leaves records ends it: nothing is left to find the name free. -/
theorem Alone.erase_only {l : List (K × V)} {reqs : List (Req K V)} (h : Alone l reqs) {r : Req K V}
    (hr : r ∈ reqs) (m : List (K × V)) : Alone (l ++ m) (reqs.erase r) := by
  rw [eq_single_of_mem h.1 hr]; simp [Alone]

theorem Alone.check {l : List (K × V)} {k : K} {v : V} :
    Alone l [⟨k, v, .checked (lookup l k).isNone⟩] := by
  refine ⟨by simp, fun r hr hp => ?_⟩
  simp only [List.mem_singleton] at hr; subst hr
  simp only [Phase.checked.injEq, Option.isNone_iff_eq_none] at hp; exact hp

theorem Alone.append {l : List (K × V)} {reqs : List (Req K V)} (h : Alone l reqs) {r : Req K V} (hr : r ∈ reqs) :
    Alone (l ++ [(r.name, r.val)]) (reqs.erase r ++ [{ r with phase := .appended }]) := by
  rw [eq_single_of_mem h.1 hr]
  refine ⟨by simp, fun q hq hp => ?_⟩
  simp only [List.erase_cons_head, List.nil_append, List.mem_singleton] at hq; subst hq; simp at hp

theorem lookup_of_names {l : List (K × V)} (hn : Names l) {a : K × V} (ha : a ∈ l) : lookup l a.1 = some a.2 := by
  induction l with
  | nil => simp at ha
  | cons e rest ih =>
    obtain ⟨k', v'⟩ := e
    simp only [Names, List.map_cons, List.nodup_cons, List.mem_map] at hn
    rw [lookup_cons]
    simp only [List.mem_cons] at ha
    rcases ha with rfl | ha
    · simp
    · have hk : k' ≠ a.1 := fun he => hn.1 ⟨a, ha, he.symm⟩
      simp only [hk, ite_false]; exact ih hn.2 ha

theorem names_append {l : List (K × V)} (hn : Names l) {k : K} {v : V} (hf : lookup l k = none) :
    Names (l ++ [(k, v)]) := by
  simp only [Names, List.map_append, List.map_cons, List.map_nil]
  refine List.nodup_append.2 ⟨hn, by simp, ?_⟩
  intro a ha b hb
  simp only [List.mem_singleton] at hb; subst hb
  obtain ⟨⟨a1, a2⟩, hm, rfl⟩ := List.mem_map.1 ha
  intro he; subst he
  exact lookup_eq_none.1 hf a2 hm

/-! ## Read back -/

/-- A signer that reads storage back after the write, and signs only if storage holds this value for the name, is
safe, whatever else it does. -/
theorem safe_of_readBack {p : Signer} (hp : p.release = .readBack) {s0 s : St K V} (h0 : Start p s0)
    (hr : Reach p s0 s) : Safe s := by
  refine Found.safe (Reach.inv (fun s => Found s.log s.out) ?_ ?_ hr)
  · intro a ha; rw [h0.2.1] at ha; simp at ha
  intro s s' hi st
  cases st with
  | check => exact hi
  | append r _ _ _ => exact hi.grow _
  | release r _ _ hb => exact hi.add (hb hp)
  | drop => exact hi
  | fail _ _ junk _ => exact hi.grow junk
  | restart junk _ => exact hi.grow junk
  | restartDamaged junk _ _ => exact hi.grow junk

/-! ## Storage that refuses a second record -/

/-- A signer that checks storage, whose storage refuses a record for a name it holds, is safe. -/
theorem safe_of_storage_ifAbsent {p : Signer} (hs : p.reads = .storage) (ha : p.append = .ifAbsent)
    {s0 s : St K V} (h0 : Start p s0) (hr : Reach p s0 s) : Safe s := by
  have hseen : ∀ s : St K V, p.seen s = s.log := fun s => by simp [Signer.seen, hs]
  have : Found s.log s.out ∧ Known s.log s.reqs := by
    refine Reach.inv (fun s => Found s.log s.out ∧ Known s.log s.reqs)
      ⟨fun a h => by rw [h0.2.1] at h; simp at h, fun r h => by rw [h0.1] at h; simp at h⟩ ?_ hr
    intro s s' ⟨hf, hk⟩ st
    cases st with
    | check k v _ _ hc => rw [hseen] at hc ⊢; exact ⟨hf, hk.check hc⟩
    | append r _ _ hab => rw [hseen] at hab; exact ⟨hf.grow _, hk.append r (hab ha)⟩
    | release r hm hph _ => exact ⟨hf.add (hk r hm hph), hk.erase r⟩
    | drop r _ => exact ⟨hf, hk.erase r⟩
    | fail r _ junk _ => exact ⟨hf.grow junk, (hk.erase r).grow junk⟩
    | restart junk _ => exact ⟨hf.grow junk, fun q hq => by simp at hq⟩
    | restartDamaged junk _ _ => exact ⟨hf.grow junk, fun q hq => by simp at hq⟩
  exact this.1.safe

/-! ## One request at a time -/

/-- A signer that takes one request at a time is safe if it checks storage, or checks memory and stops at a failed
write (so that memory is always storage). -/
theorem safe_of_exclusive {p : Signer} (hx : p.exclusive = true) (hv : p.reads = .storage ∨ p.failStops = true)
    {s0 s : St K V} (h0 : Start p s0) (hr : Reach p s0 s) : Safe s := by
  -- what the check reads is storage
  let I (s : St K V) : Prop :=
    (p.reads = .memory → s.mem = s.log) ∧ Found s.log s.out ∧ Known s.log s.reqs ∧ Alone s.log s.reqs
  have hseen : ∀ s : St K V, I s → p.seen s = s.log := by
    intro s hi; unfold Signer.seen; cases h : p.reads
    · exact hi.1 h
    · rfl
  have : I s := by
    refine Reach.inv I ⟨fun _ => h0.2.2.1, fun a h => by rw [h0.2.1] at h; simp at h,
      fun r h => by rw [h0.1] at h; simp at h, by simp [Alone, h0.1]⟩ ?_ hr
    intro s s' hi st
    have hs := hseen s hi
    obtain ⟨hm, hf, hk, hn⟩ := hi
    cases st with
    | check k v _ hxr hc =>
      rw [hs] at hc ⊢
      refine ⟨hm, hf, hk.check hc, ?_⟩
      simp only [hxr hx, List.nil_append]; exact Alone.check
    | append r hmr hph _ =>
      have hfree := hn.2 r hmr hph
      exact ⟨fun h => by simp [hm h], hf.grow _, hk.append r hfree, hn.append hmr⟩
    | release r hmr hph _ => exact ⟨hm, hf.add (hk r hmr hph), hk.erase r, hn.erase r⟩
    | drop r _ => exact ⟨hm, hf, hk.erase r, hn.erase r⟩
    | fail r hmr junk hfs =>
      have hst : p.reads = .storage := by
        rcases hv with h | h
        · exact h
        · rw [h] at hfs; cases hfs
      exact ⟨fun h => (by rw [hst] at h; cases h), hf.grow junk, (hk.erase r).grow junk, hn.erase_only hmr junk⟩
    | restart junk _ => exact ⟨fun _ => rfl, hf.grow junk, fun q hq => by simp at hq, by simp [Alone]⟩
    | restartDamaged junk _ _ => exact ⟨fun _ => rfl, hf.grow junk, fun q hq => by simp at hq, by simp [Alone]⟩
  exact this.2.1.safe

/-! ## Memory, and a log with two records of one name refused -/

/-- A signer that checks memory is safe if it takes one request at a time or its memory refuses a second record,
and it refuses a log that holds two records of one name: what a failed write left is found at the next start, and
a name with two records signs nothing more. -/
theorem safe_of_refuses {p : Signer} (hs : p.reads = .memory) (ho : p.opens = .refuses)
    (hxa : p.exclusive = true ∨ p.append = .ifAbsent) {s0 s : St K V} (h0 : Start p s0) (hr : Reach p s0 s) :
    Safe s := by
  have hseen : ∀ s : St K V, p.seen s = s.mem := fun s => by simp [Signer.seen, hs]
  let I (s : St K V) : Prop :=
    Safe s ∧ (∀ a ∈ s.out, a ∈ s.log) ∧ (∀ a ∈ s.mem, a ∈ s.log) ∧ (s.damaged = true → s.reqs = []) ∧
    (s.damaged = false → Found s.mem s.out ∧ Names s.mem ∧ Known s.mem s.reqs ∧
      (p.exclusive = true → Alone s.mem s.reqs))
  have : I s := by
    refine Reach.inv I ?_ ?_ hr
    · obtain ⟨hq, ho', hml, hn⟩ := h0
      refine ⟨fun a h => by rw [ho'] at h; simp at h, fun a h => by rw [ho'] at h; simp at h,
        fun a h => by rw [hml] at h; exact h, fun _ => hq, fun hd => ?_⟩
      refine ⟨fun a h => by rw [ho'] at h; simp at h, by rw [hml]; exact hn hd ho,
        fun r h => by rw [hq] at h; simp at h, fun _ => by simp [Alone, hq]⟩
    intro s s' ⟨hsafe, hol, hml, hdr, hok⟩ st
    cases st with
    | check k v hd hxr hc =>
      rw [hseen] at hc ⊢
      obtain ⟨hf, hn, hk, hal⟩ := hok hd
      refine ⟨hsafe, hol, hml, fun h => (by rw [hd] at h; cases h), fun _ => ⟨hf, hn, hk.check hc, fun hx => ?_⟩⟩
      simp only [hxr hx, List.nil_append]; exact Alone.check
    | append r hmr hph hab =>
      rw [hseen] at hab
      have hd : s.damaged = false := by
        cases h : s.damaged
        · rfl
        · rw [hdr h] at hmr; simp at hmr
      obtain ⟨hf, hn, hk, hal⟩ := hok hd
      have hfree : lookup s.mem r.name = none := by
        rcases hxa with h | h
        · exact (hal h).2 r hmr hph
        · exact hab h
      refine ⟨hsafe, fun a h => List.mem_append_left _ (hol a h), ?_, fun h => (by rw [hd] at h; cases h),
        fun _ => ⟨hf.grow _, names_append hn hfree, hk.append r hfree, fun hx => (hal hx).append hmr⟩⟩
      intro a h
      simp only [List.mem_append, List.mem_singleton] at h ⊢
      rcases h with h | h
      · exact Or.inl (hml a h)
      · exact Or.inr h
    | release r hmr hph _ =>
      have hd : s.damaged = false := by
        cases h : s.damaged
        · rfl
        · rw [hdr h] at hmr; simp at hmr
      obtain ⟨hf, hn, hk, hal⟩ := hok hd
      have hv := hk r hmr hph
      refine ⟨?_, ?_, hml, fun h => (by rw [hd] at h; cases h),
        fun _ => ⟨hf.add hv, hn, hk.erase r, fun hx => (hal hx).erase r⟩⟩
      · exact Found.safe (s := { s with reqs := s.reqs.erase r, out := s.out ++ [(r.name, r.val)] }) (hf.add hv)
      · intro a h
        simp only [List.mem_append, List.mem_singleton] at h
        rcases h with h | rfl
        · exact hol a h
        · exact hml _ (lookup_mem hv)
    | drop r _ =>
      exact ⟨hsafe, hol, hml, fun h => by rw [hdr h]; simp,
        fun hd => let ⟨hf, hn, hk, hal⟩ := hok hd; ⟨hf, hn, hk.erase r, fun hx => (hal hx).erase r⟩⟩
    | fail r _ junk _ =>
      exact ⟨hsafe, fun a h => List.mem_append_left _ (hol a h), fun a h => List.mem_append_left _ (hml a h),
        fun h => by rw [hdr h]; simp,
        fun hd => let ⟨hf, hn, hk, hal⟩ := hok hd; ⟨hf, hn, hk.erase r, fun hx => (hal hx).erase r⟩⟩
    | restart junk hn =>
      have hn := hn ho
      refine ⟨hsafe, fun a h => List.mem_append_left _ (hol a h), fun a h => h, fun h => (by cases h),
        fun _ => ⟨fun a h => lookup_of_names hn (List.mem_append_left _ (hol a h)), hn,
          fun q hq => by simp at hq, fun _ => by simp [Alone]⟩⟩
    | restartDamaged junk _ _ =>
      exact ⟨hsafe, fun a h => List.mem_append_left _ (hol a h), fun a h => h, fun _ => rfl, fun h => by cases h⟩
  exact this.1

/-! ## What goes wrong -/

/-- Requests that overlap, with none of the defences (no lock, appends not refused, no read back): both requests find
the name free, both append, both sign. -/
theorem unsafe_overlapping :
    ∃ s, Reach ⟨.plain, .afterAppend, false, .storage, .firstWins, true⟩ (⟨[], [], false, [], []⟩ : St Nat Nat) s ∧
      ¬ Safe s := by
  let p : Signer := ⟨.plain, .afterAppend, false, .storage, .firstWins, true⟩
  let r1 : Req Nat Nat := ⟨0, 1, .checked true⟩
  let r2 : Req Nat Nat := ⟨0, 2, .checked true⟩
  let a1 : Req Nat Nat := ⟨0, 1, .appended⟩
  let a2 : Req Nat Nat := ⟨0, 2, .appended⟩
  have t1 : Step p ⟨[], [], false, [], []⟩ ⟨[], [], false, [r1], []⟩ := Step.check _ 0 1 rfl (by decide) (Or.inl rfl)
  have t2 : Step p ⟨[], [], false, [r1], []⟩ ⟨[], [], false, [r1, r2], []⟩ :=
    Step.check _ 0 2 rfl (by decide) (Or.inl rfl)
  have t3 : Step p ⟨[], [], false, [r1, r2], []⟩ ⟨[(0, 1)], [(0, 1)], false, [r2, a1], []⟩ :=
    Step.append _ r1 (by decide) rfl (by decide)
  have t4 : Step p ⟨[(0, 1)], [(0, 1)], false, [r2, a1], []⟩ ⟨[(0, 1), (0, 2)], [(0, 1), (0, 2)], false, [a1, a2], []⟩ :=
    Step.append _ r2 (by decide) rfl (by decide)
  have t5 : Step p ⟨[(0, 1), (0, 2)], [(0, 1), (0, 2)], false, [a1, a2], []⟩
      ⟨[(0, 1), (0, 2)], [(0, 1), (0, 2)], false, [a2], [(0, 1)]⟩ :=
    Step.release _ a1 (by decide) (Or.inl rfl) (by decide)
  have t6 : Step p ⟨[(0, 1), (0, 2)], [(0, 1), (0, 2)], false, [a2], [(0, 1)]⟩
      ⟨[(0, 1), (0, 2)], [(0, 1), (0, 2)], false, [], [(0, 1), (0, 2)]⟩ :=
    Step.release _ a2 (by decide) (Or.inl rfl) (by decide)
  refine ⟨_, .step (.step (.step (.step (.step (.step .refl t1) t2) t3) t4) t5) t6, ?_⟩
  intro h
  have := h (0, 1) (by decide) (0, 2) (by decide) rfl
  simp at this

/-- One request at a time, checked against memory, going on after a failed write, reading the first of two records
at the next start: the write for value 1 fails but leaves its record; memory doesn't hold it, so value 2 is
appended and signed; after a restart the first record, value 1, is found, and value 1 is signed too. -/
theorem unsafe_memory_firstWins :
    ∃ s, Reach ⟨.plain, .afterAppend, true, .memory, .firstWins, false⟩ (⟨[], [], false, [], []⟩ : St Nat Nat) s ∧
      ¬ Safe s := by
  let p : Signer := ⟨.plain, .afterAppend, true, .memory, .firstWins, false⟩
  let r1 : Req Nat Nat := ⟨0, 1, .checked true⟩
  let r2 : Req Nat Nat := ⟨0, 2, .checked true⟩
  let a2 : Req Nat Nat := ⟨0, 2, .appended⟩
  let c1 : Req Nat Nat := ⟨0, 1, .checked false⟩
  -- value 1: checked, its write fails but leaves its record
  have t1 : Step p ⟨[], [], false, [], []⟩ ⟨[], [], false, [r1], []⟩ := Step.check _ 0 1 rfl (by decide) (Or.inl rfl)
  have t2 : Step p ⟨[], [], false, [r1], []⟩ ⟨[(0, 1)], [], false, [], []⟩ :=
    Step.fail _ r1 (by decide) [(0, 1)] rfl
  -- value 2: memory holds no record of the name
  have t3 : Step p ⟨[(0, 1)], [], false, [], []⟩ ⟨[(0, 1)], [], false, [r2], []⟩ :=
    Step.check _ 0 2 rfl (by decide) (Or.inl rfl)
  have t4 : Step p ⟨[(0, 1)], [], false, [r2], []⟩ ⟨[(0, 1), (0, 2)], [(0, 2)], false, [a2], []⟩ :=
    Step.append _ r2 (by decide) rfl (by decide)
  have t5 : Step p ⟨[(0, 1), (0, 2)], [(0, 2)], false, [a2], []⟩ ⟨[(0, 1), (0, 2)], [(0, 2)], false, [], [(0, 2)]⟩ :=
    Step.release _ a2 (by decide) (Or.inl rfl) (by decide)
  -- a restart reads both records; the first is value 1
  have t6 : Step p ⟨[(0, 1), (0, 2)], [(0, 2)], false, [], [(0, 2)]⟩
      ⟨[(0, 1), (0, 2)], [(0, 1), (0, 2)], false, [], [(0, 2)]⟩ := Step.restart _ [] (fun h => Opens.noConfusion h)
  have t7 : Step p ⟨[(0, 1), (0, 2)], [(0, 1), (0, 2)], false, [], [(0, 2)]⟩
      ⟨[(0, 1), (0, 2)], [(0, 1), (0, 2)], false, [c1], [(0, 2)]⟩ :=
    Step.check _ 0 1 rfl (by decide) (Or.inr rfl)
  have t8 : Step p ⟨[(0, 1), (0, 2)], [(0, 1), (0, 2)], false, [c1], [(0, 2)]⟩
      ⟨[(0, 1), (0, 2)], [(0, 1), (0, 2)], false, [], [(0, 2), (0, 1)]⟩ :=
    Step.release _ c1 (by decide) (Or.inr rfl) (by decide)
  refine ⟨_, .step (.step (.step (.step (.step (.step (.step (.step .refl t1) t2) t3) t4) t5) t6) t7) t8, ?_⟩
  intro h
  have := h (0, 2) (by decide) (0, 1) (by decide) rfl
  simp at this

/-! ## The signers -/

/-- The board, an admin device: one request at a time; it checks what it read at start and has appended since (its
admin numbers), and `record_admin_op` refuses a number in memory; a log with a number recorded twice leaves it
`Damaged`, and it signs nothing. -/
def board : Signer := ⟨.ifAbsent, .afterAppend, true, .memory, .refuses, false⟩

/-- The app: a Web Lock per device; IndexedDB, read every time; an `add` that refuses a second use of a key; the uses
read back before the core signs (`app/src/lib/keylog.ts`). -/
def app : Signer := ⟨.ifAbsent, .readBack, true, .storage, .firstWins, false⟩

/-- The Python signer as a command: a lock on the log file for the life of the process, the records read once
(`KeyLog.records`), a log with a key recorded twice refused when it is opened (`_load`), and a failed write ends the
command. (The command line left the repository in December 2026; it is at the tag pre-cleanup-2026-12. `keylog.py`
stays.) -/
def pythonCommand : Signer := ⟨.plain, .afterAppend, true, .memory, .refuses, true⟩

/-- The Python signer as `connect`'s session (bridge.py `serve`, at the tag pre-cleanup-2026-12): as a command, but
a request that fails is answered and the session goes on. After a failed write its `KeyLog` takes no more records
until it is opened again; the model lets it go on appending, which only allows more. -/
def pythonSession : Signer := ⟨.plain, .afterAppend, true, .memory, .refuses, false⟩

/-- `connect`'s session before 2026-12-09: it went on appending after a failed write, and `_load` took a key's first
record. -/
def pythonSessionBefore : Signer := ⟨.plain, .afterAppend, true, .memory, .firstWins, false⟩

theorem board_safe {s0 s : St K V} (h0 : Start board s0) (hr : Reach board s0 s) : Safe s :=
  safe_of_refuses rfl rfl (Or.inl rfl) h0 hr
theorem app_safe {s0 s : St K V} (h0 : Start app s0) (hr : Reach app s0 s) : Safe s :=
  safe_of_readBack rfl h0 hr
theorem pythonCommand_safe {s0 s : St K V} (h0 : Start pythonCommand s0) (hr : Reach pythonCommand s0 s) : Safe s :=
  safe_of_exclusive rfl (Or.inr rfl) h0 hr
theorem pythonSession_safe {s0 s : St K V} (h0 : Start pythonSession s0) (hr : Reach pythonSession s0 s) : Safe s :=
  safe_of_refuses rfl rfl (Or.inl rfl) h0 hr

/-- Before 2026-12-09, `connect`'s session could let a key sign two hashes. -/
theorem pythonSessionBefore_unsafe :
    ∃ s, Reach pythonSessionBefore (⟨[], [], false, [], []⟩ : St Nat Nat) s ∧ ¬ Safe s := unsafe_memory_firstWins

/-- Either of the two changes alone makes it safe: refuse a log with a key recorded twice, or stop at a failed
write. -/
theorem pythonSessionBefore_refuses_safe {s0 s : St K V} (h0 : Start { pythonSessionBefore with opens := .refuses } s0)
    (hr : Reach { pythonSessionBefore with opens := .refuses } s0 s) : Safe s :=
  safe_of_refuses rfl rfl (Or.inl rfl) h0 hr
theorem pythonSessionBefore_failStops_safe {s0 s : St K V}
    (h0 : Start { pythonSessionBefore with failStops := true } s0)
    (hr : Reach { pythonSessionBefore with failStops := true } s0 s) : Safe s :=
  safe_of_exclusive rfl (Or.inr rfl) h0 hr

/-- The app stays safe if any one of its defences is missing. -/
theorem app_safe_without_lock {s0 s : St K V} (h0 : Start { app with exclusive := false } s0)
    (hr : Reach { app with exclusive := false } s0 s) : Safe s := safe_of_readBack rfl h0 hr
theorem app_safe_without_readBack {s0 s : St K V} (h0 : Start { app with release := .afterAppend } s0)
    (hr : Reach { app with release := .afterAppend } s0 s) : Safe s := safe_of_storage_ifAbsent rfl rfl h0 hr
theorem app_safe_without_unique_key {s0 s : St K V} (h0 : Start { app with append := .plain } s0)
    (hr : Reach { app with append := .plain } s0 s) : Safe s := safe_of_readBack rfl h0 hr

/-- The board stays safe if its loop ever took two requests at once. -/
theorem board_safe_overlapping {s0 s : St K V} (h0 : Start { board with exclusive := false } s0)
    (hr : Reach { board with exclusive := false } s0 s) : Safe s := safe_of_refuses rfl rfl (Or.inr rfl) h0 hr

end Keylog
