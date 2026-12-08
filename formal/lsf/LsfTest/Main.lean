import LeanSphincsF.Spec
import LsfTest.Hash

/-!
# Differential test: the specification against the Rust core

Reads a file of cases, one per line: the hex of a call (key | message | signature) and the Rust core's verdict,
`1` valid or `0` not (`gen/`, `cargo run --release`). Runs `LeanSphincsF.verifyCall` with an executable keccak256 on
each and reports every case where the two differ. Exit code 0 only when they agree on all.
-/

open LeanSphincsF LsfTest

def hexVal (c : Char) : Nat :=
  if '0' ≤ c ∧ c ≤ '9' then c.toNat - '0'.toNat
  else if 'a' ≤ c ∧ c ≤ 'f' then c.toNat - 'a'.toNat + 10
  else if 'A' ≤ c ∧ c ≤ 'F' then c.toNat - 'A'.toNat + 10
  else 0

def parseHex (s : String) : List Nat :=
  let cs := s.toList
  let cs := if cs.take 2 == ['0', 'x'] then cs.drop 2 else cs
  let rec go : List Char → List Nat
    | a :: b :: rest => (16 * hexVal a + hexVal b) :: go rest
    | _ => []
  go cs

def main (args : List String) : IO UInt32 := do
  let some path := args.head? | IO.eprintln "usage: lsf-test <cases file>"; return 2
  let lines := (← IO.FS.lines path).filter (· ≠ "")
  let mut agree := 0
  let mut valid := 0
  let mut bad : List Nat := []
  for h : n in [0:lines.size] do
    let parts := (lines[n]'h.2.1).splitOn " "
    let cd := parseHex (parts.getD 0 "")
    let want := parts.getD 1 "" == "1"
    let got := verifyCall keccakNat cd
    if got == want then agree := agree + 1 else bad := bad ++ [n]
    if want then valid := valid + 1
  IO.println s!"{agree} of {lines.size} cases agree ({valid} valid signatures among them)"
  if !bad.isEmpty then
    IO.println s!"differ: lines {bad.map (· + 1)}"
    return 1
  return 0
