// The tokens a Safe is known to hold, beyond ETH and the relayer's USDC (#76 point 3, #83): the
// ERC-20 tokens the app already knows on the chain, and their balances read from the chain at the
// chain's configured RPC, as the other balances are. The tokens it knows: those this browser has
// seen the Safe deal with (a transfer it signed, a site's request, a transaction in its queue, the
// tokens an estimate saw move), kept per Safe; the ones it ships with (the chain's WETH,
// lib/balance-changes.ts); and those its ERC-7730 registry describes as tokens (lib/erc7730.ts). No
// other service is asked: a token none of these names isn't listed. Each is asked for the Safe's
// balance; only one it holds some of is asked for its symbol and decimals.
//
// Kept in the settings store:
//   seenTokens:<chain>:<safe in lower case>   the tokens' addresses, the last seen first

import { type Address, getAddress, isAddress } from 'viem'
import type { Ctx } from './chain'
import { putSetting, setting } from './db'
import { WETH, tokenLabel } from './balance-changes'
import { type Registry, registry, registryTokens } from './erc7730'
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
 * as ERC-20 tokens, in the order given. `skip`: tokens shown elsewhere already (the relayer's USDC).
 * Only a token it holds some of is asked for its symbol and decimals. */
export async function heldTokens(ctx: Ctx, safe: Address, tokens: Address[], skip: (Address | null | undefined)[] = []): Promise<Held[]> {
  const asked = tokens.filter((t) => !skip.some((s) => s && s.toLowerCase() === t.toLowerCase()))
  const balances = await Promise.all(asked.map((token) => ctx.client.readContract({ address: token, abi: ERC20_ABI, functionName: 'balanceOf', args: [safe] }).catch(() => 0n)))
  const out = await Promise.all(
    asked.map(async (token, i): Promise<Held | null> => {
      const balance = balances[i]
      if (!(balance > 0n)) return null
      const info = await tokenLabel(ctx, token)
      // the token's own symbol, if it is plain text (tokenLabel); no decimals: not an ERC-20 token
      return info.decimals !== undefined ? { token, symbol: info.symbol ?? 'tokens', decimals: info.decimals, balance } : null
    }),
  )
  return out.filter((h): h is Held => h !== null)
}

/** How many of the registry's tokens on a chain are read. Each costs a balanceOf at the member's RPC
 * whenever a wallet's screen or send form opens, so a registry that grows to list many tokens on
 * one chain mustn't grow that with it, against a public endpoint's rate limit (Sepolia's lists 5,
 * 2026-12-12). The chains' configs name no Multicall3 to read them in one call. */
export const REGISTRY_TOKENS_MAX = 30

/** The tokens the app knows on `chain` without having seen them, in `reg` (the ERC-7730 registry,
 * or null): the one it ships with (the chain's WETH), then at most REGISTRY_TOKENS_MAX of those the
 * registry describes as tokens. */
export function knownTokensIn(reg: Registry | null, chain: number): Address[] {
  return mergeSeen([], [...(WETH[chain] ? [WETH[chain]] : []), ...(reg ? registryTokens(reg, chain).slice(0, REGISTRY_TOKENS_MAX) : [])], Infinity)
}

/** knownTokensIn, with the bundled registry. */
export async function knownTokens(chain: number): Promise<Address[]> {
  return knownTokensIn(await registry().catch(() => null), chain)
}

/** The tokens `safe` is known to hold now: those seen here first, then those the app knows on the
 * chain (knownTokens), read from the chain. */
export async function knownHoldings(db: IDBDatabase, ctx: Ctx, safe: Address, skip: (Address | null | undefined)[] = []): Promise<Held[]> {
  const [seen, known] = await Promise.all([seenTokens(db, ctx.chain.id, safe), knownTokens(ctx.chain.id)])
  return heldTokens(ctx, safe, mergeSeen(known, seen, Infinity), skip)
}
