import OwnerEvm.Live
import OwnerEvm.Query

/-!
# A query that counts succeeds

Liveness for `isValidSignature`, in both forms the code answers (`QueryForm`): `(bytes32, bytes)`, and Safe's form
up to v1.4.1, `(bytes, bytes)` with 66 bytes of data. A call of `AdminOwner`'s runtime asking about the hash `asked
sevm` succeeds, given enough gas, in each of the three ways a query counts in the model:

- `query_message_succeeds`: a message signed by a slot's key. The slot's verifier, given the slot's key, the message
  digest and the signature, answers the word 1 within `V` gas (`VerifierRuns`). Gas:
  `95,000 + copyCost 288 288 (L - 128) + V + V / 63`, `L` the signature's length word modulo 2³².
- `query_approved_succeeds`: a message the Safe approved on-chain. The Safe, asked `signedMessages(hash)`, answers a
  word that is not 0 within `V` gas. Gas: `35,000 + V + V / 63`.
- `query_tx_succeeds`: a transaction signed by a one-time key of the slot's tree. The one-time verifier at
  `0xE26788f72565bff28a5cc7a34a82585203e8e6d2`, given the tree's parameters, seed, the key's index, the hash and the
  signature, answers the tree's root within `V` gas. Gas: `205,000 + copyCost 352 224 (24 h + 1176) + V + V / 63`,
  `h` the tree's height.

In each, the signature's Safe word is an address, as the code requires. The callee's answer is an assumption (`Runs`, for a message with no value); deriving it from the callee's own
liveness theorem is not done (issue #48). The callee's code
must not be a delegation designator and its address not a precompile; the call must carry no value and leave the
call depth room for one more call. The call may be static. Every execution of such a call ends in the same
successful result. Each figure is a sufficient amount, not the least. `query_refines` (which assumes `Sound`) says what any successful query does: it leaves storage as
it was, returns the call's selector, and is about a query that counts in the model.
-/

namespace OwnerEvm

open Jaune Blanc Blanc.Lift Blanc.Lift.AdminOwner

/-- The end of every query that counts: the call's selector is written and returned. -/
theorem query_tail_halts {sevm : Sevm} {b : Devm} {s0 s1 s2 s3 : B256} {S : List B256} {M : Mem} {n G : Nat}
    (hfork : CoveredFork sevm.benvStat.fork) (hM : M.size = n) (h32 : n % 32 = 0) (hn : 32 ≤ n) (hS : S.length ≤ 16) (hG : 100 ≤ G) :
    Halts prog sevm (St b (s0 :: s1 :: s2 :: s3 :: Nat.toB256 (cdw sevm 0) :: S) M G) t_0719_c5 := by
  have h_push0 := hfork.rules_push0
  hpay 100
  unfold t_0719_c5
  hwalk
  refine Halts.mstoreIn (i' := 0) ?hi hM h32 (by omega) fun M2 hM2 => ?_
  case hi => rfl
  hwalk
  exact Halts.returnIn (i' := 0) (sz' := 32) rfl rfl hM2 h32 (by omega)

set_option maxHeartbeats 2000000 in
set_option maxRecDepth 8000 in
/-- From where both forms meet, with the hash `H` asked about: a message signed by a slot's key halts. -/
theorem query_message_halts {sevm : Sevm} {b : Devm} {M : Mem} {G V H : Nat} {x : B256}
    (hfork : CoveredFork sevm.benvStat.fork) (hdepth : sevm.depth ≠ 0)
    (hM : M.size = 96) (hMwf : Mem.Wf M) (hHlt : H < 2 ^ 256)
    (hkind : cdw sevm (cdw sevm 36 % 2 ^ 32 + 36) = 2)
    (haddr : cdw sevm (cdw sevm 36 % 2 ^ 32 + 100) < 2 ^ 160)
    (hH : H = safeMessageHash (chainOf sevm) (cdw sevm (cdw sevm 36 % 2 ^ 32 + 100))
      (cdw sevm (cdw sevm 36 % 2 ^ 32 + 132)))
    (hs : 1 ≤ cdw sevm (cdw sevm 36 % 2 ^ 32 + 68) ∧ cdw sevm (cdw sevm 36 % 2 ^ 32 + 68) ≤ 3)
    (hset : sto b sevm.currentTarget (cdw sevm (cdw sevm 36 % 2 ^ 32 + 68) * 2) % 2 ^ 24 ≠ 0)
    (hlen : 128 ≤ cdw sevm (cdw sevm 36 % 2 ^ 32 + 4) % 2 ^ 32)
    (hplain : getDelegatedCodeAddress (b.state.getCode
      (Nat.toB256 (sto b sevm.currentTarget (cdw sevm (cdw sevm 36 % 2 ^ 32 + 68) * 2) / 2 ^ 96)).toAdr) = none)
    (hpre : sevm.benvStat.rules.isPrecomp
      (Nat.toB256 (sto b sevm.currentTarget (cdw sevm (cdw sevm 36 % 2 ^ 32 + 68) * 2) / 2 ^ 96)).toAdr = false)
    (hrun : VerifierRuns sevm b (sto b sevm.currentTarget (cdw sevm (cdw sevm 36 % 2 ^ 32 + 68) * 2) / 2 ^ 96)
      (sto b sevm.currentTarget (cdw sevm (cdw sevm 36 % 2 ^ 32 + 68) * 2 + 1))
      (digest (.message (chainOf sevm) (ownerOf sevm) (cdw sevm (cdw sevm 36 % 2 ^ 32 + 100))
        ⟨cdw sevm (cdw sevm 36 % 2 ^ 32 + 68) - 1, by omega⟩
        (sto b sevm.currentTarget (cdw sevm (cdw sevm 36 % 2 ^ 32 + 68) * 2) % 2 ^ 24) H))
      (List.sliceD sevm.data (cdw sevm 36 % 2 ^ 32 + 164) (cdw sevm (cdw sevm 36 % 2 ^ 32 + 4) % 2 ^ 32 - 128) 0) V)
    (hG : 90000 + copyCost 288 288 (cdw sevm (cdw sevm 36 % 2 ^ 32 + 4) % 2 ^ 32 - 128) + V + V / 63 ≤ G)
    (hGmax : G < 2 ^ 256) :
    Halts prog sevm (St b [Nat.toB256 H, x, Nat.toB256 (cdw sevm 0)] M G) t_062d_c4 := by
  have h_push0 := hfork.rules_push0
  have h_shifts := hfork.rules_shifts
  have h_chain := rules_chainid hfork
  have h4 := cdw_lt sevm 4
  have h36 := cdw_lt sevm 36
  unfold VerifierRuns at hrun
  simp only [Nat.reducePow] at hkind haddr hH hs hset hlen hplain hpre hrun hG hHlt
  hpay 1000
  unfold t_062d_c4
  hwalk
  -- the Safe's word is an address
  hby rx_bs (by onorm; omega)
  unfold t_064a_c4
  hwalk
  hby rx_bz (by onorm; omega)
  unfold t_0659_c4
  hwalk
  hby rx_bs (by onorm; omega)
  unfold t_0665_c4
  hwalk
  hmstAt 96 3 hM
  hwalk
  hmstAt 96 3 hM
  hwalk
  hkecAt 96 42 hM
  hwalk
  hmstAt 96 9 hM
  hwalk
  hmstAt 160 3 hM
  hwalk
  hmstAt 160 3 hM
  hwalk
  hmstAt 160 3 hM
  hwalk
  hkecAt 160 48 hM
  hwalk
  hmstAt 160 3 hM
  hwalk
  hmstAt 160 3 hM
  hwalk
  hkecAt 160 48 hM
  hwalk
  hby rx_bs ?hashCond
  case hashCond =>
    onorm
    mem_simp
    rw [eip712_code, safeMessage_code]
    exact hH.symm
  unfold t_06de_c4
  hwalk
  hby rx_bs (by onorm; first | omega | (rw [ne_eq, toB256_eq_zero_iff]; omega))
  unfold t_0743_c4
  hwalk
  hby rx_bs (by onorm; omega)
  unfold t_0776_c4
  hwalk
  refine Halts.sload hfork (by omega) (by wroom) fun _ _ _ => ?_
  hpay 1000
  hwalk
  hby rx_bs (by onorm; omega)
  unfold t_078b_c4
  hwalk
  hby rx_bs (by onorm; omega)
  unfold t_07a3_c4
  hwalk
  hmstAt 160 3 hM
  hwalk
  hmstAt 160 3 hM
  hwalk
  hmstAt 160 3 hM
  hwalk
  hmstAt 160 3 hM
  hwalk
  hmstAt 160 3 hM
  hwalk
  hmstAt 160 6 hM
  hwalk
  hmstAt 192 6 hM
  hwalk
  hkecAt 224 72 hM
  hwalk
  hmstAt 224 9 hM
  hwalk
  refine Halts.sload hfork (by omega) (by wroom) fun _ _ _ => ?_
  hpay 1000
  hwalk
  hmstAt 288 3 hM
  hwalk
  onorm
  have eL : Nat.toB256 (cdw sevm (cdw sevm 36 % 4294967296 + 4) % 4294967296 +
      115792089237316195423570985008687907853269984665640564039457584007913129639808) =
      Nat.toB256 (cdw sevm (cdw sevm 36 % 4294967296 + 4) % 4294967296 - 128) := toB256_congr (by omega)
  rw [eL]
  generalize hLd : cdw sevm (cdw sevm 36 % 4294967296 + 4) % 4294967296 - 128 = L at hrun hG ⊢
  have hL : L ≤ 2 ^ 32 := by omega
  hpay copyCost 288 288 L
  hby rx_calldatacopy (c := copyCost 288 288 L) ?cc rfl
  case cc =>
    rw [St.extCost_eq (n := 288) (by mszAt hM)]
    simp only [OwnerEvm.toNat_toB256', Nat.mod_eq_of_lt (show L < 115792089237316195423570985008687907853269984665640564039457584007913129639936 by omega), Nat.reduceMod, Nat.reducePow]
    rfl
  hpay 1000
  hwalk
  onorm
  have eS : Nat.toB256 (cdw sevm (cdw sevm 36 % 4294967296 + 4) % 4294967296 +
      115792089237316195423570985008687907853269984665640564039457584007913129639872) =
      Nat.toB256 (L + 64) := toB256_congr (by omega)
  rw [eS]
  have hacc := accessCost_le
    (x := (Nat.toB256 (sto b sevm.currentTarget (cdw sevm (cdw sevm 36 % 4294967296 + 68) * 2) /
      79228162514264337593543950336)).toAdr)
    (a := (afterSload sevm (afterSload sevm b (Nat.toB256 (cdw sevm (cdw sevm 36 % 4294967296 + 68) * 2)))
      (Nat.toB256 (cdw sevm (cdw sevm 36 % 4294967296 + 68) * 2 + 1))).accessedAddresses)
  simp only [gasColdAccountAccess, Nat.reducePow] at hacc
  have e : ∀ (x : Devm) k a, (afterSload sevm x k).state.getCode a = x.state.getCode a :=
    fun x k a => afterSload_getCode sevm x k a
  refine Halts.staticcall_code (V := V) (n := memExtSize 288 288 L) (out := toU8 (be 32 1)) hfork hdepth (by wroom)
    ?hg ?hn ?h32 ?hin ?hout ?hplain ?hpre ?hrun ?hV ?hacc ?k
  case hg =>
    rw [OwnerEvm.toNat_toB256']
    exact Nat.mod_eq_of_lt (by omega)
  case hn =>
    rw [Mem.size_write_of_size (n := 288) (len := L) (by mszAt hM) (by decide) (by simp only [sliceD_length])]
  case h32 => exact memExtSize_32 (by decide) _ _
  case hin =>
    simp only [OwnerEvm.toNat_toB256', Nat.reducePow, Nat.reduceMod, Nat.mod_eq_of_lt (show L + 64 < 115792089237316195423570985008687907853269984665640564039457584007913129639936 by omega)]
    rcases memExtSize_ge 288 288 L with h | h
    · omega
    · subst h; decide
  case hout =>
    simp only [OwnerEvm.toNat_toB256', Nat.reducePow, Nat.reduceMod]
    have := memExtSize_le (n := 288) (by decide) 288 L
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
    rw [e, e, digest_message_code _ _ _ _ _ _ hs]
    exact hrun
  case k =>
    intro d hpost hgas _
    have hrd := hpost.returnData
    have hd : 30000 ≤ d.gasLeft := by clear hplain hpre hpost hrd hrun; omega
    hpay 1000
    hwalk
    hby rx_bs (by decide)
    unfold t_084f_c4
    hwalk
    hby rx_bs (by rw [hrd]; decide)
    unfold t_0860_c4
    hwalk
    have hLe := memExtSize_le (n := 288) (by decide) 288 L
    have hL32 := memExtSize_32 (n := 288) (by decide) 288 L
    have hLge := memExtSize_ge 288 288 L
    refine Halts.withMem (P := fun M' => M'.size = memExtSize 288 288 L ∧ Mem.Wf M' ∧
      Bytes.toB256 (M'.read 0 32).1 = 1) ⟨?msz, ?mwf, ?mone⟩ fun M' ⟨hMs, hMwf, hM1⟩ => ?_
    case msz =>
      rw [Mem.size_write_of_size (n := memExtSize 288 288 L) (len := 32) ?e hL32
        (by simp only [List.length_take, toU8_length, be_length]; rfl)]
      · exact memExtSize_of_le hL32 (by simp only [OwnerEvm.toNat_toB256', Nat.reducePow, Nat.reduceMod]; omega)
      case e =>
        show memExtsSize _ _ = _
        rw [Mem.size_write_of_size (n := 288) (len := L) (by mszAt hM) (by decide) (by simp only [sliceD_length])]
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
    hby rx_mloadN (n := memExtSize 288 288 L) (i' := 0) rfl hMs hL32 (by omega) hM1 (by wroom)
    hwalk
    hby rx_branchTo_succ (by decide) rfl
    dsimp only
    simp only [List.set]
    exact query_tail_halts hfork hMs hL32 (by omega) (by simp only [List.length_cons, List.length_nil, List.length_set]; omega)
      (by omega)

set_option maxHeartbeats 2000000 in
set_option maxRecDepth 8000 in
/-- From where both forms meet: a message the Safe approved on-chain halts. -/
theorem query_approved_halts {sevm : Sevm} {b : Devm} {M : Mem} {G V H : Nat} {x : B256}
    (hfork : CoveredFork sevm.benvStat.fork) (hdepth : sevm.depth ≠ 0)
    (hM : M.size = 96) (hMwf : Mem.Wf M) (hHlt : H < 2 ^ 256)
    (hkind : cdw sevm (cdw sevm 36 % 2 ^ 32 + 36) = 3)
    (haddr : cdw sevm (cdw sevm 36 % 2 ^ 32 + 100) < 2 ^ 160)
    (hH : H = safeMessageHash (chainOf sevm) (cdw sevm (cdw sevm 36 % 2 ^ 32 + 100))
      (cdw sevm (cdw sevm 36 % 2 ^ 32 + 132)))
    (hsplain : getDelegatedCodeAddress (b.state.getCode
      (Nat.toB256 (cdw sevm (cdw sevm 36 % 2 ^ 32 + 100))).toAdr) = none)
    (hspre : sevm.benvStat.rules.isPrecomp
      (Nat.toB256 (cdw sevm (cdw sevm 36 % 2 ^ 32 + 100))).toAdr = false)
    {w : Nat} (hw : w ≠ 0) (hwlt : w < 2 ^ 256)
    (hsafe : Runs sevm (b.state.getCode (Nat.toB256 (cdw sevm (cdw sevm 36 % 2 ^ 32 + 100))).toAdr)
      (toU8 (be 4 0x5ae6bd37) ++ toU8 (be 32 H)) (toU8 (be 32 w)) V)
    (hG : 30000 + V + V / 63 ≤ G)
    (hGmax : G < 2 ^ 256) :
    Halts prog sevm (St b [Nat.toB256 H, x, Nat.toB256 (cdw sevm 0)] M G) t_062d_c4 := by
  have h_push0 := hfork.rules_push0
  have h_shifts := hfork.rules_shifts
  have h_chain := rules_chainid hfork
  have h4 := cdw_lt sevm 4
  have h36 := cdw_lt sevm 36
  simp only [Nat.reducePow] at hkind haddr hH hsplain hspre hsafe hG hHlt hwlt
  hpay 1000
  unfold t_062d_c4
  hwalk
  -- the Safe's word is an address
  hby rx_bs (by onorm; omega)
  unfold t_064a_c4
  hwalk
  hby rx_bz (by onorm; omega)
  unfold t_0659_c4
  hwalk
  hby rx_bs (by onorm; omega)
  unfold t_0665_c4
  hwalk
  hmstAt 96 3 hM
  hwalk
  hmstAt 96 3 hM
  hwalk
  hkecAt 96 42 hM
  hwalk
  hmstAt 96 9 hM
  hwalk
  hmstAt 160 3 hM
  hwalk
  hmstAt 160 3 hM
  hwalk
  hmstAt 160 3 hM
  hwalk
  hkecAt 160 48 hM
  hwalk
  hmstAt 160 3 hM
  hwalk
  hmstAt 160 3 hM
  hwalk
  hkecAt 160 48 hM
  hwalk
  hby rx_bs ?hashCond
  case hashCond =>
    onorm
    mem_simp
    rw [eip712_code, safeMessage_code]
    exact hH.symm
  unfold t_06de_c4
  hwalk
  hby rx_bz ?kind3
  case kind3 =>
    onorm
    first | omega | (rw [toB256_eq_zero_iff]; omega)
  unfold t_06e7_c4
  hwalk
  refine Halts.withMem (P := fun M' => M'.size = 160 ∧ Mem.Wf M') ⟨?asz, ?awf⟩ fun M1 ⟨hM1, hM1wf⟩ => ?_
  case asz => mszAt hM
  case awf => mem_disch
  hmstAt 160 3 hM1
  hwalk
  hmstAt 160 3 hM1
  hwalk
  onorm
  have hacc := accessCost_le
    (x := (Nat.toB256 (cdw sevm (cdw sevm 36 % 4294967296 + 100))).toAdr)
    (a := b.accessedAddresses)
  simp only [gasColdAccountAccess] at hacc
  refine Halts.staticcall_code (V := V) (n := 160) (out := toU8 (be 32 w)) hfork hdepth (by wroom)
    ?hg ?hn ?h32 ?hin ?hout hsplain hspre ?hrun ?hV ?hacc ?k
  case hg =>
    rw [OwnerEvm.toNat_toB256']
    exact Nat.mod_eq_of_lt (by omega)
  case hn => mszAt hM1
  case h32 => decide
  case hin => decide
  case hout => decide
  case hV =>
    unfold except64th
    omega
  case hacc => omega
  case hrun =>
    onorm
    mem_simp
    exact hsafe
  case k =>
    intro d hpost hgas _
    have hrd := hpost.returnData
    have hd : 10000 ≤ d.gasLeft := by clear hsplain hspre hpost hrd hsafe; omega
    hpay 1000
    hwalk
    hby rx_bs (by decide)
    unfold t_0703_c4
    hwalk
    hby rx_bs (by rw [hrd]; simp only [toU8_length, be_length]; decide)
    unfold t_070f_c4
    hwalk
    refine Halts.withMem (P := fun M' => M'.size = 160 ∧ Mem.Wf M' ∧ Bytes.toB256 (M'.read 0 32).1 = Nat.toB256 w)
      ⟨?msz, ?mwf, ?mw⟩ fun M' ⟨hMs, hMwf', hMw⟩ => ?_
    case msz =>
      rw [Mem.size_write_of_size (n := 160) (len := 32) ?e (by decide)
        (by simp only [List.length_take, toU8_length, be_length]; rfl)]
      · exact memExtSize_of_le (by decide) (by simp only [OwnerEvm.toNat_toB256', Nat.reducePow, Nat.reduceMod]; omega)
      case e =>
        show memExtsSize _ _ = _
        simp only [Mem.size_write_word_at, hM1, OwnerEvm.toNat_toB256', Nat.reducePow, Nat.reduceMod]
        exact memExtsSize_two (by decide) (by decide) (by decide)
    case mwf => mem_disch
    case mw =>
      simp only [OwnerEvm.toNat_toB256', Nat.reducePow, Nat.reduceMod]
      rw [List.take_of_length_le (by simp only [toU8_length, be_length]; omega)]
      mem_simp
    clear hrd hpost hgas
    hby rx_mloadN (n := 160) (i' := 0) rfl hMs (by decide) (by omega) hMw (by wroom)
    hwalk
    hby rx_branchTo_succ ?nz rfl
    case nz =>
      rw [ne_eq, toB256_eq_zero_iff]
      omega
    dsimp only
    simp only [List.set]
    exact query_tail_halts hfork hMs (by decide) (by omega) (by simp only [List.length_cons, List.length_nil]; omega)
      (by omega)

set_option maxHeartbeats 2000000 in
set_option maxRecDepth 8000 in
/-- From where both forms meet: a transaction signed by a one-time key of the slot's tree halts. -/
theorem query_tx_halts {sevm : Sevm} {b : Devm} {M : Mem} {G V H : Nat} {x : B256}
    (hfork : CoveredFork sevm.benvStat.fork) (hdepth : sevm.depth ≠ 0)
    (hM : M.size = 96) (hMwf : Mem.Wf M) (hHlt : H < 2 ^ 256)
    (hkind : cdw sevm (cdw sevm 36 % 2 ^ 32 + 36) < 2)
    (haddr : cdw sevm (cdw sevm 36 % 2 ^ 32 + 100) < 2 ^ 160)
    (hs : 1 ≤ cdw sevm (cdw sevm 36 % 2 ^ 32 + 68) ∧ cdw sevm (cdw sevm 36 % 2 ^ 32 + 68) ≤ 3)
    (hset : sto b sevm.currentTarget (cdw sevm (cdw sevm 36 % 2 ^ 32 + 68) * 2) % 2 ^ 24 ≠ 0)
    {t : Nat} (ht : sto b sevm.currentTarget (cdw sevm (cdw sevm 36 % 2 ^ 32 + 100) * 256 +
      cdw sevm (cdw sevm 36 % 2 ^ 32 + 68) + 2 ^ 255) = t)
    (hsame : t / 2 ^ 40 % 2 ^ 24 = sto b sevm.currentTarget (cdw sevm (cdw sevm 36 % 2 ^ 32 + 68) * 2) % 2 ^ 24)
    (hh : t % 256 ≠ 0) (hL : cdw sevm (cdw sevm 36 % 2 ^ 32 + 4) = t % 256 * 24 + 1592)
    (hH : H = safeTxHash (chainOf sevm) (cdw sevm (cdw sevm 36 % 2 ^ 32 + 100))
      ((sevm.data.sliceD (cdw sevm 36 % 2 ^ 32 + 132) 288 0).map UInt8.toNat) (cdw sevm (cdw sevm 36 % 2 ^ 32 + 420)))
    (hge : t / 256 % 2 ^ 32 ≤ cdw sevm (cdw sevm 36 % 2 ^ 32 + 420))
    (hrel : cdw sevm (cdw sevm 36 % 2 ^ 32 + 420) - t / 256 % 2 ^ 32 < 2 ^ (t % 256 - 1))
    (hwplain : getDelegatedCodeAddress (b.state.getCode
      (Nat.toB256 0xE26788f72565bff28a5cc7a34a82585203e8e6d2).toAdr) = none)
    (hwpre : sevm.benvStat.rules.isPrecomp (Nat.toB256 0xE26788f72565bff28a5cc7a34a82585203e8e6d2).toAdr = false)
    (hroot : t / 2 ^ 64 ≠ 0)
    (hwots : Runs sevm (b.state.getCode (Nat.toB256 0xE26788f72565bff28a5cc7a34a82585203e8e6d2).toAdr)
      (toU8 (be 4 0x1a926dff) ++ (toU8 (be 32 0x01af00000418) ++
        (toU8 (be 32 (seed (chainOf sevm) (ownerOf sevm) (cdw sevm (cdw sevm 36 % 2 ^ 32 + 100))
          ⟨cdw sevm (cdw sevm 36 % 2 ^ 32 + 68) - 1, by omega⟩ (t / 2 ^ 40 % 2 ^ 24) (t / 256 % 2 ^ 32))) ++
        (toU8 (be 32 ((cdw sevm (cdw sevm 36 % 2 ^ 32 + 420) - t / 256 % 2 ^ 32) * 2 +
          cdw sevm (cdw sevm 36 % 2 ^ 32 + 36))) ++
        (toU8 (be 32 H) ++ (toU8 (be 32 160) ++ (toU8 (be 32 (t % 256 * 24 + 1176)) ++
          sevm.data.sliceD (cdw sevm 36 % 2 ^ 32 + 452) (t % 256 * 24 + 1176) 0)))))))
      (toU8 (be 32 (t / 2 ^ 64 * 2 ^ 64))) V)
    (hG : 200000 + copyCost 352 224 (t % 256 * 24 + 1176) + V + V / 63 ≤ G)
    (hGmax : G < 2 ^ 256) :
    Halts prog sevm (St b [Nat.toB256 H, x, Nat.toB256 (cdw sevm 0)] M G) t_062d_c4 := by
  have h_push0 := hfork.rules_push0
  have h_shifts := hfork.rules_shifts
  have h_chain := rules_chainid hfork
  have h4 := cdw_lt sevm 4
  have h36 := cdw_lt sevm 36
  simp only [Nat.reducePow] at hkind haddr hs hset hG hHlt ht hsame hL hH hge hrel hroot hwots hwplain hwpre
  have htlt : t < 2 ^ 256 := by rw [← ht]; exact sto_lt _ _ _
  hpay 1000
  unfold t_062d_c4
  hwalk
  -- the Safe's word is an address
  hby rx_bs (by onorm; omega)
  unfold t_064a_c4
  hwalk
  hby rx_bs ?k01
  case k01 =>
    onorm
    first | omega | (rw [ne_eq, toB256_eq_zero_iff]; omega)
  unfold t_086d_c4
  hwalk
  hby rx_bs ?slot
  case slot =>
    onorm
    first | omega | (rw [ne_eq, toB256_eq_zero_iff]; omega)
  unfold t_08a0_c4
  hwalk
  refine Halts.sload hfork (by omega) (by wroom) fun _ _ _ => ?_
  hpay 1000
  hwalk
  hby rx_bs ?setting
  case setting =>
    onorm
    first | omega | (rw [ne_eq, toB256_eq_zero_iff]; omega)
  unfold t_08b3_c4
  hwalk
  refine Halts.sload hfork (by omega) (by wroom) fun _ _ _ => ?_
  hpay 1000
  hwalk
  onorm
  rw [ht]
  hby rx_bs (by simp only [hsame, ↓reduceIte]; decide)
  unfold t_08ef_c4
  hwalk
  hby rx_bs ?len
  case len =>
    onorm
    omega
  unfold t_090a_c4
  hwalk
  hmstAt 96 3 hM
  hwalk
  hby rx_calldatacopy (c := copyCost 96 32 320) ?cc rfl
  case cc =>
    rw [St.extCost_eq (n := 96) (by mszAt hM)]
    rfl
  refine Halts.withMem (P := fun M' => M'.size = 352 ∧ Mem.Wf M' ∧
      (M'.read 0 32).1 = toU8 (be 32 0xbb8310d486368db6bd6f849402fdd73ad53d316b5a4b2644ad6efe0f941286d8) ∧
      (M'.read 32 320).1 = sevm.data.sliceD (cdw sevm 36 % 2 ^ 32 + 132) 320 0)
    ⟨?tsz, ?twf, ?trd1, ?trd2⟩ fun M2 ⟨hM2, hM2wf, hM2a, hM2b⟩ => ?_
  case tsz =>
    rw [Mem.size_write_of_size (n := 96) (len := 320) (by mszAt hM) (by decide) (by simp only [sliceD_length]; rfl)]
    rfl
  case twf => mem_disch
  case trd1 =>
    onorm
    mem_simp
  case trd2 =>
    onorm
    mem_simp
  hwalk
  hkecAt 352 96 hM2
  hwalk
  hmstAt 352 3 hM2
  hwalk
  hmstAt 352 3 hM2
  hwalk
  hmstAt 352 3 hM2
  hwalk
  hmstAt 352 3 hM2
  hwalk
  hkecAt 352 48 hM2
  hwalk
  hmstAt 352 3 hM2
  hwalk
  hmstAt 352 3 hM2
  hwalk
  hkecAt 352 48 hM2
  hwalk
  hby rx_bs ?hashCond
  case hashCond =>
    onorm
    mem_simp
    rw [hM2a, hM2b, eip712_code, safeTx_code, hH]
    rfl
  unfold t_0986_c4
  hwalk
  hby rx_bs ?ge
  case ge =>
    onorm
    first | omega | (rw [ne_eq, toB256_eq_zero_iff]; omega)
  unfold t_09a2_c4
  hwalk
  hby rx_bs ?rel
  case rel =>
    onorm
    have hN := cdw_lt sevm (cdw sevm 36 % 4294967296 + 420)
    simp only [Nat.reducePow] at hN
    have hh' : t % 256 < 256 := Nat.mod_lt _ (by norm_num)
    clear ht hsame hL hH
    generalize cdw sevm (cdw sevm 36 % 4294967296 + 420) = N at hN hge hrel ⊢
    generalize t / 256 % 4294967296 = st at hge hrel ⊢
    generalize t % 256 = h at hh hh' hrel ⊢
    have e1 : (115792089237316195423570985008687907853269984665640564039457584007913129639936 + N - st) % 115792089237316195423570985008687907853269984665640564039457584007913129639936 = N - st := by omega
    have e2 : (h + 115792089237316195423570985008687907853269984665640564039457584007913129639935) % 115792089237316195423570985008687907853269984665640564039457584007913129639936 = h - 1 := by
      omega
    have lt : 2 ^ (h - 1) < 115792089237316195423570985008687907853269984665640564039457584007913129639936 :=
      calc 2 ^ (h - 1) < 2 ^ 256 := Nat.pow_lt_pow_right (by norm_num) (by omega)
        _ = _ := by norm_num
    rw [e1, e2, Nat.mod_eq_of_lt lt]
    exact hrel
  unfold t_09d5_c4
  hwalk
  refine Halts.withMem (P := fun M' => M'.size = 352 ∧ Mem.Wf M') ⟨?fsz, ?fwf⟩ fun M3 ⟨hM3, hM3wf⟩ => ?_
  case fsz => mszAt hM2
  case fwf => mem_disch
  clear hM2a hM2b hM2 hM2wf
  hmstAt 352 3 hM3
  hwalk
  hmstAt 352 3 hM3
  hwalk
  hmstAt 352 3 hM3
  hwalk
  hmstAt 352 3 hM3
  hwalk
  hmstAt 352 3 hM3
  hwalk
  hmstAt 352 3 hM3
  hwalk
  hmstAt 352 3 hM3
  hwalk
  hkecAt 352 72 hM3
  hwalk
  hmstAt 352 3 hM3
  hwalk
  hmstAt 352 3 hM3
  hwalk
  hmstAt 352 3 hM3
  hwalk
  hmstAt 352 3 hM3
  hwalk
  hmstAt 352 3 hM3
  hwalk
  hmstAt 352 3 hM3
  hwalk
  hmstAt 352 3 hM3
  hwalk
  onorm
  simp only [List.set]
  have eL : Nat.toB256 (cdw sevm (cdw sevm 36 % 4294967296 + 4) +
      115792089237316195423570985008687907853269984665640564039457584007913129639520) =
      Nat.toB256 (t % 256 * 24 + 1176) := toB256_congr (by omega)
  rw [eL]
  hpay copyCost 352 224 (t % 256 * 24 + 1176)
  have hh' : t % 256 < 256 := Nat.mod_lt _ (by norm_num)
  hby rx_calldatacopy (c := copyCost 352 224 (t % 256 * 24 + 1176)) ?cc rfl
  case cc =>
    rw [St.extCost_eq (n := 352) (by mszAt hM3)]
    simp only [OwnerEvm.toNat_toB256', Nat.mod_eq_of_lt (show t % 256 * 24 + 1176 < 115792089237316195423570985008687907853269984665640564039457584007913129639936 by omega), Nat.reduceMod,
      Nat.reducePow]
    rfl
  hpay 1000
  hwalk
  onorm
  have eS : Nat.toB256 (cdw sevm (cdw sevm 36 % 4294967296 + 4) +
      115792089237316195423570985008687907853269984665640564039457584007913129639716) =
      Nat.toB256 (t % 256 * 24 + 1176 + 196) := toB256_congr (by omega)
  rw [eS]
  have hacc := accessCost_le (x := (Nat.toB256 1292540822331977486508637737771098368793375205074).toAdr)
    (a := (afterSload sevm (afterSload sevm b (Nat.toB256 (cdw sevm (cdw sevm 36 % 4294967296 + 68) * 2)))
      (Nat.toB256 (cdw sevm (cdw sevm 36 % 4294967296 + 100) * 256 +
        cdw sevm (cdw sevm 36 % 4294967296 + 68) +
        57896044618658097711785492504343953926634992332820282019728792003956564819968))).accessedAddresses)
  simp only [gasColdAccountAccess] at hacc
  have e : ∀ (x : Devm) k a, (afterSload sevm x k).state.getCode a = x.state.getCode a :=
    fun x k a => afterSload_getCode sevm x k a
  have hLe := memExtSize_le (n := 352) (by decide) 224 (t % 256 * 24 + 1176)
  have hL32 := memExtSize_32 (n := 352) (by decide) 224 (t % 256 * 24 + 1176)
  have hLge := memExtSize_ge 352 224 (t % 256 * 24 + 1176)
  have hLlt : t % 256 * 24 + 1176 + 196 < 115792089237316195423570985008687907853269984665640564039457584007913129639936 := by omega
  refine Halts.staticcall_code (V := V) (n := memExtSize 352 224 (t % 256 * 24 + 1176))
    (out := toU8 (be 32 (t / 18446744073709551616 * 18446744073709551616))) hfork hdepth (by wroom)
    ?hg ?hn ?h32 ?hin ?hout ?hplain ?hpre ?hrun ?hV ?hacc ?kont
  case hg =>
    rw [OwnerEvm.toNat_toB256']
    exact Nat.mod_eq_of_lt (by omega)
  case hn =>
    rw [Mem.size_write_of_size (n := 352) (len := t % 256 * 24 + 1176) (by mszAt hM3) (by decide)
      (by simp only [sliceD_length])]
  case h32 => exact hL32
  case hin =>
    simp only [OwnerEvm.toNat_toB256', Nat.reducePow, Nat.reduceMod, Nat.mod_eq_of_lt hLlt]
    rcases hLge with h | h
    · omega
    · omega
  case hout =>
    simp only [OwnerEvm.toNat_toB256', Nat.reducePow, Nat.reduceMod]
    omega
  case hplain =>
    rw [e, e]
    exact hwplain
  case hpre => exact hwpre
  case hV =>
    unfold except64th
    omega
  case hacc => omega
  case hrun =>
    simp only [OwnerEvm.toNat_toB256', Nat.reducePow, Nat.reduceMod, Nat.mod_eq_of_lt hLlt]
    rw [read_wots_in]
    mem_simp
    have eD : be 32 ((115792089237316195423570985008687907853269984665640564039457584007913129639936 + cdw sevm (cdw sevm 36 % 4294967296 + 420) - t / 256 % 4294967296) * 2 +
          cdw sevm (cdw sevm 36 % 4294967296 + 36)) =
        be 32 ((cdw sevm (cdw sevm 36 % 4294967296 + 420) - t / 256 % 4294967296) * 2 +
          cdw sevm (cdw sevm 36 % 4294967296 + 36)) := by
      rw [← be_mod 32 ((115792089237316195423570985008687907853269984665640564039457584007913129639936 + cdw sevm (cdw sevm 36 % 4294967296 + 420) - t / 256 % 4294967296) * 2 +
          cdw sevm (cdw sevm 36 % 4294967296 + 36)), ← be_mod 32 ((cdw sevm (cdw sevm 36 % 4294967296 + 420) -
          t / 256 % 4294967296) * 2 + cdw sevm (cdw sevm 36 % 4294967296 + 36))]
      congr 1
      simp only [Nat.reducePow]
      omega
    rw [e, e, eD, ← hsame, seed_code _ _ _ _ _ _ hs]
    exact hwots
  case kont =>
    intro d hpost hgas _
    have hrd := hpost.returnData
    have hd : 10000 ≤ d.gasLeft := by clear hwplain hwpre hpost hrd hwots; omega
    hpay 1000
    hwalk
    hby rx_bs (by decide)
    unfold t_0ab7_c4
    hwalk
    hby rx_bs (by rw [hrd]; simp only [toU8_length, be_length]; decide)
    unfold t_0ac5_c4
    hwalk
    have hrlt : t / 18446744073709551616 * 18446744073709551616 < 115792089237316195423570985008687907853269984665640564039457584007913129639936 := by omega
    refine Halts.withMem (P := fun M' => M'.size = memExtSize 352 224 (t % 256 * 24 + 1176) ∧ Mem.Wf M' ∧
      Bytes.toB256 (M'.read 0 32).1 = Nat.toB256 (t / 18446744073709551616 * 18446744073709551616))
      ⟨?msz, ?mwf, ?mw⟩ fun M' ⟨hMs, hMwf', hMw⟩ => ?_
    case msz =>
      rw [Mem.size_write_of_size (n := memExtSize 352 224 (t % 256 * 24 + 1176)) (len := 32) ?e hL32
        (by simp only [List.length_take, toU8_length, be_length]; rfl)]
      · exact memExtSize_of_le hL32 (by simp only [OwnerEvm.toNat_toB256', Nat.reducePow, Nat.reduceMod]; omega)
      case e =>
        show memExtsSize _ _ = _
        rw [Mem.size_write_of_size (n := 352) (len := t % 256 * 24 + 1176) (by mszAt hM3) (by decide)
          (by simp only [sliceD_length])]
        simp only [OwnerEvm.toNat_toB256', Nat.reducePow, Nat.reduceMod, Nat.mod_eq_of_lt hLlt]
        refine memExtsSize_two hL32 ?_ (by omega)
        rcases hLge with h | h
        · omega
        · omega
    case mwf => mem_disch
    case mw =>
      simp only [OwnerEvm.toNat_toB256', Nat.reducePow, Nat.reduceMod]
      rw [List.take_of_length_le (by simp only [toU8_length, be_length]; omega)]
      mem_simp
    clear hrd hpost hgas
    hby rx_mloadN (n := memExtSize 352 224 (t % 256 * 24 + 1176)) (i' := 0) rfl hMs hL32 (by omega) hMw (by wroom)
    hwalk
    hby rx_bs ?nz
    case nz =>
      rw [ne_eq, toB256_eq_zero_iff]
      omega
    unfold t_0ad2_c4
    hwalk
    hby rx_bs ?eqroot
    case eqroot =>
      onorm
      exact not_false
    unfold t_0aff_c4
    hwalk
    refine Halts.mstoreIn (i' := 0) ?hi hMs hL32 (by omega) fun M2 hM2 => ?_
    case hi => rfl
    hwalk
    exact Halts.returnIn (i' := 0) (sz' := 32) rfl rfl hM2 hL32 (by omega)

set_option maxHeartbeats 2000000 in
/-- `isValidSignature(bytes32, bytes)` reaches the place both forms meet, with the hash asked on the stack. -/
theorem query_entry32_halts {sevm : Sevm} {b : Devm} {G : Nat}
    (hfork : CoveredFork sevm.benvStat.fork) (hv : sevm.value = 0)
    (hsel : selector sevm = 0x1626ba7e)
    (hG : 5000 ≤ G)
    (hcore : ∀ x M G', M.size = 96 → Mem.Wf M → G' ≤ G → G ≤ G' + 5000 →
      Halts prog sevm (St b [Nat.toB256 (cdw sevm 4), x, Nat.toB256 (cdw sevm 0)] M G') t_062d_c4) :
    Halts prog sevm (St b [] Mem.empty G) t_0000_c0 := by
  have h_push0 := hfork.rules_push0
  have h_shifts := hfork.rules_shifts
  have h4 := cdw_lt sevm 4
  have hc0 := cdw_lt sevm 0
  unfold selector at hsel
  simp only [Nat.reducePow] at hsel h4 hc0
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
  unfold t_021f_c0
  hwalk
  hby rx_bs (by onorm; omega)
  unfold t_03d0_c0
  hwalk
  hby rx_bs (by onorm; omega)
  unfold t_05f2_c0
  hwalk
  hby rx_branchTo_succ (by onorm; omega) rfl
  dsimp only
  onorm
  exact hcore _ _ _ (by msz) (by mem_disch) (by omega) (by omega)

set_option maxHeartbeats 2000000 in
/-- Safe's form up to v1.4.1, `isValidSignature(bytes, bytes)` with 66 bytes of data, reaches the place both forms
meet with the hash of those bytes on the stack. -/
theorem query_entry66_halts {sevm : Sevm} {b : Devm} {G : Nat}
    (hfork : CoveredFork sevm.benvStat.fork) (hv : sevm.value = 0)
    (hsel : selector sevm = 0x20c13b0b)
    (hlen : cdw sevm ((cdw sevm 4 + 4) % 2 ^ 256) = 66)
    (hG : 5000 ≤ G)
    (hcore : ∀ x M G', M.size = 96 → Mem.Wf M → G' ≤ G → G ≤ G' + 5000 →
      Halts prog sevm (St b [Nat.toB256 (kec (sevm.data.sliceD ((cdw sevm 4 + 36) % 2 ^ 256) 66 0)), x,
        Nat.toB256 (cdw sevm 0)] M G') t_062d_c4) :
    Halts prog sevm (St b [] Mem.empty G) t_0000_c0 := by
  have h_push0 := hfork.rules_push0
  have h_shifts := hfork.rules_shifts
  have h4 := cdw_lt sevm 4
  have hc0 := cdw_lt sevm 0
  unfold selector at hsel
  simp only [Nat.reducePow] at hsel h4 hc0 hlen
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
  unfold t_021f_c0
  hwalk
  hby rx_bs (by onorm; omega)
  unfold t_03d0_c0
  hwalk
  hby rx_bs (by onorm; omega)
  unfold t_05f2_c0
  hwalk
  hby rx_btz ?not32
  case not32 =>
    onorm
    omega
  unfold t_0601_c0
  hwalk
  hby rx_bs (by onorm; omega)
  unfold t_060f_c0
  hwalk
  hby rx_bs (by onorm; omega)
  unfold t_061f_c0
  hwalk
  hby rx_calldatacopy (c := 12) ?cc rfl
  case cc =>
    rw [St.extCost_eq (n := 96) (by msz)]
    rfl
  hwalk
  hby rx_keccakN (n := 96) (c := 48) rfl rfl ?ksz (by decide) (by decide) (by decide) rfl (by wroom)
  case ksz =>
    rw [Mem.size_write_of_size (n := 96) (len := 66) (by msz) (by decide) (by simp only [sliceD_length]; rfl)]
    rfl
  onorm
  simp (disch := mem_disch) only [read_write_self]
  refine hcore _ _ _ ?esz (by mem_disch) (by omega) (by omega)
  case esz =>
    rw [Mem.size_write_of_size (n := 96) (len := 66) (by msz) (by decide) (by simp only [sliceD_length])]
    rfl

/-- The two forms of `isValidSignature` the code answers: `(bytes32, bytes)`, and `(bytes, bytes)` with 66 bytes of
data. -/
def QueryForm (sevm : Sevm) : Prop :=
  selector sevm = 0x1626ba7e ∨ (selector sevm = 0x20c13b0b ∧ cdw sevm ((cdw sevm 4 + 4) % 2 ^ 256) = 66)

theorem asked_lt (sevm : Sevm) : asked sevm < 2 ^ 256 := by
  unfold asked
  split
  · exact cdw_lt sevm 4
  · unfold kec
    exact B256.toNat_lt _

/-- Either form reaches the place both forms meet, with the hash asked on the stack. -/
theorem query_entry_halts {sevm : Sevm} {b : Devm} {G : Nat}
    (hfork : CoveredFork sevm.benvStat.fork) (hv : sevm.value = 0) (hform : QueryForm sevm) (hG : 5000 ≤ G)
    (hcore : ∀ x M G', M.size = 96 → Mem.Wf M → G' ≤ G → G ≤ G' + 5000 →
      Halts prog sevm (St b [Nat.toB256 (asked sevm), x, Nat.toB256 (cdw sevm 0)] M G') t_062d_c4) :
    Halts prog sevm (St b [] Mem.empty G) t_0000_c0 := by
  rcases hform with h | ⟨h, hl⟩
  · have ha : asked sevm = cdw sevm 4 := by
      unfold asked
      rw [if_pos h]
    rw [ha] at hcore
    exact query_entry32_halts hfork hv h hG hcore
  · have ha : asked sevm = kec (sevm.data.sliceD ((cdw sevm 4 + 36) % 2 ^ 256) 66 0) := by
      unfold asked
      rw [if_neg (by rw [h]; decide)]
    rw [ha] at hcore
    exact query_entry66_halts hfork hv h hl hG hcore

/-- **A message signed by a slot's key is answered.** -/
theorem query_message_succeeds {sevm : Sevm} {pre : Devm} {V : Nat} (image : sevm.code = code)
    (fresh : Exec.FreshEntry sevm pre) (fork : CoveredFork sevm.benvStat.fork)
    (hv : sevm.value = 0) (hdepth : sevm.depth ≠ 0) (hform : QueryForm sevm)
    (hkind : cdw sevm (cdw sevm 36 % 2 ^ 32 + 36) = 2)
    (haddr : cdw sevm (cdw sevm 36 % 2 ^ 32 + 100) < 2 ^ 160)
    (hH : asked sevm = safeMessageHash (chainOf sevm) (cdw sevm (cdw sevm 36 % 2 ^ 32 + 100))
      (cdw sevm (cdw sevm 36 % 2 ^ 32 + 132)))
    (hs : 1 ≤ cdw sevm (cdw sevm 36 % 2 ^ 32 + 68) ∧ cdw sevm (cdw sevm 36 % 2 ^ 32 + 68) ≤ 3)
    (hset : sto pre sevm.currentTarget (cdw sevm (cdw sevm 36 % 2 ^ 32 + 68) * 2) % 2 ^ 24 ≠ 0)
    (hlen : 128 ≤ cdw sevm (cdw sevm 36 % 2 ^ 32 + 4) % 2 ^ 32)
    (hplain : getDelegatedCodeAddress (pre.state.getCode
      (Nat.toB256 (sto pre sevm.currentTarget (cdw sevm (cdw sevm 36 % 2 ^ 32 + 68) * 2) / 2 ^ 96)).toAdr) = none)
    (hpre : sevm.benvStat.rules.isPrecomp
      (Nat.toB256 (sto pre sevm.currentTarget (cdw sevm (cdw sevm 36 % 2 ^ 32 + 68) * 2) / 2 ^ 96)).toAdr = false)
    (hrun : VerifierRuns sevm pre (sto pre sevm.currentTarget (cdw sevm (cdw sevm 36 % 2 ^ 32 + 68) * 2) / 2 ^ 96)
      (sto pre sevm.currentTarget (cdw sevm (cdw sevm 36 % 2 ^ 32 + 68) * 2 + 1))
      (digest (.message (chainOf sevm) (ownerOf sevm) (cdw sevm (cdw sevm 36 % 2 ^ 32 + 100))
        ⟨cdw sevm (cdw sevm 36 % 2 ^ 32 + 68) - 1, by omega⟩
        (sto pre sevm.currentTarget (cdw sevm (cdw sevm 36 % 2 ^ 32 + 68) * 2) % 2 ^ 24) (asked sevm)))
      (List.sliceD sevm.data (cdw sevm 36 % 2 ^ 32 + 164) (cdw sevm (cdw sevm 36 % 2 ^ 32 + 4) % 2 ^ 32 - 128) 0) V)
    (hG : 95000 + copyCost 288 288 (cdw sevm (cdw sevm 36 % 2 ^ 32 + 4) % 2 ^ 32 - 128) + V + V / 63 ≤ pre.gasLeft)
    (hGmax : pre.gasLeft < 2 ^ 256) :
    ∃ post, Nonempty (Exec 0 sevm pre (.ok post)) ∧ ∀ out, Exec 0 sevm pre out → out = .ok post := by
  obtain ⟨p, hp⟩ := query_entry_halts fork hv hform (b := pre) (G := pre.gasLeft) (by omega)
    fun _ _ _ hM hMwf hle hge => query_message_halts fork hdepth hM hMwf (asked_lt sevm) hkind haddr hH hs hset hlen
      hplain hpre hrun (by omega) (by omega)
  rw [← St.self fresh.1 fresh.2] at hp
  obtain ⟨ex⟩ := lift_exact cert_check jumps_ok image fork.shanghaiOnwards ⟨t_0000_c0, rfl, hp⟩
  exact ⟨p, ⟨ex⟩, fun _ e => Exec.result_unique e ex⟩

/-- **A message the Safe approved on-chain is answered.** -/
theorem query_approved_succeeds {sevm : Sevm} {pre : Devm} {V : Nat} (image : sevm.code = code)
    (fresh : Exec.FreshEntry sevm pre) (fork : CoveredFork sevm.benvStat.fork)
    (hv : sevm.value = 0) (hdepth : sevm.depth ≠ 0) (hform : QueryForm sevm)
    (hkind : cdw sevm (cdw sevm 36 % 2 ^ 32 + 36) = 3)
    (haddr : cdw sevm (cdw sevm 36 % 2 ^ 32 + 100) < 2 ^ 160)
    (hH : asked sevm = safeMessageHash (chainOf sevm) (cdw sevm (cdw sevm 36 % 2 ^ 32 + 100))
      (cdw sevm (cdw sevm 36 % 2 ^ 32 + 132)))
    (hsplain : getDelegatedCodeAddress (pre.state.getCode
      (Nat.toB256 (cdw sevm (cdw sevm 36 % 2 ^ 32 + 100))).toAdr) = none)
    (hspre : sevm.benvStat.rules.isPrecomp (Nat.toB256 (cdw sevm (cdw sevm 36 % 2 ^ 32 + 100))).toAdr = false)
    {w : Nat} (hw : w ≠ 0) (hwlt : w < 2 ^ 256)
    (hsafe : Runs sevm (pre.state.getCode (Nat.toB256 (cdw sevm (cdw sevm 36 % 2 ^ 32 + 100))).toAdr)
      (toU8 (be 4 0x5ae6bd37) ++ toU8 (be 32 (asked sevm))) (toU8 (be 32 w)) V)
    (hG : 35000 + V + V / 63 ≤ pre.gasLeft) (hGmax : pre.gasLeft < 2 ^ 256) :
    ∃ post, Nonempty (Exec 0 sevm pre (.ok post)) ∧ ∀ out, Exec 0 sevm pre out → out = .ok post := by
  obtain ⟨p, hp⟩ := query_entry_halts fork hv hform (b := pre) (G := pre.gasLeft) (by omega)
    fun _ _ _ hM hMwf hle hge => query_approved_halts fork hdepth hM hMwf (asked_lt sevm) hkind haddr hH hsplain hspre
      hw hwlt hsafe (by omega) (by omega)
  rw [← St.self fresh.1 fresh.2] at hp
  obtain ⟨ex⟩ := lift_exact cert_check jumps_ok image fork.shanghaiOnwards ⟨t_0000_c0, rfl, hp⟩
  exact ⟨p, ⟨ex⟩, fun _ e => Exec.result_unique e ex⟩

/-- **A transaction signed by a one-time key of the slot's tree is answered.** `t` is the tree's word: its root
(the top 192 bits), setting, first nonce and height `t % 256`. -/
theorem query_tx_succeeds {sevm : Sevm} {pre : Devm} {V : Nat} (image : sevm.code = code)
    (fresh : Exec.FreshEntry sevm pre) (fork : CoveredFork sevm.benvStat.fork)
    (hv : sevm.value = 0) (hdepth : sevm.depth ≠ 0) (hform : QueryForm sevm)
    (hkind : cdw sevm (cdw sevm 36 % 2 ^ 32 + 36) < 2)
    (haddr : cdw sevm (cdw sevm 36 % 2 ^ 32 + 100) < 2 ^ 160)
    (hs : 1 ≤ cdw sevm (cdw sevm 36 % 2 ^ 32 + 68) ∧ cdw sevm (cdw sevm 36 % 2 ^ 32 + 68) ≤ 3)
    (hset : sto pre sevm.currentTarget (cdw sevm (cdw sevm 36 % 2 ^ 32 + 68) * 2) % 2 ^ 24 ≠ 0)
    {t : Nat} (ht : sto pre sevm.currentTarget (cdw sevm (cdw sevm 36 % 2 ^ 32 + 100) * 256 +
      cdw sevm (cdw sevm 36 % 2 ^ 32 + 68) + 2 ^ 255) = t)
    (hsame : t / 2 ^ 40 % 2 ^ 24 = sto pre sevm.currentTarget (cdw sevm (cdw sevm 36 % 2 ^ 32 + 68) * 2) % 2 ^ 24)
    (hh : t % 256 ≠ 0) (hL : cdw sevm (cdw sevm 36 % 2 ^ 32 + 4) = t % 256 * 24 + 1592)
    (hH : asked sevm = safeTxHash (chainOf sevm) (cdw sevm (cdw sevm 36 % 2 ^ 32 + 100))
      ((sevm.data.sliceD (cdw sevm 36 % 2 ^ 32 + 132) 288 0).map UInt8.toNat) (cdw sevm (cdw sevm 36 % 2 ^ 32 + 420)))
    (hge : t / 256 % 2 ^ 32 ≤ cdw sevm (cdw sevm 36 % 2 ^ 32 + 420))
    (hrel : cdw sevm (cdw sevm 36 % 2 ^ 32 + 420) - t / 256 % 2 ^ 32 < 2 ^ (t % 256 - 1))
    (hwplain : getDelegatedCodeAddress (pre.state.getCode
      (Nat.toB256 0xE26788f72565bff28a5cc7a34a82585203e8e6d2).toAdr) = none)
    (hwpre : sevm.benvStat.rules.isPrecomp (Nat.toB256 0xE26788f72565bff28a5cc7a34a82585203e8e6d2).toAdr = false)
    (hroot : t / 2 ^ 64 ≠ 0)
    (hwots : Runs sevm (pre.state.getCode (Nat.toB256 0xE26788f72565bff28a5cc7a34a82585203e8e6d2).toAdr)
      (toU8 (be 4 0x1a926dff) ++ (toU8 (be 32 0x01af00000418) ++
        (toU8 (be 32 (seed (chainOf sevm) (ownerOf sevm) (cdw sevm (cdw sevm 36 % 2 ^ 32 + 100))
          ⟨cdw sevm (cdw sevm 36 % 2 ^ 32 + 68) - 1, by omega⟩ (t / 2 ^ 40 % 2 ^ 24) (t / 256 % 2 ^ 32))) ++
        (toU8 (be 32 ((cdw sevm (cdw sevm 36 % 2 ^ 32 + 420) - t / 256 % 2 ^ 32) * 2 + cdw sevm (cdw sevm 36 % 2 ^ 32 + 36))) ++
        (toU8 (be 32 (asked sevm)) ++ (toU8 (be 32 160) ++ (toU8 (be 32 (t % 256 * 24 + 1176)) ++
          sevm.data.sliceD (cdw sevm 36 % 2 ^ 32 + 452) (t % 256 * 24 + 1176) 0)))))))
      (toU8 (be 32 (t / 2 ^ 64 * 2 ^ 64))) V)
    (hG : 205000 + copyCost 352 224 (t % 256 * 24 + 1176) + V + V / 63 ≤ pre.gasLeft)
    (hGmax : pre.gasLeft < 2 ^ 256) :
    ∃ post, Nonempty (Exec 0 sevm pre (.ok post)) ∧ ∀ out, Exec 0 sevm pre out → out = .ok post := by
  obtain ⟨p, hp⟩ := query_entry_halts fork hv hform (b := pre) (G := pre.gasLeft) (by omega)
    fun _ _ _ hM hMwf hle hge' => query_tx_halts fork hdepth hM hMwf (asked_lt sevm) hkind haddr hs hset ht hsame hh hL hH
      hge hrel hwplain hwpre hroot hwots (by omega) (by omega)
  rw [← St.self fresh.1 fresh.2] at hp
  obtain ⟨ex⟩ := lift_exact cert_check jumps_ok image fork.shanghaiOnwards ⟨t_0000_c0, rfl, hp⟩
  exact ⟨p, ⟨ex⟩, fun _ e => Exec.result_unique e ex⟩

end OwnerEvm
