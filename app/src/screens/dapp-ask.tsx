// What sites ask of the member, in the extension's side panel (lib/dapp-ext.ts): connecting, a
// transaction, a message. The first waiting request is shown; the panel comes here when one
// arrives and goes back once none is left. Plus the list of connected sites, on the home. A dapp
// through WalletConnect (lib/walletconnect.ts) asks the same way; its name and URL are its own word.

import { useEffect, useState } from 'preact/hooks'
import { type Address, formatUnits, getAddress } from 'viem'
import { useApp } from '../app'
import { type AdminSafeView, type Quoted, type Sent, adminProposeTx, adminSafeView, adminSendTx, adminSignMessage, createSolo, handInDirect, quoteCall } from '../lib/admin-flows'
import { type JoinedSafe, addSafe, joinedSafes } from '../lib/admin-join'
import { ctxFor, safeCallFails } from '../lib/chain'
import { chainById } from '../lib/chains'
import { CODE, RpcFail } from '../lib/dapp'
import { currentSafe } from '../lib/current'
import { type Ask, DAPP_CHAIN, type Site, asks, begin, connectSite, disconnect, moveSite, reject, sites, watchAsks } from '../lib/dapp-ext'
import type { AdminDeviceRecord } from '../lib/db'
import { ext } from '../lib/extension'
import { refusePaymentToOwner } from '../lib/flows'
import { type Call, decode, safeTx, tokensOf } from '../lib/safe'
import { refuseTakeover } from '../lib/takeover'
import { isSoloSafe, soloSafe } from '../lib/solo'
import { Chevron, ErrorLine, Panel, Progress, type RouteSpec, Screen, ScreenFoot, type Stop, routeAt, useAction, useRoute } from '../ui'
import { ApprovalEdit, PermitView } from './approvals'
import { BalanceChanges } from './balance-changes'
import { LastKeyGate } from './last-key'
import { MessageButtons, MessageNotes } from './message-guards'
import { Readable } from './readable'
import { Describe, useChainOffer, useTokens } from './safe'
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
  return isSoloSafe(safe, owner) ? 'your Winterlock Wallet' : 'the Safe'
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

/** A bar on every other screen while a site waits. */
export function AskBar() {
  const list = useAsks()
  if (!list.length || location.hash === '#/dapp') return null
  return (
    <a class="screen-bar__alert" href="#/dapp" data-testid="dapp-bar">
      <span>{list.length === 1 ? `A ${list[0].via ? 'dapp' : 'site'} is waiting for you` : `${list.length} requests are waiting for you`}</span>
      <Chevron class="screen-bar__icon" />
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
        <p class="t-muted">Nothing is waiting.</p>
      </Screen>
    )
  const who = a.via ? 'A dapp' : 'A site'
  const title =
    a.want.kind === 'connect'
      ? `${who} asks to connect`
      : a.want.kind === 'tx' || (a.want.kind === 'calls' && a.want.calls.length === 1)
        ? `${who} asks for a transaction`
        : a.want.kind === 'calls'
          ? `${who} asks for ${a.want.calls.length} calls in one transaction`
          : `${who} asks for a signature`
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
  const act = useAction()

  useEffect(() => {
    ;(async () => {
      // the member's Safes on the chain, the Winterlock Wallet among them even before it is made
      const own = soloSafe(owner)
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
        <div data-testid="dapp-safes">
          {list.map((s) => (
            <label key={s.safe} class="row-label">
              <input type="radio" name="dapp-safe" data-testid="dapp-safe" data-value={s.safe} checked={pick === s.safe} onChange={() => setPick(s.safe)} />{' '}
              <span>
                {s.solo ? 'Your Winterlock Wallet' : 'Safe'} <code>{short(s.safe)}</code>
              </span>
            </label>
          ))}
        </div>
      )}
      <p class="t-muted t-small">
        {props.a.via
          ? `The dapp sees this Safe’s address on ${chainById(DAPP_CHAIN).name}. It can ask for transactions and signatures; each one waits here for you, while Winterlock is open in this browser. Disconnect it on the home screen.`
          : `The site sees this Safe’s address on ${chainById(DAPP_CHAIN).name}. It can ask for transactions and signatures; each one waits here for you. Disconnect it on the home screen.`}
      </p>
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

  async function sign() {
    if (w.check?.refused) return
    const sig = await act.run(async (step) => {
      await begin(a)
      return adminSignMessage(app.env, dev, site.chain, site.safe, w.hash, `${a.origin} ${w.method}`, step)
    })
    if (sig) a.done(sig)
  }

  return (
    <Panel title={`Sign as ${safeLabel(site.safe, getAddress(dev.owner))}`}>
      <p class="t-small">
        <code>{site.safe}</code> on {chainById(site.chain).name}
      </p>
      {w.view.text !== undefined && (
        <pre class="sign-msg__body" data-testid="dapp-message">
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
          {w.view.typed.permit && <PermitView permit={w.view.typed.permit} chain={site.chain} safe={site.safe} />}
          <p class="t-small">
            Typed data (EIP-712), <strong>{w.view.typed.primaryType}</strong>
          </p>
          <ul class="t-small">
            {w.view.typed.domain.map(([k, v]) => (
              <li key={k}>
                {k}: <code>{v}</code>
              </li>
            ))}
          </ul>
          <pre class="sign-msg__body">{w.view.typed.message}</pre>
        </div>
      )}
      {w.view.typed?.data && <Readable chain={site.chain} safe={site.safe} typed={w.view.typed.data} />}
      <MessageNotes a={a} />
      {!w.check?.refused && (
        <p class="t-muted t-small">
          The {a.via ? 'dapp' : 'site'} gets your Safe’s signature (EIP-1271): anyone it shows it to takes this message as signed by the Safe. This browser’s key signs it; your Safe checks the
          signature before the {a.via ? 'dapp' : 'site'} gets it.
        </p>
      )}
      <ErrorLine error={act.error} />
      <ScreenFoot testid="dapp-foot">{act.busy ? <Progress step={act.step} started={act.started} /> : <MessageButtons a={a} onSign={sign} />}</ScreenFoot>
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

  useEffect(() => {
    for (const t of tokensOf(decoding.decoded)) want(t)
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
      <p class="t-small">
        <code>{site.safe}</code> on {chainById(site.chain).name}
      </p>
      <Describe d={decoding.decoded} tokens={tokens} safe={site.safe} />
      <Readable chain={site.chain} safe={site.safe} tx={safeTx({ ...call, nonce: 0n })} />
      {!sent && <ApprovalEdit call={call} original={asked} tokens={tokens} disabled={act.busy} onEdit={edit} />}
      {decoding.warnings.map((w) => (
        <p key={w} class="error t-small">
          {w}
        </p>
      ))}
      {call.value > 0n && decoding.decoded.kind !== 'eth' && (
        <p class="t-small" data-testid="dapp-value">
          With <strong>{formatUnits(call.value, 18)} ETH</strong>.
        </p>
      )}
      {quoted && (
        <p data-testid="relayer-cost" data-nonce={String(quoted.tx.nonce)}>
          {wallet ? 'It' : 'The Safe'} pays the relayer at most <strong>{quoted.most}</strong> for sending it
          {quoted.debt ? `, including ${quoted.debt} for ${wallet && created ? 'creating your Winterlock Wallet and setting up your Winterlock signer on it' : `setting up your Winterlock signer on ${wallet ? 'it' : 'this Safe'}`}` : ''}. Nonce{' '}
          <code>{String(quoted.tx.nonce)}</code>.
        </p>
      )}
      {quoted && <BalanceChanges chain={site.chain} safe={site.safe} tx={quoted.tx} relayer wallet={wallet} />}
      {av?.toCreate && !quoted && (
        <p data-testid="create-first">
          Your Winterlock Wallet isn’t on {chainById(site.chain).name} yet. First the relayer creates it and sets up your Winterlock signer on it, at its own cost. Then it quotes this transaction
          {offer?.freeSetups ? '' : ', which pays that back'}, and you sign.
        </p>
      )}
      {fails && (
        <p class="error" data-testid="call-fails">
          Sent now, the Safe’s call would fail ({fails}). Signed as it is, the transaction can’t execute until that changes, and it uses one of the nonce’s two one-time keys.
        </p>
      )}
      {quoted && (
        <p class="t-muted t-small">
          {solo
            ? `This browser signs with a one-time key and hands it to the relayer, which sends it at once; the ${a.via ? 'dapp' : 'site'} gets its transaction hash.`
            : `This browser signs with a one-time key and proposes it at Safe’s Transaction Service; the ${a.via ? 'dapp' : 'site'} gets its SafeTx hash. Nothing moves until enough signers confirm it.`}
        </p>
      )}
      <ErrorLine error={act.error} />
      {problem && (
        <p class="error" data-testid="hand-in-problem">
          {problem} It is signed with your one-time key for nonce {sent!.nonce}, and this browser keeps it: hand it in again, it isn’t signed again.
        </p>
      )}
      {!act.busy && !sent && <AddToBatch a={a} calls={[call]} />}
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
                <button class="btn btn--primary" type="button" data-testid="sign-send" onClick={signSend}>
                  Sign and send
                </button>
              ) : (
                <button class="btn btn--primary" type="button" data-testid="sign-propose" onClick={propose}>
                  Sign and propose
                </button>
              )}
              </LastKeyGate>
            ) : (
              <button type="button" class="btn btn--secondary" onClick={prepare}>
                Try again
              </button>
            )}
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
          None. A site connects through Winterlock in its list of wallets, and asks here first.
        </p>
      ) : (
        list.map((s) => (
          <p key={s.origin} class="t-small row" data-testid="dapp-site" data-origin={s.origin}>
            <span>
              <strong>{s.origin}</strong>
              <ListedNote site={s.origin} />{' '}
              {props.here && s.chain === props.here.chain && s.safe.toLowerCase() === props.here.safe.toLowerCase() ? (
                'sees this Safe'
              ) : (
                <>
                  sees {owner && isSoloSafe(s.safe, owner) ? 'your Winterlock Wallet' : 'the Safe'} <code>{short(s.safe)}</code>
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

