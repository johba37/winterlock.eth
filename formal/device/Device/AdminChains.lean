import Device.Run
import Owner.Props

/-!
# One operation per number, so every chain holds the same keys

`formal/owner` models the owner contract (`Owner.step`) and proves that one history of admin operations replays on
any chain with the same result (`Owner.replay`). It assumes the admin key signs at most one operation per number:
admin operations name no chain, so two different operations signed under one number could each apply on a chain that
has not used that number yet, and the two chains would then hold different keys. This file proves the consequence
of the assumption, and that the admin device's rules (`Device.safe`, from `device/src/admin.rs`) give the assumption.

- `agree` and `agree_prefix`: take any two runs of one owner (one address, one first admin key) on two chains. Let `H`
  be keys whose accepted admin signatures are ones their holders gave (`Unforgeable`; anyone can sign with a key of
  their own, so this is about the holders' keys), whose holders sign updates only to keys in `H` (`Closed`), and give
  at most one operation per key and number (`OnePer`). If the first admin key is in `H`, the admin operations the two
  runs applied are the same, in the same order, as far as both went: at the same number the two chains hold the same
  admin key, counter and slots.
- `devices_onePer`: the admin messages that devices running the admin rules gave out (`gaveOut`) are `OnePer`, when
  each device's run starts from a device just set up (`Device.Reach (Device.Dev.new key owner)`) and each key's
  signatures leave one device (the admin words in one place).
- `devices_agree`: the two together.

What the device's digest is: the owner model takes a signed message as its fields (`Owner.Signed`), and so does this
file: a device's digest here is the operation, and its owner and number are the message's. That the board and the
phone compute the digest from the operation, owner and number they show is by reading; that the contract's encoding
of the fields is injective is proved for the bytecode (`formal/owner-evm`, `encode_inj`), and that keccak256 has no
collisions is assumed. That only a key's holder can make a signature its verifier accepts (`Unforgeable`) is the
signature scheme's security, which no proof here gives: it is a hypothesis of the theorems, as `Closed` is (that the
holders move the admin key only to keys they hold is the members' choice, which no device can check).
-/

namespace Device.AdminChains

open Owner

variable {w : World}

/-- The admin key's holders' signatures: `signed k m` when a holder of key `k` signed message `m`. -/
abbrev Signs := Key → Signed → Prop

/-- For the keys in `H`, every admin signature a verifier accepts was given by the key's holder. (Anyone can sign with a
key of their own; this is about the holders' keys.) -/
def Unforgeable (w : World) (signed : Signs) (H : Key → Prop) : Prop :=
  ∀ k, H k → ∀ o n op sig, w.verify k (.admin o n op) sig = true → signed k (.admin o n op)

/-- The holders of the keys in `H` sign updates only to keys in `H`: the admin key stays with them. -/
def Closed (signed : Signs) (H : Key → Prop) : Prop :=
  ∀ k, H k → ∀ o n key reset, signed k (.admin o n (.update key reset)) → H key

/-- A holder gives at most one operation per key, owner and number. -/
def OnePer (signed : Signs) : Prop :=
  ∀ k o n op1 op2, signed k (.admin o n op1) → signed k (.admin o n op2) → op1 = op2

/-- The admin operations `ops`, applied in order from `s`. -/
def applyAll (s : State) (ops : List Op) : State := ops.foldl applyOp s

/-- Each of `ops`, in turn, carries a signature of the admin key of the state before it, at that state's next number. -/
def Signed' (w : World) (o : Nat) : State → List Op → Prop
  | _, [] => True
  | s, op :: ops => (∃ sig, w.verify s.admin (.admin o (s.counter + 1) op) sig = true) ∧ Signed' w o (applyOp s op) ops

theorem applyAll_sameKeys {s t : State} (h : SameKeys s t) (ops : List Op) :
    SameKeys (applyAll s ops) (applyAll t ops) := by
  induction ops generalizing s t with
  | nil => exact h
  | cons op ops ih => exact ih (applyOp_sameKeys h op)

theorem applyOp_counter (s : State) (op : Op) : (applyOp s op).counter = s.counter + 1 := by
  cases op <;> rfl

theorem applyAll_counter (s : State) (ops : List Op) : (applyAll s ops).counter = s.counter + ops.length := by
  induction ops generalizing s with
  | nil => rfl
  | cons op ops ih =>
    simp only [applyAll, List.foldl_cons] at ih ⊢
    rw [ih, applyOp_counter, List.length_cons]; omega

theorem signed'_congr {o : Nat} {s t : State} (h : SameKeys s t) (ops : List Op) :
    Signed' w o s ops → Signed' w o t ops := by
  induction ops generalizing s t with
  | nil => intro _; trivial
  | cons op ops ih =>
    rintro ⟨⟨sig, hv⟩, hr⟩
    obtain ⟨ha, hc, hsl⟩ := h
    refine ⟨⟨sig, by rw [← ha, ← hc]; exact hv⟩, ih (applyOp_sameKeys ⟨ha, hc, hsl⟩ op) hr⟩

/-- A run's admin operations: every run is, on the admin key, the counter and the slots, its admin operations
applied in order, each signed by the admin key of the state before it. -/
theorem run_ops {e : Env} : ∀ (cs : List Call) (s s' : State), run w e s cs = some s' →
    ∃ ops, SameKeys s' (applyAll s ops) ∧ Signed' w e.owner s ops := by
  intro cs
  induction cs with
  | nil =>
    intro s s' h
    simp only [run] at h
    cases h
    exact ⟨[], SameKeys.refl _, trivial⟩
  | cons c cs ih =>
    intro s s' h
    simp only [run] at h
    split at h
    · simp at h
    · rename_i u hu
      obtain ⟨ops, hk, hs⟩ := ih u s' h
      cases c with
      | admin op sig newSig =>
        obtain ⟨hv, -, rfl⟩ := step_admin hu
        exact ⟨op :: ops, hk, ⟨sig, hv⟩, hs⟩
      | enrol safe i root height start sig =>
        have he := enrol_keeps_keys hu
        exact ⟨ops, hk.trans (applyAll_sameKeys he ops), signed'_congr he ops hs⟩

theorem sameKeys_symm {s t : State} (h : SameKeys s t) : SameKeys t s := ⟨h.1.symm, h.2.1.symm, h.2.2.symm⟩

/-- An operation the admin key's holder signed leaves the admin key in `H`. -/
theorem applyOp_held {signed : Signs} {H : Key → Prop} (hcl : Closed signed H) {s : State} {o n : Nat} {op : Op}
    (hs : H s.admin) (hg : signed s.admin (.admin o n op)) : H (applyOp s op).admin := by
  cases op with
  | set i was k => exact hs
  | update key reset => exact hcl _ hs o n key reset hg

/-- Two lists of admin operations, each signed in turn from states with the same keys and an admin key in `H`, for
one owner: as far as both go, they are the same. -/
theorem agree_ops {signed : Signs} {H : Key → Prop} (hu : Unforgeable w signed H) (hcl : Closed signed H)
    (h1 : OnePer signed) {o : Nat} :
    ∀ (l1 l2 : List Op) (s t : State), SameKeys s t → H s.admin → Signed' w o s l1 → Signed' w o t l2 →
      l1 <+: l2 ∨ l2 <+: l1 := by
  intro l1
  induction l1 with
  | nil => intro l2 _ _ _ _ _ _; exact Or.inl (List.nil_prefix)
  | cons op1 r1 ih =>
    intro l2 s t hk hH hs ht
    cases l2 with
    | nil => exact Or.inr List.nil_prefix
    | cons op2 r2 =>
      obtain ⟨⟨sig1, hv1⟩, hr1⟩ := hs
      obtain ⟨⟨sig2, hv2⟩, hr2⟩ := ht
      obtain ⟨ha, hc, hsl⟩ := hk
      rw [← ha, ← hc] at hv2
      have g1 := hu _ hH _ _ _ _ hv1
      have he : op1 = op2 := h1 _ _ _ _ _ g1 (hu _ hH _ _ _ _ hv2)
      subst he
      rcases ih r2 (applyOp s op1) (applyOp t op1) (applyOp_sameKeys ⟨ha, hc, hsl⟩ op1) (applyOp_held hcl hH g1)
        hr1 hr2 with hp | hp
      · exact Or.inl (List.cons_prefix_cons.2 ⟨rfl, hp⟩)
      · exact Or.inr (List.cons_prefix_cons.2 ⟨rfl, hp⟩)

/-- **One chain is where the other was.** Two runs of one owner, from one first admin key, on two chains: the admin
operations of the one with the lower counter are the first ones of the other, in the same order. -/
theorem agree_prefix {signed : Signs} {H : Key → Prop} (hu : Unforgeable w signed H) (hcl : Closed signed H)
    (h1 : OnePer signed) {e1 e2 : Env} (ho : e1.owner = e2.owner) {k : Key} (hk : H k) {cs1 cs2 : List Call}
    {s1 s2 : State}
    (r1 : run w e1 (init k) cs1 = some s1) (r2 : run w e2 (init k) cs2 = some s2) :
    ∃ l1 l2, SameKeys s1 (applyAll (init k) l1) ∧ SameKeys s2 (applyAll (init k) l2) ∧ (l1 <+: l2 ∨ l2 <+: l1) := by
  obtain ⟨l1, hk1, hs1⟩ := run_ops cs1 _ _ r1
  obtain ⟨l2, hk2, hs2⟩ := run_ops cs2 _ _ r2
  rw [ho] at hs1
  exact ⟨l1, l2, hk1, hk2, agree_ops hu hcl h1 l1 l2 _ _ (SameKeys.refl _) hk hs1 hs2⟩

/-- **The same number, the same keys.** Two runs of one owner, from one first admin key, on two chains, at the same
counter: the same admin key, counter and slots. -/
theorem agree {signed : Signs} {H : Key → Prop} (hu : Unforgeable w signed H) (hcl : Closed signed H)
    (h1 : OnePer signed) {e1 e2 : Env} (ho : e1.owner = e2.owner) {k : Key} (hk : H k) {cs1 cs2 : List Call}
    {s1 s2 : State} (r1 : run w e1 (init k) cs1 = some s1) (r2 : run w e2 (init k) cs2 = some s2)
    (hc : s1.counter = s2.counter) : SameKeys s1 s2 := by
  obtain ⟨l1, l2, hk1, hk2, hp⟩ := agree_prefix hu hcl h1 ho hk r1 r2
  have c1 : (applyAll (init k) l1).counter = l1.length := by rw [applyAll_counter]; simp [init]
  have c2 : (applyAll (init k) l2).counter = l2.length := by rw [applyAll_counter]; simp [init]
  have e1 := hk1.2.1
  have e2 := hk2.2.1
  have hl : l1.length = l2.length := by omega
  have he : l1 = l2 := by
    rcases hp with hp | hp
    · exact hp.eq_of_length hl
    · exact (hp.eq_of_length hl.symm).symm
  subst he
  exact hk1.trans (sameKeys_symm hk2)

/-! ## Devices that run the admin rules -/

/-- The admin messages devices gave out: key `k` signed `.admin o n op` when a signature by `k`, for owner `o`, at
number `n`, of digest `op`, left one of them. -/
def gaveOut (ds : List (Device.Dev Nat Op Key)) : Signs
  | k, .admin o n op => ∃ d ∈ ds, ∃ s ∈ d.out, s.key = k ∧ s.owner = o ∧ s.number = n ∧ s.digest = op
  | _, _ => False

/-- Devices that run the admin rules, each from a device just set up, give out at most one operation per key and
number, when each key's signatures leave one device. -/
theorem devices_onePer (ds : List (Device.Dev Nat Op Key))
    (hr : ∀ d ∈ ds, ∃ key owner, Device.Reach (Device.Dev.new key owner) d)
    (hone : ∀ d1 ∈ ds, ∀ d2 ∈ ds, ∀ s1 ∈ d1.out, ∀ s2 ∈ d2.out, s1.key = s2.key → d1 = d2) :
    OnePer (gaveOut ds) := by
  intro k o n op1 op2 g1 g2
  obtain ⟨d1, hd1, s1, hs1, hk1, -, hn1, hg1⟩ := g1
  obtain ⟨d2, hd2, s2, hs2, hk2, -, hn2, hg2⟩ := g2
  have hdd : d1 = d2 := hone d1 hd1 d2 hd2 s1 hs1 s2 hs2 (hk1.trans hk2.symm)
  subst hdd
  obtain ⟨key, owner, hreach⟩ := hr d1 hd1
  have := (Device.safe key owner hreach).1 s1 hs1 s2 hs2 (hk1.trans hk2.symm) (hn1.trans hn2.symm)
  rw [← hg1, ← hg2, this]

/-- **Devices that run the admin rules keep every chain on the same keys.** Devices, each run from a device just set
up, with each key's signatures leaving one device; keys `H` whose accepted admin signatures are ones those devices
gave, and to which they sign updates only: two runs of one owner whose first admin key is in `H`, on two chains, at
the same counter, hold the same admin key, counter and slots. -/
theorem devices_agree (ds : List (Device.Dev Nat Op Key))
    (hr : ∀ d ∈ ds, ∃ key owner, Device.Reach (Device.Dev.new key owner) d)
    (hone : ∀ d1 ∈ ds, ∀ d2 ∈ ds, ∀ s1 ∈ d1.out, ∀ s2 ∈ d2.out, s1.key = s2.key → d1 = d2)
    {H : Key → Prop} (hu : Unforgeable w (gaveOut ds) H) (hcl : Closed (gaveOut ds) H) {e1 e2 : Env}
    (ho : e1.owner = e2.owner) {k : Key} (hk : H k) {cs1 cs2 : List Call} {s1 s2 : State}
    (r1 : run w e1 (init k) cs1 = some s1) (r2 : run w e2 (init k) cs2 = some s2) (hc : s1.counter = s2.counter) :
    SameKeys s1 s2 :=
  agree hu hcl (devices_onePer ds hr hone) ho hk r1 r2 hc

end Device.AdminChains
