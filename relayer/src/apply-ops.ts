// POST /admin-operations/apply: { chainId, owner }. Sends, at once and at the relayer's cost, the
// owner's admin operations that the chain hasn't applied, from the owner's list (admin-ops.ts):
// those numbered on from the chain's counter, in order, up to `maxOperations`. Without it an
// operation reaches a chain only with the owner's next setup there (setup.ts), which may never come;
// an emptied slot stops its key only once each chain has applied the operation (#39).
//
// One transaction to Multicall3 of the owner's operations, each signed by its admin key: nothing in
// it needs the relayer's trust. It is kept and sent as a setup without a Safe (the setups table,
// `safe` zero), and its gas becomes the owner's debt: the next transaction through the relayer of
// any Safe the owner is in pays it back with its refund (quote.ts, handin.ts). Against abuse: the
// owner exists on the chain and the relayer has set it up in a Safe there (a Safe that can pay it
// back); one at a time for an owner, whether a setup or this; the setups' daily limit, and for one
// owner as many a day as for one Safe; and it must execute at the latest block.

import { type Address, type Hex, encodeFunctionData, zeroAddress } from 'viem'
import { COUNTER_WORD, MULTICALL3, MULTICALL3_ABI, isAdminOwnerCode, low24 } from './admin-owner.ts'
import { explain, nodeFailed, pinned, revertReason } from './chain.ts'
import { Refused } from './errors.ts'
import * as p from './parse.ts'
import { type Relayer, chainOf } from './relayer.ts'
import { setupId } from './setup.ts'
import type { SetupRecord } from './store.ts'

const DAY_MS = 24 * 3600 * 1000

/** The transaction's data: Multicall3's aggregate3 of the operations, none allowed to fail. */
export function applyData(owner: Address, operations: Hex[]): Hex {
  return encodeFunctionData({ abi: MULTICALL3_ABI, functionName: 'aggregate3', args: [operations.map((callData) => ({ target: owner, allowFailure: false, callData }))] })
}

export async function applyOps(r: Relayer, body: unknown, now = Date.now()): Promise<SetupRecord> {
  const b = p.obj(body)
  const chain = chainOf(r, p.chainId(b.chainId))
  const { config: c } = chain
  const terms = r.config.setup
  if (terms.perDay <= 0) throw new Refused('this relayer pays for no setups')
  const owner = p.address(b.owner, 'owner')

  // every read sees one block
  const { view: client } = await pinned(chain.client)
  const code = await client.getCode({ address: owner })
  if (!code || code === '0x') throw new Refused(`${owner} isn’t on ${c.name} yet: its operations go there with its first setup`)
  if (!isAdminOwnerCode(code)) throw new Refused(`${owner} holds other code than a member’s owner`)
  const counter = low24(BigInt((await client.getStorageAt({ address: owner, slot: COUNTER_WORD })) ?? 0))

  const kept = new Map(r.store.adminOps(owner).map((o) => [o.number, o.call]))
  const operations: Hex[] = []
  for (let n = counter + 1; kept.has(n) && operations.length < terms.maxOperations; n++) operations.push(kept.get(n)!)
  if (!operations.length) throw new Refused(`${c.name} has applied every operation of ${owner} that this relayer holds (${counter}): hand new ones in first (POST /admin-operations)`)
  const data = applyData(owner, operations)

  // the same operations asked for again (a retry): their record
  const going = r.store.setupsOfOwnerInFlight(c.id, owner)
  const same = going.find((x) => x.data.toLowerCase() === data.toLowerCase())
  if (same) return same
  if (going.length) throw new Refused('a setup for this owner is on its way here: wait until it is included', 409)
  if (!r.store.ownerSetUpInSafe(c.id, owner)) throw new Refused(`this relayer hasn’t set ${owner} up in a Safe on ${c.name}: it sends operations for owners whose Safe pays them back`)
  if (r.store.setupsSince(now - DAY_MS) >= terms.perDay) throw new Refused('this relayer has paid for as many setups today as it does: try again tomorrow', 429)
  if (r.store.opsSentForOwnerSince(c.id, owner, now - DAY_MS) >= terms.perSafePerDay)
    throw new Refused(`this relayer sends an owner’s operations ${terms.perSafePerDay} times a day: try again tomorrow`, 429)

  let gas: bigint
  try {
    gas = await client.estimateGas({ account: r.sender.address, to: MULTICALL3, data })
  } catch (e) {
    if (nodeFailed(e)) throw e
    throw new Refused(`operations ${counter + 1} to ${counter + operations.length} wouldn’t apply on ${c.name}: ${explain(revertReason(e))}`)
  }
  if (gas > terms.maxGas) throw new Refused(`it takes ${gas} gas, more than the ${terms.maxGas} a setup may`)

  const id = setupId(c.id, data)
  const again = r.store.getSetup(id)
  if (again && again.status !== 'refused') return again
  return r.store.putSetup({ id, chain: c.id, owner, safe: zeroAddress, data, gas, free: !!c.freeSetups }, now)
}
