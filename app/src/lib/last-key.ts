// How the member's click signs a SafeTx with one of this browser's one-time keys, from what the key
// log holds at its nonce (docs/claims.md, claim 2: a Safe nonce gets at most two signatures from
// this browser's key tree for the Safe, and a key signs one hash):
//   - a key to spare there, or this browser's key there signed this same SafeTx hash before (the
//     core then gives the same signature again and uses no key): a click, as before;
//   - this browser's last key there: a hold in place of the click, with the line that after this,
//     this browser can sign no other transaction at that nonce;
//   - no key left there for it: no button that would sign there, and the line that says so. The
//     core would refuse a third transaction at the nonce anyway.
// What is counted is what replace.ts's keysLeft counts: the key log's uses of this browser's tree
// for the Safe (usesOf), the records recordThenSign reads before it signs (keylog.ts).
//
// This only changes how the member asks for a signature. Nothing here signs or asks for a
// signature: the hold takes the place of the member's click, nothing more.

import type { Address } from 'viem'
import { adminTree } from './admin-flows'
import { ctxFor } from './chain'
import { type AdminDeviceRecord, type TreeRecord, type UseRecord, usesOf } from './db'
import type { Env } from './flows'
import { keysLeft } from './replace'

/** This browser's one-time keys at a nonce, from its key log. */
export interface KeysAt {
  nonce: number
  /** the keys left there (2, 1 or 0); null for a nonce outside the tree */
  left: number | null
  /** the SafeTx hashes its keys there signed, in lower case */
  signed: string[]
}

/** How a signature at the nonce is asked for: a click, a hold (it uses the last key there), or not
 * at all (no key left there for it). */
export type SignStep = 'click' | 'hold' | 'none'

/** This browser's keys at `nonce`, from the uses its key log holds for `tree`. */
export function keysAt(tree: Pick<TreeRecord, 'start' | 'height'>, uses: Pick<UseRecord, 'keyIndex' | 'hash'>[], nonce: number): KeysAt {
  const left = keysLeft(tree, uses, nonce)
  const first = 2 * (nonce - tree.start)
  const signed = left === null ? [] : uses.filter((u) => Number(u.keyIndex) === first || Number(u.keyIndex) === first + 1).map((u) => u.hash.toLowerCase())
  return { nonce, left, signed }
}

/**
 * How the member's click signs `hash` at the nonce of `k`: a click while a key is to spare there or
 * this browser signed this same hash there before; a hold for the last key; 'none' when no key is
 * left for it. `hash` unknown (a cancel that may confirm another owner's): counted as a new one.
 * Null when it can't be told (no tree, a nonce outside it): the button stays as it is, and the
 * signing flow refuses what it must.
 */
export function signStep(k: KeysAt | null, hash?: string): SignStep | null {
  if (!k || k.left === null) return null
  if (hash && k.signed.includes(hash.toLowerCase())) return 'click'
  return k.left >= 2 ? 'click' : k.left === 1 ? 'hold' : 'none'
}

/** This browser's keys at `nonce` on `safe`, read now: its tree for the Safe as the owner holds it
 * on the chain (adminTree), and that tree's uses in the key log. Null without a tree. */
export async function readKeysAt(env: Env, dev: AdminDeviceRecord, chainId: number, safe: Address, nonce: number): Promise<KeysAt | null> {
  const ctx = await ctxFor(env.db, chainId)
  const tree = await adminTree(env, dev, ctx, safe)
  if (!tree) return null
  return keysAt(tree, await usesOf(env.db, tree.chain, tree.safe, tree.root), nonce)
}
