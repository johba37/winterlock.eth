// The published keys (src/lib/devkeys.ts): every address derived again from its phrase or number.

import { mnemonicToAccount, privateKeyToAccount } from 'viem/accounts'
import { describe, expect, it } from 'vitest'
import { PUBLISHED_KEYS, publishedKey } from '../src/lib/devkeys'

describe('published keys', () => {
  it('each list: the accounts of its phrase (m/44’/60’/0’/0/i), or the keys 1, 2, 3, ...', () => {
    for (const l of PUBLISHED_KEYS) {
      const derived = l.addresses.map((_, i) =>
        l.phrase ? mnemonicToAccount(l.phrase, { addressIndex: i }).address : privateKeyToAccount(`0x${(i + 1).toString(16).padStart(64, '0')}`).address,
      )
      expect(l.addresses, l.name).toEqual(derived)
    }
  })

  it('the lists the result names, and the first accounts as their tools print them', () => {
    expect(PUBLISHED_KEYS.map((l) => [l.name, l.addresses.length])).toEqual([
      ['Hardhat’s and Anvil’s default accounts', 20],
      ['Ganache’s deterministic accounts', 10],
      ['Truffle Develop’s accounts', 10],
      ['the accounts of the BIP-39 test phrase “abandon … about”', 10],
      ['the keys that are the numbers 1 to 10', 10],
    ])
    expect(PUBLISHED_KEYS.map((l) => l.addresses[0])).toEqual([
      '0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266',
      '0x90F8bf6A479f320ead074411a4B0e7944Ea8c9C1',
      '0x627306090abaB3A6e1400e9345bC60c78a8BEf57',
      '0x9858EfFD232B4033E47d90003D41EC34EcaEda94',
      '0x7E5F4552091A69125d5DfCb7b8C2659029395Bdf',
    ])
  })

  it('looked up in any case; an address in no list has none', () => {
    expect(publishedKey('0xf39fd6e51aad88f6f4ce6ab8827279cfffb92266')).toBe('Hardhat’s and Anvil’s default accounts')
    expect(publishedKey('0x7E5F4552091A69125D5DFCB7B8C2659029395BDF')).toBe('the keys that are the numbers 1 to 10')
    expect(publishedKey('0x8db6B632D743aef641146DC943acb64957155388')).toBeUndefined()
    const all = PUBLISHED_KEYS.flatMap((l) => l.addresses.map((a) => a.toLowerCase()))
    expect(new Set(all).size).toBe(all.length)
  })
})
