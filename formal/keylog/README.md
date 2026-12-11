# The key log, in Lean

A one-time (WOTS) key must sign one hash. If it signs two, anyone holding both signatures can sign a third message
with it, and the owner contract can't tell that signature from the owner's. The contract can't prevent this, since
it only sees signatures, not keys; the signers' key log has to. This folder models the key log's rules and the
three ways the signers keep them (the board, the app, the Python signer), and proves what keeps a key to one hash,
and what keeps the admin key to one operation per number. The board holds no one-time keys: it is an admin device,
and its log holds admin operations' numbers.
Core Lean only, no Mathlib.

## What is proved

**The rules** (`Keylog/Rules.lean`). They are `core/src/keylog.rs` (`pick_slot`, `record_sign`, `record`), which the
app runs, and `signer/winterlock_signer/keylog.py` has the same rules under the same names.
- `Built.oneHash`: a log built by the rules never holds two hashes for one key.
- `Built.twoVersions`: at one nonce of one tree, it holds at most two hashes (slot 0, then slot 1, never a third).
- `recordSign_ok`: what `recordSign` returns is in the log it returns, and was either there already with the same
  hash or appended to a log with no record of the key. `recordSign_reused`, `record_thirdVersion` and
  `record_again` are the refusals and the same hash signed again.
- `Vectors.vectors_pass`: the model gives every outcome and every final log of `core/tests/vectors/keylog.json`
  (4 scenarios, 26 steps), which the Python signer's key log wrote (`signer/tools/core_vectors.py`) and the Rust
  core runs (`core/tests/python_vectors.rs`, `keylog_scenarios`). The app runs the core's rules through core-wasm,
  but not this file.
  `Keylog/Vectors.lean` is written from that file by `gen/vectors.py`.

**Requests that overlap, writes that fail, crashes** (`Keylog/Run.lean`). This part is about any names and values:
a one-time key and the hash it signs, or an admin operation's number and its digest (`formal/owner` assumes the
admin key signs one operation per number; the board's `record_admin_op` keeps that). A request checks the log,
appends its record durably, then lets its signature go. Between those steps other requests can run, a write can
fail, and the power can go. A failed write may still leave records in storage: the record it was writing, whole,
if it was the `fsync` that failed after the write, or a torn record that reads back as anything. A restart reads
storage again, and a torn write may have left records there too. Storage is never rolled back. `Safe` means no name
goes out with two values. Each of these is enough:
- `safe_of_readBack`: the signer reads storage back after its write and signs only if storage holds this value for
  the name;
- `safe_of_storage_ifAbsent`: it checks storage, and storage refuses a second record for a name;
- `safe_of_exclusive`: it takes one request at a time, and checks storage, or checks memory but stops at a failed
  write;
- `safe_of_refuses`: it checks memory, takes one request at a time or has its memory refuse a second record, and
  signs nothing once it finds a log holding two records of one name.

And these go wrong:
- `unsafe_overlapping`: requests that overlap, with no lock, no store refusal and no read-back, can both find a key
  free and both sign;
- `unsafe_memory_firstWins`: a signer that checks memory, goes on after a failed write and takes the first of two
  records when it opens a log can sign two values for one name. A write fails but leaves its record behind. Memory
  doesn't hold that record, so the next request appends and signs another value for the name. After a restart the
  failed write's record is the first one, and its value is signed too.

Applied to the signers, as their code reads (this mapping is from reading the code, not proved). The Python signer's
command line and `connect` session left the repository in December 2026 with the earlier owners; the two Python rows
are about their code at the tag [pre-cleanup-2026-12](https://github.com/winterlock-eth/winterlock/tree/pre-cleanup-2026-12/signer).
`keylog.py` stays, as the reference the vector tools use.

| signer | what it does | result |
|---|---|---|
| the board (`board`), for admin numbers | one request at a time; checks memory; `record_admin_op` refuses a number in memory; a log with a number recorded twice leaves it `Damaged`, and it signs nothing | `board_safe` |
| the app (`app`) | a Web Lock; checks IndexedDB every time; `add` refuses a second use of a key; reads the uses back before the core signs | `app_safe`, and safe without any one of the three |
| a Python command (`pythonCommand`) | a file lock; checks the records it read at start; refuses a log with a key recorded twice; a failed write ends the command | `pythonCommand_safe` |
| `connect`'s session (`pythonSession`) | as a command, but `serve` answers a failed request and goes on; after a failed write its key log records nothing more until it is opened again | `pythonSession_safe` |

**Fixed on 2026-12-09.** Before, `connect`'s session went on recording after a failed write, and the Python key log
took a key's first record when it opened a log (`pythonSessionBefore`). `pythonSessionBefore_unsafe` is a run of the
model, and it matched the code: an `fsync` that fails after its line reached the file leaves the record out of the
session's memory, the session signs another hash with that key, and after a restart the first record wins, so the
failed hash is signed too. Each of the two changes alone makes it safe (`pythonSessionBefore_refuses_safe`,
`pythonSessionBefore_failStops_safe`); the signer now has both.

**The board's flash log** (`Keylog/Flash.lean`). The run model takes a completed write as durable: a restart reads
everything written, plus whatever failed writes left (`log ++ junk`). On the board the log is an append-only area of
NOR flash (`hardware/board-signer/logic/src/store/log.rs`) read back by a scan at each start. The model has the scan
word by word, as `Log::scan` does it (two blank words end the log; an invalid header is skipped a word at a time; a
valid one with a bad checksum is skipped by its length), for any checksum function. An append that completes leaves
its record exactly (`Log::append` reads it all back); one that fails, or a power cut during one, may leave anything at
or after the append position, and nothing before it changes.
- `restart_finds`: a board that writes nothing after a failed append until the next start finds, at every start,
  what its last start found, then every record appended since, in order, then whatever the failed write left: the
  run model's restart. The proof follows the scan through what was found before: a record written at the append
  position can't turn the header before it valid, since a valid header's second word carries the complement of the
  mark where a record's first word carries the mark.
- `goes_on_loses`: a board that goes on after a failed append can lose a record it completed: the flash ignores a
  header's write, the next record goes after it and reads back, and the next start's scan ends the log at the blank
  header. The board did go on before 2026-12-09; now `Log::append` stops the log after any failure but `Full` (which
  writes nothing) until the next start, and the power-cut tests fail a write with the power on to check it.

**Admin operation numbers** (`Keylog/Admin.lean`). `formal/owner` assumes the admin key signs at most one operation
per number. Here a name is an owner and an operation's number (each owner counts its own), and a value the operation.
There are two roles. The asker keeps the owner's list of operations: the app's `ops` store (`putOp` in
`app/src/lib/db.ts`, one record per owner and number), used by `PairDevice` in `app/src/screens/setup.tsx`, by
`app/src/screens/slots.tsx` and by `app/src/screens/admin-move.tsx`. A screen keeps its request unanswered, shows
it, and keeps the answer with a second `putOp`. It plans the first number past the furthest chain's counter that
has no answered operation in the list (`furthest` in `app/src/lib/admin-chain.ts`), so an unanswered request may be
replaced by another under its number. A hand-in sends an answer only once a `putOp` has marked its record carried;
a carried record never changes, and an answered record no hand-in carried loses its answer when the owner state it
was planned on is gone. The run here is the carried records: the `putOp` that marks a record carried is a check and
an append in one transaction, and what the hand-ins carry is `out`. The admin device signs: the board checks its
own log (`Store::record_admin_op`); the admin key in the browser (`adminSign` in `app/src/core/ops.ts`) keeps
nothing, and what it signs leaves the browser only in a hand-in of a carried record; the phone
(`android/`) keeps nothing, and what it signs leaves on its screen. An update a device signs as the new key (issues
#12 and #13) is the owner's operation under the update's number, like any other: the board records it after an
ADOPT record and serves that owner only from then on (`device_serves` in `core/src/admin.rs`); the phone signs it
as any request. The move screen (`app/src/screens/admin-move.tsx`, #14) asks the device for its half first, and has
the browser's admin key sign the update it keeps: `kept_one` covers the browser key's half.
- `board_admin`: the board signs at most one operation per number, whatever it is asked, as the new key too.
- `carried_one`: the `ops` store marks at most one operation per owner and number carried, and its hand-ins carry
  only those, with any number of tabs at once, failed writes and restarts.
- `kept_one`: so of a device whose signatures leave only in hand-ins of records one such store marked carried, at
  most one operation per number leaves. That is the admin key in the browser, whose seed is in that browser's
  storage. The phone may sign two requests under one number (one that replaced the other, or two browsers'); the
  browser carries one answer.
- `opsBefore_unsafe`: the store before 2026-12-09 let two tabs both find a number free and both keep their own
  operation under it.
- `two_unsafe`: two lists, each kept safely but not shared, keep one number with two operations.

**Fixed on 2026-12-09.** Before, `connect`'s session went on recording after a failed write, and the Python key log
took a key's first record when it opened a log (`pythonSessionBefore`). `pythonSessionBefore_unsafe` is a run of the
model, and it matched the code: an `fsync` that fails after its line reached the file leaves the record out of the
session's memory, the session signs another hash with that key, and after a restart the first record wins, so the
failed hash is signed too. Each of the two changes alone makes it safe (`pythonSessionBefore_refuses_safe`,
`pythonSessionBefore_failStops_safe`); the signer now has both.

**The board's flash log** (`Keylog/Flash.lean`). The run model takes a completed write as durable: a restart reads
everything written, plus whatever failed writes left (`log ++ junk`). On the board the log is an append-only area of
NOR flash (`hardware/board-signer/logic/src/store/log.rs`) read back by a scan at each start. The model has the scan
word by word, as `Log::scan` does it (two blank words end the log; an invalid header is skipped a word at a time; a
valid one with a bad checksum is skipped by its length), for any checksum function. An append that completes leaves
its record exactly (`Log::append` reads it all back); one that fails, or a power cut during one, may leave anything at
or after the append position, and nothing before it changes.
- `restart_finds`: a board that writes nothing after a failed append until the next start finds, at every start,
  what its last start found, then every record appended since, in order, then whatever the failed write left: the
  run model's restart. The proof follows the scan through what was found before: a record written at the append
  position can't turn the header before it valid, since a valid header's second word carries the complement of the
  mark where a record's first word carries the mark.
- `goes_on_loses`: a board that goes on after a failed append can lose a record it completed: the flash ignores a
  header's write, the next record goes after it and reads back, and the next start's scan ends the log at the blank
  header. The board did go on before 2026-12-09; now `Log::append` stops the log after any failure but `Full` (which
  writes nothing) until the next start, and the power-cut tests fail a write with the power on to check it.

**Admin operation numbers** (`Keylog/Admin.lean`). `formal/owner` assumes the admin key signs at most one operation
per number. Here a name is an owner and an operation's number (each owner counts its own), and a value the operation.
There are two roles. The asker keeps the owner's list of operations and shows a request only once the list holds it:
the app's `ops` store (`putOp` in `app/src/lib/db.ts`, called by `PairDevice` in `app/src/screens/setup.tsx`, by
`app/src/screens/slots.tsx` and by `app/src/screens/admin-move.tsx`). Since
version 4 of the app's database it keeps one record per owner and number; records from before version 4 have the
owner `''` and count for every owner, and `putOp` reads both in its one transaction. The admin device signs: the board checks
its own log (`Store::record_admin_op`); the phone (`android/`) and the admin key in the browser (`adminSign` in
`app/src/core/ops.ts`) keep nothing, and sign the request they are shown. An update a device signs as the new key
(issues #12 and #13) is the owner's operation under the update's number, like any other: the board records it after
an ADOPT record and serves that owner only from then on (`device_serves` in `core/src/admin.rs`); the phone and the
browser key sign it as any request. The move screen (`app/src/screens/admin-move.tsx`, #14) asks the device for its
half before the list holds the update, and has the browser's admin key sign only after `putOp`: `shown_one` covers
the browser key's half, not the phone's.
- `board_admin`: the board signs at most one operation per number, whatever it is asked, as the new key too.
- `ops_safe`: the `ops` store shows at most one operation per owner and number, with any number of tabs at once,
  failed writes and restarts.
- `shown_one`: so a device that signs only what one such store has shown signs at most one operation per number.
  That is the admin key in the browser, whose seed is in that browser's storage, and the phone when one browser
  asks it.
- `opsBefore_unsafe`: the store before 2026-12-09 let two tabs both find a number free and both show their own
  operation under it.
- `two_unsafe`: two lists, each kept safely but not shared, show one number with two operations.

**Fixed on 2026-12-09.** `putOp` read the number in one transaction and wrote it with `put` in another, with no lock
(`opsBefore`), so two tabs pairing at once could each keep and show their own operation under one number.
`app/test/admin-ops.test.ts` let 24 overlapping writes through against that code, eight operations under each of three
numbers. `putOp` now reads and writes in one readwrite transaction, refuses another operation under a number it holds,
and keeps an answer already there; `PairDevice` no longer takes another tab's operation for its own. Later the same
day (issue #27, main ff46c91) the store was keyed by owner and number, so that going back during pairing keeps the
same operation. On 2026-12-10 the planning changed to the first open number, so that an unanswered request below
later ones no longer leaves a gap, and `putOp` may replace an unanswered record; what it keeps answered is as before.
On 2026-12-11 an answered record that no hand-in carried may lose its answer once the owner state it was planned on
is gone, so the run became the carried records (`carried_one`, which was `answered_one`).

## What is not proved

- **The mapping.** The table above says how each signer behaves, and `Flash.lean` how `log.rs` scans and appends.
  That is from reading the code, not proved.
- **The erase, and faults behind the append position.** `Flash.lean` has no erase: `Log::wipe`, and `Store::open` on
  a partition whose first sector is blank (it finishes an erase cut short, #19, or formats an empty partition), are
  left to the power-cut tests. And it lets a failed write
  change words at or after the append position only; a fault that changes words written before (a bit that flips in
  an old record) is outside it.
- **One log per key.** A tree's keys are used through one log. A copied log, a backup restored over a newer log, or
  the same tree used from two devices is outside the model. The signers' defence is elsewhere: a tree's secrets come
  from a random salt kept only in its log, so a signer that lost its log can't remake the tree. And the app's
  stale-log check (`app/src/lib/stale.ts`) looks, before each one-time signature, for signatures of the tree that its
  log doesn't record, and signs nothing more if it finds one. Its rule since 2026-12-10 (#47,
  `app/src/lib/queues.ts`): the app gives a signature out only once the relayer's queue has recorded it, and the
  relayer answers a write once it is on disk and drops nothing it recorded (`relayer/src/queue.ts`). So the check
  reads the relayer's queue, Safe's Transaction Service when it answers, and the chain: the queue holds every pending
  signature of a tree made under the rule, and a scan of the Safe's logs finds every execution. A key of an executed
  nonce isn't used again, since the owner ties each one-time key to one nonce and the app signs no nonce below the
  Safe's. A tree made before the rule still needs Safe's service, and the check refuses when the relayer's queue
  doesn't answer. It can't see a copy that signs after the check passed, an execution that reverted and never reached
  the relayer (it leaves no log), or signatures passed outside the queues. None of this is in the model.
- **A key's name is its secret.** The log names a key by chain, Safe, tree root and index. That two names are two
  secrets, and that a signature is a function of the key and the hash (so the same hash signed again shows nothing
  new), are properties of the key derivation and WOTS, not of this model.
- **One list of admin operations per admin key.** `two_unsafe` happens with the app as it is. The same 12 words in
  two browsers (setup's admin key in the browser, "I have words"), or one phone asked by two browsers: if both pair
  before any chain has applied the first pairing, each browser's list is empty and every chain's counter is 0, so
  both ask for number 1, and the admin key signs two different operations under it. A local run of the app's setup
  screens on 2026-12-09 showed it. On one chain only the first applied counts and the other browser can't use its
  slot there; on two chains, slot 1 can hold different keys. Since issue #28 (main a1b450a) a browser reads the
  relayer's list of the owner's operations before it picks a number and hands in each answer at once, and the relayer
  refuses a second operation under a number it holds: two browsers that pair one after the other no longer clash
  (`app/e2e/admin-ops.spec.ts`). Two that ask at nearly the same moment still both get a signature under one number;
  the second is refused by the relayer and pairs again under the next. Only the board, which keeps its own log, is
  outside this.
- **Rollback.** Storage only grows: nothing removes a record except erasing the board or deleting the app's data,
  which also removes the salts the keys come from.

## Check it

```
cd formal/keylog
lake build                      # about 10 s, under 200 MB
lake env lean test/axioms.lean  # each main theorem: propext and Quot.sound at most
python3 gen/vectors.py          # rewrites Keylog/Vectors.lean from core/tests/vectors/keylog.json
```
