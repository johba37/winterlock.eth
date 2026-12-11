import OwnerEvm.Spec

/-!
# No signed message reads as another

The model (`../owner`) treats a signed message as its fields: two messages are the same only if every field is. The
keys sign `digest m`, keccak256 of `encode m`: the tag of the message's kind, then its fields, each as a 32-byte
word. This file proves that the encoding loses nothing:

* `encode_inj`: two messages that fit have the same encoding only if they are the same message. A message *fits*
  when every field is below 2²⁵⁶ and neither the key a slot operation expects nor the key it sets is the zero key,
  which the contract reads as "empty" (`Fits`).
* `digest_collision`: so two different messages that fit and have the same digest are a keccak256 collision,
  between their two encodings.
* `fits_set_code`, `fits_update_code`, `fits_tree_code`, `fits_message_code`: every message the code hashes, in
  the form `digest_set_code`, `digest_update_code`, `digest_tree_code` and `digest_message_code` give it, fits
  when the code's inputs are words.
* `encode_zero_key`, `encode_wraps`: without either condition the encoding is not injective.

Within a kind the fields decide the message; across kinds the tags or the lengths differ: an update is 6 words, a
message 7, a slot operation 8 and a tree 9, and every kind has its own tag.

What this does not cover: that keccak256 has no collisions (an assumption, as everywhere), and the encodings of
other contracts and of the earlier owners, which use tags of their own.
-/

namespace OwnerEvm

/-- Numbers as 32-byte words, one after another. -/
def words : List Nat → List Nat
  | [] => []
  | x :: xs => be 32 x ++ words xs

/-- A signed message's tag, then its fields, as `digest` hashes them. An empty slot, expected or set, is verifier 0
and key 0. -/
def fields : Owner.Signed → List Nat
  | .admin owner number (.set i was k) =>
    [SLOT_DOMAIN, owner, number, i.val + 1, was.elim 0 (·.verifier), was.elim 0 (·.key), k.elim 0 (·.verifier),
      k.elim 0 (·.key)]
  | .admin owner number (.update key reset) =>
    [UPDATE_DOMAIN, owner, number, key.verifier, key.key, if reset then 1 else 0]
  | .tree chain owner safe i setting root height start =>
    [TREE_DOMAIN, chain, owner, safe, i.val + 1, setting, root, height, start]
  | .message chain owner safe i setting hash =>
    [MESSAGE_DOMAIN, chain, owner, safe, i.val + 1, setting, hash]

/-- The bytes `digest` hashes. -/
def encode (m : Owner.Signed) : List Nat := words (fields m)

theorem digest_encode (m : Owner.Signed) : digest m = Hk (encode m) := by
  rcases m with ⟨owner, number, ⟨i, was, k⟩ | ⟨key, reset⟩⟩ | _ | _ <;>
    simp only [digest, encode, fields, words, List.append_assoc, List.append_nil]

/-- A key a slot operation names, as `was` or as the new key, is not the zero key: the contract reads the zero key
as "empty". -/
def NotZero : Option Owner.Key → Prop
  | some key => key.key ≠ 0
  | none => True

/-- The keys a slot operation names are not the zero key. -/
def KeyNotZero : Owner.Signed → Prop
  | .admin _ _ (.set _ was k) => NotZero was ∧ NotZero k
  | _ => True

/-- Every field is a word, and no key a slot operation names is the zero key. -/
def Fits (m : Owner.Signed) : Prop := (∀ x ∈ fields m, x < 2 ^ 256) ∧ KeyNotZero m

/-! ## Words -/

theorem be_inj (k x y : Nat) (hx : x < 256 ^ k) (hy : y < 256 ^ k) (h : be k x = be k y) : x = y := by
  induction k generalizing x y with
  | zero => rw [Nat.pow_zero] at hx hy; omega
  | succ k ih =>
    rw [be_succ, be_succ] at h
    obtain ⟨hd, hm⟩ := List.append_inj' h rfl
    rw [List.singleton_inj] at hm
    have := ih (x / 256) (y / 256) (by rw [Nat.pow_succ] at hx; omega) (by rw [Nat.pow_succ] at hy; omega) hd
    omega

theorem words_length (xs : List Nat) : (words xs).length = 32 * xs.length := by
  induction xs with
  | nil => rfl
  | cons x xs ih => simp only [words, List.length_append, be_length, ih, List.length_cons]; omega

theorem words_inj (xs ys : List Nat) (hx : ∀ x ∈ xs, x < 2 ^ 256) (hy : ∀ y ∈ ys, y < 2 ^ 256)
    (h : words xs = words ys) : xs = ys := by
  induction xs generalizing ys with
  | nil =>
    cases ys with
    | nil => rfl
    | cons y ys => have := congrArg List.length h; simp only [words_length, List.length_cons, List.length_nil] at this; omega
  | cons x xs ih =>
    cases ys with
    | nil => have := congrArg List.length h; simp only [words_length, List.length_cons, List.length_nil] at this; omega
    | cons y ys =>
      obtain ⟨h1, h2⟩ := List.append_inj h (by rw [be_length, be_length])
      have hxy := be_inj 32 x y (by have := hx x (List.mem_cons_self ..); norm_num at this ⊢; omega)
        (by have := hy y (List.mem_cons_self ..); norm_num at this ⊢; omega) h1
      rw [hxy, ih ys (fun a ha => hx a (List.mem_cons_of_mem _ ha)) (fun a ha => hy a (List.mem_cons_of_mem _ ha)) h2]

/-! ## Fields -/

/-- A key or none, written as (verifier, key) with none as (0, 0): with no zero key named, the two words decide it. -/
theorem opt_key_inj {a b : Option Owner.Key} (ha : NotZero a) (hb : NotZero b)
    (hv : a.elim 0 (·.verifier) = b.elim 0 (·.verifier)) (hk : a.elim 0 (·.key) = b.elim 0 (·.key)) : a = b := by
  cases a with
  | none => cases b with
    | none => rfl
    | some y => simp only [NotZero] at hb; simp only [Option.elim] at hk; exact absurd hk.symm hb
  | some x => cases b with
    | none => simp only [NotZero] at ha; simp only [Option.elim] at hk; exact absurd hk ha
    | some y =>
      simp only [Option.elim] at hv hk
      rw [Option.some.injEq]
      cases x; cases y; simp_all

theorem fields_inj (m₁ m₂ : Owner.Signed) (h₁ : KeyNotZero m₁) (h₂ : KeyNotZero m₂) (h : fields m₁ = fields m₂) :
    m₁ = m₂ := by
  have t1 : SLOT_DOMAIN ≠ UPDATE_DOMAIN := by decide
  have t2 : SLOT_DOMAIN ≠ TREE_DOMAIN := by decide
  have t3 : SLOT_DOMAIN ≠ MESSAGE_DOMAIN := by decide
  have t4 : UPDATE_DOMAIN ≠ TREE_DOMAIN := by decide
  have t5 : UPDATE_DOMAIN ≠ MESSAGE_DOMAIN := by decide
  have t6 : TREE_DOMAIN ≠ MESSAGE_DOMAIN := by decide
  rcases m₁ with ⟨o, n, ⟨i, u, k⟩ | ⟨key, r⟩⟩ | ⟨c, o, s, i, st, rt, hg, sn⟩ | ⟨c, o, s, i, st, hs⟩ <;>
  rcases m₂ with ⟨o', n', ⟨i', u', k'⟩ | ⟨key', r'⟩⟩ | ⟨c', o', s', i', st', rt', hg', sn'⟩ | ⟨c', o', s', i', st', hs'⟩ <;>
  simp only [fields, List.cons.injEq, t1, t2, t3, t4, t5, t6, t1.symm, t2.symm, t3.symm, t4.symm, t5.symm,
    t6.symm, reduceCtorEq, and_false, false_and, and_true, true_and, Nat.add_right_cancel_iff] at h <;>
  simp only [Owner.Signed.admin.injEq, Owner.Signed.tree.injEq, Owner.Signed.message.injEq, Owner.Op.set.injEq,
    Owner.Op.update.injEq]
  · -- set
    obtain ⟨rfl, rfl, hi, huv, huk, hv, hk⟩ := h
    simp only [KeyNotZero] at h₁ h₂
    exact ⟨rfl, rfl, Fin.ext hi, opt_key_inj h₁.1 h₂.1 huv huk, opt_key_inj h₁.2 h₂.2 hv hk⟩
  · -- update
    obtain ⟨rfl, rfl, hv, hk, hr⟩ := h
    refine ⟨rfl, rfl, ?_, ?_⟩
    · cases key; cases key'; simp_all
    · cases r <;> cases r' <;> simp_all
  · -- tree
    obtain ⟨rfl, rfl, rfl, hi, rfl, rfl, rfl, rfl⟩ := h
    exact ⟨rfl, rfl, rfl, Fin.ext hi, rfl, rfl, rfl, rfl⟩
  · -- message
    obtain ⟨rfl, rfl, rfl, hi, rfl, rfl⟩ := h
    exact ⟨rfl, rfl, rfl, Fin.ext hi, rfl, rfl⟩

/-! ## The encoding -/

/-- Two messages that fit have the same encoding only if they are the same message. -/
theorem encode_inj (m₁ m₂ : Owner.Signed) (h₁ : Fits m₁) (h₂ : Fits m₂) (h : encode m₁ = encode m₂) : m₁ = m₂ :=
  fields_inj m₁ m₂ h₁.2 h₂.2 (words_inj _ _ h₁.1 h₂.1 h)

/-- Two different messages that fit and have the same digest are a keccak256 collision: two different byte
strings, their encodings, with the same hash. -/
theorem digest_collision (m₁ m₂ : Owner.Signed) (h₁ : Fits m₁) (h₂ : Fits m₂) (hne : m₁ ≠ m₂)
    (h : digest m₁ = digest m₂) : encode m₁ ≠ encode m₂ ∧ Hk (encode m₁) = Hk (encode m₂) := by
  refine ⟨fun he => hne (encode_inj m₁ m₂ h₁ h₂ he), ?_⟩
  rw [← digest_encode, ← digest_encode, h]

/-! ## Why `Fits` asks what it asks -/

/-- An emptied slot and a slot given the zero key encode alike, and so do an expected empty slot and an expected
zero key. The contract never hashes the second of either: it reads the zero key as "empty" (`digest_set_code`). -/
theorem encode_zero_key (owner number : Nat) (i : Owner.Slot) (was k : Option Owner.Key) :
    encode (.admin owner number (.set i was none)) = encode (.admin owner number (.set i was (some ⟨0, 0⟩))) ∧
      encode (.admin owner number (.set i none k)) = encode (.admin owner number (.set i (some ⟨0, 0⟩) k)) :=
  ⟨rfl, rfl⟩

/-- A field is written as its low 32 bytes, so a number of 2²⁵⁶ or more encodes like a smaller one. -/
theorem encode_wraps (owner number : Nat) (op : Owner.Op) :
    encode (.admin (owner + 2 ^ 256) number op) = encode (.admin owner number op) := by
  have h : be 32 (owner + 2 ^ 256) = be 32 owner := by
    rw [← be_mod 32 (owner + 2 ^ 256), ← be_mod 32 owner, show (256 : Nat) ^ 32 = 2 ^ 256 by norm_num,
      Nat.add_mod_right]
  cases op <;> simp only [encode, fields, words, h]

/-! ## What the code hashes fits -/

private theorem tags_lt : SLOT_DOMAIN < 2 ^ 256 ∧ UPDATE_DOMAIN < 2 ^ 256 ∧ TREE_DOMAIN < 2 ^ 256 ∧
    MESSAGE_DOMAIN < 2 ^ 256 := by
  simp only [SLOT_DOMAIN, UPDATE_DOMAIN, TREE_DOMAIN, MESSAGE_DOMAIN]; norm_num

/-- A key word and its verifier, as the code reads them: the zero key is "empty". -/
def optKey (ver key : Nat) : Option Owner.Key := if key = 0 then none else some ⟨ver, key⟩

theorem optKey_notZero (ver key : Nat) : NotZero (optKey ver key) := by
  unfold optKey; split
  · trivial
  · simp only [NotZero]; assumption

theorem optKey_ver {ver key : Nat} (hv : ver < 2 ^ 256) : (optKey ver key).elim 0 (·.verifier) < 2 ^ 256 := by
  unfold optKey; split <;> simp only [Option.elim] <;> omega

theorem optKey_key {ver key : Nat} (hk : key < 2 ^ 256) : (optKey ver key).elim 0 (·.key) < 2 ^ 256 := by
  unfold optKey; split <;> simp only [Option.elim] <;> omega

/-- `setSlot`'s message (`digest_set_code`): the zero key is an empty slot, so no key it names is zero. -/
theorem fits_set_code (owner number s wver wkey ver key : Nat) (hs : 1 ≤ s ∧ s ≤ 3) (ho : owner < 2 ^ 256)
    (hn : number < 2 ^ 256) (hwv : wver < 2 ^ 256) (hwk : wkey < 2 ^ 256) (hv : ver < 2 ^ 256)
    (hk : key < 2 ^ 256) :
    Fits (.admin owner number (.set ⟨s - 1, by omega⟩ (optKey wver wkey) (optKey ver key))) := by
  have := tags_lt
  refine ⟨?_, optKey_notZero _ _, optKey_notZero _ _⟩
  have h1 := optKey_ver (key := wkey) hwv
  have h2 := optKey_key (ver := wver) hwk
  have h3 := optKey_ver (key := key) hv
  have h4 := optKey_key (ver := ver) hk
  simp only [fields, List.mem_cons, List.not_mem_nil]
  intro x hx
  rcases hx with rfl | rfl | rfl | rfl | rfl | rfl | rfl | rfl | h <;> first | omega | simp_all

/-- `update`'s message (`digest_update_code`). -/
theorem fits_update_code (owner number ver key c : Nat) (ho : owner < 2 ^ 256) (hn : number < 2 ^ 256)
    (hv : ver < 2 ^ 256) (hk : key < 2 ^ 256) :
    Fits (.admin owner number (.update ⟨ver, key⟩ (decide (¬c = 0)))) := by
  have := tags_lt
  simp only [Fits, fields, KeyNotZero, List.mem_cons, List.not_mem_nil]
  refine ⟨?_, trivial⟩; intro x hx; rcases hx with rfl | rfl | rfl | rfl | rfl | rfl | h <;> first | omega | split <;> omega | simp_all

/-- `enroll`'s message (`digest_tree_code`). -/
theorem fits_tree_code (chain owner safe s setting root height start : Nat) (hs : 1 ≤ s ∧ s ≤ 3)
    (hc : chain < 2 ^ 256) (ho : owner < 2 ^ 256) (hsf : safe < 2 ^ 256) (hst : setting < 2 ^ 256)
    (hr : root < 2 ^ 256) (hh : height < 2 ^ 256) (hn : start < 2 ^ 256) :
    Fits (.tree chain owner safe ⟨s - 1, by omega⟩ setting root height start) := by
  have := tags_lt
  simp only [Fits, fields, KeyNotZero, List.mem_cons, List.not_mem_nil]
  refine ⟨?_, trivial⟩; intro x hx
  rcases hx with rfl | rfl | rfl | rfl | rfl | rfl | rfl | rfl | rfl | h <;> first | omega | simp_all

/-- `isValidSignature`'s message from a device key (`digest_message_code`). -/
theorem fits_message_code (chain owner safe s setting hash : Nat) (hs : 1 ≤ s ∧ s ≤ 3) (hc : chain < 2 ^ 256)
    (ho : owner < 2 ^ 256) (hsf : safe < 2 ^ 256) (hst : setting < 2 ^ 256) (hh : hash < 2 ^ 256) :
    Fits (.message chain owner safe ⟨s - 1, by omega⟩ setting hash) := by
  have := tags_lt
  simp only [Fits, fields, KeyNotZero, List.mem_cons, List.not_mem_nil]
  refine ⟨?_, trivial⟩; intro x hx
  rcases hx with rfl | rfl | rfl | rfl | rfl | rfl | rfl | h <;> first | omega | simp_all

end OwnerEvm
