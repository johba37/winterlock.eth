// The board as admin device when the browser replaces an unanswered operation under its number
// (db.ts, putOp): the board signed the first one (its log holds the number) and the answer never
// reached the list, a crash say. It refuses the second (NUMBER_USED), and the app asks it again for
// the first, which this browser kept as replaced (lib/admin.ts, earlierOps): the same bytes.
//
//   npx --no-install vitest run test/board-gap.test.ts

import { readFileSync } from 'node:fs'
import { IDBFactory } from 'fake-indexeddb'
import { getAddress } from 'viem'
import { beforeAll, describe, expect, it } from 'vitest'
import { BoardClient, numberUsed } from '../src/board/client'
import { MemorySectors } from '../src/board/runner'
import { answers, boardAnswer, earlierOps, requestCbor, requestText } from '../src/lib/admin'
import { type Hex, type OpRecord, openDb, ops, putOp } from '../src/lib/db'
import * as adminWasm from '../src/wasm/admin.js'
import { DirectBoard, confirmOnBoard, setupOnBoard } from './board-helpers'

beforeAll(() => {
  adminWasm.initSync({ module: readFileSync(new URL('../src/wasm/admin_bg.wasm', import.meta.url)) })
})

describe('a board and a replaced operation under one number', () => {
  it('refuses the replacement, and signs the earlier one again with the same bytes', async () => {
    const t = new DirectBoard(new MemorySectors())
    const c = new BoardClient(t)
    await c.connect()
    const pending = c.setup(crypto.getRandomValues(new Uint8Array(32)))
    await setupOnBoard(t)
    const id = await pending
    await t.until('Owner address')
    await t.press('RR')
    const owner = getAddress(id.owner) as Hex
    const verifier = getAddress(adminWasm.verifierF()) as Hex
    const record = async (op: OpRecord['op']): Promise<OpRecord> => ({ owner: owner.toLowerCase(), number: 1, op, request: await requestText(owner, 1, op), at: 0 })

    // operation 1 kept, then signed on the board; its answer never reaches the list
    const db = await openDb(new IDBFactory())
    const first = await record({ kind: 'set', slot: 1, was: null, key: { verifier, key: `0x${'44'.repeat(32)}` } })
    await putOp(db, first)
    const asked = c.adminSign(await requestCbor(first.request))
    await confirmOnBoard(t)
    const lost = await asked
    await t.until('Signed')
    await t.press('R')

    // another operation planned under 1 replaces it in the list; the board refuses it
    await putOp(db, await record({ kind: 'set', slot: 1, was: null, key: { verifier, key: `0x${'55'.repeat(32)}` } }))
    const [now] = await ops(db, owner)
    const refused = await c.adminSign(await requestCbor(now.request)).catch((e) => e)
    expect(numberUsed(refused)).toBe(true)
    await t.until('Refused')
    await t.press('R')

    // the earlier one, as the list kept it: the board signs it again, the same bytes
    const [earlier] = earlierOps(now)
    expect([earlier.number, earlier.op, earlier.request]).toEqual([1, first.op, first.request])
    const again = c.adminSign(await requestCbor(earlier.request))
    await confirmOnBoard(t)
    const bytes = await again
    expect(Buffer.from(bytes).toString('hex')).toBe(Buffer.from(lost).toString('hex'))
    await t.until('Signed')
    await t.press('R')

    // checked as any answer, and kept: the number answered, the replacement gone
    const got = await boardAnswer(bytes)
    expect(answers(got.read, owner, 1, earlier.op)).toBeNull()
    await putOp(db, { ...earlier, signer: got.call.signer, call: got.call.call })
    const kept = await ops(db, owner)
    expect(kept.map((r) => [r.number, r.op, !!r.call, r.replaced])).toEqual([[1, first.op, true, undefined]])
    await c.close()
  }, 300_000)
})
