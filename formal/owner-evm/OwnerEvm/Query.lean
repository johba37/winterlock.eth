import OwnerEvm.Call

/-!
# `isValidSignature`

A successful query leaves every account's storage as it was, returns the call's own selector, and is one of the
model's three queries that counts for the Safe: a message the Safe approved on-chain, a message signed by a slot's
key, or a transaction signed by a one-time key of the slot's tree. The hash asked about is Safe's hash of that
message or transaction, on this chain and for that Safe.
-/

namespace OwnerEvm

open Jaune Blanc Blanc.Lift Blanc.Lift.AdminOwner

/-- EIP-712's last hash, as the code lays it out: the two bytes `0x1901`, the domain separator, the struct hash. -/
theorem eip712_code (chain safe sh : Nat) :
    kec (toU8 (be 2 6401) ++
      (toU8 (be 32 (kec (toU8 (be 32 0x47e79534a245952e8b16893a336b85a3d9ea9fa8c573f3d803afb92a79469218) ++
        (toU8 (be 32 chain) ++ toU8 (be 32 safe))))) ++ toU8 (be 32 sh))) = eip712 chain safe sh := by
  simp only [← toU8_append, kec_toU8, eip712, DOMAIN_TYPEHASH, List.append_assoc]

/-- The struct hash of a `SafeMessage`. -/
theorem safeMessage_code (chain safe m : Nat) :
    eip712 chain safe (kec (toU8 (be 32 0x60b3cbf8b4a223d68d641b3b6ddf9a298e7f33710cf3d3a9d1146b5a6150fbca) ++
      toU8 (be 32 m))) = safeMessageHash chain safe m := by
  simp only [← toU8_append, kec_toU8, safeMessageHash, SAFE_MSG_TYPEHASH]

/-- The message digest, as the code lays it out in memory. -/
theorem digest_message_code (chain owner safe s setting hash : Nat) (hs : 1 ≤ s ∧ s ≤ 3) :
    kec (toU8 (be 32 0x8160f159f7e9b3a2b056683d91123182ba9a8aaad7545487da29f367ce66e11a) ++
      (toU8 (be 32 chain) ++ (toU8 (be 32 owner) ++ (toU8 (be 32 safe) ++ (toU8 (be 32 s) ++
        (toU8 (be 32 setting) ++ toU8 (be 32 hash))))))) =
      digest (.message chain owner safe ⟨s - 1, by omega⟩ setting hash) := by
  have hs' : s - 1 + 1 = s := by omega
  simp only [← toU8_append, kec_toU8, digest, MESSAGE_DOMAIN, hs', List.append_assoc]

/-- A tree's public seed, as the code lays it out in memory. -/
theorem seed_code (chain owner safe s setting start : Nat) (hs : 1 ≤ s ∧ s ≤ 3) :
    kec (toU8 (be 32 0xba0d94f19c4cc5429620f39e1db22c4fb0319ee24dace11b05e78316fb092eeb) ++
      (toU8 (be 32 chain) ++ (toU8 (be 32 owner) ++ (toU8 (be 32 safe) ++ (toU8 (be 32 s) ++
        (toU8 (be 32 setting) ++ toU8 (be 32 start))))))) / 340282366920938463463374607431768211456 =
      seed chain owner safe ⟨s - 1, by omega⟩ setting start := by
  have hs' : s - 1 + 1 = s := by omega
  simp only [← toU8_append, kec_toU8, seed, SEED_DOMAIN, hs', List.append_assoc, Nat.reducePow]

/-- Safe's hash of a transaction, as the code reads its ten words from calldata. -/
theorem safeTx_code (chain safe : Nat) (data : Bytes) (k : Nat) :
    eip712 chain safe (kec (toU8 (be 32 0xbb8310d486368db6bd6f849402fdd73ad53d316b5a4b2644ad6efe0f941286d8) ++
      data.sliceD k 320 0)) =
      safeTxHash chain safe ((data.sliceD k 288 0).map UInt8.toNat) (Bytes.toNat (data.sliceD (k + 288) 32 0)) := by
  unfold safeTxHash
  apply congrArg (eip712 chain safe)
  have h32 : data.sliceD (k + 288) 32 0 = toU8 (be 32 (Bytes.toNat (data.sliceD (k + 288) 32 0))) := by
    have := eq_be_toNat (data.sliceD (k + 288) 32 0)
    rwa [sliceD_length] at this
  have hsplit : data.sliceD k 320 0 = data.sliceD k 288 0 ++ data.sliceD (k + 288) 32 0 := slice_split data k 288 32
  rw [hsplit, ← kec_toU8, toU8_append, toU8_append, toU8_map, ← h32, SAFE_TX_TYPEHASH, List.append_assoc]

/-- A height that leaves a nonce below `2 ^ (height - 1)` is not 0, and the bound is that power. -/
theorem height_pos {h r : Nat} (hh : h < 256)
    (hr : r < 2 ^ ((h + 115792089237316195423570985008687907853269984665640564039457584007913129639935) %
      115792089237316195423570985008687907853269984665640564039457584007913129639936) %
      115792089237316195423570985008687907853269984665640564039457584007913129639936) :
    h ≠ 0 ∧ r < 2 ^ (h - 1) := by
  by_cases h0 : h = 0
  · exfalso
    subst h0
    have e : (0 + 115792089237316195423570985008687907853269984665640564039457584007913129639935) %
        115792089237316195423570985008687907853269984665640564039457584007913129639936 =
        256 + 115792089237316195423570985008687907853269984665640564039457584007913129639679 := by norm_num
    have z : ∀ k : Nat, 2 ^ (256 + k) %
        115792089237316195423570985008687907853269984665640564039457584007913129639936 = 0 := by
      intro k
      rw [Nat.pow_add]
      exact Nat.mul_mod_right _ _
    rw [e, z] at hr
    exact Nat.not_lt_zero _ hr
  · refine ⟨h0, ?_⟩
    have e : (h + 115792089237316195423570985008687907853269984665640564039457584007913129639935) %
        115792089237316195423570985008687907853269984665640564039457584007913129639936 = h - 1 := by omega
    have lt : 2 ^ (h - 1) < 115792089237316195423570985008687907853269984665640564039457584007913129639936 :=
      calc 2 ^ (h - 1) < 2 ^ 256 := Nat.pow_lt_pow_right (by norm_num) (by omega)
        _ = _ := by norm_num
    rw [e, Nat.mod_eq_of_lt lt] at hr
    exact hr

/-- The end of every query that counts: the call's selector, in place, is returned. -/
theorem query_tail {sevm : Sevm} {b post : Devm} {s0 s1 s2 s3 s4 : B256} {S : List B256} {M : Mem} {G : Nat}
    (runC : SFunc.RunCut prog sevm []
      (St b (s0 :: s1 :: s2 :: s3 :: s4 :: Nat.toB256 (cdw sevm 0) :: S) M G) t_0698_c5
      (.done (.halted post))) (hM : Mem.Wf M) :
    post.output = toU8 (be 32 (selector sevm * 2 ^ 224)) ∧ ∀ a, Devm.getStor post a = Devm.getStor b a := by
  ow at runC
  obtain ⟨post', hr, hout, hstor, _⟩ := ric_return runC
  injection hr with hr
  injection hr with hr
  subst hr
  refine ⟨?_, hstor⟩
  rw [hout]
  have hc0 := cdw_lt sevm 0
  onorm
  mem_simp
  unfold selector
  simp only [Nat.reducePow]

set_option maxHeartbeats 2000000 in
/-- The query, from the place both forms of `isValidSignature` reach with the hash `H` on the stack. -/
theorem query_core {sevm : Sevm} {pre post : Devm} {w : Owner.World} {e : Owner.Env}
    (fork : CoveredFork sevm.benvStat.fork) (sound : Sound w e sevm pre) {H : Nat} (hH : H < 2 ^ 256) {x : B256}
    {M : Mem} (hM : Mem.Wf M) {G : Nat}
    (runC : SFunc.RunCut prog sevm [] (St pre [Nat.toB256 H, x, Nat.toB256 (cdw sevm 0)] M G) t_05a2_c4
      (.done (.halted post))) :
    (∀ a, Devm.getStor post a = Devm.getStor pre a) ∧ post.output = toU8 (be 32 (selector sevm * 2 ^ 224)) ∧
      ∃ q, Owner.counts w e (stateOf (sto pre sevm.currentTarget)) q = true ∧ About e.chain q H := by
  have hS : ShanghaiOnwards sevm.benvStat.fork := fork.shanghaiOnwards
  simp only [Nat.reducePow] at hH
  ow at runC
  rcases ric_branch runC with ⟨hkind, _, runC⟩ | ⟨hkind, _, runC⟩
  · -- a message
    ow at runC
    obr runC with hk3
    ow at runC
    okec at runC
    onorm at runC
    mem_simp at runC
    ow at runC
    okec at runC
    onorm at runC
    mem_simp at runC
    ow at runC
    okec at runC
    onorm at runC
    mem_simp at runC
    ow at runC
    obr runC with hhash
    ow at runC
    onorm at runC hkind hk3 hhash
    rw [eip712_code, safeMessage_code, ← sound.chain] at hhash
    rcases ric_branch runC with ⟨hap, _, runC⟩ | ⟨hap, _, runC⟩
    · -- approved on-chain
      clear hap hkind hk3
      ow at runC
      ocall runC with d1 flag out hpost hlen hans hcode
      ow at runC
      obr runC with hok
      ow at runC
      obr runC with hrds
      ow at runC
      rcases ric_branchTo (by decide) rfl runC with ⟨hnz, _, runC⟩ | ⟨hnz, _, runC⟩
      · exact (SFunc.RunCutP.false_of_noOk runC (by decide)).elim
      have h1 : flag = 1 := hpost.flag.resolve_left hok
      have hrds' := eqCheck_ne_zero hrds
      rw [hpost.returnData] at hrds'
      have hout32 : out.length = 32 := out_length hlen (by norm_num) (by rw [hrds']; rfl)
      onorm at hnz
      rw [List.take_of_length_le (Nat.le_of_eq hout32)] at hnz
      mem_simp at hnz
      have hans' := hans h1
      clear hans hrds hrds' hok
      onorm at hans'
      mem_simp at hans'
      have happ := sound.approved_of (SameContracts.refl pre) _ _ hans' hout32 hnz
      clear hans' hcode
      obtain ⟨hout, hstor⟩ := query_tail runC (by mem_disch)
      exact ⟨fun a => (hstor a).trans (hpost.stor a), hout, .approved _ _, happ, rfl, _, hhash.symm⟩
    · -- signed by a slot's key
      ow at runC
      obr runC with hslot
      ow at runC
      obr runC with hsetting
      ow at runC
      obr runC with hlen128
      ow at runC
      okec at runC
      onorm at runC hslot hsetting hlen128
      mem_simp at runC
      ow at runC
      ocall runC with d1 flag out hpost hlen hans hcode
      ow at runC
      obr runC with hok
      ow at runC
      obr runC with hrds
      ow at runC
      rcases ric_branchTo (by decide) rfl runC with ⟨hone, _, runC⟩ | ⟨hone, _, runC⟩
      · exact (SFunc.RunCutP.false_of_noOk runC (by decide)).elim
      have h1 : flag = 1 := hpost.flag.resolve_left hok
      have hrds' := eqCheck_ne_zero hrds
      rw [hpost.returnData] at hrds'
      have hout32 : out.length = 32 := out_length hlen (by norm_num) (by rw [hrds']; rfl)
      have hone' := eqCheck_ne_zero hone
      onorm at hone'
      rw [List.take_of_length_le (Nat.le_of_eq hout32)] at hone'
      mem_simp at hone'
      have hout : out = toU8 (be 32 1) := word_out hout32 hone'
      have hans' := hans h1
      clear hans hrds hrds' hok hone hone' hap hkind hk3
      onorm at hans'
      have hL := cdw_lt sevm (cdw sevm 36 % 4294967296 + 4)
      have hcs := cdw_lt sevm (cdw sevm 36 % 4294967296 + 68)
      have e1 : (cdw sevm (cdw sevm 36 % 4294967296 + 4) +
            115792089237316195423570985008687907853269984665640564039457584007913129639808) %
          115792089237316195423570985008687907853269984665640564039457584007913129639936 =
          cdw sevm (cdw sevm 36 % 4294967296 + 4) - 128 := by omega
      have e2 : (cdw sevm (cdw sevm 36 % 4294967296 + 4) +
            115792089237316195423570985008687907853269984665640564039457584007913129639872) %
          115792089237316195423570985008687907853269984665640564039457584007913129639936 =
          cdw sevm (cdw sevm 36 % 4294967296 + 4) - 128 + 64 := by omega
      rw [e1, e2] at hans'
      mem_simp_kds at hans'
      have hs : 1 ≤ cdw sevm (cdw sevm 36 % 4294967296 + 68) ∧ cdw sevm (cdw sevm 36 % 4294967296 + 68) ≤ 3 := by
        omega
      rw [digest_message_code _ _ _ _ _ _ hs] at hans'
      have same : SameContracts pre
          (afterSload sevm
            (afterSload sevm pre (Nat.toB256 (cdw sevm (cdw sevm 36 % 4294967296 + 68) * 2)))
            (Nat.toB256 (cdw sevm (cdw sevm 36 % 4294967296 + 68) * 2 + 1))) :=
        ((SameContracts.refl pre).sload _).sload _
      have hver := sound.verify_key same
        (sto pre sevm.currentTarget (cdw sevm (cdw sevm 36 % 4294967296 + 68) * 2) / 79228162514264337593543950336)
        (sto pre sevm.currentTarget (cdw sevm (cdw sevm 36 % 4294967296 + 68) * 2 + 1))
        (.message (chainOf sevm) (ownerOf sevm)
          (cdw sevm (cdw sevm 36 % 4294967296 + 100) % 1461501637330902918203684832716283019655932542976)
          ⟨cdw sevm (cdw sevm 36 % 4294967296 + 68) - 1, by omega⟩
          (sto pre sevm.currentTarget (cdw sevm (cdw sevm 36 % 4294967296 + 68) * 2) % 16777216) H) trivial hans' hout
      rw [← sound.chain, ← sound.owner] at hver
      clear hans' hcode
      obtain ⟨hout', hstor⟩ := query_tail runC (by mem_disch)
      exact ⟨fun a => ((hstor a).trans (hpost.stor a)).trans
          ((afterSload_getStor _ _ _ _).trans (afterSload_getStor _ _ _ _)), hout',
        .message _ ⟨cdw sevm (cdw sevm 36 % 4294967296 + 68) - 1, by omega⟩ H _,
        counts_message hs (by norm_num; exact hsetting) (by norm_num; exact hver), rfl, _, hhash.symm⟩
  · -- a transaction
    ow at runC
    obr runC with hslot
    ow at runC
    obr runC with hsetting
    ow at runC
    obr runC with hsame
    ow at runC
    obr runC with hsiglen
    ow at runC
    okec at runC
    onorm at runC hkind hslot hsetting hsame hsiglen
    mem_simp at runC
    ow at runC
    okec at runC
    onorm at runC
    mem_simp at runC
    ow at runC
    okec at runC
    onorm at runC
    mem_simp at runC
    ow at runC
    obr runC with hhash
    ow at runC
    obr runC with hge
    ow at runC
    obr runC with hrel
    ow at runC
    okec at runC
    onorm at runC hhash hge hrel
    mem_simp at runC
    ow at runC
    ocall runC with d1 flag out hpost hlen hans hcode
    ow at runC
    obr runC with hok
    ow at runC
    obr runC with hrds
    ow at runC
    obr runC with hnz
    ow at runC
    obr runC with hroot
    ow at runC
    obtain ⟨post', hr, hout, hstor, _⟩ := ric_return runC
    clear runC
    injection hr with hr
    injection hr with hr
    subst hr
    have h1 : flag = 1 := hpost.flag.resolve_left hok
    have hrds' := eqCheck_ne_zero hrds
    rw [hpost.returnData] at hrds'
    have hout32 : out.length = 32 := out_length hlen (by norm_num) (by rw [hrds']; rfl)
    have hroot' := eqCheck_ne_zero hroot
    onorm at hnz hroot'
    rw [List.take_of_length_le (Nat.le_of_eq hout32)] at hnz hroot'
    mem_simp at hnz hroot'
    have hans' := hans h1
    clear hans hrds hrds' hok hroot
    onorm at hans' hout
    mem_simp at hout
    -- names for the words read
    have htlt := sto_lt pre sevm.currentTarget (cdw sevm (cdw sevm 36 % 4294967296 + 100) % 1461501637330902918203684832716283019655932542976 * 256 + cdw sevm (cdw sevm 36 % 4294967296 + 68) + 57896044618658097711785492504343953926634992332820282019728792003956564819968)
    have hLlt := cdw_lt sevm (cdw sevm 36 % 4294967296 + 4)
    have hNlt := cdw_lt sevm (cdw sevm 36 % 4294967296 + 420)
    have hslt := cdw_lt sevm (cdw sevm 36 % 4294967296 + 68)
    generalize hT : sto pre sevm.currentTarget (cdw sevm (cdw sevm 36 % 4294967296 + 100) % 1461501637330902918203684832716283019655932542976 * 256 + cdw sevm (cdw sevm 36 % 4294967296 + 68) + 57896044618658097711785492504343953926634992332820282019728792003956564819968) = t at hans' hsame hsiglen hge hrel hroot' htlt
    generalize hL : cdw sevm (cdw sevm 36 % 4294967296 + 4) = L at hans' hsiglen hLlt
    generalize hN : cdw sevm (cdw sevm 36 % 4294967296 + 420) = N at hans' hge hrel hNlt hhash
    simp only [Nat.reducePow] at htlt hLlt hNlt hslt
    have hstor1 := hpost.stor
    clear hpost hcode
    have hs : 1 ≤ cdw sevm (cdw sevm 36 % 4294967296 + 68) ∧ cdw sevm (cdw sevm 36 % 4294967296 + 68) ≤ 3 := by omega
    have hw2 : cdw sevm (cdw sevm 36 % 4294967296 + 36) < 2 := by omega
    have e1 : t / 256 % 115792089237316195423570985008687907853269984665640564039457584007913129639936 % 4294967296 = t / 256 % 4294967296 := by
      rw [Nat.mod_eq_of_lt (by omega : t / 256 < 115792089237316195423570985008687907853269984665640564039457584007913129639936)]
    have e2 : t / 1099511627776 % 115792089237316195423570985008687907853269984665640564039457584007913129639936 % 16777216 = t / 1099511627776 % 16777216 := by
      rw [Nat.mod_eq_of_lt (by omega : t / 1099511627776 < 115792089237316195423570985008687907853269984665640564039457584007913129639936)]
    have e3 : t / 18446744073709551616 % 6277101735386680763835789423207666416102355444464034512896 =
        t / 18446744073709551616 := Nat.mod_eq_of_lt (by omega)
    rw [e1] at hans' hge hrel
    rw [e2] at hsame
    rw [e3] at hroot'
    have hst : t / 256 % 4294967296 ≤ N := by omega
    obtain ⟨hh, hrel'⟩ := height_pos (h := t % 256) (r := N - t / 256 % 4294967296) (by omega) (by
      have e4 : (115792089237316195423570985008687907853269984665640564039457584007913129639936 + N - t / 256 % 4294967296) % 115792089237316195423570985008687907853269984665640564039457584007913129639936 = N - t / 256 % 4294967296 := by omega
      rw [← e4]
      exact hrel)
    have eA : (L + 115792089237316195423570985008687907853269984665640564039457584007913129639520) % 115792089237316195423570985008687907853269984665640564039457584007913129639936 =
        L - 416 := by omega
    have eB : (L + 115792089237316195423570985008687907853269984665640564039457584007913129639716) % 115792089237316195423570985008687907853269984665640564039457584007913129639936 =
        L - 416 + 196 := by omega
    have eC : Nat.toB256 (L + 115792089237316195423570985008687907853269984665640564039457584007913129639520) =
        Nat.toB256 (L - 416) := toB256_congr (by omega)
    have eD : Nat.toB256 ((115792089237316195423570985008687907853269984665640564039457584007913129639936 + N - t / 256 % 4294967296) * 2 + cdw sevm (cdw sevm 36 % 4294967296 + 36)) =
        Nat.toB256 ((N - t / 256 % 4294967296) * 2 + cdw sevm (cdw sevm 36 % 4294967296 + 36)) := toB256_congr (by omega)
    rw [eA, eB, eC, eD, read_wots_in] at hans'
    mem_simp at hans'
    rw [← hsame, seed_code _ _ _ _ _ _ hs] at hans'
    have hout' : out = toU8 (be 32 (t / 18446744073709551616 * 18446744073709551616)) := word_out hout32 hroot'
    have hr0 : t / 18446744073709551616 * 18446744073709551616 ≠ 0 := by
      intro h0
      apply hnz
      rw [hout', toB256_toU8_be, h0]
    have same : SameContracts pre
        (afterSload sevm (afterSload sevm pre (Nat.toB256 (cdw sevm (cdw sevm 36 % 4294967296 + 68) * 2))) (Nat.toB256 (cdw sevm (cdw sevm 36 % 4294967296 + 100) % 1461501637330902918203684832716283019655932542976 * 256 + cdw sevm (cdw sevm 36 % 4294967296 + 68) + 57896044618658097711785492504343953926634992332820282019728792003956564819968))) :=
      ((SameContracts.refl pre).sload _).sload _
    have hsl : (List.sliceD sevm.data (cdw sevm 36 % 4294967296 + 452) (L - 416) 0).length = L - 416 := sliceD_length _ _ _ _
    have hwots := sound.wots_of same (t / 18446744073709551616 * 18446744073709551616) (chainOf sevm)
      (ownerOf sevm) (cdw sevm (cdw sevm 36 % 4294967296 + 100) % 1461501637330902918203684832716283019655932542976) ⟨cdw sevm (cdw sevm 36 % 4294967296 + 68) - 1, by omega⟩
      (t / 1099511627776 % 16777216) (t / 256 % 4294967296)
      ((N - t / 256 % 4294967296) * 2 + cdw sevm (cdw sevm 36 % 4294967296 + 36)) ⟨N, H⟩
      (sig := List.sliceD sevm.data (cdw sevm 36 % 4294967296 + 452) (L - 416) 0) hr0 (by omega) (by rw [hsl]; omega)
      (by rw [hsl]; exact hans') hout'
    rw [← sound.chain, ← sound.owner] at hwots
    clear hans'
    have hcnt := counts_tx (w := w) (e := e) (σ := sto pre sevm.currentTarget)
      (safe := cdw sevm (cdw sevm 36 % 4294967296 + 100) % 1461501637330902918203684832716283019655932542976) (s := cdw sevm (cdw sevm 36 % 4294967296 + 68)) (which := cdw sevm (cdw sevm 36 % 4294967296 + 36))
      (N := N) (H := H) (t := t) hs (Nat.mod_lt _ (by norm_num)) hsetting hw2 hT hsame hh hst hrel' hwots
    -- the hash asked about is Safe's hash of this transaction
    rw [eip712_code, safeTx_code, ← sound.chain] at hhash
    have hnonce : Bytes.toNat (sevm.data.sliceD (cdw sevm 36 % 4294967296 + 132 + 288) 32 0) = N := by
      rw [← hN]
      rfl
    rw [hnonce] at hhash
    have hsel : cdw sevm 0 / 26959946667150639794667015087019630673637144422540572481103610249216 % 4294967296 =
        cdw sevm 0 / 26959946667150639794667015087019630673637144422540572481103610249216 := by
      have := cdw_lt sevm 0
      simp only [Nat.reducePow] at this
      exact Nat.mod_eq_of_lt (by omega)
    refine ⟨fun a => ((hstor a).trans (hstor1 a)).trans
        ((afterSload_getStor _ _ _ _).trans (afterSload_getStor _ _ _ _)), ?_,
      .tx _ _ ⟨cdw sevm (cdw sevm 36 % 4294967296 + 36), hw2⟩ ⟨N, H⟩ _, hcnt, rfl, _, ?_, hhash.symm⟩
    · rw [hout, hsel]
      unfold selector
      simp only [Nat.reducePow]
    · rw [List.length_map, sliceD_length]

set_option maxHeartbeats 2000000 in
/-- A successful `isValidSignature` call, in either form: every account's storage is as it was, the call's
selector is returned, and a query that counts in the model is about the hash asked. -/
theorem query_refines {sevm : Sevm} {pre post : Devm} {w : Owner.World} {e : Owner.Env}
    (image : sevm.code = code) (fresh : Exec.FreshEntry sevm pre) (fork : CoveredFork sevm.benvStat.fork)
    (sound : Sound w e sevm pre) (run : Exec 0 sevm pre (.ok post))
    (hsel : selector sevm = 0x1626ba7e ∨ selector sevm = 0x20c13b0b) :
    (∀ a, Devm.getStor post a = Devm.getStor pre a) ∧ post.output = toU8 (be 32 (selector sevm * 2 ^ 224)) ∧
      ∃ q, Owner.counts w e (stateOf (sto pre sevm.currentTarget)) q = true ∧ About e.chain q (asked sevm) := by
  have hsel' := hsel
  have hS : ShanghaiOnwards sevm.benvStat.fork := fork.shanghaiOnwards
  obtain ⟨f, hf, srun⟩ := lifted image run
  have hf0 : prog[0]? = some t_0000_c0 := rfl
  rw [hf0] at hf
  cases hf
  rw [St.self fresh.1 fresh.2] at srun
  have runC := SFunc.Run.cut srun
  clear srun
  have hc0 := cdw_lt sevm 0
  have hc4 := cdw_lt sevm 4
  unfold selector at hsel'
  simp only [Nat.reducePow] at hsel' hc0 hc4
  ow at runC
  obr runC with hv
  ow at runC
  rcases ric_branch runC with ⟨hd0, _, runC⟩ | ⟨hd0, _, runC⟩
  · exfalso
    onorm at hd0
    omega
  clear hd0 hv
  ow at runC
  rcases ric_branch runC with ⟨hd1, _, runC⟩ | ⟨hd1, _, runC⟩
  · exfalso
    onorm at hd1
    omega
  clear hd1
  ow at runC
  rcases ric_branch runC with ⟨hd2, _, runC⟩ | ⟨hd2, _, runC⟩
  · exfalso
    onorm at hd2
    omega
  clear hd2
  ow at runC
  obrto runC with hd3
  · -- the form Safe used up to v1.4.1: the hash of the 66 bytes of `data`
    onorm at hd3
    ow at runC
    obr runC with hd4
    ow at runC
    obr runC with h42
    ow at runC
    okec at runC
    onorm at runC hd4 h42
    simp (disch := mem_disch) only [read_write_self] at runC
    have hasked : asked sevm = kec (List.sliceD sevm.data ((cdw sevm 4 + 36) % 115792089237316195423570985008687907853269984665640564039457584007913129639936) 66 0) := by
      unfold asked
      rw [if_neg (by unfold selector; simp only [Nat.reducePow]; omega)]
      simp only [Nat.reducePow]
    rw [hasked]
    exact query_core fork sound (by unfold kec; exact B256.toNat_lt _) (by mem_disch) runC
  · -- isValidSignature(bytes32, bytes)
    onorm at hd3
    dsimp only at runC
    onorm at runC
    have hasked : asked sevm = cdw sevm 4 := by
      unfold asked
      rw [if_pos (by unfold selector; simp only [Nat.reducePow]; omega)]
    rw [hasked]
    exact query_core fork sound hc4 (by mem_disch) runC

end OwnerEvm
