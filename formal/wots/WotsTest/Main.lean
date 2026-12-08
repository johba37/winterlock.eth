import Wots.Spec
import WotsTest.Hash
import Lean.Data.Json

/-!
# Differential test of the specification

Reads cases (`test/gen_cases.py` writes them, with the result of the deployed bytecode on a local EVM and, for some,
of the Python signer) and checks that `Wots.sharedComputeRoot`, run with real keccak256 and SHA-256, gives the same
result for every case. A test, not a proof: it shows that the specification says what the code does on these inputs.
-/

open Lean Wots WotsTest

def hashes : Hashes := { keccak256 := hashWords keccak256, sha256 := hashWords sha256 }

def hexDigit (c : Char) : Option Nat :=
  if '0' ≤ c ∧ c ≤ '9' then some (c.toNat - '0'.toNat)
  else if 'a' ≤ c ∧ c ≤ 'f' then some (c.toNat - 'a'.toNat + 10)
  else if 'A' ≤ c ∧ c ≤ 'F' then some (c.toNat - 'A'.toNat + 10)
  else none

def strip0x (s : String) : String := if s.startsWith "0x" then s.drop 2 else s

def parseNat (s : String) : Option Nat :=
  (strip0x s).foldl (fun acc c => do let a ← acc; let d ← hexDigit c; pure (a * 16 + d)) (some 0)

def parseBytes (s : String) : Option (List UInt8) := do
  let cs := (strip0x s).toList
  if cs.length % 2 ≠ 0 then none
  let rec go : List Char → Option (List UInt8)
    | [] => some []
    | a :: b :: rest => do
      let hi ← hexDigit a; let lo ← hexDigit b; let tl ← go rest; pure ((hi * 16 + lo).toUInt8 :: tl)
    | _ => none
  go cs

/-- The call as the ABI decoder sees it: a `uint128` argument above 128 bits reverts before the function runs. -/
def call (params seed keyIndex message : Nat) (sig : List UInt8) : Result :=
  if 2 ^ 128 ≤ seed then .revert else sharedComputeRoot hashes params seed keyIndex message sig

def showResult : Result → String
  | .revert => "revert"
  | .word w => "0x" ++ hexOf (wordBytes w)

def main (args : List String) : IO UInt32 := do
  -- known answers for the test hashes
  let kEmpty := hexOf (keccak256 ByteArray.empty)
  let sAbc := hexOf (sha256 "abc".toUTF8)
  if kEmpty != "c5d2460186f7233c927e7db2dcc703c0e500b653ca82273b7bfad8045d85a470" ||
     sAbc != "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad" then
    IO.eprintln s!"hash self-test failed: {kEmpty} {sAbc}"
    return 2
  let path := args.headD "test/cases.json"
  let text ← IO.FS.readFile path
  let json ← IO.ofExcept (Json.parse text)
  let cases ← IO.ofExcept (json.getArr?)
  let mut ok := 0
  let mut bad := 0
  for c in cases do
    let get (k : String) : String := (c.getObjValAs? String k).toOption.getD ""
    let some params := parseNat (get "params") | throw (IO.userError "params")
    let some seed := parseNat (get "seed") | throw (IO.userError "seed")
    let some keyIndex := parseNat (get "keyIndex") | throw (IO.userError "keyIndex")
    let some message := parseNat (get "message") | throw (IO.userError "message")
    let some sig := parseBytes (get "sig") | throw (IO.userError "sig")
    let expect := get "expect"
    let got := showResult (call params seed keyIndex message sig)
    if got == expect then ok := ok + 1
    else
      bad := bad + 1
      if bad ≤ 10 then IO.eprintln s!"MISMATCH {get "label"}: expected {expect}, spec gives {got}"
  IO.println s!"{ok} of {ok + bad} cases agree"
  return if bad == 0 then 0 else 1
