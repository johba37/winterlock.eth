// The relayer's settings: the chains it serves, its terms, its sending key and its limits. From the
// environment (relayer.env.example names every variable); the tests build them directly.

import { type Address, type Hex, getAddress, isAddress, isHex } from 'viem'
import { type SafeCode, parseSafeCode } from './chain.ts'
import type { Pricing } from './terms.ts'

/**
 * What a chain's rules charge where they differ from the gas table's (Prague, refund-gas.ts):
 * - percent: the estimate as a whole, for execution that costs more;
 * - newSlot: a storage value from zero (a Safe's first nonce, the fee account's first USDC);
 * - newAccount: value sent to an empty account (the first ETH refund to an empty fee account).
 */
export interface GasRules {
  percent: bigint
  newSlot: bigint
  newAccount: bigint
}

/** Mainnet's rules (Prague, Osaka), as the table and forks of Sepolia on Osaka show them. */
export const MAINNET_RULES: GasRules = { percent: 100n, newSlot: 17_100n, newAccount: 25_000n }

/**
 * Sepolia's Glamsterdam as anvil 1.9 runs Amsterdam on a fork of Sepolia (test/fork.test.ts,
 * 2026-12-08): new state costs several times more; the rest up to 10% more. Sepolia itself agrees
 * on new state (a trial of the app's refunds there, 2026-12-08: a Safe's first nonce +97,908, a
 * refund to an account that didn't exist +183,588), and the relayer's own trial there
 * (test/sepolia.test.ts, 2026-12-08) used 85–90% of each quote's gas over eight transactions.
 */
export const SEPOLIA_RULES: GasRules = { percent: 108n, newSlot: 98_000n, newAccount: 184_000n }

export interface ChainConfig {
  id: number
  name: string
  rpcUrl: string
  /** USDC (6 decimals) on this chain */
  usdc: Address
  /** Chainlink's ETH/USD feed (8 decimals), or a fixed price on a local chain */
  ethUsd: { feed: Address; maxAgeSeconds: number } | { fixed: bigint }
  /** Safe v1.4.1's SimulateTxAccessor, which measures a transaction's inner call as the Safe does */
  simulator: Address
  gasRules: GasRules
  /** How often the sender looks at the chain, in milliseconds */
  pollMs: number
  /** a test network: only there are setups free and Safes given a first balance */
  testnet?: boolean
  /** setups at the relayer's cost for good: their gas never becomes the Safe's debt, and the Safe
   * needs no ETH for one (a test network) */
  freeSetups?: boolean
  /** a first balance for a member's Safe, with its first setup (a test network; grant.ts): `usdc` in
   * millionths, at most `perDay` a day */
  grant?: { usdc: bigint; perDay: number }
  /** the Safes served: Safe's official proxies and singletons of v1.3.0 to v1.5.0 unless given (a
   * local chain's own deployment) */
  safes?: SafeCode
  /** a second RPC URL for the sender alone, so that requests can't use up the sender's (unset: rpcUrl) */
  sendRpcUrl?: string
}

export interface Limits {
  /** requests per minute and client address, and per minute and Safe */
  quotesPerIp: number
  quotesPerSafe: number
  handInsPerIp: number
  handInsPerSafe: number
  readsPerIp: number
  /** transactions waiting per Safe */
  waitingPerSafe: number
  /** setups asked for per minute and client address */
  setupsPerIp: number
  /** admin operations handed in per minute and client address (each is simulated) */
  adminOpsPerIp: number
  /** POST /admin-operations/apply, apart from setups: a member's browser asks again while a setup is on its way */
  appliesPerIp: number
  /** the queue (queue.ts): proposals and confirmations per minute and client address, and per
   * minute and Safe (each is checked on chain) */
  queueWritesPerIp: number
  queueWritesPerSafe: number
  /** transactions a Safe's queue holds at one nonce, cancels apart; of them, proposals of one
   * owner; and cancels (to the Safe itself, nothing sent, no data, a call) of one owner, which
   * don't count toward the others, so that a nonce full of one owner's proposals can still be
   * rejected */
  queuePerNonce: number
  queuePerOwnerPerNonce: number
  queueCancelsPerOwnerPerNonce: number
  /** how far past the Safe's nonce the queue takes a transaction: with `queuePerNonce` and the
   * cancels apart, at most 17 × (5 + owners) pending; the app's client reads them page by page */
  queueAhead: number
  /** a signature's size in bytes, in its standalone form */
  queueSignatureBytes: number
  /** signatures of one owner for one transaction (a Winterlock owner's devices sign apart) */
  queueSigsPerOwner: number
  /** a transaction's data in bytes */
  queueDataBytes: number
  /** days after a transaction's nonce was used before its data is let go, if this relayer didn't
   * see it executed; signatures are kept for good */
  queueKeepDataDays: number
  /** the bytes (data and signatures) of a Safe's pending transactions in the queue; and of a Safe
   * the relayer hasn't served yet (no setup or transaction of it included) */
  queueBytesPerSafe: number
  queueBytesPerNewSafe: number
  /** the bytes the queue stores for a Safe a day (UTC), at any nonce: history too */
  queueBytesPerSafePerDay: number
  /** the share of a chain's queue file, in percent, that Safes the relayer hadn't served may fill:
   * nothing is dropped, so the rest stays for the Safes it serves */
  queueNewSafesPercent: number
  /** requests per minute, all clients together, that name a Safe this relayer hasn't served yet
   * (quotes, hand-ins, queue writes): each is read from the chain, so many clients at once can't
   * use up the node. Safes it has served aren't counted. */
  unknownSafesPerMinute: number
  /** node calls per minute and per day that requests may cause, all together (chain.ts,
   * CallBudget): counted where they happen, so a request that never reaches the chain costs
   * nothing. Past it: 503. The senders' calls are apart. RELAYER_CALLS_PER_MINUTE and
   * RELAYER_CALLS_PER_DAY set them for the node's plan; 0 is no limit (the day's, by default). */
  chainCallsPerMinute: number
  chainCallsPerDay: number
}

/**
 * The first setup of a member's owner on a chain, which the relayer pays for (setup.ts): the
 * owner's creation, its admin operations and the enrolment of a device's key tree for a Safe, in one
 * transaction. Its gas is added to the Safe's next transaction through the relayer.
 */
export interface SetupTerms {
  /** setups a day on all chains; 0 turns them off */
  perDay: number
  /** setups a day for one Safe, so that one Safe can't take the day's */
  perSafePerDay: number
  /** a device's tree for a Safe is renewed at the relayer's cost when fewer nonces than this are left */
  renewWithin: number
  /** what the Safe must hold in ETH, in wei */
  minSafeBalance: bigint
  /** the most gas one setup may take */
  maxGas: bigint
  /** the most admin operations before the enrolment */
  maxOperations: number
}

export interface Config {
  host: string
  port: number
  /** where clients reach the relayer (https://…), for the queue's links to its next pages; unset:
   * from the request's Host header */
  publicUrl?: string
  /** the SQLite file; ':memory:' for tests. The queue's is next to it (store.ts, queuePath). */
  db: string
  /** the most the queue's file holds, in bytes (store.ts, QUEUE_MAX_BYTES unless set) */
  queueMaxBytes?: number
  /** the sending account's private key: it pays the gas, holds a little ETH and nothing else */
  senderKey: Hex
  /** the refund receiver: an ordinary account, since Safe v1.4.1 pays a refund in ETH with 2,300 gas */
  feeAccount: Address
  pricing: Pricing
  /** what the least payment must leave after the gas, in millionths of a dollar, for the relayer to send */
  keepUsd: bigint
  /** how long the relayer keeps trying to send a waiting transaction, in seconds; stopping cancels
   * nothing: only another transaction at its nonce does */
  maxWaitSeconds: number
  /** whether X-Forwarded-For names the client (only behind a proxy of our own) */
  trustProxy: boolean
  limits: Limits
  setup: SetupTerms
  chains: Map<number, ChainConfig>
}

/** Safe v1.4.1's SimulateTxAccessor at its canonical address (safe-deployments). */
export const SIMULATOR_141: Address = '0x3d4BA2E0884aa488718476ca2FB8Efc291A46199'

/** The chains the relayer knows; one serves only if its RPC URL is set. */
export const KNOWN_CHAINS: Omit<ChainConfig, 'rpcUrl'>[] = [
  {
    id: 11155111,
    name: 'Sepolia',
    // Circle's USDC on Sepolia (faucet.circle.com)
    usdc: '0x1c7D4B196Cb0C7B01d743Fbc6116a902379C7238',
    // Chainlink's ETH/USD on Sepolia (its last answer was 53 minutes old when read on 2026-12-08)
    ethUsd: { feed: '0x694AA1769357215DE4FAC081bf1f309aDC325306', maxAgeSeconds: 3 * 3600 },
    simulator: SIMULATOR_141,
    gasRules: SEPOLIA_RULES,
    pollMs: 6_000,
    testnet: true,
  },
]

export const DEFAULT_LIMITS: Limits = {
  quotesPerIp: 30,
  quotesPerSafe: 12,
  handInsPerIp: 12,
  handInsPerSafe: 6,
  readsPerIp: 240,
  waitingPerSafe: 4,
  setupsPerIp: 6,
  adminOpsPerIp: 12,
  appliesPerIp: 12,
  queueWritesPerIp: 30,
  queueWritesPerSafe: 30,
  queuePerNonce: 5,
  queuePerOwnerPerNonce: 2,
  queueCancelsPerOwnerPerNonce: 1,
  queueAhead: 16,
  queueSignatureBytes: 8_192,
  queueSigsPerOwner: 4,
  queueDataBytes: 65_536,
  queueKeepDataDays: 30,
  queueBytesPerSafe: 1_048_576,
  queueBytesPerNewSafe: 65_536,
  queueBytesPerSafePerDay: 4_194_304,
  queueNewSafesPercent: 25,
  unknownSafesPerMinute: 300,
  chainCallsPerMinute: 2_000,
  chainCallsPerDay: 0,
}

/** A whole number from the environment, or `fallback` if unset or empty. */
function wholeFrom(env: NodeJS.ProcessEnv, name: string, fallback: number): number {
  const v = env[name]
  if (v === undefined || v.trim() === '') return fallback
  const n = Number(v)
  if (!Number.isSafeInteger(n) || n < 0) throw new Error(`${name} must be a whole number, 0 or more`)
  return n
}

export const DEFAULT_SETUP: SetupTerms = { perDay: 20, perSafePerDay: 3, renewWithin: 32, minSafeBalance: 10n ** 15n, maxGas: 3_000_000n, maxOperations: 4 }

/** Dollars as millionths: "0.50" → 500000n. */
export function parseUsd(s: string): bigint {
  const m = /^(\d+)(?:\.(\d{1,6}))?$/.exec(s.trim())
  if (!m) throw new Error(`not an amount in dollars: ${s}`)
  return BigInt(m[1]) * 1_000_000n + BigInt((m[2] ?? '').padEnd(6, '0'))
}

function queueMaxBytes(v: string | undefined): number | undefined {
  if (!v) return undefined
  const n = Number(v)
  if (!Number.isSafeInteger(n) || n < 1_048_576) throw new Error('RELAYER_QUEUE_MAX_BYTES must be a whole number of bytes, at least 1048576')
  return n
}

function need(env: NodeJS.ProcessEnv, name: string): string {
  const v = env[name]
  if (!v) throw new Error(`${name} is not set (see relayer.env.example)`)
  return v
}

export function configFromEnv(env: NodeJS.ProcessEnv = process.env): Config {
  const senderKey = need(env, 'RELAYER_SENDER_KEY')
  if (!isHex(senderKey) || senderKey.length !== 66) throw new Error('RELAYER_SENDER_KEY must be 32 bytes in hex')
  const feeAccount = need(env, 'RELAYER_FEE_ACCOUNT')
  if (!isAddress(feeAccount)) throw new Error('RELAYER_FEE_ACCOUNT must be an address')
  const chains = new Map<number, ChainConfig>()
  for (const c of KNOWN_CHAINS) {
    const rpcUrl = env[`RELAYER_RPC_${c.id}`]
    if (!rpcUrl) continue
    const freeSetups = env[`RELAYER_FREE_SETUPS_${c.id}`] === '1'
    const grantUsdc = env[`RELAYER_GRANT_USDC_${c.id}`]
    if ((freeSetups || grantUsdc) && !c.testnet) throw new Error(`${c.name} isn’t a test network: setups there aren’t free, and the relayer gives no first balance`)
    const grant = grantUsdc ? { usdc: parseUsd(grantUsdc), perDay: Number(env[`RELAYER_GRANTS_PER_DAY_${c.id}`] ?? 20) } : undefined
    if (grant && (grant.usdc <= 0n || !(grant.perDay > 0))) throw new Error(`RELAYER_GRANT_USDC_${c.id} and RELAYER_GRANTS_PER_DAY_${c.id} must be more than zero`)
    const sendRpcUrl = env[`RELAYER_SEND_RPC_${c.id}`] || undefined
    // a local test chain's own Safe release, in place of Safe's official ones
    const safesJson = env[`RELAYER_SAFES_${c.id}`]
    const safes = safesJson ? parseSafeCode(safesJson) : undefined
    chains.set(c.id, { ...c, rpcUrl, sendRpcUrl, freeSetups, grant, ...(safes ? { safes } : {}) })
  }
  if (!chains.size) throw new Error(`no chain: set RELAYER_RPC_<chain id> for one of ${KNOWN_CHAINS.map((c) => c.id).join(', ')}`)
  return {
    host: env.RELAYER_HOST ?? '127.0.0.1',
    port: Number(env.RELAYER_PORT ?? 8547),
    publicUrl: env.RELAYER_PUBLIC_URL || undefined,
    db: env.RELAYER_DB ?? 'data/relayer.sqlite',
    queueMaxBytes: queueMaxBytes(env.RELAYER_QUEUE_MAX_BYTES),
    senderKey: senderKey as Hex,
    feeAccount: getAddress(feeAccount),
    pricing: {
      feeUsd: parseUsd(env.RELAYER_FEE_USD ?? '0.50'),
      gasFactorPercent: BigInt(env.RELAYER_GAS_FACTOR_PERCENT ?? 200),
    },
    keepUsd: parseUsd(env.RELAYER_KEEP_USD ?? env.RELAYER_FEE_USD ?? '0.50'),
    maxWaitSeconds: Number(env.RELAYER_MAX_WAIT_SECONDS ?? 7 * 24 * 3600),
    trustProxy: env.RELAYER_TRUST_PROXY === '1',
    limits: {
      ...DEFAULT_LIMITS,
      chainCallsPerMinute: wholeFrom(env, 'RELAYER_CALLS_PER_MINUTE', DEFAULT_LIMITS.chainCallsPerMinute),
      chainCallsPerDay: wholeFrom(env, 'RELAYER_CALLS_PER_DAY', DEFAULT_LIMITS.chainCallsPerDay),
      queueBytesPerSafePerDay: wholeFrom(env, 'RELAYER_QUEUE_BYTES_PER_SAFE_PER_DAY', DEFAULT_LIMITS.queueBytesPerSafePerDay),
      queueKeepDataDays: wholeFrom(env, 'RELAYER_QUEUE_KEEP_DATA_DAYS', DEFAULT_LIMITS.queueKeepDataDays),
    },
    setup: {
      ...DEFAULT_SETUP,
      perDay: Number(env.RELAYER_SETUPS_PER_DAY ?? DEFAULT_SETUP.perDay),
      minSafeBalance: env.RELAYER_SETUP_MIN_SAFE_WEI ? BigInt(env.RELAYER_SETUP_MIN_SAFE_WEI) : DEFAULT_SETUP.minSafeBalance,
    },
    chains,
  }
}
