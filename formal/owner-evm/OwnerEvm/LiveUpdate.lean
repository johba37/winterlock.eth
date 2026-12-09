import OwnerEvm.Live
import OwnerEvm.Update

/-!
# A correctly signed `update` call succeeds

`update_succeeds`, liveness for `update(verifier, key, reset, signature, newSignature)`: a call of `AdminOwner`'s
runtime whose admin key's verifier, given the operation's digest under the next number and `signature`, answers the
word 1 within `V` gas, and whose new key is either the admin key itself (`SameKey`) or a key whose own verifier answers
1 to the same digest with `newSignature` within `V2` gas (`NewKeyRuns`), succeeds when it has
`200,000 + copyCost 256 256 L + V + V / 63 + copyCost (memExtSize 256 256 L) 256 L2 + V2 + V2 / 63` gas or more
(`L`, `L2` the two signatures' lengths; with the same key, `V2` may be 0): every execution of it ends in the same
successful result. With `update_refines` that result is the model's step.

As for `setSlot`: the verifiers are assumptions in the form `Runs` takes; the admin verifier's code must not be a
delegation designator and its address not a precompile; the call must not be static, must carry no value, and must
leave the call depth room for its calls. The figure is a sufficient amount, not the least.
-/

namespace OwnerEvm

open Jaune Blanc Blanc.Lift Blanc.Lift.AdminOwner

/-- The operation `update(verifier, key, reset, signature, newSignature)` asks for. -/
def updateOp (sevm : Sevm) : Owner.Op :=
  .update ⟨cdw sevm 4 % 2 ^ 160, cdw sevm 36⟩ (decide (¬cdw sevm 68 = 0))

/-- The new key is the admin key: no other verifier is asked. -/
def SameKey (sevm : Sevm) (pre : Devm) : Prop :=
  cdw sevm 4 % 2 ^ 160 = sto pre sevm.currentTarget 0 / 2 ^ 96 ∧ cdw sevm 36 = sto pre sevm.currentTarget 1

/-- The new key's verifier has code that is not a delegation designator, its address is not a precompile, and it
answers 1 to the operation's digest with `newSignature` within `V` gas. -/
def NewKeyRuns (sevm : Sevm) (pre : Devm) (V : Nat) : Prop :=
  (pre.getCode (Nat.toB256 (cdw sevm 4 % 2 ^ 160)).toAdr).toList ≠ [] ∧
    getDelegatedCodeAddress (pre.state.getCode (Nat.toB256 (cdw sevm 4 % 2 ^ 160)).toAdr) = none ∧
    sevm.benvStat.rules.isPrecomp (Nat.toB256 (cdw sevm 4 % 2 ^ 160)).toAdr = false ∧
    KeyRuns sevm pre (cdw sevm 4 % 2 ^ 160) (cdw sevm 36) (updateOp sevm) (argBytes sevm 132) V

set_option maxHeartbeats 1000000 in
/-- The end of `update`, from the jump both paths take (as `update_tail` in the safety proof): words 0 and 1 are
written, a reset clears words 2, 4 and 6, the log is emitted, and the run halts. -/
theorem update_tail_halts {sevm : Sevm} {b : Devm} {x0 x1 x2 num ak w96 ver : B256} {cnt reset key c4 : Nat}
    {S : List B256} {M : Mem} {n G : Nat} (hfork : CoveredFork sevm.benvStat.fork)
    (hstatic : sevm.isStatic = false) (hM : M.size = n) (h32 : n % 32 = 0) (h96 : 96 ≤ n)
    (hS : S.length ≤ 16) (hG : 130000 ≤ G) :
    Halts prog sevm (St b (x0 :: x1 :: x2 :: num :: Nat.toB256 cnt :: ak :: w96 :: Nat.toB256 reset ::
      Nat.toB256 key :: ver :: Nat.toB256 c4 :: S) M G) t_02cb_c1 := by
  have h_push0 := hfork.rules_push0
  have h_shifts := hfork.rules_shifts
  hpay 1000
  unfold t_02cb_c1
  hwalk
  refine Halts.sstore hfork hstatic (by omega) fun _ _ _ => ?_
  hpay 1000
  hwalk
  refine Halts.sstore hfork hstatic (by omega) fun _ _ _ => ?_
  hpay 1000
  hwalk
  by_cases hr : reset % 2 ^ 256 = 0
  all_goals simp only [Nat.reducePow] at hr
  · hby rx_branchTo_succ ?resetCond rfl
    case resetCond =>
      onorm
      simp only [hr]
    dsimp only
    unfold t_0312_c2
    hwalk
    refine Halts.mstoreIn (i' := 0) rfl hM h32 (by omega) fun M1 hM1 => ?_
    hwalk
    refine Halts.mstoreIn (i' := 32) rfl hM1 h32 (by omega) fun M2 hM2 => ?_
    hwalk
    refine Halts.mstoreIn (i' := 64) rfl hM2 h32 (by omega) fun M3 hM3 => ?_
    hwalk
    hpay 1893
    hby rx_log2In (i' := 0) (sz' := 96) (c := 1893) hstatic rfl rfl hM3 h32 (by omega) rfl
    exact Halts.stop
  · hby rx_btz ?zeroCond
    case zeroCond =>
      onorm
      exact hr
    unfold t_0306_c1
    hwalk
    refine Halts.sstore hfork hstatic (by omega) fun _ _ _ => ?_
    hpay 1000
    hwalk
    refine Halts.sstore hfork hstatic (by omega) fun _ _ _ => ?_
    hpay 1000
    hwalk
    refine Halts.sstore hfork hstatic (by omega) fun _ _ _ => ?_
    hpay 1000
    hwalk
    refine Halts.mstoreIn (i' := 0) rfl hM h32 (by omega) fun M1 hM1 => ?_
    hwalk
    refine Halts.mstoreIn (i' := 32) rfl hM1 h32 (by omega) fun M2 hM2 => ?_
    hwalk
    refine Halts.mstoreIn (i' := 64) rfl hM2 h32 (by omega) fun M3 hM3 => ?_
    hwalk
    hpay 1893
    hby rx_log2In (i' := 0) (sz' := 96) (c := 1893) hstatic rfl rfl hM3 h32 (by omega) rfl
    exact Halts.stop

set_option maxHeartbeats 2000000 in
/-- The lifted program, from the start of an `update` call that passes the checks, halts. -/
theorem update_halts {sevm : Sevm} {b : Devm} {G V V2 : Nat} (hfork : CoveredFork sevm.benvStat.fork)
    (hv : sevm.value = 0) (hstatic : sevm.isStatic = false) (hdepth : sevm.depth ≠ 0)
    (hsel : selector sevm = 0xa272d2cb) (hnum : sto b sevm.currentTarget 0 % 2 ^ 24 + 1 < 2 ^ 24)
    (hplain : getDelegatedCodeAddress (b.state.getCode (Nat.toB256 (sto b sevm.currentTarget 0 / 2 ^ 96)).toAdr) = none)
    (hpre : sevm.benvStat.rules.isPrecomp (Nat.toB256 (sto b sevm.currentTarget 0 / 2 ^ 96)).toAdr = false)
    (hrun : AdminRuns sevm b (updateOp sevm) (argBytes sevm 100) V)
    (hnew : SameKey sevm b ∨ NewKeyRuns sevm b V2)
    (hG : 200000 + copyCost 256 256 (argLen sevm 100) + V + V / 63 +
      copyCost (memExtSize 256 256 (argLen sevm 100)) 256 (argLen sevm 132) + V2 + V2 / 63 ≤ G)
    (hGmax : G < 2 ^ 256) :
    Halts prog sevm (St b [] Mem.empty G) t_0000_c0 := by
  have h_push0 := hfork.rules_push0
  have h_shifts := hfork.rules_shifts
  have h4 := cdw_lt sevm 4
  have h36 := cdw_lt sevm 36
  have h68 := cdw_lt sevm 68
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
  hby rx_bs (by onorm; omega)
  unfold t_0194_c0
  hwalk
  hby rx_bz (by onorm; omega)
  unfold t_01a0_c0
  hwalk
  refine Halts.sload hfork (by omega) (by wroom) fun _ _ _ => ?_
  hpay 1000
  hwalk
  refine Halts.sload hfork (by omega) (by wroom) fun _ _ _ => ?_
  hpay 1000
  hwalk
  hby rx_bs (by onorm; omega)
  unfold t_01df_c0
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
  hby rx_keccakN (n := 192) (c := 66) rfl rfl (by msz) (by decide) (by decide) (by decide) rfl (by wroom)
  hwalk
  hby rx_mstoreN (n := 192) (c := 9) rfl (by msz) (by decide) rfl
  hwalk
  hby rx_mstoreN (n := 256) (c := 3) rfl (by msz) (by decide) rfl
  hwalk
  onorm
  generalize hLd : cdw sevm ((cdw sevm 100 + 4) %
    115792089237316195423570985008687907853269984665640564039457584007913129639936) % 4294967296 = L
  have hLs : argLen sevm 100 = L := by rw [← hLd]; rfl
  rw [hLs] at hG
  have hL : L < 2 ^ 32 := hLd ▸ Nat.mod_lt _ (by norm_num)
  hpay copyCost 256 256 L
  hby rx_calldatacopy (c := copyCost 256 256 L) ?cc rfl
  case cc =>
    rw [St.extCost_eq (n := 256) (by msz)]
    simp only [OwnerEvm.toNat_toB256', Nat.mod_eq_of_lt (show L < 115792089237316195423570985008687907853269984665640564039457584007913129639936 by omega), Nat.reduceMod, Nat.reducePow]
    rfl
  hpay 1000
  hwalk
  onorm
  have hacc := accessCost_le (x := (Nat.toB256 (sto b sevm.currentTarget 0 / 2 ^ 96)).toAdr)
    (a := (afterSload sevm (afterSload sevm b (Nat.toB256 0)) (Nat.toB256 1)).accessedAddresses)
  simp only [gasColdAccountAccess, Nat.reducePow] at hacc hplain hpre
  have e : ∀ (x : Devm) k a, (afterSload sevm x k).state.getCode a = x.state.getCode a :=
    fun x k a => afterSload_getCode sevm x k a
  refine Halts.staticcall_code (V := V) (n := memExtSize 256 256 L) (out := toU8 (be 32 1)) hfork hdepth (by wroom)
    ?hg ?hn ?h32 ?hin ?hout ?hplain ?hpre ?hrun ?hV ?hacc ?k
  case hg =>
    rw [OwnerEvm.toNat_toB256']
    exact Nat.mod_eq_of_lt (by omega)
  case hn =>
    rw [Mem.size_write_of_size (n := 256) (len := L) (by msz) (by decide) (by simp only [sliceD_length])]
  case h32 => exact memExtSize_32 (by decide) _ _
  case hin =>
    simp only [OwnerEvm.toNat_toB256', Nat.reducePow, Nat.reduceMod, Nat.mod_eq_of_lt (show L + 64 < 115792089237316195423570985008687907853269984665640564039457584007913129639936 by omega)]
    rcases memExtSize_ge 256 256 L with h | h
    · omega
    · subst h; decide
  case hout =>
    simp only [OwnerEvm.toNat_toB256', Nat.reducePow, Nat.reduceMod]
    have := memExtSize_le (n := 256) (by decide) 256 L
    omega
  case hplain =>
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
    rw [e, e, show (Mem.empty.read 192 0).1 = [] from rfl, List.append_nil, digest_update_code, ← hLs]
    unfold AdminRuns KeyRuns VerifierRuns updateOp at hrun
    simp only [Nat.reducePow] at hrun
    exact hrun
  case k =>
    intro d hpost hgas hcode
    have hrd := hpost.returnData
    have hd : 192771 + copyCost (memExtSize 256 256 L) 256 (argLen sevm 132) + V2 + V2 / 63 ≤ d.gasLeft := by
      clear hplain hpre hpost hrd hcode; omega
    have hdu : d.gasLeft ≤ G := by clear hplain hpre hpost hrd hcode; omega
    hpay 1000
    hwalk
    hby rx_bs (by decide)
    unfold t_0256_c0
    hwalk
    hby rx_bs (by rw [hrd]; decide)
    unfold t_0262_c0
    hwalk
    have hLe := memExtSize_le (n := 256) (by decide) 256 L
    have hL32 := memExtSize_32 (n := 256) (by decide) 256 L
    have hLge := memExtSize_ge 256 256 L
    refine Halts.withMem (P := fun M' => M'.size = memExtSize 256 256 L ∧ Mem.Wf M' ∧
      Bytes.toB256 (M'.read 0 32).1 = 1 ∧
      (M'.read 224 32).1 = toU8 (be 32 (digest (.admin (ownerOf sevm) (sto b sevm.currentTarget 0 % 16777216 + 1)
        (.update ⟨cdw sevm 4 % 1461501637330902918203684832716283019655932542976, cdw sevm 36⟩
          (decide (¬cdw sevm 68 = 0)))))))
      ⟨?msz, ?mwf, ?mone, ?mdig⟩ fun M' ⟨hMs, hMwf, hM1, hMd⟩ => ?_
    case msz =>
      rw [Mem.size_write_of_size (n := memExtSize 256 256 L) (len := 32) ?e hL32
        (by simp only [List.length_take, toU8_length, be_length]; rfl)]
      · exact memExtSize_of_le hL32 (by simp only [OwnerEvm.toNat_toB256', Nat.reducePow, Nat.reduceMod]; omega)
      case e =>
        show memExtsSize _ _ = _
        rw [Mem.size_write_of_size (n := 256) (len := L) (by msz) (by decide) (by simp only [sliceD_length])]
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
    case mdig =>
      simp only [OwnerEvm.toNat_toB256', Nat.reducePow, Nat.reduceMod]
      mem_simp
      rw [digest_update_code]
    clear hLge hrd hpost hgas
    hby rx_mloadN (n := memExtSize 256 256 L) (i' := 0) rfl hMs hL32 (by omega) hM1 (by wroom)
    hwalk
    hby rx_bs (by decide)
    unfold t_026f_c0
    hwalk
    simp only [List.set]
    by_cases hsame : SameKey sevm b
    all_goals unfold SameKey at hsame
    · hby rx_branchTo_succ ?sameCond rfl
      case sameCond =>
        onorm
        simp only [Nat.reducePow] at hsame
        simp only [hsame.1, hsame.2, ↓reduceIte]
        decide
      dsimp only
      exact update_tail_halts hfork hstatic hMs hL32 (by omega) (by simp only [List.length_cons, List.length_nil]; omega) (by omega)
    · obtain ⟨hcode2, hplain2, hpre2, hrun2⟩ := hnew.resolve_left hsame
      unfold KeyRuns VerifierRuns updateOp at hrun2
      hby rx_btz ?otherCond
      case otherCond =>
        onorm
        simp only [Nat.reducePow] at hsame
        by_cases h1 : cdw sevm 4 % 1461501637330902918203684832716283019655932542976 =
          sto b sevm.currentTarget 0 / 79228162514264337593543950336
        · have h2 : ¬cdw sevm 36 = sto b sevm.currentTarget 1 := fun h => hsame ⟨h1, h⟩
          simp only [h2, ↓reduceIte, Nat.and_zero, Nat.zero_mod]
        · have hlt : sto b sevm.currentTarget 0 / 79228162514264337593543950336 <
              115792089237316195423570985008687907853269984665640564039457584007913129639936 := by
            have := sto_lt b sevm.currentTarget 0
            omega
          rw [Nat.mod_eq_of_lt hlt]
          simp only [h1, ↓reduceIte, Nat.zero_and, Nat.zero_mod]
      unfold t_027b_c0
      hwalk
      have hLe := memExtSize_le (n := 256) (by decide) 256 L
      have h192 : (M'.write 192 (Nat.toB256 (cdw sevm 36)).toBytes).size = memExtSize 256 256 L := by
        simp only [Mem.size_write_word_at, hMs, show 192 + 32 ≤ memExtSize 256 256 L by omega, ↓reduceIte]
      hby rx_mstoreN (n := memExtSize 256 256 L) (i' := 192) (c := 3) rfl hMs ?m192 rfl
      case m192 => rw [memExtSize_of_le hL32 (by omega), Nat.sub_self]
      hwalk
      onorm
      generalize hLd2 : cdw sevm ((cdw sevm 132 + 4) %
        115792089237316195423570985008687907853269984665640564039457584007913129639936) % 4294967296 = L2
      have hLs2 : argLen sevm 132 = L2 := by rw [← hLd2]; rfl
      rw [hLs2] at hG hd
      have hL2 : L2 < 2 ^ 32 := hLd2 ▸ Nat.mod_lt _ (by norm_num)
      hpay copyCost (memExtSize 256 256 L) 256 L2
      hby rx_calldatacopy (c := copyCost (memExtSize 256 256 L) 256 L2) ?cc2 rfl
      case cc2 =>
        rw [St.extCost_eq (n := memExtSize 256 256 L) h192]
        simp only [OwnerEvm.toNat_toB256', Nat.mod_eq_of_lt (show L2 < 115792089237316195423570985008687907853269984665640564039457584007913129639936 by omega), Nat.reduceMod, Nat.reducePow]
        rfl
      hpay 1000
      hwalk
      onorm
      have hLe2 := memExtSize_le hL32 256 L2
      have hL232 := memExtSize_32 hL32 256 L2
      have hLge2 := memExtSize_ge (memExtSize 256 256 L) 256 L2
      have hacc2 := accessCost_le (x := (Nat.toB256 (cdw sevm 4 % 1461501637330902918203684832716283019655932542976)).toAdr)
        (a := d.accessedAddresses)
      simp only [gasColdAccountAccess, Nat.reducePow] at hacc2 hplain2 hpre2 hcode2 hrun2
      have hdc : d.state.getCode (Nat.toB256 (cdw sevm 4 % 1461501637330902918203684832716283019655932542976)).toAdr =
          b.state.getCode (Nat.toB256 (cdw sevm 4 % 1461501637330902918203684832716283019655932542976)).toAdr := by
        have h := hcode (Nat.toB256 (cdw sevm 4 % 1461501637330902918203684832716283019655932542976)).toAdr
          (by show ((afterSload sevm (afterSload sevm b (Nat.toB256 0)) (Nat.toB256 1)).state.getCode _).toList ≠ []
              rw [e, e]; exact hcode2)
        show d.getCode _ = _
        rw [h]
        show (afterSload sevm (afterSload sevm b (Nat.toB256 0)) (Nat.toB256 1)).state.getCode _ = _
        rw [e, e]
      refine Halts.staticcall_code (V := V2) (n := memExtSize (memExtSize 256 256 L) 256 L2)
        (out := toU8 (be 32 1)) hfork hdepth (by wroom)
        ?hg2 ?hn2 ?h322 ?hin2 ?hout2 ?hplain2 ?hpre2 ?hrun2 ?hV2 ?hacc2 ?k2
      case hg2 =>
        rw [OwnerEvm.toNat_toB256']
        exact Nat.mod_eq_of_lt (by omega)
      case hn2 =>
        rw [Mem.size_write_of_size (n := memExtSize 256 256 L) (len := L2) h192 hL32 (by simp only [sliceD_length])]
      case h322 => exact hL232
      case hin2 =>
        simp only [OwnerEvm.toNat_toB256', Nat.reducePow, Nat.reduceMod, Nat.mod_eq_of_lt (show L2 + 64 < 115792089237316195423570985008687907853269984665640564039457584007913129639936 by omega)]
        rcases hLge2 with h | h
        · omega
        · subst h; omega
      case hout2 =>
        simp only [OwnerEvm.toNat_toB256', Nat.reducePow, Nat.reduceMod]
        omega
      case hplain2 => rw [hdc]; exact hplain2
      case hpre2 => exact hpre2
      case hV2 =>
        unfold except64th
        omega
      case hacc2 => omega
      case hrun2 =>
        rw [hdc]
        simp only [OwnerEvm.toNat_toB256', Nat.reducePow, Nat.reduceMod, Nat.mod_eq_of_lt (show L2 + 64 < 115792089237316195423570985008687907853269984665640564039457584007913129639936 by omega)]
        mem_simp_kds
        rw [hMd, ← hLs2]
        exact hrun2
      case k2 =>
        intro d2 hpost2 hgas2 hcode2'
        have hrd2 := hpost2.returnData
        hpay 1000
        hwalk
        hby rx_bs (by decide)
        unfold t_02b2_c0
        hwalk
        hby rx_bs (by rw [hrd2]; decide)
        unfold t_02be_c0
        hwalk
        refine Halts.withMem (P := fun M' => M'.size = memExtSize (memExtSize 256 256 L) 256 L2 ∧
          Bytes.toB256 (M'.read 0 32).1 = 1) ⟨?msz2, ?mone2⟩ fun M3 ⟨hM3s, hM31⟩ => ?_
        case msz2 =>
          rw [Mem.size_write_of_size (n := memExtSize (memExtSize 256 256 L) 256 L2) (len := 32) ?e2 hL232
            (by simp only [List.length_take, toU8_length, be_length]; rfl)]
          · exact memExtSize_of_le hL232 (by simp only [OwnerEvm.toNat_toB256', Nat.reducePow, Nat.reduceMod]; omega)
          case e2 =>
            show memExtsSize _ _ = _
            rw [Mem.size_write_of_size (n := memExtSize 256 256 L) (len := L2) h192 hL32 (by simp only [sliceD_length])]
            simp only [OwnerEvm.toNat_toB256', Nat.reducePow, Nat.reduceMod,
              Nat.mod_eq_of_lt (show L2 + 64 < 115792089237316195423570985008687907853269984665640564039457584007913129639936 by omega)]
            refine memExtsSize_two hL232 ?_ (by omega)
            rcases hLge2 with h | h
            · omega
            · subst h; omega
        case mone2 =>
          simp only [OwnerEvm.toNat_toB256', Nat.reducePow, Nat.reduceMod]
          rw [List.take_of_length_le (by simp only [toU8_length, be_length]; omega)]
          mem_simp
          rfl
        hby rx_mloadN (n := memExtSize (memExtSize 256 256 L) 256 L2) (i' := 0) rfl hM3s hL232 (by omega) hM31 (by wroom)
        hwalk
        hby rx_branchTo_succ (by decide) rfl
        simp only [List.set]
        exact update_tail_halts hfork hstatic hM3s hL232 (by omega)
          (by simp only [List.length_cons, List.length_nil]; omega) (by omega)

/-- **A correctly signed `update` call succeeds**, and every execution of it ends in that one result. -/
theorem update_succeeds {sevm : Sevm} {pre : Devm} {V V2 : Nat} (image : sevm.code = code)
    (fresh : Exec.FreshEntry sevm pre) (fork : CoveredFork sevm.benvStat.fork)
    (hv : sevm.value = 0) (hstatic : sevm.isStatic = false) (hdepth : sevm.depth ≠ 0)
    (hsel : selector sevm = 0xa272d2cb) (hnum : sto pre sevm.currentTarget 0 % 2 ^ 24 + 1 < 2 ^ 24)
    (hplain : getDelegatedCodeAddress
      (pre.state.getCode (Nat.toB256 (sto pre sevm.currentTarget 0 / 2 ^ 96)).toAdr) = none)
    (hpre : sevm.benvStat.rules.isPrecomp (Nat.toB256 (sto pre sevm.currentTarget 0 / 2 ^ 96)).toAdr = false)
    (hrun : AdminRuns sevm pre (updateOp sevm) (argBytes sevm 100) V)
    (hnew : SameKey sevm pre ∨ NewKeyRuns sevm pre V2)
    (hG : 200000 + copyCost 256 256 (argLen sevm 100) + V + V / 63 +
      copyCost (memExtSize 256 256 (argLen sevm 100)) 256 (argLen sevm 132) + V2 + V2 / 63 ≤ pre.gasLeft)
    (hGmax : pre.gasLeft < 2 ^ 256) :
    ∃ post, Nonempty (Exec 0 sevm pre (.ok post)) ∧ ∀ out, Exec 0 sevm pre out → out = .ok post := by
  obtain ⟨p, hp⟩ := update_halts fork hv hstatic hdepth hsel hnum hplain hpre hrun hnew hG hGmax
  rw [← St.self fresh.1 fresh.2] at hp
  obtain ⟨ex⟩ := lift_exact cert_check jumps_ok image fork.shanghaiOnwards ⟨t_0000_c0, rfl, hp⟩
  exact ⟨p, ⟨ex⟩, fun _ e => Exec.result_unique e ex⟩

end OwnerEvm
