// The chain's own record of a Safe's executions, for the stale-log check (stale.ts, #47): it no
// longer learns of executions only through Safe's service's index.
//
// Each execTransaction that uses a nonce emits ExecutionSuccess or ExecutionFailure, one per
// nonce (Safe v1.3.0 to v1.5.0), whoever sent it. SafeL2, which the relayer creates (lib/solo.ts),
// emits SafeMultiSigTransaction just before, with the signatures: they are read from the event,
// also for an execution inside another contract's call. A plain Safe's are read from the
// transaction's input when it calls the Safe itself; an execution inside another contract's call
// has them in no top-level input, and the scan reports it without signatures (a trace would show
// them; public RPCs don't offer one).
//
// It scans from a cursor kept per key tree in this browser's database: executions below the
// cursor's nonce were checked, and all of them are at or before its block. A copy restored from an
// older backup has the older cursor too, so it scans what it hasn't checked. Without a cursor it
// scans back from the latest block until it has found one execution per nonce since the tree's
// first, or reached the time the tree was made. A forward scan that stops early (an RPC that
// refuses the ranges, or more ranges than one check reads) keeps a cursor where it stopped, its
// nonce counted from the executions found, and the next check goes on from there; a backward scan
// that doesn't finish keeps none, and the next check scans again.
//
// What a log scan can't see: an execTransaction that reverted emits nothing, yet its calldata gave
// the signatures out. The relayer's queue holds those it was handed (queues.ts, the rule).

import { type Address, decodeAbiParameters, isAddressEqual, keccak256, parseAbiParameters, toBytes, toHex } from 'viem'
import type { Ctx } from './chain'
import { type Hex, type TreeRecord, putSetting, setting } from './db'
import { execSignatures } from './safe'

export const EXECUTION_SUCCESS = keccak256(toBytes('ExecutionSuccess(bytes32,uint256)'))
export const EXECUTION_FAILURE = keccak256(toBytes('ExecutionFailure(bytes32,uint256)'))
export const SAFE_MULTISIG_TRANSACTION = keccak256(toBytes('SafeMultiSigTransaction(address,uint256,bytes,uint8,uint256,uint256,uint256,address,address,bytes,bytes)'))
const MULTISIG_FIELDS = parseAbiParameters('address, uint256, bytes, uint8, uint256, uint256, uint256, address, address, bytes, bytes')

/** Blocks per eth_getLogs at first; halved down to MIN_SPAN while the RPC refuses a range. */
const SPAN = 10_000n
const MIN_SPAN = 500n
/** At most this many ranges in one scan; the next check goes on from where a finished one ended. */
const MAX_RANGES = 200

export interface Execution {
  txHash: Hex
  block: bigint
  /** the signatures it passed, from SafeL2's event or the call's input; null if neither has them */
  signatures: Hex | null
}

/** Executions at nonces below `nonce` were checked; all of them are at or before `block`. */
export interface Cursor {
  block: string
  nonce: number
}

export interface Scan {
  executions: Execution[]
  /** whether it found one execution per nonce used since the cursor (or the tree's first nonce) */
  complete: boolean
  /** the cursor to keep once the check passes: where it got to, or null if it can't say */
  next: Cursor | null
}

const cursorKey = (tree: TreeRecord) => `scan:${tree.id}`

export function keepCursor(db: IDBDatabase, tree: TreeRecord, c: Cursor): Promise<void> {
  return putSetting(db, cursorKey(tree), c)
}

interface RawLog {
  topics: Hex[]
  data: Hex
  blockNumber: Hex | null
  transactionHash: Hex | null
  logIndex: Hex | null
}

async function logs(ctx: Ctx, safe: Address, from: bigint, to: bigint): Promise<RawLog[]> {
  return (await ctx.client.request({
    method: 'eth_getLogs',
    params: [{ address: safe, topics: [[EXECUTION_SUCCESS, EXECUTION_FAILURE, SAFE_MULTISIG_TRANSACTION]], fromBlock: toHex(from), toBlock: toHex(to) }],
  })) as RawLog[]
}

/** The executions in `raw`, each with its signatures where the event or the input has them. */
async function executionsOf(ctx: Ctx, safe: Address, raw: RawLog[]): Promise<Execution[]> {
  const sorted = raw
    .filter((l) => l.blockNumber && l.transactionHash && l.logIndex)
    .sort((a, b) => Number(BigInt(a.blockNumber!) - BigInt(b.blockNumber!)) || Number(BigInt(a.logIndex!) - BigInt(b.logIndex!)))
  const out: Execution[] = []
  // SafeL2's event, waiting for the execution it precedes in the same transaction
  const waiting = new Map<string, Hex>()
  for (const l of sorted) {
    const tx = l.transactionHash!.toLowerCase()
    if (l.topics[0] === SAFE_MULTISIG_TRANSACTION) {
      try {
        waiting.set(tx, decodeAbiParameters(MULTISIG_FIELDS, l.data)[9] as Hex)
      } catch {
        /* not SafeL2's event after all: the input decides */
      }
      continue
    }
    let signatures: Hex | null = waiting.get(tx) ?? null
    waiting.delete(tx)
    if (!signatures) {
      const t = await ctx.client.getTransaction({ hash: l.transactionHash! }).catch(() => undefined)
      signatures = t?.to && isAddressEqual(t.to, safe) ? (execSignatures(t.input) ?? null) : null
    }
    out.push({ txHash: l.transactionHash!, block: BigInt(l.blockNumber!), signatures })
  }
  return out
}

const isExecution = (l: RawLog) => l.topics[0] === EXECUTION_SUCCESS || l.topics[0] === EXECUTION_FAILURE

/** Blocks `from` to `to`, in ranges the RPC takes, as far as it gets: `reached` is the last block
 * read (from - 1 if none). */
async function forward(ctx: Ctx, safe: Address, from: bigint, to: bigint): Promise<{ raw: RawLog[]; reached: bigint }> {
  const raw: RawLog[] = []
  let span = SPAN
  let at = from
  for (let n = 0; at <= to && n < MAX_RANGES; n++) {
    const end = at + span - 1n < to ? at + span - 1n : to
    try {
      raw.push(...(await logs(ctx, safe, at, end)))
      at = end + 1n
    } catch {
      if (span <= MIN_SPAN) break
      span /= 2n
    }
  }
  return { raw, reached: at - 1n }
}

/** Back from `to` until `want` executions are found, or the blocks are older than `notBefore`
 * (seconds). */
async function backward(ctx: Ctx, safe: Address, to: bigint, want: number, notBefore: number): Promise<{ raw: RawLog[]; complete: boolean }> {
  const raw: RawLog[] = []
  let span = SPAN
  for (let end = to, n = 0; n < MAX_RANGES; n++) {
    const start = end - span + 1n > 0n ? end - span + 1n : 0n
    try {
      raw.push(...(await logs(ctx, safe, start, end)))
    } catch {
      if (span <= MIN_SPAN) return { raw, complete: false }
      span /= 2n
      continue
    }
    if (raw.filter(isExecution).length >= want) return { raw, complete: true }
    if (start === 0n) break
    const b = await ctx.client.getBlock({ blockNumber: start }).catch(() => null)
    if (!b) return { raw, complete: false }
    if (Number(b.timestamp) < notBefore) break
    end = start - 1n
  }
  return { raw, complete: false }
}

/**
 * The Safe's executions that this browser's check of `tree` hasn't seen, up to `block`, where the
 * Safe's nonce is `nonce`.
 */
export async function scanSince(ctx: Ctx, db: IDBDatabase, tree: TreeRecord, safe: Address, block: bigint, nonce: number): Promise<Scan> {
  const cur = await setting<Cursor>(db, cursorKey(tree))
  if (cur) {
    if (BigInt(cur.block) >= block) return { executions: [], complete: true, next: null }
    const want = nonce - cur.nonce
    if (want < 0) return { executions: [], complete: false, next: null }
    const { raw, reached } = await forward(ctx, safe, BigInt(cur.block) + 1n, block)
    const executions = await executionsOf(ctx, safe, raw)
    if (reached >= block) {
      const complete = executions.length === want
      return { executions, complete, next: complete ? { block: block.toString(), nonce } : null }
    }
    // stopped early: on from there next time, unless it found more than could have happened
    const next = reached > BigInt(cur.block) && executions.length <= want ? { block: reached.toString(), nonce: cur.nonce + executions.length } : null
    return { executions, complete: false, next }
  }
  const want = Math.max(0, nonce - tree.start)
  if (want === 0) return { executions: [], complete: true, next: { block: block.toString(), nonce } }
  // the tree was made before its first signature could be executed; an hour for clocks
  const { raw, complete } = await backward(ctx, safe, block, want, Math.floor(tree.createdAt / 1000) - 3600)
  return { executions: await executionsOf(ctx, safe, raw), complete, next: complete ? { block: block.toString(), nonce } : null }
}
