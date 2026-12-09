// The app's storage: one IndexedDB database per origin. In the first round nothing is encrypted at
// rest (docs/notes/signer-app.md, decision 3): the device's own screen lock protects it.
//
// Stores:
//   device     "this": the member's owner, this device's number, seed and key, the gas key, and
//              which derivation and owner contracts made them (KEYS; another value, or none, is
//              from an earlier build); or, with a board, the board's member key and owner and the
//              gas key it gave
//   certs      device certificates this device holds, per chain (signed by the member key, the
//              combined owner's main key)
//   trees      key trees: where they belong, the salt (secret), the root, the public cache
//   uses       the key log: one record per one-time key used, unique per (chain, Safe, root, key)
//   stateless  stateless signatures, recorded before they are made (they count against a budget)
//   safes      the Safes this member joined, per chain
//   settings   RPC URLs and the like
//   checked    executions whose signatures the stale-log check has already compared
//   held       this owner's signatures the Transaction Service didn't keep (it keeps the first)
//   dapp       (version 2) the SafeTx hashes the app gave dapps over WalletConnect, with what it
//              learned of their execution: for receipts and wallet_getCallsStatus
//   ops        (version 3) an AdminOwner's admin operations, by number: each request as the admin
//              device was shown it, and once it answered, the call that applies the operation on
//              any chain. A number is asked for one operation only: the admin key must never sign
//              two operations with one number (an admin device that forgets can't refuse it)
//
// Writes that a signature depends on use a strict-durability transaction and wait for it to
// complete: the record is on disk before the signature exists.

export type Hex = `0x${string}`

export const DB_NAME = 'winterlock'
export const DB_VERSION = 4

/** The derivation this build's keys follow and the owner contracts it computes: ERC-8499 (core: derive::erc8499) under
 * the key type winterlock.eth/leanSPHINCS-f-keccak/b13, and the combined owner (CombinedOwner) on WotsVerifierD6 v3,
 * whose main key is the phrase's key, checked by LeanSphincsFVerifier ('/owners-4'; unpublished builds wrote it too,
 * from c6b07f2 with WotsVerifierD6's first version, and from 0d3ae65 with StatelessVerifierAdapter as the key
 * verifier). Earlier builds wrote 'erc-8499/winterlock.eth/owners-3' (the same keys
 * with the combined owner before WotsVerifierD6, 2026-12-07, the build of 2826e6a), 'erc-8499/winterlock.eth/owners-2'
 * (leanSphincs keys under
 * winterlock.eth/leanSPHINCS-keccak/b10 with WinterlockOwner v2, 2026-12-05, the build of ace7d84),
 * 'erc-8499/winterlock.eth' (the same keys with v2's owners before, 2026-11-27 to the build of 102d703), 'erc-8499'
 * (ERC-8499 under key types without that prefix, 2026-11-14 to the build of 4cd616f) or nothing (keys from the
 * phrase's entropy, before ERC-8499). */
export const KEYS = 'erc-8499/winterlock.eth/owners-4'

/** What the build of 2826e6a wrote: this build's keys, with the combined owner before WotsVerifierD6. */
export const KEYS_OWNERS_3 = 'erc-8499/winterlock.eth/owners-3'

/** What the build of ace7d84 wrote: leanSphincs keys with WinterlockOwner v2. */
export const KEYS_OWNERS_2 = 'erc-8499/winterlock.eth/owners-2'

/** The last build before these owners, which still opens the Safes of devices it set up (and itself links to the
 * build before for older ones). */
export const EARLIER_BUILD = {
  commit: '2826e6a',
  cid: 'bafybeietxefhe4a6sjejped3se7fg5ig7huace3sjgtkyyz4ibfp2b4c5q',
  url: 'https://bafybeietxefhe4a6sjejped3se7fg5ig7huace3sjgtkyyz4ibfp2b4c5q.ipfs.inbrowser.link/',
} as const

export interface DeviceRecord {
  id: 'this'
  /** KEYS. Another value, or none, in a record of an earlier build, whose keys this build neither makes nor uses. */
  keys?: string
  owner: Hex
  memberKey: Hex
  gasKey: Hex
  gasAddress: Hex
  device: number
  seed: Hex
  publicKey: Hex
  keptLeaves: Hex
  how: 'create' | 'pair'
  createdAt: number
}

/** With a board (docs/notes/signer-app.md, decision 7): the board holds the member key, its key
 * trees and their key log; the app holds the gas key the board gave it and what is public. */
export interface BoardRecord {
  id: 'this'
  kind: 'board'
  /** how the app reaches it: USB (Web Serial) or the virtual board in this browser */
  link: 'serial' | 'virtual'
  owner: Hex
  memberKey: Hex
  gasKey: Hex
  gasAddress: Hex
  /** set up or recovered on the board while the app watched, or already set up */
  how: 'setup' | 'recover' | 'existing'
  createdAt: number
}

/** What AdminOwner setups of this build write (KEYS for the combined owner's records). */
export const ADMIN_KEYS = 'erc-8499/winterlock.eth/admin-owner-1'

/** A key as AdminOwner holds it: its verifier and the key, 20 and 32 bytes. */
export interface KeyRef {
  verifier: Hex
  key: Hex
}

/** Where the admin key lives (the design's three ways to reach it; the file way isn't built). */
/** Where the admin key is: an offline phone, the board, or this browser itself (to try Winterlock
 * without an offline device; anything that controls the browser then controls the owner). */
export type AdminDevice = 'phone' | 'board' | 'browser'

/** This browser's device key under an AdminOwner: the admin key (12 words) is on the admin device,
 * or here; this browser holds a device key, in one of the owner's slots. */
export interface AdminDeviceRecord {
  id: 'this'
  kind: 'admin'
  keys: typeof ADMIN_KEYS
  owner: Hex
  /** the owner's first admin key, written into it at creation: the owner's address follows from it */
  firstAdmin: KeyRef
  adminDevice: AdminDevice
  /** with the admin key in this browser: its 12 words' 16-byte seed (screens/setup.tsx) */
  adminSeed?: Hex
  seed: Hex
  publicKey: Hex
  keptLeaves: Hex
  /** the slot this device's key is in, and the operation that set it there */
  slot: number
  setting: number
  createdAt: number
}

/** An admin operation, as the app keeps the owner's list. */
export interface OpRecord {
  /** the owner it is for, lowercase: each owner counts its own numbers. '' for one kept before
   * version 4 of this database, which didn't say whose it was: it counts for every owner. */
  owner: string
  number: number
  op: { kind: 'set'; slot: number; key: KeyRef } | { kind: 'empty'; slot: number } | { kind: 'update'; key: KeyRef; reset: boolean }
  /** the request as the admin device got it (the phone's QR text) */
  request: string
  /** once the admin device answered: the admin key that signed, and the call to the owner that applies it */
  signer?: KeyRef
  call?: Hex
  at: number
}

/** A tree certificate the board signed, kept until the gas account has sent it. */
export interface PendingEnrolment {
  chain: number
  safe: Hex
  start: number
  height: number
  root: Hex
  signature: Hex
  at: number
}

export interface CertRecord {
  chain: number
  /** the main key's generation the certificate binds (0 for an owner not yet deployed) */
  mainGeneration: number
  device: number
  generation: number
  key: Hex
  signature: Hex
  status: 'pending' | 'submitted'
  tx?: Hex
  at: number
}

export interface TreeRecord {
  id: string
  chain: number
  safe: Hex
  owner: Hex
  device: number
  generation: number
  start: number
  height: number
  salt: Hex
  root: Hex
  cache: Hex
  createdAt: number
  enrolTx?: Hex
}

export interface UseRecord {
  chain: number
  safe: string // lower case
  root: Hex
  keyIndex: number
  nonce: number
  slot: number
  start: number
  hash: Hex
  at: number
}

export interface StatelessRecord {
  id?: number
  kind: 'device-cert' | 'revocation' | 'tree-cert' | 'message'
  signer: 'member' | 'device'
  chain: number
  detail: string
  at: number
}

export interface SafeRecord {
  chain: number
  safe: Hex
  addedAt: number
}

export interface CheckedRecord {
  txHash: Hex
  chain: number
  at: number
}

/** A Safe transaction proposed for a dapp (lib/walletconnect.ts); the dapp got its SafeTx hash. */
export interface DappTxRecord {
  /** lower case */
  safeTxHash: Hex
  chain: number
  safe: Hex
  nonce: number
  /** 1 for a call, more for a batch */
  calls: number
  method: string
  /** the WalletConnect request and session it answered */
  requestId: number
  topic: string
  /** the dapp as it described itself (unverified) */
  dapp: { name: string; url: string }
  at: number
  /** whether the answer reached the relay before the request expired */
  answered: boolean
  /** the transaction that executed it, once known */
  execution?: { tx: Hex; success: boolean }
  /** for an approveHash whose approved transaction's fields came with the request and were taken
   * off the call (nested.ts): that transaction of the Safe `safe`, as Safe's service takes it, to
   * propose it there once the approval is executed (flows.ts, listApproved) */
  approved?: { safe: Hex; hash: Hex; tx: ServiceFields }
}

/** A Safe transaction's fields as Safe's service takes them (safe.ts, toService). */
export interface ServiceFields {
  to: string
  value: string
  data: string
  operation: number
  safeTxGas: string
  baseGas: string
  gasPrice: string
  gasToken: string
  refundReceiver: string
  nonce: number
}

export interface HeldRecord {
  safeTxHash: Hex
  chain: number
  safe: Hex
  signature: Hex
  at: number
}

const STRICT: IDBTransactionOptions = { durability: 'strict' }

export function treeId(chain: number, safe: string, root: string): string {
  return `${chain}:${safe.toLowerCase()}:${root.toLowerCase()}`
}

/** Opens the app's database, upgrading it if needed. An open tab of an older version blocks the
 * upgrade (it has to close first); this version gives way to a newer one opened in another tab and
 * calls `onNewer`. */
export function openDb(factory: IDBFactory = indexedDB, name = DB_NAME, onNewer?: () => void): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = factory.open(name, DB_VERSION)
    req.onupgradeneeded = (e) => {
      const db = req.result
      if (e.oldVersion < 1) {
        db.createObjectStore('device', { keyPath: 'id' })
        db.createObjectStore('certs', { keyPath: 'chain' })
        const trees = db.createObjectStore('trees', { keyPath: 'id' })
        trees.createIndex('place', ['chain', 'safeLower'])
        db.createObjectStore('uses', { keyPath: ['chain', 'safe', 'root', 'keyIndex'] })
        db.createObjectStore('stateless', { keyPath: 'id', autoIncrement: true })
        db.createObjectStore('safes', { keyPath: ['chain', 'safeLower'] })
        db.createObjectStore('settings', { keyPath: 'key' })
        db.createObjectStore('checked', { keyPath: 'txHash' })
        db.createObjectStore('held', { keyPath: 'safeTxHash' })
      }
      if (e.oldVersion < 2) db.createObjectStore('dapp', { keyPath: 'safeTxHash' })
      if (e.oldVersion < 3) db.createObjectStore('ops', { keyPath: 'number' })
      // version 4: the list is per owner; operations already kept get owner '' (any owner)
      if (e.oldVersion < 4) {
        const kept = req.transaction!.objectStore('ops').getAll()
        kept.onsuccess = () => {
          db.deleteObjectStore('ops')
          const s = db.createObjectStore('ops', { keyPath: ['owner', 'number'] })
          for (const r of kept.result as OpRecord[]) s.put({ ...r, owner: '' })
        }
      }
    }
    req.onsuccess = () => {
      const db = req.result
      // a newer version in another tab waits for this connection: let it go
      db.onversionchange = () => {
        db.close()
        onNewer?.()
      }
      resolve(db)
    }
    req.onerror = () => reject(req.error)
    req.onblocked = () => reject(new Error('the app is open in an older version in another tab: close that tab, then reload this page'))
  })
}

function done(t: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    t.oncomplete = () => resolve()
    t.onerror = () => reject(t.error)
    t.onabort = () => reject(t.error ?? new Error('transaction aborted'))
  })
}

function result<T>(r: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    r.onsuccess = () => resolve(r.result)
    r.onerror = () => reject(r.error)
  })
}

/** Writes records in one strict-durability transaction and resolves once it has completed. `add`
 * refuses an existing key, which is how a one-time key's use stays unique. */
export async function writeStrict(db: IDBDatabase, store: string, records: unknown[], mode: 'put' | 'add' = 'put'): Promise<void> {
  const t = db.transaction(store, 'readwrite', STRICT)
  const s = t.objectStore(store)
  const fin = done(t)
  for (const r of records) {
    const req = mode === 'add' ? s.add(r) : s.put(r)
    // an error aborts the transaction; the abort is what rejects
    req.onerror = (e) => e.preventDefault()
  }
  await fin
}

export async function get<T>(db: IDBDatabase, store: string, key: IDBValidKey): Promise<T | undefined> {
  const t = db.transaction(store, 'readonly')
  return (await result(t.objectStore(store).get(key))) as T | undefined
}

export async function all<T>(db: IDBDatabase, store: string, query?: IDBKeyRange | IDBValidKey): Promise<T[]> {
  const t = db.transaction(store, 'readonly')
  return (await result(t.objectStore(store).getAll(query))) as T[]
}

export async function remove(db: IDBDatabase, store: string, key: IDBValidKey): Promise<void> {
  const t = db.transaction(store, 'readwrite', STRICT)
  const fin = done(t)
  t.objectStore(store).delete(key)
  await fin
}

// --- typed helpers ---

type AnyDevice = DeviceRecord | BoardRecord | AdminDeviceRecord

/** This browser's device under a combined owner (without a board); undefined otherwise. */
export async function getDevice(db: IDBDatabase): Promise<DeviceRecord | undefined> {
  const r = await get<AnyDevice>(db, 'device', 'this')
  return r && !('kind' in r && r.kind) ? (r as DeviceRecord) : undefined
}

/** The member's board, if the app uses one. */
export async function getBoard(db: IDBDatabase): Promise<BoardRecord | undefined> {
  const r = await get<AnyDevice>(db, 'device', 'this')
  return r && (r as BoardRecord).kind === 'board' ? (r as BoardRecord) : undefined
}

/** This browser's device key under an AdminOwner, if it has one. */
export async function getAdminDevice(db: IDBDatabase): Promise<AdminDeviceRecord | undefined> {
  const r = await get<AnyDevice>(db, 'device', 'this')
  return r && (r as AdminDeviceRecord).kind === 'admin' ? (r as AdminDeviceRecord) : undefined
}

/** One owner's list of admin operations, by number, with those kept before the list was per owner
 * (owner ''). Of two under one number (a kept one taken up again, the same operation), the answered
 * one comes last. */
export async function ops(db: IDBDatabase, owner: string): Promise<OpRecord[]> {
  const o = owner.toLowerCase()
  const list = (await all<OpRecord>(db, 'ops')).filter((r) => r.owner === o || r.owner === '')
  return list.sort((a, b) => a.number - b.number || Number(!!a.call) - Number(!!b.call))
}

/** Keeps an operation; refuses another operation under an (owner, number) already kept, or under
 * the number in a record kept before version 4 (owner ''), unless it is the same operation (its answer arriving, or another tab with the same request), and keeps an
 * answer already there. The number is read and written in one readwrite transaction: IndexedDB runs
 * those on one store one after another, so two tabs can't both find a number free
 * (formal/keylog/Keylog/Admin.lean, `ops_safe`, its key being the owner and the number). */
export async function putOp(db: IDBDatabase, rec: OpRecord): Promise<void> {
  if (!/^0x[0-9a-f]{40}$/i.test(rec.owner)) throw new Error('an admin operation is kept with its owner')
  rec = { ...rec, owner: rec.owner.toLowerCase() }
  const t = db.transaction('ops', 'readwrite', STRICT)
  const s = t.objectStore('ops')
  const fin = done(t)
  let refused: Error | undefined
  // the owner's record under this number, and one kept before version 4 (owner '', any owner):
  // both read in this transaction, and either holding another operation refuses
  const mine = s.get([rec.owner, rec.number])
  const before = s.get(['', rec.number])
  before.onsuccess = () => {
    const had = mine.result as OpRecord | undefined
    const old = before.result as OpRecord | undefined
    if ([had, old].some((r) => r && JSON.stringify(r.op) !== JSON.stringify(rec.op))) {
      refused = new Error(`operation ${rec.number} is already another operation`)
      t.abort()
    } else if (!(had?.call && !rec.call)) {
      s.put(rec).onerror = (e) => e.preventDefault()
    }
  }
  try {
    await fin
  } catch (e) {
    throw refused ?? e
  }
}

/** Whether the app holds a device or a board. */
export async function hasMember(db: IDBDatabase): Promise<boolean> {
  return (await get(db, 'device', 'this')) !== undefined
}

export const certs = (db: IDBDatabase) => all<CertRecord>(db, 'certs')

export async function treesFor(db: IDBDatabase, chain: number, safe: string): Promise<TreeRecord[]> {
  const t = db.transaction('trees', 'readonly')
  const rows = (await result(t.objectStore('trees').index('place').getAll([chain, safe.toLowerCase()]))) as TreeRecord[]
  return rows.sort((a, b) => a.generation - b.generation || a.start - b.start)
}

export function putTree(db: IDBDatabase, tree: TreeRecord): Promise<void> {
  return writeStrict(db, 'trees', [{ ...tree, safeLower: tree.safe.toLowerCase() }])
}

/** The key log's uses of one tree. */
export function usesOf(db: IDBDatabase, chain: number, safe: string, root: string): Promise<UseRecord[]> {
  const s = safe.toLowerCase()
  const r = root.toLowerCase()
  return all<UseRecord>(db, 'uses', IDBKeyRange.bound([chain, s, r, 0], [chain, s, r, Number.MAX_SAFE_INTEGER]))
}

export const safes = (db: IDBDatabase) => all<SafeRecord>(db, 'safes')

export function putSafe(db: IDBDatabase, rec: SafeRecord): Promise<void> {
  return writeStrict(db, 'safes', [{ ...rec, safeLower: rec.safe.toLowerCase() }])
}

export async function setting<T>(db: IDBDatabase, key: string): Promise<T | undefined> {
  return (await get<{ key: string; value: T }>(db, 'settings', key))?.value
}

export function putSetting(db: IDBDatabase, key: string, value: unknown): Promise<void> {
  return writeStrict(db, 'settings', [{ key, value }])
}

/** Everything this device holds, for "forget this device". */
export async function wipe(db: IDBDatabase): Promise<void> {
  const names = Array.from(db.objectStoreNames)
  const t = db.transaction(names, 'readwrite', STRICT)
  const fin = done(t)
  for (const n of names) t.objectStore(n).clear()
  await fin
}
