// A Safe's owners and threshold (#40): who they are, and changing them as a transaction of the
// Safe like a transfer (quoted by the relayer, signed with a one-time key; sent at once in a 1-of-1
// Safe, proposed otherwise). A change's checks (lib/owners.ts) also show on a proposal made
// elsewhere, in Safe's app say, before this browser confirms it.

import { useEffect, useState } from 'preact/hooks'
import { type Address, type Hex, getAddress, isAddressEqual } from 'viem'
import { useApp } from '../app'
import { type AdminSafeView, type Quoted, type Sent, adminProposeTx, adminSafeView, adminSendTx, handInDirect, quoteCall } from '../lib/admin-flows'
import { ctxFor, safeCallFails, safeState, short } from '../lib/chain'
import { chainById } from '../lib/chains'
import { isSoloSafe } from '../lib/solo'
import { parseAddress } from '../lib/flows'
import { type OwnerChange, decodeOwnerChange, ownerChangeData } from '../lib/owner-calls'
import { type OwnerChangeView, type OwnerKind, explainOwnerChange, kindText, ownerKinds } from '../lib/owners'
import { ErrorLine, Panel, Progress, Screen, ShortAddr, Term, go, useAction } from '../ui'
import { LastKeyGate } from './last-key'
import { Describe, TxDetails, useChainOffer } from './safe-shared'
import { SentResult } from './send'
import { OwnerAddress } from './setup'

/** A change's owners and threshold after it, what each owner is, and what to look out for. */
export function OwnerChangeFacts(props: { view: OwnerChangeView }) {
  const v = props.view
  const isNew = (o: Address) => !v.before.owners.some((b) => isAddressEqual(b, o))
  return (
    <div data-testid="owner-change" data-fails={v.fails ? 'yes' : 'no'}>
      {v.fails && (
        <p class="error" data-testid="owner-change-fails">
          As things stand, the Safe would refuse it: {v.fails}.
        </p>
      )}
      {v.after && (
        <>
          <p data-testid="owner-change-after" data-threshold={v.after.threshold} data-owners={v.after.owners.length}>
            After it, <strong>{v.after.threshold}</strong> of {v.after.owners.length} signer{v.after.owners.length === 1 ? '' : 's'} must sign each transaction:
          </p>
          <ul class="list t-small">
            {v.after.owners.map((o) => (
              <li key={o} class="list-row" data-testid="after-owner" data-kind={v.kinds.get(o.toLowerCase())}>
                <code>{o}</code>
                <span>
                  {kindText[v.kinds.get(o.toLowerCase()) ?? 'no-code']} {isNew(o) && <span class="state-mark state-mark--chip state-mark--pending">new</span>}
                </span>
              </li>
            ))}
          </ul>
        </>
      )}
      {v.warnings.length > 0 && (
        <ul class="warnings t-small" data-testid="owner-change-warnings">
          {v.warnings.map((w) => (
            <li key={w}>{w}</li>
          ))}
        </ul>
      )}
    </div>
  )
}

/** The checks of a proposed change, read from the chain now (the transaction screen). */
export function OwnerChangeChecks(props: { chain: number; safe: Address; change: OwnerChange }) {
  const app = useApp()
  const [view, setView] = useState<OwnerChangeView | null>(null)
  const [error, setError] = useState<string | null>(null)
  useEffect(() => {
    ;(async () => {
      try {
        const ctx = await ctxFor(app.env.db, props.chain)
        const st = await safeState(ctx, props.safe)
        setView(await explainOwnerChange(ctx, app.env.core, props.safe, st, props.change, getAddress(app.adminDevice!.owner)))
      } catch (e) {
        setError(short(e))
      }
    })()
  }, [])
  if (error) return <p class="error t-small">{error}</p>
  return view ? <OwnerChangeFacts view={view} /> : <p class="t-muted t-small">Reading the Safe’s signers…</p>
}

type Form = { kind: 'add' } | { kind: 'remove'; owner: Address } | { kind: 'threshold' }

export function OwnersScreen(props: { chain: number; safe: Address }) {
  const app = useApp()
  const admin = app.adminDevice!
  const me = getAddress(admin.owner)
  const c = chainById(props.chain)
  const offer = useChainOffer(props.chain)
  const [av, setAv] = useState<AdminSafeView | null>(null)
  const [kinds, setKinds] = useState<Map<string, OwnerKind> | null>(null)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [k, setK] = useState(0)
  const [form, setForm] = useState<Form | null>(null)
  const [address, setAddress] = useState('')
  const [compared, setCompared] = useState(false)
  const [threshold, setThreshold] = useState(1)
  const [review, setReview] = useState<{ view: OwnerChangeView; fails: string | null; data: Hex } | null>(null)
  const [quoted, setQuoted] = useState<Quoted | null>(null)
  const [sent, setSent] = useState<Sent | null>(null)
  const [done, setDone] = useState<{ text: string; hash: string } | null>(null)
  const act = useAction()

  useEffect(() => {
    let live = true
    ;(async () => {
      try {
        const v = await adminSafeView(app.env, admin, props.chain, props.safe)
        const ks = v.toCreate ? new Map<string, OwnerKind>() : await ownerKinds(await ctxFor(app.env.db, props.chain), app.env.core, v.state.owners, me)
        if (!live) return
        setAv(v)
        setKinds(ks)
      } catch (e) {
        if (live) setLoadError(short(e))
      }
    })()
    return () => {
      live = false
    }
  }, [k])

  const st = av?.state
  const canSign = !!av && !av.toCreate && av.isOwner && !av.problem && !!av.tree
  const solo = st?.threshold === 1
  let parsed: Address | null = null
  try {
    parsed = address.trim() ? parseAddress(address) : null
  } catch {
    parsed = null
  }

  function open(f: Form) {
    act.setError(null)
    setForm(f)
    setAddress('')
    setCompared(false)
    const n = st!.owners.length
    setThreshold(f.kind === 'remove' ? Math.min(st!.threshold, n - 1) : st!.threshold)
  }

  /** The change as a call, its checks, the Safe's call simulated, and the relayer's quote. */
  async function toReview(e: Event) {
    e.preventDefault()
    act.setError(null)
    const f = form!
    await act.run(async (step) => {
      const owners = st!.owners
      let data: Hex
      if (f.kind === 'add') {
        if (!parsed) throw new Error('That isn’t an address.')
        data = ownerChangeData(owners, { kind: 'add', owner: parsed, threshold })
      } else if (f.kind === 'remove') data = ownerChangeData(owners, { kind: 'remove', owner: f.owner, threshold })
      else data = ownerChangeData(owners, { kind: 'threshold', threshold })
      const change = decodeOwnerChange(data)!
      step('Checking the change against the chain')
      const ctx = await ctxFor(app.env.db, props.chain)
      const view = await explainOwnerChange(ctx, app.env.core, props.safe, st!, change, me)
      const call = { to: props.safe, value: 0n, data }
      const fails = view.fails ? null : await safeCallFails(ctx, props.safe, call)
      setReview({ view, fails, data })
      if (view.fails || fails) return
      step('Asking the relayer for its quote')
      setQuoted(await quoteCall(app.env, props.chain, props.safe, call))
    })
  }

  /** The quote again: refused while a setup of this Safe is still on its way, say. */
  async function requote() {
    const q = await act.run(async (step) => {
      step('Asking the relayer for its quote')
      return quoteCall(app.env, props.chain, props.safe, { to: props.safe, value: 0n, data: review!.data })
    })
    if (q) setQuoted(q)
  }

  async function signAndSend() {
    const r = await act.run((step, signal) => adminSendTx(app.env, admin, props.chain, props.safe, quoted!.tx, step, signal))
    if (r) setSent(r)
  }
  async function handInAgain() {
    const v = await act.run((step, signal) => handInDirect(app.env, sent!.hash, step, signal))
    if (v) setSent({ ...sent!, relay: v, handInError: undefined })
  }
  async function propose() {
    const r = await act.run((step) => adminProposeTx(app.env, admin, props.chain, props.safe, quoted!.tx, step))
    if (r) setDone({ text: `Proposed at nonce ${r.nonce} and signed with your ${r.slot === 0 ? 'first' : 'second'} one-time key for it. ${r.note ?? 'The other signers confirm it in this app or in Safe’s app.'}`, hash: r.hash })
  }
  function back() {
    setForm(null)
    setReview(null)
    setQuoted(null)
    setSent(null)
    setDone(null)
    setK(k + 1)
  }

  const n = st?.owners.length ?? 0
  const options = (from: number, to: number) => Array.from({ length: Math.max(0, to - from + 1) }, (_, i) => from + i)
  return (
    <Screen title="Signers and threshold" back={`/safe/${props.chain}/${props.safe}`} testid="owners">
      {loadError && <p class="error">{loadError}</p>}
      {!av && !loadError && <p class="t-muted">Reading the Safe…</p>}
      {av?.toCreate && (
        <Panel tone="warn" testid="owners-to-create">
          {offer?.freeSetups ? (
            <p data-testid="owners-create-free">
              Your Winterlock Wallet isn’t on {c.name} yet: create it on{' '}
              <a href={`#/safe/${props.chain}/${props.safe}`} data-testid="go-create">
                its screen
              </a>
              , for free. Add signers after that.
            </p>
          ) : (
            <p>Your Winterlock Wallet isn’t on {c.name} yet: your first transfer creates it. Add signers after that.</p>
          )}
        </Panel>
      )}
      {st && kinds && !av?.toCreate && !review && (
        <Panel title={`${st.threshold} of ${n} signer${n === 1 ? '' : 's'} must sign`} testid="owners-list">
          <ul class="list t-small">
            {st.owners.map((o, i) => (
              <li key={o} class="list-row" data-testid={`owner-${i}`} data-kind={kinds.get(o.toLowerCase())}>
                <ShortAddr value={o} />
                <span>
                  {kinds.get(o.toLowerCase()) === 'no-code' ? <Term tip={kindText['no-code']}>an ordinary account</Term> : kindText[kinds.get(o.toLowerCase()) ?? 'no-code']}
                  {canSign && n > 1 && !form && (
                    <>
                      {' '}
                      <button type="button" class="btn btn--secondary" data-testid={`remove-owner-${i}`} onClick={() => open({ kind: 'remove', owner: o })}>
                        Remove
                      </button>
                    </>
                  )}
                </span>
              </li>
            ))}
          </ul>
          {!canSign && av && (
            <p class="t-muted t-small" data-testid="owners-cant-sign">
              {av.problem ?? (av.isOwner ? 'This browser has no key tree for this Safe yet: join it first.' : 'Your Winterlock signer isn’t a signer of this Safe.')} Changes need this browser’s signature.
            </p>
          )}
          {canSign && !form && (
            <div class="actions row">
              <button class="btn btn--primary" type="button" data-testid="add-owner" onClick={() => open({ kind: 'add' })}>
                Add a signer
              </button>
              {n > 1 && (
                <button type="button" class="btn btn--secondary" data-testid="change-threshold" onClick={() => open({ kind: 'threshold' })}>
                  Change the threshold
                </button>
              )}
            </div>
          )}
        </Panel>
      )}
      {st && form && !review && (
        <form class="panel" onSubmit={toReview} data-testid="owner-form">
          {form.kind === 'add' && (
            <>
              <label>
                The new signer’s address: their Winterlock signer, which their setup showed them
                <input class="input" data-testid="owner-input" autocomplete="off" spellcheck={false} value={address} onInput={(e) => setAddress((e.target as HTMLInputElement).value)} placeholder="0x…" />
              </label>
              {parsed && (
                <>
                  <OwnerAddress address={parsed} testid="new-owner-address" />
                  <label class="check">
                    <input type="checkbox" data-testid="owner-compared" checked={compared} onChange={(e) => setCompared((e.target as HTMLInputElement).checked)} />
                    The new signer read me the first and last 8 characters their setup showed them, and they are the bold ones above.
                  </label>
                </>
              )}
            </>
          )}
          {form.kind === 'remove' && (
            <>
              <p>Remove this signer:</p>
              <OwnerAddress address={form.owner} testid="remove-owner-address" />
            </>
          )}
          <label>
            Signers who must sign each transaction, {form.kind === 'threshold' ? 'from now on' : 'after it'}
            <select class="input" data-testid="threshold-input" value={threshold} onChange={(e) => setThreshold(Number((e.target as HTMLSelectElement).value))}>
              {options(1, form.kind === 'add' ? n + 1 : form.kind === 'remove' ? n - 1 : n).map((t) => (
                <option key={t} value={t}>
                  {t} of {form.kind === 'add' ? n + 1 : form.kind === 'remove' ? n - 1 : n}
                </option>
              ))}
            </select>
          </label>
          <ErrorLine error={act.error} />
          {act.busy ? (
            <Progress step={act.step} started={act.started} />
          ) : (
            <div class="actions row">
              <button class="btn btn--primary"
                type="submit"
                data-testid="owner-review"
                disabled={(form.kind === 'add' && (!parsed || !compared)) || (form.kind === 'threshold' && threshold === st.threshold)}
              >
                Review
              </button>
              <button type="button" class="btn btn--secondary" onClick={() => setForm(null)}>
                Cancel
              </button>
            </div>
          )}
        </form>
      )}
      {review && (
        <Panel title="Check before you sign" testid="owner-review-panel">
          <Describe d={{ kind: 'owners', change: review.view.change }} tokens={{}} safe={props.safe} lead />
          <OwnerChangeFacts view={review.view} />
          {review.fails && (
            <p class="error" data-testid="call-fails">
              Sent now, the Safe’s call would fail ({review.fails}).
            </p>
          )}
          {quoted && (
            <p data-testid="relayer-cost" data-nonce={String(quoted.tx.nonce)}>
              The Safe pays the relayer at most <strong {...quoted.mostAttrs}>{quoted.most}</strong> for sending it{quoted.debt ? `, including ${quoted.debt} for setups it paid for` : ''}.
            </p>
          )}
          {/* the nonce in Details, as on a site's request (#79) */}
          {quoted && <TxDetails nonce={quoted.tx.nonce} />}
          {quoted &&
            (solo ? (
              <p class="t-muted t-small">This browser signs with a one-time key and hands it to the relayer, which sends it at once: the Safe needs no other signature.</p>
            ) : (
              <p class="t-muted t-small">This browser signs with a one-time key, and the app posts the proposal to Safe’s Transaction Service. Nothing changes until enough signers confirm it and it is handed to the relayer.</p>
            ))}
          <ErrorLine error={act.error} />
          {sent ? (
            <SentResult sent={sent} explorer={c.explorer} busy={act.busy} onAgain={handInAgain} back={back} wallet={isSoloSafe(props.safe, me)} />
          ) : done ? (
            <>
              <p class="okline" data-testid="done" data-hash={done.hash}>
                {done.text}
              </p>
              <button class="btn btn--primary" type="button" onClick={() => go(`/safe/${props.chain}/${props.safe}/tx/${done.hash}`)}>
                See it
              </button>
            </>
          ) : act.busy ? (
            <Progress step={act.step} started={act.started} />
          ) : (
            <div class="actions row">
              {!quoted && !review.view.fails && !review.fails && (
                <button class="btn btn--primary" type="button" data-testid="quote-again" onClick={requote}>
                  Ask for the quote again
                </button>
              )}
              {quoted && (
                <LastKeyGate chain={props.chain} safe={props.safe} nonce={Number(quoted.tx.nonce)} hash={quoted.quote.safeTxHash} label={solo ? 'Hold to sign and send' : 'Hold to sign and propose'} onDone={solo ? signAndSend : propose}>
                {solo ? (
                  <button class="btn btn--primary" type="button" data-testid="sign-send" onClick={signAndSend}>
                    Sign and send
                  </button>
                ) : (
                  <button class="btn btn--primary" type="button" data-testid="sign-propose" onClick={propose}>
                    Sign and propose
                  </button>
                )}
                </LastKeyGate>
              )}
              <button type="button" class="btn btn--secondary" onClick={() => setReview(null)}>
                Change
              </button>
            </div>
          )}
          {(sent || done) && (
            <p>
              <button type="button" class="btn btn--secondary" data-testid="owners-back" onClick={back}>
                Back to the signers
              </button>
            </p>
          )}
        </Panel>
      )}
    </Screen>
  )
}
