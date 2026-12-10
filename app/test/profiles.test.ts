// Profiles (lib/profiles.ts): each one a database of its own, the first one the database the app
// always used; and where an owner's transaction key lives (db.ts, txDevice).

import { IDBFactory } from 'fake-indexeddb'
import { describe, expect, it } from 'vitest'
import { DB_NAME, openDb, putSetting, setting, txDeviceOf } from '../src/lib/db'
import { FIRST, activeProfile, addProfile, profiles, setActiveProfile, walletConnectPrefix } from '../src/lib/profiles'

describe('profiles', () => {
  it('before any other: one profile, the database the app always used, active', async () => {
    const f = new IDBFactory()
    expect(await profiles(f)).toEqual([FIRST])
    const a = await activeProfile(f)
    expect(a.id).toBe(FIRST.id)
    expect(a.db).toBe(DB_NAME)
    expect(walletConnectPrefix(a)).toBeUndefined()
  })

  it('a new profile has a database of its own; it is active only once chosen', async () => {
    const f = new IDBFactory()
    const p = await addProfile(f, 'Second')
    expect(p.db).toBe(`${DB_NAME}-${p.id}`)
    expect((await profiles(f)).map((x) => x.id)).toEqual([FIRST.id, p.id])
    expect((await activeProfile(f)).id).toBe(FIRST.id)
    await setActiveProfile(f, p.id)
    expect((await activeProfile(f)).id).toBe(p.id)
    expect(walletConnectPrefix(p)).toBe(p.id)
    await expect(setActiveProfile(f, 'none')).rejects.toThrow(/No profile none/)
    expect((await activeProfile(f)).id).toBe(p.id)
  })

  it('one profile reads nothing of another: settings, so also the relayer it talks to', async () => {
    const f = new IDBFactory()
    const p = await addProfile(f, 'Second')
    const one = await openDb(f, FIRST.db)
    const two = await openDb(f, p.db)
    await putSetting(one, 'relayerUrl', 'https://relayer.one.example')
    expect(await setting(one, 'relayerUrl')).toBe('https://relayer.one.example')
    expect(await setting(two, 'relayerUrl')).toBeUndefined()
    await putSetting(two, 'relayerUrl', 'https://relayer.two.example')
    expect(await setting(one, 'relayerUrl')).toBe('https://relayer.one.example')
  })
})

describe('where the transaction key lives', () => {
  it('a record from before the field: this browser', () => {
    expect(txDeviceOf({})).toBe('browser')
    expect(txDeviceOf({ txDevice: 'board' })).toBe('board')
  })
})
