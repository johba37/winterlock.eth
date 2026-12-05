// The WebAssembly bindings for the second key type, leanSphincs-f (D16), against the core's fixture that the
// contracts check (contracts/test/fixtures/owner-f-core.json, core/examples/owner_f_fixture.rs): the same keys,
// addresses and signature bytes through the app's core.

import { readFileSync } from 'node:fs'
import { getAddress, getContractAddress, keccak256, toHex, slice } from 'viem'
import { describe, expect, it } from 'vitest'
import { hexBytes, wasm } from './helpers'

const fx = JSON.parse(readFileSync(new URL('../../contracts/test/fixtures/owner-f-core.json', import.meta.url), 'utf8'))
const KEY_TYPE_F = 'winterlock.eth/leanSPHINCS-f-keccak/b13'
const KEY_TYPE = 'winterlock.eth/leanSPHINCS-keccak/b10'

function build(b: { done(): number; total(): number; step(n: number): number; finish(): any }) {
  while (b.done() < b.total()) b.step(8) // a leanSphincs-f node is 8 leaves
  return b.finish()
}

describe('leanSphincs-f keys', () => {
  // the member key of ERC-8499's first test phrase: its seed (the phrase's entropy) is 32 zero bytes
  const member = build(wasm.KeyBuilder.member_of_type(KEY_TYPE_F, new Uint8Array(32)))

  it('member key, owners and pinned contracts', () => {
    expect(member.key_type()).toBe(KEY_TYPE_F)
    expect(toHex(member.public_key())).toBe(fx.key)
    expect(getAddress(toHex(member.owner()))).toBe(getAddress(fx.owner))
    expect(getAddress(toHex(wasm.owner_address_of_type(KEY_TYPE_F, hexBytes(fx.key))))).toBe(getAddress(fx.owner))
    expect(toHex(wasm.owner_address_of_type(KEY_TYPE, hexBytes(fx.key)))).not.toBe(toHex(member.owner()))
    expect(getAddress(toHex(member.standard_owner()))).toBe(getAddress(fx.standardOwner))
    const pinned = wasm.pinned_contracts_f()
    expect(getAddress(toHex(pinned.slice(0, 20)))).toBe(getAddress(fx.verifier))
    expect(getAddress(toHex(pinned.slice(40, 60)))).toBe(getAddress(fx.implementation))
    expect(getAddress(toHex(pinned.slice(60, 80)))).toBe(getAddress(fx.factory))
  })

  it('signs as the core does: a SafeMessage for its WinterlockOwner, a device certificate, a hash for its standard owner', () => {
    const owner = hexBytes(fx.owner)
    expect(toHex(member.sign_message(BigInt(fx.chain), owner, hexBytes(fx.safe), 0, 0, hexBytes(fx.message)))).toBe(fx.messageSignature)
    expect(toHex(member.certify_device(BigInt(fx.chain), 1, 1, hexBytes(fx.deviceKey)))).toBe(fx.deviceCertificate)
    const sig = member.sign(hexBytes(fx.safeMessageHash))
    expect(toHex(sig)).toBe(fx.standardSignature)
    expect(wasm.stateless_verify(hexBytes(fx.key), hexBytes(fx.safeMessageHash), sig)).toBe(true)
    expect(wasm.stateless_verify(hexBytes(fx.key), hexBytes(fx.message), sig)).toBe(false)
  })

  it('the standard owner deploys through the deterministic deployment proxy at its address', () => {
    const calldata = wasm.standard_owner_deployment(hexBytes(fx.key))
    const proxy = toHex(wasm.pinned_contracts_f().slice(80, 100))
    const address = getContractAddress({
      opcode: 'CREATE2',
      from: getAddress(proxy),
      salt: slice(toHex(calldata), 0, 32),
      bytecodeHash: keccak256(slice(toHex(calldata), 32)),
    })
    expect(address).toBe(getAddress(fx.standardOwner))
    expect(getAddress(toHex(wasm.standard_owner_address(hexBytes(fx.key))))).toBe(address)
  })

  it('the phrase key back from its own seed and cached nodes; a device key from its random bytes and back', () => {
    const seed = wasm.phrase_f_key_seed(new Uint8Array(32))
    const again = wasm.StatelessKey.f_from_key_seed_cache(seed, member.kept_leaves(), member.public_key())
    expect(toHex(again.public_key())).toBe(fx.key)
    expect(toHex(build(wasm.KeyBuilder.f_from_key_seed(seed)).public_key())).toBe(fx.key)
    expect(() => wasm.StatelessKey.f_from_key_seed_cache(seed, member.kept_leaves(), hexBytes(fx.deviceKey))).toThrow()

    const device = build(wasm.KeyBuilder.device_of_type(KEY_TYPE_F, new Uint8Array(32).fill(7)))
    expect(toHex(device.public_key())).toBe(fx.deviceKey)
    const cached = wasm.StatelessKey.device_from_cache_of_type(KEY_TYPE_F, new Uint8Array(32).fill(7), device.kept_leaves(), device.public_key())
    expect(toHex(cached.public_key())).toBe(fx.deviceKey)
    expect(() => device.standard_owner()).not.toThrow()
    expect(() => wasm.KeyBuilder.member_of_type('winterlock.eth/gas', new Uint8Array(32))).toThrow()
  })
})
