// ERC-7730 clear signing: what a call or an EIP-712 message is meant to do, in the words of the
// registry's descriptor for its contract. The descriptors come with the app (src/data/erc7730.json,
// a subset of ethereum/clear-signing-erc7730-registry under CC0-1.0, made by
// scripts/erc7730-extract.mjs, which names the commit), so reading one sends nothing anywhere.
//
// A descriptor applies only where its context binds it: a calldata descriptor to the contract at an
// address on a chain it names, an EIP-712 one to messages whose domain names such a contract and
// matches its other constraints. Then the call's selector (or the message's type) must match one of
// its formats exactly. Everything else is "not read" and the screens show the call as it is.
//
// What this checks and what it doesn't: the binding, the selector or type, the argument encoding,
// and each field the format names (a path that isn't there, a value a descriptor says must match
// and doesn't, a map without the key: the descriptor doesn't fit, and nothing of it is shown). It
// doesn't check the contract: a description says what a call is meant to do, by the descriptor's
// authors. Tokens' symbols and decimals and names for addresses come later, from the screen
// (screens/readable.tsx). Not supported: proxies (a descriptor binds the address called, not the
// code behind a proxy) and factory bindings.

import { type AbiFunction, type AbiParameter, type Address, type Hex, decodeFunctionData, encodeFunctionData, getAddress, hashDomain, isAddress, parseAbiItem, size, slice, toFunctionSelector } from 'viem'
import { CHAINS } from './chains'
import { printable } from './dapp'
import { formatUnits } from './safe'
import { when } from './approvals'

// --- the bundled registry ---

export interface Field {
  path?: string
  value?: unknown
  label?: string
  format?: string
  params?: Record<string, any>
  visible?: string | { ifNotIn?: unknown[]; mustMatch?: unknown[] }
  encryption?: { fallbackLabel?: string }
  $ref?: string
  /** a group of fields */
  fields?: Field[]
  iteration?: 'sequential' | 'bundled'
}

export interface Format {
  intent?: string | Record<string, string>
  fields?: Field[]
}

export interface Descriptor {
  metadata: {
    owner?: string
    contractName?: string
    token?: { ticker?: string; name?: string; decimals?: number }
    constants?: Record<string, unknown>
    maps?: Record<string, { values: Record<string, unknown> }>
    enums?: Record<string, Record<string, string>>
  }
  display: { formats: Record<string, Format>; definitions?: Record<string, Field> }
  context?: { eip712?: { domain?: Record<string, unknown>; domainSeparator?: string } }
}

export interface Registry {
  source: string
  commit: string
  license: string
  chains: number[]
  /** "chainId:address" (lower case) → descriptor */
  calldata: Record<string, number>
  /** "chainId:verifying contract" (lower case) → descriptors */
  eip712: Record<string, number[]>
  descriptors: Descriptor[]
}

let loading: Promise<Registry> | null = null

/** The bundled registry, loaded on first use (its own chunk of the build). */
export function registry(): Promise<Registry> {
  // Keep the larger production registry out of testnet builds.
  if (!loading) {
    const data = typeof __PRODUCTION_NETWORKS__ !== 'undefined' && __PRODUCTION_NETWORKS__
      ? import('../data/erc7730-mainnets.json')
      : import('../data/erc7730.json')
    loading = data.then((m) => m.default as unknown as Registry)
  }
  return loading
}

/** The registry's descriptor for a contract on a chain, if it describes it. */
function described(reg: Registry, chain: number, address: Address): Descriptor['metadata'] | undefined {
  const key = `${chain}:${address.toLowerCase()}`
  const i = reg.calldata[key] ?? reg.eip712[key]?.[0]
  return i === undefined ? undefined : reg.descriptors[i].metadata
}

/** The registry's name for a contract on a chain ("Permit2"), if it describes it: the contract's
 * own name, or its owner's where it gives no name. The owner, a company's name often, isn't shown
 * as the contract's name: on another site it reads as that site's name, or as an endorsement (#80). */
export function registryName(reg: Registry, chain: number, address: Address): string | undefined {
  const m = described(reg, chain, address)
  const name = m?.contractName || m?.owner
  return name ? printable(name, 80) : undefined
}

/** The selectors of an ERC-20 token's own functions: transfer, approve, transferFrom,
 * approveAndCall and permit (EIP-2612). */
const TOKEN_SELECTORS = new Set<string>(
  ['transfer(address,uint256)', 'approve(address,uint256)', 'transferFrom(address,address,uint256)', 'approveAndCall(address,uint256,bytes)', 'permit(address,address,uint256,uint256,uint8,bytes32,bytes32)'].map((f) =>
    toFunctionSelector(f),
  ),
)

/** The contracts on `chain` that the registry describes as tokens: its descriptor names a token
 * (metadata.token), or one of its formats is an ERC-20 token's function (TOKEN_SELECTORS). An
 * NFT's approve has the same selector: what answers no decimals isn't a token to the callers. */
export function registryTokens(reg: Registry, chain: number): Address[] {
  const out: Address[] = []
  for (const [key, i] of Object.entries(reg.calldata)) {
    const [c, address] = key.split(':')
    if (Number(c) !== chain || !isAddress(address, { strict: false })) continue
    const d = reg.descriptors[i]
    if (d.metadata.token || [...formatsBySelector(d).keys()].some((sel) => TOKEN_SELECTORS.has(sel))) out.push(getAddress(address))
  }
  return out
}

/** Who the registry names as a contract's owner, where it names the contract too: a detail beside
 * the name (registryName). */
export function registryOwner(reg: Registry, chain: number, address: Address): string | undefined {
  const m = described(reg, chain, address)
  return m?.owner && m.contractName && !m.contractName.includes(m.owner) ? printable(m.owner, 60) : undefined
}

// --- what a reading shows ---

export interface TokenMeta {
  symbol: string
  decimals: number
}

/** One shown value. Amounts of a token and tickers wait for the token's symbol and decimals, which
 * the screen reads (unless the descriptor names them). */
export type Shown =
  | { kind: 'text'; text: string }
  | { kind: 'address'; address: Address; sender?: boolean }
  /** `token`: null for the chain's own currency (ETH); undefined when the descriptor names no token */
  | { kind: 'amount'; amount: bigint; token: Address | null | undefined; meta?: TokenMeta; over?: string }
  | { kind: 'ticker'; token: Address; meta?: TokenMeta }
  | { kind: 'call'; reading: Reading }
  | { kind: 'raw-call'; to: Address | null; data: Hex; why: string }

export interface Line {
  label: string
  shown: Shown
  /** nesting under a group's label */
  depth: number
}

export interface Reading {
  /** the contract described: the call's target, or the message's verifying contract */
  to: Address
  /** the registry's name for it */
  who?: string
  /** the format's key: the function's signature, or the message's type */
  key: string
  intent: string
  lines: Line[]
  warnings: string[]
}

/** Why there is no reading: no descriptor binds the address (`none`), it has no format for this
 * function or type (`no-format`), or the data doesn't fit the descriptor (`no-fit`, with `detail`). */
export type NotRead = { why: 'none' | 'no-format' | 'no-fit'; detail?: string }

export type Result = { reading: Reading } | NotRead

/** How deep embedded calldata (a `calldata` field) is read: past it, a call is shown raw. */
export const MAX_DEPTH = 3
/** At most this many lines in one reading; long arrays are cut. */
export const MAX_LINES = 120

// --- the structured data: decoded arguments or a message's fields ---

/** A value of a basic type: an integer, an address (checksummed), bytes (hex), a string or a bool. */
export class Leaf {
  constructor(
    readonly type: string,
    readonly value: bigint | string | boolean,
  ) {}
}

export type Node = Leaf | Node[] | { [name: string]: Node }

const isStruct = (n: Node): n is { [name: string]: Node } => !(n instanceof Leaf) && !Array.isArray(n)

/** A decoded ABI value as a node. */
export function abiNode(p: AbiParameter, v: unknown): Node {
  const arr = /^(.*)\[(\d*)\]$/.exec(p.type)
  if (arr) return (v as unknown[]).map((x) => abiNode({ ...p, type: arr[1] } as AbiParameter, x))
  if (p.type === 'tuple') {
    const comps = (p as { components: readonly AbiParameter[] }).components
    const out: { [name: string]: Node } = {}
    comps.forEach((c, i) => {
      out[c.name || String(i)] = abiNode(c, Array.isArray(v) ? v[i] : (v as Record<string, unknown>)[c.name ?? ''])
    })
    return out
  }
  if (p.type === 'address') return new Leaf('address', getAddress(v as string))
  if (/^u?int\d*$/.test(p.type)) return new Leaf(p.type, BigInt(v as bigint))
  if (p.type === 'bool') return new Leaf('bool', Boolean(v))
  if (p.type === 'string') return new Leaf('string', String(v))
  return new Leaf(p.type, String(v).toLowerCase())
}

/** An EIP-712 message's value as a node, by its type. Throws on a value that isn't of its type. */
export function typedNode(type: string, v: unknown, types: Record<string, { name: string; type: string }[]>): Node {
  const arr = /^(.*)\[(\d*)\]$/.exec(type)
  if (arr) {
    if (!Array.isArray(v)) throw new Error(`${type} isn't an array`)
    return v.map((x) => typedNode(arr[1], x, types))
  }
  if (types[type]) {
    if (!v || typeof v !== 'object') throw new Error(`${type} isn't a struct`)
    const out: { [name: string]: Node } = {}
    for (const f of types[type]) out[f.name] = typedNode(f.type, (v as Record<string, unknown>)[f.name], types)
    return out
  }
  if (type === 'address') {
    if (typeof v !== 'string' || !isAddress(v, { strict: false })) throw new Error('an address field holds no address')
    return new Leaf('address', getAddress(v))
  }
  if (/^u?int\d*$/.test(type)) return new Leaf(type, BigInt(v as string | number))
  if (type === 'bool') {
    // only true or false: the message's hash (viem's hashTypedData) refuses any other value, and so does its reading
    if (typeof v !== 'boolean') throw new Error('a bool field holds neither true nor false')
    return new Leaf('bool', v)
  }
  if (type === 'string') return new Leaf('string', String(v))
  if (/^bytes\d*$/.test(type)) {
    if (typeof v !== 'string' || !/^0x([0-9a-fA-F]{2})*$/.test(v)) throw new Error(`${type} isn’t hex`)
    return new Leaf(type, v.toLowerCase())
  }
  throw new Error(`unknown type ${type}`)
}

// --- paths ---

class NoFit extends Error {}

/** The container's values (@.from, @.to, @.value, @.chainId). */
export interface Container {
  from: Address
  to: Address
  value: bigint
  chainId: number
}

/** A path's segments: names, [i], [a:b] and []. `name[0]` is read as `name.[0]`. */
function segments(path: string): string[] {
  const out: string[] = []
  for (const part of path.split('.')) {
    if (!part) continue
    const m = /^([^[]+)(\[.*\])$/.exec(part)
    if (m) out.push(m[1], m[2])
    else out.push(part)
  }
  return out
}

function bytesOf(l: Leaf): Hex {
  if (typeof l.value === 'bigint') return `0x${(l.value < 0n ? l.value + 2n ** 256n : l.value).toString(16).padStart(64, '0')}` as Hex
  if (typeof l.value === 'string' && /^0x/.test(l.value)) return l.value.toLowerCase() as Hex
  if (typeof l.value === 'string') return `0x${Array.from(new TextEncoder().encode(l.value), (b) => b.toString(16).padStart(2, '0')).join('')}` as Hex
  throw new NoFit(`a slice of a ${l.type} value`)
}

function step(nodes: Node[], seg: string): Node[] {
  const out: Node[] = []
  const idx = /^\[(-?\d*)(?::(-?\d*))?\]$/.exec(seg)
  for (const n of nodes) {
    if (!idx) {
      if (!isStruct(n) || !Object.hasOwn(n, seg)) throw new NoFit(`no field ${seg}`)
      out.push(n[seg])
      continue
    }
    const [, a, b] = idx
    const isSlice = seg.includes(':')
    if (Array.isArray(n)) {
      if (seg === '[]') out.push(...n)
      else if (!isSlice) {
        const i = Number(a)
        const el = n[i < 0 ? n.length + i : i]
        if (el === undefined) throw new NoFit(`no element ${seg}`)
        out.push(el)
      } else out.push(...n.slice(a ? Number(a) : 0, b ? Number(b) : undefined))
    } else if (n instanceof Leaf && isSlice) {
      const hex = bytesOf(n).slice(2)
      const len = hex.length / 2
      const from = a ? Number(a) : 0
      const to = b ? Number(b) : len
      const s = from < 0 ? len + from : from
      const e = to < 0 ? len + to : to
      if (s < 0 || e > len || s > e) throw new NoFit(`slice ${seg} out of range`)
      out.push(new Leaf('bytes', `0x${hex.slice(2 * s, 2 * e)}`))
    } else throw new NoFit(`${seg} of a value that isn’t an array`)
  }
  return out
}

interface Scope {
  reg: Registry
  d: Descriptor
  data: Node
  c: Container
  depth: number
  guess?: (data: Hex) => string | undefined
}

/** A path in the descriptor itself ($.metadata.…). */
function constant(d: Descriptor, path: string): unknown {
  let x: unknown = d
  for (const s of path.slice(2).split('.')) {
    if (!x || typeof x !== 'object' || !Object.hasOwn(x, s)) throw new NoFit(`the description has no ${path}`)
    x = (x as Record<string, unknown>)[s]
  }
  return x
}

/** What a path names: the data's values (relative to `prefix`), the container's, or the descriptor's. */
function resolve(s: Scope, rel: string, prefix: string): Node[] {
  const path = joinPath(prefix, rel)
  if (path.startsWith('@.')) {
    const k = path.slice(2)
    if (k === 'from') return [new Leaf('address', s.c.from)]
    if (k === 'to') return [new Leaf('address', s.c.to)]
    if (k === 'value') return [new Leaf('uint256', s.c.value)]
    if (k === 'chainId') return [new Leaf('uint256', BigInt(s.c.chainId))]
    throw new NoFit(`no container value ${path}`)
  }
  if (path.startsWith('$.')) return [jsonLeaf(constant(s.d, path))]
  const full = path.startsWith('#.') ? path.slice(2) : path
  return segments(full).reduce((nodes, seg) => step(nodes, seg), [s.data])
}

/** A constant from the descriptor as a value. */
function jsonLeaf(v: unknown): Leaf {
  if (typeof v === 'string' && isAddress(v, { strict: false })) return new Leaf('address', getAddress(v))
  if (typeof v === 'number' || typeof v === 'bigint') return new Leaf('uint256', BigInt(v))
  if (typeof v === 'string' && /^0x[0-9a-fA-F]+$/.test(v)) return new Leaf('bytes', v.toLowerCase())
  if (typeof v === 'boolean') return new Leaf('bool', v)
  if (typeof v === 'string') return new Leaf('string', v)
  throw new NoFit('a constant that isn’t a value')
}

/** A parameter: a constant, a `$.` reference, a map reference, or (for `…Path` keys) a path. For
 * the `i`th of `n` values: a path that gives `n` values gives the `i`th. */
function param(s: Scope, params: Record<string, any>, name: string, prefix: string, i: number, n: number): Leaf | undefined {
  const pathKey = `${name}Path`
  let nodes: Node[]
  if (params[pathKey] !== undefined) nodes = resolve(s, String(params[pathKey]), prefix)
  else if (params[name] !== undefined) {
    const v = params[name]
    if (v && typeof v === 'object' && typeof v.map === 'string') {
      const map = constant(s.d, v.map) as { values?: Record<string, unknown> }
      const key = resolve(s, String(v.keyPath), prefix)[0]
      if (!(key instanceof Leaf)) throw new NoFit('a map key that isn’t a value')
      const k = String(key.value)
      const values = map?.values ?? {}
      const hit = Object.keys(values).find((x) => x === k || x.toLowerCase() === k.toLowerCase())
      if (hit === undefined) throw new NoFit(`the map ${v.map} has no ${k}`)
      return jsonLeaf(values[hit])
    }
    if (typeof v === 'string' && v.startsWith('$.')) return jsonLeaf(constant(s.d, v))
    return jsonLeaf(v)
  } else return undefined
  const pick = nodes.length === n ? nodes[i] : nodes.length === 1 ? nodes[0] : undefined
  if (!(pick instanceof Leaf)) throw new NoFit(`the parameter ${name} doesn’t give one value`)
  return pick
}

/** A leaf as an address: an address, or 20 bytes (a slice), or a word holding one. */
function asAddress(l: Leaf): Address {
  if (l.type === 'address') return l.value as Address
  const hex = bytesOf(l).slice(2)
  if (hex.length === 40) return getAddress(`0x${hex}`)
  if (hex.length === 64 && /^0{24}/.test(hex)) return getAddress(`0x${hex.slice(24)}`)
  throw new NoFit('a value that isn’t an address')
}

function addresses(s: Scope, v: unknown): string[] {
  const list = Array.isArray(v) ? v : v === undefined ? [] : [v]
  return list.map((x) => (typeof x === 'string' && x.startsWith('$.') ? String(constant(s.d, x)) : String(x)).toLowerCase())
}

function same(a: Leaf, b: unknown): boolean {
  try {
    if (typeof a.value === 'bigint') return a.value === BigInt(b as string)
  } catch {
    return false
  }
  if (typeof a.value === 'boolean') return String(a.value) === String(b)
  return String(a.value).toLowerCase() === String(b).toLowerCase()
}

// --- formats ---

const SI = [
  [1e12, 'T'],
  [1e9, 'G'],
  [1e6, 'M'],
  [1e3, 'k'],
] as const

/** A raw value as text. */
function rawText(l: Leaf): Shown {
  if (l.type === 'address') return { kind: 'address', address: l.value as Address }
  if (typeof l.value === 'bigint') return { kind: 'text', text: formatUnits(l.value, 0) }
  if (typeof l.value === 'boolean') return { kind: 'text', text: l.value ? 'true' : 'false' }
  if (l.type === 'string') return { kind: 'text', text: printable(l.value, 300) }
  const hex = String(l.value)
  return { kind: 'text', text: hex.length > 2 + 2 * 96 ? `${hex.slice(0, 2 + 2 * 96)}… (${(hex.length - 2) / 2} bytes)` : hex }
}

function duration(v: bigint): string {
  const h = v / 3600n
  const m = (v % 3600n) / 60n
  const sec = v % 60n
  return `${h.toString().padStart(2, '0')}:${m.toString().padStart(2, '0')}:${sec.toString().padStart(2, '0')}`
}

function date(v: bigint, encoding: unknown): string {
  if (encoding === 'blockheight') return `block ${v}`
  if (v > 8_640_000_000_000n) return formatUnits(v, 0)
  // as the app's own approvals show a time (approvals.ts), so that one screen has one format (#78)
  return when(v)
}

function unit(v: bigint, params: Record<string, any>): string {
  const base = printable(params.base ?? '', 20)
  const rounded = formatUnits(v, Number(params.decimals ?? 0))
  if (!params.prefix) return `${rounded}${base ? ` ${base}` : ''}`
  const n = Number(rounded.replace(/,/g, ''))
  const p = SI.find(([at]) => Math.abs(n) >= at)
  return p ? `${(n / p[0]).toLocaleString('en-US', { maximumFractionDigits: 3 })} ${p[1]}${base}` : `${rounded} ${base}`
}

/** One value in its field's format. */
function show(s: Scope, f: Field, l: Leaf, prefix: string, i: number, n: number): Shown {
  const params = f.params ?? {}
  if (f.encryption) return { kind: 'text', text: `${printable(f.encryption.fallbackLabel ?? 'Encrypted value', 60)}: ${bytesOf(l)}` }
  switch (f.format ?? 'raw') {
    case 'raw':
      return rawText(l)
    case 'amount':
    case 'tokenAmount': {
      if (typeof l.value !== 'bigint') throw new NoFit('an amount that isn’t a number')
      let token: Address | null | undefined = null
      if (f.format === 'tokenAmount') {
        const t = param(s, params, 'token', prefix, i, n)
        token = t ? asAddress(t) : undefined
        if (token && addresses(s, params.nativeCurrencyAddress).includes(token.toLowerCase())) token = null
      }
      const at = params.threshold !== undefined ? BigInt(typeof params.threshold === 'string' && params.threshold.startsWith('$.') ? (constant(s.d, params.threshold) as string) : params.threshold) : undefined
      const over = at !== undefined && l.value >= at ? printable(params.message ?? (f.format === 'amount' ? 'All' : 'Unlimited'), 40) : undefined
      const own = s.d.metadata.token
      const meta = token && token.toLowerCase() === s.c.to.toLowerCase() && own?.ticker && own.decimals !== undefined ? { symbol: printable(own.ticker, 20), decimals: own.decimals } : undefined
      return { kind: 'amount', amount: l.value, token, meta, over }
    }
    case 'date':
      if (typeof l.value !== 'bigint') throw new NoFit('a date that isn’t a number')
      return { kind: 'text', text: date(l.value, params.encoding) }
    case 'duration':
      if (typeof l.value !== 'bigint') throw new NoFit('a duration that isn’t a number')
      return { kind: 'text', text: duration(l.value) }
    case 'unit':
      if (typeof l.value !== 'bigint') throw new NoFit('a unit that isn’t a number')
      return { kind: 'text', text: unit(l.value, params) }
    case 'enum': {
      const e = params.$ref ? (constant(s.d, params.$ref) as Record<string, string>) : undefined
      const k = String(l.value)
      return { kind: 'text', text: e && Object.hasOwn(e, k) ? `${printable(e[k], 60)} (${k})` : `${k} (not in the description’s list)` }
    }
    case 'chainId': {
      const id = Number(l.value)
      const c = CHAINS.find((x) => x.id === id)
      return { kind: 'text', text: c ? `${c.name} (${id})` : `chain ${l.value}` }
    }
    case 'addressName':
    case 'tokenTicker': {
      const a = asAddress(l)
      if (f.format === 'tokenTicker') return { kind: 'ticker', token: a }
      if (addresses(s, params.senderAddress).includes(a.toLowerCase())) return { kind: 'address', address: s.c.from, sender: true }
      return { kind: 'address', address: a }
    }
    case 'nftName': {
      const c = param(s, params, 'collection', prefix, i, n)
      return { kind: 'text', text: c ? `token ${formatUnits(BigInt(l.value as bigint), 0)} of the collection ${asAddress(c)}` : `token ${l.value}` }
    }
    case 'calldata':
      return embedded(s, params, l, prefix, i, n)
    default:
      return rawText(l)
  }
}

/** A `calldata` field: the embedded call, read with the callee's own descriptor, one level deeper. */
function embedded(s: Scope, params: Record<string, any>, l: Leaf, prefix: string, i: number, n: number): Shown {
  const callee = param(s, params, 'callee', prefix, i, n)
  const to = callee ? asAddress(callee) : null
  const sel = param(s, params, 'selector', prefix, i, n)
  const data = (sel ? `${bytesOf(sel)}${bytesOf(l).slice(2)}` : bytesOf(l)) as Hex
  const chain = param(s, params, 'chainId', prefix, i, n)
  if (!to) return { kind: 'raw-call', to, data, why: 'The description doesn’t say which contract it calls.' }
  if (chain && Number(chain.value) !== s.c.chainId) return { kind: 'raw-call', to, data, why: `It is for chain ${chain.value}.` }
  if (s.depth + 1 >= MAX_DEPTH) return { kind: 'raw-call', to, data, why: `Calls nested deeper than ${MAX_DEPTH} levels aren’t read.` }
  const amount = param(s, params, 'amount', prefix, i, n)
  const spender = param(s, params, 'spender', prefix, i, n)
  const r = readCall(s.reg, s.c.chainId, { from: spender ? asAddress(spender) : s.c.to, to, value: amount ? BigInt(amount.value as bigint) : 0n, data }, s.depth + 1, s.guess)
  if ('reading' in r) return { kind: 'call', reading: r.reading }
  const name = size(data) >= 4 ? s.guess?.(data) : undefined
  return { kind: 'raw-call', to, data, why: notReadWhy(r) + (name ? ` Its selector fits ${name} in the bundled list (a guess).` : '') }
}

/** In the member's words, why a call has no reading. */
export function notReadWhy(r: NotRead): string {
  if (r.why === 'none') return 'The bundled ERC-7730 registry doesn’t describe this contract.'
  if (r.why === 'no-format') return 'The registry describes this contract, but not this function.'
  return `The registry’s description doesn’t fit this call (${r.detail ?? 'unknown'}).`
}

/** Whether a field is shown; throws NoFit for a value that must match and doesn't. */
function visible(f: Field, l: Leaf): boolean {
  const v = f.visible
  if (v === undefined || v === 'always' || v === 'optional') return true
  if (v === 'never') return false
  if (typeof v === 'object') {
    if (v.mustMatch) {
      if (!v.mustMatch.some((x) => same(l, x))) throw new NoFit(`${f.path ?? 'a value'} isn’t one the description allows`)
      return false
    }
    if (v.ifNotIn) return !v.ifNotIn.some((x) => same(l, x))
  }
  return true
}

/** A field with its definition ($ref) merged in: the field's own keys and params win. */
function withRef(s: Scope, f: Field): Field {
  if (!f.$ref) return f
  const def = constant(s.d, f.$ref) as Field
  return { ...def, ...f, params: { ...(def.params ?? {}), ...(f.params ?? {}) }, $ref: undefined }
}

const joinPath = (prefix: string, path: string | undefined) => (!path ? prefix : path.startsWith('#.') || path.startsWith('@.') || path.startsWith('$.') ? path : prefix ? `${prefix}.${path}` : path)

/** The lines of a list of fields under `prefix`. */
function fieldLines(s: Scope, fields: Field[], prefix: string, depth: number, iteration?: string): Line[] {
  const per: Line[][] = []
  for (const raw of fields) {
    const f = withRef(s, raw)
    const label = printable(f.label ?? f.path ?? '', 80)
    if (f.fields) {
      const inner = fieldLines(s, f.fields, joinPath(prefix, f.path), depth + (f.label ? 1 : 0), f.iteration)
      per.push(f.label && inner.length ? [{ label, shown: { kind: 'text', text: '' }, depth }, ...inner] : inner)
      continue
    }
    if (f.value !== undefined && f.path === undefined) {
      per.push([{ label, shown: rawText(jsonLeaf(f.value)), depth }])
      continue
    }
    if (f.path === undefined) continue
    const nodes = resolve(s, f.path, prefix)
    const lines: Line[] = []
    nodes.forEach((node, i) => {
      if (!(node instanceof Leaf)) {
        // a struct or an array without its own format: each of its values, raw
        if (f.format && f.format !== 'raw') throw new NoFit(`${f.path} isn’t a single value`)
        if (f.visible !== 'never') lines.push({ label: nodes.length > 1 ? `${label} ${i + 1}` : label, shown: { kind: 'text', text: flat(node) }, depth })
        return
      }
      if (!visible(f, node)) return
      lines.push({ label: nodes.length > 1 ? `${label} ${i + 1}` : label, shown: show(s, f, node, prefix, i, nodes.length), depth })
    })
    per.push(lines)
  }
  if (iteration === 'bundled' && per.length > 1) {
    const n = per[0].length
    if (per.some((p) => p.length !== n)) throw new NoFit('a bundled group’s arrays differ in length')
    return Array.from({ length: n }, (_, i) => per.map((p) => p[i])).flat()
  }
  return per.flat()
}

/** A struct or an array, raw, in one line. */
function flat(n: Node): string {
  if (n instanceof Leaf) {
    const r = rawText(n)
    return r.kind === 'address' ? r.address : r.kind === 'text' ? r.text : ''
  }
  if (Array.isArray(n)) return `[${n.map(flat).join(', ')}]`
  return `(${Object.entries(n)
    .map(([k, v]) => `${k}: ${flat(v)}`)
    .join(', ')})`
}

function intentOf(f: Format): string {
  const i = f.intent
  if (typeof i === 'string') return printable(i, 120)
  if (i && typeof i === 'object')
    return Object.entries(i)
      .map(([k, v]) => `${printable(k, 40)}: ${printable(v, 60)}`)
      .join(', ')
  return ''
}

function reading(s: Scope, key: string, f: Format, warnings: string[]): Reading {
  let lines = fieldLines(s, f.fields ?? [], '', 0)
  if (lines.length > MAX_LINES) {
    warnings.push(`${lines.length - MAX_LINES} more values aren’t shown here.`)
    lines = lines.slice(0, MAX_LINES)
  }
  return { to: s.c.to, who: registryName(s.reg, s.c.chainId, s.c.to), key: printable(key, 400), intent: intentOf(f), lines, warnings }
}

// --- calls ---

/** A format key as an ABI function: one space between a type and its name, none after a comma. */
export function tidy(sig: string): string {
  return sig
    .replace(/\s+/g, ' ')
    .replace(/\s*([(,])\s*/g, '$1')
    .replace(/\s+([)[\]])/g, '$1')
    .replace(/([)\]])(?=[A-Za-z_$])/g, '$1 ')
    .trim()
}

const fnCache = new WeakMap<Descriptor, Map<string, { key: string; fn: AbiFunction }[]>>()

/** A descriptor's formats by selector (each key parsed once). */
function formatsBySelector(d: Descriptor): Map<string, { key: string; fn: AbiFunction }[]> {
  let m = fnCache.get(d)
  if (m) return m
  m = new Map()
  for (const key of Object.keys(d.display.formats)) {
    let fn: AbiFunction
    try {
      fn = parseAbiItem(`function ${tidy(key)}`) as AbiFunction
    } catch {
      continue
    }
    const sel = toFunctionSelector(fn)
    m.set(sel, [...(m.get(sel) ?? []), { key, fn }])
  }
  fnCache.set(d, m)
  return m
}

/** A call read with the descriptor that binds its target on `chain`. `depth`: how far it is
 * embedded in another call. `guess` names an embedded call's selector when nothing reads it. */
export function readCall(reg: Registry, chain: number, call: { from: Address; to: Address; value: bigint; data: Hex }, depth = 0, guess?: (data: Hex) => string | undefined): Result {
  const i = reg.calldata[`${chain}:${call.to.toLowerCase()}`]
  if (i === undefined) return { why: 'none' }
  const d = reg.descriptors[i]
  const data = (call.data || '0x').toLowerCase() as Hex
  // a call without data is the receive function: deposit() style formats need four bytes
  if (size(data) < 4) return { why: 'no-format' }
  const found = formatsBySelector(d).get(slice(data, 0, 4))
  if (!found) return { why: 'no-format' }
  if (found.length > 1) return { why: 'no-fit', detail: 'the description has two formats for this selector' }
  const { key, fn } = found[0]
  const warnings: string[] = []
  let args: readonly unknown[]
  try {
    args = decodeFunctionData({ abi: [fn], data }).args ?? []
    const again = encodeFunctionData({ abi: [fn], functionName: fn.name, args } as never).toLowerCase()
    if (!data.startsWith(again)) return { why: 'no-fit', detail: 'its arguments aren’t encoded the usual way' }
    if (data.length > again.length) warnings.push(`${(data.length - again.length) / 2} more bytes follow the arguments: the description doesn’t cover them.`)
  } catch {
    return { why: 'no-fit', detail: 'its arguments don’t decode as the function’s' }
  }
  const node: { [name: string]: Node } = {}
  fn.inputs.forEach((p, k) => {
    node[p.name || String(k)] = abiNode(p, args[k])
  })
  try {
    return { reading: reading({ reg, d, data: node, c: { ...call, to: getAddress(call.to), chainId: chain }, depth, guess }, key, d.display.formats[key], warnings) }
  } catch (e) {
    // NoFit, or a descriptor this code can't follow: either way nothing of it is shown
    return { why: 'no-fit', detail: e instanceof NoFit ? e.message : `the description can’t be followed: ${printable(e instanceof Error ? e.message : e, 120)}` }
  }
}

// --- EIP-712 messages ---

export interface TypedData {
  domain: Record<string, unknown>
  types: Record<string, { name: string; type: string }[]>
  primaryType: string
  message: Record<string, unknown>
}

/** EIP-712's encodeType of `primary`: the type, then the types it uses, sorted by name. */
export function encodeType(primary: string, types: TypedData['types']): string {
  const deps = new Set<string>()
  const walk = (t: string) => {
    const base = t.replace(/\[\d*\]$/g, '').replace(/\[\d*\]/g, '')
    if (!types[base] || deps.has(base) || base === 'EIP712Domain') return
    deps.add(base)
    for (const f of types[base]) walk(f.type)
  }
  walk(primary)
  deps.delete(primary)
  return [primary, ...[...deps].sort()].map((t) => `${t}(${types[t].map((f) => `${f.type} ${f.name}`).join(',')})`).join('')
}

/** Whether a message's domain meets a descriptor's constraints. */
function domainFits(ctx: NonNullable<Descriptor['context']>['eip712'], td: TypedData): boolean {
  if (!ctx) return true
  for (const [k, want] of Object.entries(ctx.domain ?? {})) {
    const have = td.domain[k]
    if (have === undefined) return false
    if (k === 'chainId') {
      try {
        if (BigInt(have as string) !== BigInt(want as string)) return false
      } catch {
        return false
      }
    } else if (k === 'verifyingContract' || k === 'salt') {
      if (String(have).toLowerCase() !== String(want).toLowerCase()) return false
    } else if (String(have) !== String(want)) return false
  }
  if (ctx.domainSeparator) {
    try {
      const sep = hashDomain({ domain: td.domain as never, types: { EIP712Domain: td.types.EIP712Domain ?? [] } as never })
      if (sep.toLowerCase() !== ctx.domainSeparator.toLowerCase()) return false
    } catch {
      return false
    }
  }
  return true
}

/** An EIP-712 message read with the descriptor that binds its verifying contract on `chain`.
 * `signer`: who signs it (the Safe). The domain must name both the chain and the contract. */
export function readTyped(reg: Registry, chain: number, signer: Address, td: TypedData): Result {
  const vc = td.domain.verifyingContract
  if (td.domain.chainId === undefined || typeof vc !== 'string' || !isAddress(vc, { strict: false })) return { why: 'none' }
  try {
    if (BigInt(td.domain.chainId as string) !== BigInt(chain)) return { why: 'none' }
  } catch {
    return { why: 'none' }
  }
  const list = reg.eip712[`${chain}:${vc.toLowerCase()}`]
  if (!list) return { why: 'none' }
  let type: string
  try {
    type = encodeType(td.primaryType, td.types)
  } catch {
    return { why: 'no-fit', detail: 'its types are incomplete' }
  }
  for (const i of list) {
    const d = reg.descriptors[i]
    if (!domainFits(d.context?.eip712, td)) continue
    const key = Object.keys(d.display.formats).find((k) => k.replace(/\s*([(),])\s*/g, '$1').trim() === type)
    if (!key) continue
    try {
      const data = typedNode(td.primaryType, td.message, td.types)
      return { reading: reading({ reg, d, data, c: { from: getAddress(signer), to: getAddress(vc), value: 0n, chainId: chain }, depth: 0 }, key, d.display.formats[key], []) }
    } catch (e) {
      return { why: 'no-fit', detail: e instanceof Error ? e.message : String(e) }
    }
  }
  return { why: 'no-format' }
}
