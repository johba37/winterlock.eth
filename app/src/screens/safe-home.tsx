// A Safe's home: its address and balances, its key tree and its queue. A transaction of the queue is
// on its own screen (transaction.tsx), and so are a new transfer (send.tsx) and the Safe's owners and
// threshold (owners.tsx).

import { type ComponentChildren, Fragment } from 'preact'
import { useEffect, useState } from 'preact/hooks'
import { type Address, getAddress } from 'viem'
import { chooseSafe } from '../lib/current'
import { short } from '../lib/chain'
import { useApp } from '../app'
import { type AdminSafeView, createSolo, adminSafeView, paysRelayer } from '../lib/admin-flows'
import { ctxFor } from '../lib/chain'
import { type Held, knownHoldings, noteTokens } from '../lib/held-tokens'
import { TokenList } from './safe-shared'
import { chainById } from '../lib/chains'
import { isSoloSafe } from '../lib/solo'
import { type QueueItem, queue } from '../lib/flows'
import type { Away } from '../lib/queues'
import { ERC20_ABI, fmtBalance, tokensOf } from '../lib/safe'
import { Addr, Chevron, ErrorLine, Glyph, Panel, Progress, RoundAction, Screen, Term, go, lean, rich, useAction } from '../ui'
import { amountAttrs, roundUnits } from '../lib/amounts'
import { SafeSettingsView, useSafeSettings } from './guards'
import { keysLow, plainWallet, safeName, showWaiting } from '../lib/wallet-view'
import { type ListedCounts, countingAt, hideable, listedCounts, listedHash, splitHidden } from '../lib/queue-view'
import { hiddenHashes, hideEntry, unhideEntry } from '../lib/queue-hidden'
import { Describe, FieldsDiffer, NotAtService, QueuesAway, useChainOffer, useSafeService, useTokens } from './safe-shared'
import { cachedTerms, relayerUrl } from '../lib/relayer'
import { L2Long, L2Short, NoSafeApp } from './l2'

/** The sentences this file adds or changes (#69, #70, #75, #88), in one place for the wording read. */
const TEXTS = {
  /** the address label above the Safe's address */
  addressLabel: (name: string, chain: string, wallet: boolean) => `${wallet ? `Your ${name}` : name} on ${chain}`,
  /** the line under the balance on a test network, in its name's tip */
  testnet: 'A test network: its ETH and tokens have no value, so no value in dollars shows.',
  /** the panel of the member's own Safe before it is created (data-testid="to-create"), its title
   * and the tips of its line */
  toCreate: (chain: string) => `Your wallet isn’t on ${chain} yet`,
  receivesNow: (chain: string) => `Its address is fixed already, so it can receive ETH and tokens on ${chain} now. Your Winterlock signer is its only signer.`,
  createFree: (chain: string, grant: string | null) =>
    `On ${chain} the relayer creates your wallet, your Winterlock signer on it and this browser’s keys, in one transaction at its own cost, which your wallet never pays back.${grant ? ` It also gives your wallet ${grant} test USDC to start, once for each signer, while its supply lasts: enough for a few transactions and their fees.` : ''}`,
  createsOnFirst:
    'The relayer creates your wallet, sets up your Winterlock signer on it and enrols this browser’s keys, in one transaction at its own cost. That first transfer pays it back. It needs at least 0.001 ETH for that.',
  /** data-testid="not-owner": how a signer of the Safe adds the member's Winterlock signer */
  addHow: (safeApp: boolean) =>
    `One of its current signers adds your Winterlock signer’s address: in their Winterlock extension, under the Safe’s Signers and threshold${safeApp ? ', or in Safe’s app under Settings, Setup, choosing the threshold the team agrees on' : ''}. The signers sign and execute that change as usual.`,
  /** the tip of "key tree" where this browser has none for the Safe */
  keyTreeTip: 'The one-time keys this browser signs with here, one pair for each nonce. Joining the Safe makes it.',
  /** the key tree's line, under Details: the nonces it has left, from the Safe's nonce on (#70) */
  keyTree: (left: number, capacity: number, from: number, to: number, wallet: boolean) =>
    `Key tree: ${left} of ${capacity} nonces left for this browser on ${wallet ? 'your wallet' : 'this Safe'}${left > 0 ? ` (nonces ${from} to ${to})` : ''}.`,
  /** #70: a queue entry with enough signatures (data-testid="queue-ready", its data-state) */
  readyTag: 'ready',
  ready: {
    send: 'Fully signed: open it to send it through the relayer.',
    later: (nonce: number) => `Fully signed: it can be sent once the nonces before ${nonce} are used.`,
    'no-relayer': 'Fully signed, but it pays the relayer nothing: open it to see how it can be executed.',
  },
  /** #75: before the entries at a nonce where more than one counts (data-testid="queue-competing") */
  competing: (n: number, nonce: number) => `${n} transactions wait at nonce ${nonce}: only one of them can be executed, and then the others can’t be.`,
  /** a queue entry whose fields don't hash to the hash it is listed under */
  hashDiffers: 'A broken or forged entry: you can ignore it.',
  hashDiffersDetail: 'Its fields don’t match the SafeTx hash it is listed under, so what it does isn’t shown, and this browser won’t sign it.',
  /** on such an entry, where a transaction that counts is pending at its nonce */
  validPending: (n: number) => (n === 1 ? 'A valid transaction is pending at this nonce too.' : `${n} valid transactions are pending at this nonce too.`),
  /** the listed signatures that don't count, by kind */
  invalid: (n: number) => (n === 1 ? 'The queue lists a signature for it that isn’t valid.' : `The queue lists ${n} signatures for it that aren’t valid.`),
  duplicate: (n: number) => (n === 1 ? 'It lists a valid signature twice: it counts once.' : `It lists ${n} extra copies of valid signatures: a signature counts once.`),
  /** #88: under an entry the app judged broken or forged (data-testid="queue-hide"), its title, and
   * under one hidden and shown again (data-testid="queue-unhide") */
  hide: 'Hide',
  hideTitle: 'Hides it in this browser only. It shows again if it gets a valid signature.',
  unhide: 'Unhide',
  /** #88: after the queue, while entries are hidden (data-testid="queue-show-hidden", data-n) */
  showHidden: (n: number) => `Show ${n} hidden`,
  hideAgain: (n: number) => (n === 1 ? 'Hide it again' : `Hide the ${n} again`),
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
  // #88: the entries this browser hides (lib/queue-hidden.ts), and whether they are shown for now
  const [hidden, setHidden] = useState<Set<string> | null>(null)
  const [showHidden, setShowHidden] = useState(false)
  const [away, setAway] = useState<Away[]>([])
  const [loadError, setLoadError] = useState<string | null>(null)
  const [k, setK] = useState(0)
  useEffect(() => {
    hiddenHashes(app.env.db, props.chain, props.safe)
      .then(setHidden)
      .catch(() => setHidden(new Set()))
  }, [k])
  /** #88: hides an entry the app judged broken or forged, in this browser only, or shows it again */
  async function hide(it: QueueItem, on: boolean) {
    try {
      if (on) await hideEntry(app.env.db, props.chain, props.safe, it)
      else await unhideEntry(app.env.db, props.chain, props.safe, listedHash(it))
      setHidden(await hiddenHashes(app.env.db, props.chain, props.safe))
    } catch (e) {
      setLoadError(short(e))
    }
  }
  const { tokens, want } = useTokens(props.chain)
  const c = chainById(props.chain)
  // the relayer's offer on this chain (its USDC, free setups, a first balance), and the Safe's USDC
  const offer = useChainOffer(props.chain)
  // whether Safe's app serves this chain: the lines about what it doesn't show are left out where not
  const service = useSafeService(props.chain)
  // the relayer's fee account: whether a fully signed entry can go through the relayer (#70)
  const [feeAccount, setFeeAccount] = useState<Address | null>(null)
  useEffect(() => {
    let live = true
    relayerUrl(app.env.db)
      .then(cachedTerms)
      .then(
        (t) => live && setFeeAccount(getAddress(t.feeAccount)),
        () => {},
      )
    return () => {
      live = false
    }
  }, [])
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
  // its short layout (lib/wallet-view.ts): an L2's long text goes under Details. While the Safe is
  // being read, a wallet counts as one of one.
  const plain = plainWallet(wallet, state ? state.threshold : 1)
  // the free creation is the first step there: a transfer waits for it
  const createFirst = !!aview?.toCreate && !aview.problem && !!offer?.freeSetups
  const here = `/safe/${props.chain}/${props.safe}`
  const stateLine = state && !aview?.toCreate && (
    <p class="t-small" data-testid="safe-state">
      {state.threshold} of {state.owners.length} signers, next nonce <code>{state.nonce}</code>, Safe v{state.version}
    </p>
  )
  const relayerAway = away.some((a) => a.source === 'relayer')
  // #88: the entries this browser hides, while the app still judges them broken or forged; the list
  // waits for the kept hashes, so that a hidden entry doesn't flash up
  const split = items && hidden ? splitHidden(items, hidden) : null
  const listed = items && split ? (showHidden ? items : split.shown) : null
  const pending = split?.shown.length ?? 0
  // the key tree shows on the home only while it runs low, or there is none
  const treeLow = !!aview && !aview.toCreate && !!aview.isOwner && !aview.problem && (!aview.tree || keysLow(aview.left, aview.capacity))
  // the key tree's line (#69, #70)
  const treeText = aview && aview.isOwner && !aview.problem && aview.tree ? TEXTS.keyTree(aview.left, aview.capacity, Math.max(aview.tree.start, aview.state.nonce), aview.tree.start + aview.capacity - 1, wallet) : null

  // what waits for signatures, on its own screen
  if (props.view === 'waiting')
    return (
      <Screen title="Waiting for signatures" back={here} testid="waiting">
        {loadError && <p class="error">{loadError}</p>}
        <section class="panel" data-testid="queue">
          {items === null && !loadError && <p class="t-muted">Reading the queues…</p>}
          <QueuesAway away={away} shared={(state?.threshold ?? 1) > 1} />
          {items?.length === 0 && <p class="t-muted">Nothing pending.</p>}
          {!aview?.toCreate && !c.safeApp && !wallet && <NoSafeApp chain={c} />}
          <ul class="list">
            {listed?.map((it, i) => (
              <Fragment key={it.hash}>
                {/* the entries at one nonce compete: said once, before the first of them (#75) */}
                {state && items && (i === 0 || listed[i - 1].tx.nonce !== it.tx.nonce) && <Competing n={countingAt(state.nonce, items, Number(it.tx.nonce)).length} nonce={Number(it.tx.nonce)} />}
                <li class="entry">
                  <a class="list-row list-row--link" href={`#${here}/tx/${it.hashOk ? it.hash : it.service.safeTxHash}`} data-testid="queue-item" data-hash={it.hash}>
                    <span class="list-row__main">
                      <span class="list-row__eyebrow">
                        Nonce <span class="mono">{it.tx.nonce.toString()}</span>
                      </span>
                      {it.hashOk ? (
                        <Describe d={it.decoding.decoded} tokens={tokens} safe={props.safe} />
                      ) : (
                        <HashDiffers valid={state && items ? countingAt(state.nonce, items, Number(it.tx.nonce)).length : 0} />
                      )}
                      {it.hashOk && <FieldsDiffer other={it.service.otherFields} />}
                      <span class="list-row__meta" data-testid="queue-count" data-valid={it.confirmations}>
                        {it.confirmations} of {state?.threshold ?? '?'} signatures{it.mine ? ', including yours' : ''}
                      </span>
                      {it.hashOk && state && feeAccount && it.confirmations >= state.threshold && <Ready item={it} nonce={state.nonce} feeAccount={feeAccount} />}
                      {it.hashOk && <NotCounted n={it.notCounted} counts={listedCounts(it.signatures)} />}
                      {(state?.threshold ?? 1) > 1 && !!c.service && <NotAtService held={it.held} signatures={it.signatures} service={service} />}
                    </span>
                  </a>
                  {/* #88: only on an entry the app judged broken or forged (lib/queue-view.ts's hideable) */}
                  {split?.hidden.includes(it) ? (
                    <button type="button" class="btn btn--quiet" data-testid="queue-unhide" onClick={() => hide(it, false)}>
                      {TEXTS.unhide}
                    </button>
                  ) : (
                    hideable(it) && (
                      <button type="button" class="btn btn--quiet" data-testid="queue-hide" title={TEXTS.hideTitle} onClick={() => hide(it, true)}>
                        {TEXTS.hide}
                      </button>
                    )
                  )}
                </li>
              </Fragment>
            ))}
          </ul>
          {!!split?.hidden.length && (
            <button type="button" class="btn btn--quiet" data-testid="queue-show-hidden" data-n={split.hidden.length} data-shown={String(showHidden)} onClick={() => setShowHidden(!showHidden)}>
              {showHidden ? TEXTS.hideAgain(split.hidden.length) : TEXTS.showHidden(split.hidden.length)}
            </button>
          )}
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

  // the home, as a wallet's: the balance and its two actions, the tokens, what waits, what needs
  // doing, then rows that open; the Safe's address, threshold and modules under Details
  return (
    <Screen title={safeName(wallet, props.safe)} testid="safe" switcher>
      <section class={`wallet-hero${rich() ? ' stratum stratum--sky stratum--panel stratum--flush stratum--grain' : ''}`} aria-label="Balance">
        {aview ? (
          <p class="wallet-hero__figure" data-testid="balance-figure" {...amountAttrs(aview.balance, 18, 'ETH')}>
            <span class="wallet-hero__amount">{roundUnits(aview.balance, 18, 'down')}</span> <span class="wallet-hero__unit">ETH</span>
          </p>
        ) : (
          !loadError && <p class="wallet-hero__loading">Reading…</p>
        )}
        <p class="wallet-hero__sub">{testnet(c.name) ? <Term tip={TEXTS.testnet}>{c.name}</Term> : c.name}</p>
        <div class="wallet-actions">
          <RoundAction icon="action-send" label="Send" primary={!createFirst} disabled={!canSign} onClick={() => go(`${here}/send`)} testid="new-transfer" />
          <RoundAction icon="action-receive" label="Receive" href={`#${here}/receive`} testid="go-receive" />
        </div>
      </section>
      {loadError && <p class="error">{loadError}</p>}
      {aview && <TokenList eth={aview.balance} usdc={usdc} usdcToken={offer?.usdc ?? null} held={held} />}
      {showWaiting(pending, relayerAway) && (
        <ul class="list">
          <li>
            <a class="list-row list-row--link" href={`#${here}/waiting`} data-testid="go-waiting" data-count={pending}>
              <span class="list-row__main">
                <span class="list-row__title">
                  {pending > 0 ? (
                    <span class={`state-mark state-mark--pending${rich() ? ' state-mark--chip' : ''}`}>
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
      {!plain && <L2Long chain={c} whose={wallet ? 'wallet' : 'safe'} />}
      {aview?.toCreate && (
        <Panel title={TEXTS.toCreate(c.name)} tone={aview.problem ? 'danger' : 'plain'} testid="to-create">
          {aview.problem ? (
            <p class="error" data-testid="chain-problem">
              {aview.problem}
            </p>
          ) : offer?.freeSetups ? (
            <>
              <p data-testid="create-free">
                <Term tip={TEXTS.receivesNow(c.name)}>It can receive now.</Term> The relayer creates it{' '}
                <Term tip={TEXTS.createFree(c.name, offer.grantUsdc ? fmtBalance(offer.grantUsdc, 6) : null)}>for free</Term>.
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
              <Term tip={TEXTS.receivesNow(c.name)}>It can receive now.</Term> <Term tip={TEXTS.createsOnFirst}>Your first transfer creates it.</Term>
            </p>
          )}
          <L2Short chain={c} whose="wallet" />
        </Panel>
      )}
      {state && !isOwner && (
        <Panel title="Ask your team to add you" tone="warn" testid="not-owner">
          <p>
            Your Winterlock signer isn’t <Term tip={TEXTS.addHow(!!c.safeApp)}>a signer of this Safe</Term> yet. Send its address to one of its signers.
          </p>
          <Addr value={admin.owner} full />
          {c.safeApp && (
            <a class="more-link" href={`${c.safeApp}/settings/setup?safe=${c.shortName}:${props.safe}`} target="_blank" rel="noreferrer noopener">
              Its Settings, Setup in Safe’s app
            </a>
          )}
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
        <Panel title={aview.tree ? 'Few one-time keys left' : 'No one-time keys here yet'} tone="warn" testid="tree-panel">
          {aview.tree ? (
            <p data-testid="tree-state" data-left={aview.left}>
              <Term tip={treeText}>
                {aview.left} of {aview.capacity} left
              </Term>{' '}
              for this browser on {wallet ? 'your wallet' : 'this Safe'}.
            </p>
          ) : (
            <>
              <p data-testid="tree-state" data-left="0">
                This browser has no <Term tip={TEXTS.keyTreeTip}>key tree</Term> for {wallet ? 'your wallet' : 'this Safe'} yet.
              </p>
              <a href={`#/join/${props.safe}`} data-testid="go-join-safe">
                {wallet ? 'Set up this browser for your wallet' : 'Join the Safe'}
              </a>
            </>
          )}
        </Panel>
      )}
      {!aview?.toCreate && !c.safeApp && !wallet && <NoSafeApp chain={c} />}
      <div class="home-rows">
        <ul class="list">
          {isOwner && state && (
            <li>
              <a class="list-row list-row--link" href={`#${here}/owners`} data-testid="go-owners">
                <span class="list-row__main">
                  <span class="list-row__title">Signers and threshold</span>
                  {!lean() && (
                    <span class="list-row__meta">
                      {state.threshold} of {state.owners.length} must sign
                    </span>
                  )}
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
          {!aview?.toCreate && !!c.safeApp && (
            <li>
              <a class="list-row list-row--link" href={`${c.safeApp}/home?safe=${c.shortName}:${props.safe}`} target="_blank" rel="noreferrer noopener" data-testid="wallet-is-safe">
                <span class="list-row__main">
                  <span class="list-row__title">Activity and all balances</span>
                  {!lean() && <span class="list-row__meta">{wallet ? 'In Safe’s app: your wallet is a Safe contract' : 'In Safe’s app'}</span>}
                </span>
                <Chevron />
              </a>
            </li>
          )}
        </ul>
        <details class="disclosure" data-testid={plain ? 'wallet-details' : 'safe-details'}>
          <summary class="disclosure__summary">Details</summary>
          <div class="disclosure__body">
            <Addr label={TEXTS.addressLabel(safeName(wallet, props.safe), c.name, wallet)} value={props.safe} testid="safe-address" full />
            {stateLine}
            {aview && !aview.toCreate && <SafeSettingsView chain={props.chain} safe={props.safe} read={settings} part="default" />}
            {plain && <L2Long chain={c} whose="wallet" />}
            {treeText && !treeLow && (
              <p class="t-small" data-testid="tree-state" data-left={aview?.left}>
                {treeText}
              </p>
            )}
          </div>
        </details>
        {props.children}
      </div>
    </Screen>
  )
}

/** A test network's name: its ETH and tokens have no value, so the home shows no value in dollars. */
const testnet = (name: string) => /sepolia/i.test(name)

/** The line before the queue's entries at a nonce where more than one counts (#75). */
function Competing(props: { n: number; nonce: number }) {
  if (props.n < 2) return null
  return (
    <li class="list-row" data-testid="queue-competing" data-nonce={props.nonce} data-n={props.n}>
      <span class="t-small t-muted">{TEXTS.competing(props.n, props.nonce)}</span>
    </li>
  )
}

/** A fully signed queue entry, marked (#70): sent through the relayer from its screen, after an
 * earlier nonce, or not at all, as it pays the relayer nothing. */
function Ready(props: { item: QueueItem; nonce: number; feeAccount: Address }) {
  const n = Number(props.item.tx.nonce)
  const state = !paysRelayer(props.item.tx, props.feeAccount) ? 'no-relayer' : n === props.nonce ? 'send' : 'later'
  return (
    <span class="t-small" data-testid="queue-ready" data-state={state}>
      {state !== 'no-relayer' && (
        <>
          <span class="state-mark state-mark--chip state-mark--protected">{TEXTS.readyTag}</span>{' '}
        </>
      )}
      {state === 'later' ? TEXTS.ready.later(n) : TEXTS.ready[state]}
    </span>
  )
}

/** A queue entry whose fields don't hash to the hash it is listed under, in plain words (#69), with
 * the hash detail smaller; `valid`: the transactions that count at its nonce (lib/queue-view.ts),
 * which a cancel there would replace too. */
function HashDiffers(props: { valid: number }) {
  return (
    <>
      <span class="error" data-testid="queue-hash-differs">
        {TEXTS.hashDiffers}
      </span>
      <span class="t-small t-muted">{TEXTS.hashDiffersDetail}</span>
      {props.valid > 0 && (
        <span class="t-small" data-testid="queue-valid-pending" data-n={props.valid}>
          {TEXTS.validPending(props.valid)}
        </span>
      )}
    </>
  )
}

/** The confirmations a queue lists that the checks here don't count (lib/confirmations.ts), by
 * kind (lib/queue-view.ts): those that aren't valid, and copies of a valid one. */
function NotCounted(props: { n: number; counts: ListedCounts }) {
  if (!props.n) return null
  const k = props.counts
  return (
    <span class="t-small t-muted" data-testid="not-counted" data-n={props.n} data-invalid={k.invalid} data-forged={k.forged} data-duplicate={k.duplicate}>
      {[k.invalid > 0 && TEXTS.invalid(k.invalid), k.duplicate > 0 && TEXTS.duplicate(k.duplicate)].filter(Boolean).join(' ')}
    </span>
  )
}
