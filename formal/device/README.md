# The admin device's rules, from the Rust code, in Lean

The board is AdminOwner's admin device: it signs the owner's admin operations, one number at a time, and must never
sign two operations under one number (formal/owner/README.md takes that as given: "The admin key signs at most one
operation per number"). Its rules are a state machine with no I/O, in Rust (`device/src/admin.rs`, the crate
`winterlock-device`): `decide` says what to do with a request (refuse, write a record first, sign, nothing to do), and
`read` takes a record into the state, or refuses it as damage. The records are the board's one append-only log: the
operations it signed, an adoption, new words, a move to them, its abandon, and the switch to the new key. The board's
storage and signing code in `hardware/board-signer/logic` is the shell around it:
- `Store::open` reads every admin record through `read`;
- `Store::record_admin`, `Store::record_pending` and `Store::record_switch` write the records `decide` names, each
  read on a copy of the state first;
- `Store::fresh_seed` gives the seed kept with the new words recorded last, only while the state's `fresh` is their
  key;
- `Board::fresh_from_store` rebuilds the new key from that seed and checks it is the key asked for;
- `Board::admin_sign` signs when `decide` says sign, with the key the state names, and for a move, the new key's half
  with that seed.

This folder translates the crate to Lean with Aeneas, proves the translation computes a specification, and proves what
the specification keeps over every run of a model of the shell's loop (`Step`).

## What is proved

**The code computes the specification** (`Device/Code.lean`). `Device/Types.lean` and `Device/Funs.lean` are Aeneas's
translation of the crate (`extract.sh`); `Device/Spec.lean` states the rules over any owners, digests and keys, with
numbers as natural numbers.
- `decide_spec`: `admin::decide` returns, without a panic, the decision the specification's `decide` gives.
- `read_spec`: `admin::read` returns the specification's `read`: the same state, or the same damage, and on damage
  it leaves the state as it was. It assumes the state's two lists are shorter than `usize::MAX`.
- `new_spec`: `State::new`.
- The two loops (`signed`, `named`) by their own lemmas.

**What the rules keep over a device's life** (`Device/Run.lean`). The run model (`Step`) is the shell's loop with
everything that can happen between its steps: a write that completes and is read in (new words, a move, its finish
and its abandon are such writes); a write that fails and leaves any records at all behind it, after which nothing is
written until a restart; a restart that reads every stored record from the start, and stops the device for good if
`read` refuses one; a signature by the device's key when `decide` says sign; and for a move, the device's key's half
and the new key's half, each on its own, in any order, any number of times.
- `safe`: from a device just set up, in every run of that model, every key signs at most one digest per number, and
  every signature is for one owner. No step assumes the new words' key is new to the device: every key that signed is
  the device's key or one of the keys it moved to or away from, and the rules refuse new words, and a move, to those.
- `pending_fresh`: while a move is pending, its key is the key of the new words recorded last.
- `write_reads`: a record `decide` names always reads in (so a board that stored the record as named finds no damage
  when it reads it in).
- `writes_end`: for one request, `decide` names at most two records before it says something else (an adoption, then
  the operation's number).

`safe` is about digests and the number a request states. It gives formal/owner's assumption (at most one operation per
number) for each admin key the device holds, as far as this device's signatures go, with three things from outside
this proof: the board computes each digest itself from the request's owner, number and operation (`device_ask` in
`core/src/admin.rs`; tested, not proved); that digest is the one the contract checks (the test vectors); and
keccak256 gives two operations two digests. formal/keylog's `board_admin` states the same of its model of the board;
no proof links the two models.

`test/axioms.lean`: each of these depends on Lean's standard axioms only.

## What is not proved

- **The translation.** That `Funs.lean` means what the Rust code does is Charon's and Aeneas's job, trusted. So is the
  compiler (rustc, LLVM, Espressif's Xtensa back end): the proofs are about the source. `extract.sh` records the
  SHA-256 of the sources it translated (`Device/SOURCES.sha256`), and `check-proofs.py` fails when they have changed
  since; it doesn't run Charon and Aeneas again.
- **The shell.** `Store` and `Board` are read and tested, not proved: that the board scans every stored admin record
  through `read`, writes only the records `decide` names, reads one in only once it is written and read back, writes
  nothing after a failed write until it restarts (the log's `Stopped`), and signs only when `decide` says sign, the
  digest `decide` compared (`AdminJob::rules`), with the key the state names. The board's tests
  (`hardware/board-signer/logic/tests/admin.rs`, `power_cut.rs` with a cut at every flash operation) cover the shell.
  `formal/keylog/Keylog/Flash.lean` proves of the flash log's scan that a restart finds what was written and whatever
  failed writes left; it models the log's records, not their types.
- **The move to new words** is in the rules and their proof, and on the board from protocol level 6 (ADMIN_NEW_WORDS,
  ADMIN_FINISH, ADMIN_ABANDON), where the shell is read and tested, not proved. It keeps the new words' seed with
  their record (PENDING), signs a move's second half with the seed of the new words recorded last (`pending_fresh`
  says that is the move's key), checks each half against its key before it leaves, and signs with that seed after the
  switch (SWITCH). Finish and Abandon take the extension's word: a lie costs the board the use of one key, never a
  second digest under a number. `tests/admin.rs` (`a_board_moves_to_new_words_it_makes`,
  `a_move_declined_or_abandoned`) and `power_cut.rs` (`a_move_survives_a_cut_anywhere`) cover it.
  The board keeps every seed until it is erased: its current one and, once it makes new words itself, the seed of
  every key it moved away from and of every set of new words it made and didn't move to. Reading the flash needs no PIN (docs/notes/signer-app.md, "No
  secure element"), so whoever reads it gets them all. An earlier admin key is still the owner's admin key on every
  chain that has not applied the move away from it, and that includes a chain where the owner is made later: there its
  holder can sign another operation under a number the chain has not used. So erase a board before it leaves your
  hands, and once the admin key has moved off it and the move has applied.
- **One setup.** The theorem is about one device from its setup, whose storage keeps what was written: a record that
  later stops reading, an older copy of the flash put back, or the flash copied to another device is outside the
  model. Words recovered on another device, or after an erase, start with an empty log, which knows nothing of what
  the words signed before.

A board that will later hold both an owner's admin key and a device key (a treasury's cold signer) would add a second
machine beside this one, for transactions; this one stays the admin key's.

## Building

```
cd formal/device
lake build                      # Lean 4.35.0 and the mathlib of formal/wots-evm; Aeneas's Lean library builds once
lake env lean test/axioms.lean  # each main theorem: propext, Classical.choice, Quot.sound at most
```

To translate the crate again (after a change to `device/`): Aeneas and Charon nightly-2026.11.09 (`5a392f4`, the
revision `lakefile.lean` pins), with Charon's Rust nightly (nightly-2026-09-17 with rustc-dev), on the PATH, then
`./extract.sh`. It writes `Device/Types.lean`, `Device/Funs.lean` and `Device/SOURCES.sha256`; the proofs in
`Code.lean` then show whether the change still computes the specification. `extract.sh` translates only `decide`,
`read`, `State::new` and what they call, so the derived traits stay out and the translation has no axioms.
