import LsfEvm.Arith
import Blanc.Lift.WalkSteps

/-!
# Hash inputs in memory

The code hashes memory it has just written. `kec_read` and the `kec_w…` forms say: when the image of the memory,
after the writes, holds the specification's input over the hashed range, the hash is `Hk` of that input. The write
chains are matched against the walked state by unification, so the words written need not be spelled out.
-/

namespace LsfEvm

open Jaune Blanc LeanSphincsF

theorem toU8_append (a b : List Nat) : toU8 (a ++ b) = toU8 a ++ toU8 b := List.map_append

theorem toU8_length (a : List Nat) : (toU8 a).length = a.length := List.length_map _

theorem toU8_take (a : List Nat) (n : Nat) : toU8 (a.take n) = (toU8 a).take n := List.map_take

theorem kec_toU8 (input : List Nat) : kec (toU8 input) = Hk input := rfl

theorem kec_read {M : Mem} {img : Bytes} (hR : Mem.Reads M img) (s n : Nat) {input : List Nat}
    (h : img.sliceD s n 0 = toU8 input) : kec (M.read s n).1 = Hk input := by
  rw [hR.read s n, h]
  rfl

theorem kec_w1 {M : Mem} {img : Bytes} (hM : Mem.Wf M) (hR : Mem.Reads M img) {input : List Nat}
    {a0 : Nat} {b0 : Bytes} {s n : Nat} (h : (Bytes.writeAt img a0 b0).sliceD s n 0 = toU8 input) :
    kec ((M.write a0 b0).read s n).1 = Hk input :=
  kec_read (hR.write hM a0 b0) s n h

theorem kec_w2 {M : Mem} {img : Bytes} (hM : Mem.Wf M) (hR : Mem.Reads M img) {input : List Nat}
    {a0 a1 : Nat} {b0 b1 : Bytes} {s n : Nat}
    (h : (Bytes.writeAt (Bytes.writeAt img a0 b0) a1 b1).sliceD s n 0 = toU8 input) :
    kec (((M.write a0 b0).write a1 b1).read s n).1 = Hk input :=
  kec_read ((hR.write hM a0 b0).write (hM.write a0 b0) a1 b1) s n h

theorem kec_w3 {M : Mem} {img : Bytes} (hM : Mem.Wf M) (hR : Mem.Reads M img) {input : List Nat}
    {a0 a1 a2 : Nat} {b0 b1 b2 : Bytes} {s n : Nat}
    (h : (Bytes.writeAt (Bytes.writeAt (Bytes.writeAt img a0 b0) a1 b1) a2 b2).sliceD s n 0 = toU8 input) :
    kec ((((M.write a0 b0).write a1 b1).write a2 b2).read s n).1 = Hk input :=
  kec_read (((hR.write hM a0 b0).write (hM.write a0 b0) a1 b1).write ((hM.write a0 b0).write a1 b1) a2 b2) s n h

/-! ## Slices of written images -/

/-- The slice a write lays down, from its start. -/
theorem slice_write_prefix (img bs : Bytes) (n len : Nat) (h : len ≤ bs.length) :
    (Bytes.writeAt img n bs).sliceD n len 0 = bs.take len := by
  rw [Bytes.sliceD_writeAt_inside _ _ _ _ _ (Nat.le_refl _) (by omega), Nat.sub_self, List.sliceD,
    List.drop_zero, List.takeD_eq_take _ h]

theorem slice_write_self (img bs : Bytes) (n : Nat) : (Bytes.writeAt img n bs).sliceD n bs.length 0 = bs := by
  rw [slice_write_prefix _ _ _ _ (Nat.le_refl _), List.take_length]

theorem slice_write_word (img : Bytes) (n e : Nat) : (Bytes.writeAt img n (Nat.toB256 e).toBytes).sliceD n 32 0 =
    toU8 (be 32 e) := by
  rw [← toBytes_toB256]
  exact slice_write_self img _ n

theorem slice_write_word_prefix (img : Bytes) (n e len : Nat) (h : len ≤ 32) :
    (Bytes.writeAt img n (Nat.toB256 e).toBytes).sliceD n len 0 = toU8 ((be 32 e).take len) := by
  rw [slice_write_prefix _ _ _ _ (by rw [toBytes_length]; exact h), toBytes_toB256, toU8_take]

theorem slice_write_before (img bs : Bytes) {s len n : Nat} (h : s + len ≤ n) :
    (Bytes.writeAt img n bs).sliceD s len 0 = img.sliceD s len 0 := Bytes.sliceD_writeAt_before img bs s len n h

theorem slice_write_after (img : Bytes) (e : Nat) {s len n : Nat} (h : n + 32 ≤ s) :
    (Bytes.writeAt img n (Nat.toB256 e).toBytes).sliceD s len 0 = img.sliceD s len 0 :=
  Bytes.sliceD_writeAt_after img _ s len n (by rw [toBytes_length]; exact h)

theorem slice_split (img : Bytes) (s a b : Nat) : img.sliceD s (a + b) 0 = img.sliceD s a 0 ++ img.sliceD (s + a) b 0 :=
  List.sliceD_split img 0 a s b

/-! ## Words as two 16-byte halves -/

theorem be32_split (e : Nat) : be 32 e = be 16 (e % 2 ^ 256 / 2 ^ 128) ++ be 16 (e % 2 ^ 128) := by
  rw [← be_mod 32 e, show (32 : Nat) = 16 + 16 from rfl]
  have h : e % 256 ^ (16 + 16) = e % 2 ^ 256 / 2 ^ 128 * 256 ^ 16 + e % 2 ^ 128 := by
    rw [show (256 : Nat) ^ (16 + 16) = 2 ^ 256 by norm_num, show (256 : Nat) ^ 16 = 2 ^ 128 by norm_num]
    have := Nat.div_add_mod (e % 2 ^ 256) (2 ^ 128)
    rw [Nat.mod_mod_of_dvd _ (by norm_num : 2 ^ 128 ∣ 2 ^ 256)] at this
    omega
  rw [h, be_add _ _ _ _ (by rw [show (256 : Nat) ^ 16 = 2 ^ 128 by norm_num]; exact Nat.mod_lt _ (by norm_num))]

theorem be32_take16 (e : Nat) : (be 32 e).take 16 = be 16 (e % 2 ^ 256 / 2 ^ 128) := by
  rw [be32_split, List.take_left' (be_length _ _)]

theorem be_take (k n x : Nat) (h : n ≤ k) : (be k x).take n = be n (x / 256 ^ (k - n)) := by
  obtain ⟨m, rfl⟩ := Nat.exists_eq_add_of_le h
  rw [Nat.add_sub_cancel_left]
  have hx : x % 256 ^ (n + m) = x / 256 ^ m % 256 ^ n * 256 ^ m + x % 256 ^ m := by
    rw [Nat.add_comm n m, Nat.pow_add, Nat.mod_mul, Nat.add_comm, Nat.mul_comm]
  rw [← be_mod (n + m) x, hx, be_add _ _ _ _ (Nat.mod_lt _ (by positivity)), List.take_left' (be_length _ _), be_mod]

/-! ## Hashes of the scratch words at 0 and 0x20 -/

theorem be32_pair (a x : Nat) (hx : x < 2 ^ 128) : be 32 (a * 2 ^ 128 + x) = be 16 a ++ be 16 x := by
  have h := be_add 16 16 a x (by rw [show (256 : Nat) ^ 16 = 2 ^ 128 by norm_num]; exact hx)
  rw [show (16 : Nat) + 16 = 32 from rfl, show (256 : Nat) ^ 16 = 2 ^ 128 by norm_num] at h
  exact h

/-- The hash of the two words at 0 and 0x20 (64 bytes). -/
theorem kec2 {M : Mem} (hM : Mem.Wf M) (w0 w1 : Nat) :
    kec (((M.write 0 (Nat.toB256 w0).toBytes).write 32 (Nat.toB256 w1).toBytes).read 0 64).1 =
      Hk (be 32 w0 ++ be 32 w1) := by
  apply kec_w2 hM (Blanc.Lift.Mem.reads_data M)
  rw [show (64 : Nat) = 32 + 32 from rfl, slice_split, slice_write_before _ _ (by omega), slice_write_word,
    show (0 : Nat) + 32 = 32 from rfl, slice_write_word, toU8_append]

/-- The hash of the word at 0 and the high half of the word at 0x20 (48 bytes). -/
theorem kec15 {M : Mem} (hM : Mem.Wf M) (w0 w1 : Nat) :
    kec (((M.write 0 (Nat.toB256 w0).toBytes).write 32 (Nat.toB256 w1).toBytes).read 0 48).1 =
      Hk (be 32 w0 ++ (be 32 w1).take 16) := by
  apply kec_w2 hM (Blanc.Lift.Mem.reads_data M)
  rw [show (48 : Nat) = 32 + 16 from rfl, slice_split, slice_write_before _ _ (by omega), slice_write_word,
    show (0 : Nat) + 32 = 32 from rfl, slice_write_word_prefix _ _ _ _ (by omega), toU8_append]

/-- A hash's high half, masked in place (`and(keccak256(…), high)`): the word `N ‖ 0` once `N` is shown to be the
hash's high half. Stated with the literals the simp set leaves. -/
theorem hash_hi (bs : List Nat) (N : Nat) (h : Hk bs / 2 ^ 128 = N) :
    Nat.toB256 (Hk bs / 340282366920938463463374607431768211456 % 340282366920938463463374607431768211456 *
      340282366920938463463374607431768211456) = Nat.toB256 (N * 340282366920938463463374607431768211456) := by
  have hb : Hk bs / 2 ^ 128 < 2 ^ 128 := by
    rw [Nat.div_lt_iff_lt_mul (by positivity)]
    exact Nat.lt_of_lt_of_le (Hk_lt bs) (by norm_num)
  norm_num at h hb ⊢
  rw [Nat.mod_eq_of_lt hb, h]

/-- Reading memory (which only widens it) keeps what it reads as. -/
theorem reads_read {M : Mem} {img : Bytes} (h : Mem.Reads M img) (i n : Nat) : Mem.Reads (M.read i n).2 img := h

end LsfEvm
