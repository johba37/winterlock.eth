// The outside services this browser talks to (services.ts, #20): each named with what it learns;
// a switch only where the member may turn one off, read from the settings.

import { describe, expect, it } from 'vitest'
import { queuesAt } from '../src/lib/queues'
import { SAFE_SERVICE_ID, SERVICES, ServiceOff, needService, serviceOn, setServiceOn } from '../src/lib/services'
import { freshDb } from './helpers'

describe('outside services', () => {
  it('names each service once, with what it learns and when; one that can’t be switched off says where it is chosen', () => {
    expect(new Set(SERVICES.map((s) => s.id)).size).toBe(SERVICES.length)
    for (const s of SERVICES) {
      expect(s.name && s.learns && s.when, s.id).toBeTruthy()
      if (!s.switchable) expect(s.instead, s.id).toBeTruthy()
      else expect(s.whenOff, s.id).toBeTruthy()
    }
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
})
