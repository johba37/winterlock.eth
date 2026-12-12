// CHAINS_ON may add testnets to Sepolia. A production build uses only the mainnets verified in
// contracts/production.json and selected by MAINNETS_ON (scripts/build-networks.ts).

export interface ChainConfig {
  id: number
  name: string
  enabled: boolean
  mainnet?: boolean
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
    id: 1,
    name: 'Ethereum',
    mainnet: true,
    enabled: false,
    defaultRpc: 'https://ethereum-rpc.publicnode.com',
    service: 'https://api.safe.global/tx-service/eth/api',
    safeApp: 'https://app.safe.global',
    explorer: 'https://etherscan.io',
    shortName: 'eth',
  },
  {
    id: 10,
    name: 'OP Mainnet',
    mainnet: true,
    enabled: false,
    defaultRpc: 'https://mainnet.optimism.io',
    service: 'https://api.safe.global/tx-service/oeth/api',
    safeApp: 'https://app.safe.global',
    explorer: 'https://optimistic.etherscan.io',
    shortName: 'oeth',
    l2: true,
  },
  {
    id: 42161,
    mainnet: true,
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

const testnets: readonly number[] = typeof __CHAINS_ON__ === 'undefined' ? [] : __CHAINS_ON__
const mainnets: readonly number[] = typeof __MAINNETS_ON__ === 'undefined' ? [] : __MAINNETS_ON__

export const chainOn = (c: ChainConfig) => mainnets.length ? !!c.mainnet && mainnets.includes(c.id) : !c.mainnet && (c.enabled || testnets.includes(c.id))
export const enabledChains = () => CHAINS.filter(chainOn)
export const chainEnabled = (id: number) => CHAINS.some((c) => c.id === id && chainOn(c))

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
