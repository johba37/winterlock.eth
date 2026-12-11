import OwnerEvm.Spec
import OwnerEvm.Encoding

/-!
# Storage changes as steps of the model

Each state-changing function leaves the storage it found, with a few words replaced. These lemmas say which
operation of the model that is. No EVM here: storage is a function from keys to words.
-/

namespace OwnerEvm

open Owner

theorem treeKey_ge (safe : Nat) (i : Slot) : 2 ^ 255 ≤ treeKey safe i := by
  unfold treeKey
  omega

theorem treeKey_lt {safe : Nat} (i : Slot) (h : safe < 2 ^ 160) : treeKey safe i < 2 ^ 256 := by
  unfold treeKey
  have := i.isLt
  omega

theorem treeKey_inj {safe safe' : Nat} {i j : Slot} (h : treeKey safe i = treeKey safe' j) : safe = safe' ∧ i = j := by
  unfold treeKey at h
  have := i.isLt
  have := j.isLt
  constructor
  · omega
  · apply Fin.ext
    omega

/-- The slot `s` (1 to 3) as the model reads it from storage `σ`. -/
theorem stateOf_slot (σ : Nat → Nat) {s : Nat} (hs : 1 ≤ s ∧ s ≤ 3) :
    (stateOf σ).slots ⟨s - 1, by omega⟩ = heldOf (σ (2 * s)) (σ (2 * s + 1)) := by
  simp only [stateOf]
  rw [show s - 1 + 1 = s by omega]

/-- `setSlot` when the slot holds the key it expects: word 0 counts one more, the slot's two words are replaced. -/
theorem stateOf_set {σ σ' : Nat → Nat} {s wver wkey ver key V : Nat} (hs : 1 ≤ s ∧ s ≤ 3) (hver : ver < 2 ^ 160)
    (hkey : key < 2 ^ 256) (hσ0 : σ 0 < 2 ^ 256) (hcnt : σ 0 % 2 ^ 24 + 1 < 2 ^ 24)
    (hV : V = ver * 2 ^ 96 + (σ 0 % 2 ^ 24 + 1) * (if key = 0 then 0 else 1)) (hempty : key = 0 → ver = 0)
    (hm : (heldOf (σ (2 * s)) (σ (2 * s + 1))).map Held.key = optKey wver wkey)
    (hσ' : ∀ k, σ' k =
      if k % 2 ^ 256 = (s * 2 + 1) % 2 ^ 256 then key % 2 ^ 256
      else if k % 2 ^ 256 = s * 2 % 2 ^ 256 then V % 2 ^ 256
      else if k % 2 ^ 256 = 0 % 2 ^ 256 then (σ 0 + 1) % 2 ^ 256 else σ k) :
    stateOf σ' = applyOp (stateOf σ) (.set ⟨s - 1, by omega⟩ (optKey wver wkey) (optKey ver key)) := by
  have e0 : σ' 0 = σ 0 + 1 := by
    rw [hσ', ite_eq_right (by omega), ite_eq_right (by omega), ite_eq_left rfl]
    omega
  have e1 : σ' 1 = σ 1 := by
    rw [hσ', ite_eq_right (by omega), ite_eq_right (by omega), ite_eq_right (by omega)]
  have eslot : ∀ j, 1 ≤ j → j ≤ 3 → σ' (2 * j) = if j = s then V else σ (2 * j) := by
    intro j h1 h3
    rw [hσ', ite_eq_right (by omega)]
    by_cases hj : j = s
    · rw [ite_eq_left (by omega), ite_eq_left hj]
      split at hV <;> omega
    · rw [ite_eq_right (by omega), ite_eq_right (by omega), ite_eq_right hj]
  have ekey : ∀ j, 1 ≤ j → j ≤ 3 → σ' (2 * j + 1) = if j = s then key else σ (2 * j + 1) := by
    intro j h1 h3
    rw [hσ']
    by_cases hj : j = s
    · rw [ite_eq_left (by omega), ite_eq_left hj]
      omega
    · rw [ite_eq_right (by omega), ite_eq_right (by omega), ite_eq_right (by omega), ite_eq_right hj]
  have etree : ∀ safe (i : Slot), safe < 2 ^ 160 → σ' (treeKey safe i) = σ (treeKey safe i) := by
    intro safe i hsafe
    have h1 := treeKey_ge safe i
    have h2 := treeKey_lt i hsafe
    rw [hσ', ite_eq_right (by omega), ite_eq_right (by omega), ite_eq_right (by omega)]
  rw [← stateOf_slot σ hs] at hm
  simp only [applyOp]
  rw [ite_eq_left hm]
  simp only [stateOf, State.mk.injEq, Key.mk.injEq]
  refine ⟨⟨by rw [e0]; omega, e1⟩, by rw [e0]; omega, ?_, ?_⟩
  · funext j
    have hj := j.isLt
    rw [eslot _ (by omega) (by omega), ekey _ (by omega) (by omega)]
    unfold Owner.setSlot
    by_cases hjs : j.val + 1 = s
    · have hji : j = ⟨s - 1, by omega⟩ := Fin.ext (by simp only []; omega)
      rw [ite_eq_left hjs, ite_eq_left hjs, ite_eq_left hji]
      unfold optKey
      by_cases hk : key = 0
      · have := hempty hk
        subst hk
        subst this
        simp only [↓reduceIte, Option.map_none, heldOf] at hV ⊢
        rw [ite_eq_left (by omega)]
      · rw [ite_eq_right hk] at hV ⊢
        simp only [Option.map_some, heldOf]
        rw [ite_eq_right (by omega)]
        simp only [Option.some.injEq, Held.mk.injEq, Key.mk.injEq, and_true]
        constructor <;> omega
    · have hji : ¬ j = ⟨s - 1, by omega⟩ := fun e => hjs (by rw [e]; simp only []; omega)
      rw [ite_eq_right hjs, ite_eq_right hjs, ite_eq_right hji]
  · funext safe i
    by_cases hsafe : safe < 2 ^ 160
    · rw [ite_eq_left hsafe, ite_eq_left hsafe, etree safe i hsafe]
    · rw [ite_eq_right hsafe, ite_eq_right hsafe]

/-- `setSlot` when the slot does not hold the key it expects: word 0 counts one more, nothing else changes. -/
theorem stateOf_set_kept {σ σ' : Nat → Nat} {s wver wkey : Nat} (k : Option Key) (hs : 1 ≤ s ∧ s ≤ 3)
    (hσ0 : σ 0 < 2 ^ 256) (hcnt : σ 0 % 2 ^ 24 + 1 < 2 ^ 24)
    (hm : ¬ (heldOf (σ (2 * s)) (σ (2 * s + 1))).map Held.key = optKey wver wkey)
    (hσ' : ∀ k, σ' k = if k % 2 ^ 256 = 0 % 2 ^ 256 then (σ 0 + 1) % 2 ^ 256 else σ k) :
    stateOf σ' = applyOp (stateOf σ) (.set ⟨s - 1, by omega⟩ (optKey wver wkey) k) := by
  have e0 : σ' 0 = σ 0 + 1 := by
    rw [hσ', ite_eq_left rfl]
    omega
  have eo : ∀ j, j % 2 ^ 256 ≠ 0 → σ' j = σ j := fun j hj => by rw [hσ', ite_eq_right (by omega)]
  rw [← stateOf_slot σ hs] at hm
  simp only [applyOp]
  rw [ite_eq_right hm]
  simp only [stateOf, State.mk.injEq, Key.mk.injEq]
  refine ⟨⟨by rw [e0]; omega, eo 1 (by omega)⟩, by rw [e0]; omega, ?_, ?_⟩
  · funext j
    have hj := j.isLt
    rw [eo _ (by omega), eo _ (by omega)]
  · funext safe i
    by_cases hsafe : safe < 2 ^ 160
    · have h1 := treeKey_ge safe i
      have h2 := treeKey_lt i hsafe
      rw [ite_eq_left hsafe, ite_eq_left hsafe, eo _ (by omega)]
    · rw [ite_eq_right hsafe, ite_eq_right hsafe]

/-- `update`: words 0 and 1 are replaced, and a reset clears the first word of each slot. -/
theorem stateOf_update {σ σ' : Nat → Nat} {ver key W : Nat} {R : Prop} [Decidable R] (hver : ver < 2 ^ 160)
    (hkey : key < 2 ^ 256) (hcnt : σ 0 % 2 ^ 24 + 1 < 2 ^ 24) (hW : W = ver * 2 ^ 96 + (σ 0 % 2 ^ 24 + 1))
    (hσ' : ∀ k, σ' k =
      if R ∧ (k % 2 ^ 256 = 6 ∨ k % 2 ^ 256 = 4 ∨ k % 2 ^ 256 = 2) then 0
      else if k % 2 ^ 256 = 1 then key % 2 ^ 256
      else if k % 2 ^ 256 = 0 then W % 2 ^ 256
      else σ k) :
    stateOf σ' = applyOp (stateOf σ) (.update ⟨ver, key⟩ (decide R)) := by
  have e0 : σ' 0 = W := by
    rw [hσ', if_neg (fun h => by have := h.2; omega), if_neg (by omega), if_pos (by omega)]
    omega
  have e1 : σ' 1 = key := by
    rw [hσ', if_neg (fun h => by have := h.2; omega), if_pos (by omega)]
    omega
  have eslot : ∀ j, 1 ≤ j → j ≤ 3 → σ' (2 * j) = if R then 0 else σ (2 * j) := by
    intro j h1 h3
    rw [hσ']
    by_cases hR : R
    · rw [if_pos ⟨hR, by omega⟩, if_pos hR]
    · rw [if_neg (fun h => hR h.1), if_neg (by omega), if_neg (by omega), if_neg hR]
  have ekey : ∀ j, 1 ≤ j → j ≤ 3 → σ' (2 * j + 1) = σ (2 * j + 1) := by
    intro j h1 h3
    rw [hσ', if_neg (fun h => by have := h.2; omega), if_neg (by omega), if_neg (by omega)]
  have etree : ∀ safe (i : Slot), safe < 2 ^ 160 → σ' (treeKey safe i) = σ (treeKey safe i) := by
    intro safe i hsafe
    have h1 := treeKey_ge safe i
    have h2 := treeKey_lt i hsafe
    rw [hσ', if_neg (fun h => by have := h.2; omega), if_neg (by omega), if_neg (by omega)]
  simp only [stateOf, applyOp, State.mk.injEq, Key.mk.injEq]
  refine ⟨⟨by rw [e0]; omega, e1⟩, by rw [e0]; omega, ?_, ?_⟩
  · by_cases hR : R
    · simp only [hR, decide_true, ↓reduceIte]
      funext j
      have hj := j.isLt
      rw [eslot _ (by omega) (by omega), if_pos hR]
      rfl
    · simp only [hR, decide_false, Bool.false_eq_true, ↓reduceIte]
      funext j
      have hj := j.isLt
      rw [eslot _ (by omega) (by omega), ekey _ (by omega) (by omega), if_neg hR]
  · funext safe i
    by_cases hsafe : safe < 2 ^ 160
    · rw [if_pos hsafe, if_pos hsafe, etree safe i hsafe]
    · rw [if_neg hsafe, if_neg hsafe]

/-- A slot whose setting is not zero holds a key. -/
theorem slots_of {σ : Nat → Nat} {s : Nat} (hs : 1 ≤ s ∧ s ≤ 3) (hset : ¬σ (s * 2) % 2 ^ 24 = 0) :
    (stateOf σ).slots ⟨s - 1, by omega⟩ =
      some ⟨⟨σ (s * 2) / 2 ^ 96, σ (s * 2 + 1)⟩, σ (s * 2) % 2 ^ 24⟩ := by
  have e2 : 2 * (s - 1 + 1) = s * 2 := by omega
  show heldOf (σ (2 * (s - 1 + 1))) (σ (2 * (s - 1 + 1) + 1)) = _
  rw [e2]
  unfold heldOf
  rw [if_neg hset]

/-- A message signed by a slot's key, for the slot's setting, counts. -/
theorem counts_message {w : World} {e : Env} {σ : Nat → Nat} {safe s hash : Nat} {sig : Sig} (hs : 1 ≤ s ∧ s ≤ 3)
    (hset : ¬σ (s * 2) % 2 ^ 24 = 0)
    (hver : w.verify ⟨σ (s * 2) / 2 ^ 96, σ (s * 2 + 1)⟩
      (.message e.chain e.owner safe ⟨s - 1, by omega⟩ (σ (s * 2) % 2 ^ 24) hash) sig = true) :
    counts w e (stateOf σ) (.message safe ⟨s - 1, by omega⟩ hash sig) = true := by
  show messageCounts w e (stateOf σ) safe ⟨s - 1, by omega⟩ hash sig = true
  unfold messageCounts
  rw [slots_of hs hset]
  exact hver

/-- A transaction counts when the slot holds a key, the Safe's tree for the slot (word `t`) has the slot's setting,
covers the nonce `N`, and the one-time verifier accepts the signature for the nonce's key. In the code's numbers. -/
theorem counts_tx {w : World} {e : Env} {σ : Nat → Nat} {safe s which N H t : Nat} {sig : Sig}
    (hs : 1 ≤ s ∧ s ≤ 3) (hsafe : safe < 1461501637330902918203684832716283019655932542976)
    (hset : ¬σ (s * 2) % 16777216 = 0) (hwhich : which < 2)
    (ht : σ (safe * 256 + s + 57896044618658097711785492504343953926634992332820282019728792003956564819968) = t)
    (hsame : t / 1099511627776 % 16777216 = σ (s * 2) % 16777216) (hh : t % 256 ≠ 0)
    (hge : t / 256 % 4294967296 ≤ N) (hrel : N - t / 256 % 4294967296 < 2 ^ (t % 256 - 1))
    (hw : w.wots (t / 18446744073709551616 * 18446744073709551616) e.chain e.owner safe ⟨s - 1, by omega⟩
      (t / 1099511627776 % 16777216) (t / 256 % 4294967296) ((N - t / 256 % 4294967296) * 2 + which) ⟨N, H⟩ sig =
        true) :
    counts w e (stateOf σ) (.tx safe ⟨s - 1, by omega⟩ ⟨which, hwhich⟩ ⟨N, H⟩ sig) = true := by
  have hset' : ¬σ (s * 2) % 2 ^ 24 = 0 := by norm_num; exact hset
  have htk : treeKey safe ⟨s - 1, by omega⟩ =
      safe * 256 + s + 57896044618658097711785492504343953926634992332820282019728792003956564819968 := by
    unfold treeKey
    simp only []
    omega
  have htree : (stateOf σ).trees safe ⟨s - 1, by omega⟩ =
      some ⟨t / 18446744073709551616 * 18446744073709551616, t / 1099511627776 % 16777216, t / 256 % 4294967296,
        t % 256⟩ := by
    show (if safe < 2 ^ 160 then treeOf (σ (treeKey safe ⟨s - 1, by omega⟩)) else none) = _
    rw [if_pos (by norm_num; exact hsafe), htk, ht]
    unfold treeOf
    rw [if_neg (by omega)]
    norm_num
  show txCounts w e (stateOf σ) safe ⟨s - 1, by omega⟩ ⟨which, hwhich⟩ ⟨N, H⟩ sig = true
  unfold txCounts
  rw [slots_of hs hset', htree]
  simp only [Bool.and_eq_true, decide_eq_true_eq]
  refine ⟨⟨by rw [hsame]; norm_num, hge, hrel⟩, hw⟩

/-- `enroll`: the tree's word is written; the slot holds a key, the first nonce obeys the rule, and the slot key's
verifier accepted the tree's digest. `K` is the tree's storage key and `W` its new word, as the code computes
them. -/
theorem step_enrol {w : World} {e : Env} {σ σ' : Nat → Nat} {safe s root height start K W : Nat} {sig : Sig}
    (hs : 1 ≤ s ∧ s ≤ 3) (hsafe : safe < 2 ^ 160) (hroot : root % 2 ^ 64 = 0) (hroot' : root < 2 ^ 256)
    (hheight : 1 ≤ height ∧ height ≤ 40) (hstart : start < 2 ^ 32) (hset : ¬σ (s * 2) % 2 ^ 24 = 0)
    (hK : K = 2 ^ 255 + safe * 2 ^ 8 + s)
    (hold : ¬σ K / 2 ^ 40 % 2 ^ 24 = σ (s * 2) % 2 ^ 24 ∨ σ K / 2 ^ 8 % 2 ^ 32 < start)
    (hver : w.verify ⟨σ (s * 2) / 2 ^ 96, σ (s * 2 + 1)⟩
      (.tree e.chain e.owner safe ⟨s - 1, by omega⟩ (σ (s * 2) % 2 ^ 24) root height start) sig = true)
    (hW : W = root + σ (s * 2) % 2 ^ 24 * 2 ^ 40 + start * 2 ^ 8 + height)
    (hσ' : ∀ k, σ' k = if k % 2 ^ 256 = K % 2 ^ 256 then W % 2 ^ 256 else σ k) :
    step w e (stateOf σ) (.enrol safe ⟨s - 1, by omega⟩ root height start sig) = some (stateOf σ') := by
  subst hK
  have htk : treeKey safe ⟨s - 1, by omega⟩ = 2 ^ 255 + safe * 2 ^ 8 + s := by
    unfold treeKey
    simp only []
    omega
  have hslot : (stateOf σ).slots ⟨s - 1, by omega⟩ =
      some ⟨⟨σ (s * 2) / 2 ^ 96, σ (s * 2 + 1)⟩, σ (s * 2) % 2 ^ 24⟩ := by
    have e2 : 2 * (s - 1 + 1) = s * 2 := by omega
    show heldOf (σ (2 * (s - 1 + 1))) (σ (2 * (s - 1 + 1) + 1)) = _
    rw [e2]
    unfold heldOf
    rw [if_neg hset]
  have hstartOk : startOk ((stateOf σ).trees safe ⟨s - 1, by omega⟩) (σ (s * 2) % 2 ^ 24) start = true := by
    show startOk (if safe < 2 ^ 160 then treeOf (σ (treeKey safe ⟨s - 1, by omega⟩)) else none) _ _ = true
    rw [if_pos hsafe, htk]
    unfold treeOf
    split
    · rfl
    · show decide _ = true
      rw [decide_eq_true_eq]
      rcases hold with h | h
      · exact .inl h
      · exact .inr h
  have hother : ∀ k, k < 2 ^ 255 → σ' k = σ k := by
    intro k hk
    rw [hσ', if_neg (by omega)]
  have hstate : stateOf σ' = { stateOf σ with
      trees := setTree (stateOf σ).trees safe ⟨s - 1, by omega⟩ ⟨root, σ (s * 2) % 2 ^ 24, start, height⟩ } := by
    simp only [stateOf, State.mk.injEq, Key.mk.injEq]
    refine ⟨⟨by rw [hother 0 (by omega)], hother 1 (by omega)⟩, by rw [hother 0 (by omega)], ?_, ?_⟩
    · funext j
      have hj := j.isLt
      rw [hother _ (by omega), hother _ (by omega)]
    · funext safe' j
      unfold Owner.setTree
      beta_reduce
      by_cases hsafe' : safe' < 2 ^ 160
      · rw [if_pos hsafe', if_pos hsafe']
        by_cases hsame : safe' = safe ∧ j = ⟨s - 1, by omega⟩
        · rw [if_pos hsame, hsame.1, hsame.2, htk, hσ', if_pos rfl]
          unfold treeOf
          rw [if_neg (by omega)]
          simp only [Option.some.injEq, Tree.mk.injEq]
          refine ⟨by omega, by omega, by omega, by omega⟩
        · rw [if_neg hsame, hσ', if_neg]
          have h1 := treeKey_ge safe' j
          have h2 := treeKey_lt j hsafe'
          intro heq
          apply hsame
          apply treeKey_inj
          rw [htk]
          omega
      · rw [if_neg hsafe', if_neg hsafe', if_neg (fun h => hsafe' (by rw [h.1]; exact hsafe))]
  show (match (stateOf σ).slots ⟨s - 1, by omega⟩ with
    | none => none
    | some h => _) = _
  rw [hslot]
  show (if _ then some _ else none) = _
  rw [if_pos ⟨by omega, hstartOk, hver⟩, hstate]

end OwnerEvm
