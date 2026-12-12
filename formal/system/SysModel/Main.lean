import SysModel.Model
import SysModel.Search
import SysModel.Tx
import SysModel.Settle

/-!
# Scenarios

`lake exe search [flags] <scenario> [depth] [max states]`, or `lake exe search settle [flags] <scenario> [max states]`
for the stranded-state check. Devices: 0 and 1 browsers, 2 a phone, 3 a board. Chain 0 holds the owner from the
start; on chain 1 anyone can create it. Browser 0 starts with the first admin words (hot/hot).

Flags: `--chains=N` and `--maxN=N` change the size; `--views=N` lets RPC nodes and the relayer lag (1), lie about
slots being empty (2) or show a slot's true setting with a false key (3); `--wire` lets a hand-in be lost on its way
after someone recorded it; `--setup-again` lets devices be set up again from their words; `--relearn` adds the relearn
step. For `settle`, `--without=D` doesn't count device D's steps, `--no-erase` keeps the member from erasing a device,
and `--goal=paired` or `--goal=admin-free` names what honest steps must reach.
-/

namespace SysModel

def kinds4 : List Kind := [.browser, .browser, .phone, .board]

def base : Cfg where
  kinds := kinds4
  chains := 2
  maxN := 3
  maxWords := 2
  crash := false
  rollback := false
  copy := false
  restore := false
  attackable := []
  moveTo := []
  present := [0]
  relayers := 1
  relayerOf := [0, 0, 0, 0]
  unread := false
  eavesdrop := false
  erase := false
  empty := false
  views := 0

def checksAll : List (Check S) := [
  ⟨"P2 no two chains apply different operations at one number", true, p2⟩,
  ⟨"P3a no key the member didn't mean got in", true, p3⟩,
  ⟨"P3b no member's device key taken out of a slot", true, p3b⟩,
  ⟨"no key in two slots", true, oneSlotPerKey⟩,
  ⟨"(invariant) every operation applied is relayer 0's at its number", true, byRelayer⟩,
  ⟨"answered_one: no browser handed on two operations under one number", true, handedOne⟩,
  ⟨"P0 browser 0's key is in a slot on every chain", false, paired⟩,
  ⟨"P0 the admin key moved off browser 0", false, moved⟩,
  ⟨"P0 the member can go on: the admin key on a device, no signer stuck past the counter", false, fun s => adminFree s && s.devs.all (·.pending.isNone)⟩]

/-- After the move to device `d` (number 1, kept by the relayer, applied on chain 0): `d` holds words 1, browser 0 none. -/
def afterMove (d : Nat) (cfg : Cfg) : S :=
  let s := S.init cfg
  let op := Owner.Op.update (adminKey 1) false
  let c0 := (s.chains.getD 0 (Chain.fresh (adminKey 0))).apply op
  let pool := addMsg (.sig 0 1 op) (addMsg (.sig 1 1 op) (addMsg (.pub 1) []))
  let rel : List (Nat × Owner.Op) := [(1, op)]
  let rels := (List.range cfg.relayers).map fun r => if r = 0 then rel else []
  let s := { s with chains := s.chains.set 0 c0 }
  let s := { s with applied := s.applied.set 0 [op] }
  let s := { s with relayers := rels }
  let s := { s with made := 2 }
  let s := { s with intended := [adminKey 1] }
  let s := { s with pool := pool }
  let s := s.setStore 0 { Store.empty with ops := [⟨1, op, 0, true, none, true⟩] }
  -- the device signed #1 as a new key, so it adopted the owner at #1
  let adm := { Device.St.new 1 (ownOwner 1) with owner := OWNER, adopted := some 1, ops := rel }
  s.setStore d { Store.empty with words := some 1, adm := some adm }

/-- Browsers 0 and 1 both set up from the first words. -/
def bothHot (cfg : Cfg) : S :=
  (S.init cfg).setStore 1 { Store.empty with words := some 0, key := 1 }

/-- Browsers 0 and 1 hold the first words; browser 0 answered #1 and #2 (empty slot 3) and handed in neither (the
relayer was away). -/
def hotAhead (cfg : Cfg) : S :=
  let op : Owner.Op := .set (2 : Fin 3) none none
  let s := bothHot cfg
  let b : Snap := (adminKey 0, [none, none, none])
  let s := s.setStore 0 { (s.dev 0).store with ops := [⟨1, op, 0, true, some b, false⟩, ⟨2, op, 0, true, some b, false⟩] }
  { s with pool := addMsg (.sig 0 1 op) (addMsg (.sig 0 2 op) s.pool), intendedEmpty := [2] }

/-- From `s`, the steps whose descriptions are `labels`, in order (the first match each time). -/
def follow (cfg : Cfg) (s : S) : List String → S
  | [] => s
  | l :: ls => match (next cfg s).find? (·.1.show == l) with
    | some (_, t) => follow cfg t ls
    | none => s

/-- The extension's path: the new device signs as the new key, the browser keeps the update with that half, the device
that holds the admin key signs its half (its log holds it), the join doesn't happen, and the new device is erased. -/
def halfwayErased (adminDev newDev : Nat) (start : Cfg → S) (cfg : Cfg) : S :=
  let cfg' := { cfg with erase := true }
  follow cfg' (start cfg) [
    s!"device {newDev} makes new words 2",
    "browser 0 asks words 2's device for the new key's half of #2",
    s!"device {newDev} (words 2) signs #2: update admin to words 2 as the new key",
    "browser 0 checks the half and keeps the update #2, unanswered",
    s!"device {adminDev} (words 1) signs #2: update admin to words 2",
    s!"the member erases device {newDev}"]

def scenarios : List (String × String × Cfg × (Cfg → S)) := [
  ("hothot", "browser 0 alone, nothing goes wrong", base, S.init),
  ("move-phone", "browser 0 moves the admin key to the phone, nothing goes wrong",
    { base with present := [0, 2], moveTo := [2] }, S.init),
  ("move-board", "browser 0 moves the admin key to the board, nothing goes wrong",
    { base with present := [0, 3], moveTo := [3] }, S.init),
  ("phone-two-browsers", "hot/cold with the phone; browser 1 pairs too; browsers set up again from the words",
    { base with present := [0, 1, 2], moveTo := [2], restore := true }, S.init),
  ("board-two-browsers", "hot/cold with the board; browser 1 pairs too; devices set up again from the words",
    { base with present := [0, 1, 3], moveTo := [3], restore := true }, S.init),
  ("rollback", "browser 0 alone, with backups, rollbacks, copies and crashes",
    { base with present := [0, 1], rollback := true, copy := true, crash := true }, S.init),
  ("compromised-companion", "hot/cold with the phone; browser 1 is compromised",
    { base with present := [0, 1, 2], moveTo := [2], attackable := [1] }, S.init),
  ("after-move-phone", "after the move to the phone: browsers 0 and 1 each pair their key through the phone",
    { base with present := [0, 1, 2] }, afterMove 2),
  ("after-move-board", "after the move to the board: browsers 0 and 1 each pair their key through the board",
    { base with present := [0, 1, 3] }, afterMove 3),
  ("after-move-phone-two-relayers", "after the move to the phone: browser 1 uses another relayer",
    { base with present := [0, 1, 2], relayers := 2, relayerOf := [0, 1, 0, 0] }, afterMove 2),
  ("after-move-board-two-relayers", "after the move to the board: browser 1 uses another relayer",
    { base with present := [0, 1, 3], relayers := 2, relayerOf := [0, 1, 0, 0] }, afterMove 3),
  ("after-move-board-crash", "after the move to the board: browser 0 pairs, with crashes and the relayer's list unread",
    { base with present := [0, 3], crash := true, unread := true }, afterMove 3),
  ("after-move-phone-compromised", "after the move to the phone: browser 1 pairs, and may be compromised",
    { base with present := [0, 1, 2], attackable := [1] }, afterMove 2),
  ("after-move-phone-eavesdrop", "after the move to the phone: two browsers pair; someone films the phone",
    { base with present := [0, 1, 2], eavesdrop := true }, afterMove 2),
  ("after-move-phone-lag", "after the move to the phone: two browsers pair; RPC nodes and the relayer may lag",
    { base with present := [0, 1, 2], views := 1 }, afterMove 2),
  ("after-move-board-lag", "after the move to the board: two browsers pair; RPC nodes and the relayer may lag",
    { base with present := [0, 1, 3], views := 1 }, afterMove 3),
  ("after-move-phone-lying", "after the move to the phone: two browsers pair; an RPC node may show slots empty",
    { base with present := [0, 1, 2], views := 2 }, afterMove 2),
  ("after-move-board-lying", "after the move to the board: two browsers pair; an RPC node may show slots empty",
    { base with present := [0, 1, 3], views := 2 }, afterMove 3),
  ("empty-then-move", "browser 0 alone with the board, one chain: it may empty a slot and move the admin key",
    { base with chains := 1, maxWords := 1, present := [0, 3], moveTo := [3], empty := true, emptySlots := [2] }, S.init),
  ("two-hot-move", "browsers 0 and 1 both hold the first words, one chain: they empty slots, and move the admin key to the board",
    { base with chains := 1, maxN := 2, maxWords := 1, present := [0, 1, 3], moveTo := [3], emptySlots := [2], empty := true }, bothHot),
  ("two-hot-ahead", "browsers 0 and 1 hold the first words; 0 answered #1 and #2 unsent; 1 may move the admin key to the board",
    { base with chains := 1, maxN := 3, maxWords := 2, present := [0, 1, 3], moveTo := [3], emptySlots := [2], empty := true, noPair := [0, 1] }, hotAhead),
  ("after-move-phone-empty", "after the move to the phone: browsers 0 and 1 pair, and may empty slot 3, through the phone",
    { base with present := [0, 1, 2], emptySlots := [2], empty := true }, afterMove 2),
  ("after-move-phone-empty-lying", "as after-move-phone-empty, and an RPC node may show slots empty",
    { base with present := [0, 1, 2], emptySlots := [2], empty := true, views := 2 }, afterMove 2),
  ("after-move-board-restore", "after the move to the board: two browsers pair; the board can be set up again from its words",
    { base with present := [0, 1, 3], restore := true }, afterMove 3),
  ("new-words-board-phone", "the admin key on the board moves to new words on the phone; the member may clear the phone and didn't keep its first new words",
    { base with chains := 1, maxWords := 3, present := [0, 2, 3], moveTo := [2], fromDevice := true, eraseDevs := [2], unkept := [2], noPair := [0], crash := true }, afterMove 3),
  ("new-words-phone-board", "the admin key on the phone moves to new words on the board; the member may erase the board and didn't keep its first new words",
    { base with chains := 1, maxWords := 3, present := [0, 2, 3], moveTo := [3], fromDevice := true, eraseDevs := [3], unkept := [2], noPair := [0], crash := true }, afterMove 2),
  ("halfway-phone-board", "new-words-phone-board as the extension goes: the phone signed its half, the join didn't happen, the board was erased",
    { base with chains := 1, maxWords := 4, present := [0, 2, 3], moveTo := [3], fromDevice := true, eraseDevs := [3], unkept := [2], noPair := [0], crash := true, erase := true }, halfwayErased 2 3 (afterMove 2)),
  ("halfway-board-phone", "new-words-board-phone as the extension goes: the board signed its half, the join didn't happen, the phone was cleared",
    { base with chains := 1, maxWords := 4, present := [0, 2, 3], moveTo := [2], fromDevice := true, eraseDevs := [2], unkept := [2], noPair := [0], crash := true, erase := true }, halfwayErased 3 2 (afterMove 3)),
  ("gave-up-phone-board", "halfway-phone-board, then the browser gives the move up",
    { base with chains := 1, maxWords := 4, present := [0, 2, 3], moveTo := [3], fromDevice := true, eraseDevs := [3], unkept := [2], noPair := [0], crash := true, erase := true }, fun cfg => follow cfg (halfwayErased 2 3 (afterMove 2) cfg) ["browser 0 gives the move #2 up (the device with its new key is gone): it drops the new key's half"]),
  ("gave-up-board-phone", "halfway-board-phone, then the browser gives the move up",
    { base with chains := 1, maxWords := 4, present := [0, 2, 3], moveTo := [2], fromDevice := true, eraseDevs := [2], unkept := [2], noPair := [0], crash := true, erase := true }, fun cfg => follow cfg (halfwayErased 3 2 (afterMove 3) cfg) ["browser 0 gives the move #2 up (the device with its new key is gone): it drops the new key's half"]),
  ("reset-board", "after the move to the board, the board is set up again from its words (words 1); browsers 0 and 1 pair through it",
    { base with present := [0, 1, 3] }, fun cfg => (afterMove 3 cfg).setStore 3 { Store.empty with words := some 1 }),
  ("reset-phone", "after the move to the phone, the phone's data is cleared and it is set up again from words 1; browsers 0 and 1 pair through it",
    { base with present := [0, 1, 2] }, fun cfg => (afterMove 2 cfg).setStore 2 { Store.empty with words := some 1 }),
  ("reset-board-compromised", "reset-board, and browser 1 may be compromised",
    { base with present := [0, 1, 3], attackable := [1] }, fun cfg => (afterMove 3 cfg).setStore 3 { Store.empty with words := some 1 }),
  ("reset-phone-compromised", "reset-phone, and browser 1 may be compromised",
    { base with present := [0, 1, 2], attackable := [1] }, fun cfg => (afterMove 2 cfg).setStore 2 { Store.empty with words := some 1 }),
  ("new-words-phone-board-kept", "as new-words-phone-board, but the member kept the new words",
    { base with chains := 1, maxWords := 3, present := [0, 2, 3], moveTo := [3], fromDevice := true, eraseDevs := [3], noPair := [0], crash := true }, afterMove 2)]

def txBase : Tx.Cfg :=
  { nonces := 2, txs := 2, rollback := false, copy := false, crash := false, stale := true, service := true,
    refused := false }

def txScenarios : List (String × String × Tx.Cfg) := [
  ("ot-plain", "one browser, nothing goes wrong", txBase),
  ("ot-rollback", "the profile restored from a backup; requests kept by the relayer or Safe's service",
    { txBase with rollback := true, crash := true }),
  ("ot-rollback-refused", "as ot-rollback, and a request may be refused by the relayer with Safe's service away",
    { txBase with rollback := true, crash := true, refused := true }),
  ("ot-rollback-refused-nowire", "as ot-rollback-refused, but nobody reads the requests on their way",
    { txBase with rollback := true, crash := true, refused := true, wire := false }),
  ("ot-rollback-lost", "as ot-rollback, and a request may be lost on its way after it left",
    { txBase with rollback := true, crash := true, lost := true }),
  ("ot-rollback-relayer-only", "as ot-rollback-refused, with Safe's service away throughout",
    { txBase with rollback := true, crash := true, refused := true, service := false }),
  ("ot-copy", "the profile copied to a second browser; requests may be refused",
    { txBase with copy := true, refused := true }),
  ("ot-rollback-no-check", "as ot-rollback, without the stale-log check", { txBase with rollback := true, stale := false })]

def txChecks (_ : Tx.Cfg) : List (Check Tx.S) := [⟨"P1 one hash per one-time key, over every signature that left", true, Tx.p1⟩]

structure Flags where
  chains : Option Nat := none
  maxN : Option Nat := none
  without : List Nat := []
  again : Bool := false
  noJoin : Bool := false
  goal : Option String := none
  againOnly : List Nat := []
  noErase : Bool := false
  views : Option Nat := none
  wire : Bool := false
  relearn : Bool := false

def Flags.parse (args : List String) : Flags × List String :=
  args.foldl (fun ((f, rest) : Flags × List String) a =>
    let num := fun (p : String) => (a.drop p.length).toString.toNat?
    if a == "--setup-again" then ({ f with again := true }, rest)
    else if a == "--no-join" then ({ f with noJoin := true }, rest)
    else if a == "--no-erase" then ({ f with noErase := true }, rest)
    else if a.startsWith "--views=" then ({ f with views := num "--views=" }, rest)
    else if a == "--wire" then ({ f with wire := true }, rest)
    else if a == "--relearn" then ({ f with relearn := true }, rest)
    else if a.startsWith "--goal=" then ({ f with goal := some (a.drop 7).toString }, rest)
    else if a.startsWith "--setup-again=" then ({ f with again := true, againOnly := f.againOnly ++ (num "--setup-again=").toList }, rest)
    else if a.startsWith "--chains=" then ({ f with chains := num "--chains=" }, rest)
    else if a.startsWith "--maxN=" then ({ f with maxN := num "--maxN=" }, rest)
    else if a.startsWith "--without=" then ({ f with without := f.without ++ (num "--without=").toList }, rest)
    else (f, rest ++ [a])) ({}, [])

def Flags.apply (f : Flags) (cfg : Cfg) : Cfg :=
  let cfg := match f.chains with | some c => { cfg with chains := c } | none => cfg
  let cfg := match f.maxN with | some n => { cfg with maxN := n } | none => cfg
  let cfg := match f.views with | some v => { cfg with views := v } | none => cfg
  let cfg := if f.wire then { cfg with wire := true } else cfg
  let cfg := if f.relearn then { cfg with relearn := true } else cfg
  if f.again then { cfg with restore := true, restoreDevs := f.againOnly } else cfg

def Flags.show (f : Flags) : String :=
  (match f.chains with | some c => s!" [{c} chains]" | none => "") ++
  (match f.maxN with | some n => s!" [numbers up to {n}]" | none => "") ++
  (if f.without.isEmpty then "" else s!" [without devices {f.without}]") ++
  (if f.again then " [setting up again]" else "") ++
  (if f.noJoin then " [handing in unsent operations doesn't count]" else "") ++
  (match f.goal with | some g => s!" [goal: {g}]" | none => "") ++
  (if f.againOnly.isEmpty then "" else s!" [only devices {f.againOnly} set up again]") ++
  (if f.noErase then " [no erasing]" else "") ++
  (match f.views with | some v => s!" [views {v}]" | none => "") ++
  (if f.wire then " [a lost hand-in is recorded]" else "") ++
  (if f.relearn then " [relearn]" else "")

def runOne (f : Flags) (name : String) (depth maxStates : Nat) : IO UInt32 := do
  if let some (_, what, cfg) := txScenarios.find? (·.1 == name) then
    IO.println s!"== {name}: {what}"
    let t0 ← IO.monoMsNow
    let r ← search (Tx.next cfg) Tx.Label.show Tx.init (txChecks cfg) depth maxStates
    let t1 ← IO.monoMsNow
    report (txChecks cfg) r ((t1 - t0) / 1000)
    return 0
  match scenarios.find? (·.1 == name) with
  | none =>
    IO.println s!"no scenario {name}; there are: {scenarios.map (·.1) ++ txScenarios.map (·.1)}"
    return 2
  | some (_, what, cfg, start) =>
    IO.println s!"== {name}: {what}{f.show}"
    let cfg := f.apply cfg
    let t0 ← IO.monoMsNow
    let r ← search (next cfg) Label.show (start cfg) checksAll depth maxStates
    let t1 ← IO.monoMsNow
    report checksAll r ((t1 - t0) / 1000)
    return 0

def runSettle (f : Flags) (name : String) (maxStates : Nat) : IO UInt32 := do
  match scenarios.find? (·.1 == name) with
  | none => IO.println s!"no scenario {name}"; return 2
  | some (_, what, cfg, start) =>
    IO.println s!"== settle {name}: {what}{f.show}"
    let t0 ← IO.monoMsNow
    let cfg := f.apply { cfg with erase := !f.noErase, maxWords := cfg.maxWords + (if f.noErase then 0 else 1) }
    let goal : S → Bool := match f.goal with
      | some "paired" => paired
      | some "admin-free" => adminFree
      | some "paired1" => fun s => s.chains.any (·.live) && s.chains.all fun c =>
          !c.live || (List.finRange 3).any fun i => (c.slot i).map (·.key) == some (devKey 1)
      | _ => fun _ => true
    let r ← settleCheck cfg (start cfg) maxStates f.without f.noJoin goal
    let t1 ← IO.monoMsNow
    IO.println s!"{r.states} states{if r.complete then " (every reachable state)" else " (not all: the space is larger)"}, in {(t1 - t0) / 1000} s"
    if !r.complete then
      IO.println "P4/P6 not checked: the check needs every reachable state"
    else if r.stranded = 0 then
      IO.println "holds: P4/P6 from every reachable state, honest steps alone settle everything"
    else
      IO.println s!"COUNTEREXAMPLE: P4/P6 {r.stranded} reachable states can't be settled by honest steps{if f.again then s!" ({r.strandedAgain} not even by setting up again)" else ""}; one of them:"
      for (st, i) in r.example_.zipIdx do IO.println s!"  {i + 1}. {st}"
      IO.println s!"  there: {r.why}"
    return 0

end SysModel

def main (args : List String) : IO UInt32 := do
  let (f, args) := SysModel.Flags.parse args
  match args with
  | "settle" :: name :: rest =>
    SysModel.runSettle f name ((rest.head? >>= String.toNat?).getD 3000000)
  | name :: rest =>
    let depth := (rest.head? >>= String.toNat?).getD 12
    let maxStates := (rest[1]? >>= String.toNat?).getD 2000000
    SysModel.runOne f name depth maxStates
  | [] =>
    IO.println s!"usage: search <scenario> [depth] [max states]; scenarios: {SysModel.scenarios.map (·.1)}"
    return 2
