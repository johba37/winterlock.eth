import OwnerEvm.Spec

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

/-- `setSlot`: word 0 counts one more, the slot's two words are replaced. -/
theorem stateOf_set {σ σ' : Nat → Nat} {s ver key V : Nat} (hs : 1 ≤ s ∧ s ≤ 3) (hver : ver < 2 ^ 160)
    (hkey : key < 2 ^ 256) (hσ0 : σ 0 < 2 ^ 256) (hcnt : σ 0 % 2 ^ 24 + 1 < 2 ^ 24)
    (hV : V = ver * 2 ^ 96 + (σ 0 % 2 ^ 24 + 1) * (if key = 0 then 0 else 1)) (hempty : key = 0 → ver = 0)
    (hσ' : ∀ k, σ' k =
      if k % 2 ^ 256 = (s * 2 + 1) % 2 ^ 256 then key % 2 ^ 256
      else if k % 2 ^ 256 = s * 2 % 2 ^ 256 then V % 2 ^ 256
      else if k % 2 ^ 256 = 0 % 2 ^ 256 then (σ 0 + 1) % 2 ^ 256 else σ k) :
    stateOf σ' =
      applyOp (stateOf σ) (.set ⟨s - 1, by omega⟩ (if key = 0 then none else some ⟨ver, key⟩)) := by
  have e0 : σ' 0 = σ 0 + 1 := by
    rw [hσ', if_neg (by omega), if_neg (by omega), if_pos rfl]
    omega
  have e1 : σ' 1 = σ 1 := by
    rw [hσ', if_neg (by omega), if_neg (by omega), if_neg (by omega)]
  have eslot : ∀ j, 1 ≤ j → j ≤ 3 → σ' (2 * j) = if j = s then V else σ (2 * j) := by
    intro j h1 h3
    rw [hσ', if_neg (by omega)]
    by_cases hj : j = s
    · rw [if_pos (by omega), if_pos hj]
      split at hV <;> omega
    · rw [if_neg (by omega), if_neg (by omega), if_neg hj]
  have ekey : ∀ j, 1 ≤ j → j ≤ 3 → σ' (2 * j + 1) = if j = s then key else σ (2 * j + 1) := by
    intro j h1 h3
    rw [hσ']
    by_cases hj : j = s
    · rw [if_pos (by omega), if_pos hj]
      omega
    · rw [if_neg (by omega), if_neg (by omega), if_neg (by omega), if_neg hj]
  have etree : ∀ safe (i : Slot), safe < 2 ^ 160 → σ' (treeKey safe i) = σ (treeKey safe i) := by
    intro safe i hsafe
    have h1 := treeKey_ge safe i
    have h2 := treeKey_lt i hsafe
    rw [hσ', if_neg (by omega), if_neg (by omega), if_neg (by omega)]
  simp only [stateOf, applyOp, State.mk.injEq, Key.mk.injEq]
  refine ⟨⟨by rw [e0]; omega, e1⟩, by rw [e0]; omega, ?_, ?_⟩
  · funext j
    have hj := j.isLt
    rw [eslot _ (by omega) (by omega), ekey _ (by omega) (by omega)]
    unfold Owner.setSlot
    by_cases hjs : j.val + 1 = s
    · have hji : j = ⟨s - 1, by omega⟩ := Fin.ext (by simp only []; omega)
      rw [if_pos hjs, if_pos hjs, if_pos hji]
      by_cases hk : key = 0
      · have := hempty hk
        subst hk
        subst this
        simp only [↓reduceIte, Option.map_none, heldOf] at hV ⊢
        rw [if_pos (by omega)]
      · rw [if_neg hk] at hV ⊢
        simp only [Option.map_some, heldOf]
        rw [if_neg (by omega)]
        simp only [Option.some.injEq, Held.mk.injEq, Key.mk.injEq, and_true]
        constructor <;> omega
    · have hji : ¬ j = ⟨s - 1, by omega⟩ := fun e => hjs (by rw [e]; simp only []; omega)
      rw [if_neg hjs, if_neg hjs, if_neg hji]
  · funext safe i
    by_cases hsafe : safe < 2 ^ 160
    · rw [if_pos hsafe, if_pos hsafe, etree safe i hsafe]
    · rw [if_neg hsafe, if_neg hsafe]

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

end OwnerEvm
