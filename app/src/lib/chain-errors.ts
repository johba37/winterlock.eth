// Why a call to the chain failed, as the screens say it: one of a few reasons, never the node's or
// the contract's own words. Those are a third party's (a revert reason is any contract's, and an
// endpoint's answer can carry an advertisement and a link): they go to the developer log
// (console.debug) only.
//
// It takes an error or the one-line text that chain.ts's `short` made of one (safeCallFails keeps
// that text). An endpoint's refusal is mapped in more detail by lib/rpc-errors.ts (rpcReason), once
// that is on main: 'endpoint' here can then say its reason.

import { stripUrls } from './chain'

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
const ENDPOINT =
  /HttpRequestError|TimeoutError|HTTP request failed|failed to fetch|fetch failed|network ?error|timed? ?out|took too long|rate.?limit|too many requests|\b429\b|\b5\d\d\b|ECONN(REFUSED|RESET)|ENOTFOUND|socket hang up|connection (refused|reset|closed)|unavailable/i

/** Why the call failed, from its error or its text; the words themselves go to the developer log. */
export function chainErrorReason(e: unknown): ChainErrorReason {
  const w = words(e)
  console.debug('A call to the chain failed:', stripUrls(w))
  if (REVERTED.test(w)) return 'reverted'
  if (FUNDS.test(w)) return 'funds'
  if (ENDPOINT.test(w)) return 'endpoint'
  return 'other'
}
