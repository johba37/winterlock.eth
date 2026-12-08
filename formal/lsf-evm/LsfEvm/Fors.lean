import LsfEvm.Chain

/-!
# The FORS trees (entry 2, pc `0x085`; its level loop, entry 1, pc `0x17b`)

Tree `k` takes its 9-bit index `u` from the digest, hashes its leaf from the signature, climbs 8 levels along its
authentication path, and writes its two top children (the 9th level's pair) to memory at `0x80 + 32 k`. After 20
trees, the encoding hash over P ‖ address, the 20 tops and the counter gives the codeword that the chains use.
-/

namespace LsfEvm

open Jaune Blanc Blanc.Lift Blanc.Lift.LeanSphincsFVerifier LeanSphincsF

/-! ## The specification side -/

theorem fnOf_succ (sevm : Sevm) (k l : Nat) :
    fnOf sevm k (l + 1) = th Hk (pOf sevm) FTS_NODE 0 (k + 32 * (l + 1) + 512 * (uOf sevm k / 2 ^ (l + 1)))
      (idxOf sevm) (pair (uOf sevm k / 2 ^ l % 2) (fnOf sevm k l) (val (sigOf sevm) (forsAt k + 16 + 16 * l))) := by
  unfold fnOf forsNode
  rw [List.range_succ, List.foldl_append]
  rfl

theorem fnOf_lt (sevm : Sevm) (k l : Nat) : fnOf sevm k l < 2 ^ 128 :=
  foldl_th_lt _ (fun _ _ => th_lt _ _ _ _ _ _) _ _ (th_lt _ _ _ _ _ _)

theorem uOf_lt (sevm : Sevm) (k : Nat) : uOf sevm k < 512 := Nat.mod_lt _ (by norm_num)

theorem topsOf_succ (sevm : Sevm) (k : Nat) :
    topsOf sevm (k + 1) = topsOf sevm k ++ forsTops Hk (pOf sevm) (sigOf sevm) (idxOf sevm) k (uOf sevm k) := by
  unfold topsOf
  rw [List.range_succ, List.flatMap_append]
  simp only [List.flatMap_cons, List.flatMap_nil, List.append_nil]

theorem ofLe_lt : ∀ (bs : List Nat), (∀ b ∈ bs, b < 256) → ofLe bs < 256 ^ bs.length
  | [], _ => by show 0 < 1; omega
  | b :: bs, h => by
    have hb := h b List.mem_cons_self
    have ih := ofLe_lt bs (fun x hx => h x (List.mem_cons_of_mem _ hx))
    show b + 256 * ofLe bs < 256 ^ (bs.length + 1)
    rw [Nat.pow_succ]
    omega

theorem be_mem_lt {k x b : Nat} (h : b ∈ be k x) : b < 256 := by
  unfold be at h
  obtain ⟨i, _, rfl⟩ := List.mem_map.mp h
  exact Nat.mod_lt _ (by norm_num)

/-- The 8 digest bytes tree `k`'s index is cut from, as a number, are below 2^64. -/
theorem leOf_lt (sevm : Sevm) (k : Nat) : leOf sevm k < 2 ^ 64 := by
  unfold leOf
  have hm : ∀ b ∈ slice (be 32 (dgOf sevm)) (8 * (k / 7)) 8, b < 256 := fun b hb =>
    be_mem_lt (List.mem_of_mem_drop (List.mem_of_mem_take hb))
  have hl : (slice (be 32 (dgOf sevm)) (8 * (k / 7)) 8).length ≤ 8 := by unfold slice; exact List.length_take_le _ _
  calc _ < 256 ^ (slice (be 32 (dgOf sevm)) (8 * (k / 7)) 8).length := ofLe_lt _ hm
    _ ≤ 256 ^ 8 := Nat.pow_le_pow_right (by norm_num) hl
    _ = 2 ^ 64 := by norm_num

theorem slice_be8 (d o : Nat) (ho : o + 8 ≤ 32) :
    slice (be 32 d) o 8 = (List.range 8).map (fun j => d / 256 ^ (31 - (o + j)) % 256) := by
  apply List.ext_getElem
  · simp only [slice, List.length_take, List.length_drop, be_length, List.length_map, List.length_range]
    omega
  · intro j h1 h2
    rw [List.length_map, List.length_range] at h2
    simp only [slice, List.getElem_take, List.getElem_drop, List.getElem_map, List.getElem_range]
    have := be_getD 32 d (o + j) (by omega)
    rw [List.getD_eq_getElem _ _ (by rw [be_length]; omega)] at this
    rw [this, show 32 - 1 - (o + j) = 31 - (o + j) by omega]

/-- The code's eight byte reads, shifted into place, are the little-endian number the specification cuts the tree
indices from. -/
theorem le_code (d o : Nat) (ho : o + 8 ≤ 32) :
    d / 256 ^ (31 - o) % 256 + d / 256 ^ (31 - (o + 1)) % 256 * 256 +
        (d / 256 ^ (31 - (o + 2)) % 256 * 65536 + d / 256 ^ (31 - (o + 3)) % 256 * 16777216) +
      (d / 256 ^ (31 - (o + 4)) % 256 * 4294967296 + d / 256 ^ (31 - (o + 5)) % 256 * 1099511627776 +
        (d / 256 ^ (31 - (o + 6)) % 256 * 281474976710656 + d / 256 ^ (31 - (o + 7)) % 256 * 72057594037927936)) =
      ofLe (slice (be 32 d) o 8) := by
  rw [slice_be8 d o ho]
  simp only [List.range, List.range.loop, List.map, ofLe, List.foldr, Nat.add_zero]
  omega

theorem le_code_k (sevm : Sevm) {k : Nat} (hk : k < 20) :
    dgOf sevm / 256 ^ (31 - k / 7 * 8) % 256 + dgOf sevm / 256 ^ (31 - (k / 7 * 8 + 1)) % 256 * 256 +
        (dgOf sevm / 256 ^ (31 - (k / 7 * 8 + 2)) % 256 * 65536 +
          dgOf sevm / 256 ^ (31 - (k / 7 * 8 + 3)) % 256 * 16777216) +
      (dgOf sevm / 256 ^ (31 - (k / 7 * 8 + 4)) % 256 * 4294967296 +
          dgOf sevm / 256 ^ (31 - (k / 7 * 8 + 5)) % 256 * 1099511627776 +
        (dgOf sevm / 256 ^ (31 - (k / 7 * 8 + 6)) % 256 * 281474976710656 +
          dgOf sevm / 256 ^ (31 - (k / 7 * 8 + 7)) % 256 * 72057594037927936)) =
      leOf sevm k := by
  rw [le_code _ _ (by omega)]
  unfold leOf
  rw [Nat.mul_comm (k / 7) 8]

theorem uOf_eq (sevm : Sevm) (k : Nat) : uOf sevm k = leOf sevm k / 2 ^ (9 * (k % 7)) % 512 := rfl

/-- Sibling `l` of tree `k` is the high half of the calldata word at 96 + 160 k + 16 l. -/
theorem fors_sib (sevm : Sevm) (hlen : sevm.data.length = 4724) {k l : Nat} (hk : k < 20) (hl : l ≤ 8) :
    val (sigOf sevm) (forsAt k + 16 + 16 * l) = cdw sevm (160 * k + l * 16 + 96) / 2 ^ 128 := by
  rw [val_sigOf, cdw_hi sevm (by omega), show 64 + (forsAt k + 16 + 16 * l) = 160 * k + l * 16 + 96 by
    unfold forsAt; omega]

/-- The address word of a FORS node hash, as the code builds it. -/
theorem fors_node_word {P I k l u : Nat} (hk : k < 20) (hl : l < 8) (hu : u < 512) :
    P * 340282366920938463463374607431768211456 + bsw4 I * 79228162514264337593543950336 +
        ((k + (l + 1) * 32 + u * 512) % 256 * 65536 + (k + (l + 1) * 32 + u * 512) / 256 % 256 * 256 +
          (k + (l + 1) * 32 + u * 512) / 65536) * 4722366482869645213696 + 184467440737095516160 =
      P * 2 ^ 128 + addrN FTS_NODE 0 (k + 32 * (l + 1) + 512 * u) I := by
  rw [show k + 32 * (l + 1) + 512 * u = k + (l + 1) * 32 + u * 512 by omega]
  have hH : k + (l + 1) * 32 + u * 512 < 2 ^ 24 := by omega
  generalize k + (l + 1) * 32 + u * 512 = H at hH ⊢
  simp only [addrN, bsw3, FTS_NODE, Nat.reducePow]
  omega

/-- The address word of a FORS leaf hash, as the code builds it. -/
theorem fors_leaf_word {P I k u : Nat} (hk : k < 20) (hu : u < 512) :
    P * 340282366920938463463374607431768211456 + bsw4 I * 79228162514264337593543950336 +
        ((k + u * 512) % 256 * 65536 + (k + u * 512) / 256 % 256 * 256 + (k + u * 512) / 65536) *
          4722366482869645213696 + 166020696663385964544 =
      P * 2 ^ 128 + addrN FTS_LEAF 0 (k + 512 * u) I := by
  rw [show k + 512 * u = k + u * 512 by omega]
  have hH : k + u * 512 < 2 ^ 24 := by omega
  generalize k + u * 512 = H at hH ⊢
  simp only [addrN, bsw3, FTS_LEAF, Nat.reducePow]
  omega

theorem fnOf_zero (sevm : Sevm) (k : Nat) :
    fnOf sevm k 0 = th Hk (pOf sevm) FTS_LEAF 0 (k + 512 * uOf sevm k) (idxOf sevm)
      (be 16 (val (sigOf sevm) (forsAt k))) := rfl

/-- The encoding hash: the word at 0x60, the 20 tops from 0x80, and the counter's 4 bytes at 0x300. -/
theorem kec_enc {M : Mem} {img : Bytes} (hM : Mem.Wf M) (hR : Mem.Reads M img) {T : List Nat}
    (hT : img.sliceD 128 640 0 = toU8 T) (W C : Nat) :
    kec (((M.write 96 (Nat.toB256 W).toBytes).write 768 (Nat.toB256 C).toBytes).read 96 676).1 =
      Hk (be 32 W ++ T ++ (be 32 C).take 4) := by
  apply kec_w2 hM hR
  rw [show (676 : Nat) = 32 + 644 from rfl, slice_split, show (644 : Nat) = 640 + 4 from rfl, slice_split,
    slice_write_before _ _ (by omega), slice_write_word, show 96 + 32 = 128 from rfl,
    slice_write_before _ _ (by omega), slice_write_after _ _ (by omega), hT, show 128 + 640 = 768 from rfl,
    slice_write_word_prefix _ _ _ _ (by omega), toU8_append, toU8_append, List.append_assoc]

theorem be_map_toNat (xs : Bytes) : be xs.length (Bytes.toNat xs) = xs.map UInt8.toNat := by
  have h := congrArg (List.map UInt8.toNat) (eq_be_toNat xs)
  rw [h, toU8, List.map_map]
  conv => lhs; rw [← List.map_id (be xs.length (Bytes.toNat xs))]
  apply List.map_congr_left
  intro b hb
  have := be_mem_lt hb
  show b = (UInt8.ofNat b).toNat
  rw [UInt8.toNat_ofNat', Nat.mod_eq_of_lt (by omega)]

/-- The first `n` bytes of the calldata word at `k`, as the code writes it, are the calldata's bytes there. -/
theorem take_be_cdw (sevm : Sevm) {k n : Nat} (hk : k + 32 ≤ sevm.data.length) (hn : n ≤ 32) :
    (be 32 (cdw sevm k)).take n = slice (cdN sevm) k n := by
  have h1 : be 32 (cdw sevm k) = (sevm.data.sliceD k 32 0).map UInt8.toNat := by
    have := be_map_toNat (sevm.data.sliceD k 32 0)
    rw [List.sliceD, List.takeD_length] at this
    exact this
  rw [h1]
  unfold slice cdN List.sliceD
  rw [List.takeD_eq_take _ (by rw [List.length_drop]; omega), ← List.map_take, List.take_take,
    ← List.map_drop, ← List.map_take, Nat.min_eq_left hn]

/-- The counter, as the code hashes it: the first 4 bytes of the calldata word at 3280. -/
theorem counter_eq (sevm : Sevm) (hlen : sevm.data.length = 4724) :
    (be 32 (cdw sevm 3280)).take 4 = slice (sigOf sevm) COUNTER_AT 4 := by
  rw [take_be_cdw sevm (by omega) (by omega), slice_sigOf]
  rfl

/-! ## The level loop -/

set_option maxHeartbeats 4000000 in
theorem node_step {sevm : Sevm} {b d : Devm} {k l : Nat} {r : Seg} (hlen : sevm.data.length = 4724)
    (hI : InvNode sevm b k l d) (run : SFunc.RunCut prog sevm [1, 2] d t_017b_c1 r) :
    Seg.LoopPost 1 (fun d => ∃ l, InvNode sevm b k l d)
      (fun r => ∃ d', r = .at 2 d' ∧ InvFors sevm b (k + 1) d') r := by
  obtain ⟨hk, hl, M, img, G, hM, hR, hE, rfl⟩ := hI
  have hidx := idxOf_lt sevm
  have hP := pOf_lt sevm hlen
  have hN := fnOf_lt sevm k l
  have hu := uOf_lt sevm k
  have hc0 := cdw_lt sevm 0
  have hdg : dgOf sevm < 2 ^ 256 := Hk_lt _
  have hu0 : uOf sevm k / 2 ^ l < 512 := Nat.lt_of_le_of_lt (Nat.div_le_self _ _) hu
  have hu1 : uOf sevm k / 2 ^ (l + 1) < 512 := Nat.lt_of_le_of_lt (Nat.div_le_self _ _) hu
  unfold baseOf plOf at run
  unfold t_017b_c1 at run
  winv at run
  norm_words at run
  rcases ric_branch run with ⟨hz, _, run⟩ | ⟨hnz, _, run⟩
  · have hlt : l < 8 := by
      by_contra h
      simp only [h, ↓reduceIte] at hz
      exact absurd hz (by decide)
    have hcs := cdw_lt sevm (160 * k + l * 16 + 96)
    have hsib := fors_sib sevm hlen hk (l := l) (by omega)
    unfold t_0185_c1 at run
    winv at run
    norm_words at run
    rw [kec2 hM, hash_hi _ (fnOf sevm k (l + 1))] at run
    · obtain ⟨G', rfl⟩ := ric_jumpCut (by decide) run
      refine ⟨l + 1, hk, by omega, _, _, G', Mem.Wf.extend ((hM.write _ _).write _ _) 0 64,
        reads_read ((hR.write hM _ _).write (hM.write _ _) _ _) 0 64, ?_, rfl⟩
      rw [slice_write_after _ _ (by omega), slice_write_after _ _ (by omega)]
      exact hE
    rw [fnOf_succ]
    unfold th
    congr 2
    rw [← be16_addrN FTS_NODE 0 _ (idxOf sevm) (by unfold FTS_NODE; omega),
      ← be32_pair (pOf sevm) _ (addrN_lt FTS_NODE 0 _ _ (by unfold FTS_NODE; omega))]
    have hv : val (sigOf sevm) (forsAt k + 16 + 16 * l) < 2 ^ 128 := by
      rw [hsib, Nat.div_lt_iff_lt_mul (by positivity)]; exact Nat.lt_of_lt_of_le hcs (by norm_num)
    rcases Nat.mod_two_eq_zero_or_one (uOf sevm k / 2 ^ l) with hb | hb
    · simp only [hb, pair, show ((0 : Nat) = 1) = False by simp, ↓reduceIte, ← be32_pair _ _ hv]
      norm_words
      refine congrArg₂ (· ++ ·) (congrArg (be 32) ?_) (congrArg (be 32) ?_)
      · exact fors_node_word hk hlt hu1
      · omega
    · simp only [hb, pair, ↓reduceIte, ← be32_pair _ _ hN]
      norm_words
      refine congrArg₂ (· ++ ·) (congrArg (be 32) ?_) (congrArg (be 32) ?_)
      · exact fors_node_word hk hlt hu1
      · omega
  · have h8 : l = 8 := by
      by_contra h
      simp only [show l < 8 by omega, ↓reduceIte] at hnz
      exact hnz (by decide)
    subst h8
    have hcs := cdw_lt sevm (160 * k + 224)
    have hN8 := fnOf_lt sevm k 8
    have hsib : val (sigOf sevm) (forsAt k + 16 + 16 * 8) = cdw sevm (160 * k + 224) / 2 ^ 128 := by
      have := fors_sib sevm hlen hk (l := 8) le_rfl
      rwa [show 160 * k + 8 * 16 + 96 = 160 * k + 224 by omega] at this
    have hv : val (sigOf sevm) (forsAt k + 16 + 16 * 8) < 2 ^ 128 := by
      rw [hsib, Nat.div_lt_iff_lt_mul (by positivity)]; exact Nat.lt_of_lt_of_le hcs (by norm_num)
    have hsib' : val (sigOf sevm) (forsAt k + 16 + 128) = cdw sevm (160 * k + 224) / 2 ^ 128 := hsib
    have hX : leOf sevm k / 2 ^ (9 * (k % 7)) < 2 ^ 64 :=
      Nat.lt_of_le_of_lt (Nat.div_le_self _ _) (leOf_lt sevm k)
    unfold t_023b_c1 at run
    winv at run
    norm_words at run
    obtain ⟨G', rfl⟩ := ric_jumpCut (by decide) run
    refine ⟨_, rfl, by omega, _, _, _, _, G', hM.write _ _, hR.write hM _ _, ?_, rfl⟩
    rw [show 32 * (k + 1) = 32 * k + 32 by omega, slice_split, slice_write_before _ _ (by omega), hE,
      show 128 + 32 * k = 128 + k * 32 by omega, slice_write_word, topsOf_succ, toU8_append]
    refine congrArg (toU8 (topsOf sevm k) ++ ·) (congrArg toU8 ?_)
    unfold forsTops
    change _ = pair (uOf sevm k / 2 ^ 8 % 2) (fnOf sevm k 8) (val (sigOf sevm) (forsAt k + 16 + 16 * 8))
    have hux := uOf_eq sevm k
    generalize leOf sevm k / 2 ^ (9 * (k % 7)) = X at hX hux ⊢
    have e1 : X / 2 / 128 % 2 = X / 256 % 2 := by omega
    have e2 : uOf sevm k / 2 ^ 8 % 2 = X / 256 % 2 := by rw [hux]; omega
    rw [e1, e2]
    rcases Nat.mod_two_eq_zero_or_one (X / 256) with hb | hb
    · simp only [hb, pair, show ((0 : Nat) = 1) = False by simp, ↓reduceIte, ← be32_pair _ _ hv]
      norm_words
      refine congrArg (be 32) ?_
      omega
    · simp only [hb, pair, ↓reduceIte, ← be32_pair _ _ hN8]
      norm_words
      refine congrArg (be 32) ?_
      omega

theorem node_ok {sevm : Sevm} {b : Devm} (hlen : sevm.data.length = 4724) : NodeOK sevm b :=
  fun k l d r hI run =>
    SFunc.RunCutP.loop (k := 1) (C := [2]) prog_1 (by decide) (fun d => ∃ l, InvNode sevm b k l d)
      (fun r => ∃ d', r = .at 2 d' ∧ InvFors sevm b (k + 1) d')
      (fun _ ⟨_, hI⟩ _ run => node_step hlen hI run) d r ⟨l, hI⟩ run

set_option maxHeartbeats 4000000 in
theorem fors_step {sevm : Sevm} {b d : Devm} {k : Nat} {r : Seg} (hlen : sevm.data.length = 4724)
    (hI : InvFors sevm b k d) (run : SFunc.RunCut prog sevm [2] d t_0085_c2 r) :
    Seg.LoopPost 2 (fun d => ∃ k, InvFors sevm b k d) (Final sevm) r := by
  obtain ⟨hk, J1, J2, M, img, G, hM, hR, hE, rfl⟩ := hI
  have hidx := idxOf_lt sevm
  have hP := pOf_lt sevm hlen
  have hc0 := cdw_lt sevm 0
  have hdg : dgOf sevm < 2 ^ 256 := Hk_lt _
  unfold baseOf plOf at run
  unfold t_0085_c2 at run
  winv at run
  norm_words at run
  rcases ric_branch run with ⟨hz, _, run⟩ | ⟨hnz, _, run⟩
  · have hlt : k < 20 := by
      by_contra h
      simp only [h, ↓reduceIte] at hz
      exact absurd hz (by decide)
    have hcs := cdw_lt sevm (80 + 160 * k)
    have hX : leOf sevm k / 2 ^ (9 * (k % 7)) < 2 ^ 64 :=
      Nat.lt_of_le_of_lt (Nat.div_le_self _ _) (leOf_lt sevm k)
    have hu := uOf_lt sevm k
    unfold t_008f_c2 at run
    winv 127 at run
    norm_words at run
    rw [le_code_k sevm hlt] at run
    norm_words at run
    rw [← uOf_eq] at run
    have hls : val (sigOf sevm) (forsAt k) = cdw sevm (80 + 160 * k) / 2 ^ 128 := by
      rw [val_sigOf, cdw_hi sevm (by omega), show 64 + forsAt k = 80 + 160 * k by unfold forsAt; omega]
    rw [kec15 hM, hash_hi _ (fnOf sevm k 0), t_017b_c2_eq] at run
    · obtain ⟨d', rfl, hF⟩ := node_ok hlen k 0 _ r
        ⟨hlt, by omega, _, _, _, Mem.Wf.extend ((hM.write _ _).write _ _) 0 48,
          reads_read ((hR.write hM _ _).write (hM.write _ _) _ _) 0 48,
          by rw [slice_write_after _ _ (by omega), slice_write_after _ _ (by omega)]; exact hE, rfl⟩ run
      exact ⟨k + 1, hF⟩
    rw [fnOf_zero]
    unfold th
    congr 2
    rw [← be16_addrN FTS_LEAF 0 _ (idxOf sevm) (by unfold FTS_LEAF; omega),
      ← be32_pair (pOf sevm) _ (addrN_lt FTS_LEAF 0 _ _ (by unfold FTS_LEAF; omega)), be32_take16]
    refine congrArg₂ (· ++ ·) (congrArg (be 32) (fors_leaf_word hlt hu)) (congrArg (be 16) ?_)
    rw [hls]
    norm_num
    omega
  · have h20 : k = 20 := by
      by_contra h
      simp only [show k < 20 by omega, ↓reduceIte] at hnz
      exact hnz (by decide)
    subst h20
    unfold t_0290_c2 at run
    winv 23 at run
    norm_words at run
    rw [kec_enc hM hR hE, hash_hi _ (xOf sevm), t_02d8_c2_eq] at run
    · exact loopPost_of_final sevm (chain_ok hlen 0 _ r
        ⟨by omega, _, _, _, _, Mem.Wf.extend ((hM.write _ _).write _ _) 96 676,
          reads_read ((hR.write hM _ _).write (hM.write _ _) _ _) 96 676, rfl, rfl⟩ run)
    unfold xOf codeword th
    congr 2
    rw [← be16_addrN ENC 0 0 (idxOf sevm) (by unfold ENC; omega),
      ← be32_pair (pOf sevm) _ (addrN_lt ENC 0 _ _ (by unfold ENC; omega)), List.append_assoc, counter_eq sevm hlen]
    refine congrArg₂ (· ++ ·) (congrArg (be 32) ?_) rfl
    simp only [addrN, bsw3, ENC, Nat.reducePow]
    omega

theorem fors_ok {sevm : Sevm} {b : Devm} (hlen : sevm.data.length = 4724) : ForsOK sevm b :=
  fun k d r hI run =>
    SFunc.RunCutP.loop (k := 2) (C := []) prog_2 (by decide) (fun d => ∃ k, InvFors sevm b k d) (Final sevm)
      (fun _ ⟨_, hI⟩ _ run => fors_step hlen hI run) d r ⟨k, hI⟩ run

end LsfEvm
