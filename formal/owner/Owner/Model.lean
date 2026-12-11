/-!
# The owner's state machine: one admin key, three device slots

A model of the next owner contract, written before the contract. It states what the contract stores, which calls
change it, and which signatures count for a Safe.

- **The admin key** comes from the member's recovery words. It only manages keys: it fills and empties the device
  slots and can replace itself. Nothing counts for a Safe because the admin key signed it.
- **Three device slots** each hold a device's key, or nothing. A slot remembers the number of the admin operation
  that filled it, its *setting*.
- **One counter** counts the admin operations applied so far, and so numbers them from 1: an operation is signed for
  the number after the counter's value and applies only while the counter has that value. It names the owner and no
  chain, so one signature applies on every chain.
- **Trees** hold a device's one-time keys for one Safe. A device key enrols them; they name the slot's setting and
  the chain.

What the model leaves out: how messages are hashed (it treats a signed message as its fields), field sizes, gas,
and the owner's address (a parameter here; the factory derives it from the first admin key).
-/

namespace Owner

/-- A key together with the verifier contract that checks its signatures. -/
structure Key where
  verifier : Nat
  key : Nat
deriving DecidableEq

/-- A device slot: 1, 2 or 3 in the contract, 0, 1 or 2 here. -/
abbrev Slot := Fin 3

/-- What a slot holds: a device's key and its setting, the number of the admin operation that put it there. -/
structure Held where
  key : Key
  setting : Nat
deriving DecidableEq

/-- An operation tree: one device's one-time keys for one Safe. It covers `2 ^ (height - 1)` Safe nonces from
`start`, two keys per nonce, and names the setting of the slot whose key enrolled it. -/
structure Tree where
  root : Nat
  setting : Nat
  start : Nat
  height : Nat
deriving DecidableEq

/-- What the owner stores. `trees safe slot` is the slot's tree for a Safe. -/
structure State where
  admin : Key
  counter : Nat
  slots : Slot → Option Held
  trees : Nat → Slot → Option Tree

/-- A new owner: the first admin key, counter 0, empty slots, no trees. -/
def init (admin : Key) : State := ⟨admin, 0, fun _ => none, fun _ _ => none⟩

/-- What the admin key signs. -/
inductive Op where
  /-- give a slot a key, or with `none` empty it, if it holds the key `was` (`none`: if it is empty) -/
  | set (slot : Slot) (was key : Option Key)
  /-- replace the admin key; with `reset`, also empty every slot -/
  | update (key : Key) (reset : Bool)
deriving DecidableEq

/-- The three kinds of message a key signs, as the fields they name. The contract hashes these fields under one
tag per kind; the model takes the fields themselves, so two messages are equal only if every field is.

An admin message names the owner and the operation's number, and no chain. A tree and a device's message name the
chain, the Safe, the slot and the slot's setting. -/
inductive Signed where
  | admin (owner number : Nat) (op : Op)
  | tree (chain owner safe : Nat) (slot : Slot) (setting root height start : Nat)
  | message (chain owner safe : Nat) (slot : Slot) (setting hash : Nat)
deriving DecidableEq

/-- A signature's bytes. -/
abbrev Sig := List Nat

/-- A Safe transaction: its nonce, and everything else it says. -/
structure SafeTx where
  nonce : Nat
  rest : Nat
deriving DecidableEq

/-- The answers of the verifier contracts. They are the same at every moment: a verifier is code without storage. -/
structure World where
  /-- whether `key`'s verifier accepts `sig` as the key's signature of the message -/
  verify : Key → Signed → Sig → Bool
  /-- whether the one-time verifier accepts `sig` as the signature of a Safe transaction by key `index` of the tree
  with this root, made for (chain, owner, safe, slot, setting, start) -/
  wots : (root chain owner safe : Nat) → Slot → (setting start index : Nat) → SafeTx → Sig → Bool

/-- Where and when the owner is asked: the chain, the owner's own address, and which messages each Safe has
approved on-chain at that moment. -/
structure Env where
  chain : Nat
  owner : Nat
  approved : Nat → Nat → Bool

/-- A call that may change the owner's state. Anyone may send either; only the signature inside counts. -/
inductive Call where
  /-- an admin operation with the admin key's signature, and for an update the new key's signature -/
  | admin (op : Op) (sig newSig : Sig)
  /-- a tree for a Safe, with the signature of the slot's device key -/
  | enrol (safe : Nat) (slot : Slot) (root height start : Nat) (sig : Sig)

/-- `slots` with slot `i` replaced. -/
def setSlot (slots : Slot → Option Held) (i : Slot) (v : Option Held) : Slot → Option Held :=
  fun j => if j = i then v else slots j

/-- `trees` with the tree of (`safe`, `i`) replaced. -/
def setTree (trees : Nat → Slot → Option Tree) (safe : Nat) (i : Slot) (t : Tree) : Nat → Slot → Option Tree :=
  fun a j => if a = safe ∧ j = i then some t else trees a j

/-- What an admin operation does. Every operation uses up one number, the counter's value plus one. A key put into
a slot is marked with the operation's number, so no setting is 0. A set applies only to the slot it expects: when
the slot holds another key than `was`, or is empty while `was` names one, or holds one while `was` is `none`, the
operation uses up its number and changes nothing else. -/
def applyOp (s : State) : Op → State
  | .set i was k =>
    { s with counter := s.counter + 1,
             slots := if (s.slots i).map Held.key = was then setSlot s.slots i (k.map fun key => ⟨key, s.counter + 1⟩)
               else s.slots }
  | .update key reset =>
    { s with admin := key, counter := s.counter + 1, slots := if reset then fun _ => none else s.slots }

/-- An update to another key also carries that key's signature of the same message. -/
def newKeyOk (w : World) (s : State) (m : Signed) (newSig : Sig) : Op → Bool
  | .set _ _ _ => true
  | .update key _ => decide (key = s.admin) || w.verify key m newSig

/-- Within one setting a tree's first nonce only grows. A tree of another setting sets no bound. -/
def startOk : Option Tree → Nat → Nat → Bool
  | none, _, _ => true
  | some t, setting, start => decide (t.setting ≠ setting ∨ t.start < start)

/-- One call. `none` means the call reverts and nothing changes. -/
def step (w : World) (e : Env) (s : State) : Call → Option State
  | .admin op sig newSig =>
    if w.verify s.admin (.admin e.owner (s.counter + 1) op) sig = true
        ∧ newKeyOk w s (.admin e.owner (s.counter + 1) op) newSig op = true
    then some (applyOp s op) else none
  | .enrol safe i root height start sig =>
    match s.slots i with
    | none => none
    | some h =>
      if height ≠ 0 ∧ startOk (s.trees safe i) h.setting start = true
          ∧ w.verify h.key (.tree e.chain e.owner safe i h.setting root height start) sig = true
      then some { s with trees := setTree s.trees safe i ⟨root, h.setting, start, height⟩ }
      else none

/-- `Steps w e s s'`: some calls lead from `s` to `s'` on one chain. -/
inductive Steps (w : World) (e : Env) : State → State → Prop where
  | refl (s : State) : Steps w e s s
  | tail {s t u : State} (c : Call) : Steps w e s t → step w e t c = some u → Steps w e s u

/-- A list of calls, all of which succeed. -/
def run (w : World) (e : Env) : State → List Call → Option State
  | s, [] => some s
  | s, c :: cs =>
    match step w e s c with
    | none => none
    | some t => run w e t cs

/-! ## What counts for a Safe -/

/-- A question to the owner (EIP-1271): does this count for the Safe? -/
inductive Query where
  /-- a Safe transaction, signed by one of the two one-time keys its nonce has in a slot's tree -/
  | tx (safe : Nat) (slot : Slot) (which : Fin 2) (tx : SafeTx) (sig : Sig)
  /-- a Safe message, signed by a slot's device key -/
  | message (safe : Nat) (slot : Slot) (hash : Nat) (sig : Sig)
  /-- a Safe message the Safe approved on-chain -/
  | approved (safe hash : Nat)

/-- A transaction counts when the slot holds a key, the Safe's tree for the slot was enrolled under the slot's
setting, the tree covers the transaction's nonce, and the one-time verifier accepts the signature for the key that
belongs to this nonce. -/
def txCounts (w : World) (e : Env) (s : State) (safe : Nat) (i : Slot) (which : Fin 2) (tx : SafeTx) (sig : Sig) :
    Bool :=
  match s.slots i, s.trees safe i with
  | some h, some t =>
    decide (t.setting = h.setting ∧ t.start ≤ tx.nonce ∧ tx.nonce - t.start < 2 ^ (t.height - 1))
      && w.wots t.root e.chain e.owner safe i t.setting t.start ((tx.nonce - t.start) * 2 + which.val) tx sig
  | _, _ => false

/-- A message counts when the slot's key signed it for the slot's setting. -/
def messageCounts (w : World) (e : Env) (s : State) (safe : Nat) (i : Slot) (hash : Nat) (sig : Sig) : Bool :=
  match s.slots i with
  | some h => w.verify h.key (.message e.chain e.owner safe i h.setting hash) sig
  | none => false

/-- The owner's answer. -/
def counts (w : World) (e : Env) (s : State) : Query → Bool
  | .tx safe i which tx sig => txCounts w e s safe i which tx sig
  | .message safe i hash sig => messageCounts w e s safe i hash sig
  | .approved safe hash => e.approved safe hash

end Owner
