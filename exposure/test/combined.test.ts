// The combined owner: the port of first_main_key_of against the core's fixture that the contracts
// check (contracts/test/fixtures/combined-core.json), the known adapter's address derived from the
// creation code the signer pins, and the check reading an owner's main key and devices.

import { readFileSync } from 'node:fs'
import { type Hex, concat, encodeAbiParameters, getAddress, getContractAddress, keccak256, toHex } from 'viem'
import { beforeEach, describe, expect, it } from 'vitest'
import { COMBINED_BUILDS, COMBINED_FACTORY, COMBINED_IMPLEMENTATION, COMBINED_VERIFIERS, combinedOwnerAddress, combinedOwnerOf, combinedRuntime } from '../src/lib/combined'
import { ownerEvidence } from '../src/lib/explain'
import { safeFindings } from '../src/lib/findings'
import { checkSafe } from '../src/lib/read'
import type { OwnerFacts, SafeReport } from '../src/lib/types'
import { proxyRuntime } from '../src/lib/winterlock'
import { ADAPTER_F, FakeChain, FakeService, SAFE_L2_141, SERVICE_URL, addr } from './fake'

const fx = JSON.parse(readFileSync(new URL('../../contracts/test/fixtures/combined-core.json', import.meta.url), 'utf8'))
const pinned = JSON.parse(readFileSync(new URL('../../signer/winterlock_signer/contracts.json', import.meta.url), 'utf8'))
const PROXY = '0x4e59b44847b379578588920cA78FbF26c0B4956C'
const KEY: Hex = fx.key
const DEVICE_KEY: Hex = fx.deviceKey

describe('recognising a combined owner', () => {
  it('pins the same contracts as the core', () => {
    expect(getAddress(fx.implementation)).toBe(COMBINED_IMPLEMENTATION)
    expect(getAddress(fx.factory)).toBe(COMBINED_FACTORY)
    expect(getAddress(fx.wotsVerifier)).toBe(COMBINED_BUILDS[0].wotsVerifier.address)
    expect(COMBINED_BUILDS.map((b) => b.wotsVerifier.name)).toEqual(['WotsVerifierD6', 'SharedWotsVerifier'])
    expect(getAddress(fx.adapter)).toBe(ADAPTER_F)
    expect(Object.keys(COMBINED_VERIFIERS)).toEqual([fx.adapter.toLowerCase()])
  })

  it('derives the known adapter from the pinned creation code and the leanSphincs-f verifier', () => {
    const creation = concat([pinned.StatelessVerifierAdapter.creation_code, encodeAbiParameters([{ type: 'address' }], [fx.verifier])])
    const salt = keccak256(toHex('Winterlock.stateless-verifier-adapter.v1'))
    expect(getContractAddress({ opcode: 'CREATE2', from: PROXY, salt, bytecodeHash: keccak256(creation) })).toBe(ADAPTER_F)
  })

  it('derives the fixture owner’s address and finds its first main key', () => {
    const owner = combinedOwnerAddress(ADAPTER_F, KEY)
    expect(owner).toBe(getAddress(fx.owner))
    const code = combinedRuntime(COMBINED_IMPLEMENTATION, ADAPTER_F, KEY)
    expect((code.length - 2) / 2).toBe(97)
    expect(combinedOwnerOf(owner, code)).toEqual({ verifier: ADAPTER_F, key: KEY, build: COMBINED_BUILDS[0] })
  })

  it('knows the first build: the owner of the same key there, with its own code and address', () => {
    const first = COMBINED_BUILDS[1]
    const owner = combinedOwnerAddress(ADAPTER_F, KEY, first)
    expect(owner).not.toBe(getAddress(fx.owner))
    const code = combinedRuntime(first.implementation, ADAPTER_F, KEY)
    expect(combinedOwnerOf(owner, code)).toEqual({ verifier: ADAPTER_F, key: KEY, build: first })
    // a build's code at the other build's address
    expect(combinedOwnerOf(getAddress(fx.owner), code)).toBeNull()
    expect(combinedOwnerOf(owner, combinedRuntime(COMBINED_IMPLEMENTATION, ADAPTER_F, KEY))).toBeNull()
  })

  it('the first build’s owner of the Sepolia trial’s main key, as its factory predicted it (2026-12-06)', () => {
    const main: Hex = '0xfcc7e5fc494dc3f6122bf4d88fd5e45b716fbf2752686708ef0a7124b552b789'
    expect(combinedOwnerAddress(ADAPTER_F, main, COMBINED_BUILDS[1])).toBe('0xF0d7eDA301c266c7AC3BCd570305D3B39104EB0e')
    // and the current build's, deployed on 2026-12-07
    expect(combinedOwnerAddress(ADAPTER_F, main)).toBe('0xCdC9AAd9bA5997e979e97C9fef6C8dC1F7E87d0D')
  })

  it('refuses other code and other addresses', () => {
    const owner = combinedOwnerAddress(ADAPTER_F, KEY)
    const code = combinedRuntime(COMBINED_IMPLEMENTATION, ADAPTER_F, KEY)
    expect(combinedOwnerOf(addr('elsewhere'), code)).toBeNull()
    // the same proxy of another implementation, and a v3 owner's 77 bytes
    expect(combinedOwnerOf(owner, combinedRuntime(addr('implementation'), ADAPTER_F, KEY))).toBeNull()
    expect(combinedOwnerOf(owner, proxyRuntime(COMBINED_IMPLEMENTATION, KEY))).toBeNull()
    // another verifier gives another address
    const other = combinedRuntime(COMBINED_IMPLEMENTATION, addr('verifier'), KEY)
    expect(combinedOwnerOf(owner, other)).toBeNull()
    expect(combinedOwnerOf(combinedOwnerAddress(addr('verifier'), KEY), other)).toEqual({ verifier: addr('verifier'), key: KEY, build: COMBINED_BUILDS[0] })
  })
})

describe('reading a combined owner', () => {
  let chain: FakeChain
  let service: FakeService
  const SAFE = addr('safe')

  beforeEach(() => {
    chain = new FakeChain()
    service = new FakeService()
  })

  const run = (): Promise<SafeReport> => checkSafe(SAFE, { client: chain.client(), chainId: chain.chainId, service: { url: SERVICE_URL, fetch: service.fetch, interval: 0 } })
  const combined = (r: SafeReport, i: number) => {
    const f = r.owners[i].facts
    if (f.kind !== 'combined') throw new Error(`owner ${i} is ${f.kind}`)
    return f as Extract<OwnerFacts, { kind: 'combined' }>
  }
  const ways = (r: SafeReport) => safeFindings(r).flatMap((f) => f.items.map((i) => `${f.id}:${i.way ?? ''}`))

  it('the app’s owner with a device key: hash-based, protected', async () => {
    const o = chain.combined(KEY, { devices: { 1: { verifier: ADAPTER_F, key: DEVICE_KEY } } })
    chain.safe(SAFE, { owners: [o, chain.combined(DEVICE_KEY)], threshold: 2, singleton: SAFE_L2_141 })
    const r = await run()
    expect(r.owners.map((x) => [x.facts.kind, x.class])).toEqual([
      ['combined', 'hash-based'],
      ['combined', 'hash-based'],
    ])
    expect(combined(r, 0)).toEqual({
      kind: 'combined',
      implementation: COMBINED_IMPLEMENTATION,
      wotsVerifier: 'WotsVerifierD6',
      main: { verifier: ADAPTER_F, verifierKind: { name: 'StatelessVerifierAdapter for LeanSphincsFAsm', scheme: 'leanSphincs-f' }, key: KEY, generation: 0, checker: '0x0000000000000000000000000000000000000000', updates: 0 },
      devices: [{ device: 1, verifier: ADAPTER_F, verifierKind: { name: 'StatelessVerifierAdapter for LeanSphincsFAsm', scheme: 'leanSphincs-f' }, key: DEVICE_KEY, generation: 1 }],
    })
    expect(r.verdict.kind).toBe('protected')
    expect(ways(r)).toEqual([])
    const e = ownerEvidence(r.owners[0].facts, chain.chainId)
    expect(e).toContain('it signs with hash-based keys only')
    expect(e).toContain('combined owner of the pinned implementation. ')
    expect(e).toContain('checked by the implementation’s WOTS verifier, WotsVerifierD6.')
  })

  it('an owner of the first build: hash-based too, its build named', async () => {
    const o = chain.combined(KEY, { build: COMBINED_BUILDS[1], devices: { 1: { verifier: ADAPTER_F, key: DEVICE_KEY } } })
    chain.safe(SAFE, { owners: [o], threshold: 1 })
    const r = await run()
    expect(r.owners[0].class).toBe('hash-based')
    expect([combined(r, 0).implementation, combined(r, 0).wotsVerifier]).toEqual([COMBINED_BUILDS[1].implementation, 'SharedWotsVerifier'])
    const e = ownerEvidence(r.owners[0].facts, chain.chainId)
    expect(e).toContain('of the pinned implementation (its first build, of 6 December 2026)')
    expect(e).toContain('WOTS verifier, SharedWotsVerifier.')
  })

  it('a revoked device doesn’t count', async () => {
    const o = chain.combined(KEY, { devices: { 2: { verifier: addr('unknown verifier'), key: DEVICE_KEY, active: false } } })
    chain.safe(SAFE, { owners: [o], threshold: 1 })
    const r = await run()
    expect(combined(r, 0).devices).toEqual([])
    expect(r.owners[0].class).toBe('hash-based')
  })

  it('a device key with a verifier the check doesn’t know: can’t tell', async () => {
    const o = chain.combined(KEY, { devices: { 3: { verifier: addr('unknown verifier'), key: DEVICE_KEY } } })
    chain.safe(SAFE, { owners: [o], threshold: 1 })
    const r = await run()
    expect(r.owners[0].class).toBe('unknown')
    expect(combined(r, 0).devices[0].verifierKind).toBeNull()
    expect(r.verdict.kind).toBe('cannot-tell')
    expect(ways(r)).toEqual(['another-way-in:unknown-verifier'])
    expect(ownerEvidence(r.owners[0].facts, chain.chainId)).toContain(`device 3, checked by ${addr('unknown verifier')}, a verifier this check doesn’t know`)
  })

  it('a main key updated to an unknown verifier, with a checker: can’t tell, for both reasons', async () => {
    const o = chain.combined(KEY, { main: { verifier: addr('new verifier'), key: DEVICE_KEY, checker: addr('checker'), updates: 1 } })
    chain.safe(SAFE, { owners: [o], threshold: 1 })
    const r = await run()
    const f = combined(r, 0)
    expect([f.main.verifier, f.main.verifierKind, f.main.checker, f.main.updates]).toEqual([addr('new verifier'), null, addr('checker'), 1])
    expect(r.owners[0].class).toBe('unknown')
    expect(ways(r)).toEqual(['another-way-in:unknown-verifier', 'another-way-in:checker'])
    const e = ownerEvidence(f, chain.chainId)
    expect(e).toContain('the one it was updated to (1 update)')
    expect(e).toContain(`names a checker, ${addr('checker')}`)
  })

  it('a checker alone, with known verifiers: can’t tell', async () => {
    const o = chain.combined(KEY, { main: { verifier: ADAPTER_F, key: KEY, checker: addr('checker'), updates: 1 } })
    chain.safe(SAFE, { owners: [o], threshold: 1 })
    const r = await run()
    expect(r.owners[0].class).toBe('unknown')
    expect(ways(r)).toEqual(['another-way-in:checker'])
  })
})
