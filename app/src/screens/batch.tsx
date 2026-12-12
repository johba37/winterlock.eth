// A Safe's batch of dapp calls (lib/batch.ts): "Add to batch" on a site's request
// (screens/dapp-ask.tsx), a site's wallet_sendCalls, the bar that says a batch waits, and the
// batch's screen, where the member removes calls and signs them as one transaction. Also the bar
// for sites quieted after the member rejected their requests (lib/quiet.ts).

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
import { ctxFor } from '../lib/chain'
import { chainById } from '../lib/chains'
import { CODE, RpcFail } from '../lib/dapp'
import { type Ask, type Site, begin, reject, setAside } from '../lib/dapp-ext'
import type { AdminDeviceRecord, Hex } from '../lib/db'
import { refusePaymentToOwner } from '../lib/flows'
import { QUIET, allowAgain, quietSites, watchQuiet } from '../lib/quiet'
import { chainRefusals, dismissChainRefusal, watchChainRefusals } from '../lib/site-chains'
import { type Call, decode, safeTx } from '../lib/safe'
import { isSoloSafe } from '../lib/solo'
import { Amount, ErrorLine, Explorer, HoldButton, Panel, Progress, Screen, go, useAction } from '../ui'
import { BalanceChanges, signLabel } from './balance-changes'
import { type EstimateState, withoutEstimate } from '../lib/balance-changes'
import { LastKeyGate } from './last-key'
import { Describe, useChainOffer, useTokens } from './safe-shared'

const short = (a: string) => `${a.slice(0, 10)}…${a.slice(-8)}`
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`
const batchPath = (chain: number, safe: Address) => `/safe/${chain}/${safe}/batch`

/** Re-renders when a batch changes. */
function useBatchTick(): number {
  const [n, setN] = useState(0)
  useEffect(() => watchBatches(() => setN((x) => x + 1)), [])
  return n
}

/** The tokens the calls name, for their symbols and decimals. */
function useCallTokens(chain: number, safe: Address, calls: Call[]) {
  const t = useTokens(chain)
  const key = calls.map((c) => `${c.to}${c.data.slice(0, 10)}`).join()
  useEffect(() => {
    for (const c of calls) {
      const d = decode(safeTx({ ...c, nonce: 0n }), safe).decoded
      if (d.kind === 'erc20' || d.kind === 'allowance') t.want(d.token)
    }
  }, [key])
  return t.tokens
}

/** One call as the Safe would make it: decoded, its ETH, its warnings. */
function CallView(props: { call: Call; safe: Address; tokens: Record<string, { symbol: string; decimals: number }> }) {
  const { call, safe } = props
  const d = decode(safeTx({ ...call, nonce: 0n }), safe)
  return (
    <>
      <Describe d={d.decoded} tokens={props.tokens} safe={safe} />
      {call.value > 0n && d.decoded.kind !== 'eth' && (
        <p class="small">
          With{' '}
          <strong>
            <Amount value={call.value} decimals={18} unit="ETH" round="up" />
          </strong>
          .
        </p>
      )}
      {d.warnings.map((w) => (
        <p key={w} class="error small">
          {w}
        </p>
      ))}
    </>
  )
}

const callsOfAsk = (a: Ask): Call[] => (a.want.kind === 'tx' ? [a.want.call] : a.want.kind === 'calls' ? a.want.calls : [])

/** The sentences #76 changed here, in one place (wl-market reads them). `it`: "your wallet" (the
 * member's own) or "this Safe". */
const TEXTS = {
  wallet: 'your wallet',
  /** data-testid="batch-state" */
  holds: (it: string, calls: string) => `The batch for ${it} holds ${calls}, not signed yet.`,
  these: (it: string) => `They go in a batch for ${it}, which you sign as one transaction.`,
  orThis: (it: string) => `Or put it in a batch for ${it}, and sign it later with other calls as one transaction.`,
  /** data-testid="batch-cost" with a debt */
  creating: 'creating your wallet and setting up your owner on it',
  /** data-testid="create-first" */
  notYet: (chain: string) => `Your wallet isn’t on ${chain} yet. First the relayer creates it and sets up your owner on it, at its own cost. Then it quotes this batch`,
}

/**
 * "Add to batch" on a site's request: its calls go in the Safe's batch, and the site waits for the
 * batch. Another site's calls in the batch make it an explicit step, with a warning, held to go on.
 */
export function AddToBatch(props: { a: Ask; primary?: boolean; calls?: Call[] }) {
  const app = useApp()
  const { a } = props
  const site = a.site as Site
  // the calls as the screen shows them: a changed approval amount (screens/approvals.tsx) goes in
  const calls = props.calls ?? callsOfAsk(a)
  const tick = useBatchTick()
  const [b, setB] = useState<OpenBatch | null>(null)
  const act = useAction()
  useEffect(() => {
    openBatch(app.env.db, site.chain, site.safe).then(setB)
  }, [tick])
  if (!b || !calls.length) return null
  const others = otherSites(b, a.origin)
  const full = noRoom(b.items, calls)
  const k = callsOf(b.items).length
  const many = calls.length > 1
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
      setAside(a)
    })
  }

  return (
    <div class="batch-add" data-testid="batch-add-panel" data-count={k}>
      <p class="muted small" data-testid="batch-state">
        {k
          ? TEXTS.holds(it, plural(k, 'call'))
          : many
            ? TEXTS.these(it)
            : TEXTS.orThis(it)}
      </p>
      {full ? (
        <p class={props.primary ? 'error small' : 'muted small'} data-testid="batch-full">
          {full}
        </p>
      ) : others.length ? (
        <>
          <p class="error small" data-testid="batch-other-sites">
            The batch holds calls from {others.join(', ')}. Added to it, {many ? 'these calls go' : 'this call goes'} in one transaction with theirs: all of the calls are made or none,
            and each site gets the same transaction’s hash, so it can see the others’ calls.
          </p>
          <HoldButton label="Hold to add to their batch" testid="batch-add-shared" disabled={act.busy} onDone={add} />
        </>
      ) : (
        <button type="button" class={props.primary ? '' : 'secondary'} data-testid="batch-add" disabled={act.busy} onClick={add}>
          Add to batch
        </button>
      )}
      <ErrorLine error={act.error} />
    </div>
  )
}

/** A site's wallet_sendCalls: its calls, which go in the Safe's batch together. */
export function CallsAsk(props: { a: Ask; dev: AdminDeviceRecord }) {
  const { a, dev } = props
  const site = a.site as Site
  const calls = callsOfAsk(a)
  const tokens = useCallTokens(site.chain, site.safe, calls)
  const wallet = isSoloSafe(site.safe, getAddress(dev.owner))
  return (
    <Panel title={`From ${wallet ? TEXTS.wallet : 'the Safe'}`}>
      <p class="small">
        <code>{site.safe}</code> on {chainById(site.chain).name}
      </p>
      <p data-testid="calls-summary">{calls.length === 1 ? 'One call:' : `${calls.length} calls, made in this order, all or none:`}</p>
      <ol class="calls">
        {calls.map((c, i) => (
          <li key={i} data-testid="ask-call">
            <CallView call={c} safe={site.safe} tokens={tokens} />
          </li>
        ))}
      </ol>
      <p class="muted small">You sign them on the batch’s screen. The {a.via ? 'dapp' : 'site'} gets its answer once the batch is sent.</p>
      <AddToBatch a={a} primary />
      <div class="actions row">
        <button type="button" class="secondary" data-testid="dapp-reject" onClick={() => reject(a)}>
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
  const shown = list.filter((b) => here !== `#${batchPath(b.chain, b.safe)}`.toLowerCase() && here !== '#/dapp')
  if (!shown.length && !quiet.length && !refused.length) return null
  return (
    <div class="batchbars">
      {shown.map((b) => {
        const n = callsOf(b.items).length
        return (
          <a key={`${b.chain}:${b.safe}`} class="batchbar" href={`#${batchPath(b.chain, b.safe)}`} data-testid="batch-bar" data-count={n}>
            Batch for {owner && isSoloSafe(b.safe, owner) ? TEXTS.wallet : `the Safe ${short(b.safe)}`}: {plural(n, 'call')}, not signed yet
          </a>
        )
      })}
      {quiet.map((s) => (
        <p key={s.origin} class="batchbar quiet" data-testid="quiet-bar" data-origin={s.origin}>
          You rejected {QUIET.rejects} requests from {s.origin} within two minutes: its requests are refused without being shown until{' '}
          {new Date(s.until).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}.{' '}
          <button type="button" class="secondary" data-testid="quiet-allow" onClick={() => allowAgain(s.origin)}>
            Allow them again
          </button>
        </p>
      ))}
      {refused.map((r) => (
        <p key={`${r.origin} ${r.chain}`} class="batchbar quiet" data-testid="site-chain-refused" data-origin={r.origin}>
          {r.origin} asked to use {r.chain}, and was refused. {r.why}{' '}
          <button type="button" class="secondary" data-testid="site-chain-ok" onClick={() => dismissChainRefusal(r)}>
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
      if (!v.isOwner) throw new Error(`Your owner isn’t an owner of ${safe}.`)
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
            <p class="okline" data-testid="batch-done" data-hash={out.hash} data-tx={s.relay?.txHash ?? ''}>
              {s.relay?.status === 'included' ? (s.relay.callSuccess === false ? 'The relayer sent it, but the Safe’s call failed: the nonce is used.' : 'The relayer sent it: executed.') : 'The relayer sent it.'}{' '}
              {s.relay?.txHash && <Explorer base={explorer} tx={s.relay.txHash} />}
            </p>
          ) : (
            <p class="okline" data-testid="batch-done" data-hash={out.hash}>
              Proposed at nonce {out.nonce} and signed with your {out.proposed!.slot === 0 ? 'first' : 'second'} one-time key for it.{' '}
              {out.proposed!.note ?? 'The other owners confirm it in Safe’s app or this app.'}
            </p>
          )}
          {!problem && <p class="muted small">Each site that was still waiting got its answer.</p>}
          {act.busy ? (
            <Progress step={act.step} started={act.started} />
          ) : (
            <div class="actions row">
              {problem && (
                <button type="button" data-testid="hand-in-again" onClick={handInAgain}>
                  Hand it in again
                </button>
              )}
              {problem && stillWaiting > 0 && (
                <button type="button" class="secondary" data-testid="batch-give-up" onClick={() => failItems(out.items, new RpcFail(CODE.failed, problem))}>
                  Tell the {stillWaiting === 1 ? 'site' : 'sites'} it failed
                </button>
              )}
              <button type="button" class="secondary" onClick={() => go(back)}>
                {wallet ? 'Back to your wallet' : 'Back to the Safe'}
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
        <p class="muted">Reading the batch…</p>
      </Screen>
    )
  if (!b.items.length)
    return (
      <Screen title={title} back={back} testid="batch">
        <p class="muted" data-testid="batch-empty">
          Nothing is in the batch. A site’s transaction goes here when you choose Add to batch on its request.
        </p>
      </Screen>
    )

  const solo = av?.state.threshold === 1
  const sites = new Set(b.items.map((i) => i.origin))
  let n = 0
  return (
    <Screen title={title} back={back} testid="batch">
      <Panel>
        <p class="small">
          <code>{safe}</code> on {chainById(chain).name}
        </p>
        <p data-testid="batch-summary" data-count={calls.length}>
          {calls.length === 1
            ? 'One call, as an ordinary transaction of the Safe.'
            : `${calls.length} calls, made in this order, all or none: one transaction of the Safe, a delegatecall to Safe’s MultiSendCallOnly, which can only make calls.`}{' '}
          A batch takes at most {MAX_BATCH_CALLS}.
        </p>
        {sites.size > 1 && (
          <p class="error small" data-testid="batch-sites-warning">
            Calls from {sites.size} sites go out as one transaction: all are made or none, and each site gets the same hash and can see the others’ calls.
          </p>
        )}
      </Panel>
      {b.items.map((i) => (
        <Panel key={i.id} testid="batch-item">
          <p class="small" data-origin={i.origin}>
            From <strong data-testid="batch-item-site">{siteName(i)}</strong>
            {i.method === 'wallet_sendCalls' && i.calls.length > 1 ? `, ${i.calls.length} calls asked for together` : ''}
          </p>
          <ol class="calls" start={n + 1}>
            {callsOf([i]).map((c, j) => {
              n++
              return (
                <li key={j} data-testid="batch-call">
                  <CallView call={c} safe={safe} tokens={tokens} />
                </li>
              )
            })}
          </ol>
          {!waiting(i.id) && (
            <p class="muted small" data-testid="batch-not-waiting">
              The {i.via ? 'dapp' : 'site'} no longer waits for an answer: its page was left, or Winterlock’s panel closed since. Its {i.calls.length === 1 ? 'call goes' : 'calls go'} with the
              batch unless you remove {i.calls.length === 1 ? 'it' : 'them'}.
            </p>
          )}
          <button type="button" class="secondary" data-testid="batch-remove" disabled={act.busy} onClick={() => removeFromBatch(app.env.db, chain, safe, i.id)}>
            Remove
          </button>
        </Panel>
      ))}
      <Panel>
        {quoted && (
          <p data-testid="batch-cost" data-nonce={String(quoted.q.tx.nonce)}>
            {wallet ? 'It' : 'The Safe'} pays the relayer at most <strong>{quoted.q.most}</strong> for sending it
            {quoted.q.debt
              ? `, including ${quoted.q.debt} for ${wallet && created ? TEXTS.creating : `setting up your owner on ${wallet ? 'it' : 'this Safe'}`}`
              : ''}
            . Nonce <code>{String(quoted.q.tx.nonce)}</code>.
          </p>
        )}
        {quoted && <BalanceChanges chain={chain} safe={safe} tx={quoted.q.tx} relayer wallet={wallet} onState={setEstimated} />}
        {av?.toCreate && !quoted && (
          <p data-testid="create-first">
            {TEXTS.notYet(chainById(chain).name)}
            {offer?.freeSetups ? '' : ', which pays that back'}, and you sign.
          </p>
        )}
        {quoted && (
          <p class="muted small">
            {solo
              ? 'This browser signs it with a single one-time key and hands it to the relayer, which sends it at once; then each waiting site gets its answer.'
              : 'This browser signs it with a single one-time key and proposes it at Safe’s Transaction Service; then each waiting site gets its answer. Nothing moves until enough owners confirm it.'}
          </p>
        )}
        <ErrorLine error={act.error} />
        {act.busy ? (
          <Progress step={act.step} started={act.started} />
        ) : (
          <div class="actions row">
            {av?.toCreate && !quoted ? (
              <button type="button" data-testid="create-safe" disabled={!!av.problem} onClick={create}>
                Create it, then quote
              </button>
            ) : quoted && quoted.ids === ids ? (
              <LastKeyGate chain={chain} safe={safe} nonce={Number(quoted.q.tx.nonce)} hash={quoted.q.quote.safeTxHash} label={solo ? 'Hold to sign and send' : 'Hold to sign and propose'} onDone={solo ? signSend : propose}>
              {solo ? (
                <button type="button" data-testid="batch-sign-send" data-estimate={withoutEstimate(estimated) ? 'none' : undefined} onClick={signSend}>
                  {signLabel('Sign and send', estimated)}
                </button>
              ) : (
                <button type="button" data-testid="batch-sign-propose" data-estimate={withoutEstimate(estimated) ? 'none' : undefined} onClick={propose}>
                  {signLabel('Sign and propose', estimated)}
                </button>
              )}
              </LastKeyGate>
            ) : (
              <button type="button" class="secondary" data-testid="batch-quote" onClick={() => prepare(b)}>
                Ask for a quote again
              </button>
            )}
            <button
              type="button"
              class="secondary"
              data-testid="batch-discard"
              onClick={async () => {
                await discardBatch(app.env.db, chain, safe)
                go(back)
              }}
            >
              Discard the batch
            </button>
          </div>
        )}
      </Panel>
    </Screen>
  )
}
