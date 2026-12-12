// An AdminOwner on a chain, as the app reads it: it has no view functions, so the app reads its
// storage words (core admin_owner: word 0 the admin key's verifier and the counter, word 1 the key,
// words 2s and 2s + 1 slot s, and a tree's word at 2^255 + 2^8 * safe + slot) and has the core
// parse them.

import { type Address, bytesToHex, getAddress, hexToBytes, numberToHex, size, slice } from 'viem'
import type { Core } from './keylog'
import type { Ctx } from './chain'
import type { Basis, Hex, KeyRef, OpRecord } from './db'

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

/** The owner's state on a chain: missing (no code, counter 0, slots empty) or its words. Read at one
 * block, always: the code and the eight words at `blockNumber`, or at the block the node names first.
 * Read at "latest" one by one, a node (or two backends of a public one) could give the counter of one
 * block and the slots of another, a state that never was, and an operation planned on it. A node
 * that doesn't have the block it named yet: the block asked for once more. */
export async function readOwner(ctx: Ctx, core: Core, owner: Address, blockNumber?: bigint): Promise<OwnerState> {
  if (blockNumber !== undefined) return readOwnerAt(ctx, core, owner, blockNumber)
  try {
    return await readOwnerAt(ctx, core, owner, await ctx.client.getBlockNumber({ cacheTime: 0 }))
  } catch {
    return readOwnerAt(ctx, core, owner, await ctx.client.getBlockNumber({ cacheTime: 0 }))
  }
}

async function readOwnerAt(ctx: Ctx, core: Core, owner: Address, blockNumber: bigint): Promise<OwnerState> {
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
 * slot, the key it expects there (none: empty) and the key it puts there (the empty key empties the
 * slot), or update's verifier, key and reset. */
export function opOfCall(call: Hex): OpRecord['op'] | null {
  if (size(call) < 4 + 3 * 32) return null
  const word = (i: number) => slice(call, 4 + 32 * i, 4 + 32 * (i + 1))
  const key = (w: Hex, k: Hex): KeyRef => ({ verifier: getAddress(slice(w, 12)), key: k.toLowerCase() as Hex })
  const none = (w: Hex, k: Hex) => BigInt(w) === 0n && BigInt(k) === 0n
  switch (slice(call, 0, 4)) {
    case '0x8acdb3b6': {
      if (size(call) < 4 + 6 * 32) return null
      const slot = Number(BigInt(word(0)))
      const was = none(word(1), word(2)) ? null : key(word(1), word(2))
      return none(word(3), word(4)) ? { kind: 'empty', slot, was } : { kind: 'set', slot, was, key: key(word(3), word(4)) }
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

/** A pairing's operation: its number and slot, and the admin key that must sign it. `done`: this
 * browser's key is in `slot` already, once the walk's operations apply (`ownerSlots`), under
 * operation `number`: the answer was kept and the pairing stopped before its end (a crash, a closed
 * tab), or the board signed it again (admin-sign.tsx). Its answered record, or null when only the
 * chains hold it: the pairing goes on from the hand-in, and nothing is signed again. */
export interface PairingPlan {
  number: number
  slot: number
  /** the key the walk gives in `slot` below `number`, which the operation names as expected there;
   * null: empty */
  was: KeyRef | null
  signer: KeyRef
  /** the owner the walk gives below `number`: the operation's record keeps it */
  basis: Basis
  done?: OpRecord | null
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

/** One walk, from the furthest chain's counter over the list's answered operations, in order and
 * without a gap. `number`: the first number past it without an answered operation, the only number
 * the app plans an operation under. `signer`: the admin key after the walk, the one that signs under
 * that number: the furthest chain's (the first one on no chain), or the key of an answered update in
 * the walk (#14: the admin key moved, not yet applied everywhere). Number and signer come from the
 * same walk, so an operation is never planned past a number the walk didn't reach, nor signed by a
 * key an operation below it replaces. `open`: the unanswered record under `number`, if any: an
 * earlier try, the same operation again or one the new one replaces (db.ts, putOp). */
function furthest(chains: OwnerState[], firstAdmin?: KeyRef, list: OpRecord[] = []): { top: OwnerState | null; counter: number; number: number; signer?: KeyRef; basis?: Basis; open?: OpRecord } {
  let top: OwnerState | null = null
  for (const st of chains) if (st.exists && (!top || st.counter > top.counter)) top = st
  const counter = top?.counter ?? 0
  const admin = top?.admin ?? firstAdmin
  let basis = admin ? basisOf(top, admin) : undefined
  const by = new Map(list.map((o) => [o.number, o]))
  let n = counter + 1
  for (; by.get(n)?.call; n++) if (basis) basis = applied(basis, by.get(n)!.op, n)
  const open = list.find((o) => o.number === n && !o.call)
  return { top, counter, number: n, signer: basis?.admin ?? admin, ...(basis ? { basis } : {}), ...(open ? { open } : {}) }
}

/** The owner as a chain shows it (`Basis`); on a chain where it isn't yet, its first admin key and
 * three empty slots. */
export function basisOf(st: OwnerState | null, firstAdmin: KeyRef): Basis {
  const exists = !!st?.exists
  return { admin: (exists && st!.admin) || firstAdmin, slots: [1, 2, 3].map((s) => (exists && st!.slots[s] ? { key: st!.slots[s]!.key, setting: st!.slots[s]!.setting } : null)) }
}

/** Whether a slot holds what a slot's operation expects: the key `was`, or nothing for null. */
export function holdsExpected(s: { key: KeyRef } | null | undefined, was: KeyRef | null): boolean {
  return was ? !!s && sameKey(s.key, was) : !s
}

/** A slot's operation that changes nothing on the owner `b`: the slot doesn't hold what it expects.
 * It still uses up its number. */
export function changesNothing(b: Basis, op: OpRecord['op']): boolean {
  return (op.kind === 'set' || op.kind === 'empty') && !holdsExpected(b.slots[op.slot - 1], op.was)
}

/** Operation `n`, a slot's operation whose slot holds `held` when it applies, something else than it
 * expects (`outcome`: 'unchanged'): what the member reads. In no tense: the same before and after a
 * chain applies it. */
export function unchangedText(n: number, op: OpRecord['op'], held: SlotState | null): string {
  if (op.kind !== 'set' && op.kind !== 'empty') return ''
  return `Operation ${n} changes nothing: when it applies, slot ${op.slot} holds ${held ? `key ${shortKey(held.key)} (put there by operation ${held.setting})` : 'nothing'}, and the operation expects ${op.was ? `key ${shortKey(op.was)}` : 'it empty'}. Number ${n} is used up.`
}

/** The owner below number `n` as one walk gives it, and whether that walk reaches past `n`: from the
 * furthest chain if it has passed `n` (`below` then unknown here: null), else the walk over the
 * list's answered operations up to `n`. `reaches` false: an operation below `n` is in neither list. */
export function walkTo(chains: OwnerState[], firstAdmin: KeyRef, list: OpRecord[], n: number): { reaches: boolean; below: Basis | null } {
  const passed = chains.some((st) => st.exists && st.counter >= n)
  if (passed) return { reaches: true, below: null }
  const below = basisBelow(chains, firstAdmin, list, n)
  return { reaches: !!below && !!list.find((o) => o.number === n && o.call), below }
}

/** `b` once operation `n` (`op`) applies; `b` itself when it changes nothing. */
function applied(b: Basis, op: OpRecord['op'], n: number): Basis {
  // kept only unanswered: its answer is kept as the update it names
  if (op.kind === 'new-words') throw new Error(`operation ${n}, an update to new words, is in the walk unanswered`)
  if (op.kind === 'update') return { admin: op.key, slots: op.reset ? [null, null, null] : b.slots }
  if (changesNothing(b, op)) return b
  const slots = [...b.slots]
  slots[op.slot - 1] = op.kind === 'set' ? { key: op.key, setting: n } : null
  return { admin: b.admin, slots }
}

/** Two owners alike: the admin key, and each slot's key and the operation that set it. */
export function sameBasis(a: Basis | undefined, b: Basis | undefined): boolean {
  if (!a || !b || !sameKey(a.admin, b.admin)) return false
  return [0, 1, 2].every((i) => {
    const x = a.slots[i]
    const y = b.slots[i]
    return (!x && !y) || (!!x && !!y && x.setting === y.setting && sameKey(x.key, y.key))
  })
}

/** The owner the walk gives below number `n`: the furthest chain's, then the list's answered
 * operations up to n − 1, in order and without a gap. Null when the walk doesn't reach n, or a chain
 * has passed it. */
export function basisBelow(chains: OwnerState[], firstAdmin: KeyRef, list: OpRecord[], n: number): Basis | null {
  let top: OwnerState | null = null
  for (const st of chains) if (st.exists && (!top || st.counter > top.counter)) top = st
  const counter = top?.counter ?? 0
  if (counter >= n) return null
  let b = basisOf(top, firstAdmin)
  const by = new Map(list.map((o) => [o.number, o]))
  for (let m = counter + 1; m < n; m++) {
    const r = by.get(m)
    if (!r?.call) return null
    b = applied(b, r.op, m)
  }
  return b
}


/** What `op` does to the owner `b`, in the words the member confirms an answer they didn't ask for
 * in: the slot's key it puts in, replaces or takes out, or the admin key it moves to. */
export function effectOn(b: Basis, op: OpRecord['op']): string {
  if (op.kind === 'new-words') return `moves your admin key to new words the phone makes${op.reset ? ', and empties every slot' : ''}`
  if (op.kind === 'update') return `moves your admin key to ${shortKey(op.key)}${op.reset ? ', and empties every slot' : ''}`
  const s = b.slots[op.slot - 1]
  if (changesNothing(b, op))
    return `would change nothing: slot ${op.slot} holds ${s ? `key ${shortKey(s.key)} (put there by operation ${s.setting})` : 'nothing'}, the operation expects ${op.was ? `key ${shortKey(op.was)}` : 'it empty'}`
  if (op.kind === 'empty') return s ? `empties slot ${op.slot}, which holds key ${shortKey(s.key)} (put there by operation ${s.setting})` : `empties slot ${op.slot}, which is empty already`
  if (!s) return `puts key ${shortKey(op.key)} into slot ${op.slot}, which is empty`
  if (sameKey(s.key, op.key)) return `puts key ${shortKey(op.key)} into slot ${op.slot}, which holds it already`
  return `REPLACES the key in slot ${op.slot} (${shortKey(s.key)}, put there by operation ${s.setting}) with key ${shortKey(op.key)}`
}

/** A request to the relayer for a chain at `st` (a hand-in, or a setup's operations): the walk from
 * its counter over the merged list's answered operations, in order and without a gap, up to `upTo`.
 * One the relayer holds (`held`) is its. One of this browser's goes only while the walk below its
 * number gives the owner it was planned on (`basis`): the walk stops at the first that doesn't
 * (`stopped`), and nothing above it goes. `ops`: the operations the walk passed, in order. */
export function walkFrom(st: OwnerState, firstAdmin: KeyRef, list: OpRecord[], held: Set<number>, upTo = Number.MAX_SAFE_INTEGER): { ops: OpRecord[]; stopped?: OpRecord } {
  const by = new Map(list.map((o) => [o.number, o]))
  let b = basisOf(st, firstAdmin)
  const ops: OpRecord[] = []
  for (let n = st.counter + 1; n <= upTo; n++) {
    const r = by.get(n)
    if (!r?.call) break
    if (!held.has(n) && !sameBasis(r.basis, b)) return { ops, stopped: r }
    ops.push(r)
    b = applied(b, r.op, n)
  }
  return { ops }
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
    // one that finds its slot holding something else than it expects changes nothing
    if ((o.kind === 'set' || o.kind === 'empty') && !holdsExpected(slots[o.slot - 1].key ? { key: slots[o.slot - 1].key! } : null, o.was)) continue
    if (o.kind === 'set') slots[o.slot - 1] = { slot: o.slot, key: o.key, setting: n, applied: false }
    else if (o.kind === 'empty') slots[o.slot - 1] = { slot: o.slot, key: null, setting: n, applied: false }
    else if (o.reset) for (const s of slots) Object.assign(s, { key: null, setting: n, applied: false })
  }
  return slots
}

/** The slots other than `except` that hold `key`, in order (#67). Keys are compared by their 32
 * bytes, whatever verifier a slot names: whoever holds a key signs through every slot that holds
 * it, and emptying one of them leaves it in the others. */
export function slotsWith(slots: SlotView[], key: Hex, except?: number): number[] {
  return slots.filter((s) => s.slot !== except && !!s.key && s.key.key.toLowerCase() === key.toLowerCase()).map((s) => s.slot)
}

/** How a list of the slots names one (#67). `holds`: 'this' for the slot this browser's pairing
 * filled (its key, put there by the operation its device record names), 'same' for this browser's
 * key put into a slot by another operation, 'other' for another key, 'empty'. `also`: the other
 * slots that hold the same key (`slotsWith`). */
export interface SlotMark {
  holds: 'this' | 'same' | 'other' | 'empty'
  also: number[]
}

/** Each slot's mark (index 0 is slot 1); `me`: this browser's key and the operation that paired it,
 * if it is paired. */
export function slotMarks(slots: SlotView[], me?: { publicKey: Hex; setting: number }): SlotMark[] {
  return slots.map((s) => {
    if (!s.key) return { holds: 'empty', also: [] }
    const mine = !!me && s.key.key.toLowerCase() === me.publicKey.toLowerCase()
    return { holds: mine ? (s.setting === me.setting ? 'this' : 'same') : 'other', also: slotsWith(slots, s.key.key, s.slot) }
  })
}

/** Pairing refused: every slot holds a key. The member may replace one (`planPairing`'s `replace`). */
export class SlotsFull extends Error {
  constructor() {
    super('All three of your Winterlock signer’s slots hold keys. Take out the key of a device you no longer use, or replace it with this browser’s.')
  }
}

/** The number and slot for putting this browser's key (`key`) into the owner, from the owner's
 * list (`ops(db, owner)`) and its state on each chain. The number is the walk's (`furthest`): the
 * first one without an answered operation. An earlier try of this pairing under it, unanswered, is
 * the same operation: its slot again. Otherwise the first slot neither a chain nor an answered
 * operation of the walk has filled; or `replace`, a slot whose key this browser's takes the place of
 * (#39). An unanswered try of another operation under the number is replaced (db.ts, putOp): the
 * admin key answers at most one operation per number that the list keeps. Every slot full and none
 * to replace: `SlotsFull`. `list` is sorted by number. */
export function planPairing(list: OpRecord[], key: Hex, firstAdmin: KeyRef, chains: OwnerState[], replace?: number): PairingPlan {
  const { top, counter, number, signer, basis, open } = furthest(chains, firstAdmin, list)
  const held = ownerSlots(list, chains).find((s) => s.key?.key.toLowerCase() === key.toLowerCase())
  const wasIn = (slot: number) => basis!.slots[slot - 1]?.key ?? null
  if (held) return { number: held.setting, slot: held.slot, was: null, signer: signer!, basis: basis!, done: list.find((o) => o.number === held.setting && o.call) ?? null }
  // an earlier try of this pairing under the number: its slot again, while that slot still holds
  // what the try expects there (and is the one to replace); a try whose answer was dropped
  // (`dropAnswer`) may name a slot another operation has filled since
  if (
    open?.op.kind === 'set' &&
    open.op.key.key.toLowerCase() === key.toLowerCase() &&
    holdsExpected(basis?.slots[open.op.slot - 1], open.op.was) &&
    (replace === undefined ? !open.op.was : open.op.slot === replace)
  )
    return { number, slot: open.op.slot, was: open.op.was, signer: signer!, basis: basis! }
  const used = new Set<number>()
  for (const st of chains) if (st.exists) for (let s = 1; s <= 3; s++) if (st.slots[s]) used.add(s)
  // answered operations the chains haven't applied yet (another browser's pairing, from the
  // relayer's list) fill or empty their slots first; one that finds its slot holding something else
  // than it expects changes nothing
  let b = basisOf(top, firstAdmin)
  for (const o of list) {
    if (!o.call || o.number <= counter || o.number >= number) continue
    const after = applied(b, o.op, o.number)
    if (after !== b) {
      if (o.op.kind === 'set') used.add(o.op.slot)
      else if (o.op.kind === 'empty') used.delete(o.op.slot)
      else if (o.op.kind === 'update' && o.op.reset) used.clear()
    }
    b = after
  }
  if (replace !== undefined) {
    if (![1, 2, 3].includes(replace)) throw new Error('A slot is 1, 2 or 3.')
    return { number, slot: replace, was: wasIn(replace), signer: signer!, basis: basis! }
  }
  const slot = [1, 2, 3].find((s) => !used.has(s) && !wasIn(s))
  if (!slot) throw new SlotsFull()
  return { number, slot, was: null, signer: signer!, basis: basis! }
}

/** The number for emptying `slot` (#39), as `planPairing` picks one: the walk's (`furthest`). */
export function planEmpty(list: OpRecord[], slot: number, firstAdmin: KeyRef, chains: OwnerState[]): PairingPlan {
  const { number, signer, basis } = furthest(chains, firstAdmin, list)
  return { number, slot, was: basis!.slots[slot - 1]?.key ?? null, signer: signer!, basis: basis! }
}

/** The move of the admin key to `key` (#14). `answered`: an update to that key, answered and in the
 * list past the furthest chain's counter: the move is signed already, and only sent. Otherwise the
 * walk's number (`furthest`) and the admin key that must sign it. An earlier try of this same move
 * under it is the same operation (the current admin key may have signed it before the answer was
 * kept; signing the same operation again is fine); a try of a move to another key is replaced. */
export type UpdatePlan = { answered: OpRecord } | { number: number; signer: KeyRef; basis: Basis }

export function planUpdate(list: OpRecord[], key: KeyRef, firstAdmin: KeyRef, chains: OwnerState[]): UpdatePlan {
  const { counter, number, signer, basis } = furthest(chains, firstAdmin, list)
  const answered = list.find((o) => o.number > counter && o.call && o.op.kind === 'update' && sameKey(o.op.key, key))
  if (answered) return { answered }
  if (sameKey(signer, key)) throw new Error('That device’s key already is your Winterlock signer’s admin key.')
  return { number, signer: signer!, basis: basis! }
}

/** The move of the admin key to new words the phone that holds it makes: the walk's number
 * (`furthest`) and the admin key that must sign it. The phone's answer names the new key. */
export function planNewWords(list: OpRecord[], firstAdmin: KeyRef, chains: OwnerState[]): { number: number; signer: KeyRef; basis: Basis } {
  const { number, signer, basis } = furthest(chains, firstAdmin, list)
  return { number, signer: signer!, basis: basis! }
}

/** A move this browser signed and kept (`device` on its answered update) that hasn't ended: after
 * the walk the owner's admin key is the move's key, and this browser still holds its words. The move
 * screen goes on with it from the hand-in. One record says it, written once (putOp), so a reload at
 * any point after the answer is kept finds it. */
export function moveUnderWay(list: OpRecord[], local: OpRecord[], firstAdmin: KeyRef, chains: OwnerState[]): (OpRecord & { device: 'board' | 'phone' }) | null {
  const now = furthest(chains, firstAdmin, list).signer
  const rec = [...local].reverse().find((o) => o.call && o.device && o.op.kind === 'update' && sameKey(o.op.key, now))
  return rec ? (rec as OpRecord & { device: 'board' | 'phone' }) : null
}

/** What a chain at `counter` lacks of the list: its answered operations from counter + 1 on, in
 * order, as far as they run without a gap, up to `upTo`. */
export function unsent(list: OpRecord[], counter: number, upTo = Number.MAX_SAFE_INTEGER): { number: number; call: Hex }[] {
  const by = new Map(list.map((o) => [o.number, o]))
  const out: { number: number; call: Hex }[] = []
  for (let n = counter + 1; n <= upTo && by.get(n)?.call; n++) out.push({ number: n, call: by.get(n)!.call! })
  return out
}

/** The calls that bring a chain at `counter` up to the app's list (`unsent`'s). */
export function catchUp(list: OpRecord[], counter: number): Hex[] {
  return unsent(list, counter).map((o) => o.call)
}

/** Two operations alike: kind, slot, key (in any case: the relayer's list gives a checksummed
 * verifier) and reset. */
export function sameOp(a: OpRecord['op'], b: OpRecord['op']): boolean {
  if (a.kind === 'update') return b.kind === 'update' && sameKey(a.key, b.key) && a.reset === b.reset
  if (a.kind === 'new-words') return b.kind === 'new-words' && a.reset === b.reset
  const sameWas = (x: KeyRef | null, y: KeyRef | null) => (!x && !y) || sameKey(x ?? undefined, y ?? undefined)
  if (a.kind === 'set') return b.kind === 'set' && a.slot === b.slot && sameWas(a.was, b.was) && sameKey(a.key, b.key)
  return b.kind === 'empty' && a.slot === b.slot && sameWas(a.was, b.was)
}

/** Whether a chain shows `rec`'s effect: its key in its slot, put there under its number; its slot
 * empty; the admin key moved to its key. */
export function shows(st: OwnerState, rec: OpRecord): boolean {
  const o = rec.op
  if (o.kind === 'new-words') return false
  if (o.kind === 'update') return sameKey(st.admin, o.key)
  const s = st.slots[o.slot]
  if (o.kind === 'empty') return !s
  return !!s && s.setting === rec.number && sameKey(s.key, o.key)
}

/** What became of `mine` under its number, as one chain `st` and the relayer's list show it:
 * - 'mine': it is the operation under its number, and nothing shows that it changes nothing;
 * - 'unchanged': it is, and it is a slot's operation whose slot holds `held` when it applies,
 *   something else than it expects: it uses up its number and changes nothing;
 * - 'other': another operation took the number, and this one is never used;
 * - 'open': not decided yet.
 * The relayer's list says whose the number is when it holds one there: it keeps one per number, also
 * after a chain has applied it. Without a record there, a chain that has passed the number says by
 * the operation's effect (`shows`): for a slot's operation it can't tell 'unchanged' from 'other' then,
 * and says 'other', `unsure`: the number is used up, and this operation didn't do this there.
 * What the slot holds when it applies: once the chain has passed the number, its slot if an operation
 * below the number set it last; else the walk below the number over the relayer's list
 * (`relayerBelow`). Where neither shows it, 'mine'. */
export type Outcome = { kind: 'mine' } | { kind: 'unchanged'; held: SlotState | null } | { kind: 'other'; unsure?: true } | { kind: 'open' }

export function outcome(remote: { number: number; call: Hex }[] | null, st: OwnerState, mine: OpRecord, firstAdmin: KeyRef): Outcome {
  const n = mine.number
  const r = remote?.find((x) => x.number === n)
  if (!r) {
    if (st.counter < n) return { kind: 'open' }
    if (shows(st, mine)) return { kind: 'mine' }
    return mine.op.kind === 'set' || mine.op.kind === 'empty' ? { kind: 'other', unsure: true } : { kind: 'other' }
  }
  const op = opOfCall(r.call)
  if (!op || !sameOp(op, mine.op)) return { kind: 'other' }
  const o = mine.op
  if (o.kind !== 'set' && o.kind !== 'empty') return { kind: 'mine' }
  if (st.exists && st.counter >= n) {
    const s = st.slots[o.slot]
    // filled under its number: this operation's key took effect (`shows`), else another's
    if (s && s.setting === n) return { kind: shows(st, mine) ? 'mine' : 'other' }
    // nothing at or past the number changed the slot: it held this when the operation applied
    if (s && s.setting < n && !holdsExpected(s, o.was)) return { kind: 'unchanged', held: s }
  }
  const below = relayerBelow(remote!, st, firstAdmin, n)
  return below && changesNothing(below, o) ? { kind: 'unchanged', held: below.slots[o.slot - 1] } : { kind: 'mine' }
}

/** `outcome`'s kind. */
export function verdict(remote: { number: number; call: Hex }[] | null, st: OwnerState, mine: OpRecord, firstAdmin: KeyRef): Outcome['kind'] {
  return outcome(remote, st, mine, firstAdmin).kind
}

/** `outcome` over every chain: another operation under the number on one of them first, then what
 * shows that it changes nothing, then 'mine', then 'open'. */
export function outcomeOn(remote: { number: number; call: Hex }[] | null, chains: OwnerState[], mine: OpRecord, firstAdmin: KeyRef): Outcome {
  const all = chains.map((st) => outcome(remote, st, mine, firstAdmin))
  for (const k of ['other', 'unchanged', 'mine'] as const) {
    const f = all.find((o) => o.kind === k)
    if (f) return f
  }
  return { kind: 'open' }
}

/** The owner below number `n` as the relayer's list gives it: from `st` if it hasn't passed `n`, else
 * from the first admin key and three empty slots, over the list's operations in order and without a
 * gap. Where the list reaches the chain's counter it must give the chain's owner there; a list that
 * doesn't is not used. Null: a gap below `n`, or a list unlike the chain. */
export function relayerBelow(remote: { number: number; call: Hex }[], st: OwnerState, firstAdmin: KeyRef, n: number): Basis | null {
  const by = new Map(remote.map((x) => [x.number, x.call]))
  const run = (b: Basis, from: number, to: number): Basis | null => {
    for (let m = from; m < to; m++) {
      const call = by.get(m)
      const op = call && opOfCall(call)
      if (!op) return null
      b = applied(b, op, m)
    }
    return b
  }
  if (!st.exists || st.counter < n) return run(basisOf(st, firstAdmin), (st.exists ? st.counter : 0) + 1, n)
  const below = run(basisOf(null, firstAdmin), 1, n)
  if (!below) return null
  const there = run(below, n, st.counter + 1)
  return !there || sameBasis(there, basisOf(st, firstAdmin)) ? below : null
}

/** A key as the screens name it: its first 8 hex digits and its last 4. */
export const shortKey = (k: KeyRef) => `${k.key.slice(0, 10)}…${k.key.slice(-4)}`

/** The admin device signed its half of a move of the admin key to `key` under `number`, and the
 * move was never finished: the device signs nothing else under that number. */
export function unfinishedMove(number: number, device: 'board' | 'phone', key: KeyRef): string {
  return `Under number ${number} your ${device} signed its half of a move of your admin key to key ${shortKey(key)}, and that move was never finished. Finish it first: open “Move your admin key” (in the browser that started the move it goes on by itself; elsewhere choose the same device and let it sign again). Don’t erase the device that holds key ${shortKey(key)} before that. If that device and its words are gone, don’t finish the move: give it up on the “Move your admin key” screen of the browser that started it, and follow what it says there.`
}

export const sameKey = (a: KeyRef | undefined, b: KeyRef | undefined) => !!a && !!b && a.verifier.toLowerCase() === b.verifier.toLowerCase() && a.key.toLowerCase() === b.key.toLowerCase()
