// What the parts of the relayer share: its settings, its database, a client per chain, and the
// sending account.

import type { PublicClient } from 'viem'
import { type PrivateKeyAccount, privateKeyToAccount } from 'viem/accounts'
import { clientFor, officialSafes } from './chain.ts'
import type { ChainConfig, Config } from './config.ts'
import { Refused } from './errors.ts'
import { Store } from './store.ts'

export interface Chain {
  config: ChainConfig
  /** for requests */
  client: PublicClient
  /** for the senders: the same node unless the chain has a second RPC URL (sendRpcUrl), which
   * requests can't use up */
  sendClient: PublicClient
}

export interface Relayer {
  config: Config
  store: Store
  chains: Map<number, Chain>
  sender: PrivateKeyAccount
}

export function relayer(config: Config, clients?: Map<number, PublicClient>): Relayer {
  const chains = new Map<number, Chain>()
  for (const [id, c] of config.chains) {
    const client = clients?.get(id) ?? clientFor(c)
    // the Safes served: Safe's official ones on this chain, unless the chain names its own
    const config = { ...c, safes: c.safes ?? officialSafes(id) }
    chains.set(id, { config, client, sendClient: c.sendRpcUrl && !clients?.get(id) ? clientFor({ ...c, rpcUrl: c.sendRpcUrl }) : client })
  }
  return { config, store: new Store(config.db, config.queueMaxBytes), chains, sender: privateKeyToAccount(config.senderKey) }
}

export function chainOf(r: Relayer, id: number): Chain {
  const c = r.chains.get(id)
  if (!c) throw new Refused(`this relayer doesn't serve chain ${id}; it serves ${[...r.chains.keys()].join(', ')}`)
  return c
}
