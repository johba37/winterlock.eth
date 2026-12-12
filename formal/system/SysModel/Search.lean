import Std.Data.HashMap

/-!
# The search

Breadth first over a step function, up to a depth. It keeps only a fingerprint of each state seen (62 bits of its
hash, a number Lean holds without allocating) and the fingerprint of the state it came from. Two states with one
fingerprint are taken as one (hash compaction, as TLC and SPIN do), so the search may skip a state: it can miss a
counterexample, never make one up. Every list of steps it prints is replayed from the start state with the step
function itself.
-/

namespace SysModel

open Std

def fp {σ : Type} [Hashable σ] (s : σ) : Nat := (hash s).toNat % 4611686018427387904

/-- A property that must hold in every state, or a goal some state must reach. -/
structure Check (σ : Type) where
  name : String
  /-- `true`: a state where `test` is false is a counterexample; `false`: a state where it is true is a witness -/
  invariant : Bool
  test : σ → Bool

structure Result where
  states : Nat
  depth : Nat
  /-- the frontier ran out before the depth bound: every reachable state was seen -/
  complete : Bool
  /-- per check: the depth and the steps to its first counterexample or witness -/
  found : List (String × Nat × List String)

/-- The steps from `s0` along a path of fingerprints. -/
def replay {σ L : Type} [Hashable σ] (next : σ → List (L × σ)) (label : L → String) (s0 : σ) (path : List Nat) :
    List String := Id.run do
  let mut s := s0
  let mut out : Array String := #[]
  for h in path do
    match (next s).find? fun (_, t) => fp t == h with
    | some (l, t) => out := out.push (label l); s := t
    | none => out := out.push "(fingerprint not found: a collision)"; break
  return out.toList

def pathTo (parent : HashMap Nat Nat) (root h : Nat) : List Nat := Id.run do
  let mut acc : List Nat := []
  let mut cur := h
  for _ in [0:10000] do
    if cur == root then break
    acc := cur :: acc
    cur := parent.getD cur root
  return acc

def search {σ L : Type} [Hashable σ] (next : σ → List (L × σ)) (label : L → String) (s0 : σ) (checks : List (Check σ))
    (maxDepth maxStates : Nat) : IO Result := do
  let root := fp s0
  let mut parent : HashMap Nat Nat := HashMap.emptyWithCapacity 1024
  parent := parent.insert root root
  let mut frontier : Array σ := #[s0]
  let mut found : Array (String × Nat × Nat) := #[]
  let mut depth := 0
  let mut complete := false
  for c in checks do
    if c.invariant != c.test s0 then found := found.push (c.name, 0, root)
  while depth < maxDepth do
    let mut nextF : Array σ := #[]
    for s in frontier do
      let hs := fp s
      for (_, t) in next s do
        let ht := fp t
        if !parent.contains ht then
          parent := parent.insert ht hs
          nextF := nextF.push t
          for c in checks do
            if !(found.any (·.1 == c.name)) && c.invariant != c.test t then
              found := found.push (c.name, depth + 1, ht)
    depth := depth + 1
    frontier := nextF
    IO.eprintln s!"  depth {depth}: {frontier.size} new, {parent.size} seen"
    if frontier.isEmpty then complete := true; break
    if parent.size > maxStates then break
  let out := found.toList.map fun (n, d, h) => (n, d, replay next label s0 (pathTo parent root h))
  return ⟨parent.size, depth, complete, out⟩

/-- Print a result against its checks. -/
def report {σ : Type} (checks : List (Check σ)) (r : Result) (secs : Nat) : IO Unit := do
  IO.println s!"{r.states} states to depth {r.depth}{if r.complete then " (every reachable state)" else ""}, in {secs} s"
  for c in checks do
    match r.found.find? (·.1 == c.name) with
    | some (_, d, steps) =>
      IO.println s!"{if c.invariant then "COUNTEREXAMPLE" else "witness"}: {c.name} (depth {d})"
      for (st, i) in steps.zipIdx do IO.println s!"  {i + 1}. {st}"
    | none =>
      IO.println s!"{if c.invariant then "holds" else "NOT REACHED"}: {c.name}{if c.invariant then (if r.complete then "" else " up to the bound") else ""}"

end SysModel
