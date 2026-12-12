import SysModel.Model
import SysModel.Tx
import Device.Run

/-!
# The phone's and the board's step is the proved machine's

`signerSteps` lets a phone or a board sign only through `machine`: `Device.decide` on the state it keeps
(`Device.St`), writing and reading in (`Device.read`) each record `decide` names, until `decide` says sign.
`machine_runs` proves that this is a run of `formal/device`'s run model (`Device.Step`, `Device.Reach`): from any device
of that model whose state in memory is the one kept here, not damaged and not stopped, there is a run that ends with
the state the system model keeps and one more signature, by the device's key, of the owner, number and operation asked.
So `Device.safe` (one digest per key and number, one owner) is about the signatures the phone and the board give here.

`afterMove_board`: the state the scenarios start a board or phone in after the move (`Main.afterMove`) is the one
`machine` reaches when it signs #1 as the new key.

`pick_runs`: the same for one-time keys. When the paired browser signs a transaction (`Tx.pick`, `OneTime.decide` over
its log), that is a run of `formal/device`'s one-time run model (`OneTime.Step`): the record written first when the
key is new, then the signature. So `OneTime.safe` (one digest per key) is about one browser's log as long as nothing
but signing adds to it or takes from it; what a rollback or a copy does is the search's to
check (P1), outside that model.

That the system model changes a device's kept state only through `machine`, and empties it (a device set up again,
erased, made new) only to start again from `Device.St.new`, is by reading `Model.lean` (`adm :=`).
-/

namespace SysModel

open Owner

theorem reach_trans {d1 d2 d3 : Device.Dev Nat Op Nat} (h1 : Device.Reach d1 d2) (h2 : Device.Reach d2 d3) :
    Device.Reach d1 d3 := by
  induction h2 with
  | refl => exact h1
  | step _ hs ih => exact Device.Reach.step ih hs

/-- The records `decide` names for an operation of an owner, or as a new key, keep the device's key. -/
theorem decide_write_key {st : Device.St Nat Op Nat} {a : Device.Ask Nat Op Nat} {r : Device.Rec Nat Op Nat}
    {st' : Device.St Nat Op Nat} (ha : (∃ o n dg, a = .op o n dg) ∨ ∃ o n dg, a = .asNewKey o n dg)
    (hd : Device.decide st a = .write r) (hr : Device.read st r = .ok st') : st'.key = st.key := by
  have hw : (∃ n dg, r = .op n dg) ∨ ∃ o n, r = .adopt o n := by
    rcases ha with ⟨o, n, dg, rfl⟩ | ⟨o, n, dg, rfl⟩
    · simp only [Device.decide, Device.byNumber] at hd
      split at hd
      · simp at hd
      · split at hd
        · simp at hd
        · split at hd
          · split at hd <;> simp at hd
          · simp only [Device.Decision.write.injEq] at hd
            exact Or.inl ⟨n, dg, hd.symm⟩
    · simp only [Device.decide, Device.byNumber] at hd
      split at hd
      · simp at hd
      · split at hd
        · split at hd
          · simp at hd
          · split at hd
            · simp at hd
            · simp only [Device.Decision.write.injEq] at hd
              exact Or.inr ⟨o, n, hd.symm⟩
        · split at hd
          · simp at hd
          · split at hd
            · split at hd <;> simp at hd
            · simp only [Device.Decision.write.injEq] at hd
              exact Or.inl ⟨n, dg, hd.symm⟩
  rcases hw with ⟨n, dg, rfl⟩ | ⟨o, n, rfl⟩
  · simp only [Device.read] at hr
    split at hr
    · simp at hr
    · split at hr
      · simp at hr
      · simp only [Except.ok.injEq] at hr
        rw [← hr]
  · simp only [Device.read] at hr
    split at hr
    · simp at hr
    · split at hr
      · simp at hr
      · simp only [Except.ok.injEq] at hr
        rw [← hr]

/-- `machine`'s writes are steps of the run model: from a device whose memory is `st`, a run to one whose memory is
the state `machine` ends in, where `decide` says sign; nothing has left the device on the way. -/
theorem machine_reach : ∀ (f : Nat) (st st' : Device.St Nat Op Nat) (a : Device.Ask Nat Op Nat),
    ((∃ o n dg, a = .op o n dg) ∨ ∃ o n dg, a = .asNewKey o n dg) →
    machine f st a = some st' → ∀ d : Device.Dev Nat Op Nat, d.mem = st → d.damaged = false → d.stopped = false →
    ∃ d', Device.Reach d d' ∧ d'.mem = st' ∧ d'.damaged = false ∧ d'.out = d.out ∧
      Device.decide st' a = .sign ∧ st'.key = st.key := by
  intro f
  induction f with
  | zero => intro st st' a _ h; simp [machine] at h
  | succ f ih =>
    intro st st' a ha h d hm hdm hst
    simp only [machine] at h
    split at h
    · rename_i hs
      obtain rfl := Option.some.inj h
      exact ⟨d, Device.Reach.refl d, hm, hdm, rfl, hs, rfl⟩
    · rename_i r hw
      split at h
      · rename_i st1 hr
        have step : Device.Step d { d with stored := d.stored ++ [r], mem := st1 } :=
          Device.Step.write d a r st1 hdm hst (hm ▸ hw) (hm ▸ hr)
        obtain ⟨d', hr', hm', hdm', hout, hs, hk⟩ := ih st1 st' a ha h { d with stored := d.stored ++ [r], mem := st1 } rfl hdm hst
        exact ⟨d', reach_trans (Device.Reach.step (Device.Reach.refl d) step) hr', hm', hdm', hout, hs,
          hk.trans (decide_write_key ha hw hr)⟩
      · simp at h
    · simp at h

/-- **The phone's and the board's signature is the proved machine's.** When `machine` signs an operation of owner
`o` at number `n` (as an operation of the owner or as a new key), from a device of `formal/device`'s run model whose
memory is the state kept here, not damaged and not stopped, there is a run that ends with the state `machine` ends in
and one more signature: by the device's key, of owner `o`, number `n` and that operation. -/
theorem machine_runs {f : Nat} {st st' : Device.St Nat Op Nat} {o n : Nat} {op : Op} {fresh : Bool}
    (h : machine f st (if fresh then .asNewKey o n op else .op o n op) = some st')
    (d : Device.Dev Nat Op Nat) (hm : d.mem = st) (hdm : d.damaged = false) (hst : d.stopped = false) :
    ∃ d', Device.Reach d d' ∧ d'.mem = st' ∧ d'.out = d.out ++ [⟨st.key, o, n, op⟩] := by
  cases fresh with
  | false =>
    obtain ⟨d1, hr, hm1, hdm1, hout, hs, hk⟩ := machine_reach f st st' _ (Or.inl ⟨o, n, op, rfl⟩) h d hm hdm hst
    refine ⟨_, Device.Reach.step hr (Device.Step.signOp d1 o n op hdm1 (hm1 ▸ hs)), hm1, ?_⟩
    simp only [hout, hm1, hk]
  | true =>
    obtain ⟨d1, hr, hm1, hdm1, hout, hs, hk⟩ := machine_reach f st st' _ (Or.inr ⟨o, n, op, rfl⟩) h d hm hdm hst
    refine ⟨_, Device.Reach.step hr (Device.Step.signNewKey d1 o n op hdm1 (hm1 ▸ hs)), hm1, ?_⟩
    simp only [hout, hm1, hk]

/-- The state the scenarios give a device after the move (`Main.afterMove`) is the one `machine`
reaches when the device, set up with words 1, signs #1 as the new key. -/
theorem afterMove_board :
    machine 3 (Device.St.new 1 (ownOwner 1)) (.asNewKey OWNER 1 (Op.update (adminKey 1) false)) =
      some { Device.St.new 1 (ownOwner 1) with owner := OWNER, adopted := some 1, ops := [(1, Op.update (adminKey 1) false)] } := by
  decide

/-- **The browser's one-time signature is the proved one-time machine's.** When `Tx.pick` gives key `k` for nonce `n`
and hash `h` over a log, from a one-time device of `formal/device`'s run model whose memory is that log as one tree from
nonce 0, not damaged and not stopped, there is a run that ends with the log the search keeps (the new record added when
the key is new) and one more signature: key `k`, nonce `n`, hash `h`. -/
theorem pick_runs {nonces n h k : Nat} {log : List Tx.Use} {fresh : Bool} (hp : Tx.pick nonces log n h = some (k, fresh))
    (d : Device.OneTime.Dev Nat) (hm : d.mem = ⟨0, nonces, log⟩) (hdm : d.damaged = false) (hst : d.stopped = false) :
    ∃ d', Device.OneTime.Reach d d' ∧ d'.mem = ⟨0, nonces, if fresh then log ++ [(k, h)] else log⟩ ∧
      d'.out = d.out ++ [⟨n, k, h⟩] := by
  simp only [Tx.pick] at hp
  split at hp
  · rename_i i hd
    simp only [Option.some.injEq, Prod.mk.injEq] at hp
    obtain ⟨rfl, rfl⟩ := hp
    exact ⟨_, Device.OneTime.Reach.step (Device.OneTime.Reach.refl d)
      (Device.OneTime.Step.sign d n h i hdm (hm ▸ hd)), by simp [hm], rfl⟩
  · rename_i u hd
    simp only [Option.some.injEq, Prod.mk.injEq] at hp
    obtain ⟨rfl, rfl⟩ := hp
    obtain ⟨_, hdg, _⟩ := Device.OneTime.decide_write hd
    have hr := Device.OneTime.write_reads hd
    have hs := Device.OneTime.write_then_sign hd
    rw [hdg] at hr hs
    let d1 : Device.OneTime.Dev Nat := { d with stored := d.stored ++ [u], mem := ⟨0, nonces, log ++ [(u.index, h)]⟩ }
    have s1 : Device.OneTime.Step d d1 := Device.OneTime.Step.write d n h u _ hdm hst (hm ▸ hd) (hm ▸ hr)
    exact ⟨_, Device.OneTime.Reach.step (Device.OneTime.Reach.step (Device.OneTime.Reach.refl d) s1)
      (Device.OneTime.Step.sign d1 n h u.index hdm hs), by simp [d1], rfl⟩
  · simp at hp

end SysModel
