import Keylog.Log

/-!
# The key log's rules for one-time keys

What the signers do before a one-time key signs, as `core/src/keylog.rs` writes it (`pick_slot`, `record_sign`,
`record`). `signer/winterlock_signer/keylog.py` has the same rules under the same names. The app runs the one-time
machine of `device/src/onetime.rs` through core-wasm; formal/device's `Device/KeylogRule.lean` proves that `pickSlot`
answers what it answers over the same log. That the record the app writes is `recordSign`'s is by reading. (The board holds no one-time keys: it signs admin operations only.) Byte strings (Safe, root, hash) are numbers here, and the rules only
compare them.

The rules:
- a one-time key signs one hash; the same hash again is allowed, since a signature is a function of the key and
  the hash, and signing it again shows nothing new;
- the signer picks the slot: slot 0 first, slot 1 for a second, different hash at the same nonce, nothing after.

Proved here, about the log these rules build (`Built`):
- `Built.oneHash`: the log never holds two hashes for one key;
- `Built.twoVersions`: at one nonce of one tree, it holds at most two hashes;
- `recordSign_ok`: what `recordSign` returns is in the log it returns, and was either there already (the same
  hash) or appended to a log with no record of the key;
- `recordSign_reused`, `record_thirdVersion`, `record_again`: the refusals and the same hash again.
-/

namespace Keylog

/-- Keys per nonce (keylog.rs `SLOTS`). -/
def SLOTS : Nat := 2

/-- The nonces a tree of `height` covers (keylog.rs `capacity`). -/
def capacity (height : Nat) : Option Nat :=
  if height = 0 ∨ 64 < height then none else some (2 ^ (height - 1))

/-- The index of the key for `slot` at `nonce`, in a tree whose first nonce is `start` (keylog.rs `key_index`):
`(nonce - start) * 2 + slot`, for a nonce the tree covers and a slot below 2. -/
def keyIndex (nonce start slot height : Nat) : Option Nat :=
  if SLOTS ≤ slot then none else
  match capacity height with
  | none => none
  | some cap => if nonce < start ∨ cap ≤ nonce - start then none else some ((nonce - start) * SLOTS + slot)

/-- A key tree as the key log knows it (keylog.rs `TreeRef`). -/
structure Tree where
  chain : Nat
  safe : Nat
  root : Nat
  start : Nat
  height : Nat
  deriving DecidableEq, Repr

/-- A one-time key's name: its tree (chain, Safe, root) and its index. The log finds records by it. -/
structure Key where
  chain : Nat
  safe : Nat
  root : Nat
  index : Nat
  deriving DecidableEq, Repr

/-- One use of a one-time key (keylog.rs `KeyUse`): the log's "sign" record. -/
structure Use where
  chain : Nat
  safe : Nat
  root : Nat
  start : Nat
  nonce : Nat
  slot : Nat
  index : Nat
  hash : Nat
  deriving DecidableEq, Repr

def Tree.key (t : Tree) (index : Nat) : Key := ⟨t.chain, t.safe, t.root, index⟩
def Use.key (u : Use) : Key := ⟨u.chain, u.safe, u.root, u.index⟩
/-- A use as a record of `Log.lean`: the key's name, the hash. -/
def Use.entry (u : Use) : Key × Nat := (u.key, u.hash)

abbrev Log := List Use

/-- The hash key `k` signed, if the log records a use of it (keylog.rs `find_use`). -/
def findUse (log : Log) (k : Key) : Option Nat := lookup (log.map Use.entry) k

inductive Refused where
  /-- Both keys of the nonce signed other hashes. -/
  | thirdVersion
  /-- This key already signed another hash. -/
  | keyReused
  /-- A nonce outside the tree, or a slot that isn't 0 or 1. -/
  | notInTree
  deriving DecidableEq, Repr

structure Pick where
  slot : Nat
  already : Bool
  deriving DecidableEq, Repr

/-- keylog.rs `pick_slot`, its loop over the two slots written out: the slot whose key already signed this hash,
else the first slot whose key is unused; refused when both keys signed other hashes. -/
def pickSlot (log : Log) (t : Tree) (nonce hash : Nat) : Except Refused Pick :=
  match keyIndex nonce t.start 0 t.height with
  | none => .error .notInTree
  | some k0 =>
    match findUse log (t.key k0) with
    | some h0 =>
      if h0 = hash then .ok ⟨0, true⟩ else
      match keyIndex nonce t.start 1 t.height with
      | none => .error .notInTree
      | some k1 =>
        match findUse log (t.key k1) with
        | some h1 => if h1 = hash then .ok ⟨1, true⟩ else .error .thirdVersion
        | none => .ok ⟨1, false⟩
    | none =>
      match keyIndex nonce t.start 1 t.height with
      | none => .error .notInTree
      | some k1 =>
        match findUse log (t.key k1) with
        | some h1 => if h1 = hash then .ok ⟨1, true⟩ else .ok ⟨0, false⟩
        | none => .ok ⟨0, false⟩

/-- What `recordSign` returns (keylog.rs `Recorded`): the use, and whether the log already held it. -/
structure Recorded where
  use : Use
  already : Bool
  deriving DecidableEq, Repr

/-- keylog.rs `record_sign`: checks the key and records its use before anything signs with it. The same hash
again returns the use without appending. -/
def recordSign (log : Log) (t : Tree) (nonce slot hash : Nat) : Except Refused (Recorded × Log) :=
  match keyIndex nonce t.start slot t.height with
  | none => .error .notInTree
  | some k =>
    let u : Use := ⟨t.chain, t.safe, t.root, t.start, nonce, slot, k, hash⟩
    match findUse log u.key with
    | some prior => if prior = hash then .ok (⟨u, true⟩, log) else .error .keyReused
    | none => .ok (⟨u, false⟩, log ++ [u])

/-- keylog.rs `record`: picks the slot, then records the use. -/
def record (log : Log) (t : Tree) (nonce hash : Nat) : Except Refused (Recorded × Log) :=
  match pickSlot log t nonce hash with
  | .error e => .error e
  | .ok p => recordSign log t nonce p.slot hash

/-! ## Facts about lookups -/

theorem findUse_append {log : Log} {k : Key} {h : Nat} (m : Log) (hf : findUse log k = some h) :
    findUse (log ++ m) k = some h := by
  unfold findUse at *; rw [List.map_append]; exact lookup_append_of_some _ hf

theorem findUse_append_new {log : Log} {u : Use} (hf : findUse log u.key = none) :
    findUse (log ++ [u]) u.key = some u.hash := by
  unfold findUse at *; rw [List.map_append]; exact lookup_append_new hf

theorem findUse_eq_none {log : Log} {k : Key} : findUse log k = none ↔ ∀ u ∈ log, u.key ≠ k := by
  unfold findUse; rw [lookup_eq_none]
  constructor
  · intro h u hu hk; exact h u.hash (List.mem_map.2 ⟨u, hu, by simp [Use.entry, hk]⟩)
  · intro h v hv
    obtain ⟨u, hu, he⟩ := List.mem_map.1 hv
    simp only [Use.entry, Prod.mk.injEq] at he
    exact h u hu he.1

theorem findUse_mem {log : Log} {k : Key} {h : Nat} (hf : findUse log k = some h) :
    ∃ u ∈ log, u.key = k ∧ u.hash = h := by
  unfold findUse at hf
  obtain ⟨u, hu, he⟩ := List.mem_map.1 (lookup_mem hf)
  simp only [Use.entry, Prod.mk.injEq] at he
  exact ⟨u, hu, he.1, he.2⟩

theorem keyIndex_spec {nonce start slot height k : Nat} (h : keyIndex nonce start slot height = some k) :
    slot < SLOTS ∧ start ≤ nonce ∧ k = (nonce - start) * SLOTS + slot := by
  unfold keyIndex at h
  by_cases hsl : SLOTS ≤ slot
  · rw [ite_eq_left hsl] at h; cases h
  · rw [ite_eq_right hsl] at h
    cases hc : capacity height with
    | none => simp only [hc] at h; cases h
    | some cap =>
      simp only [hc] at h
      split at h
      · cases h
      · rename_i hn
        cases h
        exact ⟨Nat.lt_of_not_le hsl, Nat.le_of_not_lt (fun h' => hn (Or.inl h')), rfl⟩

/-- The other slot of a nonce a key covers is covered too. -/
theorem keyIndex_other {nonce start slot height k s : Nat} (h : keyIndex nonce start slot height = some k)
    (hs : s < SLOTS) : keyIndex nonce start s height = some ((nonce - start) * SLOTS + s) := by
  unfold keyIndex at h ⊢
  rw [ite_eq_right (Nat.not_le_of_lt hs)]
  by_cases hsl : SLOTS ≤ slot
  · rw [ite_eq_left hsl] at h; cases h
  · rw [ite_eq_right hsl] at h
    cases hc : capacity height with
    | none => simp only [hc] at h; cases h
    | some cap =>
      simp only [hc] at h ⊢
      split at h
      · cases h
      · rename_i hn; rw [ite_eq_right hn]

/-! ## What `recordSign` returns -/

theorem recordSign_ok {log log' : Log} {t : Tree} {nonce slot hash : Nat} {r : Recorded}
    (h : recordSign log t nonce slot hash = .ok (r, log')) :
    keyIndex nonce t.start slot t.height = some r.use.index ∧
    r.use = ⟨t.chain, t.safe, t.root, t.start, nonce, slot, r.use.index, hash⟩ ∧
    findUse log' r.use.key = some hash ∧
    ((r.already = true ∧ findUse log r.use.key = some hash ∧ log' = log) ∨
     (r.already = false ∧ findUse log r.use.key = none ∧ log' = log ++ [r.use])) := by
  unfold recordSign at h
  cases hk : keyIndex nonce t.start slot t.height with
  | none => simp [hk] at h
  | some k =>
    simp only [hk] at h
    cases hf : findUse log (Use.key ⟨t.chain, t.safe, t.root, t.start, nonce, slot, k, hash⟩) with
    | some prior =>
      simp only [hf] at h
      by_cases hp : prior = hash
      · simp only [hp, ite_true, Except.ok.injEq, Prod.mk.injEq] at h
        obtain ⟨hr, hl⟩ := h
        subst hr; subst hl; subst hp
        exact ⟨rfl, rfl, hf, Or.inl ⟨rfl, hf, rfl⟩⟩
      · simp [hp] at h
    | none =>
      simp only [hf, Except.ok.injEq, Prod.mk.injEq] at h
      obtain ⟨hr, hl⟩ := h
      subst hr; subst hl
      exact ⟨rfl, rfl, findUse_append_new hf, Or.inr ⟨rfl, hf, rfl⟩⟩

/-- A key that signed another hash is refused. -/
theorem recordSign_reused {log : Log} {t : Tree} {nonce slot hash k prior : Nat}
    (hk : keyIndex nonce t.start slot t.height = some k) (hf : findUse log (t.key k) = some prior)
    (hne : prior ≠ hash) : recordSign log t nonce slot hash = .error .keyReused := by
  unfold recordSign
  simp only [hk]
  have : Use.key ⟨t.chain, t.safe, t.root, t.start, nonce, slot, k, hash⟩ = t.key k := rfl
  rw [this, hf]; simp [hne]

theorem record_ok {log log' : Log} {t : Tree} {nonce hash : Nat} {r : Recorded}
    (h : record log t nonce hash = .ok (r, log')) :
    ∃ p : Pick, pickSlot log t nonce hash = .ok p ∧ recordSign log t nonce p.slot hash = .ok (r, log') := by
  unfold record at h
  cases hp : pickSlot log t nonce hash with
  | error e => simp [hp] at h
  | ok p => simp only [hp] at h; exact ⟨p, rfl, h⟩

/-- Both keys of a nonce signed other hashes: a third is refused. -/
theorem record_thirdVersion {log : Log} {t : Tree} {nonce hash k0 k1 h0 h1 : Nat}
    (hk0 : keyIndex nonce t.start 0 t.height = some k0) (hk1 : keyIndex nonce t.start 1 t.height = some k1)
    (hf0 : findUse log (t.key k0) = some h0) (hf1 : findUse log (t.key k1) = some h1)
    (hn0 : h0 ≠ hash) (hn1 : h1 ≠ hash) : record log t nonce hash = .error .thirdVersion := by
  unfold record pickSlot
  simp [hk0, hk1, hf0, hf1, hn0, hn1]

/-- `pickSlot` for a nonce the tree covers, its two lookups side by side. -/
theorem pickSlot_eq {log : Log} {t : Tree} {nonce hash k0 k1 : Nat}
    (hk0 : keyIndex nonce t.start 0 t.height = some k0) (hk1 : keyIndex nonce t.start 1 t.height = some k1) :
    pickSlot log t nonce hash =
      match findUse log (t.key k0), findUse log (t.key k1) with
      | some h0, some h1 =>
        if h0 = hash then .ok ⟨0, true⟩ else if h1 = hash then .ok ⟨1, true⟩ else .error .thirdVersion
      | some h0, none => if h0 = hash then .ok ⟨0, true⟩ else .ok ⟨1, false⟩
      | none, some h1 => if h1 = hash then .ok ⟨1, true⟩ else .ok ⟨0, false⟩
      | none, none => .ok ⟨0, false⟩ := by
  unfold pickSlot
  simp only [hk0, hk1]
  cases findUse log (t.key k0) <;> cases findUse log (t.key k1) <;> simp

theorem recordSign_again {log : Log} {t : Tree} {nonce slot hash k : Nat}
    (hk : keyIndex nonce t.start slot t.height = some k) (hf : findUse log (t.key k) = some hash) :
    recordSign log t nonce slot hash = .ok (⟨⟨t.chain, t.safe, t.root, t.start, nonce, slot, k, hash⟩, true⟩, log) := by
  unfold recordSign
  simp only [hk]
  have : Use.key ⟨t.chain, t.safe, t.root, t.start, nonce, slot, k, hash⟩ = t.key k := rfl
  rw [this, hf]; simp

/-- A hash that one of the nonce's keys already signed is signed again by a key that signed it, and nothing is
appended. -/
theorem record_again {log : Log} {t : Tree} {nonce hash slot k : Nat}
    (hk : keyIndex nonce t.start slot t.height = some k) (hf : findUse log (t.key k) = some hash) :
    ∃ u, record log t nonce hash = .ok (⟨u, true⟩, log) := by
  have hs := (keyIndex_spec hk).1
  obtain ⟨k0, hk0⟩ : ∃ k0, keyIndex nonce t.start 0 t.height = some k0 := ⟨_, keyIndex_other hk (by decide)⟩
  obtain ⟨k1, hk1⟩ : ∃ k1, keyIndex nonce t.start 1 t.height = some k1 := ⟨_, keyIndex_other hk (by decide)⟩
  have hslot : slot = 0 ∨ slot = 1 := by simp only [SLOTS] at hs; omega
  unfold record
  rw [pickSlot_eq hk0 hk1]
  rcases hslot with rfl | rfl
  · rw [hk0] at hk; cases hk
    rw [hf]
    cases findUse log (t.key k1) <;> exact ⟨_, by simp only [ite_true]; exact recordSign_again hk0 hf⟩
  · rw [hk1] at hk; cases hk
    rw [hf]
    cases hf0 : findUse log (t.key k0) with
    | none => exact ⟨_, by simp only [ite_true]; exact recordSign_again hk1 hf⟩
    | some v0 =>
      by_cases he : v0 = hash
      · subst he; exact ⟨_, by simp only [ite_true]; exact recordSign_again hk0 hf0⟩
      · exact ⟨_, by simp only [he, ite_false, ite_true]; exact recordSign_again hk1 hf⟩

/-! ## The logs the rules build -/

/-- No key holds two hashes. -/
def OneHash (log : Log) : Prop := ∀ u ∈ log, ∀ v ∈ log, u.key = v.key → u.hash = v.hash

/-- A use as `recordSign` makes it: a slot below 2, a nonce from the tree's start, and the index from both. -/
def WellFormed (u : Use) : Prop := u.slot < SLOTS ∧ u.start ≤ u.nonce ∧ u.index = (u.nonce - u.start) * SLOTS + u.slot

/-- The logs built from an empty log by `recordSign` (and so by `record`), for any trees. -/
inductive Built : Log → Prop
  | empty : Built []
  | sign {log log' : Log} {t : Tree} {nonce slot hash : Nat} {r : Recorded} :
      Built log → recordSign log t nonce slot hash = .ok (r, log') → Built log'

theorem Built.record {log log' : Log} {t : Tree} {nonce hash : Nat} {r : Recorded} (hb : Built log)
    (h : record log t nonce hash = .ok (r, log')) : Built log' := by
  obtain ⟨_, _, h⟩ := record_ok h; exact hb.sign h

theorem OneHash.findUse {log : Log} (h : OneHash log) {u : Use} (hu : u ∈ log) :
    Keylog.findUse log u.key = some u.hash := by
  cases hf : Keylog.findUse log u.key with
  | none => exact absurd rfl (findUse_eq_none.1 hf u hu)
  | some h' =>
    obtain ⟨v, hv, hk, hh⟩ := findUse_mem hf
    rw [← hh, h v hv u hu hk]

theorem recordSign_oneHash {log log' : Log} {t : Tree} {nonce slot hash : Nat} {r : Recorded}
    (hl : OneHash log) (h : recordSign log t nonce slot hash = .ok (r, log')) : OneHash log' := by
  obtain ⟨_, _, _, ⟨_, _, rfl⟩ | ⟨_, hn, rfl⟩⟩ := recordSign_ok h
  · exact hl
  · have hn := findUse_eq_none.1 hn
    intro u hu v hv hk
    simp only [List.mem_append, List.mem_singleton] at hu hv
    rcases hu with hu | rfl <;> rcases hv with hv | rfl
    · exact hl u hu v hv hk
    · exact absurd hk (hn u hu)
    · exact absurd hk.symm (hn v hv)
    · rfl

theorem recordSign_wellFormed {log log' : Log} {t : Tree} {nonce slot hash : Nat} {r : Recorded}
    (hl : ∀ u ∈ log, WellFormed u) (h : recordSign log t nonce slot hash = .ok (r, log')) :
    ∀ u ∈ log', WellFormed u := by
  obtain ⟨hk, he, _, ⟨_, _, rfl⟩ | ⟨_, _, rfl⟩⟩ := recordSign_ok h
  · exact hl
  · intro u hu
    simp only [List.mem_append, List.mem_singleton] at hu
    rcases hu with hu | rfl
    · exact hl u hu
    · rw [he]; exact keyIndex_spec hk

theorem Built.oneHash {log : Log} (h : Built log) : OneHash log := by
  induction h with
  | empty => intro u hu; simp at hu
  | sign _ hs ih => exact recordSign_oneHash ih hs

theorem Built.wellFormed {log : Log} (h : Built log) : ∀ u ∈ log, WellFormed u := by
  induction h with
  | empty => intro u hu; simp at hu
  | sign _ hs ih => exact recordSign_wellFormed ih hs

/-- At one nonce of one tree, a log the rules build holds at most two hashes (D4: a second version of a
transaction, never a third). -/
theorem Built.twoVersions {log : Log} (hb : Built log) (chain safe root start nonce : Nat) :
    ∃ h0 h1, ∀ u ∈ log, u.chain = chain → u.safe = safe → u.root = root → u.start = start → u.nonce = nonce →
      u.hash = h0 ∨ u.hash = h1 := by
  have ho := hb.oneHash
  have hw := hb.wellFormed
  let key (slot : Nat) : Key := ⟨chain, safe, root, (nonce - start) * SLOTS + slot⟩
  refine ⟨(findUse log (key 0)).getD 0, (findUse log (key 1)).getD 0, ?_⟩
  intro u hu hc hs hr hst hn
  obtain ⟨hsl, _, hi⟩ := hw u hu
  have hf := ho.findUse hu
  have : u.key = key u.slot := by simp [Use.key, key, hc, hs, hr, hi, hst, hn]
  rw [this] at hf
  have : u.slot = 0 ∨ u.slot = 1 := by simp [SLOTS] at hsl; omega
  rcases this with h | h <;> rw [h] at hf <;> simp [hf]

end Keylog
