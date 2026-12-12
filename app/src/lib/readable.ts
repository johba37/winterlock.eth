// The calls of a Safe transaction that the app's own decoder leaves raw (safe.ts, decode), read
// with the bundled ERC-7730 registry (erc7730.ts), or else named by their selector (selectors.ts):
// at the top, in a MultiSend batch, and in another Safe's transaction this one executes, as deep as
// decode itself goes. Plus every address the transaction names, for their names (ens.ts and the
// registry). Pure: the screen loads the data and reads tokens and names (screens/readable.tsx).

import { type Address, type Hex, getAddress, size } from 'viem'
import { type Line, type Reading, type Registry, type Result, type Shown, readCall } from './erc7730'
import { type Guess, bundledGuesses } from './selectors'
import { type Decoded, type Decoding, NOT_DECODED, type SafeTx, batchCalls, decode, safeTx, splitExec } from './safe'
import { settingCall } from './safe-undo'

/** A call the app's decoder doesn't read, and what the bundled data says of it. */
export interface Part {
  /** where it is, in the member's words ("Call 2 of the batch"); empty for the transaction itself */
  where: string
  to: Address
  value: bigint
  data: Hex
  operation: 0 | 1
  /** the registry's reading, or why there is none */
  result: Result
  /** names for its selector from the bundled list, when the registry doesn't read it */
  guesses: Guess[]
}

/** The parts of `t`, from `safe`; `chain` picks the registry's deployments. */
export function parts(reg: Registry, list: Record<string, string[]>, chain: number, safe: Address, t: SafeTx): Part[] {
  const out: Part[] = []
  const guess = (data: Hex) => bundledGuesses(list, data)[0]?.signature
  const walk = (tx: SafeTx, from: Address, where: string, executed: boolean) => {
    const d = decode(tx, from, executed).decoded
    if (d.kind === 'batch') {
      // as decode reads a batch: each call as the Safe making it
      batchCalls(tx)!.forEach((c, i) => walk(safeTx({ ...c, nonce: tx.nonce }), from, `${where ? `${where}, c` : 'C'}all ${i + 1} of the batch`, false))
      return
    }
    if (d.kind === 'exec') {
      walk(splitExec(tx.data)!.tx, tx.to, where ? `${where}, the executed transaction` : 'The executed transaction', true)
      return
    }
    if (d.kind !== 'raw') return
    // a delegatecall runs the contract's code as the Safe: a descriptor describes calls to it
    const result: Result = tx.operation === 1 ? { why: 'no-fit', detail: 'a delegatecall runs its code as the Safe itself' } : readCall(reg, chain, { from, to: tx.to, value: tx.value, data: tx.data }, 0, guess)
    out.push({ where, to: tx.to, value: tx.value, data: tx.data, operation: tx.operation, result, guesses: 'reading' in result ? [] : bundledGuesses(list, tx.data) })
  }
  walk(t, getAddress(safe), '', false)
  return out
}

/** A call's key in `described`: its target, value and data. */
export const callKey = (to: Address, value: bigint, data: Hex): string => `${to.toLowerCase()} ${value} ${data.toLowerCase()}`

/** What the block under a transaction says of one of its raw calls: the registry describes it
 * (ERC-7730), or `guesses` name its function (the bundled list's, or a lookup the member switched on). */
export interface CallName {
  described: boolean
  guesses: string[]
}

/** What the block says of each of `ps`, by callKey, with `looked`, the lookups' answers by the
 * call's data: the list of calls above the block says the same (#76, #78), and a described call
 * loses decode's "Not decoded" (undescribed). */
export function callNames(ps: Part[], looked: Record<string, Guess[] | string> = {}): Map<string, CallName> {
  const out = new Map<string, CallName>()
  for (const p of ps) {
    const described = 'reading' in p.result
    const l = looked[p.data]
    const guesses = described ? [] : (p.guesses.length ? p.guesses : Array.isArray(l) ? l : []).map((g) => g.signature)
    out.set(callKey(p.to, p.value, p.data), { described, guesses })
  }
  return out
}

/** decode's warnings, less "Not decoded" for each raw call `names` says is described: at the top,
 * in a batch ("Call 2: …") and in the transaction another Safe's execTransaction runs, as decode
 * words them. A guess at a function's name isn't a description: its warning stays. */
export function undescribed(d: Decoding, names: Map<string, CallName>): string[] {
  if (!names.size) return d.warnings
  const drop = new Set<string>()
  const walk = (x: Decoded, prefix: string) => {
    if (x.kind === 'raw' && names.get(callKey(x.to, x.value, x.data))?.described) drop.add(`${prefix}${NOT_DECODED}`)
    if (x.kind === 'batch') x.calls.forEach((c, i) => walk(c.decoding.decoded, `${prefix}Call ${i + 1}: `))
    if (x.kind === 'exec') walk(x.inner.decoded, `${prefix}The executed transaction: `)
  }
  walk(d.decoded, '')
  return d.warnings.filter((w) => !drop.has(w))
}

/** The warnings a screen lists for the whole of a transaction: a batch's calls say their own under
 * each call (screens/safe-shared.tsx, Describe's `warnings`), as a site's batch does (#87). */
export function notOfCalls(d: Decoding, warnings: string[]): string[] {
  return d.decoded.kind === 'batch' ? warnings.filter((w) => !/^Call \d+: /.test(w)) : warnings
}

/** The lines of a reading and of the readings embedded in it. */
function allLines(r: Reading): Line[] {
  return r.lines.flatMap((l) => (l.shown.kind === 'call' ? [l, ...allLines(l.shown.reading)] : [l]))
}

/** The tokens whose symbol and decimals a reading waits for. */
export function tokensIn(r: Reading): Address[] {
  const out = new Set<Address>()
  for (const l of allLines(r)) {
    const s = l.shown
    if ((s.kind === 'amount' && s.token && !s.meta) || (s.kind === 'ticker' && !s.meta)) out.add(getAddress(s.token as Address))
  }
  return [...out]
}

/** The addresses a reading shows. */
export function addressesIn(r: Reading): Address[] {
  const out = new Set<Address>([r.to])
  for (const l of allLines(r)) {
    const s: Shown = l.shown
    if (s.kind === 'address') out.add(s.address)
    if (s.kind === 'amount' && s.token) out.add(s.token)
    if (s.kind === 'ticker') out.add(s.token)
    if (s.kind === 'raw-call' && s.to) out.add(s.to)
  }
  return [...out]
}

/** The addresses a transaction names, by the app's decoder: targets, recipients, spenders, tokens,
 * owners, at every depth it reads. */
export function addressesOfTx(t: SafeTx, safe: Address): Address[] {
  const out = new Set<string>()
  const add = (a: Address) => out.add(getAddress(a))
  const walk = (tx: SafeTx, from: Address, executed: boolean) => {
    const d = decode(tx, from, executed).decoded
    switch (d.kind) {
      case 'eth':
        return add(d.to)
      case 'erc20':
        add(d.token)
        return add(d.to)
      case 'allowance':
        add(d.token)
        return add(d.spender)
      case 'raw':
      case 'approve':
        return add(d.to)
      case 'batch':
        return batchCalls(tx)!.forEach((c) => walk(safeTx({ ...c, nonce: tx.nonce }), from, false))
      case 'exec':
        add(d.to)
        return walk(splitExec(tx.data)!.tx, tx.to, true)
      case 'owners': {
        const c = d.change
        if (c.kind === 'add' || c.kind === 'remove') add(c.owner)
        if (c.kind === 'swap') {
          add(c.oldOwner)
          add(c.newOwner)
        }
        return
      }
      case 'self': {
        // a module, guard or fallback handler the call names (safe-undo.ts)
        const s = settingCall(tx, from)
        const named = !s ? null : s.fn === 'disableModule' ? s.module : s.fn === 'setFallbackHandler' ? s.handler : s.guard
        if (named && BigInt(named) !== 0n) add(named)
      }
    }
  }
  walk(t, getAddress(safe), false)
  out.delete(getAddress(safe))
  return [...out] as Address[]
}

/** A reading and the readings embedded in it. */
function allReadings(r: Reading): Reading[] {
  return [r, ...r.lines.flatMap((l) => (l.shown.kind === 'call' ? allReadings(l.shown.reading) : []))]
}

/** The addresses whose names a screen shows beside them already, lowercase: `ens`, an ENS name
 * over a transfer's recipient (safe-shared.tsx, SendTo) or beside an address a description shows;
 * `registry`, the registry's name at the head of a description (its contract) or beside an address
 * it shows (screens/readable.tsx). The block under the calls doesn't name them again. `readings`:
 * the descriptions the screen shows. */
export function namedInline(t: SafeTx | undefined, safe: Address, readings: Reading[]): { ens: Set<string>; registry: Set<string> } {
  const ens = new Set<string>()
  const registry = new Set<string>()
  const walk = (tx: SafeTx, from: Address, executed: boolean) => {
    const d = decode(tx, from, executed).decoded
    if (d.kind === 'eth' || d.kind === 'erc20') ens.add(d.to.toLowerCase())
    if (d.kind === 'batch') batchCalls(tx)!.forEach((c) => walk(safeTx({ ...c, nonce: tx.nonce }), from, false))
    if (d.kind === 'exec') walk(splitExec(tx.data)!.tx, tx.to, true)
  }
  if (t) walk(t, getAddress(safe), false)
  for (const r of readings.flatMap(allReadings)) {
    registry.add(r.to.toLowerCase())
    for (const l of r.lines)
      if (l.shown.kind === 'address') {
        ens.add(l.shown.address.toLowerCase())
        registry.add(l.shown.address.toLowerCase())
      }
  }
  return { ens, registry }
}

/** The selector of a part, for the screen. */
export const selectorOf = (data: Hex): Hex | null => (size(data) >= 4 ? (data.slice(0, 10).toLowerCase() as Hex) : null)
