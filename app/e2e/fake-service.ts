// A stand-in for Safe's Transaction Service on a local chain, answering the browser's requests to
// api.safe.global through Playwright's routing: proposals, confirmations, a Safe's transactions
// and one by its hash, with the Safe's nonce read from the chain. Only what the app uses.
// It keeps an owner's first confirmation and refuses a signature over 5,000 bytes, as the real service does.

import type { Page } from '@playwright/test'
import type { RouteLike } from './ext'
import { type Address, type Hex, type PublicClient, getAddress, hexToBytes, parseAbi, parseAbiItem, toHex } from 'viem'

const SAFE = parseAbi(['function nonce() view returns (uint256)', 'function getThreshold() view returns (uint256)', 'function getOwners() view returns (address[])'])

export interface Tx {
  safe: Address
  to: Address
  value: string
  data: Hex | null
  operation: number
  safeTxGas: string
  baseGas: string
  gasPrice: string
  gasToken: Address
  refundReceiver: Address
  nonce: number
  safeTxHash: Hex
  proposer: Address | null
  confirmations: { owner: Address; signature: Hex; signatureType: string; submissionDate: string }[]
  submissionDate: string
  isExecuted: boolean
  transactionHash: Hex | null
}

const EXECUTED = parseAbiItem('event ExecutionSuccess(bytes32 indexed txHash, uint256 payment)')
const BASE = 'https://api.safe.global/tx-service/sep/api'
/** The real service's limit on one signature, in bytes. */
export const SIGNATURE_CAP = 5000

const CORS = { 'access-control-allow-origin': '*', 'access-control-allow-methods': 'GET, POST, OPTIONS', 'access-control-allow-headers': 'content-type, accept' }

export class FakeService {
  txs = new Map<string, Tx>()
  posts: { path: string; body: any }[] = []
  /** away: every request fails as a network error would (an HTTP 503 where the route can't fail) */
  down = false
  /** refuses every confirmation with HTTP 422, as the real service does past its limits */
  refuseConfirmations = false

  /** `fromBlock`: where its log searches start; on a fork, its block (a public node refuses a search
   * from block 0) */
  constructor(
    private chain: PublicClient,
    private fromBlock = 0n,
  ) {}

  async install(page: Page) {
    await page.route(`${BASE}/**`, (r) => this.handle(r))
  }

  /** A transaction as a proposal without signatures (another owner's, say, made in Safe's app). */
  add(safe: Address, fields: Omit<Tx, 'safe' | 'safeTxHash' | 'proposer' | 'confirmations' | 'submissionDate' | 'isExecuted' | 'transactionHash'>, hash: Hex) {
    const t: Tx = { safe: getAddress(safe), ...fields, safeTxHash: hash, proposer: null, confirmations: [], submissionDate: new Date().toISOString(), isExecuted: false, transactionHash: null }
    this.txs.set(hash.toLowerCase(), t)
    return t
  }

  private async nonceOf(safe: Address): Promise<number> {
    return Number(await this.chain.readContract({ address: safe, abi: SAFE, functionName: 'nonce' }))
  }

  /** Executed: the transaction that ran at its nonce (its ExecutionSuccess). Another one at the same
   * nonce, replaced by a cancel say, stays unexecuted, as the real service keeps it. */
  private async view(t: Tx): Promise<Tx> {
    if ((await this.nonceOf(t.safe)) <= t.nonce) return { ...t, isExecuted: false }
    const logs = await this.chain.getLogs({ address: t.safe, event: EXECUTED, args: { txHash: t.safeTxHash }, fromBlock: this.fromBlock })
    return { ...t, isExecuted: logs.length > 0, transactionHash: logs[0]?.transactionHash ?? t.transactionHash }
  }

  private json(r: RouteLike, status: number, body: unknown) {
    return r.fulfill({ status, headers: { ...CORS, 'content-type': 'application/json' }, body: JSON.stringify(body) })
  }

  /** One request to the service (Playwright's route, or the side panel's: ext.ts). */
  async handle(r: RouteLike) {
    const req = r.request()
    if (this.down) return 'abort' in r ? (r as { abort(e: string): Promise<void> }).abort('failed') : r.fulfill({ status: 503, headers: CORS, body: 'away' })
    if (req.method() === 'OPTIONS') return r.fulfill({ status: 204, headers: CORS })
    const url = new URL(req.url())
    const path = url.pathname.replace(/^\/tx-service\/sep\/api/, '')
    let m: RegExpMatchArray | null
    try {
      if (req.method() === 'GET' && (m = path.match(/^\/v1\/safes\/(0x[0-9a-fA-F]{40})\/$/))) {
        const safe = getAddress(m[1])
        const [nonce, threshold, owners] = await Promise.all([
          this.nonceOf(safe),
          this.chain.readContract({ address: safe, abi: SAFE, functionName: 'getThreshold' }),
          this.chain.readContract({ address: safe, abi: SAFE, functionName: 'getOwners' }),
        ])
        return this.json(r, 200, { address: safe, nonce, threshold: Number(threshold), owners })
      }
      if (req.method() === 'GET' && (m = path.match(/^\/v2\/safes\/(0x[0-9a-fA-F]{40})\/multisig-transactions\/$/))) {
        const safe = getAddress(m[1])
        const q = url.searchParams
        let list = await Promise.all([...this.txs.values()].filter((t) => t.safe === safe).map((t) => this.view(t)))
        if (q.get('executed') === 'false') list = list.filter((t) => !t.isExecuted)
        if (q.has('nonce__gte')) list = list.filter((t) => t.nonce >= Number(q.get('nonce__gte')))
        if (q.has('nonce__lt')) list = list.filter((t) => t.nonce < Number(q.get('nonce__lt')))
        if (q.has('nonce')) list = list.filter((t) => t.nonce === Number(q.get('nonce')))
        list.sort((a, b) => a.nonce - b.nonce)
        return this.json(r, 200, { count: list.length, next: null, previous: null, results: list })
      }
      if (req.method() === 'GET' && (m = path.match(/^\/v2\/multisig-transactions\/(0x[0-9a-fA-F]{64})\/$/))) {
        const t = this.txs.get(m[1].toLowerCase())
        return t ? this.json(r, 200, await this.view(t)) : this.json(r, 404, { detail: 'Not found.' })
      }
      if (req.method() === 'POST' && (m = path.match(/^\/v2\/safes\/(0x[0-9a-fA-F]{40})\/multisig-transactions\/$/))) {
        const b = JSON.parse(req.postData() ?? '{}')
        this.posts.push({ path, body: b })
        if ((String(b.signature).length - 2) / 2 > SIGNATURE_CAP) return this.json(r, 400, { signature: [`over ${SIGNATURE_CAP} bytes`] })
        const hash = (b.contractTransactionHash as Hex).toLowerCase()
        if (!this.txs.has(hash)) {
          this.add(m[1] as Address, { to: getAddress(b.to), value: String(b.value), data: b.data ?? null, operation: b.operation, safeTxGas: String(b.safeTxGas), baseGas: String(b.baseGas), gasPrice: String(b.gasPrice), gasToken: b.gasToken, refundReceiver: b.refundReceiver, nonce: Number(b.nonce) }, hash as Hex)
        }
        const t = this.txs.get(hash)!
        t.proposer = getAddress(b.sender)
        this.confirm(t, b.signature)
        return this.json(r, 201, {})
      }
      if (req.method() === 'POST' && (m = path.match(/^\/v1\/multisig-transactions\/(0x[0-9a-fA-F]{64})\/confirmations\/$/))) {
        const b = JSON.parse(req.postData() ?? '{}')
        this.posts.push({ path, body: b })
        if ((String(b.signature).length - 2) / 2 > SIGNATURE_CAP) return this.json(r, 400, { signature: [`over ${SIGNATURE_CAP} bytes`] })
        const t = this.txs.get(m[1].toLowerCase())
        if (!t) return this.json(r, 404, { detail: 'Not found.' })
        if (this.refuseConfirmations) return this.json(r, 422, { detail: 'refused (the test)' })
        this.confirm(t, b.signature)
        return this.json(r, 201, {})
      }
      return this.json(r, 404, { detail: `the fake service has no ${req.method()} ${path}` })
    } catch (e) {
      return this.json(r, 500, { detail: String(e) })
    }
  }

  private confirm(t: Tx, signature: Hex) {
    // a contract signature: r = the owner
    const owner = getAddress(toHex(hexToBytes(signature).slice(12, 32)))
    if (t.confirmations.some((c) => c.owner === owner)) return
    t.confirmations.push({ owner, signature, signatureType: 'CONTRACT_SIGNATURE', submissionDate: new Date().toISOString() })
  }
}
