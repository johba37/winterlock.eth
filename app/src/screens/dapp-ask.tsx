// What sites ask of the member, in the extension's side panel (lib/dapp-ext.ts): connecting, a
// transaction, a message. The first waiting request is shown; the panel comes here when one
// arrives and goes back once none is left. Plus the list of connected sites, on the home. A dapp
// through WalletConnect (lib/walletconnect.ts) asks the same way; its name and URL are its own word.

import { useEffect, useState } from 'preact/hooks'
import { type Address, getAddress } from 'viem'
import { useApp } from '../app'
import { type AdminSafeView, type Quoted, type Sent, adminProposeTx, adminSafeView, adminSendTx, adminSignMessage, createSolo, handInDirect, quoteCall } from '../lib/admin-flows'
import { type JoinedSafe, addSafe, joinedSafes } from '../lib/admin-join'
import { ctxFor, safeCallFails } from '../lib/chain'
import { chainById } from '../lib/chains'
import { CODE, RpcFail } from '../lib/dapp'
import { currentSafe } from '../lib/current'
import { type Ask, DAPP_CHAIN, type Site, asks, asksFor, begin, connectSite, disconnect, moveSite, openFrom, reject, sites, watchAsks } from '../lib/dapp-ext'
import type { AdminDeviceRecord } from '../lib/db'
import { ext } from '../lib/extension'
import { refusePaymentToOwner } from '../lib/flows'
import { type Call, NOT_DECODED, decode, safeTx, tokensOf } from '../lib/safe'
import { refuseTakeover } from '../lib/takeover'
import { isMade, isSoloSafe, soloSafe } from '../lib/solo'
import { ErrorLine, Panel, Progress, Screen, ShortAddr, useAction } from '../ui'
import { ApprovalEdit, ApprovalWarnings, notApproval } from './approvals'
import { BalanceChanges, signLabel } from './balance-changes'
import { type EstimateState, withoutEstimate } from '../lib/balance-changes'
import { noteTokens } from '../lib/held-tokens'
import { Amount } from '../ui'
import { LastKeyGate } from './last-key'
import { MessageButtons, MessageNotes, RefusedMessage, TEXTS as GUARD_TEXTS } from './message-guards'
import { TypedMessage } from './typed-message'
import { Readable } from './readable'
import { type CallName, undescribed } from '../lib/readable'
import { Describe, useChainOffer, useTokens } from './safe-shared'
import { AddToBatch, CallsAsk } from './batch'
import { AskListGate, ListedNote } from './warning-lists'

/** The requests waiting for the member, kept current. */
export function useAsks(): Ask[] {
  const [, setN] = useState(0)
  useEffect(() => {
    const stop = watchAsks(() => setN((n) => n + 1))
    // a request queued between the render and this subscription told no one: render once more
    setN((n) => n + 1)
    return stop
  }, [])
  return asks()
}

const short = (a: string) => `${a.slice(0, 10)}…${a.slice(-8)}`

function safeLabel(safe: Address, owner: Address): string {
  return isSoloSafe(safe, owner) ? TEXTS.wallet : 'the Safe'
}

/** The texts of the bar and the connect screen that #76 changed, in one place (wl-market reads them). */
export const TEXTS = {
  /** the bar (data-testid="dapp-bar"): the first request's sender and what it asks */
  bar: (who: string, asks: string) => `${who} ${asks}`,
  barVia: ' through WalletConnect',
  barMore: (n: number) => (n === 1 ? ', and 1 more request waits' : `, and ${n} more requests wait`),
  barOpen: 'Open',
  /** the connect screen's note on what the site sees (data-testid="dapp-sees") */
  seesWallet: (who: 'site' | 'dapp', chain: string) => `The ${who} sees your wallet’s address on ${chain}.`,
  seesSafe: (who: 'site' | 'dapp', chain: string) => `The ${who} sees this Safe’s address on ${chain}.`,
  /** the connect screen, for the member's Winterlock Wallet before it is made on the site's chain
   * (data-testid="dapp-not-made"), in place of the note above: what the site gets now; a transaction
   * it asks for has the relayer create the wallet first (TxAsk's "Create it, then quote"); a message
   * signature is refused until then (adminSignMessage) */
  notMade: (who: 'site' | 'dapp', chain: string) =>
    `Your wallet isn’t on ${chain} yet. The ${who} sees its address already. When the ${who} asks for a transaction, the relayer creates the wallet first, and then you sign. The ${who} can’t get a message signed until then. ${who === 'dapp' ? 'Its requests wait here while Winterlock is open in this browser. ' : ''}You can disconnect the ${who} on the home screen.`,
  yourWallet: 'Your wallet',
  /** the request's panel title ("From your wallet", "Sign as your wallet"), and the connected sites ("sees your wallet") */
  wallet: 'your wallet',
  /** a message's note (EIP-1271; data-testid="dapp-signature-note") */
  signature: (who: 'site' | 'dapp', wallet: boolean) =>
    wallet
      ? `The ${who} gets your wallet’s signature (EIP-1271): anyone the ${who} shows it to can check that your wallet signed this message. This browser’s key signs it. Before the ${who} gets it, Winterlock asks your wallet’s contract whether the signature holds: a read that costs nothing and sends no transaction.`
      : `The ${who} gets this Safe’s signature (EIP-1271): anyone the ${who} shows it to can check that this Safe signed this message. This browser’s key signs it. Before the ${who} gets it, Winterlock asks the Safe’s contract whether the signature holds: a read that costs nothing and sends no transaction.`,
  /** data-testid="relayer-cost" with data-debt="create" */
  creating: 'creating your wallet and setting up your owner on it',
  /** data-testid="create-first" */
  notYet: (chain: string) => `Your wallet isn’t on ${chain} yet. First the relayer creates it and sets up your owner on it, at its own cost. Then it quotes this transaction`,
  /** data-testid="call-fails". The relayer doesn't send a call that fails at the latest block: it
   * doesn't quote it, refuses its hand-in at the Safe's nonce, and holds one at a later nonce until
   * the call passes (the relayer's quote.ts, handin.ts and sender.ts). */
  fails: (wallet: boolean, why: string) =>
    `Sent now, ${wallet ? 'your wallet’s' : 'the Safe’s'} call would fail (${why}). Signed as it is, the relayer won’t send the transaction until that changes, and signing uses one of the nonce’s two one-time keys.`,
}

/** A bar under every other screen's title while a site waits (app.tsx puts it there): it names the
 * first request's site and what it asks. Opened from a screen, the panel comes back to that screen
 * once the requests are answered (lib/dapp-ext.ts, openFrom; app.tsx keeps the screen). */
export function AskBar() {
  const list = useAsks()
  if (!list.length || location.hash === '#/dapp') return null
  const a = list[0]
  return (
    <a class="dappbar" href="#/dapp" data-testid="dapp-bar" data-origin={a.origin} data-count={list.length} onClick={() => openFrom(location.hash)}>
      <span>
        {TEXTS.bar(a.via ? a.via.name : a.origin, asksFor(a.want))}
        {a.via ? TEXTS.barVia : ''}
        {list.length > 1 ? TEXTS.barMore(list.length - 1) : ''}
      </span>
      <span class="dappbar-open">{TEXTS.barOpen}</span>
    </a>
  )
}

export function DappAskScreen() {
  const app = useApp()
  const list = useAsks()
  const a = list[0]
  const dev = app.adminDevice
  if (!a || !dev)
    return (
      <Screen title="Requests from sites" back="/" testid="dapp-ask">
        <p class="muted">Nothing is waiting.</p>
      </Screen>
    )
  const who = a.via ? 'A dapp' : 'A site'
  const title = `${who} ${asksFor(a.want)}`
  return (
    <Screen title={title} testid="dapp-ask">
      <Panel>
        {a.via ? (
          <>
            <p>
              From <strong data-testid="dapp-origin">{a.via.name}</strong> through WalletConnect
            </p>
            {a.via.url && (
              <p class="small">
                <code data-testid="dapp-url">{a.via.url}</code>
              </p>
            )}
            <p class="muted small" data-testid="dapp-claim">
              Its name and address are what it says of itself: nothing checks them.
            </p>
          </>
        ) : (
          <p>
            From <strong data-testid="dapp-origin">{a.origin}</strong>
          </p>
        )}
        {list.length > 1 && <p class="muted small">{list.length - 1} more waiting after this one.</p>}
      </Panel>
      <AskListGate key={a.id} a={a}>
        {a.want.kind === 'connect' ? (
          <ConnectAsk key={a.id} a={a} dev={dev} />
        ) : a.want.kind === 'tx' ? (
          <TxAsk key={a.id} a={a} dev={dev} />
        ) : a.want.kind === 'calls' ? (
          <CallsAsk key={a.id} a={a} dev={dev} />
        ) : (
          <MessageAsk key={a.id} a={a} dev={dev} />
        )}
      </AskListGate>
    </Screen>
  )
}

function ConnectAsk(props: { a: Ask; dev: AdminDeviceRecord }) {
  const app = useApp()
  const owner = getAddress(props.dev.owner)
  const [list, setList] = useState<JoinedSafe[] | null>(null)
  const [pick, setPick] = useState<Address | null>(null)
  // whether the member's Winterlock Wallet is made on the site's chain (null: not known)
  const [ownMade, setOwnMade] = useState<boolean | null>(null)
  const act = useAction()

  useEffect(() => {
    ;(async () => {
      // the member's Safes on the chain, the Winterlock Wallet among them even before it is made
      const own = soloSafe(owner)
      ctxFor(app.env.db, DAPP_CHAIN)
        .then((ctx) => isMade(ctx, own))
        .then(setOwnMade, () => setOwnMade(null))
      const joined = await joinedSafes(app.env.db)
      const on = joined.filter((s) => s.chain === DAPP_CHAIN)
      const all = on.some((s) => s.solo) ? on : [{ chain: DAPP_CHAIN, safe: own, at: 0, solo: true }, ...on]
      setList(all)
      // the Safe the member has chosen (the switcher's), if the site's chain has it
      const c = await currentSafe(app.env.db, joined)
      const chosen = c && c.chain === DAPP_CHAIN ? all.find((s) => s.safe.toLowerCase() === c.safe.toLowerCase()) : undefined
      setPick((chosen ?? all[0]).safe)
    })()
  }, [])

  // the member's own wallet is "your wallet" (#76)
  const pickedWallet = !!pick && isSoloSafe(pick, owner)

  async function connect() {
    if (!pick) return
    await act.run(async () => {
      if (isSoloSafe(pick, owner)) await addSafe(app.env.db, DAPP_CHAIN, pick, true)
      await connectSite(app.env.db, props.a, pick)
    })
  }

  return (
    <Panel title="Connect it to">
      {list === null ? (
        <p class="muted">Reading your Safes…</p>
      ) : (
        <div data-testid="dapp-safes">
          {list.map((s) => (
            <label key={s.safe} class="row-label">
              <input type="radio" name="dapp-safe" data-testid="dapp-safe" data-value={s.safe} checked={pick === s.safe} onChange={() => setPick(s.safe)} />{' '}
              <span>
                {s.solo ? TEXTS.yourWallet : 'Safe'} <code>{short(s.safe)}</code>
              </span>
            </label>
          ))}
        </div>
      )}
      {pickedWallet && ownMade === false ? (
        <p class="small" data-testid="dapp-not-made" data-chain={DAPP_CHAIN}>
          {TEXTS.notMade(props.a.via ? 'dapp' : 'site', chainById(DAPP_CHAIN).name)}
        </p>
      ) : (
        <p class="muted small" data-testid="dapp-sees" data-wallet={pickedWallet ? 'yes' : 'no'}>
          {(pickedWallet ? TEXTS.seesWallet : TEXTS.seesSafe)(props.a.via ? 'dapp' : 'site', chainById(DAPP_CHAIN).name)}
          {props.a.via
            ? ' It can ask for transactions and signatures; each one waits here for you, while Winterlock is open in this browser. Disconnect it on the home screen.'
            : ' It can ask for transactions and signatures; each one waits here for you. Disconnect it on the home screen.'}
        </p>
      )}
      <ErrorLine error={act.error} />
      <div class="actions row">
        <button type="button" data-testid="dapp-connect" disabled={!pick || act.busy} onClick={connect}>
          Connect
        </button>
        <button type="button" class="secondary" data-testid="dapp-reject" onClick={() => reject(props.a)}>
          Reject
        </button>
      </div>
    </Panel>
  )
}

function MessageAsk(props: { a: Ask; dev: AdminDeviceRecord }) {
  const app = useApp()
  const { a, dev } = props
  const site = a.site as Site
  const w = a.want as Extract<Ask['want'], { kind: 'message' }>
  const act = useAction()
  const wallet = isSoloSafe(site.safe, getAddress(dev.owner))

  async function sign() {
    if (w.check?.refused) return
    const sig = await act.run(async (step) => {
      await begin(a)
      return adminSignMessage(app.env, dev, site.chain, site.safe, w.hash, `${a.origin} ${w.method}`, step)
    })
    if (sig) a.done(sig)
  }

  // the account, short (#81): its whole address on hover
  const account = (
    <p class="small" data-testid="dapp-account">
      <ShortAddr value={site.safe} /> on {chainById(site.chain).name}
    </p>
  )
  // what the site asks to sign; `open`: a refused request's, itself in a fold, has no fold of its own
  const message = (open: boolean) => (
    <>
      {w.view.text !== undefined && (
        <pre class="message" data-testid="dapp-message">
          {w.view.text}
        </pre>
      )}
      {w.view.hex && (
        <p data-testid="dapp-message">
          Bytes that aren’t text: <code class="wrap">{w.view.hex}</code>
        </p>
      )}
      {w.view.typed && (
        <div data-testid="dapp-message">
          <TypedMessage typed={w.view.typed} chain={site.chain} safe={site.safe} wallet={wallet} who={a.via ? 'dapp' : 'site'} open={open} />
        </div>
      )}
    </>
  )

  // a refused request opens as a refusal: the reason and Close first, the request folded (#81)
  if (w.check?.refused)
    return (
      <RefusedMessage
        a={a}
        account={
          <p class="small" data-testid="dapp-account">
            {GUARD_TEXTS.askedOf(safeLabel(site.safe, getAddress(dev.owner)))} <ShortAddr value={site.safe} /> on {chainById(site.chain).name}
          </p>
        }
      >
        {message(true)}
      </RefusedMessage>
    )

  return (
    <Panel title={`Sign as ${safeLabel(site.safe, getAddress(dev.owner))}`}>
      {account}
      {message(false)}
      <MessageNotes a={a} />
      <p class="muted small" data-testid="dapp-signature-note">
        {TEXTS.signature(a.via ? 'dapp' : 'site', wallet)}
      </p>
      <ErrorLine error={act.error} />
      {act.busy ? <Progress step={act.step} started={act.started} /> : <MessageButtons a={a} onSign={sign} />}
    </Panel>
  )
}

function TxAsk(props: { a: Ask; dev: AdminDeviceRecord }) {
  const app = useApp()
  const { a, dev } = props
  const site = a.site as Site
  const asked = (a.want as { kind: 'tx'; call: Call }).call
  // the dapp's call, or the same with the amount the member chose (screens/approvals.tsx)
  const [call, setCall] = useState<Call>(asked)
  const owner = getAddress(dev.owner)
  const wallet = isSoloSafe(site.safe, owner)
  const [av, setAv] = useState<AdminSafeView | null>(null)
  const [quoted, setQuoted] = useState<Quoted | null>(null)
  const [fails, setFails] = useState<string | null>(null)
  const [sent, setSent] = useState<Sent | null>(null)
  const [created, setCreated] = useState(false)
  const act = useAction()
  const { tokens, want } = useTokens(site.chain)
  const offer = useChainOffer(site.chain)
  const decoding = decode(safeTx({ ...call, nonce: 0n }), site.safe)
  // what the ERC-7730 block says of the raw calls: a description or a guess wins over "can't say" (#76)
  const [names, setNames] = useState<Map<string, CallName>>(new Map())
  // where the estimate of its balance changes stands: the button says when there is none
  const [estimated, setEstimated] = useState<EstimateState>('running')

  useEffect(() => {
    const tokens = tokensOf(decoding.decoded)
    for (const t of tokens) want(t)
    // a site's request names tokens the Safe deals with (lib/held-tokens.ts)
    noteTokens(app.env.db, site.chain, site.safe, tokens).catch(() => {})
    prepare()
  }, [call])

  /** A new amount: the quote for the earlier call goes, and the relayer quotes this one. */
  function edit(c: Call) {
    setQuoted(null)
    setFails(null)
    setCall(c)
  }

  async function prepare() {
    await act.run(async (step) => {
      step('Reading the Safe')
      const v = await adminSafeView(app.env, dev, site.chain, site.safe)
      setAv(v)
      if (!v.isOwner) throw new Error(`Your owner isn’t an owner of ${site.safe}.`)
      if (v.problem) throw new Error(v.problem)
      const ctx = await ctxFor(app.env.db, site.chain)
      await refuseTakeover(ctx, site.safe, safeTx({ ...call, nonce: 0n }), 'dapp')
      await refusePaymentToOwner(app.env, ctx, site.safe, safeTx({ ...call, nonce: 0n }), owner)
      if (v.toCreate) return
      setFails(await safeCallFails(ctx, site.safe, call))
      step('Asking the relayer for its quote')
      setQuoted(await quoteCall(app.env, site.chain, site.safe, call))
    })
  }

  async function create() {
    const q = await act.run(async (step, signal) => {
      await createSolo(app.env, dev, site.chain, site.safe, step, signal)
      const ctx = await ctxFor(app.env.db, site.chain)
      setFails(await safeCallFails(ctx, site.safe, call))
      step('Asking the relayer for its quote')
      return quoteCall(app.env, site.chain, site.safe, call)
    })
    if (q) {
      setCreated(true)
      setAv(await adminSafeView(app.env, dev, site.chain, site.safe))
      setQuoted(q)
    }
  }

  /** The site gets the transaction's hash once the relayer has sent it. */
  function answerSent(r: Sent) {
    setSent(r)
    if (r.relay?.txHash && (r.relay.status === 'included' || r.relay.status === 'sent')) a.done(r.relay.txHash)
  }

  async function signSend() {
    const r = await act.run(async (step, signal) => {
      await begin(a)
      return adminSendTx(app.env, dev, site.chain, site.safe, quoted!.tx, step, signal)
    })
    if (r) answerSent(r)
  }

  async function handInAgain() {
    const v = await act.run((step, signal) => handInDirect(app.env, sent!.hash, step, signal))
    if (v) answerSent({ ...sent!, relay: v, handInError: undefined })
  }

  async function propose() {
    const r = await act.run(async (step) => {
      await begin(a)
      return adminProposeTx(app.env, dev, site.chain, site.safe, quoted!.tx, step)
    })
    if (r) a.done(r.hash)
  }

  const solo = av?.state.threshold === 1
  const problem = sent
    ? sent.handInError
      ? `The relayer didn’t take it: ${sent.handInError}`
      : sent.relay?.status === 'refused'
        ? `The relayer refused it: ${sent.relay.reason ?? 'no reason given'}.`
        : !sent.relay?.txHash
          ? 'The relayer hasn’t sent it yet.'
          : null
    : null
  return (
    <Panel title={`From ${safeLabel(site.safe, owner)}`}>
      <p class="small" data-testid="dapp-account">
        <ShortAddr value={site.safe} /> on {chainById(site.chain).name}
      </p>
      <Describe d={decoding.decoded} tokens={tokens} safe={site.safe} names={names} wallet={wallet} />
      {/* an approval's warning first, before the button that changes its amount (#80) */}
      <ApprovalWarnings call={call} wallet={wallet} />
      <Readable chain={site.chain} safe={site.safe} tx={safeTx({ ...call, nonce: 0n })} onNames={setNames} />
      {!sent && <ApprovalEdit call={call} original={asked} tokens={tokens} disabled={act.busy} onEdit={edit} />}
      {undescribed(decoding, names).filter(notApproval(call)).map((w) => (
        <p key={w} class="error small" data-testid="decode-warning" data-not-decoded={w.endsWith(NOT_DECODED) ? 'yes' : undefined}>
          {w}
        </p>
      ))}
      {call.value > 0n && decoding.decoded.kind !== 'eth' && (
        <p class="small" data-testid="dapp-value">
          With{' '}
          <strong>
            <Amount value={call.value} decimals={18} unit="ETH" round="up" />
          </strong>
          .
        </p>
      )}
      {quoted && (
        <p data-testid="relayer-cost" data-nonce={String(quoted.tx.nonce)} data-debt={!quoted.debt ? 'none' : wallet && created ? 'create' : 'setup'}>
          {wallet ? 'It' : 'The Safe'} pays the relayer at most <strong>{quoted.most}</strong> for sending it
          {quoted.debt ? `, including ${quoted.debt} for ${wallet && created ? TEXTS.creating : `setting up your owner on ${wallet ? 'it' : 'this Safe'}`}` : ''}. Nonce{' '}
          <code>{String(quoted.tx.nonce)}</code>.
        </p>
      )}
      {quoted && <BalanceChanges chain={site.chain} safe={site.safe} tx={quoted.tx} relayer wallet={wallet} onState={setEstimated} />}
      {av?.toCreate && !quoted && (
        <p data-testid="create-first">
          {TEXTS.notYet(chainById(site.chain).name)}
          {offer?.freeSetups ? '' : ', which pays that back'}, and you sign.
        </p>
      )}
      {fails && (
        <p class="error" data-testid="call-fails">
          {TEXTS.fails(wallet, fails)}
        </p>
      )}
      {quoted && (
        <p class="muted small">
          {solo
            ? `This browser signs with a one-time key and hands it to the relayer, which sends it at once; the ${a.via ? 'dapp' : 'site'} gets its transaction hash.`
            : `This browser signs with a one-time key and proposes it at Safe’s Transaction Service; the ${a.via ? 'dapp' : 'site'} gets its SafeTx hash. Nothing moves until enough owners confirm it.`}
        </p>
      )}
      <ErrorLine error={act.error} />
      {problem && (
        <p class="error" data-testid="hand-in-problem">
          {problem} It is signed with your one-time key for nonce {sent!.nonce}, and this browser keeps it: hand it in again, it isn’t signed again.
        </p>
      )}
      {act.busy ? (
        <Progress step={act.step} started={act.started} />
      ) : sent ? (
        <div class="actions row">
          <button type="button" data-testid="hand-in-again" onClick={handInAgain}>
            Hand it in again
          </button>
          <button type="button" class="secondary" data-testid="dapp-give-up" onClick={() => a.fail(new RpcFail(CODE.failed, problem ?? 'not sent'))}>
            Tell the {a.via ? 'dapp' : 'site'} it failed
          </button>
        </div>
      ) : (
        <div class="actions row">
          {av?.toCreate && !quoted ? (
            <button type="button" data-testid="create-safe" disabled={!!av.problem} onClick={create}>
              Create it, then quote
            </button>
          ) : quoted ? (
            <LastKeyGate chain={site.chain} safe={site.safe} nonce={Number(quoted.tx.nonce)} hash={quoted.quote.safeTxHash} label={solo ? 'Hold to sign and send' : 'Hold to sign and propose'} onDone={solo ? signSend : propose}>
            {solo ? (
              <button type="button" data-testid="sign-send" data-estimate={withoutEstimate(estimated) ? 'none' : undefined} onClick={signSend}>
                {signLabel('Sign and send', estimated)}
              </button>
            ) : (
              <button type="button" data-testid="sign-propose" data-estimate={withoutEstimate(estimated) ? 'none' : undefined} onClick={propose}>
                {signLabel('Sign and propose', estimated)}
              </button>
            )}
            </LastKeyGate>
          ) : (
            <button type="button" class="secondary" onClick={prepare}>
              Try again
            </button>
          )}
          <button type="button" class="secondary" data-testid="dapp-reject" onClick={() => reject(a)}>
            Reject
          </button>
        </div>
      )}
      {!act.busy && !sent && <AddToBatch a={a} calls={[call]} />}
    </Panel>
  )
}

/** The connected sites, under a Safe's screen (`here`) and on the owner's: each can be
 * disconnected, and one on another Safe moved to `here`. Only in the extension. */
export function ConnectedSites(props: { here?: { chain: number; safe: Address } }) {
  const app = useApp()
  const [list, setList] = useState<Site[] | null>(null)
  const [n, setN] = useState(0)
  const owner = app.adminDevice ? getAddress(app.adminDevice.owner) : null
  useEffect(() => {
    sites(app.env.db).then(setList)
  }, [n])
  // a site connected while this screen shows
  useEffect(() => watchAsks(() => setN((x) => x + 1)), [])
  if (!ext() || list === null) return null
  return (
    <Panel title="Connected sites">
      {list.length === 0 ? (
        <p class="muted small" data-testid="dapp-sites-none">
          None. A site connects through Winterlock in its list of wallets, and asks here first.
        </p>
      ) : (
        list.map((s) => (
          <p key={s.origin} class="small row" data-testid="dapp-site" data-origin={s.origin}>
            <span>
              <strong>{s.origin}</strong>
              <ListedNote site={s.origin} />{' '}
              {props.here && s.chain === props.here.chain && s.safe.toLowerCase() === props.here.safe.toLowerCase() ? (
                `sees ${owner && isSoloSafe(s.safe, owner) ? TEXTS.wallet : 'this Safe'}`
              ) : (
                <>
                  sees {owner && isSoloSafe(s.safe, owner) ? TEXTS.wallet : 'the Safe'} <code>{short(s.safe)}</code>
                </>
              )}
            </span>{' '}
            {props.here && !(s.chain === props.here.chain && s.safe.toLowerCase() === props.here.safe.toLowerCase()) && (
              <button
                type="button"
                class="secondary"
                data-testid="dapp-move"
                onClick={async () => {
                  await moveSite(app.env.db, s.origin, props.here!.chain, props.here!.safe)
                  setN((x) => x + 1)
                }}
              >
                Use this Safe
              </button>
            )}{' '}
            <button
              type="button"
              class="secondary"
              data-testid="dapp-disconnect"
              onClick={async () => {
                await disconnect(app.env.db, s.origin)
                setN((x) => x + 1)
              }}
            >
              Disconnect
            </button>
          </p>
        ))
      )}
    </Panel>
  )
}

