import OwnerEvm.Live
import OwnerEvm.Enroll

/-!
# A correctly signed `enroll` call succeeds

`enroll_succeeds`, liveness for `enroll(safe, slot, root, height, start, signature)`: a call of `AdminOwner`'s runtime
that passes the code's checks on its arguments (a slot 1 to 3 that holds a key, a root whose low 8 bytes are zero, a
height 1 to 40, a first nonce below 2^32, and a tree that is new to its setting or starts at a later nonce), and whose
slot key's verifier, given the tree's digest and `signature`, answers the word 1 within `V` gas (`SlotRuns`), succeeds
when it has `100,000 + copyCost 352 352 L + V + V / 63` gas or more (`L` the signature's length): every execution of
it ends in the same successful result. With `enroll_refines` that result is the model's step.

As for `setSlot`: the verifier is an assumption in the form `Runs` takes; its code must not be a delegation designator
and its address not a precompile; the call must not be static, must carry no value, and must leave the call depth room
for its call. The figure is a sufficient amount, not the least.
-/

namespace OwnerEvm

open Jaune Blanc Blanc.Lift Blanc.Lift.AdminOwner

/-- The storage word that holds the tree of slot `slot` for Safe `safe`, as `enroll` computes it (`treeKey` of the
specification, for a slot 1 to 3). -/
def enrollKey (sevm : Sevm) : Nat := cdw sevm 4 % 2 ^ 160 * 256 + cdw sevm 36 + 2 ^ 255

/-- The digest an enrolment is signed over: the tree's fields under the slot's current setting. -/
def treeDigest (sevm : Sevm) (pre : Devm) : Nat :=
  digest (.tree (chainOf sevm) (ownerOf sevm) (cdw sevm 4 % 2 ^ 160) ⟨(cdw sevm 36 - 1) % 3, Nat.mod_lt _ (by decide)⟩
    (sto pre sevm.currentTarget (cdw sevm 36 * 2) % 2 ^ 24) (cdw sevm 68) (cdw sevm 100) (cdw sevm 132))

theorem treeDigest_eq {sevm : Sevm} {pre : Devm} (hs : 1 ≤ cdw sevm 36 ∧ cdw sevm 36 ≤ 3) :
    treeDigest sevm pre = digest (.tree (chainOf sevm) (ownerOf sevm) (cdw sevm 4 % 2 ^ 160) ⟨cdw sevm 36 - 1, by omega⟩
      (sto pre sevm.currentTarget (cdw sevm 36 * 2) % 2 ^ 24) (cdw sevm 68) (cdw sevm 100) (cdw sevm 132)) := by
  simp only [treeDigest, Nat.mod_eq_of_lt (show cdw sevm 36 - 1 < 3 by omega)]

/-- The slot's verifier, called with the slot's key, the tree's digest and `signature`, answers the word 1 and uses
exactly `V` gas. -/
def SlotRuns (sevm : Sevm) (pre : Devm) (V : Nat) : Prop :=
  VerifierRuns sevm pre (sto pre sevm.currentTarget (cdw sevm 36 * 2) / 2 ^ 96)
    (sto pre sevm.currentTarget (cdw sevm 36 * 2 + 1)) (treeDigest sevm pre) (argBytes sevm 164) V

set_option maxHeartbeats 2000000 in
/-- The end of `enroll`, from the block both ways through the tree check reach: the digest, the slot key's verifier,
the tree's word written, the log, and the halt. -/
theorem enroll_tail_halts {sevm : Sevm} {b : Devm} {G V : Nat} (hfork : CoveredFork sevm.benvStat.fork)
    (hstatic : sevm.isStatic = false) (hdepth : sevm.depth ≠ 0) (hs : 1 ≤ cdw sevm 36 ∧ cdw sevm 36 ≤ 3)
    (hplain : getDelegatedCodeAddress
      (b.state.getCode (Nat.toB256 (sto b sevm.currentTarget (cdw sevm 36 * 2) / 2 ^ 96)).toAdr) = none)
    (hpre : sevm.benvStat.rules.isPrecomp
      (Nat.toB256 (sto b sevm.currentTarget (cdw sevm 36 * 2) / 2 ^ 96)).toAdr = false)
    (hrun : SlotRuns sevm b V)
    (hG : 75000 + copyCost 352 352 (argLen sevm 164) + V + V / 63 ≤ G) (hGmax : G < 2 ^ 256) :
    Halts prog sevm
      (St (afterSload sevm (afterSload sevm b (Nat.toB256 (cdw sevm 36 * 2))) (Nat.toB256 (enrollKey sevm)))
        [Nat.toB256 (sto b sevm.currentTarget (enrollKey sevm)),
          Nat.toB256 (sto b sevm.currentTarget (cdw sevm 36 * 2) % 2 ^ 24),
          Nat.toB256 (sto b sevm.currentTarget (cdw sevm 36 * 2)), Nat.toB256 (cdw sevm 36 * 2),
          Nat.toB256 (cdw sevm 132), Nat.toB256 (cdw sevm 100), Nat.toB256 (cdw sevm 68), Nat.toB256 (cdw sevm 36),
          Nat.toB256 (cdw sevm 4 % 2 ^ 160), Nat.toB256 (enrollKey sevm),
          Nat.toB256 (cdw sevm 0 / 2 ^ 224), Nat.toB256 (cdw sevm 0)]
        (Mem.empty.write 64 (Nat.toB256 128).toBytes) G) t_046e_c3 := by
  have h_push0 := hfork.rules_push0
  have h_shifts := hfork.rules_shifts
  have h_chain := rules_chainid hfork
  unfold SlotRuns VerifierRuns argBytes at hrun
  rw [treeDigest_eq hs] at hrun
  unfold enrollKey
  simp only [Nat.reducePow]
  hpay 1000
  unfold t_046e_c3
  hwalk
  hmst 96 3
  hwalk
  hmst 96 3
  hwalk
  hmst 96 3
  hwalk
  hmst 96 6
  hwalk
  hmst 128 6
  hwalk
  hmst 160 6
  hwalk
  hmst 192 6
  hwalk
  hmst 224 6
  hwalk
  hmst 256 6
  hwalk
  hby rx_keccakN (n := 288) (c := 84) rfl rfl ?_ ?_ ?_ ?_ rfl ?_
  all_goals first | (msz; done) | (decide; done) | (wroom; done) | skip
  hwalk
  hmst 288 9
  hwalk
  refine Halts.sload hfork (by omega) (by wroom) fun _ _ _ => ?_
  hpay 1000
  hwalk
  hmst 352 3
  hwalk
  onorm
  generalize hLd : cdw sevm ((cdw sevm 164 + 4) %
    115792089237316195423570985008687907853269984665640564039457584007913129639936) % 4294967296 = L
  have hLs : argLen sevm 164 = L := by rw [← hLd]; rfl
  rw [hLs] at hG hrun
  have hL : L < 2 ^ 32 := hLd ▸ Nat.mod_lt _ (by norm_num)
  hpay copyCost 352 352 L
  hby rx_calldatacopy (c := copyCost 352 352 L) ?cc rfl
  case cc =>
    rw [St.extCost_eq (n := 352) (by msz)]
    simp only [OwnerEvm.toNat_toB256', Nat.mod_eq_of_lt (show L < 115792089237316195423570985008687907853269984665640564039457584007913129639936 by omega), Nat.reduceMod, Nat.reducePow]
    rfl
  hpay 1000
  hwalk
  onorm
  have hacc := accessCost_le (x := (Nat.toB256 (sto b sevm.currentTarget (cdw sevm 36 * 2) / 2 ^ 96)).toAdr)
    (a := (afterSload sevm (afterSload sevm (afterSload sevm b (Nat.toB256 (cdw sevm 36 * 2)))
      (Nat.toB256 (cdw sevm 4 % 1461501637330902918203684832716283019655932542976 * 256 + cdw sevm 36 +
        57896044618658097711785492504343953926634992332820282019728792003956564819968)))
      (Nat.toB256 (cdw sevm 36 * 2 + 1))).accessedAddresses)
  simp only [gasColdAccountAccess, Nat.reducePow] at hacc hplain hpre
  have e : ∀ (x : Devm) k a, (afterSload sevm x k).state.getCode a = x.state.getCode a :=
    fun x k a => afterSload_getCode sevm x k a
  refine Halts.staticcall_code (V := V) (n := memExtSize 352 352 L) (out := toU8 (be 32 1)) hfork hdepth (by wroom)
    ?hg ?hn ?h32 ?hin ?hout ?hplain ?hpre ?hrun ?hV ?hacc ?k
  case hg =>
    rw [OwnerEvm.toNat_toB256']
    exact Nat.mod_eq_of_lt (by omega)
  case hn =>
    rw [Mem.size_write_of_size (n := 352) (len := L) (by msz) (by decide) (by simp only [sliceD_length])]
  case h32 => exact memExtSize_32 (by decide) _ _
  case hin =>
    simp only [OwnerEvm.toNat_toB256', Nat.reducePow, Nat.reduceMod, Nat.mod_eq_of_lt (show L + 64 < 115792089237316195423570985008687907853269984665640564039457584007913129639936 by omega)]
    rcases memExtSize_ge 352 352 L with h | h
    · omega
    · subst h; decide
  case hout =>
    simp only [OwnerEvm.toNat_toB256', Nat.reducePow, Nat.reduceMod]
    have := memExtSize_le (n := 352) (by decide) 352 L
    omega
  case hplain =>
    rw [e, e, e]
    exact hplain
  case hpre => exact hpre
  case hV =>
    unfold except64th
    omega
  case hacc => omega
  case hrun =>
    simp only [OwnerEvm.toNat_toB256', Nat.reducePow, Nat.reduceMod, Nat.mod_eq_of_lt (show L + 64 < 115792089237316195423570985008687907853269984665640564039457584007913129639936 by omega)]
    mem_simp_kds
    rw [e, e, e, digest_tree_code _ _ _ _ _ _ _ _ hs]
    simp only [Nat.reducePow] at hrun
    exact hrun
  case k =>
    intro d hpost hgas _
    have hrd := hpost.returnData
    have hd : 60000 ≤ d.gasLeft := by clear hplain hpre hpost hrd hrun; omega
    hpay 1000
    hwalk
    hby rx_bs (by decide)
    unfold t_04f6_c3
    hwalk
    hby rx_bs (by rw [hrd]; decide)
    unfold t_0503_c3
    hwalk
    have hLe := memExtSize_le (n := 352) (by decide) 352 L
    have hL32 := memExtSize_32 (n := 352) (by decide) 352 L
    have hLge := memExtSize_ge 352 352 L
    refine Halts.withMem (P := fun M' => M'.size = memExtSize 352 352 L ∧
      Bytes.toB256 (M'.read 0 32).1 = 1) ⟨?msz, ?mone⟩ fun M' ⟨hMs, hM1⟩ => ?_
    case msz =>
      rw [Mem.size_write_of_size (n := memExtSize 352 352 L) (len := 32) ?e hL32
        (by simp only [List.length_take, toU8_length, be_length]; rfl)]
      · exact memExtSize_of_le hL32 (by simp only [OwnerEvm.toNat_toB256', Nat.reducePow, Nat.reduceMod]; omega)
      case e =>
        show memExtsSize _ _ = _
        rw [Mem.size_write_of_size (n := 352) (len := L) (by msz) (by decide) (by simp only [sliceD_length])]
        simp only [OwnerEvm.toNat_toB256', Nat.reducePow, Nat.reduceMod,
          Nat.mod_eq_of_lt (show L + 64 < 115792089237316195423570985008687907853269984665640564039457584007913129639936 by omega)]
        refine memExtsSize_two hL32 ?_ (by omega)
        rcases hLge with h | h
        · omega
        · subst h; decide
    case mone =>
      simp only [OwnerEvm.toNat_toB256', Nat.reducePow, Nat.reduceMod]
      rw [List.take_of_length_le (by simp only [toU8_length, be_length]; omega)]
      mem_simp
      rfl
    clear hLge hrd hpost hgas
    hby rx_mloadN (n := memExtSize 352 352 L) (i' := 0) rfl hMs hL32 (by omega) hM1 (by wroom)
    hwalk
    hby rx_bs (by decide)
    unfold t_0510_c3
    hwalk
    refine Halts.sstore hfork hstatic (by omega) fun _ _ _ => ?_
    hpay 1000
    hwalk
    refine Halts.mstoreIn (i' := 0) rfl hMs hL32 (by omega) fun M2 hM2 => ?_
    hwalk
    refine Halts.mstoreIn (i' := 32) rfl hM2 hL32 (by omega) fun M3 hM3 => ?_
    hwalk
    refine Halts.mstoreIn (i' := 64) rfl hM3 hL32 (by omega) fun M4 hM4 => ?_
    hwalk
    refine Halts.mstoreIn (i' := 96) rfl hM4 hL32 (by omega) fun M5 hM5 => ?_
    hwalk
    hpay 2524
    hby rx_log3In (i' := 0) (sz' := 128) (c := 2524) hstatic rfl rfl hM5 hL32 (by omega) rfl
    exact Halts.stop

set_option maxHeartbeats 2000000 in
/-- The lifted program, from the start of an `enroll` call that passes the checks, halts. -/
theorem enroll_halts {sevm : Sevm} {b : Devm} {G V : Nat} (hfork : CoveredFork sevm.benvStat.fork)
    (hv : sevm.value = 0) (hstatic : sevm.isStatic = false) (hdepth : sevm.depth ≠ 0)
    (hsel : selector sevm = 0x811adf4f) (hs : 1 ≤ cdw sevm 36 ∧ cdw sevm 36 ≤ 3)
    (hroot : cdw sevm 68 % 2 ^ 64 = 0) (hheight : 1 ≤ cdw sevm 100 ∧ cdw sevm 100 ≤ 40)
    (hstart : cdw sevm 132 < 2 ^ 32) (hset : sto b sevm.currentTarget (cdw sevm 36 * 2) % 2 ^ 24 ≠ 0)
    (hold : ¬sto b sevm.currentTarget (enrollKey sevm) / 2 ^ 40 % 2 ^ 24 =
        sto b sevm.currentTarget (cdw sevm 36 * 2) % 2 ^ 24 ∨
      sto b sevm.currentTarget (enrollKey sevm) / 2 ^ 8 % 2 ^ 32 < cdw sevm 132)
    (hplain : getDelegatedCodeAddress
      (b.state.getCode (Nat.toB256 (sto b sevm.currentTarget (cdw sevm 36 * 2) / 2 ^ 96)).toAdr) = none)
    (hpre : sevm.benvStat.rules.isPrecomp
      (Nat.toB256 (sto b sevm.currentTarget (cdw sevm 36 * 2) / 2 ^ 96)).toAdr = false)
    (hrun : SlotRuns sevm b V)
    (hG : 100000 + copyCost 352 352 (argLen sevm 164) + V + V / 63 ≤ G) (hGmax : G < 2 ^ 256) :
    Halts prog sevm (St b [] Mem.empty G) t_0000_c0 := by
  unfold enrollKey at hold
  have h_push0 := hfork.rules_push0
  have h_shifts := hfork.rules_shifts
  have h_chain := rules_chainid hfork
  have h4 := cdw_lt sevm 4
  have h36 := cdw_lt sevm 36
  have h68 := cdw_lt sevm 68
  have h100 := cdw_lt sevm 100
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
  hby rx_bs (by onorm; omega)
  unfold t_0194_c0
  hwalk
  hby rx_bs (by onorm; omega)
  unfold t_0345_c0
  hwalk
  hby rx_bz (by onorm; omega)
  unfold t_0351_c0
  hwalk
  hby rx_bs (by onorm; omega)
  unfold t_039b_c0
  hwalk
  hby rx_bs (by onorm; omega)
  unfold t_03b2_c0
  hwalk
  hby rx_bs (by onorm; omega)
  unfold t_03e3_c0
  hwalk
  hby rx_bs (by onorm; omega)
  unfold t_03f3_c0
  hwalk
  refine Halts.sload hfork (by omega) (by wroom) fun _ _ _ => ?_
  hpay 1000
  hwalk
  hby rx_bs (by onorm; omega)
  unfold t_0408_c0
  hwalk
  refine Halts.sload hfork (by omega) (by wroom) fun _ _ _ => ?_
  hpay 1000
  hwalk
  onorm
  have hsl := sto_lt b sevm.currentTarget (cdw sevm 4 % 2 ^ 160 * 256 + cdw sevm 36 + 2 ^ 255)
  simp only [Nat.reducePow] at hsl hold
  by_cases hsame : sto b sevm.currentTarget (cdw sevm 4 % 2 ^ 160 * 256 + cdw sevm 36 + 2 ^ 255) / 2 ^ 40 % 2 ^ 24 =
      sto b sevm.currentTarget (cdw sevm 36 * 2) % 2 ^ 24
  · simp only [Nat.reducePow] at hsame
    hby rx_btz ?sameSet
    case sameSet =>
      rw [toB256_eq_zero_iff]
      omega
    unfold t_045b_c0
    hwalk
    hby rx_branchTo_succ ?startCond rfl
    case startCond =>
      onorm
      exact hold.resolve_left (not_not.mpr hsame)
    dsimp only
    simp only [List.set]
    exact enroll_tail_halts hfork hstatic hdepth hs hplain hpre hrun (by omega) (by omega)
  · simp only [Nat.reducePow] at hsame
    hby rx_branchTo_succ ?otherSet rfl
    case otherSet =>
      rw [ne_eq, toB256_eq_zero_iff]
      omega
    dsimp only
    simp only [List.set]
    exact enroll_tail_halts hfork hstatic hdepth hs hplain hpre hrun (by omega) (by omega)

/-- **A correctly signed `enroll` call succeeds**, and every execution of it ends in that one result. -/
theorem enroll_succeeds {sevm : Sevm} {pre : Devm} {V : Nat} (image : sevm.code = code)
    (fresh : Exec.FreshEntry sevm pre) (fork : CoveredFork sevm.benvStat.fork)
    (hv : sevm.value = 0) (hstatic : sevm.isStatic = false) (hdepth : sevm.depth ≠ 0)
    (hsel : selector sevm = 0x811adf4f) (hs : 1 ≤ cdw sevm 36 ∧ cdw sevm 36 ≤ 3)
    (hroot : cdw sevm 68 % 2 ^ 64 = 0) (hheight : 1 ≤ cdw sevm 100 ∧ cdw sevm 100 ≤ 40)
    (hstart : cdw sevm 132 < 2 ^ 32) (hset : sto pre sevm.currentTarget (cdw sevm 36 * 2) % 2 ^ 24 ≠ 0)
    (hold : ¬sto pre sevm.currentTarget (enrollKey sevm) / 2 ^ 40 % 2 ^ 24 =
        sto pre sevm.currentTarget (cdw sevm 36 * 2) % 2 ^ 24 ∨
      sto pre sevm.currentTarget (enrollKey sevm) / 2 ^ 8 % 2 ^ 32 < cdw sevm 132)
    (hplain : getDelegatedCodeAddress
      (pre.state.getCode (Nat.toB256 (sto pre sevm.currentTarget (cdw sevm 36 * 2) / 2 ^ 96)).toAdr) = none)
    (hpre : sevm.benvStat.rules.isPrecomp
      (Nat.toB256 (sto pre sevm.currentTarget (cdw sevm 36 * 2) / 2 ^ 96)).toAdr = false)
    (hrun : SlotRuns sevm pre V)
    (hG : 100000 + copyCost 352 352 (argLen sevm 164) + V + V / 63 ≤ pre.gasLeft) (hGmax : pre.gasLeft < 2 ^ 256) :
    ∃ post, Nonempty (Exec 0 sevm pre (.ok post)) ∧ ∀ out, Exec 0 sevm pre out → out = .ok post := by
  obtain ⟨p, hp⟩ := enroll_halts fork hv hstatic hdepth hsel hs hroot hheight hstart hset hold hplain hpre hrun hG
    hGmax
  rw [← St.self fresh.1 fresh.2] at hp
  obtain ⟨ex⟩ := lift_exact cert_check jumps_ok image fork.shanghaiOnwards ⟨t_0000_c0, rfl, hp⟩
  exact ⟨p, ⟨ex⟩, fun _ e => Exec.result_unique e ex⟩

end OwnerEvm
