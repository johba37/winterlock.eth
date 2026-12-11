# A model of the whole system, searched

The other folders under `formal/` prove one piece each: a contract, a device's rules, a key log. This folder puts the
pieces together as they run: the member's browsers, the admin phone app and the board; the owner on two chains; the
relayer and Safe's Transaction Service; and an attacker. It then searches every run of that model up to a size bound
for a run that breaks one of the properties below.

**A search is not a proof.** A result here holds for the model, at the sizes searched, and nothing more. The searches
can miss a run that is longer, or bigger, than the bound. The model is written from the code by reading it. Only its
links to the devices' rules and to the owner's step are proved (below). `RESULTS.md` has every search's result,
`results.txt` their output.

## The model

- **Devices.** Browsers 0 and 1 run the extension, device 2 is the admin phone app and device 3 the board. Each keeps
  what the real one keeps (`Store`, `SysModel/Model.lean`). A step reads and writes that state at once; a crash loses
  only what is in memory.
- **The extension's rules, as the main branch builds them at commit 4484d7e:**
  - planning an operation's number and signer: `furthest` and `planPairing` in `app/src/lib/admin-chain.ts`;
  - keeping it (`putOp`), with an unanswered record replaceable;
  - handing operations in: `handInUnsent` and `carryFor` in `admin-apply.ts`, with each record's planned-on owner
    state (`Basis`), `markCarried` before a request leaves, and `dropAnswer` for a stale record no hand-in carried;
  - the device record only on the verdict "mine" (`handInThenRecord` in `screens/setup.tsx`);
  - the move of the admin key to a phone or a board, and from there to another device's key (`admin-move.tsx`),
    including giving that move up;
  - pairing with the relayer's list unread, as the setup screen allows;
  - the one-time keys' log, with `lib/stale.ts`'s stale-log check, which stops the browser.
- **The phone and the board sign by their proved rules.** They keep `Device.St` and decide with `Device.decide` from
  `formal/device`, compiled from that folder's own Lean files. The phone gives back what it signed under a number (the
  admin app's "What this phone signed", read by the extension as a QR code); the board doesn't.
- **Chains.** The owner's state on each chain as plain data (`SysModel/Chain.lean`); applying an operation is
  `formal/owner`'s (below). On chain 0 the owner exists from the start; on chain 1 anyone can create it.
- **Messages.** One pool that the attacker reads. It can deliver anything in it again, in any order, or never.
  Signatures are symbolic: nobody can make one without the words.
- **The member** approves an operation on the phone's or board's screen when it puts in a key they mean. The member
  doesn't check the slot or the number.
- **Events:** crashes and reloads; backups, rollbacks and copies of a browser profile; a device set up again from its
  words; erasing a board or clearing the phone's data; theft; a compromised browser that shows the phone or board any
  request; RPC nodes and a relayer that lag, or a node that lies about slots (`--views`); a hand-in lost on its way
  after someone recorded it (`--wire`); someone filming the phone.

## The properties

- **P2:** no two chains apply different operations under one number.
- **P3a:** every operation a chain applies is one the member meant: a key they meant, into an empty slot; emptying a
  slot they meant to empty; or the admin key moved to words they meant, without a reset.
- **P3b:** no operation takes a member's device key out of a slot by putting another key there.
- **One slot per key:** no browser's key sits in two slots of the owner.
- **One answer:** no browser hands on two operations under one number (formal/keylog's `answered_one`, here for the
  whole system).
- **Relayer's:** every operation a chain applies is the one relayer 0 keeps at its number. A helper for a future
  proof of P2, not a property in its own right: it fails as soon as the attacker can sign and call a chain itself.
- **P1:** no one-time key's signature of two hashes leaves a browser (`SysModel/Tx.lean`).
- **P4/P6 (liveness):** from every reachable state, the member's honest steps alone can finish what is under way
  (`SysModel/Settle.lean`). "Finish" means every pairing and move ends, every chain applied the same operations, and
  `--goal` names what must have happened: `paired`, browser 0's key in a slot on every chain; `admin-free`, the
  admin key on a device that holds its words, and no device stuck past a chain's counter. A device set up again
  meets `admin-free`, but signs for the owner again only after the relearn step. This needs every reachable state,
  so these runs are smaller.
- **P0:** for each scenario the search also looks for a run that does what it is about (a key paired, the admin key
  moved). `RESULTS.md` says where it found none; there, "holds" says nothing about that part.

## What is proved

`test/axioms.lean`: each of these depends on Lean's standard axioms only.

- `machine_runs` (`SysModel/Machine.lean`). In the model the phone and the board sign only through `machine`
  (`signerSteps`; that is by reading). Each such signing is a run of `formal/device`'s run model (`Device.Step`),
  ending in a signature by the device's key: a step `Device.safe` speaks about (one digest per key and number, one
  owner, within one setup). No theorem here joins a whole run of the model to one run from a device just set up, and
  `Device.safe` doesn't reach across a device set up again from its words: the search checks those runs (the
  `--setup-again` rows). `machine_reach` is the lemma under it: `machine`'s writes before the signature are steps of
  the run model.
- `pick_runs`: the same for a browser's one-time key and `OneTime`'s run model. A rollback or a copy is outside that
  run model; the search checks those (P1).
- `afterMove_board`: the state the scenarios start a phone or a board in after the move is the one the machine
  reaches when it signs #1 as the new key.
- `Chain.apply_state`: applying an operation to the model's chain is `formal/owner`'s `applyOp`.
  `Chain.admin_state`: an admin call checked with symbolic signatures (`Chain.admin?`) is `formal/owner`'s step. The
  search's own call (`callWith` in `SysModel/Model.lean`) asks who holds a signature instead; that it accepts the
  same calls is by reading.

## What is not proved, and what is left out

- **The searches are bounded.** The bounds are 13 steps for the admin key's searches and up to 12 for the one-time
  keys' (each row says how far it got), numbers 1 to 3, two chains, up to four devices
  and a few sets of words. The search keeps a 62-bit fingerprint per state (hash compaction, as TLC and SPIN do), so it
  can skip a state and miss a counterexample. It never makes one up: every run it prints is replayed with the model's
  own step function.
- **Signatures are perfect in the model.** Nobody makes one without the words, and no two messages share a digest.
  The schemes' security is outside the model, as it is outside the other proofs.
- **The model is written from the code by reading it.** Nothing proves that the extension, the phone app or the board
  does what the model says, beyond the devices' rules themselves (`formal/device`). That nothing else changes a
  device's kept state is also by reading.
- **Not in the model:**
  - the board's and the phone's own move to new words (`ADMIN_NEW_WORDS`, its finish and abandon);
  - enrolling one-time trees, and transactions beyond their nonces and hashes;
  - gas;
  - a relayer that is the attacker: the relayer here is honest, but may lag;
  - the admin key in more than two places;
  - more than three numbers.
- **The relearn step** (`--relearn`) is modelled from its design and the devices' rules, not from the extension's
  code. Rows without the flag show the system without it.

## Results

`RESULTS.md` lists every search and its result. Where a property fails, it gives the shortest run that breaks it, and
`docs/claims.md` has a line for each. Where P0 found no run, `RESULTS.md` lists it under the table:
- `hothot` and `rollback` are about other things than the move, and `two-hot-ahead` lets no browser pair (its move
  is reached);
- in `reset-phone` and `reset-board` the device set up again serves no owner without the relearn step (the liveness
  rows), so nothing pairs;
- in `empty-then-move` and `two-hot-move` the move can't happen: the scenarios allow no new words. Their rows search
  the emptying only; the next run of the table fixes them.

## Building and running

Core Lean, no Mathlib; it builds in a minute once `../owner` and `../keylog` are built.

```
lake build                      # the model and its theorems
lake env lean test/axioms.lean
lake build search
.lake/build/bin/search <scenario> [depth] [max states]
.lake/build/bin/search settle [--goal=paired|admin-free] <scenario> [max states]
./results.py -j 3               # every row of RESULTS.md: about an hour on 12 cores
./results.py --check            # RESULTS.md was made from these Lean files and those they import, as they are
```

`SysModel/Main.lean` lists the scenarios and the flags. `--setup-again=D` lets only device `D` be set up again from
its words, which keeps a stranded check small enough to see every state.
