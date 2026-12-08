// The relayer's terms: one total, the gas at a multiple of today's price plus a flat fee, written
// into a Safe transaction's refund fields before the owners sign.
//
// The Safe pays (the gas its inner call used + baseGas) × gasPrice in gasToken to refundReceiver
// (Safe.sol, handlePayment; for ETH at the lower of gasPrice and the transaction's own price). The
// relayer signs nothing: the owners sign these fields with the rest of the transaction, so nobody
// can change them afterwards. With gasPrice 1 smallest unit (a millionth of a USDC, or 1 wei) and
// baseGas = total − safeTxGas, the most the Safe pays is the total, whatever gas costs on the day
// it is sent: its inner call can use at most safeTxGas, plus the call's own overhead of a few
// thousand units. When the inner call needs more gas than the total has units (a big call paid in
// USDC: a million gas is a dollar at this rate), baseGas is zero and the most is safeTxGas.

import { type Address, isAddressEqual, zeroAddress } from 'viem'
import type { SafeTx } from '../../app/src/lib/safe.ts'

export type Currency = 'USDC' | 'ETH'

/** USDC and the fee are in millionths of a dollar; Chainlink's ETH/USD has 8 decimals. */
export const USD_DECIMALS = 6
export const PRICE_DECIMALS = 8
export const ETH_DECIMALS = 18

// wei × price (8 decimals) / 10^18 is dollars with 8 decimals; / 10^2 more gives millionths
const WEI_USD_SCALE = 10n ** 20n

const ceilDiv = (a: bigint, b: bigint) => (a + b - 1n) / b

/** Wei in millionths of a dollar at `ethUsd` (8 decimals), rounded up. */
export const weiToUsd = (wei: bigint, ethUsd: bigint): bigint => ceilDiv(wei * ethUsd, WEI_USD_SCALE)

/** Millionths of a dollar in wei at `ethUsd` (8 decimals), rounded up. */
export const usdToWei = (usd: bigint, ethUsd: bigint): bigint => ceilDiv(usd * WEI_USD_SCALE, ethUsd)

export interface Pricing {
  /** the fee per transaction, in millionths of a dollar */
  feeUsd: bigint
  /** the gas part's multiple of today's gas price, in percent */
  gasFactorPercent: bigint
}

export interface Total {
  currency: Currency
  /** in the currency's smallest unit */
  total: bigint
  gasPart: bigint
  fee: bigint
}

/**
 * The total for a transaction of `gas` at `gasPrice` wei per gas: the gas at gasFactor × that
 * price, plus the fee, in the currency's smallest unit, rounded up.
 */
export function totalFor(gas: bigint, gasPrice: bigint, ethUsd: bigint, currency: Currency, p: Pricing): Total {
  if (ethUsd <= 0n) throw new Error('no ETH price')
  const gasWei = ceilDiv(gas * gasPrice * p.gasFactorPercent, 100n)
  if (currency === 'USDC') {
    const gasPart = weiToUsd(gasWei, ethUsd)
    return { currency, total: gasPart + p.feeUsd, gasPart, fee: p.feeUsd }
  }
  const fee = usdToWei(p.feeUsd, ethUsd)
  return { currency, total: gasWei + fee, gasPart: gasWei, fee }
}

export interface RefundFields {
  safeTxGas: bigint
  baseGas: bigint
  gasPrice: bigint
  gasToken: Address
  refundReceiver: Address
}

/**
 * The refund fields for `total`, paid in `token` (zero for ETH) to `receiver`. The Safe pays baseGas
 * whatever the inner call uses, and the call's gas at 1 unit per gas on top, up to safeTxGas. So
 * baseGas is the total less safeTxGas, but never less than `least`: what the relayer is owed even if
 * the call uses no gas (the fee, and the gas besides the call). Where a unit of the currency is worth
 * more than a unit of gas costs (USDC where gas is cheap, as on Sepolia), the total less safeTxGas
 * falls below it, and the most the Safe pays becomes `least` plus safeTxGas.
 */
export function fieldsFor(total: bigint, safeTxGas: bigint, token: Address, receiver: Address, least: bigint): RefundFields {
  const rest = total > safeTxGas ? total - safeTxGas : 0n
  return {
    safeTxGas,
    baseGas: rest > least ? rest : least,
    gasPrice: 1n,
    gasToken: token,
    refundReceiver: receiver,
  }
}

/** The most a transaction's refund can be, in the smallest unit of its gas token, without the
 * inner call's own overhead. */
export const mostPaid = (t: Pick<SafeTx, 'safeTxGas' | 'baseGas' | 'gasPrice'>): bigint => (t.safeTxGas + t.baseGas) * t.gasPrice

/** The least it can be: the inner call may use no gas at all. */
export const leastPaid = (t: Pick<SafeTx, 'baseGas' | 'gasPrice'>): bigint => t.baseGas * t.gasPrice

/** The currency of a transaction's refund, if it pays this relayer in one it takes: gas price 1,
 * the receiver its fee account, and the token USDC or none. Otherwise why not. */
export function currencyOf(t: SafeTx, feeAccount: Address, usdc: Address): Currency | { not: string } {
  if (!isAddressEqual(t.refundReceiver, feeAccount)) return { not: `the refund goes to ${t.refundReceiver}, not to this relayer (${feeAccount})` }
  if (t.gasPrice !== 1n) return { not: `the refund's gas price is ${t.gasPrice}; this relayer's terms are 1 smallest unit per gas` }
  if (isAddressEqual(t.gasToken, zeroAddress)) return 'ETH'
  if (isAddressEqual(t.gasToken, usdc)) return 'USDC'
  return { not: `the refund is in ${t.gasToken}; this relayer takes USDC (${usdc}) or ETH` }
}

/** The least a transaction pays, in millionths of a dollar at `ethUsd`. */
export function leastPaidUsd(t: SafeTx, currency: Currency, ethUsd: bigint): bigint {
  const least = leastPaid(t)
  return currency === 'USDC' ? least : (least * ethUsd) / WEI_USD_SCALE
}

/**
 * Whether sending now pays: the least the Safe pays covers `cost` (wei, the gas the sending
 * account pays at today's price) and `keepUsd` (millionths of a dollar).
 */
export function covers(t: SafeTx, currency: Currency, cost: bigint, ethUsd: bigint, keepUsd: bigint): boolean {
  return leastPaidUsd(t, currency, ethUsd) >= weiToUsd(cost, ethUsd) + keepUsd
}
