// An AdminOwner on a chain, as the app reads it: it has no view functions, so the app reads its
// storage words (core admin_owner: word 0 the admin key's verifier and the counter, word 1 the key,
// words 2s and 2s + 1 slot s, and a tree's word at 2^255 + 2^8 * safe + slot) and has the core
// parse them.

import { type Address, bytesToHex, getAddress, hexToBytes, numberToHex, size, slice } from 'viem'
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

/** An operation's call read back (core admin_owner.rs, set_slot_call and update_call): setSlot's
 * slot, verifier and key (the empty key empties the slot), or update's verifier, key and reset. */
export function opOfCall(call: Hex): OpRecord['op'] | null {
  if (size(call) < 4 + 3 * 32) return null
  const word = (i: number) => slice(call, 4 + 32 * i, 4 + 32 * (i + 1))
  const key = (w: Hex, k: Hex): KeyRef => ({ verifier: getAddress(slice(w, 12)), key: k.toLowerCase() as Hex })
  switch (slice(call, 0, 4)) {
    case '0xc9e164a0': {
      const slot = Number(BigInt(word(0)))
      return BigInt(word(1)) === 0n && BigInt(word(2)) === 0n ? { kind: 'empty', slot } : { kind: 'set', slot, key: key(word(1), word(2)) }
    }
    case '0xa272d2cb':
      return { kind: 'update', key: key(word(0), word(1)), reset: BigInt(word(2)) !== 0n }
  }
  return null
}

/** This browser's list with the relayer's (#28): under a number both hold, the relayer's, which
 * every browser of the owner reads; an operation of this browser under it was handed in after
 * another and is never sent. */
export function withRelayerOps(list: OpRecord[], owner: string, remote: { number: number; call: Hex }[]): OpRecord[] {
  const by = new Map(list.map((o) => [o.number, o]))
  for (const r of remote) {
    const op = opOfCall(r.call)
    if (op) by.set(r.number, { owner: owner.toLowerCase(), number: r.number, op, request: '', call: r.call, at: 0 })
  }
  return [...by.values()].sort((a, b) => a.number - b.number)
}

/** A pairing's operation: its number and slot, and the admin key that must sign it. */
export interface PairingPlan {
  number: number
  slot: number
  signer: KeyRef
}

/** A slot of the owner as it will be once every chain has applied the list's answered operations. */
export interface SlotView {
  slot: number
  /** the key it holds, or null: empty */
  key: KeyRef | null
  /** the operation that last set or emptied it; 0 for an empty slot as the chains show it */
  setting: number
  /** every chain where the owner exists shows it so (false while the owner is on no chain) */
  applied: boolean
}

/** The furthest chain's counter, and the admin key for the list's next operation: the one that
 * chain holds (the first one on no chain), or the key of an answered update in the list past its
 * counter (#14: the admin key moved, not yet applied everywhere). */
function furthest(chains: OwnerState[], firstAdmin?: KeyRef, list: OpRecord[] = []): { top: OwnerState | null; counter: number; signer?: KeyRef } {
  let top: OwnerState | null = null
  for (const st of chains) if (st.exists && (!top || st.counter > top.counter)) top = st
  const counter = top?.counter ?? 0
  let signer = top?.admin ?? firstAdmin
  const by = new Map(list.map((o) => [o.number, o]))
  for (let n = counter + 1; by.get(n)?.call; n++) {
    const o = by.get(n)!.op
    if (o.kind === 'update') signer = o.key
  }
  return { top, counter, signer }
}

/** The owner's admin key once every chain has applied the list's answered operations. */
export function adminKeyNow(list: OpRecord[], firstAdmin: KeyRef, chains: OwnerState[]): KeyRef {
  return furthest(chains, firstAdmin, list).signer!
}

/** The owner's three slots (index 0 is slot 1): the furthest chain's, then the list's answered
 * operations past its counter, in order and without a gap. A slot is applied when every chain where
 * the owner exists holds the same in it and no operation still to come touches it. */
export function ownerSlots(list: OpRecord[], chains: OwnerState[]): SlotView[] {
  const here = chains.filter((s) => s.exists)
  const { top, counter } = furthest(chains)
  const same = (a: SlotState | null, b: SlotState | null) => (!a && !b) || (!!a && !!b && a.setting === b.setting && sameKey(a.key, b.key))
  const slots: SlotView[] = [1, 2, 3].map((slot) => {
    const s = top?.slots[slot] ?? null
    return { slot, key: s?.key ?? null, setting: s?.setting ?? 0, applied: !!top && here.every((h) => same(h.slots[slot], s)) }
  })
  const by = new Map(list.map((o) => [o.number, o]))
  for (let n = counter + 1; by.get(n)?.call; n++) {
    const o = by.get(n)!.op
    if (o.kind === 'set') slots[o.slot - 1] = { slot: o.slot, key: o.key, setting: n, applied: false }
    else if (o.kind === 'empty') slots[o.slot - 1] = { slot: o.slot, key: null, setting: n, applied: false }
    else if (o.reset) for (const s of slots) Object.assign(s, { key: null, setting: n, applied: false })
  }
  return slots
}

/** Pairing refused: every slot holds a key. The member may replace one (`planPairing`'s `replace`). */
export class SlotsFull extends Error {
  constructor() {
    super('All three of your owner’s slots hold keys. Take out the key of a device you no longer use, or replace it with this browser’s.')
  }
}

const nextNumber = (list: OpRecord[], counter: number) => Math.max(counter, ...list.map((o) => o.number), 0) + 1

/** The number and slot for putting this browser's key (`key`) into the owner, from the owner's
 * list (`ops(db, owner)`) and its state on each chain. An earlier try of this pairing, unanswered
 * and not yet passed by a chain, is the same operation: its number and slot again (a number shown
 * for one operation is never given to another, #20). Otherwise the number after every one the
 * chains applied and the list holds, and the first slot neither a chain nor an answered operation
 * past the chains' counter has filled; or `replace`, a slot whose key this browser's takes the
 * place of (#39). Every slot full and none to replace: `SlotsFull`. `list` is sorted by number. */
export function planPairing(list: OpRecord[], key: Hex, firstAdmin: KeyRef, chains: OwnerState[], replace?: number): PairingPlan {
  const again = list.find((o) => !o.call && o.op.kind === 'set' && o.op.key.key.toLowerCase() === key.toLowerCase() && (replace === undefined || o.op.slot === replace))
  const { counter, signer } = furthest(chains, firstAdmin, list)
  const used = new Set<number>()
  for (const st of chains) if (st.exists) for (let s = 1; s <= 3; s++) if (st.slots[s]) used.add(s)
  if (again && again.op.kind === 'set' && again.number > counter) return { number: again.number, slot: again.op.slot, signer: signer! }
  // answered operations the chains haven't applied yet (another browser's pairing, from the
  // relayer's list) fill or empty their slots first
  for (const o of list) {
    if (!o.call || o.number <= counter) continue
    if (o.op.kind === 'set') used.add(o.op.slot)
    else if (o.op.kind === 'empty') used.delete(o.op.slot)
  }
  const number = nextNumber(list, counter)
  if (replace !== undefined) {
    if (![1, 2, 3].includes(replace)) throw new Error('A slot is 1, 2 or 3.')
    return { number, slot: replace, signer: signer! }
  }
  const slot = [1, 2, 3].find((s) => !used.has(s))
  if (!slot) throw new SlotsFull()
  return { number, slot, signer: signer! }
}

/** The number for emptying `slot` (#39), as `planPairing` picks one: an earlier unanswered try to
 * empty it that no chain has passed keeps its number; otherwise the next one. */
export function planEmpty(list: OpRecord[], slot: number, firstAdmin: KeyRef, chains: OwnerState[]): PairingPlan {
  const { counter, signer } = furthest(chains, firstAdmin, list)
  const again = list.find((o) => !o.call && o.op.kind === 'empty' && o.op.slot === slot && o.number > counter)
  return { number: again?.number ?? nextNumber(list, counter), slot, signer: signer! }
}

/** The move of the admin key to `key` (#14). `answered`: an update to that key, answered and in the
 * list past the furthest chain's counter: the move is signed already, and only sent. Otherwise its
 * number and the admin key that must sign it: an earlier try of this same move that no chain has
 * passed keeps its number (the current admin key may have signed it before the answer was kept;
 * signing the same operation again is fine), else the next one. */
export type UpdatePlan = { answered: OpRecord } | { number: number; signer: KeyRef }

export function planUpdate(list: OpRecord[], key: KeyRef, firstAdmin: KeyRef, chains: OwnerState[]): UpdatePlan {
  const { counter, signer } = furthest(chains, firstAdmin, list)
  const mine = list.filter((o) => o.number > counter && o.op.kind === 'update' && sameKey(o.op.key, key))
  const answered = mine.find((o) => o.call)
  if (answered) return { answered }
  if (sameKey(signer, key)) throw new Error('That device’s key already is your owner’s admin key.')
  return { number: mine[0]?.number ?? nextNumber(list, counter), signer: signer! }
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
