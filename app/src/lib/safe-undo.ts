// Putting a Safe's other ways in back to the default: the only calls to the Safe itself, beyond a
// cancel and a change of owners or threshold, that Winterlock signs (takeover.ts). From the queue
// and from the Safe's screen (screens/safe-undo.tsx), never for a site:
//   - removing a module: disableModule(prevModule, module);
//   - removing a guard: setGuard(0), and on Safe v1.5.0, the release that has one, the module
//     guard's setModuleGuard(0);
//   - putting back Safe's own default fallback handler: setFallbackHandler(h) where h is
//     CompatibilityFallbackHandler for the Safe's version, at its canonical address, its code there
//     checked by hash as flows.ts's checkMultiSend checks MultiSendCallOnly's.
// Every other call to these functions stays refused: a guard or module guard that isn't zero,
// another handler, no handler (the zero address, which ends the Safe's message checks), and
// enableModule. The pure part says which calls have that shape; checkUndos reads the Safe's version
// and the handler's code from the chain.

import { type Address, type Hex, decodeFunctionData, encodeFunctionData, getAddress, isAddressEqual, keccak256, parseAbi, size, zeroAddress } from 'viem'
import type { Ctx } from './chain'
import { Refused } from './keylog'
import { SENTINEL } from './owner-calls'
import { SAFE_ABI, type SafeTx, batchCalls } from './safe'

export const UNDO_ABI = parseAbi([
  'function disableModule(address prevModule, address module)',
  'function setGuard(address guard)',
  'function setModuleGuard(address moduleGuard)',
  'function setFallbackHandler(address handler)',
])

const MODULES_ABI = parseAbi(['function getModulesPaginated(address start, uint256 pageSize) view returns (address[] array, address next)'])

/**
 * Safe's CompatibilityFallbackHandler for each Safe version: its canonical address and the
 * keccak256 of its runtime code, as safe-global/safe-deployments lists them under
 * "deployments.canonical" in src/assets/v<version>/compatibility_fallback_handler.json, release
 * v1.37.68 (https://github.com/safe-global/safe-deployments, commit
 * 9884ff9a5d533f8676d032a6cc34100cfa80deb9; MIT). On 2026-12-11 the code at each address on
 * Sepolia and on Arbitrum One hashed to these (eth_getCode over their public RPCs).
 */
export const DEFAULT_HANDLER: Readonly<Record<string, { address: Address; codeHash: Hex }>> = {
  '1.3.0': { address: getAddress('0xf48f2B2d2a534e402487b3ee7C18c33Aec0Fe5e4'), codeHash: '0x03e69f7ce809e81687c69b19a7d7cca45b6d551ffdec73d9bb87178476de1abf' },
  '1.4.1': { address: getAddress('0xfd0732Dc9E303f09fCEf3a7388Ad10A83459Ec99'), codeHash: '0x7c6007a5d711cea8dfd5d91f5940ec29c7f200fe511eb1fc1397b367af3c42f9' },
  '1.5.0': { address: getAddress('0x3EfCBb83A4A7AfcB4F68D501E2c2203a38be77f4'), codeHash: '0x3c6a85bcf7b563daa624b884b4e9a1b9fa5371edde7be945d998071a48f28bbc' },
}

/** Of those releases, the ones with setModuleGuard. All three have setGuard (since v1.3.0). */
const HAS_MODULE_GUARD = ['1.5.0']

/** The release whose default handler is at `a`, if one is. */
export const handlerRelease = (a: Address): string | undefined => Object.keys(DEFAULT_HANDLER).find((v) => isAddressEqual(DEFAULT_HANDLER[v].address, a))

const isZero = (a: Address) => BigInt(a) === 0n

/** A call to one of the four functions, decoded. */
export type SettingCall =
  | { fn: 'disableModule'; prev: Address; module: Address }
  | { fn: 'setGuard'; guard: Address }
  | { fn: 'setModuleGuard'; guard: Address }
  | { fn: 'setFallbackHandler'; handler: Address }

/** A call to the Safe itself, with no ETH, to one of the four functions in its exact encoding
 * (nothing after the arguments, nothing in them Solidity's encoding wouldn't give), or null. */
export function settingCall(c: { to: Address; value: bigint; data: Hex }, safe: Address): SettingCall | null {
  if (!isAddressEqual(c.to, safe) || c.value !== 0n || size(c.data) < 4) return null
  let d
  try {
    d = decodeFunctionData({ abi: UNDO_ABI, data: c.data })
  } catch {
    return null
  }
  if ((encodeFunctionData({ abi: UNDO_ABI, functionName: d.functionName, args: d.args } as never) as Hex).toLowerCase() !== c.data.toLowerCase()) return null
  const a = (i: number) => getAddress(d.args[i] as Address)
  switch (d.functionName) {
    case 'disableModule':
      return { fn: 'disableModule', prev: a(0), module: a(1) }
    case 'setGuard':
      return { fn: 'setGuard', guard: a(0) }
    case 'setModuleGuard':
      return { fn: 'setModuleGuard', guard: a(0) }
    case 'setFallbackHandler':
      return { fn: 'setFallbackHandler', handler: a(0) }
  }
}

/** A setting put back: what passes the takeover rule from the queue and the Safe's screen. */
export type Undo = { kind: 'module'; prev: Address; module: Address } | { kind: 'guard' } | { kind: 'module-guard' } | { kind: 'handler'; handler: Address }

/**
 * The setting a call puts back, by its shape alone, or null: a module removed, a guard or module
 * guard set to zero, or a fallback handler set to one of Safe's default handlers. Whether the Safe
 * has a module guard, and whether the handler is its version's with the right code, is checkUndos'.
 */
export function undoOf(c: { to: Address; value: bigint; data: Hex }, safe: Address): Undo | null {
  const s = settingCall(c, safe)
  if (!s) return null
  switch (s.fn) {
    case 'disableModule':
      return { kind: 'module', prev: s.prev, module: s.module }
    case 'setGuard':
      return isZero(s.guard) ? { kind: 'guard' } : null
    case 'setModuleGuard':
      return isZero(s.guard) ? { kind: 'module-guard' } : null
    case 'setFallbackHandler':
      return handlerRelease(s.handler) ? { kind: 'handler', handler: s.handler } : null
  }
}

/** The settings a transaction puts back: its own call's, or each call's of a batch. */
export function undoCalls(tx: SafeTx, safe: Address): Undo[] {
  const calls = tx.operation === 1 ? (batchCalls(tx) ?? []) : [tx]
  return calls.flatMap((c) => {
    const u = undoOf(c, safe)
    return u ? [u] : []
  })
}

/** Whether a transaction removes a guard or a module guard: signing it needs a hold. */
export const removesGuard = (tx: SafeTx, safe: Address): boolean => undoCalls(tx, safe).some((u) => u.kind === 'guard' || u.kind === 'module-guard')

/** The Safe's version as its VERSION() says it. A read that fails throws a plain Error, not
 * Refused: it refuses nothing on the queue's screen, and signing stops with it. */
export async function safeVersion(ctx: Ctx, safe: Address): Promise<string> {
  try {
    return await ctx.client.readContract({ address: safe, abi: SAFE_ABI, functionName: 'VERSION' })
  } catch {
    throw new Error('The app couldn’t read the Safe’s version from the chain. Try again.')
  }
}

/**
 * The checks that read the chain, for the settings a transaction puts back (undoCalls): the Safe's
 * version has the function, and a fallback handler is that version's CompatibilityFallbackHandler
 * at its canonical address with its code there. A module's removal needs none of it.
 */
export async function checkUndos(ctx: Ctx, safe: Address, undos: Undo[]): Promise<void> {
  if (!undos.some((u) => u.kind !== 'module')) return
  const version = await safeVersion(ctx, safe)
  if (!DEFAULT_HANDLER[version]) {
    throw new Refused(
      `Winterlock doesn’t sign this. It removes a guard or puts back a fallback handler, and Winterlock knows which functions and default handler a Safe has only for v1.3.0, v1.4.1 and v1.5.0; this Safe says it is v${version}.`,
    )
  }
  for (const u of undos) {
    if (u.kind === 'module-guard' && !HAS_MODULE_GUARD.includes(version))
      throw new Refused(`Winterlock doesn’t sign this. Safe v${version} has no module guard (Safe v1.5.0 has one): its fallback handler would get the call to setModuleGuard.`)
    if (u.kind === 'handler') await checkDefaultHandler(ctx, version, u.handler)
  }
}

/** `handler` is Safe's default fallback handler for a Safe of `version`: at that release's
 * canonical address, with that release's code there. */
export async function checkDefaultHandler(ctx: Ctx, version: string, handler: Address): Promise<void> {
  const d = DEFAULT_HANDLER[version]
  if (!d) throw new Refused(`Winterlock doesn’t sign this. It knows no default fallback handler for Safe v${version}.`)
  if (!isAddressEqual(handler, d.address)) {
    const r = handlerRelease(handler)
    throw new Refused(
      `Winterlock doesn’t sign this. It sets the fallback handler to ${handler}${r ? `, Safe’s CompatibilityFallbackHandler ${r}` : ''}: the default for this Safe’s version, v${version}, is the one at ${d.address}.`,
    )
  }
  const code = await ctx.client.getCode({ address: d.address })
  if (!code || code === '0x') throw new Refused(`There is no CompatibilityFallbackHandler at ${d.address} on ${ctx.chain.name}: the app won’t make it the Safe’s fallback handler.`)
  if (keccak256(code) !== d.codeHash) throw new Refused(`The code at ${d.address} isn’t Safe’s CompatibilityFallbackHandler ${version}: the app won’t make it the Safe’s fallback handler.`)
}

// --- for the Safe's screen ---

/** What the member asks for on the Safe's screen. */
export type UndoAsk = { kind: 'module'; module: Address } | { kind: 'guard' } | { kind: 'module-guard' } | { kind: 'handler' }

/** The module before `module` in the Safe's list, read now: the sentinel for the first. */
export async function prevModule(ctx: Ctx, safe: Address, module: Address): Promise<Address> {
  let start: Address = SENTINEL
  // Safe's linked list, a page at a time: each page starts after `start`
  for (let page = 0; page < 20; page++) {
    const [list, next] = await ctx.client.readContract({ address: safe, abi: MODULES_ABI, functionName: 'getModulesPaginated', args: [start, 50n] })
    const i = list.findIndex((m) => isAddressEqual(m, module))
    if (i >= 0) return getAddress(i === 0 ? start : list[i - 1])
    if (!list.length || isAddressEqual(next, SENTINEL) || isAddressEqual(next, zeroAddress)) break
    start = getAddress(list[list.length - 1])
  }
  throw new Error(`${module} isn’t a module of this Safe now.`)
}

/** The Safe's call that puts a setting back. */
export function undoCall(safe: Address, u: Undo): { to: Address; value: bigint; data: Hex } {
  const data =
    u.kind === 'module'
      ? encodeFunctionData({ abi: UNDO_ABI, functionName: 'disableModule', args: [u.prev, u.module] })
      : u.kind === 'guard'
        ? encodeFunctionData({ abi: UNDO_ABI, functionName: 'setGuard', args: [zeroAddress] })
        : u.kind === 'module-guard'
          ? encodeFunctionData({ abi: UNDO_ABI, functionName: 'setModuleGuard', args: [zeroAddress] })
          : encodeFunctionData({ abi: UNDO_ABI, functionName: 'setFallbackHandler', args: [u.handler] })
  return { to: getAddress(safe), value: 0n, data }
}

/** What the member asked for, as the setting put back: a module's place in the list, and the
 * default handler of the Safe's version, read now. */
export async function undoFor(ctx: Ctx, safe: Address, ask: UndoAsk): Promise<Undo> {
  if (ask.kind === 'module') return { kind: 'module', prev: await prevModule(ctx, safe, ask.module), module: getAddress(ask.module) }
  if (ask.kind !== 'handler') return ask
  const version = await safeVersion(ctx, safe)
  const d = DEFAULT_HANDLER[version]
  if (!d) throw new Refused(`Winterlock knows no default fallback handler for Safe v${version}: it knows those of v1.3.0, v1.4.1 and v1.5.0.`)
  return { kind: 'handler', handler: d.address }
}
