// Putting a Safe's settings back on its screen (lib/safe-undo.ts, lib/safe-undo-flows.ts): a button
// beside each module, guard and fallback handler that isn't the default, then the check before
// signing: what it does, the relayer's cost, and a hold for removing a guard. Nothing is signed
// until the member clicks (or holds) to sign. Also a call to the Safe itself in words, wherever a
// transaction is described (Describe in screens/safe-shared.tsx), and the line that goes with
// removing a guard.

import { useEffect, useState } from 'preact/hooks'
import type { Address, Hex } from 'viem'
import { useApp } from '../app'
import { type Quoted, type Sent, handInDirect } from '../lib/admin-flows'
import { chainById } from '../lib/chains'
import { registry, registryName, registryOwner } from '../lib/erc7730'
import { type UndoAsk, handlerRelease, settingCall } from '../lib/safe-undo'
import { type UndoPlan, bookNameOf, planUndo, quoteUndo, signUndo } from '../lib/safe-undo-flows'
import { ErrorLine, HoldButton, Progress, go, summaryClass, useAction } from '../ui'
import { putsBack } from '../lib/safe'
import { defaultHandler } from '../lib/safe-settings'
import { SentResult } from './send'
import { TxDetails } from './safe-shared'

const TEXTS = {
  /** #91: the fold with the nonce, named for it: the Safe's screen has a "Details" fold of its own */
  nonceFold: 'Its nonce',
  /** the check's title: before signing, then once it is signed (sent or proposed), executed, or failed */
  check: 'Check before you sign',
  signed: 'Signed: not executed yet',
  failed: 'Not done: the call failed',
  done: {
    module: 'Removed: the module',
    guard: 'Removed: the guard',
    'module-guard': 'Removed: the module guard',
    handler: 'Put back: Safe’s default fallback handler',
  } as Record<UndoAsk['kind'], string>,
  /** over the hold that removes a guard: the app holds a step that is hard to undo, or spends the last key */
  holdWhy: (module: boolean) =>
    `You hold to sign because removing the ${module ? 'module guard' : 'guard'} ends its checks, and Winterlock can’t put it back: it signs no call that sets a guard.`,
  /** after a registry's name for a contract, the owner it names, not shown as the contract's name
   * (#80; data-testid="undo-names" data-owner) */
  registryOwner: (owner: string) => `, which names ${owner} as its owner`,
}

/** Why removing a guard is held to sign. */
export function GuardLine(props: { module?: boolean }) {
  return (
    <p class="t-small" data-testid="guard-line">
      {props.module ? 'A module guard can restrict what the Safe’s modules do' : 'A guard can restrict what the Safe does'}, for example with limits or a delay. Removing it lifts whatever
      it enforced.
    </p>
  )
}

/** The names the app knows for an address: the member's address book, and on a known chain the
 * bundled ERC-7730 registry. Nothing when it knows none. */
export function Names(props: { address: Address; chain?: number }) {
  const app = useApp()
  const [book, setBook] = useState<string | undefined>()
  const [reg, setReg] = useState<{ name?: string; owner?: string }>({})
  useEffect(() => {
    let live = true
    bookNameOf(app.env.db, props.address).then(
      (n) => live && setBook(n),
      () => {},
    )
    if (props.chain !== undefined)
      registry().then(
        (r) => live && setReg({ name: registryName(r, props.chain!, props.address), owner: registryOwner(r, props.chain!, props.address) }),
        () => {},
      )
    return () => {
      live = false
    }
  }, [props.address, props.chain])
  if (!book && !reg.name) return null
  return (
    <span data-testid="undo-names" data-book={book} data-registry={reg.name} data-owner={reg.owner}>
      {' ('}
      {book && (
        <>
          <strong>{book}</strong> in your address book
        </>
      )}
      {book && reg.name && '; '}
      {reg.name && (
        <>
          <strong>{reg.name}</strong> in the registry{reg.owner && TEXTS.registryOwner(reg.owner)}
        </>
      )}
      {')'}
    </span>
  )
}

/** A call to the Safe itself (decode's kind 'self'), in words where it is one of the settings. Its
 * tag is red unless the call only puts a setting back (lib/safe.ts's putsBack), in the shape the
 * takeover rule passes (its shape only, not its reads of the chain): undoing isn't taking over
 * (#75). Safe's other 1.3.0 handler is named as one, but the rule refuses it, so its tag stays red.
 * `lead`: Describe's. */
export function SelfCall(props: { d: { what: string; to: Address; value: bigint; data: Hex }; lead?: boolean }) {
  const d = props.d
  const cls = summaryClass(props.lead)
  const s = settingCall(d, d.to)
  const back = putsBack(d, d.to)
  const tag = (
    <span class={back ? 'state-mark state-mark--chip' : 'state-mark state-mark--chip state-mark--danger'} data-testid="self-tag" data-tone={back ? 'plain' : 'red'}>
      Safe settings
    </span>
  )
  if (!s)
    return (
      <div class={cls} data-testid="tx-summary">
        <p>
          {tag} The Safe calls itself: <code>{d.what}</code>
        </p>
      </div>
    )
  const zero = (a: Address) => BigInt(a) === 0n
  if (s.fn === 'disableModule')
    return (
      <div class={cls} data-testid="tx-summary" data-undo="module">
        <p>
          {tag} Removes the module <code>{s.module}</code>
          <Names address={s.module} />: once it is executed, the module can no longer make the Safe’s transactions.
        </p>
      </div>
    )
  if (s.fn === 'setGuard' || s.fn === 'setModuleGuard') {
    const module = s.fn === 'setModuleGuard'
    if (zero(s.guard))
      return (
        <div class={cls} data-testid="tx-summary" data-undo={module ? 'module-guard' : 'guard'}>
          <p>
            {tag} Removes the Safe’s {module ? 'module guard' : 'guard'}.
          </p>
          <GuardLine module={module} />
        </div>
      )
    return (
      <div class={cls} data-testid="tx-summary">
        <p>
          {tag} Sets the Safe’s {module ? 'module guard' : 'guard'} to <code>{s.guard}</code>: the Safe would ask it about each transaction{' '}
          {module ? 'a module makes' : 'of the signers'}, and it could stop any of them.
        </p>
      </div>
    )
  }
  const release = handlerRelease(s.handler) ?? defaultHandler(s.handler)
  if (release)
    return (
      <div class={cls} data-testid="tx-summary" data-undo={back ? 'handler' : undefined}>
        <p>
          {tag} Sets the Safe’s fallback handler to Safe’s CompatibilityFallbackHandler {release}, <code>{s.handler}</code>.
        </p>
      </div>
    )
  if (zero(s.handler))
    return (
      <div class={cls} data-testid="tx-summary">
        <p>
          {tag} Removes the Safe’s fallback handler: the Safe would then answer no message checks (EIP-1271), so sites couldn’t check its signatures.
        </p>
      </div>
    )
  return (
    <div class={cls} data-testid="tx-summary">
      <p>
        {tag} Sets the Safe’s fallback handler to <code>{s.handler}</code>, not Safe’s CompatibilityFallbackHandler: it would answer the calls the Safe doesn’t answer itself,
        message checks (EIP-1271) among them, so it would decide what counts as signed by the Safe.
      </p>
    </div>
  )
}

const LABEL: Record<UndoAsk['kind'], string> = {
  module: 'Remove this module',
  guard: 'Remove the guard',
  'module-guard': 'Remove the module guard',
  handler: 'Put back Safe’s default handler',
}

/** The button under a setting that isn't the default, on a line of its own. */
export function UndoButton(props: { ask: UndoAsk; onAsk: (a: UndoAsk) => void }) {
  return (
    <div style={{ marginTop: '0.35rem' }}>
      <button
        type="button"
        class="btn btn--secondary"
        data-testid={`undo-${props.ask.kind}`}
        data-address={props.ask.kind === 'module' ? props.ask.module : undefined}
        onClick={() => props.onAsk(props.ask)}
      >
        {LABEL[props.ask.kind]}
      </button>
    </div>
  )
}

/** What a planned change does, for the check before signing. */
function UndoWhat(props: { plan: UndoPlan; chain: number }) {
  const u = props.plan.undo
  if (u.kind === 'module')
    return (
      <p data-testid="undo-what">
        Removes the module <code>{u.module}</code>
        <Names address={u.module} chain={props.chain} /> from the Safe. Once it is executed, the module can no longer make the Safe’s transactions.
      </p>
    )
  if (u.kind === 'guard' || u.kind === 'module-guard')
    return (
      <>
        <p data-testid="undo-what">
          {u.kind === 'guard' ? 'Removes the Safe’s guard: the Safe then no longer asks it about the signers’ transactions.' : 'Removes the Safe’s module guard: the Safe then no longer asks it about the transactions its modules make.'}
        </p>
        <GuardLine module={u.kind === 'module-guard'} />
      </>
    )
  return (
    <p data-testid="undo-what">
      Makes <code>{u.handler}</code> the Safe’s fallback handler: Safe’s CompatibilityFallbackHandler {handlerRelease(u.handler)}, the default for a Safe of this version (v{props.plan.version}).
      The code at that address has that release’s hash.
    </p>
  )
}

/**
 * The check before putting a setting back, under the Safe's settings: read and checked, then
 * quoted by the relayer. The member signs it with a click, or a hold for a guard; `onClose`: back
 * to the settings, read again.
 */
export function UndoPanel(props: { chain: number; safe: Address; ask: UndoAsk; onClose: () => void }) {
  const app = useApp()
  const admin = app.adminDevice!
  const c = chainById(props.chain)
  const [plan, setPlan] = useState<UndoPlan | null>(null)
  const [quoted, setQuoted] = useState<Quoted | null>(null)
  const [sent, setSent] = useState<Sent | null>(null)
  const [done, setDone] = useState<{ text: string; hash: Hex } | null>(null)
  const act = useAction()

  async function quote(p: UndoPlan) {
    const q = await act.run(async (step) => {
      step('Asking the relayer for its quote')
      return quoteUndo(app.env, props.chain, props.safe, p)
    })
    if (q) setQuoted(q)
  }

  useEffect(() => {
    ;(async () => {
      const p = await act.run((step) => planUndo(app.env, props.chain, props.safe, props.ask, step))
      if (!p) return
      setPlan(p)
      if (!p.fails) await quote(p)
    })()
  }, [])

  async function sign() {
    const r = await act.run((step, signal) => signUndo(app.env, admin, props.chain, props.safe, quoted!.tx, step, signal))
    if (r?.sent) setSent(r.sent)
    if (r?.proposed)
      setDone({
        text: `Proposed at nonce ${r.proposed.nonce} and signed with your ${r.proposed.slot === 0 ? 'first' : 'second'} one-time key for it. ${r.proposed.note ?? 'The other signers confirm it in this app or in Safe’s app.'}`,
        hash: r.proposed.hash,
      })
  }
  async function handInAgain() {
    const v = await act.run((step, signal) => handInDirect(app.env, sent!.hash, step, signal))
    if (v) setSent({ ...sent!, relay: v, handInError: undefined })
  }

  const solo = plan?.threshold === 1
  const held = plan?.undo.kind === 'guard' || plan?.undo.kind === 'module-guard'
  const included = sent?.relay?.status === 'included' && !sent.handInError
  const state = included ? (sent!.relay!.callSuccess === false ? 'failed' : 'executed') : sent || done ? 'signed' : 'check'
  const title = state === 'executed' ? TEXTS.done[props.ask.kind] : state === 'failed' ? TEXTS.failed : state === 'signed' ? TEXTS.signed : TEXTS.check
  return (
    <div data-testid="undo-panel" data-kind={props.ask.kind} data-state={state}>
      <p>
        <strong data-testid="undo-title">{title}</strong>
      </p>
      {plan && <UndoWhat plan={plan} chain={props.chain} />}
      {plan?.fails && (
        <p class="error" data-testid="call-fails">
          Sent now, the Safe’s call would fail ({plan.fails}).
        </p>
      )}
      {quoted && (
        <p data-testid="relayer-cost" data-nonce={String(quoted.tx.nonce)}>
          The Safe pays the relayer at most <strong {...quoted.mostAttrs}>{quoted.most}</strong> for sending it{quoted.debt ? `, including ${quoted.debt} for setups it paid for` : ''}.
        </p>
      )}
      {/* the nonce in Details, as on a site's request (#79) */}
      {quoted && <TxDetails nonce={quoted.tx.nonce} summary={TEXTS.nonceFold} />}
      {quoted &&
        (solo ? (
          <p class="t-muted t-small">This browser signs with a one-time key and hands it to the relayer, which sends it at once: the Safe needs no other signature.</p>
        ) : (
          <p class="t-muted t-small">This browser signs with a one-time key, and the app posts the proposal to Safe’s Transaction Service. Nothing changes until enough signers confirm it and it is handed to the relayer.</p>
        ))}
      {quoted && held && !sent && !done && (
        <p class="t-small" data-testid="undo-hold-why">
          {TEXTS.holdWhy(plan?.undo.kind === 'module-guard')}
        </p>
      )}
      <ErrorLine error={act.error} />
      {sent ? (
        <SentResult sent={sent} explorer={c.explorer} busy={act.busy} onAgain={handInAgain} back={props.onClose} />
      ) : done ? (
        <>
          <p class="okline" data-testid="done" data-hash={done.hash}>
            {done.text}
          </p>
          <div class="actions row">
            <button class="btn btn--primary" type="button" onClick={() => go(`/safe/${props.chain}/${props.safe}/tx/${done.hash}`)}>
              See it
            </button>
            <button type="button" class="btn btn--secondary" data-testid="undo-back" onClick={props.onClose}>
              Back to the Safe
            </button>
          </div>
        </>
      ) : act.busy ? (
        <Progress step={act.step} started={act.started} />
      ) : (
        <div class="actions row">
          {plan && !plan.fails && !quoted && (
            <button class="btn btn--primary" type="button" data-testid="quote-again" onClick={() => quote(plan)}>
              Ask for the quote again
            </button>
          )}
          {quoted &&
            (held ? (
              <HoldButton label={solo ? 'Hold to sign and send' : 'Hold to sign and propose'} onDone={sign} testid="undo-hold" tone="danger" />
            ) : (
              <button class="btn btn--primary" type="button" data-testid="undo-sign" onClick={sign}>
                {solo ? 'Sign and send' : 'Sign and propose'}
              </button>
            ))}
          <button type="button" class="btn btn--secondary" data-testid="undo-cancel" onClick={props.onClose}>
            Keep it
          </button>
        </div>
      )}
    </div>
  )
}
