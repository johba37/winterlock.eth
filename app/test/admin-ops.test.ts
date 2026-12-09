// The owner's list of admin operations (db.ts, `putOp`): a number is one operation's, whatever
// overlaps. formal/keylog/Keylog/Admin.lean models it: `ops_safe`, and `opsBefore_unsafe` for the
// store before 2026-12-09, which read the number in one transaction and wrote it in another.

import { IDBFactory } from 'fake-indexeddb'
import { describe, expect, it } from 'vitest'
import { encodeFunctionData, getAddress, parseAbi } from 'viem'
import { type OwnerState, SlotsFull, adminKeyNow, opOfCall, ownerSlots, planEmpty, planPairing, planUpdate, withRelayerOps } from '../src/lib/admin-chain'
import { type Hex, type OpRecord, openDb, ops, putOp } from '../src/lib/db'

const key = (n: number) => ({ verifier: '0x00000000000000000000000000000000000000f1' as Hex, key: `0x${n.toString(16).padStart(64, '0')}` as Hex })
const OWNER = '0x00000000000000000000000000000000000000aa'
const OTHER = '0x00000000000000000000000000000000000000bb'
const set = (number: number, k: number, owner = OWNER): OpRecord => ({ owner, number, op: { kind: 'set', slot: 1, key: key(k) }, request: `request ${number} ${k}`, at: 0 })

describe('the list of admin operations', () => {
  it('two tabs that ask for one number at once: one gets it, the other is refused', async () => {
    const db = await openDb(new IDBFactory())
    const [a, b] = await Promise.allSettled([putOp(db, set(1, 0xa)), putOp(db, set(1, 0xb))])
    expect([a.status, b.status].sort()).toEqual(['fulfilled', 'rejected'])
    const refused = (a.status === 'rejected' ? a : b) as PromiseRejectedResult
    expect(String(refused.reason)).toMatch(/operation 1 is already another operation/)
    const list = await ops(db, OWNER)
    expect(list).toHaveLength(1)
    // the one kept is the one that was let through
    const kept = a.status === 'fulfilled' ? 0xa : 0xb
    expect(list[0].op).toEqual(set(1, kept).op)
  })

  it('many tabs at once, over a few numbers: never two operations under one number', async () => {
    const db = await openDb(new IDBFactory())
    const tries = Array.from({ length: 24 }, (_, i) => set(1 + (i % 3), 0x100 + i))
    const got = await Promise.allSettled(tries.map((r) => putOp(db, r)))
    const through = tries.filter((_, i) => got[i].status === 'fulfilled')
    // one per number let through, and the list holds exactly those
    expect(through.map((r) => r.number).sort()).toEqual([1, 2, 3])
    expect((await ops(db, OWNER)).map((r) => r.op)).toEqual(through.sort((x, y) => x.number - y.number).map((r) => r.op))
  })

  it('the same operation again, and its answer later, are taken', async () => {
    const db = await openDb(new IDBFactory())
    await Promise.all([putOp(db, set(1, 0xa)), putOp(db, set(1, 0xa))])
    await putOp(db, { ...set(1, 0xa), signer: key(0xc), call: '0x1234' })
    const list = await ops(db, OWNER)
    expect(list).toHaveLength(1)
    expect(list[0].call).toBe('0x1234')
    // a tab that read the list before the answer came doesn't drop it
    await putOp(db, set(1, 0xa))
    expect((await ops(db, OWNER))[0].call).toBe('0x1234')
    await expect(putOp(db, set(1, 0xb))).rejects.toThrow(/already another operation/)
  })

  it('each owner counts its own numbers', async () => {
    const db = await openDb(new IDBFactory())
    await putOp(db, set(1, 0xa, OTHER))
    // another owner's operation 1 doesn't take this owner's number 1
    await putOp(db, set(1, 0xb, OWNER.toUpperCase().replace('0X', '0x')))
    expect((await ops(db, OWNER)).map((r) => [r.owner, r.number, r.op])).toEqual([[OWNER, 1, set(1, 0xb).op]])
    expect((await ops(db, OTHER)).map((r) => r.op)).toEqual([set(1, 0xa).op])
    await expect(putOp(db, { ...set(2, 0xc), owner: '' })).rejects.toThrow(/kept with its owner/)
  })
})

describe('the list from before it was per owner (database version 3)', () => {
  it('keeps every operation, now for any owner, and refuses nothing it held', async () => {
    const factory = new IDBFactory()
    await new Promise<void>((res, rej) => {
      const r = factory.open('winterlock', 3)
      r.onupgradeneeded = () => {
        for (const n of ['device', 'settings', 'stateless']) r.result.createObjectStore(n, { keyPath: n === 'stateless' ? 'id' : n === 'device' ? 'id' : 'key' })
        const s = r.result.createObjectStore('ops', { keyPath: 'number' })
        const { owner: _, ...old } = set(1, 0xa)
        s.put(old)
        s.put({ ...set(2, 0xb), owner: undefined, signer: key(0xc), call: '0x12' })
      }
      r.onsuccess = () => (r.result.close(), res())
      r.onerror = () => rej(r.error)
    })
    const db = await openDb(factory)
    expect(db.version).toBe(4)
    const kept = await ops(db, OWNER)
    expect(kept.map((r) => [r.owner, r.number, r.call])).toEqual([['', 1, undefined], ['', 2, '0x12']])
    expect((await ops(db, OTHER)).map((r) => r.number)).toEqual([1, 2])
    // the same operation 1 again, now with its owner: kept beside the old one, the answered last
    await putOp(db, { ...set(1, 0xa), signer: key(0xc), call: '0x34' })
    expect((await ops(db, OWNER)).filter((r) => r.number === 1).map((r) => r.call)).toEqual([undefined, '0x34'])
    // another operation under a number kept from before is refused, for any owner
    await expect(putOp(db, set(2, 0xd))).rejects.toThrow(/operation 2 is already another operation/)
    await expect(putOp(db, set(1, 0xd, OTHER))).rejects.toThrow(/operation 1 is already another operation/)
    await putOp(db, set(3, 0xd, OTHER))
  })
})

describe('the pairing’s number (planPairing)', () => {
  const first = key(0xf1)
  const none: OwnerState = { exists: false, counter: 0, slots: [null, null, null, null] }
  const at = (counter: number, filled: number[] = []): OwnerState => ({
    exists: true,
    admin: key(0xad),
    counter,
    slots: [null, 1, 2, 3].map((s) => (s !== null && filled.includes(s) ? { key: key(0x50 + s), setting: s } : null)),
  })
  const mine = key(0xa).key

  it('a first pairing: operation 1, slot 1, the first admin key', () => {
    expect(planPairing([], mine, first, [none])).toEqual({ number: 1, slot: 1, signer: first })
  })

  it('a second try with this browser’s key is the same operation under the same number (#27)', () => {
    expect(planPairing([set(1, 0xa)], mine, first, [none])).toEqual({ number: 1, slot: 1, signer: first })
  })

  it('an operation for another key under number 1: the next number', () => {
    expect(planPairing([set(1, 0xb)], mine, first, [none])).toMatchObject({ number: 2 })
  })

  it('a try a chain has passed is not taken up again: the number after the chain’s', () => {
    expect(planPairing([set(1, 0xa)], mine, first, [at(1, [1])])).toEqual({ number: 2, slot: 2, signer: key(0xad) })
  })

  it('an answered try is done: a new number', () => {
    expect(planPairing([{ ...set(1, 0xa), call: '0x12' }], mine, first, [none])).toMatchObject({ number: 2 })
  })

  it('all three slots filled: refused, unless a slot is to be replaced (#39)', () => {
    expect(() => planPairing([], mine, first, [at(3, [1, 2, 3])])).toThrow(SlotsFull)
    expect(planPairing([], mine, first, [at(3, [1, 2, 3])], 2)).toEqual({ number: 4, slot: 2, signer: key(0xad) })
    // a second try at that replacement: the same operation; with another slot picked, a new one
    const tried = { ...set(4, 0xa), op: { kind: 'set' as const, slot: 2, key: key(0xa) } }
    expect(planPairing([tried], mine, first, [at(3, [1, 2, 3])])).toEqual({ number: 4, slot: 2, signer: key(0xad) })
    expect(planPairing([tried], mine, first, [at(3, [1, 2, 3])], 3)).toEqual({ number: 5, slot: 3, signer: key(0xad) })
  })
})

describe('the slots, and emptying one (#39)', () => {
  const first = key(0xf1)
  const at = (counter: number, filled: number[]): OwnerState => ({
    exists: true,
    admin: key(0xad),
    counter,
    slots: [null, 1, 2, 3].map((s) => (s !== null && filled.includes(s) ? { key: key(0x50 + s), setting: s } : null)),
  })
  const answered = (number: number, op: OpRecord['op']): OpRecord => ({ owner: OWNER, number, op, request: '', call: '0x12', at: 0 })
  const none: OwnerState = { exists: false, counter: 0, slots: [null, null, null, null] }

  it('the chains’ slots, then the answered operations past them', () => {
    const list = [answered(3, { kind: 'empty', slot: 2 }), answered(4, { kind: 'set', slot: 3, key: key(0xc) })]
    expect(ownerSlots(list, [at(2, [1, 2])])).toEqual([
      { slot: 1, key: key(0x51), setting: 1, applied: true },
      { slot: 2, key: null, setting: 3, applied: false },
      { slot: 3, key: key(0xc), setting: 4, applied: false },
    ])
    // a gap stops the list: 5 isn't counted without 4
    expect(ownerSlots([answered(5, { kind: 'empty', slot: 1 })], [at(2, [1, 2])])[0]).toMatchObject({ key: key(0x51), applied: true })
    // unanswered tries count for nothing
    expect(ownerSlots([{ ...answered(3, { kind: 'empty', slot: 1 }), call: undefined }], [at(2, [1, 2])])[0]).toMatchObject({ key: key(0x51) })
  })

  it('a chain behind another: its slots aren’t applied everywhere', () => {
    const slots = ownerSlots([], [at(3, [1]), at(2, [1, 2])])
    expect(slots.map((s) => [s.key !== null, s.applied])).toEqual([
      [true, true],
      [false, false],
      [false, true],
    ])
    // the owner on no chain: nothing applied anywhere
    expect(ownerSlots([answered(1, { kind: 'set', slot: 1, key: key(0xa) })], [none])[0]).toEqual({ slot: 1, key: key(0xa), setting: 1, applied: false })
  })

  it('an empty operation: the next number, or an earlier unanswered try of it', () => {
    expect(planEmpty([], 2, first, [at(2, [1, 2])])).toEqual({ number: 3, slot: 2, signer: key(0xad) })
    const tried: OpRecord = { owner: OWNER, number: 3, op: { kind: 'empty', slot: 2 }, request: 'r', at: 0 }
    expect(planEmpty([tried], 2, first, [at(2, [1, 2])])).toMatchObject({ number: 3 })
    // a try for another slot, or one a chain has passed, isn't taken up again
    expect(planEmpty([tried], 1, first, [at(2, [1, 2])])).toMatchObject({ number: 4 })
    expect(planEmpty([tried], 2, first, [at(3, [1, 2])])).toMatchObject({ number: 4 })
    // the owner on no chain: signed by the first admin key
    expect(planEmpty([answered(1, { kind: 'set', slot: 1, key: key(0xa) })], 1, first, [none])).toEqual({ number: 2, slot: 1, signer: first })
  })
})

describe('the admin key moved to a device (#14)', () => {
  const first = key(0xf1)
  const at = (counter: number, admin = key(0xad)): OwnerState => ({ exists: true, admin, counter, slots: [null, { key: key(0x51), setting: 1 }, null, null] })
  const none: OwnerState = { exists: false, counter: 0, slots: [null, null, null, null] }
  const device = key(0xde)
  const update = (number: number, k = device, call?: Hex): OpRecord => ({ owner: OWNER, number, op: { kind: 'update', key: k, reset: false }, request: 'r', at: 0, ...(call ? { call } : {}) })

  it('the next number, signed by the chain’s admin key, or the first one on no chain', () => {
    expect(planUpdate([], device, first, [at(2)])).toEqual({ number: 3, signer: key(0xad) })
    expect(planUpdate([], device, first, [none])).toEqual({ number: 1, signer: first })
  })

  it('an earlier unanswered try of the same move keeps its number; one to another device doesn’t', () => {
    expect(planUpdate([update(3)], device, first, [at(2)])).toEqual({ number: 3, signer: key(0xad) })
    expect(planUpdate([update(3, key(0xd2))], device, first, [at(2)])).toEqual({ number: 4, signer: key(0xad) })
    // a chain has passed it: the next number
    expect(planUpdate([update(3)], device, first, [at(3)])).toEqual({ number: 4, signer: key(0xad) })
  })

  it('answered and not yet applied everywhere: only sent', () => {
    const done = update(3, device, '0x12')
    expect(planUpdate([done], device, first, [at(2)])).toEqual({ answered: done })
  })

  it('the device’s key already the admin key: refused', () => {
    expect(() => planUpdate([], device, first, [at(4, device)])).toThrow(/already is your owner’s admin key/)
  })

  it('after an answered update, the next operations are the new key’s to sign', () => {
    const list = [update(3, device, '0x12')]
    expect(adminKeyNow(list, first, [at(2)])).toEqual(device)
    expect(planPairing(list, key(0xa).key, first, [at(2)])).toMatchObject({ number: 4, signer: device })
    expect(planEmpty(list, 1, first, [at(2)])).toMatchObject({ number: 4, signer: device })
    // a gap before it: it isn't applied, so the key stays the chain's
    expect(adminKeyNow([update(4, device, '0x12')], first, [at(2)])).toEqual(key(0xad))
    // on no chain yet, the update past the first key's operations counts as well
    expect(adminKeyNow([{ ...update(1, key(0xa)), op: { kind: 'set', slot: 1, key: key(0xa) }, call: '0x11' }, update(2, device, '0x12')], first, [none])).toEqual(device)
  })
})

describe('the relayer’s list of operations (#28)', () => {
  const abi = parseAbi(['function setSlot(uint256, address, bytes32, bytes)', 'function update(address, bytes32, bool, bytes, bytes)'])
  const setCall = (slot: number, k: number) => encodeFunctionData({ abi, functionName: 'setSlot', args: [BigInt(slot), key(k).verifier, key(k).key, '0x1234'] })
  const first = key(0xf1)
  const none: OwnerState = { exists: false, counter: 0, slots: [null, null, null, null] }

  it('reads an operation back from its call', () => {
    expect(opOfCall(setCall(2, 0xa))).toEqual({ kind: 'set', slot: 2, key: { verifier: getAddress(key(0xa).verifier), key: key(0xa).key } })
    const empty = encodeFunctionData({ abi, functionName: 'setSlot', args: [3n, '0x0000000000000000000000000000000000000000', `0x${'00'.repeat(32)}`, '0x12'] })
    expect(opOfCall(empty)).toEqual({ kind: 'empty', slot: 3 })
    const upd = encodeFunctionData({ abi, functionName: 'update', args: [key(0xb).verifier, key(0xb).key, true, '0x12', '0x'] })
    expect(opOfCall(upd)).toEqual({ kind: 'update', key: { verifier: getAddress(key(0xa).verifier), key: key(0xb).key }, reset: true })
    expect(opOfCall('0x811adf4f')).toBeNull()
  })

  it('a second browser, after the first handed in its pairing: operation 2, into slot 2', () => {
    const list = withRelayerOps([], OWNER, [{ number: 1, call: setCall(1, 0xb) }])
    expect(planPairing(list, key(0xa).key, first, [none])).toEqual({ number: 2, slot: 2, signer: first })
  })

  it('under a number both hold, the relayer’s operation counts, and this browser’s try isn’t taken up again', () => {
    // this browser showed operation 1 for its key; another browser's operation 1 reached the relayer first
    const list = withRelayerOps([set(1, 0xa)], OWNER, [{ number: 1, call: setCall(1, 0xb) }])
    expect(list.map((o) => [o.number, o.op])).toEqual([[1, opOfCall(setCall(1, 0xb))]])
    expect(planPairing(list, key(0xa).key, first, [none])).toMatchObject({ number: 2, slot: 2 })
    // this browser's answered operation 2 with the relayer's 1: both counted, slots 1 and 2 taken
    const both = withRelayerOps([{ ...set(2, 0xa), op: { kind: 'set', slot: 2, key: key(0xa) }, call: '0x12' }], OWNER, [{ number: 1, call: setCall(1, 0xb) }])
    expect(both.map((o) => o.number)).toEqual([1, 2])
    expect(planPairing(both, key(0xc).key, first, [none])).toMatchObject({ number: 3, slot: 3 })
  })
})

