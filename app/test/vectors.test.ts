// The TypeScript layer against the Python signer's vectors (core/tests/vectors/): the encodings
// the app hands the core, and the gas account's address.

import { readFileSync } from 'node:fs'
import { getAddress, toHex } from 'viem'
import { privateKeyToAccount } from 'viem/accounts'
import { describe, expect, it } from 'vitest'
import { encodeForCore, fromService, contractSignature, parseSignature, pack, blobSignatureOf, execCalldata, execSignatures, decode, safeTx, formatUnits, parseUnits } from '../src/lib/safe'
import { hexBytes, wasm } from './helpers'

const vec = (name: string) => JSON.parse(readFileSync(new URL(`../../core/tests/vectors/${name}`, import.meta.url), 'utf8'))

describe('vectors', () => {
  // the keys follow ERC-8499 (erc8499.json); keys.json holds the earlier derivation's, which the app no longer makes
  it('gas account: key and address from the phrase seed', () => {
    for (const k of vec('erc8499.json').keys) {
      const key = wasm.gas_key(hexBytes(k.seed))
      expect(toHex(key)).toBe(k.gas_key)
      expect(privateKeyToAccount(toHex(key)).address).toBe(k.gas_address)
    }
  })

  // the member key, the device key, their owner and trees are the combined owner's with leanSphincs-f keys, which the
  // Python signer doesn't make: combined.test.ts checks them against the core's fixture that the contracts check

  it('SafeTx hashes from the app encoding of the fields', () => {
    for (const c of vec('safe.json').cases) {
      const t = c.tx
      const tx = fromService({
        to: t.to,
        value: t.value,
        data: t.data,
        operation: t.operation,
        safeTxGas: t.safe_tx_gas,
        baseGas: t.base_gas,
        gasPrice: t.gas_price,
        gasToken: t.gas_token,
        refundReceiver: t.refund_receiver,
        nonce: t.nonce,
      })
      expect(toHex(wasm.safe_tx_hash(BigInt(c.chain), hexBytes(c.safe), encodeForCore(tx)))).toBe(c.hash)
    }
  })

  it('phrase round trip and the parser errors', () => {
    for (const r of vec('phrase.json').round_trips) {
      expect(wasm.phrase_of_seed(hexBytes(r.seed))).toBe(r.words)
      expect(toHex(wasm.phrase_to_seed(r.words))).toBe(r.seed)
    }
    expect(() => wasm.phrase_to_seed('abandon abandon')).toThrow(/24 words/)
  })
})

describe('Safe formats', () => {
  it('contract signatures, the blob, and finding an owner in it', () => {
    const a = getAddress('0x00000000000000000000000000000000000000aa')
    const b = getAddress('0x00000000000000000000000000000000000000bb')
    const da = Uint8Array.from([1, 2, 3])
    const db = Uint8Array.from([4, 5, 6, 7])
    const s = contractSignature(a, da)
    expect(parseSignature(s)).toEqual({ owner: a, data: da, contract: true })
    const blob = pack([
      { owner: b, data: db, contract: true },
      { owner: a, data: da, contract: true },
    ])
    expect(blobSignatureOf(blob, a)).toEqual(da)
    expect(blobSignatureOf(blob, b)).toEqual(db)
    const tx = safeTx({ to: a, value: 5n, nonce: 3n })
    expect(execSignatures(execCalldata(tx, blob))).toBe(blob)
  })

  it('decodes transfers and marks anything else', () => {
    const safe = getAddress('0x00000000000000000000000000000000000000cc')
    const to = getAddress('0x00000000000000000000000000000000000000dd')
    expect(decode(safeTx({ to, value: 10n ** 16n, nonce: 0n }), safe).decoded).toEqual({ kind: 'eth', to, value: 10n ** 16n })
    const data = ('0xa9059cbb' + to.slice(2).padStart(64, '0') + (1234n).toString(16).padStart(64, '0')) as `0x${string}`
    expect(decode(safeTx({ to: safe, data, nonce: 0n }), getAddress('0x00000000000000000000000000000000000000ee')).decoded).toEqual({ kind: 'erc20', token: safe, to, amount: 1234n })
    const raw = decode(safeTx({ to, data: '0xdeadbeef', nonce: 0n }), safe)
    expect(raw.decoded.kind).toBe('raw')
    expect(raw.warnings.join(' ')).toMatch(/Not decoded/)
    expect(decode(safeTx({ to: safe, nonce: 1n }), safe).decoded.kind).toBe('cancel')
    expect(decode(safeTx({ to, nonce: 1n, operation: 1, data: '0x12345678' }), safe).warnings[0]).toMatch(/DELEGATECALL/)
  })

  it('amounts, exactly', () => {
    expect(formatUnits(10n ** 17n, 18)).toBe('0.1')
    expect(formatUnits(1234567890n, 6)).toBe('1,234.56789')
    expect(parseUnits('0.000000000000000001', 18)).toBe(1n)
    expect(parseUnits('1.5', 6)).toBe(1_500_000n)
    expect(() => parseUnits('1.0000001', 6)).toThrow(/decimals/)
    expect(() => parseUnits('abc', 18)).toThrow()
  })
})
