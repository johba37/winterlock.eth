import { getAddress, zeroAddress } from 'viem'
import { describe, expect, it } from 'vitest'
import { safeTx } from '../../app/src/lib/safe.ts'
import { parseUsd } from '../src/config.ts'
import { covers, currencyOf, fieldsFor, leastPaidUsd, mostPaid, totalFor, usdToWei, weiToUsd } from '../src/terms.ts'

const ETH_USD = 1_443_00000000n // $1,443 with 8 decimals
const PRICING = { feeUsd: 500_000n, gasFactorPercent: 200n }
const FEE = getAddress('0x00000000000000000000000000000000000fee00')
const USDC = getAddress('0x1c7D4B196Cb0C7B01d743Fbc6116a902379C7238')

describe('dollars and wei', () => {
  it('converts at the feed’s price, rounding up', () => {
    // 1 ETH at $1,443 is 1,443 dollars, in millionths
    expect(weiToUsd(10n ** 18n, ETH_USD)).toBe(1_443_000_000n)
    expect(weiToUsd(1n, ETH_USD)).toBe(1n)
    expect(weiToUsd(0n, ETH_USD)).toBe(0n)
    // 50 cents is 0.000346500… ETH
    expect(usdToWei(500_000n, ETH_USD)).toBe(346_500_346_500_347n)
    expect(weiToUsd(usdToWei(500_000n, ETH_USD), ETH_USD)).toBe(500_001n)
  })

  it('reads the fee from the settings', () => {
    expect(parseUsd('0.50')).toBe(500_000n)
    expect(parseUsd('1')).toBe(1_000_000n)
    expect(parseUsd('0.000001')).toBe(1n)
    expect(() => parseUsd('0.0000001')).toThrow()
    expect(() => parseUsd('-1')).toThrow()
  })
})

describe('the total', () => {
  // the design's example: about 0.2M gas at a base fee of 0.18 gwei and ETH at $1,443
  const gas = 200_000n
  const price = 180_000_000n

  it('in USDC: the gas at twice today’s price, plus 50 cents', () => {
    const t = totalFor(gas, price, ETH_USD, 'USDC', PRICING)
    // 0.2M × 0.36 gwei = 72,000 gwei = $0.103896
    expect(t.gasPart).toBe(103_896n)
    expect(t.fee).toBe(500_000n)
    expect(t.total).toBe(603_896n)
  })

  it('in ETH: the same sum, the fee converted at the quote’s price', () => {
    const t = totalFor(gas, price, ETH_USD, 'ETH', PRICING)
    expect(t.gasPart).toBe(72_000_000_000_000n)
    expect(t.fee).toBe(usdToWei(500_000n, ETH_USD))
    expect(t.total).toBe(t.gasPart + t.fee)
  })

  it('needs a price', () => {
    expect(() => totalFor(gas, price, 0n, 'USDC', PRICING)).toThrow()
  })
})

describe('the refund fields', () => {
  it('make the total the most the Safe pays, at 1 unit per gas', () => {
    const f = fieldsFor(603_896n, 70_000n, USDC, FEE, 520_000n)
    expect(f).toEqual({ safeTxGas: 70_000n, baseGas: 533_896n, gasPrice: 1n, gasToken: USDC, refundReceiver: FEE })
    expect(mostPaid(f)).toBe(603_896n)
  })

  it('keep at least the fee and the gas besides the call in baseGas, where safeTxGas outweighs the gas part', () => {
    // gas nearly free (Sepolia): the total is about the fee, safeTxGas 40,000 units ($0.04)
    const cheap = fieldsFor(500_090n, 40_000n, USDC, FEE, 500_050n)
    expect(cheap.baseGas).toBe(500_050n)
    expect(leastPaidUsd(safeTx({ to: FEE, nonce: 0n, ...cheap }), 'USDC', ETH_USD)).toBeGreaterThanOrEqual(500_000n)
    expect(mostPaid(cheap)).toBe(540_050n)
    // a call that needs more gas than the total has units
    const heavy = fieldsFor(600_000n, 1_510_000n, USDC, FEE, 520_000n)
    expect(heavy.baseGas).toBe(520_000n)
    expect(mostPaid(heavy)).toBe(2_030_000n)
  })

  it('are recognised as this relayer’s, and other terms are not', () => {
    const to = getAddress('0x000000000000000000000000000000000000bEEF')
    const ok = safeTx({ to, nonce: 3n, ...fieldsFor(603_896n, 70_000n, USDC, FEE, 0n) })
    expect(currencyOf(ok, FEE, USDC)).toBe('USDC')
    expect(currencyOf({ ...ok, gasToken: zeroAddress }, FEE, USDC)).toBe('ETH')
    expect(currencyOf({ ...ok, gasToken: to }, FEE, USDC)).toEqual({ not: expect.stringContaining('takes USDC') })
    expect(currencyOf({ ...ok, gasPrice: 2n }, FEE, USDC)).toEqual({ not: expect.stringContaining('1 smallest unit') })
    expect(currencyOf({ ...ok, refundReceiver: to }, FEE, USDC)).toEqual({ not: expect.stringContaining('not to this relayer') })
  })
})

describe('sending pays', () => {
  const to = getAddress('0x000000000000000000000000000000000000bEEF')
  const usdcTx = safeTx({ to, nonce: 0n, ...fieldsFor(603_896n, 70_000n, USDC, FEE, 0n) })

  it('counts only baseGas as sure: the call may use less gas than safeTxGas', () => {
    expect(leastPaidUsd(usdcTx, 'USDC', ETH_USD)).toBe(533_896n)
  })

  it('when the least payment covers today’s gas and the fee', () => {
    // 200,000 gas at 0.18 gwei: $0.051948
    expect(covers(usdcTx, 'USDC', 200_000n * 180_000_000n, ETH_USD, 500_000n)).toBe(false)
    // the least payment leaves 33,896 millionths for gas: 0.05 gwei per gas is $0.014430
    expect(covers(usdcTx, 'USDC', 200_000n * 50_000_000n, ETH_USD, 500_000n)).toBe(true)
  })

  it('in ETH, at the price of the day', () => {
    const t = totalFor(200_000n, 180_000_000n, ETH_USD, 'ETH', PRICING)
    const ethTx = safeTx({ to, nonce: 0n, ...fieldsFor(t.total, 70_000n, zeroAddress, FEE, 0n) })
    // at the quote's own gas price: the gas part is twice the cost
    expect(covers(ethTx, 'ETH', 200_000n * 180_000_000n, ETH_USD, 500_000n)).toBe(true)
    // gas three times as dear: the refund no longer covers it and the fee
    expect(covers(ethTx, 'ETH', 3n * 200_000n * 180_000_000n, ETH_USD, 500_000n)).toBe(false)
  })
})
