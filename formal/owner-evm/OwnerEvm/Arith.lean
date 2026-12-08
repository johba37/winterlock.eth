import OwnerEvm.Be

/-!
# Word operations as arithmetic on numbers

Every word the code computes is brought into the form `Nat.toB256 e`, with `e` an expression over numbers: these
lemmas push `Nat.toB256` out through the operations the code uses (`norm` collects them as a simp set). Constants
from the code (`Bytes.toB256 [..]`) become `Nat.toB256` of their value; masks become division and remainder.
-/

namespace OwnerEvm

open Jaune Blanc

theorem toNat_toB256' (n : Nat) : (Nat.toB256 n).toNat = n % 2 ^ 256 := by
  rw [B256.toNat_toB256, Nat.lo]

theorem toB256_mod (n : Nat) : Nat.toB256 (n % 2 ^ 256) = Nat.toB256 n := by
  apply B256.toNat_inj
  rw [toNat_toB256', toNat_toB256', Nat.mod_mod]

theorem toB256_congr {a b : Nat} (h : a % 2 ^ 256 = b % 2 ^ 256) : Nat.toB256 a = Nat.toB256 b := by
  rw [← toB256_mod a, h, toB256_mod]

theorem toB256_eq_of_lt {a b : Nat} (ha : a < 2 ^ 256) (hb : b < 2 ^ 256) (h : Nat.toB256 a = Nat.toB256 b) :
    a = b := by
  have := congrArg B256.toNat h
  rwa [toNat_toB256', toNat_toB256', Nat.mod_eq_of_lt ha, Nat.mod_eq_of_lt hb] at this

theorem toNat_replicate_zero (m : Nat) : Bytes.toNat (List.replicate m 0) = 0 := by
  induction m with
  | zero => rfl
  | succ m ih =>
    rw [List.replicate_succ', toNat_append, ih]
    rfl

theorem toB256_replicate_zero_append (m : Nat) (xs : Bytes) :
    Bytes.toB256 (List.replicate m 0 ++ xs) = Bytes.toB256 xs := by
  induction m with
  | zero => rfl
  | succ m ih => rw [List.replicate_succ, List.cons_append, Bytes.toB256_zero_cons, ih]

/-- A word of at most 32 bytes has their big-endian number. -/
theorem toNat_toB256_of_le {xs : Bytes} (h : xs.length ≤ 32) : (Bytes.toB256 xs).toNat = Bytes.toNat xs := by
  have h32 : (List.replicate (32 - xs.length) (0 : UInt8) ++ xs).length = 32 := by
    rw [List.length_append, List.length_replicate]; omega
  rw [← toB256_replicate_zero_append (32 - xs.length), b256_toNat_eq_toBytes, Bytes.toBytes_toB256_of_length h32,
    toNat_append, toNat_replicate_zero, Nat.zero_mul, Nat.zero_add]

theorem lit_eq (xs : Bytes) (h : xs.length ≤ 32) : Bytes.toB256 xs = Nat.toB256 (Bytes.toNat xs) := by
  apply B256.toNat_inj
  have hlt := toNat_lt' xs
  have hle : 256 ^ xs.length ≤ 2 ^ 256 := by
    rw [show (2 : Nat) ^ 256 = 256 ^ 32 by norm_num]
    exact Nat.pow_le_pow_right (by norm_num) h
  rw [toNat_toB256_of_le h, toNat_toB256', Nat.mod_eq_of_lt (by omega)]

theorem add_eq (a b : Nat) : Nat.toB256 a + Nat.toB256 b = Nat.toB256 (a + b) := Nat.toB256_add_toB256 a b

theorem mul_eq (a b : Nat) : Nat.toB256 a * Nat.toB256 b = Nat.toB256 (a * b) := Nat.toB256_mul_toB256 a b

theorem shl_eq (a n : Nat) : Nat.toB256 a <<< n = Nat.toB256 (a * 2 ^ n) := by
  apply B256.toNat_inj
  rw [B256.toNat_shiftLeft, toNat_toB256', toNat_toB256', Nat.shiftLeft_eq, Nat.mod_mul_mod]

theorem shr_eq (a n : Nat) : Nat.toB256 a >>> n = Nat.toB256 (a % 2 ^ 256 / 2 ^ n) := by
  apply B256.toNat_inj
  have h : a % 2 ^ 256 / 2 ^ n < 2 ^ 256 :=
    Nat.lt_of_le_of_lt (Nat.div_le_self _ _) (Nat.mod_lt _ (Nat.two_pow_pos _))
  rw [B256.toNat_shiftRight, toNat_toB256', toNat_toB256', Nat.shiftRight_eq_div_pow, Nat.mod_eq_of_lt h]

theorem and_eq (a b : Nat) : Nat.toB256 a &&& Nat.toB256 b = Nat.toB256 (a % 2 ^ 256 &&& b % 2 ^ 256) := by
  apply B256.toNat_inj
  have h : a % 2 ^ 256 &&& b % 2 ^ 256 < 2 ^ 256 :=
    Nat.lt_of_le_of_lt Nat.and_le_left (Nat.mod_lt _ (Nat.two_pow_pos _))
  rw [Blanc.B256.toNat_and, toNat_toB256', toNat_toB256', toNat_toB256', Nat.mod_eq_of_lt h]

theorem sub_eq (a b : Nat) :
    Nat.toB256 a - Nat.toB256 b = Nat.toB256 (2 ^ 256 + a % 2 ^ 256 - b % 2 ^ 256) := by
  apply B256.toNat_inj
  rw [B256.toNat_sub, toNat_toB256', toNat_toB256', toNat_toB256', Nat.lo]

theorem div_eq (a b : Nat) (hb : 0 < b % 2 ^ 256) :
    Nat.toB256 a / Nat.toB256 b = Nat.toB256 (a % 2 ^ 256 / (b % 2 ^ 256)) := by
  apply B256.toNat_inj
  have hb' : Nat.toB256 b ≠ 0 := by
    intro h
    have := congrArg B256.toNat h
    rw [toNat_toB256'] at this
    exact absurd this (by rw [show (0 : B256).toNat = 0 from rfl]; omega)
  have h : a % 2 ^ 256 / (b % 2 ^ 256) < 2 ^ 256 :=
    Nat.lt_of_le_of_lt (Nat.div_le_self _ _) (Nat.mod_lt _ (Nat.two_pow_pos _))
  rw [B256.toNat_div hb', toNat_toB256', toNat_toB256', toNat_toB256', Nat.mod_eq_of_lt h]

theorem mod_eq (a b : Nat) (hb : 0 < b % 2 ^ 256) :
    Nat.toB256 a % Nat.toB256 b = Nat.toB256 (a % 2 ^ 256 % (b % 2 ^ 256)) := by
  apply B256.toNat_inj
  have hb' : Nat.toB256 b ≠ 0 := by
    intro h
    have := congrArg B256.toNat h
    rw [toNat_toB256'] at this
    exact absurd this (by rw [show (0 : B256).toNat = 0 from rfl]; omega)
  have h : a % 2 ^ 256 % (b % 2 ^ 256) < 2 ^ 256 :=
    Nat.lt_of_le_of_lt (Nat.mod_le _ _) (Nat.mod_lt _ (Nat.two_pow_pos _))
  rw [B256.toNat_mod hb', toNat_toB256', toNat_toB256', toNat_toB256', Nat.mod_eq_of_lt h]

theorem uint8_toB256 (n : Nat) (h : n < 256) : UInt8.toB256 (UInt8.ofNat n) = Nat.toB256 n := by
  apply B256.toNat_inj
  rw [toNat_toB256', Nat.mod_eq_of_lt (by omega)]
  have e : (UInt8.toB256 (UInt8.ofNat n)).toNat = (UInt8.ofNat n).toNat := by
    simp only [UInt8.toB256, B256.toNat, B128.toNat]
    rw [show ((0 : B128).1.toNat <<< 64 ||| (0 : B128).2.toNat) = 0 from rfl, Nat.zero_shiftLeft, Nat.zero_or,
      show (0 : UInt64).toNat = 0 from rfl, Nat.zero_shiftLeft, Nat.zero_or, UInt8.toNat_toUInt64]
  rw [e, UInt8.toNat_ofNat', Nat.mod_eq_of_lt (by omega)]

/-- `BYTE`: byte `i` of a word, counted from the most significant. -/
theorem byte_eq (w i : Nat) (hi : i < 32) :
    UInt8.toB256 (List.getD (Nat.toB256 w).toBytes i 0) = Nat.toB256 (w / 256 ^ (31 - i) % 256) := by
  rw [toBytes_toB256, List.getD_eq_getElem _ _ (by rw [List.length_map, be_length]; exact hi), List.getElem_map,
    ← List.getD_eq_getElem _ 0, be_getD _ _ _ hi, uint8_toB256 _ (Nat.mod_lt _ (by norm_num))]

/-- The calldata word at byte `k`, as a number (zero past the end). -/
def cdw (sevm : Sevm) (k : Nat) : Nat := Bytes.toNat (sevm.data.sliceD k 32 0)

theorem dataWord_eq (sevm : Sevm) (k : Nat) : Sevm.dataWord sevm (Nat.toB256 k) = Nat.toB256 (cdw sevm (k % 2 ^ 256)) := by
  unfold Sevm.dataWord cdw
  rw [toNat_toB256', lit_eq _ (by rw [List.sliceD, List.takeD_length])]

/-- keccak256 of bytes, as a number. -/
def kec (bs : Bytes) : Nat := (Bytes.keccak bs).toNat

theorem keccak_eq (bs : Bytes) : Bytes.keccak bs = Nat.toB256 (kec bs) := (toB256_toNat _).symm

/-- `ISZERO`, `EQ` and `LT` flags, as a number. -/
theorem eqCheck_eq (a b : Nat) :
    (Nat.toB256 a =? Nat.toB256 b) = Nat.toB256 (if a % 2 ^ 256 = b % 2 ^ 256 then 1 else 0) := by
  show B256.eqCheck _ _ = _
  unfold B256.eqCheck
  by_cases h : a % 2 ^ 256 = b % 2 ^ 256
  · simp only [toB256_congr h, h, ↓reduceIte]; rfl
  · have hne : ¬ Nat.toB256 a = Nat.toB256 b := fun e => h (by
      have := congrArg B256.toNat e; rwa [toNat_toB256', toNat_toB256'] at this)
    simp only [hne, h, ↓reduceIte]; rfl

theorem ltCheck_eq (a b : Nat) :
    (Nat.toB256 a <? Nat.toB256 b) = Nat.toB256 (if a % 2 ^ 256 < b % 2 ^ 256 then 1 else 0) := by
  show B256.ltCheck _ _ = _
  unfold B256.ltCheck
  by_cases h : a % 2 ^ 256 < b % 2 ^ 256
  · have hl : Nat.toB256 a < Nat.toB256 b := by rw [B256.lt_iff_toNat_lt_toNat, toNat_toB256', toNat_toB256']; exact h
    simp only [hl, h, ↓reduceIte]; rfl
  · have hl : ¬ Nat.toB256 a < Nat.toB256 b := by
      rw [B256.lt_iff_toNat_lt_toNat, toNat_toB256', toNat_toB256']; exact h
    simp only [hl, h, ↓reduceIte]; rfl

/-- A flag word is zero exactly when its number is zero modulo 2²⁵⁶. -/
theorem toB256_eq_zero_iff (a : Nat) : Nat.toB256 a = 0 ↔ a % 2 ^ 256 = 0 := by
  constructor
  · intro h
    have := congrArg B256.toNat h
    rwa [toNat_toB256'] at this
  · intro h
    apply B256.toNat_inj
    rw [toNat_toB256', h]
    rfl

/-! ## Masks -/

theorem and_low_mask (x n : Nat) : x &&& (2 ^ n - 1) = x % 2 ^ n := Nat.and_two_pow_sub_one_eq_mod x n

/-- A mask of `n` ones `m` bits up. -/
theorem and_mask (x n m : Nat) : x &&& ((2 ^ n - 1) * 2 ^ m) = x / 2 ^ m % 2 ^ n * 2 ^ m := by
  apply Nat.eq_of_testBit_eq
  intro i
  rw [Nat.testBit_and, ← Nat.shiftLeft_eq, ← Nat.shiftLeft_eq, Nat.testBit_shiftLeft, Nat.testBit_shiftLeft,
    Nat.testBit_two_pow_sub_one, Nat.testBit_mod_two_pow, Nat.testBit_div_two_pow]
  by_cases h : m ≤ i
  · simp only [ge_iff_le, h, decide_true, Bool.true_and]
    rw [Nat.sub_add_cancel h, Bool.and_comm]
  · simp only [ge_iff_le, h, decide_false, Bool.false_and, Bool.and_false]


/-! ### The code's masks, by value -/

theorem and_1 (x : Nat) : x &&& 1 = x % 2 := and_low_mask x 1
theorem and_3 (x : Nat) : x &&& 3 = x % 4 := and_low_mask x 2
theorem and_511 (x : Nat) : x &&& 511 = x % 512 := and_low_mask x 9
theorem and_6 (x : Nat) : x &&& 6 = x / 2 % 4 * 2 := and_mask x 2 1
theorem and_128 (x : Nat) : x &&& 128 = x / 128 % 2 * 128 := and_mask x 1 7
theorem and_3fe00 (x : Nat) : x &&& 261632 = x / 512 % 512 * 512 := and_mask x 9 9
theorem and_ff0000 (x : Nat) : x &&& 16711680 = x / 65536 % 256 * 65536 := and_mask x 8 16
theorem and_3000000 (x : Nat) : x &&& 50331648 = x / 16777216 % 4 * 16777216 := and_mask x 2 24
theorem and_ff000000 (x : Nat) : x &&& 4278190080 = x / 16777216 % 256 * 16777216 := and_mask x 8 24
/-- The high half of a word. -/
theorem and_high (x : Nat) :
    x &&& 115792089237316195423570985008687907852929702298719625575994209400481361428480 =
      x / 2 ^ 128 % 2 ^ 128 * 2 ^ 128 := and_mask x 128 128
/-- All but the low three bits. -/
theorem and_not7 (x : Nat) :
    x &&& 115792089237316195423570985008687907853269984665640564039457584007913129639928 =
      x / 8 % 2 ^ 253 * 8 := and_mask x 253 3

theorem mod_of_lt {a m : Nat} (h : a < m) : a % m = a := Nat.mod_eq_of_lt h

theorem flag_mod (c : Prop) [Decidable c] :
    (if c then 1 else 0) % 115792089237316195423570985008687907853269984665640564039457584007913129639936 =
      if c then 1 else 0 := by
  split <;> rfl

theorem flag_and (c e : Prop) [Decidable c] [Decidable e] :
    ((if c then 1 else 0) &&& (if e then 1 else 0)) = if c ∧ e then 1 else 0 := by
  by_cases hc : c <;> by_cases he : e <;> simp [hc, he]

theorem flag_ne_zero (c : Prop) [Decidable c] : (if c then 1 else 0) = 0 ↔ ¬ c := by
  split <;> simp_all

/-- A branch condition the code tested: the word is 0 exactly when the flag is down. -/
theorem flag_eq_zero (c : Prop) [Decidable c] : Nat.toB256 (if c then 1 else 0) = 0 ↔ ¬ c := by
  split
  · simp only [*, not_true_eq_false, iff_false]; decide
  · simp only [*, not_false_eq_true, iff_true]; decide

/-- The word 0 the code pushes, in normal form. -/
theorem zero_b256 : (0 : B256) = Nat.toB256 0 := by decide

/-- Stated with the literal, as the simp set leaves 2^256. -/
theorem kec_mod (bs : Bytes) :
    kec bs % 115792089237316195423570985008687907853269984665640564039457584007913129639936 = kec bs :=
  Nat.mod_eq_of_lt (by have := B256.toNat_lt (Bytes.keccak bs); norm_num at this; exact this)

theorem Hk_mod (bs : List Nat) :
    Hk bs % 115792089237316195423570985008687907853269984665640564039457584007913129639936 = Hk bs :=
  Nat.mod_eq_of_lt (by have := Hk_lt bs; norm_num at this; exact this)

/-- Brings words into the form `Nat.toB256 e`, with the code's masks and shifts as arithmetic. Bounds in the
context let `omega` drop remainders by 2^256. -/
syntax "norm_words" (Lean.Parser.Tactic.location)? : tactic

macro_rules
  | `(tactic| norm_words $[$loc]?) =>
    `(tactic| simp (disch := first | omega | (simp only [List.length_cons, List.length_nil]; omega)) only [lit_eq, Bytes.toNat, Bytes.toNat.aux, toNat_toB256', add_eq, mul_eq, shl_eq, shr_eq, and_eq,
    sub_eq, div_eq, mod_eq, dataWord_eq, keccak_eq, byte_eq, eqCheck_eq, ltCheck_eq, List.length_cons, List.length_nil,
    UInt8.reduceToNat, Nat.reduceMul, Nat.reduceAdd, Nat.reduceSub, Nat.reduceMod, Nat.reduceDiv, Nat.reducePow,
    Nat.reduceLT, Nat.reduceGT, Nat.reduceLeDiff, Nat.reduceEqDiff, ↓reduceIte, Nat.zero_mul, Nat.zero_add, Nat.add_zero,
    Nat.mul_one, Nat.one_mul, Nat.div_one, Nat.pow_zero, and_1, and_3, and_511, and_6, and_128, and_3fe00, and_ff0000,
    and_3000000, and_ff000000, and_high, and_not7, mod_of_lt, Nat.mul_div_cancel, Nat.reduceAnd, zero_b256, flag_mod, flag_and,
    flag_ne_zero, ite_not, kec_mod, Hk_mod] $[$loc]?)

end OwnerEvm
