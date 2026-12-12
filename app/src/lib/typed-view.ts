// A site's typed data (EIP-712) as the message screen lists it, its values named where they can be
// (#81): the domain's chainId as its chain, the site's Safe as "your wallet" (or "this Safe"),
// Permit2 by its name, the largest number a field holds as "unlimited", a time field as a date. The
// fields follow the typed data's own types, nested structs and arrays indented under their names.
// The raw JSON stays on the screen, folded: this is a reading of it, not a check of what it does.
// Pure: screens/typed-message.tsx shows the rows.

import { type Address, getAddress, isAddress, isAddressEqual } from 'viem'
import { PERMIT2, when } from './approvals'
import { CHAINS } from './chains'
import { printable } from './dapp'

/** One value, named where it can be. `raw`: the value as the site sent it, for the title. */
export type Value =
  | { kind: 'text'; text: string }
  | { kind: 'number'; raw: string }
  | { kind: 'unlimited'; raw: string }
  | { kind: 'date'; date: string; raw: string }
  | { kind: 'chain'; name: string; raw: string }
  /** `own`: the site's Safe; `name`: a name the app knows for it (Permit2) */
  | { kind: 'address'; address: Address; own?: boolean; name?: string }
  | { kind: 'bytes'; hex: string; size: number }
  | { kind: 'bool'; value: boolean }
  /** a value that doesn't fit its type: shown as it is */
  | { kind: 'odd'; raw: string }

/** One line: a field's name, its depth, and its value; none for a struct or an array, whose fields
 * follow one level deeper. */
export interface Row {
  label: string
  depth: number
  value?: Value
}

/** At most this many rows: the rest are in the raw JSON. */
export const MAX_ROWS = 120

/** Fields whose numbers are times in seconds, by their name (lower case, any part of it). */
const TIME_NAMES = ['deadline', 'expir', 'validto', 'validafter', 'validuntil', 'validbefore', 'starttime', 'endtime', 'timestamp']
/** A number in a time field is read as a date from here on (2001-09-09): smaller ones stay numbers. */
const FIRST_DATE = 1_000_000_000n

type Field = { name: string; type: string }

const fieldsOf = (types: Record<string, unknown>, name: string): Field[] | undefined => {
  const t = types[name]
  return Array.isArray(t) && t.every((f) => f && typeof f === 'object' && typeof f.name === 'string' && typeof f.type === 'string') ? (t as Field[]) : undefined
}

/** A number as a bigint, or null. */
function big(v: unknown): bigint | null {
  if (typeof v === 'bigint') return v
  if ((typeof v === 'number' && Number.isInteger(v)) || (typeof v === 'string' && /^(0x[0-9a-fA-F]+|-?[0-9]+)$/.test(v))) {
    try {
      return BigInt(v)
    } catch {
      return null
    }
  }
  return null
}

/** One atomic value of `type`, named where it can be. */
export function valueOf(type: string, name: string, v: unknown, safe: Address, opts: { domain?: boolean } = {}): Value {
  const raw = typeof v === 'string' ? v : JSON.stringify(v, (_k, x) => (typeof x === 'bigint' ? x.toString() : x)) ?? String(v)
  if (type === 'address') {
    if (typeof v !== 'string' || !isAddress(v, { strict: false })) return { kind: 'odd', raw: printable(raw, 100) }
    const a = getAddress(v)
    return { kind: 'address', address: a, ...(isAddressEqual(a, safe) ? { own: true } : {}), ...(isAddressEqual(a, PERMIT2) ? { name: 'Permit2' } : {}) }
  }
  if (type === 'bool') return typeof v === 'boolean' ? { kind: 'bool', value: v } : { kind: 'odd', raw: printable(raw, 100) }
  if (type === 'string') return { kind: 'text', text: printable(v, 300) }
  if (type === 'bytes' || /^bytes([1-9]|[12][0-9]|3[0-2])$/.test(type)) {
    if (typeof v !== 'string' || !/^0x([0-9a-fA-F]{2})*$/.test(v)) return { kind: 'odd', raw: printable(raw, 100) }
    return { kind: 'bytes', hex: v.toLowerCase(), size: (v.length - 2) / 2 }
  }
  const m = type.match(/^u?int(\d*)$/)
  if (m) {
    const n = big(v)
    if (n === null) return { kind: 'odd', raw: printable(raw, 100) }
    const r = n.toString()
    if (opts.domain && name === 'chainId') {
      const c = CHAINS.find((x) => BigInt(x.id) === n)
      return c ? { kind: 'chain', name: c.name, raw: r } : { kind: 'number', raw: r }
    }
    const lower = name.toLowerCase()
    if (type.startsWith('uint') && TIME_NAMES.some((t) => lower.includes(t)) && n >= FIRST_DATE) return { kind: 'date', date: when(n), raw: r }
    // the largest number the field's type holds, or the largest of 256 or 160 bits (Permit2's)
    const bits = BigInt(m[1] || '256')
    if (type.startsWith('uint') && bits >= 96n && (n === 2n ** bits - 1n || n === 2n ** 256n - 1n || n === 2n ** 160n - 1n)) return { kind: 'unlimited', raw: r }
    return { kind: 'number', raw: r }
  }
  return { kind: 'odd', raw: printable(raw, 100) }
}

/** The rows of the domain's fields, in EIP-712's order. */
export function domainRows(domain: Record<string, unknown>, safe: Address): Row[] {
  const order: [string, string][] = [
    ['name', 'string'],
    ['version', 'string'],
    ['chainId', 'uint256'],
    ['verifyingContract', 'address'],
    ['salt', 'bytes32'],
  ]
  return order.filter(([k]) => domain[k] !== undefined && domain[k] !== null).map(([k, t]) => ({ label: k, depth: 1, value: valueOf(t, k, domain[k], safe, { domain: true }) }))
}

/** The rows of a message of `primaryType`, as its types lay it out: at most MAX_ROWS. */
export function messageRows(types: Record<string, unknown>, primaryType: string, message: unknown, safe: Address): Row[] {
  const out: Row[] = []
  const walk = (type: string, v: unknown, label: string, depth: number) => {
    if (out.length >= MAX_ROWS) return
    const arr = type.match(/^(.*)\[(\d*)\]$/)
    if (arr) {
      out.push({ label, depth })
      if (!Array.isArray(v)) {
        out[out.length - 1].value = { kind: 'odd', raw: printable(JSON.stringify(v) ?? String(v), 100) }
        return
      }
      v.forEach((x, i) => walk(arr[1], x, `${label}[${i}]`, depth + 1))
      return
    }
    const fields = fieldsOf(types, type)
    if (fields) {
      out.push({ label, depth })
      const o = v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {}
      for (const f of fields) walk(f.type, o[f.name], printable(f.name, 60), depth + 1)
      return
    }
    out.push({ label, depth, value: valueOf(type, label.replace(/\[\d+\]$/, ''), v, safe) })
  }
  const top = fieldsOf(types, primaryType)
  const o = message && typeof message === 'object' && !Array.isArray(message) ? (message as Record<string, unknown>) : {}
  for (const f of top ?? []) walk(f.type, o[f.name], printable(f.name, 60), 1)
  return out.slice(0, MAX_ROWS)
}

/** Whether the rows were cut at MAX_ROWS. */
export const cut = (rows: Row[]) => rows.length >= MAX_ROWS
