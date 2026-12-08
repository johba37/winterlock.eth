// The WebAssembly bindings for the combined owner (CombinedOwner) with leanSphincs-f keys, against the core's fixture
// that the contracts check (contracts/test/fixtures/combined-core.json, core/examples/combined_fixture.rs, checked by
// contracts/test/CombinedCore.t.sol): the same keys, addresses and signature bytes through the app's core.

import { readFileSync } from 'node:fs'
import { getAddress, toHex } from 'viem'
import { describe, expect, it } from 'vitest'
import { directCore, hexBytes, wasm } from './helpers'

const fx = JSON.parse(readFileSync(new URL('../../contracts/test/fixtures/combined-core.json', import.meta.url), 'utf8'))
const KEY_TYPE_F = 'winterlock.eth/leanSPHINCS-f-keccak/b13'
const DEVICE_RANDOM = new Uint8Array(32).fill(7)

function build(b: { done(): number; total(): number; step(n: number): number; finish(): any }) {
  while (b.done() < b.total()) b.step(8)
  return b.finish()
}

describe('the combined owner', () => {
  // the main key of ERC-8499's first test phrase: its seed (the phrase's entropy) is 32 zero bytes
  const main = build(wasm.KeyBuilder.member(new Uint8Array(32)))
  const device = build(wasm.KeyBuilder.device(DEVICE_RANDOM))
  const chain = BigInt(fx.chain)
  const owner = hexBytes(fx.owner)
  const safe = hexBytes(fx.safe)

  it('main key, owner and pinned contracts', () => {
    expect(main.key_type()).toBe(KEY_TYPE_F)
    expect(toHex(main.public_key())).toBe(fx.key)
    expect(getAddress(toHex(main.owner()))).toBe(getAddress(fx.owner))
    expect(getAddress(toHex(wasm.owner_address(hexBytes(fx.key))))).toBe(getAddress(fx.owner))
    const pinned = wasm.pinned_contracts()
    expect(pinned.length).toBe(80)
    expect([0, 1, 2, 3].map((i) => getAddress(toHex(pinned.slice(20 * i, 20 * i + 20))))).toEqual(
      [fx.keyVerifier, fx.wotsVerifier, fx.implementation, fx.factory].map((a: string) => getAddress(a)),
    )
  })

  it('the first main key from an owner’s code', () => {
    // the clone's code: ERC-1167 to the implementation, then the key verifier and the key
    const code = hexBytes(`0x363d3d373d3d3d363d73${fx.implementation.slice(2)}5af43d82803e903d91602b57fd5bf3${fx.keyVerifier.slice(2)}${fx.key.slice(2)}`)
    expect(toHex(wasm.main_key_of(owner, code)!)).toBe(fx.key)
    expect(wasm.main_key_of(safe, code)).toBeUndefined()
    expect(wasm.main_key_of(owner, code.slice(0, 96))).toBeUndefined()
  })

  it('signs as the core does: a device certificate and a revocation by the main key', () => {
    expect(toHex(main.certify_device(chain, 0, 1, 1, hexBytes(fx.deviceKey)))).toBe(fx.deviceCertificate)
    expect(toHex(main.revoke_device(chain, 0, 1, 1))).toBe(fx.revocation)
    // the main key's generation is in the certificate
    expect(toHex(main.certify_device(chain, 1, 1, 1, hexBytes(fx.deviceKey)))).not.toBe(fx.deviceCertificate)
    expect(() => main.certify_device(chain, 0, 0, 1, hexBytes(fx.deviceKey))).toThrow(/devices 1 to 3/)
  })

  it('a device key, its tree and the tree’s certificate, a transaction and a message', () => {
    expect(toHex(device.public_key())).toBe(fx.deviceKey)
    const cached = wasm.StatelessKey.device_from_cache(DEVICE_RANDOM, device.kept_leaves(), device.public_key())
    expect(toHex(cached.public_key())).toBe(fx.deviceKey)
    expect(() => wasm.StatelessKey.device_from_cache(new Uint8Array(32).fill(8), device.kept_leaves(), device.public_key())).toThrow()

    const salt = new Uint8Array(32).fill(0x5a)
    const tb = new wasm.TreeBuilder(DEVICE_RANDOM, chain, owner, safe, 1, 1, BigInt(fx.treeStart), salt, fx.treeHeight)
    while (tb.done() < tb.total()) tb.step(4)
    const root = wasm.tree_root(tb.finish())
    expect(toHex(root)).toBe(fx.treeRoot.slice(0, 2 + 48))
    expect(toHex(device.certify_tree(chain, owner, safe, 1, 1, root, fx.treeHeight, BigInt(fx.treeStart)))).toBe(fx.treeCertificate)
    const d = wasm.certificate_digest(chain, owner, safe, 1, 1, root, fx.treeHeight, BigInt(fx.treeStart))
    expect(wasm.key_signature_valid(hexBytes(fx.deviceKey), d, hexBytes(fx.treeCertificate))).toBe(true)
    expect(wasm.key_signature_valid(hexBytes(fx.key), d, hexBytes(fx.treeCertificate))).toBe(false)
    expect(wasm.key_signature_valid(hexBytes(fx.deviceKey), d, hexBytes(fx.treeCertificate).slice(1))).toBe(false)

    // the fixture's transaction signature is its tree's: nonce 4, the first key for it
    const r = wasm.tree_signature_use(hexBytes(fx.txSignature), chain, owner, safe, 1, 1, BigInt(fx.treeStart), fx.treeHeight, root)!
    expect(Number(new DataView(r.buffer, r.byteOffset).getBigUint64(0))).toBe(2)
    expect(Number(new DataView(r.buffer, r.byteOffset).getBigUint64(8))).toBe(4)
    expect(toHex(r.slice(17, 49))).toBe(fx.safeTxHash)
    expect(wasm.tree_signature_use(hexBytes(fx.txSignature), chain, owner, safe, 1, 2, BigInt(fx.treeStart), fx.treeHeight, root)).toBeUndefined()

    expect(toHex(device.sign_message(chain, owner, safe, 1, 1, hexBytes(fx.message)))).toBe(fx.messageSignature)
  })

  it('a board’s tree certificate as the app checks it', async () => {
    const core = directCore()
    const root = hexBytes(fx.treeRoot).slice(0, 24)
    const signature = main.certify_tree(chain, owner, safe, 0, 0, root, 4, 3n)
    const args = { memberKey: hexBytes(fx.key), chain: fx.chain, owner, safe, root, height: 4, start: 3, signature }
    expect(await core.call('certificateValid', args)).toBe(true)
    expect(await core.call('certificateValid', { ...args, generation: 1 })).toBe(false)
    expect(await core.call('certificateValid', { ...args, start: 4 })).toBe(false)
  })
})
