# Claims and their evidence

This page lists what Winterlock claims, and for each claim what supports it: a proof, a test, or an argument from
reading the code. It also says what each claim assumes and what nothing covers yet. It is for reviewers and
auditors, so they can aim at the gaps rather than rebuild the map. Winterlock is a research prototype: unaudited,
on testnets only.

A line here is never stronger than the theorem or test it names. Each proof's README gives the exact statement;
where this page and a README differ, the README is right and this page is wrong.

**Levels of evidence:**
- **Proved (bytecode):** a Lean theorem, checked by Lean's kernel, about the exact runtime bytes of a contract,
  running on the EVM as Jaune defines it in Lean, under the forks the theorem names.
- **Proved (model):** a Lean theorem about a model. The code is mapped to the model by reading it; that mapping is
  not proved.
- **Tested:** the code run on cases: unit tests, fuzzing, power-cut sweeps, end-to-end runs on a local chain or a
  fork, and live runs on Sepolia.
- **Reading:** an argument from the code, written down, not checked by a machine.
- **Checked (bounded search):** every run of a model of the whole system, up to a size bound, searched for one that
  breaks a property (`formal/system`). The model holds the devices, the extension's rules, two chains, the relayer
  and an attacker. This is not a proof: a result holds for the model at the sizes searched, and the model is written
  from the code by reading it. The search keeps a fingerprint of each state, so it can skip a state and miss a run.
  `formal/system/RESULTS.md` lists every search, and the shortest run that breaks a property where one does.

## What is in scope

The current system is AdminOwner's: an owner contract for Safes with one admin key from 12 words, three device
slots, and one-time keys for transactions (`formal/owner/README.md`, "The design").

| Part | Code | On Sepolia, Arbitrum Sepolia and OP Sepolia (not on mainnet) |
|---|---|---|
| One-time verifier, `WotsVerifierD6` | `contracts/src/WotsVerifierD6.sol` | `0xE26788f72565bFf28a5Cc7a34a82585203E8e6d2`, 1,013 bytes |
| Key verifier, `LeanSphincsFVerifier` | `contracts/src/LeanSphincsFVerifier.sol` | `0x065259C4799A415065184B1e4d622517859A2adf`, 1,284 bytes |
| The owner, `AdminOwner`, second version | `contracts/src/safe/AdminOwner.sol` | `0xE84aFA7209adE375D34b3BC64c03158Cf3e71eA8`, 2,877 bytes |
| Each person's owner: an ERC-1167 proxy and its creation code | `contracts/script/DeployAdminOwner.s.sol` | one per admin key, at the same address on every chain |
| The browser extension: device keys in slots, and the admin key in the browser | `app/` | |
| The board: an admin device since firmware 0.2.0 | `hardware/board-signer/` | |
| The admin phone app | `android/` | |
| The relayer | its own repository, private for now | its tests are not run from here |

**For a review:** the tag `review-2026-12` marks the commit a review covers: the three contracts above with
`contracts/src/safe/IAdminOwner.sol`, the proxy's creation code, the proofs in `formal/`, and the signers and the
relayer for the claims that name them. What is already known is under "Known issues" below. The key verifier may
change after 11 December 2026, when the protocol's signature parameters are locked: AdminOwner names a verifier for
each key, so the admin key can move to another key type by one admin operation. The owner's code stays as it is, and
its proof assumes only what each verifier's answer means (`Sound`).

**Also in the repository, tested but without proofs:**
- the earlier one-time and key verifiers (`SharedWotsVerifier`, `StatelessVerifierAdapter` and the vendored ones in
  `contracts/src/vendor/sphincs-minus/`), which earlier test Safes still use on Sepolia, and which `WotsVerifierD6`
  and `LeanSphincsFVerifier` are tested against;
- the Python reference (`signer/`): the formats, and the tools that write the shared test vectors.

The earlier owners (`WinterlockOwner` and `CombinedOwner`, with their factories), the Python signer's wallet (its
command line, device flows and WalletConnect bridge), the Kernel validator, the protocol key owner and the board's
member role were removed in December 2026. The owners are still on Sepolia. Their source and tests are at the tag
[pre-cleanup-2026-12](https://github.com/winterlock-eth/winterlock/tree/pre-cleanup-2026-12).
The released firmware, 0.2.0, still has the member role. From the next release on, a board set up as a member shows
"Earlier setup" and can only be erased.

The claims below are about the current system unless they say otherwise.

## The claims

### 1. A transaction counts only with the right one-time key, for its Safe, chain and nonce

When the owner answers that a Safe transaction is signed, a one-time key signed exactly that transaction's hash for
that Safe and chain. The key comes from a tree enrolled for that Safe under the slot's current setting, and it
belongs to the transaction's nonce. The same holds for a device's message signature. (`SECURITY.md`: "a signature
that verifies for the wrong Safe, chain, nonce or message".)

- **Proved (bytecode):** `OwnerEvm.refines` (`formal/owner-evm`), for AdminOwner's 2,877 bytes, under Prague,
  Osaka, BPO1 and BPO2. Every call of `isValidSignature` that succeeds, in either of Safe's two forms, changes no
  account's storage. It returns the answer that means valid only for a hash the model counts: some Safe's hash,
  for this chain, of a transaction the model counts as signed for that Safe, or of a message it counts as signed for
  that Safe or as approved by the address named as the Safe (its `signedMessages` answered a word that is not zero;
  see "Known issues"). A call of any other function fails (`selector_cases`).
- **Proved (model):** in `formal/owner`:
  - `tx_counts`: a transaction that counts was signed by a one-time key of a tree enrolled under the setting the
    slot holds now;
  - `message_counts`: a message that counts was signed by the key the slot holds now;
  - `key_index_inj`: within a tree, a key's index belongs to one nonce and one of that nonce's two keys;
  - `counts_of_slots_trees`: what counts depends only on the slots and the trees.
- **Proved (bytecode), separately:** the verifiers.
  - `WotsEvm.returns` (`formal/wots-evm`): every call to the one-time verifier that returns, returns the root the
    specification gives.
  - `LsfEvm.returns` (`formal/lsf-evm`): no call to the key verifier succeeds unless the specification accepts it.
- **Proved (bytecode), joined:** `Joint.tx_valid` (`formal/joint`), on the same forks. When the owner answers that a
  signature is valid, either the hash asked is some Safe's hash of a transaction, for this chain, and
  - the Safe's tree for the slot has the setting the slot holds;
  - if the slot's key names the proved key verifier, a signature of the tree's enrolment exists that the
    leanSphincs-f specification accepts for that key;
  - the tree covers the transaction's nonce, and the one-time signature gives the tree's root, which is not 0, for
    that hash by the WOTS specification, with the key that belongs to the nonce;

  or the hash asked is some Safe's hash of a message, for this chain, and either a slot's key, when it names the
  proved key verifier, signed the message's digest (the hash asked, for this chain, owner, Safe, slot and the
  slot's setting) by the leanSphincs-f specification, or the address named as the Safe answered `signedMessages`
  for the hash with a word that is not zero.
  `Joint.sound` derives `Sound`'s two verifier clauses from `WotsEvm.returns` and `LsfEvm.returns` (with
  `Joint.StaticAnswered.run`: a call's answer is a run of the callee's code); an approval is what the address named
  as the Safe answers to `signedMessages` (`Joint.env`). For a transaction, `tx_valid` takes as a premise that the
  owner's state is one the model reaches from a first admin key (`Owner.enrolledBySlot_reachable` and `Owner.tx_counts_enrolled` in
  `formal/owner` do the rest). Under the same premise, `Joint.keys_valid` follows the slot's key back to the first
  admin key by signatures the leanSphincs-f specification accepts, for keys that name the proved key verifier
  (claim 5).
- **Proved, about the encoding:** `encode_inj` (`formal/owner-evm/OwnerEvm/Encoding.lean`): two different messages
  have different encodings when every field is a word and the keys a slot operation names (expected and new) are
  not the zero key, and every message
  the code hashes meets both (`fits_set_code` and the other three). So one digest for two different messages would
  be a keccak256 collision (`digest_collision`).
- **Tested:**
  - `contracts/test/AdminOwner.t.sol`: `test_tx_keyOfAnotherNonce`, `test_tx_refused`, `test_tx_legacyForm`,
    `test_message_notATransaction`;
  - `contracts/test/WotsVerifierD6.t.sol`: `testFuzz_tampered`;
  - `contracts/test/LeanSphincsFVerifier.t.sol`: `testFuzz_oneByteChanged` and `test_rustCoreCases`;
  - Safe's hashes in `core/tests/vectors/safe.json`, written by the Python signer (`signer/tools/core_vectors.py`)
    and checked by the Rust core and the app (`app/test/vectors.test.ts`);
  - AdminOwner's digests, seeds and Safe hashes in `core/tests/vectors/admin_owner.json`, checked by the Rust core
    (`core/tests/admin_owner.rs`, `the_proofs_vectors`) and the contract's tests (`test_digestVectors`,
    `test_deviceVectors`);
  - both files against the definitions the bytecode proof states, evaluated in Lean
    (`formal/owner-evm/test/vectors.lean`).
- **Assumed:**
  - `Sound`: what the verifiers' answers mean (the owner's proof never looks inside them). `Joint.sound` derives
    it when the code at `0xE267…e6d2` and at the key verifier's address is the proved bytes, neither address a
    precompile; it says nothing of a key whose verifier is another contract;
  - keccak256 has no collisions;
  - the specifications are the schemes intended: for the one-time verifier this rests on reading, and on its
    agreement with the Python signer and the earlier deployed verifier on generated cases (`formal/wots/README.md`,
    "Running it"); for the key verifier, also on its agreement with the Rust core on 2,304 cases
    (`formal/lsf/README.md`, "Tests"). `./check-proofs.py` reruns both on every push to main that changes what it
    checks (its "spec" check);
  - the code at the addresses is the proved bytes (claim 8).
- **Not covered:**
  - Amsterdam, which Sepolia runs;
  - the proxy and its creation code;
  - calls over time, since the owner's theorem is about one call (`Joint.tx_valid` takes the owner's history in the
    model as a premise);
  - the security of the signature schemes.

### 2. A one-time key signs one hash, and a Safe nonce gets at most two

Each Safe nonce has two one-time keys, for a transaction and one replacement. Each key signs at most one hash. A
key that signs two lets anyone holding both signatures sign a third message, and the contract can't tell. Only the
signers' key logs prevent it. (`SECURITY.md`: "a one-time key signing twice for the same Safe nonce".)

- **Proved (model):** in `formal/keylog`:
  - the rules (`core/src/keylog.rs`; `signer/winterlock_signer/keylog.py` has the same): `Built.oneHash` (never two
    hashes for one key) and `Built.twoVersions` (at most two hashes at one nonce);
  - `Vectors.vectors_pass`: the model gives every outcome in `core/tests/vectors/keylog.json`;
  - requests that overlap, writes that fail, and restarts: `app_safe` (the extension). `pythonCommand_safe` and
    `pythonSession_safe` are about the Python signer's command line and `connect` session, which left the
    repository in December 2026 (at the tag above).
- **Proved (from the Rust source):** in `formal/device`, of the rule that picks a one-time key, as one tree's state
  machine (`device/src/onetime.rs`). The extension runs this machine (`core-wasm/src/lib.rs`): it reads every use of
  the tree's durable log into `read` and acts on `decide` twice, before it records a use and again, on the uses read
  back, before it signs; that use is tested, not proved:
  `OneTime.decide_spec`, `OneTime.read_spec` and `OneTime.new_spec` (the Rust functions, as Aeneas translates them,
  return without a panic what a Lean specification gives; `decide_spec` for a tree of at most 2^39 nonces, as
  `Tree::new` makes); `OneTime.decide_two` (of the records, `decide` reads only the nonce's two); and `OneTime.safe`
  and `OneTime.two_per_nonce` (in a run model of one tree with writes that fail and leave any records, and restarts:
  every key signs at most one digest, and of any three signatures at one nonce two are of one digest). This is about
  one tree, and the nonce and digest a request states. The store, the lock and the order of record and signature
  around the machine stay with `app_safe`, which holds for any key and hash a request names, however the key was
  picked. `KeylogRule.pickSlot_eq` (formal/device) proves that formal/keylog's rule for picking a key (`pickSlot`, the
  rule `Built.oneHash` is about) answers what this machine answers over the same log. `KeylogRule.extension` adds
  that the machine's answers are ones `app_safe`'s steps allow: a record it names is for a key the log holds nothing
  for, and a key it signs with holds that hash in the log. That the extension's code makes those steps, and that the
  record it writes is the one the rule names, is by reading and tests.
- **Proved, joined to the owner's model:** `TxCounts.counted_signed`, `TxCounts.one_per_key` and
  `TxCounts.two_per_nonce` (formal/device). The owner counts a transaction through the key of the slot's tree that
  belongs to its nonce, the index `decide` uses. The one-time scheme's security for the tree's keys, in idealised
  form, is a hypothesis (`Secure`): for a key that gave at most one digest, every signature the verifier accepts is
  of a digest the key gave. `OneTime.safe` gives its premise for a device that runs this machine from the tree just
  made. Then a transaction that counts through the tree was signed by the device at its nonce, with that nonce's
  key, over the transaction's `rest` (in the owner's model, everything it says besides its nonce; for the contract,
  the Safe hash asked); two that count through one key are the same transaction; and of three that count at one
  nonce, two are the same transaction. `Secure` also takes as given that the device alone holds the tree's secrets
  (one log per tree, below); that the device made the tree the owner holds is by reading. This is about the owner's
  model, not the contract's bytes: the WOTS specification does not satisfy `Secure` as stated, so it is not joined
  to `Joint.tx_valid`.
- **Tested:**
  - `app/test/keylog.test.ts`;
  - `signer/tests/test_keylog.py`.
- **Assumed:**
  - one log per tree: no copy, no restored backup, and not the same tree on two devices (claim 4 covers detection);
  - WOTS's one-time property, which is why reuse matters at all (`Secure` is its idealised form);
  - that a repeat of a digest gives the identical signature (`core/src/wots.rs` derives the randomizer from the seed,
    the key's index, the message and a counter: by reading).
- **Not covered:**
  - the mapping from each signer's code to the model, which is by reading;
  - faults that change records already written;
  - a fault while signing.
- **Under AdminOwner:** the one-time keys are the extension's browser devices. The board holds none: it is an admin
  device (claim 6). The extension runs `onetime.rs` (above) and `stateless.rs`, for its device key's budget of
  stateless signatures (`formal/device/README.md`, "A device key's rules"). A board that also held a device key would
  run the same two; no firmware does yet.

### 3. A signer signs only what it showed and computed itself

A device signs the hash it computed from fields it showed, never a hash it was handed. (`SECURITY.md`: "the
signer signing something it didn't show or didn't compute itself".)

- **Tested:**
  - **The extension:** the core signs a transaction's fields, not a hash. It computes Safe's hash itself and signs
    only if the durable key log holds a use for that hash (`app/src/lib/keylog.ts`; the hash against
    `core/tests/vectors/safe.json`). The screens are run end to end in `app/e2e/` (`admin-sign.spec.ts`,
    `extension-dapp.spec.ts`, `admin-solo.spec.ts`).
  - **The phone and the board as admin devices:** they show the owner, the operation's number, what it does, and the
    five-word check code of a slot's new key. Tests: `android/rust/src/lib.rs`, the Kotlin tests in
    `android/app/src/test/`, `hardware/board-signer/logic/tests/admin.rs` (`the_pages_of_each_operation`),
    `flows.rs`, `app/test/board.test.ts` and QEMU (`hardware/board-signer/README.md`, "What was verified, and how"). The
    digests match the contract's and the proof's (`core/tests/vectors/admin_owner.json`, claim 1).
- **Not covered:**
  - nothing here is proved;
  - whether a screen shows enough to judge a call: where the bundled ERC-7730 registry describes a contract on the
    chain, the extension's screens show its description (`app/src/lib/erc7730.ts`; the board and the phone show
    none), but nothing checks that the contract does what the description says; a call the app's own decoder leaves
    raw and the registry doesn't describe shows its target, value and selector, with the selector's name where a
    bundled list or, once switched on, 4byte.directory has one (a guess, `app/src/lib/selectors.ts`);
  - what a dapp asks for, beyond the fields signed.

### 4. A lost, copied or rolled-back device doesn't reuse a key or undo a removal

(`SECURITY.md`: "a lost, copied or rolled-back device undoing a restore or reusing a key".)

- **Proved (model), for a lost device:** the admin key empties its slot, and everything signed under the slot's
  setting stops counting.
  - `tx_of_left_setting`: no transaction counts through a tree whose setting the slot no longer holds;
  - `left_setting_never_returns`: a setting that left a slot never comes back;
  - `reset_ends_devices`: an update with reset ends every device.

  `OwnerEvm.refines` ties the bytes to these steps under claim 1's assumptions. Tested in `AdminOwner.t.sol`:
  `test_tx_slotSetAgain` and `test_message_slotSetAgain`.
- **Tested, for a copied or restored browser:** before every one-time signature, the extension's stale-log check
  (`app/src/lib/stale.ts`) looks in the relayer's queue, on Safe's Transaction Service when it answers, and on the
  chain (a scan of the Safe's executions) for signatures by its tree that its log lacks. The extension gives a
  signature out only once the relayer's queue has recorded it (`app/src/lib/queues.ts`, #47). Tests:
  `app/test/stale.test.ts`, `app/test/queues.test.ts`, `app/e2e/admin-queues.spec.ts`. Its header lists what it
  can't see: signatures never posted, an execution that reverted and never reached the relayer, a copy that signs
  after the check, a queue that withholds data.
- **Checked (bounded search),** in `formal/system` (`SysModel/Tx.lean`): the paired browser's one-time keys over two
  nonces, with crashes, rollbacks, a copied profile, and requests that the relayer refuses or that are lost on their
  way. Each signature is a run of the one-time rules' run model (`pick_runs`). The property: no key's signatures of
  two hashes have both left the browser. It holds to the bound after a rollback when every request that left was kept
  by the relayer or Safe's service, and when nobody reads a request that wasn't kept. It breaks, in six steps, after a
  rollback when a request the relayer refused, or one lost on its way, was read by someone: the relayer's operator,
  or whoever recorded the connection and can read it later. It breaks in five steps for a copied profile. Without
  the stale-log check it breaks too, as it should.
- **Reading:** a tree's secrets come from a random salt kept only in that device's log. A device that lost its log
  can't remake its trees, and must enrol new ones.
- **Not covered:**
  - a request that left the browser and that the relayer didn't record, refused or lost on its way, followed by a
    rollback or by signing from a copy: the stale-log check can't see it, and whoever read the request holds two
    signatures of one key once the browser signs another hash with it (the bounded search above);
  - a chain that hasn't applied the removal yet: an admin operation counts on a chain only once it is applied there
    (`formal/owner/README.md`, "A chain can be behind"; [#17](https://github.com/winterlock-eth/winterlock/issues/17)).

### 5. Only the admin key changes keys, and each admin operation applies once on a chain

- **Proved (model):** in `formal/owner`:
  - `keys_change_only_by_admin`: only an admin operation, signed by the current admin key for the next number,
    changes the admin key, the counter or a slot;
  - `new_admin_key_signed`: an update to a new admin key carries that key's signature too;
  - `slot_changes_as_expected`: a slot changes only through a set of that slot whose signed operation names the key
    the slot held (none, when it was empty), or through a reset update. A set that finds something else in the
    slot uses its number and changes nothing else;
  - `counter_admin` and `Steps.counter_le`: each operation raises the counter by exactly one, and it never falls;
  - `enrol_keeps_keys`: an enrolment, the only call a device's key signs, changes no key;
  - `steps_ops` and `applyAll_slot` (`Owner/History.lean`): on the admin key, the counter and the slots, a state the
    model reaches is some admin operations applied in order, each signed in turn; a key a slot holds was named by
    the set of that slot whose number the slot's setting records.
- **Proved (bytecode):** `OwnerEvm.refines`: every call of `setSlot`, `update` or `enroll` that succeeds is one step
  of the model, under claim 1's assumptions and forks; `setSlot_refines`, `update_refines` and `enroll_refines`: it
  is the step for the operation or tree its arguments name (`setOp`, `updateOp`, `enrolOf`).
- **Proved (bytecode), joined:** in `formal/joint`, under claim 1's assumptions and forks:
  - `Joint.admin_valid`: a successful call that changes the admin key, the counter or a slot, as read from storage,
    applied an admin operation to the state it started in, and if the stored admin key names the proved key
    verifier, a signature of that operation, for this owner and at the counter's next number, exists that the
    leanSphincs-f specification accepts for the key; for an update to another key that names it, one exists for
    that key too;
  - `Joint.keys_valid`: with `tx_valid`'s premise on the owner's history (claim 1), the admin key, counter and slots
    read from storage are what some admin operations give from a new owner with the first admin key. The operation
    numbered `j + 1` was signed in this way by the admin key the first `j` leave, the first admin key for the first;
    a key a slot holds was named by the set of that slot whose number the slot's setting records. A chain through a
    key that names another verifier stops at that key.
- **Tested:** `AdminOwner.t.sol`: `test_setSlot_refused`, `test_setSlot_number`, `test_setSlot_expected`,
  `test_update_newKeySigns`, `test_update_number`, `test_counterStops` and `test_adminSignatureOnEveryChain`.

### 6. The admin key signs one operation per number, so every chain applies the same operations

Admin operations name no chain, so one signature applies wherever the owner exists. If the admin key signed two
different operations under one number, two chains could apply different ones and then hold different keys. An
update to a key held elsewhere is signed twice, by the current admin key and by the new key's device as the new key
(issues [#12](https://github.com/winterlock-eth/winterlock/issues/12) and
[#13](https://github.com/winterlock-eth/winterlock/issues/13)); for that device it is one more operation under the
owner's number.

The extension plans an operation only under the first number without an answered operation in its list, and the
admin key that signs it is the one the operations below that number leave: number and signer come from one walk
(`app/src/lib/admin-chain.ts`). An unanswered request under that number is replaced by the next operation planned
there. A hand-in sends an answer only once `markCarried` (`app/src/lib/db.ts`) has marked its record carried, and
a carried record never changes; an answered record no hand-in carried loses its answer (`dropAnswer`) when the
owner state it was planned on is gone. A board signs one operation per number from its own log: when it refuses
the replacement, the extension asks it again for the requests its list replaced under that number. The phone
keeps a log of what it signed by the board's rules (`device/src/admin.rs`, through `verdict` and `log_records` in
`android/rust/src/lib.rs`), for one admin key and the new words it moves to: it refuses another request under a
number its key signed for and shows that answer again, and it signs for one owner. An answer the extension
never asked for is shown on the owner as it is now below its number (`effectOn`, `basisBelow`), and kept, with
that owner state as what it was planned on, only once the member confirms it.

- **Proved (model):**
  - `admin_any_chain`, `replay` and `replay_new_chain` (`formal/owner`): one history of operations replays on any
    chain with the same result;
  - in `formal/keylog/Keylog/Admin.lean`: `carried_one` (the extension marks at most one operation per owner and
    number carried, and its hand-ins carry only those, across tabs, failed writes and restarts), `kept_one` (so the
    browser's admin key, whose signatures leave only in hand-ins of records the list marked carried, gives out at
    most one per number) and `board_admin` (the board, as an admin device, signs at most one operation per
    number, whatever it is asked, as the new key too). `carried_one` covers only what the browser hands on;
  - in `formal/device`, of the admin device's rules (`device/src/admin.rs`), which the board and the phone both run:
    `decide_spec`, `read_spec` and `new_spec` (the Rust functions, as Aeneas translates them, return without a panic
    what a Lean specification of the rules gives; `read_spec` for a state whose two lists are shorter than
    `usize::MAX`), and `safe` (in a run model of the device's loop over that specification, from a device just set
    up, with writes that fail and leave any records, restarts, new words, moves to them, their halves signed one at
    a time, finished or abandoned: every key signs at most one digest per number, and every signature is for one
    owner; no step assumes the new words' key is new to the device). `write_reads` and `writes_end`: a record the
    rules name reads in, and one request names at most two. This is about digests and the number a request states;
    that the board and the phone compute the digest from the request's owner, number and operation (`device_ask` in
    `core/src/admin.rs`), and that each runs its loop as the model does, is tested, not proved. `board_admin` states
    the same of formal/keylog's model of the board; no proof links the two models;
  - joined to the owner's model, in `formal/device` (`Device/AdminChains.lean`). `AdminChains.agree` has three
    hypotheses about a set of keys: every admin signature a verifier accepts for one of them was given by the key's
    holder, the holders move the admin key only to keys of the set, and they give at most one operation per key and
    number. Under them, two runs of one owner on two chains, from one first admin key of the set (or from any two
    states with the same keys and an admin key of the set), hold the same admin key and slots at the same counter.
    `AdminChains.devices_agree`: for devices running these rules, each from a device just set up, the third
    hypothesis follows from `Device.safe` when each key's signatures leave one device. The other two, and one device
    a key, are hypotheses, not proved. Both theorems are about the owner's model. A browser's admin key is not one
    of the devices: for an owner whose first admin key a browser holds or held, `devices_agree` covers only what
    follows a number at which two chains hold the same keys with a device's key as the admin key;
  - in `formal/keylog/Keylog/Phone.lean`, of the phone's log file: `File.reads` (with the rename taken as atomic and
    a returned sync as durable, the phone's start finds every line whose answer it showed, and only lines written
    whole); `File.exact`, `File.truncated`, `File.removed` and `File.flip` (a log file reads only if it is exactly
    the text of a list of lines in the phone's format: cut short, a line taken out or one changed byte reads as
    damaged, unless two line bodies share a keccak-256); `File.marked_has_log` and `File.deleted` (with the marker,
    a missing log reads as damaged) and `File.damaged_stays` (a damaged log stays damaged: the phone writes nothing
    over it). The format's properties are assumptions read from the code;
  - `board_admin` is `board_safe` (`Keylog/Run.lean`: requests that overlap, writes that fail, and restarts) for
    admin numbers. The run model takes the board's restart as reading back what was written; `Flash.restart_finds`
    proves that of the board's flash log, in a model of its scan, for a board that writes nothing after a failed
    write until it restarts (`Keylog/Flash.lean`).
- **Checked (bounded search),** in `formal/system`: two browsers pairing their keys through the phone or the board
  that holds the admin key, and the moves of the admin key. The search covers crashes, a second relayer, RPC nodes
  that lag or lie, a compromised browser, someone filming the phone, hand-ins lost on their way after someone
  recorded them, a second chain, and devices set up again from their words. In the model the phone and the board
  sign only through `machine` (by reading `signerSteps`); `machine_runs` proves each such signing is a run of
  `formal/device`'s run model. Results, up to the bound:
  - every operation applied is one the member meant, and no device key is replaced, in every row;
  - where the admin words are in two places (a browser set up again from them; below) and a hand-in is lost after
    someone recorded it, two chains can apply different operations under one number, a key can land in two slots,
    and a browser can hand on two operations under one number. In every other row none of the three happens,
    except that a device key can end up in two slots after a compromised browser's request or an RPC node that lies
    about the slots; taking that key out later needs both slots emptied
    ([#67](https://github.com/winterlock-eth/winterlock/issues/67));
  - honest steps alone finish every pairing and move, except in these cases:
    - a board signed under a number for a browser that then never hands the answer in. The board doesn't give the
      answer back (the phone does), so the other browsers can't use that number;
    - a phone or board set up again from the admin words serves no owner until the relearn step. With it (the
      `--relearn` rows), the reset rows settle. But a phone set up again while browsers still hold operations it
      signed can sign another operation under one of their numbers (the gap of a phone whose data was cleared,
      below), and then some states settle neither way (`--relearn --setup-again=2 after-move-phone`);
    - a device that holds words the admin key needs is erased (the admin device itself, or the new device in a move
      to its key) and isn't set up again from those words. Where the words were kept, setting the device up again
      lets every state settle; signing for the owner then needs the relearn step;
    - a move to another device's key, when the new device is erased before the move applies and its words were not
      kept. Once the admin device has signed its half, the browser can join the halves, and handing that update in
      would make the admin key one nobody holds. The extension's "give this move up" works only before the browser
      holds the admin device's half; before the admin device signs, the extension asks the member to go on only if
      the new device still holds its key or its words are written down (`app/src/screens/admin-move.tsx`). After
      the member gives the move up, the admin device stays on its signed half until it is set up again from its
      words.
- **Tested:**
  - `app/test/admin-ops.test.ts`, and `app/test/board-gap.test.ts` and `app/e2e/admin-board.spec.ts` (the board
    refuses a replaced request's number and signs the earlier request again);
  - the phone's log: `android/rust/src/lib.rs` (`the_log_is_one_admin_keys_run_of_the_rules`,
    `a_move_to_new_words_opened_or_abandoned`, `an_adoption_as_the_new_key`,
    `the_file_reads_as_written_and_the_rules_take_it`), `android/app/src/test` (`BindingsTest`, its file and a
    move), `app/e2e/admin-move.spec.ts` (a move on the phone's stand-in, its list emptied first), and
    `app/e2e/admin-ops.spec.ts` with the phone's stand-in keeping its log (refused under a number it signed, that
    answer shown again, confirmed and handed in by a browser that never asked for it);
  - `hardware/board-signer/logic/tests/admin.rs` (`it_signs_the_phones_answer_and_one_operation_per_number`,
    `a_board_becomes_another_owners_admin_key`, `what_a_board_refuses_as_the_new_key`, and from level 6
    `a_board_moves_to_new_words_it_makes` and `a_move_declined_or_abandoned`), the device's rules
    (`device/src/admin.rs`'s tests) and their use in `core/src/admin.rs` (`whom_a_device_serves`): a board serves
    one owner for the life of its setup, and takes another only with an empty log;
  - an update as the new key, joined and applied on anvil, from the virtual board and a second browser key, and from
    the phone's stand-in and the firmware in QEMU when those are built: `app/test/board-new-key.test.ts`;
  - the board's power-cut sweeps in `hardware/board-signer/logic/tests/power_cut.rs`:
    `an_admin_number_never_signs_two_operations`, `an_adoption_survives_a_cut_anywhere` and
    `a_move_survives_a_cut_anywhere` (a cut at every flash operation),
    `a_write_that_does_not_stick_signs_nothing` and `a_write_that_fails_stops_the_log_until_a_restart` (a write that
    fails with the power on: the fix in GHSA-hjvr-3764-ppgv);
  - QEMU (`hardware/board-signer/README.md`, "What was verified, and how").
- **Not covered:**
  - a move to another device's key whose new device is erased, its words not kept, after the admin device signed its
    half: the browser can still join the halves and make the admin key one nobody holds (the bounded search above).
    Warnings guard it, no rule does;
  - a board that signed under a number for a browser that never hands the answer in. The board doesn't show that
    answer again, so another browser can't use the number until that browser hands it in (the extension says so);
    the phone shows its answer again ("What this phone signed");
  - the board's use of its rules: that its store reads every admin record through them and writes only the records
    they name, and that the board signs only when they say so, the digest they compared, is read and tested
    (`tests/admin.rs`, `power_cut.rs`), not proved. Nor are the translation from Rust (Charon, Aeneas; the sources'
    SHA-256 is checked against the one recorded at translation) and the compiler. The same holds for the board's
    move to new words (its records PENDING, MOVE, SWITCH and ABANDON, and both halves): read and tested, not proved;
  - a phone whose app data was cleared, or that was installed again, or a second phone with the same words: it
    starts with an empty log, as a recovered board does. Clearing the data is also the way out the phone names for a
    damaged log, so it carries that gap (two operations under one number if one of the phone's answers had not
    reached the relayer). The recommended first signature after clearing, as for a board recovered from its words,
    is the move of the admin key to new words, which limits that to the move's own number without closing it
    (`app/src/screens/admin-move.tsx`: the phone or a second board holds the new words; from protocol level 6 a board
    can also make new words for its own move);
  - the phone's storage: the log's write (the whole new log synced, renamed over it, the folder synced) is taken as
    atomic and durable; an older whole log put back reads as written; a log file that went missing reads as damaged
    once the marker is there (written after the empty log, before the first signature), but someone who removes both
    gets an empty log; not tested on a
    phone. The log's file format and write are modelled in `formal/keylog/Keylog/Phone.lean`;
  - the admin words are to be kept in one place: one browser profile, one phone or one board. Two places holding
    them (the same words typed into a second browser, a browser set up from the phone's or board's words, or a
    copied or restored browser profile) can sign two operations under one number; nothing on chain stops that
    (`two_unsafe`: two stores that don't share their list each hand on their own operation under one number). The
    same words in two browsers is not supported: moving words into a browser asks the member to confirm they are
    nowhere else (`app/src/screens/setup.tsx`), and the extension can't check it. Since
    [#28](https://github.com/winterlock-eth/winterlock/issues/28) a browser reads the relayer's list of the owner's
    operations first (`app/e2e/admin-ops.spec.ts`); that covers only operations that reached the relayer;
  - the phone's half as the new key when the admin key moves to the phone (`app/src/screens/admin-move.tsx`,
    [#14](https://github.com/winterlock-eth/winterlock/issues/14)): the phone logs its half under its own key, but
    `kept_one` does not cover it. The browser's admin key signs the update only after `putOp`, and until the phone's
    key is the admin key, its half counts only together with the current admin key's half on the same update;
  - a browser the words were moved into starts with an empty list for them, as a phone whose data was cleared; its
    admin screen recommends the move of the admin key to a phone or board as the next step;
  - a recovered board, or another device with the same words, starts without the board's record: a second place
    for the words, as above, with the same advice as for a phone whose data was cleared (the move to new words
    first);
  - a board whose flash is copied or rolled back;
  - the real chip's flash (the board's flash was tested in QEMU and as a simulated NOR flash);
  - the seeds a board keeps. The board keeps every seed until it is erased: its current one and, once it makes new
    words itself, the seed of every key it moved away from and of every set of new words it made and didn't move to.
    Reading the flash needs no PIN
    (docs/notes/signer-app.md, "No secure element"), so whoever reads it gets them all. An earlier admin key is still
    the owner's admin key on every chain that has not applied the move away from it, and that includes a chain where
    the owner is made later: there its holder can sign another operation under a number the chain has not used. So
    erase a board before it leaves your hands, and once the admin key has moved off it and the move has applied.
  - erasing the board is not in the model. Its power-cut sweeps check that an erase cut at any flash operation leaves
    nothing of the earlier log (`an_erase_finishes_or_never_started`, `the_third_wrong_pin_erases_even_if_cut`;
    the fix for [#19](https://github.com/winterlock-eth/winterlock/issues/19)).

### 7. A correctly signed call works

- **Proved (bytecode), for the verifiers, from Shanghai on:**
  - `WotsEvm.succeeds`: every call that passes the one-time verifier's input checks with enough gas runs to the
    end, using exactly 49,843 + 261·L gas inside the verifier for L levels of Merkle path;
  - `LsfEvm.succeeds`: every call the key verifier's specification accepts, with no ETH and enough gas, succeeds,
    using exactly 96,703 gas inside the verifier.
- **Proved (bytecode), for the owner, on Prague, Osaka, BPO1 and BPO2:** a call that passes the code's checks
  succeeds with enough gas, and every execution of it ends in that same result. The checks are stricter than the
  model's: a tree's height is at most 40, its first nonce below 2³² and its root's low 8 bytes zero, and the counter
  stops at 2²⁴ − 1. The theorems: `setSlot_succeeds`, `update_succeeds`,
  `enroll_succeeds`, and for `isValidSignature`, in both forms, `query_message_succeeds`, `query_approved_succeeds`
  and `query_tx_succeeds` (`formal/owner-evm`, "A correctly signed call succeeds"). The gas that suffices is a fixed
  part between 35,000 and 205,000, plus what copying the signatures costs, plus the gas each called contract uses and
  1/63 of it.
  The assumption: each called contract (a verifier, or the Safe for an on-chain approval), called with no ETH as a
  STATICCALL calls, answers as expected and uses exactly that gas (`Runs`). Deriving that from `WotsEvm.succeeds`
  and `LsfEvm.succeeds` is not done yet (#48). The call carries no ETH, and
  `setSlot`, `update` and `enroll` are not static calls.
- **Tested:**
  - `AdminOwner.t.sol` (`test_example`);
  - after a freeze of elliptic-curve signatures (winterlock.eth/freeze): `test_freeze` in
    `contracts/test/integration/SafeAdminOwner.t.sol`, on Safe v1.4.1 and v1.5.0. With `ecRecover` returning nothing,
    transfers signed by a device's tree, an admin operation that sets a slot, the new device's enrolment and transfer,
    and an ERC-1271 message still go through. The test sends its transactions from an ordinary account, which a real
    freeze would refuse (see "What nothing covers yet");
  - dapps' checks of a device's message signature: `contracts/test/integration/SafeAdminOwnerMessages.t.sol`, on Safe
    v1.4.1 and v1.5.0 with the real verifiers. Sign-in with Ethereum and Permit2 accept it (`test_signIn`,
    `test_permit2_signatureTransfer`, `test_permit2_allowance`), and still do after a freeze
    (`test_afterTheFreeze`); so does a dapp's check of an on-chain approval through SignMessageLib
    (`test_onChainApproval`). OpenZeppelin's ERC20Permit refuses it, as it refuses any Safe: it takes only ECDSA
    signatures (`test_erc20Permit_refused`);
  - live runs on Sepolia: `app/e2e/admin-owner-live.spec.ts`, `admin-solo-live.spec.ts`, and the relayer's own
    Sepolia test in its repository.

### 8. The code on chain is the code proved

- **Proved:** each bytecode proof is about the bytes in one file, whose SHA-256 is in the proof's `scripts/lift.sh`:
  - `formal/wots/test/WotsVerifierD6.runtime.hex`;
  - `formal/lsf/LeanSphincsFVerifier.runtime.hex`;
  - `formal/owner-evm/AdminOwner.runtime.hex`.
- **Checked by `./check-proofs.py`,** which CI runs on every push to main that changes what it checks
  (`.github/workflows/check-proofs.yml`), for each of the three:
  - the hex file has the SHA-256 that `scripts/lift.sh` pins;
  - the proof's certificate, the bytes Lean checks, holds exactly the hex file's bytes;
  - the source compiles to those bytes with the repository's settings;
  - `eth_getCode` at the Sepolia address returns them.
- **Tested:** `test_runtimeIsTheLiftedBytes` in `AdminOwner.t.sol`, `LeanSphincsFVerifier.t.sol` and
  `WotsVerifierD6.t.sol` checks that the source compiles to those bytes.
- **Not covered:** the proxy's code, and its creation code (`AdminOwner.t.sol`: `test_deployment` and
  `test_addressVector`).

### 9. The relayer can delay or refuse a transaction, not change it

The relayer sends Safe transactions and is paid by Safe's gas refund.

- **Reading:** the owners sign all of a Safe transaction's fields, including its five refund fields, and Safe's
  `execTransaction` checks those signatures (Safe's contracts, outside this project). So the relayer can't change the
  transaction or take more than the refund signed.
- **Tested:** in the relayer's own repository, private for now: its tests of the terms, the quotes and sending, on a
  fork of Sepolia and on Sepolia.
- **Not covered:** availability. A relayer that is down or refuses leaves a Safe without hash-based owners unable
  to send until another relayer, or anyone, hands the signed transaction in.

## What nothing covers yet

| Gap | Where |
|---|---|
| The verifiers' liveness theorems are not joined to the owner's: `Runs` is an assumption | claim 7; [#48](https://github.com/winterlock-eth/winterlock/issues/48) |
| A key that names a verifier other than the proved one: nothing is proved of what it signs, and a chain of keys through it stops there | claims 1 and 5 |
| Amsterdam: the owner's proof covers Prague to BPO2, and Sepolia runs Amsterdam | waits for Blanc to cover Amsterdam |
| The ERC-1167 proxy and its creation code: tested, not proved | `AdminOwner.t.sol` |
| Calls over time: the owner's theorem is about one call | `formal/owner-evm/README.md`, "What is not proved" |
| One admin operation per number when the admin words are in two places (not supported: the extension asks, it can't check) | claim 6 |
| The key log's mapping from code to model is by reading; one log per tree | `formal/keylog/README.md`, "What is not proved" |
| Erasing the board: tested, not in the model | claim 6 |
| A board keeps every seed until it is erased, readable without a PIN; an earlier admin key still counts on every chain that hasn't applied the move away from it | claim 6 |
| The board's admin rules are proved from their Rust source as translated; the board's use of them, the translation and the compiler are not | claim 6; `formal/device/README.md`, "What is not proved" |
| The phone's half as the new key, shown before the list holds the update | claim 6 |
| What the screens show is tested, not proved | claim 3 |
| A device key's signature budget is kept by tested code, not by proof: the extension counts its device key's enrolments and Safe messages with the budget machine (`Stateless.safe` is about the machine, not about the extension's use of it). The budget of 20,000 is leanSphincs-f's rated number, from outside the proof. Signatures a device key gave before this version are not in its count, and the admin key's signatures are not counted against a budget ([#42](https://github.com/winterlock-eth/winterlock/issues/42)) | `formal/device/README.md`, "A device key's rules" |
| That Jaune's EVM matches the Ethereum clients: not proved; measured gas agrees with both proved figures | |
| The security of WOTS, leanSphincs-f and keccak256: outside these proofs | |
| The earlier verifiers: tested, no proofs | |
| The system model is a bounded search of a model written from the code by reading; the board's own move to new words is not in it, and the relearn step is modelled from its design, not from the extension's code | `formal/system/README.md` |
| Sending after a freeze: the relayer and the gas accounts are elliptic-curve accounts, whose transactions a freeze refuses | needs a post-quantum sending account (EIP-8141 frame transactions) |

## Known issues

Already found:
- Two advisories, both fixed: [GHSA-vj3m-6qrh-548w](https://github.com/winterlock-eth/winterlock/security/advisories/GHSA-vj3m-6qrh-548w)
  (the Python signer's `connect` session after a failed write) and
  [GHSA-hjvr-3764-ppgv](https://github.com/winterlock-eth/winterlock/security/advisories/GHSA-hjvr-3764-ppgv) (the
  board's flash log after a failed write). The board's fix ships in board firmware 0.3.0 (board-v0.3.0).
- Fixed: [#19](https://github.com/winterlock-eth/winterlock/issues/19) (an erase cut after its first sector left the
  earlier log readable), main 64b140c; ships in board firmware 0.3.0 (board-v0.3.0).
- Open: [#67](https://github.com/winterlock-eth/winterlock/issues/67): a compromised browser, or an RPC node that
  lies about the owner's slots, can get the admin device to put one of the member's device keys into a second slot.
  In the search, up to its bound, no key the member didn't mean gets in and none is replaced; a slot is used up, and
  taking that key out later needs both slots emptied (claim 6).
- Narrowed, not closed: [#28](https://github.com/winterlock-eth/winterlock/issues/28) (two browsers, one admin key;
  claim 6, "Not covered"), main a1b450a.
- Fixed: [#27](https://github.com/winterlock-eth/winterlock/issues/27) (going back during pairing left an operation
  that was never answered, and joining stopped there), main ff46c91.
- The owner doesn't check that the address an on-chain approval names is a Safe: it asks that address's
  `signedMessages(hash)` and takes any answer of 32 bytes that are not zero. The SHA-256 and RIPEMD-160 precompiles
  (addresses 2 and 3) give such an answer for practically every input, so the owner answers "valid", with no
  signature, for Safe's message hash of any message with address 2 as the Safe. A Safe never asks about such a hash:
  Safe's hash names the Safe's own address. It matters only to a contract that asks the owner about a hash that
  someone else picks.
- The one-time verifier's notes in `formal/wots/README.md`:
  - bits 24..31 of the parameter word are not read;
  - there is no bound on the path length (AdminOwner caps it at 40);
  - the SHA-256 path doesn't check whether the precompile call succeeded.

## Checking it

- **The proofs, the bytes and the deployed code:** `./check-proofs.py` builds each project under `formal/`, checks
  that its main theorems use Lean's three standard axioms at most (no `sorry`), runs the owner's vector check, runs
  both specifications on generated cases (the Rust core's for the key verifier, through both its contracts too;
  the Python signer's and the earlier deployed verifier's for the one-time verifier), and checks the bytes and the
  code on Sepolia (claim 8). For `formal/system` it runs one small search and checks that `RESULTS.md` was made from
  the model's Lean files and those they import, as they are (one SHA-256; no row is run again);
  `formal/system/results.py` runs the whole table (about an hour). It prints a pass or a fail for each check; CI runs
  it on every push to main that changes what it checks. Each folder's README under `formal/` says how to build that
  project alone.
- **The tests:**
  - `forge test` in `contracts/`;
  - `cargo test` for `core/`, `device/` and `hardware/board-signer/logic/`;
  - `npm test` in `app/` and `exposure/` (the relayer's in its own repository);
  - `python -m unittest` in `signer/` (`signer/README.md`).

  CI runs them on every push and pull request, each when a file it reads changes (`.github/workflows/tests.yml`),
  and `docs/check-claims.py` every time, which checks that every file, theorem and test this page cites exists. Not
  in CI: the Android app (`android/`) and the core's build for the ESP32 (`core/check.sh`).
