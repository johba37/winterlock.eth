import Owner.Model

/-!
# An example run

An extension, a lost phone, a new key type, a scare: the model run on seven calls, with the state checked after
each stage. The world here accepts every signature, so the example shows the bookkeeping only; what a signature has
to be is the subject of `Owner.Props`.
-/

namespace Owner.Example

/-- A world in which every verifier accepts everything. -/
def W : World := ⟨fun _ _ _ => true, fun _ _ _ _ _ _ _ _ _ _ => true⟩

def E : Env := ⟨1, 99, fun _ _ => false⟩

def K : Key := ⟨1, 10⟩
def K2 : Key := ⟨2, 20⟩
def Q : Key := ⟨1, 30⟩
def Ext : Key := ⟨1, 11⟩
def Phone : Key := ⟨1, 12⟩

/-- Safe 7. The extension is in slot 0, the phone in slot 1 (slots 1 and 2 in the contract). The same run on the
contract: `test_example` in `contracts/test/AdminOwner.t.sol`. -/
def calls : List Call :=
  [ .admin (.set 0 none (some Ext)) [] [],         -- operation 1: empty slot 0 holds the extension's key
    .enrol 7 0 100 3 0 [],                        -- the extension enrols a tree for Safe 7
    .admin (.set 1 none (some Phone)) [] [],      -- operation 2: empty slot 1 holds the phone's key
    .enrol 7 1 200 3 0 [],                        -- the phone enrols a tree for Safe 7
    .admin (.set 1 (some Phone) none) [] [],      -- operation 3: the phone is lost, its slot is emptied
    .admin (.update K2 false) [] [],              -- operation 4: a keep update to another admin key
    .admin (.update Q true) [] [] ]               -- operation 5: a reset update

/-- The admin key, the counter and the two slots after the first `n` calls. -/
def keysAfter (n : Nat) : Option (Key × Nat × Option Held × Option Held) :=
  (run W E (init K) (calls.take n)).map fun s => (s.admin, s.counter, s.slots 0, s.slots 1)

/-- Whether a transaction of Safe 7 with nonce 1 counts through the tree of `slot` after the first `n` calls. -/
def txAfter (n : Nat) (slot : Slot) : Option Bool :=
  (run W E (init K) (calls.take n)).map fun s => counts W E s (.tx 7 slot 0 ⟨1, 0⟩ [])

-- both devices paired, both trees count
example : keysAfter 4 = some (K, 2, some ⟨Ext, 1⟩, some ⟨Phone, 2⟩) := by decide
example : txAfter 4 0 = some true := by decide
example : txAfter 4 1 = some true := by decide

-- the phone's slot is cleared: its tree stops counting, the extension's still counts
example : keysAfter 5 = some (K, 3, some ⟨Ext, 1⟩, none) := by decide
example : txAfter 5 0 = some true := by decide
example : txAfter 5 1 = some false := by decide

-- an empty slot enrols nothing, whatever the signature
example : (run W E (init K) (calls.take 5 ++ [.enrol 7 1 300 3 9 []])).isNone = true := by decide

-- the keep update: another admin key, the extension's tree still counts
example : keysAfter 6 = some (K2, 4, some ⟨Ext, 1⟩, none) := by decide
example : txAfter 6 0 = some true := by decide

-- the reset update: another admin key, every slot empty, nothing counts
example : keysAfter 7 = some (Q, 5, none, none) := by decide
example : txAfter 7 0 = some false := by decide

-- pairing the extension again is a new setting, number 6; its old tree, made under setting 1, does not count
example : (run W E (init K) (calls ++ [.admin (.set 0 none (some Ext)) [] []])).map
    (fun s => (s.slots 0, counts W E s (.tx 7 0 0 ⟨1, 0⟩ []))) = some (some ⟨Ext, 6⟩, false) := by decide

-- an operation that expects the extension's key in slot 0, after the reset emptied it, uses up number 6 and
-- changes nothing
example : (run W E (init K) (calls ++ [.admin (.set 0 (some Ext) (some Phone)) [] []])).map
    (fun s => (s.counter, s.slots 0)) = some (6, none) := by decide

end Owner.Example
