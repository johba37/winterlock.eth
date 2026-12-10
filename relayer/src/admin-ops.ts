// The owners' admin operations, as signed (#28): POST /admin-operations keeps them, GET
// /admin-operations/{owner} serves an owner's list, with its first admin key once a setup or a
// hand-in named it (a device that becomes the owner's admin key needs it, #14; the app checks that
// the owner's address follows from it). The admin key signs at most one operation per
// number (#20); the phone and the admin key in a browser keep no list of their own, so the browser
// that asks picks the number. Two browsers of one owner don't share their lists: a browser hands each
// answer here as soon as it has it, and reads this list before it picks a number. That narrows
// the window to two pairings at nearly the same moment; it doesn't close it.
//
// Nothing is kept on trust. An operation is kept only once it would apply on the chain the request
// names: the owner's creation (unless it exists) and every operation from the chain's counter on, up
// to the new ones, are simulated in one call to Multicall3, as a setup is (setup.ts). So each one
// kept carries the owner's admin key's signature for its number. Operations the chain has applied
// are not kept: the chain holds them. Under a number this list holds, another operation is
// refused (409): the request that came first keeps it.

import { type Address, type Hex, encodeFunctionData, getAddress, isAddressEqual, size, slice, zeroAddress } from 'viem'
import { COUNTER_WORD, DEPLOYER, MULTICALL3, MULTICALL3_ABI, SELECTOR, createOwnerData, isAdminOwnerCode, low24, ownerAddress } from './admin-owner.ts'
import { explain, nodeFailed, pinned, revertReason } from './chain.ts'
import { Refused } from './errors.ts'
import * as p from './parse.ts'
import { type Relayer, chainOf } from './relayer.ts'
import type { AdminOpRecord } from './store.ts'

/** Operations in one request, and how far past the chain's counter a list may run. */
export const MAX_OPS_PER_REQUEST = 8
export const MAX_AHEAD = 16

/** An operation without its signatures: setSlot's slot, verifier and key, or update's verifier, key
 * and reset (core/src/admin_owner.rs, set_slot_call and update_call). Two calls with the same
 * content are the same operation, whatever their signatures' bytes. */
export const opContent = (call: Hex): Hex => slice(call, 0, 4 + 3 * 32).toLowerCase() as Hex

/** An operation's call, checked for its shape: setSlot or update, with its three words. */
export function opCall(x: unknown, name: string): Hex {
  const d = p.hex(x, name)
  const sel = size(d) >= 4 ? slice(d, 0, 4) : '0x'
  if (sel !== SELECTOR.setSlot && sel !== SELECTOR.update) throw new Refused(`${name} is neither setSlot nor update`)
  if (size(d) < 4 + 4 * 32) throw new Refused(`${name} is too short for an admin operation`)
  return d
}

/** An operation as the API shows it. */
export const opView = (o: AdminOpRecord) => ({ number: o.number, call: o.call, chainId: o.chain, createdAt: new Date(o.createdAt).toISOString() })

/** The owner's list (GET /admin-operations/{owner}), and its first admin key if known. */
export function adminOps(r: Relayer, owner: Address) {
  const firstAdmin = r.store.firstAdmin(owner)
  return { owner: getAddress(owner), ...(firstAdmin ? { firstAdmin } : {}), operations: r.store.adminOps(owner).map(opView) }
}

/** POST /admin-operations: { chainId, firstAdmin: { verifier, key }, operations: [{ number, call }] }.
 * Keeps those the chain hasn't applied, once they would apply; answers with the owner's list. */
export async function putAdminOps(r: Relayer, body: unknown, now = Date.now()) {
  const b = p.obj(body)
  const chain = chainOf(r, p.chainId(b.chainId))
  const fa = p.obj(b.firstAdmin, 'firstAdmin')
  const first = { verifier: p.address(fa.verifier, 'firstAdmin.verifier'), key: p.hex(fa.key, 'firstAdmin.key') }
  if (size(first.key) !== 32 || BigInt(first.key) === 0n || isAddressEqual(first.verifier, zeroAddress)) throw new Refused('firstAdmin must be a verifier and a 32-byte key')
  const owner = ownerAddress(first)

  if (!Array.isArray(b.operations) || b.operations.length === 0) throw new Refused('operations must be a list of { number, call }')
  if (b.operations.length > MAX_OPS_PER_REQUEST) throw new Refused(`at most ${MAX_OPS_PER_REQUEST} operations in a request`)
  const given = new Map<number, Hex>()
  for (const [i, x] of b.operations.entries()) {
    const o = p.obj(x, `operations[${i}]`)
    const n = o.number
    if (typeof n !== 'number' || !Number.isInteger(n) || n < 1 || n >= 2 ** 24) throw new Refused(`operations[${i}].number must be a whole number from 1`)
    if (given.has(n)) throw new Refused(`operation ${n} is given twice`)
    given.set(n, opCall(o.call, `operations[${i}].call`))
  }

  // the chain's counter, at one block
  const { view: client } = await pinned(chain.client)
  const code = await client.getCode({ address: owner })
  const exists = !!code && code !== '0x'
  if (exists && !isAdminOwnerCode(code)) throw new Refused(`${owner} holds other code than a member’s owner`)
  const counter = exists ? low24(BigInt((await client.getStorageAt({ address: owner, slot: COUNTER_WORD })) ?? 0)) : 0

  const conflicts = () => {
    const kept = new Map(r.store.adminOps(owner).map((o) => [o.number, o.call]))
    for (const [n, call] of given)
      if (n > counter && kept.has(n) && opContent(kept.get(n)!) !== opContent(call))
        throw new Refused(`operation ${n} of ${owner} is already another operation here: another browser was paired, or asked, as ${n} first`, 409)
    return kept
  }
  const kept = conflicts()
  const fresh = [...given.keys()].filter((n) => n > counter && !kept.has(n)).sort((a, b) => a - b)
  if (fresh.length) {
    const top = fresh.at(-1)!
    if (top - counter > MAX_AHEAD) throw new Refused(`operation ${top} is more than ${MAX_AHEAD} past the ${counter} that ${chain.config.name} has applied`)
    const calls: Hex[] = []
    for (let n = counter + 1; n <= top; n++) {
      const c = given.get(n) ?? kept.get(n)
      if (!c) throw new Refused(`operation ${n} is missing: ${chain.config.name} has applied ${counter}, so give the operations from ${counter + 1} on`)
      calls.push(c)
    }
    const data = encodeFunctionData({
      abi: MULTICALL3_ABI,
      functionName: 'aggregate3',
      args: [[...(exists ? [] : [{ target: DEPLOYER, allowFailure: false, callData: createOwnerData(first) }]), ...calls.map((callData) => ({ target: owner, allowFailure: false, callData }))]],
    })
    try {
      await client.estimateGas({ account: r.sender.address, to: MULTICALL3, data })
    } catch (e) {
      if (nodeFailed(e)) throw e
      throw new Refused(`operations ${counter + 1} to ${top} wouldn’t apply on ${chain.config.name}: ${explain(revertReason(e))}`)
    }
    // read again after the simulation: a request that came meanwhile may hold one of these numbers
    conflicts()
    for (const n of fresh) r.store.putAdminOp({ owner, number: n, call: given.get(n)!, chain: chain.config.id }, now)
  }
  r.store.putFirstAdmin(owner, first)
  return adminOps(r, owner)
}
