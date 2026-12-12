import SysModel.Model
import SysModel.Search

/-!
# Nothing left stranded (P4, with P6)

The attacker and the relayers can delay forever, so this isn't "eventually": it is that from every reachable state,
honest steps alone can reach a settled state. The search keeps the whole graph (only for a space small enough to
see completely), marks the settled states, and searches backwards from them along honest steps. A reachable state
from which no settled state can be reached is stranded.

Settled: no device has a pairing or a move under way; every answered operation a device keeps is at or below every
live chain's counter (applied there, or another one applied at its number); every live chain applied the same
operations; and every relayer's list is applied on every live chain.

Honest steps are the member's devices' steps, the relayers', reloads, erasing a board and making new words on it.
Setting a device up again from words counts only in the second, weaker answer ("with setting up again").
-/

namespace SysModel

open Std Owner

/-- Steps the member's own devices, the relayers and the member take. Not the attacker's calls, nor events. -/
def Label.honest : Label → Bool
  | .pair .. | .selfSign .. | .receive .. | .record .. | .setup .. | .relaySend .. | .moveAsk ..
  | .moveJoin .. | .moveKeep .. | .moveRefused .. | .emptyPlan .. | .dropWords .. | .crash .. | .erase ..
  | .newWords .. | .join .. | .orphan .. | .wireLost .. | .giveUp .. | .relearn .. => true
  | .sign _ _ _ _ _ injected => !injected
  | _ => false

/-- The device a step is on, if any. -/
def Label.device : Label → Option Nat
  | .pair d .. | .selfSign d .. | .sign d .. | .receive d .. | .record d .. | .setup d ..
  | .newWords d .. | .moveAsk d .. | .moveJoin d .. | .moveKeep d .. | .moveRefused d .. | .emptyPlan d ..
  | .join d .. | .orphan d .. | .wireLost d .. | .giveUp d .. | .relearn d ..
  | .dropWords d | .crash d | .erase d | .backup d | .rollback d | .copy _ d | .restore d .. | .steal d
  | .compromise d => some d
  | _ => none

def liveCounters (s : S) : List Nat :=
  (s.chains.filter (·.live)).map (·.counter)

def liveApplied (s : S) : List (List Op) :=
  ((List.range s.chains.length).filter fun ci => (s.chains.getD ci (Chain.fresh (adminKey 0))).live).map
    fun ci => s.applied.getD ci []

def S.busy (cfg : Cfg) (s : S) (d : Nat) : Bool :=
  let v := s.dev d
  v.pairing || v.pending.isSome || (s.moveOf cfg d).isSome

def Dev.ahead (v : Dev) (counters : List Nat) : Bool :=
  v.store.ops.any fun o => o.answered && counters.any (· < o.number)

/-- `without`: devices that are gone, whose state doesn't count. -/
def settled (cfg : Cfg) (without : List Nat) (s : S) : Bool :=
  let applied := liveApplied s
  let counters := liveCounters s
  (List.range s.devs.length).all (fun d => let v := s.dev d;
      without.contains d || v.status != .honest || (!s.busy cfg d && !v.ahead counters))
    && (applied.all fun a => applied.all fun b => a == b)
    && s.relayers.all fun l => applied.all fun a => l.all fun (n, op) => a[n - 1]? == some op

/-- Which part of `settled` fails. -/
def unsettled (cfg : Cfg) (s : S) : String :=
  let applied := liveApplied s
  let counters := liveCounters s
  let busy := (List.range s.devs.length).filter fun d => (s.dev d).status == .honest && s.busy cfg d
  let ahead := (List.range s.devs.length).filter fun d => let v := s.dev d; v.status == .honest && v.ahead counters
  let differ := !(applied.all fun a => applied.all fun b => a == b)
  let unsent := !(s.relayers.all fun l => applied.all fun a => l.all fun (n, op) => a[n - 1]? == some op)
  s!"under way on devices {busy}; answered operations past a chain's counter on devices {ahead}; chains differ: {differ}; a relayer's list not applied everywhere: {unsent}"

structure SettleResult where
  states : Nat
  complete : Bool
  /-- reachable states from which honest steps can't settle -/
  stranded : Nat
  /-- of those, the ones setting a device up again from words doesn't help either -/
  strandedAgain : Nat
  /-- the steps to the stranded state nearest the start, and what isn't settled there -/
  example_ : List String
  why : String

/-- `without`: devices whose steps don't count as honest (to ask what the others can do alone). `goal`: a settled
state must also meet it (what the member wants is still reachable). -/
def settleCheck (cfg : Cfg) (s0 : S) (maxStates : Nat) (without : List Nat := []) (noJoin : Bool := false)
    (goal : S → Bool := fun _ => true) : IO SettleResult := do
  let root := fp s0
  let mut parent : HashMap Nat Nat := HashMap.emptyWithCapacity 1024
  parent := parent.insert root root
  -- reversed honest edges: target ↦ sources, with whether the step sets a device up again
  let mut back : HashMap Nat (Array (Nat × Bool)) := {}
  let mut good : Array Nat := #[]
  let mut frontier : Array S := #[s0]
  let mut complete := true
  if settled cfg without s0 && goal s0 then good := good.push root
  while !frontier.isEmpty do
    if parent.size > maxStates then complete := false; break
    let mut nextF : Array S := #[]
    for s in frontier do
      let hs := fp s
      for (l, t) in next cfg s do
        let ht := fp t
        let mine := match l.device with | some d => !without.contains d | none => true
        let again := match l with | .restore .. => true | _ => false
        let joining := match l with | .join .. => true | _ => false
        if mine && (l.honest || again) && !(noJoin && joining) then back := back.insert ht ((back.getD ht #[]).push (hs, again))
        if !parent.contains ht then
          parent := parent.insert ht hs
          nextF := nextF.push t
          if settled cfg without t && goal t then good := good.push ht
    frontier := nextF
  -- backwards from the settled states, without and with setting up again
  let reach := fun (withAgain : Bool) => Id.run do
    let mut can : HashMap Nat Unit := {}
    let mut stack := good
    for g in good do can := can.insert g ()
    while !stack.isEmpty do
      let h := stack.back!
      stack := stack.pop
      for (p, again) in back.getD h #[] do
        if (withAgain || !again) && !can.contains p then
          can := can.insert p ()
          stack := stack.push p
    return can
  let canSettle := reach false
  let canSettleAgain := reach true
  let stranded := parent.toList.filter fun (h, _) => !canSettle.contains h
  let strandedAgain := stranded.filter fun (h, _) => !canSettleAgain.contains h
  -- the stranded state nearest the start; one that setting up again doesn't help, if there is one
  let nearest := fun (l : List (Nat × Nat)) => l.foldl (fun (acc : Option (Nat × Nat)) (h, _) =>
    let d := (pathTo parent root h).length
    match acc with
    | some (_, d0) => if d < d0 then some (h, d) else acc
    | none => some (h, d)) none
  let pick := (nearest strandedAgain).orElse fun _ => nearest stranded
  let (ex, why) := match pick with
    | some (h, _) =>
      let path := pathTo parent root h
      let steps := replay (next cfg) Label.show s0 path
      let st := path.foldl (fun (s : S) h' => ((next cfg s).find? fun (_, t) => fp t == h').map (·.2) |>.getD s) s0
      (steps, unsettled cfg st)
    | none => ([], "")
  return ⟨parent.size, complete, stranded.length, strandedAgain.length, ex, why⟩

end SysModel
