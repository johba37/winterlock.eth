// A Safe: joining it (owner address, enrolment), its queue, a transaction, and a new transfer. Its
// owners and threshold are on their own screen (owners.tsx).

import type { ComponentChildren } from 'preact'
import { useEffect, useRef, useState } from 'preact/hooks'
import { type Address, encodeFunctionData, getAddress } from 'viem'
import { chooseSafe } from '../lib/current'
import { short } from '../lib/chain'
import { useApp } from '../app'
import { type AdminSafeView, type Quoted, type Sent, adminConfirm, createSolo, adminProposeTx, adminRelay, adminSafeView, adminSendTx, handInDirect, mostPaid, paysRelayer, quoteTransfer, relayed } from '../lib/admin-flows'
import { type ChainOffer, type RelayedView, chainOffer, relayerTerms, relayerUrl } from '../lib/relayer'
import { ctxFor, fmtEth, safeCallFails } from '../lib/chain'
import { chainById } from '../lib/chains'
import { isSoloSafe } from '../lib/solo'
import type { Hex } from '../lib/db'
import { type Collected, type QueueItem, collect, listingHash, parseAddress, type Rejected, queue, refusePaymentToOwner, safeTxHash, tokenInfo } from '../lib/flows'
import { type Away, queuesFor, transaction } from '../lib/queues'
import type { Refusal } from '../lib/confirmations'
import { type Decoded, ERC20_ABI, decode, formatUnits, fromService, parseSignature, parseUnits, safeTx, signatureDevice, tokensOf } from '../lib/safe'
import type { ServiceTx } from '../lib/service'
import { Addr, Chevron, ErrorLine, Explorer, Glyph, Panel, Progress, type RouteSpec, Screen, ScreenFoot, go, routeAt, useAction } from '../ui'
import { ApprovalLine } from './approvals'
import { BalanceChanges } from './balance-changes'
import { SafeSettingsView, TakeoverCheck, useSafeSettings } from './guards'
import { OwnerChangeChecks } from './owners'
import { KeysLine, KeysNotice, NonceChoice, ReplaceAction, canCancel, leftAt, useNonceKeys } from './replace-cancel'
import { type QuotedAt, cancelAt, proposeAt, quoteTransferAt, sendAt } from '../lib/replace'
import { Readable } from './readable'
import { OwnerAddress } from './setup'
import { AddressBookOptions, HoldGate, RecipientNotes } from './recipients'
import { type RecipientCheck, checkRecipient, recordRecipient, refuseTokenToItself } from '../lib/recipients'
import { refuseEthNotTaken } from '../lib/recipient-wallets'
import { ListWarning, useListHits } from './warning-lists'
import { LastKeyGate } from './last-key'
import { type Hit, listHits, targetsOf } from '../lib/warning-lists'
import { SelfCall } from './safe-undo'
import { removesGuard } from '../lib/safe-undo'
import { defaultAsset, keysLow, plainWallet, showWaiting } from '../lib/wallet-view'

export function useTokens(chain: number) {
  const app = useApp()
  const [tokens, setTokens] = useState<Record<string, { symbol: string; decimals: number }>>({})
  async function want(token: Address) {
    const k = token.toLowerCase()
    if (tokens[k]) return
    try {
      const info = await tokenInfo(await ctxFor(app.env.db, chain), token)
      setTokens((t) => ({ ...t, [k]: info }))
    } catch {
      /* shown raw */
    }
  }
  return { tokens, want }
}

/** The relayer's offer on a chain (lib/relayer.ts): undefined while it is read, null if it isn't.
 * Where its setups are free, a Winterlock Wallet can be created now; elsewhere its first transfer
 * creates it, and the screens say which. */
export function useChainOffer(chain: number): ChainOffer | null | undefined {
  const app = useApp()
  const [offer, setOffer] = useState<ChainOffer | null | undefined>(undefined)
  useEffect(() => {
    let live = true
    chainOffer(app.env.db, chain).then(
      (o) => live && setOffer(o),
      () => live && setOffer(null),
    )
    return () => {
      live = false
    }
  }, [chain])
  return offer
}

export function Describe(props: { d: Decoded; tokens: Record<string, { symbol: string; decimals: number }>; safe: Address }) {
  const d = props.d
  if (d.kind === 'cancel') return <p>Cancel: an empty transaction that only uses up this nonce.</p>
  if (d.kind === 'eth')
    return (
      <p data-testid="tx-summary">
        Send <strong>{formatUnits(d.value, 18)} ETH</strong> to <code>{d.to}</code>
      </p>
    )
  if (d.kind === 'erc20') {
    const t = props.tokens[d.token.toLowerCase()]
    return (
      <p data-testid="tx-summary">
        Send <strong>{t ? `${formatUnits(d.amount, t.decimals)} ${t.symbol}` : `${d.amount} units of token ${d.token}`}</strong> to <code>{d.to}</code>
        {t && (
          <span class="t-muted t-small">
            {' '}
            (token <code>{d.token}</code>)
          </span>
        )}
      </p>
    )
  }
  if (d.kind === 'approve')
    return (
      <p data-testid="tx-summary">
        <span class="state-mark state-mark--chip state-mark--pending">approval</span> Approves transaction <code>{d.hash.slice(0, 10)}…</code> of the Safe at <code>{d.to}</code> (approveHash): the board shows that
        transaction before it signs.
      </p>
    )
  if (d.kind === 'allowance') return <ApprovalLine approval={{ kind: 'erc20', how: 'approve', token: d.token, spender: d.spender, amount: d.amount }} tokens={props.tokens} />
  if (d.kind === 'approval') return <ApprovalLine approval={d.approval} tokens={props.tokens} />
  if (d.kind === 'batch')
    return (
      <div data-testid="tx-summary">
        <p>
          <span class="state-mark state-mark--chip">batch</span> {d.calls.length} calls, made in this order, all or none (a delegatecall to Safe’s MultiSendCallOnly, which can only make calls):
        </p>
        <ol class="calls">
          {d.calls.map((c, i) => (
            <li key={i} data-testid="batch-call">
              <Describe d={c.decoding.decoded} tokens={props.tokens} safe={props.safe} />
            </li>
          ))}
        </ol>
      </div>
    )
  if (d.kind === 'exec')
    return (
      <div data-testid="tx-summary">
        <p>
          <span class="state-mark state-mark--chip state-mark--pending">execution</span> Executes a transaction of the Safe at <code>{d.to}</code> (execTransaction, with {d.signatures} bytes of signatures), at that
          Safe’s nonce when it runs:
        </p>
        <div data-testid="tx-executed">
          <Describe d={d.inner.decoded} tokens={props.tokens} safe={d.to} />
        </div>
      </div>
    )
  if (d.kind === 'owners') {
    const ch = d.change
    return (
      <div data-testid="tx-summary" data-change={ch.kind}>
        <p>
          <span class="state-mark state-mark--chip state-mark--danger">signers</span> {ch.kind === 'add' && <>Adds a signer, and sets the threshold to <strong>{ch.threshold}</strong>:</>}
          {ch.kind === 'remove' && <>Removes a signer, and sets the threshold to <strong>{ch.threshold}</strong>:</>}
          {ch.kind === 'swap' && <>Replaces a signer with another:</>}
          {ch.kind === 'threshold' && (
            <>
              Sets the threshold to <strong>{ch.threshold}</strong>: that many signers must sign each transaction.
            </>
          )}
        </p>
        {(ch.kind === 'add' || ch.kind === 'remove') && <OwnerAddress address={ch.owner} testid="change-owner" />}
        {ch.kind === 'swap' && (
          <>
            <p class="t-small">Out:</p>
            <OwnerAddress address={ch.oldOwner} testid="change-old-owner" />
            <p class="t-small">In:</p>
            <OwnerAddress address={ch.newOwner} testid="change-owner" />
          </>
        )}
      </div>
    )
  }
  if (d.kind === 'self') return <SelfCall d={d} />
  return (
    <div data-testid="tx-summary">
      <p>
        <span class="state-mark state-mark--chip state-mark--danger">raw call</span> Calls <code>{d.to}</code>
        {d.value > 0n && <> with {formatUnits(d.value, 18)} ETH</>}, function <code>{d.selector}</code>. The app can’t say what it does.
      </p>
      <details>
        <summary class="t-small">Raw data ({(d.data.length - 2) / 2} bytes)</summary>
        <code class="t-small">{d.data}</code>
      </details>
    </div>
  )
}

/** A Safe's screen, at the top of the app: the home shows the chosen Safe here, and opening a Safe
 * chooses it (lib/current.ts). `children` come last: the sites connected to it (app.tsx). */
export function SafeScreen(props: { chain: number; safe: Address; children?: ComponentChildren; view?: 'home' | 'waiting' }) {
  const app = useApp()
  const admin = app.adminDevice!
  useEffect(() => {
    chooseSafe(app.env.db, props.chain, props.safe).catch(() => {})
  }, [])
  const [aview, setAview] = useState<AdminSafeView | null>(null)
  const [items, setItems] = useState<QueueItem[] | null>(null)
  const [away, setAway] = useState<Away[]>([])
  const [loadError, setLoadError] = useState<string | null>(null)
  const [k, setK] = useState(0)
  const { tokens, want } = useTokens(props.chain)
  const c = chainById(props.chain)
  // the relayer's offer on this chain (its USDC, free setups, a first balance), and the Safe's USDC
  const [offer, setOffer] = useState<ChainOffer | null>(null)
  const [usdc, setUsdc] = useState<bigint | null>(null)
  const create = useAction()
  // its modules, guard and fallback handler, read again with the rest
  const settings = useSafeSettings(props.chain, props.safe, k)

  useEffect(() => {
    chainOffer(app.env.db, props.chain)
      .then(setOffer)
      .catch(() => setOffer(null))
  }, [])

  useEffect(() => {
    if (!offer?.usdc) return
    let live = true
    ;(async () => {
      try {
        const ctx = await ctxFor(app.env.db, props.chain)
        const b = await ctx.client.readContract({ address: offer.usdc!, abi: ERC20_ABI, functionName: 'balanceOf', args: [props.safe] })
        if (live) setUsdc(b)
      } catch {
        /* not shown */
      }
    })()
    return () => {
      live = false
    }
  }, [offer, k])

  /** The member's own Safe, created now at the relayer's cost: where setups are free, it needs nothing first. */
  async function createNow() {
    const ok = await create.run(async (step, signal) => {
      await createSolo(app.env, admin, props.chain, props.safe, step, signal)
      return true
    })
    if (ok) setK((n) => n + 1)
  }

  useEffect(() => {
    let live = true
    setLoadError(null)
    ;(async () => {
      try {
        const av = await adminSafeView(app.env, admin, props.chain, props.safe)
        if (!live) return
        setAview(av)
        // a Safe still to be created has nothing at Safe's service
        if (av.toCreate) {
          setItems([])
          return
        }
        const q = await queue(app.env, admin, props.chain, props.safe, av.state.nonce)
        if (!live) return
        setItems(q.items)
        setAway(q.away)
        for (const it of q.items) for (const tk of tokensOf(it.decoding.decoded)) want(tk)
      } catch (e) {
        if (live) setLoadError(short(e))
      }
    })()
    return () => {
      live = false
    }
  }, [k])

  // a Safe still to be created: read again every 15 seconds, so that funds sent to it show
  useEffect(() => {
    if (!aview?.toCreate) return
    const t = setTimeout(() => setK((n) => n + 1), 15_000)
    return () => clearTimeout(t)
  }, [aview])

  const state = aview?.state
  const isOwner = aview?.isOwner
  const canSign = !!aview?.tree || (!!aview?.toCreate && !aview.problem)
  // the member's own 1-of-1 Safe (lib/solo.ts) is their Winterlock Wallet
  const wallet = isSoloSafe(props.safe, getAddress(admin.owner))
  // the free creation is the first step there: a transfer waits for it
  const createFirst = !!aview?.toCreate && !aview.problem && !!offer?.freeSetups
  const here = `/safe/${props.chain}/${props.safe}`
  const stateLine = state && !aview?.toCreate && (
    <p class="t-small" data-testid="safe-state">
      {state.threshold} of {state.owners.length} signers, next nonce <code>{state.nonce}</code>, Safe v{state.version}
    </p>
  )
  const relayerAway = away.some((a) => a.source === 'relayer')
  const pending = items?.length ?? 0
  // the key tree shows on the home only while it runs low, or there is none
  const treeLow = !!aview && !aview.toCreate && !!aview.isOwner && !aview.problem && (!aview.tree || keysLow(aview.left, aview.capacity))

  // what waits for signatures, on its own screen
  if (props.view === 'waiting')
    return (
      <Screen title="Waiting for signatures" back={here} testid="waiting">
        {loadError && <p class="error">{loadError}</p>}
        <section class="panel" data-testid="queue">
          {items === null && !loadError && <p class="t-muted">Reading the queues…</p>}
          <QueuesAway away={away} shared={(state?.threshold ?? 1) > 1} />
          {items?.length === 0 && <p class="t-muted">Nothing pending.</p>}
          <ul class="list">
            {items?.map((it) => (
              <li key={it.hash}>
                <a class="list-row list-row--link" href={`#${here}/tx/${it.hashOk ? it.hash : it.service.safeTxHash}`} data-testid="queue-item" data-hash={it.hash}>
                  <span class="list-row__main">
                    <span class="list-row__eyebrow">
                      Nonce <span class="mono">{it.tx.nonce.toString()}</span>
                    </span>
                    {it.hashOk ? (
                      <Describe d={it.decoding.decoded} tokens={tokens} safe={props.safe} />
                    ) : (
                      <span class="error" data-testid="queue-hash-differs">
                        The queue’s hash differs from the one computed here, so what it does isn’t shown, and this browser won’t sign it.
                      </span>
                    )}
                    <span class="list-row__meta" data-testid="queue-count" data-valid={it.confirmations}>
                      {it.confirmations} of {state?.threshold ?? '?'} signatures{it.mine ? ', including yours' : ''}
                    </span>
                    <NotCounted n={it.notCounted} />
                    {(state?.threshold ?? 1) > 1 && <NotAtService held={it.held} onlyRelayer={it.onlyRelayer} />}
                  </span>
                </a>
              </li>
            ))}
          </ul>
          <div class="actions row">
            <button type="button" class="btn btn--primary" data-testid="new-transfer" disabled={!canSign} onClick={() => go(`${here}/send`)}>
              New transfer
            </button>
            <button type="button" class="btn btn--secondary" data-testid="refresh" onClick={() => setK(k + 1)}>
              Refresh
            </button>
          </div>
        </section>
      </Screen>
    )

  // the home: the balance, Send and Receive, what waits, then rows that open
  return (
    <Screen title={wallet ? 'Winterlock Wallet' : 'Safe'} testid="safe" switcher>
      <section class="stack stack--sm" aria-label="Balance">
        {aview ? (
          <p class="balance" data-testid="safe-balance" data-wei={aview.balance.toString()} data-usdc={usdc?.toString()}>
            <span class="balance__amount">{fmtEth(aview.balance)} ETH</span>
            {usdc !== null && <span class="balance__amount">{formatUnits(usdc, 6)} USDC</span>}
          </p>
        ) : (
          !loadError && <p class="t-muted">Reading…</p>
        )}
        <div class="send-receive">
          <button type="button" class={`btn ${createFirst ? 'btn--secondary' : 'btn--primary'}`} data-testid="new-transfer" disabled={!canSign} onClick={() => go(`${here}/send`)}>
            Send
          </button>
          <a class="btn btn--secondary" href={`#${here}/receive`} data-testid="go-receive">
            Receive
          </a>
        </div>
      </section>
      {loadError && <p class="error">{loadError}</p>}
      {showWaiting(pending, relayerAway) && (
        <ul class="list">
          <li>
            <a class="list-row list-row--link" href={`#${here}/waiting`} data-testid="go-waiting" data-count={pending}>
              <span class="list-row__main">
                <span class="list-row__title">
                  {pending > 0 ? (
                    <span class="state-mark state-mark--pending">
                      <Glyph id="state-part" />
                      {pending} waiting
                    </span>
                  ) : (
                    'Waiting for signatures'
                  )}
                </span>
                {relayerAway && <span class="list-row__meta">The relayer’s queue doesn’t answer.</span>}
              </span>
              <span class="list-row__side">
                Review
                <Chevron />
              </span>
            </a>
          </li>
        </ul>
      )}
      {aview && !aview.toCreate && <SafeSettingsView chain={props.chain} safe={props.safe} read={settings} undo={!!aview.tree && !aview.problem} part="rest" />}
      {aview?.toCreate && (
        <Panel title={`Your Winterlock Wallet, not on ${c.name} yet`} tone={aview.problem ? 'danger' : 'plain'} testid="to-create">
          {aview.problem ? (
            <p class="error" data-testid="chain-problem">
              {aview.problem}
            </p>
          ) : (
            <>
              <p>Its address is fixed already, so it can receive ETH and tokens on {c.name} now. Your Winterlock signer is its only signer.</p>
              {offer?.freeSetups ? (
                <>
                  <p data-testid="create-free">
                    On {c.name} the relayer creates it for free: your wallet, your Winterlock signer on it and this browser’s keys, in one transaction at its own cost, which your wallet never pays back.
                    {offer.grantUsdc ? ` The relayer also gives your wallet ${formatUnits(offer.grantUsdc, 6)} test USDC to start, once for each signer, while its supply lasts: enough for a few transactions and their fees.` : ''}
                  </p>
                  <ErrorLine error={create.error} />
                  {create.busy ? (
                    <Progress step={create.step} started={create.started} />
                  ) : (
                    <button class="btn btn--primary" type="button" data-testid="create-now" onClick={createNow}>
                      Create it now
                    </button>
                  )}
                </>
              ) : (
                <p>
                  Your first transfer creates it: the relayer creates your wallet, sets up your Winterlock signer on it and enrols this browser’s keys, in one transaction at its own cost. That first transfer pays it back. It needs at least 0.001 ETH for that.
                </p>
              )}
            </>
          )}
        </Panel>
      )}
      {state && !isOwner && (
        <Panel title="Ask your team to add you" tone="warn" testid="not-owner">
          <p>Your Winterlock signer’s address isn’t a signer of this Safe yet. One of its current signers adds it: in their Winterlock extension, under the Safe’s Signers and threshold, or in Safe’s app:</p>
          <ol class="step-list">
            <li>
              Open the Safe in Safe’s app:{' '}
              <a href={`${c.safeApp}/settings/setup?safe=${c.shortName}:${props.safe}`} target="_blank" rel="noreferrer noopener">
                Settings, Setup
              </a>
              .
            </li>
            <li>Add a new signer: paste your Winterlock signer’s address, below, and choose the threshold the team agrees on.</li>
            <li>The Safe’s signers sign and execute that change as usual.</li>
          </ol>
          <Addr value={admin.owner} full />
          <button type="button" class="btn btn--secondary" data-testid="check-again" onClick={() => setK(k + 1)}>
            Check again
          </button>
        </Panel>
      )}
      {aview && !aview.toCreate && aview.isOwner && aview.problem && (
        <Panel title="This browser can’t sign here" tone="danger" testid="tree-panel">
          <p data-testid="chain-problem">{aview.problem}</p>
          {aview.behind && (
            <p>
              <a href={`#/join/${props.safe}`} data-testid="go-join-safe">
                {wallet ? 'Set up this browser for your wallet' : 'Join the Safe'}
              </a>
              : the relayer sends the admin operations this browser holds with its setup.
            </p>
          )}
        </Panel>
      )}
      {treeLow && (
        <Panel title="Key tree" tone="warn" testid="tree-panel">
          {aview.tree ? (
            <p data-testid="tree-state" data-left={aview.left}>
              {aview.left} of {aview.capacity} nonces left for this browser on {wallet ? 'your wallet' : 'this Safe'} (nonces {aview.tree.start} to {aview.tree.start + aview.capacity - 1}).
            </p>
          ) : (
            <>
              <p data-testid="tree-state" data-left="0">
                This browser has no key tree for {wallet ? 'your wallet' : 'this Safe'} yet.
              </p>
              <a href={`#/join/${props.safe}`} data-testid="go-join-safe">
                {wallet ? 'Set up this browser for your wallet' : 'Join the Safe'}
              </a>
            </>
          )}
        </Panel>
      )}
      <div class="home-rows">
        <ul class="list">
          {isOwner && state && (
            <li>
              <a class="list-row list-row--link" href={`#${here}/owners`} data-testid="go-owners">
                <span class="list-row__main">
                  <span class="list-row__title">Signers and threshold</span>
                  <span class="list-row__meta">
                    {state.threshold} of {state.owners.length} must sign
                  </span>
                </span>
                <Chevron />
              </a>
            </li>
          )}
          <li>
            <a class="list-row list-row--link" href="#/owner" data-testid="go-owner">
              <span class="list-row__title">Your Winterlock signer and keys</span>
              <Chevron />
            </a>
          </li>
          {!aview?.toCreate && (
            <li>
              <a class="list-row list-row--link" href={`${c.safeApp}/home?safe=${c.shortName}:${props.safe}`} target="_blank" rel="noreferrer noopener" data-testid="wallet-is-safe">
                <span class="list-row__main">
                  <span class="list-row__title">Activity and all balances</span>
                  <span class="list-row__meta">{wallet ? 'In Safe’s app: your wallet is a Safe contract' : 'In Safe’s app'}</span>
                </span>
                <Chevron />
              </a>
            </li>
          )}
        </ul>
        <details class="disclosure" data-testid="wallet-details">
          <summary class="disclosure__summary">{wallet ? 'Wallet details' : 'Safe details'}</summary>
          <div class="disclosure__body">
            <Addr label={`${wallet ? 'Your Winterlock Wallet' : 'Safe'} on ${c.name}`} value={props.safe} testid="safe-address" full />
            {stateLine}
            {aview && !aview.toCreate && <SafeSettingsView chain={props.chain} safe={props.safe} read={settings} part="default" />}
            {aview?.tree && !treeLow && (
              <p class="t-small" data-testid="tree-state" data-left={aview.left}>
                Key tree: {aview.left} of {aview.capacity} nonces left for this browser on {wallet ? 'your wallet' : 'this Safe'} (nonces {aview.tree.start} to {aview.tree.start + aview.capacity - 1}).
              </p>
            )}
          </div>
        </details>
        {props.children}
      </div>
    </Screen>
  )
}

/** The queues that didn't answer, and what the list then is. `shared`: a Safe with more than one
 * owner, whose co-owners may read Safe's service. */
function QueuesAway(props: { away: Away[]; shared: boolean }) {
  const relayer = props.away.find((a) => a.source === 'relayer')
  const service = props.away.find((a) => a.source === 'service')
  return (
    <>
      {relayer && (
        <p class="t-small error" data-testid="queue-away" data-source="relayer">
          {relayer.error} This list is Safe’s service’s. This browser signs once the relayer’s queue answers: it records each signature there first.
        </p>
      )}
      {service && props.shared && (
        <p class="t-small t-muted" data-testid="queue-away" data-source="service">
          Safe’s Transaction Service doesn’t answer: this list is the relayer’s queue.
        </p>
      )}
    </>
  )
}

/** For a Safe with more than one owner: what Safe's service doesn't hold, which co-owners who
 * use Safe's app don't see. */
function NotAtService(props: { held: string[]; onlyRelayer: number }) {
  if (!props.held.includes('relayer')) return null
  if (!props.held.includes('service'))
    return (
      <span class="t-small t-muted" data-testid="not-at-service">
        Only in the relayer’s queue: co-signers who use Safe’s app don’t see it.
      </span>
    )
  if (props.onlyRelayer > 0)
    return (
      <span class="t-small t-muted" data-testid="not-at-service">
        {props.onlyRelayer === 1 ? 'One of its signatures is' : `${props.onlyRelayer} of its signatures are`} only in the relayer’s queue: Safe’s app doesn’t show {props.onlyRelayer === 1 ? 'it' : 'them'}.
      </span>
    )
  return null
}

/** The confirmations a queue lists that the checks here don't count (lib/confirmations.ts). */
function NotCounted(props: { n: number }) {
  if (!props.n) return null
  return (
    <span class="t-small t-muted" data-testid="not-counted" data-n={props.n}>
      {props.n === 1 ? 'The queue lists one more signature, which doesn’t count.' : `The queue lists ${props.n} more signatures, which don’t count.`}
    </span>
  )
}

/** Why a listed signature doesn't count, in a few words. */
const NOT_COUNTED: Record<Refusal, string> = {
  'wrong-hash': 'not checked: the fields don’t match the hash',
  unreadable: 'not a signature the Safe takes',
  'not-owner': 'doesn’t count',
  'no-code': 'no signer contract at this address',
  invalid: 'not a valid signature of this transaction',
  'not-approved': 'not approved on chain',
  duplicate: 'this signer’s signature counts once',
}

export function TxScreen(props: { chain: number; safe: Address; hash: Hex }) {
  const app = useApp()
  const admin = app.adminDevice!
  const [rec, setRec] = useState<ServiceTx | null>(null)
  const [away, setAway] = useState<Away[]>([])
  const [hashOk, setHashOk] = useState<boolean | null>(null)
  const [col, setCol] = useState<Collected | null>(null)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [k, setK] = useState(0)
  const [done, setDone] = useState<{ text: string; tx?: string } | null>(null)
  const [rejecting, setRejecting] = useState(false)
  const [rejected, setRejected] = useState<Rejected | null>(null)
  // why Winterlock doesn't sign it, if it doesn't (lib/takeover.ts)
  const [refused, setRefused] = useState<string | null>(null)
  // the relayer's fee account, and its view of this transaction if handed in
  const [feeAccount, setFeeAccount] = useState<Address | null>(null)
  const [relay, setRelay] = useState<RelayedView | null>(null)
  const act = useAction()
  const { tokens, want } = useTokens(props.chain)
  const c = chainById(props.chain)

  useEffect(() => {
    ;(async () => {
      try {
        relayerUrl(app.env.db)
          .then(relayerTerms)
          .then((t) => setFeeAccount(getAddress(t.feeAccount)))
          .catch(() => setFeeAccount(null))
        relayed(app.env, props.hash).then(setRelay)
        const got = await transaction(await queuesFor(app.env.db, props.chain), props.hash, listingHash(app.env.core, props.chain, props.safe))
        const r = got.value
        setRec(r)
        setAway(got.away)
        if (r.dataDropped) return
        const t = fromService(r)
        setHashOk((await safeTxHash(app.env.core, props.chain, props.safe, t)).toLowerCase() === props.hash.toLowerCase())
        for (const tk of tokensOf(decode(t, props.safe).decoded)) want(tk)
        if (t.gasPrice > 0n && BigInt(t.gasToken)) want(t.gasToken)
        setCol(await collect(app.env, props.chain, props.safe, props.hash, r))
      } catch (e) {
        setLoadError(short(e))
      }
    })()
  }, [k])

  async function doConfirm() {
    const r = await act.run((step) => adminConfirm(app.env, admin, props.chain, props.safe, props.hash, step))
    if (r) setDone({ text: r.note ?? `Confirmed with your ${r.slot === 0 ? 'first' : 'second and last'} one-time key for this nonce.` })
    setK(k + 1)
  }
  async function doReject() {
    const n = Number(t!.nonce)
    const r = await act.run((step) => cancelAt(app.env, admin, props.chain, props.safe, n, leftAt(keys)!, step))
    setRejecting(false)
    if (r) setRejected(r)
    setK(k + 1)
  }
  async function doRelay() {
    const v = await act.run((step, signal) => adminRelay(app.env, props.chain, props.safe, props.hash, step, signal))
    if (v) {
      setRelay(v)
      if (v.status === 'refused') act.setError(`The relayer refused it: ${v.reason ?? 'no reason given'}.`)
      else if (v.status === 'included')
        setDone({ text: v.callSuccess === false ? `The relayer sent it, but ${wallet ? 'your wallet’s' : 'the Safe’s'} call failed: the nonce is used.` : 'The relayer sent it: executed.', tx: v.txHash })
      else setDone({ text: v.status === 'waiting' ? `Handed to the relayer: ${v.reason ?? 'it sends it soon'}.` : 'Handed to the relayer: it sent it and waits for a block.' })
    }
    setK(k + 1)
  }
  const t = rec && !rec.dataDropped ? fromService(rec) : null
  const decoding = t ? decode(t, props.safe) : null
  // this browser's one-time keys left at the nonce (lib/replace.ts)
  const keys = useNonceKeys(props.chain, props.safe, t && !rec?.isExecuted ? Number(t.nonce) : null, k)
  const listed = useListHits(null, decoding ? targetsOf(decoding.decoded) : [])
  const mineValid = col?.sigs.some((s) => s.owner.toLowerCase() === admin.owner.toLowerCase())
  const ready = col && t && col.sigs.length >= col.threshold && Number(t.nonce) === col.nonce
  // through the relayer: a transaction that pays it, not handed in yet (or refused before)
  const relayable = !!t && !!feeAccount && paysRelayer(t, feeAccount)
  const handedIn = relay && relay.status !== 'refused'
  // the member's own Safe, their Winterlock Wallet: "your wallet" in its lines
  const wallet = isSoloSafe(props.safe, getAddress(admin.owner))
  return (
    <Screen title="Transaction" back={`/safe/${props.chain}/${props.safe}`} testid="tx" route={rec && t ? txRoute(rec.isExecuted, col, !!ready) : null}>
      {loadError && <p class="error">{loadError}</p>}
      {rec?.dataDropped && (
        <Panel>
          <p class="t-small mono">NONCE {String(rec.nonce).padStart(3, '0')}</p>
          <p class="mono t-small">
            <code>{props.hash}</code>
          </p>
          <p class="t-muted" data-testid="data-dropped">
            No queue holds this transaction’s data any more: the relayer’s queue lets it go 30 days after the nonce was used, when the relayer didn’t see it executed. Its hash and {rec.confirmations?.length ?? 0} confirmation
            {(rec.confirmations?.length ?? 0) === 1 ? '' : 's'} remain.
          </p>
        </Panel>
      )}
      {rec && t && decoding && (
        <>
          <Panel>
            <p class="t-small mono">NONCE {String(t.nonce).padStart(3, '0')}</p>
            {hashOk === false && (
              <p class="error" data-testid="hash-differs">
                These fields don’t hash to this SafeTx hash, so what they do isn’t shown, and this browser won’t sign them.
              </p>
            )}
            {hashOk === true && <Describe d={decoding.decoded} tokens={tokens} safe={props.safe} />}
            {hashOk === true && <Readable chain={props.chain} safe={props.safe} tx={t} />}
            {hashOk === true && decoding.decoded.kind === 'owners' && !rec.isExecuted && <OwnerChangeChecks chain={props.chain} safe={props.safe} change={decoding.decoded.change} />}
            {hashOk === true && decoding.warnings.length > 0 && (
              <ul class="warnings t-small">
                {decoding.warnings.map((w) => (
                  <li key={w}>{w}</li>
                ))}
              </ul>
            )}
            {hashOk === true && <ListWarning hits={listed.hits ?? []} onAllowed={listed.refresh} />}
            {hashOk === true && !rec.isExecuted && <TakeoverCheck chain={props.chain} safe={props.safe} tx={t} onRefused={setRefused} />}
            {hashOk === true && !rec.isExecuted && <BalanceChanges chain={props.chain} safe={props.safe} tx={t} relayer={relayable} wallet={wallet} />}
            {hashOk === true && t.gasPrice > 0n && (
              <p class="t-small" data-testid="tx-refund">
                {relayable ? `${wallet ? 'Your wallet' : 'The Safe'} pays the relayer` : <>{wallet ? 'Your wallet' : 'The Safe'} repays <code>{t.refundReceiver}</code></>} at most{' '}
                {!BigInt(t.gasToken)
                  ? `${formatUnits(mostPaid(t), 18)} ETH`
                  : tokens[t.gasToken.toLowerCase()]
                    ? `${formatUnits(mostPaid(t), tokens[t.gasToken.toLowerCase()].decimals)} ${tokens[t.gasToken.toLowerCase()].symbol}`
                    : `${mostPaid(t)} units of the token ${t.gasToken}`}{' '}
                for executing it.
              </p>
            )}
            {relay && (
              <p class="t-small" data-testid="relay-status" data-status={relay.status}>
                The relayer: {relay.status}
                {relay.reason ? ` (${relay.reason})` : ''}
                {relay.txHash && (
                  <>
                    {' '}
                    <Explorer base={c.explorer} tx={relay.txHash} />
                  </>
                )}
              </p>
            )}
            <QueuesAway away={away} shared={(col?.threshold ?? 1) > 1} />
            {(col?.threshold ?? 1) > 1 && (
              <p>
                <NotAtService held={rec.held ?? []} onlyRelayer={(rec.confirmations ?? []).filter((x) => !x.held?.includes('service')).length} />
              </p>
            )}
            <dl class="kv t-small">
              <dt>SafeTx hash</dt>
              <dd>
                <code>{props.hash}</code> {hashOk === true ? <span class="state-mark state-mark--chip state-mark--protected">computed here</span> : hashOk === false ? <span class="state-mark state-mark--chip state-mark--danger">differs</span> : null}
              </dd>
              {rec.proposer && (
                <>
                  <dt>Proposed by</dt>
                  <dd>
                    <code>{rec.proposer}</code>
                  </dd>
                </>
              )}
              {rec.isExecuted && rec.transactionHash && (
                <>
                  <dt>Executed</dt>
                  <dd>
                    <Explorer base={c.explorer} tx={rec.transactionHash} />
                  </dd>
                </>
              )}
            </dl>
          </Panel>
          <Panel title="Signatures" testid="signatures">
            {(rec.confirmations ?? []).length === 0 && <p class="t-muted">None yet.</p>}
            <ul class="list">
              {(col
                ? col.checked.map((c) => ({ owner: c.signer ?? c.owner ?? '', signature: c.signature, held: !!c.here, check: c }))
                : (rec.confirmations ?? []).map((cf) => ({ owner: cf.owner, signature: cf.signature, held: false, check: null }))
              ).map((cf, i) => {
                // the signer the checks found, else the queue's label for it
                const named = !!cf.check && !cf.check.signer
                const you = !named && cf.owner.toLowerCase() === admin.owner.toLowerCase()
                const owner = !col || col.owners.some((o) => o.toLowerCase() === cf.owner.toLowerCase())
                let dev_: number | undefined
                try {
                  if (cf.check?.kind === 'contract' && cf.check.data) dev_ = signatureDevice(cf.check.data)
                  else if (!cf.check) dev_ = signatureDevice(parseSignature(cf.signature!).data)
                } catch {
                  /* unknown form */
                }
                return (
                  <li key={`${i}${cf.owner}${cf.held}`} class="list-row t-small" data-testid="signature" data-counts={cf.check ? String(cf.check.counts) : undefined} data-why={cf.check?.why}>
                    <code>{cf.owner}</code>
                    <span>
                      {named ? 'named by the queue only' : you ? 'you' : owner ? 'another signer' : 'not a signer of this Safe'}
                      {dev_ !== undefined && you ? `, slot ${dev_}` : ''}
                      {cf.held ? ', kept on this device (the service kept an earlier one)' : ''}{' '}
                      {cf.check ? cf.check.counts ? <span class="state-mark state-mark--chip state-mark--protected">counts</span> : <span class="state-mark state-mark--chip state-mark--danger">{NOT_COUNTED[cf.check.why!]}</span> : '…'}
                    </span>
                  </li>
                )
              })}
            </ul>
            {col && (
              <p data-testid="sig-count" data-valid={col.sigs.length} data-threshold={col.threshold}>
                {col.sigs.length} of {col.threshold} needed
              </p>
            )}
          </Panel>
          {!rec.isExecuted && (
            <Panel>
              <ErrorLine error={act.error} />
              {done && (
                <p class="okline" data-testid="done" data-tx={done.tx}>
                  {done.text} {done.tx && <Explorer base={c.explorer} tx={done.tx} />}
                </p>
              )}
              {col && Number(t.nonce) >= col.nonce && <KeysLine keys={keys} nonce={Number(t.nonce)} wallet={wallet} />}
              {!act.busy && ready && feeAccount && !relayable && (
                <p class="t-muted t-small" data-testid="not-relayable">
                  It pays the relayer nothing, so the relayer can’t send it: another signer executes it, in Safe’s app say.
                </p>
              )}
              {!act.busy && col && !ready && Number(t.nonce) > col.nonce && <p class="t-muted t-small">{wallet ? 'Your wallet' : 'The Safe'} executes nonce {col.nonce} first.</p>}
              {!act.busy && col && Number(t.nonce) < col.nonce && (
                <p class="t-muted t-small" data-testid="nonce-used">
                  Nonce {String(t.nonce)} is used up: another transaction at it was executed, so this one can’t execute any more.
                </p>
              )}
              {rejecting && !act.busy && (
                <div data-testid="reject-panel">
                  <p class="t-small">
                    Reject proposes a cancel at nonce {String(t.nonce)}: a transaction that does nothing (0 ETH from {wallet ? 'your wallet' : 'the Safe'} to itself), as Safe’s app’s Reject does. If another signer proposed that cancel
                    already, this confirms it. Whichever transaction at this nonce is executed first uses the nonce up, and the other can’t execute any more. Signing the cancel uses one of the
                    nonce’s two one-time keys.
                  </p>
                  {leftAt(keys) !== null && <KeysNotice nonce={Number(t.nonce)} left={leftAt(keys)!} />}
                </div>
              )}
              {rejected && (
                <p class="okline" data-testid="rejected" data-hash={rejected.hash}>
                  {rejected.note ??
                    `${rejected.confirmed ? 'Confirmed the cancel' : 'Proposed a cancel'} at nonce ${rejected.nonce}, signed with your ${rejected.slot === 0 ? 'first' : 'second and last'} one-time key for it.`}
                  {rejected.refund ? ` ${rejected.refund}` : ''}{' '}
                  <a href={`#/safe/${props.chain}/${props.safe}/tx/${rejected.hash}`} data-testid="see-cancel">
                    See the cancel
                  </a>
                </p>
              )}
            </Panel>
          )}
          {/* the decision at hand, pinned: confirm, send, reject or replace; or the cancel to sign */}
          {!rec.isExecuted && (
            <ScreenFoot testid="tx-foot">
              {act.busy ? (
                <Progress step={act.step} started={act.started} />
              ) : rejecting ? (
                <>
                  <LastKeyGate chain={props.chain} safe={props.safe} nonce={Number(t.nonce)} refresh={k} noted={leftAt(keys) !== null} label="Hold to sign the cancel" onDone={doReject}>
                    <button class="btn btn--primary" type="button" data-testid="reject-sign" onClick={doReject}>
                      Sign the cancel
                    </button>
                  </LastKeyGate>
                  <button type="button" class="btn btn--secondary" onClick={() => setRejecting(false)}>
                    Keep it
                  </button>
                </>
              ) : (
                <>
                  {!mineValid && hashOk && !refused && listed.hits !== null && (
                    <LastKeyGate chain={props.chain} safe={props.safe} nonce={Number(t.nonce)} hash={props.hash} refresh={k} noted={leftAt(keys) !== null} label={listed.hits.length > 0 ? 'Hold to confirm anyway' : 'Hold to confirm'} onDone={doConfirm}>
                      <HoldGate need={listed.hits.length > 0 || removesGuard(t, props.safe)} label={listed.hits.length > 0 ? 'Hold to confirm anyway' : 'Hold to confirm'} onDone={doConfirm} testid="hold-confirm">
                        <button class="btn btn--primary" type="button" data-testid="confirm" onClick={doConfirm}>
                          Confirm with this browser
                        </button>
                      </HoldGate>
                    </LastKeyGate>
                  )}
                  {ready && relayable && !handedIn && listed.hits !== null && (
                    <HoldGate need={listed.hits.length > 0} label="Hold to send anyway" onDone={doRelay} testid="hold-execute">
                      <button class="btn btn--primary" type="button" data-testid="execute" onClick={doRelay}>
                        Send through the relayer
                      </button>
                    </HoldGate>
                  )}
                  {!rejected && decoding.decoded.kind !== 'cancel' && col && Number(t.nonce) >= col.nonce && canCancel(keys) && (
                    <button type="button" class="btn btn--secondary" data-testid="reject" onClick={() => setRejecting(true)}>
                      Reject…
                    </button>
                  )}
                  {!rejected && col && Number(t.nonce) >= col.nonce && <ReplaceAction chain={props.chain} safe={props.safe} nonce={Number(t.nonce)} keys={keys} />}
                </>
              )}
            </ScreenFoot>
          )}
          {rec.isExecuted && done?.tx && (
            <p class="okline" data-testid="done" data-tx={done.tx}>
              {done.text} <Explorer base={c.explorer} tx={done.tx} />
            </p>
          )}
        </>
      )}
    </Screen>
  )
}

export function Send(props: { chain: number; safe: Address; nonce?: number }) {
  const app = useApp()
  const admin = app.adminDevice!
  // a quote at a nonce the member chose (lib/replace.ts) carries this browser's keys left there
  const [quoted, setQuoted] = useState<(Quoted & Partial<QuotedAt>) | null>(null)
  const [chosen, setChosen] = useState<number | null>(props.nonce ?? null)
  const [asset, setAsset] = useState<'eth' | 'usdc' | 'token'>('eth')
  // the member's own choice of asset, which the default (lib/wallet-view.ts) doesn't overwrite
  const chosenAsset = useRef(false)
  const [token, setToken] = useState('')
  const [offer, setOffer] = useState<ChainOffer | null>(null)
  const [usdcBalance, setUsdcBalance] = useState<bigint | null>(null)
  // the token to send: the relayer's USDC on this chain, or one the member names
  const tokenText = asset === 'usdc' ? (offer?.usdc ?? '') : token
  const [info, setInfo] = useState<{ symbol: string; decimals: number } | null>(null)
  const [to, setTo] = useState('')
  const [amount, setAmount] = useState('')
  const [review, setReview] = useState<{ to: Address; amount: bigint; token?: Address } | null>(null)
  // what the recipient checks found (lib/recipients.ts)
  const [checks, setChecks] = useState<RecipientCheck | null>(null)
  const [checksAway, setChecksAway] = useState<string | null>(null)
  // the recipient's and the token's listings on warning lists (lib/warning-lists.ts)
  const [listed, setListed] = useState<Hit[]>([])
  const [fails, setFails] = useState<string | null>(null)
  const [balance, setBalance] = useState<bigint | null>(null)
  const [done, setDone] = useState<{ text: string; hash: string } | null>(null)
  // the Safe as this browser sees it, whether this screen created it, and a 1-of-1 Safe's
  // transaction sent through the relayer
  const [av, setAv] = useState<AdminSafeView | null>(null)
  const [created, setCreated] = useState(false)
  const [sent, setSent] = useState<Sent | null>(null)
  const act = useAction()
  const solo = av?.state.threshold === 1
  const wallet = isSoloSafe(props.safe, getAddress(admin.owner))
  // the Winterlock Wallet's short layout (lib/wallet-view.ts): the nonce under Details
  const plain = plainWallet(wallet, av?.state.threshold)

  useEffect(() => {
    ;(async () => {
      let eth: bigint | null = null
      let usdc: bigint | null = null
      try {
        const ctx = await ctxFor(app.env.db, props.chain)
        eth = await ctx.client.getBalance({ address: props.safe })
        setBalance(eth)
        const o = await chainOffer(app.env.db, props.chain)
        setOffer(o)
        if (o.usdc) setUsdcBalance((usdc = await ctx.client.readContract({ address: o.usdc, abi: ERC20_ABI, functionName: 'balanceOf', args: [props.safe] })))
      } catch {
        /* not shown */
      }
      // the form starts on an asset the Safe holds, unless the member chose one meanwhile
      if (!chosenAsset.current) setAsset(defaultAsset(eth, usdc))
    })()
  }, [])

  useEffect(() => {
    setInfo(null)
    if (asset === 'eth') return
    let t: Address
    try {
      t = parseAddress(tokenText)
    } catch {
      return
    }
    ;(async () => {
      try {
        setInfo(await tokenInfo(await ctxFor(app.env.db, props.chain), t))
      } catch {
        setInfo(null)
      }
    })()
  }, [asset, token, offer])

  // the recipient in full, once the field holds an address: the field itself cuts it off
  const toAddress = (() => {
    try {
      return parseAddress(to)
    } catch {
      return null
    }
  })()

  async function next(e: Event) {
    e.preventDefault()
    act.setError(null)
    try {
      const recipient = parseAddress(to)
      let r: { to: Address; amount: bigint; token?: Address }
      if (asset !== 'eth') {
        const token = getAddress(parseAddress(tokenText))
        // the token's details may still be on their way (read when the token was chosen)
        const i = info ?? (await tokenInfo(await ctxFor(app.env.db, props.chain), token).catch(() => null))
        if (!i) throw new Error('That token doesn’t answer as an ERC-20 token on this network.')
        r = { to: recipient, amount: parseUnits(amount, i.decimals), token }
      } else {
        r = { to: recipient, amount: parseUnits(amount, 18) }
      }
      refuseTokenToItself(r.to, r.token)
      const checking = ctxFor(app.env.db, props.chain).then((ctx) => checkRecipient(app.env, ctx, { chain: props.chain, safe: props.safe, owner: getAddress(admin.owner), to: r.to, token: r.token }))
      checking.catch(() => {})
      // the Safe's call itself: refused if it pays an owner contract, a warning if it fails now
      const call = r.token
        ? { to: r.token, value: 0n, data: encodeFunctionData({ abi: ERC20_ABI, functionName: 'transfer', args: [r.to, r.amount] }) }
        : { to: r.to, value: r.amount, data: '0x' as Hex }
      const ctx = await ctxFor(app.env.db, props.chain)
      await refusePaymentToOwner(app.env, ctx, props.safe, safeTx({ ...call, nonce: 0n }), getAddress(admin.owner))
      const failed = await safeCallFails(ctx, props.safe, call)
      setFails(failed)
      // ETH that a recipient with code doesn't take: refused, with that call's answer
      if (!r.token) await refuseEthNotTaken(ctx, props.safe, r.amount, failed, checking)
      // the relayer's refund, fixed before anyone signs; a Safe still to be created is quoted once
      // the relayer has created it
      const v = await adminSafeView(app.env, admin, props.chain, props.safe)
      setAv(v)
      setQuoted(!v.toCreate ? await (chosen === null ? quoteTransfer(app.env, props.chain, props.safe, r) : quoteTransferAt(app.env, admin, props.chain, props.safe, r, chosen)) : null)
      const got = await checking.then(
        (c) => ({ c, away: null }),
        (e: unknown) => ({ c: null, away: short(e) }),
      )
      setChecks(got.c)
      setChecksAway(got.away)
      setListed(await listHits(app.env.db, { addresses: [r.to, ...(r.token ? [r.token] : [])] }))
      setReview(r)
    } catch (err) {
      act.setError(short(err))
    }
  }

  /** The member's own Safe, not deployed yet: the relayer creates it with the setup, then quotes. */
  async function createThenQuote() {
    const q = await act.run(async (step, signal) => {
      await createSolo(app.env, admin, props.chain, props.safe, step, signal)
      step('Asking the relayer for its quote')
      return quoteTransfer(app.env, props.chain, props.safe, review!)
    })
    if (q) {
      setCreated(true)
      setAv(await adminSafeView(app.env, admin, props.chain, props.safe))
      setQuoted(q)
    }
  }

  async function signAndSend() {
    const q = quoted!
    const r = await act.run((step, signal) => (q.left !== undefined ? sendAt(app.env, admin, props.chain, props.safe, q as QuotedAt, step, signal) : adminSendTx(app.env, admin, props.chain, props.safe, q.tx, step, signal)))
    if (r) setSent(r)
    if (r) recordRecipient(app.env.db, props.chain, props.safe, review!.to).catch(() => {})
  }

  async function handInAgain() {
    const v = await act.run((step, signal) => handInDirect(app.env, sent!.hash, step, signal))
    if (v) setSent({ ...sent!, relay: v, handInError: undefined })
  }

  async function sign() {
    const q = quoted!
    const r = await act.run((step) => (q.left !== undefined ? proposeAt(app.env, admin, props.chain, props.safe, q as QuotedAt, step) : adminProposeTx(app.env, admin, props.chain, props.safe, q.tx, step)))
    if (r) recordRecipient(app.env.db, props.chain, props.safe, review!.to).catch(() => {})
    if (r) setDone({ text: `Proposed at nonce ${r.nonce} and signed with your ${r.slot === 0 ? 'first' : 'second'} one-time key for it. ${r.note ?? 'The other signers confirm it in Safe’s app or this app.'}${r.refund ? ` ${r.refund}` : ''}`, hash: r.hash })
  }

  // signed and handed in, or proposed: what happened leads the screen
  const result = !!sent || !!done
  // where the transfer stands (E-3): one signature sends it, else the other signers confirm
  const sendsAlone = av ? solo : wallet
  const route = routeAt(
    'Where this transfer stands',
    [
      { label: 'Review', text: 'What, to whom, how much.' },
      { label: 'Check before you sign', text: 'The relayer quotes its fee first.' },
      { label: sendsAlone ? 'Sign and send' : 'Sign and propose', text: 'This browser signs with a one-time key.' },
      sendsAlone ? { label: 'Executed', text: 'The relayer sends it at once.' } : { label: 'Signers confirm', text: 'Nothing moves until enough signers confirm it.' },
    ],
    !review ? 0 : !result ? 1 : sent?.relay?.status === 'included' ? 4 : 3,
  )
  return (
    <Screen title="New transfer" back={`/safe/${props.chain}/${props.safe}`} testid="send" route={route}>
      {!review ? (
        <form class="panel" onSubmit={next}>
          {balance !== null && (
            <p class="t-small" data-testid="send-holds">
              {wallet ? 'Your wallet' : 'The Safe'} holds {fmtEth(balance)} ETH{usdcBalance !== null ? ` and ${formatUnits(usdcBalance, 6)} USDC` : ''}.
            </p>
          )}
          <label>
            What
            <select class="input"
              data-testid="asset"
              value={asset}
              onChange={(e) => {
                chosenAsset.current = true
                setAsset((e.target as HTMLSelectElement).value as 'eth' | 'usdc' | 'token')
              }}
            >
              <option value="eth">ETH</option>
              {offer?.usdc && <option value="usdc">USDC</option>}
              <option value="token">An ERC-20 token</option>
            </select>
          </label>
          {asset === 'token' && (
            <label>
              Token contract
              <input class="input" data-testid="token-input" autocomplete="off" spellcheck={false} value={token} onInput={(e) => setToken((e.target as HTMLInputElement).value)} placeholder="0x…" />
              {info && (
                <span class="t-muted t-small">
                  {info.symbol}, {info.decimals} decimals
                </span>
              )}
            </label>
          )}
          <label>
            To
            <input class="input" data-testid="to-input" list="address-book" autocomplete="off" spellcheck={false} value={to} onInput={(e) => setTo((e.target as HTMLInputElement).value)} placeholder="0x…" />
          </label>
          {toAddress && <OwnerAddress address={toAddress} testid="to-address" />}
          <AddressBookOptions id="address-book" />
          <label>
            Amount{asset === 'eth' ? ' in ETH' : info ? ` in ${info.symbol}` : ''}
            <input class="input" data-testid="amount-input" inputMode="decimal" autocomplete="off" value={amount} onInput={(e) => setAmount((e.target as HTMLInputElement).value)} placeholder="0.01" />
          </label>
          <NonceChoice chain={props.chain} safe={props.safe} value={chosen} onChange={setChosen} />
          <ErrorLine error={act.error} />
          <button class="btn btn--primary" type="submit" data-testid="review">
            Review
          </button>
        </form>
      ) : (
        <Panel title={result ? undefined : 'Check before you sign'} testid={result ? 'send-result' : 'send-review'}>
          {/* once signed, the result leads: the checks before signing no longer apply */}
          {sent ? (
            <SentResult sent={sent} explorer={chainById(props.chain).explorer} busy={act.busy} onAgain={handInAgain} back={() => go(`/safe/${props.chain}/${props.safe}`)} wallet={wallet} />
          ) : done ? (
            <>
              <p class="okline" data-testid="done" data-hash={done.hash}>
                {done.text}
              </p>
              <button class="btn btn--primary" type="button" onClick={() => go(`/safe/${props.chain}/${props.safe}/tx/${done.hash}`)}>
                See it
              </button>
              <button type="button" class="btn btn--secondary" onClick={() => go(`/safe/${props.chain}/${props.safe}`)}>
                {wallet ? 'Back to your wallet' : 'Back to the Safe'}
              </button>
            </>
          ) : null}
          {result && (
            <p class="t-small t-muted" data-testid="signed-label">
              What you signed:
            </p>
          )}
          <p data-testid="review-summary">
            Send{' '}
            <strong>
              {review.token && info ? `${formatUnits(review.amount, info.decimals)} ${info.symbol}` : `${formatUnits(review.amount, 18)} ETH`}
            </strong>{' '}
            from {wallet ? 'your Winterlock Wallet' : 'the Safe'} to <code>{review.to}</code>
          </p>
          {!result && <RecipientNotes check={checks} away={checksAway} what={review.token ? 'tokens' : 'ETH'} ethTaken={!fails} wallet={wallet} />}
          {!result && <ListWarning hits={listed} onAllowed={(h) => setListed((l) => l.filter((x) => x !== h))} />}
          {quoted && (
            <p data-testid="relayer-cost" data-nonce={String(quoted.tx.nonce)}>
              {wallet ? 'It' : 'The Safe'} pays the relayer at most <strong>{quoted.most}</strong> for sending it
              {quoted.debt ? `, including ${quoted.debt} for ${wallet && created ? 'creating your Winterlock Wallet and setting up your Winterlock signer on it' : `setting up your Winterlock signer on ${wallet ? 'it' : 'this Safe'}`}` : ''}.
              {!plain && (
                <>
                  {' '}
                  Nonce <code>{String(quoted.tx.nonce)}</code>.
                </>
              )}
            </p>
          )}
          {quoted && plain && (
            <details data-testid="review-details">
              <summary class="t-small t-muted">Details</summary>
              <p class="t-small t-muted" data-testid="review-nonce">
                Nonce <code>{String(quoted.tx.nonce)}</code>.
              </p>
            </details>
          )}
          {!result && quoted?.left !== undefined && <KeysNotice nonce={Number(quoted.tx.nonce)} left={quoted.left} />}
          {!result && quoted && <BalanceChanges chain={props.chain} safe={props.safe} tx={quoted.tx} relayer wallet={wallet} />}
          {!result && av?.toCreate && !quoted && (
            <p data-testid="create-first">
              Your Winterlock Wallet isn’t on {chainById(props.chain).name} yet. First the relayer creates it and sets up your Winterlock signer on it, at its own cost. Then it quotes this transfer
              {offer?.freeSetups ? '' : ', which pays that back'}, and you sign.
            </p>
          )}
          {!result && fails && (
            <p class="error" data-testid="call-fails">
              Sent now, {wallet ? 'your wallet’s' : 'the Safe’s'} call would fail ({fails}). Signed as it is, the transaction can’t execute until that changes, and it uses one of the nonce’s two one-time keys.
            </p>
          )}
          {result ? null : solo ? (
            <p class="t-muted t-small">This browser signs with a one-time key and hands it to the relayer, which sends it at once: {wallet ? 'your Winterlock Wallet' : 'this Safe'} needs no other signature.</p>
          ) : (
            <p class="t-muted t-small">
              This browser signs with a one-time key, and the app posts the proposal to Safe’s Transaction Service. Nothing moves until enough signers confirm and it is handed to the
              relayer.
            </p>
          )}
          <ErrorLine error={act.error} />
          {result ? null : act.busy ? (
            <ScreenFoot testid="send-foot">
              <Progress step={act.step} started={act.started} />
            </ScreenFoot>
          ) : av?.toCreate && !quoted ? (
            <ScreenFoot testid="send-foot">
              <button class="btn btn--primary" type="button" data-testid="create-safe" onClick={createThenQuote}>
                Create it, then quote
              </button>
              <button type="button" class="btn btn--secondary" onClick={() => setReview(null)}>
                Change
              </button>
            </ScreenFoot>
          ) : (
            <ScreenFoot testid="send-foot">
              <LastKeyGate chain={props.chain} safe={props.safe} nonce={quoted ? Number(quoted.tx.nonce) : null} hash={quoted?.quote.safeTxHash} noted={quoted?.left !== undefined} label={`${solo ? 'Hold to sign and send' : 'Hold to sign and propose'}${checks?.lookAlikes.length || listed.length > 0 ? ' anyway' : ''}`} onDone={solo ? signAndSend : sign}>
              <HoldGate need={!!checks?.lookAlikes.length || listed.length > 0} label={solo ? 'Hold to sign and send anyway' : 'Hold to sign and propose anyway'} onDone={solo ? signAndSend : sign} testid="hold-send">
                {solo ? (
                  <button class="btn btn--primary" type="button" data-testid="sign-send" onClick={signAndSend}>
                    Sign and send
                  </button>
                ) : (
                  <button class="btn btn--primary" type="button" data-testid="sign-propose" onClick={sign}>
                    Sign and propose
                  </button>
                )}
              </HoldGate>
              </LastKeyGate>
              <button type="button" class="btn btn--secondary" onClick={() => setReview(null)}>
                Change
              </button>
            </ScreenFoot>
          )}
        </Panel>
      )}
    </Screen>
  )
}

/** Where a waiting transaction stands (E-3): proposed, its signatures (the signer bands and their
 * count), the relayer, executed. */
function txRoute(executed: boolean, col: Collected | null, ready: boolean): RouteSpec {
  const n = col?.sigs.length ?? 0
  return routeAt(
    'Where this transaction stands',
    [
      { label: 'Proposed' },
      {
        label: 'Signatures',
        text: col ? (
          <>
            <span class="bands bands--small bands--fill" aria-hidden="true">
              {Array.from({ length: col.threshold }, (_, i) => (
                <span key={i} class="band" data-state={i < n ? 'signed' : undefined} />
              ))}
            </span>{' '}
            {Math.min(n, col.threshold)} of {col.threshold} needed
          </>
        ) : (
          'Reading the signatures…'
        ),
      },
      { label: 'Through the relayer', text: 'It sends the transaction once enough signers confirm.' },
      { label: 'Executed' },
    ],
    executed ? 4 : ready ? 2 : 1,
  )
}

/** A 1-of-1 Safe's transaction, signed here and handed to the relayer: where it stands. `wallet`:
 * the member's own Safe, which the way back calls "your wallet". */
export function SentResult(props: { sent: Sent; explorer: string; busy: boolean; onAgain: () => void; back: () => void; wallet?: boolean }) {
  const { relay, handInError, hash, nonce } = props.sent
  const problem = handInError ? `The relayer didn’t take it: ${handInError}` : relay?.status === 'refused' ? `The relayer refused it: ${relay.reason ?? 'no reason given'}.` : null
  if (problem)
    return (
      <>
        <p class="error" data-testid="hand-in-problem">
          {problem} It is signed with your one-time key for nonce {nonce}, and this browser keeps it: hand it in again, it isn’t signed again.
        </p>
        <div class="actions row">
          <button class="btn btn--primary" type="button" data-testid="hand-in-again" disabled={props.busy} onClick={props.onAgain}>
            Hand it in again
          </button>
          <button type="button" class="btn btn--secondary" onClick={props.back}>
            {props.wallet ? 'Back to your wallet' : 'Back to the Safe'}
          </button>
        </div>
      </>
    )
  const text =
    relay?.status === 'included'
      ? relay.callSuccess === false
        ? `The relayer sent it, but ${props.wallet ? 'your wallet’s' : 'the Safe’s'} call failed: the nonce is used.`
        : 'The relayer sent it: executed.'
      : relay?.status === 'waiting'
        ? `Handed to the relayer: ${relay.reason ?? 'it sends it soon'}.`
        : 'Handed to the relayer: it sent it and waits for a block.'
  return (
    <>
      <p class="okline" data-testid="done" data-hash={hash} data-tx={relay?.txHash ?? ''}>
        {text} {relay?.txHash && <Explorer base={props.explorer} tx={relay.txHash} />}
      </p>
      <button class="btn btn--primary" type="button" onClick={props.back}>
        {props.wallet ? 'Back to your wallet' : 'Back to the Safe'}
      </button>
    </>
  )
}
