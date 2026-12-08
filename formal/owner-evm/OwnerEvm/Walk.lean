import OwnerEvm.Steps

/-!
# Walking the lifted program

`ow at h` inverts the straight-line nodes of a cut run one after another: stack and arithmetic instructions,
calldata, CHAINID, ADDRESS, memory writes and loads, SLOAD and SSTORE (the fork hypothesis is taken from the
context), CALLDATACOPY, GAS and LOG. It stops at KECCAK256, STATICCALL, a branch or a leaf.

`okec at h` takes one KECCAK256; `obr h with hc` takes a branch one of whose sides only reverts; `ocall h with …`
takes GAS-free STATICCALL.
-/

namespace OwnerEvm.Walk

open Lean Elab Tactic Meta

/-- Register instructions whose inversion `ri_<name> hd` states the next `St` outright. -/
private def plainOps : List String :=
  ["add", "mul", "sub", "div", "mod", "exp", "lt", "gt", "eq", "iszero", "and", "or", "xor", "not", "byte", "shl",
    "shr", "address", "caller", "callvalue", "calldataload", "calldatasize", "returndatasize", "pop", "mload",
    "mstore", "chainid", "calldatacopy"]

/-- How to invert a node: the lemma applied to the step, and how many values it binds before the state. -/
private def invStep (n : Expr) : MetaM (Option (Term × Nat)) := do
  let ri (s : String) : Ident := mkIdent (Name.mkSimple ("ri_" ++ s))
  let n ← whnfR n
  match n.getAppFnArgs with
  | (``Jaune.Ninst.push, _) => return some (← `($(ri "push")), 1)
  | (``Jaune.Ninst.reg, #[r]) =>
    let r ← whnfR r
    let some rc := r.getAppFn.constName? | return none
    match rc.componentsRev.head!.toString with
    | "dup" => return some (← `($(ri "dup") rfl), 1)
    | "swap" => return some (← `($(ri "swap") rfl), 1)
    | "sload" => return some (← `($(ri "sload") (by assumption)), 1)
    | "sstore" => return some (← `($(ri "sstore") (by assumption)), 1)
    | "gas" => return some (← `($(ri "gas")), 2)
    | "log" =>
      let k := (← whnf (← mkAppM ``Fin.val #[r.appArg!])).rawNatLit?
      match k with
      | some 2 => return some (← `($(ri "log2_post")), 1)
      | some 3 => return some (← `($(ri "log3")), 1)
      | _ => return none
    | o => if plainOps.contains o then return some (← `($(ri o)), 1) else return none
  | _ => return none

private def cutTree? (ty : Expr) : Option Expr :=
  let (c, args) := ty.getAppFnArgs
  if c == ``Blanc.Lift.SFunc.RunCut && args.size == 6 then some args[4]! else none

/-- One step of the named run. `false` if the node is not one the walker takes. -/
def stepTac (h : Ident) : TacticM Bool :=
  withMainContext do withFreshMacroScope do
  let ld ← getLocalDeclFromUserName h.getId
  let ty := (← instantiateMVars ld.type).cleanupAnnotations
  let some f := cutTree? ty | return false
  let f ← whnfD f
  match f.getAppFnArgs with
  | (``Blanc.Lift.SFunc.dest, _) =>
    evalTactic (← `(tactic| (replace $h:ident := Blanc.Lift.ric_dest $h
                             obtain ⟨_, $h:ident⟩ := $h)))
    return true
  | (``Blanc.Lift.SFunc.next, #[n, _]) =>
    let some (lem, binds) ← invStep n | return false
    let rflPat := mkIdent `rfl
    if binds == 2 then
      evalTactic (← `(tactic| (replace $h:ident := Blanc.Lift.ric_next $h
                               obtain ⟨_, hd, $h:ident⟩ := $h
                               obtain ⟨_, _, $rflPat:ident⟩ := $lem hd
                               clear hd)))
    else
      evalTactic (← `(tactic| (replace $h:ident := Blanc.Lift.ric_next $h
                               obtain ⟨_, hd, $h:ident⟩ := $h
                               obtain ⟨_, $rflPat:ident⟩ := $lem hd
                               clear hd)))
    return true
  | _ => return false

/-- Every straight-line node of the run, up to KECCAK256, STATICCALL, a branch or a leaf. -/
syntax (name := owStx) "ow" " at " ident : tactic

@[tactic owStx] def evalOw : Tactic := fun stx => do
  let h : Ident := ⟨stx[2]⟩
  let mut i := 0
  while i < 100000 do
    unless ← stepTac h do break
    i := i + 1

end OwnerEvm.Walk

namespace OwnerEvm

open Jaune Blanc Blanc.Lift

/-- One KECCAK256. -/
macro "okec" " at " h:ident : tactic =>
  `(tactic| (replace $h:ident := ric_next $h
             obtain ⟨_, hd, $h:ident⟩ := $h
             obtain ⟨_, $(Lean.mkIdent `rfl):ident⟩ := ri_keccak hd
             clear hd))

/-- A branch one of whose sides only reverts: the run goes on in the other, with the condition as `hc`. -/
macro "obr " h:ident " with " hc:ident : tactic =>
  `(tactic| (rcases ric_branch $h with ⟨$hc, _, $h⟩ | ⟨$hc, _, $h⟩ <;>
             first
               | exact (SFunc.RunCutP.false_of_noOk $h (by decide)).elim
               | skip))

/-- A two-way branch into another lifted function (`.branchTo`), which is run in place. -/
macro "obrto " h:ident " with " hc:ident : tactic =>
  `(tactic| rcases ric_branchTo (by decide) rfl $h with ⟨$hc, _, $h⟩ | ⟨$hc, _, $h⟩)

/-- A STATICCALL (GAS is taken by `ow`): the flag, the returned bytes, what the step leaves, the bound on the
returned bytes, for a set flag the answered message, and that code-bearing accounts keep their code. -/
macro "ocall " h:ident " with " d:ident flag:ident out:ident hpost:ident hlen:ident hans:ident hcode:ident :
    tactic =>
  `(tactic| (replace $h:ident := ric_next $h
             obtain ⟨$d, hd, $h:ident⟩ := $h
             obtain ⟨$flag, $out, $hpost, $hlen, $hans⟩ := ri_staticcall_bounded (by assumption) hd
             have $hcode := staticcall_code hd
             clear hd
             rw [StaticCallPost.eq_St $hpost] at $h:ident))

end OwnerEvm
