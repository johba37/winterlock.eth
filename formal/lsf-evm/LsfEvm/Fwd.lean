import LsfEvm.Inv
import Blanc.Lift.ExactWalkCut
import Blanc.Lift.ExactWalkCutOps
import Blanc.Lift.ExactWalkCallChild
import Blanc.Lift.Deploy
import Blanc.Lift.VyperCallee
import Blanc.Lift.PackedSha
import Blanc.Lift.WalkKit

/-!
# Forward steps for exact-gas cut runs

The liveness direction builds runs forward: `SFunc.RunExactCut prog sevm C d t r` from a state `d` whose gas is
`G + c`, one instruction at a time, with Blanc's `rxc_*` steps. Each step charges a numeral, so a goal with gas
`G + N` passes `G + (N - c)` on by Lean's Nat-offset unification.

Blanc has no cut step for some of the opcodes this runtime uses (`MUL`, `MOD`, `SHR`, `BYTE`, `CALLDATASIZE`,
`KECCAK256`); they are below, in the shape of their uncut `rx_*` twins.

Memory: `fx_mstore` and `fx_keccak` are accesses inside a word-aligned memory, which cost 3 and `30 + 6` per word.
`fx_mstore_grow` is a store that may expand the memory: with the expansion charge `Δ` in the gas, `(G + Δ) + (K + 3)`,
it leaves `G + K`.
-/

namespace LsfEvm

open Jaune Blanc Blanc.Lift Blanc.Lift.LeanSphincsFVerifier

/-- The fork has the two opcode families the code uses beyond Frontier's: `PUSH0` (Shanghai) and the shifts
(Constantinople). -/
structure Ready (sevm : Sevm) : Prop where
  push0 : sevm.benvStat.rules.op.push0 = true
  shifts : sevm.benvStat.rules.op.shifts = true

section Steps

variable {fs : List SFunc} {sevm : Sevm} {C : List Nat} {b : Devm} {f : SFunc} {r : Seg}
  {S : List B256} {M : Mem} {G : Nat}

theorem rxc_mul {x y v : B256} (hv : x * y = v) (hroom : S.length < 1024)
    (k : SFunc.RunExactCut fs sevm C (St b (v :: S) M G) f r) :
    SFunc.RunExactCut fs sevm C (St b (x :: y :: S) M (G + 5)) (.next (.reg .mul) f) r :=
  rxc_binary (fn := (· * ·)) (c := gLow) (by rintro ⟨⟩) (fun _ => rfl) hv hroom k

theorem rxc_mod {x y v : B256} (hv : x % y = v) (hroom : S.length < 1024)
    (k : SFunc.RunExactCut fs sevm C (St b (v :: S) M G) f r) :
    SFunc.RunExactCut fs sevm C (St b (x :: y :: S) M (G + 5)) (.next (.reg .mod) f) r :=
  rxc_binary (fn := (· % ·)) (c := gLow) (by rintro ⟨⟩) (fun _ => rfl) hv hroom k

theorem rxc_shr {x y v : B256} (hv : y >>> x.toNat = v)
    (h_shifts : sevm.benvStat.rules.op.shifts = true) (hroom : S.length < 1024)
    (k : SFunc.RunExactCut fs sevm C (St b (v :: S) M G) f r) :
    SFunc.RunExactCut fs sevm C (St b (x :: y :: S) M (G + 3)) (.next (.reg .shr) f) r :=
  rxc_binary (fn := fun x y => y >>> x.toNat) (c := gVerylow) (by rintro ⟨⟩)
    (fun _ => by simp only [Rinst.runCore, h_shifts, ↓reduceIte]) hv hroom k

theorem rxc_byte {x y v : B256} (hv : (List.getD y.toBytes x.toNat 0).toB256 = v) (hroom : S.length < 1024)
    (k : SFunc.RunExactCut fs sevm C (St b (v :: S) M G) f r) :
    SFunc.RunExactCut fs sevm C (St b (x :: y :: S) M (G + 3)) (.next (.reg .byte) f) r :=
  rxc_binary (fn := fun x y => (List.getD y.toBytes x.toNat 0).toB256) (c := gVerylow) (by rintro ⟨⟩)
    (fun _ => rfl) hv hroom k

theorem rxc_calldatasize (hroom : S.length < 1024)
    (k : SFunc.RunExactCut fs sevm C (St b (sevm.data.length.toB256 :: S) M G) f r) :
    SFunc.RunExactCut fs sevm C (St b S M (G + 2)) (.next (.reg .calldatasize) f) r :=
  .next (Ninst.runCompiled_pushItem (devm := St b S M (G + 2)) (G := G) (cost := gBase)
    (by rintro ⟨⟩) rfl rfl hroom) k

theorem rxc_keccak {i sz v : B256} {c : Nat}
    (hc : gKeccak256 + gasKeccak256Word * ceilDiv sz.toNat 32
      + (St b (i :: sz :: S) M (G + c)).extCost [⟨i.toNat, sz.toNat⟩] = c)
    (hv : Bytes.keccak (M.read i.toNat sz.toNat).1 = v) (hM : (M.read i.toNat sz.toNat).2 = M)
    (hroom : S.length < 1024)
    (k : SFunc.RunExactCut fs sevm C (St b (v :: S) M G) f r) :
    SFunc.RunExactCut fs sevm C (St b (i :: sz :: S) M (G + c)) (.next (.reg .keccak256) f) r :=
  .next (Ninst.runCompiled_keccak256_of (devm := St b (i :: sz :: S) M (G + c)) (G := G) rfl hc
    hv hM rfl hroom) k

/-- `MSTORE` inside a word-aligned memory: 3 gas, the size unchanged. -/
theorem fx_mstore {i v : B256} {i' n : Nat} (hi : i.toNat = i') (hs : M.size = n) (hn : n % 32 = 0)
    (hin : i' + 32 ≤ n) (k : SFunc.RunExactCut fs sevm C (St b S (M.write i' v.toBytes) G) f r) :
    SFunc.RunExactCut fs sevm C (St b (i :: v :: S) M (G + 3)) (.next (.reg .mstore) f) r :=
  rxc_mstore (c := 3) (by rw [hi]; exact charge_covered hs hn hin) (by rw [hi]) k

/-- `MSTORE` that may expand the memory: 3 gas and the expansion charge `Δ`. -/
theorem fx_mstore_grow {i v : B256} {i' n Δ K : Nat} (hi : i.toNat = i') (hs : M.size = n)
    (hΔ : calculateMemoryGasCost (memExtSize n i' 32) - calculateMemoryGasCost n = Δ)
    (k : SFunc.RunExactCut fs sevm C (St b S (M.write i' v.toBytes) (G + K)) f r) :
    SFunc.RunExactCut fs sevm C (St b (i :: v :: S) M ((G + Δ) + (K + 3))) (.next (.reg .mstore) f) r := by
  rw [show (G + Δ) + (K + 3) = (G + K) + (3 + Δ) by omega]
  exact rxc_mstore (by rw [hi, St.extCost_eq hs, hΔ]; rfl) (by rw [hi]) k

/-- `KECCAK256` of a window inside a word-aligned memory: `30 + 6` per word. -/
theorem fx_keccak {i sz : B256} {i' sz' n c : Nat} (hi : i.toNat = i') (hsz : sz.toNat = sz') (hs : M.size = n)
    (hn : n % 32 = 0) (hin : i' + sz' ≤ n) (hc : 30 + 6 * ceilDiv sz' 32 = c) (hroom : S.length < 1024)
    (k : SFunc.RunExactCut fs sevm C (St b (Bytes.keccak (M.read i' sz').1 :: S) M G) f r) :
    SFunc.RunExactCut fs sevm C (St b (i :: sz :: S) M (G + c)) (.next (.reg .keccak256) f) r :=
  rxc_keccak (by rw [hi, hsz, St.extCost_eq hs, memExtSize_of_le hn hin, Nat.sub_self, Nat.add_zero]; exact hc)
    (by rw [hi, hsz]) (by rw [hi, hsz]; exact Mem.read_snd_eq_self (by rw [hs]; exact memExtSize_of_le hn hin))
    hroom k

theorem rxc_swap2 {x a c y : B256} (k : SFunc.RunExactCut fs sevm C (St b (y :: a :: c :: x :: S) M G) f r) :
    SFunc.RunExactCut fs sevm C (St b (x :: a :: c :: y :: S) M (G + 3)) (.next (.reg (.swap 2)) f) r :=
  rxc_swap rfl k

theorem rxc_swap3 {x a c e y : B256}
    (k : SFunc.RunExactCut fs sevm C (St b (y :: a :: c :: e :: x :: S) M G) f r) :
    SFunc.RunExactCut fs sevm C (St b (x :: a :: c :: e :: y :: S) M (G + 3)) (.next (.reg (.swap 3)) f) r :=
  rxc_swap rfl k

theorem rxc_swap4 {x a c e h y : B256}
    (k : SFunc.RunExactCut fs sevm C (St b (y :: a :: c :: e :: h :: x :: S) M G) f r) :
    SFunc.RunExactCut fs sevm C (St b (x :: a :: c :: e :: h :: y :: S) M (G + 3)) (.next (.reg (.swap 4)) f) r :=
  rxc_swap rfl k

theorem rxc_swap5 {x a c e h j y : B256}
    (k : SFunc.RunExactCut fs sevm C (St b (y :: a :: c :: e :: h :: j :: x :: S) M G) f r) :
    SFunc.RunExactCut fs sevm C (St b (x :: a :: c :: e :: h :: j :: y :: S) M (G + 3)) (.next (.reg (.swap 5)) f) r :=
  rxc_swap rfl k

theorem St_congr {b : Devm} {S S' : List B256} {M M' : Mem} {G G' : Nat} (hS : S = S') (hM : M = M') (hG : G = G') :
    St b S M G = St b S' M' G' := by
  subst hS hM hG
  rfl

/-- A walk from `d0` to `d`, followed by a run from `d` that ends as `R` says. -/
theorem ex_prefix {d0 d : Devm} {t0 t : SFunc} {R : Seg → Prop}
    (pre : ∀ r, SFunc.RunExactCut fs sevm C d t r → SFunc.RunExactCut fs sevm C d0 t0 r)
    (h : ∃ r, SFunc.RunExactCut fs sevm C d t r ∧ R r) : ∃ r, SFunc.RunExactCut fs sevm C d0 t0 r ∧ R r := by
  obtain ⟨r, k, hr⟩ := h
  exact ⟨r, pre r k, hr⟩

/-- A walk from `d0` to `d`, followed by a run from `d` that stops at cut `j` in a state `Q` holds of. -/
theorem ex_at {d0 d : Devm} {t0 t : SFunc} {j : Nat} {Q : Devm → Prop}
    (pre : ∀ r, SFunc.RunExactCut fs sevm C d t r → SFunc.RunExactCut fs sevm C d0 t0 r)
    (h : ∃ d', SFunc.RunExactCut fs sevm C d t (.at j d') ∧ Q d') :
    ∃ d', SFunc.RunExactCut fs sevm C d0 t0 (.at j d') ∧ Q d' := by
  obtain ⟨d', k, hq⟩ := h
  exact ⟨d', pre _ k, hq⟩

/-- A run from a state equal to the one given. -/
theorem rxc_congr {d d' : Devm} {t : SFunc} (h : d = d') (k : SFunc.RunExactCut fs sevm C d' t r) :
    SFunc.RunExactCut fs sevm C d t r := h ▸ k

end Steps

/-- One straight-line forward step under a cut. -/
macro "cstep" : tactic => `(tactic| first
  | refine rxc_dest ?_
  | refine rxc_push rfl (by wroom) ?_
  | refine rxc_push0 (by assumption) (by wroom) ?_
  | refine rxc_dup rfl (by wroom) ?_
  | refine rxc_swap0 ?_
  | refine rxc_swap1 ?_
  | refine rxc_swap2 ?_
  | refine rxc_swap3 ?_
  | refine rxc_swap4 ?_
  | refine rxc_swap5 ?_
  | refine rxc_pop ?_
  | refine rxc_add (by wroom) ?_
  | refine rxc_sub' rfl (by wroom) ?_
  | refine rxc_mul rfl (by wroom) ?_
  | refine rxc_div rfl (by wroom) ?_
  | refine rxc_mod rfl (by wroom) ?_
  | refine rxc_lt rfl (by wroom) ?_
  | refine rxc_eq rfl (by wroom) ?_
  | refine rxc_iszero rfl (by wroom) ?_
  | refine rxc_and rfl (by wroom) ?_
  | refine rxc_byte rfl (by wroom) ?_
  | refine rxc_shl rfl (by assumption) (by wroom) ?_
  | refine rxc_shr rfl (by assumption) (by wroom) ?_
  | refine rxc_calldataload (by wroom) ?_
  | refine rxc_calldatasize (by wroom) ?_
  | refine rxc_callvalue (by wroom) ?_)

/-- Straight-line forward steps under a cut, up to the first one `cstep` does not take (or `n` of them). -/
syntax "cwalk" (ppSpace num)? : tactic
macro_rules
  | `(tactic| cwalk) => `(tactic| repeat cstep)
  | `(tactic| cwalk $n) => `(tactic| iterate $n cstep)

/-- A word written inside a word-aligned memory keeps its size. -/
theorem size_w {M : Mem} {n i : Nat} (hs : M.size = n) (hn : n % 32 = 0) (hi : i + 32 ≤ n) (v : B256) :
    (M.write i v.toBytes).size = n := by
  rw [Mem.size_write_of_size hs hn (B256.length_toBytes v), memExtSize_of_le hn hi]

theorem slice_write_after_w (img : Bytes) (w : B256) {s len n : Nat} (h : n + 32 ≤ s) :
    (Bytes.writeAt img n w.toBytes).sliceD s len 0 = img.sliceD s len 0 :=
  Bytes.sliceD_writeAt_after img _ s len n (by rw [B256.length_toBytes]; exact h)

theorem slice_write_before_w (img : Bytes) (w : B256) {s len n : Nat} (h : s + len ≤ n) :
    (Bytes.writeAt img n w.toBytes).sliceD s len 0 = img.sliceD s len 0 :=
  Bytes.sliceD_writeAt_before img _ s len n h

/-- Memory gas is monotone in the size. -/
theorem mg_mono {a b : Nat} (h : a ≤ b) : calculateMemoryGasCost a ≤ calculateMemoryGasCost b := by
  unfold calculateMemoryGasCost ceilDiv
  have h1 : a / 32 + (if a % 32 = 0 then 0 else 1) ≤ b / 32 + (if b % 32 = 0 then 0 else 1) := by
    split_ifs <;> omega
  generalize a / 32 + (if a % 32 = 0 then 0 else 1) = x at h1
  generalize b / 32 + (if b % 32 = 0 then 0 else 1) = y at h1
  have h2 : x ^ 2 ≤ y ^ 2 := Nat.pow_le_pow_left h1 2
  have h3 : x ^ 2 / 512 ≤ y ^ 2 / 512 := Nat.div_le_div_right h2
  show gMemory * x + x ^ 2 / 512 ≤ gMemory * y + y ^ 2 / 512
  have : gMemory = 3 := rfl
  rw [this]
  omega

end LsfEvm
