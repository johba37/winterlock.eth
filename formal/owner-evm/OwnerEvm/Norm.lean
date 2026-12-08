import OwnerEvm.Read
import Blanc.Lift.InvWalkWorld
import Blanc.Lift.StaticCall

/-!
# Normal forms for the owner's walks

What the code reads from its surroundings, as numbers: a storage word (`sto`), the owner's own address
(`ownerOf`), the chain id (`chainOf`). `onorm` is `norm_words` with these, the masks this code uses and the
comparison flags it tests.
-/

namespace OwnerEvm

open Jaune Blanc Blanc.Lift

theorem cdw_lt (sevm : Sevm) (k : Nat) : cdw sevm k < 2 ^ 256 := by
  unfold cdw
  have h := toNat_lt' (sevm.data.sliceD k 32 0)
  rw [sliceD_length] at h
  exact Nat.lt_of_lt_of_le h (by norm_num)

theorem cdw_mod (sevm : Sevm) (k : Nat) :
    cdw sevm k % 115792089237316195423570985008687907853269984665640564039457584007913129639936 = cdw sevm k :=
  Nat.mod_eq_of_lt (by have := cdw_lt sevm k; norm_num at this; exact this)

/-- The storage word of account `a` at key `k`, as a number. -/
def sto (b : Devm) (a : Adr) (k : Nat) : Nat := (b.getStorVal a (Nat.toB256 k)).toNat

theorem getStorVal_eq_sto (b : Devm) (a : Adr) (k : Nat) : b.getStorVal a (Nat.toB256 k) = Nat.toB256 (sto b a k) :=
  (toB256_toNat _).symm

theorem sto_lt (b : Devm) (a : Adr) (k : Nat) : sto b a k < 2 ^ 256 := B256.toNat_lt _

theorem sto_mod (b : Devm) (a : Adr) (k : Nat) :
    sto b a k % 115792089237316195423570985008687907853269984665640564039457584007913129639936 = sto b a k :=
  Nat.mod_eq_of_lt (by have := sto_lt b a k; norm_num at this; exact this)

theorem sto_afterSload (sevm : Sevm) (b : Devm) (k : B256) (a : Adr) (k' : Nat) :
    sto (afterSload sevm b k) a k' = sto b a k' := by
  unfold sto
  rw [afterSload_getStorVal]

theorem sto_St (b : Devm) (S : List B256) (M : Mem) (G : Nat) (a : Adr) (k : Nat) :
    sto (St b S M G) a k = sto b a k := rfl

theorem sto_addLog (b : Devm) (l : Log) (a : Adr) (k : Nat) : sto (b.addLog l) a k = sto b a k := rfl

/-- Storage equal as maps reads equal. -/
theorem sto_of_stor {d b : Devm} (h : ∀ a, Devm.getStor d a = Devm.getStor b a) (a : Adr) (k : Nat) :
    sto d a k = sto b a k := by
  show ((Devm.getStor d a).get _).toNat = ((Devm.getStor b a).get _).toNat
  rw [h a]

/-- A store, read back: the stored word at its key, the old word elsewhere. -/
theorem sto_afterSstore (sevm : Sevm) (b : Devm) (key v k : Nat) :
    sto (afterSstore sevm b (Nat.toB256 key) (Nat.toB256 v)) sevm.currentTarget k =
      if k % 2 ^ 256 = key % 2 ^ 256 then v % 2 ^ 256 else sto b sevm.currentTarget k := by
  show ((Devm.getStor (afterSstore sevm b _ _) sevm.currentTarget).get _).toNat = _
  rw [afterSstore_getStor_self, Stor.get_set_ite]
  by_cases h : k % 2 ^ 256 = key % 2 ^ 256
  · rw [if_pos h, if_pos (toB256_congr h.symm), toNat_toB256']
  · have hne : ¬ Nat.toB256 key = Nat.toB256 k := by
      intro e
      have := congrArg B256.toNat e
      rw [toNat_toB256', toNat_toB256'] at this
      exact h this.symm
    rw [if_neg h, if_neg hne]
    rfl

/-- The address the code runs at (for a member's proxy: the proxy), as a number. -/
def ownerOf (sevm : Sevm) : Nat := sevm.currentTarget.toB256.toNat

theorem owner_eq (sevm : Sevm) : sevm.currentTarget.toB256 = Nat.toB256 (ownerOf sevm) := (toB256_toNat _).symm

theorem ownerOf_mod (sevm : Sevm) :
    ownerOf sevm % 115792089237316195423570985008687907853269984665640564039457584007913129639936 = ownerOf sevm :=
  Nat.mod_eq_of_lt (by have := B256.toNat_lt sevm.currentTarget.toB256; norm_num at this; exact this)

/-- The chain id, as a number. -/
def chainOf (sevm : Sevm) : Nat := sevm.benvStat.chainId.toB256.toNat

theorem chain_eq (sevm : Sevm) : sevm.benvStat.chainId.toB256 = Nat.toB256 (chainOf sevm) := (toB256_toNat _).symm

theorem chainOf_mod (sevm : Sevm) :
    chainOf sevm % 115792089237316195423570985008687907853269984665640564039457584007913129639936 = chainOf sevm :=
  Nat.mod_eq_of_lt (by have := B256.toNat_lt sevm.benvStat.chainId.toB256; norm_num at this; exact this)

/-! ## Flags -/

theorem gtCheck_eq (a b : Nat) :
    (Nat.toB256 a >? Nat.toB256 b) = Nat.toB256 (if b % 2 ^ 256 < a % 2 ^ 256 then 1 else 0) := by
  show B256.gtCheck _ _ = _
  unfold B256.gtCheck
  by_cases h : b % 2 ^ 256 < a % 2 ^ 256
  · have hl : Nat.toB256 a > Nat.toB256 b := by
      show Nat.toB256 b < Nat.toB256 a
      rw [B256.lt_iff_toNat_lt_toNat, toNat_toB256', toNat_toB256']; exact h
    simp only [hl, h, ↓reduceIte]; rfl
  · have hl : ¬ Nat.toB256 a > Nat.toB256 b := by
      show ¬ Nat.toB256 b < Nat.toB256 a
      rw [B256.lt_iff_toNat_lt_toNat, toNat_toB256', toNat_toB256']; exact h
    simp only [hl, h, ↓reduceIte]; rfl

/-- A tested word in normal form is zero exactly when its number is, modulo 2²⁵⁶. -/
theorem word_eq_zero (a : Nat) :
    Nat.toB256 a = Nat.toB256 0 ↔
      a % 115792089237316195423570985008687907853269984665640564039457584007913129639936 = 0 := by
  rw [← zero_b256, toB256_eq_zero_iff]
  norm_num

theorem word_ne_zero (a : Nat) :
    Nat.toB256 a ≠ Nat.toB256 0 ↔
      a % 115792089237316195423570985008687907853269984665640564039457584007913129639936 ≠ 0 := by
  rw [ne_eq, word_eq_zero]

theorem flag_zero (c : Prop) [Decidable c] : (if c then 1 else 0) = 0 ↔ ¬ c := by
  split <;> simp_all

theorem flag_nonzero (c : Prop) [Decidable c] : ¬ (if c then 1 else 0) = 0 ↔ c := by
  split <;> simp_all

theorem flag_one (c : Prop) [Decidable c] : (if c then 1 else 0) = 1 ↔ c := by
  split <;> simp_all

/-! ## The code's masks -/

theorem and_160 (x : Nat) : x &&& 1461501637330902918203684832716283019655932542975 = x % 2 ^ 160 :=
  and_low_mask x 160
theorem and_24 (x : Nat) : x &&& 16777215 = x % 2 ^ 24 := and_low_mask x 24
theorem and_32 (x : Nat) : x &&& 4294967295 = x % 2 ^ 32 := and_low_mask x 32
theorem and_8 (x : Nat) : x &&& 255 = x % 2 ^ 8 := and_low_mask x 8
theorem and_64 (x : Nat) : x &&& 18446744073709551615 = x % 2 ^ 64 := and_low_mask x 64
/-- All but the low 64 bits: a tree's root. -/
theorem and_root (x : Nat) :
    x &&& 115792089237316195423570985008687907853269984665640564039439137263839420088320 =
      x / 2 ^ 64 % 2 ^ 192 * 2 ^ 64 := and_mask x 192 64
/-- The high 20 bytes: an address in place. -/
theorem and_hi160 (x : Nat) :
    x &&& 115792089237316195423570985008687907853269984665561335876943319670319585689600 =
      x / 2 ^ 96 % 2 ^ 160 * 2 ^ 96 := and_mask x 160 96
/-- The high four bytes: a selector in place. -/
theorem and_sel (x : Nat) :
    x &&& 115792089210356248756420345214020892766250353992003419616917011526809519390720 =
      x / 2 ^ 224 % 2 ^ 32 * 2 ^ 224 := and_mask x 32 224

/-- A Safe's address, shifted to its place in a tree's key. -/
theorem shl8_and_safe (x : Nat) :
    x * 256 % 115792089237316195423570985008687907853269984665640564039457584007913129639936 &&&
        374144419156711147060143317175368453031918731001600 = x % 2 ^ 160 * 256 := by
  have h := and_mask (x * 256 % 115792089237316195423570985008687907853269984665640564039457584007913129639936)
    160 8
  simp only [Nat.reducePow, Nat.reduceSub, Nat.reduceMul] at h ⊢
  rw [h]
  omega

/-- A setting, shifted to its place in a tree's word. -/
theorem shl40_and_setting (x : Nat) :
    x * 1099511627776 % 115792089237316195423570985008687907853269984665640564039457584007913129639936 &&&
        18446742974197923840 = x % 2 ^ 24 * 1099511627776 := by
  have h := and_mask
    (x * 1099511627776 % 115792089237316195423570985008687907853269984665640564039457584007913129639936) 24 40
  simp only [Nat.reducePow, Nat.reduceSub, Nat.reduceMul] at h ⊢
  rw [h]
  omega

/-- A storage read through the bookkeeping of earlier loads. -/
theorem getStorVal_afterSload' (sevm : Sevm) (b : Devm) (k : B256) (a : Adr) (k' : B256) :
    (afterSload sevm b k).getStorVal a k' = b.getStorVal a k' := afterSload_getStorVal sevm b k a k'

/-- `norm_words`, with storage words, the owner's address and the chain id as numbers, this code's masks, and
tested flags as propositions. -/
syntax "onorm" (Lean.Parser.Tactic.location)? : tactic

macro_rules
  | `(tactic| onorm $[$loc]?) =>
    `(tactic| simp (disch := first | omega | (simp only [List.length_cons, List.length_nil]; omega)) only [lit_eq, Bytes.toNat, Bytes.toNat.aux, toNat_toB256', add_eq, mul_eq, shl_eq, shr_eq, and_eq,
    sub_eq, div_eq, mod_eq, dataWord_eq, keccak_eq, eqCheck_eq, ltCheck_eq, gtCheck_eq, List.length_cons,
    List.length_nil, UInt8.reduceToNat, Nat.reduceMul, Nat.reduceAdd, Nat.reduceSub, Nat.reduceMod, Nat.reduceDiv,
    Nat.reducePow, Nat.reduceLT, Nat.reduceGT, Nat.reduceLeDiff, Nat.reduceEqDiff, ↓reduceIte, Nat.zero_mul,
    Nat.zero_add, Nat.add_zero, Nat.mul_one, Nat.one_mul, Nat.div_one, Nat.pow_zero, mod_of_lt, Nat.mul_div_cancel,
    Nat.reduceAnd, zero_b256, flag_mod, kec_mod, Hk_mod, cdw_mod, sto_mod, ownerOf_mod, chainOf_mod,
    getStorVal_afterSload', getStorVal_eq_sto, sto_afterSload, owner_eq, chain_eq, and_160, and_hi160, shl8_and_safe, shl40_and_setting, and_24, and_32, and_8, and_64, and_root,
    and_sel, word_eq_zero, word_ne_zero, flag_zero, flag_nonzero, flag_one, ne_eq, not_not] $[$loc]?)

end OwnerEvm
