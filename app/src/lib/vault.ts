// The password that unlocks this browser's keys, the lock, and the move of plain records to sealed
// ones (lib/sealed.ts says which fields are secret).
//
// The crypto. One random main key (AES-GCM-256) seals the secrets. The password wraps it:
// PBKDF2-SHA-256 over the password (NFC) with a random 16-byte salt and ITERATIONS rounds gives 32
// bytes (one block: an attacker and the browser each run the rounds once per guess). HKDF-SHA-256
// expands them into an AES-GCM key that wraps the main key and a check value, kept so that a wrong
// password is told apart from a damaged record. The record (setting
// 'vault') holds the salt, the count, the check value and the wrapped key. A new password wraps the
// same main key again: no other record changes. WebCrypto only (no new dependency); AES and the
// hashes are symmetric, so no elliptic curve is involved.
//
// While unlocked, the main key is in this page's memory, as a CryptoKey that can't be exported. In the
// extension it is also in storage.session: memory only, cleared when the browser closes, and not
// given to content scripts (Chrome's default access, TRUSTED_CONTEXTS, which the extension never
// changes; content.js doesn't use storage). So the side panel can close and open again, and a site's
// request can open it, without the password until the auto-lock. Any page of the extension can read
// it there, as it can read the keys' records. In the web app (development and tests), page memory
// only: a reload locks.
//
// Auto-lock: after `autoLock` minutes without the member's input in the app (a click or a key), the
// key is dropped everywhere. A site's request isn't the member's input and doesn't keep it unlocked.
// While no page of the extension is open, an alarm (the alarms permission) wakes background.js when
// the lock is due, and it drops the key from storage.session: counted from the input time kept
// there, which touch() keeps at most every 30 s, so up to 30 s after the deadline, never before it.
// A page that opens checks the deadline too.
//
// Why it locked, for the locked screen: "now" (the member's "Lock now", or "Lock" in the switcher's
// menu), "idle" (the auto-lock, here or in background.js) or, when none is kept, "restart" (the
// browser session ended: a restart or an update of the extension; a reload in the web app). Kept in
// page memory and in storage.session next to the key's entries: a plain enum and a time, nothing about
// the keys. Each unlock drops it.
//
// Not protected: anything that runs in this browser while it is unlocked (malware, a page of this
// extension that is compromised) can use the keys. The password protects a copy of the profile's
// files, and the keys of a browser someone uses while it is locked.
//
// The move (`migrate`), run when the password is set and on every unlock: records that hold a secret
// in the clear (from before the password) get it sealed in three steps, each checking that the record
// is still as it was read: (1) the sealed copy is written next to the clear one; (2) each copy is read
// back and opened, and compared with the clear one; (3) in one transaction, the clear ones go. A stop
// anywhere leaves every record readable: before (3) both are there and the clear one is used; (3) is
// one transaction. The key log and the admin operations aren't touched.

import { bytesToHex } from 'viem'
import { all, get, putSetting, setting, wipe, writeStrict } from './db'
import { ext } from './extension'
import { LockedError, SEALED_SETTINGS, type Sealed, clearKey, dropKey, fromHex, isLocked, keyOf, open, placeOf, plainSecrets, seal, setKey } from './sealed'

type Hex = `0x${string}`

/** PBKDF2's rounds for a new password. */
export const ITERATIONS = 600_000
/** The shortest password taken. */
export const MIN_LENGTH = 8
/** Auto-lock after this many minutes without input, unless the member chose otherwise; 0: only when
 * the browser closes. */
export const AUTO_LOCK_DEFAULT = 60
export const AUTO_LOCK_CHOICES = [10, 60, 480, 0] as const

const RECORD = 'vault'
const AUTO_LOCK = 'vault:autoLock'
const CHECK_LABEL = 'winterlock/vault/check/v1'
const KEK_LABEL = 'winterlock/vault/wrap/v1'
const WRAP_AAD = 'winterlock/vault/main-key/v1'

export interface VaultRecord {
  v: 1
  kdf: 'PBKDF2-SHA-256'
  iterations: number
  salt: Hex
  check: Hex
  iv: Hex
  wrapped: Hex
  at: number
}

export class WrongPassword extends Error {
  constructor() {
    super('That password is wrong.')
  }
}

const enc = new TextEncoder()
const rand = (n: number) => crypto.getRandomValues(new Uint8Array(n))

// --- the password ---

async function derive(password: string, salt: Uint8Array<ArrayBuffer>, iterations: number): Promise<{ kek: CryptoKey; check: Hex }> {
  const pw = enc.encode(password.normalize('NFC'))
  const base = await crypto.subtle.importKey('raw', pw, 'PBKDF2', false, ['deriveBits'])
  pw.fill(0)
  const bits = new Uint8Array(await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations }, base, 256))
  const prk = await crypto.subtle.importKey('raw', bits, 'HKDF', false, ['deriveBits'])
  bits.fill(0)
  const expand = async (label: string) =>
    new Uint8Array(await crypto.subtle.deriveBits({ name: 'HKDF', hash: 'SHA-256', salt: new Uint8Array(0), info: enc.encode(label) }, prk, 256))
  const wrapping = await expand(KEK_LABEL)
  const kek = await crypto.subtle.importKey('raw', wrapping, 'AES-GCM', false, ['encrypt', 'decrypt'])
  wrapping.fill(0)
  const check = bytesToHex(await expand(CHECK_LABEL))
  return { kek, check }
}

/** The main key, wrapped under the password: a new record. */
async function wrap(main: Uint8Array<ArrayBuffer>, password: string, iterations: number): Promise<VaultRecord> {
  const salt = rand(16)
  const { kek, check } = await derive(password, salt, iterations)
  const iv = rand(12)
  const wrapped = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: enc.encode(WRAP_AAD) }, kek, main))
  return { v: 1, kdf: 'PBKDF2-SHA-256', iterations, salt: bytesToHex(salt), check, iv: bytesToHex(iv), wrapped: bytesToHex(wrapped), at: Date.now() }
}

/** The main key's bytes from the record and the password: WrongPassword, or damage. */
async function unwrap(rec: VaultRecord, password: string): Promise<Uint8Array<ArrayBuffer>> {
  if (rec.v !== 1 || rec.kdf !== 'PBKDF2-SHA-256') throw new Error('This browser’s password record is of a version this app doesn’t know.')
  const { kek, check } = await derive(password, fromHex(rec.salt), rec.iterations)
  if (check !== rec.check) throw new WrongPassword()
  try {
    return new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: fromHex(rec.iv), additionalData: enc.encode(WRAP_AAD) }, kek, fromHex(rec.wrapped)))
  } catch {
    throw new Error('The password is right, but the key it unlocks is damaged in this browser’s storage. Start again as for a forgotten password.')
  }
}

const importMain = (main: Uint8Array<ArrayBuffer>) => crypto.subtle.importKey('raw', main, 'AES-GCM', false, ['encrypt', 'decrypt'])

/** What stops a new password: too short, or the two typed differ; null if nothing does. */
export type PasswordProblem = 'short' | 'differ'
export function newPasswordProblem(password: string, again?: string): PasswordProblem | null {
  if ([...password].length < MIN_LENGTH) return 'short'
  if (again !== undefined && password !== again) return 'differ'
  return null
}

/** Refuses a password too short to set. */
export function checkNewPassword(password: string, again?: string) {
  const p = newPasswordProblem(password, again)
  if (p === 'short') throw new Error(`Use at least ${MIN_LENGTH} characters: a copy of this browser’s files can be tried against your password without limit.`)
  if (p === 'differ') throw new Error('The two passwords differ.')
}

export async function vaultRecord(db: IDBDatabase): Promise<VaultRecord | undefined> {
  return (await setting<VaultRecord | null>(db, RECORD)) ?? undefined
}

// --- the unlocked key in this browser session (the extension's storage.session) ---

interface Kept {
  key: Hex
  /** the password record's salt when it was kept: another record (another password, or a profile
   * started again) doesn't take it */
  salt: Hex
}

const sessionArea = (): any => ext()?.storage?.session
const keptName = (db: IDBDatabase) => `winterlock-vault:${db.name}`
const activeName = (db: IDBDatabase) => `winterlock-vault-active:${db.name}`
/** Why it locked (background.js writes it too) */
const reasonName = (db: IDBDatabase) => `winterlock-vault-locked:${db.name}`

async function keep(db: IDBDatabase, main: Uint8Array<ArrayBuffer>, rec: VaultRecord) {
  const s = sessionArea()
  if (!s) return
  const now = Date.now()
  await s.set({ [keptName(db)]: { key: bytesToHex(main), salt: rec.salt } satisfies Kept, [activeName(db)]: now })
  // unlocked: why it locked last no longer holds
  s.remove(reasonName(db)).catch(() => {})
  scheduleLock(db, now)
}

async function unkeep(db: IDBDatabase) {
  unscheduleLock(db)
  await sessionArea()
    ?.remove([keptName(db), activeName(db)])
    .catch(() => {})
}

// --- the lock on time while no page of the extension is open (background.js) ---

/** The alarm's name; background.js takes the database's name from it. */
export const LOCK_ALARM = 'winterlock-lock:'
const alarmName = (db: IDBDatabase) => `${LOCK_ALARM}${db.name}`
/** touch() keeps the input time at most this often: the alarm allows for it. */
const KEEP_EVERY = 30_000

/** Asks the browser to wake background.js when the auto-lock is due, counting from `active`, the
 * input time kept in storage.session; none for "only when the browser closes". */
function scheduleLock(db: IDBDatabase, active: number) {
  const alarms = sessionArea() && ext()?.alarms
  if (!alarms) return
  const m = autoLockOf(db)
  const asked = m > 0 ? alarms.create(alarmName(db), { when: active + m * 60_000 + KEEP_EVERY }) : alarms.clear(alarmName(db))
  Promise.resolve(asked).catch(() => {})
}

function unscheduleLock(db: IDBDatabase) {
  const alarms = sessionArea() && ext()?.alarms
  if (alarms) Promise.resolve(alarms.clear(alarmName(db))).catch(() => {})
}

// --- the state the screens follow ---

export type VaultStatus = 'none' | 'locked' | 'unlocked'
export interface VaultView {
  /** none: no password yet; locked: set, its key not here; unlocked */
  status: VaultStatus
  /** records still hold a secret in the clear (from before the password) */
  plain: boolean
}

const views = new WeakMap<IDBDatabase, VaultView>()
const watchers = new Set<() => void>()
const lastActive = new WeakMap<IDBDatabase, number>()
const lastKept = new WeakMap<IDBDatabase, number>()
const minutes = new WeakMap<IDBDatabase, number>()

export const vaultView = (db: IDBDatabase): VaultView => views.get(db) ?? { status: 'none', plain: false }

export function watchVault(f: () => void): () => void {
  watchers.add(f)
  return () => watchers.delete(f)
}

// --- why it locked ---

/** now: the member locked it; idle: the auto-lock; restart: the browser session ended (none kept). */
export type LockReason = 'now' | 'idle' | 'restart'
export interface LockedBy {
  reason: LockReason
  /** when it locked (now and idle) */
  at?: number
}

const reasons = new WeakMap<IDBDatabase, LockedBy>()

/** Why `db`'s keys are locked: what the last lock in this browser session kept, else a restart. */
export const lockedBy = (db: IDBDatabase): LockedBy => reasons.get(db) ?? { reason: 'restart' }

function asLockedBy(x: unknown): LockedBy | undefined {
  const r = x as LockedBy | undefined
  return (r?.reason === 'now' || r?.reason === 'idle') && Number.isFinite(r.at) ? { reason: r.reason, at: r.at } : undefined
}

/** Keeps why it locked, here and for the other pages: asked for before the key's entries go, so
 * that they read it with the lock, and not waited for. */
function noteLocked(db: IDBDatabase, by: LockedBy) {
  reasons.set(db, by)
  sessionArea()
    ?.set({ [reasonName(db)]: by })
    .catch(() => {})
}

async function refresh(db: IDBDatabase): Promise<VaultView> {
  const rec = await vaultRecord(db)
  const status: VaultStatus = !rec ? 'none' : keyOf(db) ? 'unlocked' : 'locked'
  if (status === 'locked' && !isLocked(db)) dropKey(db)
  const v = { status, plain: await hasPlainSecrets(db) }
  views.set(db, v)
  for (const f of watchers) f()
  return v
}

async function useMain(db: IDBDatabase, main: Uint8Array<ArrayBuffer>, rec: VaultRecord) {
  setKey(db, await importMain(main))
  reasons.delete(db)
  lastActive.set(db, Date.now())
  lastKept.set(db, Date.now())
  await keep(db, main, rec)
}

const watching = new WeakSet<IDBDatabase>()

/** At the start: the key kept in this browser session, if the auto-lock hasn't passed; the move of
 * plain records if any are left. Then the view. */
export async function resumeVault(db: IDBDatabase): Promise<VaultView> {
  const rec = await vaultRecord(db)
  await loadAutoLock(db)
  if (rec && !keyOf(db)) {
    const s = sessionArea()
    const got = s ? await s.get([keptName(db), activeName(db), reasonName(db)]).catch(() => ({})) : {}
    const kept = got?.[keptName(db)] as Kept | undefined
    const active = Number(got?.[activeName(db)] ?? 0)
    if (kept?.salt === rec.salt && !overdue(db, active, Date.now())) {
      const main = fromHex(kept.key)
      setKey(db, await importMain(main))
      main.fill(0)
      reasons.delete(db)
      lastActive.set(db, active)
      lastKept.set(db, active)
      scheduleLock(db, active)
    } else {
      dropKey(db)
      // the auto-lock's time passed while no page was open; else why the last lock said, if any
      if (kept?.salt === rec.salt) noteLocked(db, { reason: 'idle', at: Date.now() })
      else {
        const by = asLockedBy(got?.[reasonName(db)])
        if (by) reasons.set(db, by)
        else reasons.delete(db)
      }
      if (kept) await unkeep(db)
    }
  }
  if (keyOf(db)) await migrate(db).catch(() => {})
  watchSession(db)
  return refresh(db)
}

/** Another page of the extension locked, unlocked or set a new password: this one follows. */
function watchSession(db: IDBDatabase) {
  const c = ext()
  if (!c?.storage?.onChanged || watching.has(db)) return
  watching.add(db)
  c.storage.onChanged.addListener((changes: Record<string, { oldValue?: unknown; newValue?: unknown }>, area: string) => {
    if (area !== 'session') return
    // why another page or background.js locked: the locked screen says so
    if (reasonName(db) in changes) {
      const by = asLockedBy(changes[reasonName(db)].newValue)
      if (by) reasons.set(db, by)
      else reasons.delete(db)
      for (const f of watchers) f()
    }
    if (!(keptName(db) in changes)) return
    const now = changes[keptName(db)].newValue as Kept | undefined
    if (!now && keyOf(db)) {
      dropKey(db)
      refresh(db)
    } else if (now && !keyOf(db)) {
      resumeVault(db)
    }
  })
}

// --- setting, unlocking, locking ---

/** Sets the first password: a new main key, wrapped under it; then the move of plain records. */
export async function createVault(db: IDBDatabase, password: string, iterations = ITERATIONS): Promise<void> {
  checkNewPassword(password)
  const main = rand(32)
  try {
    const rec = await wrap(main, password, iterations)
    // `add`: refused if another window set one meanwhile
    await writeStrict(db, 'settings', [{ key: RECORD, value: rec }], 'add').catch(async (e) => {
      if (await vaultRecord(db)) throw new Error('A password was set for this browser in another window just now. Reload this page, then unlock with that one.')
      throw e
    })
    await useMain(db, main, rec)
  } finally {
    main.fill(0)
  }
  try {
    await migrate(db)
  } finally {
    await refresh(db)
  }
}

/** Unlocks with the password (WrongPassword if it isn't); then the move of plain records. */
export async function unlock(db: IDBDatabase, password: string): Promise<void> {
  const rec = await vaultRecord(db)
  if (!rec) throw new Error('No password is set in this browser.')
  const main = await unwrap(rec, password)
  try {
    await useMain(db, main, rec)
  } finally {
    main.fill(0)
  }
  try {
    await migrate(db)
  } finally {
    await refresh(db)
  }
}

/** Locks: the main key is dropped here and from the browser session. `reason`: the member's lock
 * ("Lock now", the switcher's "Lock"), or the auto-lock's. */
export async function lock(db: IDBDatabase, reason: 'now' | 'idle' = 'now'): Promise<void> {
  if (!(await vaultRecord(db))) return
  dropKey(db)
  lastActive.delete(db)
  noteLocked(db, { reason, at: Date.now() })
  await unkeep(db)
  await refresh(db)
}

/** A new password for the same main key. */
export async function changePassword(db: IDBDatabase, current: string, next: string, again?: string): Promise<void> {
  checkNewPassword(next, again)
  const rec = await vaultRecord(db)
  if (!rec) throw new Error('No password is set in this browser.')
  const main = await unwrap(rec, current)
  try {
    const now = await wrap(main, next, ITERATIONS)
    await swapRecord(db, rec, now)
    if (keyOf(db)) await keep(db, main, now)
  } finally {
    main.fill(0)
  }
}

/** Replaces the password record only if it is still `was` (another window may have changed it). */
function swapRecord(db: IDBDatabase, was: VaultRecord, now: VaultRecord): Promise<void> {
  return new Promise((resolve, reject) => {
    const t = db.transaction('settings', 'readwrite', { durability: 'strict' })
    const s = t.objectStore('settings')
    let changed = false
    const g = s.get(RECORD)
    g.onsuccess = () => {
      if ((g.result?.value as VaultRecord | undefined)?.salt !== was.salt) {
        changed = true
        t.abort()
        return
      }
      s.put({ key: RECORD, value: now })
    }
    t.oncomplete = () => resolve()
    t.onabort = () => reject(changed ? new Error('The password was changed in another window just now: nothing changed here.') : (t.error ?? new Error('the password wasn’t changed')))
  })
}

/** Forgotten password: deletes the keys and what goes with them, the password's record included; the
 * key log and the admin operations stay (db.ts, KEPT_STORES). */
export async function deleteEverything(db: IDBDatabase): Promise<void> {
  await wipe(db)
  clearKey(db)
  lastActive.delete(db)
  reasons.delete(db)
  await unkeep(db)
  await sessionArea()
    ?.remove(reasonName(db))
    .catch(() => {})
  await refresh(db)
}

// --- auto-lock ---

async function loadAutoLock(db: IDBDatabase): Promise<number> {
  const m = (await setting<number>(db, AUTO_LOCK)) ?? AUTO_LOCK_DEFAULT
  minutes.set(db, m)
  return m
}

/** Minutes without input before the lock; 0: only when the browser closes. */
export const autoLockOf = (db: IDBDatabase): number => minutes.get(db) ?? AUTO_LOCK_DEFAULT

export async function setAutoLock(db: IDBDatabase, m: number): Promise<void> {
  if (!(AUTO_LOCK_CHOICES as readonly number[]).includes(m)) throw new Error(`no auto-lock of ${m} minutes`)
  await putSetting(db, AUTO_LOCK, m)
  minutes.set(db, m)
  if (!keyOf(db)) return
  // from the latest input any page of the extension kept, not only this page's
  const s = sessionArea()
  const got = s ? await s.get([activeName(db)]).catch(() => ({})) : {}
  scheduleLock(db, Math.max(lastKept.get(db) ?? 0, Number(got?.[activeName(db)] ?? 0)) || Date.now())
}

function overdue(db: IDBDatabase, active: number, now: number): boolean {
  const m = autoLockOf(db)
  return m > 0 && now - active >= m * 60_000
}

/** The member's input in the app: the auto-lock counts from here. Kept for the next page of the
 * extension at most every 30 s. */
export function touch(db: IDBDatabase, now = Date.now()) {
  if (!keyOf(db)) return
  lastActive.set(db, now)
  if (now - (lastKept.get(db) ?? 0) < KEEP_EVERY) return
  lastKept.set(db, now)
  sessionArea()
    ?.set({ [activeName(db)]: now })
    .catch(() => {})
  scheduleLock(db, now)
}

/** Whether the auto-lock is due now. */
export function dueToLock(db: IDBDatabase, now = Date.now()): boolean {
  return !!keyOf(db) && overdue(db, lastActive.get(db) ?? now, now)
}

// --- the move of plain records ---

interface Found {
  store: string
  rec: any
}

/** Every record that holds a secret in the clear. */
async function plainRecords(db: IDBDatabase): Promise<Found[]> {
  const out: Found[] = []
  const d = await get(db, 'device', 'this')
  if (plainSecrets('device', d)) out.push({ store: 'device', rec: d })
  for (const t of await all(db, 'trees')) if (plainSecrets('trees', t)) out.push({ store: 'trees', rec: t })
  for (const k of SEALED_SETTINGS) {
    const s = await get(db, 'settings', k)
    if (plainSecrets('settings', s)) out.push({ store: 'settings', rec: s })
  }
  return out
}

export async function hasPlainSecrets(db: IDBDatabase): Promise<boolean> {
  return (await plainRecords(db)).length > 0
}

/** JSON with sorted keys: two reads of an unchanged record give the same. */
function canon(x: unknown): string {
  if (Array.isArray(x)) return `[${x.map(canon).join(',')}]`
  if (x && typeof x === 'object') {
    return `{${Object.keys(x)
      .filter((k) => (x as any)[k] !== undefined)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${canon((x as any)[k])}`)
      .join(',')}}`
  }
  return JSON.stringify(x)
}

const keyIn = (f: Found) => (f.store === 'settings' ? f.rec.key : f.rec.id)

/** One strict transaction over the stores of `found`: `body` reads each record there and decides. */
function inOne(db: IDBDatabase, found: Found[], body: (f: Found, now: any, put: (r: unknown) => void) => void, during?: (t: IDBTransaction) => void): Promise<void> {
  return new Promise((resolve, reject) => {
    const stores = [...new Set(found.map((f) => f.store))]
    const t = db.transaction(stores, 'readwrite', { durability: 'strict' })
    for (const f of found) {
      const s = t.objectStore(f.store)
      const g = s.get(keyIn(f))
      g.onsuccess = () => body(f, g.result, (r) => s.put(r))
    }
    t.oncomplete = () => resolve()
    t.onerror = () => reject(t.error)
    t.onabort = () => reject(t.error ?? new Error('the move to sealed records stopped'))
    during?.(t)
  })
}

/** Points where a test stops the move, as a crash or a closed browser would. */
export interface MoveHooks {
  /** inside step 1's or step 3's transaction, once its writes are asked for (abort it to stop there) */
  during?: (step: 1 | 3, t: IDBTransaction) => void
  /** after step 1 or 2 (throw to stop there) */
  after?: (step: 1 | 2) => void | Promise<void>
}

/** Seals every secret still in the clear (the three steps above). Returns how many records were
 * moved; a record whose sealed copy didn't read back keeps its clear one, and the move says so. */
export async function migrate(db: IDBDatabase, hooks: MoveHooks = {}): Promise<number> {
  const key = keyOf(db)
  if (!key) throw new LockedError()
  const found = await plainRecords(db)
  if (!found.length) return 0
  // 1. each sealed copy next to its clear secrets, where the record is still as read
  const sealedOf = new Map<Found, Sealed>()
  for (const f of found) sealedOf.set(f, await seal(key, placeOf(f.store, f.rec), plainSecrets(f.store, f.rec)))
  const was = new Map(found.map((f) => [f, canon(f.rec)]))
  await inOne(
    db,
    found,
    (f, now, put) => {
      if (canon(now) === was.get(f)) put({ ...f.rec, sealed: sealedOf.get(f) })
    },
    (t) => hooks.during?.(1, t),
  )
  await hooks.after?.(1)
  // 2. read back: the copy there opens to the secrets there
  const checked: { f: Found; rec: any }[] = []
  const failed: string[] = []
  for (const f of found) {
    const now = f.store === 'settings' ? await get<any>(db, 'settings', f.rec.key) : await get<any>(db, f.store, f.rec.id)
    const plain = plainSecrets(f.store, now)
    if (!now?.sealed || !plain || canon(now.sealed) !== canon(sealedOf.get(f))) continue // changed meanwhile: the next unlock looks again
    try {
      if (canon(await open(key, placeOf(f.store, now), now.sealed)) === canon(plain)) checked.push({ f, rec: now })
      else failed.push(placeOf(f.store, now))
    } catch {
      failed.push(placeOf(f.store, now))
    }
  }
  await hooks.after?.(2)
  // 3. the clear secrets go, in one transaction, from records still as checked
  if (checked.length) {
    const checkedWas = new Map(checked.map((c) => [c.f, canon(c.rec)]))
    await inOne(
      db,
      checked.map((c) => c.f),
      (f, now, put) => {
        if (canon(now) !== checkedWas.get(f)) return
        const out = { ...now }
        for (const k of Object.keys(plainSecrets(f.store, now) ?? {})) delete out[k]
        put(out)
      },
      (t) => hooks.during?.(3, t),
    )
  }
  if (failed.length) throw new Error(`These records’ encrypted copies didn’t read back, so their keys stay unencrypted for now: ${failed.join(', ')}.`)
  return checked.length
}
