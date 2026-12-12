// Dapps in the extension, under an AdminOwner: web pages reach the side panel through the
// extension's content scripts. extension/inpage.js is the EIP-1193 provider, announced through
// EIP-6963 in the page's own world; extension/content.js carries its requests to the extension. The
// side panel answers them here: it holds this browser's keys, and the member approves there what a
// site asks for (screens/dapp-ask.tsx).
//
//   eth_chainId, net_version      the site’s chain, or this build’s default
//   eth_accounts                  the site's Safe once it is connected, none before
//   eth_requestAccounts           the site's Safe; a site not connected yet asks the member once,
//                                 who picks one of their Safes on the chain
//   wallet_switchEthereumChain    asks to connect a Safe on the new chain (4902 if unavailable,
//                                 with why, which the side panel shows too: lib/site-chains.ts)
//   eth_sendTransaction           a SafeTx the member reviews in the panel. A 1-of-1 Safe's is
//                                 signed and handed to the relayer, and the answer is the relayer's
//                                 transaction hash; with more owners it is proposed at Safe's
//                                 service, and the answer is its SafeTx hash, as Safe's own app answers.
//                                 The member may put it in the Safe's batch instead (lib/batch.ts):
//                                 the site gets the same answer once the batch is out
//   wallet_sendCalls              EIP-5792: the calls go in the Safe's batch together, which the
//                                 member signs as one SafeTx; the site gets {id}, its own id or the
//                                 SafeTx hash, once the batch is out
//   wallet_getCallsStatus         that batch followed through the relayer, the queues and the chain
//   wallet_getCapabilities        atomic: supported, on the site's chain, for its Safe
//                                 (the three EIP-5792 methods for a page's site; a dapp through
//                                 WalletConnect isn't offered them, and gets 4200)
//   personal_sign,                a SafeMessage of the message's EIP-191 or EIP-712 hash, signed by
//   eth_signTypedData_v4          this browser's key in its slot, for a 1-of-1 Safe on the chain:
//                                 the Safe must accept it (EIP-1271) before it is given out. Some are
//                                 refused, and 32 bytes are held to sign (lib/message-guards.ts)
//   reads                         passed to the member's RPC as they are, for any site
//   anything else                 lib/dapp.ts's plan, or 4200
//
// A request counts only from a tab's top frame, and its site is the browser's own word for that
// frame's origin (MessageSender.origin), never what the page says. A side panel belongs to one
// window: each answers its own window's tabs. With no panel open, the content script answers the
// chain and "no accounts" itself, and has the extension open the panel for anything else.
//
// A site that floods the member is held back (lib/quiet.ts): a few of its requests wait at once,
// and once the member has rejected several of them, its next ones are refused for a while.
//
// Once the member's answer to a transaction or a signature is out, the panel says what it did (sent,
// with the hash; proposed; signed; put in the batch; rejected) until the member leaves it, rather than going
// back at once (noteAnswer, #79): then back where the request took it from, or, from the home or
// from another Safe's screen, to the Safe the request was for (#87).
//
// A connected site's request for a transaction or a signature that is refused here, before it can
// wait for the member (a call to the Safe itself, say), is kept for the member to see: which site,
// what it asked and why (refusedAsks; screens/dapp-refused.tsx), until dismissed or the panel closes.
// The refusal itself is the same, and nothing is signed.
//
// A dapp in another browser or on a phone connects through WalletConnect (lib/walletconnect.ts): its
// session is its site, and its requests wait in the same queue (an Ask with `via`). Its name and
// URL are its own word: nothing checks them.

import { type Address, getAddress, hashMessage, hashTypedData, hexToBytes, isAddress, isAddressEqual, isHex, toHex } from 'viem'
import { type Permit, permitOf } from './approvals'
import { type AdminDeviceRecord, type Hex, putSetting, setting } from './db'
import { CODE, READ_METHODS, RpcFail, SelfCallFail, USER_REJECTED, plan, printable } from './dapp'
import { ext, inPanel } from './extension'
import type { Env } from './flows'
import { Refused } from './keylog'
import { type MessageCheck, messageCheck } from './message-guards'
import { rpcUrlFor } from './chain'
import { chainEnabled, enabledChains, safeUrl } from './chains'
import type { TypedData } from './erc7730'
import type { Call } from './safe'
import type { RelayedView } from './relayer'
import { callsStatusOf, capabilities, forgetTab, sendCallsWant } from './batch'
import { noteRejected, quietRefusal } from './quiet'
import { siteL2Refusal } from './site-chains'

/** A page's request, from the content script. */
export const DAPP = 'winterlock:dapp'
/** The panel's word to the content scripts: the sites, accounts or chain changed, or the panel opened. */
export const CHANGED = 'winterlock:dapp-changed'
/** The initial chain for a site, also packaged into extension/content.js. */
export const DAPP_CHAIN = enabledChains()[0].id

const NOT_SET_UP = 'Winterlock isn’t set up in this browser yet: set it up in its side panel.'
const READS = new Set([...READ_METHODS.filter((m) => !['eth_accounts', 'eth_requestAccounts', 'eth_chainId', 'net_version'].includes(m)), 'eth_feeHistory', 'eth_maxPriorityFeePerGas'])
const OLD_MESSAGES = new Set(['eth_sign', 'eth_signTypedData', 'eth_signTypedData_v1', 'eth_signTypedData_v3'])

// --- connected sites ---

/** A site the member connected, to one of their Safes. */
export interface Site {
  origin: string
  chain: number
  safe: Address
  at: number
}

export async function sites(db: IDBDatabase): Promise<Site[]> {
  return ((await setting<Site[] | null>(db, 'dappSites')) ?? []).filter((s) => chainEnabled(s.chain))
}

/** Connects a site to another of the member's Safes: its pages are told, and see that Safe's
 * address from now on (accountsChanged). */
export async function moveSite(db: IDBDatabase, origin: string, chain: number, safe: Address): Promise<void> {
  if (!chainEnabled(chain)) throw new Error('This network is disabled.')
  const list = await sites(db)
  if (!list.some((s) => s.origin === origin)) throw new Error(`${origin} isn’t connected.`)
  await putSetting(
    db,
    'dappSites',
    list.map((s) => (s.origin === origin ? { ...s, chain, safe: getAddress(safe), at: Date.now() } : s)),
  )
  broadcast()
}

/** Forgets a site: it sees no account until it asks again. */
export async function disconnect(db: IDBDatabase, origin: string): Promise<void> {
  await putSetting(
    db,
    'dappSites',
    (await sites(db)).filter((s) => s.origin !== origin),
  )
  broadcast()
}

// --- messages ---

/** A message as the panel shows it: text, bytes that aren't text, or typed data's fields. */
export interface MessageView {
  text?: string
  hex?: Hex
  typed?: { domain: [string, string][]; primaryType: string; message: string; permit?: Permit; data?: TypedData }
}

/** A dapp's text as the panel shows it: its lines kept, each line printable (lib/dapp.ts). */
function lines(s: string, limit = 4000): string {
  const out = s
    .split('\n')
    .map((l) => printable(l, limit))
    .join('\n')
  return out.length > limit ? `${out.slice(0, limit)}…` : out
}

/** Bytes as UTF-8 text, if they are text: valid UTF-8 with no control characters but line breaks and tabs. */
function asText(b: Uint8Array): string | undefined {
  let s: string
  try {
    s = new TextDecoder('utf-8', { fatal: true }).decode(b)
  } catch {
    return undefined
  }
  for (const ch of s) {
    const c = ch.codePointAt(0)!
    if ((c < 0x20 && c !== 0x0a && c !== 0x0d && c !== 0x09) || c === 0x7f) return undefined
  }
  return s
}

const isSafe = (v: unknown, safe: Address) => typeof v === 'string' && isAddress(v, { strict: false }) && isAddressEqual(v, safe)

/** personal_sign's message and its EIP-191 hash. The usual order is [message, address]; some dapps
 * send [address, message]. Hex is the message's bytes, as other wallets read it. */
export function personalMessage(ps: unknown[], safe: Address): { hash: Hex; view: MessageView } {
  let m: unknown
  if (isSafe(ps[1], safe)) m = ps[0]
  else if (isSafe(ps[0], safe) && ps.length > 1) m = ps[1]
  else throw new RpcFail(CODE.params, `personal_sign names ${printable(ps[1] ?? ps[0], 50)}, not this site’s Safe ${safe}`)
  if (typeof m !== 'string') throw new RpcFail(CODE.params, 'personal_sign’s message is not a string')
  if (isHex(m) && m.length % 2 === 0) {
    const text = asText(hexToBytes(m))
    return { hash: hashMessage({ raw: m }), view: text !== undefined ? { text: lines(text) } : { hex: m.toLowerCase() as Hex } }
  }
  return { hash: hashMessage(m), view: { text: lines(m) } }
}

/** eth_signTypedData_v4's typed data and its EIP-712 hash, for the site's chain only. */
export function typedMessage(ps: unknown[], safe: Address, chain: number): { hash: Hex; view: MessageView } {
  if (!isSafe(ps[0], safe)) throw new RpcFail(CODE.params, `eth_signTypedData_v4 names ${printable(ps[0], 50)}, not this site’s Safe ${safe}`)
  let td: any
  try {
    td = typeof ps[1] === 'string' ? JSON.parse(ps[1]) : ps[1]
  } catch {
    throw new RpcFail(CODE.params, 'the typed data is not JSON')
  }
  if (!td || typeof td !== 'object' || typeof td.primaryType !== 'string' || !td.types || typeof td.types !== 'object' || td.message === undefined) {
    throw new RpcFail(CODE.params, 'the typed data needs types, primaryType and message')
  }
  const domain = td.domain && typeof td.domain === 'object' ? td.domain : {}
  if (domain.chainId !== undefined && domain.chainId !== null) {
    let c: bigint
    try {
      c = BigInt(domain.chainId)
    } catch {
      throw new RpcFail(CODE.params, 'the typed data’s chainId is not a number')
    }
    if (c !== BigInt(chain)) throw new RpcFail(CODE.params, `the typed data is for chain ${c}, not ${chain}: refused`)
  }
  let hash: Hex
  try {
    hash = hashTypedData({ domain, types: td.types, primaryType: td.primaryType, message: td.message })
  } catch (e) {
    throw new RpcFail(CODE.params, `the typed data doesn’t hash as EIP-712 says: ${printable(e instanceof Error ? e.message.split('\n')[0] : e, 200)}`)
  }
  const fields: [string, string][] = []
  for (const k of ['name', 'version', 'chainId', 'verifyingContract', 'salt']) {
    if (domain[k] !== undefined) fields.push([k, printable(String(domain[k]), 100)])
  }
  const message = lines(JSON.stringify(td.message, (_k, v) => (typeof v === 'bigint' ? v.toString() : v), 2))
  const permit = permitOf({ domain, types: td.types, primaryType: td.primaryType, message: td.message })
  // `data`: as the site sent it, for its ERC-7730 reading (screens/readable.tsx)
  const data: TypedData = { domain, types: td.types, primaryType: td.primaryType, message: td.message }
  return { hash, view: { typed: { domain: fields, primaryType: printable(td.primaryType, 80), message, data, ...(permit ? { permit } : {}) } } }
}

// --- what the member approves ---

export type Want =
  | { kind: 'connect'; chain?: number }
  | { kind: 'tx'; call: Call }
  /** wallet_sendCalls: calls asked for together, which go in the Safe's batch (lib/batch.ts) */
  | { kind: 'calls'; calls: Call[]; id?: string }
  | { kind: 'message'; method: 'personal_sign' | 'eth_signTypedData_v4'; hash: Hex; view: MessageView; check?: MessageCheck }

/** A dapp that came through WalletConnect: its name and URL as it describes itself. */
export interface Via {
  name: string
  url: string
  /** the session's topic; none for a proposal */
  topic?: string
  /** WalletConnect's id of the proposal or the request */
  id: number
  /** for a proposal: approves the session for `safe` */
  approve?: (safe: Address) => Promise<void>
  /** before the member's key is used: keeps that the request was started (lib/walletconnect.ts) */
  begin?: () => Promise<void>
}

/** Who asks: a tab's page (tabId), or a dapp through WalletConnect (via). */
export interface From {
  origin: string
  tabId: number | null
  via?: Via
}

/** A request waiting for the member, in the panel's queue. */
export interface Ask extends From {
  id: number
  /** the site's connection, for anything but connecting */
  site: Site | null
  want: Want
  /** once the member has approved it: it finishes even if the page goes */
  started: boolean
  done(result: unknown): void
  fail(e: RpcFail): void
}

let queue: Ask[] = []
let nextId = 1
/** the screen the panel showed before a request took it to #/dapp */
let back: string | null = null
const watchers = new Set<() => void>()

export const asks = (): Ask[] => queue
export function watchAsks(f: () => void): () => void {
  watchers.add(f)
  return () => watchers.delete(f)
}
const notify = () => {
  for (const f of watchers) f()
}

/** Puts a request in the member's queue; it settles with what the member decides. */
export function enqueue(from: From, site: Site | null, want: Want): Promise<unknown> {
  // a site that floods the member is refused at once (lib/quiet.ts)
  const quiet = quietRefusal(from.origin, queue.filter((x) => x.origin === from.origin).length)
  if (quiet) return Promise.reject(quiet)
  return new Promise((ok, no) => {
    const a: Ask = {
      ...from,
      id: nextId++,
      site,
      want,
      started: false,
      done: (r) => {
        finish(a)
        ok(r)
      },
      fail: (e) => {
        finish(a)
        no(e)
      },
    }
    queue = [...queue, a]
    notify()
    // On any busy screen, including the home while a WalletConnect link is being typed,
    // the bar says a site waits. Otherwise the request opens by itself (#90).
    if (typeof location !== 'undefined' && location.hash !== '#/dapp' && !busy()) {
      back = location.hash || '#/'
      location.hash = '#/dapp'
    }
  })
}

const HOME = new Set(['', '#', '#/'])

/** Whether the member is in the middle of something on the screen shown (ui.tsx, panelBusy): set by
 * the app; a request then waits under the bar. */
let busy: () => boolean = () => false
export function setBusyCheck(f: () => boolean) {
  busy = f
}

/** The member opens the waiting requests from the screen at `hash` (the bar, screens/dapp-ask.tsx):
 * once none is left, the panel goes back there, as from the home. */
export function openFrom(hash: string) {
  if (hash !== '#/dapp') back = hash || '#/'
  byBar = queue[0]?.id ?? null
}

/** the request the member opened from the bar: it didn't appear by itself */
let byBar: number | null = null

/** Whether the member opened request `id` from the bar; any other appears by itself, under the
 * pointer maybe, and its buttons wait a moment (lib/click-guard.ts, #90). */
export const openedFromBar = (id: number): boolean => byBar === id

/** What a request asks for, after its sender's name: its screen's title and the bar say it. */
export function asksFor(w: Want): string {
  if (w.kind === 'connect') return 'asks to connect'
  if (w.kind === 'tx' || (w.kind === 'calls' && w.calls.length === 1)) return 'asks for a transaction'
  if (w.kind === 'calls') return `asks for ${w.calls.length} calls in one transaction`
  return 'asks for a signature'
}

function finish(a: Ask) {
  if (!queue.includes(a)) return
  // the request the panel shows: answered or rejected by the member, unless its site went
  const shown = queue[0] === a
  queue = queue.filter((x) => x !== a)
  // the member answered another request than the one the panel says it did: that word goes
  if (answered && answered.id !== a.id && shown) answered = null
  notify()
  if (!queue.length && !answered && typeof location !== 'undefined' && location.hash === '#/dapp') {
    location.hash = back ?? '#/'
  }
  if (!queue.length && !answered) back = null
}

/** What the member's answer did (#79). `sent`: handed to the relayer and sent, `hash` its SafeTx
 * hash; `proposed`: at Safe's service, with this browser's one-time key in `slot`; `signed`: a
 * message; `batched`: put in the Safe's batch, which now holds `calls` calls; `rejected`: the
 * member said no (#92). */
export type Outcome =
  | { kind: 'sent'; hash: Hex; nonce: number; relay: RelayedView }
  | { kind: 'proposed'; hash: Hex; nonce: number; slot: number; note?: string }
  | { kind: 'signed' }
  | { kind: 'batched'; calls: number }
  | { kind: 'rejected' }

/** The member's last answer, while the panel says it. */
export interface Answered {
  id: number
  origin: string
  /** a dapp through WalletConnect: its name, its own word */
  via?: string
  chain: number
  safe: Address
  outcome: Outcome
}

let answered: Answered | null = null

export const lastAnswer = (): Answered | null => answered

/** The member's answer to `a` is out, with `outcome`: called before the site gets it (a.done) or the
 * request is set aside, so that the panel stays to say so (screens/dapp-ask.tsx). */
export function noteAnswer(a: Ask, outcome: Outcome) {
  if (!a.site) return
  answered = { id: a.id, origin: a.origin, via: a.via?.name, chain: a.site.chain, safe: getAddress(a.site.safe), outcome }
}

/** The Safe a screen of the panel is about (`#/safe/{chain}/{safe}…`), if it is one of a Safe's. */
function safeOfScreen(hash: string): { chain: number; safe: Address } | null {
  const m = /^#\/safe\/(\d+)\/(0x[0-9a-fA-F]{40})(?:[/?]|$)/.exec(hash)
  return m ? { chain: Number(m[1]), safe: getAddress(m[2]) } : null
}

/** Where the panel goes from the answer's screen: back to the screen the request took it from, or,
 * from the home, to the Safe the request was for (#78: not the Safe the switcher shows). A screen of
 * another Safe than the one that answered isn't where its transaction is: then to the one that
 * answered too (#87). */
export function answerExit(x: Answered): string {
  const to = `#/safe/${x.chain}/${x.safe}`
  if (!back || HOME.has(back)) return to
  const on = safeOfScreen(back)
  return on && (on.chain !== x.chain || !isAddressEqual(on.safe, x.safe)) ? to : back
}

/** The member leaves the answer's screen: the word goes, and the panel goes on (answerExit) unless
 * `stay` (it is somewhere else already). */
export function leaveAnswer(stay = false) {
  const x = answered
  if (!x) return
  answered = null
  notify()
  if (!queue.length && !stay && typeof location !== 'undefined' && location.hash === '#/dapp') location.hash = answerExit(x)
  if (!queue.length) back = null
}

// --- requests refused before they wait ---

/** The methods that ask the member for a transaction or a signature: a refusal of one before it
 * waits in the queue is kept for the member to see. */
const ASKED = new Set(['eth_sendTransaction', 'wallet_sendCalls', 'personal_sign', 'eth_signTypedData_v4', 'eth_signTransaction', ...OLD_MESSAGES])
/** at most this many kept; the same refusal again counts up */
const REFUSED_KEPT = 5

/** A connected site's request refused before it waited for the member. */
export interface RefusedAsk {
  id: number
  origin: string
  /** a dapp through WalletConnect: its name, its own word */
  via?: string
  chain: number
  safe: Address
  method: string
  /** a call to the Safe itself (lib/dapp.ts, SelfCallFail): the request's call and the function */
  self?: { where: string; what: string }
  /** what the site was told */
  code: number
  message: string
  /** how many times the same request was refused */
  count: number
  /** the last time */
  at: number
}

let refused: RefusedAsk[] = []

export const refusedAsks = (): RefusedAsk[] => refused

/** The member has read it: it goes. */
export function dismissRefused(id: number) {
  refused = refused.filter((r) => r.id !== id)
  notify()
}

/** Keeps a refusal of a request that would have asked the member (ASKED), for the member to see. */
function noteRefused(from: From, site: Site, method: string, e: RpcFail) {
  if (!ASKED.has(method)) return
  const self = e instanceof SelfCallFail ? { where: e.where, what: e.what } : undefined
  const same = (r: RefusedAsk) => r.origin === from.origin && r.via === from.via?.name && r.method === method && r.code === e.code && r.message === e.message && isAddressEqual(r.safe, site.safe)
  const before = refused.find(same)
  const r: RefusedAsk = { id: before?.id ?? nextId++, origin: from.origin, via: from.via?.name, chain: site.chain, safe: site.safe, method, self, code: e.code, message: e.message, count: (before?.count ?? 0) + 1, at: Date.now() }
  refused = [...refused.filter((x) => !same(x)), r].slice(-REFUSED_KEPT)
  notify()
}

/** `f`'s request for the member, built and checked; a refusal is kept for the member (noteRefused). */
async function checked<T>(from: From, site: Site, method: string, f: () => T | Promise<T>): Promise<T> {
  try {
    return await f()
  } catch (e) {
    if (e instanceof RpcFail) noteRefused(from, site, method, e)
    throw e
  }
}

/** The member says no. A transaction's or a signature's sender is told so on a screen of its own,
 * as an answer is (#92); a connection's isn't. */
export function reject(a: Ask) {
  if (a.want.kind !== 'connect') noteAnswer(a, { kind: 'rejected' })
  a.fail(new RpcFail(CODE.rejected, USER_REJECTED))
  noteRejected(a.origin)
}

/** The member put the request's calls in a batch (lib/batch.ts): it leaves the queue unanswered,
 * and the batch answers it once it is out, or refuses it if its calls leave the batch. */
export function setAside(a: Ask) {
  finish(a)
}

/** The member approves: from here the request finishes even if its page or dapp goes. Called
 * before the member's key is used. */
export async function begin(a: Ask): Promise<void> {
  a.started = true
  await a.via?.begin?.()
}

export function connectionChain(a: Ask): number {
  if (a.want.kind !== 'connect') throw new Error('That isn’t a request to connect.')
  const chain = a.want.chain ?? DAPP_CHAIN
  if (!chainEnabled(chain)) throw new Error('This network is disabled.')
  return chain
}

/** The member connects the site to `safe` on the requested network only. A dapp
 * through WalletConnect gets its session. */
export async function connectSite(db: IDBDatabase, a: Ask, safe: Address): Promise<void> {
  const chain = connectionChain(a)
  if (a.via) {
    if (!a.via.approve) throw new Error('That isn’t a request to connect.')
    await a.via.approve(getAddress(safe))
    a.done([getAddress(safe)])
    return
  }
  const site: Site = { origin: a.origin, chain, safe: getAddress(safe), at: Date.now() }
  await putSetting(db, 'dappSites', [...(await sites(db)).filter((s) => s.origin !== a.origin), site])
  for (const x of queue.filter((x) => x.origin === a.origin && !x.via && x.want.kind === 'connect' && connectionChain(x) === chain)) x.done([site.safe])
  dropAsks((x) => x.origin === a.origin && !x.via && x.site !== null && x.site.chain !== chain, 'The site changed networks.')
  broadcast()
}

/** The requests `which` picks that the member hasn't approved go, with 4900 and `why`. */
export function dropAsks(which: (a: Ask) => boolean, why: string) {
  for (const a of queue.filter((x) => which(x) && !x.started)) a.fail(new RpcFail(4900, why))
}

/** A page closed or left: its requests the member hasn't approved go. */
function dropTab(tabId: number, why: string) {
  dropAsks((a) => a.tabId === tabId, why)
  forgetTab(tabId)
}

// --- answers ---

/** Tells the extension's content scripts to ask again for their accounts and chain. */
export function broadcast() {
  const c = ext()
  if (!c?.tabs?.query) return
  c.tabs.query({}).then(
    (tabs: { id?: number }[]) => {
      for (const t of tabs) if (t.id !== undefined) c.tabs.sendMessage(t.id, { type: CHANGED }).catch(() => {})
    },
    () => {},
  )
}

/** A read, passed to the member's RPC as it is, its error included (a revert's data, say). */
async function rpc(db: IDBDatabase, chain: number, method: string, params: unknown[]): Promise<unknown> {
  const url = await rpcUrlFor(db, chain)
  let r: Response
  try {
    r = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) })
  } catch {
    throw new RpcFail(CODE.internal, `the RPC at ${safeUrl(url)} doesn’t answer`)
  }
  const j = await r.json().catch(() => null)
  if (!j || typeof j !== 'object') throw new RpcFail(CODE.internal, `the RPC at ${safeUrl(url)} answered ${r.status}`)
  if (j.error) throw new RpcFail(typeof j.error.code === 'number' ? j.error.code : CODE.internal, String(j.error.message ?? 'the RPC refused it'), j.error.data)
  return j.result
}

/** What the content script gets for an error. */
export function rpcError(e: unknown): { code: number; message: string; data?: unknown } {
  if (e instanceof RpcFail) return { code: e.code, message: e.message, ...(e.data !== undefined ? { data: e.data } : {}) }
  return { code: e instanceof Refused ? CODE.failed : CODE.internal, message: e instanceof Error ? e.message : String(e) }
}

const asList = (params: unknown): unknown[] => (Array.isArray(params) ? params : params === undefined || params === null ? [] : [params])

/** wallet_switchEthereumChain and wallet_addEthereumChain of `origin`: to `chain`, or 4902; to an L2
 * the app knows, 4902 with why, noted for the side panel. */
function switchChain(origin: string, ps: unknown[], chain: number, canSwitch = false): number | null {
  const p = ps[0] as { chainId?: unknown } | undefined
  let want: bigint | null = null
  try {
    want = BigInt(p?.chainId as string)
  } catch {
    /* below */
  }
  if (want === BigInt(chain)) return null
  if (canSwitch && want !== null && chainEnabled(Number(want))) return Number(want)
  const l2 = want === null ? null : siteL2Refusal(origin, want)
  if (l2) throw l2
  const networks = enabledChains()
  const reason = networks.length === 1 && DAPP_CHAIN === 11155111 ? 'Winterlock serves Sepolia (11155111) only while its owner contract is unaudited' : `This connection is on chain ${chain}. Available networks include ${networks.map((c) => c.name).join(', ')}.`
  throw new RpcFail(CODE.unknownChain, reason)
}

/** The answer to one request of `origin`'s page in tab `tabId`, or RpcFail. */
export async function answer(env: Env, dev: AdminDeviceRecord | null, origin: string, tabId: number, method: string, params: unknown): Promise<unknown> {
  const ps = asList(params)
  const site = dev ? ((await sites(env.db)).find((s) => s.origin === origin) ?? null) : null
  const chain = site?.chain ?? DAPP_CHAIN
  if (method === 'eth_chainId') return toHex(chain)
  if (method === 'net_version') return String(chain)
  if (method === 'eth_accounts') return site ? [site.safe] : []
  if (method === 'eth_requestAccounts') {
    if (!dev) throw new RpcFail(4100, NOT_SET_UP)
    if (site) return [site.safe]
    return enqueue({ origin, tabId }, null, { kind: 'connect' })
  }
  if (method === 'wallet_switchEthereumChain' || method === 'wallet_addEthereumChain') {
    const target = switchChain(origin, ps, chain, !!site && method === 'wallet_switchEthereumChain')
    if (target !== null) await enqueue({ origin, tabId }, null, { kind: 'connect', chain: target })
    return null
  }
  if (READS.has(method)) return rpc(env.db, chain, method, ps)
  if (!dev) throw new RpcFail(4100, NOT_SET_UP)
  if (!site) throw new RpcFail(4100, `${origin} isn’t connected: ask for accounts first (eth_requestAccounts)`)
  return answerSite(env, { origin, tabId }, site, method, ps)
}

/** The answer to a connected site's request, or RpcFail: a tab's site, or a WalletConnect
 * session's dapp. What needs the member waits in the queue. */
export async function answerSite(env: Env, from: From, site: Site, method: string, params: unknown): Promise<unknown> {
  const ps = asList(params)
  if (!chainEnabled(site.chain)) throw new RpcFail(CODE.unknownChain, 'This network is disabled.')
  if (method === 'eth_chainId') return toHex(site.chain)
  if (method === 'net_version') return String(site.chain)
  if (method === 'eth_accounts' || method === 'eth_requestAccounts') return [site.safe]
  if (method === 'wallet_switchEthereumChain' || method === 'wallet_addEthereumChain') return switchChain(from.origin, ps, site.chain)
  if (READS.has(method)) return rpc(env.db, site.chain, method, ps)
  if (method === 'personal_sign')
    return enqueue(from, site, await checked(from, site, method, async () => ({ kind: 'message', method, ...personalMessage(ps, site.safe), check: await messageCheck(env.db, site, method, ps) })))
  if (method === 'eth_signTypedData_v4')
    return enqueue(from, site, await checked(from, site, method, async () => ({ kind: 'message', method, ...typedMessage(ps, site.safe, site.chain), check: await messageCheck(env.db, site, method, ps) })))
  if (OLD_MESSAGES.has(method))
    return checked(from, site, method, () => {
      throw new RpcFail(CODE.unsupported, `${method} isn’t supported: use personal_sign or eth_signTypedData_v4`)
    })
  if (method === 'wallet_sendCalls' || method === 'wallet_getCallsStatus' || method === 'wallet_getCapabilities') {
    if (from.via) throw new RpcFail(CODE.unsupported, `${method} isn’t supported yet: use eth_sendTransaction`)
    if (method === 'wallet_getCapabilities') return capabilities(site, ps)
    if (method === 'wallet_getCallsStatus') return callsStatusOf(env, from.origin, site, ps)
    return enqueue(from, site, await checked(from, site, method, () => sendCallsWant(env.db, from.origin, site, ps)))
  }
  const p = await checked(from, site, method, () => plan(method, ps, undefined, { chain: site.chain, safe: site.safe, batches: false }))
  if (p.kind === 'answer') return p.result
  if (p.kind === 'rpc' || p.kind === 'lookup') return rpc(env.db, site.chain, p.method, p.params)
  if (p.kind === 'tx') return enqueue(from, site, { kind: 'tx', call: p.calls[0] })
  throw new RpcFail(CODE.unsupported, `${printable(method, 60)} is not supported`)
}

/** The methods a dapp is offered when it connects through WalletConnect: the ones answered here. */
export const OFFERED = ['eth_sendTransaction', 'personal_sign', 'eth_signTypedData_v4', 'wallet_switchEthereumChain']

/** The site of a request: the browser's own word for the sending frame's origin. */
function siteOf(sender: { origin?: string; url?: string }): string | null {
  let o = sender.origin
  if (!o && sender.url) {
    try {
      o = new URL(sender.url).origin
    } catch {
      return null
    }
  }
  return o && o !== 'null' ? o : null
}

/**
 * In the side panel: answers its window's pages from now on. `adminOf` is the browser's AdminOwner
 * record as it is now (none before setup). Returns a function that stops it.
 */
export async function startDapps(env: Env, adminOf: () => AdminDeviceRecord | null): Promise<() => void> {
  const c = ext()
  if (!c?.runtime?.onMessage || !c.windows?.getCurrent || !(await inPanel())) return () => {}
  const windowId: number = (await c.windows.getCurrent()).id
  const onMessage = (m: any, sender: any, reply: (r: unknown) => void) => {
    if (m?.type !== DAPP || typeof m.method !== 'string') return
    const tab = sender?.tab
    // another window's tab is that window's panel's to answer; a frame inside the page isn't the site
    if (!tab || tab.windowId !== windowId || sender.frameId !== 0) return
    const origin = siteOf(sender)
    if (!origin) {
      reply({ error: { code: 4100, message: 'a page without an origin' } })
      return
    }
    answer(env, adminOf(), origin, tab.id, m.method, m.params).then(
      (result) => reply({ result: result === undefined ? null : result }),
      (e) => reply({ error: rpcError(e) }),
    )
    return true
  }
  const onRemoved = (tabId: number) => dropTab(tabId, 'the page was closed')
  const onUpdated = (tabId: number, info: { status?: string }) => {
    if (info?.status === 'loading') dropTab(tabId, 'the page was left')
  }
  c.runtime.onMessage.addListener(onMessage)
  c.tabs?.onRemoved?.addListener(onRemoved)
  c.tabs?.onUpdated?.addListener(onUpdated)
  // the pages that asked while the panel was closed are waiting for it
  broadcast()
  return () => {
    c.runtime.onMessage.removeListener(onMessage)
    c.tabs?.onRemoved?.removeListener(onRemoved)
    c.tabs?.onUpdated?.removeListener(onUpdated)
    for (const a of [...queue]) a.fail(new RpcFail(4900, 'Winterlock’s side panel closed'))
  }
}
