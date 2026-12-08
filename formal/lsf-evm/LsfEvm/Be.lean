import LeanSphincsF.Spec
import LsfEvm.Words
import Blanc.Lift.InvWalk

/-!
# Big-endian bytes

The specification writes values into hash inputs as big-endian byte lists (`LeanSphincsF.be`); the EVM writes words
into memory as their 32 big-endian bytes (`B256.toBytes`). These lemmas connect the two:

* `toBytes_eq`: a word's bytes are `be 32` of its value.
* `be_add`: `be` of a number whose low part fits splits into the high part's bytes and the low part's.
* `toNat_eq_ofBe`: a byte list's value is `ofBe` of its bytes as numbers.
-/

namespace LsfEvm

open Jaune Blanc LeanSphincsF

/-- A list of byte values as EVM bytes. -/
abbrev toU8 (bs : List Nat) : Bytes := bs.map UInt8.ofNat

/-- keccak256 as the EVM computes it, on bytes given as numbers, read as a number: the hash the proof instantiates
the specification with. -/
def Hk : Keccak := fun bs => (Bytes.keccak (toU8 bs)).toNat

theorem Hk_lt (bs : List Nat) : Hk bs < 2 ^ 256 := B256.toNat_lt _

/-! ## `be` -/

theorem be_length (k x : Nat) : (be k x).length = k := by
  simp only [be, List.length_map, List.length_range]

theorem be_zero (x : Nat) : be 0 x = [] := rfl

theorem be_succ (k x : Nat) : be (k + 1) x = be k (x / 256) ++ [x % 256] := by
  unfold be
  rw [List.range_succ, List.map_append, List.map_singleton, Nat.add_sub_cancel, Nat.sub_self, Nat.pow_zero,
    Nat.div_one]
  congr 1
  apply List.map_congr_left
  intro i hi
  rw [List.mem_range] at hi
  rw [Nat.div_div_eq_div_mul, ← Nat.pow_succ']
  congr 3
  omega

theorem be_add (a b x y : Nat) (hy : y < 256 ^ b) : be (a + b) (x * 256 ^ b + y) = be a x ++ be b y := by
  induction b generalizing x y with
  | zero =>
    rw [Nat.pow_zero] at hy
    rw [Nat.add_zero, be_zero, List.append_nil, Nat.pow_zero, Nat.mul_one, show y = 0 by omega, Nat.add_zero]
  | succ b ih =>
    rw [← Nat.add_assoc, be_succ, be_succ, ← List.append_assoc]
    have h1 : (x * 256 ^ (b + 1) + y) / 256 = x * 256 ^ b + y / 256 := by
      rw [Nat.pow_succ, ← Nat.mul_assoc, Nat.add_comm, Nat.add_mul_div_right _ _ (by norm_num), Nat.add_comm]
    have h2 : (x * 256 ^ (b + 1) + y) % 256 = y % 256 := by
      rw [Nat.pow_succ, ← Nat.mul_assoc, Nat.add_comm, Nat.add_mul_mod_self_right]
    rw [h1, h2, ih x (y / 256) (by rw [Nat.pow_succ] at hy; omega)]

/-- Only the low `k` bytes count. -/
theorem be_mod (k x : Nat) : be k (x % 256 ^ k) = be k x := by
  induction k generalizing x with
  | zero => rfl
  | succ k ih =>
    rw [be_succ, be_succ, Nat.pow_succ', Nat.mod_mul_right_div_self, Nat.mod_mul_right_mod, ih]

theorem be_getD (k x i : Nat) (hi : i < k) : (be k x).getD i 0 = x / 256 ^ (k - 1 - i) % 256 := by
  rw [List.getD_eq_getElem _ _ (by rw [be_length]; exact hi)]
  simp only [be, List.getElem_map, List.getElem_range]

theorem be_lt (k x : Nat) : ∀ b ∈ be k x, b < 256 := by
  intro b hb
  simp only [be, List.mem_map] at hb
  obtain ⟨_, _, rfl⟩ := hb
  exact Nat.mod_lt _ (by norm_num)

/-! ## Bytes and numbers -/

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

theorem toNat_singleton (b : UInt8) : Bytes.toNat [b] = b.toNat := by
  simp only [Bytes.toNat, Bytes.toNat.aux, Nat.zero_mul, Nat.zero_add]

theorem toNat_lt' (xs : Bytes) : Bytes.toNat xs < 256 ^ xs.length := by
  induction xs using List.reverseRecOn with
  | nil => show (0 : Nat) < 1; exact Nat.one_pos
  | append_singleton ys y ih =>
    rw [toNat_append, toNat_singleton, List.length_append, List.length_singleton, Nat.pow_one, Nat.pow_succ]
    have := y.toNat_lt
    have h2 : (Bytes.toNat ys + 1) * 256 ≤ 256 ^ ys.length * 256 := Nat.mul_le_mul_right _ ih
    omega

/-- A byte list is the big-endian bytes of its value. -/
theorem eq_be_toNat (xs : Bytes) : xs = toU8 (be xs.length (Bytes.toNat xs)) := by
  induction xs using List.reverseRecOn with
  | nil => rfl
  | append_singleton ys y ih =>
    rw [toNat_append, toNat_singleton, List.length_append, List.length_singleton, Nat.pow_one, be_succ]
    have hy := y.toNat_lt
    rw [show (Bytes.toNat ys * 256 + y.toNat) / 256 = Bytes.toNat ys by omega,
      show (Bytes.toNat ys * 256 + y.toNat) % 256 = y.toNat by omega]
    have ih' : ys = List.map UInt8.ofNat (be ys.length (Bytes.toNat ys)) := ih
    simp only [toU8, List.map_append, List.map_cons, List.map_nil, UInt8.ofNat_toNat]
    rw [← ih']

theorem b256_toNat_eq_toBytes (x : B256) : x.toNat = Bytes.toNat x.toBytes := by
  rcases x with ⟨a, c⟩
  have u16 : ∀ x : UInt16, Bytes.toNat x.toBytes = x.toNat := by
    intro x
    have hx := x.toNat_lt
    simp only [Bytes.toNat, UInt16.toBytes, Bytes.toNat.aux, zero_mul, UInt16.toNat_toUInt8,
      UInt16.toNat_shiftRight, UInt16.reduceToNat, Nat.reduceMod, Nat.reducePow, zero_add,
      Nat.shiftRight_eq_div_pow] at hx ⊢
    omega
  have u32 : ∀ x : UInt32, Bytes.toNat x.toBytes = x.toNat := by
    intro x
    have hx := x.toNat_lt
    rw [UInt32.toBytes, toNat_append, u16, u16]
    simp only [UInt32.toNat_toUInt16, UInt32.toNat_shiftRight, UInt32.reduceToNat, Nat.reduceMod,
      Nat.reducePow, Nat.shiftRight_eq_div_pow, UInt16.toBytes, List.length_cons, List.length_nil] at hx ⊢
    omega
  have u64 : ∀ x : UInt64, Bytes.toNat x.toBytes = x.toNat := by
    intro x
    have hx := x.toNat_lt
    rw [UInt64.toBytes, toNat_append, u32, u32]
    simp only [UInt64.toNat_toUInt32, UInt64.toNat_shiftRight, UInt64.reduceToNat, Nat.reduceMod,
      Nat.reducePow, Nat.shiftRight_eq_div_pow, UInt32.toBytes, UInt16.toBytes, List.length_append,
      List.length_cons, List.length_nil] at hx ⊢
    omega
  have b128 : ∀ x : B128, x.toNat = Bytes.toNat x.toBytes := by
    intro x
    rcases x with ⟨a, c⟩
    change (a.toNat <<< 64 ||| c.toNat) = Bytes.toNat (a.toBytes ++ c.toBytes)
    rw [toNat_append, u64, u64, ← Nat.shiftLeft_add_eq_or_of_lt (UInt64.toNat_lt c), Nat.shiftLeft_eq]
    simp only [UInt64.toBytes, UInt32.toBytes, UInt16.toBytes, List.length_append, List.length_cons,
      List.length_nil]
    norm_num only
  change (a.toNat <<< 128 ||| c.toNat) = Bytes.toNat (B128.toBytes a ++ B128.toBytes c)
  rw [toNat_append, ← b128, ← b128, ← Nat.shiftLeft_add_eq_or_of_lt (B128.toNat_lt (x := c)), Nat.shiftLeft_eq]
  simp only [B128.toBytes, UInt64.toBytes, UInt32.toBytes, UInt16.toBytes, List.length_append,
    List.length_cons, List.length_nil]
  norm_num only

theorem toBytes_length (x : B256) : x.toBytes.length = 32 := rfl

/-- A word's 32 bytes are the big-endian bytes of its value. -/
theorem toBytes_eq (x : B256) : x.toBytes = toU8 (be 32 x.toNat) := by
  conv_lhs => rw [eq_be_toNat x.toBytes]
  rw [toBytes_length, ← b256_toNat_eq_toBytes]

/-- The same for `Nat.toB256`, which keeps the low 256 bits. -/
theorem toBytes_toB256 (n : Nat) : (Nat.toB256 n).toBytes = toU8 (be 32 n) := by
  rw [toBytes_eq, B256.toNat_toB256, Nat.lo_eq, show (2 : Nat) ^ 256 = 256 ^ 32 by norm_num, be_mod]

/-- `ofBe` of byte values is the value of the bytes. -/
theorem ofBe_map (xs : Bytes) : ofBe (xs.map UInt8.toNat) = Bytes.toNat xs := by
  have h : ∀ acc, Bytes.toNat.aux acc xs = (xs.map UInt8.toNat).foldl (fun a b => 256 * a + b) acc := by
    induction xs with
    | nil => intro acc; rfl
    | cons b bs ih =>
      intro acc
      simp only [Bytes.toNat.aux, List.map_cons, List.foldl_cons]
      rw [ih, Nat.mul_comm]
  unfold ofBe Bytes.toNat
  rw [h]

/-- Bytes given as numbers and back. -/
theorem toU8_map (xs : Bytes) : toU8 (xs.map UInt8.toNat) = xs := by
  simp only [toU8, List.map_map]
  conv_rhs => rw [← List.map_id xs]
  apply List.map_congr_left
  intro b _
  exact UInt8.ofNat_toNat

end LsfEvm
