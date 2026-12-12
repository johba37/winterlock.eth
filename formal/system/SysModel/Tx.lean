import Device.OneTime

/-!
# One-time keys: the paired browser's key log and the stale-log check (P1)

A Safe's transactions are signed with one-time keys: two per nonce, key `2 * nonce + slot` (`formal/keylog`'s
rules). The browser keeps a log of the keys it used and the hash each signed (`lib/keylog.ts` `recordThenSign`):
it picks a key from the log, writes the use durably, reads it back, then signs. `formal/keylog` proves that this
is safe for one store that is never rolled back (`app_safe`). Here the store can be rolled back or copied, and the
question is what the stale-log check (`lib/stale.ts`) catches: before each signature it looks for signatures by its
tree that its log doesn't hold, in three places: the relayer's queue, Safe's Transaction Service, and the chain's
executed transactions.

A signature leaves the browser in a request:
- to the relayer, which keeps it in its queue, or refuses it (its operator has seen it, but the queue doesn't hold it);
- to Safe's service, which keeps it, or is away;
- or it never leaves (a crash before the request).
The chain executes one transaction per nonce, in order, with a signature someone holds.

P1 is stated over what the attacker holds: no key's signature of two hashes is out. With `wire` the attacker reads
every request on its way (TLS recorded now, read later), so whatever left the browser is out; without it, only what
the relayer or Safe's service kept is.

With `lost`, a request can be lost on its way after it left (the connection breaks): the attacker read it, nobody
kept it.
-/

namespace SysModel.Tx

/-- A use: a key and the hash it signed. A transaction's hash names its nonce: `10 * nonce + h`. -/
abbrev Use := Nat × Nat

structure Cfg where
  /-- nonces 0 .. nonces - 1 -/
  nonces : Nat
  /-- transactions per nonce: hashes `10 * nonce + 1` .. -/
  txs : Nat
  rollback : Bool
  copy : Bool
  crash : Bool
  /-- the stale-log check runs before each signature -/
  stale : Bool
  /-- Safe's service is one of the places (otherwise it is away throughout) -/
  service : Bool
  /-- a request may reach the relayer and be refused: seen, not kept -/
  refused : Bool
  /-- the attacker reads every request on its way -/
  wire : Bool := true
  /-- a request can be lost on its way after it left -/
  lost : Bool := false

structure Dev where
  log : List Use
  backup : Option (List Use)
  /-- signed, not sent yet (in memory) -/
  outbox : List Use
  /-- found a signature its log doesn't hold: it signs nothing more -/
  stopped : Bool
  deriving DecidableEq, Hashable

structure S where
  devs : List Dev
  /-- every signature that has left a browser -/
  out : List Use
  relayer : List Use
  service : List Use
  /-- the chain's executed transactions, in nonce order -/
  executed : List Use
  deriving DecidableEq, Hashable

inductive Label where
  | sign (d nonce hash key : Nat)
  | stale (d : Nat)
  | send (d : Nat) (u : Use) (where_ : String)
  | execute (nonce : Nat) (u : Use)
  | crash (d : Nat)
  | backup (d : Nat)
  | rollback (d : Nat)
  | copy (d : Nat)

def Label.show : Label → String
  | .sign d n h k => s!"browser {d} signs transaction {h} (nonce {n}) with one-time key {k}"
  | .stale d => s!"browser {d}'s stale-log check finds a signature its log doesn't hold: it stops"
  | .send d u w => s!"browser {d}'s request with key {u.1}'s signature of {u.2}: {w}"
  | .execute n u => s!"the chain executes nonce {n}: transaction {u.2}, key {u.1}"
  | .crash d => s!"browser {d} restarts: what it hadn't sent is gone"
  | .backup d => s!"browser {d}'s profile is backed up"
  | .rollback d => s!"browser {d}'s profile is restored from the backup"
  | .copy d => s!"browser {d}'s profile is copied to a new browser"

def ins (u : Use) (l : List Use) : List Use := if l.contains u then l else l ++ [u]

/-- The key for a transaction, as the extension picks it: the one-time machine's `decide` (`device/src/onetime.rs`, by
`formal/device`) over the log as one tree from nonce 0: the key that signed this hash already, else the nonce's first
key with no record, to record first (`true`); `none` when both signed other hashes. -/
def pick (nonces : Nat) (log : List Use) (nonce hash : Nat) : Option (Nat × Bool) :=
  match Device.OneTime.decide (⟨0, nonces, log⟩ : Device.OneTime.Tree Nat) nonce hash with
  | .sign i => some (i, false)
  | .write u => some (u.index, true)
  | .refuse _ => none

def insO (u : Use) (l : List Use) : List Use := if l.any (·.1 == u.1) then l else l ++ [u]

def next (cfg : Cfg) (s : S) : List (Label × S) :=
  let places := s.relayer ++ (if cfg.service then s.service else []) ++ s.executed
  let devSteps := (List.range s.devs.length).flatMap fun d =>
    let dv := s.devs.getD d ⟨[], none, [], true⟩
    let setDev (v : Dev) : S := { s with devs := s.devs.set d v }
    if dv.stopped then [] else
    let unknown := places.any fun u => u.1 / 2 < cfg.nonces && !dv.log.contains u
    let sign : List (Label × S) :=
      if cfg.stale && unknown then [(.stale d, setDev { dv with stopped := true })] else
      (List.range cfg.nonces).flatMap fun n =>
        if s.executed.length > n then [] else
        (List.range cfg.txs).filterMap fun t =>
          let h := 10 * n + t + 1
          (pick cfg.nonces dv.log n h).map fun (k, fresh) =>
            let log := if fresh then dv.log ++ [(k, h)] else dv.log
            (.sign d n h k, setDev { dv with log := log, outbox := insO (k, h) dv.outbox })
    let send : List (Label × S) := dv.outbox.flatMap fun u =>
      let rest := { dv with outbox := dv.outbox.filter (· != u) }
      let s0 := { s with devs := s.devs.set d rest }
      let seen := if cfg.wire then { s0 with out := ins u s0.out } else s0
      let kept := { s0 with out := ins u s0.out }
      [(.send d u "the relayer keeps it", { kept with relayer := ins u s.relayer })] ++
      (if cfg.service then [(.send d u "Safe's service keeps it", { kept with service := ins u s.service })] else []) ++
      (if cfg.refused then [(.send d u "the relayer refuses it, Safe's service is away", seen)] else []) ++
      (if cfg.lost then [(.send d u "lost on its way", seen)] else [])
    let crash := if cfg.crash && !dv.outbox.isEmpty then [(.crash d, setDev { dv with outbox := [] })] else []
    let backup := if cfg.rollback && dv.backup != some dv.log then [(.backup d, setDev { dv with backup := some dv.log })]
      else []
    let rollback := match dv.backup with
      | some b => if cfg.rollback && b != dv.log then [(.rollback d, setDev { dv with log := b, outbox := [] })] else []
      | none => []
    let copy := if cfg.copy && s.devs.length < 2 then
        [(.copy d, { s with devs := s.devs ++ [{ dv with outbox := [], backup := none }] })] else []
    sign ++ send ++ crash ++ backup ++ rollback ++ copy
  -- anyone executes the next nonce with a signature that is out
  let n := s.executed.length
  let exec := if n ≥ cfg.nonces then [] else
    (s.out.filter fun u => u.1 / 2 == n).map fun u => (.execute n u, { s with executed := s.executed ++ [u] })
  devSteps ++ exec

/-- P1: no key's signature of two hashes has left a browser. -/
def p1 (s : S) : Bool := s.out.all fun a => s.out.all fun b => a.1 != b.1 || a.2 == b.2

def init : S := ⟨[⟨[], none, [], false⟩], [], [], [], []⟩

end SysModel.Tx
