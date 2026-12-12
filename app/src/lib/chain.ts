// The chain: a client per chain at the member's RPC, Safe reads, and an owner contract's EIP-1271
// answer. The app sends no transactions itself: the relayer does (lib/relayer.ts).
// No log scans: free RPC tiers limit them (10 blocks on Alchemy's, 2.5 s on Arbitrum).

import { type Address, type PublicClient, bytesToHex, createPublicClient, custom, getAddress, http, parseAbi, toHex } from 'viem'
import { type ChainConfig, chainById, safeUrl } from './chains'
import { type Hex, setting } from './db'
import type { Core } from './keylog'
import { TEXTS as RPC_TEXTS, rpcReason } from './rpc-errors'
import { SAFE_ABI } from './safe'

/** EIP-1271, as every Winterlock owner answers it. */
const EIP1271_ABI = parseAbi(['function isValidSignature(bytes32 hash, bytes signature) view returns (bytes4)'])

export const MAGIC = '0x1626ba7e'

export interface Ctx {
  chain: ChainConfig
  rpcUrl: string
  client: PublicClient
}

export async function rpcUrlFor(db: IDBDatabase, chainId: number): Promise<string> {
  return (await setting<string>(db, `rpc:${chainId}`)) || chainById(chainId).defaultRpc
}

const contexts = new Map<string, Ctx>()

/** The reads whose block a client pins, and where their block parameter sits (the two runs of a
 * transaction before signing too: lib/balance-changes.ts). */
const BLOCK_PARAM: { [method: string]: number } = { eth_call: 1, eth_getCode: 1, eth_getStorageAt: 2, eth_getBalance: 1, eth_getTransactionCount: 1, eth_simulateV1: 1, debug_traceCall: 1 }

/** A node's answer when it hasn't a block yet (geth, Erigon, Nethermind, Reth). */
const UNKNOWN_BLOCK = /header not found|block not found|unknown block|could not be found|no such block/i

/**
 * A client of `rpcUrl` that never reads older state than it has seen. A public RPC answers from
 * several nodes, one perhaps blocks behind another: a Safe the relayer has just created could show
 * on one read and be gone on the next. Here the head only moves forward: each read of the latest
 * state asks for the head first (reads made together share one ask) and reads the highest block any
 * node has reported, and a node that hasn't that block yet is asked again for a few seconds (as the
 * relayer's pinned views do, relayer/src/chain.ts).
 */
export function monotonicClient(rpcUrl: string, retryMs = 1_000, tries = 8): PublicClient {
  const inner = createPublicClient({ transport: http(rpcUrl, { retryCount: 2, timeout: 30_000 }) }) as PublicClient
  let seen = 0n
  let asking: Promise<bigint> | null = null
  const raise = (b: unknown) => {
    if (typeof b === 'string' && /^0x[0-9a-f]+$/i.test(b) && BigInt(b) > seen) seen = BigInt(b)
  }
  const head = () =>
    (asking ??= (async () => {
      try {
        raise(await inner.request({ method: 'eth_blockNumber' } as never))
        return seen
      } finally {
        asking = null
      }
    })())
  /** A read bound to a block, asked again while the node that answers hasn't that block yet. */
  const atBlock = async (method: string, params: unknown[]) => {
    for (let n = 1; ; n++) {
      try {
        return await inner.request({ method, params } as never)
      } catch (e) {
        if (n >= tries || !UNKNOWN_BLOCK.test(e instanceof Error ? e.message : String(e))) throw e
        await new Promise((ok) => setTimeout(ok, retryMs))
      }
    }
  }
  return createPublicClient({
    transport: custom(
      {
        request: async ({ method, params }: { method: string; params?: unknown }) => {
          if (method === 'eth_blockNumber') return toHex(await head())
          const i = BLOCK_PARAM[method]
          if (i === undefined || !Array.isArray(params)) {
            const r = (await inner.request({ method, params } as never)) as { blockNumber?: unknown } | null
            // a receipt's block is one some node has: the head is at least there
            if (method === 'eth_getTransactionReceipt') raise(r?.blockNumber)
            return r
          }
          const p = [...params]
          if (p[i] === undefined || p[i] === 'latest') p[i] = toHex(await head())
          else raise(p[i])
          return atBlock(method, p)
        },
      },
      // the inner client retries its own transport; retrying here too would multiply the two
      { retryCount: 0 },
    ),
  }) as PublicClient
}

/** A client for the chain at the member's RPC, checked to be that chain. */
export async function ctxFor(db: IDBDatabase, chainId: number): Promise<Ctx> {
  const rpcUrl = await rpcUrlFor(db, chainId)
  const id = `${chainId} ${rpcUrl}`
  const have = contexts.get(id)
  if (have) return have
  const client = monotonicClient(rpcUrl)
  const got = await client.getChainId().catch((e) => {
    // the endpoint's own words to the developer log only (rpc-errors.ts)
    throw new Error(RPC_TEXTS.refused(rpcReason(e), safeUrl(rpcUrl)))
  })
  if (got !== chainId) throw new Error(`The RPC at ${safeUrl(rpcUrl)} is chain ${got}, not ${chainById(chainId).name}: change it in Settings.`)
  const ctx = { chain: chainById(chainId), rpcUrl, client }
  contexts.set(id, ctx)
  return ctx
}

export function forgetContexts() {
  contexts.clear()
}

/** A URL's scheme and host only, wherever one appears in `text`. */
export function stripUrls(text: string): string {
  return text.replace(/\b(https?|wss?):\/\/([^/\s"'<>]+)[^\s"'<>]*/g, '$1://$2')
}

/** An error in one line, without URL paths (viem's messages name the RPC URL, which may hold a key). */
export function short(e: unknown): string {
  const m = (e as any)?.shortMessage ?? (e as Error)?.message ?? String(e)
  return stripUrls(String(m).split('\n')[0]).slice(0, 1000)
}

/** Whether `address` holds a Winterlock owner contract: an AdminOwner, by its code. The earlier
 * setup's combined owners aren't recognized any more; they are only on Sepolia. */
export async function isOwnerContract(ctx: Ctx, core: Core, address: Address): Promise<boolean> {
  const code = await ctx.client.getCode({ address })
  if (!code || code === '0x') return false
  const { code: ownerCode } = await core.call<{ code: Uint8Array }>('adminContracts')
  return code.toLowerCase() === adminOwnerProxy(bytesToHex(ownerCode))
}

/** The address of AdminOwner's code (the core's OWNER_CODE), which each owner is a proxy to. */
export async function ownerCodeOf(core: Core): Promise<Address> {
  const { code } = await core.call<{ code: Uint8Array }>('adminContracts')
  return getAddress(bytesToHex(code))
}

/** An AdminOwner's code on chain: the 45-byte ERC-1167 proxy to AdminOwner's code at `ownerCode`
 * (core admin.rs, owner_init_code), the same for every owner on every chain. */
export function adminOwnerProxy(ownerCode: Hex): Hex {
  return `0x363d3d373d3d3d363d73${ownerCode.slice(2)}5af43d82803e903d91602b57fd5bf3`.toLowerCase() as Hex
}

/** Why the Safe's own call (not its execTransaction) fails at the latest block, if it does: a
 * recipient that refuses ETH, a balance too small. Only a warning: a transaction queued before it
 * can change that. */
export async function safeCallFails(ctx: Ctx, safe: Address, call: { to: Address; value: bigint; data: Hex }): Promise<string | null> {
  try {
    await ctx.client.call({ account: safe, to: call.to, value: call.value, data: call.data })
    return null
  } catch (e) {
    return short(e)
  }
}

export async function isValidSignature(ctx: Ctx, owner: Address, hash: Hex, data: Uint8Array): Promise<boolean> {
  try {
    const r = await ctx.client.readContract({ address: owner, abi: EIP1271_ABI, functionName: 'isValidSignature', args: [hash, toHex(data)] })
    return r.toLowerCase() === MAGIC
  } catch {
    return false
  }
}

// --- Safe reads ---

export interface SafeState {
  nonce: number
  threshold: number
  owners: Address[]
  version: string
}

export async function safeState(ctx: Ctx, safe: Address, blockNumber?: bigint): Promise<SafeState> {
  const code = await ctx.client.getCode({ address: safe, blockNumber })
  if (!code || code === '0x') throw new Error(`There is no Safe at ${safe} on ${ctx.chain.name}.`)
  const [nonce, threshold, owners, version] = await Promise.all([
    ctx.client.readContract({ address: safe, abi: SAFE_ABI, functionName: 'nonce', blockNumber }),
    ctx.client.readContract({ address: safe, abi: SAFE_ABI, functionName: 'getThreshold', blockNumber }),
    ctx.client.readContract({ address: safe, abi: SAFE_ABI, functionName: 'getOwners', blockNumber }),
    ctx.client.readContract({ address: safe, abi: SAFE_ABI, functionName: 'VERSION', blockNumber }).catch(() => '?'),
  ])
  return { nonce: Number(nonce), threshold: Number(threshold), owners: owners.map((o) => getAddress(o)), version }
}

export function fmtEth(wei: bigint): string {
  const whole = wei / 10n ** 18n
  const frac = (wei % 10n ** 18n).toString().padStart(18, '0').replace(/0+$/, '')
  return `${whole}${frac ? '.' + frac : ''}`
}
