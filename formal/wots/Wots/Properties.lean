import Wots.Spec
import Mathlib.Data.List.Forall2
import Mathlib.Data.Nat.Bits
import Batteries.Data.Nat.Lemmas

/-!
# Properties of the specification

Proved outright from `Spec.lean`, for every hash function:

* `no_domination`: of two different codewords that the verifier accepts, neither is at least the other at every
  position. A signature for a new digest needs, on some chain, a position before the one an earlier signature
  revealed. With checksum encoding the checksum guarantees it, with a target sum the fixed sum does.
* `trunc_eq_of_codeword_eq`: the codeword is the digest's first `n` bytes in base `w`, so equal codewords mean equal
  digests.
* `steps_constant`: with a target sum, every signature, accepted or not, has the code hash the same number of chain
  steps (the claim in the contract's header about gas).
* `tweak_injective` and `fields_fit`: the tweak's fields never overlap for the values a verification uses, so
  different (type, index, chain, step) give different tweaks.
-/

namespace Wots

open List

/-! ## Lists of digits -/

theorem length_toDigits (w k x : Nat) : (toDigits w k x).length = k := by simp [toDigits]

/-- The most significant digit first. -/
theorem toDigits_succ (w k x : Nat) : toDigits w (k + 1) x = (x / w ^ k % w) :: toDigits w k x := by
  unfold toDigits
  rw [List.range_succ_eq_map, List.map_cons, List.map_map]
  congr 1
  apply List.map_congr_left
  intro i hi
  simp only [Function.comp_apply]
  congr 3
  omega

theorem toDigits_lt {w k x : Nat} (hw : 0 < w) : ∀ y ∈ toDigits w k x, y < w := by
  intro y hy
  simp only [toDigits, List.mem_map] at hy
  obtain ⟨i, -, rfl⟩ := hy
  exact Nat.mod_lt _ hw

/-- Digits that are no larger position by position give a value that is no larger. -/
theorem mod_le_of_toDigits_le {w : Nat} :
    ∀ {k x y : Nat}, Forall₂ (· ≤ ·) (toDigits w k x) (toDigits w k y) → x % w ^ k ≤ y % w ^ k
  | 0, x, y, _ => by simp [Nat.mod_one]
  | k + 1, x, y, h => by
    rw [toDigits_succ, toDigits_succ, forall₂_cons] at h
    rw [Nat.mod_pow_succ, Nat.mod_pow_succ]
    have := mod_le_of_toDigits_le h.2
    have := Nat.mul_le_mul_left (w ^ k) h.1
    omega

theorem le_of_toDigits_le {w k x y : Nat} (hx : x < w ^ k) (hy : y < w ^ k)
    (h : Forall₂ (· ≤ ·) (toDigits w k x) (toDigits w k y)) : x ≤ y := by
  have := mod_le_of_toDigits_le h
  rwa [Nat.mod_eq_of_lt hx, Nat.mod_eq_of_lt hy] at this

theorem mod_eq_of_toDigits_eq {w k x y : Nat} (h : toDigits w k x = toDigits w k y) : x % w ^ k = y % w ^ k := by
  have refl : ∀ l : List Nat, Forall₂ (· ≤ ·) l l := fun l => forall₂_same.2 fun a _ => Nat.le_refl a
  have h1 := mod_le_of_toDigits_le (w := w) (k := k) (x := x) (y := y) (by rw [h]; exact refl _)
  have h2 := mod_le_of_toDigits_le (w := w) (k := k) (x := y) (y := x) (by rw [h]; exact refl _)
  omega

/-! ## Sums -/

theorem sum_le_of_forall₂ {a b : List Nat} (h : Forall₂ (· ≤ ·) a b) : a.sum ≤ b.sum := by
  induction h with
  | nil => simp
  | cons hab _ ih => simp only [List.sum_cons]; omega

/-- Position by position no larger, and the same sum: the same list. -/
theorem eq_of_forall₂_of_sum_eq {a b : List Nat} (h : Forall₂ (· ≤ ·) a b) (hs : a.sum = b.sum) : a = b := by
  induction h with
  | nil => rfl
  | cons hab hrest ih =>
    simp only [List.sum_cons] at hs
    have := sum_le_of_forall₂ hrest
    rw [ih (by omega)]
    congr
    omega

theorem sum_le_of_lt {w : Nat} : ∀ {l : List Nat}, (∀ x ∈ l, x < w) → l.sum ≤ l.length * (w - 1)
  | [], _ => by simp
  | x :: l, h => by
    simp only [List.sum_cons, List.length_cons]
    have hx := h x (by simp)
    have := sum_le_of_lt (l := l) (fun y hy => h y (by simp [hy]))
    rw [Nat.succ_mul]
    omega

theorem forall₂_of_getD {a b : List Nat} (hl : a.length = b.length)
    (h : ∀ i < a.length, a.getD i 0 ≤ b.getD i 0) : Forall₂ (· ≤ ·) a b := by
  induction a generalizing b with
  | nil => cases b <;> simp_all
  | cons x a ih =>
    cases b with
    | nil => simp at hl
    | cons y b =>
      simp only [List.length_cons, Nat.add_right_cancel_iff] at hl
      refine forall₂_cons.2 ⟨by simpa using h 0 (by simp), ih hl fun i hi => ?_⟩
      simpa using h (i + 1) (by simp; omega)

/-! ## Parameters -/

theorem numDigits_go_spec {w : Nat} (hw : 2 ≤ w) : ∀ fuel m, m ≤ fuel → m < w ^ numDigits.go w fuel m
  | 0, m, h => by simp [numDigits.go]; omega
  | fuel + 1, m, h => by
    simp only [numDigits.go]
    split
    · rename_i hm
      have hdiv : m / w < m := Nat.div_lt_self (by omega) (by omega)
      have ih := numDigits_go_spec hw fuel (m / w) (by omega)
      rw [Nat.pow_succ]
      have := Nat.lt_mul_div_succ m (show 0 < w by omega)
      calc m < w * (m / w + 1) := by rw [Nat.mul_add, Nat.mul_one]; have := Nat.mod_lt m (show 0 < w by omega); have := Nat.div_add_mod m w; omega
        _ ≤ w * w ^ numDigits.go w fuel (m / w) := Nat.mul_le_mul_left _ ih
        _ = _ := Nat.mul_comm _ _
    · rename_i hm
      simp only [Nat.pow_one]
      omega

/-- `maxSum` fits in `numDigits` base-`w` digits. -/
theorem lt_pow_numDigits {w : Nat} (hw : 2 ≤ w) (m : Nat) : m < w ^ numDigits w m :=
  numDigits_go_spec hw m m (Nat.le_refl m)

theorem Params.two_le_w {p : Params} (hp : p.Valid) : 2 ≤ p.w := by
  obtain ⟨-, hw, -⟩ := hp
  unfold Params.w
  rcases hw with h | h | h <;> simp [h]

/-- The number of chains of every valid parameter set, so chain indices fit their byte. -/
theorem Params.chains_le {p : Params} (hp : p.Valid) : p.chains ≤ 133 := by
  obtain ⟨hn, hw, -⟩ := hp
  unfold Params.chains Params.len2 Params.len1 Params.maxSum Params.len1 Params.w
  rcases hn with hn | hn | hn <;> rcases hw with hw | hw | hw <;> simp only [hn, hw] <;> split <;> decide

theorem Params.w_le {p : Params} (hp : p.Valid) : p.w ≤ 256 := by
  obtain ⟨-, hw, -⟩ := hp
  unfold Params.w
  rcases hw with h | h | h <;> simp [h]

/-- `w ^ len1 = 2 ^ 8n`: the message digits are exactly the first `n` bytes. -/
theorem Params.w_pow_len1 {p : Params} (hp : p.Valid) : p.w ^ p.len1 = 2 ^ (8 * p.n) := by
  obtain ⟨hn, hw, -⟩ := hp
  unfold Params.w Params.len1
  rw [← Nat.pow_mul]
  rcases hn with hn | hn | hn <;> rcases hw with hw | hw | hw <;> simp [hn, hw]

/-! ## Codewords -/

theorem length_messageDigits (p : Params) (d : Word) : (messageDigits p d).length = p.len1 := by
  simp [messageDigits, length_toDigits]

theorem length_codeword (p : Params) (d : Word) : (codeword p d).length = p.chains := by
  simp [codeword, checksumDigits, messageDigits, length_toDigits, Params.chains]

theorem messageDigits_lt {p : Params} (hp : p.Valid) (d : Word) : ∀ x ∈ messageDigits p d, x < p.w :=
  toDigits_lt (by have := Params.two_le_w hp; omega)

theorem sum_messageDigits_le {p : Params} (hp : p.Valid) (d : Word) : (messageDigits p d).sum ≤ p.maxSum := by
  have := sum_le_of_lt (messageDigits_lt hp d)
  rwa [length_messageDigits] at this

/-- **No codeword the verifier accepts dominates another.** If two digests are both accepted and their codewords
differ, then on some chain the second codeword's digit is below the first's: a signature of the second digest reveals
a value earlier on that chain than a signature of the first did, so it cannot be computed from the first signature by
hashing forward. -/
theorem no_domination {p : Params} (hp : p.Valid) {d d' : Word}
    (h : accepted p d = true) (h' : accepted p d' = true) (hne : codeword p d ≠ codeword p d') :
    ∃ i < p.chains, (codeword p d').getD i 0 < (codeword p d).getD i 0 := by
  by_contra hcon
  push_neg at hcon
  have hall : Forall₂ (· ≤ ·) (codeword p d) (codeword p d') :=
    forall₂_of_getD (by simp [length_codeword]) (fun i hi => hcon i (by rwa [length_codeword] at hi))
  have hm : Forall₂ (· ≤ ·) (messageDigits p d) (messageDigits p d') := by
    have := forall₂_take p.len1 hall
    simp only [codeword] at this
    rwa [List.take_left' (length_messageDigits p d), List.take_left' (length_messageDigits p d')] at this
  have hc : Forall₂ (· ≤ ·) (checksumDigits p (messageDigits p d)) (checksumDigits p (messageDigits p d')) := by
    have := forall₂_drop p.len1 hall
    simp only [codeword] at this
    rwa [List.drop_left' (length_messageDigits p d), List.drop_left' (length_messageDigits p d')] at this
  have hsum := sum_le_of_forall₂ hm
  have hle := sum_messageDigits_le hp d
  have hle' := sum_messageDigits_le hp d'
  have heq : (messageDigits p d).sum = (messageDigits p d').sum := by
    by_cases hT : p.targetSum = 0
    · -- checksum encoding: the checksum of the first digest is no larger than that of the second
      have hlt : p.maxSum < p.w ^ p.len2 := by
        simp only [Params.len2, hT, if_true]
        exact lt_pow_numDigits (Params.two_le_w hp) _
      have := le_of_toDigits_le (by omega) (by omega) hc
      omega
    · -- target sum: both digests add up to the target
      simp only [accepted, Bool.or_eq_true, beq_iff_eq, hT, false_or] at h h'
      omega
  apply hne
  simp only [codeword, eq_of_forall₂_of_sum_eq hm heq]

/-- **Equal codewords, equal digests.** The message digits are the digest's first `n` bytes in base `w`, so two
digests with the same codeword agree in the bytes the verifier keeps. -/
theorem trunc_eq_of_codeword_eq {p : Params} (hp : p.Valid) {d d' : Word} (hd : d < 2 ^ 256) (hd' : d' < 2 ^ 256)
    (h : codeword p d = codeword p d') : p.trunc d = p.trunc d' := by
  have hm : messageDigits p d = messageDigits p d' := by
    have := congrArg (List.take p.len1) h
    simp only [codeword] at this
    rwa [List.take_left' (length_messageDigits p d), List.take_left' (length_messageDigits p d')] at this
  have := mod_eq_of_toDigits_eq hm
  rw [Params.w_pow_len1 hp] at this
  have hn : 8 * p.n ≤ 256 := by obtain ⟨hn, -, -⟩ := hp; omega
  have hlt : ∀ x, x < 2 ^ 256 → x / 2 ^ (256 - 8 * p.n) < 2 ^ (8 * p.n) := by
    intro x hx
    rw [Nat.div_lt_iff_lt_mul (Nat.two_pow_pos _), ← Nat.pow_add]
    rwa [show 8 * p.n + (256 - 8 * p.n) = 256 by omega]
  rw [Nat.mod_eq_of_lt (hlt d hd), Nat.mod_eq_of_lt (hlt d' hd')] at this
  simp only [Params.trunc, this]

/-! ## The same number of chain steps for every signature (target sum) -/

/-- The digits `_encode` puts in place of the message digits when they miss the target sum: `w - 1` as often as it
fits, then the remainder, then zeros (WotsVerifier.sol, `_encode`, the block after `hit := 1`). -/
def fillDigits (p : Params) : List Nat :=
  (List.range p.len1).map fun i =>
    if i < p.targetSum / (p.w - 1) then p.w - 1
    else if i = p.targetSum / (p.w - 1) then p.targetSum % (p.w - 1) else 0

/-- The digits whose chains the code hashes: the codeword, or `fillDigits` when the digest is not accepted. -/
def hashedDigits (p : Params) (d : Word) : List Nat := if accepted p d then codeword p d else fillDigits p

theorem sum_fill (q a r : Nat) : ∀ L : Nat,
    ((List.range L).map fun i => if i < q then a else if i = q then r else 0).sum =
      min q L * a + if q < L then r else 0
  | 0 => by simp
  | L + 1 => by
    rw [List.range_succ, List.map_append, Nat.sum_append, sum_fill q a r L]
    simp only [List.map_cons, List.map_nil, List.sum_cons, List.sum_nil, Nat.add_zero]
    rcases Nat.lt_trichotomy L q with h | h | h
    · rw [Nat.min_eq_right (by omega), Nat.min_eq_right (by omega), Nat.succ_mul]
      simp [h, show ¬ q < L by omega, show ¬ q < L + 1 by omega]
    · subst h
      rw [Nat.min_eq_left (by omega), Nat.min_eq_left (by omega)]
      simp
    · rw [Nat.min_eq_left (by omega), Nat.min_eq_left (by omega)]
      simp [h, show q < L + 1 by omega, show ¬ L < q by omega, show L ≠ q by omega]

theorem sum_map_sub {c : Nat} : ∀ {l : List Nat}, (∀ x ∈ l, x ≤ c) →
    (l.map (c - ·)).sum = l.length * c - l.sum
  | [], _ => by simp
  | x :: l, h => by
    have hx := h x (by simp)
    have hl : ∀ y ∈ l, y ≤ c := fun y hy => h y (by simp [hy])
    have ih := sum_map_sub hl
    have hs : l.sum ≤ l.length * c := by
      have := sum_le_of_lt (w := c + 1) (l := l) (fun y hy => Nat.lt_succ_of_le (hl y hy))
      simpa using this
    simp only [List.map_cons, List.sum_cons, List.length_cons, ih, Nat.succ_mul]
    omega

theorem fillDigits_spec {p : Params} (hp : p.Valid) :
    (fillDigits p).length = p.len1 ∧ (∀ x ∈ fillDigits p, x ≤ p.w - 1) ∧ (fillDigits p).sum = p.targetSum := by
  have hw := Params.two_le_w hp
  have hle : p.targetSum ≤ p.len1 * (p.w - 1) := hp.2.2
  refine ⟨by simp [fillDigits], ?_, ?_⟩
  · intro x hx
    simp only [fillDigits, List.mem_map] at hx
    obtain ⟨i, -, rfl⟩ := hx
    split_ifs
    · exact Nat.le_refl _
    · exact Nat.le_of_lt (Nat.mod_lt _ (by omega))
    · exact Nat.zero_le _
  · unfold fillDigits
    rw [sum_fill]
    set q := p.targetSum / (p.w - 1)
    have hdm := Nat.div_add_mod p.targetSum (p.w - 1)
    have hq : q ≤ p.len1 := by
      rw [Nat.div_le_iff_le_mul_add_pred (by omega)]
      have := Nat.mul_comm p.len1 (p.w - 1)
      omega
    rcases Nat.lt_or_ge q p.len1 with h | h
    · rw [Nat.min_eq_left (by omega), if_pos h, Nat.mul_comm]
      omega
    · have hq' : q = p.len1 := by omega
      rw [Nat.min_eq_right (by omega), if_neg (by omega)]
      -- `T ≥ len1 · (w - 1)` here, so the remainder is 0
      have : p.len1 * (p.w - 1) ≤ p.targetSum := by
        rw [← hq']
        exact Nat.div_mul_le_self _ _
      omega

/-- **The gas claim in the contract's header.** With a target sum, the code hashes `len1 · (w - 1) - T` chain steps
for every signature, accepted or not: as many for an invalid signature as for a valid one. -/
theorem steps_constant {p : Params} (hp : p.Valid) (hT : p.targetSum ≠ 0) (d : Word) :
    ((hashedDigits p d).map (p.w - 1 - ·)).sum = p.maxSum - p.targetSum := by
  unfold hashedDigits
  split
  · rename_i hacc
    have hlen2 : p.len2 = 0 := by simp [Params.len2, hT]
    have hcw : codeword p d = messageDigits p d := by
      simp [codeword, checksumDigits, hlen2, toDigits]
    have hsum : (messageDigits p d).sum = p.targetSum := by
      simp only [accepted, Bool.or_eq_true, beq_iff_eq, hT, false_or] at hacc
      exact hacc
    rw [hcw, sum_map_sub (fun x hx => Nat.le_sub_one_of_lt (messageDigits_lt hp d x hx)), length_messageDigits,
      hsum, Params.maxSum]
  · obtain ⟨hl, hlt, hs⟩ := fillDigits_spec hp
    rw [sum_map_sub hlt, hl, hs, Params.maxSum]

/-! ## Tweaks -/

/-- Or-ing a multiple of `2^k` with a number below `2^k` adds them. -/
theorem or_eq_add_of_lt {x y k : Nat} (hx : x % 2 ^ k = 0) (hy : y < 2 ^ k) : x ||| y = x + y := by
  have : x = (x / 2 ^ k) <<< k := by
    rw [Nat.shiftLeft_eq]
    exact (Nat.div_mul_cancel (Nat.dvd_of_mod_eq_zero hx)).symm
  rw [this, ← Nat.shiftLeft_add_eq_or_of_lt hy]

/-- With every field in range, the tweak is the sum of its fields at their bit positions. -/
theorem tweak_eq {seed type index chain step : Nat} (ht : type < 2 ^ 8) (hi : index < 2 ^ 64) (hc : chain < 2 ^ 8)
    (hs : step < 2 ^ 8) :
    tweak seed type index chain step =
      seed * 2 ^ 128 + type * 2 ^ 120 + index * 2 ^ 56 + chain * 2 ^ 48 + step * 2 ^ 40 := by
  unfold tweak
  simp only [Nat.shiftLeft_eq]
  rw [or_eq_add_of_lt (x := seed * 2 ^ 128) (y := type * 2 ^ 120) (k := 128) (by omega) (by omega),
    or_eq_add_of_lt (x := seed * 2 ^ 128 + type * 2 ^ 120) (y := index * 2 ^ 56) (k := 120) (by omega) (by omega),
    or_eq_add_of_lt (x := seed * 2 ^ 128 + type * 2 ^ 120 + index * 2 ^ 56) (y := chain * 2 ^ 48) (k := 56)
      (by omega) (by omega),
    or_eq_add_of_lt (x := seed * 2 ^ 128 + type * 2 ^ 120 + index * 2 ^ 56 + chain * 2 ^ 48) (y := step * 2 ^ 40)
      (k := 48) (by omega) (by omega)]

/-- A number written as `a · K + b` with `b < K` gives back `a` and `b`. -/
theorem split_eq {a b a' b' K : Nat} (hb : b < K) (hb' : b' < K) (h : a * K + b = a' * K + b') :
    a = a' ∧ b = b' := by
  have hK : 0 < K := by omega
  have h1 : (a * K + b) / K = a := by
    rw [Nat.add_comm, Nat.add_mul_div_right _ _ hK, Nat.div_eq_of_lt hb, Nat.zero_add]
  have h2 : (a' * K + b') / K = a' := by
    rw [Nat.add_comm, Nat.add_mul_div_right _ _ hK, Nat.div_eq_of_lt hb', Nat.zero_add]
  have : a = a' := by rw [← h1, ← h2, h]
  subst this
  omega

/-- **Different fields, different tweaks**, while the type, chain index and step fit a byte and the index 64 bits.
(The seed may be any size: it is the top field.) -/
theorem tweak_injective {s t i c j s' t' i' c' j' : Nat}
    (ht : t < 2 ^ 8) (hi : i < 2 ^ 64) (hc : c < 2 ^ 8) (hj : j < 2 ^ 8)
    (ht' : t' < 2 ^ 8) (hi' : i' < 2 ^ 64) (hc' : c' < 2 ^ 8) (hj' : j' < 2 ^ 8)
    (h : tweak s t i c j = tweak s' t' i' c' j') : s = s' ∧ t = t' ∧ i = i' ∧ c = c' ∧ j = j' := by
  rw [tweak_eq ht hi hc hj, tweak_eq ht' hi' hc' hj'] at h
  have h1 : s * 2 ^ 128 + (t * 2 ^ 120 + i * 2 ^ 56 + c * 2 ^ 48 + j * 2 ^ 40) =
      s' * 2 ^ 128 + (t' * 2 ^ 120 + i' * 2 ^ 56 + c' * 2 ^ 48 + j' * 2 ^ 40) := by
    simpa only [Nat.add_assoc] using h
  obtain ⟨rfl, h2⟩ := split_eq (by omega) (by omega) h1
  have h3 : t * 2 ^ 120 + (i * 2 ^ 56 + c * 2 ^ 48 + j * 2 ^ 40) =
      t' * 2 ^ 120 + (i' * 2 ^ 56 + c' * 2 ^ 48 + j' * 2 ^ 40) := by
    simpa only [Nat.add_assoc] using h2
  obtain ⟨rfl, h4⟩ := split_eq (by omega) (by omega) h3
  have h5 : i * 2 ^ 56 + (c * 2 ^ 48 + j * 2 ^ 40) = i' * 2 ^ 56 + (c' * 2 ^ 48 + j' * 2 ^ 40) := by
    simpa only [Nat.add_assoc] using h4
  obtain ⟨rfl, h6⟩ := split_eq (by omega) (by omega) h5
  have h7 : c * 2 ^ 48 + j * 2 ^ 40 = c' * 2 ^ 48 + j' * 2 ^ 40 := h6
  obtain ⟨rfl, h8⟩ := split_eq (by omega) (by omega) h7
  exact ⟨rfl, rfl, rfl, rfl, Nat.eq_of_mul_eq_mul_right (Nat.two_pow_pos 40) (by omega)⟩

theorem codeword_lt {p : Params} (hp : p.Valid) (d : Word) : ∀ x ∈ codeword p d, x < p.w := by
  have hw : 0 < p.w := by have := Params.two_le_w hp; omega
  intro x hx
  simp only [codeword, List.mem_append] at hx
  rcases hx with hx | hx
  · exact messageDigits_lt hp d x hx
  · exact toDigits_lt hw x hx

/-- **The fields a verification uses fit.** For a valid parameter set every chain index is below 133, every digit
below `w ≤ 256`, so every chain step `j` (from the revealed digit to `w - 2`) fits its byte; tree levels fit theirs
for paths of at most 255 levels, and key and parent indices are below 2⁶⁴ once the key index is (`computeRoot`
reverts otherwise). With `tweak_injective`, no two hash calls of one verification share a tweak, nor do calls for
different keys or trees with different seeds. -/
theorem fields_fit {p : Params} (hp : p.Valid) (d : Word) :
    p.chains < 2 ^ 8 ∧ p.w ≤ 2 ^ 8 ∧ ∀ x ∈ codeword p d, x < p.w :=
  ⟨by have := Params.chains_le hp; omega, Params.w_le hp, codeword_lt hp d⟩

end Wots
