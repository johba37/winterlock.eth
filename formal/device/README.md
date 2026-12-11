# The admin device's rules, from the Rust code, in Lean

The board is AdminOwner's admin device: it signs the owner's admin operations, one number at a time, and must never
sign two operations under one number (formal/owner/README.md takes that as given: "The admin key signs at most one
operation per number"). Its rules are a state machine with no I/O, in Rust (`device/src/admin.rs`, the crate
`winterlock-device`): `decide` says what to do with a request (refuse, write a record first, sign, switch to the new
words' key, nothing to do), and `read` takes a record into the state, or refuses it as damage. The board's storage
and signing code (`hardware/board-signer/logic`: `Store::open` reads every admin record through `read`,
`Store::record_admin` writes the records `decide` names, `Board::admin_sign` signs when `decide` says sign) is the
shell around it.

This folder translates the crate to Lean with Aeneas, proves the translation computes a specification, and proves
what the specification keeps over every run of the shell's loop.

## What is proved

**The code computes the specification** (`Device/Code.lean`). `Device/Types.lean` and `Device/Funs.lean` are Aeneas's
translation of the crate (`extract.sh`); `Device/Spec.lean` states the rules over any owners, digests and keys, with
numbers as natural numbers.
- `decide_spec`: `admin::decide` returns, without a panic, the decision the specification's `decide` gives.
- `read_spec`: `admin::read` returns the specification's `read`: the same state, or the same damage, and on damage
  it leaves the state as it was. It assumes the state's two lists are shorter than `usize::MAX`.
- `new_spec`, `switched_spec`: `State::new` and `switched` (a move's first records under the new key).
- The two loops (`signed`, `named`) by their own lemmas.

**What the rules keep over a device's life** (`Device/Run.lean`). The run model (`Step`) is the shell's loop with
everything that can happen between its steps: a write that completes and is read in; a write that fails and leaves
any records at all behind it, after which nothing is written until a restart; a restart that reads every stored
record from the generation's start, and stops the device for good if `read` refuses one; new words made with a key
the device never held, and dropped; a signature when `decide` says sign (a move's second half only with the new
words the device holds); the switch to the new words' generation when `decide` says so.
- `safe`: from a device just set up, in every run, every key signs at most one digest per number, and every
  signature is for one owner. A digest names the owner, the number and the operation (`core/src/admin.rs`,
  `digest`), so this is formal/owner's assumption for each admin key the device holds, as far as this device's
  signatures go. formal/keylog's `board_admin` states the same of its model of the board; no proof links the two
  models.
- `write_reads`: a record `decide` names always reads in (the read after the board's own write finds no damage).
- `writes_end`: for one request, `decide` names at most two records before it says something else (an adoption,
  then the operation's number).

`test/axioms.lean`: each of these depends on Lean's standard axioms only.

## What is not proved

- **The translation.** That `Funs.lean` means what the Rust code does is Charon's and Aeneas's job, trusted. So is
  the compiler (rustc, LLVM, Espressif's Xtensa back end): the proofs are about the source.
- **The shell.** `Store` and `Board` are read and tested, not proved: that the board scans every stored record
  through `read`, writes only the records `decide` names, reads one in only once it is written and read back, signs
  only when `decide` says sign, and writes nothing after a failed write until it restarts (the log's `Stopped`). The
  board's tests (`hardware/board-signer/logic/tests/admin.rs`, `power_cut.rs` with a cut at every flash operation)
  cover the shell. `formal/keylog/Keylog/Flash.lean` proves of the flash log's scan that a restart finds what was
  written and whatever failed writes left; it models the log's records, not their types.
- **The move to new words** is in the rules but not on the board yet: this firmware refuses an update to new words.
  When it comes, the run model assumes three things of it: the new words are fresh (never held before, and not
  recovered on another device); the switch to the new key's generation is written whole or not at all (the
  storage's commit, not modelled here); and the board signs a move's second half only with new words it made and
  still holds. Finish and Abandon take the extension's word: a lie costs the board its copy of one key, never a
  second digest under a number.
- **One setup.** The theorem is about one device from its setup. Words recovered on another device, or after an
  erase, start with an empty log, which knows nothing of what the words signed before.

A board that will later hold both an owner's admin key and a device key (a treasury's cold signer) would add a second
machine beside this one, for transactions; this one stays the admin key's.

## Building

```
cd formal/device
lake build                      # Lean 4.35.0 and the mathlib of formal/wots-evm; Aeneas's Lean library builds once
lake env lean test/axioms.lean  # each main theorem: propext, Classical.choice, Quot.sound
```

To translate the crate again (after a change to `device/src/admin.rs`): Aeneas and Charon nightly-2026.11.09
(`5a392f4`, the revision `lakefile.lean` pins), with Charon's Rust nightly (nightly-2026-09-17 with rustc-dev), on
the PATH, then `./extract.sh`. It writes `Device/Types.lean` and `Device/Funs.lean`; the proofs in `Code.lean` then
show whether the change still computes the specification. `extract.sh` translates only `decide`, `read`, `switched`,
`State::new` and what they call, so the derived traits stay out and the translation has no axioms.
