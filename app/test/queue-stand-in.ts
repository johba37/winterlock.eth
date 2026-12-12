// The queues for unit tests (#62): Safe's Transaction Service and the relayer's queue, in the shapes
// the app's client reads and writes (lib/service.ts), and the relayer around its queue: its terms,
// quotes and hand-ins (lib/relayer.ts). Both are Endpoints for stubNetwork (chain-stand-in.ts).
//
// A queue checks what is posted to it as the real ones do, against a ChainStandIn when it has one:
// the SafeTx hash of the fields (EIP-712, computed here), the signer from the signature itself (a
// contract signature's r, an ECDSA signature recovered), the sender, the Safe's owners, the
// signature checked by the owner contract or recovered; then each queue's own rules:
//   - the relayer's (relayer/src/queue.ts): a nonce from the Safe's to `ahead` past it; at a nonce
//     at most `perNonce` transactions, `perOwnerPerNonce` of one proposer, cancels apart and at most
//     `cancelsPerOwnerPerNonce` of one proposer (409); at most `sigsPerOwner` signatures of one owner
//     for a transaction; a signature of at most `signatureBytes`; a confirmation keeps every new
//     signature;
//   - Safe's service: no limits; an owner's first confirmation is kept and a later one dropped
//     (get_or_create), as flows.ts's keptCheck expects.
// `put` lists rows as they are, unchecked, for a queue that holds what it shouldn't.
// Faults: `down` (fetch fails), `failReads` and `failWrites` (an HTTP status), `rewrite` (each
// listing changed as it is answered: a queue that lies), `intercept` (any answer in its place).

import { type Address, type Hex, getAddress, hashMessage, hexToBytes, isAddressEqual, recoverAddress, toHex, zeroAddress } from 'viem'
import { chainById } from '../src/lib/chains'
import type { Quote, QueueLimits, QuoteRequest, RelayedView, RelayerTerms, SafeTxJson } from '../src/lib/relayer'
import { type SafeTx, fromService } from '../src/lib/safe'
import type { ServiceTx } from '../src/lib/service'
import { type ChainStandIn, type Endpoint, json, safeTxHashOf } from './chain-stand-in'

const lower = (s: string | null | undefined) => (s ?? '').toLowerCase()

/** The relayer's queue limits by default, as its configuration has them (relayer/src/config.ts). */
export const RELAYER_LIMITS: QueueLimits = { perNonce: 5, perOwnerPerNonce: 2, cancelsApart: true, cancelsPerOwnerPerNonce: 1, ahead: 16, signatureBytes: 8_192, sigsPerOwner: 4 }

/** A cancel as the relayer's queue counts one: to the Safe, nothing sent, no data, a call. */
const isCancel = (safe: string, t: { to: string; value: string | bigint; data: string | null; operation: number }) =>
  lower(t.to) === lower(safe) && BigInt(t.value) === 0n && (t.data ?? '0x') === '0x' && Number(t.operation) === 0

/** A SafeTx as a queue lists it. */
export function listing(safe: Address, tx: SafeTx, hash: Hex, more: Partial<ServiceTx> = {}): ServiceTx {
  return {
    safe: getAddress(safe),
    to: tx.to,
    value: tx.value.toString(),
    data: tx.data === '0x' ? null : tx.data,
    operation: tx.operation,
    safeTxGas: tx.safeTxGas.toString(),
    baseGas: tx.baseGas.toString(),
    gasPrice: tx.gasPrice.toString(),
    gasToken: tx.gasToken,
    refundReceiver: tx.refundReceiver,
    nonce: tx.nonce.toString(),
    safeTxHash: hash,
    isExecuted: false,
    confirmations: [],
    submissionDate: new Date().toISOString(),
    ...more,
  }
}

/** The owner a signature names or recovers to, for `hash`, or why it can't be read. */
export async function signerOf(hash: Hex, signature: Hex): Promise<{ owner: Address; kind: 'contract' | 'approved' | 'ecdsa' | 'eth-sign'; data: Hex } | string> {
  const b = hexToBytes(signature)
  if (b.length < 65) return 'a signature has at least 65 bytes'
  const v = b[64]
  const r = toHex(b.slice(0, 32))
  if (v === 0 || v === 1) {
    if (BigInt(r) >> 160n) return 'the signer in the signature is not an address'
    const owner = getAddress(toHex(b.slice(12, 32)))
    if (v === 1) return { owner, kind: 'approved', data: '0x' }
    if (b.length < 97 || BigInt(toHex(b.slice(32, 64))) !== 65n) return 'a contract signature, standalone, has its data at offset 65'
    if (BigInt(toHex(b.slice(65, 97))) !== BigInt(b.length - 97)) return 'the contract signature’s length doesn’t match its data'
    return { owner, kind: 'contract', data: toHex(b.slice(97)) }
  }
  if (b.length !== 65) return 'an ordinary key’s signature has 65 bytes'
  try {
    if (v === 27 || v === 28) return { owner: await recoverAddress({ hash, signature }), kind: 'ecdsa', data: signature }
    if (v === 31 || v === 32) {
      const sig = toHex(new Uint8Array([...b.slice(0, 64), v - 4]))
      return { owner: await recoverAddress({ hash: hashMessage({ raw: hash }), signature: sig }), kind: 'eth-sign', data: signature }
    }
  } catch {
    return 'the signature recovers no signer'
  }
  return `a signature’s v is 0, 1, 27, 28, 31 or 32, not ${v}`
}

/** What a write gave: its HTTP status and body. */
export interface Answer {
  status: number
  body: unknown
}

export interface QueueOptions {
  /** whose queue: the relayer's (with its limits) or Safe's service */
  kind: 'relayer' | 'service'
  /** its base URL, up to and including /api */
  base: string
  /** the chain it checks against; without one it checks the hash and the sender only */
  chain?: ChainStandIn
  chainId?: number
  /** the relayer's limits (RELAYER_LIMITS by default) */
  limits?: QueueLimits
}

/** A queue of proposals and confirmations, in the shapes of Safe's Transaction Service. */
export class QueueStandIn implements Endpoint {
  readonly kind: 'relayer' | 'service'
  readonly base: string
  readonly chainId: number
  limits: QueueLimits
  /** its listings by SafeTx hash (lower case), in the order they came */
  readonly rows = new Map<string, ServiceTx>()
  /** every write, with what it answered */
  readonly writes: { path: string; body: any; status: number }[] = []
  /** every read's path and query */
  readonly reads: string[] = []
  down = false
  /** every read answers with this HTTP status instead */
  failReads?: number
  /** every write answers with this HTTP status instead */
  failWrites?: number
  /** each listing as it is read: a queue that lies changes it here */
  rewrite?: (t: ServiceTx) => ServiceTx
  /** an answer in place of the queue's, or undefined */
  intercept?: (method: string, path: string, body: any) => Response | undefined

  constructor(private readonly o: QueueOptions) {
    this.kind = o.kind
    this.base = o.base.replace(/\/$/, '')
    this.chainId = o.chainId ?? o.chain?.id ?? 11155111
    this.limits = o.limits ?? RELAYER_LIMITS
  }

  /** Lists rows as they are, unchecked: a queue may hold anything. */
  put(...rows: ServiceTx[]) {
    for (const r of rows) this.rows.set(lower(r.safeTxHash), structuredClone(r))
  }

  get(hash: Hex): ServiceTx | undefined {
    return this.rows.get(lower(hash))
  }

  atNonce(safe: Address, nonce: number | bigint): ServiceTx[] {
    return [...this.rows.values()].filter((r) => lower(r.safe) === lower(safe) && BigInt(r.nonce) === BigInt(nonce))
  }

  /** A listed transaction executed, as the queue learns it. */
  executed(hash: Hex, transactionHash: Hex, successful = true) {
    const r = this.get(hash)
    if (!r) throw new Error(`the queue doesn't hold ${hash}`)
    Object.assign(r, { isExecuted: true, isSuccessful: successful, transactionHash, executionDate: new Date().toISOString() })
  }

  private refuse(status: number, message: string): Answer {
    // the relayer's refusals are { error }, Safe's service's { detail } or a list of reasons
    return { status, body: this.kind === 'relayer' ? { error: message } : { detail: message } }
  }

  /** The signer of `signature` for `hash` on `safe`, checked as the queue checks it, or a refusal. */
  private async check(safe: Address, hash: Hex, signature: Hex): Promise<{ owner: Address } | Answer> {
    if (this.kind === 'relayer' && this.limits.signatureBytes !== undefined && hexToBytes(signature).length > this.limits.signatureBytes)
      return this.refuse(413, `a signature has at most ${this.limits.signatureBytes} bytes here`)
    const c = await signerOf(hash, signature)
    if (typeof c === 'string') return this.refuse(422, c)
    const chain = this.o.chain
    if (!chain) return c
    const s = chain.safeNow(safe)
    if (!s) return this.refuse(404, `${safe} is not a Safe on ${chainById(this.chainId).name}`)
    if (!s.owners.some((o) => isAddressEqual(o, c.owner))) return this.refuse(422, `${c.owner} is not a signer of the Safe`)
    if (c.kind === 'contract') {
      const o = chain.ownerNow(c.owner)
      if (!o || !(await chain.accepts(o, hash, c.data))) return this.refuse(422, 'the signature doesn’t count')
    }
    if (c.kind === 'approved' && !s.approved.includes(`${lower(c.owner)}:${lower(hash)}`)) return this.refuse(422, 'the signature doesn’t count')
    return c
  }

  /** The Safe's nonce window (the relayer's): from the Safe's nonce to `ahead` past it. */
  private window(safe: Address, nonce: bigint): Answer | null {
    const s = this.o.chain?.safeNow(safe)
    if (!s) return null
    if (nonce < BigInt(s.nonce)) return this.refuse(422, `nonce ${nonce} is used: the Safe is at ${s.nonce}`)
    if (this.kind === 'relayer' && this.limits.ahead !== undefined && nonce > BigInt(s.nonce + this.limits.ahead))
      return this.refuse(422, `nonce ${nonce} is more than ${this.limits.ahead} past the Safe’s (${s.nonce})`)
    return null
  }

  /** Room at the nonce for a new proposal of `owner` (the relayer's limits), or the refusal. */
  private nonceRoom(safe: Address, tx: SafeTx, owner: Address): Answer | null {
    const L = this.limits
    const at = this.atNonce(safe, tx.nonce)
    const cancel = (t: { to: string; value: string | bigint; data: string | null; operation: number }) => L.cancelsApart && isCancel(safe, t)
    if (cancel(tx)) {
      const mine = at.filter((t) => cancel(t) && lower(t.proposer) === lower(owner)).length
      if (mine >= (L.cancelsPerOwnerPerNonce ?? 1)) return this.refuse(409, `the queue holds ${mine} cancel of ${owner} at nonce ${tx.nonce}, as many as it keeps of one signer (queueCancelsPerOwnerPerNonce): confirm that one`)
      return null
    }
    const others = at.filter((t) => !cancel(t))
    if (others.length >= L.perNonce) return this.refuse(409, `the queue holds ${others.length} transactions of this Safe at nonce ${tx.nonce}, as many as it keeps (queuePerNonce); a cancel still has room`)
    const mine = others.filter((t) => lower(t.proposer) === lower(owner)).length
    if (L.perOwnerPerNonce !== undefined && mine >= L.perOwnerPerNonce)
      return this.refuse(409, `the queue holds ${mine} proposals of ${owner} at nonce ${tx.nonce}, as many as it keeps of one signer (queuePerOwnerPerNonce); a cancel still has room`)
    return null
  }

  /** Adds `owner`'s signature to a listed transaction, as this queue keeps them. */
  private keep(row: ServiceTx, owner: Address, signature: Hex): Answer | null {
    const confs = (row.confirmations ??= [])
    if (confs.some((c) => lower(c.signature) === lower(signature))) return null
    const theirs = confs.filter((c) => lower(c.owner) === lower(owner))
    // Safe's service keeps an owner's first confirmation (get_or_create)
    if (this.kind === 'service' && theirs.length) return null
    if (this.kind === 'relayer' && this.limits.sigsPerOwner !== undefined && theirs.length >= this.limits.sigsPerOwner)
      return this.refuse(409, `the queue holds ${theirs.length} signatures of ${owner} for this transaction, as many as it keeps`)
    confs.push({ owner, signature, signatureType: signature.length > 132 ? 'CONTRACT_SIGNATURE' : 'EOA', submissionDate: new Date().toISOString() })
    return null
  }

  /** POST /v2/safes/{safe}/multisig-transactions/: a proposal with its sender's signature. */
  async propose(safeParam: string, b: any): Promise<Answer> {
    const safe = getAddress(safeParam)
    let tx: SafeTx
    try {
      tx = fromService(b)
    } catch (e) {
      return this.refuse(422, (e as Error).message)
    }
    const hash = safeTxHashOf(this.chainId, safe, tx)
    if (lower(b.contractTransactionHash) !== lower(hash)) return this.refuse(422, 'contractTransactionHash is not the Safe’s hash of these fields')
    const c = await this.check(safe, hash, b.signature)
    if ('status' in c) return c
    if (!isAddressEqual(c.owner, b.sender)) return this.refuse(422, `the signature is ${c.owner}’s, not the sender’s`)
    const w = this.window(safe, tx.nonce)
    if (w) return w
    let row = this.get(hash)
    if (!row) {
      if (this.kind === 'relayer') {
        const no = this.nonceRoom(safe, tx, c.owner)
        if (no) return no
      }
      row = listing(safe, tx, hash, { proposer: c.owner, confirmationsRequired: this.o.chain?.safeNow(safe)?.threshold })
      this.rows.set(lower(hash), row)
    }
    return this.keep(row, c.owner, b.signature) ?? { status: 201, body: null }
  }

  /** POST /v1/multisig-transactions/{hash}/confirmations/: a confirmation of a listed transaction. */
  async confirm(hashParam: string, b: any): Promise<Answer> {
    const row = this.get(hashParam as Hex)
    if (!row) return this.kind === 'relayer' ? this.refuse(404, 'no such transaction in this queue: propose it first') : { status: 404, body: { detail: 'Not found.' } }
    const c = await this.check(row.safe, row.safeTxHash, b.signature)
    if ('status' in c) return c
    const w = this.window(row.safe, BigInt(row.nonce))
    if (w) return w
    return this.keep(row, c.owner, b.signature) ?? { status: 201, body: { signature: b.signature } }
  }

  private shown(t: ServiceTx): ServiceTx {
    const c = structuredClone(t)
    return this.rewrite ? this.rewrite(c) : c
  }

  /** GET /v2/safes/{safe}/multisig-transactions/ with the filters the app sends, a page at a time. */
  private list(url: URL, safe: string): Response {
    const q = url.searchParams
    const n = (k: string) => (q.get(k) === null ? undefined : Number(q.get(k)))
    const executed = q.get('executed')
    const [at, gte, lt] = [n('nonce'), n('nonce__gte'), n('nonce__lt')]
    const rows = [...this.rows.values()]
      .filter((r) => lower(r.safe) === lower(safe))
      .filter((r) => executed === null || String(!!r.isExecuted) === executed)
      .filter((r) => (at === undefined || Number(r.nonce) === at) && (gte === undefined || Number(r.nonce) >= gte) && (lt === undefined || Number(r.nonce) < lt))
      .sort((a, b) => (q.get('ordering') === 'nonce' ? 1 : -1) * (Number(a.nonce) - Number(b.nonce)))
    const limit = Math.min(n('limit') ?? 100, 100)
    const offset = n('offset') ?? 0
    const page = rows.slice(offset, offset + limit)
    const next = offset + page.length < rows.length ? new URL(url) : null
    next?.searchParams.set('offset', String(offset + page.length))
    return json({ count: rows.length, next: next?.href ?? null, previous: null, results: page.map((t) => this.shown(t)) })
  }

  handles(url: string): boolean {
    return url.startsWith(`${this.base}/`)
  }

  async handle(url: string, init?: RequestInit): Promise<Response> {
    if (this.down) throw new TypeError('fetch failed')
    const u = new URL(url)
    const path = url.slice(this.base.length).split('?')[0]
    const method = init?.method ?? 'GET'
    const body = init?.body ? JSON.parse(String(init.body)) : undefined
    const own = this.intercept?.(method, path, body)
    if (own) return own
    if (method === 'GET') {
      this.reads.push(url.slice(this.base.length))
      if (this.failReads) return json({ detail: 'the stand-in fails this read' }, this.failReads)
      let m = path.match(/^\/v2\/multisig-transactions\/(0x[0-9a-fA-F]+)\/$/)
      if (m) {
        const r = this.get(m[1] as Hex)
        return r ? json(this.shown(r)) : json(this.kind === 'relayer' ? { error: 'no such transaction in this queue' } : { detail: 'Not found.' }, 404)
      }
      m = path.match(/^\/v2\/safes\/(0x[0-9a-fA-F]{40})\/multisig-transactions\/$/)
      if (m) return this.list(u, m[1])
      m = path.match(/^\/v1\/safes\/(0x[0-9a-fA-F]{40})\/$/)
      if (m) {
        const known = this.o.chain ? !!this.o.chain.safeNow(m[1] as Address) : [...this.rows.values()].some((r) => lower(r.safe) === lower(m![1]))
        return known ? json({ address: getAddress(m[1]) }) : json({ detail: 'Not found.' }, 404)
      }
      return json({ detail: 'Not found.' }, 404)
    }
    let a: Answer
    if (this.failWrites) a = { status: this.failWrites, body: { detail: 'the stand-in fails this write' } }
    else {
      let m = path.match(/^\/v2\/safes\/(0x[0-9a-fA-F]{40})\/multisig-transactions\/$/)
      if (m) a = await this.propose(m[1], body)
      else if ((m = path.match(/^\/v1\/multisig-transactions\/(0x[0-9a-fA-F]+)\/confirmations\/$/))) a = await this.confirm(m[1], body)
      else a = { status: 404, body: { detail: 'Not found.' } }
    }
    this.writes.push({ path, body, status: a.status })
    return json(a.body, a.status)
  }
}

// --- the relayer ---

export interface RelayerOptions {
  chain: ChainStandIn
  feeAccount?: Address
  /** its currencies on the chain (ETH alone by default) */
  currencies?: { [c: string]: Address | null }
  /** its queue's limits (RELAYER_LIMITS by default); null: its terms name none */
  limits?: QueueLimits | null
  /** it keeps a queue on the chain (true by default) */
  queue?: boolean
}

let relayers = 0

/** The relayer: GET / (its terms), POST /quote, POST /transactions and GET /transactions/{id},
 * GET /admin-operations/{owner} (none), and its queue under /queue/{chain}/api. */
export class RelayerStandIn implements Endpoint {
  /** new for each stand-in: relayer.ts keeps a relayer's terms for ten minutes by its URL */
  readonly url = `https://relayer-${++relayers}.relayer-stand-in.test`
  readonly queue: QueueStandIn
  readonly feeAccount: Address
  readonly quotes: QuoteRequest[] = []
  readonly handIns: { chainId: number; safe: Address; safeTx: SafeTxJson; signatures: Hex }[] = []
  down = false
  /** the quote it gives, changed: a relayer that lies */
  rewriteQuote?: (q: Quote) => Quote

  constructor(private readonly o: RelayerOptions) {
    this.feeAccount = getAddress(o.feeAccount ?? `0x${'fe'.repeat(20)}`)
    this.queue = new QueueStandIn({ kind: 'relayer', base: `${this.url}/queue/${o.chain.id}/api`, chain: o.chain, limits: o.limits ?? undefined })
  }

  terms(): RelayerTerms {
    const c = this.o.chain
    return {
      chains: [{ chainId: c.id, name: chainById(c.id).name, currencies: this.o.currencies ?? { ETH: null }, ...(this.o.queue === false ? {} : { queue: `/queue/${c.id}/api` }) }],
      feeAccount: this.feeAccount,
      feeUsd: '0',
      usdDecimals: 6,
      ...(this.o.limits === null ? {} : { queueLimits: this.o.limits ?? RELAYER_LIMITS }),
    }
  }

  /** The refund fields it quotes for a call, at the Safe's nonce if none is asked for, in ETH. */
  quote(req: QuoteRequest): Quote {
    const s = this.o.chain.safe(req.safe)
    const tx: SafeTx = {
      to: getAddress(req.to),
      value: BigInt(req.value),
      data: req.data,
      operation: req.operation as 0 | 1,
      safeTxGas: 60_000n,
      baseGas: 50_000n,
      gasPrice: 2_000_000_000n,
      gasToken: zeroAddress,
      refundReceiver: this.feeAccount,
      nonce: BigInt(req.nonce ?? s.nonce),
    }
    const total = (tx.safeTxGas + tx.baseGas) * tx.gasPrice
    const q: Quote = {
      chainId: req.chainId,
      safe: getAddress(req.safe),
      safeTx: {
        to: tx.to,
        value: tx.value.toString(),
        data: tx.data,
        operation: tx.operation,
        safeTxGas: tx.safeTxGas.toString(),
        baseGas: tx.baseGas.toString(),
        gasPrice: tx.gasPrice.toString(),
        gasToken: tx.gasToken,
        refundReceiver: tx.refundReceiver,
        nonce: tx.nonce.toString(),
      },
      safeTxHash: safeTxHashOf(req.chainId, getAddress(req.safe), tx),
      currency: 'ETH',
      token: null,
      decimals: 18,
      total: total.toString(),
      totalText: `${total} wei`,
      fee: '0',
      debt: '0',
      signers: [],
      estimate: { gas: '110000', callGas: '60000', gasPrice: tx.gasPrice.toString(), ethUsd: '3000' },
    }
    return this.rewriteQuote ? this.rewriteQuote(q) : q
  }

  private view(h: (typeof this.handIns)[number]): RelayedView {
    const hash = safeTxHashOf(h.chainId, h.safe, fromService(h.safeTx))
    return { id: hash, chainId: h.chainId, safe: h.safe, nonce: h.safeTx.nonce, status: 'waiting', currency: 'ETH', safeTx: h.safeTx }
  }

  handles(url: string): boolean {
    return url === this.url || url.startsWith(`${this.url}/`)
  }

  async handle(url: string, init?: RequestInit): Promise<Response> {
    if (this.down) throw new TypeError('fetch failed')
    if (this.queue.handles(url)) return this.queue.handle(url, init)
    const path = url.slice(this.url.length) || '/'
    const body = init?.body ? JSON.parse(String(init.body)) : undefined
    if (path === '/' && !body) return json(this.terms())
    if (path === '/quote' && body) {
      this.quotes.push(body)
      return json(this.quote(body))
    }
    if (path === '/transactions' && body) {
      this.handIns.push(body)
      return json(this.view(body))
    }
    let m = path.match(/^\/transactions\/(0x[0-9a-fA-F]+)$/)
    if (m) {
      const h = this.handIns.find((x) => lower(this.view(x).id) === lower(m![1]))
      return h ? json(this.view(h)) : json({ error: 'no such transaction' }, 404)
    }
    m = path.match(/^\/admin-operations\/(0x[0-9a-fA-F]{40})$/)
    if (m) return json({ owner: getAddress(m[1]), operations: [] })
    return json({ error: `the stand-in doesn’t answer ${path}` }, 404)
  }
}
