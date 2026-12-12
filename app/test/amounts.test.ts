// Amounts for reading (lib/amounts.ts, and its variants in lib/safe.ts): about six
// significant digits, what leaves rounded up, balances down, fees and "at most" amounts three
// significant digits rounded up (#83), the exact amount kept for the title and data-value.

import { describe, expect, it } from 'vitest'
import { FEE_SIGNIFICANT, SIGNIFICANT, amountAttrs, exactUnits, feeUnits, outUnits, roundUnits } from '../src/lib/amounts'
import { fmtBalance, fmtFee, fmtOut, formatUnits } from '../src/lib/safe'

const ETH = 10n ** 18n

describe('rounding an amount for reading', () => {
  it(`keeps ${SIGNIFICANT} significant digits: what leaves up, a balance down, anything else to the nearest`, () => {
    // the relayer's fee from the recording of #76
    const fee = 1_056_737_889_883_562n
    expect(roundUnits(fee, 18, 'up')).toBe('0.00105674')
    expect(roundUnits(fee, 18, 'down')).toBe('0.00105673')
    expect(roundUnits(fee, 18, 'near')).toBe('0.00105674')
    expect(fmtOut(fee, 18)).toBe('0.00105674')
    expect(fmtBalance(fee, 18)).toBe('0.00105673')
    expect(formatUnits(fee, 18)).toBe('0.00105674')
    // to the nearest: half away from zero
    expect(roundUnits(1_234_565n, 6, 'near')).toBe('1.23457')
    expect(roundUnits(1_234_564n, 6, 'near')).toBe('1.23456')
  })

  it(`shows a fee and an “at most” with ${FEE_SIGNIFICANT} significant digits, rounded up (#83)`, () => {
    expect(fmtFee(1_056_737_889_883_562n, 18)).toBe('0.00106')
    // the relayer's fees from the recording of #83, close quotes for the same kind of transfer
    expect(feeUnits(878_715_000_000_000n, 18)).toBe('0.000879')
    expect(feeUnits(878_295_000_000_000n, 18)).toBe('0.000879')
    expect(feeUnits(878_000_000_000_000n, 18)).toBe('0.000878')
    expect(feeUnits(878_000_000_000_001n, 18)).toBe('0.000879')
    // in USDC; the whole part keeps its digits; below 0.000001, "less than"
    expect(fmtFee(620_001n, 6)).toBe('0.621')
    expect(fmtFee(1_234_500_000n, 6)).toBe('1,235')
    expect(fmtFee(1_000_000n, 6)).toBe('1')
    expect(fmtFee(999_999_999_999n, 18)).toBe('less than 0.000001')
    expect(fmtFee(0n, 18)).toBe('0')
  })

  it('leaves an amount that has no more digits as it is, whichever the rounding', () => {
    for (const how of ['up', 'down', 'near'] as const) {
      expect(roundUnits(3n * 10n ** 16n, 18, how)).toBe('0.03')
      expect(roundUnits(25_000_000n, 6, how)).toBe('25')
      expect(roundUnits(123_456n, 3, how)).toBe('123.456')
    }
  })

  it('shows 0 as 0', () => {
    for (const how of ['up', 'down', 'near'] as const) expect(roundUnits(0n, 18, how)).toBe('0')
    expect(fmtBalance(0n, 18)).toBe('0')
  })

  it('never shows a tiny amount as 0: its first digits stay', () => {
    expect(roundUnits(1n, 18, 'down')).toBe('0.000000000000000001')
    expect(roundUnits(1n, 18, 'up')).toBe('0.000000000000000001')
    expect(roundUnits(1_234_567_891n, 18, 'down')).toBe('0.00000000123456')
    expect(roundUnits(1_234_567_891n, 18, 'up')).toBe('0.00000000123457')
    expect(fmtBalance(999_999_999n, 18)).toBe('0.000000000999999')
  })

  it('shows what leaves below 0.000001 as “less than 0.000001”, never 0; from there up, rounded up', () => {
    expect(outUnits(1n, 18)).toBe('less than 0.000001')
    expect(outUnits(999_999_999_999n, 18)).toBe('less than 0.000001')
    expect(fmtFee(1_234_567_891n, 18)).toBe('less than 0.000001')
    expect(outUnits(10n ** 12n, 18)).toBe('0.000001')
    expect(outUnits(10n ** 12n + 1n, 18)).toBe('0.00000100001')
    // a token's smallest unit at 6 decimals or fewer is never below it
    expect(outUnits(1n, 6)).toBe('0.000001')
    expect(outUnits(1n, 0)).toBe('1')
    expect(outUnits(0n, 18)).toBe('0')
    expect(outUnits(1_056_737_889_883_562n, 18)).toBe('0.00105674')
    // what comes in or is held: rounded down, its first digits kept
    expect(fmtBalance(1n, 18)).toBe('0.000000000000000001')
  })

  it('keeps every digit of a large amount’s whole part, and rounds its fraction away', () => {
    const big = 1_234_567n * ETH + 891n * 10n ** 15n
    expect(roundUnits(big, 18, 'down')).toBe('1,234,567')
    expect(roundUnits(big, 18, 'up')).toBe('1,234,568')
    expect(roundUnits(big, 18, 'near')).toBe('1,234,568')
    expect(fmtBalance(123_456n * ETH + ETH / 2n, 18)).toBe('123,456')
    // the whole part rounds up into a new digit
    expect(roundUnits(999_999_999n, 3, 'up')).toBe('1,000,000')
    expect(roundUnits(9_999_995n, 6, 'near')).toBe('10')
    // whole units (an id, a count): never rounded
    expect(formatUnits(123_456_789_012n, 0)).toBe('123,456,789,012')
  })

  it('rounds a negative amount by its size', () => {
    expect(roundUnits(-1_056_737_889_883_562n, 18, 'up')).toBe('-0.00105674')
    expect(roundUnits(-1_056_737_889_883_562n, 18, 'down')).toBe('-0.00105673')
  })

  it('balances in ETH round down', () => {
    expect(fmtBalance(49_999_999_999_999_999n, 18)).toBe('0.0499999')
    expect(fmtBalance(5n * 10n ** 16n, 18)).toBe('0.05')
  })

  it('keeps the exact amount for the title and data-value', () => {
    expect(exactUnits(1_056_737_889_883_562n, 18)).toBe('0.001056737889883562')
    expect(exactUnits(1_234_567_890n, 6)).toBe('1,234.56789')
    expect(exactUnits(42n, 0)).toBe('42')
    expect(amountAttrs(1_056_737_889_883_562n, 18, 'ETH')).toEqual({ title: '0.001056737889883562 ETH', 'data-value': '1056737889883562' })
    expect(amountAttrs(100_000_000n, 6, 'TST')).toEqual({ title: '100 TST', 'data-value': '100000000' })
  })
})
