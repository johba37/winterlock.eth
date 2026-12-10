// Profiles: separate wallets in one extension, kept apart so that nothing links them. Prepared for
// a later update; until it comes there is one profile and no screen for them.
//
// Each profile is a database of its own: its owner, the browser's key and key log, its Safes, its
// settings (the relayer and the RPC it talks to) and its connected sites. Nothing in one profile
// can read another's, and no record carries a profile field. WalletConnect keeps its own storage
// per profile too (a storage prefix), so each profile has its own client key and so its own ID at
// WalletConnect's relay.
//
// The registry below only names the profiles and which one is active. The first profile is the
// database the app always used ('winterlock'), so nothing moves on update.
//
// What a profile can't separate: the browser's network address, which every profile shares (the
// sites, the relayer and the RPC each see it). Separate addresses need separate network paths, which
// the browser or the system sets, not the extension.

import { toHex } from 'viem'
import { DB_NAME } from './db'

export interface Profile {
  id: string
  /** the member's name for it */
  name: string
  /** its database */
  db: string
  created: number
}

const REGISTRY = 'winterlock-profiles'
const ACTIVE = 'active'

/** The profile of the database the app always used. */
export const FIRST: Profile = { id: 'first', name: 'Profile 1', db: DB_NAME, created: 0 }

function openRegistry(factory: IDBFactory): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = factory.open(REGISTRY, 1)
    req.onupgradeneeded = () => {
      req.result.createObjectStore('profiles', { keyPath: 'id' })
      req.result.createObjectStore('meta', { keyPath: 'key' })
    }
    req.onsuccess = () => resolve(req.result)
    req.onerror = () => reject(req.error)
  })
}

function run<T>(db: IDBDatabase, stores: string[], mode: IDBTransactionMode, body: (t: IDBTransaction) => IDBRequest<T> | void): Promise<T | undefined> {
  return new Promise((resolve, reject) => {
    const t = db.transaction(stores, mode)
    const req = body(t)
    t.oncomplete = () => resolve(req ? req.result : undefined)
    t.onerror = () => reject(t.error)
    t.onabort = () => reject(t.error)
  })
}

async function withRegistry<T>(factory: IDBFactory, f: (db: IDBDatabase) => Promise<T>): Promise<T> {
  const db = await openRegistry(factory)
  try {
    // the first profile is there from the start: the database the app always used
    await run(db, ['profiles'], 'readwrite', (t) => {
      const s = t.objectStore('profiles')
      const g = s.get(FIRST.id)
      g.onsuccess = () => {
        if (!g.result) s.put(FIRST)
      }
    })
    return await f(db)
  } finally {
    db.close()
  }
}

/** Every profile, the first one first. */
export function profiles(factory: IDBFactory = indexedDB): Promise<Profile[]> {
  return withRegistry(factory, async (db) => {
    const all = ((await run(db, ['profiles'], 'readonly', (t) => t.objectStore('profiles').getAll())) ?? []) as Profile[]
    return all.sort((a, b) => a.created - b.created)
  })
}

/** The profile the app opens: the first one until another is chosen. */
export function activeProfile(factory: IDBFactory = indexedDB): Promise<Profile> {
  return withRegistry(factory, async (db) => {
    const a = (await run(db, ['meta'], 'readonly', (t) => t.objectStore('meta').get(ACTIVE))) as { id: string } | undefined
    const p = a && ((await run(db, ['profiles'], 'readonly', (t) => t.objectStore('profiles').get(a.id))) as Profile | undefined)
    return p ?? FIRST
  })
}

/** A new, empty profile with a database of its own. It isn't made active. */
export function addProfile(factory: IDBFactory, name: string): Promise<Profile> {
  const id = toHex(crypto.getRandomValues(new Uint8Array(8))).slice(2)
  const p: Profile = { id, name, db: `${DB_NAME}-${id}`, created: Date.now() }
  return withRegistry(factory, async (db) => {
    await run(db, ['profiles'], 'readwrite', (t) => t.objectStore('profiles').add(p))
    return p
  })
}

/** Makes a profile the one the app opens. The app reloads to open it: nothing of the other stays in
 * memory. */
export function setActiveProfile(factory: IDBFactory, id: string): Promise<void> {
  return withRegistry(factory, async (db) => {
    const p = await run(db, ['profiles'], 'readonly', (t) => t.objectStore('profiles').get(id))
    if (!p) throw new Error(`No profile ${id}`)
    await run(db, ['meta'], 'readwrite', (t) => t.objectStore('meta').put({ key: ACTIVE, id }))
  })
}

/** WalletConnect's storage prefix for a profile: none for the first, so its sessions stay. */
export const walletConnectPrefix = (p: Profile | undefined): string | undefined => (p && p.id !== FIRST.id ? p.id : undefined)
