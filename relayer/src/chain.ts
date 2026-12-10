// What the relayer reads from a chain: a Safe and its owners, the inner call's gas as the Safe
// measures it, the gas price, the ETH price, and how execTransaction would run now.

import {
  type Address,
  BaseError,
  ContractFunctionRevertedError,
  concat,
  isAddress,
  pad,
  HttpRequestError,
  LimitExceededRpcError,
  ResourceUnavailableRpcError,
  TimeoutError,
  type Hex,
  type PublicClient,
  createPublicClient,
  custom,
  decodeErrorResult,
  decodeFunctionResult,
  encodeFunctionData,
  getAddress,
  hashTypedData,
  http,
  keccak256,
  parseAbi,
  toHex,
} from 'viem'
import { decodeSimulation, type SignerKind } from '../../app/src/lib/refund-gas.ts'
import { isAdminOwnerCode } from './admin-owner.ts'
import { ERC20_ABI, SAFE_ABI, type SafeTx, execCalldata } from '../../app/src/lib/safe.ts'
import { PROXY_CODE_HASHES, SINGLETONS } from '../../exposure/src/lib/known.ts'
import type { ChainConfig } from './config.ts'
import { Refused, Unavailable } from './errors.ts'

/** The reads whose block a pinned view fixes, and where their block parameter sits. */
const BLOCK_PARAM: { [method: string]: number } = { eth_call: 1, eth_estimateGas: 1, eth_getCode: 1, eth_getStorageAt: 2, eth_getBalance: 1, eth_getTransactionCount: 1 }

/** A node's answer when it hasn't a block yet (geth, Erigon, Nethermind, Reth). */
const UNKNOWN_BLOCK = /header not found|block not found|unknown block|could not be found|no such block/i

/**
 * A view of `client` in which every read of the latest state reads block `block`. A public RPC
 * answers from several nodes, one perhaps a block behind another: reads of one decision at
 * "latest" could mix two states (the Safe's nonce from one block, execTransaction simulated on
 * the block before, where the Safe still hashes the previous nonce: GS024 for good signatures).
 * A node that hasn't the block yet answers with an error, never with another block's state, and
 * the view asks again for a few seconds, until a node that has it answers.
 */
export function at(client: PublicClient, block: bigint, retryMs = 1_000, tries = 8): PublicClient {
  const tag = toHex(block)
  return createPublicClient({
    chain: client.chain,
    transport: custom({
      request: async ({ method, params }: { method: string; params?: unknown }) => {
        const i = BLOCK_PARAM[method]
        if (i === undefined || !Array.isArray(params)) return client.request({ method, params } as never)
        const p = [...params]
        if (p[i] === undefined || p[i] === 'latest') p[i] = tag
        for (let n = 1; ; n++) {
          try {
            return await client.request({ method, params: p } as never)
          } catch (e) {
            if (n >= tries || !UNKNOWN_BLOCK.test(e instanceof Error ? e.message : String(e))) throw e
            await new Promise((ok) => setTimeout(ok, retryMs))
          }
        }
      },
      // the client below retries its own transport; retrying here too would multiply the two
    }, { retryCount: 0 }),
  }) as PublicClient
}

/** A view pinned to the head the node reports. */
export async function pinned(client: PublicClient): Promise<{ view: PublicClient; block: bigint }> {
  const block = await client.getBlockNumber({ cacheTime: 0 })
  return { view: at(client, block), block }
}

/** The node calls a budget allows, per minute and per day, all requests together; past it, a call
 * is refused before it leaves (OverBudget), so that requests can't use up the node's key. */
export class CallBudget {
  private minute = { start: 0, n: 0 }
  private day = { start: 0, n: 0 }
  constructor(
    readonly perMinute: number,
    readonly perDay: number,
  ) {}

  /** 0: no limit for that span. */
  take(now = Date.now()) {
    if (now - this.minute.start >= 60_000) this.minute = { start: now, n: 0 }
    if (now - this.day.start >= 86_400_000) this.day = { start: now, n: 0 }
    if (this.perMinute > 0 && this.minute.n >= this.perMinute) throw new OverBudget('minute')
    if (this.perDay > 0 && this.day.n >= this.perDay) throw new OverBudget('day')
    this.minute.n++
    this.day.n++
  }
}

/** A node call refused by the requests' CallBudget. */
export class OverBudget extends Error {
  constructor(readonly per: 'minute' | 'day') {
    super(`the relayer used its node calls for this ${per}`)
  }
}

/** A client for the chain; with a budget, each call (each HTTP request to the node) is counted. */
export function clientFor(c: ChainConfig, budget?: CallBudget): PublicClient {
  return createPublicClient({
    transport: http(c.rpcUrl, {
      timeout: 20_000,
      retryCount: 2,
      ...(budget ? { onFetchRequest: () => budget.take() } : {}),
    }),
  }) as PublicClient
}

/** Whether `e` comes from the requests' CallBudget. */
export const overBudget = (e: unknown) => e instanceof OverBudget || (e instanceof BaseError && !!e.walk((x) => x instanceof OverBudget))

const SAFE_EXTRA_ABI = parseAbi([
  'function checkSignatures(bytes32 dataHash, bytes data, bytes signatures) view',
  'function checkSignatures(address executor, bytes32 dataHash, bytes signatures) view',
  'function checkNSignatures(bytes32 dataHash, bytes data, bytes signatures, uint256 requiredSignatures) view',
  'function checkNSignatures(address executor, bytes32 dataHash, bytes signatures, uint256 requiredSignatures) view',
  'function encodeTransactionData(address to, uint256 value, bytes data, uint8 operation, uint256 safeTxGas, uint256 baseGas, uint256 gasPrice, address gasToken, address refundReceiver, uint256 _nonce) view returns (bytes)',
  'function simulateAndRevert(address targetContract, bytes calldataPayload)',
])
const SIMULATE_ABI = parseAbi(['function simulate(address to, uint256 value, bytes data, uint8 operation) returns (uint256 estimate, bool success, bytes returnData)'])
const FEED_ABI = parseAbi(['function latestRoundData() view returns (uint80 roundId, int256 answer, uint256 startedAt, uint256 updatedAt, uint80 answeredInRound)'])

/** The Safes the relayer serves: a proxy whose runtime code has one of these hashes (keccak256),
 * whose slot 0 holds one of these singletons. */
export interface SafeCode {
  singletons: readonly { address: Address; version: string; l2: boolean }[]
  proxies: Readonly<{ [codeHash: string]: string }>
}

const SERVED = /^1\.[345]\./
/**
 * Safe's official proxies of every version and its singletons of v1.3.0 to v1.5.0 on `chain`
 * (exposure/src/lib/known.ts, from safe-global/safe-deployments; on a chain that list doesn't
 * cover, the singletons' canonical addresses). Every proxy, since a Safe created with an old one
 * and moved to a newer singleton keeps its old proxy for good, and every proxy only passes calls
 * to its slot 0: the version rule is the singleton's.
 */
export function officialSafes(chain?: number): SafeCode {
  const served = SINGLETONS.filter((x) => SERVED.test(x.version))
  const here = chain === undefined ? [] : served.filter((x) => x.chains.includes(chain))
  return {
    singletons: (here.length ? here : served).map(({ address, version, l2 }) => ({ address, version, l2 })),
    proxies: { ...PROXY_CODE_HASHES },
  }
}
export const OFFICIAL_SAFES: SafeCode = officialSafes()

/**
 * The SafeCode of a chain's own Safe release (a local test chain): its singleton, and the runtime
 * code of the proxies its factory creates, as an eth_call that creates one returns it. Nothing is
 * written to the chain.
 */
export async function releaseCode(client: PublicClient, factory: Address, singleton: Address, version = '1.4.1', l2 = true): Promise<SafeCode> {
  const creation = await client.readContract({ address: factory, abi: parseAbi(['function proxyCreationCode() pure returns (bytes)']), functionName: 'proxyCreationCode' })
  const { data: runtime } = await client.call({ data: concat([creation, pad(singleton)]) })
  if (!runtime || runtime === '0x') throw new Error('the factory’s proxy code created nothing')
  return { singletons: [{ address: getAddress(singleton), version, l2 }], proxies: { [keccak256(runtime)]: version } }
}

/** A SafeCode from JSON (RELAYER_SAFES_<chain id>), checked. */
export function parseSafeCode(json: string): SafeCode {
  const v = JSON.parse(json) as SafeCode
  const ok =
    Array.isArray(v?.singletons) &&
    v.singletons.every((x) => isAddress(x?.address) && typeof x.version === 'string' && typeof x.l2 === 'boolean') &&
    typeof v.proxies === 'object' &&
    Object.entries(v.proxies).every(([h, ver]) => /^0x[0-9a-f]{64}$/.test(h) && typeof ver === 'string')
  if (!ok) throw new Error('not a Safe code list: {"singletons":[{"address","version","l2"}],"proxies":{"0x<code hash>":"<version>"}}')
  return { singletons: v.singletons.map((x) => ({ ...x, address: getAddress(x.address) })), proxies: v.proxies }
}

/** The most owners of a Safe the relayer serves: it reads each owner's code. */
export const MAX_OWNERS = 32
/** Gas for reading a Safe's nonce, threshold or owners: far above what 32 owners take. */
const READ_GAS = 1_000_000n

/** A Safe's nonce now, read with READ_GAS (the queue's prune; the Safe passed readSafe once). */
export async function safeNonce(client: PublicClient, safe: Address): Promise<bigint> {
  const abi = parseAbi(['function nonce() view returns (uint256)'])
  return decodeFunctionResult({ abi, functionName: 'nonce', data: await view(client, safe, encodeFunctionData({ abi, functionName: 'nonce' }), READ_GAS) })
}

/** Safes read per chain, Safe and block (`safeAt`). */
const readsAt = new Map<string, Promise<SafeState | null>>()

/**
 * readSafe at `block` of `chain`, read once per block whatever comes in: quotes, hand-ins and
 * the queue share it. A refusal (too many owners) stays for the block; a failure of the node is
 * asked again.
 */
export function safeAt(chain: number, view: PublicClient, safe: Address, block: bigint, code?: SafeCode): Promise<SafeState | null> {
  const key = `${chain}:${getAddress(safe)}:${block}`
  const hit = readsAt.get(key)
  if (hit) return hit
  if (readsAt.size >= 2_000) readsAt.clear()
  const read = readSafe(view, safe, code, chain, block)
  readsAt.set(key, read)
  read.catch((e) => {
    if (!(e instanceof Refused)) readsAt.delete(key)
  })
  return read
}

export interface Owner {
  address: Address
  kind: SignerKind
  /** a member's AdminOwner (admin-owner.ts) */
  ours: boolean
}

export interface SafeState {
  address: Address
  version: string
  nonce: bigint
  threshold: number
  owners: Owner[]
  l2: boolean
}

/**
 * A Safe's version, nonce, threshold and owners, and whether its singleton is SafeL2. Null if `safe`
 * isn't a Safe the relayer serves: a proxy with one of `code`'s runtime codes whose singleton is one
 * of `code`'s. Both are read and compared before anything else, so what the rest reads is Safe's
 * own code. Refuses a Safe of more than MAX_OWNERS owners before reading any owner.
 */
export async function readSafe(client: PublicClient, safe: Address, code: SafeCode = OFFICIAL_SAFES, chain?: number, block?: bigint): Promise<SafeState | null> {
  const [proxy, slot0] = await Promise.all([client.getCode({ address: safe }), client.getStorageAt({ address: safe, slot: '0x0' })])
  if (!proxy || proxy === '0x' || !code.proxies[keccak256(proxy)]) return null
  if (!slot0 || !/^0x0{24}[0-9a-fA-F]{40}$/.test(slot0)) return null
  const at = `0x${slot0.slice(-40)}`.toLowerCase()
  const singleton = code.singletons.find((x) => x.address.toLowerCase() === at)
  if (!singleton) return null
  let nonce: bigint, threshold: bigint, owners: readonly Address[]
  // Safe's own code, with gas for a few owners: a Safe of thousands fails here, cheaply
  const READS = parseAbi(['function nonce() view returns (uint256)', 'function getThreshold() view returns (uint256)', 'function getOwners() view returns (address[])'])
  const call = (functionName: 'nonce' | 'getThreshold' | 'getOwners') => view(client, safe, encodeFunctionData({ abi: READS, functionName }), READ_GAS)
  try {
    const [n, t, o] = await Promise.all([call('nonce'), call('getThreshold'), call('getOwners')])
    nonce = decodeFunctionResult({ abi: READS, functionName: 'nonce', data: n })
    threshold = decodeFunctionResult({ abi: READS, functionName: 'getThreshold', data: t })
    owners = decodeFunctionResult({ abi: READS, functionName: 'getOwners', data: o })
  } catch (e) {
    if (nodeFailed(e)) throw e
    return null
  }
  if (owners.length > MAX_OWNERS) throw new Refused(`this relayer serves Safes of at most ${MAX_OWNERS} owners; this one has ${owners.length}`, 422)
  const kinds = await Promise.all(owners.map((o) => (chain === undefined ? ownerOf(client, o) : ownerCached(chain, client, o, block))))
  return { address: getAddress(safe), version: singleton.version, nonce, threshold: Number(threshold), owners: kinds, l2: singleton.l2 }
}

const SAFE_TX_TYPES = {
  SafeTx: [
    { name: 'to', type: 'address' },
    { name: 'value', type: 'uint256' },
    { name: 'data', type: 'bytes' },
    { name: 'operation', type: 'uint8' },
    { name: 'safeTxGas', type: 'uint256' },
    { name: 'baseGas', type: 'uint256' },
    { name: 'gasPrice', type: 'uint256' },
    { name: 'gasToken', type: 'address' },
    { name: 'refundReceiver', type: 'address' },
    { name: 'nonce', type: 'uint256' },
  ],
} as const

/** The SafeTx hash as Safe v1.3.0 to v1.5.0 computes it (EIP-712, domain chain id and Safe), here,
 * without asking the chain. */
export function localSafeTxHash(chainId: number, safe: Address, t: SafeTx): Hex {
  return hashTypedData({ domain: { chainId, verifyingContract: safe }, types: SAFE_TX_TYPES, primaryType: 'SafeTx', message: t })
}

/** Owners read per chain and address: an owner with code for five minutes (an owner's code rarely
 * changes, and a Safe of many owners would otherwise cost a call per owner per read); one without
 * for the block it was read at only, since a setup may put an owner there in the next. */
const owners = new Map<string, { at: number; block?: bigint; owner: Promise<Owner> }>()

function ownerCached(chain: number, client: PublicClient, address: Address, block?: bigint, now = Date.now()): Promise<Owner> {
  const key = `${chain}:${getAddress(address)}`
  const hit = owners.get(key)
  if (hit && now - hit.at < 300_000 && (hit.block === undefined || hit.block === block)) return hit.owner
  if (owners.size >= 10_000) owners.clear()
  const owner = ownerOf(client, address)
  const entry: { at: number; block?: bigint; owner: Promise<Owner> } = { at: now, owner }
  owners.set(key, entry)
  owner.then(
    (o) => {
      if (o.kind === 'eoa') entry.block = block ?? -1n
    },
    () => owners.delete(key),
  )
  return owner
}

async function ownerOf(client: PublicClient, address: Address): Promise<Owner> {
  const code = await client.getCode({ address })
  if (!code || code === '0x') return { address, kind: 'eoa', ours: false }
  // an owner contract that isn't ours is counted as an AdminOwner's (refund-gas.ts)
  const ours = isAdminOwnerCode(code)
  return { address, kind: ours ? 'admin' : 'contract', ours }
}

/** The inner call's gas as the Safe measures it, through the Safe's simulateAndRevert and Safe's
 * SimulateTxAccessor at the latest block, and whether it succeeds; null if the node didn't run it. */
export async function simulateInner(client: PublicClient, simulator: Address, safe: Address, tx: Pick<SafeTx, 'to' | 'value' | 'data' | 'operation'>): Promise<{ estimate: bigint; success: boolean } | null> {
  const payload = encodeFunctionData({ abi: SIMULATE_ABI, functionName: 'simulate', args: [tx.to, tx.value, tx.data, tx.operation] })
  const data = encodeFunctionData({ abi: SAFE_EXTRA_ABI, functionName: 'simulateAndRevert', args: [simulator, payload] })
  try {
    await client.call({ to: safe, data })
    return null
  } catch (e) {
    if (nodeFailed(e)) throw e
    const raw = revertData(e)
    return raw ? decodeSimulation(raw) : null
  }
}

/** The revert data in an eth_call's error, if the node sent it. */
export function revertData(e: unknown): Hex | undefined {
  if (!(e instanceof BaseError)) return undefined
  const found = e.walk((x) => typeof (x as { data?: unknown }).data === 'string' && /^0x[0-9a-fA-F]*$/.test((x as { data: string }).data))
  const d = (found as { data?: string } | null)?.data
  return d && d.length > 2 ? (d as Hex) : undefined
}

/** Why a call reverted, as briefly as the chain says it: Safe's GS codes, or the node's message. */
export function revertReason(e: unknown): string {
  const data = revertData(e)
  if (data) {
    try {
      const d = decodeErrorResult({ data, abi: parseAbi(['error Error(string)']) })
      return String(d.args[0])
    } catch {
      return `reverted with ${data.slice(0, 74)}`
    }
  }
  if (e instanceof ContractFunctionRevertedError && e.reason) return e.reason
  if (e instanceof BaseError) return e.shortMessage
  return String(e)
}

/** Safe's revert codes the relayer meets, in words (Safe's docs/error_codes.md). */
export const SAFE_ERRORS: Record<string, string> = {
  GS010: 'not enough gas to execute the Safe transaction',
  GS011: 'the Safe could not pay the refund in ETH',
  GS012: 'the Safe could not pay the refund in the token',
  GS013: 'the Safe transaction failed and has no gas price or safeTxGas',
  GS020: 'the signatures are too short for the threshold',
  GS021: 'a contract signature points outside the signatures',
  GS022: 'a contract signature points outside the signatures',
  GS023: 'a contract signature is longer than the signatures',
  GS024: 'an owner contract refused its signature',
  GS025: 'the hash is not approved by that owner',
  GS026: 'a signer is not an owner, or the signers are out of order',
}

export function explain(reason: string): string {
  const m = /GS0\d\d/.exec(reason)
  return m && SAFE_ERRORS[m[0]] ? `${m[0]}: ${SAFE_ERRORS[m[0]]}` : reason
}

/** Today's gas price for a transaction that wants in soon: the base fee of the latest block plus
 * the node's suggested tip; and the tip. */
export async function gasPrice(client: PublicClient): Promise<{ baseFee: bigint; tip: bigint; price: bigint }> {
  const [block, tip] = await Promise.all([client.getBlock({ blockTag: 'latest' }), client.estimateMaxPriorityFeePerGas().catch((e) => {
      if (nodeFailed(e)) throw e
      return 1_000_000n
    }),
  ])
  const baseFee = block.baseFeePerGas ?? 0n
  return { baseFee, tip, price: baseFee + tip }
}

/** ETH in dollars with 8 decimals, from the chain's feed (refused if stale) or a fixed price. */
export async function ethUsd(client: PublicClient, c: ChainConfig, now = Date.now()): Promise<bigint> {
  if ('fixed' in c.ethUsd) return c.ethUsd.fixed
  const { feed, maxAgeSeconds } = c.ethUsd
  let answer: bigint, updatedAt: bigint
  try {
    ;[, answer, , updatedAt] = await client.readContract({ address: feed, abi: FEED_ABI, functionName: 'latestRoundData' })
  } catch (e) {
    throw new Unavailable(`the ETH price feed didn't answer: ${revertReason(e)}`)
  }
  if (answer <= 0n) throw new Unavailable('the ETH price feed has no price')
  if (BigInt(Math.floor(now / 1000)) - updatedAt > BigInt(maxAgeSeconds)) throw new Unavailable('the ETH price feed is stale')
  return answer
}

export async function tokenBalance(client: PublicClient, token: Address, who: Address): Promise<bigint> {
  return client.readContract({ address: token, abi: ERC20_ABI, functionName: 'balanceOf', args: [who] })
}

export async function safeTxHash(client: PublicClient, safe: Address, t: SafeTx): Promise<Hex> {
  return client.readContract({
    address: safe,
    abi: SAFE_ABI,
    functionName: 'getTransactionHash',
    args: [t.to, t.value, t.data, t.operation, t.safeTxGas, t.baseGas, t.gasPrice, t.gasToken, t.refundReceiver, t.nonce],
  })
}

/** A view call with a gas limit (readContract takes none): its return data, or the node's revert. */
async function view(client: PublicClient, to: Address, data: Hex, gas: bigint, account?: Address): Promise<Hex> {
  const r = await client.call({ to, data, gas, ...(account ? { account } : {}) })
  return r.data ?? '0x'
}

/** Whether `e` is the node's failure (unreachable, slow, over its limits), not an answer from the
 * chain such as a revert: the relayer answers it 503, to be asked again. */
export function nodeFailed(e: unknown): boolean {
  if (e instanceof Unavailable || e instanceof OverBudget) return true
  if (!(e instanceof BaseError)) return false
  return !!e.walk((x) => x instanceof HttpRequestError || x instanceof TimeoutError || x instanceof LimitExceededRpcError || x instanceof ResourceUnavailableRpcError)
}

/** Safe's encodeTransactionData for v1.3.0 and v1.4.1: what their checks pass an owner contract. */
async function transactionData(client: PublicClient, s: SafeState, t: SafeTx): Promise<Hex> {
  const args = [t.to, t.value, t.data, t.operation, t.safeTxGas, t.baseGas, t.gasPrice, t.gasToken, t.refundReceiver, t.nonce] as const
  const out = await view(client, s.address, encodeFunctionData({ abi: SAFE_EXTRA_ABI, functionName: 'encodeTransactionData', args }), CHECK_GAS)
  return decodeFunctionResult({ abi: SAFE_EXTRA_ABI, functionName: 'encodeTransactionData', data: out })
}

/**
 * Checks the signatures of a transaction at a later nonce than the Safe's: Safe's own
 * checkSignatures for that nonce's hash, with at most a transaction's gas. Throws the Safe's reason.
 */
export async function checkSignatures(client: PublicClient, s: SafeState, t: SafeTx, hash: Hex, signatures: Hex, executor: Address): Promise<void> {
  if (s.version.startsWith('1.5')) {
    await view(client, s.address, encodeFunctionData({ abi: SAFE_EXTRA_ABI, functionName: 'checkSignatures', args: [executor, hash, signatures] }), MAX_TX_GAS)
    return
  }
  const data = await transactionData(client, s, t)
  await view(client, s.address, encodeFunctionData({ abi: SAFE_EXTRA_ABI, functionName: 'checkSignatures', args: [hash, data, signatures] }), MAX_TX_GAS)
}

/** Whether the Safe's version has the checks the queue uses (queue.ts): v1.3.0 to v1.5.0. */
export const queueable = (version: string) => /^1\.[345]\./.test(version)

/**
 * Checks one signature, standalone, as the Safe checks each at execution: Safe's own
 * checkNSignatures for one signature of `hash`, with CHECK_GAS. So its signer is an owner now; an
 * owner contract is asked through isValidSignature in the form the Safe's version uses; an approved
 * hash must be approved on chain. Throws the Safe's reason.
 */
export async function checkOne(client: PublicClient, s: SafeState, t: SafeTx, hash: Hex, signature: Hex, executor: Address): Promise<void> {
  if (s.version.startsWith('1.5')) {
    await view(client, s.address, encodeFunctionData({ abi: SAFE_EXTRA_ABI, functionName: 'checkNSignatures', args: [executor, hash, signature, 1n] }), CHECK_GAS, executor)
    return
  }
  const data = await transactionData(client, s, t)
  await view(client, s.address, encodeFunctionData({ abi: SAFE_EXTRA_ABI, functionName: 'checkNSignatures', args: [hash, data, signature, 1n] }), CHECK_GAS, executor)
}

/** The gas for one signature's check: an owner contract of the Safe may be anyone's, and burn what
 * it is given. Far above what Winterlock's owners use. */
export const CHECK_GAS = 2_000_000n

/** The most gas an execTransaction simulation may use (EIP-7825's cap for one transaction). */
export const MAX_TX_GAS = 16_777_216n

/**
 * execTransaction as `from` would send it now, at the latest block, at `price` wei per gas (so the
 * Safe's ETH refund is paid at gasPrice 1, as on chain); `from` is given ETH for the call only.
 * Returns whether the inner call succeeded, or throws the Safe's reason.
 */
export async function simulateExec(client: PublicClient, safe: Address, t: SafeTx, signatures: Hex, from: Address, price: bigint): Promise<boolean> {
  const data = execCalldata(t, signatures)
  const r = await client.call({
    account: from,
    to: safe,
    data,
    gas: MAX_TX_GAS,
    gasPrice: price > 0n ? price : 1n,
    stateOverride: [{ address: from, balance: 10n ** 24n }],
  })
  // execTransaction returns the inner call's success
  return !!r.data && BigInt(r.data) === 1n
}

/** execTransaction's gas as the node estimates it for `from` at `price`. */
export async function estimateExec(client: PublicClient, safe: Address, t: SafeTx, signatures: Hex, from: Address, price: bigint): Promise<bigint> {
  return client.estimateGas({
    account: from,
    to: safe,
    data: execCalldata(t, signatures),
    gasPrice: price > 0n ? price : 1n,
    stateOverride: [{ address: from, balance: 10n ** 24n }],
  })
}
