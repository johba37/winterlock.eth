// Recognising the standard owner (src/lib/standard.ts) against the builds recorded in
// test/vectors/standard-owner.json, with a leanSphincs-f key the core gives and the address of
// Winterlock's build of its verifier (both from the earlier fixture owner-f-core.json, tag
// pre-cleanup-2026-12).

import { type Address, type Hex, getAddress, keccak256 } from 'viem'
import { describe, expect, it } from 'vitest'
import { STANDARD_OWNER_BUILDS, STATELESS_VERIFIERS, standardOwnerOf, statelessVerifierOf, stripMetadata } from '../src/lib/standard'
import { FakeChain, METADATA, STANDARD_VECTORS as V } from './fake'

const KEY: Hex = '0x9c2800e7a865db33e356df53961c0ec0f66a064f6449de048ca8e1eb1aad3ff7'
const VERIFIER = getAddress('0x12237e669217d01ab3257c641c86dadf5a273102')
const ZERO: Address = '0x0000000000000000000000000000000000000000'

/** The code the fake chain deploys for a standard owner. */
function ownerCode(o: { build?: 'winterlock' | 'upstream'; key?: Hex; verifier?: Address; frameModule?: Address }): Hex {
  const chain = new FakeChain()
  const a: Address = '0x00000000000000000000000000000000000057d0'
  chain.standard(a, { build: o.build, key: o.key ?? KEY, verifier: o.verifier ?? VERIFIER, frameModule: o.frameModule, verifierCode: null })
  return chain.get(a).code as Hex
}

describe('the tables', () => {
  it('hold the recorded builds of the standard owner', () => {
    for (const b of STANDARD_OWNER_BUILDS) {
      const r = V.owners[b.build]
      expect(keccak256(r.code)).toBe(r.codeHash)
      expect({ length: (r.code.length - 2) / 2, codeHash: r.codeHash, immutables: r.immutables }).toEqual({ length: b.length, codeHash: b.codeHash, immutables: b.immutables })
      // each immutable's words are zero in the recorded code, and no two overlap
      const all = Object.values(b.immutables).flat().sort((x, y) => x - y)
      for (let i = 1; i < all.length; i++) expect(all[i] - all[i - 1]).toBeGreaterThanOrEqual(32)
      for (const o of all) expect(r.code.slice(2 + 2 * o, 2 + 2 * o + 64)).toBe('0'.repeat(64))
    }
    expect(STANDARD_OWNER_BUILDS.map((b) => b.build)).toEqual(Object.keys(V.owners))
  })

  it('hold the recorded builds of the verifiers', () => {
    expect(STATELESS_VERIFIERS.length).toBe(V.verifiers.length)
    for (const [i, v] of V.verifiers.entries()) {
      expect(keccak256(v.code)).toBe(v.codeHash)
      expect(STATELESS_VERIFIERS[i]).toEqual({ name: v.name, scheme: v.scheme, build: v.build, length: (v.code.length - 2) / 2, codeHash: v.codeHash })
    }
    // every deployment the vectors record names a verifier of its own build's leanSphincs-f
    for (const [build, o] of Object.entries(V.owners) as [string, any][]) {
      for (const d of o.deployed) expect(d.verifier).toMatch(/^0x[0-9a-f]{40}$/)
      expect(V.verifiers.some((v: any) => v.build === build && v.name === 'LeanSphincsFAsm')).toBe(true)
    }
  })
})

describe('standardOwnerOf', () => {
  it('reads the key, the verifier and the frame module of either build', () => {
    for (const build of ['winterlock', 'upstream'] as const) {
      expect(standardOwnerOf(ownerCode({ build }))).toEqual({ build, key: KEY.toLowerCase(), verifier: VERIFIER, frameModule: ZERO })
      const module = getAddress('0x00000000000000000000000000000000000000aa')
      expect(standardOwnerOf(ownerCode({ build, frameModule: module }))?.frameModule).toBe(module)
    }
  })

  it('refuses code without metadata, a byte off, mismatched copies of an immutable and a non-canonical key', () => {
    const code = ownerCode({})
    expect(stripMetadata(code)).not.toBeNull()
    expect(standardOwnerOf(`0x${stripMetadata(code)}`)).toBeNull()
    // a byte off in the code proper (offset 0)
    expect(standardOwnerOf(`0x${code.slice(2, 4) === '60' ? '61' : '60'}${code.slice(4)}` as Hex)).toBeNull()
    // the second copy of pkSeed differs from the first
    const [, second] = V.owners.winterlock.immutables.pkSeed as number[]
    const at = 2 + 2 * second
    expect(standardOwnerOf(`${code.slice(0, at)}ff${code.slice(at + 2)}` as Hex)).toBeNull()
    // the low half of pkSeed set in every copy: the constructor refuses that key, so no deployment has it
    let low = code
    for (const o of V.owners.winterlock.immutables.pkSeed as number[]) {
      const end = 2 + 2 * o + 64
      low = `${low.slice(0, end - 2)}01${low.slice(end)}` as Hex
    }
    expect(standardOwnerOf(low)).toBeNull()
    expect(standardOwnerOf('0x')).toBeNull()
    expect(standardOwnerOf(`0x${METADATA}`)).toBeNull()
  })
})

describe('statelessVerifierOf', () => {
  it('knows each recorded verifier build, with any metadata, and nothing a byte off', () => {
    for (const v of V.verifiers) {
      expect(statelessVerifierOf(`${v.code}${METADATA}` as Hex)).toMatchObject({ name: v.name, build: v.build, scheme: v.scheme })
      expect(statelessVerifierOf(v.code)).toBeNull()
      expect(statelessVerifierOf(`${v.code.slice(0, -2)}${v.code.endsWith('00') ? '01' : '00'}${METADATA}` as Hex)).toBeNull()
    }
  })
})
