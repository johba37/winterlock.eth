// An AdminOwner on a chain, as the app reads it: it has no view functions, so the app reads its
// storage words (core admin_owner: word 0 the admin key's verifier and the counter, word 1 the key,
// words 2s and 2s + 1 slot s, and a tree's word at 2^255 + 2^8 * safe + slot) and has the core
// parse them.

import { type Address, bytesToHex, hexToBytes, numberToHex } from 'viem'
import type { Core } from './keylog'
import type { Ctx } from './chain'
import type { Hex, KeyRef, OpRecord } from './db'

export interface SlotState {
  key: KeyRef
  /** the number of the operation that filled the slot */
  setting: number
}

export interface OwnerState {
  /** whether the owner has code on the chain */
  exists: boolean
  /** the current admin key, and how many admin operations the chain has applied */
  admin?: KeyRef
  counter: number
  /** slots 1 to 3 (index 0 unused); null when empty */
  slots: (SlotState | null)[]
}

export interface TreeState {
  root: Hex
  setting: number
  start: number
  height: number
}

const ZERO = new Uint8Array(32)

async function word(ctx: Ctx, at: Address, key: bigint | Uint8Array, blockNumber?: bigint): Promise<Uint8Array> {
  const slot = typeof key === 'bigint' ? numberToHex(key, { size: 32 }) : bytesToHex(key)
  const v = await ctx.client.getStorageAt({ address: at, slot, blockNumber })
  return v ? hexToBytes(v) : ZERO
}

const hex = (b: Uint8Array) => bytesToHex(b) as Hex

/** The owner's state on a chain: missing (no code, counter 0, slots empty) or its words. */
export async function readOwner(ctx: Ctx, core: Core, owner: Address, blockNumber?: bigint): Promise<OwnerState> {
  const code = await ctx.client.getCode({ address: owner, blockNumber })
  if (!code || code === '0x') return { exists: false, counter: 0, slots: [null, null, null, null] }
  const [w0, w1, ...slotWords] = await Promise.all([0n, 1n, 2n, 3n, 4n, 5n, 6n, 7n].map((k) => word(ctx, owner, k, blockNumber)))
  const st = await core.call<{ verifier: Uint8Array; key: Uint8Array; counter: number } | null>('adminState', { word0: w0, word1: w1 })
  if (!st) throw new Error(`${owner} has code but no admin key: it isn't an AdminOwner`)
  const slots: (SlotState | null)[] = [null]
  for (let s = 1; s <= 3; s++) {
    const r = await core.call<{ verifier: Uint8Array; key: Uint8Array; setting: number } | null>('adminSlotState', { word: slotWords[2 * s - 2], keyWord: slotWords[2 * s - 1] })
    slots.push(r ? { key: { verifier: hex(r.verifier), key: hex(r.key) }, setting: r.setting } : null)
  }
  return { exists: true, admin: { verifier: hex(st.verifier), key: hex(st.key) }, counter: st.counter, slots }
}

/** The tree the owner holds for (safe, slot), if any; it counts while the slot's setting is its own. */
export async function readAdminTree(ctx: Ctx, core: Core, owner: Address, safe: Address, slot: number, blockNumber?: bigint): Promise<TreeState | null> {
  const key = await core.call<Uint8Array>('adminTreeStorageKey', { safe: hexToBytes(safe), slot })
  const t = await core.call<{ root: Uint8Array; setting: number; start: number; height: number } | null>('adminTreeWord', { word: await word(ctx, owner, key, blockNumber) })
  return t && { root: hex(t.root), setting: t.setting, start: t.start, height: t.height }
}

/** The calls that bring a chain at `counter` up to the app's list: the answered operations from
 * counter + 1 on, in order, as far as they run without a gap. */
export function catchUp(list: OpRecord[], counter: number): Hex[] {
  const by = new Map(list.map((o) => [o.number, o]))
  const calls: Hex[] = []
  for (let n = counter + 1; by.get(n)?.call; n++) calls.push(by.get(n)!.call!)
  return calls
}

export const sameKey = (a: KeyRef | undefined, b: KeyRef | undefined) => !!a && !!b && a.verifier.toLowerCase() === b.verifier.toLowerCase() && a.key.toLowerCase() === b.key.toLowerCase()
