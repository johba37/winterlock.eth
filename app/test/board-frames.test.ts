// The board link's frames and payloads against the Python client's known answers
// (hardware/board-signer/tools/frame_vectors.py writes them from board_client.py).

import { readFileSync } from 'node:fs'
import { getAddress, toHex } from 'viem'
import { describe, expect, it } from 'vitest'
import { abandonPayload, adminSignPayload, finishPayload, newWordsPayload, parseError, parseIdentity, parseSized, parseStatus, setupPayload } from '../src/board/client'
import { Deframer, crc16, crc32, encode } from '../src/board/frame'
import { hexBytes } from './helpers'

const v = JSON.parse(readFileSync(new URL('../../hardware/board-signer/logic/tests/vectors/frames.json', import.meta.url), 'utf8'))
const b = (h: string) => hexBytes(`0x${h}`)
const h = (x: Uint8Array) => toHex(x).slice(2)

describe('board frames (the Python client’s vectors)', () => {
  it('CRC-16/CCITT-FALSE and CRC-32', () => {
    for (const c of v.crc) {
      expect(crc16(b(c.data))).toBe(c.crc16)
      expect(crc32(b(c.data))).toBe(c.crc32)
    }
  })

  it('encodes every frame as the Python client does, and reads it back', () => {
    for (const f of v.frames) {
      const enc = encode(f.type, f.id, b(f.payload))
      expect(h(enc)).toBe(f.frame)
      const d = new Deframer()
      d.push(enc)
      const got = d.next()!
      expect([got.type, got.id, h(got.payload)]).toEqual([f.type, f.id, f.payload])
      expect(d.next()).toBeNull()
      expect(d.held()).toBe(0)
    }
    expect(() => encode(1, 1, new Uint8Array(16 * 1024 + 1))).toThrow(/too long/)
  })

  it('builds the request payloads the Python client builds', () => {
    const made: Record<string, (a: any) => Uint8Array> = {
      setup: (a) => setupPayload(b(a.appRandom)),
      recover: () => Uint8Array.of(1),
      adminInfo: () => new Uint8Array(),
      adminSign: (a) => adminSignPayload(b(a.cbor)),
      adminNewKey: (a) => adminSignPayload(b(a.cbor)),
    }
    expect(v.requests.map((r: any) => r.name).sort()).toEqual(Object.keys(made).sort())
    for (const r of v.requests) {
      const payload = made[r.name](r.args)
      expect(h(payload), r.name).toBe(r.payload)
      expect(h(encode(r.type, r.id, payload)), r.name).toBe(r.frame)
    }
  })

  it('parses the answers as the Python client does', () => {
    const a = v.answers
    const s = parseStatus(b(a.status.payload))
    const ps = a.status.parsed
    expect({ ...s, key: s.key?.slice(2), owner: s.owner?.slice(2).toLowerCase() }).toEqual({
      protocol: ps.protocol,
      version: ps.version,
      state: ps.state === 'ready' ? 'unlocked' : ps.state,
      busy: ps.busy,
      testHooks: ps.test_hooks,
      recovered: ps.recovered,
      admin: ps.admin,
      key: ps.key,
      owner: ps.owner,
      storageUsed: ps.storage_used,
      storageSize: ps.storage_size,
      statelessSignatures: ps.stateless_signatures,
      adopted: ps.adopted ? { owner: getAddress(`0x${ps.adopted_owner}`), number: ps.adopted_number } : null,
      moving: ps.moving ? { number: ps.moving_number, key: `0x${ps.moving_key}`, reset: ps.moving_reset } : null,
    })
    expect(s.adopted).not.toBeNull()
    const id = parseIdentity(b(a.identity.payload))
    expect([id.key.slice(2), id.owner.slice(2).toLowerCase(), id.recovered]).toEqual([a.identity.parsed.key, a.identity.parsed.owner, a.identity.parsed.recovered])
    expect(parseError(b(a.error.payload))).toEqual({ code: a.error.code, text: a.error.text })
    for (const k of ['adminInfo', 'adminSigned']) expect(h(parseSized(b(a[k].payload))), k).toBe(a[k].cbor)
    expect(() => parseSized(Uint8Array.of(0, 3, 1, 2))).toThrow()
  })

  it('the move to new words (level 6): its requests and STATUS as the Python client has them', () => {
    const m = v.move
    const made: Record<string, (a: any) => Uint8Array> = {
      adminNewWords: (a) => newWordsPayload(b(a.cbor), b(a.appRandom)),
      adminFinish: (a) => finishPayload(a.number, `0x${a.key}`),
      adminAbandon: (a) => abandonPayload(a.number),
    }
    expect(m.requests.map((r: any) => r.name).sort()).toEqual(Object.keys(made).sort())
    for (const r of m.requests) {
      const payload = made[r.name](r.args)
      expect(h(payload), r.name).toBe(r.payload)
      expect(h(encode(r.type, r.id, payload)), r.name).toBe(r.frame)
    }
    const s = parseStatus(b(m.status.payload))
    const ps = m.status.parsed
    expect([s.protocol, s.moving]).toEqual([6, { number: ps.moving_number, key: `0x${ps.moving_key}`, reset: ps.moving_reset }])
    expect(s.adopted).toEqual({ owner: getAddress(`0x${ps.adopted_owner}`), number: ps.adopted_number })
    // zeros and the flag clear: nothing pending
    expect(parseStatus(b(m.statusNone.payload)).moving).toBeNull()
  })

  it('finds the frames in a noisy stream, in pieces, as the Python reader does', () => {
    const s = v.stream
    const bytes = b(s.bytes)
    const d = new Deframer()
    const got: { type: number; id: number; payload: string }[] = []
    let last = 0
    for (const c of [...s.chunks, bytes.length]) {
      d.push(bytes.subarray(last, c))
      last = c
      let f
      while ((f = d.next())) got.push({ type: f.type, id: f.id, payload: h(f.payload) })
    }
    expect(got).toEqual(s.frames)
    expect(d.skipped).toBe(s.noise.length / 2)
    expect(d.held()).toBe(s.held)
    expect(d.noise.startsWith('ets Jun  8 2016')).toBe(true)
  })

  it('gives up a frame that stopped, and finds the next', () => {
    const a = encode(0x88, 7)
    const d = new Deframer()
    d.push(a.subarray(0, 13))
    expect(d.next()).toBeNull()
    d.stalled()
    d.push(a)
    expect(d.next()?.id).toBe(7)
    // one byte at a time
    const e = new Deframer()
    const frames = []
    for (const x of encode(0x81, 300, Uint8Array.from({ length: 70 }, (_, i) => i))) {
      e.push(Uint8Array.of(x))
      const f = e.next()
      if (f) frames.push(f)
    }
    expect(frames.map((f) => [f.type, f.id, f.payload.length])).toEqual([[0x81, 300, 70]])
  })
})
