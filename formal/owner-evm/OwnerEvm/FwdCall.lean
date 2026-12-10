import OwnerEvm.Fwd
import OwnerEvm.Steps

/-!
# The owner's STATICCALL, forward

Every call the owner makes has the same shape: `staticcall(gas(), t, ii, is, oi, os)` with both windows inside the
memory it already has, to an account whose code is not a delegation designator and whose address is not a
precompile. `rx_staticcall_code` takes such a call forward when the callee's code, run on the message the call
builds, succeeds with output `out` and uses exactly `V` gas: the run goes on with flag 1, `out` written to the output
window and kept as the return data, every storage word and every account's code (where there is code) as it was, and
the gas less the access charge and `V`.

The callee's behaviour is the premise `hrun`, stated for every message with the callee's code, the call's input as
its calldata, the call's rules, no value and enough gas. A STATICCALL's message carries no value. The one-time
verifier refuses a call that carries some (`WotsEvm.checks`), and the key verifier's liveness theorem covers only calls
without (`LsfEvm.succeeds`): asked of every message, value or not, `Runs` could not be met by either.
-/

namespace OwnerEvm

open Jaune Blanc Blanc.Lift

/-- An account whose code is not a delegation designator is called with its own code, at no delegation charge. -/
theorem accessDelegation_plain {d : Devm} {a : Adr} (h : getDelegatedCodeAddress (d.state.getCode a) = none) :
    accessDelegation d a = ⟨false, a, d.state.getCode a, 0, d⟩ := by
  unfold accessDelegation
  simp only [h]

/-- A callee whose code, run on any message with calldata `input`, the call's rules, no value and at least `V` gas,
succeeds with output `out` and leaves exactly the gas above `V`. -/
def Runs (sevm : Sevm) (code : ByteArray) (input out : Bytes) (V : Nat) : Prop :=
  ∀ msg : Msg, msg.code = code → msg.data = input → msg.benv.stat = sevm.benvStat → msg.value = 0 → V ≤ msg.gas →
    ∃ cpost, Nonempty (Exec 0 (initSevm msg) (initDevm msg) (.ok cpost)) ∧ cpost.error = none ∧
      cpost.output = out ∧ cpost.gasLeft = msg.gas - V

theorem memExtsSize_two {n i s j t : Nat} (h32 : n % 32 = 0) (h1 : i + s ≤ n) (h2 : j + t ≤ n) :
    memExtsSize n [(i, s), (j, t)] = n := by
  simp only [memExtsSize, memExtSize_of_le h32 h1, memExtSize_of_le h32 h2]

variable {fs : List SFunc} {sevm : Sevm} {b : Devm} {f : SFunc} {o : Outcome} {S : List B256} {M : Mem}

set_option maxHeartbeats 1000000 in
/-- **The owner's STATICCALL, forward**, as the state it leaves: flag 1, `out` written to the output window and kept
as the return data, every storage word as it was, and the gas less the access charge and `V`. `G` is the gas at
the call, which GAS just pushed as `g`. -/
theorem staticcall_code_post {g t ii is oi os : B256} {G n V : Nat} {out : Bytes}
    (hfork : CoveredFork sevm.benvStat.fork) (hdepth : sevm.depth ≠ 0) (hroom : S.length < 1024)
    (hg : g.toNat = G) (hn : M.size = n) (h32 : n % 32 = 0) (hin : ii.toNat + is.toNat ≤ n)
    (hout : oi.toNat + os.toNat ≤ n)
    (hplain : getDelegatedCodeAddress (b.state.getCode t.toAdr) = none)
    (hpre : sevm.benvStat.rules.isPrecomp t.toAdr = false)
    (hrun : Runs sevm (b.state.getCode t.toAdr) (M.read ii.toNat is.toNat).1 out V)
    (hV : V ≤ except64th (G - accessCost t.toAdr b.accessedAddresses))
    (hacc : accessCost t.toAdr b.accessedAddresses ≤ G) :
    ∃ d, Ninst.RunCompiled sevm (St b (g :: t :: ii :: is :: oi :: os :: S) M G) (.exec .staticcall) d ∧
      StaticCallPost b d S M ii is oi os 1 out ∧ d.gasLeft = G - accessCost t.toAdr b.accessedAddresses - V ∧
      ∀ a, (b.getCode a).toList ≠ [] → d.getCode a = b.getCode a := by
  let D := St b (g :: t :: ii :: is :: oi :: os :: S) M G
  let acc := accessCost t.toAdr b.accessedAddresses
  let mcs := except64th (G - acc)
  let d0 := addAccessedAddress (D.setMach ⟨S, D.memory, D.gasLeft, D.stateGas⟩) t.toAdr
  have hcode : d0.state.getCode t.toAdr = b.state.getCode t.toAdr := rfl
  have hsplit : calculateMsgCallGas 0 g.toNat d0.gasLeft 0 acc = ⟨mcs + acc, mcs⟩ := by
    have h64 : except64th (G - acc) ≤ G - acc := Nat.sub_le _ _
    show calculateMsgCallGas 0 g.toNat G 0 acc = _
    unfold calculateMsgCallGas
    rw [hg, ite_eq_right_iff.mpr (fun h => absurd h (by omega)), Nat.sub_zero, Nat.min_eq_right (by omega)]
    rfl
  have hext : (D.setMach ⟨S, D.memory, D.gasLeft, D.stateGas⟩).extCost
      [⟨ii.toNat, is.toNat⟩, ⟨oi.toNat, os.toNat⟩] = 0 := by
    simp only [Devm.extCost, Devm.memory_setMach]
    show calculateMemoryGasCost (memExtsSize M.size _) - calculateMemoryGasCost M.size = 0
    rw [hn, memExtsSize_two h32 hin hout, Nat.sub_self]
  obtain ⟨cpost, hex, herr, hcout, hcgas⟩ := hrun
    (staticMsg sevm d0 (mcs + acc) 0 mcs t ii is oi os t.toAdr (d0.state.getCode t.toAdr) false) hcode rfl rfl rfl
    (by show V ≤ mcs; exact hV)
  have hstep := staticcall_child (sevm := sevm) (devm := D) (hfork.callEra false) rfl hext
    (accessDelegation_plain hplain) (by show acc + 0 = acc; rfl) hsplit
    (by show mcs + acc + 0 ≤ G; have : except64th (G - acc) ≤ G - acc := Nat.sub_le _ _; omega)
    hdepth hpre hroom hex herr
  refine ⟨_, hstep, ?_, ?_, ?_⟩
  · obtain ⟨xl, hf, hr⟩ := hstep
    obtain ⟨flag, out', hpost, -⟩ := ri_staticcall hfork ⟨xl, hf, 0, hr 0⟩
    have h1 : flag = 1 := by
      have : (1 : B256) :: S = flag :: S := hpost.stack
      exact (List.cons.inj this).1.symm
    have h2 : out' = out := by
      have : cpost.output = out' := hpost.returnData
      rw [← this, hcout]
    subst h1 h2
    exact hpost
  · rw [show d0.gasLeft = G from rfl] at hsplit
    show (G - (mcs + acc + 0)) + cpost.gasLeft = G - acc - V
    rw [hcgas]
    show G - (except64th (G - accessCost t.toAdr b.accessedAddresses) + accessCost t.toAdr b.accessedAddresses + 0) +
      (except64th (G - accessCost t.toAdr b.accessedAddresses) - V) = G - accessCost t.toAdr b.accessedAddresses - V
    have : except64th (G - accessCost t.toAdr b.accessedAddresses) ≤ G - accessCost t.toAdr b.accessedAddresses :=
      Nat.sub_le _ _
    omega
  · obtain ⟨xl, hf, hr⟩ := hstep
    exact staticcall_code ⟨xl, hf, 0, hr 0⟩

/-- A STATICCALL whose post state is known goes on from it. -/
theorem rx_staticcall_at {g t ii is oi os : B256} {G : Nat} {out : Bytes} {d : Devm}
    (hfork : CoveredFork sevm.benvStat.fork)
    (hc : Ninst.RunCompiled sevm (St b (g :: t :: ii :: is :: oi :: os :: S) M G) (.exec .staticcall) d)
    (hp : StaticCallPost b d S M ii is oi os 1 out)
    (k : SFunc.RunExact fs sevm (St d (1 :: S)
      ((M.extends [(ii.toNat, is.toNat), (oi.toNat, os.toNat)]).write oi.toNat (out.take os.toNat)) d.gasLeft) f o) :
    SFunc.RunExact fs sevm (St b (g :: t :: ii :: is :: oi :: os :: S) M G) (.next (.exec .staticcall) f) o :=
  rx_staticcall hfork hc fun flag out' hpost _ => by
    have h1 : flag = 1 := (List.cons.inj (hpost.stack.symm.trans hp.stack)).1
    have h2 : out' = out := hpost.returnData.symm.trans hp.returnData
    subst h1 h2
    exact k

/-- **The owner's STATICCALL, forward**, for a run that goes on from whatever state the call leaves. -/
theorem rx_staticcall_code {g t ii is oi os : B256} {G n V : Nat} {out : Bytes}
    (hfork : CoveredFork sevm.benvStat.fork) (hdepth : sevm.depth ≠ 0) (hroom : S.length < 1024)
    (hg : g.toNat = G) (hn : M.size = n) (h32 : n % 32 = 0) (hin : ii.toNat + is.toNat ≤ n)
    (hout : oi.toNat + os.toNat ≤ n)
    (hplain : getDelegatedCodeAddress (b.state.getCode t.toAdr) = none)
    (hpre : sevm.benvStat.rules.isPrecomp t.toAdr = false)
    (hrun : Runs sevm (b.state.getCode t.toAdr) (M.read ii.toNat is.toNat).1 out V)
    (hV : V ≤ except64th (G - accessCost t.toAdr b.accessedAddresses))
    (hacc : accessCost t.toAdr b.accessedAddresses ≤ G)
    (k : ∀ d, StaticCallPost b d S M ii is oi os 1 out →
      d.gasLeft = G - accessCost t.toAdr b.accessedAddresses - V →
      SFunc.RunExact fs sevm (St d (1 :: S)
        ((M.extends [(ii.toNat, is.toNat), (oi.toNat, os.toNat)]).write oi.toNat (out.take os.toNat)) d.gasLeft) f o) :
    SFunc.RunExact fs sevm (St b (g :: t :: ii :: is :: oi :: os :: S) M G) (.next (.exec .staticcall) f) o :=
  let ⟨_, hc, hp, hgas, _⟩ :=
    staticcall_code_post hfork hdepth hroom hg hn h32 hin hout hplain hpre hrun hV hacc (S := S)
  rx_staticcall_at hfork hc hp (k _ hp hgas)

/-- **The owner's STATICCALL, forward**, for a run that halts from whatever state the call leaves. -/
theorem Halts.staticcall_code {g t ii is oi os : B256} {G n V : Nat} {out : Bytes}
    (hfork : CoveredFork sevm.benvStat.fork) (hdepth : sevm.depth ≠ 0) (hroom : S.length < 1024)
    (hg : g.toNat = G) (hn : M.size = n) (h32 : n % 32 = 0) (hin : ii.toNat + is.toNat ≤ n)
    (hout : oi.toNat + os.toNat ≤ n)
    (hplain : getDelegatedCodeAddress (b.state.getCode t.toAdr) = none)
    (hpre : sevm.benvStat.rules.isPrecomp t.toAdr = false)
    (hrun : Runs sevm (b.state.getCode t.toAdr) (M.read ii.toNat is.toNat).1 out V)
    (hV : V ≤ except64th (G - accessCost t.toAdr b.accessedAddresses))
    (hacc : accessCost t.toAdr b.accessedAddresses ≤ G)
    (k : ∀ d, StaticCallPost b d S M ii is oi os 1 out →
      d.gasLeft = G - accessCost t.toAdr b.accessedAddresses - V →
      (∀ a, (b.getCode a).toList ≠ [] → d.getCode a = b.getCode a) →
      Halts fs sevm (St d (1 :: S)
        ((M.extends [(ii.toNat, is.toNat), (oi.toNat, os.toNat)]).write oi.toNat (out.take os.toNat)) d.gasLeft) f) :
    Halts fs sevm (St b (g :: t :: ii :: is :: oi :: os :: S) M G) (.next (.exec .staticcall) f) :=
  let ⟨_, hc, hp, hgas, hcode⟩ :=
    staticcall_code_post hfork hdepth hroom hg hn h32 hin hout hplain hpre hrun hV hacc (S := S)
  let ⟨p, hk⟩ := k _ hp hgas hcode
  ⟨p, rx_staticcall_at hfork hc hp hk⟩

end OwnerEvm
