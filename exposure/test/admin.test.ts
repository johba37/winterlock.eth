// AdminOwner: the port of owner_init_code and owner_address against the core's pins and its address
// vector (core/src/admin.rs, the_owners_address, which is AdminOwner's test_addressVector), the
// verifiers it knows derived from the creation code the signer pins, and the check reading an
// owner's admin key and slots from storage.

import { readFileSync } from 'node:fs'
import { type Hex, concat, encodeAbiParameters, getAddress, getContractAddress, keccak256, size, toHex } from 'viem'
import { beforeEach, describe, expect, it } from 'vitest'
import { ADMIN_DEPLOYER, ADMIN_OWNER_CODE, ADMIN_OWNER_SALT, ADMIN_WOTS_VERIFIER, KEY_VERIFIERS, adminOwnerAddress, adminOwnerInitCode, adminOwnerRuntime, isAdminOwner } from '../src/lib/admin'
import { accountKind, ownerEvidence, signerNote } from '../src/lib/explain'
import { safeFindings } from '../src/lib/findings'
import { checkSafe } from '../src/lib/read'
import type { OwnerFacts, SafeReport } from '../src/lib/types'
import { ADAPTER_F, FakeChain, FakeService, KEY_VERIFIER_F, SERVICE_URL, addr } from './fake'

const core = readFileSync(new URL('../../core/src/admin.rs', import.meta.url), 'utf8')
const coreHex = (name: string) => {
  const m = core.match(new RegExp(`pub const ${name}: \\[u8; \\d+\\] = [^(]*\\("([0-9a-fA-F]+)"\\)`))
  if (!m) throw new Error(`${name} not found in core/src/admin.rs`)
  return `0x${m[1]}`
}
const pinned = JSON.parse(readFileSync(new URL('../../signer/winterlock_signer/contracts.json', import.meta.url), 'utf8'))
const ADMIN_KEY: Hex = `0x${'ab'.repeat(32)}`
const SLOT_KEY: Hex = `0x${'cd'.repeat(32)}`

describe('recognising an AdminOwner', () => {
  it('pins the same code, salt and WOTS verifier as the core', () => {
    expect(getAddress(coreHex('OWNER_CODE'))).toBe(ADMIN_OWNER_CODE)
    expect(coreHex('OWNER_SALT').toLowerCase()).toBe(ADMIN_OWNER_SALT)
    expect(ADMIN_OWNER_SALT).toBe(keccak256(toHex('Winterlock.owner.v1')))
    expect(getAddress(coreHex('VERIFIER_F'))).toBe(KEY_VERIFIER_F)
    expect(Object.keys(KEY_VERIFIERS)).toEqual([KEY_VERIFIER_F.toLowerCase(), ADAPTER_F.toLowerCase()])
  })

  it('derives the verifiers from the pinned creation code: WotsVerifierD6, LeanSphincsFVerifier, and the adapter in front of LeanSphincsFAsm', () => {
    const create2 = (salt: string, creation: Hex) => getContractAddress({ opcode: 'CREATE2', from: ADMIN_DEPLOYER, salt: keccak256(toHex(salt)), bytecodeHash: keccak256(creation) })
    expect(create2('Winterlock.wots-verifier-d6.v3', pinned.WotsVerifierD6.creation_code)).toBe(ADMIN_WOTS_VERIFIER.address)
    expect(create2('Winterlock.leansphincs-f-verifier.v1', pinned.LeanSphincsFVerifier.creation_code)).toBe(KEY_VERIFIER_F)
    const fasm = create2('Winterlock.stateless-verifier-f.v1', pinned.LeanSphincsFAsm.creation_code)
    const adapter = concat([pinned.StatelessVerifierAdapter.creation_code as Hex, encodeAbiParameters([{ type: 'address' }], [fasm])])
    expect(create2('Winterlock.stateless-verifier-adapter.v1', adapter)).toBe(ADAPTER_F)
  })

  it('derives the core’s address vector: 128 bytes of creation code, the 45-byte proxy', () => {
    expect(size(adminOwnerInitCode(KEY_VERIFIER_F, ADMIN_KEY))).toBe(128)
    expect(size(adminOwnerRuntime())).toBe(45)
    expect(adminOwnerAddress(KEY_VERIFIER_F, ADMIN_KEY)).toBe('0x9d43dD3A6D95051Ef60A487238E16609de191866')
    expect(core).toContain('h20("9d43dD3A6D95051Ef60A487238E16609de191866")')
  })

  it('knows the proxy to AdminOwner’s code and nothing else', () => {
    expect(isAdminOwner(adminOwnerRuntime())).toBe(true)
    expect(isAdminOwner(adminOwnerRuntime(addr('other code')))).toBe(false)
    // the proxy followed by more bytes, as the earlier combined owner's clones were
    expect(isAdminOwner(concat([adminOwnerRuntime(), KEY_VERIFIER_F, ADMIN_KEY]))).toBe(false)
    expect(isAdminOwner('0x')).toBe(false)
  })
})

describe('reading an AdminOwner', () => {
  let chain: FakeChain
  let service: FakeService
  const SAFE = addr('safe')

  beforeEach(() => {
    chain = new FakeChain()
    service = new FakeService()
  })

  const run = (): Promise<SafeReport> => checkSafe(SAFE, { client: chain.client(), chainId: chain.chainId, service: { url: SERVICE_URL, fetch: service.fetch, interval: 0 } })
  const admin = (r: SafeReport, i: number) => {
    const f = r.owners[i].facts
    if (f.kind !== 'admin') throw new Error(`owner ${i} is ${f.kind}`)
    return f as Extract<OwnerFacts, { kind: 'admin' }>
  }
  const ways = (r: SafeReport) => safeFindings(r).flatMap((f) => f.items.map((i) => `${f.id}:${i.way ?? ''}`))
  const F = { name: 'LeanSphincsFVerifier', scheme: 'leanSphincs-f' }

  it('the extension’s owner, an admin key and a browser key in slot 1: hash-based, protected', async () => {
    const o = chain.admin(ADMIN_KEY, { operations: 1, slots: { 1: { verifier: KEY_VERIFIER_F, key: SLOT_KEY, setting: 1 } } })
    chain.safe(SAFE, { owners: [o], threshold: 1 })
    const r = await run()
    expect(r.owners.map((x) => [x.facts.kind, x.class])).toEqual([['admin', 'hash-based']])
    expect(admin(r, 0)).toEqual({
      kind: 'admin',
      code: ADMIN_OWNER_CODE,
      wotsVerifier: 'WotsVerifierD6',
      admin: { verifier: KEY_VERIFIER_F, verifierKind: F, key: ADMIN_KEY, operations: 1 },
      slots: [{ slot: 1, verifier: KEY_VERIFIER_F, verifierKind: F, key: SLOT_KEY, setting: 1 }],
    })
    expect(r.verdict.kind).toBe('protected')
    expect(ways(r)).toEqual([])
    const e = ownerEvidence(r.owners[0].facts, chain.chainId)
    expect(e).toContain('a proxy to Winterlock’s AdminOwner at the pinned address')
    expect(e).toContain('(1 admin operation so far), checked by LeanSphincsFVerifier (leanSphincs-f)')
    expect(e).toContain('One device slot holds a key: slot 1, checked by LeanSphincsFVerifier (leanSphincs-f). The one-time keys of their trees are checked by WotsVerifierD6')
    expect(e).toContain('It signs with hash-based keys only.')
    expect(signerNote(r.owners[0].facts, chain.chainId)).toBe('Signs with hash-based keys (leanSphincs-f)')
    expect(accountKind(r.owners[0].facts)).toBe('Winterlock AdminOwner')
  })

  it('an AdminOwner beside two elliptic-curve keys at 2 of 3: the keys reach the threshold alone', async () => {
    const o = chain.admin(ADMIN_KEY, { slots: { 1: { verifier: KEY_VERIFIER_F, key: SLOT_KEY } } })
    chain.safe(SAFE, { owners: [o, chain.set(addr('a'), { nonce: 3 }), chain.set(addr('b'), { nonce: 2 })], threshold: 2 })
    const r = await run()
    expect(r.owners.map((x) => x.class)).toEqual(['hash-based', 'exposed', 'exposed'])
    expect(r.verdict.kind).not.toBe('protected')
  })

  it('reads the slots by setting: an empty slot doesn’t count, the others in order', async () => {
    const o = chain.admin(ADMIN_KEY, {
      operations: 4,
      slots: { 3: { verifier: ADAPTER_F, key: SLOT_KEY, setting: 4 }, 2: { verifier: addr('unknown verifier'), key: SLOT_KEY, setting: 0 }, 1: { verifier: KEY_VERIFIER_F, key: SLOT_KEY, setting: 2 } },
    })
    chain.safe(SAFE, { owners: [o], threshold: 1 })
    const r = await run()
    expect(admin(r, 0).slots.map((s) => [s.slot, s.setting, s.verifierKind?.name])).toEqual([
      [1, 2, 'LeanSphincsFVerifier'],
      [3, 4, 'StatelessVerifierAdapter for LeanSphincsFAsm'],
    ])
    expect(r.owners[0].class).toBe('hash-based')
  })

  it('no key in a slot: hash-based, and it says it signs nothing yet', async () => {
    const o = chain.admin(ADMIN_KEY)
    chain.safe(SAFE, { owners: [o], threshold: 1 })
    const r = await run()
    expect(r.owners[0].class).toBe('hash-based')
    expect(ownerEvidence(r.owners[0].facts, chain.chainId)).toContain('No device slot holds a key, so it signs nothing for a Safe yet.')
  })

  it('a slot key with a verifier the check doesn’t know: can’t tell', async () => {
    const o = chain.admin(ADMIN_KEY, { slots: { 2: { verifier: addr('unknown verifier'), key: SLOT_KEY } } })
    chain.safe(SAFE, { owners: [o], threshold: 1 })
    const r = await run()
    expect(r.owners[0].class).toBe('unknown')
    expect(r.verdict.kind).toBe('cannot-tell')
    expect(ways(r)).toEqual(['another-way-in:unknown-verifier'])
    expect(ownerEvidence(r.owners[0].facts, chain.chainId)).toContain(`slot 2, checked by ${addr('unknown verifier')}, a verifier this check doesn’t know`)
  })

  it('an admin key updated to a verifier the check doesn’t know: can’t tell, since it can fill the slots', async () => {
    const o = chain.admin(ADMIN_KEY, { admin: { verifier: addr('new verifier'), key: SLOT_KEY }, operations: 2, slots: { 1: { verifier: KEY_VERIFIER_F, key: SLOT_KEY } } })
    chain.safe(SAFE, { owners: [o], threshold: 1 })
    const r = await run()
    expect(admin(r, 0).admin).toEqual({ verifier: addr('new verifier'), verifierKind: null, key: SLOT_KEY, operations: 2 })
    expect(r.owners[0].class).toBe('unknown')
    expect(ways(r)).toEqual(['another-way-in:unknown-verifier'])
  })

  it('a storage read that fails: unread', async () => {
    const o = chain.admin(ADMIN_KEY)
    chain.safe(SAFE, { owners: [o], threshold: 1 })
    const request = chain.request.bind(chain)
    chain.request = async (r) => (r.method === 'eth_getStorageAt' && (r.params?.[0] as string)?.toLowerCase() === o.toLowerCase() ? Promise.reject(new Error('endpoint gave up')) : request(r))
    const r = await run()
    expect(r.owners[0].facts.kind).toBe('unread')
  })
})
