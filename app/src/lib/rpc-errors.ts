// An RPC endpoint's refusal, as the screens say it: one of a few known reasons, never the
// endpoint's own words. Those words are a third party's: they can carry an advertisement and a
// link (Sepolia's publicnode.com answered a search across all contracts on 2026-12-12 with "Please
// specify an address in your request or, to remove restrictions, order a dedicated full node here:
// https://www.allnodes.com"), and a revert reason is any contract's. They go to the developer log
// (console.debug) only.
//
// An error is the endpoint's when viem made it (its BaseError): a JSON-RPC error, an HTTP failure,
// a time-out, a contract call that failed. The app's own errors are its own sentences, and are
// shown as they are.

import { BaseError, ContractFunctionRevertedError, ContractFunctionZeroDataError } from 'viem'
import { short, stripUrls } from './chain'

/** Why an endpoint refused, as far as its words or its status say. */
export type RpcReason = 'too-old' | 'range' | 'needs-address' | 'rate-limited' | 'unreachable' | 'other'

/** Each reason, after "Your RPC endpoint" or "The RPC endpoint at {host}". */
const REASON: Record<RpcReason, string> = {
  'too-old': 'doesn’t keep records that old',
  range: 'refused to search that many blocks at once',
  'needs-address': 'searches only one contract at a time, not all of them',
  'rate-limited': 'is limiting requests: try again in a minute',
  unreachable: 'didn’t answer',
  other: 'refused the request',
}

export const TEXTS = {
  reason: REASON,
  /** an endpoint's refusal on a screen, and where to set another endpoint */
  refused: (reason: RpcReason, host?: string) => `${host ? `The RPC endpoint at ${host}` : 'Your RPC endpoint'} ${REASON[reason]}. You can set another one in Settings → Networks.`,
}

/** The words in an error and its causes: viem keeps the endpoint's in `details`. */
function words(e: unknown): string {
  const out: string[] = []
  let x = e as { details?: unknown; shortMessage?: unknown; message?: unknown; name?: unknown; cause?: unknown } | null
  for (let i = 0; x && typeof x === 'object' && i < 8; i++) {
    for (const w of [x.name, x.shortMessage, x.details, x.message]) if (typeof w === 'string') out.push(w)
    x = x.cause as typeof x
  }
  if (!out.length) out.push(String(e))
  return out.join('\n')
}

/** The HTTP status of the request that failed, if one did (viem's HttpRequestError). */
function status(e: unknown): number | undefined {
  let x = e as { status?: unknown; cause?: unknown } | null
  for (let i = 0; x && typeof x === 'object' && i < 8; i++) {
    if (typeof x.status === 'number') return x.status
    x = x.cause as typeof x
  }
  return undefined
}

const NEEDS_ADDRESS = /specify an address|address (is |must be )?(required|specified)|requires? (an |the )?address|without (an |a )?address|must (include|provide|specify)[^.\n]*address/i
const RANGE = /block range|blocks range|range (is )?too|too (wide|large|big) (a )?range|too many blocks|max(imum)? (block )?range|range limit|range exceed|exceeds? (the )?range|query returned more than|more than [\d,]+ (results|logs)|response size|too many (results|logs)|limited to (a )?[\d,]+ (block )?range/i
const TOO_OLD = /pruned|history (is )?(not |un)?available|unavailable history|archive|missing trie node|too old|ancient|older than|earliest (available )?block|no longer (available|kept|stored)/i
const RATE = /rate.?limit|too many requests|throttl|compute units|capacity|quota|daily (request|limit)|requests per (second|minute)|\b429\b/i
const UNREACHABLE = /HttpRequestError|TimeoutError|failed to fetch|fetch failed|network ?error|load failed|ECONNREFUSED|ECONNRESET|ENOTFOUND|timed? ?out|took too long|socket hang up|connection (refused|reset|closed)/i

/** The reason an endpoint refused, from its words and status; its words go to the developer log. */
export function rpcReason(e: unknown): RpcReason {
  const w = words(e)
  console.debug('RPC endpoint refused:', stripUrls(w))
  const st = status(e)
  if (NEEDS_ADDRESS.test(w)) return 'needs-address'
  if (RANGE.test(w)) return 'range'
  if (TOO_OLD.test(w)) return 'too-old'
  if (st === 429 || RATE.test(w)) return 'rate-limited'
  // an HTTP status: a server error, or another refusal
  if (st !== undefined) return st >= 500 ? 'unreachable' : 'other'
  return UNREACHABLE.test(w) ? 'unreachable' : 'other'
}

/** Whether the error is the endpoint's or a contract's (viem made it), not one of the app's. */
export function fromEndpoint(e: unknown): boolean {
  return e instanceof BaseError
}

/** Whether a contract call failed because the contract reverted or returned nothing: it answered,
 * but not as asked. */
export function reverted(e: unknown): boolean {
  return e instanceof BaseError && !!e.walk((x) => x instanceof ContractFunctionRevertedError || x instanceof ContractFunctionZeroDataError || /revert/i.test((x as BaseError).details ?? ''))
}

/** An error, for the screen: the app's own sentence as it is; the endpoint's as its reason, with
 * where to set another endpoint. */
export function chainTrouble(e: unknown): string {
  return fromEndpoint(e) ? TEXTS.refused(rpcReason(e)) : short(e)
}

/** Runs `f`, its endpoint's errors turned into the app's sentences (chainTrouble): for an action
 * whose error the screen shows as it is (useAction). */
export async function plainErrors<T>(f: () => Promise<T>): Promise<T> {
  try {
    return await f()
  } catch (e) {
    throw fromEndpoint(e) ? new Error(chainTrouble(e)) : e
  }
}
