// Names for a function selector that no descriptor reads (lib/erc7730.ts): a guess, since any
// contract can give any function the same name, and different functions can share a selector.
//
//   - Bundled: the selectors of the ERC-7730 registry's calldata descriptors on every chain
//     (src/data/selectors.json, CC0-1.0, made by scripts/erc7730-extract.mjs, which names the
//     commit) and the functions of Winterlock's own ABIs. Offline.
//   - Looked up, only once the member switches it on (services.ts, SELECTOR_SERVICE_ID, off until
//     then): 4byte.directory's public list, asked for the selector's first two bytes only. Its
//     answer is every name it holds whose selector contains those four hex digits; the app keeps
//     the ones that start with them for 30 days, and picks the selector's own names itself, so the
//     service can't tell which of them the call uses. Anyone can add a name there.
// A name is kept only when the call's data decodes as that function exactly (encoded again, the
// same bytes), and the screen says that it is a guess.

import { type AbiFunction, type AbiParameter, type Hex, decodeFunctionData, encodeFunctionData, getAddress, parseAbi, parseAbiItem, size, slice, toFunctionSelector, toFunctionSignature } from 'viem'
import { printable } from './dapp'
import { putSetting, setting } from './db'
import { OWNER_ABI } from './owner-calls'
import { ERC20_ABI, SAFE_ABI } from './safe'
import { SELECTOR_SERVICE_ID, needService } from './services'
/** 4byte.directory's list of signatures: `hex_signature` finds the ones that contain its digits. */
export const SELECTOR_SERVICE = 'https://www.4byte.directory/api/v1/signatures/'
/** How long the answer for a prefix is kept. */
export const PREFIX_DAYS = 30

/** Winterlock's own calls, besides the ABIs imported above. */
const OWN = parseAbi([
  'function approveHash(bytes32 hashToApprove)',
  'function multiSend(bytes transactions) payable',
  'function enableModule(address module)',
  'function disableModule(address prevModule, address module)',
  'function setGuard(address guard)',
  'function setFallbackHandler(address handler)',
])

export interface SelectorList {
  source: string
  commit: string
  license: string
  /** selector (8 hex digits, no 0x) → signatures */
  selectors: Record<string, string[]>
}

let loading: Promise<Record<string, string[]>> | null = null

/** The bundled list with Winterlock's own functions, loaded on first use. */
export function bundledSelectors(): Promise<Record<string, string[]>> {
  return (loading ??= import('../data/selectors.json').then((m) => {
    const list: Record<string, string[]> = { ...(m.default as unknown as SelectorList).selectors }
    for (const item of [...SAFE_ABI, ...ERC20_ABI, ...OWNER_ABI, ...OWN]) {
      if (item.type !== 'function') continue
      const sel = toFunctionSelector(item).slice(2)
      const sig = toFunctionSignature(item)
      list[sel] = [...new Set([...(list[sel] ?? []), sig])]
    }
    return list
  }))
}

/** A function's argument, raw, in one line. */
function arg(p: AbiParameter, v: unknown): string {
  const arr = /^(.*)\[(\d*)\]$/.exec(p.type)
  if (arr) return `[${(v as unknown[]).map((x) => arg({ ...p, type: arr[1] } as AbiParameter, x)).join(', ')}]`
  if (p.type === 'tuple') {
    const comps = (p as { components: readonly AbiParameter[] }).components
    return `(${comps.map((c, i) => arg(c, Array.isArray(v) ? v[i] : (v as Record<string, unknown>)[c.name ?? ''])).join(', ')})`
  }
  if (p.type === 'address') return getAddress(v as string)
  if (p.type === 'string') return JSON.stringify(printable(v, 200))
  const s = String(v)
  return s.length > 2 + 2 * 64 ? `${s.slice(0, 2 + 2 * 64)}… (${(s.length - 2) / 2} bytes)` : s
}

export interface Guess {
  /** the signature, types only */
  signature: string
  /** each argument: its type and value */
  args: { type: string; value: string }[]
}

/** The signatures in `names` that decode `data` exactly, with their arguments. */
export function guesses(names: string[], data: Hex): Guess[] {
  if (size(data) < 4) return []
  const sel = slice(data, 0, 4).toLowerCase()
  const out: Guess[] = []
  for (const name of names) {
    let fn: AbiFunction
    try {
      fn = parseAbiItem(`function ${name}`) as AbiFunction
    } catch {
      continue
    }
    if (toFunctionSelector(fn) !== sel) continue
    try {
      const args = decodeFunctionData({ abi: [fn], data }).args ?? []
      if (encodeFunctionData({ abi: [fn], functionName: fn.name, args } as never).toLowerCase() !== data.toLowerCase()) continue
      out.push({ signature: printable(toFunctionSignature(fn), 300), args: fn.inputs.map((p, i) => ({ type: p.type === 'tuple' ? 'tuple' : p.type, value: arg(p, args[i]) })) })
    } catch {
      /* not this function */
    }
  }
  return out
}

/** The bundled names that decode `data` exactly. */
export function bundledGuesses(list: Record<string, string[]>, data: Hex): Guess[] {
  return size(data) < 4 ? [] : guesses(list[data.slice(2, 10).toLowerCase()] ?? [], data)
}

interface Kept {
  at: number
  /** [selector, signature], oldest entry first */
  names: [string, string][]
}

/**
 * The names 4byte.directory holds for `data`'s selector, asking with its first two bytes only.
 * Refused (ServiceOff) while the member hasn't switched the lookup on; an answer is kept for
 * PREFIX_DAYS under the prefix, so a selector with the same first two bytes asks nothing.
 */
export async function lookUpNames(db: IDBDatabase, data: Hex, fetcher: typeof fetch = fetch, now = Date.now()): Promise<string[]> {
  if (size(data) < 4) return []
  const selector = data.slice(2, 10).toLowerCase()
  const prefix = selector.slice(0, 4)
  const key = `readable-calls:prefix:${prefix}`
  let kept = await setting<Kept>(db, key)
  if (!kept || now - kept.at > PREFIX_DAYS * 86_400_000) {
    await needService(db, SELECTOR_SERVICE_ID)
    kept = { at: now, names: await askPrefix(prefix, fetcher) }
    await putSetting(db, key, kept)
  }
  return kept.names.filter(([sel]) => sel === selector).map(([, sig]) => sig)
}

/** 4byte.directory's names whose selectors start with `prefix` (four hex digits), up to 5 pages. */
async function askPrefix(prefix: string, fetcher: typeof fetch): Promise<[string, string][]> {
  const found: { id: number; sel: string; sig: string }[] = []
  let url: string | null = `${SELECTOR_SERVICE}?hex_signature=0x${prefix}`
  for (let page = 0; url && page < 5; page++) {
    let res: Response
    try {
      res = await fetcher(url, { headers: { Accept: 'application/json' }, credentials: 'omit', referrerPolicy: 'no-referrer' })
    } catch (e) {
      throw new Error(`4byte.directory didn’t answer (${(e as Error).message})`)
    }
    if (!res.ok) throw new Error(`4byte.directory answered HTTP ${res.status}`)
    const j = (await res.json()) as { next?: string | null; results?: { id?: number; hex_signature?: string; text_signature?: string }[] }
    for (const r of j.results ?? []) {
      const sel = String(r.hex_signature ?? '').toLowerCase().replace(/^0x/, '')
      if (/^[0-9a-f]{8}$/.test(sel) && sel.startsWith(prefix) && typeof r.text_signature === 'string' && r.text_signature.length <= 1000) found.push({ id: Number(r.id ?? 0), sel, sig: r.text_signature })
    }
    // its next page, on its own host only
    url = null
    if (j.next) {
      const next = new URL(j.next)
      if (next.hostname === new URL(SELECTOR_SERVICE).hostname) url = `${SELECTOR_SERVICE}${next.search}`
    }
  }
  // a name whose own selector differs from what the service says is dropped
  const keep = found.filter((x) => {
    try {
      return toFunctionSelector(`function ${x.sig}`).slice(2) === x.sel
    } catch {
      return false
    }
  })
  keep.sort((a, b) => a.id - b.id)
  return keep.map((x) => [x.sel, x.sig])
}
