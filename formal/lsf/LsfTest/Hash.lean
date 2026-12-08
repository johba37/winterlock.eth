/-!
# keccak256, for testing only

An executable Keccak-256 (copied from `formal/wots/WotsTest/Hash.lean`), used to run the specification against the
Rust core (`LsfTest/Main.lean`). No proof uses it: the specification takes keccak256 as a parameter.
-/

namespace LsfTest

/-! ## keccak256 (Keccak-f[1600], rate 136 bytes, padding 0x01 … 0x80) -/

private def keccakRC : Array UInt64 := #[
  0x0000000000000001, 0x0000000000008082, 0x800000000000808A, 0x8000000080008000,
  0x000000000000808B, 0x0000000080000001, 0x8000000080008081, 0x8000000000008009,
  0x000000000000008A, 0x0000000000000088, 0x0000000080008009, 0x000000008000000A,
  0x000000008000808B, 0x800000000000008B, 0x8000000000008089, 0x8000000000008003,
  0x8000000000008002, 0x8000000000000080, 0x000000000000800A, 0x800000008000000A,
  0x8000000080008081, 0x8000000000008080, 0x0000000080000001, 0x8000000080008008]

/-- rotation offsets, index x + 5y -/
private def keccakRot : Array UInt64 := #[
  0, 1, 62, 28, 27,
  36, 44, 6, 55, 20,
  3, 10, 43, 25, 39,
  41, 45, 15, 21, 8,
  18, 2, 61, 56, 14]

private def rotl (x r : UInt64) : UInt64 := if r == 0 then x else (x <<< r) ||| (x >>> (64 - r))

private def keccakF (a0 : Array UInt64) : Array UInt64 := Id.run do
  let mut a := a0
  for round in [0:24] do
    -- θ
    let c := (List.range 5).toArray.map fun x => a[x]! ^^^ a[x + 5]! ^^^ a[x + 10]! ^^^ a[x + 15]! ^^^ a[x + 20]!
    for x in [0:5] do
      let d := c[(x + 4) % 5]! ^^^ rotl c[(x + 1) % 5]! 1
      for y in [0:5] do
        a := a.set! (x + 5 * y) (a[x + 5 * y]! ^^^ d)
    -- ρ and π
    let mut b : Array UInt64 := Array.replicate 25 0
    for x in [0:5] do
      for y in [0:5] do
        b := b.set! (y + 5 * ((2 * x + 3 * y) % 5)) (rotl a[x + 5 * y]! keccakRot[x + 5 * y]!)
    -- χ
    for x in [0:5] do
      for y in [0:5] do
        a := a.set! (x + 5 * y) (b[x + 5 * y]! ^^^ ((~~~ b[(x + 1) % 5 + 5 * y]!) &&& b[(x + 2) % 5 + 5 * y]!))
    -- ι
    a := a.set! 0 (a[0]! ^^^ keccakRC[round]!)
  return a

def keccak256 (msg : ByteArray) : ByteArray := Id.run do
  let rate := 136
  let padLen := rate - msg.size % rate
  let mut m := msg
  if padLen == 1 then
    m := m.push 0x81
  else
    m := m.push 0x01
    for _ in [0:padLen - 2] do m := m.push 0
    m := m.push 0x80
  let mut st : Array UInt64 := Array.replicate 25 0
  for blk in [0:m.size / rate] do
    for i in [0:rate / 8] do
      let mut lane : UInt64 := 0
      for k in [0:8] do
        lane := lane ||| ((m.get! (blk * rate + 8 * i + k)).toUInt64 <<< (8 * k).toUInt64)
      st := st.set! i (st[i]! ^^^ lane)
    st := keccakF st
  let mut out := ByteArray.empty
  for i in [0:4] do
    for k in [0:8] do
      out := out.push ((st[i]! >>> (8 * k).toUInt64).toUInt8)
  return out

/-- keccak256 as the specification takes it: bytes to the digest read big-endian. -/
def keccakNat (bs : List Nat) : Nat :=
  (keccak256 (ByteArray.mk (bs.map UInt8.ofNat).toArray)).data.foldl (fun acc b => 256 * acc + b.toNat) 0

end LsfTest
