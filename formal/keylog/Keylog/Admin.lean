import Keylog.Run

/-!
# One admin operation per number

`formal/owner` takes as given that the admin key signs at most one operation per number. On one chain the
counter refuses a second operation under a number already used; across chains nothing does: two operations signed
under one number can each apply on a chain that hasn't used that number yet, and those chains then hold different
keys. This file says who keeps it, with the runs of `Run.lean`: a name is an owner and an operation's number (each owner
counts its own), a value is the operation (for the board, its digest, which names the owner).

There are two roles:
- **The asker** keeps the owner's list of operations: the app's `ops` store (`app/src/lib/db.ts`, `putOp`, one
  record per owner and number). The screens that ask (`PairDevice` in `app/src/screens/setup.tsx`, the slots screen
  `app/src/screens/slots.tsx`, the move screen `app/src/screens/admin-move.tsx`) keep a request unanswered, show
  it, and keep its answer with a second `putOp`. The number they plan (`furthest` in `app/src/lib/admin-chain.ts`)
  is the first one past the furthest chain's counter without an answered operation in the list (with the
  relayer's), so an unanswered request may be asked again under its number for another operation: `putOp`
  replaces an unanswered record.
  A hand-in sends an answer only once a `putOp` has marked its record carried, and an answer that `putOp` refuses
  to mark is never sent. A carried record never changes. An answered record that no hand-in carried loses its
  answer, and so becomes an unanswered request under its number, when the owner state it was planned on is gone:
  the walk below its number no longer gives it. So the carried records only grow, one per name, and this file's run
  is theirs: `log` is the carried records, a `check` and its `append` are the one `putOp` that marks a record
  carried (one readwrite transaction; IndexedDB runs those of one store one after another), and `out` is what the
  hand-ins carried. The other records are not in the run: no answer of theirs has left the browser.
- **The admin device** signs requests:
  - the board checks its own flash log (`Store::record_admin_op`): what it signs is its own run's `out`, whoever
    asked;
  - the admin key in the browser (`app/src/core/ops.ts`, `adminSign`) keeps nothing, and its signatures leave the
    browser only in a hand-in of a record the store marked carried. It may sign a second operation under a number
    whose first answer lost its answer before any hand-in carried it; that first signature never left;
  - the phone (`android/`) keeps nothing, and its signature leaves on its screen when it signs. The phone may sign
    two requests under one number: one replaced by the other, or two browsers' requests.

An admin device can also sign an update as the new key (`Ask::AsNewKey` in `core/src/admin.rs`, issues #12 and #13):
the update to its own key, for the owner whose admin key it becomes. The current admin key signs the same update, so
this is that owner's operation under the update's number, a request like any other here:
- the board writes an ADOPT record (the owner and the number), then the number's record, then signs, each record
  read back. From then on it serves that owner only (`device_serves` in `core/src/admin.rs`: every record in its log
  is one owner's, for the life of its setup), and a log with an admin record before its ADOPT, or two ADOPTs, is
  damaged. These rules only refuse requests, which is the run's `drop`; the ADOPT record holds no operation,
  and `Flash.lean`'s scan reads records of every type alike. So `board_admin` covers what the board
  signs as the new key.
- the phone signs it as any request. The move screen (`app/src/screens/admin-move.tsx`, issue #14) asks the device
  for its half first, keeps the update unanswered, has the browser's admin key sign it, and keeps the answer: so
  `kept_one` covers the browser key's half.

Proved:
- `board_admin`: the board signs at most one operation per number, whatever it is asked, as the new key too.
- `carried_one`: the `ops` store marks at most one operation per owner and number carried, and its hand-ins carry
  only those, with any number of tabs at once, failed writes and restarts.
- `kept_one`: of a device whose signatures leave only in hand-ins of records one such store marked carried, at most
  one operation per number leaves. The admin key in the browser is such a device: its seed is in that browser's
  storage only. The phone is not: what it signed is on its screen.
What goes wrong:
- `opsBefore_unsafe`: the `ops` store before 2026-12-09 read the number in one transaction and wrote it in another,
  with no lock: two tabs both find number 0 free, and each keeps its own operation under it.
- `two_unsafe`: two lists that are each kept safely, but not shared, keep one number with two operations: two
  browsers asking one phone, or one set of 12 words in two browsers. A browser reads the relayer's list before it
  plans a number (issue #28), and the relayer keeps one operation per number, so it takes two browsers asking at
  nearly the same moment, and the relayer still applies only one of them.

IndexedDB's `put` replaces a record where the model's `append` adds one. A record is marked carried only where no
carried record of another operation is (`.ifAbsent`), so the carried records never hold a second operation under a
number, and the two agree; every other `put` changes only a record that isn't carried, which isn't in the run.
-/

namespace Keylog

variable {K V : Type} [DecidableEq K] [DecidableEq V]

set_option linter.unusedSectionVars false

/-- At most one value per name. `Safe s` is `OnePer s.out`. -/
def OnePer (l : List (K × V)) : Prop := ∀ a ∈ l, ∀ b ∈ l, a.1 = b.1 → a.2 = b.2

theorem OnePer.sub {l m : List (K × V)} (h : OnePer m) (hs : ∀ a ∈ l, a ∈ m) : OnePer l :=
  fun a ha b hb he => h a (hs a ha) b (hs b hb) he

theorem safe_iff (s : St K V) : Safe s ↔ OnePer s.out := Iff.rfl

/-- The app's `ops` store before 2026-12-09: `putOp` read the number in one transaction and wrote it with `put` in
another; no lock; the request was shown once the write had completed. -/
def opsBefore : Signer := ⟨.plain, .afterAppend, false, .storage, .firstWins, false⟩

/-- The app's `ops` store, as it marks records carried: `putOp` reads the record under the owner and number and writes
in one readwrite transaction (IndexedDB runs the readwrite transactions of one store one after another); it refuses
when a carried record of another operation is there, and keeps one of the same operation; a hand-in carries the
answer once that transaction has completed. -/
def ops : Signer := ⟨.ifAbsent, .afterAppend, false, .storage, .firstWins, false⟩

/-- The `ops` store marks at most one operation per name (per owner and number) carried, and what its hand-ins carry
is those. -/
theorem carried_one {s0 s : St K V} (h0 : Start ops s0) (hr : Reach ops s0 s) : Safe s :=
  safe_of_storage_ifAbsent rfl rfl h0 hr

/-- The board, as an admin device, signs at most one operation per number, whatever it is asked: its requests are
the run's `check` steps, which take any number and operation; an update it signs as the new key is one of them. -/
theorem board_admin {s0 s : St K V} (h0 : Start board s0) (hr : Reach board s0 s) : OnePer s.out :=
  board_safe h0 hr

/-- A device whose signatures leave only in hand-ins of records one `ops` store marked carried: what leaves holds at
most one operation per number. -/
theorem kept_one {s0 s : St K V} (h0 : Start ops s0) (hr : Reach ops s0 s) {sig : List (K × V)}
    (hs : ∀ a ∈ sig, a ∈ s.out) : OnePer sig :=
  OnePer.sub (carried_one h0 hr) hs

/-- Before 2026-12-09: two tabs both find number 0 free, both write it, both hand on their own. -/
theorem opsBefore_unsafe : ∃ s, Reach opsBefore (⟨[], [], false, [], []⟩ : St Nat Nat) s ∧ ¬ Safe s := by
  let r1 : Req Nat Nat := ⟨0, 1, .checked true⟩
  let r2 : Req Nat Nat := ⟨0, 2, .checked true⟩
  let a1 : Req Nat Nat := ⟨0, 1, .appended⟩
  let a2 : Req Nat Nat := ⟨0, 2, .appended⟩
  have t1 : Step opsBefore ⟨[], [], false, [], []⟩ ⟨[], [], false, [r1], []⟩ :=
    Step.check _ 0 1 rfl (by decide) (Or.inl rfl)
  have t2 : Step opsBefore ⟨[], [], false, [r1], []⟩ ⟨[], [], false, [r1, r2], []⟩ :=
    Step.check _ 0 2 rfl (by decide) (Or.inl rfl)
  have t3 : Step opsBefore ⟨[], [], false, [r1, r2], []⟩ ⟨[(0, 1)], [(0, 1)], false, [r2, a1], []⟩ :=
    Step.append _ r1 (by decide) rfl (by decide)
  have t4 : Step opsBefore ⟨[(0, 1)], [(0, 1)], false, [r2, a1], []⟩
      ⟨[(0, 1), (0, 2)], [(0, 1), (0, 2)], false, [a1, a2], []⟩ :=
    Step.append _ r2 (by decide) rfl (by decide)
  have t5 : Step opsBefore ⟨[(0, 1), (0, 2)], [(0, 1), (0, 2)], false, [a1, a2], []⟩
      ⟨[(0, 1), (0, 2)], [(0, 1), (0, 2)], false, [a2], [(0, 1)]⟩ :=
    Step.release _ a1 (by decide) (Or.inl rfl) (by decide)
  have t6 : Step opsBefore ⟨[(0, 1), (0, 2)], [(0, 1), (0, 2)], false, [a2], [(0, 1)]⟩
      ⟨[(0, 1), (0, 2)], [(0, 1), (0, 2)], false, [], [(0, 1), (0, 2)]⟩ :=
    Step.release _ a2 (by decide) (Or.inl rfl) (by decide)
  refine ⟨_, .step (.step (.step (.step (.step (.step .refl t1) t2) t3) t4) t5) t6, ?_⟩
  intro h
  have := h (0, 1) (by decide) (0, 2) (by decide) rfl
  simp at this

/-- One record marked carried by `ops`, from an empty store: number 0 with operation `v` is handed on. -/
theorem ops_one (v : Nat) :
    Reach ops (⟨[], [], false, [], []⟩ : St Nat Nat) ⟨[(0, v)], [(0, v)], false, [], [(0, v)]⟩ := by
  let r : Req Nat Nat := ⟨0, v, .checked true⟩
  let a : Req Nat Nat := ⟨0, v, .appended⟩
  have t1 : Step ops ⟨[], [], false, [], []⟩ ⟨[], [], false, [r], []⟩ :=
    Step.check _ 0 v rfl (by decide) (Or.inl rfl)
  have t2 : Step ops ⟨[], [], false, [r], []⟩ ⟨[(0, v)], [(0, v)], false, [a], []⟩ := by
    have h := Step.append (p := ops) ⟨[], [], false, [r], []⟩ r (List.mem_singleton_self _) rfl (fun _ => rfl)
    simpa [r, a] using h
  have t3 : Step ops ⟨[(0, v)], [(0, v)], false, [a], []⟩ ⟨[(0, v)], [(0, v)], false, [], [(0, v)]⟩ := by
    have h := Step.release (p := ops) ⟨[(0, v)], [(0, v)], false, [a], []⟩ a (List.mem_singleton_self _)
      (Or.inl rfl) (fun h => nomatch h)
    simpa [a] using h
  exact .step (.step (.step .refl t1) t2) t3

/-- Two stores, each kept by `ops`, that don't share their list: each hands on its own operation under number 0, and
a device that signs what either asks signs two. -/
theorem two_unsafe :
    ∃ s1 s2 : St Nat Nat, Reach ops ⟨[], [], false, [], []⟩ s1 ∧ Reach ops ⟨[], [], false, [], []⟩ s2 ∧
      ¬ OnePer (s1.out ++ s2.out) := by
  refine ⟨_, _, ops_one 1, ops_one 2, ?_⟩
  intro h
  have := h (0, 1) (by decide) (0, 2) (by decide) rfl
  simp at this

end Keylog
