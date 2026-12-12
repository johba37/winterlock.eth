// The owner's list of admin operations (db.ts, `putOp`): per number at most one operation is kept
// answered, whatever overlaps; an unanswered one is replaced by the next one planned under its
// number. formal/keylog/Keylog/Admin.lean models the store: `answered_one`, and `opsBefore_unsafe`
// for the store before 2026-12-09, which read the number in one transaction and wrote it in another.

import { IDBFactory } from 'fake-indexeddb'
import { describe, expect, it, vi } from 'vitest'
import { createPublicClient, encodeFunctionData, getAddress, http, parseAbi } from 'viem'
import {
  type OwnerState,
  SlotsFull,
  readOwner,
  adminKeyNow,
  basisOf,
  catchUp,
  moveUnderWay,
  opOfCall,
  ownerSlots,
  slotMarks,
  slotsWith,
  planEmpty as planEmptyWith,
  planPairing as planPairingWith,
  planUpdate as planUpdateWith,
  sameBasis,
  sameOp,
  verdict,
  walkFrom,
  withRelayerOps,
  basisBelow,
  changesNothing,
  effectOn,
  outcome,
  outcomeOn,
  relayerBelow,
  unchangedText,
  walkTo,
} from '../src/lib/admin-chain'
import { earlierOps } from '../src/lib/admin'
import { deleteEverything } from '../src/lib/vault'
import { freshDb } from './helpers'
import { Stopped, handInUnsent, keepEarlier } from '../src/lib/admin-apply'
import { type Basis, type Hex, type OpRecord, dropAnswer, markCarried, openDb, ops, putOp } from '../src/lib/db'

const key = (n: number) => ({ verifier: '0x00000000000000000000000000000000000000f1' as Hex, key: `0x${n.toString(16).padStart(64, '0')}` as Hex })
/** A plan without the owner it was planned on, which its own tests check. */
const plain = <T extends object>(p: T): Omit<T, 'basis'> => {
  const { basis: _, ...rest } = p as T & { basis?: unknown }
  return rest
}
const planPairing = (...a: Parameters<typeof planPairingWith>) => plain(planPairingWith(...a))
const planEmpty = (...a: Parameters<typeof planEmptyWith>) => plain(planEmptyWith(...a))
const planUpdate = (...a: Parameters<typeof planUpdateWith>) => plain(planUpdateWith(...a))

const OWNER = '0x00000000000000000000000000000000000000aa'
/** A core that knows only AdminOwner's code: what a hand-in reads of it */
const CORE = { call: async () => ({ code: new Uint8Array(20).fill(0xe8) }) } as never
/** setSlot's words for no key: an empty slot, expected or set */
const Z20 = '0x0000000000000000000000000000000000000000' as Hex
const Z32 = `0x${'00'.repeat(32)}` as Hex
const OTHER = '0x00000000000000000000000000000000000000bb'
const set = (number: number, k: number, owner = OWNER): OpRecord => ({ owner, number, op: { kind: 'set', slot: 1, was: null, key: key(k) }, request: `request ${number} ${k}`, at: 0 })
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

  it('each signer counts its own numbers', async () => {
    const db = await openDb(new IDBFactory())
    await putOp(db, set(1, 0xa, OTHER))
    // another owner's operation 1 doesn't take this owner's number 1
    await putOp(db, set(1, 0xb, OWNER.toUpperCase().replace('0X', '0x')))
    expect((await ops(db, OWNER)).map((r) => [r.owner, r.number, r.op])).toEqual([[OWNER, 1, set(1, 0xb).op]])
    expect((await ops(db, OTHER)).map((r) => r.op)).toEqual([set(1, 0xa).op])
    await expect(putOp(db, { ...set(2, 0xc), owner: '' })).rejects.toThrow(/kept with its signer/)
  })
})

describe('a list from before it was per signer (database version 3)', () => {
  it('is dropped on the upgrade: its operations named no signer', async () => {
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
    expect(planPairing([], mine, first, [none])).toEqual({ number: 1, slot: 1, was: null, signer: first })
  })

  it('a second try with this browser’s key is the same operation under the same number (#27)', () => {
    expect(planPairing([set(1, 0xa)], mine, first, [none])).toEqual({ number: 1, slot: 1, was: null, signer: first })
  })

  it('an unanswered operation for another key under number 1: number 1, which this one takes over', () => {
    expect(planPairing([set(1, 0xb)], mine, first, [none])).toEqual({ number: 1, slot: 1, was: null, signer: first })
    // answered: the next number, and its slot is taken
    expect(planPairing([answer(set(1, 0xb))], mine, first, [none])).toEqual({ number: 2, slot: 2, was: null, signer: first })
  })

  it('a forgotten password: the delete keeps the answered operations, so the admin key from the same words pairs under the next number', async () => {
    const { db } = await freshDb()
    // operation 1, answered in this browser before the password was lost: the old browser key into slot 1
    await putOp(db, answer(set(1, 0xb)))
    await deleteEverything(db)
    const list = await ops(db, OWNER)
    expect(list.map((o) => o.number)).toEqual([1])
    // not number 1 again; and the kept operation, if it is handed in, fills slot 1 with the old key
    expect(planPairing(list, mine, first, [none])).toEqual({ number: 2, slot: 2, was: null, signer: first })
  })

  it('a try a chain has passed is not taken up again: the number after the chain’s', () => {
    expect(planPairing([set(1, 0xa)], mine, first, [at(1, [1])])).toEqual({ number: 2, slot: 2, was: null, signer: key(0xad) })
  })

  it('an answered try is done: the pairing goes on from it, under its number, and asks for nothing again', () => {
    const done = { ...set(1, 0xa), call: '0x12' as Hex }
    expect(planPairing([done], mine, first, [none])).toEqual({ number: 1, slot: 1, was: null, signer: first, done })
  })

  it('all three slots filled: refused, unless a slot is to be replaced (#39)', () => {
    expect(() => planPairing([], mine, first, [at(3, [1, 2, 3])])).toThrow(SlotsFull)
    expect(planPairing([], mine, first, [at(3, [1, 2, 3])], 2)).toEqual({ number: 4, slot: 2, was: key(0x52), signer: key(0xad) })
    // a second try at that replacement (the pending setup keeps the slot picked): the same
    // operation; with another slot picked, another operation under the same number, which replaces
    // the try. Without the pick, a try doesn't replace a key: its slot holds one now
    const tried = { ...set(4, 0xa), op: { kind: 'set' as const, slot: 2, was: key(0x52), key: key(0xa) } }
    expect(planPairing([tried], mine, first, [at(3, [1, 2, 3])], 2)).toEqual({ number: 4, slot: 2, was: key(0x52), signer: key(0xad) })
    expect(() => planPairing([tried], mine, first, [at(3, [1, 2, 3])])).toThrow(SlotsFull)
    expect(planPairing([tried], mine, first, [at(3, [1, 2, 3])], 3)).toEqual({ number: 4, slot: 3, was: key(0x53), signer: key(0xad) })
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
    const list = [answered(3, { kind: 'empty', slot: 2, was: key(0x52) }), answered(4, { kind: 'set', slot: 3, was: null, key: key(0xc) })]
    expect(ownerSlots(list, [at(2, [1, 2])])).toEqual([
      { slot: 1, key: key(0x51), setting: 1, applied: true },
      { slot: 2, key: null, setting: 3, applied: false },
      { slot: 3, key: key(0xc), setting: 4, applied: false },
    ])
    // a gap stops the list: 5 isn't counted without 4
    expect(ownerSlots([answered(5, { kind: 'empty', slot: 1, was: key(0x51) })], [at(2, [1, 2])])[0]).toMatchObject({ key: key(0x51), applied: true })
    // unanswered tries count for nothing
    expect(ownerSlots([{ ...answered(3, { kind: 'empty', slot: 1, was: key(0x51) }), call: undefined }], [at(2, [1, 2])])[0]).toMatchObject({ key: key(0x51) })
  })

  it('a chain behind another: its slots aren’t applied everywhere', () => {
    const slots = ownerSlots([], [at(3, [1]), at(2, [1, 2])])
    expect(slots.map((s) => [s.key !== null, s.applied])).toEqual([
      [true, true],
      [false, false],
      [false, true],
    ])
    // the owner on no chain: nothing applied anywhere
    expect(ownerSlots([answered(1, { kind: 'set', slot: 1, was: null, key: key(0xa) })], [none])[0]).toEqual({ slot: 1, key: key(0xa), setting: 1, applied: false })
  })

  it('an empty operation: the first number without an answered operation, whatever unanswered try is under it', () => {
    expect(planEmpty([], 2, first, [at(2, [1, 2])])).toEqual({ number: 3, slot: 2, was: key(0x52), signer: key(0xad) })
    const tried: OpRecord = { owner: OWNER, number: 3, op: { kind: 'empty', slot: 2, was: key(0x52) }, request: 'r', at: 0 }
    expect(planEmpty([tried], 2, first, [at(2, [1, 2])])).toMatchObject({ number: 3 })
    // a try for another slot is replaced under its number; one a chain has passed is behind
    expect(planEmpty([tried], 1, first, [at(2, [1, 2])])).toMatchObject({ number: 3 })
    expect(planEmpty([tried], 2, first, [at(3, [1, 2])])).toMatchObject({ number: 4 })
    // the owner on no chain: signed by the first admin key
    expect(planEmpty([answered(1, { kind: 'set', slot: 1, was: null, key: key(0xa) })], 1, first, [none])).toEqual({ number: 2, slot: 1, was: key(0xa), signer: first })
  })
})

describe('one key in two slots (#67)', () => {
  const none: OwnerState = { exists: false, counter: 0, slots: [null, null, null, null] }
  const ans = (number: number, op: OpRecord['op']): OpRecord => ({ owner: OWNER, number, op, request: '', call: '0x12', at: 0 })
  const setIn = (number: number, slot: number, k: number) => ans(number, { kind: 'set', slot, was: null, key: key(k) })
  // 1 pairs 0xa into slot 1, 2 pairs 0xb into slot 2, 3 puts 0xa into slot 3 too (a compromised
  // browser's request, or a pairing planned on a node that showed slot 1 empty)
  const list = [setIn(1, 1, 0xa), setIn(2, 2, 0xb), setIn(3, 3, 0xa)]

  it('two slots with the same key under different operations: each names the other', () => {
    const slots = ownerSlots(list, [none])
    expect(slots.map((s) => s.setting)).toEqual([1, 2, 3])
    expect(slotsWith(slots, key(0xa).key, 1)).toEqual([3])
    expect(slotsWith(slots, key(0xa).key, 3)).toEqual([1])
    expect(slotsWith(slots, key(0xa).key)).toEqual([1, 3])
    expect(slotsWith(slots, key(0xb).key, 2)).toEqual([])
    // in a browser whose key is in none of them: all another browser's, the two marked
    expect(slotMarks(slots)).toEqual([
      { holds: 'other', also: [3] },
      { holds: 'other', also: [] },
      { holds: 'other', also: [1] },
    ])
    expect(slotMarks(slots, { publicKey: key(0xb).key, setting: 2 })).toEqual([
      { holds: 'other', also: [3] },
      { holds: 'this', also: [] },
      { holds: 'other', also: [1] },
    ])
    // on a chain as well as in the list: the chain's slots count the same
    const on: OwnerState = { exists: true, admin: key(0xad), counter: 3, slots: [null, { key: key(0xa), setting: 1 }, { key: key(0xb), setting: 2 }, { key: key(0xa), setting: 3 }] }
    expect(slotMarks(ownerSlots([], [on])).map((m) => m.also)).toEqual([[3], [], [1]])
  })

  it('compared by the key’s bytes: case and verifier aside', () => {
    const other = { verifier: '0x00000000000000000000000000000000000000f2' as Hex, key: key(0xa).key.toUpperCase().replace('0X', '0x') as Hex }
    const slots = ownerSlots([setIn(1, 1, 0xa), ans(2, { kind: 'set', slot: 2, was: null, key: other })], [none])
    expect(slotMarks(slots).map((m) => m.also)).toEqual([[2], [1], []])
  })

  it('this browser’s own key in two slots: its pairing’s slot is this browser’s, the other the same key', () => {
    const slots = ownerSlots(list, [none])
    expect(slotMarks(slots, { publicKey: key(0xa).key, setting: 1 })).toEqual([
      { holds: 'this', also: [3] },
      { holds: 'other', also: [] },
      { holds: 'same', also: [1] },
    ])
    // its pairing's slot emptied since: the key still in slot 3, by another operation, alone
    const emptied = ownerSlots([...list, ans(4, { kind: 'empty', slot: 1, was: key(0xa) })], [none])
    expect(slotMarks(emptied, { publicKey: key(0xa).key, setting: 1 })).toEqual([
      { holds: 'empty', also: [] },
      { holds: 'other', also: [] },
      { holds: 'same', also: [] },
    ])
    // once slot 3 is emptied as well, no slot holds it
    const both = ownerSlots([...list, ans(4, { kind: 'empty', slot: 1, was: key(0xa) }), ans(5, { kind: 'empty', slot: 3, was: key(0xa) })], [none])
    expect(slotsWith(both, key(0xa).key)).toEqual([])
  })

  it('three slots with one key: each names the two others', () => {
    const three = [setIn(1, 1, 0xa), setIn(2, 2, 0xa), setIn(3, 3, 0xa)]
    const slots = ownerSlots(three, [none])
    expect(slotMarks(slots).map((m) => m.also)).toEqual([
      [2, 3],
      [1, 3],
      [1, 2],
    ])
    expect(slotMarks(slots, { publicKey: key(0xa).key, setting: 2 }).map((m) => m.holds)).toEqual(['same', 'this', 'same'])
    // one emptied: the other two still name each other
    const left = ownerSlots([...three, ans(4, { kind: 'empty', slot: 2, was: key(0xa) })], [none])
    expect(slotsWith(left, key(0xa).key, 2)).toEqual([1, 3])
    expect(slotMarks(left).map((m) => m.also)).toEqual([[3], [], [1]])
  })

  it('empty slots name nothing', () => {
    expect(slotMarks(ownerSlots([], [none]), { publicKey: key(0xa).key, setting: 1 })).toEqual([
      { holds: 'empty', also: [] },
      { holds: 'empty', also: [] },
      { holds: 'empty', also: [] },
    ])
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
    expect(() => planUpdate([], device, first, [at(4, device)])).toThrow(/already is your Winterlock signer’s admin key/)
  })

  it('after an answered update, the next operations are the new key’s to sign', () => {
    const list = [update(3, device, '0x12')]
    expect(adminKeyNow(list, first, [at(2)])).toEqual(device)
    expect(planPairing(list, key(0xa).key, first, [at(2)])).toMatchObject({ number: 4, signer: device })
    expect(planEmpty(list, 1, first, [at(2)])).toMatchObject({ number: 4, signer: device })
    // a gap before it: it isn't applied, so the key stays the chain's
    expect(adminKeyNow([update(4, device, '0x12')], first, [at(2)])).toEqual(key(0xad))
    // on no chain yet, the update past the first key's operations counts as well
    expect(adminKeyNow([{ ...update(1, key(0xa)), op: { kind: 'set', slot: 1, was: null, key: key(0xa) }, call: '0x11' }, update(2, device, '0x12')], first, [none])).toEqual(device)
  })
})

describe('the relayer’s list of operations (#28)', () => {
  const abi = parseAbi(['function setSlot(uint256, address, bytes32, address, bytes32, bytes)', 'function update(address, bytes32, bool, bytes, bytes)'])
  const setCall = (slot: number, k: number) => encodeFunctionData({ abi, functionName: 'setSlot', args: [BigInt(slot), Z20, Z32, key(k).verifier, key(k).key, '0x1234'] })
  const first = key(0xf1)
  const none: OwnerState = { exists: false, counter: 0, slots: [null, null, null, null] }

  it('reads an operation back from its call', () => {
    expect(opOfCall(setCall(2, 0xa))).toEqual({ kind: 'set', slot: 2, was: null, key: { verifier: getAddress(key(0xa).verifier), key: key(0xa).key } })
    // one that expects a key in the slot, and one that takes it out
    const replace = encodeFunctionData({ abi, functionName: 'setSlot', args: [2n, key(0xb).verifier, key(0xb).key, key(0xa).verifier, key(0xa).key, '0x12'] })
    expect(opOfCall(replace)).toMatchObject({ kind: 'set', slot: 2, was: { verifier: getAddress(key(0xb).verifier), key: key(0xb).key } })
    const out = encodeFunctionData({ abi, functionName: 'setSlot', args: [2n, key(0xb).verifier, key(0xb).key, Z20, Z32, '0x12'] })
    expect(opOfCall(out)).toEqual({ kind: 'empty', slot: 2, was: { verifier: getAddress(key(0xb).verifier), key: key(0xb).key } })
    // the first version's setSlot: not an operation of this owner
    expect(opOfCall(`0xc9e164a0${'00'.repeat(32 * 5)}`)).toBeNull()
    const empty = encodeFunctionData({ abi, functionName: 'setSlot', args: [3n, Z20, Z32, Z20, Z32, '0x12'] })
    expect(opOfCall(empty)).toEqual({ kind: 'empty', slot: 3, was: null })
    const upd = encodeFunctionData({ abi, functionName: 'update', args: [key(0xb).verifier, key(0xb).key, true, '0x12', '0x'] })
    expect(opOfCall(upd)).toEqual({ kind: 'update', key: { verifier: getAddress(key(0xa).verifier), key: key(0xb).key }, reset: true })
    expect(opOfCall('0x811adf4f')).toBeNull()
  })

  it('a second browser, after the first handed in its pairing: operation 2, into slot 2', () => {
    const list = withRelayerOps([], OWNER, [{ number: 1, call: setCall(1, 0xb) }])
    expect(planPairing(list, key(0xa).key, first, [none])).toEqual({ number: 2, slot: 2, was: null, signer: first })
  })

  it('under a number both hold, the relayer’s operation counts, and this browser’s try isn’t taken up again', () => {
    // this browser showed operation 1 for its key; another browser's operation 1 reached the relayer first
    const list = withRelayerOps([set(1, 0xa)], OWNER, [{ number: 1, call: setCall(1, 0xb) }])
    expect(list.map((o) => [o.number, o.op])).toEqual([[1, opOfCall(setCall(1, 0xb))]])
    expect(planPairing(list, key(0xa).key, first, [none])).toMatchObject({ number: 2, slot: 2 })
    // this browser's answered operation 2 with the relayer's 1: both counted, slots 1 and 2 taken
    const both = withRelayerOps([{ ...set(2, 0xa), op: { kind: 'set', slot: 2, was: null, key: key(0xa) }, call: '0x12' }], OWNER, [{ number: 1, call: setCall(1, 0xb) }])
    expect(both.map((o) => o.number)).toEqual([1, 2])
    expect(planPairing(both, key(0xc).key, first, [none])).toMatchObject({ number: 3, slot: 3 })
  })
})


describe('an unanswered operation under the first open number (one walk for the number and its signer)', () => {
  const first = key(0xf1)
  const at = (counter: number, admin = key(0xad)): OwnerState => ({ exists: true, admin, counter, slots: [null, { key: key(0x51), setting: 1 }, { key: key(0x52), setting: 2 }, null] })
  const emptyTry = (number: number, slot = 2): OpRecord => ({ owner: OWNER, number, op: { kind: 'empty', slot, was: key(0x50 + slot) }, request: `empty ${number} ${slot}`, at: 0 })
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
    expect(planEmpty(moved, 2, first, [at(2)])).toEqual({ number: 4, slot: 2, was: key(0x52), signer: key(0xde) })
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
    expect(planEmpty(list, 1, first, [at(2)])).toEqual({ number: 3, slot: 1, was: key(0x51), signer: key(0xad) })
    expect(planPairing(list, key(0xa).key, first, [at(2)])).toEqual({ number: 3, slot: 3, was: null, signer: key(0xad) })
    expect(planUpdate(list, key(0xd2), first, [at(2)])).toEqual({ number: 3, signer: key(0xad) })
    // nothing is sent past the gap
    expect(catchUp(list, 2)).toEqual([])
  })

  it('only an answer the list kept is handed to the relayer: of two at one number, one', async () => {
    const db = await openDb(new IDBFactory())
    // planned on the owner as it is on no chain: its first admin key, and no slot filled
    const based = (r: OpRecord): OpRecord => ({ ...r, basis: basisOf(null, key(0xf1)) })
    await putOp(db, based(set(1, 0xa)))
    await putOp(db, based(set(1, 0xb)))
    const sent: unknown[] = []
    const json = (v: unknown) => new Response(JSON.stringify(v), { status: 200, headers: { 'content-type': 'application/json' } })
    // the relayer (an empty list, and hand-ins taken) and the chain (the owner on none yet)
    const fetch = vi.fn(async (url: string, init: RequestInit = {}) => {
      const body = init.body ? JSON.parse(String(init.body)) : undefined
      if (body?.jsonrpc) return json({ jsonrpc: '2.0', id: body.id, result: body.method === 'eth_chainId' ? '0xaa36a7' : body.method === 'eth_blockNumber' ? '0x10' : '0x' })
      if (init.method === 'POST' && String(url).endsWith('/admin-operations')) sent.push(body)
      return json({ owner: OWNER, operations: [] })
    })
    vi.stubGlobal('fetch', fetch)
    try {
      const env = { db, core: CORE }
      const got = await Promise.allSettled([keepEarlier(env, key(0xf1), answer(based(set(1, 0xa)))), keepEarlier(env, key(0xf1), answer(based(set(1, 0xb))))])
      expect(got.map((g) => g.status).sort()).toEqual(['fulfilled', 'rejected'])
      expect(sent).toHaveLength(1)
      const [kept] = await ops(db, OWNER)
      expect(sent[0]).toMatchObject({ operations: [{ number: 1, call: kept.call }] })
      // marked carried before it left
      expect(kept.carried).toBe(true)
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
  const pairing = (number: number, slot: number, call = '0x11' as Hex): OpRecord => ({ owner: OWNER, number, op: { kind: 'set', slot, was: null, key: mine }, request: 'r', signer: first, call, at: 0 })
  const empty = (number: number, slot: number, was: ReturnType<typeof key> | null = mine): OpRecord => ({ owner: OWNER, number, op: { kind: 'empty', slot, was }, request: 'r', signer: first, call: '0x12', at: 0 })

  it('this browser’s key in a slot once the walk applies: done, nothing signed again', () => {
    const done = pairing(1, 1)
    expect(planPairing([done], mine.key, first, [none])).toEqual({ number: 1, slot: 1, was: null, signer: first, done })
    // a chain holds it already, and the list doesn't: done, with no record to hand in
    expect(planPairing([], mine.key, first, [at(2, key(0xad), [0x51, 0xa, null])])).toEqual({ number: 2, slot: 2, was: null, signer: key(0xad), done: null })
  })

  it('not done when a later operation of the walk emptied that slot, or reset the slots', () => {
    expect(planPairing([pairing(1, 1), empty(2, 1)], mine.key, first, [none])).toEqual({ number: 3, slot: 1, was: null, signer: first })
    const reset: OpRecord = { owner: OWNER, number: 2, op: { kind: 'update', key: key(0xde), reset: true }, request: 'r', signer: first, call: '0x13', at: 0 }
    expect(planPairing([pairing(1, 1), reset], mine.key, first, [none])).toEqual({ number: 3, slot: 1, was: null, signer: key(0xde) })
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
    const abi = parseAbi(['function setSlot(uint256, address, bytes32, address, bytes32, bytes)'])
    const other = encodeFunctionData({ abi, functionName: 'setSlot', args: [1n, Z20, Z32, key(0xb).verifier, key(0xb).key, '0x12'] })
    expect(moveUnderWay(withRelayerOps(local, OWNER, [{ number: 3, call: other }]), local, first, [at(2)])).toBeNull()
    // only the browser's own move: an update another browser kept carries no device here
    const theirs = [{ ...local[0], device: undefined }]
    expect(moveUnderWay(theirs, theirs, first, [at(2)])).toBeNull()
  })
})

describe('applied means this operation: the relayer’s list, else the chain’s effect, not the counter', () => {
  const abi = parseAbi(['function setSlot(uint256, address, bytes32, address, bytes32, bytes)', 'function update(address, bytes32, bool, bytes, bytes)'])
  const setCall = (slot: number, k: number) => encodeFunctionData({ abi, functionName: 'setSlot', args: [BigInt(slot), Z20, Z32, key(k).verifier, key(k).key, '0x12'] })
  const emptyCall = (slot: number) => encodeFunctionData({ abi, functionName: 'setSlot', args: [BigInt(slot), key(0x50 + slot).verifier, key(0x50 + slot).key, Z20, Z32, '0x12'] })
  const chain = (counter: number, slots: ({ k: number; setting: number } | null)[], admin = key(0xad)): OwnerState => ({
    exists: true,
    admin,
    counter,
    slots: [null, ...slots.map((s) => (s ? { key: key(s.k), setting: s.setting } : null))],
  })
  const emptying = (number: number, slot: number): OpRecord => ({ owner: OWNER, number, op: { kind: 'empty', slot, was: key(0x50 + slot) }, request: 'r', signer: key(0xad), call: '0x12', at: 0 })
  const pairing = (number: number, slot: number, k: number): OpRecord => ({ owner: OWNER, number, op: { kind: 'set', slot, was: null, key: { ...key(k), verifier: key(k).verifier.toLowerCase() as Hex } }, request: 'r', signer: key(0xad), call: '0x12', at: 0 })

  it('the relayer’s list decides when it holds the number, whatever the chain’s counter', () => {
    // its verifier checksummed, the browser's lowercase: the same operation
    expect(verdict([{ number: 4, call: emptyCall(2) }], chain(4, [null, { k: 0x52, setting: 2 }, null]), emptying(4, 2), key(0xad))).toBe('mine')
    // another operation took 4 and the chain applied it: this one is never used
    expect(verdict([{ number: 4, call: emptyCall(1) }], chain(4, [null, { k: 0x52, setting: 2 }, null]), emptying(4, 2), key(0xad))).toBe('other')
    expect(verdict([{ number: 2, call: setCall(2, 0xb) }], chain(2, [{ k: 0x51, setting: 1 }, { k: 0xb, setting: 2 }, null]), pairing(2, 2, 0xa), key(0xad))).toBe('other')
    expect(verdict([{ number: 2, call: setCall(2, 0xa) }], chain(1, [{ k: 0x51, setting: 1 }, null, null]), pairing(2, 2, 0xa), key(0xad))).toBe('mine')
  })

  it('without the relayer’s list: the chain’s effect once it has passed the number, else not decided', () => {
    // an empty: slot 2 still holds its key under 4, so 4 was another operation
    expect(verdict(null, chain(4, [null, { k: 0x52, setting: 2 }, null]), emptying(4, 2), key(0xad))).toBe('other')
    expect(verdict(null, chain(4, [{ k: 0x51, setting: 1 }, null, null]), emptying(4, 2), key(0xad))).toBe('mine')
    // a pairing: its key in its slot under its number, or not
    expect(verdict(null, chain(2, [{ k: 0x51, setting: 1 }, { k: 0xb, setting: 2 }, null]), pairing(2, 2, 0xa), key(0xad))).toBe('other')
    expect(verdict(null, chain(2, [{ k: 0x51, setting: 1 }, { k: 0xa, setting: 2 }, null]), pairing(2, 2, 0xa), key(0xad))).toBe('mine')
    // an update: the admin key is its key
    const move: OpRecord = { owner: OWNER, number: 3, op: { kind: 'update', key: key(0xde), reset: false }, request: 'r', call: '0x12', at: 0 }
    expect(verdict(null, chain(3, [null, null, null], key(0xde)), move, key(0xad))).toBe('mine')
    expect(verdict(null, chain(3, [null, null, null]), move, key(0xad))).toBe('other')
    // the chain hasn't passed the number
    expect(verdict(null, chain(1, [{ k: 0x51, setting: 1 }, null, null]), pairing(2, 2, 0xa), key(0xad))).toBe('open')
    expect(sameOp(opOfCall(setCall(2, 0xa))!, pairing(2, 2, 0xa).op)).toBe(true)
  })
})


describe('an operation goes only on the signer it was planned on; a carried one never leaves (C)', () => {
  const abi = parseAbi(['function setSlot(uint256, address, bytes32, address, bytes32, bytes)', 'function update(address, bytes32, bool, bytes, bytes)'])
  const first = key(0xf1)
  const none: OwnerState = { exists: false, counter: 0, slots: [null, null, null, null] }
  const setCall = (slot: number, k: number) => encodeFunctionData({ abi, functionName: 'setSlot', args: [BigInt(slot), Z20, Z32, getAddress(key(k).verifier), key(k).key, '0x12'] })
  const emptyCall = (slot: number) => encodeFunctionData({ abi, functionName: 'setSlot', args: [BigInt(slot), Z20, Z32, Z20, Z32, '0x12'] })
  const moveCall = (k: number) => encodeFunctionData({ abi, functionName: 'update', args: [getAddress(key(k).verifier), key(k).key, false, '0x12', '0x34'] })
  const owner = (slots: ([number, number] | null)[], admin = first): Basis => ({ admin, slots: slots.map((s) => (s ? { key: key(s[0]), setting: s[1] } : null)) })
  const rec = (number: number, op: OpRecord['op'], call: Hex, basis?: Basis): OpRecord => ({ owner: OWNER, number, op, request: `request ${number}`, signer: first, call, at: 0, ...(basis ? { basis } : {}) })
  const setOp = (slot: number, k: number, was: number | null = null): OpRecord['op'] => ({ kind: 'set', slot, was: was === null ? null : key(was), key: key(k) })

  /** The relayer holding `held` (and taking hand-ins), the owner on no chain; what was handed in. */
  async function relayerHolding(held: { number: number; call: Hex }[]) {
    const sent: { number: number; call: Hex }[][] = []
    const json = (v: unknown) => new Response(JSON.stringify(v), { status: 200, headers: { 'content-type': 'application/json' } })
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string, init: RequestInit = {}) => {
        const body = init.body ? JSON.parse(String(init.body)) : undefined
        if (body?.jsonrpc) return json({ jsonrpc: '2.0', id: body.id, result: body.method === 'eth_chainId' ? '0xaa36a7' : body.method === 'eth_blockNumber' ? '0x10' : '0x' })
        if (init.method === 'POST' && String(url).endsWith('/admin-operations')) sent.push(body.operations)
        return json({ owner: OWNER, operations: held })
      }),
    )
    return sent
  }
  const chain = { id: 11155111, name: 'Sepolia' } as never

  it('an answer this browser never asked for is shown, and kept, on the signer as it is now below its number', () => {
    const a1 = rec(1, setOp(1, 0xa), setCall(1, 0xa))
    const b = basisBelow([none], first, [a1], 2)!
    expect(b).toEqual(owner([[0xa, 1], null, null]))
    expect(effectOn(b, setOp(2, 0xb))).toMatch(/^puts key 0x\w+…\w{4} into slot 2, which is empty$/)
    expect(effectOn(b, setOp(1, 0xb, 0xa))).toMatch(/^REPLACES the key in slot 1 \(0x\w+…\w{4}, put there by operation 1\) with key 0x/)
    expect(effectOn(b, setOp(1, 0xa, 0xa))).toMatch(/which holds it already$/)
    expect(effectOn(b, { kind: 'empty', slot: 1, was: key(0xa) })).toMatch(/^empties slot 1, which holds key 0x\w+…\w{4} \(put there by operation 1\)$/)
    expect(effectOn(b, { kind: 'empty', slot: 3, was: null })).toBe('empties slot 3, which is empty already')
    // one that finds its slot holding something else than it expects
    expect(effectOn(b, setOp(1, 0xb))).toMatch(/^would change nothing: slot 1 holds key 0x\w+…\w{4} \(put there by operation 1\), the operation expects it empty$/)
    expect(effectOn(b, setOp(2, 0xb, 0xc))).toMatch(/^would change nothing: slot 2 holds nothing, the operation expects key 0x\w+…\w{4}$/)
    expect(effectOn(b, { kind: 'empty', slot: 1, was: key(0xc) })).toMatch(/^would change nothing: slot 1 holds key/)
    expect(effectOn(b, { kind: 'update', key: key(0xc), reset: true })).toMatch(/^moves your admin key to 0x\w+…\w{4}, and empties every slot$/)
    // the walk doesn't reach 3 (nothing answered at 2); a chain past the number
    expect(basisBelow([none], first, [a1], 3)).toBeNull()
    const on1: OwnerState = { exists: true, admin: first, counter: 1, slots: [null, { key: key(0xa), setting: 1 }, null, null] }
    expect(basisBelow([none, on1], first, [], 1)).toBeNull()
    expect(basisBelow([none, on1], first, [], 2)).toEqual(basisOf(on1, first))
  })

  it('the walk passes the relayer’s operations, and this browser’s only on the signer each was planned on', () => {
    // A's pairing at 1 (slot 1), at the relayer; B planned its pairing into slot 1 at 2 on its own 1
    // (a key into slot 2), which lost: slot 1 isn't empty below 2
    const a1 = rec(1, setOp(1, 0xa), setCall(1, 0xa))
    const b2 = rec(2, setOp(1, 0xb), setCall(1, 0xb), owner([null, [0x99, 1], null]))
    const w = walkFrom(none, first, [a1, b2], new Set([1]))
    expect(w.ops.map((o) => o.number)).toEqual([1])
    expect(w.stopped?.number).toBe(2)
    // planned on A's pairing: it goes
    const ok = { ...b2, op: setOp(2, 0xb), basis: owner([[0xa, 1], null, null]) }
    expect(walkFrom(none, first, [a1, ok], new Set([1])).ops.map((o) => o.number)).toEqual([1, 2])
    // without a basis, one of this browser's never goes
    expect(walkFrom(none, first, [{ ...a1, basis: undefined }], new Set()).stopped?.number).toBe(1)
    expect(sameBasis(basisOf(none, first), owner([null, null, null]))).toBe(true)
    // the walk's owner is the one a plan keeps
    expect(planPairingWith([a1], key(0xb).key, first, [none]).basis).toEqual(owner([[0xa, 1], null, null]))
  })

  it('a carried record keeps its answer and its mark; one never carried loses its answer and is asked again', async () => {
    const db = await openDb(new IDBFactory())
    const b = rec(1, setOp(1, 0xb), setCall(1, 0xb), owner([null, null, null]))
    await putOp(db, b)
    expect(await markCarried(db, [b])).toBe(true)
    // the same answer again keeps it as it is; another operation is refused
    await putOp(db, { ...b, at: 5 })
    await expect(putOp(db, { ...b, op: setOp(2, 0xb) })).rejects.toThrow(/already another operation/)
    expect(await dropAnswer(db, b)).toBe('carried')
    expect((await ops(db, OWNER))[0]).toMatchObject({ call: b.call, carried: true })

    const c = rec(2, setOp(2, 0xc), setCall(2, 0xc), owner([[0xb, 1], null, null]))
    await putOp(db, c)
    expect(await dropAnswer(db, c)).toBe('dropped')
    const left = (await ops(db, OWNER))[1]
    expect([left.call, left.signer, left.carried, left.request]).toEqual([undefined, undefined, undefined, c.request])
    // another tab's mark on what it read before: nothing marked
    expect(await markCarried(db, [c])).toBe(false)
    // the next operation planned there replaces it; its request is kept, with its owner, for a board
    await putOp(db, { owner: OWNER, number: 2, op: { kind: 'empty', slot: 1, was: key(0xb) }, request: 'empty', basis: owner([[0xb, 1], null, null]), at: 1 })
    const [again] = earlierOps((await ops(db, OWNER))[1])
    expect(again).toMatchObject({ number: 2, op: c.op, request: c.request, basis: c.basis })
  })

  it('a model run: B’s pairing planned on its own lost 1 doesn’t go on top of A’s 1, and B pairs under the next number', async () => {
    const db = await openDb(new IDBFactory())
    const a1 = { number: 1, call: setCall(1, 0xa) }
    const b1 = rec(1, setOp(2, 0x99), setCall(2, 0x99), owner([null, null, null]))
    const b2 = rec(2, setOp(1, 0xb), setCall(1, 0xb), owner([null, [0x99, 1], null]))
    await putOp(db, b1)
    await putOp(db, b2)
    const sent = await relayerHolding([a1])
    try {
      const env = { db, core: CORE }
      const err = await handInUnsent(env, OWNER as Hex, first, chain, { mine: b2 }).catch((e) => e)
      expect(err).toBeInstanceOf(Stopped)
      expect([err.number, err.carried]).toEqual([2, false])
      expect(sent).toEqual([])
      const list = withRelayerOps(await ops(db, OWNER), OWNER, [a1])
      expect(list[1].call).toBeUndefined()
      // B plans again: number 2, and slot 2, since A's key is in slot 1
      expect(planPairingWith(list, key(0xb).key, first, [none])).toMatchObject({ number: 2, slot: 2, basis: owner([[0xa, 1], null, null]) })
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('A answered 1 and 2, unsent; B’s move took 1: A’s 2 leaves, and A goes on; a carried one stays', async () => {
    const db = await openDb(new IDBFactory())
    const b1 = { number: 1, call: moveCall(0xbb) }
    const a1 = rec(1, { kind: 'empty', slot: 2, was: null }, emptyCall(2), owner([null, null, null]))
    const a2 = rec(2, { kind: 'empty', slot: 3, was: null }, emptyCall(3), owner([null, null, null]))
    await putOp(db, a1)
    await putOp(db, a2)
    const sent = await relayerHolding([b1])
    try {
      const env = { db, core: CORE }
      // "Send them now": nothing goes past the stop, which is said
      const got = await handInUnsent(env, OWNER as Hex, first, chain, {})
      expect([got.stopped?.number, got.stopped?.carried]).toEqual([2, false])
      expect(sent).toEqual([])
      expect((await ops(db, OWNER))[1].call).toBeUndefined()

      // the same, carried before: it stays, and the caller's hand-in of it is stopped
      const db2 = await openDb(new IDBFactory())
      await putOp(db2, a1)
      await putOp(db2, a2)
      expect(await markCarried(db2, [a2])).toBe(true)
      const err = await handInUnsent({ db: db2, core: CORE }, OWNER as Hex, first, chain, { mine: a2 }).catch((e) => e)
      expect([err instanceof Stopped, err.number, err.carried]).toEqual([true, 2, true])
      expect((await ops(db2, OWNER))[1]).toMatchObject({ call: a2.call, carried: true })
      expect(sent).toEqual([])
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('the board’s earlier request keeps the signer it was planned on: asked again, it isn’t handed in when that signer is gone', async () => {
    const db = await openDb(new IDBFactory())
    // the relayer holds 1 (a key into slot 1); the earlier request under 2 was planned with slot 1 empty
    const held = { number: 1, call: setCall(1, 0xa) }
    const earlier = rec(2, setOp(1, 0xe), setCall(1, 0xe), owner([null, null, null]))
    const sent = await relayerHolding([held])
    try {
      const err = await keepEarlier({ db, core: CORE }, first, earlier).catch((e) => e)
      expect(String(err)).toMatch(/The board signs no other operation under number 2/)
      expect(sent).toEqual([])
      expect((await ops(db, OWNER))[0]).toMatchObject({ number: 2, request: earlier.request })
      expect((await ops(db, OWNER))[0].call).toBeUndefined()
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('a reload between “carried” and the request: the next hand-in sends it', async () => {
    const db = await openDb(new IDBFactory())
    const a1 = rec(1, setOp(1, 0xa), setCall(1, 0xa), owner([null, null, null]))
    await putOp(db, a1)
    // marked, and then the tab went before the request left
    expect(await markCarried(db, [a1])).toBe(true)
    const sent = await relayerHolding([])
    try {
      await handInUnsent({ db, core: CORE }, OWNER as Hex, first, chain, { mine: a1 })
      expect(sent).toEqual([[{ number: 1, call: a1.call }]])
      expect((await ops(db, OWNER))[0]).toMatchObject({ call: a1.call, carried: true })
    } finally {
      vi.unstubAllGlobals()
    }
  })
})


describe('the signer read at one block', () => {
  it('the code and the eight words at the block the node names first, not at “latest” one by one', async () => {
    const calls: { method: string; block: unknown }[] = []
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_url: string, init: RequestInit = {}) => {
        const body = JSON.parse(String(init.body))
        const block = body.method === 'eth_getCode' ? body.params[1] : body.method === 'eth_getStorageAt' ? body.params[2] : undefined
        calls.push({ method: body.method, block })
        const result = body.method === 'eth_blockNumber' ? '0x10' : body.method === 'eth_getCode' ? '0x6001' : `0x${'00'.repeat(32)}`
        return new Response(JSON.stringify({ jsonrpc: '2.0', id: body.id, result }), { headers: { 'content-type': 'application/json' } })
      }),
    )
    try {
      const client = createPublicClient({ transport: http('http://node.test') })
      const core = { call: async (m: string) => (m === 'adminState' ? { verifier: new Uint8Array(20), key: new Uint8Array(32), counter: 3 } : null) }
      const st = await readOwner({ client, chain: {} as never, rpcUrl: '' } as never, core as never, OWNER as Hex)
      expect(st.counter).toBe(3)
      const reads = calls.filter((c) => c.method !== 'eth_blockNumber')
      expect(reads).toHaveLength(9)
      expect(new Set(reads.map((c) => c.block))).toEqual(new Set(['0x10']))
      expect(calls[0].method).toBe('eth_blockNumber')
    } finally {
      vi.unstubAllGlobals()
    }
  })
})

describe('a slot’s operation names the key it expects (the signer’s second version)', () => {
  const first = key(0xf1)
  const none: OwnerState = { exists: false, counter: 0, slots: [null, null, null, null] }
  const ans = (number: number, op: OpRecord['op']): OpRecord => ({ owner: OWNER, number, op, request: '', call: '0x12', at: 0 })
  // 1 puts 0xa into slot 1; 2, planned before 1 on an owner with slot 1 empty, expects it empty
  const list = [ans(1, { kind: 'set', slot: 1, was: null, key: key(0xa) }), ans(2, { kind: 'set', slot: 1, was: null, key: key(0xb) })]

  it('one that finds its slot holding something else changes nothing, and uses up its number', () => {
    expect(ownerSlots(list, [none])[0]).toMatchObject({ key: key(0xa), setting: 1 })
    const below2 = basisBelow([none], first, list, 2)!
    expect(changesNothing(below2, list[1].op)).toBe(true)
    expect(changesNothing(below2, { kind: 'set', slot: 2, was: null, key: key(0xb) })).toBe(false)
    expect(basisBelow([none], first, list, 3)).toEqual(below2)
    expect(unchangedText(2, list[1].op, below2.slots[0])).toMatch(
      /^Operation 2 changes nothing: when it applies, slot 1 holds key 0x\w+…\w{4} \(put there by operation 1\), and the operation expects it empty\. Number 2 is used up\.$/,
    )
    expect(unchangedText(3, { kind: 'empty', slot: 2, was: key(0xc) }, null)).toMatch(/^Operation 3 changes nothing: when it applies, slot 2 holds nothing, and the operation expects key 0x\w+…\w{4}\. Number 3 is used up\.$/)
    // the next pairing: number 3, into slot 2, which is empty
    expect(planPairing(list, key(0xc).key, first, [none])).toEqual({ number: 3, slot: 2, was: null, signer: first })
  })

  it('an emptying or a replacement applies only on the key it names', () => {
    expect(ownerSlots([...list, ans(3, { kind: 'empty', slot: 1, was: key(0xb) })], [none])[0]).toMatchObject({ key: key(0xa), setting: 1 })
    expect(ownerSlots([...list, ans(3, { kind: 'empty', slot: 1, was: key(0xa) })], [none])[0]).toMatchObject({ key: null, setting: 3 })
    expect(ownerSlots([...list, ans(3, { kind: 'set', slot: 1, was: key(0xa), key: key(0xc) })], [none])[0]).toMatchObject({ key: key(0xc), setting: 3 })
    // a replacement that names another key: slot 1 keeps 0xa, and a pairing that expects 1 empty finds a slot of its own
    const missed = [...list, ans(3, { kind: 'set', slot: 1, was: key(0xd), key: key(0xc) })]
    expect(ownerSlots(missed, [none])[0]).toMatchObject({ key: key(0xa), setting: 1 })
    expect(planPairing(missed, key(0xe).key, first, [none])).toMatchObject({ number: 4, slot: 2, was: null })
    // replacing slot 1: the plan names the key the walk gives there
    expect(planPairing(missed, key(0xe).key, first, [none], 1)).toEqual({ number: 4, slot: 1, was: key(0xa), signer: first })
  })

  it('the walk to a number: whether it reaches it, and the signer below it', () => {
    expect(walkTo([none], first, list, 2)).toEqual({ reaches: true, below: basisBelow([none], first, list, 2) })
    // nothing answered at 3
    expect(walkTo([none], first, list, 3).reaches).toBe(false)
    // a chain past the number: it reaches, and the owner below isn't known here
    const on2: OwnerState = { exists: true, admin: first, counter: 2, slots: [null, { key: key(0xa), setting: 1 }, null, null] }
    expect(walkTo([on2], first, [], 2)).toEqual({ reaches: true, below: null })
  })
})

describe('what became of a slot’s operation: it changes nothing where its slot holds something else (outcome)', () => {
  const first = key(0xf1)
  const abi = parseAbi(['function setSlot(uint256, address, bytes32, address, bytes32, bytes)'])
  const call = (slot: number, was: number | null, k: number | null) =>
    encodeFunctionData({ abi, functionName: 'setSlot', args: [BigInt(slot), was === null ? Z20 : key(was).verifier, was === null ? Z32 : key(was).key, k === null ? Z20 : key(k).verifier, k === null ? Z32 : key(k).key, '0x12'] })
  // 1 puts 0xa into slot 1; 2 expects slot 1 empty (planned before 1): it changes nothing; 3 takes 0xa out
  const all = [
    { number: 1, call: call(1, null, 0xa) },
    { number: 2, call: call(1, null, 0xb) },
    { number: 3, call: call(1, 0xa, null) },
  ]
  const rec = (number: number, op: OpRecord['op']): OpRecord => ({ owner: OWNER, number, op, request: '', call: '0x12', at: 0 })
  const two = rec(2, { kind: 'set', slot: 1, was: null, key: key(0xb) })
  const one = rec(1, { kind: 'set', slot: 1, was: null, key: key(0xa) })
  const chain = (counter: number, slot1: [number, number] | null): OwnerState => ({ exists: true, admin: first, counter, slots: [null, slot1 && { key: key(slot1[0]), setting: slot1[1] }, null, null] })
  const none: OwnerState = { exists: false, counter: 0, slots: [null, null, null, null] }
  const held0xa = { key: key(0xa), setting: 1 }

  it('a chain past the number, the relayer’s list complete: the walk from number 1 shows what the slot held', () => {
    // the chain alone can't tell: 3 emptied slot 1 since
    const past = chain(3, null)
    expect(outcome(all, past, two, first)).toEqual({ kind: 'unchanged', held: held0xa })
    expect(outcome(all, past, one, first)).toEqual({ kind: 'mine' })
    expect(relayerBelow(all, past, first, 2)?.slots[0]).toEqual(held0xa)
    // a list that doesn't give the chain's owner at its counter is not used
    expect(relayerBelow(all, chain(3, [0xa, 1]), first, 2)).toBeNull()
  })

  it('a chain past the number, the relayer’s list cut: the chain’s slot shows it if an operation below the number set it last, else nothing is said', () => {
    const cut = all.slice(1)
    expect(outcome(cut, chain(2, [0xa, 1]), two, first)).toEqual({ kind: 'unchanged', held: held0xa })
    // put there under its number: it took effect; another key under its number: another operation's
    expect(outcome(cut, chain(2, [0xb, 2]), two, first)).toEqual({ kind: 'mine' })
    expect(outcome(cut, chain(2, [0xc, 2]), two, first)).toEqual({ kind: 'other' })
    // emptied since, and the list has a gap below 2: nothing shows that it changed nothing
    expect(outcome(cut, chain(3, null), two, first)).toEqual({ kind: 'mine' })
  })

  it('a chain below the number: the walk from it over the relayer’s list shows what the slot holds when it applies', () => {
    expect(outcome(all.slice(0, 2), chain(1, [0xa, 1]), two, first)).toEqual({ kind: 'unchanged', held: held0xa })
    expect(outcome(all.slice(0, 2), none, two, first)).toEqual({ kind: 'unchanged', held: held0xa })
    expect(outcome(all.slice(0, 1), none, one, first)).toEqual({ kind: 'mine' })
    // the relayer doesn't hold it yet
    expect(outcome(all.slice(0, 1), chain(1, [0xa, 1]), two, first)).toEqual({ kind: 'open' })
    // another operation under the number
    expect(outcome([...all.slice(0, 1), { number: 2, call: call(2, null, 0xb) }], none, two, first)).toEqual({ kind: 'other' })
  })

  it('over every chain: another operation first, then what shows that it changes nothing', () => {
    expect(outcomeOn(all, [none, chain(3, null)], two, first)).toEqual({ kind: 'unchanged', held: held0xa })
    expect(outcomeOn(null, [chain(1, [0xa, 1])], two, first)).toEqual({ kind: 'open' })
    // without the relayer's list a chain past the number can't tell it from another operation's
    expect(outcomeOn(null, [chain(2, [0xa, 1])], two, first)).toEqual({ kind: 'other', unsure: true })
    expect(outcomeOn(null, [chain(2, [0xb, 2])], two, first)).toEqual({ kind: 'mine' })
  })
})

