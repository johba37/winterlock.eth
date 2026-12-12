// Keys at rest (lib/vault.ts, lib/sealed.ts, db.ts): what is sealed, the password, the lock, and the
// move of records from before the password, stopped at every point.

import { IDBFactory } from 'fake-indexeddb'
import { toHex } from 'viem'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ADMIN_KEYS, type AdminDeviceRecord, type OpRecord, type TreeRecord, all, get, getAdminDevice, openDb, ops, putOp, putSetting, putTree, setting, treeId, treesFor, writeStrict } from '../src/lib/db'
import { recordThenSign, recordStatelessThen } from '../src/lib/keylog'
import { LockedError } from '../src/lib/sealed'
import {
  ITERATIONS,
  type MoveHooks,
  WrongPassword,
  autoLockOf,
  changePassword,
  checkNewPassword,
  createVault,
  deleteEverything,
  dueToLock,
  hasPlainSecrets,
  lock,
  lockedBy,
  migrate,
  newPasswordProblem,
  resumeVault,
  setAutoLock,
  touch,
  unlock,
  vaultRecord,
  vaultView,
} from '../src/lib/vault'
import { encodeForCore, safeTx } from '../src/lib/safe'
import { deviceWithTree, directCore, freshDb, hexBytes, rand, randAddress, wasm } from './helpers'

const PW = 'a test password'
const hex = (n: number) => toHex(rand(n))

function device(over: Partial<AdminDeviceRecord> = {}): AdminDeviceRecord & { seed: ReturnType<typeof hex> } {
  return {
    id: 'this',
    kind: 'admin',
    keys: ADMIN_KEYS,
    owner: randAddress(),
    firstAdmin: { verifier: randAddress(), key: hex(32) },
    adminDevice: 'browser',
    adminSeed: hex(16),
    seed: hex(32),
    publicKey: hex(32),
    keptLeaves: '0x',
    slot: 1,
    setting: 1,
    createdAt: 0,
    ...over,
  }
}

function tree(owner = randAddress()): TreeRecord {
  const safe = randAddress()
  const root = hex(32)
  return { id: treeId(11155111, safe, root), chain: 11155111, safe, owner, device: 1, generation: 1, start: 0, height: 4, salt: hex(32), root, cache: '0x', createdAt: 0 }
}

/** Records as an app from before the password kept them: in the clear, written past db.ts. */
function putRaw(db: IDBDatabase, store: string, recs: unknown[]): Promise<void> {
  return new Promise((res, rej) => {
    const t = db.transaction(store, 'readwrite')
    for (const r of recs) t.objectStore(store).put(r)
    t.oncomplete = () => res()
    t.onerror = () => rej(t.error)
  })
}

const rawDevice = (db: IDBDatabase) => get<any>(db, 'device', 'this')
const rawTrees = (db: IDBDatabase) => all<any>(db, 'trees')
const rawSetting = (db: IDBDatabase, k: string) => get<any>(db, 'settings', k)

/** A browser from before the password: a device record with both seeds, two trees, a setup under
 * way, a key log and an admin operation. */
async function before() {
  const factory = new IDBFactory()
  const db = await openDb(factory)
  const dev = device()
  const trees = [tree(dev.owner), tree(dev.owner)]
  const pending = { adminDevice: 'browser', owner: dev.owner, adminSeed: hex(16), device: { seed: hex(32), publicKey: hex(32), keptLeaves: '0x' } }
  await putRaw(db, 'device', [dev])
  await putRaw(
    db,
    'trees',
    trees.map((t) => ({ ...t, safeLower: t.safe.toLowerCase() })),
  )
  await putRaw(db, 'settings', [{ key: 'adminSetup', value: pending }])
  const uses = [{ chain: 11155111, safe: trees[0].safe.toLowerCase(), root: trees[0].root, keyIndex: 3, nonce: 7, slot: 0, start: 0, hash: hex(32), at: 1 }]
  await putRaw(db, 'uses', uses)
  const op: OpRecord = { owner: dev.owner.toLowerCase(), number: 1, op: { kind: 'empty', slot: 2, was: null }, request: 'r', at: 1 }
  await putOp(db, op)
  return { factory, db, dev, trees, pending, uses, op }
}

/** Nothing in the clear at rest; the typed readers give the secrets back. */
async function sealedAsBefore(db: IDBDatabase, b: Awaited<ReturnType<typeof before>>) {
  const d = await rawDevice(db)
  expect(d.seed).toBeUndefined()
  expect(d.adminSeed).toBeUndefined()
  expect(d.sealed).toBeTruthy()
  for (const t of await rawTrees(db)) {
    expect(t.salt).toBeUndefined()
    expect(t.sealed).toBeTruthy()
  }
  const s = await rawSetting(db, 'adminSetup')
  expect(s.value).toBeUndefined()
  expect(s.sealed).toBeTruthy()
  expect(JSON.stringify([d, await rawTrees(db), s])).not.toContain(b.dev.seed.slice(2))
  expect(await getAdminDevice(db)).toEqual(b.dev)
  for (const t of b.trees) expect((await treesFor(db, t.chain, t.safe))[0]).toMatchObject({ salt: t.salt, root: t.root })
  expect(await setting(db, 'adminSetup')).toEqual(b.pending)
  // the key log and the operations untouched
  expect(await all(db, 'uses')).toEqual(b.uses)
  expect(await ops(db, b.dev.owner)).toEqual([b.op])
  expect(await hasPlainSecrets(db)).toBe(false)
}

describe('the password', () => {
  it('600,000 rounds by default; the record holds the salt, the count, a check value and the wrapped key, no key', async () => {
    const db = await openDb(new IDBFactory())
    expect(ITERATIONS).toBeGreaterThanOrEqual(600_000)
    await createVault(db, PW)
    const r = (await vaultRecord(db))!
    expect(r).toMatchObject({ v: 1, kdf: 'PBKDF2-SHA-256', iterations: ITERATIONS })
    expect(r.salt).toMatch(/^0x[0-9a-f]{32}$/)
    expect(r.check).toMatch(/^0x[0-9a-f]{64}$/)
    expect(r.wrapped).toMatch(/^0x[0-9a-f]{96}$/) // 32 bytes and the tag
    expect(vaultView(db)).toEqual({ status: 'unlocked', plain: false })
    // a second password is refused: one main key per browser
    await expect(createVault(db, 'another password')).rejects.toThrow(/in another window just now/)
  })

  it('is at least 8 characters, typed the same twice', () => {
    expect(() => checkNewPassword('1234567')).toThrow(/at least 8 characters/)
    expect(() => checkNewPassword('12345678', '12345679')).toThrow('The two passwords differ.')
    expect(() => checkNewPassword('12345678', '12345678')).not.toThrow()
    // what the first password's screen shows, and clears once it no longer holds
    expect(newPasswordProblem('1234567', '1234567')).toBe('short')
    expect(newPasswordProblem('1234567')).toBe('short')
    expect(newPasswordProblem('12345678', '1234567')).toBe('differ')
    expect(newPasswordProblem('12345678', '12345678')).toBeNull()
    expect(newPasswordProblem('12345678')).toBeNull()
    // characters, not UTF-16 units
    expect(newPasswordProblem('😀😀😀😀😀😀😀')).toBe('short')
  })

  it('a wrong password is told as such; the right one unlocks a new page (a new connection)', async () => {
    const factory = new IDBFactory()
    const db = await openDb(factory)
    await createVault(db, PW, 1000)
    await writeStrict(db, 'device', [device()])
    const page2 = await openDb(factory)
    expect((await resumeVault(page2)).status).toBe('locked')
    await expect(unlock(page2, 'not the password')).rejects.toBeInstanceOf(WrongPassword)
    await expect(unlock(page2, 'not the password')).rejects.toThrow('That password is wrong.')
    expect(vaultView(page2).status).toBe('locked')
    await unlock(page2, PW)
    expect(vaultView(page2).status).toBe('unlocked')
    expect(await getAdminDevice(page2)).toEqual(await getAdminDevice(db))
  })

  it('a new password wraps the same main key: the old one no longer unlocks, no record changes', async () => {
    const factory = new IDBFactory()
    const db = await openDb(factory)
    await createVault(db, PW, 1000)
    await writeStrict(db, 'device', [device()])
    const sealed = (await rawDevice(db)).sealed
    await expect(changePassword(db, 'not the password', 'a new password')).rejects.toBeInstanceOf(WrongPassword)
    await expect(changePassword(db, PW, 'short')).rejects.toThrow(/at least 8/)
    await changePassword(db, PW, 'a new password', 'a new password')
    expect((await rawDevice(db)).sealed).toEqual(sealed)
    const page2 = await openDb(factory)
    await resumeVault(page2)
    await expect(unlock(page2, PW)).rejects.toBeInstanceOf(WrongPassword)
    await unlock(page2, 'a new password')
    expect((await getAdminDevice(page2))?.seed).toBe((await getAdminDevice(db))?.seed)
  })

  it('a damaged record is not a wrong password', async () => {
    const db = await openDb(new IDBFactory())
    await createVault(db, PW, 1000)
    const r = (await vaultRecord(db))!
    await putSetting(db, 'vault', { ...r, wrapped: `0x${'00'.repeat(48)}` })
    await lock(db)
    await expect(unlock(db, PW)).rejects.toThrow('The password is right, but the key it unlocks is damaged')
  })
})

describe('sealed at rest', () => {
  it('the device record’s seeds, each tree’s salt and the setup under way; the rest as it is', async () => {
    const { db } = await freshDb()
    const dev = device()
    const t = tree(dev.owner)
    await writeStrict(db, 'device', [dev])
    await putTree(db, t)
    const pending = { adminDevice: 'browser', adminSeed: hex(16), device: { seed: hex(32) } }
    await putSetting(db, 'adminSetup', pending)
    await putSetting(db, 'rpc:11155111', 'https://example.org')
    const d = await rawDevice(db)
    const { seed: _s, adminSeed: _a, ...pub } = dev
    expect(d).toMatchObject(pub)
    expect(d.seed).toBeUndefined()
    expect(d.adminSeed).toBeUndefined()
    expect((await rawTrees(db))[0].salt).toBeUndefined()
    expect((await rawTrees(db))[0]).toMatchObject({ root: t.root, cache: t.cache, start: 0 })
    expect((await rawSetting(db, 'adminSetup')).value).toBeUndefined()
    expect(await rawSetting(db, 'rpc:11155111')).toEqual({ key: 'rpc:11155111', value: 'https://example.org' })
    expect(await getAdminDevice(db)).toEqual(dev)
    expect((await treesFor(db, t.chain, t.safe))[0].salt).toBe(t.salt)
    expect(await setting(db, 'adminSetup')).toEqual(pending)
    // a null setup stays null, in the clear
    await putSetting(db, 'adminSetup', null)
    expect(await rawSetting(db, 'adminSetup')).toEqual({ key: 'adminSetup', value: null })
    // a record without its seeds (one read while locked) is written as it is: its sealed seeds stay
    await writeStrict(db, 'device', [dev])
    const kept = await rawDevice(db)
    await writeStrict(db, 'device', [kept])
    expect(await getAdminDevice(db)).toEqual(dev)
  })

  it('a sealed value opens only in its own record', async () => {
    const { db } = await freshDb()
    const [a, b] = [tree(), tree()]
    await putTree(db, a)
    await putTree(db, b)
    const [ra, rb] = [(await rawTrees(db)).find((x) => x.id === a.id), (await rawTrees(db)).find((x) => x.id === b.id)]
    await putRaw(db, 'trees', [{ ...rb, sealed: ra.sealed }])
    await expect(treesFor(db, b.chain, b.safe)).rejects.toThrow(/doesn’t open with this browser’s key/)
  })

  it('without a password nothing writes a key', async () => {
    const db = await openDb(new IDBFactory())
    await expect(writeStrict(db, 'device', [device()])).rejects.toThrow(/No password is set in this browser yet/)
    await expect(putTree(db, tree())).rejects.toBeInstanceOf(LockedError)
    await expect(putSetting(db, 'adminSetup', { adminSeed: hex(16) })).rejects.toBeInstanceOf(LockedError)
    expect(await rawDevice(db)).toBeUndefined()
    // what holds no key is written
    await putSetting(db, 'adminSetup', null)
    await putSetting(db, 'relayer', 'https://example.org')
  })
})

describe('locked', () => {
  it('the readers give no secret, writes of one are refused, and nothing signs or is recorded', async () => {
    const { db } = await freshDb()
    const s = await deviceWithTree(db)
    await writeStrict(db, 'device', [s.device])
    await putSetting(db, 'adminSetup', { adminSeed: hex(16) })
    await lock(db)
    expect(vaultView(db).status).toBe('locked')
    const d = (await getAdminDevice(db))!
    expect(d.seed).toBeUndefined()
    expect(d.sealed).toBeTruthy()
    expect(d).toMatchObject({ owner: s.device.owner, slot: 2, publicKey: s.device.publicKey })
    expect((await treesFor(db, s.tree.chain, s.tree.safe))[0].salt).toBeUndefined()
    expect(await setting(db, 'adminSetup')).toBeUndefined()
    await expect(writeStrict(db, 'device', [s.device])).rejects.toBeInstanceOf(LockedError)
    await expect(putTree(db, tree())).rejects.toBeInstanceOf(LockedError)
    // the record as the app held it while unlocked: still nothing signs
    const tx = new Uint8Array(32)
    await expect(recordThenSign(db, s.core, s.device, s.tree, tx, 5, hex(32))).rejects.toThrow(/Winterlock is locked/)
    await expect(recordStatelessThen(db, s.core, s.device, rand(32), { kind: 'message', chain: 1, detail: '' }, async () => 'signed')).rejects.toThrow(/Winterlock is locked/)
    expect(await all(db, 'uses')).toEqual([])
    expect(await all(db, 'stateless')).toEqual([])
    // unlocked again: the same keys
    await unlock(db, 'a test password')
    expect(await getAdminDevice(db)).toEqual(s.device)
  })

  it('auto-lock: after the chosen time without input; input moves it; 0 never', async () => {
    const { db } = await freshDb()
    expect(autoLockOf(db)).toBe(60)
    const t0 = Date.now()
    touch(db, t0)
    expect(dueToLock(db, t0 + 59 * 60_000)).toBe(false)
    expect(dueToLock(db, t0 + 60 * 60_000)).toBe(true)
    touch(db, t0 + 59 * 60_000)
    expect(dueToLock(db, t0 + 100 * 60_000)).toBe(false)
    await setAutoLock(db, 10)
    expect(dueToLock(db, t0 + 69 * 60_000)).toBe(true)
    await setAutoLock(db, 0)
    expect(dueToLock(db, t0 + 10_000 * 60_000)).toBe(false)
    await expect(setAutoLock(db, 7)).rejects.toThrow(/no auto-lock of 7 minutes/)
    await lock(db)
    expect(dueToLock(db, t0 + 10_000 * 60_000)).toBe(false)
  })

  it('why it locked: the member’s lock or the auto-lock, with the time; a page that starts locked: a restart; an unlock forgets it', async () => {
    const { factory, db } = await freshDb()
    const t0 = Date.now()
    await lock(db)
    expect(lockedBy(db)).toEqual({ reason: 'now', at: expect.any(Number) })
    expect(lockedBy(db).at).toBeGreaterThanOrEqual(t0)
    await unlock(db, 'a test password')
    await lock(db, 'idle')
    expect(lockedBy(db)).toMatchObject({ reason: 'idle' })
    // the web app keeps the key in page memory only: a new page is locked, by a restart
    const again = await openDb(factory)
    expect((await resumeVault(again)).status).toBe('locked')
    expect(lockedBy(again)).toEqual({ reason: 'restart' })
    await unlock(db, 'a test password')
    expect(lockedBy(db)).toEqual({ reason: 'restart' })
  })

  it('a forgotten password: the keys go, the password’s record with them; the record of what they signed stays', async () => {
    const b = await before()
    await createVault(b.db, PW, 1000)
    await lock(b.db)
    await deleteEverything(b.db)
    expect(vaultView(b.db)).toEqual({ status: 'none', plain: false })
    expect(await rawDevice(b.db)).toBeUndefined()
    expect(await all(b.db, 'trees')).toEqual([])
    expect(await vaultRecord(b.db)).toBeUndefined()
    expect(await all(b.db, 'uses')).toEqual(b.uses)
    expect(await all(b.db, 'ops')).toEqual([b.op])
  })
})

describe('the move from records in the clear', () => {
  it('a browser from before: told, then sealed when the password is set; the key log and the operations untouched', async () => {
    const b = await before()
    expect(await resumeVault(b.db)).toEqual({ status: 'none', plain: true })
    // before the password the app reads them as they are
    expect(await getAdminDevice(b.db)).toEqual(b.dev)
    await createVault(b.db, PW, 1000)
    expect(vaultView(b.db)).toEqual({ status: 'unlocked', plain: false })
    await sealedAsBefore(b.db, b)
  })

  const stops: [string, (fail: () => never) => MoveHooks][] = [
    ['inside the first transaction', () => ({ during: (s, t) => s === 1 && t.abort() })],
    ['after the copies are written', (fail) => ({ after: (s) => (s === 1 ? fail() : undefined) })],
    ['after they are read back', (fail) => ({ after: (s) => (s === 2 ? fail() : undefined) })],
    ['inside the last transaction', () => ({ during: (s, t) => s === 3 && t.abort() })],
  ]
  for (const [where, hooks] of stops) {
    it(`stopped ${where}: no key and no log entry lost; the next unlock finishes it`, async () => {
      // a browser from before with its password set, its records in the clear again as if the move
      // hadn't run; then the move, stopped as a closed browser would stop it
      const c = await before()
      await createVault(c.db, PW, 1000)
      await putRaw(c.db, 'device', [c.dev])
      await putRaw(
        c.db,
        'trees',
        c.trees.map((t) => ({ ...t, safeLower: t.safe.toLowerCase() })),
      )
      await putRaw(c.db, 'settings', [{ key: 'adminSetup', value: c.pending }])
      expect(await hasPlainSecrets(c.db)).toBe(true)
      await expect(
        migrate(
          c.db,
          hooks(() => {
            throw new Error('the browser closed')
          }),
        ),
      ).rejects.toThrow()
      // every key still readable, as it was, and the log and the operations as they were
      expect(await getAdminDevice(c.db)).toEqual(c.dev)
      for (const t of c.trees) expect((await treesFor(c.db, t.chain, t.safe))[0]).toMatchObject({ salt: t.salt })
      expect(await setting(c.db, 'adminSetup')).toEqual(c.pending)
      expect(await all(c.db, 'uses')).toEqual(c.uses)
      expect(await ops(c.db, c.dev.owner)).toEqual([c.op])
      // the browser opened again: locked; the unlock finishes the move
      const again = await openDb(c.factory)
      expect((await resumeVault(again)).status).toBe('locked')
      await unlock(again, PW)
      await sealedAsBefore(again, c)
    })
  }

  it('a record changed between the steps keeps its clear secret until the next unlock seals it', async () => {
    const b = await before()
    await createVault(b.db, PW, 1000)
    const t = tree(b.dev.owner)
    await putRaw(b.db, 'trees', [{ ...t, safeLower: t.safe.toLowerCase() }])
    const changed = { ...t, salt: hex(32), safeLower: t.safe.toLowerCase() }
    await migrate(b.db, { after: async (s) => (s === 1 ? putRaw(b.db, 'trees', [changed]) : undefined) })
    expect((await rawTrees(b.db)).find((x) => x.id === t.id).salt).toBe(changed.salt)
    const salt = (await treesFor(b.db, t.chain, t.safe))[0].salt
    expect(salt).toBe(changed.salt)
    await migrate(b.db)
    expect((await rawTrees(b.db)).every((x) => x.salt === undefined)).toBe(true)
    expect((await treesFor(b.db, t.chain, t.safe))[0].salt).toBe(changed.salt)
  })

  it('the helpers’ browsers are sealed and sign as before', async () => {
    const { db } = await freshDb()
    const s = await deviceWithTree(db, directCore())
    expect((await rawTrees(db))[0].salt).toBeUndefined()
    const t = safeTx({ to: randAddress(), value: 1n, nonce: 5n })
    const h = toHex(wasm.safe_tx_hash(BigInt(s.tree.chain), hexBytes(s.tree.safe), encodeForCore(t)))
    const signed = await recordThenSign(db, s.core, s.device, (await treesFor(db, s.tree.chain, s.tree.safe))[0], encodeForCore(t), 5, h)
    expect(signed.data.length).toBeGreaterThan(0)
  })
})

/** The extension's storage.session, as Chrome and Firefox give it to the extension's pages. */
function fakeExtension() {
  const data: Record<string, unknown> = {}
  const listeners = new Set<(changes: Record<string, { oldValue?: unknown; newValue?: unknown }>, area: string) => void>()
  const tell = (changes: Record<string, { oldValue?: unknown; newValue?: unknown }>) => {
    if (Object.keys(changes).length) for (const l of listeners) l(changes, 'session')
  }
  const session = {
    async get(keys: string[]) {
      return Object.fromEntries(keys.filter((k) => k in data).map((k) => [k, structuredClone(data[k])]))
    },
    async set(items: Record<string, unknown>) {
      const changes: Record<string, { oldValue?: unknown; newValue?: unknown }> = {}
      for (const [k, v] of Object.entries(items)) {
        changes[k] = { oldValue: data[k], newValue: v }
        data[k] = structuredClone(v)
      }
      tell(changes)
    },
    async remove(keys: string | string[]) {
      const changes: Record<string, { oldValue?: unknown }> = {}
      for (const k of Array.isArray(keys) ? keys : [keys])
        if (k in data) {
          changes[k] = { oldValue: data[k] }
          delete data[k]
        }
      tell(changes)
    },
  }
  const alarms = new Map<string, number>()
  const alarmApi = {
    async create(name: string, info: { when: number }) {
      alarms.set(name, info.when)
    },
    async clear(name: string) {
      return alarms.delete(name)
    },
  }
  vi.stubGlobal('location', { protocol: 'chrome-extension:' })
  vi.stubGlobal('chrome', { runtime: {}, alarms: alarmApi, storage: { session, onChanged: { addListener: (f: any) => listeners.add(f) } } })
  alarmsByData.set(data, alarms)
  return data
}
const alarmsByData = new WeakMap<object, Map<string, number>>()
const alarmsOf = (session: object) => alarmsByData.get(session)!

describe('in the extension: the unlocked key in storage.session', () => {
  afterEach(() => vi.unstubAllGlobals())

  it('a page opened again takes it until the auto-lock; a lock anywhere locks every page; another password’s key isn’t taken', async () => {
    const session = fakeExtension()
    const factory = new IDBFactory()
    const panel = await openDb(factory)
    await createVault(panel, PW, 1000)
    const dev = device()
    await writeStrict(panel, 'device', [dev])
    expect(Object.keys(session).sort()).toEqual(['winterlock-vault-active:winterlock', 'winterlock-vault:winterlock'])
    expect(JSON.stringify(session)).not.toContain(dev.seed.slice(2))

    // the side panel closed and opened again: unlocked, without the password
    const again = await openDb(factory)
    expect((await resumeVault(again)).status).toBe('unlocked')
    expect(await getAdminDevice(again)).toEqual(dev)

    // locked in one page: the key leaves storage.session, and the other page locks too; only why
    // it locked stays there, a plain enum and a time
    await lock(panel)
    expect(session).toEqual({ 'winterlock-vault-locked:winterlock': { reason: 'now', at: expect.any(Number) } })
    await vi.waitFor(() => expect(vaultView(again).status).toBe('locked'))
    expect(lockedBy(again)).toMatchObject({ reason: 'now' })
    expect((await getAdminDevice(again))?.seed).toBeUndefined()
    // a page opened while locked reads why
    const third = await openDb(factory)
    expect((await resumeVault(third)).status).toBe('locked')
    expect(lockedBy(third)).toEqual(session['winterlock-vault-locked:winterlock'])
    // unlocked in one page: the other follows, and why it locked is gone
    await unlock(panel, PW)
    await vi.waitFor(() => expect(vaultView(again).status).toBe('unlocked'))
    expect(session['winterlock-vault-locked:winterlock']).toBeUndefined()

    // a new password: the kept key goes on working for pages that open now
    await changePassword(panel, PW, 'a new password')
    expect((await resumeVault(await openDb(factory))).status).toBe('unlocked')

    // the auto-lock's time passed while no page was open: the next page is locked, and the key gone
    session['winterlock-vault-active:winterlock'] = Date.now() - 61 * 60_000
    const late = await openDb(factory)
    expect((await resumeVault(late)).status).toBe('locked')
    expect(session['winterlock-vault:winterlock']).toBeUndefined()
    expect(lockedBy(late)).toMatchObject({ reason: 'idle' })
    expect(session['winterlock-vault-locked:winterlock']).toMatchObject({ reason: 'idle' })
    // the browser restarted: storage.session is empty, and a page says so
    for (const k of Object.keys(session)) delete session[k]
    const restarted = await openDb(factory)
    expect((await resumeVault(restarted)).status).toBe('locked')
    expect(lockedBy(restarted)).toEqual({ reason: 'restart' })

    // a key kept for another password record (the profile started again) isn't taken
    await unlock(late, 'a new password')
    const kept = session['winterlock-vault:winterlock'] as { salt: string }
    session['winterlock-vault:winterlock'] = { ...kept, salt: `0x${'00'.repeat(16)}` }
    expect((await resumeVault(await openDb(factory))).status).toBe('locked')
  })

  it('an alarm for when the lock is due, counted from the input time kept, moved by each input kept; none when it is off or locked', async () => {
    const session = fakeExtension()
    const panel = await openDb(new IDBFactory())
    await createVault(panel, PW, 1000)
    const kept = session['winterlock-vault-active:winterlock'] as number
    // an hour by default, and 30 s for the input time kept at most every 30 s: never before the deadline
    expect(alarmsOf(session).get('winterlock-lock:winterlock')).toBe(kept + 60 * 60_000 + 30_000)
    // input within 30 s isn't kept, and doesn't move the alarm; later input is, and does
    touch(panel, kept + 10_000)
    expect(alarmsOf(session).get('winterlock-lock:winterlock')).toBe(kept + 60 * 60_000 + 30_000)
    touch(panel, kept + 40_000)
    expect(alarmsOf(session).get('winterlock-lock:winterlock')).toBe(kept + 40_000 + 60 * 60_000 + 30_000)
    await setAutoLock(panel, 10)
    expect(alarmsOf(session).get('winterlock-lock:winterlock')).toBe(kept + 40_000 + 10 * 60_000 + 30_000)
    await setAutoLock(panel, 0)
    expect(alarmsOf(session).has('winterlock-lock:winterlock')).toBe(false)
    await setAutoLock(panel, 60)
    expect(alarmsOf(session).has('winterlock-lock:winterlock')).toBe(true)
    await lock(panel)
    expect(alarmsOf(session).size).toBe(0)
  })

  it('background.js: the alarm drops the unlocked key from storage.session, and an open page locks', async () => {
    const session = fakeExtension()
    let onAlarm: ((a: { name: string }) => Promise<void> | void) | undefined
    const c = (globalThis as any).chrome
    c.alarms.onAlarm = { addListener: (f: any) => (onAlarm = f) }
    c.sidePanel = { setPanelBehavior: async () => {} }
    c.runtime.onMessage = { addListener: () => {} }
    // @ts-expect-error: a plain script of the extension, without types
    await import('../extension/background.js')
    const panel = await openDb(new IDBFactory())
    await createVault(panel, PW, 1000)
    await resumeVault(panel)
    session.other = 'kept'
    await onAlarm!({ name: 'something else' })
    expect(session['winterlock-vault:winterlock']).toBeDefined()
    await onAlarm!({ name: 'winterlock-lock:winterlock' })
    expect(session['winterlock-vault:winterlock']).toBeUndefined()
    expect(session['winterlock-vault-active:winterlock']).toBeUndefined()
    expect(session.other).toBe('kept')
    await vi.waitFor(() => expect(vaultView(panel).status).toBe('locked'))
    // why: the auto-lock, which the open page reads too
    expect(session['winterlock-vault-locked:winterlock']).toEqual({ reason: 'idle', at: expect.any(Number) })
    await vi.waitFor(() => expect(lockedBy(panel)).toMatchObject({ reason: 'idle' }))
    // an alarm while already locked (say, after "Lock now") doesn't change why
    session['winterlock-vault-locked:winterlock'] = { reason: 'now', at: 1 }
    await onAlarm!({ name: 'winterlock-lock:winterlock' })
    expect(session['winterlock-vault-locked:winterlock']).toEqual({ reason: 'now', at: 1 })
  })

  it('only when the browser closes: no auto-lock', async () => {
    const session = fakeExtension()
    const factory = new IDBFactory()
    const panel = await openDb(factory)
    await createVault(panel, PW, 1000)
    await setAutoLock(panel, 0)
    session['winterlock-vault-active:winterlock'] = Date.now() - 1000 * 24 * 60 * 60_000
    expect((await resumeVault(await openDb(factory))).status).toBe('unlocked')
  })
})
