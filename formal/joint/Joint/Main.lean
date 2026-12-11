import Joint.World
import Owner.Props

/-!
# One theorem across the owner and its verifiers

`refines`: every successful call of the owner's bytes is a step of the model, or a question the model counts, in the
world the two proved verifiers define (`Joint.world`), with the Safe approvals as Safe answers them (`Joint.env`).

`tx_valid`: when the owner answers that a signature is valid, either the hash asked is Safe's hash of a transaction,
and the transaction went through a tree enrolled under the slot's setting, which the slot's key signed by the
leanSphincs-f specification when the key names the key verifier at `lsf`, and a one-time key of the tree signed the
hash, by the WOTS specification; or the hash asked is Safe's hash of a message, and a slot's key signed it by the
leanSphincs-f specification (when the key names the key verifier at `lsf`), or the address named as the Safe answers
`signedMessages` for it with a word that is not zero. For a transaction it needs the model's history: the owner's
state, as read from its storage, is one the model reaches from a first admin key.

The join ends at the slot's key. That only the admin key puts a key in a slot is the model's
(`Owner.keys_change_only_by_admin`); no theorem here joins the admin key's signatures to the key verifier's
specification.

What both still assume: the code at the two verifier addresses is the proved bytes, neither address is a precompile,
and the fork is one all three proofs cover (Prague, Osaka, BPO1, BPO2).
-/

namespace Joint

open Jaune Blanc Blanc.Lift OwnerEvm

/-- The leanSphincs-f specification accepts `sig` as `key`'s signature of `m`, in the call the owner makes to the
key's verifier: key | digest | signature. -/
def KeySigned (key : Owner.Key) (m : Owner.Signed) (sig : List Nat) : Prop :=
  LeanSphincsF.verifyCall LsfEvm.Hk ((be 32 key.key ++ be 32 (digest m) ++ sig).map (· % 256)) = true

/-- The WOTS specification gives the root `root`, which is not 0, for the one-time signature `sig` of `hash` by key
`index` of the tree with public seed `sd`. (The specification gives 0 for a signature that misses its target sum: a
root of 0 would be given by such a signature too.) -/
def OneTimeSigned (root sd index hash : Nat) (sig : List Nat) : Prop :=
  root ≠ 0 ∧ Wots.sharedComputeRoot WotsEvm.Hk WOTS_PARAMS sd index hash (toU8 sig) = .word root

theorem height_lt {σ : Nat → Nat} {safe : Nat} {i : Owner.Slot} {t : Owner.Tree}
    (h : (stateOf σ).trees safe i = some t) : t.height < 256 := by
  simp only [stateOf] at h
  split at h
  · unfold treeOf at h
    split at h
    · cases h
    · injection h with h
      subst h
      exact Nat.mod_lt _ (by norm_num)
  · cases h

theorem asked_lt (sevm : Sevm) : asked sevm < 2 ^ 256 := by
  unfold asked
  split
  · exact cdw_lt _ _
  · exact B256.toNat_lt _

/-- **Every successful call is a step of the model, or a question it counts, in the world the two verifiers'
bytes define.** `OwnerEvm.refines` with `Sound` derived (`Joint.sound`). -/
theorem refines {sevm : Sevm} {pre post : Devm} {lsf : Nat}
    (image : sevm.code = AdminOwner.code) (fresh : Exec.FreshEntry sevm pre) (fork : CoveredFork sevm.benvStat.fork)
    (hwots : pre.getCode (Nat.toB256 WOTS).toAdr = WotsVerifierD6.code)
    (hlsf : pre.getCode (Nat.toB256 lsf).toAdr = LeanSphincsFVerifier.code)
    (hlp : sevm.benvStat.rules.isPrecomp (Nat.toB256 lsf).toAdr = false)
    (run : Exec 0 sevm pre (.ok post)) :
    (∃ c, Owner.step (world lsf) (env sevm pre) (stateOf (sto pre sevm.currentTarget)) c =
        some (stateOf (sto post sevm.currentTarget))) ∨
      ((∀ a, Devm.getStor post a = Devm.getStor pre a) ∧ post.output = toU8 (be 32 (selector sevm * 2 ^ 224)) ∧
        ∃ q, Owner.counts (world lsf) (env sevm pre) (stateOf (sto pre sevm.currentTarget)) q = true ∧
          About (chainOf sevm) q (asked sevm)) :=
  OwnerEvm.refines image fresh fork (sound hwots (wots_not_precompile fork) hlsf hlp) run

/-- **What the owner's "valid" means, down to the two verifiers' specifications.** A successful `isValidSignature`
call, in either of Safe's two forms, changes no account's storage and returns the answer that means valid. And
either the hash asked is Safe's hash of a transaction of some Safe, on this chain, with nonce `tx.nonce`, and

* slot `i` holds a key, and the Safe's tree for the slot has the slot's setting;
* if the key names the key verifier at `lsf`, the key signed the tree's enrolment, by the leanSphincs-f
  specification: the tree's root, height and first nonce, for this chain, owner, Safe, slot and setting;
* the tree covers the nonce, and the one-time signature, by the WOTS specification, gives the tree's root, which is
  not 0, for the hash asked, by the key that belongs to the nonce, under the tree's seed;

or the hash asked is Safe's hash of a message of some Safe, on this chain, and either

* slot `i` holds a key, and if the key names the key verifier at `lsf`, it signed the message's digest by the
  leanSphincs-f specification: the hash asked, for this chain, owner, Safe, slot and the slot's setting; or
* the address named as the Safe answers `signedMessages(hash)` with a word that is not zero, in a state with the
  contract code and storage the call starts with.

The owner's state must be one the model reaches from a first admin key `k`, on this chain and for this owner. -/
theorem tx_valid {sevm : Sevm} {pre post : Devm} {lsf : Nat} {k : Owner.Key} {e0 : Owner.Env}
    (image : sevm.code = AdminOwner.code) (fresh : Exec.FreshEntry sevm pre) (fork : CoveredFork sevm.benvStat.fork)
    (hwots : pre.getCode (Nat.toB256 WOTS).toAdr = WotsVerifierD6.code)
    (hlsf : pre.getCode (Nat.toB256 lsf).toAdr = LeanSphincsFVerifier.code)
    (hlp : sevm.benvStat.rules.isPrecomp (Nat.toB256 lsf).toAdr = false)
    (hchain : e0.chain = chainOf sevm) (howner : e0.owner = ownerOf sevm)
    (hist : Owner.Steps (world lsf) e0 (Owner.init k) (stateOf (sto pre sevm.currentTarget)))
    (run : Exec 0 sevm pre (.ok post)) (hsel : selector sevm = 0x1626ba7e ∨ selector sevm = 0x20c13b0b) :
    (∀ a, Devm.getStor post a = Devm.getStor pre a) ∧ post.output = toU8 (be 32 (selector sevm * 2 ^ 224)) ∧
    ((∃ (safe : Nat) (i : Owner.Slot) (which : Fin 2) (tx : Owner.SafeTx) (sig : List Nat) (t : Owner.Tree)
        (hd : Owner.Held),
        About (chainOf sevm) (.tx safe i which tx sig) (asked sevm) ∧
        (stateOf (sto pre sevm.currentTarget)).slots i = some hd ∧
        (stateOf (sto pre sevm.currentTarget)).trees safe i = some t ∧ hd.setting = t.setting ∧
        (hd.key.verifier = lsf → ∃ esig, KeySigned hd.key
          (.tree (chainOf sevm) (ownerOf sevm) safe i t.setting t.root t.height t.start) esig) ∧
        t.start ≤ tx.nonce ∧ tx.nonce - t.start < 2 ^ (t.height - 1) ∧
        OneTimeSigned t.root (seed (chainOf sevm) (ownerOf sevm) safe i t.setting t.start)
          ((tx.nonce - t.start) * 2 + which.val) (asked sevm) sig) ∨
      ∃ (safe : Nat) (m : Nat), asked sevm = safeMessageHash (chainOf sevm) safe m ∧
        ((∃ (i : Owner.Slot) (hd : Owner.Held) (sig : List Nat),
            (stateOf (sto pre sevm.currentTarget)).slots i = some hd ∧
            (hd.key.verifier = lsf →
              KeySigned hd.key (.message (chainOf sevm) (ownerOf sevm) safe i hd.setting (asked sevm)) sig)) ∨
          ∃ v, v ≠ 0 ∧ v < 2 ^ 256 ∧ Answers sevm pre safe (be 4 0x5ae6bd37 ++ be 32 (asked sevm)) (be 32 v))) := by
  obtain ⟨hstor, hout, q, hq, habout⟩ :=
    query_refines image fresh fork (sound hwots (wots_not_precompile fork) hlsf hlp) run hsel
  refine ⟨hstor, hout, ?_⟩
  have hist' : Owner.Steps (world lsf) (env sevm pre) (Owner.init k) (stateOf (sto pre sevm.currentTarget)) :=
    hist.env hchain howner
  cases q with
  | tx safe i which tx sig =>
    left
    obtain ⟨t, hd, ht, hi, hset, ⟨esig, hev⟩, hst, hlt, hw⟩ := Owner.tx_counts_enrolled hist' hq
    have hrest : tx.rest = asked sevm := habout.1
    refine ⟨safe, i, which, tx, sig, t, hd, habout, hi, ht, hset, ?_, hst, hlt, ?_⟩
    · intro hk
      refine ⟨esig, ?_⟩
      have hev' : (hd.key.verifier != lsf ||
          LeanSphincsF.verifyCall LsfEvm.Hk ((be 32 hd.key.key ++
            be 32 (digest (.tree (chainOf sevm) (ownerOf sevm) safe i t.setting t.root t.height t.start)) ++
              esig).map (· % 256))) = true := hev
      simp only [hk, bne_self_eq_false, Bool.false_or] at hev'
      exact hev'
    · have hpow : 2 ^ (t.height - 1) ≤ 2 ^ 254 :=
        Nat.pow_le_pow_right (by norm_num) (by have := height_lt ht; omega)
      have hidx : (tx.nonce - t.start) * 2 + which.val < 2 ^ 256 := by
        have := which.isLt
        omega
      have hw' : (decide (t.root ≠ 0) && (Wots.sharedComputeRoot WotsEvm.Hk WOTS_PARAMS
          (seed (chainOf sevm) (ownerOf sevm) safe i t.setting t.start)
          (((tx.nonce - t.start) * 2 + which.val) % 2 ^ 256) (tx.rest % 2 ^ 256) (toU8 sig) == .word t.root)) =
            true :=
        hw
      rw [Bool.and_eq_true, decide_eq_true_eq, beq_iff_eq, Nat.mod_eq_of_lt hidx, hrest,
        Nat.mod_eq_of_lt (asked_lt sevm)] at hw'
      exact hw'
  | message safe i hash sig =>
    right
    obtain ⟨hh, m, hm⟩ := habout
    subst hh
    obtain ⟨hd, hi, hv⟩ := Owner.message_counts hq
    refine ⟨safe, m, hm, .inl ⟨i, hd, sig, hi, fun hk => ?_⟩⟩
    have hv' : (hd.key.verifier != lsf ||
        LeanSphincsF.verifyCall LsfEvm.Hk ((be 32 hd.key.key ++
          be 32 (digest (.message (chainOf sevm) (ownerOf sevm) safe i hd.setting (asked sevm))) ++ sig).map
            (· % 256))) =
          true := hv
    simp only [hk, bne_self_eq_false, Bool.false_or] at hv'
    exact hv'
  | approved safe hash =>
    right
    obtain ⟨hh, m, hm⟩ := habout
    subst hh
    have ha : @decide _ (Classical.propDecidable _) = true := hq
    exact ⟨safe, m, hm, .inr (@of_decide_eq_true _ (Classical.propDecidable _) ha)⟩

end Joint
