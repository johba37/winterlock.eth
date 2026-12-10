import Joint.Callee
import Joint.Words
import WotsEvm
import LsfEvm

/-!
# The world the two verifiers' bytes define

The owner's proof (`OwnerEvm.refines`) holds for any `Owner.World` that `Sound` relates to the call: the world must
accept at least what the contracts on the chain answer. Here the world is fixed by the two proved verifiers:

* `world lsf`: a key whose verifier is the address `lsf` signed exactly what the leanSphincs-f specification
  (`LeanSphincsF.verifyCall`, `formal/lsf`) accepts, and a one-time key signed exactly what the WOTS specification
  (`Wots.sharedComputeRoot`, `formal/wots`) gives the tree's root for, a root that is not 0: the specification gives 0
  for a signature that misses its target sum, and the owner refuses that answer. It says nothing of a key with another
  verifier, nor of a Safe message's signature of 2⁶⁴ − 64 bytes or more: the owner passes that signature's length
  on whole, and the key verifier's theorem covers calls shorter than 2⁶⁴ bytes. Every other signature the owner
  passes to a key verifier is shorter than 2³² bytes (`OwnerEvm.ShortSig`).
* `env sevm pre`: the address a signature names as the Safe approved a hash when its `signedMessages(hash)` answers
  a word that is not zero, in a state with the contract code and storage the call starts with (`Answers`). Nothing
  checks that the address is a Safe.

`sound` derives `Sound (world lsf) (env sevm pre) sevm pre` from the code at the two addresses: the one-time
verifier's proved bytes at `OwnerEvm.WOTS`, the key verifier's proved bytes at `lsf`. Neither address may be a
precompile.
-/

namespace Joint

open Jaune Blanc Blanc.Lift OwnerEvm

/-- A Safe message, as opposed to an admin operation or a tree. -/
def isMessage : Owner.Signed → Bool
  | .admin .. => false
  | .tree .. => false
  | .message .. => true

/-- The model's world as the two proved verifiers define it, for a key verifier at the address `lsf`. -/
def world (lsf : Nat) : Owner.World where
  verify key m sig :=
    key.verifier != lsf || (isMessage m && decide (2 ^ 64 ≤ 64 + sig.length)) ||
      LeanSphincsF.verifyCall LsfEvm.Hk ((be 32 key.key ++ be 32 (digest m) ++ sig).map (· % 256))
  wots root chain owner safe i setting start index tx sig :=
    decide (root ≠ 0) && (Wots.sharedComputeRoot WotsEvm.Hk WOTS_PARAMS (seed chain owner safe i setting start)
      (index % 2 ^ 256) (tx.rest % 2 ^ 256) (toU8 sig) == .word root)

open Classical in
/-- The call's chain and owner, and the hashes each address has approved, as its `signedMessages` answers them in a
state with the contract code and storage the call starts with. -/
noncomputable def env (sevm : Sevm) (pre : Devm) : Owner.Env where
  chain := chainOf sevm
  owner := ownerOf sevm
  approved safe hash :=
    decide (∃ v, v ≠ 0 ∧ v < 2 ^ 256 ∧ Answers sevm pre safe (be 4 0x5ae6bd37 ++ be 32 hash) (be 32 v))

/-! ## The one-time verifier's answer is below 2²⁵⁶ -/

theorem trunc_lt {x : Nat} (h : x < 2 ^ 256) : WotsEvm.p6.trunc x < 2 ^ 256 :=
  Nat.lt_of_le_of_lt (Nat.div_mul_le_self _ _) h

theorem node_lt (seed l i a b : Nat) : Wots.node WotsEvm.Hk WotsEvm.p6 seed l i a b < 2 ^ 256 := by
  unfold Wots.node
  rw [WotsEvm.hash_p6]
  exact trunc_lt (WotsEvm.keccakWords_lt _)

theorem climb_lt (seed ki : Nat) (sibs : List Nat) :
    ∀ (l x : Nat), x < 2 ^ 256 → Wots.climb WotsEvm.Hk WotsEvm.p6 seed ki l x sibs < 2 ^ 256 := by
  induction sibs with
  | nil => intro l x h; exact h
  | cons s rest ih =>
    intro l x _
    simp only [Wots.climb]
    apply ih
    split <;> exact node_lt ..

theorem resultOf_lt (sevm : Sevm) : WotsEvm.resultOf sevm < 2 ^ 256 := by
  unfold WotsEvm.resultOf
  split
  · unfold WotsEvm.nodeAt
    apply climb_lt
    unfold WotsEvm.leafOf Wots.leaf
    rw [WotsEvm.hash_p6]
    exact trunc_lt (WotsEvm.keccakWords_lt _)
  · norm_num

/-- `WotsEvm.returns`, with the answer's bound. -/
theorem wots_answer {sevm : Sevm} {pre post : Devm} (image : sevm.code = WotsVerifierD6.code)
    (fresh : Exec.FreshEntry sevm pre) (hL : sevm.data.length < 2 ^ 64) (run : Exec 0 sevm pre (.ok post)) :
    ∃ w, Wots.sharedComputeRoot WotsEvm.Hk (WotsEvm.cdWord sevm 4) (WotsEvm.cdWord sevm 36)
        (WotsEvm.cdWord sevm 68) (WotsEvm.cdWord sevm 100) (WotsEvm.sigOf sevm) = .word w ∧ w < 2 ^ 256 ∧
      post.output = toU8 (be 32 w) := by
  have hc := WotsEvm.checked image fresh hL run
  obtain ⟨w, hw, hout⟩ := WotsEvm.returns WotsEvm.Hk rfl image fresh hL run
  have hv := WotsEvm.spec_value hc
  have hwr : w = WotsEvm.resultOf sevm := by
    have h := hw.symm.trans hv
    injection h
  refine ⟨w, hw, hwr ▸ resultOf_lt sevm, by rw [hout, toBytes_toB256]⟩

/-! ## `Sound` from the code -/

/-- Code of any length but 23 bytes is not an EIP-7702 delegation. -/
theorem plain_of_size {c : ByteArray} (h : c.size ≠ 23) : getDelegatedCodeAddress c = none := by
  unfold getDelegatedCodeAddress
  rw [if_neg (fun hv => h hv.1)]

theorem toList_ne_nil {c : ByteArray} (h : c.size ≠ 0) : c.toList ≠ [] := by
  intro h0
  apply h
  rw [ByteArray.size_eq_length_toList, h0]
  rfl

/-- The one-time verifier's address is no precompile, in any fork the proofs cover. -/
theorem wots_not_precompile {sevm : Sevm} (fork : CoveredFork sevm.benvStat.fork) :
    sevm.benvStat.rules.isPrecomp (Nat.toB256 WOTS).toAdr = false := by
  have h : ¬ sevm.benvStat.rules.isPrecomp (Nat.toB256 WOTS).toAdr := by
    unfold BenvStat.rules
    exact fork.cases (motive := fun f => ¬ (Fork.ruleSet f).isPrecomp (Nat.toB256 WOTS).toAdr)
      (by decide +kernel) (by decide +kernel) (by decide +kernel) (by decide +kernel)
  rw [Bool.false_eq_true]
  exact eq_false h

theorem lsf_size : LeanSphincsFVerifier.code.size ≠ 0 ∧ LeanSphincsFVerifier.code.size ≠ 23 := by
  decide +kernel

theorem wots_size : WotsVerifierD6.code.size ≠ 0 ∧ WotsVerifierD6.code.size ≠ 23 := by
  decide +kernel

theorem seed_lt (chain owner safe : Nat) (i : Owner.Slot) (setting start : Nat) :
    seed chain owner safe i setting start < 2 ^ 256 := by
  unfold seed
  have := Hk_lt (be 32 SEED_DOMAIN ++ be 32 chain ++ be 32 owner ++ be 32 safe ++ be 32 (i.val + 1) ++
    be 32 setting ++ be 32 start)
  exact Nat.lt_of_le_of_lt (Nat.div_le_self _ _) this

/-- **The two verifiers' bytes make `Sound` hold**, for the world they define and the Safe approvals as Safe answers
them: with the one-time verifier's proved bytes at `OwnerEvm.WOTS` and the key verifier's at `lsf`, neither address a
precompile. -/
theorem sound {sevm : Sevm} {pre : Devm} {lsf : Nat}
    (hwots : pre.getCode (Nat.toB256 WOTS).toAdr = WotsVerifierD6.code)
    (hwp : sevm.benvStat.rules.isPrecomp (Nat.toB256 WOTS).toAdr = false)
    (hlsf : pre.getCode (Nat.toB256 lsf).toAdr = LeanSphincsFVerifier.code)
    (hlp : sevm.benvStat.rules.isPrecomp (Nat.toB256 lsf).toAdr = false) :
    Sound (world lsf) (env sevm pre) sevm pre where
  chain := rfl
  owner := rfl
  verify := by
    intro key m sig hshort hans
    show (key.verifier != lsf || (isMessage m && decide (2 ^ 64 ≤ 64 + sig.length)) ||
      LeanSphincsF.verifyCall LsfEvm.Hk ((be 32 key.key ++ be 32 (digest m) ++ sig).map (· % 256))) = true
    by_cases hk : key.verifier = lsf
    swap
    · simp [hk]
    by_cases hlong : 2 ^ 64 ≤ 64 + sig.length
    · cases m with
      | message =>
        rw [Bool.or_eq_true, Bool.or_eq_true]
        exact Or.inl (Or.inr (by simp only [isMessage, Bool.true_and, decide_eq_true_eq]; exact hlong))
      | admin => simp only [ShortSig] at hshort; omega
      | tree => simp only [ShortSig] at hshort; omega
    rw [Bool.or_eq_true]
    right
    obtain ⟨b, same, ans⟩ := hans
    rw [hk] at ans
    have hcode : b.getCode (Nat.toB256 lsf).toAdr = LeanSphincsFVerifier.code := by
      rw [same.2 _ (by rw [hlsf]; exact toList_ne_nil lsf_size.1), hlsf]
    obtain ⟨msg, hmc, hmd, -, d, ⟨ex⟩, -⟩ := StaticAnswered.run ans (by rw [hcode]; exact plain_of_size lsf_size.2)
      hlp
    have hL : (initSevm msg).data.length < 2 ^ 64 := by
      show msg.data.length < _
      rw [hmd, toU8_length]
      simp only [List.length_append, be_length]
      omega
    have h := (LsfEvm.returns (sevm := initSevm msg) (by show msg.code = _; rw [hmc, hcode]) ⟨rfl, rfl⟩ hL ex).1
    have hdata : (initSevm msg).data.map UInt8.toNat = (be 32 key.key ++ be 32 (digest m) ++ sig).map (· % 256) := by
      show msg.data.map _ = _
      rw [hmd]
      simp [toU8, List.map_map, Function.comp_def]
    rw [hdata] at h
    exact h
  wots := by
    intro root chain owner safe i setting start index tx sig h0 hlt hshort hans
    obtain ⟨b, same, ans⟩ := hans
    have hcode : b.getCode (Nat.toB256 WOTS).toAdr = WotsVerifierD6.code := by
      rw [same.2 _ (by rw [hwots]; exact toList_ne_nil wots_size.1), hwots]
    obtain ⟨msg, hmc, hmd, -, d, ⟨ex⟩, hout⟩ := StaticAnswered.run ans (by rw [hcode]; exact plain_of_size wots_size.2)
      hwp
    obtain ⟨hp, hs, hi, hr, hsig, hlen⟩ := wots_reads (sevm := initSevm msg) (sel := 0x1a926dff)
      (params := WOTS_PARAMS) (sd := seed chain owner safe i setting start) (index := index) (msg := tx.rest) hshort
      (by show msg.data = _; rw [hmd]; simp only [List.append_assoc])
    obtain ⟨w, hw, hwlt, hdout⟩ := wots_answer (sevm := initSevm msg) (pre := initDevm msg)
      (by show msg.code = _; rw [hmc, hcode]) ⟨rfl, rfl⟩ (by rw [hlen]; omega) ex
    rw [hp, hs, hi, hr, hsig] at hw
    have hwr : w = root := by
      have h2 := congrArg (fun x => (Bytes.toB256 x).toNat) (hdout.symm.trans hout)
      simp only [toB256_toU8_be, OwnerEvm.toNat_toB256'] at h2
      rwa [Nat.mod_eq_of_lt hwlt, Nat.mod_eq_of_lt hlt] at h2
    subst hwr
    rw [Nat.mod_eq_of_lt (seed_lt chain owner safe i setting start),
      Nat.mod_eq_of_lt (by unfold WOTS_PARAMS; norm_num : WOTS_PARAMS < 2 ^ 256)] at hw
    show (decide (w ≠ 0) && (Wots.sharedComputeRoot WotsEvm.Hk WOTS_PARAMS (seed chain owner safe i setting start)
      (index % 2 ^ 256) (tx.rest % 2 ^ 256) (toU8 sig) == .word w)) = true
    rw [hw, Bool.and_eq_true, decide_eq_true_eq]
    exact ⟨h0, beq_self_eq_true _⟩
  approved := by
    intro safe hash v hv hlt hans
    show @decide _ (Classical.propDecidable _) = true
    exact @decide_eq_true _ (Classical.propDecidable _) ⟨v, hv, hlt, hans⟩

end Joint
