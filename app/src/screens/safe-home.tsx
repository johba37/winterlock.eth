// A Safe's home: its address and balances, its key tree and its queue. A transaction of the queue is
// on its own screen (transaction.tsx), and so are a new transfer (send.tsx) and the Safe's owners and
// threshold (owners.tsx).

import type { ComponentChildren } from 'preact'
import { useEffect, useState } from 'preact/hooks'
import { type Address, getAddress } from 'viem'
import { chooseSafe } from '../lib/current'
import { short } from '../lib/chain'
import { useApp } from '../app'
import { type AdminSafeView, createSolo, adminSafeView } from '../lib/admin-flows'
import { ctxFor } from '../lib/chain'
import { type Held, knownHoldings, noteTokens } from '../lib/held-tokens'
import { Holdings } from './safe-shared'
import { chainById } from '../lib/chains'
import { isSoloSafe } from '../lib/solo'
import { type QueueItem, queue } from '../lib/flows'
import type { Away } from '../lib/queues'
import { ERC20_ABI, formatUnits, tokensOf } from '../lib/safe'
import { Addr, ErrorLine, Panel, Progress, Screen, go, useAction } from '../ui'
import { SafeSettingsView, useSafeSettings } from './guards'
import { plainWallet, showQueue } from '../lib/wallet-view'
import { Describe, NotAtService, QueuesAway, useChainOffer, useTokens } from './safe-shared'

/** A Safe's screen, at the top of the app: the home shows the chosen Safe here, and opening a Safe
 * chooses it (lib/current.ts). `children` come last: the sites connected to it (app.tsx). */
export function SafeScreen(props: { chain: number; safe: Address; children?: ComponentChildren }) {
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
  const offer = useChainOffer(props.chain)
  const [usdc, setUsdc] = useState<bigint | null>(null)
  // the other tokens it is known to hold (lib/held-tokens.ts), read again with the rest
  const [held, setHeld] = useState<Held[]>([])
  const create = useAction()
  // its modules, guard and fallback handler, read again with the rest
  const settings = useSafeSettings(props.chain, props.safe, k)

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

  useEffect(() => {
    if (offer === undefined) return
    let live = true
    ;(async () => {
      try {
        const ctx = await ctxFor(app.env.db, props.chain)
        const h = await knownHoldings(app.env.db, ctx, props.safe, [offer?.usdc])
        if (live) setHeld(h)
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
        // the tokens its queue deals with (lib/held-tokens.ts)
        noteTokens(app.env.db, props.chain, props.safe, q.items.flatMap((it) => tokensOf(it.decoding.decoded))).catch(() => {})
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
  // its short layout (lib/wallet-view.ts): the address, balances and Send first, the Safe's details
  // under one click, warnings as they are; a team Safe keeps the full one. While the Safe is being
  // read, a wallet counts as one of one.
  const plain = plainWallet(wallet, state ? state.threshold : 1)
  // the free creation is the first step there: a transfer waits for it
  const createFirst = !!aview?.toCreate && !aview.problem && !!offer?.freeSetups
  const stateLine = state && !aview?.toCreate && (
    <p class="small" data-testid="safe-state">
      {state.threshold} of {state.owners.length} owners, next nonce <code>{state.nonce}</code>, Safe v{state.version}
      {isOwner && (
        <>
          {' · '}
          <a href={`#/safe/${props.chain}/${props.safe}/owners`} data-testid="go-owners">
            Owners and threshold
          </a>
        </>
      )}
    </p>
  )
  const actions = (
    <div class="actions row">
      <button type="button" class={plain && createFirst ? 'secondary' : undefined} data-testid="new-transfer" disabled={!canSign} onClick={() => go(`/safe/${props.chain}/${props.safe}/send`)}>
        New transfer
      </button>
      <button type="button" class="secondary" data-testid="refresh" onClick={() => setK(k + 1)}>
        Refresh
      </button>
    </div>
  )
  const relayerAway = away.some((a) => a.source === 'relayer')
  return (
    <Screen title={wallet ? 'Winterlock Wallet' : 'Safe'} testid="safe">
      <Panel>
        <Addr label={`${wallet ? 'Your Winterlock Wallet' : 'Safe'} on ${c.name}`} value={props.safe} testid="safe-address" full />
        {!plain && stateLine}
        {aview && (
          <p class="small" data-testid="safe-balance" data-wei={aview.balance.toString()} data-usdc={usdc?.toString()}>
            It holds <Holdings eth={aview.balance} usdc={usdc} held={held} />.
          </p>
        )}
        {aview && !aview.toCreate && <SafeSettingsView chain={props.chain} safe={props.safe} read={settings} undo={!!aview.tree && !aview.problem} part={plain ? 'rest' : undefined} />}
        {loadError && <p class="error">{loadError}</p>}
        {plain && actions}
        {plain && aview && !aview.toCreate && (
          <details data-testid="wallet-details">
            <summary class="small muted">Details</summary>
            {stateLine}
            <SafeSettingsView chain={props.chain} safe={props.safe} read={settings} part="default" />
            {aview.isOwner && !aview.problem && aview.tree && (
              <p class="small" data-testid="tree-state" data-left={aview.left}>
                Key tree: {aview.left} of {aview.capacity} nonces left for this browser on your wallet (nonces {aview.tree.start} to {aview.tree.start + aview.capacity - 1}).
              </p>
            )}
          </details>
        )}
      </Panel>
      {aview?.toCreate && (
        <Panel title={`Your Winterlock Wallet, not on ${c.name} yet`} tone={aview.problem ? 'warn' : 'plain'} testid="to-create">
          {aview.problem ? (
            <p class="error" data-testid="chain-problem">
              {aview.problem}
            </p>
          ) : (
            <>
              <p>Its address is fixed already, so it can receive ETH and tokens on {c.name} now. Your owner is its only owner.</p>
              {offer?.freeSetups ? (
                <>
                  <p data-testid="create-free">
                    On {c.name} the relayer creates it for free: your wallet, your owner on it and this browser’s keys, in one transaction at its own cost, which your wallet never pays back.
                    {offer.grantUsdc ? ` The relayer also gives your wallet ${formatUnits(offer.grantUsdc, 6)} test USDC to start, once for each owner, while its supply lasts: enough for a few transactions and their fees.` : ''}
                  </p>
                  <ErrorLine error={create.error} />
                  {create.busy ? (
                    <Progress step={create.step} started={create.started} />
                  ) : (
                    <button type="button" data-testid="create-now" onClick={createNow}>
                      Create it now
                    </button>
                  )}
                </>
              ) : (
                <p>
                  Your first transfer creates it: the relayer creates your wallet, sets up your owner on it and enrols this browser’s keys, in one transaction at its own cost. That first transfer pays it back. It needs at least 0.001 ETH for that.
                </p>
              )}
            </>
          )}
        </Panel>
      )}
      {state && !isOwner && (
        <Panel title="Ask your team to add you" tone="warn" testid="not-owner">
          <p>Your owner address isn’t an owner of this Safe yet. One of its current owners adds it: in their Winterlock extension, under the Safe’s Owners and threshold, or in Safe’s app:</p>
          <ol class="steps">
            <li>
              Open the Safe in Safe’s app:{' '}
              <a href={`${c.safeApp}/settings/setup?safe=${c.shortName}:${props.safe}`} target="_blank" rel="noreferrer noopener">
                Settings, Setup
              </a>
              .
            </li>
            <li>Add a new owner (Safe’s app calls owners signers): paste your owner address, below, and choose the threshold the team agrees on.</li>
            <li>The Safe’s owners sign and execute that change as usual.</li>
          </ol>
          <Addr value={admin.owner} full />
          <button type="button" class="secondary" data-testid="check-again" onClick={() => setK(k + 1)}>
            Check again
          </button>
        </Panel>
      )}
      {aview && !aview.toCreate && aview.isOwner && aview.problem && (
        <Panel title="This browser can’t sign here" tone="warn" testid="tree-panel">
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
      {aview && !aview.toCreate && aview.isOwner && !aview.problem && !(plain && aview.tree) && (
        <Panel title="Key tree" tone={aview.tree ? 'plain' : 'warn'} testid="tree-panel">
          {aview.tree ? (
            <p data-testid="tree-state" data-left={aview.left}>
              {aview.left} of {aview.capacity} nonces left for this browser on this Safe (nonces {aview.tree.start} to {aview.tree.start + aview.capacity - 1}).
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
      {showQueue(plain, items?.length ?? 0, relayerAway) && (
        <Panel title="Waiting for signatures" testid="queue">
          {items === null && !loadError && <p class="muted">Reading the queues…</p>}
          <QueuesAway away={away} shared={(state?.threshold ?? 1) > 1} />
          {items?.length === 0 && <p class="muted">Nothing pending.</p>}
          <ul class="list">
            {items?.map((it) => (
              <li key={it.hash}>
                <a class="item" href={`#/safe/${props.chain}/${props.safe}/tx/${it.hashOk ? it.hash : it.service.safeTxHash}`} data-testid="queue-item" data-hash={it.hash}>
                  <span class="small mono">NONCE {String(it.tx.nonce).padStart(3, '0')}</span>
                  {it.hashOk ? (
                    <Describe d={it.decoding.decoded} tokens={tokens} safe={props.safe} />
                  ) : (
                    <span class="error" data-testid="queue-hash-differs">
                      The queue’s hash differs from the one computed here, so what it does isn’t shown, and this browser won’t sign it.
                    </span>
                  )}
                  <span class="small" data-testid="queue-count" data-valid={it.confirmations}>
                    {it.confirmations} of {state?.threshold ?? '?'} signatures{it.mine ? ', including yours' : ''}
                  </span>
                  <NotCounted n={it.notCounted} />
                  {(state?.threshold ?? 1) > 1 && <NotAtService held={it.held} onlyRelayer={it.onlyRelayer} />}
                </a>
              </li>
            ))}
          </ul>
          {!plain && actions}
        </Panel>
      )}
      {!aview?.toCreate &&
        (wallet ? (
          <p class="muted small" data-testid="wallet-is-safe">
            Your wallet is a Safe contract:{' '}
            <a href={`${c.safeApp}/home?safe=${c.shortName}:${props.safe}`} target="_blank" rel="noreferrer noopener">
              Safe’s app
            </a>{' '}
            shows all its balances and its history.
          </p>
        ) : (
          <p class="muted small">
            Balances and history: <a href={`${c.safeApp}/home?safe=${c.shortName}:${props.safe}`} target="_blank" rel="noreferrer noopener">Safe’s app</a>.
          </p>
        ))}
      {props.children}
    </Screen>
  )
}

/** The confirmations a queue lists that the checks here don't count (lib/confirmations.ts). */
function NotCounted(props: { n: number }) {
  if (!props.n) return null
  return (
    <span class="small muted" data-testid="not-counted" data-n={props.n}>
      {props.n === 1 ? 'The queue lists one more signature, which doesn’t count.' : `The queue lists ${props.n} more signatures, which don’t count.`}
    </span>
  )
}
