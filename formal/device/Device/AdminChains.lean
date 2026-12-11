import Device.Run
import Owner.History

/-!
# One operation per number, so every chain holds the same keys

`formal/owner` models the owner contract (`Owner.step`) and proves that one history of admin operations replays on
any chain with the same result (`Owner.replay`). It assumes the admin key signs at most one operation per number:
admin operations name no chain, so two different operations signed under one number could each apply on a chain that
has not used that number yet, and the two chains can then hold different keys. This file proves the consequence of
the assumption, and that devices running the admin rules (`Device.safe`, from `device/src/admin.rs`) give it, for
keys that each sign in one device.

The runs' admin operations (`Owner.adminOps`, `Owner.run_ops`) are in `../owner/Owner/History.lean`.

- `agree_prefix` and `agree`: take two runs of one owner on two chains, from states with the same admin key, counter
  and slots (two new owners with one first admin key, say). Let `H` be keys for which every admin signature a verifier
  accepts was given by the key's holder (`Unforgeable`; anyone can sign with a key of their own, so this is about
  the holders' keys), whose holders sign updates only to keys in `H` (`Closed`) and give at most one operation per
  key and number (`OnePer`). If the admin key the two start from is in `H`, the admin operations of the two runs'
  calls (`adminOps`) are the same as far as both go: one list is the start of the other. At the same counter the two
  runs hold the same admin key, counter and slots.
- `devices_onePer`: the admin messages that devices running the admin rules gave out (`gaveOut`) are `OnePer`, for
  every key, when each device's run starts from a device just set up (`Device.Reach (Device.Dev.new key owner)`) and
  each key's signatures leave one device.
- `devices_agree`: the two together.

What the device's digest is: the owner model takes a signed message as its fields (`Owner.Signed`), and so does this
file: a device's digest here is the operation, and its owner and number are the message's. That the board and the
phone compute the digest from the operation, owner and number they show is by reading; that the contract's encoding
of the fields is injective is proved for the bytecode (`formal/owner-evm`, `encode_inj`), and that keccak256 has no
collisions is assumed. `Unforgeable` and `Closed` are hypotheses: the first is the signature scheme's security in
idealised form (no other accepted signature exists, where the scheme gives only that none can be found without the
key's secrets), and in `devices_agree` also that the key's seed signs nowhere but on these devices; the second is the
members' choice, which no device can check.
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

/-- The holders of the keys in `H` give at most one operation per key, owner and number. -/
def OnePer (signed : Signs) (H : Key → Prop) : Prop :=
  ∀ k, H k → ∀ o n op1 op2, signed k (.admin o n op1) → signed k (.admin o n op2) → op1 = op2

/-- An operation the admin key's holder signed leaves the admin key in `H`. -/
theorem applyOp_held {signed : Signs} {H : Key → Prop} (hcl : Closed signed H) {s : State} {o n : Nat} {op : Op}
    (hs : H s.admin) (hg : signed s.admin (.admin o n op)) : H (applyOp s op).admin := by
  cases op with
  | set i was k => exact hs
  | update key reset => exact hcl _ hs o n key reset hg

/-- Two lists of admin operations, each signed in turn from states with the same keys and an admin key in `H`, for
one owner: one is the start of the other. -/
theorem agree_ops {signed : Signs} {H : Key → Prop} (hu : Unforgeable w signed H) (hcl : Closed signed H)
    (h1 : OnePer signed H) {o : Nat} :
    ∀ (l1 l2 : List Op) (s t : State), SameKeys s t → H s.admin → OpsSigned w o s l1 → OpsSigned w o t l2 →
      l1 <+: l2 ∨ l2 <+: l1 := by
  intro l1
  induction l1 with
  | nil => intro l2 _ _ _ _ _ _; exact Or.inl (List.nil_prefix)
  | cons op1 r1 ih =>
    intro l2 s t hk hH hs ht
    cases l2 with
    | nil => exact Or.inr List.nil_prefix
    | cons op2 r2 =>
      obtain ⟨⟨⟨sig1, hv1⟩, -⟩, hr1⟩ := opsSigned_cons.1 hs
      obtain ⟨⟨⟨sig2, hv2⟩, -⟩, hr2⟩ := opsSigned_cons.1 ht
      obtain ⟨ha, hc, hsl⟩ := hk
      rw [← ha, ← hc] at hv2
      have g1 := hu _ hH _ _ _ _ hv1
      have he : op1 = op2 := h1 _ hH _ _ _ _ g1 (hu _ hH _ _ _ _ hv2)
      subst he
      rcases ih r2 (applyOp s op1) (applyOp t op1) (applyOp_sameKeys ⟨ha, hc, hsl⟩ op1) (applyOp_held hcl hH g1)
        hr1 hr2 with hp | hp
      · exact Or.inl (List.cons_prefix_cons.2 ⟨rfl, hp⟩)
      · exact Or.inr (List.cons_prefix_cons.2 ⟨rfl, hp⟩)

/-- **One chain is where the other was.** Two runs of one owner on two chains, from states with the same keys whose
admin key is in `H`: the admin operations of the one run's calls are the start of the other's. -/
theorem agree_prefix {signed : Signs} {H : Key → Prop} (hu : Unforgeable w signed H) (hcl : Closed signed H)
    (h1 : OnePer signed H) {e1 e2 : Env} (ho : e1.owner = e2.owner) {s t : State} (hst : SameKeys s t)
    (hH : H s.admin) {cs1 cs2 : List Call} {s1 s2 : State}
    (r1 : run w e1 s cs1 = some s1) (r2 : run w e2 t cs2 = some s2) :
    adminOps cs1 <+: adminOps cs2 ∨ adminOps cs2 <+: adminOps cs1 := by
  obtain ⟨-, hs1⟩ := run_ops cs1 _ _ r1
  obtain ⟨-, hs2⟩ := run_ops cs2 _ _ r2
  rw [ho] at hs1
  exact agree_ops hu hcl h1 _ _ _ _ hst hH hs1 hs2

/-- **The same number, the same keys.** Two runs of one owner on two chains, from states with the same keys whose
admin key is in `H`, at the same counter: the same admin key, counter and slots. Two new owners with one first admin
key in `H` are such states (`Owner.init`). -/
theorem agree {signed : Signs} {H : Key → Prop} (hu : Unforgeable w signed H) (hcl : Closed signed H)
    (h1 : OnePer signed H) {e1 e2 : Env} (ho : e1.owner = e2.owner) {s t : State} (hst : SameKeys s t)
    (hH : H s.admin) {cs1 cs2 : List Call} {s1 s2 : State}
    (r1 : run w e1 s cs1 = some s1) (r2 : run w e2 t cs2 = some s2) (hc : s1.counter = s2.counter) :
    SameKeys s1 s2 := by
  have hp := agree_prefix hu hcl h1 ho hst hH r1 r2
  obtain ⟨hk1, -⟩ := run_ops cs1 _ _ r1
  obtain ⟨hk2, -⟩ := run_ops cs2 _ _ r2
  have c1 := applyAll_counter s (adminOps cs1)
  have c2 := applyAll_counter t (adminOps cs2)
  have e1 := hk1.2.1
  have e2 := hk2.2.1
  have e0 := hst.2.1
  have hl : (adminOps cs1).length = (adminOps cs2).length := by omega
  have he : adminOps cs1 = adminOps cs2 := by
    rcases hp with hp | hp
    · exact hp.eq_of_length hl
    · exact (hp.eq_of_length hl.symm).symm
  rw [he] at hk1
  exact hk1.trans ((applyAll_sameKeys hst _).trans (sameKeys_symm hk2))

/-! ## Devices that run the admin rules -/

/-- The admin messages devices gave out: key `k` signed `.admin o n op` when a signature by `k`, for owner `o`, at
number `n`, of digest `op`, left one of them. -/
def gaveOut (ds : List (Device.Dev Nat Op Key)) : Signs
  | k, .admin o n op => ∃ d ∈ ds, ∃ s ∈ d.out, s.key = k ∧ s.owner = o ∧ s.number = n ∧ s.digest = op
  | _, _ => False

/-- Devices that run the admin rules, each from a device just set up, give out at most one operation per key and
number, for every key, when each key's signatures leave one device. -/
theorem devices_onePer (ds : List (Device.Dev Nat Op Key))
    (hr : ∀ d ∈ ds, ∃ key owner, Device.Reach (Device.Dev.new key owner) d)
    (hone : ∀ d1 ∈ ds, ∀ d2 ∈ ds, ∀ s1 ∈ d1.out, ∀ s2 ∈ d2.out, s1.key = s2.key → d1 = d2) (H : Key → Prop) :
    OnePer (gaveOut ds) H := by
  intro k _ o n op1 op2 g1 g2
  obtain ⟨d1, hd1, s1, hs1, hk1, -, hn1, hg1⟩ := g1
  obtain ⟨d2, hd2, s2, hs2, hk2, -, hn2, hg2⟩ := g2
  have hdd : d1 = d2 := hone d1 hd1 d2 hd2 s1 hs1 s2 hs2 (hk1.trans hk2.symm)
  subst hdd
  obtain ⟨key, owner, hreach⟩ := hr d1 hd1
  have := (Device.safe key owner hreach).1 s1 hs1 s2 hs2 (hk1.trans hk2.symm) (hn1.trans hn2.symm)
  rw [← hg1, ← hg2, this]

/-- **Devices that run the admin rules keep every chain on the same keys.** Devices, each run from a device just set
up, with each key's signatures leaving one device; keys `H` whose accepted admin signatures are ones those devices
gave, and to which they sign updates only. Two runs of one owner on two chains, from states with the same keys whose
admin key is in `H`, at the same counter, hold the same admin key, counter and slots. -/
theorem devices_agree (ds : List (Device.Dev Nat Op Key))
    (hr : ∀ d ∈ ds, ∃ key owner, Device.Reach (Device.Dev.new key owner) d)
    (hone : ∀ d1 ∈ ds, ∀ d2 ∈ ds, ∀ s1 ∈ d1.out, ∀ s2 ∈ d2.out, s1.key = s2.key → d1 = d2)
    {H : Key → Prop} (hu : Unforgeable w (gaveOut ds) H) (hcl : Closed (gaveOut ds) H) {e1 e2 : Env}
    (ho : e1.owner = e2.owner) {s t : State} (hst : SameKeys s t) (hH : H s.admin) {cs1 cs2 : List Call}
    {s1 s2 : State} (r1 : run w e1 s cs1 = some s1) (r2 : run w e2 t cs2 = some s2)
    (hc : s1.counter = s2.counter) : SameKeys s1 s2 :=
  agree hu hcl (devices_onePer ds hr hone H) ho hst hH r1 r2 hc

end Device.AdminChains
