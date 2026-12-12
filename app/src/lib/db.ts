// The app's storage: one IndexedDB database per profile (lib/profiles.ts). Its keys are encrypted at
// rest (docs/notes/signer-app.md, decision 3): writes seal them, under the main key the member's
// password unlocks (lib/sealed.ts, lib/vault.ts), and the typed readers below open them while
// unlocked. Which fields are secret is in lib/sealed.ts (`secretFields`): the device record's seeds,
// each tree's salt, and a setup under way ('adminSetup'). The rest is stored as it is.
//
// Stores:
//   device     "this": this browser's device key under an AdminOwner (ADMIN_KEYS), its slot and
//              owner. A record of the earlier setup (a member's device key from a 24-word phrase,
//              or a board as the member key) is only recognized (`getEarlier`)
//   certs      the earlier setup's device certificates (unused since its screens went, #18)
//   trees      key trees: where they belong, the salt (secret), the root, the public cache
//   uses       the key log: one record per one-time key used, unique per (chain, Safe, root, key)
//   stateless  stateless signatures, recorded before they are made (they count against a budget)
//   safes      the earlier setup's joined Safes (unused since #18)
//   settings   RPC URLs and the like; 'vault', the password's record (lib/vault.ts)
//   checked    executions whose signatures the stale-log check has already compared
//   held       this owner's signatures the Transaction Service didn't keep (it keeps the first)
//   dapp       (version 2) the earlier setup's dapps over WalletConnect (unused since #18)
//   ops        (version 3) an AdminOwner's admin operations, by number: each request as the admin
//              device was shown it, and once it answered, the call that applies the operation on
//              any chain. A number is asked for one operation only: the admin key must never sign
//              two operations with one number (an admin device that forgets can't refuse it)
//
// Writes that a signature depends on use a strict-durability transaction and wait for it to
// complete: the record is on disk before the signature exists.

import { SECRET_STORES, type Sealed, openRecord, sealRecord } from './sealed'

export type Hex = `0x${string}`

export const DB_NAME = 'winterlock'
export const DB_VERSION = 4

/** A record of the earlier setup, before AdminOwner: a member's device key from a 24-word phrase
 * (a record without `kind`), or a board as the member key (`kind` 'board'). This version doesn't
 * sign with it; it says so (screens/onboarding.tsx, EarlierSetup). */
export interface Earlier {
  kind: 'device' | 'board'
  owner: Hex
}

/** What AdminOwner setups of this build write. */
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

/** Where the key that signs the Safe's transactions lives. Today only 'browser': this record holds
 * it (seed, publicKey, keptLeaves, slot). Later a board or phone too, with the extension as their
 * companion holding no key (cold/cold): not built yet. */
export type TxDevice = 'browser' | 'board' | 'phone'

/** Where this owner's transaction key lives: a record from before the field is this browser. */
export const txDeviceOf = (d: Pick<AdminDeviceRecord, 'txDevice'>): TxDevice => d.txDevice ?? 'browser'

/** This browser's device key under an AdminOwner: the admin key (12 words) is on the admin device,
 * or here; this browser holds a device key, in one of the owner's slots. Three setups follow:
 * hot/hot (both keys in the browser), hot/cold (the admin key on a board or phone) and, later,
 * cold/cold (`txDevice` a board or phone too). */
export interface AdminDeviceRecord {
  id: 'this'
  kind: 'admin'
  keys: typeof ADMIN_KEYS
  owner: Hex
  /** the owner's first admin key, written into it at creation: the owner's address follows from it */
  firstAdmin: KeyRef
  adminDevice: AdminDevice
  /** where the transaction key lives (TxDevice); missing on records from before: this browser */
  txDevice?: TxDevice
  /** with the admin key in this browser: its 12 words' 16-byte seed (screens/setup.tsx) */
  adminSeed?: Hex
  /** the 12 words were moved here from elsewhere: this browser knows nothing they signed before */
  wordsMovedIn?: boolean
  seed: Hex
  publicKey: Hex
  keptLeaves: Hex
  /** the slot this device's key is in, and the operation that set it there */
  slot: number
  setting: number
  createdAt: number
  /** at rest: `seed` and `adminSeed`, sealed (lib/sealed.ts). `getAdminDevice` opens them while
   * unlocked; while locked it gives the record with this in their place */
  sealed?: Sealed
}

/** An admin operation, as the app keeps the owner's list. */
/** The owner as the walk below an operation's number gave it when this browser planned the
 * operation: its admin key and its three slots (index 0 is slot 1; null when empty). A hand-in sends
 * the operation only while the walk below its number gives the same (admin-chain.ts, `walkFrom`). */
export interface Basis {
  admin: KeyRef
  slots: ({ key: KeyRef; setting: number } | null)[]
}

export interface OpRecord {
  /** the owner it is for, lowercase: each owner counts its own numbers */
  owner: string
  number: number
  /** A slot's operation names the key it expects in the slot when it applies (`was`; null: the slot
   * empty), as the owner's second version takes it: if the slot holds anything else then, the
   * operation uses up its number and changes nothing.
   * `new-words`: an update to new words the phone makes (Ask::UpdateToNewWords), so its key comes
   * with the answer: only ever unanswered, as the record kept before the request is shown. Its
   * answer is kept as the update it names, in place of this record (putOp), as any answered record
   * takes an unanswered one's place. */
  op:
    | { kind: 'set'; slot: number; was: KeyRef | null; key: KeyRef }
    | { kind: 'empty'; slot: number; was: KeyRef | null }
    | { kind: 'update'; key: KeyRef; reset: boolean }
    | { kind: 'new-words'; reset: boolean }
  /** the request as the admin device got it (the phone's QR text) */
  request: string
  /** once the admin device answered: the admin key that signed, and the call to the owner that applies it */
  signer?: KeyRef
  call?: Hex
  at: number
  /** an update the move kept (admin-move.tsx): the kind of device that holds the new key */
  device?: 'board' | 'phone'
  /** an update the move kept: where the admin key was when the move started (the device record
   * names the new one once the move is answered) */
  from?: 'browser' | 'board' | 'phone'
  /** an update the move kept whose new key the admin device that held the admin key made itself:
   * new words on the phone, or on the board (which then waits for the app to finish or abandon the
   * move, ADMIN_FINISH or ADMIN_ABANDON) */
  ownWords?: true
  /** an update to a key held elsewhere, unanswered: the new key's half (its answer's CBOR, hex), kept
   * before the current admin device signs, so that a reload goes on with the move from there.
   * Dropped once the number is answered. */
  half?: Hex
  /** unanswered, other operations this one replaced under its number, oldest first (putOp): a board
   * that signed one of them signs no other under this number, so the app asks it for that one again.
   * Dropped once the number is answered. */
  replaced?: { op: OpRecord['op']; request: string; basis?: Basis }[]
  /** the owner it was planned on (`Basis`); every record this browser plans has one, the relayer's
   * (`withRelayerOps`) none */
  basis?: Basis
  /** a request to the relayer has contained it: written before the first such request leaves the
   * browser (`markCarried`), and never cleared. A carried record never leaves the list and never
   * loses its answer. */
  carried?: true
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
  /** made under the rule that each of its signatures goes out only once the relayer's queue has
   * recorded it (queues.ts, #47): its stale-log check needs the relayer and the chain, not Safe's
   * service. Unset for a tree made before. */
  relayerFirst?: boolean
  /** at rest: `salt`, sealed (lib/sealed.ts); `treesFor` opens it while unlocked */
  sealed?: Sealed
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
  /** The device key that signs (its public key), and the digest it signs: what its budget counts. */
  key?: Hex
  digest?: Hex
}

export interface CheckedRecord {
  txHash: Hex
  chain: number
  at: number
}

/** A Safe transaction proposed for a dapp over WalletConnect (the earlier setup); the dapp got its
 * SafeTx hash. */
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
      // version 4: the list is per owner; operations kept before it, which named no owner, are dropped
      if (e.oldVersion < 4) {
        db.deleteObjectStore('ops')
        db.createObjectStore('ops', { keyPath: ['owner', 'number'] })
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
 * refuses an existing key, which is how a one-time key's use stays unique. A secret in a record is
 * sealed first (lib/sealed.ts), and refused without the key: nothing writes a key in the clear. */
export async function writeStrict(db: IDBDatabase, store: string, records: unknown[], mode: 'put' | 'add' = 'put'): Promise<void> {
  if (SECRET_STORES.includes(store)) records = await Promise.all(records.map((r) => sealRecord(db, store, r)))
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

/** This browser's device key under an AdminOwner, if it has one. While locked, without `seed` and
 * `adminSeed`: they stay in `sealed`, and nothing signs. */
export async function getAdminDevice(db: IDBDatabase): Promise<AdminDeviceRecord | undefined> {
  const r = await get<AdminDeviceRecord | { kind?: string }>(db, 'device', 'this')
  return r && r.kind === 'admin' ? openRecord(db, 'device', r as AdminDeviceRecord) : undefined
}

/** A record of the earlier setup in this browser, if it holds one. */
export async function getEarlier(db: IDBDatabase): Promise<Earlier | undefined> {
  const r = await get<{ kind?: string; owner?: Hex }>(db, 'device', 'this')
  if (!r || r.kind === 'admin') return undefined
  return { kind: r.kind === 'board' ? 'board' : 'device', owner: (r.owner ?? '0x') as Hex }
}

/** One owner's list of admin operations, by number: one record per number. */
export async function ops(db: IDBDatabase, owner: string): Promise<OpRecord[]> {
  const o = owner.toLowerCase()
  return (await all<OpRecord>(db, 'ops')).filter((r) => r.owner === o).sort((a, b) => a.number - b.number)
}

/** Keeps an operation under its (owner, number). An ANSWERED record there is never replaced and
 * never loses its answer here: another operation is refused; the same one again keeps the record as
 * it is (its answer, `carried`, its basis). Only `dropAnswer` takes an answer away, from a record
 * never carried that can no longer apply. An unanswered record of another
 * operation is replaced, and its request kept in `replaced` until the number is answered. So per
 * owner and number at most one operation is ever kept answered, and only a kept answer is handed on
 * (the screens keep it here before they hand it to the relayer). The record is read and written in
 * one readwrite transaction: IndexedDB runs those on one store one after another, so of two tabs'
 * answers under one number one is kept and the other refused (formal/keylog/Keylog/Admin.lean,
 * `answered_one`, its key being the owner and the number). */
export async function putOp(db: IDBDatabase, rec: OpRecord): Promise<void> {
  if (!/^0x[0-9a-f]{40}$/i.test(rec.owner)) throw new Error('an admin operation is kept with its signer')
  rec = { ...rec, owner: rec.owner.toLowerCase() }
  const t = db.transaction('ops', 'readwrite', STRICT)
  const s = t.objectStore('ops')
  const fin = done(t)
  let refused: Error | undefined
  // the record under this number, read and written in this transaction
  const got = s.get([rec.owner, rec.number])
  got.onsuccess = () => {
    const had = got.result as OpRecord | undefined
    const op = JSON.stringify(rec.op)
    if (had?.call && JSON.stringify(had.op) !== op) {
      refused = new Error(`operation ${rec.number} is already another operation, answered`)
      t.abort()
      return
    }
    // the same operation answered already: the record stays as it is
    if (had?.call) return
    const { replaced: _, carried: _c, ...out } = rec
    if (!rec.call) {
      // the requests this number was shown for before, this one's left out: once each
      const earlier = [...(had ? [...(had.replaced ?? []), { op: had.op, request: had.request, ...(had.basis ? { basis: had.basis } : {}) }] : []), ...(rec.replaced ?? [])]
      const seen = new Set([op])
      const replaced = earlier.filter((r) => !seen.has(JSON.stringify(r.op)) && !!seen.add(JSON.stringify(r.op)))
      if (replaced.length) Object.assign(out, { replaced })
    }
    s.put(out).onerror = (e) => e.preventDefault()
  }
  try {
    await fin
  } catch (e) {
    throw refused ?? e
  }
}

/** Marks `recs` carried before a request that contains them leaves the browser: in one durable
 * transaction, each only while it is still answered with the same call. If another tab changed one
 * since it was read (`dropAnswer`), nothing is marked: false, and the caller reads the list again. */
export async function markCarried(db: IDBDatabase, recs: OpRecord[]): Promise<boolean> {
  if (!recs.length) return true
  const t = db.transaction('ops', 'readwrite', STRICT)
  const s = t.objectStore('ops')
  const fin = done(t)
  let changed = false
  for (const rec of recs) {
    const got = s.get([rec.owner.toLowerCase(), rec.number])
    got.onsuccess = () => {
      if (changed) return
      const had = got.result as OpRecord | undefined
      if (!had?.call || had.call.toLowerCase() !== rec.call?.toLowerCase()) {
        changed = true
        t.abort()
        return
      }
      if (!had.carried) s.put({ ...had, carried: true }).onerror = (e) => e.preventDefault()
    }
  }
  try {
    await fin
    return true
  } catch (e) {
    if (changed) return false
    throw e
  }
}

/** A record a hand-in stopped: the walk below its number no longer gives the owner it was planned
 * on, so it can't apply as the member signed it. Never carried: it loses its answer and is an
 * unanswered request under its number again (the next operation planned there replaces it, and a
 * board that signed it is asked for it again). Carried: it stays as it is. In one transaction:
 * 'dropped', 'carried', or 'changed' when another tab changed it since it was read. */
export async function dropAnswer(db: IDBDatabase, rec: OpRecord): Promise<'dropped' | 'carried' | 'changed'> {
  const t = db.transaction('ops', 'readwrite', STRICT)
  const s = t.objectStore('ops')
  const fin = done(t)
  let out: 'dropped' | 'carried' | 'changed' = 'changed'
  const got = s.get([rec.owner.toLowerCase(), rec.number])
  got.onsuccess = () => {
    const had = got.result as OpRecord | undefined
    if (!had?.call || had.call.toLowerCase() !== rec.call?.toLowerCase()) return
    if (had.carried) {
      out = 'carried'
      return
    }
    const { call: _c, signer: _s, device: _d, carried: _k, ...left } = had
    s.put({ ...left, at: Date.now() }).onerror = (e) => e.preventDefault()
    out = 'dropped'
  }
  await fin
  return out
}

/** The key trees of a Safe on a chain; while locked, without their salts. */
export async function treesFor(db: IDBDatabase, chain: number, safe: string): Promise<TreeRecord[]> {
  const t = db.transaction('trees', 'readonly')
  const rows = (await result(t.objectStore('trees').index('place').getAll([chain, safe.toLowerCase()]))) as TreeRecord[]
  const open = await Promise.all(rows.map((r) => openRecord(db, 'trees', r)))
  return open.sort((a, b) => a.generation - b.generation || a.start - b.start)
}

export function putTree(db: IDBDatabase, tree: TreeRecord): Promise<void> {
  return writeStrict(db, 'trees', [{ ...tree, safeLower: tree.safe.toLowerCase() }])
}

/** A device key's stateless signatures, in the order they were recorded (the store's keys count up). Every record
 * with the key, so that one without a digest reaches the check (encodeDigests) as damage. */
export async function signaturesOf(db: IDBDatabase, key: Hex): Promise<StatelessRecord[]> {
  const k = key.toLowerCase()
  return (await all<StatelessRecord>(db, 'stateless')).filter((r) => r.key?.toLowerCase() === k)
}

/** The key log's uses of one tree. */
export function usesOf(db: IDBDatabase, chain: number, safe: string, root: string): Promise<UseRecord[]> {
  const s = safe.toLowerCase()
  const r = root.toLowerCase()
  return all<UseRecord>(db, 'uses', IDBKeyRange.bound([chain, s, r, 0], [chain, s, r, Number.MAX_SAFE_INTEGER]))
}

/** A setting's value; a sealed one ('adminSetup') is undefined while locked. */
export async function setting<T>(db: IDBDatabase, key: string): Promise<T | undefined> {
  const r = await get<{ key: string; value: T; sealed?: Sealed }>(db, 'settings', key)
  return (r?.sealed ? await openRecord(db, 'settings', r) : r)?.value
}

export function putSetting(db: IDBDatabase, key: string, value: unknown): Promise<void> {
  return writeStrict(db, 'settings', [{ key, value }])
}

/** The records of what this browser's keys signed: the key log (uses, stateless) and the admin
 * operations (ops). They hold no key, and a delete keeps them: the admin key comes back from the 12
 * words, and with its operations kept here it still answers at most one operation per owner and
 * number in this browser (putOp); a new device key has new roots, so the old uses don't touch it. */
export const KEPT_STORES = ['uses', 'stateless', 'ops']

/** Everything this device holds but the records of what its keys signed (KEPT_STORES), for "forget
 * this device" and for a forgotten password. */
export async function wipe(db: IDBDatabase): Promise<void> {
  const names = Array.from(db.objectStoreNames).filter((n) => !KEPT_STORES.includes(n))
  const t = db.transaction(names, 'readwrite', STRICT)
  const fin = done(t)
  for (const n of names) t.objectStore(n).clear()
  await fin
}
