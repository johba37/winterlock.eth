# The owner's state machine in Lean

A model of the next owner contract, written before the contract. It is a design in Lean, with theorems about the
design. **No contract has been built from it, and nothing here is a statement about `CombinedOwner` or any deployed
code.**

Core Lean 4.35.0 only: no mathlib, no other package. A build takes seconds.

## The design

- **One admin key**, from the member's 12 recovery words. It only manages keys: it fills and empties the device
  slots and can replace itself. Nothing counts for a Safe because the admin key signed it. It has no trees and signs
  no Safe messages.
- **Three device slots.** Each holds a device's key, or nothing. A device's key comes from the device's own seed,
  not from the words. A slot remembers the number of the admin operation that filled it, its *setting*.
- **One counter** numbers every admin operation: setting a slot, and updating the admin key (keeping the slots, or
  with a reset that empties all three). An operation is signed for the counter's value and applies only while the
  counter has that value.
- **Admin operations name the owner and no chain.** The owner has the same address on every chain where its factory
  has the same address, so one signature applies on all of them, in the same order.
- **Trees** hold a device's one-time keys for one Safe. The device's key enrols them. A tree, a device's message
  and a transaction name the chain, the Safe, the slot and the slot's setting, as today.
- **No checker and no claims.** The admin key is always checked by its own verifier.

Compared with `CombinedOwner` (`docs/notes/combined-owner.md`): the main key is no longer "device 0" with trees and
messages; the active flag, the two kinds of generation and the update counter become the one counter and each
slot's setting; `certifyDevice` and `revokeDevice` become one operation, setting a slot to a key or to empty.

## Files

| File | |
|---|---|
| `Owner/Model.lean` | the state, the two calls that change it (`step`), and what counts for a Safe (`counts`) |
| `Owner/Props.lean` | the theorems |
| `Owner/Example.lean` | a run of seven calls, the state checked after each stage by the kernel (`decide`) |
| `test/axioms.lean` | prints the axioms each theorem depends on |

## What is proved, about the model

Every theorem holds for any answers of the verifiers (`World`) and on any chain (`Env`). Axioms: `propext`,
`Classical.choice`, `Quot.sound`, Lean's standard three, and not all of them in every theorem.

| | Theorem | States |
|---|---|---|
| 1 | `keys_change_only_by_admin` | a call that changes the admin key, the counter or a slot is an admin operation carrying the current admin key's signature of (owner, counter, operation) |
| | `new_admin_key_signed` | an update to another admin key also carried that key's signature of the same message |
| 2 | `counter_admin`, `Steps.counter_le` | an admin operation raises the counter by exactly one; the counter never goes down. With 1, an operation applies at most once on a chain, at its own number |
| 3 | `counts_of_slots_trees` | the owner's answer to a Safe depends on the slots and the trees only, not on the admin key or the counter |
| | `tx_counts`, `message_counts` | a transaction that counts was signed by a one-time key of a tree enrolled under the setting the slot holds now; a message that counts was signed by the key the slot holds now, for that setting |
| 4 | `left_setting_never_returns` | if a slot held a setting and later doesn't, it never holds that setting again |
| | `tx_of_left_setting` | no transaction counts through a tree whose setting the slot doesn't hold |
| 5 | `reset_ends_devices` | after a reset update, every key a slot ever holds was put there by a later operation |
| 6 | `enrol_keeps_keys` | an enrolment, the only call a device's key signs, leaves the admin key, the counter and every slot unchanged |
| 7 | `key_index_inj` | within a tree, a one-time key's index belongs to one Safe nonce and one of the nonce's two keys |
| | `seed_never_reused` | two enrolments for the same Safe and slot, at different moments, store trees that differ in setting or first nonce, the two fields of a tree's seed that can change on one chain |
| 8 | `admin_any_chain` | an admin call that succeeds on one chain succeeds on any chain where the owner has the same address and the same keys, with the same result |
| | `replay`, `replay_new_chain` | the admin operations of any run replay, in the same order and with the same signatures, on another chain that started with the same keys, and end with the same admin key, counter and slots |

`inv_reachable` is the invariant the others use: in every state a new owner can reach, every setting in use is below
the counter, and a stored tree's setting is not above its slot's.

## What the model takes as given, and what it leaves out

- **A signed message is its fields.** The contract will hash the fields under one tag per kind of message. The model
  uses the fields themselves (`Signed`), so two messages are equal only if every field is. For the contract this
  becomes two obligations: the encoding is injective, and the hash has no known collisions.
- **Verifiers' answers do not change** (`World`): a verifier is code without storage. What a verifier accepts is not
  modelled here; `formal/wots-evm` and `formal/lsf-evm` are about that.
- **The admin key signs at most one operation per number.** Nothing here needs it on one chain. Across chains it
  matters: two different operations signed for the same number can each apply on a chain that has not used that
  number yet, and such chains then hold different keys. `replay` is about one history replayed, not about two.
- **A chain can be behind.** `replay` says the operations can be replayed; nothing forces anyone to do so. A device
  cleared on one chain stays in its slot on a chain that has not seen the clearing.
- **The Safe.** That a Safe uses each nonce once, and what a Safe approves on-chain, are the Safe's own.
- **Not modelled:** field sizes and limits (height, first nonce, root width), gas, the owner's address (a parameter
  here; the factory derives it from the first admin key), events, and the two forms of EIP-1271.

## The admin messages as bytes (provisional)

No contract fixes these yet. Signers that are built before it (the offline admin app, for one) use this encoding
behind one module, so it can be replaced when the contract exists.

The admin key signs a 32-byte digest. There is one digest per kind of operation, each `keccak256` over six ABI
words, with no chain id:

```
slot setting   keccak256(abi.encode(SLOT_DOMAIN,   owner, number, slot, verifier, key))
update         keccak256(abi.encode(UPDATE_DOMAIN, owner, number, verifier, key, reset))

SLOT_DOMAIN   = keccak256("Winterlock.owner.slot.v1")
UPDATE_DOMAIN = keccak256("Winterlock.owner.update.v1")
```

| Field | Type | |
|---|---|---|
| `owner` | address | the owner contract; the same on every chain |
| `number` | uint64 | the counter's value the operation is signed for |
| `slot` | uint8 | 1, 2 or 3 (`Fin 3` in the model counts from 0) |
| `verifier`, `key` | address, bytes32 | a key and the contract that checks it. In a slot setting: the device's key, or both zero for "empty". In an update: the new admin key |
| `reset` | bool | whether the update also empties every slot |

- **A leanSphincs-f key** is `root ‖ P`, 16 + 16 bytes, as `core/src/leansphincs_f.rs` gives it; its verifier is
  `LeanSphincsFVerifier`. The digest holds the verifier and the key themselves, not a hash of them.
- **A signature** is the key's leanSphincs-f signature of the digest, 4,660 bytes. `CombinedOwner` puts a kind byte
  `0x01` in front to tell a signature from a claim; without claims that byte has no use, and whoever builds the call
  adds what the contract asks for.
- **An update to another key carries two signatures of the same digest:** the current admin key's, and the new
  key's through the new verifier (`newKeyOk` in the model). An update that keeps the key, such as a reset alone,
  carries the first only.
- **The owner's address** follows `CombinedOwnerFactory`'s rule: a deterministic clone of the implementation with
  the first admin key's `verifier ‖ key` as its arguments and `key` as the salt (`core/src/combined.rs`,
  `owner_address_with`). Its inputs are the factory, the implementation and the first admin key, and nothing else.
  It is the *first* admin key's address: after an update to new words the address stays, and the new words alone
  no longer give it.

## Build

```sh
cd formal/owner
lake build                       # the model, the theorems and the example
lake env lean test/axioms.lean   # the axioms of each theorem
```
