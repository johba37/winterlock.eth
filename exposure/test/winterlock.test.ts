// The port of member_key_of against the core's own vectors (core/tests/vectors/owner.json, made
// by the Python signer, which the Rust core is tested against too), for owner v3 with leanSphincs
// keys; v3 with leanSphincs-f keys against the core's fixture that the contracts check
// (contracts/test/fixtures/owner-f-core.json); v2 against the core's vectors before the owners moved
// (test/vectors/owner-v2.json); v1 from the creation code the signer pinned for it.

import { readFileSync } from 'node:fs'
import { type Address, type Hex, concat, encodeAbiParameters, getAddress, getContractAddress, keccak256, toHex } from 'viem'
import { describe, expect, it } from 'vitest'
import { WINTERLOCK_FACTORY, WINTERLOCK_IMPLEMENTATION, WINTERLOCK_VERSIONS, memberKeyOf, ownerAddress, proxyInitCode, proxyRuntime, winterlockOwnerOf } from '../src/lib/winterlock'

const vectors = JSON.parse(readFileSync(new URL('../../core/tests/vectors/owner.json', import.meta.url), 'utf8'))
const fx = JSON.parse(readFileSync(new URL('../../contracts/test/fixtures/owner-f-core.json', import.meta.url), 'utf8'))
const v2 = JSON.parse(readFileSync(new URL('vectors/owner-v2.json', import.meta.url), 'utf8'))
const v1 = JSON.parse(readFileSync(new URL('vectors/owner-v1.json', import.meta.url), 'utf8'))
const [V3, V3F, V2, V1] = WINTERLOCK_VERSIONS
const PROXY = '0x4e59b44847b379578588920cA78FbF26c0B4956C'

describe('Winterlock owner v3, leanSphincs keys', () => {
  it('pins the same contracts as the core', () => {
    expect(V3).toEqual({ version: 3, keyType: 'leanSphincs', implementation: WINTERLOCK_IMPLEMENTATION, factory: WINTERLOCK_FACTORY })
    expect(vectors.pinned.implementation).toBe(WINTERLOCK_IMPLEMENTATION)
    expect(vectors.pinned.factory).toBe(WINTERLOCK_FACTORY)
  })

  it('derives the owner addresses, init code and runtime code', () => {
    expect(vectors.addresses.length).toBeGreaterThan(0)
    for (const c of vectors.addresses as { key: Hex; owner: Address; init_code: Hex; runtime: Hex }[]) {
      expect(ownerAddress(c.key)).toBe(c.owner)
      expect(proxyInitCode(WINTERLOCK_IMPLEMENTATION, c.key)).toBe(c.init_code.toLowerCase())
      expect(proxyRuntime(WINTERLOCK_IMPLEMENTATION, c.key)).toBe(c.runtime.toLowerCase())
    }
  })

  it('member_key_of', () => {
    for (const c of vectors.member_key_of as { address: Address; code: Hex; key: Hex | null }[]) {
      expect(memberKeyOf(c.address, c.code)).toBe(c.key === null ? null : c.key.toLowerCase())
    }
  })

  it('refuses a key with a zero half, and other code', () => {
    const zero = `0x${'00'.repeat(16)}${'11'.repeat(16)}` as Hex
    expect(() => ownerAddress(zero)).toThrow()
    const code = proxyRuntime(WINTERLOCK_IMPLEMENTATION, zero)
    expect(memberKeyOf('0x0000000000000000000000000000000000000001', code)).toBeNull()
    expect(memberKeyOf('0x0000000000000000000000000000000000000001', '0x')).toBeNull()
  })

  it('ignores the case of the address and the code', () => {
    const c = vectors.member_key_of[0] as { address: Address; code: Hex }
    expect(memberKeyOf(c.address.toLowerCase() as Address, c.code.toUpperCase().replace('0X', '0x') as Hex)).not.toBeNull()
  })
})

describe('Winterlock owner v3, leanSphincs-f keys', () => {
  it('pins the contracts and the owner address the core and the contracts agree on', () => {
    expect(V3F).toEqual({ version: 3, keyType: 'leanSphincs-f', implementation: getAddress(fx.implementation), factory: getAddress(fx.factory) })
    expect(ownerAddress(fx.key, V3F)).toBe(getAddress(fx.owner))
    expect(winterlockOwnerOf(getAddress(fx.owner), proxyRuntime(V3F.implementation, fx.key))).toEqual({ version: 3, keyType: 'leanSphincs-f', memberKey: fx.key })
    // member_key_of is the leanSphincs implementation's alone
    expect(memberKeyOf(getAddress(fx.owner), proxyRuntime(V3F.implementation, fx.key))).toBeNull()
  })
})

describe('Winterlock owner v2', () => {
  it('its pins, owner addresses and member_key_of cases from before the owners moved', () => {
    expect(V2).toEqual({ version: 2, keyType: 'leanSphincs', implementation: v2.pinned.implementation, factory: v2.pinned.factory })
    for (const c of v2.addresses as { key: Hex; owner: Address; runtime: Hex }[]) {
      expect(ownerAddress(c.key, V2)).toBe(c.owner)
      expect(proxyRuntime(V2.implementation, c.key)).toBe(c.runtime.toLowerCase())
      expect(winterlockOwnerOf(c.owner, c.runtime.toLowerCase() as Hex)).toEqual({ version: 2, keyType: 'leanSphincs', memberKey: c.key.toLowerCase() })
    }
    for (const c of v2.member_key_of as { address: Address; code: Hex; key: Hex | null }[]) {
      expect(winterlockOwnerOf(c.address, c.code)?.memberKey ?? null).toBe(c.key === null ? null : c.key.toLowerCase())
      expect(memberKeyOf(c.address, c.code)).toBeNull()
    }
  })
})

describe('Winterlock owner v1', () => {
  it('its implementation and factory derive from the creation code the signer pinned for v1', () => {
    for (const c of [v1.WinterlockOwner, v1.WinterlockOwnerFactory]) expect(keccak256(c.creation_code)).toBe(c.creation_code_hash)
    // the same parameter set and stateless verifier as v2 and v3
    expect(v1.params).toBe(vectors.pinned.params)
    expect(v1.verifier).toBe(vectors.pinned.verifier)
    const implementation = getContractAddress({
      opcode: 'CREATE2',
      from: PROXY,
      salt: keccak256(toHex(v1.implementation_salt_preimage)),
      bytecodeHash: keccak256(concat([v1.WinterlockOwner.creation_code, encodeAbiParameters([{ type: 'uint256' }, { type: 'address' }], [BigInt(v1.params), v1.verifier])])),
    })
    const factory = getContractAddress({
      opcode: 'CREATE2',
      from: PROXY,
      salt: keccak256(toHex(v1.factory_salt_preimage)),
      bytecodeHash: keccak256(concat([v1.WinterlockOwnerFactory.creation_code, encodeAbiParameters([{ type: 'address' }], [implementation])])),
    })
    expect({ implementation, factory }).toEqual({ implementation: v1.recorded.implementation, factory: v1.recorded.factory })
    expect(V1).toEqual({ version: 1, keyType: 'leanSphincs', implementation, factory })
  })

  it('recognises the owners docs/decisions.md records, at their addresses', () => {
    for (const o of v1.recorded.owners as { address: Address; key: Hex }[]) {
      expect(ownerAddress(o.key, V1)).toBe(o.address)
      const code = proxyRuntime(V1.implementation, o.key)
      expect(winterlockOwnerOf(o.address, code)).toEqual({ version: 1, keyType: 'leanSphincs', memberKey: o.key })
      expect(memberKeyOf(o.address, code)).toBeNull()
    }
  })
})

describe('the versions', () => {
  it("are apart: one version's code at another's address is nothing", () => {
    const key = v1.recorded.owners[0].key as Hex
    for (const a of WINTERLOCK_VERSIONS) {
      for (const b of WINTERLOCK_VERSIONS) {
        const got = winterlockOwnerOf(ownerAddress(key, a), proxyRuntime(b.implementation, key))
        expect(got).toEqual(a === b ? { version: a.version, keyType: a.keyType, memberKey: key } : null)
      }
    }
    // a byte off, or another implementation, is nothing
    const code = proxyRuntime(V1.implementation, key)
    expect(winterlockOwnerOf(ownerAddress(key, V1), `${code.slice(0, -2)}00` as Hex)).toBeNull()
    expect(winterlockOwnerOf(ownerAddress(key, V1), proxyRuntime('0x0000000000000000000000000000000000000001', key))).toBeNull()
  })
})
