// What the parts of the relayer share: its settings, its database, a client per chain, and the
// sending account.

import type { PublicClient } from 'viem'
import { type PrivateKeyAccount, privateKeyToAccount } from 'viem/accounts'
import { CallBudget, clientFor, officialSafes } from './chain.ts'
import type { ChainConfig, Config } from './config.ts'
import { Refused } from './errors.ts'
import { Store } from './store.ts'

export interface Chain {
  config: ChainConfig
  /** for requests */
  client: PublicClient
  /** for the senders: a client of their own, outside the requests' budget, on a second RPC URL
   * if the chain has one (sendRpcUrl), so that requests can't use up the senders' node or key */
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
    const given = clients?.get(id)
    // requests' node calls are counted against a budget; the senders' aren't
    const client = given ?? clientFor(c, new CallBudget(config.limits.chainCallsPerMinute, config.limits.chainCallsPerDay))
    const sendClient = given ?? clientFor({ ...c, rpcUrl: c.sendRpcUrl ?? c.rpcUrl })
    // the Safes served: Safe's official ones on this chain, unless the chain names its own
    chains.set(id, { config: { ...c, safes: c.safes ?? officialSafes(id) }, client, sendClient })
  }
  return { config, store: new Store(config.db, config.queueMaxBytes), chains, sender: privateKeyToAccount(config.senderKey) }
}

export function chainOf(r: Relayer, id: number): Chain {
  const c = r.chains.get(id)
  if (!c) throw new Refused(`this relayer doesn't serve chain ${id}; it serves ${[...r.chains.keys()].join(', ')}`)
  return c
}
