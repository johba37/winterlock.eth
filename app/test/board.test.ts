// The virtual board (the board's own logic in WebAssembly) under Node, through the app's board
// client, as AdminOwner's admin device in whole flows: setup with 12 words, its key read, an
// operation confirmed on the board and signed, another under the same number refused, a restart and
// unlock, a cancel, a busy board, an erase and a recovery. Every answer is read and checked by the
// admin crate (admin_bg.wasm), as the app checks a phone's.

import { readFileSync } from 'node:fs'
import { type Hex, getAddress } from 'viem'
import { beforeAll, describe, expect, it } from 'vitest'
import { BoardClient, CODE } from '../src/board/client'
import { T, encode } from '../src/board/frame'
import { MemorySectors } from '../src/board/runner'
import { answers, boardAnswer, readAdminKey, requestCbor, requestText } from '../src/lib/admin'
import type { OpRecord } from '../src/lib/db'
import * as adminWasm from '../src/wasm/admin.js'
import { DirectBoard, confirmOnBoard, pinKeys, setupOnBoard, typeWord, unlockOnBoard } from './board-helpers'

beforeAll(() => {
  adminWasm.initSync({ module: readFileSync(new URL('../src/wasm/admin_bg.wasm', import.meta.url)) })
})

async function connected(store = new MemorySectors()) {
  const t = new DirectBoard(store)
  const c = new BoardClient(t)
  const booted: string[] = []
  c.onBooted((s) => booted.push(s.state))
  await c.connect()
  return { t, c, booted }
}

/** Slot `slot` gets the key `key` (32 times that byte), under the LeanSphincsFVerifier. */
const setOp = (slot: number, key: number): OpRecord['op'] => ({
  kind: 'set',
  slot,
  was: null,
  key: { verifier: getAddress(adminWasm.verifierF()), key: `0x${key.toString(16).padStart(2, '0').repeat(32)}` as Hex },
})

const cbor = async (owner: Hex, number: number, op: OpRecord['op']) => requestCbor(await requestText(owner, number, op))

describe('the virtual board as an admin device, through the board client', () => {
  it('runs the whole flow, checked by the admin crate', async () => {
    const store = new MemorySectors()
    const { t, c, booted } = await connected(store)
    expect(booted).toEqual(['blank'])
    const s0 = await c.status()
    expect([s0.state, s0.testHooks, s0.version, s0.storageSize, s0.protocol, s0.adopted]).toEqual(['blank', false, '0.4.0 virtual', 0x2f0000, 5, null])

    // --- setup: 12 words on the board, three asked back, a PIN twice ---
    const pending = c.setup(crypto.getRandomValues(new Uint8Array(32)))
    const words = await setupOnBoard(t)
    expect(words).toHaveLength(12)
    const id = await pending
    expect(id.recovered).toBe(false)
    await expect(c.setup(new Uint8Array(32))).rejects.toMatchObject({ code: CODE.ALREADY_SET_UP })
    await t.until('Owner address')
    await t.press('RR')
    expect(t.lines()[1]).toBe('Admin device.')

    // --- its key, as the phone's setup code gives it ---
    const s1 = await c.status()
    expect([s1.state, s1.admin, s1.key, s1.owner, s1.statelessSignatures]).toEqual(['unlocked', true, id.key, id.owner, 0])
    const info = await c.adminInfo()
    const key = await readAdminKey(info)
    expect([key.key.toLowerCase(), getAddress(key.owner), key.ownerMatches]).toEqual([id.key, id.owner, true])

    // --- an operation, confirmed on the board ---
    const op1 = setOp(1, 0x11)
    const p1 = c.adminSign(await cbor(id.owner, 1, op1))
    // what the slot must hold now, then the key it gets
    expect(await confirmOnBoard(t)).toEqual(['Admin operation [1/4]', 'Slot 1: empty now [2/4]', 'Slot 1: new key [3/4]', 'Sign it? [4/4]'])
    const r1 = await p1
    const a1 = await boardAnswer(r1)
    expect(a1.read.signature.valid).toBe(true)
    expect(answers(a1.read, id.owner, 1, op1)).toBeNull()
    expect(getAddress(a1.call.owner)).toBe(id.owner)
    await t.until('Signed')
    await t.press('R')

    // --- another operation under number 1: refused before any page ---
    await expect(c.adminSign(await cbor(id.owner, 1, setOp(1, 0x22)))).rejects.toMatchObject({
      code: CODE.REFUSED,
      text: 'this number is already used for a different operation',
    })
    await t.until('Refused')
    await t.press('R')
    // another owner's request: refused
    await expect(c.adminSign(await cbor(getAddress(`0x${'ab'.repeat(20)}`), 2, op1))).rejects.toMatchObject({ code: CODE.REFUSED })
    await t.until('Refused')
    await t.press('R')

    // --- the number's record was stored before the answer left: a board restarted from a copy knows it ---
    const copy = new MemorySectors()
    copy.sectors = new Map(store.sectors)
    const other = await connected(copy)
    await unlockOnBoard(other.t)
    expect((await other.c.status()).statelessSignatures).toBe(1)
    await other.c.close()

    // --- a restart: locked; ADMIN_INFO is public, an operation waits for the PIN ---
    await t.restart()
    expect(booted).toEqual(['blank', 'locked'])
    expect(await c.adminInfo()).toEqual(info)
    await expect(c.adminSign(await cbor(id.owner, 1, op1))).rejects.toMatchObject({ code: CODE.LOCKED })
    await unlockOnBoard(t)
    // the same operation again: the same bytes
    const again = c.adminSign(await cbor(id.owner, 1, op1))
    await confirmOnBoard(t)
    expect(await again).toEqual(r1)
    await t.until('Signed')
    await t.press('R')

    // --- a reject on the board, a cancel from the app, a busy board ---
    const op2 = setOp(2, 0x33)
    const rejected = c.adminSign(await cbor(id.owner, 2, op2))
    await t.until('Admin operation')
    await t.press('L')
    await expect(rejected).rejects.toMatchObject({ code: CODE.REJECTED })
    await t.until('Rejected')
    await t.press('R')
    const ac = new AbortController()
    const cancelled = c.adminSign(await cbor(id.owner, 2, op2), { signal: ac.signal })
    await t.until('Admin operation')
    await expect(c.adminSign(await cbor(id.owner, 3, op2))).rejects.toMatchObject({ code: CODE.BUSY })
    ac.abort()
    await expect(cancelled).rejects.toMatchObject({ code: CODE.CANCELLED })
    // number 2 is still free
    const p2 = c.adminSign(await cbor(id.owner, 2, op2))
    await confirmOnBoard(t)
    expect(answers((await boardAnswer(await p2)).read, id.owner, 2, op2)).toBeNull()
    await t.until('Signed')
    await t.press('R')
    expect((await c.status()).statelessSignatures).toBe(2)

    // --- a member's board's requests (up to firmware 0.2.0) are unknown; a bad version is skipped ---
    for (const type of [0x04, 0x05, 0x06, 0x07]) await expect(c.request(type, new Uint8Array(), 0x80 | type, { timeoutMs: 2000 })).rejects.toMatchObject({ code: 1 })
    const bad = encode(T.STATUS, 999)
    bad[4] = 2 // the version byte: its header CRC no longer matches, so the board skips it
    await t.write(bad)
    expect((await c.status()).state).toBe('unlocked')

    // --- erase from the menu, then recover from the 12 words ---
    await t.press('R') // home -> menu: Owner address
    await t.press('R') // Erase this board
    await t.press('B')
    expect(t.title()).toBe('Erase board?')
    await t.press('B')
    expect(t.title()).toBe('Erased')
    await t.press('R')
    expect((await c.status()).state).toBe('blank')
    const r = c.recover()
    await t.until('Recover')
    await t.press('R')
    for (const w of words) await typeWord(t, w)
    expect(t.title()).toBe('Choose a PIN')
    await t.press('R' + pinKeys([1, 2, 3, 4]) + pinKeys([1, 2, 3, 4]))
    const rid = await r
    expect([rid.key, rid.owner, rid.recovered]).toEqual([id.key, id.owner, true])
    await t.until('Owner address')
    await t.press('RR')
    const s2 = await c.status()
    expect([s2.recovered, s2.statelessSignatures]).toEqual([true, 0])
    // its list starts empty: number 1 signs again, with the same bytes as before the erase
    const p3 = c.adminSign(await cbor(id.owner, 1, op1))
    await confirmOnBoard(t)
    expect(await p3).toEqual(r1)
    await c.close()
  })
})
