import LsfEvm.Addr

/-!
# The specification's values for a call

What `LeanSphincsF.verifyCall Hk` computes on a call's calldata, step by step, named once so that the loop proofs
and the final theorem speak about the same things. The calldata is read as numbers (`cdN`); `cdw k`, the calldata
word the code loads at byte `k`, is related to the specification's 16-byte values by `cdw_hi` and `cdw_lo`.
-/

namespace LsfEvm

open Jaune Blanc LeanSphincsF

section Values

variable (sevm : Sevm)

/-- The calldata, as byte values. -/
def cdN : List Nat := sevm.data.map UInt8.toNat

def pkOf : List Nat := (cdN sevm).take 32
def msgOf : List Nat := slice (cdN sevm) 32 32
def sigOf : List Nat := (cdN sevm).drop 64
def rootOf : Nat := val (pkOf sevm) 0
def pOf : Nat := val (pkOf sevm) 16
def dgOf : Nat := digest Hk (pOf sevm) (sigOf sevm) (msgOf sevm)
def idxOf : Nat := leafIndex (dgOf sevm)
def uOf (k : Nat) : Nat := forsIndex (dgOf sevm) k
/-- The tops of the first `k` FORS trees, as bytes. -/
def topsOf (k : Nat) : List Nat :=
  (List.range k).flatMap fun κ => forsTops Hk (pOf sevm) (sigOf sevm) (idxOf sevm) κ (uOf sevm κ)
def xOf : Nat := codeword Hk (pOf sevm) (sigOf sevm) (dgOf sevm) (idxOf sevm)
def endOf (i : Nat) : Nat := chainEnd Hk (pOf sevm) (sigOf sevm) (idxOf sevm) (xOf sevm) i
/-- The ends of the first `i` chains, as bytes. -/
def endsOf (i : Nat) : List Nat := (List.range i).flatMap fun j => be 16 (endOf sevm j)
/-- The sum of the first `i` digits. -/
def sumOf (i : Nat) : Nat := ((List.range i).map (digit (xOf sevm))).sum
def leafOf : Nat := wotsLeaf Hk (pOf sevm) (sigOf sevm) (idxOf sevm) (xOf sevm)
/-- The XMSS node after `l` levels. -/
def nodeOf (l : Nat) : Nat :=
  (List.range l).foldl
    (fun v j => th Hk (pOf sevm) NODE 0 (j + 1) (idxOf sevm / 2 ^ (j + 1))
      (pair (idxOf sevm / 2 ^ j % 2) v (val (sigOf sevm) (PATH_AT + 16 * j))))
    (leafOf sevm)

end Values

/-- What the specification says of a call of the right length. -/
theorem verifyCall_eq {sevm : Sevm} (hlen : sevm.data.length = 4724) :
    verifyCall Hk (cdN sevm) = (digitSum (xOf sevm) == TARGET && nodeOf sevm 26 == rootOf sevm) := by
  have hc : (cdN sevm).length = 4724 := by rw [cdN, List.length_map, hlen]
  unfold verifyCall verify
  rw [hc, List.length_drop, hc]
  simp only [show (4724 == 64 + SIG_BYTES) = true from rfl, show (4724 - 64 == SIG_BYTES) = true from rfl,
    Bool.true_and]
  simp only [xOf, nodeOf, rootOf, pOf, pkOf, sigOf, dgOf, idxOf, msgOf, leafOf, xmssRoot]

/-! ## Calldata words -/

theorem slice_cdN (sevm : Sevm) {k n : Nat} (h : k + n ≤ sevm.data.length) :
    toU8 (slice (cdN sevm) k n) = sevm.data.sliceD k n 0 := by
  unfold slice cdN List.sliceD
  rw [← List.map_drop, ← List.map_take, toU8_map, List.takeD_eq_take _ (by rw [List.length_drop]; omega)]

theorem val_cdN (sevm : Sevm) {k : Nat} (h : k + 16 ≤ sevm.data.length) :
    val (cdN sevm) k = Bytes.toNat (sevm.data.sliceD k 16 0) := by
  unfold val slice cdN List.sliceD
  rw [← List.map_drop, ← List.map_take, ofBe_map, List.takeD_eq_take _ (by rw [List.length_drop]; omega)]

/-- The high half of a calldata word is the 16-byte value at its start. -/
theorem cdw_hi (sevm : Sevm) {k : Nat} (h : k + 16 ≤ sevm.data.length) :
    cdw sevm k / 2 ^ 128 = val (cdN sevm) k := by
  unfold cdw
  have L : ∀ m n, (sevm.data.sliceD m n 0).length = n := fun m n => List.takeD_length _ _ _
  have hb := toNat_lt' (sevm.data.sliceD (k + 16) 16 0)
  rw [L, show (256 : Nat) ^ 16 = 2 ^ 128 by norm_num] at hb
  rw [show (32 : Nat) = 16 + 16 from rfl, List.sliceD_split, toNat_append, L, val_cdN sevm h,
    show (256 : Nat) ^ 16 = 2 ^ 128 by norm_num]
  omega

/-- The low half of a calldata word is the 16-byte value after its start. -/
theorem cdw_lo (sevm : Sevm) {k : Nat} (h : k + 32 ≤ sevm.data.length) :
    cdw sevm k % 2 ^ 128 = val (cdN sevm) (k + 16) := by
  unfold cdw
  have L : ∀ m n, (sevm.data.sliceD m n 0).length = n := fun m n => List.takeD_length _ _ _
  have hb := toNat_lt' (sevm.data.sliceD (k + 16) 16 0)
  rw [L, show (256 : Nat) ^ 16 = 2 ^ 128 by norm_num] at hb
  rw [show (32 : Nat) = 16 + 16 from rfl, List.sliceD_split, toNat_append, L, val_cdN sevm (by omega),
    show (256 : Nat) ^ 16 = 2 ^ 128 by norm_num]
  omega

theorem cdw_lt (sevm : Sevm) (k : Nat) : cdw sevm k < 2 ^ 256 := by
  unfold cdw
  have hb := toNat_lt' (sevm.data.sliceD k 32 0)
  rw [List.sliceD, List.takeD_length, show (256 : Nat) ^ 32 = 2 ^ 256 by norm_num] at hb
  exact hb

/-- A calldata word's bytes, as the code writes it to memory. -/
theorem be_cdw (sevm : Sevm) (k : Nat) : toU8 (be 32 (cdw sevm k)) = sevm.data.sliceD k 32 0 := by
  unfold cdw
  have := eq_be_toNat (sevm.data.sliceD k 32 0)
  rw [List.sliceD, List.takeD_length] at this
  exact this.symm

/-! ## The key and the signature's values -/

theorem pOf_eq (sevm : Sevm) (hlen : sevm.data.length = 4724) : pOf sevm = cdw sevm 0 % 2 ^ 128 := by
  rw [cdw_lo sevm (by omega)]
  unfold pOf pkOf val slice
  rw [List.drop_take, List.take_take]
  rfl

theorem rootOf_eq (sevm : Sevm) (hlen : sevm.data.length = 4724) : rootOf sevm = cdw sevm 0 / 2 ^ 128 := by
  rw [cdw_hi sevm (by omega)]
  unfold rootOf pkOf val slice
  rw [List.drop_zero, List.take_take, List.drop_zero]
  rfl

theorem val_sigOf (sevm : Sevm) (pos : Nat) : val (sigOf sevm) pos = val (cdN sevm) (64 + pos) := by
  unfold val sigOf slice
  rw [List.drop_drop]

theorem slice_sigOf (sevm : Sevm) (pos n : Nat) : slice (sigOf sevm) pos n = slice (cdN sevm) (64 + pos) n := by
  unfold sigOf slice
  rw [List.drop_drop]

/-! ## Bounds -/

theorem th_lt (P t step hi lo : Nat) (payload : List Nat) : th Hk P t step hi lo payload < 2 ^ 128 := by
  unfold th
  have := Hk_lt (be 16 P ++ address t step hi lo ++ payload)
  rw [Nat.div_lt_iff_lt_mul (by positivity)]
  calc _ < 2 ^ 256 := this
    _ = 2 ^ 128 * 2 ^ 128 := by norm_num

/-- A fold whose every step is a hash stays below 2^128. -/
theorem foldl_th_lt {α : Type} (f : Nat → α → Nat) (hf : ∀ v a, f v a < 2 ^ 128) :
    ∀ (xs : List α) (v : Nat), v < 2 ^ 128 → xs.foldl f v < 2 ^ 128
  | [], _, hv => hv
  | x :: xs, v, _ => foldl_th_lt f hf xs (f v x) (hf v x)

theorem idxOf_lt (sevm : Sevm) : idxOf sevm < 2 ^ 26 := Nat.mod_lt _ (by positivity)

theorem nodeOf_lt (sevm : Sevm) (l : Nat) : nodeOf sevm l < 2 ^ 128 :=
  foldl_th_lt _ (fun _ _ => th_lt _ _ _ _ _ _) _ _ (th_lt _ _ _ _ _ _)

theorem pOf_lt (sevm : Sevm) (hlen : sevm.data.length = 4724) : pOf sevm < 2 ^ 128 := by
  rw [pOf_eq sevm hlen]; exact Nat.mod_lt _ (by positivity)

theorem rootOf_lt (sevm : Sevm) (hlen : sevm.data.length = 4724) : rootOf sevm < 2 ^ 128 := by
  rw [rootOf_eq sevm hlen, Nat.div_lt_iff_lt_mul (by positivity)]
  have := cdw_lt sevm 0
  calc _ < 2 ^ 256 := this
    _ = 2 ^ 128 * 2 ^ 128 := by norm_num

/-! ## One step of each fold -/

theorem nodeOf_succ (sevm : Sevm) (l : Nat) :
    nodeOf sevm (l + 1) = th Hk (pOf sevm) NODE 0 (l + 1) (idxOf sevm / 2 ^ (l + 1))
      (pair (idxOf sevm / 2 ^ l % 2) (nodeOf sevm l) (val (sigOf sevm) (PATH_AT + 16 * l))) := by
  unfold nodeOf
  rw [List.range_succ, List.foldl_append]
  rfl

theorem digit_lt (x i : Nat) : digit x i < 4 := Nat.mod_lt _ (by norm_num)

theorem sumOf_succ (sevm : Sevm) (i : Nat) : sumOf sevm (i + 1) = sumOf sevm i + digit (xOf sevm) i := by
  unfold sumOf
  rw [List.range_succ, List.map_append, List.sum_append]
  rfl

theorem sumOf_le (sevm : Sevm) (i : Nat) : sumOf sevm i ≤ 3 * i := by
  induction i with
  | zero => exact Nat.zero_le _
  | succ i ih => rw [sumOf_succ]; have := digit_lt (xOf sevm) i; omega

theorem sumOf_64 (sevm : Sevm) : sumOf sevm 64 = digitSum (xOf sevm) := rfl

/-- Sibling `l` on the XMSS path is the high half of the calldata word at 4308 + 16 l. -/
theorem path_sib (sevm : Sevm) (hlen : sevm.data.length = 4724) {l : Nat} (hl : l < 26) :
    val (sigOf sevm) (PATH_AT + 16 * l) = cdw sevm (4308 + l * 16) / 2 ^ 128 := by
  rw [val_sigOf, cdw_hi sevm (by omega), show 64 + (PATH_AT + 16 * l) = 4308 + l * 16 by unfold PATH_AT; omega]

end LsfEvm
