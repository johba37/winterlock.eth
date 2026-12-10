// The transactions handed in, in SQLite (Node's own node:sqlite): one row per SafeTx hash, which
// is unique across chains and Safes since the chain and the Safe are in its domain. And the setups
// of members' owners the relayer paid for (setup.ts): their gas is the Safe's debt, which its next
// transaction through the relayer pays back. A setup without a Safe (`safe` zero) sends an owner's
// admin operations alone (apply-ops.ts): its gas is the owner's debt, which the next transaction of
// any Safe the owner is in pays back. And the queue (queue.ts): Safe transactions proposed or
// confirmed here, or handed in, with every signature of them that counts, as Safe's Transaction
// Service keeps them. The queue is in a database file of its own, attached as `q`, whose size is
// capped (max_page_count): a full queue refuses new writes and leaves the relayer's own records
// room.

import { DatabaseSync } from 'node:sqlite'
import { mkdirSync } from 'node:fs'
import { dirname } from 'node:path'
import { type Address, type Hex, getAddress, hexToBytes, toHex, zeroAddress } from 'viem'
import type { SafeTx } from '../../app/src/lib/safe.ts'
import type { Currency } from './terms.ts'
import { Refused } from './errors.ts'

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
  /** the Safe's debt for setups, in wei, that its refund also pays: settled when it is included */
  debt: bigint
  /** the setups whose gas `debt` is (empty in a database from before it was kept) */
  debtSetups: Hex[]
  createdAt: number
  updatedAt: number
}

export interface SetupRecord {
  /** keccak256(chain id ‖ the transaction's data) */
  id: Hex
  chain: number
  owner: Address
  /** zero: the owner's admin operations alone (apply-ops.ts), the owner's debt */
  safe: Address
  /** Multicall3's aggregate3 of the calls: the owner's creation if needed, its operations, the enrolment */
  data: Hex
  /** the gas it took at the request */
  gas: bigint
  status: Status
  reason: string
  /** every transaction sent for it, the last the current one; one of them is included */
  txHashes: Hex[]
  senderNonce?: number
  maxFee?: bigint
  tip?: bigint
  sentAt?: number
  /** what the gas cost once included: the Safe's debt until paid */
  gasCost?: bigint
  /** the transaction (its SafeTx hash) whose refund paid the debt */
  paidBy?: Hex
  /** at the relayer's cost for good (a chain's free setups): never the Safe's debt */
  free: boolean
  /** the first balance it gives the Safe, in USDC's millionths (grant.ts); zero: none */
  grantUsdc: bigint
  /** once included: whether the Safe got that balance (the call may fail without the setup) */
  granted?: boolean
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

/** A Safe transaction in the queue (queue.ts): proposed, or handed in. */
export interface QueueTx {
  hash: Hex
  chain: number
  safe: Address
  tx: SafeTx
  /** the owner who proposed it; none for one handed in */
  proposer?: Address
  /** the Safe's threshold when it came in */
  threshold: number
  createdAt: number
}

export type SignatureType = 'CONTRACT_SIGNATURE' | 'EOA' | 'ETH_SIGN' | 'APPROVED_HASH'

/** One signature of a queued transaction, in the standalone form Safe's service takes. An owner
 * may have several: each device of a Winterlock owner signs with keys of its own. */
export interface QueueSig {
  hash: Hex
  owner: Address
  signature: Hex
  type: SignatureType
  createdAt: number
}

/** An owner's admin operation, as signed (admin-ops.ts): kept once it would apply on `chain`. */
export interface AdminOpRecord {
  owner: Address
  number: number
  call: Hex
  chain: number
  createdAt: number
}

export class Store {
  readonly db: DatabaseSync

  /** `queueMaxBytes`: the most the queue's file holds (QUEUE_MAX_BYTES unless given). */
  constructor(path: string, queueMaxBytes = QUEUE_MAX_BYTES) {
    if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true })
    this.db = new DatabaseSync(path)
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA synchronous = FULL;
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
      CREATE TABLE IF NOT EXISTS setups (
        id TEXT PRIMARY KEY,
        chain INTEGER NOT NULL,
        owner TEXT NOT NULL,
        safe TEXT NOT NULL,
        data TEXT NOT NULL,
        gas TEXT NOT NULL,
        status TEXT NOT NULL,
        reason TEXT NOT NULL DEFAULT '',
        tx_hashes TEXT NOT NULL DEFAULT '[]',
        sender_nonce INTEGER,
        max_fee TEXT,
        tip TEXT,
        sent_at INTEGER,
        gas_cost TEXT,
        paid_by TEXT,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS setups_by_status ON setups (chain, status, created_at);
      CREATE INDEX IF NOT EXISTS setups_by_owner ON setups (chain, owner, status);
      CREATE INDEX IF NOT EXISTS setups_by_safe ON setups (chain, safe, status);
      CREATE TABLE IF NOT EXISTS admin_ops (
        owner TEXT NOT NULL,
        number INTEGER NOT NULL,
        call TEXT NOT NULL,
        chain INTEGER NOT NULL,
        created_at INTEGER NOT NULL,
        PRIMARY KEY (owner, number)
      );
      CREATE TABLE IF NOT EXISTS first_admins (
        owner TEXT PRIMARY KEY,
        verifier TEXT NOT NULL,
        key TEXT NOT NULL
      );
    `)
    // a database from before setups: its transactions owe nothing
    const cols = this.db.prepare('PRAGMA table_info(transactions)').all() as { name: string }[]
    if (!cols.some((c) => c.name === 'debt')) this.db.exec("ALTER TABLE transactions ADD COLUMN debt TEXT NOT NULL DEFAULT '0'")
    if (!cols.some((c) => c.name === 'debt_setups')) this.db.exec("ALTER TABLE transactions ADD COLUMN debt_setups TEXT NOT NULL DEFAULT '[]'")
    // a database from before free setups and first balances: its setups were neither
    const scols = this.db.prepare('PRAGMA table_info(setups)').all() as { name: string }[]
    if (!scols.some((c) => c.name === 'free')) this.db.exec('ALTER TABLE setups ADD COLUMN free INTEGER NOT NULL DEFAULT 0')
    if (!scols.some((c) => c.name === 'grant_usdc')) this.db.exec("ALTER TABLE setups ADD COLUMN grant_usdc TEXT NOT NULL DEFAULT '0'")
    if (!scols.some((c) => c.name === 'granted')) this.db.exec('ALTER TABLE setups ADD COLUMN granted INTEGER')

    // the queue, in its own file: data and signatures as bytes
    this.db.prepare('ATTACH DATABASE ? AS q').run(queuePath(path))
    this.db.exec(`
      PRAGMA q.journal_mode = WAL;
      PRAGMA q.synchronous = FULL;
      CREATE TABLE IF NOT EXISTS q.queue_txs (
        hash TEXT PRIMARY KEY,
        chain INTEGER NOT NULL,
        safe TEXT NOT NULL,
        nonce INTEGER NOT NULL,
        tx TEXT NOT NULL,
        data BLOB NOT NULL,
        proposer TEXT,
        threshold INTEGER NOT NULL,
        created_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS q.queue_by_safe ON queue_txs (chain, safe, nonce, created_at);
      CREATE TABLE IF NOT EXISTS q.queue_sigs (
        hash TEXT NOT NULL,
        signature BLOB NOT NULL,
        owner TEXT NOT NULL,
        type TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        PRIMARY KEY (hash, signature)
      );
    `)
    const page = Number((this.db.prepare('PRAGMA q.page_size').get() as { page_size: number }).page_size)
    this.db.exec(`PRAGMA q.max_page_count = ${Math.max(16, Math.floor(queueMaxBytes / page))}`)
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
          (id, chain, safe, nonce, tx, signatures, currency, status, reason, from_block, debt, debt_setups, created_at, updated_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        r.id.toLowerCase(),
        r.chain,
        r.safe,
        r.tx.nonce.toString(),
        txToJson(r.tx),
        r.signatures,
        r.currency,
        r.status,
        r.reason,
        r.fromBlock.toString(),
        r.debt.toString(),
        JSON.stringify(r.debtSetups.map((x) => x.toLowerCase())),
        now,
        now,
      )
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

  // --- the queue (queue.ts) ---

  /** A transaction and signatures of it, kept in one SQLite transaction, which is on disk when this
   * returns (synchronous = FULL): the queue answers a write only after that. A transaction or a
   * signature already kept stays as it is. A full queue file refuses it (507). */
  queuePut(t: Omit<QueueTx, 'createdAt'>, sigs: Omit<QueueSig, 'hash' | 'createdAt'>[], now = Date.now()) {
    const hash = t.hash.toLowerCase()
    this.db.exec('BEGIN IMMEDIATE')
    try {
      this.db
        .prepare('INSERT OR IGNORE INTO q.queue_txs (hash, chain, safe, nonce, tx, data, proposer, threshold, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
        .run(hash, t.chain, getAddress(t.safe), Number(t.tx.nonce), txToJson({ ...t.tx, data: '0x' }), hexToBytes(t.tx.data), t.proposer ? getAddress(t.proposer) : null, t.threshold, now)
      const q = this.db.prepare('INSERT OR IGNORE INTO q.queue_sigs (hash, signature, owner, type, created_at) VALUES (?, ?, ?, ?, ?)')
      for (const s of sigs) q.run(hash, hexToBytes(s.signature), getAddress(s.owner), s.type, now)
      this.db.exec('COMMIT')
    } catch (e) {
      // SQLite has rolled back already when its file is full
      if (this.db.isTransaction) this.db.exec('ROLLBACK')
      if (/full/i.test(e instanceof Error ? e.message : String(e))) throw new Refused('the queue is full: it takes nothing new for now', 507)
      throw e
    }
  }

  queueTx(hash: Hex): QueueTx | undefined {
    const row = this.db.prepare('SELECT * FROM q.queue_txs WHERE hash = ?').get(hash.toLowerCase())
    return row ? queueFromRow(row) : undefined
  }

  /** A transaction's signatures, in the order they came. */
  queueSigs(hash: Hex): QueueSig[] {
    return this.queueSigsOf([hash]).get(hash.toLowerCase()) ?? []
  }

  /** The signatures of these transactions, each's in the order they came. */
  queueSigsOf(hashes: Hex[]): Map<string, QueueSig[]> {
    const out = new Map<string, QueueSig[]>()
    if (!hashes.length) return out
    const rows = this.db
      .prepare(`SELECT * FROM q.queue_sigs WHERE hash IN (${hashes.map(() => '?').join(', ')}) ORDER BY created_at, rowid`)
      .all(...hashes.map((h) => h.toLowerCase())) as { [k: string]: string | number | Uint8Array }[]
    for (const r of rows) {
      const list = out.get(r.hash as string) ?? []
      list.push({ hash: r.hash as Hex, owner: getAddress(r.owner as string), signature: toHex(r.signature as Uint8Array), type: r.type as SignatureType, createdAt: Number(r.created_at) })
      out.set(r.hash as string, list)
    }
    return out
  }

  /**
   * A page of a Safe's queued transactions with a nonce in [from, to), executed or not (as this
   * relayer saw it: its hand-in included), in nonce order or the reverse, then as they came; and
   * how many there are in all. Each with its hand-in, if any.
   */
  queuePage(chain: number, safe: Address, o: { from: number; to: number; executed?: boolean; desc: boolean; limit: number; offset: number }): { count: number; rows: { tx: QueueTx; sent?: Record }[] } {
    const where = `WHERE x.chain = ? AND x.safe = ? AND x.nonce >= ? AND x.nonce < ?${o.executed === undefined ? '' : ` AND (COALESCE(t.status, '') = 'included') = ${o.executed ? 1 : 0}`}`
    const args = [chain, getAddress(safe), o.from, o.to]
    const from = 'FROM q.queue_txs x LEFT JOIN main.transactions t ON t.id = x.hash'
    const count = Number((this.db.prepare(`SELECT COUNT(*) AS n ${from} ${where}`).get(...args) as { n: number }).n)
    const dir = o.desc ? 'DESC' : 'ASC'
    const rows = this.db
      .prepare(`SELECT x.*, t.id AS t_id ${from} ${where} ORDER BY x.nonce ${dir}, x.created_at ${dir}, x.hash LIMIT ? OFFSET ?`)
      .all(...args, o.limit, o.offset) as { [k: string]: unknown }[]
    return { count, rows: rows.map((r) => ({ tx: queueFromRow(r), sent: r.t_id ? this.get(r.t_id as Hex) : undefined })) }
  }

  /** How many transactions the queue holds for a Safe at a nonce. */
  queueAtNonce(chain: number, safe: Address, nonce: bigint): number {
    const row = this.db.prepare('SELECT COUNT(*) AS n FROM q.queue_txs WHERE chain = ? AND safe = ? AND nonce = ?').get(chain, getAddress(safe), Number(nonce)) as { n: number }
    return Number(row.n)
  }

  /** The bytes a Safe's queued transactions from `nonce` on hold: their data and signatures. */
  queueBytesFrom(chain: number, safe: Address, nonce: bigint): number {
    const a = [chain, getAddress(safe), Number(nonce)]
    const data = this.db.prepare('SELECT COALESCE(SUM(LENGTH(data)), 0) AS n FROM q.queue_txs WHERE chain = ? AND safe = ? AND nonce >= ?').get(...a) as { n: number }
    const sigs = this.db
      .prepare('SELECT COALESCE(SUM(LENGTH(s.signature)), 0) AS n FROM q.queue_sigs s JOIN q.queue_txs x ON x.hash = s.hash WHERE x.chain = ? AND x.safe = ? AND x.nonce >= ?')
      .get(...a) as { n: number }
    return Number(data.n) + Number(sigs.n)
  }

  /** Whether the relayer has served the Safe on the chain: a setup or a transaction of it included. */
  knowsSafe(chain: number, safe: Address): boolean {
    const a = getAddress(safe)
    return !!(
      this.db.prepare("SELECT 1 FROM setups WHERE chain = ? AND safe = ? AND status = 'included' LIMIT 1").get(chain, a) ??
      this.db.prepare("SELECT 1 FROM transactions WHERE chain = ? AND safe = ? AND status = 'included' LIMIT 1").get(chain, a)
    )
  }

  /** Every transaction handed in, for the queue's backfill (queue.ts). */
  allHandedIn(): Record[] {
    return this.db.prepare('SELECT * FROM transactions ORDER BY created_at, id').all().map(fromRow)
  }

  // --- admin operations ---

  /** An owner's admin operations, by number. */
  adminOps(owner: Address): AdminOpRecord[] {
    return (this.db.prepare('SELECT * FROM admin_ops WHERE owner = ? ORDER BY number').all(getAddress(owner)) as { owner: string; number: number; call: string; chain: number; created_at: number }[]).map((r) => ({
      owner: getAddress(r.owner),
      number: Number(r.number),
      call: r.call as Hex,
      chain: Number(r.chain),
      createdAt: Number(r.created_at),
    }))
  }

  /** Keeps an operation under its number; a number already kept keeps its operation. */
  putAdminOp(r: Pick<AdminOpRecord, 'owner' | 'number' | 'call' | 'chain'>, now = Date.now()) {
    this.db.prepare('INSERT OR IGNORE INTO admin_ops (owner, number, call, chain, created_at) VALUES (?, ?, ?, ?, ?)').run(getAddress(r.owner), r.number, r.call, r.chain, now)
  }

  /** An owner's first admin key, from which its address follows (admin-owner.ts, ownerAddress):
   * kept from its setups and hand-ins, and served with its list, for a device that becomes the
   * owner's admin key (#14). `owner` must be ownerAddress(first). */
  putFirstAdmin(owner: Address, first: { verifier: Address; key: Hex }) {
    this.db.prepare('INSERT OR IGNORE INTO first_admins (owner, verifier, key) VALUES (?, ?, ?)').run(getAddress(owner), getAddress(first.verifier), first.key.toLowerCase())
  }

  firstAdmin(owner: Address): { verifier: Address; key: Hex } | undefined {
    const r = this.db.prepare('SELECT verifier, key FROM first_admins WHERE owner = ?').get(getAddress(owner)) as { verifier: string; key: string } | undefined
    return r && { verifier: getAddress(r.verifier), key: r.key as Hex }
  }

  // --- setups ---

  getSetup(id: Hex): SetupRecord | undefined {
    const row = this.db.prepare('SELECT * FROM setups WHERE id = ?').get(id.toLowerCase())
    return row ? setupFromRow(row) : undefined
  }

  /** A new setup, or a refused one asked for again. */
  putSetup(r: Pick<SetupRecord, 'id' | 'chain' | 'owner' | 'safe' | 'data' | 'gas'> & Partial<Pick<SetupRecord, 'free' | 'grantUsdc'>>, now = Date.now()): SetupRecord {
    this.db
      .prepare(
        `INSERT OR REPLACE INTO setups (id, chain, owner, safe, data, gas, status, reason, tx_hashes, free, grant_usdc, created_at, updated_at)
          VALUES (?, ?, ?, ?, ?, ?, 'waiting', '', '[]', ?, ?, ?, ?)`,
      )
      .run(r.id.toLowerCase(), r.chain, getAddress(r.owner), getAddress(r.safe), r.data, r.gas.toString(), r.free ? 1 : 0, (r.grantUsdc ?? 0n).toString(), now, now)
    return this.getSetup(r.id)!
  }

  updateSetup(id: Hex, u: Partial<Pick<SetupRecord, 'status' | 'reason' | 'txHashes' | 'senderNonce' | 'maxFee' | 'tip' | 'sentAt' | 'gasCost' | 'granted'>>, now = Date.now()) {
    const cols: string[] = []
    const vals: (string | number | null)[] = []
    const set = (c: string, v: string | number | null) => {
      cols.push(`${c} = ?`)
      vals.push(v)
    }
    if (u.status !== undefined) set('status', u.status)
    if (u.reason !== undefined) set('reason', u.reason)
    if (u.txHashes !== undefined) set('tx_hashes', JSON.stringify(u.txHashes))
    if (u.senderNonce !== undefined) set('sender_nonce', u.senderNonce)
    if (u.maxFee !== undefined) set('max_fee', u.maxFee.toString())
    if (u.tip !== undefined) set('tip', u.tip.toString())
    if (u.sentAt !== undefined) set('sent_at', u.sentAt)
    if (u.gasCost !== undefined) set('gas_cost', u.gasCost.toString())
    if (u.granted !== undefined) set('granted', u.granted ? 1 : 0)
    set('updated_at', now)
    this.db.prepare(`UPDATE setups SET ${cols.join(', ')} WHERE id = ?`).run(...vals, id.toLowerCase())
  }

  /** The owner's setup on a chain that isn't refused: the relayer pays for one. */
  /** An owner's setups for a Safe that weren't refused, the newest first. */
  setupsFor(chain: number, owner: Address, safe: Address): SetupRecord[] {
    return this.db
      .prepare("SELECT * FROM setups WHERE chain = ? AND owner = ? AND safe = ? AND status != 'refused' ORDER BY created_at DESC, id")
      .all(chain, getAddress(owner), getAddress(safe))
      .map(setupFromRow)
  }

  /** Setups for a Safe asked for since `since` (ms) and not refused, for its daily limit. */
  setupsOfSafeSince(chain: number, safe: Address, since: number): number {
    const row = this.db.prepare("SELECT COUNT(*) AS n FROM setups WHERE chain = ? AND safe = ? AND created_at >= ? AND status != 'refused'").get(chain, getAddress(safe), since) as { n: number }
    return Number(row.n)
  }

  /** A Safe's setups waiting or sent, whoever's owner: a Safe to create is created by one at a time. */
  setupsOfSafeInFlight(chain: number, safe: Address): number {
    const row = this.db.prepare("SELECT COUNT(*) AS n FROM setups WHERE chain = ? AND safe = ? AND status IN ('waiting', 'sent')").get(chain, getAddress(safe)) as { n: number }
    return Number(row.n)
  }

  /** An owner's setups on a chain waiting or sent, with a Safe or without (apply-ops.ts). */
  setupsOfOwnerInFlight(chain: number, owner: Address): SetupRecord[] {
    return this.db.prepare("SELECT * FROM setups WHERE chain = ? AND owner = ? AND status IN ('waiting', 'sent') ORDER BY created_at, id").all(chain, getAddress(owner)).map(setupFromRow)
  }

  /** Whether the relayer has set the owner up in a Safe on a chain (an included setup with a Safe). */
  ownerSetUpInSafe(chain: number, owner: Address): boolean {
    return !!this.db.prepare("SELECT 1 FROM setups WHERE chain = ? AND owner = ? AND safe != ? AND status = 'included' LIMIT 1").get(chain, getAddress(owner), zeroAddress)
  }

  /** An owner's operations sent alone (apply-ops.ts) since `since` (ms) and not refused. */
  opsSentForOwnerSince(chain: number, owner: Address, since: number): number {
    const row = this.db.prepare("SELECT COUNT(*) AS n FROM setups WHERE chain = ? AND owner = ? AND safe = ? AND created_at >= ? AND status != 'refused'").get(chain, getAddress(owner), zeroAddress, since) as { n: number }
    return Number(row.n)
  }

  /** Setups asked for since `since` (ms) on any chain and not refused, for the daily limit. */
  setupsSince(since: number): number {
    const row = this.db.prepare("SELECT COUNT(*) AS n FROM setups WHERE created_at >= ? AND status != 'refused'").get(since) as { n: number }
    return Number(row.n)
  }

  setupsWithStatus(chain: number, status: Status): SetupRecord[] {
    return this.db.prepare('SELECT * FROM setups WHERE chain = ? AND status = ? ORDER BY created_at, id').all(chain, status).map(setupFromRow)
  }

  /** What a Safe owes on a chain, in wei: the gas of its setups, and of its owners' operations sent
   * alone (`owners`, the Safe's Winterlock owners), until a transaction's refund pays it. A setup
   * that a transaction waiting or sent already pays for is left out: it isn't paid twice. */
  debtFor(chain: number, safe: Address, owners: Address[]): { setups: Hex[]; wei: bigint } {
    const claimed = new Set<string>()
    for (const row of this.db.prepare("SELECT debt_setups FROM transactions WHERE chain = ? AND status IN ('waiting', 'sent')").all(chain) as { debt_setups: string }[])
      for (const id of JSON.parse(row.debt_setups) as string[]) claimed.add(id)
    const marks = owners.map(() => '?').join(', ')
    const rows = this.db
      .prepare(
        `SELECT id, gas_cost FROM setups WHERE chain = ? AND status = 'included' AND paid_by IS NULL AND free = 0
          AND (safe = ?${owners.length ? ` OR (safe = ? AND owner IN (${marks}))` : ''}) ORDER BY created_at, id`,
      )
      .all(chain, getAddress(safe), ...(owners.length ? [zeroAddress, ...owners.map((o) => getAddress(o))] : [])) as { id: string; gas_cost: string | null }[]
    const unclaimed = rows.filter((r) => !claimed.has(r.id))
    return { setups: unclaimed.map((r) => r.id as Hex), wei: unclaimed.reduce((a, r) => a + BigInt(r.gas_cost ?? 0), 0n) }
  }

  // --- first balances (grant.ts) ---

  /** Setups that give a first balance and still may: on their way, or included without being
   * known to have failed. `where` narrows them. */
  private grants(chain: number, where: string, ...args: (string | number)[]): { grant_usdc: string; status: string }[] {
    return this.db
      .prepare(
        `SELECT grant_usdc, status FROM setups WHERE chain = ? AND grant_usdc != '0'
          AND (status IN ('waiting', 'sent') OR (status = 'included' AND (granted IS NULL OR granted = 1))) AND ${where}`,
      )
      .all(chain, ...args) as { grant_usdc: string; status: string }[]
  }

  /** Whether an owner or a Safe has a first balance on a chain, or one on its way. */
  grantedTo(chain: number, owner: Address, safe: Address): boolean {
    return this.grants(chain, '(owner = ? OR safe = ?)', getAddress(owner), getAddress(safe)).length > 0
  }

  /** First balances given or on their way since `since`. */
  grantsSince(chain: number, since: number): number {
    return this.grants(chain, 'created_at >= ?', since).length
  }

  /** What the first balances on their way take from the sending account, in USDC's millionths. */
  grantsInFlight(chain: number): bigint {
    return this.grants(chain, "status IN ('waiting', 'sent')").reduce((a, r) => a + BigInt(r.grant_usdc), 0n)
  }

  /** These setups paid by transaction `by`. */
  settleSetups(ids: Hex[], by: Hex, now = Date.now()) {
    const q = this.db.prepare("UPDATE setups SET paid_by = ?, updated_at = ? WHERE id = ? AND status = 'included' AND paid_by IS NULL")
    for (const id of ids) q.run(by.toLowerCase(), now, id.toLowerCase())
  }

  /** The Safe's debt paid by transaction `by`: for a transaction from before `debtSetups` was kept. */
  settleDebt(chain: number, safe: Address, by: Hex, now = Date.now()) {
    this.db.prepare("UPDATE setups SET paid_by = ?, updated_at = ? WHERE chain = ? AND safe = ? AND status = 'included' AND paid_by IS NULL").run(by.toLowerCase(), now, chain, getAddress(safe))
  }
}

/** The queue's file next to the relayer's: relayer.sqlite → relayer-queue.sqlite. */
export function queuePath(path: string): string {
  return path === ':memory:' ? ':memory:' : `${path.replace(/\.sqlite$/, '')}-queue.sqlite`
}

/** The most the queue's file holds, unless the relayer is given another (RELAYER_QUEUE_MAX_BYTES). */
export const QUEUE_MAX_BYTES = 512 * 1024 * 1024

function queueFromRow(row: unknown): QueueTx {
  const r = row as { [k: string]: string | number | null | Uint8Array }
  return {
    hash: r.hash as Hex,
    chain: Number(r.chain),
    safe: getAddress(r.safe as string),
    tx: { ...txFromJson(r.tx as string), data: toHex(r.data as Uint8Array) },
    proposer: r.proposer ? getAddress(r.proposer as string) : undefined,
    threshold: Number(r.threshold),
    createdAt: Number(r.created_at),
  }
}

function setupFromRow(row: unknown): SetupRecord {
  const r = row as { [k: string]: string | number | null }
  return {
    id: r.id as Hex,
    chain: Number(r.chain),
    owner: getAddress(r.owner as string),
    safe: getAddress(r.safe as string),
    data: r.data as Hex,
    gas: BigInt(r.gas as string),
    status: r.status as Status,
    reason: (r.reason as string) ?? '',
    txHashes: JSON.parse((r.tx_hashes as string) ?? '[]'),
    senderNonce: r.sender_nonce === null ? undefined : Number(r.sender_nonce),
    maxFee: big(r.max_fee),
    tip: big(r.tip),
    sentAt: r.sent_at === null ? undefined : Number(r.sent_at),
    gasCost: big(r.gas_cost),
    paidBy: (r.paid_by as Hex | null) ?? undefined,
    free: Number(r.free ?? 0) === 1,
    grantUsdc: BigInt((r.grant_usdc as string | null) ?? 0),
    granted: r.granted === null || r.granted === undefined ? undefined : Number(r.granted) === 1,
    createdAt: Number(r.created_at),
    updatedAt: Number(r.updated_at),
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
    debt: BigInt((r.debt as string | null) ?? 0),
    debtSetups: JSON.parse((r.debt_setups as string | null) ?? '[]') as Hex[],
    createdAt: Number(r.created_at),
    updatedAt: Number(r.updated_at),
  }
}
