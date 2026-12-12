// A site that asks for an L2 (wallet_switchEthereumChain, wallet_addEthereumChain, or EIP-5792's
// wallet_sendCalls with its chainId): sites connect on Sepolia only this round, so it is refused
// with why, and the side panel says so too (screens/batch.tsx's bar), as lib/quiet.ts's
// bar says a site is quieted. Kept in the panel's memory only.

import { type ChainConfig, chainById, chainOn } from './chains'
import { CODE, RpcFail } from './dapp'

/** Why a site doesn't get an L2: to the site, and in the side panel. */
export const siteL2Why = (c: ChainConfig) =>
  chainOn(c)
    ? `Winterlock connects sites on Sepolia only: connecting them on ${c.name} isn’t built yet. Your wallet and Safes there work from Winterlock’s own screens.`
    : `Winterlock connects sites on Sepolia only: it doesn’t serve ${c.name} yet.`

/** `origin` asked for an L2 this app knows: refused with why, and noted for the side panel. Null
 * for any other chain, which the caller refuses as before. */
export function siteL2Refusal(origin: string, chainId: bigint, code: number = CODE.unknownChain): RpcFail | null {
  let c: ChainConfig
  try {
    c = chainById(Number(chainId))
  } catch {
    return null
  }
  if (!c.l2 || BigInt(c.id) !== chainId) return null
  noteChainRefused(origin, c)
  return new RpcFail(code, siteL2Why(c))
}

export interface ChainRefused {
  origin: string
  chain: string
  why: string
  at: number
}

// the refusals the side panel shows, in its memory only, as lib/quiet.ts keeps its own
let refused: ChainRefused[] = []
const watchers = new Set<() => void>()

export function watchChainRefusals(f: () => void): () => void {
  watchers.add(f)
  return () => watchers.delete(f)
}
const notify = () => {
  for (const f of watchers) f()
}

/** A site's request for an L2 was refused: the panel says so, once per site and chain. */
export function noteChainRefused(origin: string, c: ChainConfig, now = Date.now()) {
  refused = [...refused.filter((r) => !(r.origin === origin && r.chain === c.name)), { origin, chain: c.name, why: siteL2Why(c), at: now }]
  notify()
}

export const chainRefusals = (): ChainRefused[] => refused

/** The member has read it. */
export function dismissChainRefusal(r: ChainRefused) {
  refused = refused.filter((x) => x !== r)
  notify()
}
