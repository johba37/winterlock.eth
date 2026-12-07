import WotsEvm.Inv
import WotsEvm.Lemmas

/-!
# The Merkle climb (entry 5, pc `0x311`)

One iteration from `InvClimb l` either climbs one level (back to the head with `InvClimb (l + 1)`) or, at
`l = nLOf`, returns `node * hit` (`Final`, through entry 4).

The body has no branch: bit `l` of the key index picks the addresses of the two children, `0x20 + 32 bit` for the
node so far and `0x40 - 32 bit` for the sibling. The proof splits on the bit over memory contents.
-/

namespace WotsEvm

open Jaune Blanc Blanc.Lift Blanc.Lift.WotsVerifierD6 Wots

/-! ## The specification side -/

theorem sibsOf_length (sevm : Sevm) : (sibsOf sevm).length = nLOf sevm := by
  rw [sibsOf, List.length_map, List.length_range]

/-- One more sibling: the first `l + 1` siblings are the first `l` and sibling `l`. -/
theorem sibsOf_take_succ {sevm : Sevm} {l : Nat} (hl : l < nLOf sevm) :
    (sibsOf sevm).take (l + 1) = (sibsOf sevm).take l ++ [valueAt p6 (sigOf sevm) (1176 + 24 * l)] := by
  rw [List.take_add_one, sibsOf, List.getElem?_map, List.getElem?_range hl]
  rfl

/-- Climbing along one more sibling is one more level on top of the climb so far. -/
theorem climb_snoc (H : Hashes) (p : Params) (seed ki : Nat) (y : Word) :
    ∀ (L : List Word) (m x : Nat),
      climb H p seed ki m x (L ++ [y]) = climb H p seed ki (m + L.length) (climb H p seed ki m x L) [y]
  | [], m, x => by rw [List.nil_append, List.length_nil, Nat.add_zero]; rfl
  | s :: L, m, x => by
    have ih := climb_snoc H p seed ki y L (m + 1)
      (if ki >>> m % 2 = 0 then node H p seed (m + 1) (ki >>> (m + 1)) x s
        else node H p seed (m + 1) (ki >>> (m + 1)) s x)
    rw [show m + 1 + L.length = m + (s :: L).length by rw [List.length_cons]; omega] at ih
    exact ih

/-- The node one level up: bit `l` of the key index says on which side the node so far goes. -/
theorem nodeAt_succ {sevm : Sevm} {l : Nat} (hl : l < nLOf sevm) :
    nodeAt sevm (l + 1) =
      if kiOf sevm >>> l % 2 = 0 then
        node Hk p6 (seedOf sevm) (l + 1) (kiOf sevm >>> (l + 1)) (nodeAt sevm l)
          (valueAt p6 (sigOf sevm) (1176 + 24 * l))
      else
        node Hk p6 (seedOf sevm) (l + 1) (kiOf sevm >>> (l + 1)) (valueAt p6 (sigOf sevm) (1176 + 24 * l))
          (nodeAt sevm l) := by
  unfold nodeAt
  rw [sibsOf_take_succ hl, climb_snoc, List.length_take, sibsOf_length, Nat.min_eq_left (by omega),
    Nat.zero_add]
  rfl

/-! ## Words -/

/-- The code's `and(shl(55, idx), mask25)` is `shl(56, shr(1, idx))`. -/
theorem idx_mask {k : Nat} (hk : k < 2 ^ 64) :
    (k <<< 55) % 2 ^ 256 &&& (2 ^ 256 - 2 ^ 56) = (k >>> 1) <<< 56 := by
  have h55 : k <<< 55 < 2 ^ 256 := by
    rw [Nat.shiftLeft_eq]
    have : k * 2 ^ 55 < 2 ^ 64 * 2 ^ 55 := Nat.mul_lt_mul_of_pos_right hk (Nat.two_pow_pos _)
    have e : (2 : Nat) ^ 64 * 2 ^ 55 = 2 ^ 119 := by norm_num
    have : (2 : Nat) ^ 119 < 2 ^ 256 := by norm_num
    omega
  have hm : (2 : Nat) ^ 256 - 2 ^ 56 = (2 ^ 200 - 1) <<< 56 := by decide
  rw [Nat.mod_eq_of_lt h55, hm]
  apply Nat.eq_of_testBit_eq
  intro i
  rw [Nat.testBit_and, Nat.testBit_shiftLeft, Nat.testBit_shiftLeft, Nat.testBit_shiftLeft,
    Nat.testBit_shiftRight, Nat.testBit_two_pow_sub_one]
  by_cases h56 : 56 ≤ i
  · rw [show i - 55 = 1 + (i - 56) by omega]
    by_cases h200 : i - 56 < 200
    · simp only [ge_iff_le, h56, show 55 ≤ i by omega, h200, decide_true, Bool.true_and, Bool.and_true]
    · have hb : k.testBit (1 + (i - 56)) = false :=
        Nat.testBit_lt_two_pow (Nat.lt_of_lt_of_le hk (Nat.pow_le_pow_right (by norm_num) (by omega)))
      simp only [hb, Bool.false_and, Bool.and_false]
  · simp only [ge_iff_le, h56, decide_false, Bool.false_and, Bool.and_false]

theorem or_swap4 (a b c d : Nat) : a ||| c ||| (b ||| d) = a ||| b ||| (c ||| d) := by
  apply Nat.eq_of_testBit_eq; intro i; simp only [Nat.testBit_or]
  cases a.testBit i <;> cases b.testBit i <;> cases c.testBit i <;> cases d.testBit i <;> rfl

theorem or_shuffle (s t x y : Nat) : s ||| (x ||| y) ||| t = s ||| t ||| x ||| y := by
  apply Nat.eq_of_testBit_eq; intro i; simp only [Nat.testBit_or]
  cases s.testBit i <;> cases t.testBit i <;> cases x.testBit i <;> cases y.testBit i <;> rfl

/-- `B256.toNat` preserves bitwise `or`. -/
theorem toNat_or256 (x y : B256) : (x ||| y).toNat = x.toNat ||| y.toNat := by
  obtain ⟨a, b⟩ := x
  obtain ⟨c, d⟩ := y
  show (B256.or (a, b) (c, d)).toNat = B256.toNat (a, b) ||| B256.toNat (c, d)
  simp only [B256.or, B256.toNat, B128.toNat_or, Nat.shiftLeft_or_distrib]
  exact or_swap4 _ _ _ _

/-- The tweak the code builds for level `l + 1`, field by field, is the specification's node tweak. -/
theorem node_tweak_eq {seed ki l : Nat} (hs : seed < 2 ^ 128) (hk : ki < 2 ^ 64) (hl : l + 1 < 2 ^ 64) :
    (Nat.toB256 (seed <<< 128) |||
        (Nat.toB256 (ki >>> l) <<< (Bytes.toB256 [55]).toNat &&& Bytes.toB256 [255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 0, 0, 0, 0, 0, 0, 0] |||
          Nat.toB256 (l + 1) <<< (Bytes.toB256 [40]).toNat) |||
      Bytes.toB256 [2, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]) =
      Nat.toB256 (tweak seed typeNode (ki >>> (l + 1)) 0 (l + 1)) := by
  have n55 : (Bytes.toB256 [55]).toNat = 55 := by decide
  have n40 : (Bytes.toB256 [40]).toNat = 40 := by decide
  have nm : (Bytes.toB256 [255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 0, 0, 0, 0, 0, 0, 0]).toNat = 2 ^ 256 - 2 ^ 56 := by decide
  have nt : (Bytes.toB256 [2, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]).toNat = typeNode <<< 120 := by decide
  have hseed : seed <<< 128 < 2 ^ 256 := by
    rw [Nat.shiftLeft_eq]
    have : seed * 2 ^ 128 < 2 ^ 128 * 2 ^ 128 := Nat.mul_lt_mul_of_pos_right hs (Nat.two_pow_pos _)
    have e : (2 : Nat) ^ 128 * 2 ^ 128 = 2 ^ 256 := by norm_num
    omega
  have hki : ki >>> l < 2 ^ 64 := by
    rw [Nat.shiftRight_eq_div_pow]
    exact Nat.lt_of_le_of_lt (Nat.div_le_self _ _) hk
  have h64 : (2 : Nat) ^ 64 < 2 ^ 256 := by norm_num
  have hl40 : (l + 1) <<< 40 < 2 ^ 256 := by
    rw [Nat.shiftLeft_eq]
    have : (l + 1) * 2 ^ 40 < 2 ^ 64 * 2 ^ 40 := Nat.mul_lt_mul_of_pos_right hl (Nat.two_pow_pos _)
    have e : (2 : Nat) ^ 64 * 2 ^ 40 = 2 ^ 104 := by norm_num
    have : (2 : Nat) ^ 104 < 2 ^ 256 := by norm_num
    omega
  have e : (Nat.toB256 (seed <<< 128) |||
        (Nat.toB256 (ki >>> l) <<< (Bytes.toB256 [55]).toNat &&& Bytes.toB256 [255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 0, 0, 0, 0, 0, 0, 0] |||
          Nat.toB256 (l + 1) <<< (Bytes.toB256 [40]).toNat) |||
      Bytes.toB256 [2, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]).toNat = tweak seed typeNode (ki >>> (l + 1)) 0 (l + 1) := by
    rw [toNat_or256, toNat_or256, toNat_or256, Blanc.B256.toNat_and, B256.toNat_shiftLeft,
      B256.toNat_shiftLeft, n55, n40, nm, nt, B256.toNat_toB256_of_lt hseed,
      B256.toNat_toB256_of_lt (Nat.lt_trans hki h64), B256.toNat_toB256_of_lt (by omega), idx_mask hki,
      ← Nat.shiftRight_add, Nat.mod_eq_of_lt hl40]
    unfold tweak
    rw [Nat.zero_shiftLeft, Nat.or_zero]
    exact or_shuffle _ _ _ _
  apply B256.toNat_inj
  rw [e, B256.toNat_toB256_of_lt (e ▸ B256.toNat_lt _)]

/-- The node hash: three words written at `0`, `0x20`, `0x40`, hashed and masked. -/
theorem hash3 {M : Mem} (hM : Mem.Wf M) (t a c : Nat) :
    ((((M.write 0 (Nat.toB256 t).toBytes).write 32 (Nat.toB256 a).toBytes).write 64
      (Nat.toB256 c).toBytes).read 0 96).1.keccak &&& maskD6 = Nat.toB256 (p6.trunc (p6.hash Hk [t, a, c])) := by
  have h1 := hM.write 0 (Nat.toB256 t).toBytes
  have h2 := h1.write 32 (Nat.toB256 a).toBytes
  have hr := (((Mem.reads_data M).write hM 0 (Nat.toB256 t).toBytes).write h1 32 (Nat.toB256 a).toBytes).write h2
    64 (Nat.toB256 c).toBytes
  refine hash_mask hr 0 [t, a, c] ?_
  have L : ∀ w : B256, w.toBytes.length = 32 := fun _ => rfl
  intro j hj
  match j, hj with
  | 0, _ =>
    rw [show 0 + 32 * 0 = 0 from rfl, Bytes.sliceD_writeAt_before _ _ 0 32 64 (by omega),
      Bytes.sliceD_writeAt_before _ _ 0 32 32 (by omega)]
    have k := Bytes.sliceD_writeAt M.data.toList (Nat.toB256 t).toBytes 0
    rw [L] at k
    exact k
  | 1, _ =>
    rw [show 0 + 32 * 1 = 32 from rfl, Bytes.sliceD_writeAt_before _ _ 32 32 64 (by omega)]
    have k := Bytes.sliceD_writeAt (Bytes.writeAt M.data.toList 0 (Nat.toB256 t).toBytes) (Nat.toB256 a).toBytes 32
    rw [L] at k
    exact k
  | 2, _ =>
    rw [show 0 + 32 * 2 = 64 from rfl]
    have k := Bytes.sliceD_writeAt (Bytes.writeAt (Bytes.writeAt M.data.toList 0 (Nat.toB256 t).toBytes) 32
      (Nat.toB256 a).toBytes) (Nat.toB256 c).toBytes 64
    rw [L] at k
    exact k
  | n + 3, h => exact absurd h (by simp only [List.length_cons, List.length_nil]; omega)

/-- The node hash with the children in the other order: the right child written at `0x40` first, then the left
child at `0x20`. -/
theorem climb_hash3_swap {M : Mem} (hM : Mem.Wf M) (t a c : Nat) :
    ((((M.write 0 (Nat.toB256 t).toBytes).write 64 (Nat.toB256 c).toBytes).write 32
      (Nat.toB256 a).toBytes).read 0 96).1.keccak &&& maskD6 = Nat.toB256 (p6.trunc (p6.hash Hk [t, a, c])) := by
  have h1 := hM.write 0 (Nat.toB256 t).toBytes
  have h2 := h1.write 64 (Nat.toB256 c).toBytes
  have hr := (((Mem.reads_data M).write hM 0 (Nat.toB256 t).toBytes).write h1 64 (Nat.toB256 c).toBytes).write h2
    32 (Nat.toB256 a).toBytes
  refine hash_mask hr 0 [t, a, c] ?_
  have L : ∀ w : B256, w.toBytes.length = 32 := fun _ => rfl
  intro j hj
  match j, hj with
  | 0, _ =>
    rw [show 0 + 32 * 0 = 0 from rfl, Bytes.sliceD_writeAt_before _ _ 0 32 32 (by omega),
      Bytes.sliceD_writeAt_before _ _ 0 32 64 (by omega)]
    have k := Bytes.sliceD_writeAt M.data.toList (Nat.toB256 t).toBytes 0
    rw [L] at k
    exact k
  | 1, _ =>
    rw [show 0 + 32 * 1 = 32 from rfl]
    have k := Bytes.sliceD_writeAt (Bytes.writeAt (Bytes.writeAt M.data.toList 0 (Nat.toB256 t).toBytes) 64
      (Nat.toB256 c).toBytes) (Nat.toB256 a).toBytes 32
    rw [L] at k
    exact k
  | 2, _ =>
    have La := L (Nat.toB256 a)
    rw [show 0 + 32 * 2 = 64 from rfl, Bytes.sliceD_writeAt_after _ _ 64 32 32 (by omega)]
    have k := Bytes.sliceD_writeAt (Bytes.writeAt M.data.toList 0 (Nat.toB256 t).toBytes) (Nat.toB256 c).toBytes 64
    rw [L] at k
    exact k
  | n + 3, h => exact absurd h (by simp only [List.length_cons, List.length_nil]; omega)

/-- Bit 5 of `k << 5` (in 256 bits) is bit 0 of `k`. -/
theorem climb_bit (k : Nat) : (k <<< 5) % 2 ^ 256 &&& 2 ^ 5 = 2 ^ 5 * (k % 2) := by
  apply Nat.eq_of_testBit_eq
  intro i
  rw [Nat.testBit_and, Nat.testBit_mod_two_pow, Nat.testBit_shiftLeft, Nat.testBit_two_pow]
  rcases Nat.mod_two_eq_zero_or_one k with h | h
  · rw [h, Nat.mul_zero, Nat.zero_testBit]
    by_cases hi : 5 = i
    · subst hi
      have h0 : k.testBit 0 = false := by rw [Nat.testBit_zero, h]; rfl
      rw [Nat.sub_self, h0]
      rfl
    · simp only [hi, decide_false, Bool.and_false]
  · rw [h, Nat.mul_one, Nat.testBit_two_pow]
    by_cases hi : 5 = i
    · subst hi
      have h0 : k.testBit 0 = true := by rw [Nat.testBit_zero, h]; rfl
      rw [Nat.sub_self, h0]
      rfl
    · simp only [hi, decide_false, Bool.and_false]

/-- The code's child offset `and(shl(5, idx), 32)` is `32 * (idx % 2)`. -/
theorem climb_off {k : Nat} (hk : k < 2 ^ 256) :
    (Nat.toB256 k <<< (Bytes.toB256 [5]).toNat &&& Bytes.toB256 [32]).toNat = 32 * (k % 2) := by
  rw [Blanc.B256.toNat_and, B256.toNat_shiftLeft, B256.toNat_toB256_of_lt hk,
    show (Bytes.toB256 [5]).toNat = 5 by decide, show (Bytes.toB256 [32]).toNat = 2 ^ 5 by decide, climb_bit]
  rfl

theorem climb_off_even {k : Nat} (hk : k < 2 ^ 256) (h : k % 2 = 0) :
    (Nat.toB256 k <<< (Bytes.toB256 [5]).toNat &&& Bytes.toB256 [32]) = Bytes.toB256 [] := by
  apply B256.toNat_inj
  rw [climb_off hk, h, show (Bytes.toB256 []).toNat = 0 by decide]

theorem climb_off_odd {k : Nat} (hk : k < 2 ^ 256) (h : k % 2 = 1) :
    (Nat.toB256 k <<< (Bytes.toB256 [5]).toNat &&& Bytes.toB256 [32]) = Bytes.toB256 [32] := by
  apply B256.toNat_inj
  rw [climb_off hk, h, show (Bytes.toB256 [32]).toNat = 32 by decide]

theorem climb_step {sevm : Sevm} {b d : Devm} {l : Nat} {r : Seg} (hc : Checked sevm) (hI : InvClimb sevm b l d)
    (run : SFunc.RunCut prog sevm [5, 3, 1] d t_0311_c5 r) :
    Seg.LoopPost 5 (fun d => ∃ l, InvClimb sevm b l d) (Final sevm) r := by
  obtain ⟨hl, M, G, hM, rfl⟩ := hI
  have hlen := hc.len_lt
  have hki := hc.ki_lt
  have hnL : nLOf sevm = (lenOf sevm - 1176) / 24 := rfl
  have hnL64 : nLOf sevm < 2 ^ 64 := by omega
  have n0 : (Bytes.toB256 []).toNat = 0 := by decide
  have n32 : (Bytes.toB256 [32]).toNat = 32 := by decide
  have n96 : (Bytes.toB256 [96]).toNat = 96 := by decide
  unfold t_0311_c5 at run
  winv at run
  rcases ric_branch run with ⟨hz, _, run⟩ | ⟨hnz, _, run⟩
  · -- `l = nLOf`: return `node * hit`
    have hle : l = nLOf sevm := by
      have h := B256.ltCheck_eq_zero_iff.mp hz
      rw [B256.lt_iff_toNat_lt_toNat, B256.toNat_toB256_of_lt (by omega),
        B256.toNat_toB256_of_lt (by omega)] at h
      omega
    unfold t_031a_c5 at run
    winv at run
    obtain ⟨_, run⟩ := ric_jump (by decide) prog_4 run
    unfold t_03de_c4 at run
    winv at run
    obtain ⟨post, rfl, hout⟩ := ric_return run
    rw [n0, n32, Mem.read_write_word_of_wf hM] at hout
    have eres : Nat.toB256 (nodeAt sevm l) * Nat.toB256 (hitOf sevm) = Nat.toB256 (resultOf sevm) := by
      rw [Nat.toB256_mul_toB256, hle]
      unfold resultOf hitOf
      by_cases h : acceptedOf sevm = true
      · simp only [h, ↓reduceIte, Nat.mul_one]
      · simp only [h, Bool.false_eq_true, ↓reduceIte, Nat.mul_zero]
    exact ⟨post, rfl, by rw [hout, eres]⟩
  · -- `l < nLOf`: one level up
    have hlt : l < nLOf sevm := by
      have h := B256.ltCheck_ne_zero_iff.mp hnz
      rwa [B256.lt_iff_toNat_lt_toNat, B256.toNat_toB256_of_lt (by omega),
        B256.toNat_toB256_of_lt (by omega)] at h
    have hki0 : kiOf sevm >>> l < 2 ^ 256 := by
      rw [Nat.shiftRight_eq_div_pow]
      exact Nat.lt_of_le_of_lt (Nat.div_le_self _ _) (by omega)
    have hki1 : kiOf sevm >>> (l + 1) < 2 ^ 256 := by
      rw [Nat.shiftRight_eq_div_pow]
      exact Nat.lt_of_le_of_lt (Nat.div_le_self _ _) (by omega)
    unfold t_031f_c5 at run
    winv at run
    have e_addr : Nat.toB256 (offOf sevm) + Nat.toB256 l * Bytes.toB256 [24] + Bytes.toB256 [4, 188] =
        Nat.toB256 (offOf sevm + 36 + (1176 + 24 * l)) := by
      rw [show Bytes.toB256 [24] = Nat.toB256 24 by decide, show Bytes.toB256 [4, 188] = Nat.toB256 1212 by decide,
        Nat.toB256_mul_toB256, Nat.toB256_add_toB256, Nat.toB256_add_toB256,
        show offOf sevm + l * 24 + 1212 = offOf sevm + 36 + (1176 + 24 * l) by omega]
    have e_sib := cd_value hc (k := 1176 + 24 * l) (by omega)
    have e_l1 : Nat.toB256 l + Bytes.toB256 [1] = Nat.toB256 (l + 1) := by
      rw [show Bytes.toB256 [1] = Nat.toB256 1 by decide, Nat.toB256_add_toB256]
    have e_idx : Nat.toB256 (kiOf sevm >>> l) >>> (Bytes.toB256 [1]).toNat =
        Nat.toB256 (kiOf sevm >>> (l + 1)) := by
      apply B256.toNat_inj
      rw [B256.toNat_shiftRight, show (Bytes.toB256 [1]).toNat = 1 by decide, B256.toNat_toB256_of_lt hki0,
        B256.toNat_toB256_of_lt hki1, Nat.shiftRight_add]
    rw [e_addr, e_sib, e_l1, node_tweak_eq hc.seed_lt hki (by omega), e_idx, n0, n96] at run
    rcases Nat.mod_two_eq_zero_or_one (kiOf sevm >>> l) with hbit | hbit1
    · -- bit `l` is 0: the node so far is the left child, at `0x20`
      have a32 : (Bytes.toB256 [32] + Bytes.toB256 []).toNat = 32 := by decide
      have a64 : (Bytes.toB256 [64] - Bytes.toB256 []).toNat = 64 := by decide
      have e_node : Nat.toB256 (p6.trunc (p6.hash Hk [tweak (seedOf sevm) typeNode (kiOf sevm >>> (l + 1)) 0 (l + 1),
          nodeAt sevm l, valueAt p6 (sigOf sevm) (1176 + 24 * l)])) = Nat.toB256 (nodeAt sevm (l + 1)) := by
        rw [nodeAt_succ hlt, ite_eq_left hbit]
        rfl
      rw [climb_off_even hki0 hbit, a32, a64, hash3 hM, e_node] at run
      obtain ⟨G', rfl⟩ := ric_jumpCut (by decide) run
      refine ⟨l + 1, by omega, _, G', ?_, rfl⟩
      exact Mem.Wf.extend (((hM.write _ _).write _ _).write _ _) 0 96
    · -- bit `l` is 1: the node so far is the right child, at `0x40`
      have hbit : kiOf sevm >>> l % 2 ≠ 0 := by omega
      have a64 : (Bytes.toB256 [32] + Bytes.toB256 [32]).toNat = 64 := by decide
      have a32 : (Bytes.toB256 [64] - Bytes.toB256 [32]).toNat = 32 := by decide
      have e_node : Nat.toB256 (p6.trunc (p6.hash Hk [tweak (seedOf sevm) typeNode (kiOf sevm >>> (l + 1)) 0 (l + 1),
          valueAt p6 (sigOf sevm) (1176 + 24 * l), nodeAt sevm l])) = Nat.toB256 (nodeAt sevm (l + 1)) := by
        rw [nodeAt_succ hlt, ite_eq_right hbit]
        rfl
      rw [climb_off_odd hki0 hbit1, a64, a32, climb_hash3_swap hM, e_node] at run
      obtain ⟨G', rfl⟩ := ric_jumpCut (by decide) run
      refine ⟨l + 1, by omega, _, G', ?_, rfl⟩
      exact Mem.Wf.extend (((hM.write _ _).write _ _).write _ _) 0 96

theorem climb_ok {sevm : Sevm} {b : Devm} (hc : Checked sevm) : ClimbOK sevm b :=
  fun l d r hI run =>
    SFunc.RunCutP.loop (k := 5) (C := [3, 1]) prog_5 (by decide) (fun d => ∃ l, InvClimb sevm b l d) (Final sevm)
      (fun _ ⟨_, hI⟩ _ run => climb_step hc hI run) d r ⟨l, hI⟩ run

end WotsEvm
