# A signing device's rules, from the Rust code, in Lean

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
the specification keeps over every run of a model of the shell's loop (`Step`). The crate also holds the rules of a
device key, for transactions (below: "A device key's rules"), proved the same way.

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
- **The phone.** The phone runs the same rules (`android/rust/src/lib.rs`): `replay` reads the records of every line of
  its log through `read`, `verdict` and `log_records` run `decide`'s loop, and `recorded` checks that `decide` says
  sign on the log as read again before the answer is shown. That is read and tested, not proved. Its log file is
  formal/keylog's (`Keylog/Phone.lean`).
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

## A device key's rules

A board that holds both an owner's admin key and a device key in one of its slots (a treasury's cold signer) needs a
device key's rules beside the admin key's. They are two more machines in the crate, apart from `admin.rs`:
- `device/src/onetime.rs`, one tree of one-time keys. A tree covers `nonces` nonces from `start`, two keys a nonce
  (AdminOwner's index: `(nonce - start) · 2` and the one after it). `decide`: a nonce outside the tree is refused; a
  key of the nonce that signed this digest signs it again; otherwise the first key of the nonce that signed nothing
  records the digest first; when both signed other digests, it is refused. `read`: a key outside the tree, or one
  recorded twice, is damage.
- `device/src/stateless.rs`, the stateless key's signatures (enrolments, Safe messages) within a budget (`limit`):
  the digest recorded last signs again; past the budget, refused; otherwise recorded first. `read`: a record past the
  budget is damage.

Proved (`Device/CodeTx.lean`, `Device/OneTime.lean`, `Device/Stateless.lean`, `Device/KeylogRule.lean`):
- `OneTime.decide_spec`, `OneTime.read_spec`, `OneTime.new_spec`, and `Stateless.decide_spec`, `Stateless.read_spec`,
  `Stateless.new_spec`: the Rust functions return, without a panic, what the specifications give.
  `OneTime.decide_spec` assumes a tree of at most 2^39 nonces (40 levels, AdminOwner's limit), which `Tree::new`
  gives and `read` keeps; `OneTime.read_spec`, a list shorter than `usize::MAX`.
- `OneTime.safe`: from a tree just made, in every run of a model of the same kind as `Run.lean`'s (writes that complete
  and are read in, writes that fail and leave any records behind, restarts that read everything again and stop the
  device for good on damage, signatures when `decide` says sign), every key of the tree signs at most one digest, and
  every signature given for a request at a nonce is by one of that nonce's two keys. `OneTime.two_per_nonce`: so of
  any three signatures at one nonce, two are of one digest.
- `OneTime.write_reads` and `OneTime.write_then_sign`: a record `decide` names reads in, and then `decide` signs with
  its key (one record a request). `OneTime.decide_two`: `decide` looks only at the tree's place and the nonce's two
  keys.
- `Stateless.safe`: from a key with no signature given, in every run of such a model, every digest the key signed is
  one of at most `limit` digests. `Stateless.write_then_sign`: one record a request.
- `KeylogRule.pickSlot_eq`, `KeylogRule.write_free`, `KeylogRule.sign_holds` and `KeylogRule.extension`: over a key
  log of formal/keylog's model and a tree of it, the machine that has read the tree's records from a tree just made
  (`KeylogRule.readAll_new`), refusing none of them, answers what formal/keylog's rule (`pickSlot`) answers: the same slot, whether the key
  already signed the hash, and the same refusals. A record it names is for a name the log holds nothing for, and a key
  it signs with holds the hash in the log: the conditions of the steps `app_safe` is about (`Run.lean`'s check, its
  append only if absent, and its release only after reading back).

Not proved:
- **Between trees.** One machine is one tree. That two trees share no one-time key is the caller's: each tree's
  secrets come from the device's own random seed, the tree's place and height, and a random salt of its own (ERC-8499's
  stateful key seed: the place is its `context`, the salt its `instance`, the height in its key type), and the caller
  files each record under its tree.
- **The digest and the nonce.** That the digest is the hash of the transaction or message the device shows, and that
  the nonce the request states is that transaction's, is the caller's. A wrong nonce spends a key of that nonce on a
  signature no chain takes (AdminOwner picks the key from the transaction's own nonce), and still one digest a key.
- **A repeat.** The digest recorded last is signed again without a count. That this uses nothing of the key rests on
  the signer: the same digest gives the same signature (the randomizer comes from the seed and the digest;
  `core/src/leansphincs_f.rs`).
- **The budget's number.** What `limit` to set is outside this proof. The extension sets 20,000, the number
  leanSphincs-f is rated for (docs/overview.md estimates about 31,500).
- **Who runs them.** The browser extension runs both, from the same Rust compiled to WebAssembly
  (`core-wasm/src/lib.rs`). For a one-time signature it reads every use its durable log holds for the tree into
  `onetime::read`; if the machine reads the log as damaged, nothing is signed. It then acts on `decide` twice: once to
  pick the use to record, and again on the uses read back after the record, signing only when `decide` says sign. For
  an enrolment or a Safe message it does the same with `stateless.rs` and a budget of 20,000 (`DEVICE_KEY_BUDGET` in
  `core/src/stateless.rs`, leanSphincs-f's rated number). Signatures a device key gave before this version are not in
  its count. That use is tested (`app/test/keylog.test.ts`, `app/test/stateless-budget.test.ts`), not proved. The
  machine's guarantee rests on what the extension provides around it, which is outside this proof: a Web Lock for the
  device key over the whole step, a record that completes durably before the records are read back, the records read
  back in the order they were written, and one log per tree. The order of record and signature is `app_safe`'s
  (formal/keylog), and formal/keylog's rule for picking a key is this machine's (`KeylogRule`, above); that the
  extension's code makes `app_safe`'s steps, and writes the record the machine names, is by reading and tests. No board firmware runs these two machines yet.

## One-time keys and the owner's model

The owner counts a Safe transaction when the one-time verifier accepts a signature by the key of the slot's tree that
belongs to the transaction's nonce, index `(nonce - start) · 2 + which` (`Owner.txCounts`), the index `decide` signs
with. A one-time scheme is secure only for a key that signs at most once. `Device/TxCounts.lean` (which requires
`../owner`) states that security for one tree's keys as a hypothesis, in idealised form, and joins it to
`OneTime.safe`. The digest is the transaction's `rest` (in the owner's model, everything it says besides its nonce;
for the contract, the Safe hash asked).

Proved:
- `TxCounts.counted_signed`: take a device's run from a tree just made with the owner's tree's first nonce, and
  `Secure` for the tree's keys and the device's signatures (for a key that gave at most one digest, every signature
  the verifier accepts is of a digest the key gave; a key that gave none has none accepted). A transaction that
  counts through the tree was signed by the device, at a request for the transaction's nonce, with the key that
  belongs to the nonce, over the transaction's `rest`.
- `TxCounts.one_per_key`: two transactions that count through one key of the tree are the same transaction.
  `TxCounts.two_per_nonce`: of three that count through the tree at one nonce, two are the same transaction. They
  may count in different states of the owner, as long as the slot's tree for the Safe is the same tree in each.

Not proved:
- **Secure** is a hypothesis: the one-time scheme's security in idealised form. It says no signature the verifier
  accepts exists for another digest, where the scheme gives only that none can be found without the tree's secrets.
  It is a statement about the model's verifier (`World.wots`, any function). The WOTS specification (`formal/joint`'s
  `Joint.world`) does not satisfy it as stated, so these theorems are about the owner's model and are not joined to
  `Joint.tx_valid` or to the contract's bytes. `Secure` also takes as given that this device alone holds the tree's
  secrets and its signatures are all of those given with them: one log per tree (claim 2 of `docs/claims.md`), and
  no other tree with the same keys ("Between trees", above). That the tree's keys are the owner's tree's keys, under
  its root and seed, is part of `Secure`.
- **A repeat.** `Secure` counts digests, and the rules sign a digest a key already signed again. That this gives the
  identical signature is by reading: `core/src/wots.rs` derives the randomizer from the seed, the key's index, the
  message and a counter. A fault while signing is not covered.
- **The tree.** That the device made the tree the owner holds, with its first nonce (`hstart`), is by reading: the
  extension enrols the tree it made.
- **The run.** That the extension makes `OneTime.Step`'s steps is by reading and tests ("Who runs them", above).
- **The chain.** This is about the owner's model. That each successful call of the contract is a step of the model
  is `OwnerEvm.refines`; that a chain's calls compose into a run of the model is not proved (claim 1 of
  `docs/claims.md`, calls over time).

## The admin rules and the owner's model

`formal/owner` assumes the admin key signs at most one operation per number: admin operations name no chain, so two
different operations under one number could each apply on a chain that has not used the number, and the two chains
can then hold different keys. `Device/AdminChains.lean` (which requires `../owner`) proves the consequence of that
assumption, and that devices running the admin rules give it, for keys that each sign in one device.

Proved:
- `AdminChains.agree_prefix` and `AdminChains.agree`: two runs of one owner on two chains, in the owner's model
  (`Owner.run`), from states with the same admin key, counter and slots (two new owners with one first admin key, for
  one). Let `H` be keys for which every admin signature a verifier accepts was given by the key's holder
  (`Unforgeable`), whose holders sign updates only to keys in `H` (`Closed`) and give at most one operation per key
  and number (`OnePer`). If the admin key the two start from is in `H`, the admin operations of the two runs' calls
  (`adminOps`) are the same as far as both go: one list is the start of the other (`agree_prefix`). At the same
  counter the two runs hold the same admin key, counter and slots (`agree`).
- `AdminChains.devices_onePer` and `AdminChains.devices_agree`: devices that run the admin rules, each from a device
  just set up (`Device.Reach (Device.Dev.new key owner)`), give at most one operation per key and number when each
  key's signatures leave one device (from `Device.safe`); so `agree` holds for them, with `Unforgeable` and `Closed`
  as hypotheses.

Not proved:
- **Unforgeable** is a hypothesis: every admin signature a verifier accepts for a key in `H` was given by the key's
  holder, and in `devices_agree` by one of these devices. That is the signature scheme's security in idealised form
  (it says no other accepted signature exists, where the scheme gives only that none can be found without the key's
  secrets; the leanSphincs-f specification does not satisfy it as stated), and also that the
  key's seed signs nowhere else: not from the paper typed into another tool, not from a seed read out of a board's
  flash (which needs no PIN), not in a browser. It is stated for the keys in `H` only, since anyone can sign with a
  key of their own.
- **Closed:** that the members move the admin key only to keys their devices hold is their choice, which no device
  can check (the rules sign whatever digest the request names): a hypothesis.
- **One device a key:** the admin words in one place, as claim 6 of `docs/claims.md` says the extension asks for and
  can't check. A device set up again from the same words (a recovered board, a phone whose app data was cleared) is a
  second device here, with an empty log: claim 6, not covered.
- **The digest.** Here a device's digest is the operation, with the message's owner and number, as the owner model
  takes a message as its fields. That the board and the phone compute the digest from the operation, owner and
  number they show is by reading (`device_ask` in `core/src/admin.rs`); that the contract's encoding is injective is
  proved for the bytecode (`formal/owner-evm`, `encode_inj`), and that keccak256 has no collisions is assumed.
- **The chain.** This is about the owner's model. That each successful call of the contract is a step of the model
  is `OwnerEvm.refines`; that a chain's calls compose into a run of the model is not proved (claim 1 of
  `docs/claims.md`, calls over time).
- **The browser's admin key** is not a device running these rules: formal/keylog's `kept_one` is about it, and no
  theorem here takes it as a holder. For an owner whose first admin key a browser holds or held, `devices_agree`
  covers only what follows a number at which two chains hold the same keys with a device's key as the admin key;
  that they do at that number is not proved here.

## Building

```
cd formal/device
lake build                      # Lean 4.35.0 and the mathlib of formal/wots-evm; Aeneas's Lean library builds once;
                                # ../keylog and ../owner build too (KeylogRule.lean and AdminChains.lean import them)
lake env lean test/axioms.lean  # each main theorem: propext, Classical.choice, Quot.sound at most
```

To translate the crate again (after a change to `device/`): Aeneas and Charon nightly-2026.11.09 (`5a392f4`, the
revision `lakefile.lean` pins), with Charon's Rust nightly (nightly-2026-09-17 with rustc-dev), on the PATH, then
`./extract.sh`. It writes `Device/Types.lean`, `Device/Funs.lean` and `Device/SOURCES.sha256`; the proofs in
`Code.lean` and `CodeTx.lean` then show whether the change still computes the specifications. `extract.sh` translates
only each machine's `decide`, `read` and constructor and what they call, so the derived traits stay out and the
translation has no axioms.
