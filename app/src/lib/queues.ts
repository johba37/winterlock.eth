// A Safe's two queues of proposals and confirmations (#47): the relayer's (relayer/src/queue.ts),
// in the shapes of Safe's Transaction Service, and Safe's service itself.
//
// The rule (docs/decisions.md, "2026-12-10: the relayer first"): this browser gives a one-time
// signature out only once the relayer's queue has recorded it. Safe's service then gets a copy, best
// effort, for co-owners who use Safe's app. So the relayer's list holds every signature this
// browser's key trees gave out, and the stale-log check (stale.ts) can rely on it and the chain
// when Safe's service doesn't answer.
//
// Safe's service can be switched off (Settings, services.ts): the queues are then the relayer's
// alone, and nothing is read from or copied to Safe's service. So on a chain it doesn't serve
// (chains.ts: service null, the L2 test networks): there the relayer's queue is the only queue.
//
// Reads ask both and merge them by SafeTx hash, with the union of the confirmations; each
// transaction and confirmation says where it is held. A queue that doesn't answer is reported
// next to what the other one gave. Everything is decoded and checked as before: neither queue is
// trusted for more than holding public data. Where the two list different fields under one hash,
// the reads that are given the core's hash (FieldsHash) keep the fields that hash to it.

import type { Address } from 'viem'
import { type ChainConfig, chainById } from './chains'
import { noSafeAppLine } from './l2'
import type { Hex } from './db'
import { Refused } from './keylog'
import { type QueueLimits, cachedTerms, relayerUrl } from './relayer'
import { SAFE_SERVICE_ID, serviceOn } from './services'
import type { SafeTx } from './safe'
import { DirectWriter, SAFE_SERVICE, Service, ServiceError, type ServiceTx, type ServiceWriter, type Source, writerFor } from './service'

export const RELAYER_QUEUE = 'The relayer’s queue'

/** Settings' Relayer panel on where proposals and confirmations go (#85), in one place (wl-market
 * reads them). */
export const QUEUE_TEXTS = {
  /** the Relayer panel's queues (data-testid="queue-hosts", data-queues="two"): Safe's service on,
   * and run on each chain; `on`, the chains it runs on where it doesn't run on all */
  queuesTwo: (queue: string, service: string, on?: string) =>
    `Proposals and confirmations go to two queues: first the relayer’s, at ${queue}, which must record each signature before this browser gives it out; then a copy to Safe’s Transaction Service, at ${service}${on ? ` (on ${on})` : ''}, for co-signers who use Safe’s app. Before it signs, this browser reads both and the chain for signatures it doesn’t know of.`,
  /** after queuesTwo: the chains Safe's service doesn't run on (data-queues="two") */
  queuesNoServiceOn: (chains: string) => `On ${chains}, Safe runs no Transaction Service: there the relayer’s queue is the only one.`,
  /** data-queues="one": Safe's service switched off (nothing more is said of it), or run on none
   * of the chains (queuesNoService follows) */
  queuesOne: (queue: string) =>
    `Proposals and confirmations go to one queue, the relayer’s, at ${queue}, which must record each signature before this browser gives it out. Before it signs, this browser reads that queue and the chain for signatures it doesn’t know of.`,
  /** after queuesOne where Safe's service is on but runs on none of the chains */
  queuesNoService: (chains: string) => `Safe runs no Transaction Service on ${chains}.`,
}

const hostOf = (u: string) => {
  try {
    return new URL(u).host
  } catch {
    return u
  }
}

/** "A", "A and B", "A, B and C". */
const listed = (names: string[]) => (names.length < 2 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`)

/**
 * Where proposals and confirmations go, as queuesAt does it, said for Settings' Relayer panel: the
 * relayer's queue at `relayer`, and a copy to Safe's service while it is switched on (`safeService`;
 * on until read) on those of `chains` it runs on. Switched off, the sentence doesn't mention it.
 * `two`: two queues on some chain; `codes`: the hosts in the text, which the panel sets as code.
 */
export function queueHosts(chains: ChainConfig[], relayer: string, safeService: boolean | undefined): { text: string; two: boolean; codes: string[] } {
  const served = chains.filter((c) => c.service)
  const unserved = chains.filter((c) => !c.service)
  const names = (cs: ChainConfig[]) => listed(cs.map((c) => c.name))
  const queue = `${hostOf(relayer)}/queue/…`
  const service = [...new Set(served.map((c) => hostOf(c.service!)))].join(', ')
  const on = safeService !== false
  if (on && served.length > 0)
    return {
      text: QUEUE_TEXTS.queuesTwo(queue, service, unserved.length ? names(served) : undefined) + (unserved.length ? ` ${QUEUE_TEXTS.queuesNoServiceOn(names(unserved))}` : ''),
      two: true,
      codes: [queue, service],
    }
  return { text: QUEUE_TEXTS.queuesOne(queue) + (on && unserved.length ? ` ${QUEUE_TEXTS.queuesNoService(names(unserved))}` : ''), two: false, codes: [queue] }
}

export interface Queues {
  chainId: number
  relayerUrl: string
  /** the relayer's queue on the chain, or null if this relayer keeps none there */
  relayer: { read: Service; write: ServiceWriter } | null
  /** its limits, as its terms name them (null if they don't) */
  limits?: QueueLimits | null
  /** Safe's service on the chain, or null while the member has it switched off or where it runs
   * none */
  service: { read: Service; write: ServiceWriter } | null
}

/** The queues on a chain, with the relayer at `relayerUrl`. Its terms name its queue's path; if
 * they can't be read, the usual path is taken, and its reads then say it doesn't answer. Safe's
 * service is one of them where `safeService` and the chain has one. */
export async function queuesAt(relayerUrl: string, chainId: number, safeService = true): Promise<Queues> {
  let base: string | null = `${relayerUrl}/queue/${chainId}/api`
  let limits: QueueLimits | null = null
  try {
    const terms = await cachedTerms(relayerUrl)
    const c = terms.chains.find((x) => x.chainId === chainId)
    base = c?.queue ? `${relayerUrl}${c.queue}` : null
    limits = terms.queueLimits ?? null
  } catch {
    /* the relayer doesn't answer now: keep the usual path */
  }
  const svc = chainById(chainId).service
  return {
    chainId,
    relayerUrl,
    relayer: base ? { read: new Service(base, RELAYER_QUEUE), write: new DirectWriter(base, RELAYER_QUEUE) } : null,
    limits,
    service: safeService && svc ? { read: new Service(svc), write: writerFor(svc) } : null,
  }
}

/** The queues on a chain, with the relayer this browser uses. */
export async function queuesFor(db: IDBDatabase, chainId: number): Promise<Queues> {
  return queuesAt(await relayerUrl(db), chainId, await serviceOn(db, SAFE_SERVICE_ID))
}

/** Why a queue's answer is missing, as one line. */
const why = (e: unknown) => (e instanceof Error ? e.message : String(e))

export interface Away {
  source: Source
  error: string
}

export interface Answer<T> {
  value: T
  /** the queues that didn't answer */
  away: Away[]
}

/** What `f` gives from each queue that answers; throws if none does. */
async function ask<T>(q: Queues, f: (s: Service) => Promise<T>): Promise<{ got: { source: Source; value: T }[]; away: Away[] }> {
  const asked: { source: Source; p: Promise<T> }[] = [
    ...(q.relayer ? [{ source: 'relayer' as const, p: f(q.relayer.read) }] : []),
    ...(q.service ? [{ source: 'service' as const, p: f(q.service.read) }] : []),
  ]
  const settled = await Promise.allSettled(asked.map((a) => a.p))
  const got: { source: Source; value: T }[] = []
  const away: Away[] = q.relayer ? [] : [{ source: 'relayer', error: `The relayer at ${q.relayerUrl} keeps no queue on ${chainById(q.chainId).name}.` }]
  settled.forEach((r, i) => (r.status === 'fulfilled' ? got.push({ source: asked[i].source, value: r.value }) : away.push({ source: asked[i].source, error: why(r.reason) })))
  if (!got.length) throw new ServiceError(away.map((a) => a.error).join(' '))
  return { got, away }
}

const lower = (s: string | null | undefined) => (s ?? '').toLowerCase()

/** The transactions of several queues as one list, by SafeTx hash: each with the queues that hold
 * it, its confirmations the union of theirs, in nonce order. A confirmation listed by both queues is
 * one entry held by both; one a queue lists twice stays listed twice (the checks count it once).
 * The confirmations are in the order they were submitted, and a transaction's submission is the
 * earliest either queue gives: a queue that learns of it later moves nothing in the lists. The
 * fields are the first queue's (mergeChecked keeps those that hash to the hash); the app checks
 * them against the hash as before. */
export function merge(lists: { source: Source; txs: ServiceTx[] }[]): ServiceTx[] {
  const byHash = new Map<string, ServiceTx>()
  for (const { source, txs } of lists) {
    for (const t of txs) {
      const confs = (t.confirmations ?? []).map((c) => ({ ...c, held: [source] }))
      const have = byHash.get(lower(t.safeTxHash))
      if (!have) {
        byHash.set(lower(t.safeTxHash), { ...t, held: [source], confirmations: confs })
        continue
      }
      if (!have.held!.includes(source)) have.held!.push(source)
      // the relayer's queue lets an old transaction's data go: the other queue's copy has it
      if (have.dataDropped && !t.dataDropped) {
        have.data = t.data
        delete have.dataDropped
      }
      for (const c of confs) {
        // the same owner and signature, not matched to this queue yet: a copy this queue lists
        // twice is matched to a second copy, not to the first one again
        const same = have.confirmations!.find((x) => lower(x.owner) === lower(c.owner) && lower(x.signature) === lower(c.signature) && !x.held!.includes(source))
        if (same) {
          same.held!.push(source)
          same.submissionDate = earliest(same.submissionDate, c.submissionDate)
        } else have.confirmations!.push(c)
      }
      // an execution either one saw
      have.isExecuted ||= t.isExecuted
      have.transactionHash ??= t.transactionHash
      have.isSuccessful ??= t.isSuccessful
      have.executionDate ??= t.executionDate
      have.proposer ??= t.proposer
      have.submissionDate = earliest(have.submissionDate, t.submissionDate)
      // Safe's service's index of an execution's signatures (stale.ts reads them)
      const indexed = (t as { signatures?: Hex | null }).signatures
      if (indexed && !(have as { signatures?: Hex | null }).signatures) (have as { signatures?: Hex | null }).signatures = indexed
    }
  }
  const out = [...byHash.values()]
  // stable: those without a date keep their place after those with one
  for (const t of out) t.confirmations = [...t.confirmations!].sort((a, b) => byDate(a.submissionDate, b.submissionDate))
  return out.sort(inOrder)
}

/** A date a queue gives, in ms; none (or unreadable) after every other. */
const when = (s: string | null | undefined) => {
  const n = Date.parse(s ?? '')
  return Number.isNaN(n) ? Infinity : n
}
const byDate = (a: string | null | undefined, b: string | null | undefined) => {
  const x = when(a)
  const y = when(b)
  return x === y ? 0 : x < y ? -1 : 1
}
/** The earlier of two dates a queue gives, the one there is if only one is. */
const earliest = (a: string | undefined, b: string | undefined) => (byDate(a, b) <= 0 ? (a ?? b) : b)

const inOrder = (a: ServiceTx, b: ServiceTx) => Number(a.nonce) - Number(b.nonce) || byDate(a.submissionDate, b.submissionDate)

/** The core's SafeTx hash of a listing's fields (flows.ts's listingHash), or null where they don't
 * make a SafeTx. */
export type FieldsHash = (t: ServiceTx) => Promise<Hex | null>

/** The fields a SafeTx hash covers, as a queue lists them. */
const FIELDS = ['to', 'value', 'data', 'operation', 'safeTxGas', 'baseGas', 'gasPrice', 'gasToken', 'refundReceiver', 'nonce'] as const
const fieldsKey = (t: ServiceTx) => FIELDS.map((f) => lower(String(t[f] ?? (f === 'data' ? '0x' : '')))).join('|')

/**
 * As merge, but where the queues list different fields under one SafeTx hash, it keeps fields that
 * hash to it (`hashOf`, the core's hash): the merged ones first (merge's: the first queue's, with
 * the other's data where the first let it go), then each queue's own listing in turn. Where none
 * does, the merged fields stay, and the app shows them as differing and signs nothing. A queue that
 * lies about an honest transaction's fields then can't hide it while the other queue lists it
 * right. Either way the transaction names the queues whose listing differs from the fields kept
 * (`otherFields`), for the screens to say so. The confirmations are the union either way: they
 * count only through the checks against the hash (confirmations.ts).
 */
export async function mergeChecked(lists: { source: Source; txs: ServiceTx[] }[], hashOf: FieldsHash): Promise<ServiceTx[]> {
  const merged = merge(lists)
  const listings = new Map<string, { source: Source; t: ServiceTx }[]>()
  for (const { source, txs } of lists) for (const t of txs) if (!t.dataDropped) listings.set(lower(t.safeTxHash), [...(listings.get(lower(t.safeTxHash)) ?? []), { source, t }])
  await Promise.all(
    merged.map(async (m) => {
      const own = listings.get(lower(m.safeTxHash)) ?? []
      const seen = new Set<string>()
      const candidates = [m, ...own.map((l) => l.t)].filter((c) => !seen.has(fieldsKey(c)) && seen.add(fieldsKey(c)))
      // one set of fields: nothing to choose
      if (candidates.length < 2) return
      for (const c of candidates) {
        if (c.dataDropped) continue
        if (lower(await hashOf(c)) !== lower(m.safeTxHash)) continue
        if (c !== m) {
          for (const f of FIELDS) (m as unknown as Record<string, unknown>)[f] = c[f]
          delete m.dataDropped
        }
        break
      }
      const kept = fieldsKey(m)
      const other = [...new Set(own.filter((l) => fieldsKey(l.t) !== kept).map((l) => l.source))]
      if (other.length) m.otherFields = other
    }),
  )
  return merged.sort(inOrder)
}

const mergeWith = (lists: { source: Source; txs: ServiceTx[] }[], hashOf?: FieldsHash) => (hashOf ? mergeChecked(lists, hashOf) : Promise.resolve(merge(lists)))

/** The Safe's pending transactions from `fromNonce` on, from both queues; with `hashOf`, the
 * fields that hash to each one's hash where the queues differ (mergeChecked). */
export async function pending(q: Queues, safe: Address, fromNonce: number, hashOf?: FieldsHash): Promise<Answer<ServiceTx[]>> {
  const { got, away } = await ask(q, (s) => s.pending(safe, fromNonce))
  return { value: (await mergeWith(got.map((g) => ({ source: g.source, txs: g.value })), hashOf)).filter((t) => !t.isExecuted), away }
}

/** Refuses a transaction whose data no queue still holds: the relayer's queue lets it go 30 days
 * after its nonce was used (if it didn't see it executed), so its fields no longer give its hash. */
export function withData(t: ServiceTx): ServiceTx {
  if (t.dataDropped) throw new Refused(`No queue holds this transaction’s data any more: the relayer’s queue let it go once its nonce (${t.nonce}) had been used for a while. Its hash and confirmations remain; there is nothing to sign or send.`)
  return t
}

/** The transactions at one nonce, from both queues; `hashOf` as for pending. */
export async function atNonce(q: Queues, safe: Address, nonce: number, hashOf?: FieldsHash): Promise<Answer<ServiceTx[]>> {
  const { got, away } = await ask(q, (s) => s.atNonce(safe, nonce))
  return { value: await mergeWith(got.map((g) => ({ source: g.source, txs: g.value })), hashOf), away }
}

/** One transaction by its SafeTx hash, from the queues that hold it; `hashOf` as for pending.
 * Throws a ServiceError with status 404 if none of those that answer does. */
export async function transaction(q: Queues, hash: Hex, hashOf?: FieldsHash): Promise<Answer<ServiceTx>> {
  const { got, away } = await ask(q, (s) =>
    s.transaction(hash).catch((e) => {
      if (e instanceof ServiceError && e.status === 404) return null
      throw e
    }),
  )
  const held = got.filter((g) => g.value) as { source: Source; value: ServiceTx }[]
  if (!held.length) {
    if (away.length) throw new ServiceError(`No queue that answers holds ${hash}. ${away.map((a) => a.error).join(' ')}`)
    throw new ServiceError(`Neither the relayer’s queue nor ${SAFE_SERVICE} holds ${hash}.`, 404)
  }
  return { value: (await mergeWith(held.map((g) => ({ source: g.source, txs: [g.value] })), hashOf))[0], away }
}

/** Whether either queue holds a transaction with this SafeTx hash. */
export async function holds(q: Queues, hash: Hex): Promise<boolean> {
  try {
    await transaction(q, hash)
    return true
  } catch (e) {
    if (e instanceof ServiceError && e.status === 404) return false
    throw e
  }
}

// --- writes: the relayer first ---

/** The relayer's queue, which a signature must reach before it goes anywhere else. */
function relayerFirst(q: Queues): { read: Service; write: ServiceWriter } {
  if (!q.relayer)
    throw new Refused(
      `The relayer at ${q.relayerUrl} keeps no queue on ${chainById(q.chainId).name}. This browser gives a signature out only once the relayer has recorded it: use a relayer that keeps one (Settings).`,
    )
  return q.relayer
}

/** A write to the relayer's queue, asked again while it says to wait, at most three times: its rate
 * limit (429), or busy (503, with Retry-After). Its other refusals stop the flow: the signature
 * then went to no one. */
async function toRelayer(write: () => Promise<void>, step: (label: string) => void): Promise<void> {
  for (let i = 0; ; i++) {
    try {
      return await write()
    } catch (e) {
      const wait = e instanceof ServiceError && (e.status === 429 || (e.status === 503 && e.retryAfter !== undefined))
      if (wait && i < 3) {
        const s = Math.min((e as ServiceError).retryAfter ?? 20, 60)
        step(`The relayer’s queue asks to wait ${s} seconds (${(e as ServiceError).status === 429 ? 'its rate limit' : 'busy'}): asking again then`)
        await new Promise((ok) => setTimeout(ok, s * 1000))
        continue
      }
      throw new Refused(`${why(e)} This browser gave the signature to no one else.`)
    }
  }
}

/** A copy for Safe's service: its refusal or silence is a note, not an error. Switched off, or on a
 * chain it doesn't serve, it gets none. */
async function mirror(q: Queues, write: (w: ServiceWriter) => Promise<void>): Promise<string | undefined> {
  if (!chainById(q.chainId).service) return noSafeAppLine(chainById(q.chainId).name)
  if (!q.service) return `${SAFE_SERVICE} is switched off in Settings: it got no copy, and co-signers who use Safe’s app don’t see it there. The relayer’s queue holds it.`
  const w = q.service.write
  try {
    await write(w)
    return undefined
  } catch (e) {
    return `${SAFE_SERVICE} didn’t take it (${why(e)}). The relayer’s queue holds it; co-signers who use Safe’s app don’t see it there.`
  }
}

export interface Posted {
  /** why Safe's service has no copy, if it hasn't */
  mirror?: string
}

/** A proposal, signed by `sender`: the relayer's queue records it, then Safe's service gets it. */
export async function postProposal(q: Queues, safe: Address, tx: SafeTx, hash: Hex, sender: Address, signature: Hex, step: (label: string) => void): Promise<Posted> {
  const r = relayerFirst(q)
  step('Recording it in the relayer’s queue')
  await toRelayer(() => r.write.propose(safe, tx, hash, sender, signature), step)
  if (q.service) step(`Proposing it at ${SAFE_SERVICE} too`)
  return { mirror: await mirror(q, (w) => w.propose(safe, tx, hash, sender, signature)) }
}

/** A confirmation by `owner`: the relayer's queue records it, then Safe's service gets it. A queue
 * that doesn't hold the transaction yet (proposed at the other one) gets it as a proposal with
 * this signature: the queue recomputes its hash from the fields. */
export async function postConfirmation(q: Queues, safe: Address, tx: SafeTx, hash: Hex, owner: Address, signature: Hex, step: (label: string) => void): Promise<Posted> {
  const r = relayerFirst(q)
  const confirmOrPropose = async (w: ServiceWriter) => {
    try {
      await w.confirm(hash, signature)
    } catch (e) {
      if (!(e instanceof ServiceError && e.status === 404)) throw e
      await w.propose(safe, tx, hash, owner, signature)
    }
  }
  step('Recording the confirmation in the relayer’s queue')
  await toRelayer(() => confirmOrPropose(r.write), step)
  if (q.service) step(`Sending it to ${SAFE_SERVICE} too`)
  return { mirror: await mirror(q, confirmOrPropose) }
}

/** A cancel, as the relayer's queue counts one (relayer/src/queue.ts): to the Safe itself, nothing
 * sent, no data, a call. */
export const isQueueCancel = (safe: Address, t: { to: string; value: string | bigint; data: string | null; operation: number }) =>
  lower(t.to) === lower(safe) && BigInt(t.value) === 0n && (t.data ?? '0x') === '0x' && Number(t.operation) === 0

/**
 * Refuses before a one-time key signs a proposal by `owner` that the relayer's queue couldn't
 * take, with the limits its terms name (else 5 a nonce): at most `perNonce` transactions at a
 * nonce and `perOwnerPerNonce` of one owner, cancels apart and at most `cancelsPerOwnerPerNonce`
 * of one owner. A refusal after signing would leave the nonce's key used for nothing. The same
 * transaction there already is a confirmation, which always has room.
 */
export async function roomAt(q: Queues, safe: Address, tx: SafeTx, hash: Hex, owner: Address): Promise<void> {
  const r = relayerFirst(q)
  const L: QueueLimits = q.limits ?? { perNonce: 5 }
  const nonce = Number(tx.nonce)
  const there = await r.read.atNonce(safe, nonce)
  if (there.some((t) => lower(t.safeTxHash) === lower(hash))) return
  const mine = (t: ServiceTx) => lower(t.proposer) === lower(owner)
  const cancel = (t: ServiceTx) => isQueueCancel(safe, t)
  if (L.cancelsApart && isQueueCancel(safe, { ...tx, value: tx.value, data: tx.data })) {
    const n = there.filter((t) => cancel(t) && mine(t)).length
    if (n >= (L.cancelsPerOwnerPerNonce ?? 1)) throw new Refused(`The relayer’s queue holds a rejection of yours at nonce ${nonce} already: confirm that one.`)
    return
  }
  const counted = L.cancelsApart ? there.filter((t) => !cancel(t)) : there
  if (counted.length >= L.perNonce)
    throw new Refused(`The relayer’s queue holds ${counted.length} transactions at nonce ${nonce}, its most for one nonce. Confirm one of them, or reject them all${L.cancelsApart ? ': a rejection still has room' : ''}.`)
  const yours = counted.filter(mine).length
  if (L.perOwnerPerNonce !== undefined && yours >= L.perOwnerPerNonce)
    throw new Refused(`The relayer’s queue holds ${yours} proposals of yours at nonce ${nonce}, its most for one signer. Propose at the next nonce, or reject them${L.cancelsApart ? ': a rejection still has room' : ''}.`)
}
