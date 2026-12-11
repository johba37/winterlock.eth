import OwnerEvm.Spec
import Lean.Data.Json

/-!
# The shared vectors against the proof's definitions

Every value in `core/tests/vectors/admin_owner.json` (AdminOwner's digests, seeds and Safe hashes) and every Safe
transaction and message in `core/tests/vectors/safe.json`, computed with the definitions the bytecode proof states
(`OwnerEvm.Spec`: `digest`, `seed`, `safeTxHash`, `safeMessageHash`). The Rust core reads both files, the contract's
tests the first and the app's tests the second, so they are held to the same definitions.

Run from `formal/owner-evm` after `lake build`: `lake env lean test/vectors.lean`. It fails, naming the value, when a
vector disagrees.
-/

open Lean OwnerEvm

namespace Vectors

def hexDigit (c : Char) : Except String Nat :=
  if '0' ≤ c ∧ c ≤ '9' then .ok (c.toNat - '0'.toNat)
  else if 'a' ≤ c ∧ c ≤ 'f' then .ok (c.toNat - 'a'.toNat + 10)
  else if 'A' ≤ c ∧ c ≤ 'F' then .ok (c.toNat - 'A'.toNat + 10)
  else .error s!"not a hex digit: {c}"

def hexDigits (s : String) : Except String (List Nat) :=
  if s.startsWith "0x" then (s.toList.drop 2).mapM hexDigit else .error s!"not hex: {s}"

/-- A hex string's value. -/
def hexNat (s : String) : Except String Nat := do
  return (← hexDigits s).foldl (fun a d => a * 16 + d) 0

/-- A hex string's bytes. -/
def hexBytes (s : String) : Except String (List Nat) := do
  let ds ← hexDigits s
  unless ds.length % 2 = 0 do throw s!"odd length: {s}"
  return (List.range (ds.length / 2)).map fun i => ds[2 * i]! * 16 + ds[2 * i + 1]!

/-- A field as a number: a JSON number, a decimal string, a hex string, or a boolean (1 or 0). -/
def num (j : Json) (k : String) : Except String Nat := do
  match ← j.getObjVal? k with
  | .num n => if n.exponent = 0 ∧ 0 ≤ n.mantissa then return n.mantissa.toNat else throw s!"{k}: not a number"
  | .str s => if s.startsWith "0x" then hexNat s else
      match s.toNat? with | some n => return n | none => throw s!"{k}: not a number: {s}"
  | .bool b => return if b then 1 else 0
  | _ => throw s!"{k}: not a number"

def str (j : Json) (k : String) : Except String String := do (← j.getObjVal? k).getStr?

def arr (j : Json) (k : String) : Except String (List Json) := do return (← (← j.getObjVal? k).getArr?).toList

/-- A device slot, 1 to 3 in the files. -/
def slot (j : Json) : Except String Owner.Slot := do
  let s ← num j "slot"
  if h : 1 ≤ s ∧ s ≤ 3 then return ⟨s - 1, by omega⟩ else throw s!"slot {s}"

/-- One check: what the file says, and what the definition gives. -/
structure Check where
  name : String
  expected : Nat
  computed : Nat

def admin (i : Nat) (j : Json) : Except String (List Check) := do
  let owner ← num j "owner"
  let number ← num j "number"
  let key : Owner.Key := ⟨← num j "verifier", ← num j "key"⟩
  let op ← match ← str j "op" with
    | "set" => do
      let s ← slot j
      let was : Owner.Key := ⟨← num j "was_verifier", ← num j "was_key"⟩
      pure (Owner.Op.set s (if was.key = 0 then none else some was) (if key.key = 0 then none else some key))
    | "update" => do pure (Owner.Op.update key ((← num j "reset") = 1))
    | o => throw s!"op {o}"
  return [⟨s!"admin[{i}].digest", ← num j "digest", digest (.admin owner number op)⟩]

def tree (i : Nat) (j : Json) : Except String (List Check) := do
  let (c, o, sf, s, st) := (← num j "chain", ← num j "owner", ← num j "safe", ← slot j, ← num j "setting")
  let start ← num j "start"
  return [⟨s!"trees[{i}].digest", ← num j "digest",
      digest (.tree c o sf s st (← num j "root") (← num j "height") start)⟩,
    ⟨s!"trees[{i}].seed", ← num j "seed", seed c o sf s st start⟩]

def message (i : Nat) (j : Json) : Except String (List Check) := do
  return [⟨s!"messages[{i}].digest", ← num j "digest",
    digest (.message (← num j "chain") (← num j "owner") (← num j "safe") (← slot j) (← num j "setting")
      (← num j "hash"))⟩]

/-- A Safe transaction: the nine words before the nonce, the data as its hash. -/
def safeTx (name : String) (j t : Json) : Except String (List Check) := do
  let data ← hexBytes (← str t "data")
  let fs := [← num t "to", ← num t "value", Hk data, ← num t "operation", ← num t "safe_tx_gas",
    ← num t "base_gas", ← num t "gas_price", ← num t "gas_token", ← num t "refund_receiver"]
  return [⟨name, ← num j "hash",
    safeTxHash (← num j "chain") (← num j "safe") (fs.flatMap (be 32)) (← num t "nonce")⟩]

def safeMessage (name : String) (j : Json) (hash : String) : Except String (List Check) := do
  return [⟨name, ← num j hash, safeMessageHash (← num j "chain") (← num j "safe") (← num j "message_hash")⟩]

def indexed (xs : List Json) (f : Nat → Json → Except String (List Check)) : Except String (List Check) := do
  return (← (List.range xs.length).zip xs |>.mapM fun (i, x) => f i x).flatten

def ownerChecks (j : Json) : Except String (List Check) := do
  return (← indexed (← arr j "admin") admin) ++ (← indexed (← arr j "trees") tree) ++
    (← indexed (← arr j "messages") message) ++
    (← indexed (← arr j "safe_txs") fun i x => do safeTx s!"safe_txs[{i}].hash" x (← x.getObjVal? "tx")) ++
    (← indexed (← arr j "safe_messages") fun i x => safeMessage s!"safe_messages[{i}].hash" x "hash")

def safeChecks (j : Json) : Except String (List Check) := do
  return (← indexed (← arr j "cases") fun i x => do safeTx s!"cases[{i}].hash" x (← x.getObjVal? "tx")) ++
    (← indexed (← arr j "safe_messages") fun i x => safeMessage s!"safe_messages[{i}].safe_message_hash" x
      "safe_message_hash")

def hex (n : Nat) : String := "0x" ++ String.ofList (Nat.toDigits 16 n)

def run (path : String) (checks : Json → Except String (List Check)) : IO Nat := do
  let j ← IO.ofExcept (Json.parse (← IO.FS.readFile path))
  let cs ← IO.ofExcept (checks j)
  let bad := cs.filter fun c => c.expected ≠ c.computed
  for c in bad do
    IO.eprintln s!"{path}: {c.name} is {hex c.expected}, the definition gives {hex c.computed}"
  unless bad.isEmpty do throw (IO.userError s!"{path}: {bad.length} of {cs.length} values disagree")
  return cs.length

end Vectors

#eval show IO Unit from do
  let a ← Vectors.run "../../core/tests/vectors/admin_owner.json" Vectors.ownerChecks
  let b ← Vectors.run "../../core/tests/vectors/safe.json" Vectors.safeChecks
  IO.println s!"admin_owner.json: {a} values, safe.json: {b} values, all as the definitions give"
