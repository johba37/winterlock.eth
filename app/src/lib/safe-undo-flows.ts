// The Safe's screen putting a setting back (lib/safe-undo.ts: a module or a guard removed, Safe's
// default fallback handler put back), as any transaction of the Safe (admin-flows.ts): the member
// asks, the relayer quotes, and the member's click signs it with a one-time key; a 1-of-1 Safe's is
// sent at once, any other's proposed. The takeover rule (takeover.ts, origin 'screen') runs before
// the quote and again right before the key signs.

import type { Address, Hex } from 'viem'
import { type Quoted, type Sent, adminProposeTx, adminSendTx, quoteCall } from './admin-flows'
import { ctxFor, safeCallFails, safeState } from './chain'
import type { AdminDeviceRecord } from './db'
import type { Env, Proposed, Step } from './flows'
import { Refused } from './keylog'
import { addressBook } from './recipients'
import { relayerTerms, relayerUrl } from './relayer'
import { type SafeTx, safeTx } from './safe'
import { type Undo, type UndoAsk, undoCall, undoFor, undoOf } from './safe-undo'
import { refuseTakeover } from './takeover'

export interface UndoPlan {
  undo: Undo
  call: { to: Address; value: bigint; data: Hex }
  /** the Safe's threshold now: a 1-of-1 Safe's transaction is sent at once */
  threshold: number
  version: string
  /** why the Safe's own call fails now, if it does: then nothing is quoted */
  fails: string | null
}

/** What the member asked for, as the Safe's call, checked: the takeover rule, then the Safe's call
 * itself. Nothing is signed. */
export async function planUndo(env: Env, chainId: number, safe: Address, ask: UndoAsk, step: Step): Promise<UndoPlan> {
  const ctx = await ctxFor(env.db, chainId)
  step('Reading the Safe')
  const st = await safeState(ctx, safe)
  const undo = await undoFor(ctx, safe, ask)
  const call = undoCall(safe, undo)
  step('Checking what the transaction can change in the Safe')
  await refuseTakeover(ctx, safe, safeTx({ ...call, nonce: BigInt(st.nonce) }), 'screen')
  return { undo, call, threshold: st.threshold, version: st.version, fails: await safeCallFails(ctx, safe, call) }
}

/** The relayer's quote for a plan's call, at the Safe's next free nonce. */
export function quoteUndo(env: Env, chainId: number, safe: Address, plan: UndoPlan): Promise<Quoted> {
  return quoteCall(env, chainId, safe, plan.call)
}

/**
 * Signs a quoted setting put back, as the member asked: sent at once in a 1-of-1 Safe, proposed
 * otherwise. It signs one such call and nothing else, and refuses before any key is used what the
 * takeover rule refuses (the relayer's refund included).
 */
export async function signUndo(env: Env, dev: AdminDeviceRecord, chainId: number, safe: Address, tx: SafeTx, step: Step, signal?: AbortSignal): Promise<{ sent?: Sent; proposed?: Proposed }> {
  if (tx.operation !== 0 || !undoOf(tx, safe)) throw new Refused('The Safe’s screen signs only the removal of a module or a guard, or Safe’s default fallback handler put back.')
  const ctx = await ctxFor(env.db, chainId)
  step('Checking what the transaction can change in the Safe')
  await refuseTakeover(ctx, safe, tx, 'screen', async () => relayerTerms(await relayerUrl(env.db)))
  const st = await safeState(ctx, safe)
  if (st.threshold === 1) return { sent: await adminSendTx(env, dev, chainId, safe, tx, step, signal) }
  return { proposed: await adminProposeTx(env, dev, chainId, safe, tx, step) }
}

/** The member's name for an address in the address book, if it has one. */
export async function bookNameOf(db: IDBDatabase, address: Address): Promise<string | undefined> {
  return (await addressBook(db)).find((e) => e.address.toLowerCase() === address.toLowerCase())?.name
}
