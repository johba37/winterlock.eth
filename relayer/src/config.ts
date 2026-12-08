// The relayer's settings: the chains it serves, its terms, its sending key and its limits. From the
// environment (relayer.env.example names every variable); the tests build them directly.

import { type Address, type Hex, getAddress, isAddress, isHex } from 'viem'
import type { Pricing } from './terms.ts'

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
  /** How often the sender looks at the chain, in milliseconds */
  pollMs: number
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
}

export interface Config {
  host: string
  port: number
  /** the SQLite file; ':memory:' for tests */
  db: string
  /** the sending account's private key: it pays the gas, holds a little ETH and nothing else */
  senderKey: Hex
  /** the refund receiver: an ordinary account, since Safe v1.4.1 pays a refund in ETH with 2,300 gas */
  feeAccount: Address
  pricing: Pricing
  /** what the least payment must leave after the gas, in millionths of a dollar, for the relayer to send */
  keepUsd: bigint
  /** how long a transaction may wait before it is given up, in seconds */
  maxWaitSeconds: number
  /** whether X-Forwarded-For names the client (only behind a proxy of our own) */
  trustProxy: boolean
  limits: Limits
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
    pollMs: 6_000,
  },
]

export const DEFAULT_LIMITS: Limits = {
  quotesPerIp: 30,
  quotesPerSafe: 12,
  handInsPerIp: 12,
  handInsPerSafe: 6,
  readsPerIp: 240,
  waitingPerSafe: 4,
}

/** Dollars as millionths: "0.50" → 500000n. */
export function parseUsd(s: string): bigint {
  const m = /^(\d+)(?:\.(\d{1,6}))?$/.exec(s.trim())
  if (!m) throw new Error(`not an amount in dollars: ${s}`)
  return BigInt(m[1]) * 1_000_000n + BigInt((m[2] ?? '').padEnd(6, '0'))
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
    if (rpcUrl) chains.set(c.id, { ...c, rpcUrl })
  }
  if (!chains.size) throw new Error(`no chain: set RELAYER_RPC_<chain id> for one of ${KNOWN_CHAINS.map((c) => c.id).join(', ')}`)
  return {
    host: env.RELAYER_HOST ?? '127.0.0.1',
    port: Number(env.RELAYER_PORT ?? 8547),
    db: env.RELAYER_DB ?? 'data/relayer.sqlite',
    senderKey: senderKey as Hex,
    feeAccount: getAddress(feeAccount),
    pricing: {
      feeUsd: parseUsd(env.RELAYER_FEE_USD ?? '0.50'),
      gasFactorPercent: BigInt(env.RELAYER_GAS_FACTOR_PERCENT ?? 200),
    },
    keepUsd: parseUsd(env.RELAYER_KEEP_USD ?? env.RELAYER_FEE_USD ?? '0.50'),
    maxWaitSeconds: Number(env.RELAYER_MAX_WAIT_SECONDS ?? 7 * 24 * 3600),
    trustProxy: env.RELAYER_TRUST_PROXY === '1',
    limits: DEFAULT_LIMITS,
    chains,
  }
}
