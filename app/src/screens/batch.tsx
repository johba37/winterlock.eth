// A Safe's batch of dapp calls (lib/batch.ts): "Add to batch" on a site's request
// (screens/dapp-ask.tsx), a site's wallet_sendCalls, the bar that says a batch waits, and the
// batch's screen, where the member removes calls and signs them as one transaction. Also the bar
// for sites quieted after the member rejected their requests (lib/quiet.ts).

import type { ComponentChildren } from 'preact'
import { useEffect, useRef, useState } from 'preact/hooks'
import { type Address, getAddress } from 'viem'
import { useApp } from '../app'
import { type AdminSafeView, type Quoted, type Sent, adminProposeTx, adminSafeView, adminSendTx, createSolo, handInDirect } from '../lib/admin-flows'
import {
  type BatchItem,
  MAX_BATCH_CALLS,
  type OpenBatch,
  addToBatch,
  answerItems,
  batchCall,
  callsOf,
  closeSigned,
  discardBatch,
  failItems,
  noRoom,
  openBatch,
  openBatches,
  otherSites,
  quoteBatch,
  removeFromBatch,
  siteName,
  waiting,
  watchBatches,
} from '../lib/batch'
import { ctxFor, safeState } from '../lib/chain'
import { chainById } from '../lib/chains'
import { CODE, RpcFail } from '../lib/dapp'
import { type Ask, type Site, asks, begin, lastAnswer, noteAnswer, reject, setAside, watchAsks } from '../lib/dapp-ext'
import type { AdminDeviceRecord, Hex } from '../lib/db'
import { refusePaymentToOwner } from '../lib/flows'
import { QUIET, allowAgain, quietSites, watchQuiet } from '../lib/quiet'
import { chainRefusals, dismissChainRefusal, watchChainRefusals } from '../lib/site-chains'
import { type Call, decode, safeTx, tokensOf } from '../lib/safe'
import { suppliesIn } from '../lib/approvals'
import type { Tokens } from './approvals'
import { isSoloSafe } from '../lib/solo'
import { Amount, Chevron, ErrorLine, Explorer, HoldButton, Panel, Progress, Screen, ScreenFoot, ShortAddr, Term, go, lean, useAction } from '../ui'
import { BalanceChanges, signLabel } from './balance-changes'
import { type EstimateState, withoutEstimate } from '../lib/balance-changes'
import { LastKeyGate } from './last-key'
import { BatchHow, DecodeWarnings, Describe, TEXTS as SHARED, TxDetails, useChainOffer, useTokens } from './safe-shared'
import { ReadableBlock, type Reads, useReadable } from './readable'
import { relayedLine } from './send'

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`
const batchPath = (chain: number, safe: Address) => `/safe/${chain}/${safe}/batch`

/** Re-renders when a batch changes. */
function useBatchTick(): number {
  const [n, setN] = useState(0)
  useEffect(() => watchBatches(() => setN((x) => x + 1)), [])
  return n
}

/** Permit2 names the token in the call data. Read its supply for the same allowance warning
 * here and on a single request, even when only the arguments of a call changed (#89). */
function useCallTokens(chain: number, safe: Address, calls: Call[]) {
  const t = useTokens(chain)
  const key = calls.map((c) => `${c.to}:${c.data}`).join()
  useEffect(() => {
    const tokens = calls.flatMap((c) => tokensOf(decode(safeTx({ ...c, nonce: 0n }), safe).decoded))
    for (const token of new Set(tokens)) t.want(token)
  }, [chain, safe, key])
  return t.tokens
}

/** One call as the Safe would make it: decoded, with its description or a guess at its function
 * (`reads`, the screen's), its ETH, its warnings: "Not decoded" goes where it is described (#78). */
function CallView(props: { call: Call; safe: Address; tokens: Tokens; reads?: Reads | null }) {
  const { call, safe } = props
  // the tokens' supplies, where read: an allowance unlimited in practice is warned of (#89)
  const d = decode(safeTx({ ...call, nonce: 0n }), safe, false, suppliesIn(props.tokens))
  return (
    <>
      <Describe d={d.decoded} tokens={props.tokens} safe={safe} reads={props.reads} />
      {/* a raw call's line says its ETH already */}
      {call.value > 0n && d.decoded.kind !== 'eth' && d.decoded.kind !== 'raw' && (
        <p class="t-small">
          With{' '}
          <strong>
            <Amount value={call.value} decimals={18} unit="ETH" round="up" />
          </strong>
          .
        </p>
      )}
      <DecodeWarnings d={d} reads={props.reads} />
    </>
  )
}

const callsOfAsk = (a: Ask): Call[] => (a.want.kind === 'tx' ? [a.want.call] : a.want.kind === 'calls' ? a.want.calls : [])

/** The sentences #76 and #79 changed here, in one place (wl-market reads them). `it`: "your wallet"
 * (the member's own) or "this Safe"; `calls`: "1 call", "3 calls". */
export const TEXTS = {
  wallet: 'your wallet',
  /** data-testid="batch-state", what "Add to batch" does: one call, or a site's calls asked together;
   * with the batch empty, or holding calls already (data-count) */
  /** `fee`: the Safe's transactions go through the relayer, which takes one fee for the batch */
  orThis: (it: string, fee: boolean) => `Or put it in a batch for ${it}, and sign it later with other calls as one transaction${fee ? ', with one fee for all of them' : ''}.`,
  orThisHolds: (it: string, calls: string, fee: boolean) =>
    `Or add it to the batch for ${it}, which holds ${calls} not signed yet, and sign them later as one transaction${fee ? ', with one fee for all of them' : ''}.`,
  these: (it: string) => `They go in a batch for ${it}, which you sign on the batch’s screen as one transaction.`,
  /** a site's calls of one call, where "Add to batch" is the only way: no "Or" (data-testid="batch-state" data-only="yes") */
  itGoes: (it: string) => `It goes in a batch for ${it}, which you sign on the batch’s screen as one transaction.`,
  itGoesHolds: (it: string, calls: string) => `It goes in the batch for ${it}, which holds ${calls} not signed yet: you sign them all on the batch’s screen as one transaction.`,
  theseHolds: (it: string, calls: string) => `They go in the batch for ${it}, which holds ${calls} not signed yet: you sign them all on the batch’s screen as one transaction.`,
  /** the fold under that sentence on a site's calls (data-testid="batch-more", #87) */
  more: 'What happens next',
  /** a site's calls (data-testid="calls-summary"): one, or more (safe-shared.tsx's allOrNone) */
  oneCall: 'One call:',
  /** in that fold (data-testid="calls-site-waits") */
  siteWaits: (who: string) => `The ${who} gets its answer once the batch is sent.`,
  /** in that fold: a site's calls, estimated without the relayer's fee (data-testid="calls-fee-later") */
  feeLater: 'The relayer’s fee is quoted on the batch’s screen, with the whole batch.',
  /** a site's calls for the member's wallet before it is created (data-testid="calls-estimate-later") */
  estimateLater: (chain: string) => `Your wallet isn’t on ${chain} yet: what the batch moves is estimated on the batch’s screen, once the relayer has created your wallet.`,
  /** the batch's screen (data-testid="batch-summary"): how many calls, a term whose tip is `most`,
   * then how they go: one call, or more (safe-shared.tsx's inOrder) */
  count: (n: number) => (n === 1 ? 'One call' : `${n} calls`),
  oneOrdinary: (it: string) => `as an ordinary transaction of ${it}.`,
  most: (n: number) => `A batch takes at most ${n}.`,
  /** calls from more than one site (data-testid="batch-sites-warning"): on the screen, and its tip */
  sites: (n: number) => `Calls from ${n} sites go out as one transaction:`,
  sitesSee: 'each site can see the others’ calls',
  sitesTip: 'All of them are made or none, and each site gets the same transaction’s hash, so it can see the others’ calls.',
  /** a request whose site no longer waits (data-testid="batch-not-waiting"): on the screen, and its tip */
  notWaiting: (who: string) => `The ${who} no longer waits`,
  notWaitingTip: 'It no longer waits for an answer: its page was left, or Winterlock’s panel closed since.',
  goesUnless: (one: boolean) => (one ? ': its call goes with the batch unless you remove it.' : ': its calls go with the batch unless you remove them.'),
  /** the batch empty (data-testid="batch-empty") */
  empty: 'Nothing is in the batch: “Add to batch” on a site’s request puts its transaction here.',
  /** how the batch is sent, in a tip: by the relayer at once (one signature), or proposed */
  sentSolo: 'This browser signs it with a single one-time key and hands it to the relayer, which sends it at once; then each waiting site gets its answer.',
  sentTeam: 'This browser signs it with a single one-time key and proposes it at Safe’s Transaction Service; then each waiting site gets its answer. Nothing moves until enough signers confirm it.',
  /** a request of several calls (data-testid="batch-together") */
  together: (n: number) => `${n} calls asked for together.`,
  /** a request's small button (data-testid="batch-remove") */
  remove: 'Remove',
  /** the batch's small button, in its summary (data-testid="batch-discard") */
  discard: 'Discard the batch',
  /** the way to the wallet or the Safe once the batch is sent, and from a site's answer
   * (screens/dapp-ask.tsx): the same words for the same move (#90) */
  toWallet: 'Go to your wallet',
  toSafe: 'Go to the Safe',
  /** data-testid="batch-cost" with a debt */
  creating: 'creating your wallet and setting up your Winterlock signer on it',
  /** data-testid="create-first" */
  notYet: (chain: string) => `Your wallet isn’t on ${chain} yet. First the relayer creates it and sets up your Winterlock signer on it, at its own cost. Then it quotes this batch`,
  /** a proposal's line (data-testid="batch-done", and the site's answer in screens/dapp-ask.tsx) */
  proposed: (nonce: number, slot: number, note?: string) =>
    `Proposed at nonce ${nonce} and signed with your ${slot === 0 ? 'first' : 'second'} one-time key for it. ${note ?? 'The other signers confirm it in Safe’s app or this app.'}`,
}

/** "Add to batch" on a site's request, as it stands for the batch of the request's Safe: the screen
 * shows its note (BatchNote) above its buttons and its button among them (BatchButton, #79). The
 * calls go in the Safe's batch, and the site waits for the batch. Another site's calls in the batch
 * make it an explicit step, with a warning, held to go on. `calls`: the calls as the screen shows
 * them (a changed approval amount, screens/approvals.tsx, goes in). */
export function useAddToBatch(a: Ask, calls: Call[]) {
  const app = useApp()
  const site = a.site as Site
  const tick = useBatchTick()
  const [b, setB] = useState<OpenBatch | null>(null)
  const act = useAction()
  useEffect(() => {
    openBatch(app.env.db, site.chain, site.safe).then(setB)
  }, [tick])
  if (!b || !calls.length) return null
  // the member's own wallet is "your wallet" (#76)
  const it = app.adminDevice && isSoloSafe(site.safe, getAddress(app.adminDevice.owner)) ? TEXTS.wallet : 'this Safe'

  async function add() {
    await act.run(async () => {
      const why = noRoom((await openBatch(app.env.db, site.chain, site.safe)).items, calls)
      if (why) throw new Error(why)
      // from here the request finishes even if its page or dapp goes (a dapp through WalletConnect
      // isn't asked again after a reload)
      await begin(a)
      await addToBatch(
        app.env.db,
        site.chain,
        site.safe,
        {
          origin: a.origin,
          ...(a.via ? { via: a.via.name } : {}),
          method: a.want.kind === 'calls' ? 'wallet_sendCalls' : 'eth_sendTransaction',
          ...(a.want.kind === 'calls' && a.want.id !== undefined ? { appId: a.want.id } : {}),
          calls: calls.map((c) => ({ to: c.to, value: c.value.toString(), data: c.data })),
        },
        { tabId: a.tabId, done: a.done, fail: a.fail },
      )
      // the panel says it went in the batch (lib/dapp-ext.ts, #79)
      noteAnswer(a, { kind: 'batched', calls: callsOf((await openBatch(app.env.db, site.chain, site.safe)).items).length })
      setAside(a)
    })
  }

  return { b, calls, it, others: otherSites(b, a.origin), full: noRoom(b.items, calls), k: callsOf(b.items).length, act, add }
}

type AddState = NonNullable<ReturnType<typeof useAddToBatch>>

/** What "Add to batch" does, above the request's buttons: kept once the batch holds calls (#79).
 * `more`: the rest, folded under its one sentence (#87). `only`: it is the request's only way, a
 * site's calls, not one way among others. `relayer`: the Safe's transactions go through the
 * relayer, so the batch pays one fee where the calls alone would pay one each. */
export function BatchNote(props: { s: AddState | null; primary?: boolean; more?: ComponentChildren; only?: boolean; relayer?: boolean }) {
  const s = props.s
  if (!s) return null
  const many = s.calls.length > 1
  const holds = plural(s.k, 'call')
  return (
    <div class="batch-add" data-testid="batch-add-panel" data-count={s.k}>
      {/* lean: a single call's batch is the foot's Add to batch alone */}
      {(many || !lean()) && (
        <p class="t-muted t-small" data-testid="batch-state" data-only={props.only ? 'yes' : undefined} data-fee={props.relayer ? 'one' : undefined}>
          <Term
            tip={
              many
                ? s.k
                  ? TEXTS.theseHolds(s.it, holds)
                  : TEXTS.these(s.it)
                : props.only
                  ? s.k
                    ? TEXTS.itGoesHolds(s.it, holds)
                    : TEXTS.itGoes(s.it)
                  : s.k
                    ? TEXTS.orThisHolds(s.it, holds, !!props.relayer)
                    : TEXTS.orThis(s.it, !!props.relayer)
            }
          >
            {many ? 'They go in a batch' : props.only ? 'It goes in a batch' : 'Or add it to a batch'}
          </Term>
          {s.k ? `, with ${holds} in it` : ''}
        </p>
      )}
      {props.more && (
        <details class="t-small" data-testid="batch-more">
          <summary class="t-muted">{TEXTS.more}</summary>
          {props.more}
        </details>
      )}
      {s.full ? (
        <p class={props.primary ? 'error t-small' : 't-muted t-small'} data-testid="batch-full">
          {s.full}
        </p>
      ) : (
        s.others.length > 0 && (
          <p class="error t-small" data-testid="batch-other-sites">
            The batch holds calls from {s.others.join(', ')}. Added to it, {many ? 'these calls go' : 'this call goes'} in one transaction with theirs: all of the calls are made or none,
            and each site gets the same transaction’s hash, so it can see the others’ calls.
          </p>
        )
      )}
      <ErrorLine error={s.act.error} />
    </div>
  )
}

/** "Add to batch" among the request's buttons; held when the batch holds another site's calls. */
export function BatchButton(props: { s: AddState | null; primary?: boolean }) {
  const s = props.s
  if (!s || s.full) return null
  if (s.others.length) return <HoldButton label="Hold to add to their batch" testid="batch-add-shared" disabled={s.act.busy} onDone={s.add} />
  return (
    <button type="button" class={props.primary ? 'btn btn--primary' : 'btn btn--secondary'} data-testid="batch-add" disabled={s.act.busy} onClick={s.add}>
      Add to batch
    </button>
  )
}

/** A site's wallet_sendCalls: its calls, with their descriptions and what they would move, which go
 * in the Safe's batch together (#78). */
export function CallsAsk(props: { a: Ask; dev: AdminDeviceRecord }) {
  const app = useApp()
  const { a, dev } = props
  const site = a.site as Site
  const calls = callsOfAsk(a)
  const tokens = useCallTokens(site.chain, site.safe, calls)
  const wallet = isSoloSafe(site.safe, getAddress(dev.owner))
  const batch = batchCall(calls)
  const reads = useReadable(site.chain, site.safe, safeTx({ ...batch, nonce: 0n }))
  const adding = useAddToBatch(a, calls)
  // the Safe's nonce, to run the calls at (screens/balance-changes.tsx); null: no Safe there yet
  const [nonce, setNonce] = useState<bigint | null | undefined>(undefined)
  useEffect(() => {
    let live = true
    ;(async () => {
      const ctx = await ctxFor(app.env.db, site.chain)
      const code = await ctx.client.getCode({ address: site.safe })
      const n = !code || code === '0x' ? null : BigInt((await safeState(ctx, site.safe)).nonce)
      if (live) setNonce(n)
    })().catch(() => live && setNonce(undefined))
    return () => {
      live = false
    }
  }, [])
  return (
    <Panel title={`From ${wallet ? TEXTS.wallet : 'the Safe'}`}>
      <p class="t-small" data-testid="dapp-account">
        <ShortAddr value={site.safe} /> on {chainById(site.chain).name}
      </p>
      <p data-testid="calls-summary">{calls.length === 1 ? TEXTS.oneCall : SHARED.allOrNone(calls.length)}</p>
      {calls.length > 1 && <BatchHow wallet={wallet} />}
      <ol class="calls">
        {calls.map((c, i) => (
          <li key={i} data-testid="ask-call">
            <CallView call={c} safe={site.safe} tokens={tokens} reads={reads} />
          </li>
        ))}
      </ol>
      <ReadableBlock reads={reads} />
      {typeof nonce === 'bigint' && <BalanceChanges chain={site.chain} safe={site.safe} tx={safeTx({ ...batch, nonce })} wallet={wallet} />}
      {nonce === null && (
        <p class="t-muted t-small" data-testid="calls-estimate-later">
          {TEXTS.estimateLater(chainById(site.chain).name)}
        </p>
      )}
      {/* one sentence before the button, the rest folded (#87) */}
      <BatchNote
        s={adding}
        primary
        only
        more={
          <>
            {typeof nonce === 'bigint' && (
              <p class="t-muted" data-testid="calls-fee-later">
                {TEXTS.feeLater}
              </p>
            )}
            <p class="t-muted" data-testid="calls-site-waits">
              {TEXTS.siteWaits(a.via ? 'dapp' : 'site')}
            </p>
          </>
        }
      />
      <div class="actions row">
        <BatchButton s={adding} primary />
        <button type="button" class="btn btn--secondary" data-testid="dapp-reject" onClick={() => reject(a)}>
          Reject
        </button>
      </div>
    </Panel>
  )
}

/** On every screen: the batches waiting to be signed, the sites quieted now, and the sites refused
 * an L2 (lib/site-chains.ts). */
export function BatchBar() {
  const app = useApp()
  const tick = useBatchTick()
  const [q, setQ] = useState(0)
  const [list, setList] = useState<OpenBatch[]>([])
  useEffect(() => watchQuiet(() => setQ((x) => x + 1)), [])
  useEffect(() => watchAsks(() => setQ((x) => x + 1)), [])
  useEffect(() => watchChainRefusals(() => setQ((x) => x + 1)), [])
  const refused = chainRefusals()
  useEffect(() => {
    openBatches(app.env.db).then(setList, () => setList([]))
  }, [tick])
  const quiet = quietSites()
  // the bar goes when the first quiet period ends
  useEffect(() => {
    if (!quiet.length) return
    const t = setTimeout(() => setQ((x) => x + 1), Math.max(1000, quiet[0].until - Date.now() + 500))
    return () => clearTimeout(t)
  }, [q, quiet.length])
  const owner = app.adminDevice ? getAddress(app.adminDevice.owner) : null
  const here = location.hash.toLowerCase()
  // a request's screen says what its batch holds, and an answer's screen opens it (#79)
  const asking = here === '#/dapp' && (asks().length > 0 || !!lastAnswer())
  const shown = list.filter((b) => here !== `#${batchPath(b.chain, b.safe)}`.toLowerCase() && !asking)
  if (!shown.length && !quiet.length && !refused.length) return null
  return (
    <div class="alerts">
      {shown.map((b) => {
        const n = callsOf(b.items).length
        return (
          <a key={`${b.chain}:${b.safe}`} class="screen-bar__alert" href={`#${batchPath(b.chain, b.safe)}`} data-testid="batch-bar" data-count={n}>
            <span>
              Batch for {owner && isSoloSafe(b.safe, owner) ? TEXTS.wallet : <>the Safe <ShortAddr value={b.safe} /></>}: {plural(n, 'call')}, not signed yet
            </span>
            <Chevron class="screen-bar__icon" />
          </a>
        )
      })}
      {quiet.map((s) => (
        <p key={s.origin} class="note note--pending t-small" data-testid="quiet-bar" data-origin={s.origin}>
          You rejected {QUIET.rejects} requests from {s.origin} within two minutes: its requests are refused without being shown until{' '}
          {new Date(s.until).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}.{' '}
          <button type="button" class="btn btn--secondary" data-testid="quiet-allow" onClick={() => allowAgain(s.origin)}>
            Allow them again
          </button>
        </p>
      ))}
      {refused.map((r) => (
        <p key={`${r.origin} ${r.chain}`} class="note note--pending t-small" data-testid="site-chain-refused" data-origin={r.origin}>
          {r.origin} asked to use {r.chain}, and was refused. {r.why}{' '}
          <button type="button" class="btn btn--secondary" data-testid="site-chain-ok" onClick={() => dismissChainRefusal(r)}>
            OK
          </button>
        </p>
      ))}
    </div>
  )
}

/** What signing gave: the items it took, and the relayer's send (1-of-1) or the proposal. */
interface Out {
  items: BatchItem[]
  hash: Hex
  nonce: number
  sent?: Sent
  proposed?: { slot: number; note?: string }
}

/** The relayer has sent a 1-of-1 Safe's transaction: the sites get its hash. */
function answerIfSent(items: BatchItem[], s: Sent) {
  if (s.relay?.txHash && (s.relay.status === 'included' || s.relay.status === 'sent')) answerItems(items, s.relay.txHash, s.hash)
}

/** The Safe's batch: its calls, each with the site that asked; removed one site's request at a
 * time; signed once, through the relayer's quote. */
export function BatchScreen(props: { chain: number; safe: Address }) {
  const app = useApp()
  const dev = app.adminDevice!
  const chain = props.chain
  const offer = useChainOffer(chain)
  const safe = getAddress(props.safe)
  const owner = getAddress(dev.owner)
  const wallet = isSoloSafe(safe, owner)
  const tick = useBatchTick()
  const [b, setB] = useState<OpenBatch | null>(null)
  const [av, setAv] = useState<AdminSafeView | null>(null)
  // the quote, for the items it was asked for
  const [quoted, setQuoted] = useState<{ ids: string; q: Quoted } | null>(null)
  // where the estimate of its balance changes stands: the button says when there is none
  const [estimated, setEstimated] = useState<EstimateState>('running')
  const [created, setCreated] = useState(false)
  const [out, setOut] = useState<Out | null>(null)
  // while signing, calls another screen adds meanwhile wait for the next quote
  const signing = useRef(false)
  const act = useAction()
  const calls = b ? callsOf(b.items) : []
  const tokens = useCallTokens(chain, safe, calls)
  const ids = b ? b.items.map((i) => i.id).join(',') : null
  // what the descriptions say of the calls, each with its call (#78)
  const reads = useReadable(chain, safe, calls.length ? safeTx({ ...batchCall(calls), nonce: 0n }) : undefined)

  useEffect(() => {
    openBatch(app.env.db, chain, safe).then(setB)
  }, [tick])
  // asked again for the calls as they are now
  useEffect(() => {
    if (signing.current) return
    if (b && b.items.length && !out) prepare(b)
    else setQuoted(null)
  }, [ids])

  async function prepare(now: OpenBatch) {
    setQuoted(null)
    const these = now.items.map((i) => i.id).join(',')
    await act.run(async (step) => {
      step('Reading the Safe')
      const v = await adminSafeView(app.env, dev, chain, safe)
      setAv(v)
      if (!v.isOwner) throw new Error(`Your Winterlock signer isn’t a signer of ${safe}.`)
      if (v.problem) throw new Error(v.problem)
      const ctx = await ctxFor(app.env.db, chain)
      const c = batchCall(callsOf(now.items))
      await refusePaymentToOwner(app.env, ctx, safe, safeTx({ ...c, nonce: 0n }), owner)
      if (v.toCreate) return
      step('Asking the relayer for its quote')
      setQuoted({ ids: these, q: await quoteBatch(app.env, chain, safe, callsOf(now.items)) })
    })
  }

  async function create() {
    const these = b!.items.map((i) => i.id).join(',')
    const q = await act.run(async (step, signal) => {
      await createSolo(app.env, dev, chain, safe, step, signal)
      step('Asking the relayer for its quote')
      return quoteBatch(app.env, chain, safe, callsOf(b!.items))
    })
    if (q) {
      setCreated(true)
      setAv(await adminSafeView(app.env, dev, chain, safe))
      setQuoted({ ids: these, q })
    }
  }

  /** The items the quote is for, as the batch holds them now; refused if the batch changed. */
  async function quotedItems(): Promise<BatchItem[]> {
    const now = await openBatch(app.env.db, chain, safe)
    if (!quoted || now.items.map((i) => i.id).join(',') !== quoted.ids) throw new Error('The batch changed after the quote: ask for a new one.')
    return now.items
  }

  async function signSend() {
    signing.current = true
    const r = await act.run(async (step, signal) => {
      const items = await quotedItems()
      const sent = await adminSendTx(app.env, dev, chain, safe, quoted!.q.tx, step, signal)
      // signed: these calls are never signed again
      await closeSigned(app.env.db, chain, safe, items, { hash: sent.hash, nonce: sent.nonce, direct: true })
      answerIfSent(items, sent)
      return { items, hash: sent.hash, nonce: sent.nonce, sent }
    })
    signing.current = false
    if (r) setOut(r)
  }

  async function propose() {
    signing.current = true
    const r = await act.run(async (step) => {
      const items = await quotedItems()
      const p = await adminProposeTx(app.env, dev, chain, safe, quoted!.q.tx, step)
      await closeSigned(app.env.db, chain, safe, items, { hash: p.hash, nonce: p.nonce, direct: false })
      answerItems(items, p.hash, p.hash)
      return { items, hash: p.hash, nonce: p.nonce, proposed: { slot: p.slot, note: p.note } }
    })
    signing.current = false
    if (r) setOut(r)
  }

  async function handInAgain() {
    const v = await act.run((step, signal) => handInDirect(app.env, out!.hash, step, signal))
    if (v) {
      const sent = { ...out!.sent!, relay: v, handInError: undefined }
      answerIfSent(out!.items, sent)
      setOut({ ...out!, sent })
    }
  }

  const back = `/safe/${chain}/${safe}`
  const explorer = chainById(chain).explorer
  const title = `Batch for ${wallet ? TEXTS.wallet : 'the Safe'}`

  if (out) {
    const s = out.sent
    const problem = s
      ? s.handInError
        ? `The relayer didn’t take it: ${s.handInError}`
        : s.relay?.status === 'refused'
          ? `The relayer refused it: ${s.relay.reason ?? 'no reason given'}.`
          : !s.relay?.txHash
            ? 'The relayer hasn’t sent it yet.'
            : null
      : null
    const stillWaiting = out.items.filter((i) => waiting(i.id)).length
    return (
      <Screen title={title} back={back} testid="batch">
        <Panel>
          <ErrorLine error={act.error} />
          {problem ? (
            <p class="error" data-testid="hand-in-problem">
              {problem} It is signed with your one-time key for nonce {out.nonce}, and this browser keeps it: hand it in again, it isn’t signed again.
            </p>
          ) : s ? (
            // the same words as a site's transaction sent from its request (screens/dapp-ask.tsx, #79)
            <p class={s.relay?.callSuccess === false ? 'error' : 'okline'} data-testid="batch-done" data-hash={out.hash} data-tx={s.relay?.txHash ?? ''} data-status={s.relay?.status}>
              {relayedLine(s.relay, wallet)} {s.relay?.txHash && <Explorer base={explorer} tx={s.relay.txHash} />}
            </p>
          ) : (
            <p class="okline" data-testid="batch-done" data-hash={out.hash}>
              {TEXTS.proposed(out.nonce, out.proposed!.slot, out.proposed!.note)}
            </p>
          )}
          {!problem && <p class="t-muted t-small">Each site that was still waiting got its answer.</p>}
          {act.busy ? (
            <Progress step={act.step} started={act.started} />
          ) : (
            <div class="actions row">
              {problem && (
                <button class="btn btn--primary" type="button" data-testid="hand-in-again" onClick={handInAgain}>
                  Hand it in again
                </button>
              )}
              {problem && stillWaiting > 0 && (
                <button type="button" class="btn btn--secondary" data-testid="batch-give-up" onClick={() => failItems(out.items, new RpcFail(CODE.failed, problem))}>
                  Tell the {stillWaiting === 1 ? 'site' : 'sites'} it failed
                </button>
              )}
              <button type="button" class="btn btn--secondary" data-testid="batch-leave" onClick={() => go(back)}>
                {wallet ? TEXTS.toWallet : TEXTS.toSafe}
              </button>
            </div>
          )}
        </Panel>
      </Screen>
    )
  }

  if (!b)
    return (
      <Screen title={title} back={back} testid="batch">
        <p class="t-muted">Reading the batch…</p>
      </Screen>
    )
  if (!b.items.length)
    return (
      <Screen title={title} back={back} testid="batch">
        <p class="t-muted" data-testid="batch-empty">
          {TEXTS.empty}
        </p>
      </Screen>
    )

  const solo = av?.state.threshold === 1
  // the requests by site, in the order the sites first come; each call keeps its place in the batch
  const bySite = new Map<string, { item: BatchItem; first: number }[]>()
  let n = 0
  for (const item of b.items) {
    bySite.set(item.origin, [...(bySite.get(item.origin) ?? []), { item, first: n + 1 }])
    n += item.calls.length
  }
  return (
    <Screen title={title} back={back} testid="batch">
      <Panel>
        <p class="t-small" data-testid="batch-account">
          <ShortAddr value={safe} /> on {chainById(chain).name}
        </p>
        <p data-testid="batch-summary" data-count={calls.length}>
          <Term tip={TEXTS.most(MAX_BATCH_CALLS)}>{TEXTS.count(calls.length)}</Term>, {calls.length === 1 ? TEXTS.oneOrdinary(wallet ? TEXTS.wallet : 'the Safe') : SHARED.inOrder}
        </p>
        {calls.length > 1 && <BatchHow wallet={wallet} />}
        <button
          type="button"
          class="btn btn--quiet t-small"
          data-testid="batch-discard"
          disabled={act.busy}
          onClick={async () => {
            await discardBatch(app.env.db, chain, safe)
            go(back)
          }}
        >
          {TEXTS.discard}
        </button>
        {bySite.size > 1 && (
          <p class="error t-small" data-testid="batch-sites-warning">
            {TEXTS.sites(bySite.size)} <Term tip={TEXTS.sitesTip}>{TEXTS.sitesSee}</Term>.
          </p>
        )}
      </Panel>
      {[...bySite.entries()].map(([origin, list]) => (
        <Panel key={origin} testid="batch-site">
          <p class="t-small" data-origin={origin}>
            From <strong data-testid="batch-site-name">{siteName(list[0].item)}</strong>
          </p>
          {list.map(({ item: i, first }) => (
            <div key={i.id} class="batch-item" data-testid="batch-item" data-origin={i.origin}>
              <ol class="calls">
                {callsOf([i]).map((c, j) => (
                  <li key={j} value={first + j} data-testid="batch-call">
                    <CallView call={c} safe={safe} tokens={tokens} reads={reads} />
                  </li>
                ))}
              </ol>
              {i.method === 'wallet_sendCalls' && i.calls.length > 1 && (
                <p class="t-muted t-small" data-testid="batch-together">
                  {TEXTS.together(i.calls.length)}
                </p>
              )}
              {!waiting(i.id) && (
                <p class="t-muted t-small" data-testid="batch-not-waiting">
                  <Term tip={TEXTS.notWaitingTip}>{TEXTS.notWaiting(i.via ? 'dapp' : 'site')}</Term>
                  {TEXTS.goesUnless(i.calls.length === 1)}
                </p>
              )}
              <button type="button" class="btn btn--quiet t-small" data-testid="batch-remove" disabled={act.busy} onClick={() => removeFromBatch(app.env.db, chain, safe, i.id)}>
                {TEXTS.remove}
              </button>
            </div>
          ))}
        </Panel>
      ))}
      <ReadableBlock reads={reads} />
      {(quoted || av?.toCreate) && (
        <Panel>
          {quoted && <BalanceChanges chain={chain} safe={safe} tx={quoted.q.tx} relayer wallet={wallet} onState={setEstimated} />}
          {av?.toCreate && !quoted && (
            <p data-testid="create-first">
              <Term tip={`${TEXTS.notYet(chainById(chain).name)}${offer?.freeSetups ? '' : ', which pays that back'}, and you sign.`}>Your wallet isn’t on {chainById(chain).name} yet</Term>: the relayer creates
              it first.
            </p>
          )}
          {quoted && (
            <p class="t-muted t-small">
              <Term tip={solo ? TEXTS.sentSolo : TEXTS.sentTeam}>How it’s sent</Term>
            </p>
          )}
          {quoted && <TxDetails nonce={quoted.q.tx.nonce} />}
        </Panel>
      )}
      {/* the cost and the button stay in view at the foot while the calls scroll, and sit in their
          place at the end (#90) */}
      <ScreenFoot testid="batch-foot">
        {quoted && (
          <p data-testid="batch-cost" data-nonce={String(quoted.q.tx.nonce)}>
            <Term
              tip={`${wallet ? 'It' : 'The Safe'} pays the relayer at most ${quoted.q.most} for sending it${
                quoted.q.debt ? `, including ${quoted.q.debt} for ${wallet && created ? TEXTS.creating : `setting up your Winterlock signer on ${wallet ? 'it' : 'this Safe'}`}` : ''
              }.`}
            >
              Fee
            </Term>
            : at most <strong {...quoted.q.mostAttrs}>{quoted.q.most}</strong>
            {quoted.q.debt ? (wallet && created ? ', with your wallet’s creation' : ', with the first set-up') : ''}
          </p>
        )}
        <ErrorLine error={act.error} />
        {act.busy ? (
          <Progress step={act.step} started={act.started} />
        ) : av?.toCreate && !quoted ? (
          <button class="btn btn--primary" type="button" data-testid="create-safe" disabled={!!av.problem} onClick={create}>
            Create it, then quote
          </button>
        ) : quoted && quoted.ids === ids ? (
          <LastKeyGate chain={chain} safe={safe} nonce={Number(quoted.q.tx.nonce)} hash={quoted.q.quote.safeTxHash} label={solo ? 'Hold to sign and send' : 'Hold to sign and propose'} onDone={solo ? signSend : propose}>
            {solo ? (
              <button class="btn btn--primary" type="button" data-testid="batch-sign-send" data-estimate={withoutEstimate(estimated) ? 'none' : undefined} onClick={signSend}>
                {signLabel('Sign and send', estimated)}
              </button>
            ) : (
              <button class="btn btn--primary" type="button" data-testid="batch-sign-propose" data-estimate={withoutEstimate(estimated) ? 'none' : undefined} onClick={propose}>
                {signLabel('Sign and propose', estimated)}
              </button>
            )}
          </LastKeyGate>
        ) : (
          <button type="button" class="btn btn--secondary" data-testid="batch-quote" onClick={() => prepare(b)}>
            Ask for a quote again
          </button>
        )}
      </ScreenFoot>
    </Screen>
  )
}
