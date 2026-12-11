import Joint.Main
import Owner.History

/-!
# The admin key, down to the key verifier's specification

`tx_valid` follows a transaction down to the slot's key. This file follows the slot's key, and the admin key, back
to the first admin key, in the world the two proved verifiers define (`Joint.world`).

`admin_valid`: a successful call of the owner's bytes that changes the admin key, the counter or a slot is an admin
operation, applied to the state as read from storage, and the stored admin key signed it, for this owner, at the
counter's next number, by the leanSphincs-f specification when the key names the key verifier at `lsf`; an update to
another key that names it was also signed by that key. It needs no history.

`keys_valid`: under `tx_valid`'s premise on the owner's history (a state the model reaches from a first admin key
`k`), the admin key, counter and slots read from storage are what some admin operations give from a new owner with
admin key `k`. The operation numbered `j + 1` was signed, as above, by the admin key the first `j` operations leave,
which is `k` for the first. A key a slot holds was named by the set of that slot whose number the slot's setting
records.

"Signed" is `KeySigned`: a signature the specification accepts. For an admin key that names another verifier, the
world says nothing and neither do these theorems. That only a key's holder can make such a signature is the scheme's
security; that the calls of a chain compose into a run of the model is not proved (the history premise).
-/

namespace Joint

open Jaune Blanc Blanc.Lift OwnerEvm

/-- Admin key `a` signed operation `op` at number `n`, for owner `o`, by the leanSphincs-f specification when `a`
names the key verifier at `lsf`; and when `op` updates the admin key to another key that names it, that key signed
the same message by the specification. -/
def AdminSigned (lsf o n : Nat) (a : Owner.Key) (op : Owner.Op) : Prop :=
  (a.verifier = lsf → ∃ sig, KeySigned a (.admin o n op) sig) ∧
    ∀ key reset, op = .update key reset → key ≠ a → key.verifier = lsf → ∃ sig, KeySigned key (.admin o n op) sig

/-- What an admin call carried, in the world the two verifiers define, is `AdminSigned`. -/
theorem adminSigned_of {lsf o : Nat} {s : Owner.State} {op : Owner.Op} (h : Owner.OpSigned (world lsf) o s op) :
    AdminSigned lsf o (s.counter + 1) s.admin op := by
  obtain ⟨⟨sig, hv⟩, ⟨newSig, hn⟩⟩ := h
  refine ⟨fun hk => ⟨sig, ?_⟩, fun key reset hop hne hk => ⟨newSig, ?_⟩⟩
  · have hv' : (s.admin.verifier != lsf || LeanSphincsF.verifyCall LsfEvm.Hk
        ((be 32 s.admin.key ++ be 32 (digest (.admin o (s.counter + 1) op)) ++ sig).map (· % 256))) = true := hv
    simp only [hk, bne_self_eq_false, Bool.false_or] at hv'
    exact hv'
  · subst hop
    simp only [Owner.newKeyOk, Bool.or_eq_true, decide_eq_true_eq] at hn
    have hv' : (key.verifier != lsf || LeanSphincsF.verifyCall LsfEvm.Hk
        ((be 32 key.key ++ be 32 (digest (.admin o (s.counter + 1) (.update key reset))) ++ newSig).map (· % 256))) =
          true := hn.resolve_left hne
    simp only [hk, bne_self_eq_false, Bool.false_or] at hv'
    exact hv'

/-- **What a change of keys means, down to the key verifier's specification.** A successful call of the owner's
bytes that changes the admin key, the counter or a slot, as read from storage, applied an admin operation to the
state it started in, and the stored admin key signed that operation, for this owner, at the counter's next number,
by the leanSphincs-f specification when the key names the key verifier at `lsf`. An update to another key that
names it was also signed by that key. -/
theorem admin_valid {sevm : Sevm} {pre post : Devm} {lsf : Nat}
    (image : sevm.code = AdminOwner.code) (fresh : Exec.FreshEntry sevm pre) (fork : CoveredFork sevm.benvStat.fork)
    (hwots : pre.getCode (Nat.toB256 WOTS).toAdr = WotsVerifierD6.code)
    (hlsf : pre.getCode (Nat.toB256 lsf).toAdr = LeanSphincsFVerifier.code)
    (hlp : sevm.benvStat.rules.isPrecomp (Nat.toB256 lsf).toAdr = false)
    (run : Exec 0 sevm pre (.ok post))
    (hne : ¬ Owner.SameKeys (stateOf (sto post sevm.currentTarget)) (stateOf (sto pre sevm.currentTarget))) :
    ∃ op, stateOf (sto post sevm.currentTarget) = Owner.applyOp (stateOf (sto pre sevm.currentTarget)) op ∧
      AdminSigned lsf (ownerOf sevm) ((stateOf (sto pre sevm.currentTarget)).counter + 1)
        (stateOf (sto pre sevm.currentTarget)).admin op := by
  rcases refines image fresh fork hwots hlsf hlp run with ⟨c, hc⟩ | ⟨hstor, -⟩
  · cases c with
    | admin op sig newSig =>
      obtain ⟨hs, he⟩ := Owner.step_opSigned hc
      exact ⟨op, he, adminSigned_of hs⟩
    | enrol safe i root height start sig => exact absurd (Owner.enrol_keeps_keys hc) hne
  · refine absurd ?_ hne
    have hsto : sto post sevm.currentTarget = sto pre sevm.currentTarget := by
      funext k
      show ((post.getStor sevm.currentTarget).get (Nat.toB256 k)).toNat =
        ((pre.getStor sevm.currentTarget).get (Nat.toB256 k)).toNat
      rw [hstor]
    rw [hsto]
    exact Owner.SameKeys.refl _

/-- **Every key the owner holds goes back to the first admin key.** The owner's state, as read from storage, is
one the model reaches from a first admin key `k`, on a chain, for this owner (`tx_valid`'s premise). Then there are
admin operations `ops` that give its admin key, counter and slots from a new owner with admin key `k`, and:

* the operation numbered `j + 1` (`ops[j]`) was signed by the admin key that the first `j` operations leave (`k` for
  the first), for this owner, by the leanSphincs-f specification when that key names the key verifier at `lsf`; an
  update to another key that names it was also signed by that key;
* a key a slot holds was named by a set of that slot: the operation numbered by the slot's setting. -/
theorem keys_valid {sevm : Sevm} {pre : Devm} {lsf : Nat} {k : Owner.Key} {e0 : Owner.Env}
    (howner : e0.owner = ownerOf sevm)
    (hist : Owner.Steps (world lsf) e0 (Owner.init k) (stateOf (sto pre sevm.currentTarget))) :
    ∃ ops : List Owner.Op,
      Owner.SameKeys (stateOf (sto pre sevm.currentTarget)) (Owner.applyAll (Owner.init k) ops) ∧
      (∀ j op, ops[j]? = some op →
        AdminSigned lsf (ownerOf sevm) (j + 1) (Owner.applyAll (Owner.init k) (ops.take j)).admin op) ∧
      ∀ i hd, (stateOf (sto pre sevm.currentTarget)).slots i = some hd →
        0 < hd.setting ∧ ∃ was, ops[hd.setting - 1]? = some (.set i was (some hd.key)) := by
  obtain ⟨ops, hk, hs⟩ := Owner.steps_ops hist
  refine ⟨ops, hk, fun j op hj => ?_, fun i hd hi => ?_⟩
  · have h := adminSigned_of (hs j op hj)
    have hlt : j < ops.length := (List.getElem?_eq_some_iff.1 hj).1
    rw [Owner.applyAll_counter, List.length_take, Nat.min_eq_left (Nat.le_of_lt hlt), howner] at h
    simpa [Owner.init] using h
  · rw [hk.2.2] at hi
    rcases Owner.applyAll_slot ops (Owner.init k) hi with h | ⟨hlt, was, hw⟩
    · simp [Owner.init] at h
    · exact ⟨by simpa [Owner.init] using hlt, was, by simpa [Owner.init] using hw⟩

end Joint
