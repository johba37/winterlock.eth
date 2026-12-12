// Estimated balance changes of a SafeTx before anyone signs it: the transaction run on the chain's
// current state at the chain's configured RPC (ctxFor: the member's own, or the default), and the
// ETH and tokens that move in and out of the Safe, read from that run. Nothing goes to any other
// service. An estimate only: the chain can change before the transaction executes.
//
// How the run works:
// - It runs the Safe's own execTransaction with the SafeTx's call (to, value, data, operation and
//   safeTxGas as signed), so a batch's delegatecall to MultiSendCallOnly runs as the Safe, as it will
//   when executed. No signature exists yet, so the run overrides two of the Safe's storage values
//   for itself only: its threshold (slot 4) to 1 and its nonce (slot 5) to the SafeTx's. It sends
//   the call from the Safe's first owner with an approved-hash signature (v = 1), which the Safe takes
//   from that owner as the sender without a hash. Both slots are checked first against getThreshold()
//   and nonce(); a Safe that keeps them elsewhere isn't run. The refund fields (baseGas, gasPrice,
//   gasToken, refundReceiver) are zero in the run: the gas refund isn't in the list. The warning
//   counts it, at its most, in the net of the asset it is paid in (refundOf): with what leaves
//   anyway, alone where nothing does, less what comes in, and no entry where that covers it.
// - Safe's own simulateAndRevert (SimulateTxAccessor) runs the call without any override, but it
//   always reverts, and a reverted run's events are gone: eth_simulateV1 returns none for it, and
//   geth's callTracer drops the logs of failed frames. It says whether the call fails, not what moves.
// - The moves come from the run's ERC-20 and ERC-721 Transfer events and ERC-1155 TransferSingle and
//   TransferBatch events that name the Safe as sender or recipient, and from its ETH transfers:
//   eth_simulateV1's transfer logs (traceTransfers, at 0xEeee…EEeE), or a chain's own EIP-7708 logs
//   (at 0xff…fe) where it has them, or debug_traceCall's call frames. The chain's known WETH (WETH)
//   mints on Deposit and burns on Withdrawal without a Transfer event: those two count too, there
//   only. Any other token that changes balances without a Transfer event isn't listed.
// - Methods, in this order: eth_simulateV1; debug_traceCall with geth's callTracer and its logs;
//   then eth_call with the same override, which only says whether the Safe's call fails.
//
// The default RPCs in chains.ts, probed read-only on 2026-12-11:
// - Sepolia, ethereum-sepolia-rpc.publicnode.com: eth_simulateV1 answers (ETH transfers logged at
//   0xff…fe), eth_call takes the override; debug_traceCall doesn't exist there.
// - Arbitrum One, arb1.arbitrum.io/rpc: eth_simulateV1 answers (ETH transfers at 0xEeee…EEeE);
//   debug_traceCall doesn't exist there.

import { type Address, decodeAbiParameters, getAddress, hexToBigInt, isAddress, pad, parseAbi, size, toEventSelector, toHex, zeroAddress } from 'viem'
import { type Ctx, safeState, short } from './chain'
import type { Hex } from './db'
import { fromEndpoint, rpcReason } from './rpc-errors'
import { ERC20_ABI, type SafeTx, batchCalls, execCalldata, mostPaid } from './safe'
import { type Approval, approvalOf } from './approvals'

/** Safe's storage slots (Safe v1.3.0 to v1.5.0): OwnerManager's threshold, and Safe's nonce. */
export const THRESHOLD_SLOT = 4n
export const NONCE_SLOT = 5n

/** A net outflow of at least this share of what the Safe holds of that token before the run is
 * shown in red. Without prices there is no total to weigh it against: each token on its own. */
export const LARGE_OUTFLOW_PERCENT = 50n

/** Where eth_simulateV1's traceTransfers logs ETH transfers, and where EIP-7708 has the chain do it. */
export const ETH_LOG_SIMULATE = '0xeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee'
export const ETH_LOG_EIP7708 = '0xfffffffffffffffffffffffffffffffffffffffe'

const TRANSFER = toEventSelector('Transfer(address,address,uint256)')
const TRANSFER_SINGLE = toEventSelector('TransferSingle(address,address,address,uint256,uint256)')
const TRANSFER_BATCH = toEventSelector('TransferBatch(address,address,address,uint256[],uint256[])')
const EXECUTION_FAILURE = toEventSelector('ExecutionFailure(bytes32,uint256)')
const DEPOSIT = toEventSelector('Deposit(address,uint256)')
const WITHDRAWAL = toEventSelector('Withdrawal(address,uint256)')

/** Each chain's WETH (WETH9 or its like), checked with symbol() at each chain's public RPC on
 * 2026-12-12: its Deposit and Withdrawal move WETH in and out without a Transfer event. */
export const WETH: Record<number, Address> = {
  11155111: '0xfFf9976782d46CC05630D1f6eBAb18b2324d6B14',
  42161: '0x82aF49447D8a07e3bd95BD0d56f35241523fBab1',
  421614: '0x980B62Da83eFf3D4576C647993b0c1D7faf17c73',
  11155420: '0x4200000000000000000000000000000000000006',
}

const NFT_ABI = parseAbi(['function balanceOf(address owner, uint256 id) view returns (uint256)'])

export type Asset = { kind: 'eth' } | { kind: 'erc20'; token: Address } | { kind: 'erc721'; token: Address; id: bigint } | { kind: 'erc1155'; token: Address; id: bigint }

/** What of one asset leaves the Safe and enters it in the run, each summed. */
export interface Move {
  asset: Asset
  out: bigint
  in: bigint
}

export interface Log {
  address: string
  topics: string[]
  data: string
}

/** A frame of geth's callTracer. */
export interface Frame {
  type?: string
  from?: string
  to?: string
  value?: string
  error?: string
  revertReason?: string
  output?: string
  logs?: Log[]
  calls?: Frame[]
}

export interface Transfer {
  asset: Asset
  from: string
  to: string
  amount: bigint
}

export type Method = 'eth_simulateV1' | 'debug_traceCall'

export type Simulation = (
  /** the run: whether the Safe's call succeeds in it, and what moved */
  | { kind: 'ran'; method: Method; success: boolean; reason?: string; moves: Move[] }
  /** neither method answered: only whether the Safe's call fails, from eth_call */
  | { kind: 'checked'; success: boolean; reason?: string; tried: string[] }
  /** nothing ran: why, and what each method answered; `endpoint`: the RPC answers none of the
   * methods, which another endpoint would (Settings, Networks) */
  | { kind: 'not-run'; reason: string; tried?: string[]; endpoint?: true }
  /** a nonce the Safe has used: nothing to run */
  | { kind: 'used'; nonce: bigint }
) & {
  /** the transaction is queued behind others (its nonce is above the Safe's): they aren't run first */
  behind?: true
}

// --- reading what moved ---

const lower = (a: string) => a.toLowerCase()
const topicAddress = (t: string): string => `0x${t.slice(-40)}`.toLowerCase()

/** The transfers in the logs: tokens by their events, and ETH by the logs of `ethAt` only. At
 * `weth` (the chain's WETH), a Deposit is WETH minted to its `dst` and a Withdrawal WETH burnt from
 * its `src`, unless a Transfer from or to the zero address says the same already. */
export function transfersOf(logs: Log[], ethAt: string | null, weth: string | null = null): Transfer[] {
  const out: Transfer[] = []
  const wrapped: Transfer[] = []
  for (const l of logs) {
    const t = l.topics.map(lower)
    const data = (l.data || '0x') as Hex
    const n = size(data)
    if (!isAddress(l.address, { strict: false })) continue
    const at = lower(l.address)
    try {
      if ((t[0] === DEPOSIT || t[0] === WITHDRAWAL) && weth !== null && at === lower(weth) && t.length === 2 && n === 32) {
        const who = topicAddress(t[1])
        const asset: Asset = { kind: 'erc20', token: getAddress(at) }
        wrapped.push(t[0] === DEPOSIT ? { asset, from: zeroAddress, to: who, amount: hexToBigInt(data) } : { asset, from: who, to: zeroAddress, amount: hexToBigInt(data) })
      } else if (t[0] === TRANSFER && (at === ETH_LOG_SIMULATE || at === ETH_LOG_EIP7708)) {
        if (at === ethAt && t.length === 3 && n === 32) out.push({ asset: { kind: 'eth' }, from: topicAddress(t[1]), to: topicAddress(t[2]), amount: hexToBigInt(data) })
      } else if (t[0] === TRANSFER && t.length === 3 && n === 32) {
        out.push({ asset: { kind: 'erc20', token: getAddress(at) }, from: topicAddress(t[1]), to: topicAddress(t[2]), amount: hexToBigInt(data) })
      } else if (t[0] === TRANSFER && t.length === 4 && n === 0) {
        out.push({ asset: { kind: 'erc721', token: getAddress(at), id: hexToBigInt(t[3] as Hex) }, from: topicAddress(t[1]), to: topicAddress(t[2]), amount: 1n })
      } else if (t[0] === TRANSFER_SINGLE && t.length === 4 && n === 64) {
        const [id, value] = decodeAbiParameters([{ type: 'uint256' }, { type: 'uint256' }], data)
        out.push({ asset: { kind: 'erc1155', token: getAddress(at), id }, from: topicAddress(t[2]), to: topicAddress(t[3]), amount: value })
      } else if (t[0] === TRANSFER_BATCH && t.length === 4) {
        const [ids, values] = decodeAbiParameters([{ type: 'uint256[]' }, { type: 'uint256[]' }], data)
        if (ids.length !== values.length) continue
        ids.forEach((id, i) => out.push({ asset: { kind: 'erc1155', token: getAddress(at), id }, from: topicAddress(t[2]), to: topicAddress(t[3]), amount: values[i] }))
      }
    } catch {
      /* an event of that name in another layout: not read */
    }
  }
  // a WETH that also logs its mint or burn as a Transfer: that one counts, once
  const said = new Map<string, number>()
  const keyOf = (x: Transfer) => `${assetKey(x.asset)} ${x.from} ${x.to} ${x.amount}`
  for (const x of out) said.set(keyOf(x), (said.get(keyOf(x)) ?? 0) + 1)
  for (const w of wrapped) {
    const left = said.get(keyOf(w)) ?? 0
    if (left > 0) said.set(keyOf(w), left - 1)
    else out.push(w)
  }
  return out
}

/** Where the run's ETH transfers are logged: the chain's own EIP-7708 logs if it has any, else
 * eth_simulateV1's. Null when neither appears: then no ETH moved, or (debug_traceCall) the frames
 * say what did. */
export function ethLogAddress(logs: Log[]): string | null {
  const isEth = (at: string) => logs.some((l) => lower(l.address) === at && lower(l.topics[0] ?? '') === TRANSFER)
  return isEth(ETH_LOG_EIP7708) ? ETH_LOG_EIP7708 : isEth(ETH_LOG_SIMULATE) ? ETH_LOG_SIMULATE : null
}

/** callTracer's frames that didn't fail, with every one above them: a failed frame's effects are undone. */
function liveFrames(top: Frame): Frame[] {
  const out: Frame[] = []
  const walk = (f: Frame) => {
    if (f.error) return
    out.push(f)
    for (const c of f.calls ?? []) walk(c)
  }
  walk(top)
  return out
}

/** The logs of the frames that didn't fail, in the order the tracer lists them. */
export function logsOfFrames(top: Frame): Log[] {
  return liveFrames(top).flatMap((f) => f.logs ?? [])
}

/** ETH moved by the frames that didn't fail: a call's or a creation's value, or a self-destruct's
 * balance. A delegatecall or a callcode moves none. */
export function ethOfFrames(top: Frame): Transfer[] {
  const out: Transfer[] = []
  for (const f of liveFrames(top)) {
    const type = (f.type ?? '').toUpperCase()
    if (!['CALL', 'CREATE', 'CREATE2', 'SELFDESTRUCT'].includes(type) || !f.value || !f.from || !f.to) continue
    const amount = BigInt(f.value)
    if (amount > 0n) out.push({ asset: { kind: 'eth' }, from: lower(f.from), to: lower(f.to), amount })
  }
  return out
}

export function assetKey(a: Asset): string {
  return a.kind === 'eth' ? 'eth' : a.kind === 'erc20' ? `erc20:${lower(a.token)}` : `${a.kind}:${lower(a.token)}:${a.id}`
}

/** What left the Safe and what entered it, per asset: ETH first, then in the order they first move.
 * A transfer from the Safe to itself, and one of nothing, isn't a move. */
export function movesOf(safe: Address, transfers: Transfer[]): Move[] {
  const s = lower(safe)
  const byKey = new Map<string, Move>()
  for (const t of transfers) {
    const from = t.from === s
    const to = t.to === s
    if (from === to || t.amount === 0n) continue
    const k = assetKey(t.asset)
    const m = byKey.get(k) ?? { asset: t.asset, out: 0n, in: 0n }
    if (from) m.out += t.amount
    else m.in += t.amount
    byKey.set(k, m)
  }
  const all = [...byKey.values()]
  return [...all.filter((m) => m.asset.kind === 'eth'), ...all.filter((m) => m.asset.kind !== 'eth')]
}

// --- the warning ---

/** What a balance is held as: ETH, an ERC-20 token, an ERC-721 collection (balanceOf counts its
 * tokens), or one ERC-1155 token. */
export function holdingKey(a: Asset): string {
  return a.kind === 'erc721' ? `erc721:${lower(a.token)}` : assetKey(a)
}

/** The most a SafeTx's gas refund takes from the Safe, and in what: ETH, or its gas token. Null
 * without a refund (a gas price of zero). The run leaves the refund out (runCall). */
export function refundOf(tx: SafeTx): { asset: Asset; amount: bigint } | null {
  if (tx.gasPrice === 0n) return null
  const asset: Asset = BigInt(tx.gasToken) === 0n ? { kind: 'eth' } : { kind: 'erc20', token: getAddress(tx.gasToken) }
  return { asset, amount: mostPaid(tx) }
}

/** One holding's net outflow (netOutflows): `refund`, the most of the gas refund counted in it;
 * `feeOnly`, the run moves none of that asset out on balance: the outflow is the refund's, less
 * what comes in. */
export interface Outflow {
  asset: Asset
  amount: bigint
  refund?: bigint
  feeOnly?: true
}

/** What leaves the Safe on balance, per holding: out less in, where that is more than zero. With
 * `refund` (refundOf), the net of the asset it is paid in counts it too, at its most (`refund` on
 * the entry), before what isn't an outflow is dropped: with what leaves anyway, or alone
 * (`feeOnly`), less what comes in; no entry where what comes in covers it. */
export function netOutflows(moves: Move[], refund: { asset: Asset; amount: bigint } | null = null): Map<string, Outflow> {
  const net = new Map<string, { asset: Asset; amount: bigint }>()
  for (const m of moves) {
    const k = holdingKey(m.asset)
    const have = net.get(k) ?? { asset: m.asset, amount: 0n }
    net.set(k, { asset: have.asset, amount: have.amount + m.out - m.in })
  }
  const fee = refund && refund.amount > 0n ? refund : null
  const feeKey = fee ? holdingKey(fee.asset) : null
  if (fee && !net.has(feeKey!)) net.set(feeKey!, { asset: fee.asset, amount: 0n })
  const out = new Map<string, Outflow>()
  for (const [k, v] of net) {
    if (k !== feeKey) {
      if (v.amount > 0n) out.set(k, v)
      continue
    }
    const amount = v.amount + fee!.amount
    if (amount > 0n) out.set(k, { asset: v.asset, amount, refund: fee!.amount, ...(v.amount <= 0n ? { feeOnly: true as const } : {}) })
  }
  return out
}

/** The share, in percent and at most 100, that `amount` is of what the Safe held: large from
 * LARGE_OUTFLOW_PERCENT. Unknown without the balance. `upTo`: an amount that is a most (a refund
 * at its most in it), whose share is rounded up, not down. */
export function outflowShare(amount: bigint, balance: bigint | null, upTo = false): { percent: number; large: boolean } | null {
  if (balance === null) return null
  if (amount >= balance) return { percent: 100, large: true }
  const percent = Number(upTo ? (amount * 100n + balance - 1n) / balance : (amount * 100n) / balance)
  return { percent, large: amount * 100n >= balance * LARGE_OUTFLOW_PERCENT }
}

// --- running it ---

const word = (v: bigint): Hex => pad(toHex(v), { size: 32 })

/** The run's call: execTransaction of the SafeTx without its refund, from `owner`, with that
 * owner's approved-hash signature (r = the owner, s = 0, v = 1). */
export function runCall(safe: Address, tx: SafeTx, owner: Address): { from: Address; to: Address; data: Hex } {
  const signature = `0x${pad(owner, { size: 32 }).slice(2)}${'0'.repeat(64)}01` as Hex
  const run: SafeTx = { ...tx, baseGas: 0n, gasPrice: 0n, gasToken: zeroAddress, refundReceiver: zeroAddress }
  return { from: getAddress(owner), to: getAddress(safe), data: execCalldata(run, signature) }
}

/** The run's storage override of the Safe: threshold 1, nonce the SafeTx's. */
export function runOverride(nonce: bigint): Record<Hex, Hex> {
  return { [word(THRESHOLD_SLOT)]: word(1n), [word(NONCE_SLOT)]: word(nonce) }
}

/** Error(string)'s text in revert data, if that is what it holds. */
export function revertText(data: unknown): string | undefined {
  if (typeof data !== 'string' || !data.toLowerCase().startsWith('0x08c379a0')) return undefined
  try {
    const [text] = decodeAbiParameters([{ type: 'string' }], `0x${data.slice(10)}` as Hex)
    return text.slice(0, 200)
  } catch {
    return undefined
  }
}

/** Safe's own refusals of the run's stand-in signature or its threshold: the run didn't get to the
 * call. GS013 is the call failing; anything else (a guard's, say) refuses the transaction as such. */
const SETUP_REFUSED = /^GS0(0[0-9]|2[0-9])$/

/** execTransaction's bool: false when the Safe's call failed under a safeTxGas. */
function returnedTrue(data: unknown): boolean {
  return typeof data === 'string' && size(data as Hex) === 32 && hexToBigInt(data as Hex) === 1n
}

/** The run as a result: a revert of Safe's own setup is no run. */
function ran(method: Method, safe: Address, ok: boolean, output: unknown, reason: string | undefined, logs: Log[], frameEth: Transfer[], weth: string | null): Simulation {
  if (!ok) {
    if (reason && SETUP_REFUSED.test(reason)) return { kind: 'not-run', reason: `the Safe refused the run’s stand-in signature (${reason})` }
    // GS013 is the Safe saying that its call failed, which is all the run says then
    return { kind: 'ran', method, success: false, reason: reason === 'GS013' ? undefined : reason, moves: [] }
  }
  const failed = !returnedTrue(output) || logs.some((l) => lower(l.address) === lower(safe) && lower(l.topics[0] ?? '') === EXECUTION_FAILURE)
  if (failed) return { kind: 'ran', method, success: false, moves: [] }
  const ethAt = ethLogAddress(logs)
  const transfers = [...transfersOf(logs, ethAt, weth), ...(ethAt ? [] : frameEth)]
  return { kind: 'ran', method, success: true, moves: movesOf(safe, transfers) }
}

async function viaSimulate(ctx: Ctx, safe: Address, call: { from: Address; to: Address; data: Hex }, stateDiff: Record<Hex, Hex>): Promise<Simulation> {
  const blocks = (await ctx.client.request({
    method: 'eth_simulateV1',
    params: [{ blockStateCalls: [{ stateOverrides: { [safe]: { stateDiff } }, calls: [call] }], traceTransfers: true, validation: false }, 'latest'],
  } as never)) as { calls?: { status?: string; returnData?: string; logs?: Log[]; error?: { message?: string; data?: string } }[] }[]
  const r = blocks?.[0]?.calls?.[0]
  if (!r || typeof r.status !== 'string') throw new Error('its answer has no result for the call')
  const ok = BigInt(r.status) === 1n
  return ran('eth_simulateV1', safe, ok, r.returnData, ok ? undefined : (revertText(r.error?.data ?? r.returnData) ?? r.error?.message), r.logs ?? [], [], WETH[ctx.chain.id] ?? null)
}

async function viaTrace(ctx: Ctx, safe: Address, call: { from: Address; to: Address; data: Hex }, stateDiff: Record<Hex, Hex>): Promise<Simulation> {
  const top = (await ctx.client.request({
    method: 'debug_traceCall',
    params: [call, 'latest', { tracer: 'callTracer', tracerConfig: { withLog: true }, stateOverrides: { [safe]: { stateDiff } } }],
  } as never)) as Frame
  if (!top || typeof top !== 'object' || (!top.type && !top.to)) throw new Error('its answer isn’t a call frame')
  const ok = !top.error
  return ran('debug_traceCall', safe, ok, top.output, ok ? undefined : (top.revertReason ?? revertText(top.output) ?? top.error), logsOfFrames(top), ethOfFrames(top), WETH[ctx.chain.id] ?? null)
}

/** Revert data anywhere in an error's chain of causes (viem's errors wrap the node's). */
function revertDataOf(e: unknown): string | undefined {
  for (let x: any = e, i = 0; x && i < 10; x = x.cause, i++) {
    if (typeof x.data === 'string' && x.data.startsWith('0x')) return x.data
    if (typeof x.data?.data === 'string') return x.data.data
  }
  return undefined
}

/** Only whether the Safe's call fails: execTransaction under the same override, through eth_call. */
async function viaCall(ctx: Ctx, safe: Address, call: { from: Address; to: Address; data: Hex }, stateDiff: Record<Hex, Hex>, tried: string[]): Promise<Simulation> {
  try {
    const r = await ctx.client.call({
      account: call.from,
      to: call.to,
      data: call.data,
      stateOverride: [{ address: safe, stateDiff: Object.entries(stateDiff).map(([slot, value]) => ({ slot: slot as Hex, value })) }],
    })
    return { kind: 'checked', success: returnedTrue(r.data), tried }
  } catch (e) {
    const data = revertDataOf(e)
    const reverted = data !== undefined || /revert/i.test(short(e))
    if (!reverted) return { kind: 'not-run', reason: 'the RPC answers none of eth_simulateV1, debug_traceCall and eth_call with a state override', tried: [...tried, `eth_call: ${short(e)}`], endpoint: true }
    const text = revertText(data)
    if (text && SETUP_REFUSED.test(text)) return { kind: 'not-run', reason: `the Safe refused the run’s stand-in signature (${text})`, tried }
    return { kind: 'checked', success: false, reason: text === 'GS013' ? undefined : (text ?? short(e)), tried }
  }
}

/**
 * The SafeTx run on the chain's current state, as the head of this file describes: what moves in and
 * out of `safe`, or why it couldn't say. Never throws for the run itself; a Safe it can't read throws.
 */
export async function simulate(ctx: Ctx, safe: Address, tx: SafeTx): Promise<Simulation> {
  const st = await safeState(ctx, safe)
  if (tx.nonce < BigInt(st.nonce)) return { kind: 'used', nonce: tx.nonce }
  const r = await runAt(ctx, safe, tx, st)
  return tx.nonce > BigInt(st.nonce) ? { ...r, behind: true } : r
}

async function runAt(ctx: Ctx, safe: Address, tx: SafeTx, st: Awaited<ReturnType<typeof safeState>>): Promise<Simulation> {
  if (!st.owners.length) return { kind: 'not-run', reason: 'the Safe has no signers to run it as' }
  const [threshold, nonce] = await Promise.all([ctx.client.getStorageAt({ address: safe, slot: word(THRESHOLD_SLOT) }), ctx.client.getStorageAt({ address: safe, slot: word(NONCE_SLOT) })])
  if (BigInt(threshold ?? '0x0') !== BigInt(st.threshold) || BigInt(nonce ?? '0x0') !== BigInt(st.nonce))
    return { kind: 'not-run', reason: 'this Safe doesn’t keep its threshold and nonce where Safe’s contracts do' }
  const call = runCall(safe, tx, st.owners[0])
  const stateDiff = runOverride(tx.nonce)
  const tried: string[] = []
  for (const [method, run] of [
    ['eth_simulateV1', viaSimulate],
    ['debug_traceCall', viaTrace],
  ] as const) {
    try {
      return await run(ctx, safe, call, stateDiff)
    } catch (e) {
      tried.push(`${method}: ${short(e)}`)
    }
  }
  return viaCall(ctx, safe, call, stateDiff, tried)
}

/** Whether an endpoint can run a transaction ahead of time (runsAhead): the method it answers, or
 * 'no', or 'unknown' where it didn't answer. */
export type RunsAhead = Method | 'no' | 'unknown'

/**
 * Whether the endpoint can run a transaction ahead of time, as simulate() does (#83, for Settings →
 * Networks): one test run, with eth_simulateV1, then with debug_traceCall if it refuses that, as the
 * run does. The test runs nothing: a call from and to the zero address without data, with the run's
 * storage override there. No address of the member's is in it. 'unknown': it didn't answer, or limits
 * requests, so whether it can isn't known.
 */
export async function runsAhead(ctx: Ctx): Promise<RunsAhead> {
  const call = { from: zeroAddress, to: zeroAddress, data: '0x' as Hex }
  let away = false
  for (const [method, run] of [
    ['eth_simulateV1', viaSimulate],
    ['debug_traceCall', viaTrace],
  ] as const) {
    try {
      await run(ctx, zeroAddress, call, runOverride(0n))
      return method
    } catch (e) {
      if (fromEndpoint(e) && ['unreachable', 'rate-limited'].includes(rpcReason(e))) away = true
    }
  }
  return away ? 'unknown' : 'no'
}

// --- what the screens show ---

export interface TokenInfo {
  symbol?: string
  decimals?: number
  /** its totalSupply(), for the tokens of the allowances the calls set (#89, unlimitedBy) */
  supply?: bigint
}

const SUPPLY_ABI = parseAbi(['function totalSupply() view returns (uint256)'])

/** A token's totalSupply(), or undefined where it doesn't answer one: then an allowance is unlimited
 * only at the largest numbers (#89, unlimitedBy). */
export async function tokenSupply(ctx: Ctx, token: Address): Promise<bigint | undefined> {
  try {
    return await ctx.client.readContract({ address: token, abi: SUPPLY_ABI, functionName: 'totalSupply' })
  } catch {
    return undefined
  }
}

/** A token's symbol and decimals, each if it answers them (an NFT has no decimals). */
export async function tokenLabel(ctx: Ctx, token: Address): Promise<TokenInfo> {
  const [symbol, decimals] = await Promise.all([
    ctx.client.readContract({ address: token, abi: ERC20_ABI, functionName: 'symbol' }).catch(() => undefined),
    ctx.client.readContract({ address: token, abi: ERC20_ABI, functionName: 'decimals' }).catch(() => undefined),
  ])
  const printable = typeof symbol === 'string' && /^[\x20-\x7e]{1,16}$/.test(symbol) ? symbol : undefined
  return { symbol: printable, decimals: decimals === undefined ? undefined : Number(decimals) }
}

/** What the Safe held of a holding before the run, at the latest block; null if it doesn't answer. */
export async function balanceBefore(ctx: Ctx, safe: Address, a: Asset): Promise<bigint | null> {
  try {
    if (a.kind === 'eth') return await ctx.client.getBalance({ address: safe })
    if (a.kind === 'erc1155') return await ctx.client.readContract({ address: a.token, abi: NFT_ABI, functionName: 'balanceOf', args: [safe, a.id] })
    return await ctx.client.readContract({ address: a.token, abi: ERC20_ABI, functionName: 'balanceOf', args: [safe] })
  } catch {
    return null
  }
}

export interface Estimate {
  simulation: Simulation
  /** the RPC's host, which ran it */
  host: string
  /** each token's symbol and decimals, by its address in lower case */
  tokens: Record<string, TokenInfo>
  /** what the Safe holds now of the tokens of the allowances the calls set, by address in lower case,
   * where it answered (#89, moreThanHeld) */
  held: Record<string, bigint>
  /** per holding with a net outflow: its share of what the Safe held; `refund`, the most of the gas
   * refund counted in it, `feeOnly`, the refund alone (netOutflows) */
  outflows: { key: string; asset: Asset; amount: bigint; refund?: bigint; feeOnly?: true; share: { percent: number; large: boolean } | null }[]
}

/** The simulation with what the screen needs to show it: the tokens' labels, and each net
 * outflow's share of the Safe's balance before, the gas refund at its most counted in the asset
 * it is paid in (on its own where nothing else of it leaves). */
export async function estimate(ctx: Ctx, safe: Address, tx: SafeTx): Promise<Estimate> {
  const simulation = await simulate(ctx, safe, tx)
  const host = hostOf(ctx.rpcUrl)
  // the tokens of the allowances its calls set: the box lists those whenever the call doesn't fail
  const approvals = approvalsIn(tx)
  const allowed = approvals.flatMap((a) => (a.kind === 'all' ? [lower(a.collection)] : [lower(a.token)]))
  // of a token an amount is allowed of: its totalSupply() and what the Safe holds of it now (#89)
  const amounts = [...new Set(approvals.flatMap((a) => (a.kind === 'all' ? [] : [lower(a.token)])))]
  const held: Record<string, bigint> = {}
  const allowanceReads = (tokens: Record<string, TokenInfo>) =>
    Promise.all(
      amounts.map(async (t) => {
        const [supply, h] = await Promise.all([tokenSupply(ctx, getAddress(t)), balanceBefore(ctx, safe, { kind: 'erc20', token: getAddress(t) })])
        if (supply !== undefined) tokens[t] = { ...tokens[t], supply }
        if (h !== null) held[t] = h
      }),
    )
  if (simulation.kind !== 'ran' || !simulation.success) {
    const tokens: Record<string, TokenInfo> = {}
    if (simulation.kind !== 'ran') {
      await Promise.all([...new Set(allowed)].map(async (t) => (tokens[t] = await tokenLabel(ctx, getAddress(t)))))
      await allowanceReads(tokens)
    }
    return { simulation, host, tokens, held, outflows: [] }
  }
  const tokens: Record<string, TokenInfo> = {}
  const refund = refundOf(tx)
  // the refund's token is named too: its warning may stand alone, with no move of it
  const addrs = [...new Set([...simulation.moves, ...(refund ? [refund] : [])].flatMap((m) => (m.asset.kind === 'eth' ? [] : [lower(m.asset.token)])).concat(allowed))]
  await Promise.all(addrs.map(async (t) => (tokens[t] = await tokenLabel(ctx, getAddress(t)))))
  await allowanceReads(tokens)
  const outflows = await Promise.all(
    [...netOutflows(simulation.moves, refund)].map(async ([key, { asset, amount, refund, feeOnly }]) => ({
      key,
      asset,
      amount,
      ...(refund ? { refund } : {}),
      ...(feeOnly ? { feeOnly } : {}),
      share: outflowShare(amount, await balanceBefore(ctx, safe, asset), !!refund),
    })),
  )
  return { simulation, host, tokens, held, outflows }
}

/** The allowances a transaction's own calls set (lib/approvals.ts, approvalOf): the call itself, or
 * each call of a MultiSend batch. Read from the calls, not from the run: the box lists them beside
 * what moves (#80). */
export function approvalsIn(tx: SafeTx): Approval[] {
  const calls = batchCalls(tx) ?? (tx.operation === 0 ? [tx] : [])
  return calls.flatMap((c) => {
    const a = approvalOf(c)
    return a ? [a] : []
  })
}

/** An RPC's host, as the screens name it: never its path, which may hold a key. */
export function hostOf(rpcUrl: string): string {
  try {
    return new URL(rpcUrl).host
  } catch {
    return 'the RPC'
  }
}

/** Where the estimate stands, as the panel's data-state says it: running, thrown (`error`), run
 * (`ran`, or `fails` where the call fails), only checked, not run, or not needed (`used`). */
/** Where the panel's estimate stands (its data-state): running, the estimate threw, or the
 * simulation's kind, a failing run as 'fails'. */
export type EstimateState = 'running' | 'error' | 'ran' | 'fails' | 'not-run' | 'checked' | 'used'

/** Whether there is no estimate to show before signing: the signing button says it signs without
 * one. A failing call has one (it moves nothing); a used nonce needs none. */
export const withoutEstimate = (s: EstimateState): boolean => s === 'error' || s === 'not-run' || s === 'checked'

/** The ERC-20 tokens an estimate saw move in or out: kept as tokens the Safe deals with
 * (lib/held-tokens.ts). */
export function tokensMoved(est: Estimate): Address[] {
  const s = est.simulation
  return s.kind === 'ran' ? s.moves.flatMap((m) => (m.asset.kind === 'erc20' ? [m.asset.token] : [])) : []
}

/** One stable key per transaction on a Safe: the screen runs it once per key (once per quote). */
export function txKey(chain: number, safe: Address, tx: SafeTx): string {
  return [chain, lower(safe), lower(tx.to), tx.value, lower(tx.data), tx.operation, tx.safeTxGas, tx.baseGas, tx.gasPrice, lower(tx.gasToken), lower(tx.refundReceiver), tx.nonce].join(' ')
}
