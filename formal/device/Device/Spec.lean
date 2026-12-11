/-!
# The admin device's rules

What AdminOwner's admin device does with a request and with a record of its storage, over any owners `O`, digests `D`
and keys `K`, with numbers as natural numbers. `Code.lean` proves that `device/src/admin.rs`, as Aeneas translates it
(`Funs.lean`), computes exactly these functions; `Run.lean` proves what they keep over every run of the device.

The device holds an admin key and a log of what that key signed: one digest per number, all for one owner. A request
(`Ask`) is decided (`decide`): refused, a record to write first, a signature, or nothing to do.
Every record, at start and after each write, is read (`read`): it changes the state, or it is one the device doesn't
write where it was found (`Damage`).
-/

namespace Device

/-- A pending move of the admin key to new words: the update's number and digest, and the new key. -/
structure Move (D K : Type) where
  number : Nat
  digest : D
  key : K
  deriving DecidableEq, Repr

/-- What the device knows. -/
structure St (O D K : Type) where
  key : K
  owner : O
  adopted : Option Nat
  ops : List (Nat × D)
  moving : Option (Move D K)
  moved : List K
  fresh : Option K
  deriving DecidableEq, Repr

inductive Rec (O D K : Type) where
  | op (number : Nat) (digest : D)
  | adopt (owner : O) (number : Nat)
  | pending (key : K)
  | move (number : Nat) (digest : D) (key : K)
  | abandon
  | switch
  deriving DecidableEq, Repr

inductive Ask (O D K : Type) where
  | op (owner : O) (number : Nat) (digest : D)
  | asNewKey (owner : O) (number : Nat) (digest : D)
  | newWords (key : K)
  | move (owner : O) (number : Nat) (digest : D) (key : K)
  | finish (number : Nat) (key : K)
  | abandon (number : Nat)
  deriving DecidableEq, Repr

inductive Refusal where
  | otherOwner | alreadyAdmin | signedForOwn | adoptedOnce | numberUsed | moving | notMoving | keyUsed | notFresh
  deriving DecidableEq, Repr

inductive Decision (O D K : Type) where
  | refuse (why : Refusal)
  | write (r : Rec O D K)
  | sign
  | done
  deriving DecidableEq, Repr

inductive Damage where
  | numberTwice | adoptedTwice | adoptedLate | whileMoving | moveTwice | nothingToAbandon | keyTwice | notFresh
  | nothingToSwitch
  deriving DecidableEq, Repr

variable {O D K : Type} [DecidableEq O] [DecidableEq D] [DecidableEq K]

/-- The digest recorded under number `n`: the first record of it. -/
def signed : List (Nat × D) → Nat → Option D
  | [], _ => none
  | (m, d) :: ops, n => if m = n then some d else signed ops n

/-- A device just set up with `key`, whose own owner is `owner`. -/
def St.new (key : K) (owner : O) : St O D K := ⟨key, owner, none, [], none, [], none⟩

/-- One digest per number. -/
def byNumber (ops : List (Nat × D)) (n : Nat) (d : D) : Decision O D K :=
  match signed ops n with
  | some d' => if d' = d then .sign else .refuse .numberUsed
  | none => .write (.op n d)

def decide (s : St O D K) : Ask O D K → Decision O D K
  | .op o n d =>
    if s.moving.isSome then .refuse .moving
    else if o ≠ s.owner then .refuse .otherOwner
    else byNumber s.ops n d
  | .asNewKey o n d =>
    if s.moving.isSome then .refuse .moving
    else match s.adopted with
      | none =>
        if o = s.owner then .refuse .alreadyAdmin
        else if s.ops ≠ [] then .refuse .signedForOwn
        else .write (.adopt o n)
      | some a =>
        if o ≠ s.owner ∨ n ≠ a then .refuse .adoptedOnce
        else byNumber s.ops n d
  | .newWords k =>
    if s.moving.isSome then .refuse .moving
    else if k = s.key ∨ k ∈ s.moved then .refuse .keyUsed
    else match s.fresh with
      | some k' => if k' = k then .done else .write (.pending k)
      | none => .write (.pending k)
  | .move o n d k =>
    match s.moving with
    | some m => if o = s.owner ∧ n = m.number ∧ d = m.digest ∧ k = m.key then .sign else .refuse .moving
    | none =>
      if o ≠ s.owner then .refuse .otherOwner
      else if s.fresh ≠ some k then .refuse .notFresh
      else if k = s.key ∨ k ∈ s.moved then .refuse .keyUsed
      else match signed s.ops n with
        | some _ => .refuse .numberUsed
        | none => .write (.move n d k)
  | .finish n k =>
    match s.moving with
    | some m => if n = m.number ∧ k = m.key then .write .switch else .refuse .notMoving
    | none => if s.adopted = some n ∧ s.key = k then .done else .refuse .notMoving
  | .abandon n =>
    match s.moving with
    | some m => if n = m.number then .write .abandon else .refuse .notMoving
    | none => .done

def read (s : St O D K) : Rec O D K → Except Damage (St O D K)
  | .op n d =>
    if s.moving.isSome then .error .whileMoving
    else if (signed s.ops n).isSome then .error .numberTwice
    else .ok { s with ops := s.ops ++ [(n, d)] }
  | .adopt o n =>
    if s.adopted.isSome then .error .adoptedTwice
    else if s.ops ≠ [] then .error .adoptedLate
    else .ok { s with owner := o, adopted := some n }
  | .pending k =>
    if s.moving.isSome then .error .whileMoving
    else if k = s.key ∨ k ∈ s.moved then .error .keyTwice
    else .ok { s with fresh := some k }
  | .move n d k =>
    if s.moving.isSome then .error .moveTwice
    else if s.fresh ≠ some k then .error .notFresh
    else if k = s.key ∨ k ∈ s.moved then .error .keyTwice
    else if (signed s.ops n).isSome then .error .numberTwice
    else .ok { s with ops := s.ops ++ [(n, d)], moving := some ⟨n, d, k⟩, moved := s.moved ++ [k] }
  | .abandon =>
    if s.moving.isNone then .error .nothingToAbandon
    else .ok { s with moving := none, fresh := none }
  | .switch =>
    match s.moving with
    | some m => .ok ⟨m.key, s.owner, some m.number, [(m.number, m.digest)], none, s.moved ++ [s.key], none⟩
    | none => .error .nothingToSwitch

end Device
