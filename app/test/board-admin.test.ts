// The board as AdminOwner's admin device: its message types and status, and the board's answers
// for fixed 12 words read by the same code as the phone's (admin.json). board-frames.test.ts checks
// the frames and payloads against the Python client's vectors (frames.json).

import { readFileSync } from 'node:fs'
import { beforeAll, describe, expect, it } from 'vitest'
import { parseStatus, setupPayload } from '../src/board/client'
import { T } from '../src/board/frame'
import { answers, boardAnswer, readAdminKey } from '../src/lib/admin'
import * as adminWasm from '../src/wasm/admin.js'
import { hexBytes } from './helpers'

const vectors = (name: string) => JSON.parse(readFileSync(new URL(`../../hardware/board-signer/logic/tests/vectors/${name}`, import.meta.url), 'utf8'))
const frames = vectors('frames.json')
const admin = vectors('admin.json')
const b = (h: string) => hexBytes(`0x${h}`)

beforeAll(() => {
  adminWasm.initSync({ module: readFileSync(new URL('../src/wasm/admin_bg.wasm', import.meta.url)) })
})

describe('the admin device’s frames (the firmware’s vectors)', () => {
  it('has the types', () => {
    expect([T.ADMIN_INFO, T.ADMIN_SIGN, T.A_ADMIN_INFO, T.A_ADMIN_SIGNED]).toEqual([0x09, 0x0a, 0x89, 0x8a])
  })

  it('sets up and recovers as an admin device only: the role byte 1', () => {
    const p = setupPayload(new Uint8Array(32))
    expect([p.length, p[32]]).toEqual([33, 1])
    expect(() => setupPayload(new Uint8Array(31))).toThrow()
  })

  it('reads an admin device’s status: level 4, flag bit 2, the adopted owner', () => {
    const p = b(frames.answers.status.payload)
    expect(parseStatus(p)).toMatchObject({ protocol: 4, admin: true, adopted: { number: 77 } })
    // the flags byte follows the level, the version's length and text, the state and busy
    const at = 1 + 1 + p[1] + 2
    p[at] &= ~4
    expect(parseStatus(p).admin).toBe(false)
    // flag bit 3 clear: no adoption, whatever the bytes at the end
    p[at] &= ~8
    expect(parseStatus(p).adopted).toBeNull()
  })
})

describe('the admin device’s answers for fixed 12 words (admin.json)', () => {
  it('gives the admin key and its owner, as the phone’s setup code does', async () => {
    const k = await readAdminKey(b(admin.info))
    expect(k.key.toLowerCase()).toBe(`0x${admin.adminKey}`)
    expect(k.owner.toLowerCase()).toBe(`0x${admin.owner}`)
    expect(k.ownerMatches).toBe(true)
  })

  it('reads each response, and tells one number’s two operations apart', async () => {
    const read = await Promise.all(admin.requests.map((r: any) => boardAnswer(b(r.response))))
    for (const [i, r] of admin.requests.entries()) {
      expect(read[i].read.number).toBe(String(r.number))
      expect(read[i].read.signature.valid).toBe(true)
      expect(read[i].call.owner.toLowerCase()).toBe(`0x${admin.owner}`)
      const op = read[i].read.op
      const asked = { kind: op.kind, slot: op.slot, was: op.was ?? null, key: { verifier: op.verifier, key: op.key } } as any
      expect(answers(read[i].read, `0x${admin.owner}`, r.number, asked)).toBeNull()
    }
    // requests 0 and 1 share number 1: each answer is for its own operation only
    const op0 = read[0].read.op
    expect(read[1].read.number).toBe('1')
    // exact words: the refusal of an answer for another operation
    expect(answers(read[1].read, `0x${admin.owner}`, 1, { kind: op0.kind, slot: op0.slot, was: op0.was ?? null, key: { verifier: op0.verifier, key: op0.key } } as any)).toBe('This answer is for another operation.')
    // a replacement names the key it expects in the slot: asked as expecting it empty, it's another operation
    const repl = read.findIndex((x) => x.read.op.was && !/^(0x)?0*$/.test(x.read.op.was.key))
    expect(repl).toBeGreaterThan(-1)
    const o = read[repl].read.op
    // exact words: as above: a replacement asked as expecting the slot empty
    expect(answers(read[repl].read, `0x${admin.owner}`, admin.requests[repl].number, { kind: o.kind, slot: o.slot, was: null, key: { verifier: o.verifier, key: o.key } } as any)).toBe('This answer is for another operation.')
  })
})
