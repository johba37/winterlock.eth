# The owner's state machine in Lean

A model of the next owner contract, written before the contract. It is a design in Lean, with theorems about the
design. `contracts/src/safe/AdminOwner.sol` is written after it (see [The contract](#the-contract)).
`formal/owner-evm` connects the contract's runtime bytes to this model: every successful call of them is a step of
the model or a query that counts in it, on Prague to BPO2, given one assumption about the verifiers (see its
README for the exact statement and what it leaves out). **Nothing here is a statement about deployed code.**

Core Lean 4.35.0 only: no mathlib, no other package. A build takes seconds.

## The design

- **One admin key**, from the member's 12 recovery words. It only manages keys: it fills and empties the device
  slots and can replace itself. Nothing counts for a Safe because the admin key signed it. It has no trees and signs
  no Safe messages.
- **Three device slots.** Each holds a device's key, or nothing. A device's key comes from the device's own seed,
  not from the words. A slot remembers the number of the admin operation that filled it, its *setting*.
- **One counter** numbers every admin operation, from 1: setting a slot, and updating the admin key (keeping the
  slots, or with a reset that empties all three). The counter holds how many operations have been applied; the next
  one is signed for the counter's value plus one and applies only while the counter has that value.
- **A slot operation names what it replaces.** It names the key it expects in the slot, or none for an empty slot,
  and changes the slot only when the slot holds exactly that. Otherwise it still uses its number, and the slot stays
  as it was.
- **Admin operations name the owner and no chain.** The owner has the same address on every chain, so one signature
  applies on all of them, in the same order.
- **Trees** hold a device's one-time keys for one Safe. The device's key enrols them. A tree, a device's message
  and a transaction name the chain, the Safe, the slot and the slot's setting, as today.
- **No checker and no claims.** The admin key is always checked by its own verifier.

Compared with the earlier `CombinedOwner` (its source and `docs/notes/combined-owner.md` are at the tag
[pre-cleanup-2026-12](https://github.com/winterlock-eth/winterlock/tree/pre-cleanup-2026-12)): the main key is no longer "device 0" with trees and
messages; the active flag, the two kinds of generation and the update counter become the one counter and each
slot's setting; `certifyDevice` and `revokeDevice` become one operation, setting a slot to a key or to empty.

## Files

| File | |
|---|---|
| `Owner/Model.lean` | the state, the two calls that change it (`step`), and what counts for a Safe (`counts`) |
| `Owner/Props.lean` | the theorems |
| `Owner/History.lean` | a state as the admin operations that give it (`applyAll`, `run_ops`, `steps_ops`, `applyAll_slot`) |
| `Owner/Example.lean` | a run of seven calls, the state checked after each stage by the kernel (`decide`) |
| `test/axioms.lean` | prints the axioms each theorem depends on |

## What is proved, about the model

Every theorem holds for any answers of the verifiers (`World`) and on any chain (`Env`). Axioms: `propext`,
`Classical.choice`, `Quot.sound`, Lean's standard three, and not all of them in every theorem.

| | Theorem | States |
|---|---|---|
| 1 | `keys_change_only_by_admin` | a call that changes the admin key, the counter or a slot is an admin operation carrying the current admin key's signature of (owner, number, operation), the number being the counter's value plus one |
| | `slot_changes_as_expected` | a call that changes what a slot holds is a set of that slot whose signed operation names the key the slot held (none, when it was empty), or a reset update |
| | `new_admin_key_signed` | an update to another admin key also carried that key's signature of the same message |
| 2 | `counter_admin`, `Steps.counter_le` | an admin operation raises the counter by exactly one; the counter never goes down. With 1, an operation applies at most once on a chain, at its own number |
| 3 | `counts_of_slots_trees` | the owner's answer to a Safe depends on the slots and the trees only, not on the admin key or the counter |
| | `tx_counts`, `message_counts` | a transaction that counts was signed by a one-time key of a tree enrolled under the setting the slot holds now; a message that counts was signed by the key the slot holds now, for that setting |
| | `enrolledBySlot_reachable`, `tx_counts_enrolled` | in every state a new owner can reach, a Safe's tree whose setting its slot still holds was enrolled with the signature of the key the slot holds now; so a transaction that counts went through a tree that key enrolled |
| 4 | `left_setting_never_returns` | if a slot held a setting and later doesn't, it never holds that setting again |
| | `tx_of_left_setting` | no transaction counts through a tree whose setting the slot doesn't hold |
| 5 | `reset_ends_devices` | after a reset update, every key a slot ever holds was put there by a later operation |
| 6 | `enrol_keeps_keys` | an enrolment, the only call a device's key signs, leaves the admin key, the counter and every slot unchanged |
| 7 | `key_index_inj` | within a tree, a one-time key's index belongs to one Safe nonce and one of the nonce's two keys |
| | `seed_never_reused` | two enrolments for the same Safe and slot, at different moments, store trees that differ in setting or first nonce, the two fields of a tree's seed that can change on one chain |
| 8 | `admin_any_chain` | an admin call that succeeds on one chain succeeds on any chain where the owner has the same address and the same keys, with the same result |
| | `replay`, `replay_new_chain` | the admin operations of any run replay, in the same order and with the same signatures, on another chain that started with the same keys, and end with the same admin key, counter and slots |
| 9 | `run_ops`, `steps_ops` | on the admin key, the counter and the slots, a run (or `Steps`) is some admin operations applied in order, each carrying the signature of the admin key of the state before it at that state's next number, and for an update to another key that key's signature too |
| | `applyAll_slot` | a key a slot holds after some operations, where it held something else before, was named by the set of that slot whose number the slot's setting records |

`inv_reachable` is the invariant the others use: in every state a new owner can reach, every setting in use is a
number already given out (from 1 up to the counter), and a stored tree's setting is not above its slot's.

## What the model takes as given, and what it leaves out

- **A signed message is its fields.** The contract will hash the fields under one tag per kind of message. The model
  uses the fields themselves (`Signed`), so two messages are equal only if every field is. For the contract this
  becomes two obligations: the encoding is injective, and the hash has no known collisions. The first is proved for
  the encoding the bytecode proof states (`../owner-evm/OwnerEvm/Encoding.lean`, `encode_inj`); the second is
  assumed.
- **Verifiers' answers do not change** (`World`): a verifier is code without storage. What a verifier accepts is not
  modelled here; `formal/wots-evm` and `formal/lsf-evm` are about that, and `formal/joint` takes the world from
  them. Safe approvals play no part in a step (`step_env`, `Steps.env`).
- **The admin key signs at most one operation per number.** Nothing here needs it on one chain. Across chains it
  matters: two different operations signed for the same number can each apply on a chain that has not used that
  number yet, and such chains then hold different keys. `replay` is about one history replayed, not about two.
  Who keeps it, and where it isn't kept: `../keylog/Keylog/Admin.lean` and its README section. Under the hypotheses
  `../device`'s README lists, its `AdminChains.agree` proves the consequence (the same admin key and slots at the
  same number on any two chains), and `AdminChains.devices_onePer` that devices running the admin rules give one
  operation per key and number, when each key signs in one device.
- **A chain can be behind.** `replay` says the operations can be replayed; nothing forces anyone to do so. A device
  cleared on one chain stays in its slot on a chain that has not seen the clearing.
- **The Safe.** That a Safe uses each nonce once, and what a Safe approves on-chain, are the Safe's own.
- **Not modelled:** field sizes and limits (the contract's are listed below), gas, the owner's address (a parameter
  here; it follows from the first admin key), events, and the two forms of EIP-1271.

## The contract

`contracts/src/safe/AdminOwner.sol` is the model as a contract, written for a proof about its bytecode: one block
of assembly without functions or loops, storage at numbered keys, and STATICCALL as its only call. Its header is the
reference for the calls, the Safe signatures and the storage words. What follows is what a signer needs.

**Status.** The second version: since the first, a slot operation names the key it expects, a slot key's
signature of a Safe message has its length read as a 32-bit number, and a Safe signature's Safe word must be an
address. Foundry tests: `contracts/test/AdminOwner.t.sol` (36, with `test_example` the run of `Owner/Example.lean`),
and `contracts/test/integration/SafeAdminOwner.t.sol` and `SafeAdminOwnerMessages.t.sol` with Safe v1.4.1 and
v1.5.0, `LeanSphincsFVerifier` and `WotsVerifierD6`. `formal/owner-evm` proves, about the runtime bytes (2,877), that
every successful call is a step of this model or a query that counts in it (`OwnerEvm.refines`), on Prague to BPO2
and not on Amsterdam, assuming the model's world accepts what the verifier contracts accept. On Sepolia for tests
(the code at `0xE84aFA7209adE375D34b3BC64c03158Cf3e71eA8`), not on mainnet. Unaudited.

**What the keys sign.** A 32-byte digest, `keccak256` over ABI words (`abi.encode`). The admin's two name no chain:

```
slot setting   keccak256(abi.encode(SLOT_DOMAIN,    owner, number, slot, wasVerifier, wasKey, verifier, key))
update         keccak256(abi.encode(UPDATE_DOMAIN,  owner, number, verifier, key, reset))
tree           keccak256(abi.encode(TREE_DOMAIN,    chainid, owner, safe, slot, setting, root, height, start))
message        keccak256(abi.encode(MESSAGE_DOMAIN, chainid, owner, safe, slot, setting, safeMessageHash))
tree seed      first 16 bytes of keccak256(abi.encode(SEED_DOMAIN, chainid, owner, safe, slot, setting, start))

SLOT_DOMAIN    = keccak256("Winterlock.owner.slot.v2")
UPDATE_DOMAIN  = keccak256("Winterlock.owner.update.v1")
TREE_DOMAIN    = keccak256("Winterlock.owner.tree.v1")
MESSAGE_DOMAIN = keccak256("Winterlock.owner.message.v1")
SEED_DOMAIN    = keccak256("Winterlock.owner.tree-seed.v1")
```

| Field | |
|---|---|
| `owner` | the owner's address; the same on every chain |
| `number` | the operation's number: the counter's value plus one, so the first operation is number 1. At most 2^24 - 1 |
| `slot` | 1, 2 or 3 (`Fin 3` in the model counts from 0) |
| `wasVerifier`, `wasKey` | in a slot setting, the key the operation expects in the slot, or both zero for "empty" |
| `verifier`, `key` | a key and the contract that checks it. In a slot setting: the device's key, or both zero for "empty". In an update: the new admin key |
| `reset` | 1 if the update also empties every slot, else 0 |
| `setting` | the number of the operation that filled the slot |
| `root`, `height`, `start` | the tree: a root of 24 bytes (high-aligned in its word), 1 to 40 levels, a first Safe nonce below 2^32 |

- **A leanSphincs-f key** is `root ‖ P`, 16 + 16 bytes, as `core/src/leansphincs_f.rs` gives it; its verifier is
  `LeanSphincsFVerifier`. The digest holds the verifier and the key themselves, not a hash of them.
- **A signature** is the key's leanSphincs-f signature of the digest, 4,660 bytes, with nothing in front. The owner
  calls the verifier with `key ‖ digest ‖ signature` and takes the word 1 as yes.
- **An update to another key carries two signatures of the same digest:** the current admin key's, and the new
  key's through the new verifier (`newKeyOk` in the model). An update that keeps the key, such as a reset alone,
  carries the first only.

**The owner's address.** No factory. `AdminOwner`'s code is deployed once per chain, and each member's owner is an
ERC-1167 minimal proxy to it. Both go through the deterministic deployment proxy
(`0x4e59b44847b379578588920cA78FbF26c0B4956C`) with CREATE2 (`contracts/script/DeployAdminOwner.s.sol`):

```
code     salt keccak256("Winterlock.owner.code.v1"), AdminOwner's creation code
owner    salt keccak256("Winterlock.owner.v1"), these 128 bytes:
           7f [verifier: 20][zero: 12] 6000 55      word 0 = the first admin key's verifier, counter 0
           7f [key: 32]                6001 55      word 1 = the first admin key
           602d 80 6053 6000 39 6000 f3             return the 45 bytes that follow
           363d3d373d3d3d363d73 [code: 20] 5af43d82803e903d91602b57fd5bf3
```

So the address follows from `AdminOwner`'s code and the first admin key, and whatever sits at that address was
created by exactly these bytes. Anyone may send either deployment. It is the *first* admin key's address: after an
update to new words the address stays, and the new words alone no longer give it. A change to `AdminOwner`'s source
or compiler settings changes the code's address and with it every owner's.

**Stricter than the model.** The contract refuses what the model refuses, and also: an operation past number
2^24 - 1, a tree with more than 40 levels, a first nonce of 2^32 or more, a root wider than 24 bytes, a slot setting
that names the zero key with a verifier (expected or new), and a Safe signature whose Safe word is not an address. It reads the state it is given and no view functions exist: the app reads the
storage words (`eth_getStorageAt`).

Three details are there for the proof, so that what the code accepts follows from the calldata and the stored words
without a side condition. A key signature's length is read as a 32-bit number, and so is the offset of a Safe
signature: no sum of positions wraps around. And a stored tree with a height of 0 covers no nonce, though no call
stores one.

**Gas**, each step as a transaction of its own in Forge, at today's prices for new state (Safe v1.5.0, leanSphincs-f
through `LeanSphincsFVerifier`):

| Step | Gas | Calldata bytes |
|---|---|---|
| `AdminOwner`'s code, once per chain | 675,219 | 2,937 |
| A member's owner | 108,747 | 160 |
| `setSlot`, a key in an empty slot | 254,862 | 4,900 |
| `enroll`, a device's first tree for a Safe | 230,418 | 4,900 |
| A transfer signed by a device's one-time key | 148,245 | 2,180 |
| `update` to another admin key, two signatures | 396,860 | 9,572 |

Under EIP-8037's prices for new state (Sepolia since Glamsterdam; the estimate of `docs/decisions.md`, 1,530 gas per
byte of state): about 4.6M for the code, and about 0.38M for a member's owner.

## Build

```sh
cd formal/owner
lake build                       # the model, the theorems and the example
lake env lean test/axioms.lean   # the axioms of each theorem
cd ../owner-evm && lake build    # Lean checks the certificate of AdminOwner's runtime bytes and the proof
```
