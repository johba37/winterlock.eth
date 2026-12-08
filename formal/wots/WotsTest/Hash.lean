/-!
# keccak256 and SHA-256, for testing only

Executable implementations used to run the specification against the contract and the other implementations
(`WotsTest/Main.lean`). No proof uses them: the specification takes its hash functions as parameters.
-/

namespace WotsTest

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

/-! ## SHA-256 (FIPS 180-4) -/

private def shaK : Array UInt32 := #[
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2]

private def rotr (x r : UInt32) : UInt32 := (x >>> r) ||| (x <<< (32 - r))

def sha256 (msg : ByteArray) : ByteArray := Id.run do
  let bitLen := msg.size * 8
  let mut m := msg.push 0x80
  while m.size % 64 != 56 do m := m.push 0
  for k in [0:8] do m := m.push ((bitLen >>> (8 * (7 - k))) % 256).toUInt8
  let mut h : Array UInt32 := #[0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a,
                                0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19]
  for blk in [0:m.size / 64] do
    let mut w : Array UInt32 := Array.replicate 64 0
    for t in [0:16] do
      let o := blk * 64 + 4 * t
      w := w.set! t ((m.get! o).toUInt32 <<< 24 ||| (m.get! (o + 1)).toUInt32 <<< 16 |||
                     (m.get! (o + 2)).toUInt32 <<< 8 ||| (m.get! (o + 3)).toUInt32)
    for t in [16:64] do
      let s0 := rotr w[t - 15]! 7 ^^^ rotr w[t - 15]! 18 ^^^ (w[t - 15]! >>> 3)
      let s1 := rotr w[t - 2]! 17 ^^^ rotr w[t - 2]! 19 ^^^ (w[t - 2]! >>> 10)
      w := w.set! t (w[t - 16]! + s0 + w[t - 7]! + s1)
    let mut a := h[0]!
    let mut b := h[1]!
    let mut c := h[2]!
    let mut d := h[3]!
    let mut e := h[4]!
    let mut f := h[5]!
    let mut g := h[6]!
    let mut hh := h[7]!
    for t in [0:64] do
      let S1 := rotr e 6 ^^^ rotr e 11 ^^^ rotr e 25
      let ch := (e &&& f) ^^^ ((~~~ e) &&& g)
      let t1 := hh + S1 + ch + shaK[t]! + w[t]!
      let S0 := rotr a 2 ^^^ rotr a 13 ^^^ rotr a 22
      let maj := (a &&& b) ^^^ (a &&& c) ^^^ (b &&& c)
      let t2 := S0 + maj
      hh := g; g := f; f := e; e := d + t1; d := c; c := b; b := a; a := t1 + t2
    h := #[h[0]! + a, h[1]! + b, h[2]! + c, h[3]! + d, h[4]! + e, h[5]! + f, h[6]! + g, h[7]! + hh]
  let mut out := ByteArray.empty
  for x in h do
    for k in [0:4] do
      out := out.push (x >>> (8 * (3 - k)).toUInt32).toUInt8
  return out

/-! ## Words and bytes -/

def wordBytes (x : Nat) : ByteArray := Id.run do
  let mut out := ByteArray.empty
  for k in [0:32] do out := out.push ((x >>> (8 * (31 - k))) % 256).toUInt8
  return out

def bytesNat (b : ByteArray) : Nat := b.foldl (fun acc x => acc * 256 + x.toNat) 0

def hashWords (f : ByteArray → ByteArray) (ws : List Nat) : Nat :=
  bytesNat (f (ws.foldl (fun acc x => acc ++ wordBytes x) ByteArray.empty))

def hexOf (b : ByteArray) : String :=
  b.foldl (fun s x => s ++ String.mk [Nat.toDigits 16 (x.toNat / 16) |>.head!, Nat.toDigits 16 (x.toNat % 16) |>.head!]) ""

end WotsTest
