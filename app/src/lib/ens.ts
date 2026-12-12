// ENS names for addresses, read over the chain's own RPC (the member's endpoint, chain.ts) and only
// on a chain where ENS is deployed. The read is one eth_call to ENS's Universal Resolver, its
// reverse(address, 60): the address's primary name, which the resolver returns only when the name
// resolves back to the address (it reverts with ReverseAddressMismatch otherwise). An answer that
// needs an offchain lookup (EIP-3668) is not followed: the request is a plain eth_call, never
// viem's call action, so no gateway is asked, and the address shows without a name.
// A name shows only when it is in its normalized form (ENSIP-15, viem/ens's normalize): the resolver
// checks that the name resolves back, not its form, and a label with capitals, spaces or characters
// normalization refuses can be the primary name of any address. Normalization doesn't rule out every
// look-alike: the screens name the source, and a name is chosen by whoever controls the address.

import { type Address, type Hex, decodeFunctionResult, encodeFunctionData, getAddress, parseAbi } from 'viem'
import type { Ctx } from './chain'
import { printable } from './dapp'

/** ENS's Universal Resolver on the chains where ENS is deployed (the same address on mainnet and
 * Sepolia). L2 lookups do not cross networks to read Ethereum mainnet. */
export const ENS_RESOLVER: Record<number, Address> = {
  1: '0xeEeeEEeE14D718C2B47D9923Deab1335E144EeEe',
  11155111: '0xeEeeEEeE14D718C2B47D9923Deab1335E144EeEe',
}

const REVERSE = parseAbi(['function reverse(bytes lookupAddress, uint256 coinType) view returns (string primary, address resolver, address reverseResolver)'])

const names = new Map<string, Promise<string | null>>()

/** The address's ENS name on `ctx`'s chain, or null: none, no ENS there, or no answer. One read per
 * address while the app runs. */
export function ensName(ctx: Pick<Ctx, 'client' | 'chain' | 'rpcUrl'>, address: Address): Promise<string | null> {
  const resolver = ENS_RESOLVER[ctx.chain.id]
  if (!resolver) return Promise.resolve(null)
  const key = `${ctx.chain.id} ${ctx.rpcUrl} ${address.toLowerCase()}`
  let p = names.get(key)
  if (!p) {
    p = lookUp(ctx, resolver, getAddress(address)).then((n) => {
      // no answer: asked again next time
      if (n === undefined) names.delete(key)
      return n ?? null
    })
    names.set(key, p)
  }
  return p
}

/** The name, null for none (a revert included), undefined when the RPC didn't answer. */
async function lookUp(ctx: Pick<Ctx, 'client'>, resolver: Address, address: Address): Promise<string | null | undefined> {
  const data = encodeFunctionData({ abi: REVERSE, functionName: 'reverse', args: [address, 60n] })
  let out: Hex
  try {
    out = (await ctx.client.request({ method: 'eth_call', params: [{ to: resolver, data }, 'latest'] } as never)) as Hex
  } catch (e) {
    // a revert is an answer: no name (or one that needs an offchain lookup, not followed)
    return /revert|execution|OffchainLookup|0x556f1830/i.test(String((e as Error)?.message ?? e)) ? null : undefined
  }
  try {
    const [name] = decodeFunctionResult({ abi: REVERSE, functionName: 'reverse', data: out })
    if (!name) return null
    // loaded on first use: its tables stay out of the main bundle
    const { normalize } = await import('viem/ens')
    return normalize(name) === name ? printable(name, 100) : null
  } catch {
    return null
  }
}

/** Forgets the names read (for tests). */
export function forgetNames() {
  names.clear()
}
