// The outside services this browser talks to (services.ts): each named with what it learns;
// a switch only where the member may turn one off, read from the settings.

import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { type TreeRecord, putTree } from '../src/lib/db'
import { queuesAt } from '../src/lib/queues'
import { CONNECTED_SITES, SAFE_SERVICE_ID, SERVICES, ServiceOff, needService, serviceOn, setServiceOn } from '../src/lib/services'
import { holdsTreeBeforeRule } from '../src/lib/stale'
import { freshDb } from './helpers'

describe('outside services', () => {
  it('names each service once, with what it gets and when, and the rest; one that can’t be switched off says so', () => {
    expect(new Set(SERVICES.map((s) => s.id)).size).toBe(SERVICES.length)
    for (const s of SERVICES) {
      expect(s.name && s.gets && s.more.length, s.id).toBeTruthy()
      if (!s.switchable) expect(s.instead, s.id).toBeTruthy()
      else expect(s.whenOff && s.getsOff, s.id).toBeTruthy()
    }
    // the privacy page's order (extension/privacy/), the sites last
    expect(SERVICES.map((s) => s.id)).toEqual(['rpc', 'relayer', 'safe-service', 'walletconnect', 'selector-names'])
  })

  it('the privacy page lists the same services in the same order, then the sites', () => {
    const page = readFileSync(new URL('../../extension/privacy/index.html', import.meta.url), 'utf8')
    const leaves = page.slice(page.indexOf('id="h-leaves"'), page.indexOf('id="h-not"'))
    const names = [...leaves.matchAll(/<li><b>([^<]*)<\/b>/g)].map((m) => m[1].replace(/'/g, '’').replace(/\.$/, ''))
    expect(names).toEqual(['An Ethereum node (RPC)', 'The relayer', 'Safe’s Transaction Service', 'WalletConnect’s relay', '4byte.directory', 'The sites you connect'])
    // the same names in Settings, the RPC's and the sites' without their articles
    expect([...SERVICES, CONNECTED_SITES].map((s) => s.name)).toEqual(['Ethereum node (RPC)', 'The relayer', 'Safe’s Transaction Service', 'WalletConnect’s relay', '4byte.directory', 'Sites you connect'])
  })

  it('Safe’s service is on until switched off; the RPC can’t be switched off; an unnamed service is an error', async () => {
    const { db } = await freshDb()
    expect(await serviceOn(db, SAFE_SERVICE_ID)).toBe(true)
    await setServiceOn(db, SAFE_SERVICE_ID, false)
    expect(await serviceOn(db, SAFE_SERVICE_ID)).toBe(false)
    await expect(needService(db, SAFE_SERVICE_ID)).rejects.toBeInstanceOf(ServiceOff)
    await setServiceOn(db, SAFE_SERVICE_ID, true)
    await expect(needService(db, SAFE_SERVICE_ID)).resolves.toBeUndefined()
    expect(await serviceOn(db, 'rpc')).toBe(true)
    await expect(setServiceOn(db, 'rpc', false)).rejects.toThrow(/can’t be switched off/)
    await expect(serviceOn(db, 'prices')).rejects.toThrow(/no outside service prices/)
  })

  it('the queues leave Safe’s service out while it is off', async () => {
    const q = await queuesAt('http://127.0.0.1:9', 11155111, false)
    expect(q.service).toBeNull()
    expect((await queuesAt('http://127.0.0.1:9', 11155111, true)).service).not.toBeNull()
  })

  it('tells whether this browser holds a key tree from before the relayer-first rule (Safe’s service off then matters)', async () => {
    const { db } = await freshDb()
    const safe = '0x00000000000000000000000000000000000000aa'
    const tree: TreeRecord = { id: 'a', chain: 11155111, safe, owner: safe, device: 1, generation: 1, start: 0, height: 2, salt: '0x01', root: '0x02', cache: '0x', createdAt: 0 }
    expect(await holdsTreeBeforeRule(db)).toBe(false)
    await putTree(db, { ...tree, relayerFirst: true })
    expect(await holdsTreeBeforeRule(db)).toBe(false)
    await putTree(db, { ...tree, id: 'b' })
    expect(await holdsTreeBeforeRule(db)).toBe(true)
  })
})
