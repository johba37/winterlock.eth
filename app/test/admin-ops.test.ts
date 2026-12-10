// The owner's list of admin operations (db.ts, `putOp`): per number at most one operation is kept
// answered, whatever overlaps; an unanswered one is replaced by the next one planned under its
// number. formal/keylog/Keylog/Admin.lean models the store: `answered_one`, and `opsBefore_unsafe`
// for the store before 2026-12-09, which read the number in one transaction and wrote it in another.

import { IDBFactory } from 'fake-indexeddb'
import { describe, expect, it, vi } from 'vitest'
import { encodeFunctionData, getAddress, parseAbi } from 'viem'
import { type OwnerState, SlotsFull, adminKeyNow, catchUp, moveUnderWay, opOfCall, ownerSlots, planEmpty, planPairing, planUpdate, sameOp, verdict, withRelayerOps } from '../src/lib/admin-chain'
import { earlierOps } from '../src/lib/admin'
import { keepEarlier } from '../src/lib/admin-apply'
import { type Hex, type OpRecord, openDb, ops, putOp } from '../src/lib/db'

const key = (n: number) => ({ verifier: '0x00000000000000000000000000000000000000f1' as Hex, key: `0x${n.toString(16).padStart(64, '0')}` as Hex })
const OWNER = '0x00000000000000000000000000000000000000aa'
const OTHER = '0x00000000000000000000000000000000000000bb'
const set = (number: number, k: number, owner = OWNER): OpRecord => ({ owner, number, op: { kind: 'set', slot: 1, key: key(k) }, request: `request ${number} ${k}`, at: 0 })
const answer = (r: OpRecord, call: Hex = `0x${r.op.kind === 'set' ? r.op.key.key.slice(-4) : '00'}`): OpRecord => ({ ...r, signer: key(0xc), call })

describe('the list of admin operations', () => {
  it('two tabs that ask for one number at once: the later replaces the earlier, unanswered, and keeps its request', async () => {
    const db = await openDb(new IDBFactory())
    await Promise.all([putOp(db, set(1, 0xa)), putOp(db, set(1, 0xb))])
    const list = await ops(db, OWNER)
    expect(list).toHaveLength(1)
    const [kept, other] = list[0].op.kind === 'set' && list[0].op.key.key === key(0xa).key ? [0xa, 0xb] : [0xb, 0xa]
    expect(list[0].replaced).toEqual([{ op: set(1, other).op, request: set(1, other).request }])
    expect(list[0].op).toEqual(set(1, kept).op)
  })

  it('two tabs’ answers under one number at once: one is kept, the other refused, whatever the list held', async () => {
    const db = await openDb(new IDBFactory())
    await putOp(db, set(1, 0xa))
    await putOp(db, set(1, 0xb))
    const [a, b] = await Promise.allSettled([putOp(db, answer(set(1, 0xa))), putOp(db, answer(set(1, 0xb)))])
    expect([a.status, b.status].sort()).toEqual(['fulfilled', 'rejected'])
    const refused = (a.status === 'rejected' ? a : b) as PromiseRejectedResult
    expect(String(refused.reason)).toMatch(/operation 1 is already another operation, answered/)
    const list = await ops(db, OWNER)
    expect(list).toHaveLength(1)
    // the one kept is the one let through; the number answered, the requests it replaced go
    expect(list[0].op).toEqual(set(1, a.status === 'fulfilled' ? 0xa : 0xb).op)
    expect(list[0].replaced).toBeUndefined()
    // an answered record is never replaced, by an unanswered operation either
    await expect(putOp(db, set(1, 0xd))).rejects.toThrow(/already another operation/)
  })

  it('many tabs at once, over a few numbers: never two operations answered under one number', async () => {
    const db = await openDb(new IDBFactory())
    const tries = Array.from({ length: 24 }, (_, i) => set(1 + (i % 3), 0x100 + i))
    // each shows its request, then its answer comes, all at once
    const got = await Promise.allSettled(tries.map((r) => putOp(db, r).then(() => putOp(db, answer(r)))))
    const through = tries.filter((_, i) => got[i].status === 'fulfilled')
    // one answer per number let through, and the list holds exactly those, answered
    expect(through.map((r) => r.number).sort()).toEqual([1, 2, 3])
    const list = await ops(db, OWNER)
    expect(list.map((r) => r.op)).toEqual(through.sort((x, y) => x.number - y.number).map((r) => r.op))
    expect(list.every((r) => r.call)).toBe(true)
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

describe('a list from before it was per owner (database version 3)', () => {
  it('is dropped on the upgrade: its operations named no owner', async () => {
    const factory = new IDBFactory()
    await new Promise<void>((res, rej) => {
      const r = factory.open('winterlock', 3)
      r.onupgradeneeded = () => {
        for (const n of ['device', 'settings', 'stateless']) r.result.createObjectStore(n, { keyPath: n === 'stateless' ? 'id' : n === 'device' ? 'id' : 'key' })
        const s = r.result.createObjectStore('ops', { keyPath: 'number' })
        const { owner: _, ...old } = set(1, 0xa)
        s.put(old)
      }
      r.onsuccess = () => (r.result.close(), res())
      r.onerror = () => rej(r.error)
    })
    const db = await openDb(factory)
    expect(db.version).toBe(4)
    expect(await ops(db, OWNER)).toEqual([])
    await putOp(db, set(1, 0xd))
    expect((await ops(db, OWNER)).map((r) => r.op)).toEqual([set(1, 0xd).op])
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

  it('an unanswered operation for another key under number 1: number 1, which this one takes over', () => {
    expect(planPairing([set(1, 0xb)], mine, first, [none])).toEqual({ number: 1, slot: 1, signer: first })
    // answered: the next number, and its slot is taken
    expect(planPairing([answer(set(1, 0xb))], mine, first, [none])).toEqual({ number: 2, slot: 2, signer: first })
  })

  it('a try a chain has passed is not taken up again: the number after the chain’s', () => {
    expect(planPairing([set(1, 0xa)], mine, first, [at(1, [1])])).toEqual({ number: 2, slot: 2, signer: key(0xad) })
  })

  it('an answered try is done: the pairing goes on from it, under its number, and asks for nothing again', () => {
    const done = { ...set(1, 0xa), call: '0x12' as Hex }
    expect(planPairing([done], mine, first, [none])).toEqual({ number: 1, slot: 1, signer: first, done })
  })

  it('all three slots filled: refused, unless a slot is to be replaced (#39)', () => {
    expect(() => planPairing([], mine, first, [at(3, [1, 2, 3])])).toThrow(SlotsFull)
    expect(planPairing([], mine, first, [at(3, [1, 2, 3])], 2)).toEqual({ number: 4, slot: 2, signer: key(0xad) })
    // a second try at that replacement: the same operation; with another slot picked, another
    // operation under the same number, which replaces the try
    const tried = { ...set(4, 0xa), op: { kind: 'set' as const, slot: 2, key: key(0xa) } }
    expect(planPairing([tried], mine, first, [at(3, [1, 2, 3])])).toEqual({ number: 4, slot: 2, signer: key(0xad) })
    expect(planPairing([tried], mine, first, [at(3, [1, 2, 3])], 3)).toEqual({ number: 4, slot: 3, signer: key(0xad) })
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

  it('an empty operation: the first number without an answered operation, whatever unanswered try is under it', () => {
    expect(planEmpty([], 2, first, [at(2, [1, 2])])).toEqual({ number: 3, slot: 2, signer: key(0xad) })
    const tried: OpRecord = { owner: OWNER, number: 3, op: { kind: 'empty', slot: 2 }, request: 'r', at: 0 }
    expect(planEmpty([tried], 2, first, [at(2, [1, 2])])).toMatchObject({ number: 3 })
    // a try for another slot is replaced under its number; one a chain has passed is behind
    expect(planEmpty([tried], 1, first, [at(2, [1, 2])])).toMatchObject({ number: 3 })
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

  it('the first number without an answered operation, whichever unanswered move is under it', () => {
    expect(planUpdate([update(3)], device, first, [at(2)])).toEqual({ number: 3, signer: key(0xad) })
    // a move to another device, never answered (its board erased, say): replaced under its number
    expect(planUpdate([update(3, key(0xd2))], device, first, [at(2)])).toEqual({ number: 3, signer: key(0xad) })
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


describe('an unanswered operation under the first open number (one walk for the number and its signer)', () => {
  const first = key(0xf1)
  const at = (counter: number, admin = key(0xad)): OwnerState => ({ exists: true, admin, counter, slots: [null, { key: key(0x51), setting: 1 }, { key: key(0x52), setting: 2 }, null] })
  const emptyTry = (number: number, slot = 2): OpRecord => ({ owner: OWNER, number, op: { kind: 'empty', slot }, request: `empty ${number} ${slot}`, at: 0 })
  const move = (number: number, k: number): OpRecord => ({ owner: OWNER, number, op: { kind: 'update', key: key(k), reset: false }, request: `update ${number} ${k}`, at: 0 })

  it('a slot’s emptying left unanswered, then the move: the move takes its number and its signer', async () => {
    const list = [emptyTry(3)]
    // the old rule planned the move as 4 past the unanswered 3; now nothing is planned past 3
    expect(planUpdate(list, key(0xde), first, [at(2)])).toEqual({ number: 3, signer: key(0xad) })
    const db = await openDb(new IDBFactory())
    await putOp(db, emptyTry(3))
    await putOp(db, move(3, 0xde))
    const [kept] = await ops(db, OWNER)
    expect([kept.op.kind, kept.replaced]).toEqual(['update', [{ op: emptyTry(3).op, request: emptyTry(3).request }]])
    // answered: the next operation is the new key's, under 4
    const moved = [answer(move(3, 0xde))]
    expect(planEmpty(moved, 2, first, [at(2)])).toEqual({ number: 4, slot: 2, signer: key(0xde) })
  })

  it('a move left unanswered, then a move to another device: the same number, the first request kept for a board', async () => {
    const db = await openDb(new IDBFactory())
    await putOp(db, move(3, 0xd1))
    const plan = planUpdate(await ops(db, OWNER), key(0xd2), first, [at(2)])
    expect(plan).toEqual({ number: 3, signer: key(0xad) })
    await putOp(db, move(3, 0xd2))
    const [kept] = await ops(db, OWNER)
    expect(earlierOps(kept).map((r) => [r.number, r.op, r.request])).toEqual([[3, move(3, 0xd1).op, move(3, 0xd1).request]])
    // its answer kept: the number answered, the earlier request dropped, and the next one signed by the new key
    await putOp(db, answer(move(3, 0xd2)))
    const now = await ops(db, OWNER)
    expect(now[0].replaced).toBeUndefined()
    expect(planPairing(now, key(0xa).key, first, [at(2)])).toMatchObject({ number: 4, signer: key(0xd2) })
  })

  it('every plan is under the open number with the key the walk ends on, whatever lies past it', () => {
    // an answered update past an unanswered operation (planned under a chain view that was ahead,
    // say): no plan goes past the gap, so none is signed by the key the update hasn't given yet
    const list = [emptyTry(3), answer(move(4, 0xde))]
    expect(planEmpty(list, 1, first, [at(2)])).toEqual({ number: 3, slot: 1, signer: key(0xad) })
    expect(planPairing(list, key(0xa).key, first, [at(2)])).toEqual({ number: 3, slot: 3, signer: key(0xad) })
    expect(planUpdate(list, key(0xd2), first, [at(2)])).toEqual({ number: 3, signer: key(0xad) })
    // nothing is sent past the gap
    expect(catchUp(list, 2)).toEqual([])
  })

  it('only an answer the list kept is handed to the relayer: of two at one number, one', async () => {
    const db = await openDb(new IDBFactory())
    await putOp(db, set(1, 0xa))
    await putOp(db, set(1, 0xb))
    const sent: unknown[] = []
    const json = (v: unknown) => new Response(JSON.stringify(v), { status: 200, headers: { 'content-type': 'application/json' } })
    // the relayer (an empty list, and hand-ins taken) and the chain (the owner on none yet)
    const fetch = vi.fn(async (url: string, init: RequestInit = {}) => {
      const body = init.body ? JSON.parse(String(init.body)) : undefined
      if (body?.jsonrpc) return json({ jsonrpc: '2.0', id: body.id, result: body.method === 'eth_chainId' ? '0xaa36a7' : '0x' })
      if (init.method === 'POST' && String(url).endsWith('/admin-operations')) sent.push(body)
      return json({ owner: OWNER, operations: [] })
    })
    vi.stubGlobal('fetch', fetch)
    try {
      const env = { db, core: undefined as never }
      const got = await Promise.allSettled([keepEarlier(env, key(0xf1), answer(set(1, 0xa))), keepEarlier(env, key(0xf1), answer(set(1, 0xb)))])
      expect(got.map((g) => g.status).sort()).toEqual(['fulfilled', 'rejected'])
      expect(sent).toHaveLength(1)
      const [kept] = await ops(db, OWNER)
      expect(sent[0]).toMatchObject({ operations: [{ number: 1, call: kept.call }] })
    } finally {
      vi.unstubAllGlobals()
    }
  })
})

describe('a pairing or a move that stopped after its answer was kept', () => {
  const first = key(0xf1)
  const none: OwnerState = { exists: false, counter: 0, slots: [null, null, null, null] }
  const at = (counter: number, admin = key(0xad), slots: (number | null)[] = [null, null, null]): OwnerState => ({
    exists: true,
    admin,
    counter,
    slots: [null, ...slots.map((k, i) => (k === null ? null : { key: key(k), setting: i + 1 }))],
  })
  const mine = key(0xa)
  const pairing = (number: number, slot: number, call = '0x11' as Hex): OpRecord => ({ owner: OWNER, number, op: { kind: 'set', slot, key: mine }, request: 'r', signer: first, call, at: 0 })
  const empty = (number: number, slot: number): OpRecord => ({ owner: OWNER, number, op: { kind: 'empty', slot }, request: 'r', signer: first, call: '0x12', at: 0 })

  it('this browser’s key in a slot once the walk applies: done, nothing signed again', () => {
    const done = pairing(1, 1)
    expect(planPairing([done], mine.key, first, [none])).toEqual({ number: 1, slot: 1, signer: first, done })
    // a chain holds it already, and the list doesn't: done, with no record to hand in
    expect(planPairing([], mine.key, first, [at(2, key(0xad), [0x51, 0xa, null])])).toEqual({ number: 2, slot: 2, signer: key(0xad), done: null })
  })

  it('not done when a later operation of the walk emptied that slot, or reset the slots', () => {
    expect(planPairing([pairing(1, 1), empty(2, 1)], mine.key, first, [none])).toEqual({ number: 3, slot: 1, signer: first })
    const reset: OpRecord = { owner: OWNER, number: 2, op: { kind: 'update', key: key(0xde), reset: true }, request: 'r', signer: first, call: '0x13', at: 0 }
    expect(planPairing([pairing(1, 1), reset], mine.key, first, [none])).toEqual({ number: 3, slot: 1, signer: key(0xde) })
  })

  it('a move kept answered, then a reload: the list alone says it is under way, until the relayer holds another', async () => {
    const db = await openDb(new IDBFactory())
    const move: OpRecord = { owner: OWNER, number: 3, op: { kind: 'update', key: key(0xde), reset: false }, request: 'r', at: 0 }
    await putOp(db, move)
    // the device signed, the browser's key signed: one write keeps the answer and the device
    await putOp(db, { ...move, signer: key(0xad), call: '0x14', device: 'board' })
    // reload: the list read again
    const local = await ops(db, OWNER)
    expect(moveUnderWay(local, local, first, [at(2)])).toMatchObject({ number: 3, device: 'board' })
    // a chain applied it already: still under way, until the device record says so
    expect(moveUnderWay(local, local, first, [at(3, key(0xde))])).toMatchObject({ number: 3, device: 'board' })
    // the relayer holds another operation under 3: this move is never used
    const abi = parseAbi(['function setSlot(uint256, address, bytes32, bytes)'])
    const other = encodeFunctionData({ abi, functionName: 'setSlot', args: [1n, key(0xb).verifier, key(0xb).key, '0x12'] })
    expect(moveUnderWay(withRelayerOps(local, OWNER, [{ number: 3, call: other }]), local, first, [at(2)])).toBeNull()
    // only the browser's own move: an update another browser kept carries no device here
    const theirs = [{ ...local[0], device: undefined }]
    expect(moveUnderWay(theirs, theirs, first, [at(2)])).toBeNull()
  })
})

describe('applied means this operation: the relayer’s list, else the chain’s effect, not the counter', () => {
  const abi = parseAbi(['function setSlot(uint256, address, bytes32, bytes)', 'function update(address, bytes32, bool, bytes, bytes)'])
  const setCall = (slot: number, k: number) => encodeFunctionData({ abi, functionName: 'setSlot', args: [BigInt(slot), key(k).verifier, key(k).key, '0x12'] })
  const emptyCall = (slot: number) => encodeFunctionData({ abi, functionName: 'setSlot', args: [BigInt(slot), '0x0000000000000000000000000000000000000000', `0x${'00'.repeat(32)}`, '0x12'] })
  const chain = (counter: number, slots: ({ k: number; setting: number } | null)[], admin = key(0xad)): OwnerState => ({
    exists: true,
    admin,
    counter,
    slots: [null, ...slots.map((s) => (s ? { key: key(s.k), setting: s.setting } : null))],
  })
  const emptying = (number: number, slot: number): OpRecord => ({ owner: OWNER, number, op: { kind: 'empty', slot }, request: 'r', signer: key(0xad), call: '0x12', at: 0 })
  const pairing = (number: number, slot: number, k: number): OpRecord => ({ owner: OWNER, number, op: { kind: 'set', slot, key: { ...key(k), verifier: key(k).verifier.toLowerCase() as Hex } }, request: 'r', signer: key(0xad), call: '0x12', at: 0 })

  it('the relayer’s list decides when it holds the number, whatever the chain’s counter', () => {
    // its verifier checksummed, the browser's lowercase: the same operation
    expect(verdict([{ number: 4, call: emptyCall(2) }], chain(4, [null, { k: 0x52, setting: 2 }, null]), emptying(4, 2))).toBe('mine')
    // another operation took 4 and the chain applied it: this one is never used
    expect(verdict([{ number: 4, call: emptyCall(1) }], chain(4, [null, { k: 0x52, setting: 2 }, null]), emptying(4, 2))).toBe('other')
    expect(verdict([{ number: 2, call: setCall(2, 0xb) }], chain(2, [{ k: 0x51, setting: 1 }, { k: 0xb, setting: 2 }, null]), pairing(2, 2, 0xa))).toBe('other')
    expect(verdict([{ number: 2, call: setCall(2, 0xa) }], chain(1, [{ k: 0x51, setting: 1 }, null, null]), pairing(2, 2, 0xa))).toBe('mine')
  })

  it('without the relayer’s list: the chain’s effect once it has passed the number, else not decided', () => {
    // an empty: slot 2 still holds its key under 4, so 4 was another operation
    expect(verdict(null, chain(4, [null, { k: 0x52, setting: 2 }, null]), emptying(4, 2))).toBe('other')
    expect(verdict(null, chain(4, [{ k: 0x51, setting: 1 }, null, null]), emptying(4, 2))).toBe('mine')
    // a pairing: its key in its slot under its number, or not
    expect(verdict(null, chain(2, [{ k: 0x51, setting: 1 }, { k: 0xb, setting: 2 }, null]), pairing(2, 2, 0xa))).toBe('other')
    expect(verdict(null, chain(2, [{ k: 0x51, setting: 1 }, { k: 0xa, setting: 2 }, null]), pairing(2, 2, 0xa))).toBe('mine')
    // an update: the admin key is its key
    const move: OpRecord = { owner: OWNER, number: 3, op: { kind: 'update', key: key(0xde), reset: false }, request: 'r', call: '0x12', at: 0 }
    expect(verdict(null, chain(3, [null, null, null], key(0xde)), move)).toBe('mine')
    expect(verdict(null, chain(3, [null, null, null]), move)).toBe('other')
    // the chain hasn't passed the number
    expect(verdict(null, chain(1, [{ k: 0x51, setting: 1 }, null, null]), pairing(2, 2, 0xa))).toBe('open')
    expect(sameOp(opOfCall(setCall(2, 0xa))!, pairing(2, 2, 0xa).op)).toBe(true)
  })
})
