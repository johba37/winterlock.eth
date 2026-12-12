// The queue entries the member hid (#88), kept in this browser only, in the settings store: one
// list of SafeTx hashes per chain and Safe, the hash each entry is listed under. Hide is offered
// only on entries the app judged broken or forged (queue-view.ts's hideable), this refuses any
// other, and the queue hides a kept hash only while its entry is still one (splitHidden): a valid
// entry is never hidden.

import type { Address } from 'viem'
import { putSetting, setting } from './db'
import { type HideableEntry, hideable, listedHash } from './queue-view'

const key = (chain: number, safe: Address) => `queueHidden:${chain}:${safe.toLowerCase()}`

/** The listed hashes this browser hides on the Safe's queue, lower case. */
export async function hiddenHashes(db: IDBDatabase, chain: number, safe: Address): Promise<Set<string>> {
  return new Set(((await setting<string[] | null>(db, key(chain, safe))) ?? []).map((h) => h.toLowerCase()))
}

/** Hides an entry the app judged broken or forged; any other is refused, and nothing is kept. */
export async function hideEntry(db: IDBDatabase, chain: number, safe: Address, entry: HideableEntry): Promise<void> {
  if (!hideable(entry)) throw new Error('Only an entry that is broken or forged can be hidden.')
  const all = await hiddenHashes(db, chain, safe)
  all.add(listedHash(entry))
  await putSetting(db, key(chain, safe), [...all])
}

/** Shows an entry again. */
export async function unhideEntry(db: IDBDatabase, chain: number, safe: Address, hash: string): Promise<void> {
  const all = await hiddenHashes(db, chain, safe)
  if (!all.delete(hash.toLowerCase())) return
  await putSetting(db, key(chain, safe), [...all])
}
