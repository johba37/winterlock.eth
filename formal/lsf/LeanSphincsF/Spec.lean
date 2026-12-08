/-!
# Specification of leanSphincs-f verification

What a leanSphincs-f signature check computes, written as plainly as possible after `verify` in
`core/src/leansphincs_f.rs` (with the helpers it takes from `core/src/leansphincs.rs`). That Rust code is what the app
and the board sign with, and it reproduces the upstream signer of SPHINCs- (nconsigny/SPHINCs- at 61b63f1,
`docs/leanSphincs-f-keccak.md`) byte for byte.

Nothing here is about the EVM. Byte strings are lists of natural numbers (each below 256), and keccak256 is left
abstract: a function from a byte string to its digest, read as a big-endian number. So every statement proved about
this specification holds for any hash function, and nothing about keccak256 is assumed.

Parameters: hashes truncated to `n = 16` bytes; one XMSS layer of height 26; FORS with 20 trees of height 9, whose
two level-8 tops are kept instead of a root; WOTS+C with 64 chains of 4 positions and target sum 122. A signature is
4,660 bytes:

     0           ρ, the randomizer
    16 + 160κ    FORS secret of tree κ, then its 9 path nodes (κ = 0..19)
  3216           the counter, 4 bytes
  3220 + 16i     WOTS chain value i (i = 0..63)
  4244 + 16ℓ     XMSS path node ℓ (ℓ = 0..25)

A public key is root ‖ P, 16 bytes each.
-/

namespace LeanSphincsF

/-- keccak256 over a byte string, to its 32-byte digest read as a big-endian number. Left abstract on purpose. -/
abbrev Keccak := List Nat → Nat

/-! ## Bytes -/

/-- The `k` low bytes of `x`, least significant first. -/
def le (k x : Nat) : List Nat := (List.range k).map fun i => x / 256 ^ i % 256

/-- The number whose little-endian bytes these are. -/
def ofLe (bs : List Nat) : Nat := bs.foldr (fun b acc => b + 256 * acc) 0

/-- The 32 bytes of a word, most significant first. -/
def be32 (x : Nat) : List Nat := (List.range 32).map fun i => x / 256 ^ (31 - i) % 256

/-- `len` bytes of `bs` from position `pos`. -/
def slice (bs : List Nat) (pos len : Nat) : List Nat := (bs.drop pos).take len

/-! ## The tweakable hash -/

/-- The hash types verification uses. -/
def CHAIN : Nat := 1
def LEAF : Nat := 2
def NODE : Nat := 3
def ENC : Nat := 4
def FTS_LEAF : Nat := 9
def FTS_NODE : Nat := 10
def MSG : Nat := 12

/-- The 16-byte address: `lo` as 4 bytes little endian, the low 3 bytes of `hi` little endian, the byte
`t | step << 5`, and 8 zero bytes. -/
def address (t step hi lo : Nat) : List Nat := le 4 lo ++ le 3 hi ++ [t + 32 * step] ++ List.replicate 8 0

/-- Th(P, address, payload): the first 16 bytes of keccak256(P ‖ address ‖ payload). -/
def th (H : Keccak) (P : List Nat) (t step hi lo : Nat) (payload : List Nat) : List Nat :=
  (be32 (H (P ++ address t step hi lo ++ payload))).take 16

/-- A node and its sibling in the order a side bit gives: the node is on the left for 0 and on the right for 1. -/
def pair (bit : Nat) (v sib : List Nat) : List Nat := if bit = 1 then sib ++ v else v ++ sib

/-! ## Signature layout -/

def SIG_BYTES : Nat := 4660
def TARGET : Nat := 122

/-- Where tree `k`'s secret starts; its path node `l` is 16 + 16·l bytes further. -/
def forsAt (k : Nat) : Nat := 16 + 160 * k
def COUNTER_AT : Nat := 3216
def CHAINS_AT : Nat := 3220
def PATH_AT : Nat := 4244

/-! ## Verification -/

section

variable (H : Keccak) (P sig : List Nat)

/-- The message digest: all 32 bytes of keccak256(P ‖ address(MSG) ‖ m ‖ ρ). -/
def digest (m : List Nat) : List Nat := be32 (H (P ++ address MSG 0 0 0 ++ m ++ slice sig 0 16))

/-- The leaf index a digest selects: the low 26 bits of the little-endian number in its bytes 24..32. -/
def leafIndex (d : List Nat) : Nat := ofLe (slice d 24 8) % 2 ^ 26

/-- The index tree `k` opens: 9 bits at 9·(k mod 7) of the little-endian number in digest bytes 8·(k div 7) .. + 8. -/
def forsIndex (d : List Nat) (k : Nat) : Nat := ofLe (slice d (8 * (k / 7)) 8) / 2 ^ (9 * (k % 7)) % 512

/-- FORS tree `k` at index `u`, for leaf `idx`: its leaf from the secret, eight levels up the path, and the two
level-8 tops in the order bit 8 of `u` gives. -/
def forsTops (idx k u : Nat) : List Nat :=
  let path := fun l => slice sig (forsAt k + 16 + 16 * l) 16
  let leaf := th H P FTS_LEAF 0 (k + 512 * u) idx (slice sig (forsAt k) 16)
  let top := (List.range 8).foldl
    (fun v l => th H P FTS_NODE 0 (k + 32 * (l + 1) + 512 * (u / 2 ^ (l + 1))) idx (pair (u / 2 ^ l % 2) v (path l)))
    leaf
  pair (u / 2 ^ 8 % 2) top (path 8)

/-- The WOTS+C codeword: Th(P, address(ENC) at leaf `idx`, all 40 FORS tops ‖ the counter). -/
def codeword (d : List Nat) (idx : Nat) : List Nat :=
  th H P ENC 0 0 idx ((List.range 20).flatMap (fun k => forsTops H P sig idx k (forsIndex d k)) ++ slice sig COUNTER_AT 4)

/-- Digit `i` of a codeword: bits 2·(i mod 4) of its byte i div 4. -/
def digit (x : List Nat) (i : Nat) : Nat := x.getD (i / 4) 0 / 4 ^ (i % 4) % 4

/-- The sum of the 64 digits. -/
def digitSum (x : List Nat) : Nat := (List.range 64).foldl (fun s i => s + digit x i) 0

/-- The end of chain `i`: its value in the signature walked from position `digit x i` to 3, one hash per step. -/
def chainEnd (idx : Nat) (x : List Nat) (i : Nat) : List Nat :=
  (List.range (3 - digit x i)).foldl (fun v s => th H P CHAIN (digit x i + s) i idx v) (slice sig (CHAINS_AT + 16 * i) 16)

/-- The one-time key's leaf: Th(P, address(LEAF) at leaf `idx`, the 64 chain ends). -/
def wotsLeaf (idx : Nat) (x : List Nat) : List Nat :=
  th H P LEAF 0 0 idx ((List.range 64).flatMap (chainEnd H P sig idx x))

/-- The XMSS root from a leaf at index `idx`: 26 levels, the side from bit `l` of `idx`. -/
def xmssRoot (idx : Nat) (leaf : List Nat) : List Nat :=
  (List.range 26).foldl
    (fun v l => th H P NODE 0 (l + 1) (idx / 2 ^ (l + 1)) (pair (idx / 2 ^ l % 2) v (slice sig (PATH_AT + 16 * l) 16)))
    leaf

end

/-- Whether `sig` is a valid signature of the 32-byte message `m` under the public key `pk` = root ‖ P. -/
def verify (H : Keccak) (pk m sig : List Nat) : Bool :=
  let root := pk.take 16
  let P := pk.drop 16
  let d := digest H P sig m
  let idx := leafIndex d
  let x := codeword H P sig d idx
  sig.length == SIG_BYTES && digitSum x == TARGET && xmssRoot H P sig idx (wotsLeaf H P sig idx x) == root

/-- A call to a key verifier as the owner makes it (ProofCheck): key | message | signature. Valid only for exactly
32 + 32 + 4,660 bytes. -/
def verifyCall (H : Keccak) (cd : List Nat) : Bool :=
  cd.length == 64 + SIG_BYTES && verify H (cd.take 32) (slice cd 32 32) (cd.drop 64)

end LeanSphincsF
