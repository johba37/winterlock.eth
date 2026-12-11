import Device.OneTime
import Owner.Props

/-!
# One-time keys, from the device's rules to what the owner's model counts

The owner counts a Safe transaction when the one-time verifier accepts a signature by the key of the slot's tree that
belongs to the transaction's nonce: index `(nonce - start) · 2 + which` (`Owner.txCounts`). The device's rules
(`OneTime.decide`, from `device/src/onetime.rs`) sign at a nonce only with one of the same two indices, and
`OneTime.safe` proves that in every run of its model each key signs at most one digest.

A one-time signature scheme is secure only for a key that signs at most once. `Secure` states that security for one
tree's keys as a hypothesis, in idealised form: for a key that gave at most one digest, every signature the verifier
accepts is of a digest the key gave (and a key that gave none has none accepted). The scheme gives less: that no one
without the tree's secrets can find another such signature, not that none exists. `Secure` is a statement about the
model's verifier (`World.wots`, any function); the WOTS specification (`formal/joint`'s `Joint.world`) does not
satisfy it as stated, so these theorems are about the owner's model and are not joined to `Joint.tx_valid` or to the
contract's bytes. The device's rules give `Secure`'s premise, so, with a transaction's `rest` (in the owner's model,
everything it says besides its nonce; for the contract, the Safe hash asked) as the digest:

- `counted_signed`: a transaction that counts through the tree was signed by the device, at the transaction's nonce,
  with the key that belongs to the nonce, and the digest it signed is the transaction's `rest`;
- `one_per_key`: two transactions that count through one key of the tree are the same transaction;
- `two_per_nonce`: of three transactions that count through the tree at one nonce, two are the same transaction.

The transactions may count in different states of the owner, as long as the slot's tree for the Safe is the same
tree `t` in each.

What this takes as given:
- `Secure`, for the device's tree: the one-time scheme's security in idealised form, and also that this device alone
  holds the tree's secrets and `out` is every signature given with them: no copy of its log in another device, and no
  other tree with the same keys (each tree's secrets come from its own random salt). That the tree's keys are the
  owner's tree's keys, under its root and seed, is part of `Secure`.
- That a repeat of a digest gives the identical signature: `Secure` counts digests, and the rules sign a digest a key
  already signed again. By reading: `core/src/wots.rs` derives the randomizer from the seed, the key's index, the
  message and a counter. A fault while signing is not covered.
- That the device made the tree the owner holds, with its first nonce (`hstart`). That the extension enrols the tree
  it made is by reading.
- That the extension runs these rules as `OneTime.Step` runs them: `KeylogRule.extension` joins its rule for picking
  a key to `OneTime.decide`; that its code makes those steps is by reading and tests.
-/

namespace Device.TxCounts

open Owner

/-- The one-time scheme's security in idealised form, for the keys of the owner's tree `t` for (`safe`, slot `i`), on
the chain and for the owner `e` names, given every signature `out` given with them: for a key that gave at most one
digest, every signature the verifier accepts (`World.wots`) is of a digest the key gave. A key that gave none has none
accepted. -/
def Secure (w : World) (e : Env) (safe : Nat) (i : Slot) (t : Owner.Tree) (out : List (OneTime.Sig Nat)) : Prop :=
  ∀ x, (∀ g1 ∈ out, ∀ g2 ∈ out, g1.index = x → g2.index = x → g1.digest = g2.digest) →
    ∀ tx sig, w.wots t.root e.chain e.owner safe i t.setting t.start x tx sig = true →
      ∃ g ∈ out, g.index = x ∧ g.digest = tx.rest

variable {w : World} {e : Env} {safe : Nat} {i : Slot} {t : Owner.Tree} {t0 : OneTime.Tree Nat} {d : OneTime.Dev Nat}

/-- A Safe transaction of the owner's model is its nonce and its `rest`. -/
theorem safeTx_eq {a b : SafeTx} (hn : a.nonce = b.nonce) (hr : a.rest = b.rest) : a = b := by
  cases a; cases b; simp_all

/-- **A transaction that counts was signed by the device.** The device's run starts from a tree just made with the
owner's tree's first nonce; `Secure` holds for the tree's keys and the device's signatures. A transaction that counts
through the tree (in a state where the slot's tree for the Safe is `t`) was signed by the device, at a request for
the transaction's nonce, with the key that belongs to the nonce, and the digest is the transaction's `rest`. -/
theorem counted_signed (hr : OneTime.Reach (OneTime.Dev.new t0) d) (hstart : t0.start = t.start)
    (hsec : Secure w e safe i t d.out) {s : State} (ht : s.trees safe i = some t) {which : Fin 2} {tx : SafeTx}
    {sig : Sig} (hc : txCounts w e s safe i which tx sig = true) :
    ∃ g ∈ d.out, g.nonce = tx.nonce ∧ g.index = (tx.nonce - t.start) * 2 + which.val ∧ g.digest = tx.rest := by
  obtain ⟨t', ht', -, hle, -, hw⟩ := tx_counts hc
  rw [ht] at ht'
  obtain rfl := Option.some.inj ht'
  obtain ⟨one, hn⟩ := OneTime.safe t0 hr
  obtain ⟨g, hg, hgi, hgd⟩ :=
    hsec _ (fun g1 h1 g2 h2 e1 e2 => one g1 h1 g2 h2 (e1.trans e2.symm)) tx sig hw
  obtain ⟨hgs, hgn⟩ := hn g hg
  refine ⟨g, hg, ?_, hgi, hgd⟩
  rw [hstart] at hgs hgn
  rw [hgi] at hgn
  have := which.isLt
  omega

/-- **One transaction per key.** Two transactions that count through the same key of the tree (the same nonce and the
same one of its two keys) are the same transaction. -/
theorem one_per_key (hr : OneTime.Reach (OneTime.Dev.new t0) d) (hstart : t0.start = t.start)
    (hsec : Secure w e safe i t d.out) {which : Fin 2} {s1 s2 : State} {tx1 tx2 : SafeTx} {sig1 sig2 : Sig}
    (ht1 : s1.trees safe i = some t) (hc1 : txCounts w e s1 safe i which tx1 sig1 = true)
    (ht2 : s2.trees safe i = some t) (hc2 : txCounts w e s2 safe i which tx2 sig2 = true)
    (hn : tx1.nonce = tx2.nonce) : tx1 = tx2 := by
  obtain ⟨g1, h1, -, i1, d1⟩ := counted_signed hr hstart hsec ht1 hc1
  obtain ⟨g2, h2, -, i2, d2⟩ := counted_signed hr hstart hsec ht2 hc2
  apply safeTx_eq hn
  rw [← d1, ← d2]
  exact (OneTime.safe t0 hr).1 g1 h1 g2 h2 (by rw [i1, i2, hn])

/-- **At most two transactions at a nonce.** Of three transactions that count through the tree at one nonce, two are
the same transaction. -/
theorem two_per_nonce (hr : OneTime.Reach (OneTime.Dev.new t0) d) (hstart : t0.start = t.start)
    (hsec : Secure w e safe i t d.out) {s1 s2 s3 : State} {w1 w2 w3 : Fin 2} {tx1 tx2 tx3 : SafeTx}
    {sig1 sig2 sig3 : Sig}
    (ht1 : s1.trees safe i = some t) (hc1 : txCounts w e s1 safe i w1 tx1 sig1 = true)
    (ht2 : s2.trees safe i = some t) (hc2 : txCounts w e s2 safe i w2 tx2 sig2 = true)
    (ht3 : s3.trees safe i = some t) (hc3 : txCounts w e s3 safe i w3 tx3 sig3 = true)
    (hn12 : tx1.nonce = tx2.nonce) (hn13 : tx1.nonce = tx3.nonce) :
    tx1 = tx2 ∨ tx1 = tx3 ∨ tx2 = tx3 := by
  obtain ⟨g1, h1, n1, -, d1⟩ := counted_signed hr hstart hsec ht1 hc1
  obtain ⟨g2, h2, n2, -, d2⟩ := counted_signed hr hstart hsec ht2 hc2
  obtain ⟨g3, h3, n3, -, d3⟩ := counted_signed hr hstart hsec ht3 hc3
  rcases OneTime.two_per_nonce t0 hr h1 h2 h3 (by rw [n1, n2, hn12]) (by rw [n1, n3, hn13]) with h | h | h
  · exact Or.inl (safeTx_eq hn12 (by rw [← d1, ← d2, h]))
  · exact Or.inr (Or.inl (safeTx_eq hn13 (by rw [← d1, ← d3, h])))
  · exact Or.inr (Or.inr (safeTx_eq (hn12.symm.trans hn13) (by rw [← d2, ← d3, h])))

end Device.TxCounts
