// A batch of dapp calls for one Safe on one chain: the member puts a site's transaction in it
// ("Add to batch", screens/dapp-ask.tsx) instead of signing it at once, and a site's
// wallet_sendCalls (EIP-5792) goes in it whole. The member signs the batch once
// (screens/batch.tsx): one SafeTx, one nonce, one of the nonce's one-time keys, one refund to the
// relayer. One call is an ordinary call; more are a delegatecall to Safe's MultiSendCallOnly v1.4.1
// (safe.ts, batchTx), whose code is checked against the pinned hashes before signing
// (admin-flows.ts, checkMultiSend). Nothing is added to a batch but the sites' calls: no fee, no
// other call, no other delegatecall.
//
// The open batch is kept in the settings store under `batch:<chain>:<safe>`, so it outlives the
// side panel. The sites waiting for their answers don't: a request lives in the panel that took it.
// Each item is one request of one site, removed whole (a wallet_sendCalls's calls were asked for
// together). A batch holds one site's calls unless the member adds another site's call on purpose:
// the sites' transactions then share one hash.
//
// Once the batch is out, each waiting site gets the answer it would get for its call alone:
// eth_sendTransaction the transaction's hash from the relayer (a 1-of-1 Safe) or the SafeTx hash
// (a proposal); wallet_sendCalls {id}, its own id if it gave one, else the SafeTx hash. The sent
// batch is kept under `batch:sent:<SafeTx hash>` for wallet_getCallsStatus, which follows it
// through the relayer and the queues (100 pending, 200 executed, 400 refused or replaced at its
// nonce, 500 reverted).
//
// Limits, chosen low: MAX_BATCH_CALLS calls and MAX_BATCH_BYTES bytes of the SafeTx's data. The
// relayer's queue takes a transaction's data up to 64 KiB, and the batch's data stays at half of
// that; ten calls are as many as a member reads through before signing.
//
// Safe's service, which gets a copy of each proposal while it is switched on (queues.ts, mirror),
// takes more, so a batch within these limits fits there too:
//   - Safe's Transaction Service, where the copy goes, sets no length on a proposal's `data`: not
//     in its published API schema (api.safe.global/tx-service/sep/schema/, version 6.16.0, read
//     2026-12-11), nor in its code (safe-global/safe-transaction-service at 10ca60f, whose
//     proposal serializer takes `data` from safe-eth-py 8.0.0's SafeMultisigTxSerializer, a
//     HexadecimalField without max_length).
//   - Safe's Queue Service, which replaces the Transaction Service's proposal endpoints and gets a
//     copy of what is written there while both run, takes `data` of up to 128 KiB and answers 422
//     to more (Safe's docs, safe-global/safe-docs at 775b445,
//     pages/core-api/safe-queue-service-migration.mdx).
// How large a request Safe's hosted API takes as a whole isn't published; a batch at the limit
// is about 64 KiB of hex in its request.

import { type Address, getAddress, isAddress, isAddressEqual, size, toHex } from 'viem'
import { type Quoted, adminQuote, quoteCall, relayed } from './admin-flows'
import { ctxFor } from './chain'
import { CODE, type Execution, type ExecutionSource, type RawReceipt, RpcFail, callsStatus, findExecution, plan, printable, txFor } from './dapp'
import type { Site } from './dapp-ext'
import { type Hex, all, putSetting, remove, setting } from './db'
import { type Env, nextNonce } from './flows'
import { atNonce, queuesFor, transaction } from './queues'
import type { RelayedView } from './relayer'
import { type Call, SAFE_ABI } from './safe'
import { ServiceError } from './service'
import { siteL2Refusal } from './site-chains'

export const MAX_BATCH_CALLS = 10
export const MAX_BATCH_BYTES = 32_768

/** EIP-5792's codes. */
export const CODE_5792 = { unsupportedChain: 5710, duplicateId: 5720, tooLarge: 5740 }

/** One site's request in a batch: one call (eth_sendTransaction) or the calls of a wallet_sendCalls. */
export interface BatchItem {
  /** this panel's handle for it: random */
  id: string
  /** the site that asked: the browser's word for its page's origin, or a WalletConnect dapp's URL */
  origin: string
  /** a dapp through WalletConnect: its name, as it gives it */
  via?: string
  method: 'eth_sendTransaction' | 'wallet_sendCalls'
  /** wallet_sendCalls: the id the site gave its calls, if it gave one */
  appId?: string
  /** value as a decimal string */
  calls: { to: Address; value: string; data: Hex }[]
  at: number
}

export interface OpenBatch {
  chain: number
  safe: Address
  items: BatchItem[]
}

/** A batch once signed: what wallet_getCallsStatus follows. */
export interface SentBatch {
  /** lower case */
  safeTxHash: Hex
  chain: number
  safe: Address
  nonce: number
  calls: number
  /** each item's site, and the id it gave, if any */
  sites: { origin: string; appId?: string }[]
  /** signed and handed to the relayer at once (a 1-of-1 Safe), not proposed */
  direct: boolean
  at: number
}

const PREFIX = 'batch:'
const SENT = 'batch:sent:'
/** sent batches are followed this long */
const KEEP_SENT_MS = 30 * 86_400_000

/** after every key with a prefix, in a key range */
const LAST = String.fromCharCode(0xffff)

const keyOf = (chain: number, safe: Address) => `${PREFIX}${chain}:${safe.toLowerCase()}`

// --- who waits for an answer: this panel's requests ---

/** A request waiting for the batch, in this panel. */
export interface Waiter {
  tabId: number | null
  done(result: unknown): void
  fail(e: RpcFail): void
}

const waiters = new Map<string, Waiter>()
const watchers = new Set<() => void>()

export function watchBatches(f: () => void): () => void {
  watchers.add(f)
  return () => watchers.delete(f)
}
const notify = () => {
  for (const f of watchers) f()
}

/** Whether the item's site still waits for its answer here. */
export const waiting = (id: string) => waiters.has(id)

/** A page closed or left: its requests in batches can't be answered any more. Their calls stay in
 * the batch until the member removes them. */
export function forgetTab(tabId: number) {
  let any = false
  for (const [id, w] of [...waiters]) {
    if (w.tabId !== tabId) continue
    waiters.delete(id)
    w.fail(new RpcFail(4900, 'the page was left'))
    any = true
  }
  if (any) notify()
}

/** The batch's answers: eth_sendTransaction gets `txAnswer`, wallet_sendCalls {id}, its own id or
 * else the SafeTx hash. */
export function answerItems(items: BatchItem[], txAnswer: Hex, safeTxHash: Hex) {
  for (const i of items) {
    const w = waiters.get(i.id)
    if (!w) continue
    waiters.delete(i.id)
    w.done(i.method === 'wallet_sendCalls' ? { id: i.appId ?? safeTxHash.toLowerCase() } : txAnswer)
  }
  notify()
}

/** The items' sites are told the batch failed. */
export function failItems(items: BatchItem[], e: RpcFail) {
  for (const i of items) {
    const w = waiters.get(i.id)
    if (!w) continue
    waiters.delete(i.id)
    w.fail(e)
  }
  notify()
}

// --- the open batch ---

// one change at a time: each reads the batch, then writes it
let last: Promise<unknown> = Promise.resolve()
function serial<T>(f: () => Promise<T>): Promise<T> {
  const p = last.then(f, f)
  last = p.catch(() => {})
  return p
}

export async function openBatch(db: IDBDatabase, chain: number, safe: Address): Promise<OpenBatch> {
  return (await setting<OpenBatch | null>(db, keyOf(chain, safe))) ?? { chain, safe: getAddress(safe), items: [] }
}

/** The batches with calls in them, on every Safe and chain. */
export async function openBatches(db: IDBDatabase): Promise<OpenBatch[]> {
  const recs = await all<{ key: string; value: OpenBatch }>(db, 'settings', IDBKeyRange.bound(PREFIX, `${PREFIX}${LAST}`))
  return recs.filter((r) => /^batch:\d+:0x[0-9a-f]{40}$/.test(r.key) && r.value?.items?.length).map((r) => r.value)
}

async function write(db: IDBDatabase, chain: number, safe: Address, items: BatchItem[]) {
  if (items.length) await putSetting(db, keyOf(chain, safe), { chain, safe: getAddress(safe), items })
  else await remove(db, 'settings', keyOf(chain, safe))
}

/** The items' calls, in order. */
export const callsOf = (items: BatchItem[]): Call[] => items.flatMap((i) => i.calls.map((c) => ({ to: getAddress(c.to), value: BigInt(c.value), data: c.data })))

/** The SafeTx's call for `calls`: one call as it is, more as a delegatecall to MultiSendCallOnly. */
export function batchCall(calls: Call[]): { to: Address; value: bigint; data: Hex; operation: 0 | 1 } {
  const t = txFor(calls, 0n)
  return { to: t.to, value: t.value, data: t.data, operation: t.operation }
}

/** Why `calls` can't join a batch holding `items`, or null. */
export function noRoom(items: BatchItem[], calls: Call[]): string | null {
  const these = calls.length === 1 ? 'this call' : 'these calls'
  const all = [...callsOf(items), ...calls]
  if (all.length > MAX_BATCH_CALLS) return `A batch takes at most ${MAX_BATCH_CALLS} calls; with ${these} it would hold ${all.length}.`
  const bytes = size(batchCall(all).data)
  if (bytes > MAX_BATCH_BYTES) return `A batch takes at most ${MAX_BATCH_BYTES.toLocaleString('en-US')} bytes of data; with ${these} it would take ${bytes.toLocaleString('en-US')}.`
  return null
}

/** How a site's name shows: its origin, or a WalletConnect dapp's name. */
export const siteName = (i: Pick<BatchItem, 'origin' | 'via'>) => (i.via ? `${i.via} (through WalletConnect)` : i.origin)

/** The other sites whose calls the batch holds. */
export function otherSites(b: OpenBatch, origin: string): string[] {
  return [...new Set(b.items.filter((i) => i.origin !== origin).map(siteName))]
}

const newId = () => toHex(crypto.getRandomValues(new Uint8Array(16))).slice(2)

/** Adds a site's request to the Safe's batch; `waiter` answers the site once the batch is out. */
export function addToBatch(db: IDBDatabase, chain: number, safe: Address, item: Omit<BatchItem, 'id' | 'at'>, waiter?: Waiter): Promise<BatchItem> {
  return serial(async () => {
    const b = await openBatch(db, chain, safe)
    const why = noRoom(b.items, callsOf([item as BatchItem]))
    if (why) throw new Error(why)
    const it: BatchItem = { ...item, id: newId(), at: Date.now() }
    await write(db, chain, safe, [...b.items, it])
    if (waiter) waiters.set(it.id, waiter)
    notify()
    return it
  })
}

/** The member takes a site's request out of the batch: the site is told no. */
export function removeFromBatch(db: IDBDatabase, chain: number, safe: Address, id: string): Promise<void> {
  return serial(async () => {
    const b = await openBatch(db, chain, safe)
    const gone = b.items.filter((i) => i.id === id)
    await write(db, chain, safe, b.items.filter((i) => i.id !== id))
    failItems(gone, new RpcFail(CODE.rejected, 'the member took the call out of the batch'))
  })
}

/** The member discards the batch: every waiting site is told no. */
export function discardBatch(db: IDBDatabase, chain: number, safe: Address): Promise<void> {
  return serial(async () => {
    const b = await openBatch(db, chain, safe)
    await write(db, chain, safe, [])
    failItems(b.items, new RpcFail(CODE.rejected, 'the member discarded the batch'))
  })
}

/** The batch's items are signed: they leave the open batch (calls added since stay in it), and the
 * transaction is kept for wallet_getCallsStatus. */
export function closeSigned(db: IDBDatabase, chain: number, safe: Address, items: BatchItem[], signed: { hash: Hex; nonce: number; direct: boolean }): Promise<void> {
  return serial(async () => {
    const ids = new Set(items.map((i) => i.id))
    const b = await openBatch(db, chain, safe)
    await write(db, chain, safe, b.items.filter((i) => !ids.has(i.id)))
    const rec: SentBatch = {
      safeTxHash: signed.hash.toLowerCase() as Hex,
      chain,
      safe: getAddress(safe),
      nonce: signed.nonce,
      calls: callsOf(items).length,
      sites: items.map((i) => ({ origin: i.origin, ...(i.appId !== undefined ? { appId: i.appId } : {}) })),
      direct: signed.direct,
      at: Date.now(),
    }
    for (const old of await sentBatches(db)) if (Date.now() - old.at > KEEP_SENT_MS) await remove(db, 'settings', `${SENT}${old.safeTxHash}`)
    await putSetting(db, `${SENT}${rec.safeTxHash}`, rec)
    notify()
  })
}

async function sentBatches(db: IDBDatabase): Promise<SentBatch[]> {
  return (await all<{ key: string; value: SentBatch }>(db, 'settings', IDBKeyRange.bound(SENT, `${SENT}${LAST}`))).map((r) => r.value)
}

// --- the relayer's quote ---

/** The relayer's quote for the calls as one SafeTx at the Safe's next free nonce. */
export async function quoteBatch(env: Env, chain: number, safe: Address, calls: Call[]): Promise<Quoted> {
  if (calls.length === 1) return quoteCall(env, chain, safe, calls[0])
  const ctx = await ctxFor(env.db, chain)
  const safeNonce = Number(await ctx.client.readContract({ address: safe, abi: SAFE_ABI, functionName: 'nonce' }))
  return adminQuote(env, chain, safe, batchCall(calls), await nextNonce(env, chain, safe, safeNonce))
}

// --- EIP-5792 ---

/** wallet_getCapabilities: atomic batches on the site's chain, for its Safe only. */
export function capabilities(site: Pick<Site, 'chain' | 'safe'>, ps: unknown[]): Record<string, unknown> {
  const a = ps[0]
  if (a !== undefined && a !== null && !(typeof a === 'string' && isAddress(a, { strict: false }) && isAddressEqual(a, site.safe))) {
    throw new RpcFail(4100, `${printable(a, 50)} isn’t this site’s account`)
  }
  const asked = ps[1]
  if (Array.isArray(asked)) {
    const ours = asked.some((c) => {
      try {
        return BigInt(c as string) === BigInt(site.chain)
      } catch {
        return false
      }
    })
    if (!ours) return {}
  }
  return { [toHex(site.chain)]: { atomic: { status: 'supported' }, atomicBatch: { supported: true } } }
}

/** Whether the site gave `id` to calls of this Safe before: in its batch, or sent. */
async function idTaken(db: IDBDatabase, origin: string, site: Pick<Site, 'chain' | 'safe'>, id: string): Promise<boolean> {
  if ((await openBatch(db, site.chain, site.safe)).items.some((i) => i.origin === origin && i.appId === id)) return true
  return (await sentBatches(db)).some((r) => r.chain === site.chain && isAddressEqual(r.safe, site.safe) && r.sites.some((s) => s.origin === origin && s.appId === id))
}

/** wallet_sendCalls's calls, checked as every call is (dapp.ts, plan), or RpcFail. */
export async function sendCallsWant(db: IDBDatabase, origin: string, site: Pick<Site, 'chain' | 'safe'>, ps: unknown[]): Promise<{ kind: 'calls'; calls: Call[]; id?: string }> {
  const b = ps[0] as Record<string, any> | undefined
  if (!b || typeof b !== 'object' || Array.isArray(b)) throw new RpcFail(CODE.params, 'wallet_sendCalls needs a batch with calls')
  if (b.chainId !== undefined && b.chainId !== null) {
    let c: bigint
    try {
      c = BigInt(b.chainId)
    } catch {
      throw new RpcFail(CODE.params, 'the chainId is not a number')
    }
    if (c !== BigInt(site.chain)) {
      // an L2 this app knows: sites connect on Sepolia only this round, which the refusal says
      throw siteL2Refusal(origin, c, CODE_5792.unsupportedChain) ?? new RpcFail(CODE_5792.unsupportedChain, `the calls are for chain ${printable(b.chainId, 30)}; this site’s Safe is on ${site.chain}`)
    }
  }
  // none is supported: a capability counts as required unless it says it is optional
  const required = (caps: unknown, where: string) => {
    for (const [name, cap] of Object.entries(caps && typeof caps === 'object' ? caps : {})) {
      if (!(cap && typeof cap === 'object' && (cap as { optional?: unknown }).optional === true)) throw new RpcFail(CODE.capability, `${where}capability ${printable(name, 40)} is not supported`)
    }
  }
  required(b.capabilities, '')
  if (Array.isArray(b.calls)) {
    if (b.calls.length > MAX_BATCH_CALLS) throw new RpcFail(CODE_5792.tooLarge, `at most ${MAX_BATCH_CALLS} calls in a batch`)
    b.calls.forEach((c: any, i: number) => required(c && typeof c === 'object' ? c.capabilities : undefined, `call ${i + 1}: `))
  }
  let id: string | undefined
  if (b.id !== undefined && b.id !== null) {
    if (typeof b.id !== 'string' || b.id === '' || b.id.length > 8194) throw new RpcFail(CODE.params, 'the id is a string of at most 4096 bytes')
    if (await idTaken(db, origin, site, b.id)) throw new RpcFail(CODE_5792.duplicateId, 'a batch with this id exists already')
    id = b.id
  }
  const p = plan('wallet_sendCalls', ps, undefined, { chain: site.chain, safe: site.safe, batches: true })
  if (p.kind !== 'tx') throw new RpcFail(CODE.internal, 'wallet_sendCalls didn’t give calls')
  const bytes = size(batchCall(p.calls).data)
  if (bytes > MAX_BATCH_BYTES) throw new RpcFail(CODE_5792.tooLarge, `the calls’ data takes ${bytes} bytes; a batch takes at most ${MAX_BATCH_BYTES}`)
  return { kind: 'calls', calls: p.calls, ...(id !== undefined ? { id } : {}) }
}

/** What following a sent batch needs: the relayer's view of it, the chain and the queues
 * (ExecutionSource), and a receipt. */
export interface StatusSource extends ExecutionSource {
  relayer(hash: Hex): Promise<RelayedView | null>
  receipt(tx: Hex): Promise<RawReceipt | null>
}

/** wallet_getCallsStatus's answer for a sent batch, under the id the site has for it. A batch the
 * relayer refused counts as not going on chain (400): it doesn't send it again on its own. */
export async function statusOf(rec: SentBatch, id: string, src: StatusSource) {
  const v = await src.relayer(rec.safeTxHash)
  let exec: Execution = v?.status === 'included' && v.txHash ? { state: 'executed', tx: v.txHash } : await findExecution(rec, src)
  if (exec.state === 'pending' && v?.status === 'refused') exec = { state: 'replaced' }
  const receipt = exec.state === 'executed' ? await src.receipt(exec.tx) : null
  return { ...callsStatus(rec, exec, receipt), id }
}

/** wallet_getCallsStatus for a site: only the ids it was given (or gave) for this Safe's batches. */
export async function callsStatusOf(env: Env, origin: string, site: Pick<Site, 'chain' | 'safe'>, ps: unknown[]): Promise<unknown> {
  const id = ps[0]
  if (typeof id !== 'string' || !id) throw new RpcFail(CODE.params, 'wallet_getCallsStatus needs a batch’s id')
  // its calls are in the open batch, not signed yet
  if ((await openBatch(env.db, site.chain, site.safe)).items.some((i) => i.origin === origin && i.appId === id)) {
    return { version: '2.0.0', id, chainId: toHex(site.chain), atomic: true, status: 100 }
  }
  const rec = (await sentBatches(env.db)).find(
    (r) => r.chain === site.chain && isAddressEqual(r.safe, site.safe) && r.sites.some((s) => s.origin === origin && (s.appId !== undefined ? s.appId === id : r.safeTxHash === id.toLowerCase())),
  )
  if (!rec) throw new RpcFail(CODE.unknownBundle, 'no batch with this id')
  const ctx = await ctxFor(env.db, rec.chain)
  const q = await queuesFor(env.db, rec.chain)
  return statusOf(rec, id, {
    relayer: (h) => relayed(env, h),
    safeNonce: async () => Number(await ctx.client.readContract({ address: rec.safe, abi: SAFE_ABI, functionName: 'nonce' })),
    serviceTx: async (h) => {
      try {
        const t = (await transaction(q, h)).value
        return { isExecuted: !!t.isExecuted, transactionHash: t.transactionHash ?? null }
      } catch (e) {
        if (e instanceof ServiceError && e.status === 404) return null
        throw e
      }
    },
    executedAt: async (n) => (await atNonce(q, rec.safe, n)).value.filter((t) => t.isExecuted).map((t) => t.safeTxHash),
    receipt: async (tx) => (await ctx.client.request({ method: 'eth_getTransactionReceipt', params: [tx] } as any)) as RawReceipt | null,
  })
}
