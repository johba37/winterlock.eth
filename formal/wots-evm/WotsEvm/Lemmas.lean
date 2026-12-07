import WotsEvm.Bridge

/-!
# Words in memory and calldata as the specification's values

Shared by every hash site of the walk:

* `and_mask`: the code's 24-byte mask is the specification's `trunc` at D6.
* `keccak_words`: keccak256 over whole words laid out in memory is `keccakWords` of the words.
* `hash_mask`: the two together, as every hash site uses them.
* `cd_value`: a masked calldata word inside the `bytes` argument is the specification's `valueAt`.
-/

namespace WotsEvm

open Jaune Blanc Wots

/-- The mask the code applies to every hash and every value read: the top 24 bytes of a word. -/
abbrev maskD6 : B256 :=
  Bytes.toB256 [255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255,
    255, 255, 255, 255, 0, 0, 0, 0, 0, 0, 0, 0]

theorem hash_p6 : p6.hash Hk = keccakWords := rfl

theorem keccakWords_lt (ws : List Word) : keccakWords ws < 2 ^ 256 := by
  sorry

theorem and_mask (x : B256) : x &&& maskD6 = Nat.toB256 (p6.trunc x.toNat) := by
  sorry

theorem keccak_words {M : Mem} {img : Bytes} (hr : Mem.Reads M img) (s : Nat) (ws : List Nat)
    (hw : ∀ j (h : j < ws.length), img.sliceD (s + 32 * j) 32 0 = (Nat.toB256 ws[j]).toBytes) :
    (M.read s (32 * ws.length)).1.keccak = Nat.toB256 (keccakWords ws) := by
  sorry

theorem hash_mask {M : Mem} {img : Bytes} (hr : Mem.Reads M img) (s : Nat) (ws : List Nat)
    (hw : ∀ j (h : j < ws.length), img.sliceD (s + 32 * j) 32 0 = (Nat.toB256 ws[j]).toBytes) :
    (M.read s (32 * ws.length)).1.keccak &&& maskD6 = Nat.toB256 (p6.trunc (p6.hash Hk ws)) := by
  sorry

theorem cd_value {sevm : Sevm} (hc : Checked sevm) {k : Nat} (hk : k + 24 ≤ lenOf sevm) :
    Sevm.dataWord sevm (Nat.toB256 (offOf sevm + 36 + k)) &&& maskD6 =
      Nat.toB256 (valueAt p6 (sigOf sevm) k) := by
  sorry

end WotsEvm
