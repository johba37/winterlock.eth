// The board as AdminOwner's admin device (firmware 0.2.0): the app's frames against the firmware's
// vectors (hardware/board-signer/logic/tests/vectors/frames.json, its admin section), and the
// board's answers for fixed 12 words read by the same code as the phone's (admin.json).

import { readFileSync } from 'node:fs'
import { toHex } from 'viem'
import { beforeAll, describe, expect, it } from 'vitest'
import { adminSignPayload, parseSized, parseStatus, setupPayload } from '../src/board/client'
import { T, encode } from '../src/board/frame'
import { answers, boardAnswer, readAdminKey } from '../src/lib/admin'
import * as adminWasm from '../src/wasm/admin.js'
import { hexBytes } from './helpers'

const vectors = (name: string) => JSON.parse(readFileSync(new URL(`../../hardware/board-signer/logic/tests/vectors/${name}`, import.meta.url), 'utf8'))
const frames = vectors('frames.json')
const admin = vectors('admin.json')
const b = (h: string) => hexBytes(`0x${h}`)
const h = (x: Uint8Array) => toHex(x).slice(2)

beforeAll(() => {
  adminWasm.initSync({ module: readFileSync(new URL('../src/wasm/admin_bg.wasm', import.meta.url)) })
})

describe('the admin device’s frames (the firmware’s vectors)', () => {
  it('has the types', () => {
    expect([T.ADMIN_INFO, T.ADMIN_SIGN, T.A_ADMIN_INFO, T.A_ADMIN_SIGNED]).toEqual([0x09, 0x0a, 0x89, 0x8a])
  })

  it('makes each request’s payload and frame', () => {
    const made: Record<string, (a: any) => Uint8Array> = {
      setup: (a) => setupPayload(b(a.appRandom), a.role === 1 ? 'admin' : 'member'),
      recover: (a) => (a.role === 1 ? Uint8Array.of(1) : new Uint8Array()),
      adminInfo: () => new Uint8Array(),
      adminSign: (a) => adminSignPayload(b(a.cbor)),
    }
    expect(frames.admin.requests.map((r: any) => r.name).sort()).toEqual(Object.keys(made).sort())
    for (const r of frames.admin.requests) {
      const payload = made[r.name](r.args)
      expect(h(payload), r.name).toBe(r.payload)
      expect(h(encode(r.type, r.id, payload)), r.name).toBe(r.frame)
    }
    // a member's setup is the randomness alone, as before 0.2.0
    expect(setupPayload(new Uint8Array(32))).toHaveLength(32)
  })

  it('reads the answers’ CBOR', () => {
    for (const k of ['adminInfo', 'adminSigned']) {
      const a = frames.admin.answers[k]
      if (a.cbor) expect(h(parseSized(b(a.payload))), k).toBe(a.cbor)
      else expect(parseSized(b(a.payload)).length + 2, k).toBe(b(a.payload).length)
    }
    expect(() => parseSized(Uint8Array.of(0, 3, 1, 2))).toThrow()
  })

  it('reads an admin device’s status: level 2, flag bit 2', () => {
    const s = frames.answers.status ? parseStatus(b(frames.answers.status.payload)) : null
    if (s) expect(s.admin).toBe(false)
    const p = b(frames.answers.status.payload)
    // the flags byte follows the level, the version's length and text, the state and busy
    const at = 1 + 1 + p[1] + 2
    p[0] = 2
    p[at] |= 4
    expect(parseStatus(p)).toMatchObject({ protocol: 2, admin: true })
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
      const asked = { kind: op.kind, slot: op.slot, key: { verifier: op.verifier, key: op.key } } as any
      expect(answers(read[i].read, `0x${admin.owner}`, r.number, asked)).toBeNull()
    }
    // requests 0 and 1 share number 1: each answer is for its own operation only
    const op0 = read[0].read.op
    expect(read[1].read.number).toBe('1')
    expect(answers(read[1].read, `0x${admin.owner}`, 1, { kind: op0.kind, slot: op0.slot, key: { verifier: op0.verifier, key: op0.key } } as any)).toBe('This answer is for another operation.')
  })
})
