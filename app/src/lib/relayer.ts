// The relayer as the app uses it (relayer/README.md): a device's key tree for a Safe, which the
// relayer pays and adds to the Safe's next transaction through it; and the transactions of a Safe
// whose member's browser has no gas account (AdminOwner): a quote fixes the Safe's refund to the
// relayer, the owners sign that SafeTx, and the relayer sends it once they have.

import { type Address, type Hex, getAddress } from 'viem'
import type { SafeCreation } from './solo'
import { putSetting, setting } from './db'

/** The relayer this build uses until Settings names another: the one RELAYER_URL named at build
 * time (vite.config.ts), else one on this machine. */
export const DEFAULT_RELAYER = __DEFAULT_RELAYER__ || 'http://127.0.0.1:8547'

export async function relayerUrl(db: IDBDatabase): Promise<string> {
  return (await setting<string | null>(db, 'relayer')) ?? DEFAULT_RELAYER
}

export async function putRelayerUrl(db: IDBDatabase, url: string | null) {
  if (url !== null) {
    const u = new URL(url.trim())
    if (u.protocol !== 'https:' && !['localhost', '127.0.0.1'].includes(u.hostname)) throw new Error('Use an https:// URL.')
    url = u.origin
  }
  await putSetting(db, 'relayer', url)
}

export interface SetupRequest {
  chainId: number
  safe: Address
  firstAdmin: { verifier: Address; key: Hex }
  /** AdminOwner's code the owner is a proxy to: the owner's address follows from it and the first
   * admin key, and the relayer serves each version of the owner by it */
  ownerCode: Address
  /** the admin operations' calls the chain hasn't applied, in order */
  operations: Hex[]
  enroll: Hex
  /** a Safe that isn't deployed yet: its parameters, and the relayer creates it first (lib/solo.ts) */
  safeCreation?: SafeCreation
}

export interface SetupView {
  id: Hex
  chainId: number
  owner: Address
  safe: Address
  status: 'waiting' | 'sent' | 'included' | 'refused'
  reason?: string
  txHash?: Hex
  gasCost?: string
  /** at the relayer's cost for good (a test network) */
  free?: boolean
  /** the first balance it gives the Safe, in USDC's millionths, and once included whether it did */
  grant?: { usdc: string; given?: boolean }
}

/** The relayer's refusal, with its HTTP status. */
export class RelayerError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message)
  }
}

async function call<T>(url: string, path: string, body?: unknown): Promise<T> {
  let res: Response
  try {
    res = await fetch(`${url}${path}`, body === undefined ? {} : { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
  } catch {
    throw new Error(`The relayer at ${url} doesn’t answer.`)
  }
  const json = await res.json().catch(() => ({}))
  if (!res.ok) throw new RelayerError(json.error ? `The relayer: ${json.error}` : `The relayer answered ${res.status}.`, res.status)
  return json as T
}

export const askSetup = (url: string, req: SetupRequest) => call<SetupView>(url, '/setup', req)

/** An owner's admin operation as the relayer keeps it (relayer/src/admin-ops.ts, #28): kept once it
 * would apply on `chainId`, so it carries the owner's admin key's signature for its number. */
export interface RelayerOp {
  number: number
  call: Hex
  chainId: number
  createdAt: string
}

/** GET /admin-operations/{owner}: the operations of this owner that browsers handed in. */
/** GET /admin-operations/{owner}: the owner's list, and its first admin key once a setup or a
 * hand-in named it (#14): unchecked, as the relayer says it (`firstAdminOf` checks it). */
export const relayerOps = (url: string, owner: Address) =>
  call<{ owner: Address; firstAdmin?: { verifier: Address; key: Hex }; operations: RelayerOp[] }>(url, `/admin-operations/${owner}`)

/** POST /admin-operations: an answer, handed in as soon as the browser has it. 409: another
 * operation holds that number there. */
export const handInOps = (url: string, req: { chainId: number; firstAdmin: { verifier: Address; key: Hex }; ownerCode: Address; operations: { number: number; call: Hex }[] }) =>
  call<{ owner: Address; operations: RelayerOp[] }>(url, '/admin-operations', req)
export const setupStatus = (url: string, id: Hex) => call<SetupView>(url, `/setup/${id}`)
/** POST /admin-operations/apply (#39): the owner's handed-in operations that the chain hasn't
 * applied, sent now at the relayer's cost; the owner's next transaction through it pays it back.
 * A setup without a Safe: `setupStatus` follows it. */
export const askApply = (url: string, req: { chainId: number; owner: Address }) => call<SetupView>(url, '/admin-operations/apply', req)

/** GET /: the chains served, the account refunds go to, the fee, the setup terms. */
export interface RelayerTerms {
  chains: {
    chainId: number
    name: string
    currencies: { [c: string]: Address | null }
    /** a test network's setups at the relayer's cost for good: never the Safe's debt, no ETH needed */
    freeSetups?: boolean
    /** a first balance with a Safe's first setup there, in USDC's millionths */
    grant?: { usdc: string; perDay: number }
    /** its queue of proposals and confirmations on the chain, in Safe's service's shapes: a path
     * under the relayer's URL (queues.ts) */
    queue?: string
    /** its queue is the only one on the chain: Safe's app doesn't serve it */
    onlyQueue?: boolean
  }[]
  feeAccount: Address
  feeUsd: string
  usdDecimals: number
  /** its queue's limits (queues.ts checks the room at a nonce with them before a key signs) */
  queueLimits?: QueueLimits
  setup?: { perDay: number; perSafePerDay?: number; renewWithin?: number; minSafeBalance: string }
}

/** The relayer queue's limits, as GET / names them (relayer/src/queue.ts). */
export interface QueueLimits {
  /** transactions at one nonce, cancels apart if `cancelsApart` */
  perNonce: number
  /** of them, proposed by one owner */
  perOwnerPerNonce?: number
  /** a cancel (to the Safe, no value, no data, a call) doesn't count toward the two above */
  cancelsApart?: boolean
  cancelsPerOwnerPerNonce?: number
  /** nonces past the Safe's it takes */
  ahead?: number
  signatureBytes?: number
  sigsPerOwner?: number
  /** days a transaction's data is kept after its nonce was used, if the relayer didn't see it executed */
  keepDataDays?: number
}

export const relayerTerms = (url: string) => call<RelayerTerms>(url, '/')

/** What the relayer offers on a chain: its USDC, whether setups are free there (a test network),
 * and the first balance in USDC a Safe gets with its first setup (millionths). */
export interface ChainOffer {
  usdc: Address | null
  freeSetups: boolean
  grantUsdc: bigint | null
  /** the relayer's queue is the only one on the chain (its terms' onlyQueue) */
  onlyQueue: boolean
}

const termsRead = new Map<string, { at: number; terms: Promise<RelayerTerms> }>()

/** A relayer's terms, read at most every ten minutes (a failed read isn't kept). */
export function cachedTerms(url: string): Promise<RelayerTerms> {
  let o = termsRead.get(url)
  if (!o || Date.now() - o.at > 600_000) {
    o = { at: Date.now(), terms: relayerTerms(url) }
    termsRead.set(url, o)
    o.terms.catch(() => termsRead.delete(url))
  }
  return o.terms
}

/** The relayer's offer on a chain, its terms read at most every ten minutes. */
export async function chainOffer(db: IDBDatabase, chainId: number): Promise<ChainOffer> {
  const url = await relayerUrl(db)
  const c = (await cachedTerms(url)).chains.find((x) => x.chainId === chainId)
  return { usdc: c?.currencies.USDC ? getAddress(c.currencies.USDC) : null, freeSetups: !!c?.freeSetups, grantUsdc: c?.grant ? BigInt(c.grant.usdc) : null, onlyQueue: !!c?.onlyQueue }
}

/** A SafeTx as JSON, numbers as decimal strings (the relayer's parse.ts). */
export interface SafeTxJson {
  to: Address
  value: string
  data: Hex
  operation: number
  safeTxGas: string
  baseGas: string
  gasPrice: string
  gasToken: Address
  refundReceiver: Address
  nonce: string
}

export interface QuoteRequest {
  chainId: number
  safe: Address
  to: Address
  value: string
  data: Hex
  operation: number
  nonce?: string
  currency?: 'USDC' | 'ETH'
}

export interface Quote {
  chainId: number
  safe: Address
  safeTx: SafeTxJson
  safeTxHash: Hex
  currency: 'USDC' | 'ETH'
  token: Address | null
  decimals: number
  /** the most the Safe pays the relayer, in the currency's smallest unit, and as text */
  total: string
  totalText: string
  fee: string
  /** the gas of this Safe's setups the relayer paid for, in wei, which this transaction pays back */
  debt: string
  signers: Address[]
  estimate: { gas: string; callGas: string; gasPrice: string; ethUsd: string }
}

export interface RelayedView {
  id: Hex
  chainId: number
  safe: Address
  nonce: string
  status: 'waiting' | 'sent' | 'included' | 'refused'
  reason?: string
  currency: 'USDC' | 'ETH'
  safeTx: SafeTxJson
  txHash?: Hex
  callSuccess?: boolean
  payment?: string
  sentByOthers?: boolean
}

export const askQuote = (url: string, req: QuoteRequest) => call<Quote>(url, '/quote', req)
export const handIn = (url: string, req: { chainId: number; safe: Address; safeTx: SafeTxJson; signatures: Hex }) => call<RelayedView>(url, '/transactions', req)
export const relayedStatus = (url: string, id: Hex) => call<RelayedView>(url, `/transactions/${id}`)
