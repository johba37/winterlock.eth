// Why a call to the chain failed, as the screens say it: one of a few reasons, never the node's or
// the contract's own words. Those are a third party's (a revert reason is any contract's, and an
// endpoint's answer can carry an advertisement and a link): they go to the developer log
// (console.debug) only.
//
// It takes an error or the one-line text that chain.ts's `short` made of one (safeCallFails keeps
// that text). Whether the endpoint refused is read by lib/rpc-errors.ts (rpcReason), after the
// contract's refusal and the balance: a revert reason is the contract's words, and may read like an
// endpoint's.

import { stripUrls } from './chain'
import { rpcReason } from './rpc-errors'

/** Why a call failed: the contract refused it, the balance isn't enough, the endpoint didn't answer
 * as asked, or something else. */
export type ChainErrorReason = 'reverted' | 'funds' | 'endpoint' | 'other'

/** Each reason, in a sentence ("…would fail (the contract refuses it)."). */
export const TEXTS: Record<ChainErrorReason, string> = {
  reverted: 'the contract refuses it',
  funds: 'the balance isn’t enough',
  endpoint: 'your RPC endpoint didn’t answer as asked',
  other: 'the reason couldn’t be read',
}

/** The words in an error and its causes (viem keeps the endpoint's in `details`), or the text itself. */
function words(e: unknown): string {
  if (typeof e === 'string') return e
  const out: string[] = []
  let x = e as { details?: unknown; shortMessage?: unknown; message?: unknown; name?: unknown; cause?: unknown } | null
  for (let i = 0; x && typeof x === 'object' && i < 8; i++) {
    for (const w of [x.name, x.shortMessage, x.details, x.message]) if (typeof w === 'string') out.push(w)
    x = x.cause as typeof x
  }
  if (!out.length) out.push(String(e))
  return out.join('\n')
}

const REVERTED = /revert|invalid opcode|out of gas|stack (over|under)flow|bad instruction/i
const FUNDS = /insufficient (funds|balance)|exceeds the balance|total cost .* exceeds/i
/** an HTTP failure in `short`'s one-line text, where rpcReason can't read the status */
const HTTP_FAILED = /HTTP request failed|\bStatus: [45]\d\d\b|service unavailable/i

/** Why the call failed, from its error or its text; the words themselves go to the developer log. */
export function chainErrorReason(e: unknown): ChainErrorReason {
  const w = words(e)
  const own = REVERTED.test(w) ? 'reverted' : FUNDS.test(w) ? 'funds' : null
  if (own) {
    console.debug('A call to the chain failed:', stripUrls(w))
    return own
  }
  // the endpoint's refusal, as rpc-errors.ts reads it (it logs the words)
  return rpcReason(e) !== 'other' || HTTP_FAILED.test(w) ? 'endpoint' : 'other'
}
