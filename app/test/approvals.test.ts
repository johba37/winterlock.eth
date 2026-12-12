// Approvals (lib/approvals.ts): the calls that let someone take from the Safe, read exactly, with
// an unlimited amount said as such; the amount of a dapp's approval changed in the call's data and
// nowhere else; and a site's permits (EIP-2612, DAI's, Permit2's) read as the approvals they are.

import { type Address, type Hex, concat, encodeFunctionData, hashTypedData, parseAbi } from 'viem'
import { describe, expect, it } from 'vitest'
import { MAX_UINT160, PERMIT2, approvalOf, approvalUnlimited, approvalWarnings, editable, moreThanHeld, permitOf, permitUnlimited, permitWarnings, suppliesIn, unlimitedBy, when, withAmount } from '../src/lib/approvals'
import { typedMessage } from '../src/lib/dapp-ext'
import { MAX_UINT256, decode, safeTx, tokensOf } from '../src/lib/safe'

const SAFE = '0x7e3ad4Cd7d0f546c22aA19635066cfA859fD12c1' as Address
const TOKEN = '0x1c7D4B196Cb0C7B01d743Fbc6116a902379C7238' as Address
const NFT = '0x2222222222222222222222222222222222222222' as Address
const SPENDER = '0x1FD721fE2C564fFcf6Ef60ac7514fca1FeA056A2' as Address

const ABI = parseAbi([
  'function approve(address spender, uint256 amount) returns (bool)',
  'function increaseAllowance(address spender, uint256 addedValue) returns (bool)',
  'function decreaseAllowance(address spender, uint256 subtractedValue) returns (bool)',
  'function setApprovalForAll(address operator, bool approved)',
  'function transfer(address to, uint256 amount) returns (bool)',
])
const P2 = parseAbi(['function approve(address token, address spender, uint160 amount, uint48 expiration)'])

const approve = (amount: bigint) => encodeFunctionData({ abi: ABI, functionName: 'approve', args: [SPENDER, amount] })
const increase = (amount: bigint) => encodeFunctionData({ abi: ABI, functionName: 'increaseAllowance', args: [SPENDER, amount] })
const decrease = (amount: bigint) => encodeFunctionData({ abi: ABI, functionName: 'decreaseAllowance', args: [SPENDER, amount] })
const forAll = (on: boolean) => encodeFunctionData({ abi: ABI, functionName: 'setApprovalForAll', args: [SPENDER, on] })
const p2approve = (amount: bigint, expiration = 1_900_000_000) => encodeFunctionData({ abi: P2, functionName: 'approve', args: [TOKEN, SPENDER, amount, expiration] })
const call = (to: Address, data: Hex, value = 0n) => ({ to, value, data })

describe('approval calls', () => {
  it('reads approve, increaseAllowance, decreaseAllowance, setApprovalForAll and Permit2’s approve', () => {
    expect(approvalOf(call(TOKEN, approve(5n)))).toEqual({ kind: 'erc20', how: 'approve', token: TOKEN, spender: SPENDER, amount: 5n })
    expect(approvalOf(call(TOKEN, increase(7n)))).toEqual({ kind: 'erc20', how: 'increase', token: TOKEN, spender: SPENDER, amount: 7n })
    expect(approvalOf(call(TOKEN, decrease(3n)))).toEqual({ kind: 'erc20', how: 'decrease', token: TOKEN, spender: SPENDER, amount: 3n })
    expect(approvalOf(call(NFT, forAll(true)))).toEqual({ kind: 'all', collection: NFT, operator: SPENDER, approved: true })
    expect(approvalOf(call(NFT, forAll(false)))).toEqual({ kind: 'all', collection: NFT, operator: SPENDER, approved: false })
    expect(approvalOf(call(PERMIT2, p2approve(9n, 1_900_000_000)))).toEqual({ kind: 'permit2', token: TOKEN, spender: SPENDER, amount: 9n, expiration: 1_900_000_000n })
  })

  it('reads nothing else: other calls, ETH sent along, bytes after the call, Permit2’s approve elsewhere', () => {
    expect(approvalOf(call(TOKEN, encodeFunctionData({ abi: ABI, functionName: 'transfer', args: [SPENDER, 1n] })))).toBeUndefined()
    expect(approvalOf(call(TOKEN, approve(5n), 1n))).toBeUndefined()
    expect(approvalOf(call(TOKEN, concat([approve(5n), '0xdeadbeef'])))).toBeUndefined()
    expect(approvalOf(call(TOKEN, p2approve(9n)))).toBeUndefined()
    expect(approvalOf(call(PERMIT2, approve(5n)))).toBeUndefined()
    expect(approvalOf(call(TOKEN, '0x'))).toBeUndefined()
  })

  it('an amount of 2^256 - 1 or 2^160 - 1 is unlimited, and warned about; a decrease and a withdrawal aren’t', () => {
    expect(unlimitedBy(MAX_UINT256, 'token')).toBe('max')
    expect(unlimitedBy(MAX_UINT160, 'token')).toBe('max')
    expect(unlimitedBy(MAX_UINT160, 'permit2')).toBe('max')
    expect(unlimitedBy(MAX_UINT160 - 1n, 'token')).toBeUndefined()
    expect(unlimitedBy(10n ** 30n, 'token')).toBeUndefined()
    expect(unlimitedBy(MAX_UINT256, 'decrease')).toBeUndefined()
    expect(approvalWarnings(approvalOf(call(TOKEN, increase(MAX_UINT256)))!)).toEqual(['Unlimited allowance: the spender may take all of this token the Safe holds now or receives later, until the allowance is changed'])
    expect(approvalWarnings(approvalOf(call(TOKEN, decrease(MAX_UINT256)))!)).toEqual([])
    expect(approvalWarnings(approvalOf(call(TOKEN, increase(5n)))!)).toEqual([])
    expect(approvalWarnings(approvalOf(call(PERMIT2, p2approve(MAX_UINT160)))!)[0]).toMatch(/^Unlimited allowance through Permit2/)
    expect(approvalWarnings(approvalOf(call(NFT, forAll(true)))!)).toEqual(['The operator may transfer every item of this collection the Safe holds now or receives later, until the approval is withdrawn'])
    expect(approvalWarnings(approvalOf(call(NFT, forAll(false)))!)).toEqual([])
  })

  it('an amount above the token’s total supply is unlimited in practice; where the supply isn’t known, only the largest numbers are (#89)', () => {
    const SUPPLY = 10n ** 15n
    // the exact largest number: unlimited, the supply or not
    expect(unlimitedBy(MAX_UINT256, 'token', SUPPLY)).toBe('max')
    expect(unlimitedBy(MAX_UINT160, 'permit2', SUPPLY)).toBe('max')
    // one less: unlimited in practice where the supply is known, limited where it isn't
    expect(unlimitedBy(MAX_UINT256 - 1n, 'token', SUPPLY)).toBe('supply')
    expect(unlimitedBy(MAX_UINT256 - 1n, 'token')).toBeUndefined()
    expect(unlimitedBy(MAX_UINT160 - 1n, 'permit2', SUPPLY)).toBe('supply')
    // 10^40 of a token with a small supply
    expect(unlimitedBy(10n ** 40n, 'token', SUPPLY)).toBe('supply')
    expect(unlimitedBy(10n ** 40n, 'permit2', SUPPLY)).toBe('supply')
    // all of it that exists, exactly: not more than exists, so limited
    expect(unlimitedBy(SUPPLY, 'token', SUPPLY)).toBeUndefined()
    expect(unlimitedBy(SUPPLY + 1n, 'token', SUPPLY)).toBe('supply')
    // no supply known (the read failed or returned nothing): the exact test alone
    expect(unlimitedBy(10n ** 40n, 'token', undefined)).toBeUndefined()
    // a decrease only lowers an allowance
    expect(unlimitedBy(10n ** 40n, 'decrease', SUPPLY)).toBeUndefined()
    // the calls: their warnings and the decoder's, with the supplies the screen read
    const supplyOf = suppliesIn({ [TOKEN.toLowerCase()]: { supply: SUPPLY } })
    const big = approvalOf(call(TOKEN, approve(MAX_UINT256 - 1n)))!
    expect(approvalUnlimited(big, supplyOf)).toBe('supply')
    expect(approvalUnlimited(big)).toBeUndefined()
    expect(approvalWarnings(big, 'your wallet', supplyOf)).toEqual(['Unlimited allowance: the spender may take all of this token your wallet holds now or receives later, until the allowance is changed'])
    expect(approvalWarnings(big)).toEqual([])
    expect(approvalWarnings(approvalOf(call(TOKEN, decrease(10n ** 40n)))!, 'the Safe', supplyOf)).toEqual([])
    expect(approvalWarnings(approvalOf(call(PERMIT2, p2approve(10n ** 40n)))!, 'the Safe', supplyOf)[0]).toMatch(/^Unlimited allowance through Permit2/)
    expect(decode(safeTx({ to: TOKEN, data: approve(MAX_UINT256 - 1n), nonce: 0n }), SAFE, false, supplyOf).warnings).toEqual(approvalWarnings(big, 'the Safe', supplyOf))
    expect(decode(safeTx({ to: TOKEN, data: approve(MAX_UINT256 - 1n), nonce: 0n }), SAFE).warnings).toEqual([])
    // another token's supply doesn't count
    expect(approvalUnlimited(approvalOf(call(NFT, approve(10n ** 40n)))!, supplyOf)).toBeUndefined()
  })

  it('more than the Safe holds now: one line, where what it holds was read; not for an unlimited amount (#89)', () => {
    expect(moreThanHeld(6n, 'token', 5n)).toBe(true)
    expect(moreThanHeld(5n, 'token', 5n)).toBe(false)
    expect(moreThanHeld(6n, 'token', undefined)).toBe(false)
    expect(moreThanHeld(6n, 'decrease', 5n)).toBe(false)
    expect(moreThanHeld(6n, 'permit2', 0n)).toBe(true)
    // unlimited already: its warning says so
    expect(moreThanHeld(MAX_UINT256, 'token', 5n)).toBe(false)
    expect(moreThanHeld(10n ** 40n, 'token', 5n, 10n ** 15n)).toBe(false)
    expect(moreThanHeld(10n ** 40n, 'token', 5n)).toBe(true)
  })

  it('the decoder shows them: approve as an allowance (unlimited at 2^160 - 1 too), the others as approvals', () => {
    const a = decode(safeTx({ to: TOKEN, data: approve(MAX_UINT160), nonce: 0n }), SAFE)
    expect(a.decoded).toEqual({ kind: 'allowance', token: TOKEN, spender: SPENDER, amount: MAX_UINT160 })
    expect(a.warnings).toEqual(['Unlimited allowance: the spender may take all of this token the Safe holds now or receives later, until the allowance is changed'])
    const b = decode(safeTx({ to: PERMIT2, data: p2approve(MAX_UINT160), nonce: 0n }), SAFE)
    expect(b.decoded).toEqual({ kind: 'approval', approval: { kind: 'permit2', token: TOKEN, spender: SPENDER, amount: MAX_UINT160, expiration: 1_900_000_000n } })
    expect(b.warnings).toHaveLength(1)
    expect(b.warnings.join()).not.toMatch(/Not decoded/)
    expect(tokensOf(b.decoded)).toEqual([TOKEN])
    const c = decode(safeTx({ to: NFT, data: forAll(true), nonce: 0n }), SAFE)
    expect(c.decoded.kind).toBe('approval')
    expect(tokensOf(c.decoded)).toEqual([])
    // with ETH sent along it isn't one: shown raw, as before
    expect(decode(safeTx({ to: TOKEN, value: 1n, data: increase(1n), nonce: 0n }), SAFE).decoded.kind).toBe('raw')
  })
})

describe('changing the amount', () => {
  it('approve, increaseAllowance and Permit2’s approve: only the amount changes in the data', () => {
    const a = withAmount(call(TOKEN, approve(MAX_UINT256)), 1_500_000n)
    expect(a).toEqual(call(TOKEN, approve(1_500_000n)))
    expect(withAmount(call(TOKEN, increase(MAX_UINT256)), 2n).data).toBe(increase(2n))
    const p = withAmount(call(PERMIT2, p2approve(MAX_UINT160, 1_900_000_123)), 42n)
    expect(p.data).toBe(p2approve(42n, 1_900_000_123))
    expect(approvalOf(p)).toEqual({ kind: 'permit2', token: TOKEN, spender: SPENDER, amount: 42n, expiration: 1_900_000_123n })
    // back to 0 is a choice too
    expect(withAmount(call(TOKEN, approve(5n)), 0n).data).toBe(approve(0n))
    // other fields of the call stay
    const extra = { ...call(TOKEN, approve(5n)), note: 'kept' }
    expect(withAmount(extra, 1n).note).toBe('kept')
  })

  it('refuses what it can’t change: a decrease, a collection, another call, an amount the call can’t carry', () => {
    expect(editable(approvalOf(call(TOKEN, decrease(1n))))).toBe(false)
    expect(editable(approvalOf(call(NFT, forAll(true))))).toBe(false)
    expect(() => withAmount(call(TOKEN, decrease(5n)), 1n)).toThrow(/can’t be changed/)
    expect(() => withAmount(call(NFT, forAll(true)), 1n)).toThrow(/can’t be changed/)
    expect(() => withAmount(call(TOKEN, '0x'), 1n)).toThrow(/can’t be changed/)
    expect(() => withAmount(call(PERMIT2, p2approve(1n)), MAX_UINT160 + 1n)).toThrow(/doesn’t fit/)
    expect(() => withAmount(call(TOKEN, approve(1n)), -1n)).toThrow(/doesn’t fit/)
  })

  it('times as UTC to the minute', () => {
    expect(when(1_893_456_000n)).toBe('2030-01-01 00:00 UTC')
    expect(when(2n ** 48n - 1n)).toBe('after the year 9999')
  })
})

// --- permits ---

const DOMAIN_TYPE = [
  { name: 'name', type: 'string' },
  { name: 'version', type: 'string' },
  { name: 'chainId', type: 'uint256' },
  { name: 'verifyingContract', type: 'address' },
]
const P2_DOMAIN = { name: 'Permit2', chainId: 11155111, verifyingContract: PERMIT2 }
const P2_DOMAIN_TYPE = [
  { name: 'name', type: 'string' },
  { name: 'chainId', type: 'uint256' },
  { name: 'verifyingContract', type: 'address' },
]
const DETAILS = [
  { name: 'token', type: 'address' },
  { name: 'amount', type: 'uint160' },
  { name: 'expiration', type: 'uint48' },
  { name: 'nonce', type: 'uint48' },
]
const PERMISSIONS = [
  { name: 'token', type: 'address' },
  { name: 'amount', type: 'uint256' },
]

const EIP2612 = {
  types: {
    EIP712Domain: DOMAIN_TYPE,
    Permit: [
      { name: 'owner', type: 'address' },
      { name: 'spender', type: 'address' },
      { name: 'value', type: 'uint256' },
      { name: 'nonce', type: 'uint256' },
      { name: 'deadline', type: 'uint256' },
    ],
  },
  primaryType: 'Permit',
  domain: { name: 'USDC', version: '2', chainId: 11155111, verifyingContract: TOKEN },
  message: { owner: SAFE, spender: SPENDER, value: MAX_UINT256.toString(), nonce: '0', deadline: '1893456000' },
}

const DAI = {
  types: {
    EIP712Domain: DOMAIN_TYPE,
    Permit: [
      { name: 'holder', type: 'address' },
      { name: 'spender', type: 'address' },
      { name: 'nonce', type: 'uint256' },
      { name: 'expiry', type: 'uint256' },
      { name: 'allowed', type: 'bool' },
    ],
  },
  primaryType: 'Permit',
  domain: { name: 'Dai Stablecoin', version: '1', chainId: 11155111, verifyingContract: TOKEN },
  message: { holder: SAFE, spender: SPENDER, nonce: 3, expiry: 0, allowed: true },
}

const SINGLE = {
  types: {
    EIP712Domain: P2_DOMAIN_TYPE,
    PermitSingle: [
      { name: 'details', type: 'PermitDetails' },
      { name: 'spender', type: 'address' },
      { name: 'sigDeadline', type: 'uint256' },
    ],
    PermitDetails: DETAILS,
  },
  primaryType: 'PermitSingle',
  domain: P2_DOMAIN,
  message: { details: { token: TOKEN, amount: MAX_UINT160.toString(), expiration: '1900000000', nonce: '0' }, spender: SPENDER, sigDeadline: '1893456000' },
}

const BATCH = {
  ...SINGLE,
  types: { ...SINGLE.types, PermitBatch: [{ name: 'details', type: 'PermitDetails[]' }, ...SINGLE.types.PermitSingle.slice(1)] },
  primaryType: 'PermitBatch',
  message: {
    details: [
      { token: TOKEN, amount: '5', expiration: '1900000000', nonce: '0' },
      { token: NFT, amount: '6', expiration: '0', nonce: '1' },
    ],
    spender: SPENDER,
    sigDeadline: '1893456000',
  },
}

const TRANSFER_FIELDS = [
  { name: 'spender', type: 'address' },
  { name: 'nonce', type: 'uint256' },
  { name: 'deadline', type: 'uint256' },
]
const TRANSFER = {
  types: {
    EIP712Domain: P2_DOMAIN_TYPE,
    PermitTransferFrom: [{ name: 'permitted', type: 'TokenPermissions' }, ...TRANSFER_FIELDS],
    TokenPermissions: PERMISSIONS,
  },
  primaryType: 'PermitTransferFrom',
  domain: P2_DOMAIN,
  message: { permitted: { token: TOKEN, amount: '1000' }, spender: SPENDER, nonce: '77', deadline: '1893456000' },
}

const WITNESS = {
  types: {
    EIP712Domain: P2_DOMAIN_TYPE,
    PermitBatchWitnessTransferFrom: [{ name: 'permitted', type: 'TokenPermissions[]' }, ...TRANSFER_FIELDS, { name: 'witness', type: 'Order' }],
    TokenPermissions: PERMISSIONS,
    Order: [{ name: 'recipient', type: 'address' }],
  },
  primaryType: 'PermitBatchWitnessTransferFrom',
  domain: P2_DOMAIN,
  message: { permitted: [{ token: TOKEN, amount: MAX_UINT256.toString() }], spender: SPENDER, nonce: '1', deadline: '1893456000', witness: { recipient: SPENDER } },
}

describe('permits', () => {
  it('EIP-2612 and DAI’s: the token is the verifying contract', () => {
    expect(permitOf(EIP2612)).toEqual({ kind: 'eip2612', token: TOKEN, owner: SAFE, spender: SPENDER, value: MAX_UINT256, nonce: 0n, deadline: 1_893_456_000n })
    expect(permitOf(DAI)).toEqual({ kind: 'dai', token: TOKEN, holder: SAFE, spender: SPENDER, allowed: true, nonce: 3n, expiry: 0n })
    expect(permitWarnings(permitOf(EIP2612)!, SAFE)).toEqual(['Unlimited allowance: the spender may take all of this token the Safe holds now or receives later, until the allowance is changed'])
    expect(permitWarnings(permitOf(DAI)!, SAFE)).toEqual(['Unlimited allowance: the spender may take all of this token the Safe holds now or receives later, until the allowance is changed'])
    expect(permitWarnings(permitOf({ ...DAI, message: { ...DAI.message, allowed: false } })!, SAFE)).toEqual([])
    expect(permitWarnings(permitOf({ ...EIP2612, message: { ...EIP2612.message, value: '5' } })!, SAFE)).toEqual([])
    // a holder that isn't this Safe is said
    expect(permitWarnings(permitOf({ ...EIP2612, message: { ...EIP2612.message, owner: SPENDER, value: '5' } })!, SAFE)).toEqual([`It names ${SPENDER} as the holder of the tokens, not this Safe`])
  })

  it('Permit2’s allowance permits, one token or several', () => {
    expect(permitOf(SINGLE)).toEqual({ kind: 'permit2', spender: SPENDER, details: [{ token: TOKEN, amount: MAX_UINT160, expiration: 1_900_000_000n }], sigDeadline: 1_893_456_000n })
    expect(permitWarnings(permitOf(SINGLE)!, SAFE)[0]).toMatch(/^Unlimited allowance through Permit2/)
    const b = permitOf(BATCH)
    expect(b?.kind === 'permit2' && b.details.map((d) => [d.token, d.amount, d.expiration])).toEqual([
      [TOKEN, 5n, 1_900_000_000n],
      [NFT, 6n, 0n],
    ])
    expect(permitWarnings(b!, SAFE)).toEqual([])
  })

  it('Permit2’s transfer permits, with a witness too', () => {
    expect(permitOf(TRANSFER)).toEqual({ kind: 'permit2-transfer', spender: SPENDER, permitted: [{ token: TOKEN, amount: 1000n }], nonce: 77n, deadline: 1_893_456_000n })
    const w = permitOf(WITNESS)
    expect(w).toEqual({ kind: 'permit2-transfer', spender: SPENDER, permitted: [{ token: TOKEN, amount: MAX_UINT256 }], nonce: 1n, deadline: 1_893_456_000n, witness: 'Order' })
    expect(permitWarnings(w!, SAFE)).toEqual(['Unlimited amount: the spender may take, in one transfer, all of this token the Safe lets Permit2 move'])
  })

  it('an unlimited permit is said for the member’s own wallet in its words, and is held to sign (#80)', () => {
    expect(permitWarnings(permitOf(EIP2612)!, SAFE, true)).toEqual(['Unlimited allowance: the spender may take all of this token your wallet holds now or receives later, until the allowance is changed'])
    expect(permitWarnings(permitOf({ ...EIP2612, message: { ...EIP2612.message, owner: SPENDER, value: '5' } })!, SAFE, true)).toEqual([`It names ${SPENDER} as the holder of the tokens, not your wallet`])
    expect(permitWarnings(permitOf(SINGLE)!, SAFE, true)[0]).toBe('Unlimited allowance through Permit2: the spender may take all of this token your wallet lets Permit2 move, until the approval expires')
    expect(approvalWarnings(approvalOf(call(TOKEN, approve(MAX_UINT256)))!, 'your wallet')).toEqual([
      'Unlimited allowance: the spender may take all of this token your wallet holds now or receives later, until the allowance is changed',
    ])
    // decode words them for "the Safe", as approvalWarnings does without `it`
    expect(decode(safeTx({ ...call(TOKEN, approve(MAX_UINT256)), nonce: 0n }), SAFE).warnings).toEqual(approvalWarnings(approvalOf(call(TOKEN, approve(MAX_UINT256)))!))
    // unlimited: held to sign
    expect(permitUnlimited(permitOf(EIP2612)!)).toBe(true)
    expect(permitUnlimited(permitOf(DAI)!)).toBe(true)
    expect(permitUnlimited(permitOf(SINGLE)!)).toBe(true)
    expect(permitUnlimited(permitOf(WITNESS)!)).toBe(true)
    // a limited one, or a DAI permit that withdraws: signed with the ordinary Sign
    expect(permitUnlimited(permitOf({ ...EIP2612, message: { ...EIP2612.message, value: '5' } })!)).toBe(false)
    expect(permitUnlimited(permitOf({ ...DAI, message: { ...DAI.message, allowed: false } })!)).toBe(false)
    expect(permitUnlimited(permitOf(BATCH)!)).toBe(false)
    expect(permitUnlimited(permitOf(TRANSFER)!)).toBe(false)
  })

  it('a permit for more than the token’s total supply is unlimited in practice: warned of and held (#89)', () => {
    const supplyOf = suppliesIn({ [TOKEN.toLowerCase()]: { supply: 10n ** 15n } })
    const almost = permitOf({ ...EIP2612, message: { ...EIP2612.message, value: (MAX_UINT256 - 1n).toString() } })!
    expect(permitUnlimited(almost, supplyOf)).toBe(true)
    expect(permitUnlimited(almost)).toBe(false)
    expect(permitWarnings(almost, SAFE, true, supplyOf)).toEqual(['Unlimited allowance: the spender may take all of this token your wallet holds now or receives later, until the allowance is changed'])
    expect(permitWarnings(almost, SAFE)).toEqual([])
    // Permit2's batch: one amount above its token's supply is enough; the other token's isn't known
    const batch = permitOf({ ...BATCH, message: { ...BATCH.message, details: [{ ...BATCH.message.details[0], amount: (10n ** 40n).toString() }, BATCH.message.details[1]] } })!
    expect(permitUnlimited(batch, supplyOf)).toBe(true)
    expect(permitWarnings(batch, SAFE, false, supplyOf)[0]).toMatch(/^Unlimited allowance through Permit2/)
    // a transfer permit's amount, and the amount equal to the supply
    const transfer = permitOf({ ...TRANSFER, message: { ...TRANSFER.message, permitted: { ...TRANSFER.message.permitted, amount: (10n ** 15n + 1n).toString() } } })!
    expect(permitWarnings(transfer, SAFE, false, supplyOf)).toEqual(['Unlimited amount: the spender may take, in one transfer, all of this token the Safe lets Permit2 move'])
    expect(permitUnlimited(permitOf({ ...EIP2612, message: { ...EIP2612.message, value: (10n ** 15n).toString() } })!, supplyOf)).toBe(false)
    // DAI's stays as it is: all or nothing
    expect(permitUnlimited(permitOf({ ...DAI, message: { ...DAI.message, allowed: false } })!, supplyOf)).toBe(false)
  })

  it('anything else isn’t read as a permit', () => {
    // Permit2's shape for another contract
    expect(permitOf({ ...SINGLE, domain: { ...P2_DOMAIN, verifyingContract: TOKEN } })).toBeUndefined()
    // fields in another order, or another type
    expect(permitOf({ ...EIP2612, types: { ...EIP2612.types, Permit: [...EIP2612.types.Permit].reverse() } })).toBeUndefined()
    expect(permitOf({ ...SINGLE, types: { ...SINGLE.types, PermitDetails: DETAILS.map((d) => (d.name === 'amount' ? { ...d, type: 'uint256' } : d)) } })).toBeUndefined()
    // values that aren't what the types say
    expect(permitOf({ ...EIP2612, message: { ...EIP2612.message, spender: 'bob' } })).toBeUndefined()
    expect(permitOf({ ...EIP2612, message: { ...EIP2612.message, value: '-1' } })).toBeUndefined()
    expect(permitOf({ ...SINGLE, message: { ...SINGLE.message, details: { ...SINGLE.message.details, amount: (MAX_UINT160 + 1n).toString() } } })).toBeUndefined()
    expect(permitOf({ ...DAI, message: { ...DAI.message, allowed: 'yes' } })).toBeUndefined()
    // a fifth field that isn't a witness
    expect(permitOf({ ...TRANSFER, types: { ...TRANSFER.types, PermitTransferFrom: [...TRANSFER.types.PermitTransferFrom, { name: 'extra', type: 'uint256' }] } })).toBeUndefined()
    expect(permitOf({ types: {}, primaryType: 'Mail', domain: {}, message: {} })).toBeUndefined()
  })

  it('the panel’s typed data carries the permit; the hash is EIP-712’s as before, nothing refused', () => {
    for (const td of [EIP2612, DAI, SINGLE, BATCH, TRANSFER, WITNESS]) {
      const { hash, view } = typedMessage([SAFE, JSON.stringify(td)], SAFE, 11155111)
      expect(hash).toBe(hashTypedData(td as any))
      expect(view.typed?.permit).toEqual(permitOf(td))
    }
    const mail = { types: { Mail: [{ name: 'text', type: 'string' }] }, primaryType: 'Mail', domain: { chainId: 11155111 }, message: { text: 'hi' } }
    expect(typedMessage([SAFE, mail], SAFE, 11155111).view.typed?.permit).toBeUndefined()
  })
})
