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
  unfold keccakWords
  exact B256.toNat_lt _

theorem maskD6_toNat : maskD6.toNat = 2 ^ 256 - 2 ^ 64 := by rfl

theorem and_high (x : Nat) (hx : x < 2 ^ 256) : x &&& (2 ^ 256 - 2 ^ 64) = x / 2 ^ 64 * 2 ^ 64 := by
  have hm : (2 : Nat) ^ 256 - 2 ^ 64 = (2 ^ 192 - 1) <<< 64 := by
    rw [Nat.shiftLeft_eq, Nat.sub_mul, Nat.one_mul, ← Nat.pow_add]
  have hr : x / 2 ^ 64 * 2 ^ 64 = (x >>> 64) <<< 64 := by
    rw [Nat.shiftLeft_eq, Nat.shiftRight_eq_div_pow]
  rw [hm, hr]
  apply Nat.eq_of_testBit_eq
  intro i
  rw [Nat.testBit_and, Nat.testBit_shiftLeft, Nat.testBit_shiftLeft,
    Nat.testBit_two_pow_sub_one, Nat.testBit_shiftRight]
  by_cases hi : 64 ≤ i
  · rw [show 64 + (i - 64) = i from by omega]
    simp only [ge_iff_le, hi, decide_true, Bool.true_and]
    by_cases hi2 : i < 256
    · rw [decide_eq_true (by omega : i - 64 < 192), Bool.and_true]
    · rw [Nat.testBit_lt_two_pow
        (Nat.lt_of_lt_of_le hx (Nat.pow_le_pow_right (by omega) (by omega)))]
      rw [Bool.false_and]
  · simp only [ge_iff_le, hi, decide_false, Bool.false_and, Bool.and_false]

theorem and_mask (x : B256) : x &&& maskD6 = Nat.toB256 (p6.trunc x.toNat) := by
  have h64 : 256 - 8 * p6.n = 64 := rfl
  apply B256.toNat_inj
  rw [Blanc.B256.toNat_and, maskD6_toNat, and_high _ (B256.toNat_lt x), Params.trunc, h64,
    B256.toNat_toB256_of_lt (lt_of_le_of_lt (Nat.div_mul_le_self x.toNat (2 ^ 64)) (B256.toNat_lt x))]

theorem toNat_aux_eq (xs : Bytes) (acc : Nat) :
    Bytes.toNat.aux acc xs = acc * 256 ^ xs.length + Bytes.toNat.aux 0 xs := by
  induction xs generalizing acc with
  | nil => simp only [Bytes.toNat.aux, List.length_nil, pow_zero, mul_one, add_zero]
  | cons x xs ih =>
    simp only [Bytes.toNat.aux, List.length_cons, zero_mul, zero_add]
    rw [ih, ih x.toNat, pow_succ, Nat.add_mul]
    ac_rfl

theorem toNat_append (xs ys : Bytes) :
    Bytes.toNat (xs ++ ys) = Bytes.toNat xs * 256 ^ ys.length + Bytes.toNat ys := by
  have h : ∀ acc, Bytes.toNat.aux acc (xs ++ ys) = Bytes.toNat.aux (Bytes.toNat.aux acc xs) ys := by
    induction xs with
    | nil => intro acc; rfl
    | cons x xs ih => intro acc; exact ih _
  unfold Bytes.toNat
  rw [h, toNat_aux_eq]

theorem u16_toNat_toBytes (x : UInt16) : Bytes.toNat x.toBytes = x.toNat := by
  have hx := x.toNat_lt
  simp only [Bytes.toNat, UInt16.toBytes, Bytes.toNat.aux, zero_mul, UInt16.toNat_toUInt8,
    UInt16.toNat_shiftRight, UInt16.reduceToNat, Nat.reduceMod, Nat.reducePow, zero_add,
    Nat.shiftRight_eq_div_pow] at hx ⊢
  omega

theorem u32_toNat_toBytes (x : UInt32) : Bytes.toNat x.toBytes = x.toNat := by
  have hx := x.toNat_lt
  rw [UInt32.toBytes, toNat_append, u16_toNat_toBytes, u16_toNat_toBytes]
  simp only [UInt32.toNat_toUInt16, UInt32.toNat_shiftRight, UInt32.reduceToNat, Nat.reduceMod,
    Nat.reducePow, Nat.shiftRight_eq_div_pow, UInt16.toBytes, List.length_cons, List.length_nil]
    at hx ⊢
  omega

theorem u64_toNat_toBytes (x : UInt64) : Bytes.toNat x.toBytes = x.toNat := by
  have hx := x.toNat_lt
  rw [UInt64.toBytes, toNat_append, u32_toNat_toBytes, u32_toNat_toBytes]
  simp only [UInt64.toNat_toUInt32, UInt64.toNat_shiftRight, UInt64.reduceToNat, Nat.reduceMod,
    Nat.reducePow, Nat.shiftRight_eq_div_pow, UInt32.toBytes, UInt16.toBytes, List.length_append,
    List.length_cons, List.length_nil] at hx ⊢
  omega

theorem b128_toNat_eq_toBytes (x : B128) : x.toNat = Bytes.toNat x.toBytes := by
  rcases x with ⟨a, c⟩
  change (a.toNat <<< 64 ||| c.toNat) = Bytes.toNat (a.toBytes ++ c.toBytes)
  rw [toNat_append, u64_toNat_toBytes, u64_toNat_toBytes,
    ← Nat.shiftLeft_add_eq_or_of_lt (UInt64.toNat_lt c), Nat.shiftLeft_eq]
  simp only [UInt64.toBytes, UInt32.toBytes, UInt16.toBytes, List.length_append,
    List.length_cons, List.length_nil]
  norm_num only

theorem b256_toNat_eq_toBytes (x : B256) : x.toNat = Bytes.toNat x.toBytes := by
  rcases x with ⟨a, c⟩
  have hc := b128_toNat_eq_toBytes c
  change (a.toNat <<< 128 ||| c.toNat) = Bytes.toNat (B128.toBytes a ++ B128.toBytes c)
  rw [toNat_append, ← b128_toNat_eq_toBytes, ← hc,
    ← Nat.shiftLeft_add_eq_or_of_lt (B128.toNat_lt (x := c)), Nat.shiftLeft_eq]
  simp only [B128.toBytes, UInt64.toBytes, UInt32.toBytes, UInt16.toBytes, List.length_append,
    List.length_cons, List.length_nil]
  norm_num only

theorem toNat_toB256_32 {xs : Bytes} (h : xs.length = 32) : (Bytes.toB256 xs).toNat = Bytes.toNat xs := by
  rw [b256_toNat_eq_toBytes, Bytes.toBytes_toB256_of_length h]

theorem beNat_eq (bs : List UInt8) : beNat bs = Bytes.toNat bs := by
  have h : ∀ acc, Bytes.toNat.aux acc bs = bs.foldl (fun acc b => acc * 256 + b.toNat) acc := by
    induction bs with
    | nil => intro acc; rfl
    | cons b bs ih => intro acc; exact ih _
  unfold beNat Bytes.toNat
  rw [h]

theorem length_sliceD (xs : Bytes) (m n : Nat) : (xs.sliceD m n 0).length = n :=
  List.takeD_length _ _ _

theorem slice_words (img : Bytes) : ∀ (ws : List Nat) (s : Nat),
    (∀ j (h : j < ws.length), img.sliceD (s + 32 * j) 32 0 = (Nat.toB256 ws[j]).toBytes) →
    img.sliceD s (32 * ws.length) 0 = ws.flatMap fun w => (Nat.toB256 w).toBytes
  | [], s, _ => by simp only [List.length_nil, Nat.mul_zero]; rfl
  | w :: ws, s, hw => by
    rw [List.length_cons, show 32 * (ws.length + 1) = 32 + 32 * ws.length by omega,
      List.sliceD_split img 0 32 s (32 * ws.length), List.flatMap_cons]
    have h0 := hw 0 (by simp)
    rw [Nat.mul_zero, Nat.add_zero, List.getElem_cons_zero] at h0
    rw [h0, slice_words img ws (s + 32) (fun j hj => by
      have := hw (j + 1) (by simp; omega)
      rw [List.getElem_cons_succ, show s + 32 * (j + 1) = s + 32 + 32 * j by omega] at this
      exact this)]

theorem keccak_words {M : Mem} {img : Bytes} (hr : Mem.Reads M img) (s : Nat) (ws : List Nat)
    (hw : ∀ j (h : j < ws.length), img.sliceD (s + 32 * j) 32 0 = (Nat.toB256 ws[j]).toBytes) :
    (M.read s (32 * ws.length)).1.keccak = Nat.toB256 (keccakWords ws) := by
  rw [Mem.Reads.read hr, slice_words img ws s hw, keccakWords, toB256_toNat]

theorem hash_mask {M : Mem} {img : Bytes} (hr : Mem.Reads M img) (s : Nat) (ws : List Nat)
    (hw : ∀ j (h : j < ws.length), img.sliceD (s + 32 * j) 32 0 = (Nat.toB256 ws[j]).toBytes) :
    (M.read s (32 * ws.length)).1.keccak &&& maskD6 = Nat.toB256 (p6.trunc (p6.hash Hk ws)) := by
  rw [keccak_words hr s ws hw, and_mask, hash_p6, B256.toNat_toB256_of_lt (keccakWords_lt ws)]

theorem cd_value {sevm : Sevm} (hc : Checked sevm) {k : Nat} (hk : k + 24 ≤ lenOf sevm) :
    Sevm.dataWord sevm (Nat.toB256 (offOf sevm + 36 + k)) &&& maskD6 =
      Nat.toB256 (valueAt p6 (sigOf sevm) k) := by
  have hoff := hc.off_lt
  have hlen := hc.len_lt
  have hin := hc.len_in
  have h64 : 256 - 8 * p6.n = 64 := rfl
  have hn : p6.n = 24 := rfl
  have h8 : (256 : Nat) ^ 8 = 2 ^ 64 := by norm_num
  rw [and_mask]
  refine congrArg Nat.toB256 ?_
  unfold Sevm.dataWord
  rw [B256.toNat_toB256_of_lt (by omega)]
  have hS : sevm.data.sliceD (offOf sevm + 36 + k) 32 0 =
      sevm.data.sliceD (offOf sevm + 36 + k) 24 0 ++ sevm.data.sliceD (offOf sevm + 36 + k + 24) 8 0 :=
    List.sliceD_split _ _ 24 _ 8
  have hA : sevm.data.sliceD (offOf sevm + 36 + k) 24 0 = ((sigOf sevm).drop k).take 24 := by
    unfold sigOf List.sliceD
    rw [List.takeD_eq_take _ (by rw [List.length_drop]; omega), List.drop_take, List.drop_drop,
      List.take_take, Nat.min_eq_left (by omega)]
  have hB := Bytes.toNat_lt (sevm.data.sliceD (offOf sevm + 36 + k + 24) 8 0)
  rw [length_sliceD, h8] at hB
  rw [toNat_toB256_32 (length_sliceD _ _ _), hS, toNat_append, Params.trunc, valueAt, h64, hn,
    length_sliceD, h8, ← hA, beNat_eq, Nat.mul_comm (Bytes.toNat _), Nat.mul_add_div (Nat.two_pow_pos 64),
    Nat.div_eq_of_lt hB, Nat.add_zero, Nat.mul_comm]

/-! ## The parameter word -/

end WotsEvm
