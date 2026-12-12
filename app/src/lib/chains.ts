// The chains the app knows. Sepolia is on for development. Arbitrum Sepolia and OP Sepolia, the L2
// test networks (#64), are configured but off until the relayer serves them; Arbitrum One, where
// a first round would run, is off until the contracts are audited and deployed there. Before the
// app uses a chain it checks that the pinned owner v2 contracts have code there (deterministic
// deployment: the same addresses as on Sepolia).
//
// A build or a test run switches more chains on with CHAINS_ON, chain ids separated by commas, set
// when Vite builds or serves the app (vite.config.ts): `CHAINS_ON=421614,11155420 npm run dev`.
// Without it, the chains below are on as `enabled` says.

export interface ChainConfig {
  id: number
  name: string
  enabled: boolean
  /** Public endpoint, used unless the member sets their own in Settings. */
  defaultRpc: string
  /** Safe's Transaction Service, or null on a chain it doesn't serve: there the relayer's queue is
   * the only queue (queues.ts) and Find your Safes doesn't ask it (find-safes.ts). */
  service: string | null
  /** Safe's app, for adding an owner, or null on a chain it doesn't list. */
  safeApp: string | null
  explorer: string
  /** The prefix Safe's app uses in its URLs, such as sep:0x... */
  shortName: string
  /** An L2: the texts say that a Safe there is only as safe as that L2 (l2.ts). */
  l2?: boolean
}

export const CHAINS: ChainConfig[] = [
  {
    id: 11155111,
    name: 'Sepolia',
    enabled: true,
    defaultRpc: 'https://ethereum-sepolia-rpc.publicnode.com',
    service: 'https://api.safe.global/tx-service/sep/api',
    safeApp: 'https://app.safe.global',
    explorer: 'https://sepolia.etherscan.io',
    shortName: 'sep',
  },
  {
    // Safe's config service lists neither L2 test network (both answer 404, 2026-12-11), so there
    // is no Transaction Service and no Safe's app on them
    id: 421614,
    name: 'Arbitrum Sepolia',
    enabled: false,
    // the official endpoint: about 32 minutes of state, enough for the reads pinned to a block
    // (chain.ts); publicnode's keeps 120 blocks, about 37 seconds
    defaultRpc: 'https://sepolia-rollup.arbitrum.io/rpc',
    service: null,
    safeApp: null,
    explorer: 'https://sepolia.arbiscan.io',
    shortName: 'arb-sep',
    l2: true,
  },
  {
    id: 11155420,
    name: 'OP Sepolia',
    enabled: false,
    // the official endpoint: archive state, logs from block 1
    defaultRpc: 'https://sepolia.optimism.io',
    service: null,
    safeApp: null,
    explorer: 'https://sepolia-optimism.etherscan.io',
    shortName: 'opsep',
    l2: true,
  },
  {
    id: 42161,
    name: 'Arbitrum One',
    enabled: false,
    defaultRpc: 'https://arb1.arbitrum.io/rpc',
    service: 'https://api.safe.global/tx-service/arb1/api',
    safeApp: 'https://app.safe.global',
    explorer: 'https://arbiscan.io',
    shortName: 'arb1',
    l2: true,
  },
]

/** The chains CHAINS_ON switched on for this build or test run (vite.config.ts). */
const SWITCHED_ON: readonly number[] = typeof __CHAINS_ON__ === 'undefined' ? [] : __CHAINS_ON__

/** Whether the app uses the chain: on by default, or switched on for this build (CHAINS_ON). */
export const chainOn = (c: ChainConfig) => c.enabled || SWITCHED_ON.includes(c.id)

export const enabledChains = () => CHAINS.filter(chainOn)

export function chainById(id: number): ChainConfig {
  const c = CHAINS.find((x) => x.id === id)
  if (!c) throw new Error(`unknown chain ${id}`)
  return c
}

/** Safe's Transaction Service on the chain, or null where it runs none. */
export const serviceOf = (chainId: number): string | null => chainById(chainId).service

/** scheme://host only: an RPC URL may carry an API key in its path (rpc.py's safe_url). */
export function safeUrl(url: string): string {
  try {
    const u = new URL(url)
    return `${u.protocol}//${u.host}`
  } catch {
    return 'an invalid URL'
  }
}
