// The combined owner: the port of first_main_key_of against the core's fixture that the contracts
// check (contracts/test/fixtures/combined-core.json), the known adapter's address derived from the
// creation code the signer pins, and the check reading an owner's main key and devices.

import { readFileSync } from 'node:fs'
import { type Hex, concat, encodeAbiParameters, getAddress, getContractAddress, keccak256, toHex } from 'viem'
import { beforeEach, describe, expect, it } from 'vitest'
import { COMBINED_FACTORY, COMBINED_IMPLEMENTATION, COMBINED_VERIFIERS, combinedOwnerAddress, combinedOwnerOf, combinedRuntime } from '../src/lib/combined'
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
    expect(combinedOwnerOf(owner, code)).toEqual({ verifier: ADAPTER_F, key: KEY })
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
    expect(combinedOwnerOf(combinedOwnerAddress(addr('verifier'), KEY), other)).toEqual({ verifier: addr('verifier'), key: KEY })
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
      main: { verifier: ADAPTER_F, verifierKind: { name: 'StatelessVerifierAdapter for LeanSphincsFAsm', scheme: 'leanSphincs-f' }, key: KEY, generation: 0, checker: '0x0000000000000000000000000000000000000000', updates: 0 },
      devices: [{ device: 1, verifier: ADAPTER_F, verifierKind: { name: 'StatelessVerifierAdapter for LeanSphincsFAsm', scheme: 'leanSphincs-f' }, key: DEVICE_KEY, generation: 1 }],
    })
    expect(r.verdict.kind).toBe('protected')
    expect(ways(r)).toEqual([])
    expect(ownerEvidence(r.owners[0].facts, chain.chainId)).toContain('it signs with hash-based keys only')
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
