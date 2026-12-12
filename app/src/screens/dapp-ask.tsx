// What sites ask of the member, in the extension's side panel (lib/dapp-ext.ts): connecting, a
// transaction, a message. The first waiting request is shown; the panel comes here when one
// arrives and goes back once none is left. Plus the list of connected sites, on the home. A dapp
// through WalletConnect (lib/walletconnect.ts) asks the same way; its name and URL are its own word.

import type { ComponentChildren } from 'preact'
import { useEffect, useState } from 'preact/hooks'
import { type Address, getAddress } from 'viem'
import { useApp } from '../app'
import { type AdminSafeView, type Quoted, type Sent, adminProposeTx, adminSafeView, adminSendTx, adminSignMessage, createSolo, handInDirect, quoteCall } from '../lib/admin-flows'
import { type JoinedSafe, addSafe, joinedSafes } from '../lib/admin-join'
import { ctxFor, safeCallFails, safeState } from '../lib/chain'
import { chainById } from '../lib/chains'
import { CODE, RpcFail } from '../lib/dapp'
import { currentSafe } from '../lib/current'
import {
  type Answered,
  type Ask,
  DAPP_CHAIN,
  type Site,
  answerExit,
  asks,
  begin,
  connectSite,
  disconnect,
  lastAnswer,
  leaveAnswer,
  moveSite,
  noteAnswer,
  openFrom,
  openedFromBar,
  reject,
  sites,
  watchAsks,
} from '../lib/dapp-ext'
import type { AdminDeviceRecord } from '../lib/db'
import { GUARD_MS, ignored, lastPointerDown } from '../lib/click-guard'
import { ext } from '../lib/extension'
import { refusePaymentToOwner } from '../lib/flows'
import { type Call, NOT_DECODED, decode, safeTx, tokensOf } from '../lib/safe'
import { suppliesIn } from '../lib/approvals'
import { refuseTakeover } from '../lib/takeover'
import { isMade, isSoloSafe, soloSafe } from '../lib/solo'
import { Chevron, ErrorLine, Explorer, Panel, Progress, type RouteSpec, Screen, ScreenFoot, ShortAddr, type Stop, Term, go, lean, routeAt, useAction, useRoute } from '../ui'
import { ApprovalEdit, ApprovalWarnings, PermitFacts, notApproval, usePermitReads } from './approvals'
import { BalanceChanges, signLabel } from './balance-changes'
import { type EstimateState, withoutEstimate } from '../lib/balance-changes'
import { noteTokens } from '../lib/held-tokens'
import { Amount } from '../ui'
import { LastKeyGate } from './last-key'
import { MessageButtons, MessageNotes, RefusedMessage, TEXTS as GUARD_TEXTS, asksOrRefused } from './message-guards'
import { TypedMessage } from './typed-message'
import { ReadableBlock, useReadable } from './readable'
import { undescribed } from '../lib/readable'
import { Describe, TxDetails, useChainOffer, useTokens } from './safe-shared'
import { BatchButton, BatchNote, CallsAsk, TEXTS as BATCH, useAddToBatch } from './batch'
import { relayedLine } from './send'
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

function safeLabel(safe: Address, owner: Address): string {
  return isSoloSafe(safe, owner) ? TEXTS.wallet : 'the Safe'
}

/** Who asks, as the route names it: the dapp's own name, or the site's host. */
function asker(a: Ask): string {
  if (a.via) return a.via.name
  try {
    return new URL(a.origin).host
  } catch {
    return a.origin
  }
}

/** Where a request stands (E-3): from whom, the step at hand, and what follows. A transaction's
 * route waits for the Safe's threshold (TxAsk). */
function askRoute(a: Ask, then: Stop[]): RouteSpec {
  return routeAt('Where this request stands', [{ label: `From ${asker(a)}` }, ...then], 1)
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
  /** the connect screen: what connecting to each choice means (data-testid="dapp-means", data-means) */
  meansWallet: 'You sign its transactions here, and the relayer sends them.',
  meansAlone: 'Your Winterlock signer alone signs for it: you sign its transactions here, and the relayer sends them.',
  meansShared: (n: number, of: number) => `It needs ${n} of its ${of} signers: a site’s transactions are proposed here, and nothing moves until enough signers confirm them.`,
  /** the request's panel title ("From your wallet", "Sign as your wallet"), and the connected sites ("sees your wallet") */
  wallet: 'your wallet',
  /** a message's note (EIP-1271; data-testid="dapp-signature-note"): one line in view, the fold's
   * summary, and the rest in the fold (#92 point 3, #94 point 3) */
  signature: (who: 'site' | 'dapp', wallet: boolean) => (wallet ? `The ${who} gets your wallet’s signature (EIP-1271)` : `The ${who} gets this Safe’s signature (EIP-1271)`),
  signatureMore: (who: 'site' | 'dapp', wallet: boolean) =>
    wallet
      ? `Anyone the ${who} shows it to can check that your wallet signed this message. This browser’s key signs it. Before the ${who} gets it, Winterlock asks your wallet’s contract whether the signature holds: a read that costs nothing and sends no transaction.`
      : `Anyone the ${who} shows it to can check that this Safe signed this message. This browser’s key signs it. Before the ${who} gets it, Winterlock asks the Safe’s contract whether the signature holds: a read that costs nothing and sends no transaction.`,
  /** data-testid="relayer-cost" with data-debt="create" */
  creating: 'creating your wallet and setting up your Winterlock signer on it',
  /** the cost's subject where the call could go in the batch instead (data-testid="relayer-cost"
   * data-alone="yes", #90): "Sent alone, it pays the relayer at most …" */
  sentAlone: (wallet: boolean) => (wallet ? 'Sent alone, it' : 'Sent alone, the Safe'),
  /** data-testid="create-first" */
  notYet: (chain: string) => `Your wallet isn’t on ${chain} yet. First the relayer creates it and sets up your Winterlock signer on it, at its own cost. Then it quotes this transaction`,
  /** the answer's screen (data-testid="dapp-answered"), by what the answer did (data-kind) */
  answeredTitle: { sent: 'Sent', proposed: 'Proposed', signed: 'Signed', batched: 'In the batch', rejected: 'Rejected' } as const,
  /** the last answer, folded into one line above the next request (data-testid="dapp-answered-last",
   * data-kind; #90, #92, #94): `what` is its title in lower case */
  lastLine: (from: string, what: string) => `The request before this one, from ${from}: ${what}.`,
  /** the answer's line (data-testid="dapp-done"); a sent one says relayedLine's words (send.tsx) and a
   * proposed one the batch's (batch.tsx), as the batch's screen does */
  signedAs: (it: string) => `Signed as ${it}.`,
  batched: (it: string, calls: string) => `Put in the batch for ${it}, which holds ${calls} now, not signed yet.`,
  /** a rejection's line (data-kind="rejected", #92) */
  rejected: 'Nothing was signed or sent.',
  /** what the site got (data-testid="dapp-site-got") */
  siteGot: {
    sent: (who: string) => `The ${who} got the transaction’s hash.`,
    proposed: (who: string) => `The ${who} got its SafeTx hash, not a transaction’s: until the signers confirm it, the ${who} may show it as pending or not found.`,
    signed: (who: string, it: string) => `The ${who} got ${it}’s signature.`,
    batched: (who: string) => `The ${who} gets its answer once the batch is sent.`,
    rejected: (who: string) => `The ${who} was told you rejected it.`,
  },
  /** the answer's buttons: back where the request came from, or to the request's wallet or Safe, in
   * the batch's words after it is sent (#90) */
  leaveBack: 'Back',
  leaveWallet: BATCH.toWallet,
  leaveSafe: BATCH.toSafe,
  openBatch: 'Open the batch',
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
    <a class="screen-bar__alert" href="#/dapp" data-testid="dapp-bar" data-origin={a.origin} data-count={list.length} onClick={() => openFrom(location.hash)}>
      <span>
        {TEXTS.bar(a.via ? a.via.name : a.origin, asksOrRefused(a))}
        {a.via ? TEXTS.barVia : ''}
        {list.length > 1 ? TEXTS.barMore(list.length - 1) : ''}
      </span>
      <span class="dappbar-open">
        {TEXTS.barOpen}
        <Chevron class="screen-bar__icon" />
      </span>
    </a>
  )
}

export function DappAskScreen() {
  const app = useApp()
  const list = useAsks()
  const a = list[0]
  const dev = app.adminDevice
  // what the member's last answer did: its own screen once none waits, else above the next (#79)
  const done = lastAnswer()
  // the word goes once the panel shows another screen
  useEffect(() => () => leaveAnswer(true), [])
  if (!a && done && dev) return <AnswerScreen x={done} dev={dev} />
  if (!a || !dev)
    return (
      <Screen title="Requests from sites" back="/" testid="dapp-ask">
        <p class="t-muted">Nothing is waiting.</p>
      </Screen>
    )
  const who = a.via ? 'A dapp' : 'A site'
  const title = `${who} ${asksOrRefused(a)}`
  const it = a.via ? 'dapp' : 'site'
  const route =
    a.want.kind === 'connect'
      ? askRoute(a, [{ label: 'Connect', text: `The ${it} sees the address of the Safe you pick.` }, { label: 'Its requests wait here' }])
      : a.want.kind === 'calls'
        ? askRoute(a, [{ label: 'Add to the batch', text: 'You sign them on the batch’s screen.' }, { label: 'Sign the batch' }, { label: `The ${it} gets its answer` }])
        : a.want.kind === 'message'
          ? askRoute(a, [{ label: 'Check before you sign', text: 'The message, as it is.' }, { label: 'Sign' }, { label: `The ${it} gets your Safe’s signature` }])
          : undefined
  return (
    <Screen title={title} testid="dapp-ask" route={route}>
      {/* the last answer in one line, the rest folded: the request below is the screen's (#90) */}
      {done && (
        <details class="t-small answered-last" data-testid="dapp-answered-last" data-kind={done.outcome.kind}>
          <summary class="t-muted">{TEXTS.lastLine(done.via ?? done.origin, TEXTS.answeredTitle[done.outcome.kind].toLowerCase())}</summary>
          <AnswerLine x={done} dev={dev} />
        </details>
      )}
      <Panel>
        {a.via ? (
          <>
            <p>
              From <strong data-testid="dapp-origin">{a.via.name}</strong> through WalletConnect
            </p>
            {a.via.url && (
              <p class="t-small">
                <code data-testid="dapp-url">{a.via.url}</code>
              </p>
            )}
            <p class="t-muted t-small" data-testid="dapp-claim">
              Its name and address are what it says of itself: nothing checks them.
            </p>
          </>
        ) : (
          <p>
            From <strong data-testid="dapp-origin">{a.origin}</strong>
          </p>
        )}
        {list.length > 1 && <p class="t-muted t-small">{list.length - 1} more waiting after this one.</p>}
      </Panel>
      <AskGuard key={a.id} id={a.id}>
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
      </AskGuard>
    </Screen>
  )
}

/** the buttons that work at once on a request that appeared by itself: they only say no */
const AT_ONCE = new Set(['dapp-reject', 'dapp-close'])

/** Around a request's own screen (#90). A request that appeared by itself, not opened from the bar,
 * may have come up under the member's pointer: for GUARD_MS its acting buttons are greyed and
 * ignore a press, and a press begun before it appeared is ignored (lib/click-guard.ts). Reject,
 * Close and folds work at once; hold buttons act on their own press only. Nothing new is said. */
function AskGuard(props: { id: number; children: ComponentChildren }) {
  const [guarded] = useState(() => !openedFromBar(props.id))
  const [shownAt] = useState(() => performance.now())
  const [on, setOn] = useState(guarded)
  useEffect(() => {
    if (!guarded) return
    const t = setTimeout(() => setOn(false), Math.max(0, GUARD_MS - (performance.now() - shownAt)))
    return () => clearTimeout(t)
  }, [])
  function onClickCapture(e: MouseEvent) {
    if (!guarded) return
    const b = (e.target as Element | null)?.closest?.('button')
    if (!b || AT_ONCE.has(b.dataset.testid ?? '')) return
    // a press from the keyboard has no pointerdown of its own (detail 0)
    if (ignored(performance.now(), shownAt, e.detail > 0 ? lastPointerDown() : null)) {
      e.preventDefault()
      e.stopPropagation()
    }
  }
  return (
    <div class="ask-guard" data-testid="dapp-guard" data-guard={on ? 'on' : 'off'} aria-disabled={on ? 'true' : undefined} onClickCapture={onClickCapture}>
      {props.children}
    </div>
  )
}

/** What the member's answer did, said once the request has left the queue (lib/dapp-ext.ts,
 * noteAnswer): a transaction sent ends as on the batch's screen, with its hash (#79). */
function AnswerLine(props: { x: Answered; dev: AdminDeviceRecord }) {
  const { x } = props
  const o = x.outcome
  const wallet = isSoloSafe(x.safe, getAddress(props.dev.owner))
  const it = wallet ? TEXTS.wallet : 'the Safe'
  const who = x.via ? 'dapp' : 'site'
  return (
    <>
      <p class="t-small" data-testid="dapp-answered-origin">
        From <strong>{x.via ?? x.origin}</strong>
      </p>
      {o.kind === 'sent' && (
        <p class={o.relay.callSuccess === false ? 'error' : 'okline'} data-testid="dapp-done" data-kind="sent" data-hash={o.hash} data-tx={o.relay.txHash ?? ''} data-status={o.relay.status}>
          {relayedLine(o.relay, wallet)} {o.relay.txHash && <Explorer base={chainById(x.chain).explorer} tx={o.relay.txHash} />}
        </p>
      )}
      {o.kind === 'proposed' && (
        <p class="okline" data-testid="dapp-done" data-kind="proposed" data-hash={o.hash}>
          {BATCH.proposed(o.nonce, o.slot, o.note)}
        </p>
      )}
      {o.kind === 'signed' && (
        <p class="okline" data-testid="dapp-done" data-kind="signed">
          {TEXTS.signedAs(it)}
        </p>
      )}
      {o.kind === 'batched' && (
        <p class="okline" data-testid="dapp-done" data-kind="batched" data-calls={o.calls}>
          {TEXTS.batched(it, o.calls === 1 ? '1 call' : `${o.calls} calls`)}
        </p>
      )}
      {o.kind === 'rejected' && (
        <p data-testid="dapp-done" data-kind="rejected">
          {TEXTS.rejected}
        </p>
      )}
      <p class="t-muted t-small" data-testid="dapp-site-got">
        {o.kind === 'signed' ? TEXTS.siteGot.signed(who, it) : TEXTS.siteGot[o.kind](who)}
      </p>
    </>
  )
}

/** Once none waits: the last answer, and where to go from it (lib/dapp-ext.ts, answerExit). */
function AnswerScreen(props: { x: Answered; dev: AdminDeviceRecord }) {
  const { x } = props
  const wallet = isSoloSafe(x.safe, getAddress(props.dev.owner))
  const toSafe = answerExit(x) === `#/safe/${x.chain}/${x.safe}`
  const batched = x.outcome.kind === 'batched'
  return (
    <Screen title={TEXTS.answeredTitle[x.outcome.kind]} testid="dapp-answered" data={{ kind: x.outcome.kind }}>
      <Panel>
        <AnswerLine x={x} dev={props.dev} />
        <div class="actions row">
          {batched && (
            <button class="btn btn--primary"
              type="button"
              data-testid="dapp-open-batch"
              onClick={() => {
                leaveAnswer(true)
                go(`/safe/${x.chain}/${x.safe}/batch`)
              }}
            >
              {TEXTS.openBatch}
            </button>
          )}
          <button type="button" class={`btn ${batched ? 'btn--secondary' : 'btn--primary'}`} data-testid="dapp-leave" data-to={toSafe ? 'safe' : 'back'} onClick={() => leaveAnswer()}>
            {!toSafe ? TEXTS.leaveBack : wallet ? TEXTS.leaveWallet : TEXTS.leaveSafe}
          </button>
        </div>
      </Panel>
    </Screen>
  )
}

/** A Safe the site may be connected to, and what connecting to it means for its transactions:
 * this browser sends them alone, or proposes them to the other owners (#78). */
interface Choice {
  safe: Address
  means: 'wallet' | 'alone' | 'shared' | null
  threshold?: number
  owners?: number
}

function Means(props: { c: Choice }) {
  const c = props.c
  if (!c.means || lean()) return null
  return (
    <span class="t-muted t-small" style={{ display: 'block' }} data-testid="dapp-means" data-means={c.means}>
      {c.means === 'wallet' ? TEXTS.meansWallet : c.means === 'alone' ? TEXTS.meansAlone : TEXTS.meansShared(c.threshold!, c.owners!)}
    </span>
  )
}

function ConnectAsk(props: { a: Ask; dev: AdminDeviceRecord }) {
  const app = useApp()
  const owner = getAddress(props.dev.owner)
  const [list, setList] = useState<Choice[] | null>(null)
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
      const all: JoinedSafe[] = on.some((s) => s.solo) ? on : [{ chain: DAPP_CHAIN, safe: own, at: 0, solo: true }, ...on]
      // what connecting to each means: whether this browser's owner signs for it alone
      const ctx = await ctxFor(app.env.db, DAPP_CHAIN).catch(() => null)
      const choices = await Promise.all(
        all.map(async (s): Promise<Choice> => {
          if (isSoloSafe(s.safe, owner)) return { safe: s.safe, means: 'wallet' }
          try {
            const st = await safeState(ctx!, s.safe)
            return { safe: s.safe, means: st.threshold <= 1 ? 'alone' : 'shared', threshold: st.threshold, owners: st.owners.length }
          } catch {
            return { safe: s.safe, means: null }
          }
        }),
      )
      setList(choices)
      // the Safe the member has chosen (the switcher's), if the site's chain has it; each choice says
      // what connecting to it means (#78)
      const c = await currentSafe(app.env.db, joined)
      const chosen = c && c.chain === DAPP_CHAIN ? choices.find((s) => s.safe.toLowerCase() === c.safe.toLowerCase()) : undefined
      setPick((chosen ?? choices[0]).safe)
    })()
  }, [])

  // the member's own wallet is "your wallet" (#76)
  const pickedWallet = !!pick && isSoloSafe(pick, owner)
  const sees = (pickedWallet ? TEXTS.seesWallet : TEXTS.seesSafe)(props.a.via ? 'dapp' : 'site', chainById(DAPP_CHAIN).name)
  const canAsk = props.a.via
    ? 'It can ask for transactions and signatures; each one waits here for you, while Winterlock is open in this browser. Disconnect it on the home screen.'
    : 'It can ask for transactions and signatures; each one waits here for you. Disconnect it on the home screen.'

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
        <p class="t-muted">Reading your Safes…</p>
      ) : (
        <div data-testid="dapp-safes" data-count={list.length}>
          {list.length === 1 ? (
            // one choice: nothing to choose (#79)
            <p data-testid="dapp-safe" data-value={list[0].safe} data-picked={pick === list[0].safe ? 'yes' : undefined}>
              <strong>{list[0].means === 'wallet' ? TEXTS.yourWallet : 'Safe'}</strong> <ShortAddr value={list[0].safe} />
              <Means c={list[0]} />
            </p>
          ) : (
            list.map((s) => (
              <label key={s.safe} class="row-label">
                <input type="radio" name="dapp-safe" data-testid="dapp-safe" data-value={s.safe} data-picked={pick === s.safe ? 'yes' : undefined} checked={pick === s.safe} onChange={() => setPick(s.safe)} />{' '}
                <span>
                  {s.means === 'wallet' ? TEXTS.yourWallet : 'Safe'} <ShortAddr value={s.safe} />
                  <Means c={s} />
                </span>
              </label>
            ))
          )}
        </div>
      )}
      {pickedWallet && ownMade === false ? (
        <p class="t-small" data-testid="dapp-not-made" data-chain={DAPP_CHAIN}>
          {TEXTS.notMade(props.a.via ? 'dapp' : 'site', chainById(DAPP_CHAIN).name)}
        </p>
      ) : (
        <p class="t-muted t-small" data-testid="dapp-sees" data-wallet={pickedWallet ? 'yes' : 'no'}>
          {/* lean: what it sees goes into the tip too */}
          {!lean() && <>{sees} </>}
          <Term tip={lean() ? `${sees} ${canAsk}` : canAsk}>{lean() ? 'What it sees and can ask' : 'What it can ask'}</Term>
        </p>
      )}
      <ErrorLine error={act.error} />
      <ScreenFoot testid="dapp-foot">
        <button class="btn btn--primary" type="button" data-testid="dapp-connect" disabled={!pick || act.busy} onClick={connect}>
          Connect
        </button>
        <button type="button" class="btn btn--secondary" data-testid="dapp-reject" onClick={() => reject(props.a)}>
          Reject
        </button>
      </ScreenFoot>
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
  // a permit's tokens and what the Safe holds of them: whether it is unlimited in practice (#89)
  const reads = usePermitReads(site.chain, site.safe, w.view.typed?.permit)

  async function sign() {
    if (w.check?.refused) return
    const sig = await act.run(async (step) => {
      await begin(a)
      return adminSignMessage(app.env, dev, site.chain, site.safe, w.hash, `${a.origin} ${w.method}`, step)
    })
    if (sig) {
      // the panel says it was signed (#79)
      noteAnswer(a, { kind: 'signed' })
      a.done(sig)
    }
  }

  // the account, short (#81): its whole address on hover
  const account = (
    <p class="t-small" data-testid="dapp-account">
      <ShortAddr value={site.safe} /> on {chainById(site.chain).name}
    </p>
  )
  // what the site asks to sign; `open`: a refused request's, itself in a fold, has no fold of its own
  const message = (open: boolean) => (
    <>
      {w.view.text !== undefined && (
        <pre class="sign-msg__body" data-testid="dapp-message">
          {w.view.text}
        </pre>
      )}
      {w.view.hex && (
        <p data-testid="dapp-message">
          Bytes that aren’t text: <code>{w.view.hex}</code>
        </p>
      )}
      {w.view.typed && (
        <div data-testid="dapp-message">
          <TypedMessage typed={w.view.typed} chain={site.chain} safe={site.safe} wallet={wallet} who={a.via ? 'dapp' : 'site'} reads={reads} open={open} />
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
          <p class="t-small" data-testid="dapp-account">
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
      {/* one line in view, the rest folded; a permit's facts too (#92 point 3, #94 point 3) */}
      <details class="t-small" data-testid="dapp-signature-note">
        <summary class="t-muted">{TEXTS.signature(a.via ? 'dapp' : 'site', wallet)}</summary>
        <div class="fold t-muted">
          {w.view.typed?.permit && <PermitFacts permit={w.view.typed.permit} reads={reads} />}
          <p data-testid="dapp-signature-more">{TEXTS.signatureMore(a.via ? 'dapp' : 'site', wallet)}</p>
        </div>
      </details>
      <ErrorLine error={act.error} />
      <ScreenFoot testid="dapp-foot">{act.busy ? <Progress step={act.step} started={act.started} /> : <MessageButtons a={a} reads={reads} onSign={sign} />}</ScreenFoot>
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
  const decoding = decode(safeTx({ ...call, nonce: 0n }), site.safe, false, suppliesIn(tokens))
  // what the descriptions and selector lists say of its raw calls, each with its call: a description
  // or a guess wins over "can't say" (#76, #78)
  const reads = useReadable(site.chain, site.safe, safeTx({ ...call, nonce: 0n }))
  // "Add to batch", its note above the buttons and its button among them (#79)
  const adding = useAddToBatch(a, [call])
  // the call could go in the batch instead: its quote is for sending it alone (#90)
  const alone = !!adding && !adding.full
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
      if (!v.isOwner) throw new Error(`Your Winterlock signer isn’t a signer of ${site.safe}.`)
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
    if (r.relay?.txHash && (r.relay.status === 'included' || r.relay.status === 'sent')) {
      // the panel says it was sent, with its hash, as the batch's screen does (#79)
      noteAnswer(a, { kind: 'sent', hash: r.hash, nonce: r.nonce, relay: r.relay })
      a.done(r.relay.txHash)
    }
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
    if (r) {
      noteAnswer(a, { kind: 'proposed', hash: r.hash, nonce: r.nonce, slot: r.slot, note: r.note })
      a.done(r.hash)
    }
  }

  const solo = av?.state.threshold === 1
  const it = a.via ? 'dapp' : 'site'
  // the route once the Safe is read: one signature sends it, or its signers confirm it
  useRoute(
    av
      ? askRoute(a, [
          { label: 'Check before you sign', text: 'The relayer quotes its fee first.' },
          { label: solo ? 'Sign and send' : 'Sign and propose' },
          { label: solo ? `The ${it} gets its transaction hash` : 'Signers confirm' },
        ])
      : null,
    [!!av, solo],
  )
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
      <p class="t-small" data-testid="dapp-account">
        <ShortAddr value={site.safe} /> on {chainById(site.chain).name}
      </p>
      <Describe d={decoding.decoded} tokens={tokens} safe={site.safe} reads={reads} wallet={wallet} />
      {/* an approval's warning first, before the button that changes its amount (#80) */}
      <ApprovalWarnings call={call} tokens={tokens} wallet={wallet} />
      <ReadableBlock reads={reads} />
      {!sent && <ApprovalEdit call={call} original={asked} tokens={tokens} disabled={act.busy} who={a.via ? 'dapp' : 'site'} onEdit={edit} />}
      {undescribed(decoding, reads?.names ?? new Map()).filter(notApproval(call, tokens)).map((w) => (
        <p key={w} class="error t-small" data-testid="decode-warning" data-not-decoded={w.endsWith(NOT_DECODED) ? 'yes' : undefined}>
          {w}
        </p>
      ))}
      {/* a raw call's line says its ETH already */}
      {call.value > 0n && decoding.decoded.kind !== 'eth' && decoding.decoded.kind !== 'raw' && (
        <p class="t-small" data-testid="dapp-value">
          With{' '}
          <strong>
            <Amount value={call.value} decimals={18} unit="ETH" round="up" />
          </strong>
          .
        </p>
      )}
      {quoted && (
        <p data-testid="relayer-cost" data-nonce={String(quoted.tx.nonce)} data-debt={!quoted.debt ? 'none' : wallet && created ? 'create' : 'setup'} data-alone={alone ? 'yes' : undefined}>
          <Term
            tip={`${alone ? TEXTS.sentAlone(wallet) : wallet ? 'It' : 'The Safe'} pays the relayer at most ${quoted.most} for sending it${quoted.debt ? `, including ${quoted.debt} for ${wallet && created ? TEXTS.creating : `setting up your Winterlock signer on ${wallet ? 'it' : 'this Safe'}`}` : ''}.`}
          >
            {alone ? 'Fee, sent alone' : 'Fee'}
          </Term>
          : at most <strong {...quoted.mostAttrs}>{quoted.most}</strong>
          {quoted.debt ? (wallet && created ? ', with your wallet’s creation' : ', with the first set-up') : ''}
        </p>
      )}
      {quoted && <TxDetails nonce={quoted.tx.nonce} />}
      {quoted && <BalanceChanges chain={site.chain} safe={site.safe} tx={quoted.tx} relayer wallet={wallet} onState={setEstimated} />}
      {av?.toCreate && !quoted && (
        <p data-testid="create-first">
          <Term tip={`${TEXTS.notYet(chainById(site.chain).name)}${offer?.freeSetups ? '' : ', which pays that back'}, and you sign.`}>Your wallet isn’t on {chainById(site.chain).name} yet</Term>: the relayer creates it first.
        </p>
      )}
      {fails && (
        <p class="error" data-testid="call-fails">
          {TEXTS.fails(wallet, fails)}
        </p>
      )}
      {quoted && !lean() && (
        <p class="t-muted t-small">
          <Term
            tip={
              solo
                ? `This browser signs with a one-time key and hands it to the relayer, which sends it at once; the ${a.via ? 'dapp' : 'site'} gets its transaction hash.`
                : `This browser signs with a one-time key and proposes it at Safe’s Transaction Service; the ${a.via ? 'dapp' : 'site'} gets its SafeTx hash. Nothing moves until enough signers confirm it.`
            }
          >
            How it’s sent
          </Term>
        </p>
      )}
      <ErrorLine error={act.error} />
      {/* a site's transaction always goes through the relayer: quoteCall refuses a chain it
          doesn't serve (lib/admin-flows.ts) */}
      {!act.busy && !sent && <BatchNote s={adding} relayer />}
      {problem && (
        <p class="error" data-testid="hand-in-problem">
          {problem} It is signed with your one-time key for nonce {sent!.nonce}, and this browser keeps it: hand it in again, it isn’t signed again.
        </p>
      )}
      <ScreenFoot testid="dapp-foot">
        {act.busy ? (
          <Progress step={act.step} started={act.started} />
        ) : sent ? (
          <>
            <button class="btn btn--primary" type="button" data-testid="hand-in-again" onClick={handInAgain}>
              Hand it in again
            </button>
            <button type="button" class="btn btn--secondary" data-testid="dapp-give-up" onClick={() => a.fail(new RpcFail(CODE.failed, problem ?? 'not sent'))}>
              Tell the {a.via ? 'dapp' : 'site'} it failed
            </button>
          </>
        ) : (
          <>
            {av?.toCreate && !quoted ? (
              <button class="btn btn--primary" type="button" data-testid="create-safe" disabled={!!av.problem} onClick={create}>
                Create it, then quote
              </button>
            ) : quoted ? (
              <LastKeyGate chain={site.chain} safe={site.safe} nonce={Number(quoted.tx.nonce)} hash={quoted.quote.safeTxHash} label={solo ? 'Hold to sign and send' : 'Hold to sign and propose'} onDone={solo ? signSend : propose}>
              {solo ? (
                <button class="btn btn--primary" type="button" data-testid="sign-send" data-estimate={withoutEstimate(estimated) ? 'none' : undefined} onClick={signSend}>
                  {signLabel('Sign and send', estimated)}
                </button>
              ) : (
                <button class="btn btn--primary" type="button" data-testid="sign-propose" data-estimate={withoutEstimate(estimated) ? 'none' : undefined} onClick={propose}>
                  {signLabel('Sign and propose', estimated)}
                </button>
              )}
              </LastKeyGate>
            ) : (
              <button type="button" class="btn btn--secondary" onClick={prepare}>
                Try again
              </button>
            )}
            <BatchButton s={adding} />
            <button type="button" class="btn btn--secondary" data-testid="dapp-reject" onClick={() => reject(a)}>
              Reject
            </button>
          </>
        )}
      </ScreenFoot>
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
        <p class="t-muted t-small" data-testid="dapp-sites-none">
          {lean() ? <Term tip="A site connects through Winterlock in its list of wallets, and asks here first.">None yet</Term> : 'None. A site connects through Winterlock in its list of wallets, and asks here first.'}
        </p>
      ) : (
        list.map((s) => (
          <p key={s.origin} class="t-small row" data-testid="dapp-site" data-origin={s.origin}>
            <span>
              <strong>{s.origin}</strong>
              <ListedNote site={s.origin} />{' '}
              {props.here && s.chain === props.here.chain && s.safe.toLowerCase() === props.here.safe.toLowerCase() ? (
                `sees ${owner && isSoloSafe(s.safe, owner) ? TEXTS.wallet : 'this Safe'}`
              ) : (
                <>
                  sees {owner && isSoloSafe(s.safe, owner) ? TEXTS.wallet : 'the Safe'} <ShortAddr value={s.safe} />
                </>
              )}
            </span>{' '}
            {props.here && !(s.chain === props.here.chain && s.safe.toLowerCase() === props.here.safe.toLowerCase()) && (
              <button
                type="button"
                class="btn btn--secondary"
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
              class="btn btn--secondary"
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

