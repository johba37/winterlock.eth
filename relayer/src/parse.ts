// Reading requests: numbers come as decimal strings (or JSON integers), addresses and bytes as hex.

import { type Address, type Hex, getAddress, isAddress, isHex, zeroAddress } from 'viem'
import type { SafeTx } from '../../app/src/lib/safe.ts'
import { Refused } from './errors.ts'
import type { Currency } from './terms.ts'

export function obj(x: unknown, what = 'the request'): Record<string, unknown> {
  if (!x || typeof x !== 'object' || Array.isArray(x)) throw new Refused(`${what} must be a JSON object`)
  return x as Record<string, unknown>
}

export function address(x: unknown, name: string): Address {
  if (typeof x !== 'string' || !isAddress(x, { strict: false })) throw new Refused(`${name} must be an address`)
  return getAddress(x)
}

export function hex(x: unknown, name: string, fallback?: Hex): Hex {
  if (x === undefined && fallback !== undefined) return fallback
  if (typeof x !== 'string' || !isHex(x) || x.length % 2 !== 0) throw new Refused(`${name} must be bytes in hex (0x…)`)
  return x.toLowerCase() as Hex
}

const UINT256_MAX = 2n ** 256n - 1n

export function uint(x: unknown, name: string, fallback?: bigint): bigint {
  if (x === undefined && fallback !== undefined) return fallback
  let v: bigint
  if (typeof x === 'number' && Number.isSafeInteger(x)) v = BigInt(x)
  else if (typeof x === 'string' && /^(0|[1-9]\d{0,77})$/.test(x)) v = BigInt(x)
  else throw new Refused(`${name} must be a whole number, as a decimal string`)
  if (v < 0n || v > UINT256_MAX) throw new Refused(`${name} is out of range`)
  return v
}

export function chainId(x: unknown): number {
  const v = uint(x, 'chainId')
  if (v > 2n ** 53n) throw new Refused('chainId is out of range')
  return Number(v)
}

export function operation(x: unknown): 0 | 1 {
  if (x === undefined || x === 0 || x === '0') return 0
  if (x === 1 || x === '1') return 1
  throw new Refused('operation must be 0 (call) or 1 (delegatecall)')
}

export function currency(x: unknown): Currency | undefined {
  if (x === undefined || x === null) return undefined
  if (x === 'USDC' || x === 'ETH') return x
  throw new Refused('currency must be "USDC" or "ETH"')
}

/** A whole SafeTx, as handed in. */
export function safeTx(x: unknown): SafeTx {
  const t = obj(x, 'safeTx')
  return {
    to: address(t.to, 'safeTx.to'),
    value: uint(t.value, 'safeTx.value', 0n),
    data: hex(t.data, 'safeTx.data', '0x'),
    operation: operation(t.operation),
    safeTxGas: uint(t.safeTxGas, 'safeTx.safeTxGas'),
    baseGas: uint(t.baseGas, 'safeTx.baseGas'),
    gasPrice: uint(t.gasPrice, 'safeTx.gasPrice'),
    gasToken: t.gasToken === undefined ? zeroAddress : address(t.gasToken, 'safeTx.gasToken'),
    refundReceiver: address(t.refundReceiver, 'safeTx.refundReceiver'),
    nonce: uint(t.nonce, 'safeTx.nonce'),
  }
}

/** A SafeTx as the API writes it: numbers as decimal strings. */
export function safeTxJson(t: SafeTx) {
  return {
    to: t.to,
    value: t.value.toString(),
    data: t.data,
    operation: t.operation,
    safeTxGas: t.safeTxGas.toString(),
    baseGas: t.baseGas.toString(),
    gasPrice: t.gasPrice.toString(),
    gasToken: t.gasToken,
    refundReceiver: t.refundReceiver,
    nonce: t.nonce.toString(),
  }
}
