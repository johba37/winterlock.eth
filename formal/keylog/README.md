# The key log, in Lean

A one-time (WOTS) key must sign one hash. If it signs two, anyone holding both signatures can sign a third message
with it, and the owner contract can't tell that signature from the owner's. The contract can't prevent this, since
it only sees signatures, not keys; the signers' key log has to. This folder models the key log's rules and the
three ways the signers keep them (the board, the app, the Python signer), and proves what keeps a key to one hash.
Core Lean only, no Mathlib.

## What is proved

**The rules** (`Keylog/Rules.lean`). They are `core/src/keylog.rs` (`pick_slot`, `record_sign`, `record`), which the
board and the app run, and `signer/winterlock_signer/keylog.py` has the same rules under the same names.
- `Built.oneHash`: a log built by the rules never holds two hashes for one key.
- `Built.twoVersions`: at one nonce of one tree, it holds at most two hashes (slot 0, then slot 1, never a third).
- `recordSign_ok`: what `recordSign` returns is in the log it returns, and was either there already with the same
  hash or appended to a log with no record of the key. `recordSign_reused`, `record_thirdVersion` and
  `record_again` are the refusals and the same hash signed again.
- `Vectors.vectors_pass`: the model gives every outcome and every final log of `core/tests/vectors/keylog.json`
  (4 scenarios, 26 steps), the vectors the Python signer, the Rust core and the app run.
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

Applied to the signers, as their code reads (this mapping is from reading the code, not proved):

| signer | what it does | result |
|---|---|---|
| the board (`board`) | one request at a time; checks memory; `append_use` refuses a key in memory; a log with a key recorded twice leaves it `Damaged`, and it signs nothing | `board_safe` |
| the app (`app`) | a Web Lock; checks IndexedDB every time; `add` refuses a second use of a key; reads the uses back before the core signs | `app_safe`, and safe without any one of the three |
| a Python command (`pythonCommand`) | a file lock; checks the records it read at start; first record wins; a failed write ends the command | `pythonCommand_safe` |

## What is not proved

- **The mapping.** The table above says how each signer behaves. That is from reading its code, not proved.
- **The board's flash log.** The model takes a completed write as durable, and a torn write as leaving records at
  the log's end. That the board's NOR flash log (`hardware/board-signer/logic/src/store/log.rs`) gives that, across
  power cuts during writes and erases, is the next part; today the power-cut tests check it for the flows they run.
- **One log per key.** A tree's keys are used through one log. A copied log, a backup restored over a newer log, or
  the same tree used from two devices is outside the model. The signers' defence is elsewhere: a tree's secrets come
  from a random salt kept only in its log, so a signer that lost its log can't remake the tree.
- **A key's name is its secret.** The log names a key by chain, Safe, tree root and index. That two names are two
  secrets, and that a signature is a function of the key and the hash (so the same hash signed again shows nothing
  new), are properties of the key derivation and WOTS, not of this model.
- **Rollback.** Storage only grows: nothing removes a record except erasing the board or deleting the app's data,
  which also removes the salts the keys come from.

## Check it

```
cd formal/keylog
lake build                      # about 10 s, under 200 MB
lake env lean test/axioms.lean  # each main theorem: propext and Quot.sound at most
python3 gen/vectors.py          # rewrites Keylog/Vectors.lean from core/tests/vectors/keylog.json
```
