# The owner's proof joined to its verifiers' proofs

Three bytecode proofs stand apart: the owner's (`../owner-evm`, AdminOwner's 2,877 bytes against the model in
`../owner`), the one-time verifier's (`../wots-evm`, WotsVerifierD6 against the specification in `../wots`) and the
key verifier's (`../lsf-evm`, LeanSphincsFVerifier against the specification in `../lsf`). The owner's proof takes
what the verifiers answer as an assumption, `Sound`. This project derives that assumption from the verifiers' proofs
and states the result as one theorem (issue #22).

## What is proved

| Theorem | States |
|---|---|
| `Joint.StaticAnswered.run` | a STATICCALL's answer is a run of the callee's code, from pc 0 in a fresh frame with the call's input and fork, to a successful end with the answer as output; when the callee's address is not a precompile and its code is not an EIP-7702 delegation. Nothing in it names a contract |
| `Joint.sound` | `Sound (world lsf) (env sevm pre) sevm pre`, when the code at `OwnerEvm.WOTS` is the proved one-time verifier and the code at the address `lsf` is the proved key verifier |
| `Joint.wots_not_precompile` | the one-time verifier's address is no precompile in Prague, Osaka, BPO1 or BPO2 |
| `Joint.refines` | `OwnerEvm.refines` in that world: every successful call of the owner's bytes is a step of the model, or a question the model counts |
| `Joint.tx_valid` | see below |
| `Joint.admin_valid` | a successful call that changes the admin key, the counter or a slot, as read from storage, applied an admin operation that the stored admin key signed, by the leanSphincs-f specification when the key's verifier is `lsf` (see below) |
| `Joint.keys_valid` | under `tx_valid`'s premise on the owner's history, the admin key and each slot's key are reached from the first admin key by admin operations, each signed in that way by the admin key of its number (see below) |

The world (`Joint.world lsf`) is the one the two verifiers' bytes define:

- for a key whose verifier is the address `lsf`, a signature verifies (`World.verify`) exactly when the leanSphincs-f
  specification (`LeanSphincsF.verifyCall`) accepts it, in the call the owner makes: key | digest | signature. Every
  signature the owner passes to a key verifier is shorter than 2³² bytes (`OwnerEvm.ShortSig`), and the key
  verifier's theorem covers calls shorter than 2⁶⁴ bytes;
- a one-time signature verifies (`World.wots`) exactly when the WOTS specification (`Wots.sharedComputeRoot`) gives
  the tree's root for it and that root is not 0. The specification gives 0 for a signature that misses its target
  sum, and the owner refuses that answer: without the condition, a junk signature would verify for a tree enrolled
  with root 0.

It says nothing of a key whose verifier is another contract. Approvals (`Joint.env`) are what the address a
signature names as the Safe answers to `signedMessages(hash)`, in a state with the contract code and storage the
call starts with (`Answers`). Nothing checks that the address is a Safe: the SHA-256 and RIPEMD-160 precompiles
(addresses 2 and 3) answer 32 bytes that are not zero for practically every input. That is harmless for a Safe,
since Safe's message hash names the Safe's own address (`docs/claims.md`, "Known issues").

**`Joint.tx_valid`.** A successful `isValidSignature` call, in either of Safe's two forms, changes no account's
storage and returns the answer that means valid. Either the hash asked is Safe's hash, on this chain, of a
transaction of some Safe with some nonce, and then

- slot `i` holds a key, and the Safe's tree for that slot has the setting the slot holds;
- if the key's verifier is `lsf`, a signature of the tree's enrolment (its root, height and first nonce, for this
  chain, owner, Safe, slot and setting) exists that the leanSphincs-f specification accepts for the key
  (`Joint.KeySigned`);
- the tree covers the nonce, and the one-time signature gives the tree's root, which is not 0, for the hash asked,
  by the WOTS specification, with the key that belongs to the nonce and the tree's seed (`Joint.OneTimeSigned`);

or the hash asked is some Safe's hash of a message, on this chain, and then either

- slot `i` holds a key, and if the key's verifier is `lsf`, a signature of the message's digest (the hash asked,
  for this chain, owner, Safe, slot and the setting the slot holds) exists that the leanSphincs-f specification
  accepts for the key (`Joint.KeySigned`); or
- the address named as the Safe answers `signedMessages(hash)` for the hash asked with a word that is not zero, in a
  state with the contract code and storage the call starts with.

"Signed", in `KeySigned` and `OneTimeSigned`, means a signature that the specification accepts. That only a key's
holder can make one is the schemes' security, which nothing here proves; it also needs each one-time key to sign
at most one digest. That a device keeping `device/src/onetime.rs`'s rules signs at most one digest with each key, in
`../device`'s run model, is `OneTime.safe`. `../device`'s `TxCounts` carries that to what the owner's model counts,
with the scheme's security as a hypothesis in idealised form (`Secure`); the specification here does not satisfy
`Secure` as stated, so `TxCounts` is not joined to `tx_valid`.

**`Joint.admin_valid`.** A successful call of the owner's bytes that changes the admin key, the counter or a slot,
as read from storage, applied an admin operation (`Owner.applyOp`) to the state it started in. If the stored admin
key's verifier is `lsf`, a signature of that operation, for this owner and at the counter's next number, exists that
the leanSphincs-f specification accepts for the key; for an update to another key whose verifier is `lsf`, one
exists for that key too (`Joint.AdminSigned`). It needs no premise on the history.

**`Joint.keys_valid`.** With `tx_valid`'s premise (the owner's state, as read from storage, is one the model reaches
from a first admin key `k`, for this owner), there are admin operations that give the state's admin key, counter and
slots from a new owner with admin key `k` (`Owner.applyAll`), and

- the operation numbered `j + 1` is `AdminSigned` by the admin key the first `j` operations leave, `k` for the first;
- a key a slot holds was named by a set of that slot, the operation numbered by the slot's setting.

With `tx_valid`, and under its premise on the owner's history, a transaction that counts is tied to the first admin
key by signatures the two specifications accept: the one-time signature to the tree, the tree's enrolment to the
slot's key, the set that named the slot's key to the admin key of its number, and each update of the admin key to
the one before. Each link is proved only for a key whose verifier is `lsf`: a chain through another key stops there.
That only a key's holder can make a signature the specification accepts is the scheme's security, not proved here.

## What it assumes

- **The code at the two addresses is the proved bytes**, in the state the call starts in, and the key verifier's
  address is no precompile (the address is a parameter; for the one-time verifier's, `Joint.wots_not_precompile`
  proves it). `check-proofs.py` compares the code at the Sepolia addresses with the bytes (claim 8 of
  `docs/claims.md`).
- **A fork all three proofs cover:** Prague, Osaka, BPO1 or BPO2.
- **The owner's history** (`tx_valid`, for a transaction): the owner's state, as read from its storage, is one the model reaches
  from a first admin key, in the same world, on this chain and for this owner (`Owner.Steps`). Each successful call
  is one step (`Joint.refines`); that the calls of a chain compose into such a run is not proved.
- **The specifications are the schemes intended**, and keccak256 has no collisions, as for the proofs joined here.

## What it leaves out

- **An admin key or slot key with another verifier.** The world says nothing of a key whose verifier is not `lsf`:
  a chain through such a key stops at it. The owner contract fixes no verifier: the first admin key names one when
  the owner is made, and a set or an update can name a key with any verifier address, if the admin key signs it.
- **Liveness.** That a correctly signed call succeeds (`OwnerEvm.setSlot_succeeds` and the others) still assumes the
  verifiers' answers and gas, for a call with no ETH (`OwnerEvm.Runs`); joining `WotsEvm.succeeds` and
  `LsfEvm.succeeds` to them is not done (issue #48).
- **Amsterdam**, which Sepolia runs, as for the owner's proof.

## Build

The project requires `../owner-evm`, `../wots-evm` and `../lsf-evm` by path, and builds each in its own folder.
It pins nothing of its own: its manifest lists the three, then their git packages at the same revisions. With the
packages shared as `check-proofs.py` shares them (`SHARE_LAKE_PACKAGES=1`), Blanc, Jaune and mathlib build once.

```
lake build
lake env lean test/axioms.lean
```
