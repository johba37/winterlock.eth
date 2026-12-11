import Device.OneTime
import Keylog.Rules
import Keylog.Run

/-!
# The key log's rule is the one-time machine

`formal/keylog` states the rule that picks a one-time key on its own (`Keylog.pickSlot`, written from
`core/src/keylog.rs`'s `pick_slot`) and proves facts about the logs it builds (`Rules.lean`) and about signers that
run it with requests that overlap, writes that fail and restarts (`Run.lean`, `app_safe` for the extension). The
extension runs `device/src/onetime.rs` (`core-wasm/src/lib.rs`): it reads the uses its durable log holds for a tree
into `read`, from a tree just made, and acts on `decide`. This file proves that the two are one rule.

Over a key log `log` (every use of every tree, in order) and a tree `t` of it:
- `readAll_new`: reading the tree's records in (`usesOf`) from a tree just made, the machine holds exactly those
  records (`pairsOf`), with the tree's place;
- `used_pairsOf`: what the machine finds for a key is what the key log finds for its name (`findUse`, a `lookup`);
- `pickSlot_eq`: `pickSlot` answers what `decide` answers over that tree: the same slot, whether the key already
  signed the hash, and the same refusals;
- `write_free` and `sign_holds`: a record `decide` names is for a name the log holds nothing for (what `Run.lean`'s
  `check` and an `ifAbsent` append need), and a key `decide` signs with holds this hash in the log (what `check`
  needs for a request with nothing to append, and what `readBack` needs before a signature leaves);
- `extension`: the three together, for the machine as the extension holds it after reading its log.

Two links, apart: the rule `Rules.lean`'s `Built.oneHash` is about picks what the machine picks (`pickSlot_eq`); and
`app_safe`, which holds for any key and hash a request names however the key was picked, allows the machine's answers
(`write_free`, `sign_holds`). That the extension's code makes `Run.lean`'s steps (the store, the lock, the order of
record and signature), and that the record it writes is the one `recordSign` names, is by reading and tests.
-/

namespace Device.KeylogRule

open Keylog

/-- Whether a use is of tree `t` (the extension's `usesOf`: chain, Safe and root). -/
def ofTree (t : Keylog.Tree) (u : Keylog.Use) : Bool :=
  decide (u.chain = t.chain ∧ u.safe = t.safe ∧ u.root = t.root)

/-- The uses of tree `t` in the log, in order, as the machine reads them: a key index and the hash it signed. -/
def usesOf (log : Keylog.Log) (t : Keylog.Tree) : List (OneTime.Use Nat) :=
  (log.filter (ofTree t)).map fun u => ⟨u.index, u.hash⟩

/-- The same, as the machine holds them. -/
def pairsOf (log : Keylog.Log) (t : Keylog.Tree) : List (Nat × Nat) :=
  (log.filter (ofTree t)).map fun u => (u.index, u.hash)

theorem readAll_uses {t t' : OneTime.Tree Nat} {us : List (OneTime.Use Nat)} (h : OneTime.readAll t us = .ok t') :
    t' = { t with uses := t.uses ++ us.map fun u => (u.index, u.digest) } := by
  induction us generalizing t with
  | nil => cases h; simp
  | cons u us ih =>
    simp only [OneTime.readAll] at h
    split at h
    · next t1 hr =>
      simp only [OneTime.read] at hr
      split at hr; · cases hr
      split at hr; · cases hr
      cases hr
      rw [ih h]
      simp
    · cases h

/-- From a tree just made, the machine holds the tree's records, in the log's order. -/
theorem readAll_new {s n : Nat} {log : Keylog.Log} {t : Keylog.Tree} {t0 dt : OneTime.Tree Nat}
    (h0 : OneTime.Tree.new s n = some t0) (h : OneTime.readAll t0 (usesOf log t) = .ok dt) :
    dt = ⟨s, n, pairsOf log t⟩ := by
  simp only [OneTime.Tree.new] at h0
  split at h0; · cases h0
  cases h0
  rw [readAll_uses h]
  simp [usesOf, pairsOf]

/-- What the machine finds for key `i` is what the log finds for the name of the tree's key `i`. -/
theorem used_pairsOf (log : Keylog.Log) (t : Keylog.Tree) (i : Nat) :
    OneTime.used (pairsOf log t) i = findUse log (t.key i) := by
  induction log with
  | nil => simp [pairsOf, findUse, OneTime.used]
  | cons u rest ih =>
    simp only [pairsOf, findUse, List.map_cons, lookup] at ih ⊢
    by_cases ht : ofTree t u = true
    · simp only [List.filter_cons_of_pos ht, List.map_cons, OneTime.used]
      simp only [ofTree, decide_eq_true_eq] at ht
      obtain ⟨hc, hs, hr⟩ := ht
      simp only [Use.entry, Use.key, Keylog.Tree.key, Key.mk.injEq, hc, hs, hr, true_and]
      by_cases hi : u.index = i
      · simp [hi]
      · simp only [hi, ite_false]; exact ih
    · simp only [List.filter_cons_of_neg ht]
      simp only [ofTree, decide_eq_true_eq] at ht
      have hk : (Use.entry u).1 ≠ t.key i := by
        simp only [Use.entry, Use.key, Keylog.Tree.key, ne_eq, Key.mk.injEq, not_and]
        intro hc hs hr; exact absurd ⟨hc, hs, hr⟩ ht
      simp only [hk, ite_false]; exact ih

/-- `pickSlot`'s answer, from `decide`'s. -/
def toPick : OneTime.Decision Nat → Except Refused Pick
  | .refuse .outside => .error .notInTree
  | .refuse .thirdVersion => .error .thirdVersion
  | .write u => .ok ⟨u.index % 2, false⟩
  | .sign i => .ok ⟨i % 2, true⟩

/-- `pickSlot`'s answer inside the tree, from what the nonce's two keys signed (`a`, `b`). -/
def pickOf (a b : Option Nat) (h : Nat) : Except Refused Pick :=
  match a with
  | some h0 =>
    if h0 = h then .ok ⟨0, true⟩ else
    match b with
    | some h1 => if h1 = h then .ok ⟨1, true⟩ else .error .thirdVersion
    | none => .ok ⟨1, false⟩
  | none =>
    match b with
    | some h1 => if h1 = h then .ok ⟨1, true⟩ else .ok ⟨0, false⟩
    | none => .ok ⟨0, false⟩

/-- `decide`'s answer inside the tree, for the nonce's first key `k`, from what its two keys signed. -/
def decideOf (k : Nat) (a b : Option Nat) (h : Nat) : OneTime.Decision Nat :=
  if a = some h then .sign k
  else if b = some h then .sign (k + 1)
  else if a = none then .write ⟨k, h⟩
  else if b = none then .write ⟨k + 1, h⟩
  else .refuse .thirdVersion

theorem pickOf_eq (k : Nat) (hk : k % 2 = 0) (a b : Option Nat) (h : Nat) :
    pickOf a b h = toPick (decideOf k a b h) := by
  have hk1 : (k + 1) % 2 = 1 := by omega
  rcases a with _ | x <;> rcases b with _ | y
  · simp [pickOf, decideOf, toPick, hk]
  · by_cases hy : y = h
    · subst hy; simp [pickOf, decideOf, toPick, hk1]
    · simp [pickOf, decideOf, toPick, hk, hy]
  · by_cases hx : x = h
    · subst hx; simp [pickOf, decideOf, toPick, hk]
    · simp [pickOf, decideOf, toPick, hk1, hx]
  · by_cases hx : x = h
    · subst hx; simp [pickOf, decideOf, toPick, hk]
    · by_cases hy : y = h
      · subst hy; simp [pickOf, decideOf, toPick, hk1, hx]
      · simp [pickOf, decideOf, toPick, hx, hy]

/-- `pickSlot` over the log answers what `decide` answers over the tree's records, for a tree whose height gives `cap`
nonces. -/
theorem pickSlot_eq (log : Keylog.Log) (t : Keylog.Tree) {cap : Nat} (hc : capacity t.height = some cap)
    (n h : Nat) : pickSlot log t n h = toPick (OneTime.decide ⟨t.start, cap, pairsOf log t⟩ n h) := by
  by_cases hn : n < t.start ∨ cap ≤ n - t.start
  · have hd : OneTime.decide ⟨t.start, cap, pairsOf log t⟩ n h = .refuse .outside := by
      simp only [OneTime.decide]
      by_cases h2 : n < t.start
      · simp [h2]
      · have h1 : n - t.start ≥ cap := by omega
        simp [h2, h1]
    rw [hd]
    simp [pickSlot, keyIndex, SLOTS, hc, hn, toPick]
  · have hd : OneTime.decide ⟨t.start, cap, pairsOf log t⟩ n h =
        decideOf ((n - t.start) * 2) (OneTime.used (pairsOf log t) ((n - t.start) * 2))
          (OneTime.used (pairsOf log t) ((n - t.start) * 2 + 1)) h := by
      have h1 : ¬ n < t.start := fun x => hn (Or.inl x)
      have h2 : ¬ n - t.start ≥ cap := fun x => hn (Or.inr x)
      simp only [OneTime.decide, h1, h2, ite_false, decideOf]
    have hp : pickSlot log t n h =
        pickOf (findUse log (t.key ((n - t.start) * 2))) (findUse log (t.key ((n - t.start) * 2 + 1))) h := by
      simp only [pickSlot, keyIndex, SLOTS, hc, hn, ite_false, show ¬ (2 ≤ 0) by omega, show ¬ (2 ≤ 1) by omega,
        Nat.add_zero]
      rfl
    rw [hd, hp, ← used_pairsOf, ← used_pairsOf]
    exact pickOf_eq _ (by omega) _ _ h

/-- A record `decide` names is for a name the log holds nothing for. -/
theorem write_free {log : Keylog.Log} {t : Keylog.Tree} {s cap n h : Nat} {u : OneTime.Use Nat}
    (hw : OneTime.decide ⟨s, cap, pairsOf log t⟩ n h = .write u) :
    lookup (log.map Use.entry) (t.key u.index) = none ∧ u.digest = h := by
  obtain ⟨hu, hd, _⟩ := OneTime.decide_write hw
  refine ⟨?_, hd⟩
  have := used_pairsOf log t u.index
  simp only at hu
  rw [hu] at this
  exact this.symm

/-- A key `decide` signs with holds this hash in the log. -/
theorem sign_holds {log : Keylog.Log} {t : Keylog.Tree} {s cap n h i : Nat}
    (hs : OneTime.decide ⟨s, cap, pairsOf log t⟩ n h = .sign i) :
    lookup (log.map Use.entry) (t.key i) = some h := by
  obtain ⟨hu, _, _⟩ := OneTime.decide_sign hs
  have := used_pairsOf log t i
  simp only at hu
  rw [hu] at this
  exact this.symm

/-- The machine as the extension holds it, after reading its log's records of tree `t` into a tree just made of the
tree's `cap` nonces: `pickSlot` answers what it answers; a record it names is for a free name; a key it signs with
holds the hash. -/
theorem extension {log : Keylog.Log} {t : Keylog.Tree} {cap n h : Nat} {t0 dt : OneTime.Tree Nat}
    (hc : capacity t.height = some cap) (h0 : OneTime.Tree.new t.start cap = some t0)
    (hr : OneTime.readAll t0 (usesOf log t) = .ok dt) :
    pickSlot log t n h = toPick (OneTime.decide dt n h) ∧
    (∀ u, OneTime.decide dt n h = .write u → lookup (log.map Use.entry) (t.key u.index) = none ∧ u.digest = h) ∧
    (∀ i, OneTime.decide dt n h = .sign i → lookup (log.map Use.entry) (t.key i) = some h) := by
  rw [readAll_new h0 hr]
  exact ⟨pickSlot_eq log t hc n h, fun _ hw => write_free hw, fun _ hs => sign_holds hs⟩

end Device.KeylogRule
