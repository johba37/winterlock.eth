// Replace and cancel at a Safe nonce, within the one-time keys' limit (docs/claims.md, claim 2): a
// nonce gets at most two signatures from this browser's key tree for the Safe, so a transaction
// pending there can be replaced or cancelled from this browser only while it has a key left there.
//
// What this browser has left at a nonce comes from the key log's uses of its tree (usesOf), the
// records recordThenSign reads before it signs (keylog.ts): a nonce's two keys are 2·(nonce − start)
// and the one after it (device/src/onetime.rs; AdminOwner.sol). Nothing else is counted:
//   - another browser of the same owner has a slot, a tree and keys of its own, so its signatures
//     in the queues change nothing here;
//   - a copy of this browser (a restored backup, a copied profile) that signed with these keys
//     makes this count stale; the stale-log check (stale.ts) finds its signatures before anything
//     is signed, as it does before every one-time signature.
//
// The nonces offered: one where transactions are pending (an open nonce), or the next free one,
// from the queues' lists as queue-trust.ts counts them: fields that hash to their hash, and one
// without a confirmation that counts holds only the next nonce.
// Never one where this browser has used both keys, nor one where the relayer's queue has no room
// for another proposal of this owner (roomAt, queues.ts): a proposal it refuses after signing
// would use a key for nothing. A replacement is a new transfer at an open nonce, through the
// relayer's quote and the app's proposal (or, for a 1-of-1 Safe, hand-in) path. A cancel is the
// queue's cancel shape (to the Safe itself, nothing sent, no data, a call), built by adminReject
// through the same proposal path. Whichever transaction at a nonce is executed first uses it up.
// There is no speed-up: the relayer pays the gas and sets its price.

import { type Address, getAddress, zeroAddress, zeroHash } from 'viem'
import { relayerTerms, relayerUrl } from './relayer'
import { refuseTakeover } from './takeover'
import { ctxFor, safeState } from './chain'
import { type AdminDeviceRecord, type Hex, type TreeRecord, type UseRecord, usesOf } from './db'
import { type Quoted, type Sent, adminProposeTx, adminQuote, adminReject, adminSendTx, adminTree, transferCall } from './admin-flows'
import { type Env, type Proposed, type Rejected, type Step, type Transfer, queue } from './flows'
import { Refused } from './keylog'
import { forNonces } from './queue-trust'
import { countingAt } from './queue-view'
import { type Queues, queuesFor, roomAt } from './queues'
import { type SafeTx, safeTx } from './safe'

/** The one-time keys a tree has at each nonce. */
export const KEYS_PER_NONCE = 2

/**
 * This browser's one-time keys left at `nonce` (2, 1 or 0), from the uses its key log holds for
 * `tree`; null for a nonce outside the tree.
 */
export function keysLeft(tree: Pick<TreeRecord, 'start' | 'height'>, uses: Pick<UseRecord, 'keyIndex'>[], nonce: number): number | null {
  const k = nonce - tree.start
  if (!Number.isSafeInteger(k) || k < 0 || k >= 2 ** (tree.height - 1)) return null
  const first = 2 * k
  const used = new Set(uses.map((u) => Number(u.keyIndex)).filter((i) => i === first || i === first + 1)).size
  return Math.max(0, KEYS_PER_NONCE - used)
}

export interface NonceOption {
  nonce: number
  /** the next free nonce: nothing is pending there */
  next: boolean
  /** the transactions pending there */
  pending: number
  /** this browser's one-time keys left there; null outside its key tree (or without one) */
  left: number | null
  /** why the relayer's queue would refuse another proposal of this owner there, or null */
  room: string | null
  /** the SafeTx hashes of the transactions pending there (nonceChoices sets them) */
  hashes?: Hex[]
}

export interface NonceChoices {
  /** the Safe's nonce */
  safeNonce: number
  /** the next free nonce */
  next: number
  /** the open nonces in order, then the next free one */
  options: NonceOption[]
}

/** The nonces a new transaction can take, from the Safe's nonce, the nonces of its pending
 * transactions, and this browser's tree and its uses; no queue room counted yet. */
export function choicesFrom(safeNonce: number, pendingNonces: number[], tree: Pick<TreeRecord, 'start' | 'height'> | null, uses: Pick<UseRecord, 'keyIndex'>[]): NonceChoices {
  const count = new Map<number, number>()
  for (const n of pendingNonces) if (n >= safeNonce) count.set(n, (count.get(n) ?? 0) + 1)
  const open = [...count.keys()].sort((a, b) => a - b)
  const next = Math.max(safeNonce, ...open.map((n) => n + 1))
  const options = [...open, next].map((n) => ({ nonce: n, next: n === next, pending: count.get(n) ?? 0, left: tree ? keysLeft(tree, uses, n) : null, room: null }))
  return { safeNonce, next, options }
}

/** Why the relayer's queue would refuse another proposal by `owner` at `nonce` (roomAt, with a
 * transaction it doesn't hold yet), or null. */
export async function roomFor(q: Queues, safe: Address, nonce: number, owner: Address): Promise<string | null> {
  try {
    await roomAt(q, safe, safeTx({ to: zeroAddress, value: 1n, nonce: BigInt(nonce) }), zeroHash, owner)
    return null
  } catch (e) {
    return e instanceof Error ? e.message : String(e)
  }
}

/** The nonces a new transaction of this browser can take on a Safe, read now: the open ones, each
 * with this browser's keys left and the room in the relayer's queue, then the next free one. The
 * queues' transactions count as queue-trust.ts says. */
export async function nonceChoices(env: Env, dev: AdminDeviceRecord, chainId: number, safe: Address): Promise<NonceChoices> {
  const ctx = await ctxFor(env.db, chainId)
  const block = await ctx.client.getBlockNumber({ cacheTime: 0 })
  const st = await safeState(ctx, safe, block)
  const tree = await adminTree(env, dev, ctx, safe, block)
  const q = await queuesFor(env.db, chainId)
  const { items } = await queue(env, dev, chainId, safe, st.nonce)
  const uses = tree ? await usesOf(env.db, tree.chain, tree.safe, tree.root) : []
  const c = choicesFrom(
    st.nonce,
    forNonces(st.nonce, items).map((i) => Number(i.tx.nonce)),
    tree,
    uses,
  )
  const owner = getAddress(dev.owner)
  for (const o of c.options) {
    o.hashes = countingAt(st.nonce, items, o.nonce)
    if (!o.next) o.room = await roomFor(q, safe, o.nonce, owner)
  }
  return c
}

/** What a new transaction at a nonce is: a replacement (a proposal, or a 1-of-1 Safe's transfer),
 * a cancel, or a 1-of-1 Safe's queued transaction signed again to pay the relayer (resignAt), which
 * the relayer is handed at once: no room in its queue is needed for it. */
export type NewAt = 'replace' | 'cancel' | 'resign'

/** Why this browser can't put a new transaction at `nonce` (a replacement there, a cancel, or a
 * transaction signed again), or null: only an open nonce or the next free one, where it has a key
 * left. */
export function refusal(c: NonceChoices, nonce: number, what: NewAt): string | null {
  if (nonce < c.safeNonce) return `Nonce ${nonce} is used already (the Safe is at nonce ${c.safeNonce}).`
  const o = c.options.find((x) => x.nonce === nonce)
  if (!o) return `Nothing is pending at nonce ${nonce}, and it isn’t the next free one (${c.next}). A new transaction goes at a nonce where one is pending, to replace it, or at the next free one.`
  if (what !== 'replace' && o.next) return `Nothing is pending at nonce ${nonce}: there is nothing to ${what === 'cancel' ? 'cancel' : 'sign again'}.`
  if (o.left === null) return `Nonce ${nonce} is outside this browser’s key tree for the Safe: it can’t sign there.`
  if (o.left === 0) return `This browser has used both its one-time keys for nonce ${nonce}: it can sign no other transaction there.`
  if (what === 'replace' && o.room) return o.room
  return null
}

/** Refuses unless `nonce` is still a choice for `what` with the keys the screen showed (`shown`). */
export function recheck(c: NonceChoices, nonce: number, shown: number, what: NewAt): void {
  const why = refusal(c, nonce, what)
  if (why) throw new Refused(why)
  const left = c.options.find((o) => o.nonce === nonce)!.left
  if (left !== shown)
    throw new Refused(`This browser’s one-time keys for nonce ${nonce} changed since the screen showed them: ${left} left now. Look at the screen again before you sign.`)
}

/** A quote at a chosen nonce, with this browser's keys left there, and the transactions pending
 * there that it competes with (0 at the next free nonce). */
export interface QuotedAt extends Quoted {
  left: number
  pending: number
}

/** A transfer at `nonce`, an open nonce or the next free one, with the relayer's refund. */
export async function quoteTransferAt(env: Env, dev: AdminDeviceRecord, chainId: number, safe: Address, t: Transfer, nonce: number): Promise<QuotedAt> {
  const c = await nonceChoices(env, dev, chainId, safe)
  const why = refusal(c, nonce, 'replace')
  if (why) throw new Refused(why)
  const q = await adminQuote(env, chainId, safe, transferCall(t), nonce)
  const o = c.options.find((x) => x.nonce === nonce)!
  return { ...q, left: o.left!, pending: o.pending }
}

/** Proposes a transfer quoted at a chosen nonce, once its choice and keys are as shown. */
export async function proposeAt(env: Env, dev: AdminDeviceRecord, chainId: number, safe: Address, q: QuotedAt, step: Step): Promise<Proposed> {
  step('Checking this browser’s keys for the nonce')
  recheck(await nonceChoices(env, dev, chainId, safe), Number(q.tx.nonce), q.left, 'replace')
  return adminProposeTx(env, dev, chainId, safe, q.tx, step)
}

/** A 1-of-1 Safe's transfer quoted at a chosen nonce, signed and handed to the relayer, once its
 * choice and keys are as shown. */
export async function sendAt(env: Env, dev: AdminDeviceRecord, chainId: number, safe: Address, q: QuotedAt, step: Step, signal?: AbortSignal): Promise<Sent> {
  step('Checking this browser’s keys for the nonce')
  recheck(await nonceChoices(env, dev, chainId, safe), Number(q.tx.nonce), q.left, 'replace')
  return adminSendTx(env, dev, chainId, safe, q.tx, step, signal)
}

/** Cancels the transactions pending at `nonce` (adminReject: the queue's cancel shape, confirmed
 * if a queue holds one, else proposed), once the choice and keys are as shown. */
export async function cancelAt(env: Env, dev: AdminDeviceRecord, chainId: number, safe: Address, nonce: number, shown: number, step: Step): Promise<Rejected> {
  step('Checking this browser’s keys for the nonce')
  recheck(await nonceChoices(env, dev, chainId, safe), nonce, shown, 'cancel')
  return adminReject(env, dev, chainId, safe, nonce, step)
}

// --- a 1-of-1 Safe's queued transaction that pays the relayer nothing, signed again (#75) ---
//
// A transaction from the queue that pays the relayer nothing waits for someone to execute it with
// an account that holds ETH. Where the Safe needs one signature, the member can instead sign the
// same call (to, value, data, operation) at the same nonce with the relayer's refund, and the
// relayer sends it at once. It is a new SafeTx at that nonce: it uses one of this browser's two
// one-time keys there, so only the member's click asks for it, on a screen that says which key it
// uses. The takeover rule for the queue (takeover.ts) runs on it before the quote is shown and again
// before the key signs.

/** The relayer's quote for `tx`'s call at its nonce, with this browser's keys left there; checked
 * as `tx`'s confirmation would be. Nothing is signed. */
export async function quoteResign(env: Env, dev: AdminDeviceRecord, chainId: number, safe: Address, tx: SafeTx): Promise<QuotedAt> {
  const nonce = Number(tx.nonce)
  const ctx = await ctxFor(env.db, chainId)
  const st = await safeState(ctx, safe)
  if (st.threshold !== 1) throw new Refused(`This Safe needs ${st.threshold} signers’ signatures: a transaction signed again needs theirs again too.`)
  const c = await nonceChoices(env, dev, chainId, safe)
  const why = refusal(c, nonce, 'resign')
  if (why) throw new Refused(why)
  if (tx.operation !== 0 && tx.operation !== 1) throw new Refused('The transaction’s operation is neither a call nor a delegatecall.')
  const q = await adminQuote(env, chainId, safe, { to: tx.to, value: tx.value, data: tx.data, operation: tx.operation }, nonce)
  await refuseTakeover(ctx, safe, q.tx, 'queue', async () => relayerTerms(await relayerUrl(env.db)))
  const o = c.options.find((x) => x.nonce === nonce)!
  return { ...q, left: o.left!, pending: o.pending }
}

/** Signs a quoted transaction signed again (quoteResign) and hands it to the relayer, once the
 * takeover rule passes it and the nonce's keys are as the screen showed them. */
export async function sendResign(env: Env, dev: AdminDeviceRecord, chainId: number, safe: Address, q: QuotedAt, step: Step, signal?: AbortSignal): Promise<Sent> {
  const ctx = await ctxFor(env.db, chainId)
  step('Checking what the transaction can change in the Safe')
  await refuseTakeover(ctx, safe, q.tx, 'queue', async () => relayerTerms(await relayerUrl(env.db)))
  step('Checking this browser’s keys for the nonce')
  recheck(await nonceChoices(env, dev, chainId, safe), Number(q.tx.nonce), q.left, 'resign')
  return adminSendTx(env, dev, chainId, safe, q.tx, step, signal)
}
