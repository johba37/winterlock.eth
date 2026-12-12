// The app as the wallet a dapp in another browser or on a phone connects to: Reown's WalletKit,
// bundled. A session is a site for lib/dapp-ext.ts, which answers its requests as it answers a
// tab's: what needs the member waits in the same queue (screens/dapp-ask.tsx). Connecting is one
// of those requests too: the member picks the Safe the dapp sees. The dapp's name and URL are its own
// word; nothing checks them.
//
// One page at a time: WalletKit keeps its keys, sessions and pending requests in this origin's
// IndexedDB (WALLET_CONNECT_V2_INDEXED_DB, unencrypted like the app's own), and two pages running it
// would both get a dapp's requests. A Web Lock gives it to the first page that starts it (the side
// panel or a tab of the extension); another page says so, and takes over once that one closes.
// Requests reach the app only while such a page is open. Until then the relay keeps them, and the
// dapp stops waiting at the request's expiry.
//
// A request the member approved is kept (setting 'wc:started') until the dapp has its answer. A page
// that closed in between doesn't show it again when it opens, where approving it again would sign
// with the nonce's other one-time key, or send twice: the dapp gets the kept answer, or, without one,
// an error that says the request was being signed.
//
// Network: the SDK reaches only Reown's relay (wss://relay.walletconnect.org). It would also post
// telemetry, fetch the Verify API's key and attestations, and (WalletKit) load a payments client;
// those are switched off below, the payments package is replaced at build time
// (src/lib/wc-pay-stub.ts), and a guard refuses any fetch to WalletConnect's or Reown's servers.

import { type IWalletKit, WalletKit, type WalletKitTypes } from '@reown/walletkit'
import { Core } from '@walletconnect/core'
import { type Address, zeroAddress } from 'viem'
import { short } from './chain'
import { chainEnabled, enabledChains } from './chains'
import { CODE, RpcFail, dappInfo, printable, sessionNamespaces, sessionProperties, sessionSafe } from './dapp'
import { DAPP_CHAIN, OFFERED, type Site, type Via, answerSite, asks, dropAsks, enqueue, rpcError } from './dapp-ext'
import { putSetting, setting } from './db'
import type { Env } from './flows'
import { walletConnectPrefix } from './profiles'
import { NOT_A_LINK, PROJECT_ID, type WcSession, isWcLink, logWc, setWc, wcState } from './wc-state'

export const RELAY = 'wss://relay.walletconnect.org'
const LOCK = 'winterlock-walletconnect'
/** One page runs WalletConnect for a profile at a time. */
const lockName = () => {
  const p = walletConnectPrefix(env?.profile)
  return p ? `${LOCK}:${p}` : LOCK
}
const STARTED = 'wc:started'
const USER_REJECTED = { code: 5000, message: 'User rejected.' }
const USER_DISCONNECTED = { code: 6000, message: 'User disconnected.' }
export const ELSEWHERE = 'WalletConnect is running in another Winterlock page or side panel: connect the dapp there, or close that one first.'

let kit: IWalletKit | undefined
let starting: Promise<IWalletKit | undefined> | undefined
let env: Env
/** this page holds the Web Lock */
let held = false
/** this page waits for the Web Lock */
let waiting = false

// --- no third parties ---

const THIRD_PARTY = /(^|\.)(walletconnect\.(org|com)|reown\.com)$/i
/** Hosts the guard refused (also on globalThis.__winterlockRefused, for the tests). */
export const refused: string[] = []
;(globalThis as unknown as { __winterlockRefused: string[] }).__winterlockRefused = refused

/** Refuses fetches to WalletConnect's and Reown's servers. The relay is a WebSocket, not a fetch;
 * the RPC, the relayer and Safe's service go through unchanged. */
function guardFetch() {
  const g = globalThis as unknown as { __winterlockGuard?: boolean; fetch: typeof fetch }
  if (g.__winterlockGuard) return
  const inner = g.fetch.bind(globalThis)
  g.fetch = (input: RequestInfo | URL, init?: RequestInit) => {
    let host = ''
    try {
      host = new URL(input instanceof Request ? input.url : String(input), location.href).hostname
    } catch {
      /* let fetch refuse it */
    }
    if (THIRD_PARTY.test(host)) {
      refused.push(host)
      return Promise.reject(new TypeError(`the app sends nothing to ${host}`))
    }
    return inner(input, init)
  }
  g.__winterlockGuard = true
}

/** The core with telemetry, Verify and push registration switched off. A profile other than the
 * first keeps its storage under its own prefix (profiles.ts): its own client key, so its own ID at
 * the relay. */
function quietCore(projectId: string, prefix?: string) {
  const core = new Core({ projectId, relayUrl: RELAY, telemetryEnabled: false, ...(prefix ? { customStoragePrefix: prefix } : {}) })
  const c = core as any
  // WalletKit's init posts an INIT event whatever telemetryEnabled says
  c.eventClient.init = async () => {}
  c.eventClient.sendEvent = async () => new Response(null, { status: 204 })
  // Verify: a key and attestations from verify.walletconnect.org (and, for dapps, an iframe)
  c.verify.resolve = async () => undefined
  c.verify.register = async () => ''
  c.verify.fetchPublicKey = async () => undefined
  c.echoClient.registerDeviceToken = async () => {}
  return core
}

const METADATA = { name: 'Winterlock', description: 'A wallet for Safes under a Winterlock owner', url: 'https://winterlock.eth.limo', icons: [] as string[] }

// --- one page at a time ---

/** This page's Web Lock, held until the page closes: false if another page holds it (or, with
 * `wait`, once this page has it). */
function lock(wait: boolean): Promise<boolean> {
  const locks = (globalThis.navigator as Navigator | undefined)?.locks
  if (!locks) return Promise.resolve(true)
  return new Promise((ok) => {
    locks
      .request(lockName(), wait ? {} : { ifAvailable: true }, (l) => {
        if (!l) {
          ok(false)
          return undefined
        }
        ok(true)
        return new Promise<void>(() => {})
      })
      .catch(() => ok(false))
  })
}

/** Starts WalletKit once in this page: connects to the relay, restores sessions and pending
 * requests. If another page runs it, the status says so, and it starts here once that page closes. */
export async function start(e: Env): Promise<void> {
  env = e
  if (kit) return
  if (!PROJECT_ID) {
    setWc((s) => ({ ...s, status: 'failed', error: 'This build has no WalletConnect project ID.' }))
    return
  }
  starting ??= run()
  try {
    await starting
  } catch (err) {
    starting = undefined
    setWc((s) => ({ ...s, status: 'failed', error: `Can’t reach WalletConnect’s relay: ${short(err)}` }))
    throw err
  }
}

async function run(): Promise<IWalletKit | undefined> {
  setWc((s) => ({ ...s, status: 'starting', error: undefined }))
  if (!held) held = await lock(false)
  if (!held) {
    setWc((s) => ({ ...s, status: 'elsewhere' }))
    if (!waiting) {
      waiting = true
      lock(true).then(() => {
        held = true
        waiting = false
        starting = undefined
        start(env).catch(() => {})
      })
    }
    return undefined
  }
  guardFetch()
  const k = await WalletKit.init({
    core: quietCore(PROJECT_ID!, walletConnectPrefix(env?.profile)),
    metadata: METADATA,
    // every request at once: reads are answered while a transaction waits for the member
    signConfig: { disableRequestQueue: true },
  })
  k.on('session_proposal', (p) => onProposal(k, p))
  k.on('session_request', (r) => void onRequest(r))
  k.on('session_delete', (d) => onDeleted(d.topic))
  k.on('proposal_expire', ({ id }) => dropAsks((a) => a.via?.id === id && !a.via.topic, 'the dapp’s request to connect expired'))
  k.on('session_request_expire', ({ id }) => dropAsks((a) => a.via?.id === id && !!a.via.topic, 'the dapp stopped waiting'))
  kit = k
  refreshSessions()
  for (const p of Object.values(k.getPendingSessionProposals())) onProposal(k, { id: p.id, params: p, verifyContext: undefined as any })
  await forgetGone(k)
  for (const r of k.getPendingSessionRequests()) void onRequest(r as WalletKitTypes.SessionRequest)
  setWc((s) => ({ ...s, status: 'on' }))
  return k
}

async function ready(): Promise<IWalletKit> {
  if (!kit) await start(env)
  if (!kit) throw new Error(wcState().status === 'elsewhere' ? ELSEWHERE : (wcState().error ?? 'WalletConnect isn’t running'))
  return kit
}

// --- sessions ---

function refreshSessions() {
  if (!kit) return
  const out: WcSession[] = []
  for (const s of Object.values(kit.getActiveSessions())) {
    // Required namespaces can list other networks too. Only restore the approved one.
    // Older builds approved Sepolia exclusively, even when they listed other networks.
    const approved = Number(s.sessionProperties?.winterlockChain ?? 11155111)
    const at = sessionSafe(s.namespaces.eip155?.accounts ?? [], (c) => c === approved && chainEnabled(c))
    if (at) out.push({ topic: s.topic, ...at, dapp: dappInfo(s.peer.metadata), expiry: s.expiry })
  }
  setWc((st) => ({ ...st, sessions: out }))
  // the next start connects to the relay only while a session lasts
  if (env) putSetting(env.db, 'wc:on', out.length > 0).catch(() => {})
}

const originOf = (d: { name: string; url: string }) => d.url || d.name

function onDeleted(topic: string) {
  const s = wcState().sessions.find((x) => x.topic === topic)
  dropAsks((a) => a.via?.topic === topic, 'the dapp disconnected')
  refreshSessions()
  if (s) logWc({ dapp: s.dapp.name, text: 'The dapp disconnected.' })
}

/** Pairs with a dapp from its link (or QR code): its request to connect then waits for the member.
 * The link holds the pairing's key, so no error repeats it. */
export async function pair(uri: string): Promise<void> {
  const u = uri.trim()
  if (!isWcLink(u)) throw new Error(NOT_A_LINK)
  const k = await ready()
  setWc((s) => ({ ...s, pairing: Date.now() }))
  try {
    await k.pair({ uri: u })
  } catch (err) {
    setWc((s) => ({ ...s, pairing: undefined }))
    throw new Error(`The dapp’s link didn’t pair: ${short(err).replace(/[0-9a-f]{64}/gi, '…')}. Copy a fresh link from the dapp.`)
  }
}

/** A dapp asks to connect: refused at once if it doesn't offer an enabled network, otherwise it waits for the
 * member, who picks the Safe it sees (connectSite in lib/dapp-ext.ts calls `approve`). */
function onProposal(k: IWalletKit, p: WalletKitTypes.SessionProposal) {
  const id = p.id
  if (asks().some((a) => a.via?.id === id && !a.via.topic)) return
  const dapp = dappInfo(p.params.proposer?.metadata)
  setWc((s) => ({ ...s, pairing: undefined }))
  const networks = enabledChains()
  const offered = (ns: typeof p.params.requiredNamespaces | undefined) =>
    networks.find(({ id }) => ns?.[`eip155:${id}`] || ns?.eip155?.chains?.includes(`eip155:${id}`))?.id
  const chain = offered(p.params.requiredNamespaces) ?? offered(p.params.optionalNamespaces) ?? DAPP_CHAIN
  try {
    sessionNamespaces(p.params, chain, zeroAddress, OFFERED)
  } catch (e) {
    const why = e instanceof RpcFail ? e : new RpcFail(CODE.internal, short(e))
    k.rejectSession({ id, reason: { code: why.code, message: why.message } }).catch(() => {})
    logWc({ dapp: dapp.name, text: `Refused to connect: ${why.message}.` })
    return
  }
  const via: Via = { name: dapp.name, url: dapp.url, id, approve: (safe) => approve(id, safe, chain) }
  enqueue({ origin: originOf(dapp), tabId: null, via }, null, { kind: 'connect', chain }).catch(() => {
    // the member rejected it, or it expired (then this fails quietly)
    k.rejectSession({ id, reason: USER_REJECTED }).catch(() => {})
  })
}

async function approve(id: number, safe: Address, chain: number): Promise<void> {
  const k = await ready()
  const p = Object.values(k.getPendingSessionProposals()).find((x) => x.id === id)
  if (!p) throw new Error('The dapp’s request to connect has expired: connect again from the dapp.')
  const ns = sessionNamespaces(p, chain, safe, OFFERED)
  await k.approveSession({ id, namespaces: ns.namespaces, sessionProperties: { ...sessionProperties(chain, safe, false), winterlockChain: String(chain) } })
  await putSetting(env.db, 'wc:on', true)
  refreshSessions()
  const dapp = dappInfo(p.proposer?.metadata)
  for (const text of ns.notes) logWc({ dapp: dapp.name, text })
}

/** The member ends a session. */
export async function disconnect(topic: string): Promise<void> {
  const k = await ready()
  const s = wcState().sessions.find((x) => x.topic === topic)
  try {
    await k.disconnectSession({ topic, reason: USER_DISCONNECTED })
  } finally {
    dropAsks((a) => a.via?.topic === topic, 'the member disconnected the dapp')
    refreshSessions()
    if (s) logWc({ dapp: s.dapp.name, text: 'Disconnected.' })
  }
}

// --- requests ---

type Out = { result: unknown } | { error: { code: number; message: string; data?: unknown } }
/** request id → its answer once there is one */
type Kept = Record<string, { out?: Out }>

/** One change to the kept requests at a time: requests run side by side. */
let keeping: Promise<unknown> = Promise.resolve()
function changeKept(f: (k: Kept) => boolean): Promise<void> {
  const next = keeping.then(async () => {
    const k = (await setting<Kept>(env.db, STARTED)) ?? {}
    if (f(k)) await putSetting(env.db, STARTED, k)
  })
  keeping = next.catch(() => {})
  return next
}
const keptOf = async (id: number) => ((await setting<Kept>(env.db, STARTED)) ?? {})[String(id)]

/** Forgets kept requests the relay no longer holds. */
function forgetGone(k: IWalletKit): Promise<void> {
  const live = new Set(k.getPendingSessionRequests().map((r) => String(r.id)))
  return changeKept((kept) => {
    const gone = Object.keys(kept).filter((id) => !live.has(id))
    for (const id of gone) delete kept[id]
    return gone.length > 0
  })
}

async function respond(topic: string, id: number, out: Out) {
  const k = await ready()
  await k.respondSessionRequest({ topic, response: { id, jsonrpc: '2.0', ...out } as any })
}

function sessionOf(topic: string) {
  return wcState().sessions.find((s) => s.topic === topic)
}

/** Requests this page has taken: the SDK may hand one over twice (seen after a reload), and a dapp
 * gets one answer. */
const taken = new Set<number>()

async function onRequest(r: WalletKitTypes.SessionRequest) {
  const { id, topic } = r
  const { request, chainId } = r.params
  if (taken.has(id)) return
  taken.add(id)
  let s = sessionOf(topic)
  if (!s) {
    refreshSessions()
    s = sessionOf(topic)
  }
  if (!s) return respond(topic, id, { error: { code: CODE.chains, message: 'this session serves no Safe on an enabled network' } }).catch(() => {})
  const kept = await keptOf(id)
  if (kept) {
    // approved before this page closed: never asked again
    const out = kept.out ?? { error: { code: CODE.failed, message: 'Winterlock closed while this request was being signed or sent: look at the Safe’s transactions before asking again' } }
    await respond(topic, id, out).catch(() => {})
    await changeKept((k) => delete k[String(id)])
    return
  }
  const via: Via = { name: s.dapp.name, url: s.dapp.url, topic, id, begin: () => changeKept((k) => ((k[String(id)] = {}), true)) }
  const origin = originOf(s.dapp)
  const site: Site = { origin, chain: s.chain, safe: s.safe, at: 0 }
  let out: Out
  try {
    if (chainId && chainId !== `eip155:${s.chain}`) throw new RpcFail(CODE.chains, `this session serves eip155:${s.chain}, not ${printable(chainId, 40)}`)
    const result = await answerSite(env, { origin, tabId: null, via }, site, request.method, request.params)
    out = { result: result === undefined ? null : result }
  } catch (e) {
    out = { error: rpcError(e) }
    if (e instanceof RpcFail && e.code !== CODE.rejected && e.code !== 4900) logWc({ dapp: s.dapp.name, text: `Refused ${printable(request.method, 60)} (${e.code}): ${e.message}.` })
  }
  const started = !!(await keptOf(id))
  if (started) await changeKept((k) => ((k[String(id)] = { out }), true))
  try {
    await respond(topic, id, out)
  } catch {
    /* the dapp stopped waiting, or the session ended meanwhile */
  }
  if (started) await changeKept((k) => delete k[String(id)])
}
