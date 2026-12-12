// The tokens a Safe is known to hold, beyond ETH and the relayer's USDC (#76, point 3): the ERC-20
// tokens this browser has seen it deal with (a transfer it signed, a site's request, a transaction in
// its queue, the tokens an estimate saw move), kept per Safe, and their balances read from the chain
// at the chain's configured RPC, as the other balances are. No other service is asked: a token
// nothing here has seen isn't listed.
//
// Kept in the settings store:
//   seenTokens:<chain>:<safe in lower case>   the tokens' addresses, the last seen first

import { type Address, getAddress, isAddress } from 'viem'
import type { Ctx } from './chain'
import { putSetting, setting } from './db'
import { tokenLabel } from './balance-changes'
import { ERC20_ABI } from './safe'

/** How many tokens a Safe keeps: the last seen. */
export const SEEN_MAX = 20

const keyOf = (chain: number, safe: string) => `seenTokens:${chain}:${safe.toLowerCase()}`

/** `seen` with `add` in front, each once, at most SEEN_MAX. */
export function mergeSeen(seen: Address[], add: Address[], max = SEEN_MAX): Address[] {
  const out: Address[] = []
  for (const a of [...add, ...seen]) {
    if (!isAddress(a, { strict: false })) continue
    const t = getAddress(a)
    if (!out.includes(t)) out.push(t)
  }
  return out.slice(0, max)
}

export async function seenTokens(db: IDBDatabase, chain: number, safe: string): Promise<Address[]> {
  return mergeSeen((await setting<Address[]>(db, keyOf(chain, safe))) ?? [], [])
}

/** Keeps that `safe` dealt with `tokens` (nothing is written when none is new and the order holds). */
export async function noteTokens(db: IDBDatabase, chain: number, safe: string, tokens: Address[]): Promise<void> {
  if (!tokens.length) return
  const before = await seenTokens(db, chain, safe)
  const after = mergeSeen(before, tokens)
  if (after.join() !== before.join()) await putSetting(db, keyOf(chain, safe), after)
}

export interface Held {
  token: Address
  symbol: string
  decimals: number
  balance: bigint
}

/** What `safe` holds of each of `tokens`, read now: only the tokens it holds some of, that answer
 * as ERC-20 tokens, in the order given. `skip`: tokens shown elsewhere already (the relayer's USDC). */
export async function heldTokens(ctx: Ctx, safe: Address, tokens: Address[], skip: (Address | null | undefined)[] = []): Promise<Held[]> {
  const out = await Promise.all(
    tokens
      .filter((t) => !skip.some((s) => s && s.toLowerCase() === t.toLowerCase()))
      .map(async (token): Promise<Held | null> => {
        try {
          const [balance, info] = await Promise.all([ctx.client.readContract({ address: token, abi: ERC20_ABI, functionName: 'balanceOf', args: [safe] }), tokenLabel(ctx, token)])
          // the token's own symbol, if it is plain text (tokenLabel); no decimals: not an ERC-20 token
          return balance > 0n && info.decimals !== undefined ? { token, symbol: info.symbol ?? 'tokens', decimals: info.decimals, balance } : null
        } catch {
          return null
        }
      }),
  )
  return out.filter((h): h is Held => h !== null)
}

/** The tokens `safe` is known to hold now: those seen here, read from the chain. */
export async function knownHoldings(db: IDBDatabase, ctx: Ctx, safe: Address, skip: (Address | null | undefined)[] = []): Promise<Held[]> {
  return heldTokens(ctx, safe, await seenTokens(db, ctx.chain.id, safe), skip)
}
