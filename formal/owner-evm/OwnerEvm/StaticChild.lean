import Blanc.Lift.StaticCall
import Blanc.Lift.ExactWalkCallChild

/-!
# A STATICCALL into code whose own run succeeds

Blanc's forward walk step for STATICCALL (`rx_staticcall`) takes the compiled step as a premise: the callee's
behaviour is what a statement that crosses the call has to supply. `staticcall_child` supplies it from a run of the
callee's code, `Exec 0` from the frame the call enters, the form the verifiers' own theorems (`WotsEvm.succeeds`,
`LsfEvm.succeeds`) are stated in. It is the STATICCALL counterpart of Blanc's `Ninst.runCompiled_call_nonzero_child`
(a CALL with value) and uses the same pieces: the call's spawn (`Xinst.step_staticcall_spawn`), the frame's entry
when the code address is not a precompile, and the parent's resumption after a clean child (`Resume.run_call_ok`).

Nothing here mentions a contract.
-/

namespace OwnerEvm

open Jaune Blanc Blanc.Lift

/-- The message a STATICCALL builds, for the operands it pops. -/
abbrev staticMsg (sevm : Sevm) (d1 : Devm) (mcc ext mcs : Nat) (tw iiw isw oiw osw : B256) (dadr : Adr)
    (code : ByteArray) (dp : Bool) : Msg :=
  staticcallSpawnMsg sevm (callSpawnParent d1 (mcc + ext) iiw.toNat isw.toNat oiw.toNat osw.toNat) mcs tw.toAdr dadr
    iiw.toNat isw.toNat code dp

/-- **A STATICCALL into code whose run succeeds.** The callee's frame is entered (its code address is not a
precompile); its code, run from pc 0 in that frame, ends without error in `cpost`; the parent resumes in
`callChildPost`: flag 1 pushed, the child's gas returned, its output written to the output window. -/
theorem staticcall_child {sevm : Sevm} {devm : Devm}
    {gw tw iiw isw oiw osw : B256} {s : List B256}
    {dp : Bool} {dadr : Adr} {code : ByteArray} {dgc : Nat} {d1 : Devm}
    {ext acc mcc mcs : Nat} {cpost : Devm}
    (hfork : CallEra sevm.benvStat.fork dp)
    (h_stk : devm.stack = gw :: tw :: iiw :: isw :: oiw :: osw :: s)
    (h_ext : (devm.setMach ⟨s, devm.memory, devm.gasLeft, devm.stateGas⟩).extCost
      [⟨iiw.toNat, isw.toNat⟩, ⟨oiw.toNat, osw.toNat⟩] = ext)
    (h_del : accessDelegation
      (addAccessedAddress (devm.setMach ⟨s, devm.memory, devm.gasLeft, devm.stateGas⟩)
        tw.toAdr) tw.toAdr = ⟨dp, dadr, code, dgc, d1⟩)
    (h_acc : accessCost tw.toAdr
      (devm.setMach ⟨s, devm.memory, devm.gasLeft, devm.stateGas⟩).accessedAddresses
        + dgc = acc)
    (h_split : calculateMsgCallGas 0 gw.toNat d1.gasLeft ext acc = ⟨mcc, mcs⟩)
    (h_gas : mcc + ext ≤ d1.gasLeft) (h_depth : sevm.depth ≠ 0)
    (h_nonprecompile : sevm.benvStat.rules.isPrecomp dadr = false)
    (h_room : s.length < 1024)
    (h_run : Nonempty (Exec 0 (initSevm (staticMsg sevm d1 mcc ext mcs tw iiw isw oiw osw dadr code dp))
      (initDevm (staticMsg sevm d1 mcc ext mcs tw iiw isw oiw osw dadr code dp)) (.ok cpost)))
    (h_error : cpost.error = none) :
    Ninst.RunCompiled sevm devm (.exec .staticcall)
      (callChildPost (callSpawnParent d1 (mcc + ext) iiw.toNat isw.toNat oiw.toNat osw.toNat)
        cpost oiw.toNat osw.toNat) := by
  let p := callSpawnParent d1 (mcc + ext) iiw.toNat isw.toNat oiw.toNat osw.toNat
  let msg := staticMsg sevm d1 mcc ext mcs tw iiw isw oiw osw dadr code dp
  have h_bt : msg.benvAfterTransfer = .ok msg.benv := rfl
  have henter : (Frame.ofCall msg).enter = .run (initEvm msg) :=
    Frame.enter_run_of_nonprecompile (f := Frame.ofCall msg) (adr := dadr) h_bt rfl h_nonprecompile
  have hexec : exec (initEvm msg) = .ok cpost := (exec_iff_exec_eq _ _ _ _).mp h_run
  have hsettle : (Frame.ofCall msg).settle (exec (initEvm msg)) = .ok cpost := by
    rw [hexec, Frame.settle_eq_settleMsg_handleErrorWith, executeCode.handleErrorWith_ok]
    have hsweep : msg.benv.stat.rules.settle.touchedSweep = false := by
      change sevm.benvStat.rules.settle.touchedSweep = false
      exact hfork.shanghai.rules_touchedSweep
    simp only [Frame.ofCall, Frame.settleMsg, processMessage.settle, h_error,
      Option.isSome_none, Bool.false_eq_true, ite_false, bind, Except.bind,
      Devm.recordTouch_of_not_touchedSweep hsweep]
  have hdi := accessDelegation_inv h_del
  have hpstack : p.stack.length < 1024 := by
    change d1.stack.length < 1024
    rw [hdi.1]
    exact h_room
  have hres : Resume.run (.call p oiw.toNat osw.toNat) ((Frame.ofCall msg).settle (exec (initEvm msg))) =
      .ok (callChildPost p cpost oiw.toNat osw.toNat) := by
    rw [hsettle, Resume.run_call_ok (by rw [h_error]; rfl) hpstack]
    rfl
  exact Ninst.runCompiled_exec_run
    (Xinst.step_staticcall_spawn hfork h_stk h_ext h_del h_acc h_split h_gas h_depth) henter hres

end OwnerEvm
