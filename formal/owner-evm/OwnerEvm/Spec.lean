import Owner.Model
import OwnerEvm.Norm

/-!
# What is proved about the owner's bytes

The statement relates one successful call of the runtime bytes to the model in `formal/owner` (`Owner.Model`).
This file holds what the statement is made of:

- `stateOf`: the model's state, read from the owner's storage words;
- `digest`: what a key signs, as the code hashes it;
- `Sound`: the one assumption. The model takes a *world* that says which signatures verify. `Sound` asks that
  this world accepts at least what the contracts on the chain accept: when a key's verifier contract answers 1
  to `key | digest | signature`, the world accepts that signature (and the same for the one-time verifier and for
  a Safe's `signedMessages`). The proof never looks inside a verifier.
- `About`: what a query's hash is, as Safe builds it.
-/

namespace OwnerEvm

open Jaune Blanc Blanc.Lift

/-! ## The model's state, read from storage -/

/-- A slot's two words: empty when the setting (the low three bytes of the first) is 0. -/
def heldOf (a k : Nat) : Option Owner.Held :=
  if a % 2 ^ 24 = 0 then none else some ⟨⟨a / 2 ^ 96, k⟩, a % 2 ^ 24⟩

/-- A tree's word: root (high 24 bytes) | setting (3 bytes) | first nonce (4 bytes) | height (1 byte). No tree
when the height is 0. -/
def treeOf (t : Nat) : Option Owner.Tree :=
  if t % 2 ^ 8 = 0 then none else some ⟨t / 2 ^ 64 * 2 ^ 64, t / 2 ^ 40 % 2 ^ 24, t / 2 ^ 8 % 2 ^ 32, t % 2 ^ 8⟩

/-- Where the tree of (safe, slot) is stored. Slot `i` of the model is slot `i + 1` of the contract. -/
def treeKey (safe : Nat) (i : Owner.Slot) : Nat := 2 ^ 255 + safe * 2 ^ 8 + (i.val + 1)

/-- The model's state for storage `σ` (key ↦ word). A Safe is an address: no tree for a number of 2¹⁶⁰ or more. -/
def stateOf (σ : Nat → Nat) : Owner.State where
  admin := ⟨σ 0 / 2 ^ 96, σ 1⟩
  counter := σ 0 % 2 ^ 24
  slots := fun i => heldOf (σ (2 * (i.val + 1))) (σ (2 * (i.val + 1) + 1))
  trees := fun safe i => if safe < 2 ^ 160 then treeOf (σ (treeKey safe i)) else none

/-! ## What the keys sign -/

/-- keccak256("Winterlock.owner.slot.v1") -/
def SLOT_DOMAIN : Nat := 0x915586842cb1fde5f13adc96c9fddbefd48b4d4b80211d855975867e21d23dec
/-- keccak256("Winterlock.owner.update.v1") -/
def UPDATE_DOMAIN : Nat := 0x063e6325ca3bcc3aa2243aab7d437c235d02f6987f2aaa720d0c12cc17633a00
/-- keccak256("Winterlock.owner.tree.v1") -/
def TREE_DOMAIN : Nat := 0x30af24ad8fc6629885e3754df8208ea74d61a763c4c53ddf7a188ca391b7ded4
/-- keccak256("Winterlock.owner.message.v1") -/
def MESSAGE_DOMAIN : Nat := 0x8160f159f7e9b3a2b056683d91123182ba9a8aaad7545487da29f367ce66e11a
/-- keccak256("Winterlock.owner.tree-seed.v1") -/
def SEED_DOMAIN : Nat := 0xba0d94f19c4cc5429620f39e1db22c4fb0319ee24dace11b05e78316fb092eeb

/-- The digest of a signed message: keccak256 over its fields as 32-byte words, under the tag of its kind. An
emptied slot is signed as verifier 0 and key 0. -/
def digest : Owner.Signed → Nat
  | .admin owner number (.set i k) =>
    Hk (be 32 SLOT_DOMAIN ++ be 32 owner ++ be 32 number ++ be 32 (i.val + 1) ++
      be 32 (k.elim 0 (·.verifier)) ++ be 32 (k.elim 0 (·.key)))
  | .admin owner number (.update key reset) =>
    Hk (be 32 UPDATE_DOMAIN ++ be 32 owner ++ be 32 number ++ be 32 key.verifier ++ be 32 key.key ++
      be 32 (if reset then 1 else 0))
  | .tree chain owner safe i setting root height start =>
    Hk (be 32 TREE_DOMAIN ++ be 32 chain ++ be 32 owner ++ be 32 safe ++ be 32 (i.val + 1) ++ be 32 setting ++
      be 32 root ++ be 32 height ++ be 32 start)
  | .message chain owner safe i setting hash =>
    Hk (be 32 MESSAGE_DOMAIN ++ be 32 chain ++ be 32 owner ++ be 32 safe ++ be 32 (i.val + 1) ++ be 32 setting ++
      be 32 hash)

/-- A tree's public seed: the first 16 bytes of a hash over what the tree was made for. -/
def seed (chain owner safe : Nat) (i : Owner.Slot) (setting start : Nat) : Nat :=
  Hk (be 32 SEED_DOMAIN ++ be 32 chain ++ be 32 owner ++ be 32 safe ++ be 32 (i.val + 1) ++ be 32 setting ++
    be 32 start) / 2 ^ 128

/-! ## What Safe hashes -/

/-- keccak256("EIP712Domain(uint256 chainId,address verifyingContract)") -/
def DOMAIN_TYPEHASH : Nat := 0x47e79534a245952e8b16893a336b85a3d9ea9fa8c573f3d803afb92a79469218
/-- Safe's type hash of `SafeTx`. -/
def SAFE_TX_TYPEHASH : Nat := 0xbb8310d486368db6bd6f849402fdd73ad53d316b5a4b2644ad6efe0f941286d8
/-- Safe's type hash of `SafeMessage`. -/
def SAFE_MSG_TYPEHASH : Nat := 0x60b3cbf8b4a223d68d641b3b6ddf9a298e7f33710cf3d3a9d1146b5a6150fbca

/-- EIP-712: `0x1901`, the Safe's domain separator on this chain, the struct hash. -/
def eip712 (chain safe structHash : Nat) : Nat :=
  Hk (be 2 0x1901 ++ be 32 (Hk (be 32 DOMAIN_TYPEHASH ++ be 32 chain ++ be 32 safe)) ++ be 32 structHash)

/-- Safe's hash of a transaction: `fields` are the nine words before the nonce (to, value, the data's hash,
operation, safeTxGas, baseGas, gasPrice, gasToken, refundReceiver), 288 bytes. -/
def safeTxHash (chain safe : Nat) (fields : List Nat) (nonce : Nat) : Nat :=
  eip712 chain safe (Hk (be 32 SAFE_TX_TYPEHASH ++ fields ++ be 32 nonce))

/-- Safe's hash of a message whose keccak256 is `m`. -/
def safeMessageHash (chain safe m : Nat) : Nat :=
  eip712 chain safe (Hk (be 32 SAFE_MSG_TYPEHASH ++ be 32 m))

/-! ## The assumption: the world accepts what the chain's contracts accept -/

/-- WotsVerifierD6. -/
def WOTS : Nat := 0xE26788f72565bFf28a5Cc7a34a82585203E8e6d2
/-- The one-time verifier's parameter set D6. -/
def WOTS_PARAMS : Nat := 0x1af00000418

/-- A state with the contract code and storage of `pre`: every account's storage, and the code of every account
that has code. (A static call cannot change either; the EVM library proves that for storage, logs and such code,
and this is as far as the proof follows a state through a call.) -/
def SameContracts (pre b : Devm) : Prop :=
  (∀ a, Devm.getStor b a = Devm.getStor pre a) ∧ ∀ a, (pre.getCode a).toList ≠ [] → b.getCode a = pre.getCode a

/-- The contract at address `t`, called by STATICCALL from the owner with calldata `input`, returns `out` without
error, in a state with the contract code and storage the owner's call started with. -/
def Answers (sevm : Sevm) (pre : Devm) (t : Nat) (input out : List Nat) : Prop :=
  ∃ b, SameContracts pre b ∧ StaticAnswered sevm b (Nat.toB256 t).toAdr (toU8 input) (toU8 out)

/-- A key's signature, as the owner passes it to the key's verifier: for an admin operation or a tree its length is
read as a 32-bit number, for a Safe message as a whole word. -/
def ShortSig : Owner.Signed → List Nat → Prop
  | .admin .., sig => sig.length < 2 ^ 32
  | .tree .., sig => sig.length < 2 ^ 32
  | .message .., _ => True

/-- The model's world and surroundings, for one call of the owner: the chain and the owner's address are the
call's, and the world accepts at least what the contracts on the chain accept. -/
structure Sound (w : Owner.World) (e : Owner.Env) (sevm : Sevm) (pre : Devm) : Prop where
  chain : e.chain = chainOf sevm
  owner : e.owner = ownerOf sevm
  /-- a key's verifier, called with key | digest | signature, answers the word 1 -/
  verify : ∀ (key : Owner.Key) (m : Owner.Signed) (sig : List Nat), ShortSig m sig →
    Answers sevm pre key.verifier (be 32 key.key ++ be 32 (digest m) ++ sig) (be 32 1) → w.verify key m sig = true
  /-- the one-time verifier's `computeRoot(params, seed, keyIndex, message, signature)` answers the tree's root,
  for the Safe transaction hash `tx.rest` and a signature shorter than 2³² bytes -/
  wots : ∀ (root chain owner safe : Nat) (i : Owner.Slot) (setting start index : Nat) (tx : Owner.SafeTx)
      (sig : List Nat), root ≠ 0 → root < 2 ^ 256 → sig.length < 2 ^ 32 →
    Answers sevm pre WOTS
      (be 4 0x1a926dff ++ be 32 WOTS_PARAMS ++ be 32 (seed chain owner safe i setting start) ++ be 32 index ++
        be 32 tx.rest ++ be 32 0xa0 ++ be 32 sig.length ++ sig) (be 32 root) →
    w.wots root chain owner safe i setting start index tx sig = true
  /-- the Safe's `signedMessages(hash)` answers a word that is not zero -/
  approved : ∀ (safe hash v : Nat), v ≠ 0 → v < 2 ^ 256 →
    Answers sevm pre safe (be 4 0x5ae6bd37 ++ be 32 hash) (be 32 v) → e.approved safe hash = true

/-! ## Queries -/

/-- The call's selector. -/
def selector (sevm : Sevm) : Nat := cdw sevm 0 / 2 ^ 224

/-- The hash an `isValidSignature` call asks about: its first argument, or in the form Safe used up to v1.4.1 the
keccak256 of the 66 bytes of `data`. -/
def asked (sevm : Sevm) : Nat :=
  if selector sevm = 0x1626ba7e then cdw sevm 4 else kec (sevm.data.sliceD ((cdw sevm 4 + 36) % 2 ^ 256) 66 0)

/-- What a query that counts says about the hash `H` asked: the query is for `H`, and `H` is Safe's hash, on this
chain and for the query's Safe, of a transaction with the query's nonce, or of a message. -/
def About (chain : Nat) : Owner.Query → Nat → Prop
  | .tx safe _ _ tx _, H =>
    tx.rest = H ∧ ∃ fields : List Nat, fields.length = 288 ∧ H = safeTxHash chain safe fields tx.nonce
  | .message safe _ hash _, H => hash = H ∧ ∃ m, H = safeMessageHash chain safe m
  | .approved safe hash, H => hash = H ∧ ∃ m, H = safeMessageHash chain safe m

/-! ## Using the assumption -/

theorem SameContracts.refl (pre : Devm) : SameContracts pre pre := ⟨fun _ => rfl, fun _ _ => rfl⟩

theorem SameContracts.sload {sevm : Sevm} {pre b : Devm} (h : SameContracts pre b) (k : B256) :
    SameContracts pre (afterSload sevm b k) :=
  ⟨fun a => (afterSload_getStor sevm b k a).trans (h.1 a), fun a ha => (afterSload_getCode sevm b k a).trans (h.2 a ha)⟩

/-- Across a static call: storage is the same, and so is the code of every account that had code. -/
theorem SameContracts.call {pre b d : Devm} (h : SameContracts pre b)
    (stor : ∀ a, Devm.getStor d a = Devm.getStor b a)
    (code : ∀ a, (b.getCode a).toList ≠ [] → d.getCode a = b.getCode a) : SameContracts pre d :=
  ⟨fun a => (stor a).trans (h.1 a), fun a ha => (code a (by rw [h.2 a ha]; exact ha)).trans (h.2 a ha)⟩

/-- A verifier's answer 1, as the walks find it. -/
theorem Sound.verify_of {w : Owner.World} {e : Owner.Env} {sevm : Sevm} {pre b : Devm} (sound : Sound w e sevm pre)
    (same : SameContracts pre b) (key : Owner.Key) (m : Owner.Signed) {sig out : Bytes}
    (hshort : ShortSig m (sig.map UInt8.toNat))
    (ans : StaticAnswered sevm b (Nat.toB256 key.verifier).toAdr
      (toU8 (be 32 key.key) ++ (toU8 (be 32 (digest m)) ++ sig)) out)
    (hout : out = toU8 (be 32 1)) : w.verify key m (sig.map UInt8.toNat) = true := by
  apply sound.verify _ _ _ hshort
  refine ⟨b, same, ?_⟩
  rw [toU8_append, toU8_append, toU8_map, List.append_assoc, ← hout]
  exact ans

end OwnerEvm
