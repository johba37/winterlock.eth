import OwnerEvm.Live
import OwnerEvm.SetSlot

/-!
# A correctly signed `setSlot` call succeeds

`setSlot_succeeds`, liveness for `setSlot(slot, wasVerifier, wasKey, verifier, key, signature)`: a call of
`AdminOwner`'s runtime that passes the code's checks on its arguments and whose admin key's verifier, given the
operation's digest under the next number and the call's signature, answers the word 1 within `V` gas, succeeds when
it has `100,000 + copyCost 320 320 L + V + V / 63` gas or more, `L` the signature's length (`copyCost` is what
copying it costs): every execution of it ends in the same successful result, whether the slot holds the key the call
expects or not. With `setSlot_refines` that result is the model's step.

The verifier is an assumption (`AdminRuns`, in the form `Runs` takes, for a message with no value); deriving it from
the verifier's own liveness theorem is not done (issue #48). The
admin verifier's code must not be a delegation designator and its address not a precompile; the call must not be
static, must carry no value, and must leave the call depth room for one more call.

The run is built forward (`Fwd`, `FwdCall`) as `Halts`, and lifted to the EVM semantics by Blanc's exact-gas lifter
with the certificate's jump destinations checked (`Jumps`).
-/

namespace OwnerEvm

open Jaune Blanc Blanc.Lift Blanc.Lift.AdminOwner

/-- A `JUMPI` either way: the run halts if it halts from both sides. -/
theorem Halts.branch {fs : List SFunc} {sevm : Sevm} {b : Devm} {S : List B256} {M : Mem} {G : Nat}
    {d w : B256} {f g : SFunc} (hf : w = 0 → Halts fs sevm (St b S M G) f)
    (hg : w ≠ 0 → Halts fs sevm (St b S M G) g) :
    Halts fs sevm (St b (d :: w :: S) M (G + 10)) (.branch f g) := by
  by_cases hw : w = 0
  · obtain ⟨p, hp⟩ := hf hw
    exact ⟨p, rx_bz hw hp⟩
  · obtain ⟨p, hp⟩ := hg hw
    exact ⟨p, rx_bs hw hp⟩

set_option maxHeartbeats 3000000 in
/-- The lifted program, from the start of a `setSlot` call that passes the checks, halts. -/
theorem setSlot_halts {sevm : Sevm} {b : Devm} {G V : Nat} (hfork : CoveredFork sevm.benvStat.fork)
    (hv : sevm.value = 0) (hstatic : sevm.isStatic = false) (hdepth : sevm.depth ≠ 0)
    (hsel : selector sevm = 0x8acdb3b6) (hs : 1 ≤ cdw sevm 4 ∧ cdw sevm 4 ≤ 3)
    (hwempty : cdw sevm 68 = 0 → cdw sevm 36 % 2 ^ 160 = 0)
    (hempty : cdw sevm 132 = 0 → cdw sevm 100 % 2 ^ 160 = 0)
    (hnum : sto b sevm.currentTarget 0 % 2 ^ 24 + 1 < 2 ^ 24)
    (hplain : getDelegatedCodeAddress (b.state.getCode (Nat.toB256 (sto b sevm.currentTarget 0 / 2 ^ 96)).toAdr) = none)
    (hpre : sevm.benvStat.rules.isPrecomp (Nat.toB256 (sto b sevm.currentTarget 0 / 2 ^ 96)).toAdr = false)
    (hrun : AdminRuns sevm b (setOp sevm) (argBytes sevm 164) V)
    (hG : 100000 + copyCost 320 320 (argLen sevm 164) + V + V / 63 ≤ G) (hGmax : G < 2 ^ 256) :
    Halts prog sevm (St b [] Mem.empty G) t_0000_c0 := by
  have h_push0 := hfork.rules_push0
  have h_shifts := hfork.rules_shifts
  have h4 := cdw_lt sevm 4
  have h68 := cdw_lt sevm 68
  have h132 := cdw_lt sevm 132
  unfold selector at hsel
  refine Halts.split 1000 (by omega) fun G1 hG1 => ?_
  unfold t_0000_c0
  hwalk
  hby rx_mstoreN (n := 0) (c := 12) rfl rfl (by decide) rfl
  hwalk
  rw [hv]
  hby rx_branch_succ (by decide)
  unfold t_000f_c0
  hwalk
  hby rx_bz (by onorm; omega)
  unfold t_0022_c0
  hwalk
  hby rx_bs (by onorm; omega)
  unfold t_0052_c0
  hwalk
  hby rx_bs (by onorm; split <;> omega)
  unfold t_007c_c0
  hwalk
  hby rx_bs (by onorm; split <;> omega)
  unfold t_00a7_c0
  hwalk
  refine Halts.sload hfork (by omega) (by wroom) fun _ _ _ => ?_
  hpay 1000
  hwalk
  hby rx_bs (by onorm; omega)
  unfold t_00c1_c0
  hwalk
  hby rx_mstoreN (n := 96) (c := 3) rfl (by msz) (by decide) rfl
  hwalk
  hby rx_mstoreN (n := 96) (c := 3) rfl (by msz) (by decide) rfl
  hwalk
  hby rx_mstoreN (n := 96) (c := 3) rfl (by msz) (by decide) rfl
  hwalk
  hby rx_mstoreN (n := 96) (c := 6) rfl (by msz) (by decide) rfl
  hwalk
  hby rx_mstoreN (n := 128) (c := 6) rfl (by msz) (by decide) rfl
  hwalk
  hby rx_mstoreN (n := 160) (c := 6) rfl (by msz) (by decide) rfl
  hwalk
  hby rx_mstoreN (n := 192) (c := 6) rfl (by msz) (by decide) rfl
  hwalk
  hby rx_mstoreN (n := 224) (c := 6) rfl (by msz) (by decide) rfl
  hwalk
  hby rx_keccakN (n := 256) (c := 78) rfl rfl (by msz) (by decide) (by decide) (by decide) rfl (by wroom)
  hwalk
  hby rx_mstoreN (n := 256) (c := 9) rfl (by msz) (by decide) rfl
  hwalk
  refine Halts.sload hfork (by omega) (by wroom) fun _ _ _ => ?_
  hpay 1000
  hwalk
  hby rx_mstoreN (n := 320) (c := 3) rfl (by msz) (by decide) rfl
  hwalk
  onorm
  generalize hLd : cdw sevm ((cdw sevm 164 + 4) %
    115792089237316195423570985008687907853269984665640564039457584007913129639936) % 4294967296 = L
  have hLs : argLen sevm 164 = L := by rw [← hLd]; rfl
  rw [hLs] at hG
  have hL : L < 2 ^ 32 := hLd ▸ Nat.mod_lt _ (by norm_num)
  hpay copyCost 320 320 L
  hby rx_calldatacopy (c := copyCost 320 320 L) ?cc rfl
  case cc =>
    rw [St.extCost_eq (n := 320) (by msz)]
    simp only [OwnerEvm.toNat_toB256', Nat.mod_eq_of_lt (show L < 115792089237316195423570985008687907853269984665640564039457584007913129639936 by omega), Nat.reduceMod, Nat.reducePow]
    rfl
  hpay 1000
  hwalk
  onorm
  have hacc := accessCost_le (x := (Nat.toB256 (sto b sevm.currentTarget 0 / 2 ^ 96)).toAdr)
    (a := (afterSload sevm (afterSload sevm b (Nat.toB256 0)) (Nat.toB256 1)).accessedAddresses)
  simp only [gasColdAccountAccess, Nat.reducePow] at hacc hplain hpre
  refine Halts.staticcall_code (V := V) (n := memExtSize 320 320 L) (out := toU8 (be 32 1)) hfork hdepth (by wroom)
    ?hg ?hn ?h32 ?hin ?hout ?hplain ?hpre ?hrun ?hV ?hacc ?k
  case hg =>
    rw [OwnerEvm.toNat_toB256']
    exact Nat.mod_eq_of_lt (by omega)
  case hn =>
    rw [Mem.size_write_of_size (n := 320) (len := L) (by msz) (by decide) (by simp only [sliceD_length])]
  case h32 => exact memExtSize_32 (by decide) _ _
  case hin =>
    simp only [OwnerEvm.toNat_toB256', Nat.reducePow, Nat.reduceMod, Nat.mod_eq_of_lt (show L + 64 < 115792089237316195423570985008687907853269984665640564039457584007913129639936 by omega)]
    rcases memExtSize_ge 320 320 L with h | h
    · omega
    · subst h; decide
  case hout =>
    simp only [OwnerEvm.toNat_toB256', Nat.reducePow, Nat.reduceMod]
    have := memExtSize_le (n := 320) (by decide) 320 L
    omega
  case hplain =>
    have e : ∀ (x : Devm) k a, (afterSload sevm x k).state.getCode a = x.state.getCode a :=
      fun x k a => afterSload_getCode sevm x k a
    rw [e, e]
    exact hplain
  case hpre => exact hpre
  case hV =>
    unfold except64th
    omega
  case hacc => omega
  case hrun =>
    simp only [OwnerEvm.toNat_toB256', Nat.reducePow, Nat.reduceMod, Nat.mod_eq_of_lt (show L + 64 < 115792089237316195423570985008687907853269984665640564039457584007913129639936 by omega)]
    mem_simp_kds
    have e : ∀ (x : Devm) k a, (afterSload sevm x k).state.getCode a = x.state.getCode a :=
      fun x k a => afterSload_getCode sevm x k a
    have hwemp : cdw sevm 68 = 0 → cdw sevm 36 % 1461501637330902918203684832716283019655932542976 = 0 := hwempty
    have hemp : cdw sevm 132 = 0 → cdw sevm 100 % 1461501637330902918203684832716283019655932542976 = 0 := hempty
    rw [e, e, show (Mem.empty.read 256 0).1 = [] from rfl, List.append_nil,
      digest_set_code _ _ _ _ _ _ _ hs hwemp hemp, ← hLs]
    unfold AdminRuns KeyRuns VerifierRuns at hrun
    rw [setOp_eq hs] at hrun
    simp only [Nat.reducePow] at hrun
    exact hrun
  case k =>
    intro d hpost hgas _
    have hrd := hpost.returnData
    have hd : 92000 ≤ d.gasLeft := by clear hplain hpre hpost hrd; omega
    hpay 1000
    hwalk
    hby rx_bs (by decide)
    unfold t_013f_c0
    hwalk
    hby rx_bs (by rw [hrd]; decide)
    unfold t_014d_c0
    hwalk
    have hLe := memExtSize_le (n := 320) (by decide) 320 L
    have hL32 := memExtSize_32 (n := 320) (by decide) 320 L
    have hLge := memExtSize_ge 320 320 L
    refine Halts.withMem (P := fun M' => M'.size = memExtSize 320 320 L ∧ Mem.Wf M' ∧
      Bytes.toB256 (M'.read 0 32).1 = 1) ⟨?msz, ?mwf, ?mone⟩ fun M' ⟨hMs, hMwf, hM1⟩ => ?_
    case msz =>
      rw [Mem.size_write_of_size (n := memExtSize 320 320 L) (len := 32) ?e hL32
        (by simp only [List.length_take, toU8_length, be_length]; rfl)]
      · exact memExtSize_of_le hL32 (by simp only [OwnerEvm.toNat_toB256', Nat.reducePow, Nat.reduceMod]; omega)
      case e =>
        show memExtsSize _ _ = _
        rw [Mem.size_write_of_size (n := 320) (len := L) (by msz) (by decide) (by simp only [sliceD_length])]
        simp only [OwnerEvm.toNat_toB256', Nat.reducePow, Nat.reduceMod,
          Nat.mod_eq_of_lt (show L + 64 < 115792089237316195423570985008687907853269984665640564039457584007913129639936 by omega)]
        refine memExtsSize_two hL32 ?_ (by omega)
        rcases hLge with h | h
        · omega
        · subst h; decide
    case mwf => mem_disch
    case mone =>
      simp only [OwnerEvm.toNat_toB256', Nat.reducePow, Nat.reduceMod]
      rw [List.take_of_length_le (by simp only [toU8_length, be_length]; omega)]
      mem_simp
      rfl
    clear hLge hrd hpost hgas
    hby rx_mloadN (n := memExtSize 320 320 L) (i' := 0) rfl hMs hL32 (by omega) hM1 (by wroom)
    hwalk
    hby rx_bs (by decide)
    unfold t_015a_c0
    hwalk
    refine Halts.sstore hfork hstatic (by omega) fun _ _ _ => ?_
    hpay 1000
    hwalk
    refine Halts.sload hfork (by omega) (by wroom) fun _ _ _ => ?_
    hpay 1000
    hwalk
    refine Halts.sload hfork (by omega) (by wroom) fun _ _ _ => ?_
    hpay 1000
    hwalk
    refine Halts.branch (fun _ => ?_) (fun _ => ?_)
    · -- the slot holds something else: the event, and stop
      unfold t_018c_c0
      hwalk
      refine Halts.mstoreIn (i' := 0) rfl hMs hL32 (by omega) fun M2 hM2 => ?_
      hwalk
      refine Halts.mstoreIn (i' := 32) rfl hM2 hL32 (by omega) fun M3 hM3 => ?_
      hwalk
      hpay 2012
      hby rx_log3In (i' := 0) (sz' := 64) (c := 2012) hstatic rfl rfl hM3 hL32 (by omega) rfl
      exact Halts.stop
    · -- the slot holds the expected key: its two words, the event, and stop
      unfold t_01bb_c0
      hwalk
      refine Halts.sstore hfork hstatic (by omega) fun _ _ _ => ?_
      hpay 1000
      hwalk
      refine Halts.sstore hfork hstatic (by omega) fun _ _ _ => ?_
      hpay 1000
      hwalk
      refine Halts.mstoreIn (i' := 0) rfl hMs hL32 (by omega) fun M2 hM2 => ?_
      hwalk
      refine Halts.mstoreIn (i' := 32) rfl hM2 hL32 (by omega) fun M3 hM3 => ?_
      hwalk
      hpay 2012
      hby rx_log3In (i' := 0) (sz' := 64) (c := 2012) hstatic rfl rfl hM3 hL32 (by omega) rfl
      exact Halts.stop

/-- **A correctly signed `setSlot` call succeeds**, and every execution of it ends in that one result. -/
theorem setSlot_succeeds {sevm : Sevm} {pre : Devm} {V : Nat} (image : sevm.code = code)
    (fresh : Exec.FreshEntry sevm pre) (fork : CoveredFork sevm.benvStat.fork)
    (hv : sevm.value = 0) (hstatic : sevm.isStatic = false) (hdepth : sevm.depth ≠ 0)
    (hsel : selector sevm = 0x8acdb3b6) (hs : 1 ≤ cdw sevm 4 ∧ cdw sevm 4 ≤ 3)
    (hwempty : cdw sevm 68 = 0 → cdw sevm 36 % 2 ^ 160 = 0)
    (hempty : cdw sevm 132 = 0 → cdw sevm 100 % 2 ^ 160 = 0)
    (hnum : sto pre sevm.currentTarget 0 % 2 ^ 24 + 1 < 2 ^ 24)
    (hplain : getDelegatedCodeAddress
      (pre.state.getCode (Nat.toB256 (sto pre sevm.currentTarget 0 / 2 ^ 96)).toAdr) = none)
    (hpre : sevm.benvStat.rules.isPrecomp (Nat.toB256 (sto pre sevm.currentTarget 0 / 2 ^ 96)).toAdr = false)
    (hrun : AdminRuns sevm pre (setOp sevm) (argBytes sevm 164) V)
    (hG : 100000 + copyCost 320 320 (argLen sevm 164) + V + V / 63 ≤ pre.gasLeft) (hGmax : pre.gasLeft < 2 ^ 256) :
    ∃ post, Nonempty (Exec 0 sevm pre (.ok post)) ∧ ∀ out, Exec 0 sevm pre out → out = .ok post := by
  obtain ⟨p, hp⟩ := setSlot_halts fork hv hstatic hdepth hsel hs hwempty hempty hnum hplain hpre hrun hG hGmax
  rw [← St.self fresh.1 fresh.2] at hp
  obtain ⟨ex⟩ := lift_exact cert_check jumps_ok image fork.shanghaiOnwards ⟨t_0000_c0, rfl, hp⟩
  exact ⟨p, ⟨ex⟩, fun _ e => Exec.result_unique e ex⟩

end OwnerEvm
