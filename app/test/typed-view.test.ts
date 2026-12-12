// A site's typed data as the message screen lists it (lib/typed-view.ts, #81): the domain's chain by
// its name, the site's Safe and Permit2 named, the largest number a field holds as unlimited, a time
// field as a date, nested structs and arrays under their names, and values that don't fit their
// type shown as they are.

import { type Address, getAddress } from 'viem'
import { describe, expect, it } from 'vitest'
import { PERMIT2 } from '../src/lib/approvals'
import { MAX_ROWS, cut, domainRows, messageRows, valueOf } from '../src/lib/typed-view'

const SAFE = getAddress('0x41C4e128Bad211af4D37251d8E34dfCaBDFc6161')
const TOKEN = getAddress('0x1c7D4B196Cb0C7B01d743Fbc6116a902379C7238')
const SPENDER = getAddress('0x1FD721fE2C564fFcf6Ef60ac7514fca1FeA056A2')
const MAX = (2n ** 256n - 1n).toString()

describe('the typed data’s fields, named', () => {
  it('the domain: chainId as its chain, the verifying contract named where it can be', () => {
    expect(domainRows({ name: 'USDC', version: '2', chainId: 11155111, verifyingContract: TOKEN }, SAFE)).toEqual([
      { label: 'name', depth: 1, value: { kind: 'text', text: 'USDC' } },
      { label: 'version', depth: 1, value: { kind: 'text', text: '2' } },
      { label: 'chainId', depth: 1, value: { kind: 'chain', name: 'Sepolia', raw: '11155111' } },
      { label: 'verifyingContract', depth: 1, value: { kind: 'address', address: TOKEN } },
    ])
    expect(domainRows({ name: 'Permit2', chainId: '0xaa36a7', verifyingContract: PERMIT2.toLowerCase() }, SAFE)[2]).toEqual({
      label: 'verifyingContract',
      depth: 1,
      value: { kind: 'address', address: PERMIT2, name: 'Permit2' },
    })
    // a chain the app doesn't know stays a number
    expect(domainRows({ chainId: 1 }, SAFE)).toEqual([{ label: 'chainId', depth: 1, value: { kind: 'chain', name: 'Ethereum', raw: '1' } }])
    expect(domainRows({ chainId: 999999 }, SAFE)).toEqual([{ label: 'chainId', depth: 1, value: { kind: 'number', raw: '999999' } }])
  })

  it('an EIP-2612 permit: your wallet, unlimited, and the deadline as a date', () => {
    const types = {
      Permit: [
        { name: 'owner', type: 'address' },
        { name: 'spender', type: 'address' },
        { name: 'value', type: 'uint256' },
        { name: 'nonce', type: 'uint256' },
        { name: 'deadline', type: 'uint256' },
      ],
    }
    expect(messageRows(types, 'Permit', { owner: SAFE.toLowerCase(), spender: SPENDER, value: MAX, nonce: '0', deadline: '1893456000' }, SAFE)).toEqual([
      { label: 'owner', depth: 1, value: { kind: 'address', address: SAFE, own: true } },
      { label: 'spender', depth: 1, value: { kind: 'address', address: SPENDER } },
      { label: 'value', depth: 1, value: { kind: 'unlimited', raw: MAX } },
      { label: 'nonce', depth: 1, value: { kind: 'number', raw: '0' } },
      { label: 'deadline', depth: 1, value: { kind: 'date', date: '2030-01-01 00:00 UTC', raw: '1893456000' } },
    ])
  })

  it('nested structs and arrays under their names: Permit2’s batch', () => {
    const types = {
      PermitBatch: [
        { name: 'details', type: 'PermitDetails[]' },
        { name: 'spender', type: 'address' },
        { name: 'sigDeadline', type: 'uint256' },
      ],
      PermitDetails: [
        { name: 'token', type: 'address' },
        { name: 'amount', type: 'uint160' },
        { name: 'expiration', type: 'uint48' },
        { name: 'nonce', type: 'uint48' },
      ],
    }
    const rows = messageRows(types, 'PermitBatch', { details: [{ token: TOKEN, amount: (2n ** 160n - 1n).toString(), expiration: (2n ** 48n - 1n).toString(), nonce: 0 }], spender: SPENDER, sigDeadline: '1900000000' }, SAFE)
    expect(rows.map((r) => [r.label, r.depth, r.value?.kind])).toEqual([
      ['details', 1, undefined],
      ['details[0]', 2, undefined],
      ['token', 3, 'address'],
      ['amount', 3, 'unlimited'],
      ['expiration', 3, 'date'],
      ['nonce', 3, 'number'],
      ['spender', 1, 'address'],
      ['sigDeadline', 1, 'date'],
    ])
    expect(rows[4].value).toEqual({ kind: 'date', date: 'after the year 9999', raw: String(2n ** 48n - 1n) })
  })

  it('names values only where their type and name say so', () => {
    // a small number in a time field is a number; a large one in another field isn't a date
    expect(valueOf('uint256', 'deadline', '0', SAFE)).toEqual({ kind: 'number', raw: '0' })
    expect(valueOf('uint256', 'amount', '1893456000', SAFE)).toEqual({ kind: 'number', raw: '1893456000' })
    // the largest of a small type isn't "unlimited"; a signed one never is
    expect(valueOf('uint8', 'operation', '255', SAFE)).toEqual({ kind: 'number', raw: '255' })
    expect(valueOf('int256', 'delta', MAX, SAFE)).toEqual({ kind: 'number', raw: MAX })
    expect(valueOf('uint128', 'amount', (2n ** 128n - 1n).toString(), SAFE)).toEqual({ kind: 'unlimited', raw: (2n ** 128n - 1n).toString() })
    // chainId named in the domain only
    expect(valueOf('uint256', 'chainId', '11155111', SAFE)).toEqual({ kind: 'number', raw: '11155111' })
    // bytes, bools, and what doesn't fit its type
    expect(valueOf('bytes', 'data', '0xABCD', SAFE)).toEqual({ kind: 'bytes', hex: '0xabcd', size: 2 })
    expect(valueOf('bool', 'allowed', true, SAFE)).toEqual({ kind: 'bool', value: true })
    expect(valueOf('address', 'to', 'not an address', SAFE)).toEqual({ kind: 'odd', raw: 'not an address' })
    expect(valueOf('uint256', 'value', 'ten', SAFE)).toEqual({ kind: 'odd', raw: 'ten' })
    // a site's text: hidden characters marked (lib/dapp.ts, printable)
    expect(valueOf('string', 'contents', 'a‮b', SAFE)).toEqual({ kind: 'text', text: 'a·b' })
  })

  it(`stops at ${MAX_ROWS} rows: the rest are in the raw JSON`, () => {
    const types = { Many: [{ name: 'items', type: 'address[]' }] }
    const rows = messageRows(types, 'Many', { items: Array.from({ length: 300 }, () => SPENDER as Address) }, SAFE)
    expect(rows).toHaveLength(MAX_ROWS)
    expect(cut(rows)).toBe(true)
    expect(cut(messageRows(types, 'Many', { items: [SPENDER] }, SAFE))).toBe(false)
  })
})
