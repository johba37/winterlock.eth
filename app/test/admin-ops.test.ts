// The owner's list of admin operations (db.ts, `putOp`): a number is one operation's, whatever
// overlaps. formal/keylog/Keylog/Admin.lean models it: `ops_safe`, and `opsBefore_unsafe` for the
// store before 2026-12-09, which read the number in one transaction and wrote it in another.

import { IDBFactory } from 'fake-indexeddb'
import { describe, expect, it } from 'vitest'
import { type Hex, type OpRecord, openDb, ops, putOp } from '../src/lib/db'

const key = (n: number) => ({ verifier: '0x00000000000000000000000000000000000000f1' as Hex, key: `0x${n.toString(16).padStart(64, '0')}` as Hex })
const set = (number: number, k: number): OpRecord => ({ number, op: { kind: 'set', slot: 1, key: key(k) }, request: `request ${number} ${k}`, at: 0 })

describe('the list of admin operations', () => {
  it('two tabs that ask for one number at once: one gets it, the other is refused', async () => {
    const db = await openDb(new IDBFactory())
    const [a, b] = await Promise.allSettled([putOp(db, set(1, 0xa)), putOp(db, set(1, 0xb))])
    expect([a.status, b.status].sort()).toEqual(['fulfilled', 'rejected'])
    const refused = (a.status === 'rejected' ? a : b) as PromiseRejectedResult
    expect(String(refused.reason)).toMatch(/operation 1 is already another operation/)
    const list = await ops(db)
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
    expect((await ops(db)).map((r) => r.op)).toEqual(through.sort((x, y) => x.number - y.number).map((r) => r.op))
  })

  it('the same operation again, and its answer later, are taken', async () => {
    const db = await openDb(new IDBFactory())
    await Promise.all([putOp(db, set(1, 0xa)), putOp(db, set(1, 0xa))])
    await putOp(db, { ...set(1, 0xa), signer: key(0xc), call: '0x1234' })
    const list = await ops(db)
    expect(list).toHaveLength(1)
    expect(list[0].call).toBe('0x1234')
    // a tab that read the list before the answer came doesn't drop it
    await putOp(db, set(1, 0xa))
    expect((await ops(db))[0].call).toBe('0x1234')
    await expect(putOp(db, set(1, 0xb))).rejects.toThrow(/already another operation/)
  })
})
