import WotsEvm.Lemmas

/-!
# The digest's digits

At D6 the message digits are the top 48 nibbles of the digest: digit `i` is bits `252 - 4i .. 255 - 4i`, which is
how the code reads them (`and(shr(sub(252, shl(2, i)), d), 15)`).
-/

namespace WotsEvm

open Jaune Blanc Wots

variable {sevm : Sevm}

theorem p6_w : p6.w = 16 := rfl
theorem p6_len1 : p6.len1 = 48 := rfl

theorem dgOf_lt : dgOf sevm < 2 ^ 256 := by
  have h := keccakWords_lt [tweak (seedOf sevm) typeDigest (kiOf sevm) 0 0, valueAt p6 (sigOf sevm) 0, msgOf sevm]
  have h64 : 256 - 8 * p6.n = 64 := rfl
  show p6.trunc (p6.hash Hk _) < 2 ^ 256
  simp only [Params.trunc, h64, hash_p6]
  exact lt_of_le_of_lt (Nat.div_mul_le_self _ _) h

theorem digitsOf_length : (digitsOf sevm).length = 48 := by
  simp only [digitsOf, messageDigits, toDigits, List.length_map, List.length_range, p6_len1]

theorem digit_eq {i : Nat} (hi : i < 48) : (digitsOf sevm).getD i 0 = dgOf sevm / 2 ^ (252 - 4 * i) % 16 := by
  have h64 : 256 - 8 * p6.n = 64 := rfl
  have hx : 252 - 4 * i = 64 + 4 * (48 - 1 - i) := by omega
  unfold digitsOf messageDigits toDigits
  rw [p6_len1, p6_w, h64, List.getD_eq_getElem?_getD, List.getElem?_map, List.getElem?_range hi,
    Option.map_some, Option.getD_some, hx, pow_add, ← Nat.div_div_eq_div_mul, pow_mul]
  rfl

theorem take_succ_sum {l : List Nat} {i : Nat} (hi : i < l.length) :
    (l.take (i + 1)).sum = (l.take i).sum + l.getD i 0 := by
  rw [List.take_add_one, List.sum_append, List.getElem?_eq_getElem hi, List.getD_eq_getElem?_getD,
    List.getElem?_eq_getElem hi]
  simp only [Option.toList_some, List.sum_cons, List.sum_nil, Nat.add_zero, Option.getD_some]

theorem dsum_succ {i : Nat} (hi : i < 48) :
    dsumOf sevm (i + 1) = dsumOf sevm i + dgOf sevm / 2 ^ (252 - 4 * i) % 16 := by
  unfold dsumOf
  rw [take_succ_sum (by rw [digitsOf_length]; exact hi), digit_eq hi]

theorem dsum_le {i : Nat} (hi : i ≤ 48) : dsumOf sevm i ≤ 15 * i := by
  induction i with
  | zero => simp only [dsumOf, List.take_zero, List.sum_nil, Nat.mul_zero, Nat.le_refl]
  | succ i ih =>
    rw [dsum_succ (by omega)]
    have := ih (by omega)
    have : dgOf sevm / 2 ^ (252 - 4 * i) % 16 < 16 := Nat.mod_lt _ (by norm_num)
    omega

theorem dsum_48 : dsumOf sevm 48 = (digitsOf sevm).sum := by
  unfold dsumOf
  rw [List.take_of_length_le (by rw [digitsOf_length])]

theorem acceptedOf_iff : acceptedOf sevm = true ↔ dsumOf sevm 48 = 431 := by
  rw [dsum_48]
  simp only [acceptedOf, accepted, digitsOf, p6, Bool.or_eq_true, beq_iff_eq]
  omega

end WotsEvm
