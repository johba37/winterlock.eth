/-!
# A log of names and values

The key log, seen from far: a list of records, each a name and a value, only ever added to at its end. A lookup
returns the value of the first record with the name, as every signer's lookup does (keylog.rs `find_use` over a
`MemoryLog`, keylog.py `used`, the board's `find_use` and `admin_op`). Two kinds of names use it: a one-time key
(its value is the hash it signed) and an admin operation's number (its value is the operation's digest).

The one fact the rest stands on: adding records at the end never changes a value a lookup has already found.
-/

namespace Keylog

/-- The value of the first record named `k`. -/
def lookup {K V : Type} [DecidableEq K] : List (K × V) → K → Option V
  | [], _ => none
  | (k', v) :: rest, k => if k' = k then some v else lookup rest k

section
variable {K V : Type} [DecidableEq K]

@[simp] theorem lookup_nil (k : K) : lookup ([] : List (K × V)) k = none := rfl

theorem lookup_cons (k' k : K) (v : V) (rest : List (K × V)) :
    lookup ((k', v) :: rest) k = if k' = k then some v else lookup rest k := rfl

/-- A value found stays found, whatever is added after it. -/
theorem lookup_append_of_some {l : List (K × V)} {k : K} {v : V} (m : List (K × V))
    (h : lookup l k = some v) : lookup (l ++ m) k = some v := by
  induction l with
  | nil => simp at h
  | cons e rest ih =>
    obtain ⟨k', v'⟩ := e
    rw [lookup_cons] at h
    show lookup ((k', v') :: (rest ++ m)) k = some v
    rw [lookup_cons]
    by_cases hk : k' = k
    · simp only [hk, ite_true] at h ⊢; exact h
    · simp only [hk, ite_false] at h ⊢; exact ih h

/-- A name the log doesn't hold is looked up in what is added. -/
theorem lookup_append_of_none {l : List (K × V)} {k : K} (m : List (K × V))
    (h : lookup l k = none) : lookup (l ++ m) k = lookup m k := by
  induction l with
  | nil => rfl
  | cons e rest ih =>
    obtain ⟨k', v'⟩ := e
    rw [lookup_cons] at h
    show lookup ((k', v') :: (rest ++ m)) k = lookup m k
    rw [lookup_cons]
    by_cases hk : k' = k
    · simp [hk] at h
    · simp only [hk, ite_false] at h ⊢; exact ih h

/-- A record added for a name the log doesn't hold is what a lookup finds. -/
theorem lookup_append_new {l : List (K × V)} {k : K} {v : V} (h : lookup l k = none) :
    lookup (l ++ [(k, v)]) k = some v := by
  rw [lookup_append_of_none _ h]; simp [lookup_cons]

theorem lookup_mem {l : List (K × V)} {k : K} {v : V} (h : lookup l k = some v) : (k, v) ∈ l := by
  induction l with
  | nil => simp at h
  | cons e rest ih =>
    obtain ⟨k', v'⟩ := e
    rw [lookup_cons] at h
    by_cases hk : k' = k
    · simp only [hk, ite_true, Option.some.injEq] at h
      subst hk; subst h; exact List.mem_cons_self
    · simp only [hk, ite_false] at h; exact List.mem_cons_of_mem _ (ih h)

theorem lookup_eq_none {l : List (K × V)} {k : K} : lookup l k = none ↔ ∀ v, (k, v) ∉ l := by
  induction l with
  | nil => simp
  | cons e rest ih =>
    obtain ⟨k', v'⟩ := e
    rw [lookup_cons]
    by_cases hk : k' = k
    · subst hk
      rw [ite_eq_left rfl]
      exact ⟨fun h => (nomatch h), fun h => absurd List.mem_cons_self (h v')⟩
    · simp only [hk, ite_false, ih, List.mem_cons, Prod.mk.injEq, not_or]
      exact ⟨fun h v => ⟨fun h' => hk h'.1.symm, h v⟩, fun h v => (h v).2⟩

end

end Keylog
