// Safe's Transaction Service (service.py): the queue, proposals and confirmations. The app reads
// and writes straight from the browser, without an API key: on 2026-11-07 the Sepolia service
// allowed any origin and answered reads and writes without one, within a rate limit of 5,000
// requests per window for callers without a key. Writes go through a ServiceWriter, so another way
// to post (a proxy holding a key, or links between members) can replace it without touching the
// flows.
//
// The service holds public data only. The app decodes and checks everything it gets from it.
//
// The relayer keeps a queue in the same shapes (relayer/src/queue.ts, #47), so the same client
// reads and writes it under another name; queues.ts asks both and writes to the relayer's first.

import type { Address } from 'viem'
import type { Hex } from './db'
import { type SafeTx, toService } from './safe'

export class ServiceError extends Error {
  constructor(
    message: string,
    readonly status?: number,
    /** seconds to wait before asking again, when it named them (a rate limit) */
    readonly retryAfter?: number,
  ) {
    super(message)
  }
}

/** Safe's Transaction Service, by the name the app gives it in messages. */
export const SAFE_SERVICE = 'Safe’s Transaction Service'

/** Where a transaction or a confirmation is held: the relayer's queue, Safe's service, or both
 * (queues.ts merges the two). */
export type Source = 'relayer' | 'service'

export interface ServiceTx {
  safe: Address
  to: Address
  value: string
  data: Hex | null
  operation: number
  safeTxGas: string | number
  baseGas: string | number
  gasPrice: string
  gasToken: Address
  refundReceiver: Address
  nonce: string | number
  safeTxHash: Hex
  proposer?: Address
  isExecuted: boolean
  isSuccessful?: boolean | null
  transactionHash?: Hex | null
  confirmationsRequired?: number
  confirmations?: { owner: Address; signature: Hex | null; signatureType?: string; submissionDate?: string; held?: Source[] }[]
  submissionDate?: string
  executionDate?: string | null
  /** the relayer's queue let its data go (30 days after its nonce was used): `data` is null, and
   * the fields no longer give its hash */
  dataDropped?: boolean
  /** set by queues.ts's merge */
  held?: Source[]
  /** set by queues.ts's mergeChecked: the queues that list other fields under this SafeTx hash
   * than the ones it keeps */
  otherFields?: Source[]
}

export interface ServiceWriter {
  propose(safe: Address, tx: SafeTx, safeTxHash: Hex, sender: Address, signature: Hex): Promise<void>
  confirm(safeTxHash: Hex, signature: Hex): Promise<void>
}

async function request(name: string, base: string, method: string, path: string, body?: unknown): Promise<{ status: number; json: any; retryAfter?: number }> {
  let res: Response
  try {
    res = await fetch(base + path, {
      method,
      headers: body ? { 'Content-Type': 'application/json', Accept: 'application/json' } : { Accept: 'application/json' },
      body: body ? JSON.stringify(body) : undefined,
    })
  } catch (e) {
    throw new ServiceError(`${name} didn’t answer (${(e as Error).message})`)
  }
  const text = await res.text()
  let json: any = text
  try {
    json = text ? JSON.parse(text) : null
  } catch {
    /* keep the text */
  }
  const after = Number(res.headers.get('Retry-After'))
  return { status: res.status, json, retryAfter: Number.isFinite(after) && after > 0 ? after : undefined }
}

function detail(json: any): string {
  // the relayer's refusals are { error }
  if (json && typeof json === 'object' && typeof json.error === 'string') return json.error.slice(0, 400)
  const s = typeof json === 'string' ? json : JSON.stringify(json)
  return s.slice(0, 400)
}

export class Service {
  /** `name`: who it is, in messages (SAFE_SERVICE, or the relayer's queue). */
  constructor(
    readonly base: string,
    readonly name: string = SAFE_SERVICE,
  ) {}

  private async get(path: string): Promise<any> {
    const { status, json, retryAfter } = await request(this.name, this.base, 'GET', path)
    if (status !== 200) throw new ServiceError(`${this.name}: HTTP ${status}: ${detail(json)}`, status, retryAfter)
    return json
  }

  /** Whether the service has indexed the Safe (a new Safe takes a little while). */
  async knowsSafe(safe: Address): Promise<boolean> {
    const { status } = await request(this.name, this.base, 'GET', `/v1/safes/${safe}/`)
    return status === 200
  }

  async transaction(safeTxHash: Hex): Promise<ServiceTx> {
    return this.get(`/v2/multisig-transactions/${safeTxHash}/`)
  }

  /** A list, page after page along its `next` links (at most 20 pages). A page can hold fewer
   * rows than its limit (the relayer's queue stops a page at 2 MB), so only `next` says there is
   * more. */
  private async pages(first: string): Promise<ServiceTx[]> {
    const out: ServiceTx[] = []
    let path: string | null = first
    for (let page = 0; path && page < 20; page++) {
      const r: any = await this.get(path)
      out.push(...(r.results as ServiceTx[]))
      path = r.next ? new URL(r.next).pathname.replace(/^.*\/api/, '') + new URL(r.next).search : null
    }
    return out
  }

  /** Pending transactions from `fromNonce` on, in nonce order. */
  async pending(safe: Address, fromNonce: number): Promise<ServiceTx[]> {
    const all = await this.pages(`/v2/safes/${safe}/multisig-transactions/?executed=false&nonce__gte=${fromNonce}&limit=100&ordering=nonce`)
    return all.sort((a, b) => Number(a.nonce) - Number(b.nonce) || (a.submissionDate ?? '').localeCompare(b.submissionDate ?? ''))
  }

  /** Every transaction the service holds for the Safe at nonces in [from, to), executed or not. */
  async inRange(safe: Address, from: number, to: number): Promise<ServiceTx[]> {
    return this.pages(`/v2/safes/${safe}/multisig-transactions/?nonce__gte=${from}&nonce__lt=${to}&limit=100&ordering=nonce`)
  }

  async atNonce(safe: Address, nonce: number): Promise<ServiceTx[]> {
    return this.pages(`/v2/safes/${safe}/multisig-transactions/?nonce=${nonce}&limit=100`)
  }
}

/** Posts straight to the service, without a key. */
export class DirectWriter implements ServiceWriter {
  constructor(
    readonly base: string,
    readonly name: string = SAFE_SERVICE,
  ) {}

  async propose(safe: Address, tx: SafeTx, safeTxHash: Hex, sender: Address, signature: Hex) {
    const body = { ...toService(tx), contractTransactionHash: safeTxHash, sender, signature, origin: null }
    const { status, json, retryAfter } = await request(this.name, this.base, 'POST', `/v2/safes/${safe}/multisig-transactions/`, body)
    if (status !== 200 && status !== 201) throw new ServiceError(`${this.name} didn’t take the proposal: HTTP ${status}: ${detail(json)}`, status, retryAfter)
  }

  async confirm(safeTxHash: Hex, signature: Hex) {
    const { status, json, retryAfter } = await request(this.name, this.base, 'POST', `/v1/multisig-transactions/${safeTxHash}/confirmations/`, { signature })
    if (status !== 200 && status !== 201) throw new ServiceError(`${this.name} didn’t take the confirmation: HTTP ${status}: ${detail(json)}`, status, retryAfter)
  }
}

/** The writer for Safe's service on a chain. Development only: VITE_SERVICE_PROXY routes writes
 * through the Vite dev server's proxy (vite.config.ts), which adds a key from the environment. */
export function writerFor(base: string): ServiceWriter {
  const proxy = import.meta.env.DEV ? import.meta.env.VITE_SERVICE_PROXY : undefined
  if (proxy) return new DirectWriter(`${proxy}${new URL(base).pathname}`)
  return new DirectWriter(base)
}
