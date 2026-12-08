// The transactions handed in, in SQLite (Node's own node:sqlite): one row per SafeTx hash, which
// is unique across chains and Safes since the chain and the Safe are in its domain.

import { DatabaseSync } from 'node:sqlite'
import { mkdirSync } from 'node:fs'
import { dirname } from 'node:path'
import { type Address, type Hex, getAddress } from 'viem'
import type { SafeTx } from '../../app/src/lib/safe.ts'
import type { Currency } from './terms.ts'

export type Status = 'waiting' | 'sent' | 'included' | 'refused'

export interface Record {
  id: Hex
  chain: number
  safe: Address
  tx: SafeTx
  signatures: Hex
  currency: Currency
  status: Status
  /** why it waits, or why it was refused; for an included one, how its call went */
  reason: string
  /** the block at hand-in, for the search for an execution by someone else */
  fromBlock: bigint
  /** the relayer's transaction, once sent */
  txHash?: Hex
  senderNonce?: number
  maxFee?: bigint
  tip?: bigint
  sentAt?: number
  /** once included: whether the inner call succeeded, what the Safe paid, what the gas cost */
  callSuccess?: boolean
  payment?: bigint
  gasCost?: bigint
  /** someone else's transaction executed it */
  elsewhere?: boolean
  createdAt: number
  updatedAt: number
}

const txToJson = (t: SafeTx) => JSON.stringify(t, (_, v) => (typeof v === 'bigint' ? v.toString() : v))

function txFromJson(s: string): SafeTx {
  const x = JSON.parse(s)
  return {
    to: getAddress(x.to),
    value: BigInt(x.value),
    data: x.data,
    operation: x.operation,
    safeTxGas: BigInt(x.safeTxGas),
    baseGas: BigInt(x.baseGas),
    gasPrice: BigInt(x.gasPrice),
    gasToken: getAddress(x.gasToken),
    refundReceiver: getAddress(x.refundReceiver),
    nonce: BigInt(x.nonce),
  }
}

const big = (v: unknown) => (v === null || v === undefined ? undefined : BigInt(v as string))

export class Store {
  readonly db: DatabaseSync

  constructor(path: string) {
    if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true })
    this.db = new DatabaseSync(path)
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      CREATE TABLE IF NOT EXISTS transactions (
        id TEXT PRIMARY KEY,
        chain INTEGER NOT NULL,
        safe TEXT NOT NULL,
        nonce TEXT NOT NULL,
        tx TEXT NOT NULL,
        signatures TEXT NOT NULL,
        currency TEXT NOT NULL,
        status TEXT NOT NULL,
        reason TEXT NOT NULL DEFAULT '',
        from_block TEXT NOT NULL,
        tx_hash TEXT,
        sender_nonce INTEGER,
        max_fee TEXT,
        tip TEXT,
        sent_at INTEGER,
        call_success INTEGER,
        payment TEXT,
        gas_cost TEXT,
        elsewhere INTEGER,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS by_status ON transactions (chain, status, created_at);
      CREATE INDEX IF NOT EXISTS by_safe ON transactions (chain, safe, status);
    `)
  }

  close() {
    this.db.close()
  }

  get(id: Hex): Record | undefined {
    const row = this.db.prepare('SELECT * FROM transactions WHERE id = ?').get(id.toLowerCase())
    return row ? fromRow(row) : undefined
  }

  /** A new transaction, or a refused one handed in again. */
  put(r: Omit<Record, 'createdAt' | 'updatedAt'>, now = Date.now()): Record {
    this.db
      .prepare(
        `INSERT OR REPLACE INTO transactions
          (id, chain, safe, nonce, tx, signatures, currency, status, reason, from_block, created_at, updated_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(r.id.toLowerCase(), r.chain, r.safe, r.tx.nonce.toString(), txToJson(r.tx), r.signatures, r.currency, r.status, r.reason, r.fromBlock.toString(), now, now)
    return this.get(r.id)!
  }

  update(id: Hex, u: Partial<Pick<Record, 'status' | 'reason' | 'txHash' | 'senderNonce' | 'maxFee' | 'tip' | 'sentAt' | 'callSuccess' | 'payment' | 'gasCost' | 'elsewhere'>>, now = Date.now()) {
    const cols: string[] = []
    const vals: (string | number | null)[] = []
    const set = (c: string, v: string | number | null) => {
      cols.push(`${c} = ?`)
      vals.push(v)
    }
    if (u.status !== undefined) set('status', u.status)
    if (u.reason !== undefined) set('reason', u.reason)
    if (u.txHash !== undefined) set('tx_hash', u.txHash)
    if (u.senderNonce !== undefined) set('sender_nonce', u.senderNonce)
    if (u.maxFee !== undefined) set('max_fee', u.maxFee.toString())
    if (u.tip !== undefined) set('tip', u.tip.toString())
    if (u.sentAt !== undefined) set('sent_at', u.sentAt)
    if (u.callSuccess !== undefined) set('call_success', u.callSuccess ? 1 : 0)
    if (u.payment !== undefined) set('payment', u.payment.toString())
    if (u.gasCost !== undefined) set('gas_cost', u.gasCost.toString())
    if (u.elsewhere !== undefined) set('elsewhere', u.elsewhere ? 1 : 0)
    set('updated_at', now)
    this.db.prepare(`UPDATE transactions SET ${cols.join(', ')} WHERE id = ?`).run(...vals, id.toLowerCase())
  }

  /** A chain's transactions in a state, oldest first. */
  withStatus(chain: number, status: Status): Record[] {
    return this.db.prepare('SELECT * FROM transactions WHERE chain = ? AND status = ? ORDER BY created_at, id').all(chain, status).map(fromRow)
  }

  waitingFor(chain: number, safe: Address): number {
    const row = this.db.prepare("SELECT COUNT(*) AS n FROM transactions WHERE chain = ? AND safe = ? AND status IN ('waiting', 'sent')").get(chain, getAddress(safe)) as { n: number }
    return Number(row.n)
  }
}

function fromRow(row: unknown): Record {
  const r = row as { [k: string]: string | number | null }
  return {
    id: r.id as Hex,
    chain: Number(r.chain),
    safe: getAddress(r.safe as string),
    tx: txFromJson(r.tx as string),
    signatures: r.signatures as Hex,
    currency: r.currency as Currency,
    status: r.status as Status,
    reason: (r.reason as string) ?? '',
    fromBlock: BigInt(r.from_block as string),
    txHash: (r.tx_hash as Hex | null) ?? undefined,
    senderNonce: r.sender_nonce === null ? undefined : Number(r.sender_nonce),
    maxFee: big(r.max_fee),
    tip: big(r.tip),
    sentAt: r.sent_at === null ? undefined : Number(r.sent_at),
    callSuccess: r.call_success === null ? undefined : r.call_success === 1,
    payment: big(r.payment),
    gasCost: big(r.gas_cost),
    elsewhere: r.elsewhere === null ? undefined : r.elsewhere === 1,
    createdAt: Number(r.created_at),
    updatedAt: Number(r.updated_at),
  }
}
