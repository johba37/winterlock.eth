import LsfEvm.Mem

/-!
# Addresses and digest fields as numbers

The code builds each hash's first word, P ‖ address, as a number; `addrN` is the address's value as the low
16 bytes of that word, and `be16_addrN` says its bytes are the specification's `address`. The little-endian fields
are byte swaps (`bsw4`, `bsw3`). `leafIndex_eq` and `forsIndex_eq` give the digest fields the code reads with BYTE.
-/

namespace LsfEvm

open LeanSphincsF

/-- The low 4 bytes of `x` in the other order. -/
def bsw4 (x : Nat) : Nat := x % 256 * 2 ^ 24 + x / 2 ^ 8 % 256 * 2 ^ 16 + x / 2 ^ 16 % 256 * 2 ^ 8 + x / 2 ^ 24 % 256

/-- The low 3 bytes of `x` in the other order. -/
def bsw3 (x : Nat) : Nat := x % 256 * 2 ^ 16 + x / 2 ^ 8 % 256 * 2 ^ 8 + x / 2 ^ 16 % 256

/-- The address as a number: the low 16 bytes of the word P ‖ address. -/
def addrN (t step hi lo : Nat) : Nat := bsw4 lo * 2 ^ 96 + bsw3 hi * 2 ^ 72 + (t + 32 * step) * 2 ^ 64

theorem be4_bsw4 (x : Nat) : be 4 (bsw4 x) = le 4 x := by
  simp only [be, le, bsw4, List.range, List.range.loop, List.map, List.cons.injEq, Nat.reduceSub, Nat.reducePow,
    Nat.pow_zero, Nat.div_one, and_true]
  have h0 : x % 256 < 256 := Nat.mod_lt _ (by norm_num)
  have h1 : x / 256 % 256 < 256 := Nat.mod_lt _ (by norm_num)
  have h2 : x / 65536 % 256 < 256 := Nat.mod_lt _ (by norm_num)
  have h3 : x / 16777216 % 256 < 256 := Nat.mod_lt _ (by norm_num)
  generalize x % 256 = a at *
  generalize x / 256 % 256 = b at *
  generalize x / 65536 % 256 = c at *
  generalize x / 16777216 % 256 = d at *
  split_ands <;> omega

theorem be3_bsw3 (x : Nat) : be 3 (bsw3 x) = le 3 x := by
  simp only [be, le, bsw3, List.range, List.range.loop, List.map, List.cons.injEq, Nat.reduceSub, Nat.reducePow,
    Nat.pow_zero, Nat.div_one, and_true]
  have h0 : x % 256 < 256 := Nat.mod_lt _ (by norm_num)
  have h1 : x / 256 % 256 < 256 := Nat.mod_lt _ (by norm_num)
  have h2 : x / 65536 % 256 < 256 := Nat.mod_lt _ (by norm_num)
  generalize x % 256 = a at *
  generalize x / 256 % 256 = b at *
  generalize x / 65536 % 256 = c at *
  split_ands <;> omega

theorem bsw4_lt (x : Nat) : bsw4 x < 2 ^ 32 := by unfold bsw4; omega

theorem bsw3_lt (x : Nat) : bsw3 x < 2 ^ 24 := by unfold bsw3; omega

theorem be_zero_val (k : Nat) : be k 0 = List.replicate k 0 := by
  induction k with
  | zero => rfl
  | succ k ih => rw [be_succ, Nat.zero_div, ih, Nat.zero_mod, List.replicate_succ']

theorem be16_addrN (t step hi lo : Nat) (h : t + 32 * step < 256) :
    be 16 (addrN t step hi lo) = address t step hi lo := by
  have e : addrN t step hi lo = ((bsw4 lo * 256 ^ 3 + bsw3 hi) * 256 ^ 1 + (t + 32 * step)) * 256 ^ 8 + 0 := by
    unfold addrN; omega
  have h4 := bsw4_lt lo
  have h3 := bsw3_lt hi
  rw [e, show (16 : Nat) = 8 + 8 from rfl, be_add _ _ _ _ (by norm_num), show (8 : Nat) = 7 + 1 from rfl,
    be_add _ _ _ _ (by norm_num; omega), show (7 : Nat) = 4 + 3 from rfl, be_add _ _ _ _ (by norm_num; omega),
    be4_bsw4, be3_bsw3, be_zero_val]
  unfold address
  simp only [be, List.range, List.range.loop, List.map, Nat.reduceSub, Nat.pow_zero, Nat.div_one,
    Nat.mod_eq_of_lt h, List.append_assoc, List.cons_append, List.nil_append]

theorem addrN_lt (t step hi lo : Nat) (h : t + 32 * step < 256) : addrN t step hi lo < 2 ^ 128 := by
  unfold addrN bsw4 bsw3
  omega

end LsfEvm
