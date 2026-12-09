// The admin key in this browser (core/ops.ts, memberOps; core-wasm's AdminKey): for the fixed 12
// words of the board's vectors (hardware/board-signer/logic/tests/vectors/admin.json) it gives the
// same setup payload and the same answers as the board and the phone, byte for byte, and the app
// reads them as it reads theirs.

import { readFileSync } from 'node:fs'
import { toHex } from 'viem'
import { beforeAll, describe, expect, it } from 'vitest'
import { memberOps } from '../src/core/ops'
import { boardAnswer, readAdminKey } from '../src/lib/admin'
import * as adminWasm from '../src/wasm/admin.js'
import { hexBytes, wasm } from './helpers'

const admin = JSON.parse(readFileSync(new URL('../../hardware/board-signer/logic/tests/vectors/admin.json', import.meta.url), 'utf8'))
const b = (h: string) => hexBytes(`0x${h}`)
const h = (x: Uint8Array) => toHex(x).slice(2)

beforeAll(() => {
  adminWasm.initSync({ module: readFileSync(new URL('../src/wasm/admin_bg.wasm', import.meta.url)) })
})

function session() {
  const ops = memberOps(wasm)
  return <T>(op: string, args: unknown = {}) => ops[op](args, () => {}) as T
}

describe('the admin key in this browser', () => {
  it('gives the board’s setup payload and answers for the same 12 words', async () => {
    const call = session()
    // typed loosely: capitals, numbering, four-letter abbreviations
    const typed = admin.words
      .split(' ')
      .map((w: string, i: number) => `${i + 1}. ${i % 2 ? w.toUpperCase() : w.slice(0, 4)}`)
      .join('\n')
    call('fromAdminPhrase', { text: typed })
    expect(h(call<Uint8Array>('adminInfo'))).toBe(admin.info)
    const k = await readAdminKey(call<Uint8Array>('adminInfo'))
    expect(k.key.toLowerCase()).toBe(`0x${admin.adminKey}`)
    expect(k.owner.toLowerCase()).toBe(`0x${admin.owner}`)
    for (const r of admin.requests) {
      const answer = call<Uint8Array>('adminSign', { request: b(r.cbor) })
      expect(h(answer)).toBe(r.response)
      const read = await boardAnswer(answer)
      expect(read.read.signature.valid).toBe(true)
      expect(read.call.owner.toLowerCase()).toBe(`0x${admin.owner}`)
    }
  })

  it('keeps the seed of new words, and the seed gives the same key', () => {
    const call = session()
    const words = call<string[]>('newAdminPhrase')
    expect(words).toHaveLength(12)
    expect(call<boolean>('checkWord', { position: 3, answer: words[2] })).toBe(true)
    const info = call<Uint8Array>('adminInfo')
    const seed = call<Uint8Array>('adminSeed')
    expect(seed).toHaveLength(16)

    const again = session()
    again('fromAdminSeed', { seed })
    expect(h(again<Uint8Array>('adminInfo'))).toBe(h(info))
    const fromWords = session()
    fromWords('fromAdminPhrase', { text: words.join(' ') })
    expect(h(fromWords<Uint8Array>('adminInfo'))).toBe(h(info))
  })

  it('refuses what isn’t 12 words, and signs nothing without them', () => {
    const call = session()
    expect(() => call('fromAdminPhrase', { text: 'legal winner thank year' })).toThrow()
    expect(() => call('adminInfo')).toThrow('no 12-word phrase in this session')
    // a 24-word phrase (the earlier setup's) is no admin key
    expect(() => call('fromAdminPhrase', { text: `${'abandon '.repeat(23)}art` })).toThrow()
    expect(() => call('adminSign', { request: b(admin.requests[0].cbor) })).toThrow('no 12-word phrase in this session')
    call('forget')
    expect(() => call('adminSeed')).toThrow()
  })
})
