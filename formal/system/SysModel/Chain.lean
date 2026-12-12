import Owner.Model

/-!
# The owner on one chain, finite

`Owner.State` keeps its slots and trees as functions, which a search can neither compare nor hash. `Chain` is the
same state as plain data: whether the owner exists on the chain, its admin key, its counter and its three slots. The
first scope enrols no trees, so `Chain` has none.

Signatures are symbolic: a signature is its key and its message (`enc`), and `symWorld` is the `Owner.World` whose
verifier accepts exactly that. A signature can be copied but not made without the key: in the model, the attacker
only ever holds signatures it has seen, and keys it has learnt.

- `Chain.apply_state`: applying an operation to the finite state is `Owner.applyOp` on the model's state.
- `Chain.admin_state`: an admin call on the finite state is `Owner.step` on the model's state, under `symWorld`.
-/

namespace SysModel

open Owner

instance : Hashable Owner.Key := ⟨fun k => mixHash (hash k.verifier) (hash k.key)⟩
instance : Hashable Owner.Held := ⟨fun h => mixHash (hash h.key) (hash h.setting)⟩
instance : Hashable Owner.Op := ⟨fun
  | .set i was k => mixHash 1 (mixHash (hash i.val) (mixHash (hash was) (hash k)))
  | .update k r => mixHash 2 (mixHash (hash k) (hash r))⟩

/-! ## Symbolic signatures -/

def encKey : Option Key → List Nat
  | none => [0]
  | some k => [1, k.verifier, k.key]

def encOp : Op → List Nat
  | .set i was k => [0, i.val] ++ encKey was ++ encKey k
  | .update k r => [2, k.verifier, k.key, if r then 1 else 0]

def encSigned : Signed → List Nat
  | .admin owner number op => [0, owner, number] ++ encOp op
  | .tree chain owner safe i setting root height start => [1, chain, owner, safe, i.val, setting, root, height, start]
  | .message chain owner safe i setting h => [2, chain, owner, safe, i.val, setting, h]

/-- The signature of `m` by key `k`: the key and the message. -/
def enc (k : Key) (m : Signed) : Sig := [k.verifier, k.key] ++ encSigned m

/-- The verifiers, symbolic: a signature counts exactly when it is the key's signature of the message. No tree
signs anything in the first scope. -/
def symWorld : World where
  verify k m sig := sig == enc k m
  wots _ _ _ _ _ _ _ _ _ _ := false

/-! ## The owner on one chain -/

/-- The owner on one chain: `live` once it exists there. -/
structure Chain where
  live : Bool
  admin : Key
  counter : Nat
  s0 : Option Held
  s1 : Option Held
  s2 : Option Held
  deriving DecidableEq, Hashable

/-- A chain where the owner doesn't exist yet. Its first setup makes it with the first admin key. -/
def Chain.fresh (first : Key) : Chain := ⟨false, first, 0, none, none, none⟩

def Chain.slot (c : Chain) : Slot → Option Held
  | ⟨0, _⟩ => c.s0
  | ⟨1, _⟩ => c.s1
  | ⟨_ + 2, _⟩ => c.s2

def Chain.setSlot (c : Chain) (i : Slot) (v : Option Held) : Chain :=
  match i with
  | ⟨0, _⟩ => { c with s0 := v }
  | ⟨1, _⟩ => { c with s1 := v }
  | ⟨_ + 2, _⟩ => { c with s2 := v }

/-- The model's state of the owner on this chain. -/
def Chain.state (c : Chain) : State := ⟨c.admin, c.counter, c.slot, fun _ _ => none⟩

/-- `Owner.applyOp`, on the finite state. -/
def Chain.apply (c : Chain) : Op → Chain
  | .set i was k =>
    if (c.slot i).map Held.key = was then { c.setSlot i (k.map fun key => ⟨key, c.counter + 1⟩) with counter := c.counter + 1 }
    else { c with counter := c.counter + 1 }
  | .update key reset =>
    if reset then { c with admin := key, counter := c.counter + 1, s0 := none, s1 := none, s2 := none }
    else { c with admin := key, counter := c.counter + 1 }

theorem Chain.apply_state (c : Chain) (op : Op) : (c.apply op).state = applyOp c.state op := by
  cases op with
  | set i was k =>
    by_cases h : (c.slot i).map Held.key = was
    · simp only [Chain.state, applyOp, Chain.apply, h, if_true, State.mk.injEq]
      match i with
      | ⟨0, _⟩ | ⟨1, _⟩ | ⟨2, _⟩ =>
        refine ⟨by first | rfl | trivial, by first | rfl | trivial, ?_, by first | rfl | trivial⟩
        funext j
        match j with
        | ⟨0, _⟩ | ⟨1, _⟩ | ⟨2, _⟩ => simp [Chain.setSlot, Chain.slot, Owner.setSlot]
    · simp [Chain.state, applyOp, Chain.apply, h]
      funext j
      match j with
      | ⟨0, _⟩ | ⟨1, _⟩ | ⟨2, _⟩ => rfl
  | update key reset =>
    cases reset
    · rfl
    · simp only [Chain.state, applyOp, State.mk.injEq]
      refine ⟨rfl, rfl, ?_, trivial⟩
      funext j
      match j with
      | ⟨0, _⟩ | ⟨1, _⟩ | ⟨2, _⟩ => rfl

/-- What an admin call needs besides the admin key's signature: for an update to another key, that key's signature
of the same message (`Owner.newKeyOk`). -/
def Chain.newKeyOk (c : Chain) (m : Signed) (newSig : Sig) : Op → Bool
  | .set _ _ _ => true
  | .update key _ => decide (key = c.admin) || newSig == enc key m

/-- An admin call on this chain: `none` when it reverts. -/
def Chain.admin? (c : Chain) (owner : Nat) (op : Op) (sig newSig : Sig) : Option Chain :=
  if sig = enc c.admin (.admin owner (c.counter + 1) op)
      ∧ c.newKeyOk (.admin owner (c.counter + 1) op) newSig op = true
  then some (c.apply op) else none

/-- An admin call on the finite state is the model's step, under the symbolic verifiers. -/
theorem Chain.admin_state (c : Chain) (e : Env) (op : Op) (sig newSig : Sig) :
    (c.admin? e.owner op sig newSig).map Chain.state = step symWorld e c.state (.admin op sig newSig) := by
  have hn : c.newKeyOk (.admin e.owner (c.counter + 1) op) newSig op
      = Owner.newKeyOk symWorld c.state (.admin e.owner (c.counter + 1) op) newSig op := by
    cases op <;> rfl
  simp only [Chain.admin?, Owner.step, hn]
  show Option.map Chain.state (if _ then _ else _) =
    if (sig == enc c.admin (.admin e.owner (c.counter + 1) op)) = true
        ∧ Owner.newKeyOk symWorld c.state (.admin e.owner (c.counter + 1) op) newSig op = true
    then some (applyOp c.state op) else none
  by_cases h : sig = enc c.admin (.admin e.owner (c.counter + 1) op) <;>
    simp [h, Chain.apply_state]

end SysModel
