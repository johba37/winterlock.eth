import Keylog.Run

/-!
# One admin operation per number

`formal/owner` takes as given that the admin key signs at most one operation per number. On one chain the
counter refuses a second operation under a number already used; across chains nothing does: two operations signed
under one number can each apply on a chain that hasn't used that number yet, and those chains then hold different
keys. This file says who keeps it, with the runs of `Run.lean`: a name is an owner and an operation's number (each owner
counts its own), a value is the operation (for the board, its digest, which names the owner).

There are two roles:
- **The asker** keeps the owner's list of operations and shows an operation's request only once the list holds it
  durably: the app's `ops` store (`app/src/lib/db.ts`, `putOp`, called by `PairDevice` in
  `app/src/screens/setup.tsx`, by the slots screen, `app/src/screens/slots.tsx`, and by the move screen,
  `app/src/screens/admin-move.tsx`). The requests it has shown are its run's `out`. Its checks are the number it plans
  (`planPairing`, `planEmpty` and `planUpdate` in `app/src/lib/admin-chain.ts`: one above every number on a chain and
  in the list, which since issue #28 includes the relayer's list of the owner's operations, `withRelayerOps`; or, for
  `planUpdate`, the number of the same update already in the list) and `putOp`'s own. Since version 4 of the app's database (2026-12-09, issue #27) the store keeps one record per owner and
  number. Records kept before version 4 were moved over with the owner `''` and count for every owner: `putOp`
  reads the owner's record and the `''` record under the number in its one transaction, and refuses when either
  holds another operation. It refuses an owner that is not an address, so no write after the upgrade makes a `''`
  record. For the name (owner, number) the store's record is therefore the `''` one if the upgrade left one, else
  the owner's; when both exist they hold the same operation.
- **The admin device** signs requests:
  - the board checks its own flash log (`Store::record_admin_op`): what it signs is its own run's `out`, whoever
    asked;
  - the phone (`android/`) and the admin key in the browser (`app/src/core/ops.ts`, `adminSign`) keep nothing, and
    sign the request they are shown.

An admin device can also sign an update as the new key (`Ask::AsNewKey` in `core/src/admin.rs`, issues #12 and #13):
the update to its own key, for the owner whose admin key it becomes. The current admin key signs the same update, so
this is that owner's operation under the update's number, a request like any other here:
- the board writes an ADOPT record (the owner and the number), then the number's record, then signs, each record
  read back. From then on it serves that owner only (`device_serves` in `core/src/admin.rs`: every record in its log
  is one owner's, for the life of its setup), and a log with an admin record before its ADOPT, or two ADOPTs, is
  damaged. These rules only refuse requests, which is the run's `drop`; the ADOPT record holds no operation,
  and `Flash.lean`'s scan reads records of every type alike. So `board_admin` covers what the board
  signs as the new key.
- the phone and the browser key sign it as any request. The extension asks for it when the admin key moves to an
  offline device (`app/src/screens/admin-move.tsx`, issue #14): the device signs as the new key first, then the
  screen puts the update in the list (`putOp`), and only then does the browser's admin key sign it. So `shown_one`
  covers the browser key's half. The phone is shown its request before the list holds the update, so this model does
  not cover the phone's half.

Proved:
- `board_admin`: the board signs at most one operation per number, whatever it is asked, as the new key too.
- `ops_safe`: the `ops` store as fixed on 2026-12-09 (`putOp` reads and writes in one transaction) shows at most one
  operation per owner and number, with any number of tabs at once, failed writes and restarts.
- `shown_one`: a device that signs only requests one such store has shown signs at most one operation per number.
  The admin key in the browser is such a device: its seed is in that browser's storage only. So is the phone, as
  long as one browser asks it for this owner's operations.
What goes wrong:
- `opsBefore_unsafe`: the `ops` store before 2026-12-09 read the number in one transaction and wrote it in another,
  with no lock: two tabs both find number 0 free, and each shows its own operation under it.
- `two_unsafe`: two lists that are each kept safely, but not shared, show one number with two operations: two
  browsers asking one phone, or one set of 12 words on two admin devices. Since issue #28 a browser reads the
  relayer's list before it plans a number and hands in each answer at once, so it takes two browsers asking at
  nearly the same moment.

IndexedDB's `put` replaces a record where the model's `append` adds one. With `.ifAbsent` the store never holds a
second operation under a number, so the two agree; before the fix, the second tab's `put` replaced the first's
record, which the counterexample doesn't need.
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

/-- The app's `ops` store: `putOp` reads the owner's record under the number, and the one kept before version 4, and
writes in one readwrite transaction (IndexedDB runs the readwrite transactions of one store one after another), and
refuses when either holds another operation; the request is shown once that transaction has completed. -/
def ops : Signer := ⟨.ifAbsent, .afterAppend, false, .storage, .firstWins, false⟩

/-- The `ops` store shows at most one operation per name: per owner and number. -/
theorem ops_safe {s0 s : St K V} (h0 : Start ops s0) (hr : Reach ops s0 s) : Safe s :=
  safe_of_storage_ifAbsent rfl rfl h0 hr

/-- The board, as an admin device, signs at most one operation per number, whatever it is asked: its requests are
the run's `check` steps, which take any number and operation; an update it signs as the new key is one of them. -/
theorem board_admin {s0 s : St K V} (h0 : Start board s0) (hr : Reach board s0 s) : OnePer s.out :=
  board_safe h0 hr

/-- A device that keeps nothing, and signs only requests one `ops` store has shown, signs at most one operation per
number. -/
theorem shown_one {s0 s : St K V} (h0 : Start ops s0) (hr : Reach ops s0 s) {sig : List (K × V)}
    (hs : ∀ a ∈ sig, a ∈ s.out) : OnePer sig :=
  OnePer.sub (ops_safe h0 hr) hs

/-- Before 2026-12-09: two tabs both find number 0 free, both write it, both show their request. -/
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

/-- One request of `ops`, from an empty store: number 0 with operation `v` is shown. -/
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

/-- Two stores, each kept by `ops`, that don't share their list: each shows its own operation under number 0, and
a device that signs what either shows signs two. -/
theorem two_unsafe :
    ∃ s1 s2 : St Nat Nat, Reach ops ⟨[], [], false, [], []⟩ s1 ∧ Reach ops ⟨[], [], false, [], []⟩ s2 ∧
      ¬ OnePer (s1.out ++ s2.out) := by
  refine ⟨_, _, ops_one 1, ops_one 2, ?_⟩
  intro h
  have := h (0, 1) (by decide) (0, 2) (by decide) rfl
  simp at this

end Keylog
