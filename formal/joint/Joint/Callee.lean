import OwnerEvm

/-!
# A call's answer, as a run of the callee's code

`StaticAnswered` (Blanc) says that a STATICCALL returned `out` without error. When the callee's address is not a
precompile and its code is not an EIP-7702 delegation, that answer comes from running the callee's code from pc 0, in
a fresh frame whose calldata is the call's input and whose fork is the caller's, to a successful end with output
`out`: `StaticAnswered.run`. That is the form the verifiers' theorems (`WotsEvm.returns`, `LsfEvm.returns`) take. It
is the converse of `OwnerEvm.staticcall_child`.

Nothing here mentions a contract.
-/

namespace Joint

open Jaune Blanc Blanc.Lift

theorem settleMsg_ofCall (msg : Msg) (r : Except (EvmError × State × AdrSet × Tra) Devm) :
    (Frame.ofCall msg).settleMsg r = processMessage.settle msg r := rfl

/-- Settling a frame that ended in `ok` keeps its error and its output. -/
theorem settle_ok {msg : Msg} {d c : Devm} (h : processMessage.settle msg (.ok d) = .ok c) :
    c.error = d.error ∧ c.output = d.output := by
  unfold processMessage.settle at h
  simp only [bind, Except.bind] at h
  split at h <;> (injection h with h; subst h; exact ⟨rfl, rfl⟩)

/-- **A call's answer is a run of the callee's code.** -/
theorem StaticAnswered.run {sevm : Sevm} {b : Devm} {t : Adr} {input out : Bytes}
    (h : StaticAnswered sevm b t input out) (hplain : getDelegatedCodeAddress (b.getCode t) = none)
    (hpre : sevm.benvStat.rules.isPrecomp t = false) :
    ∃ msg : Msg, msg.code = b.getCode t ∧ msg.data = input ∧ msg.benv.stat = sevm.benvStat ∧
      ∃ d, Nonempty (Exec 0 (initSevm msg) (initDevm msg) (.ok d)) ∧ d.output = out := by
  obtain ⟨parent, child, xl, dp, na, code, gas, -, hsel, hfill, hrun, herr, hout⟩ := h
  rcases hsel with ⟨-, hna, hcode, hdp⟩ | ⟨d, hd, -, -, -⟩
  swap
  · rw [hplain] at hd
    cases hd
  subst na code dp
  set msg := callMsg sevm parent gas 0 sevm.currentTarget t t true true input (b.getCode t) false with hm
  refine ⟨msg, rfl, rfl, rfl, ?_⟩
  have hbt : msg.benvAfterTransfer = .ok msg.benv := by
    unfold Msg.benvAfterTransfer
    rw [if_neg (by simp [hm, callMsg])]
  have henter : (Frame.ofCall msg).enter = .run (initEvm msg) :=
    Frame.enter_run_of_nonprecompile (f := Frame.ofCall msg) (adr := t) hbt rfl hpre
  unfold ProcessMessage RunFrame at hrun
  rw [henter] at hrun
  obtain ⟨raw, rfl, hr⟩ := hrun
  rw [Frame.settle_eq_settleMsg_handleErrorWith, settleMsg_ofCall] at hr
  cases raw with
  | ok d =>
    rw [executeCode.handleErrorWith_ok] at hr
    exact ⟨d, hfill, (settle_ok hr.symm).2.symm.trans hout⟩
  | error p =>
    exfalso
    obtain ⟨e, d⟩ := p
    cases e with
    | halt r =>
      obtain ⟨hd, heq, hsome⟩ := executeCode.handleErrorWith_halt_isSome _ r d
      rw [heq] at hr
      rw [(settle_ok hr.symm).1, hsome] at herr
      cases herr
    | revert =>
      obtain ⟨hd, heq, hsome⟩ := executeCode.handleErrorWith_revert_isSome _ d
      rw [heq] at hr
      rw [(settle_ok hr.symm).1, hsome] at herr
      cases herr
    | crypto r =>
      rw [executeCode.handleErrorWith_crypto] at hr
      simp [processMessage.settle, bind, Except.bind] at hr
    | internal r =>
      rw [executeCode.handleErrorWith_internal] at hr
      simp [processMessage.settle, bind, Except.bind] at hr

end Joint
