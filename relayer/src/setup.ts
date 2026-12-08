// POST /setup: the first setup of a member's owner on a chain, which the relayer pays for. One
// transaction to Multicall3 makes, all or nothing, the calls a member's browser can't pay for yet:
// the owner's creation through the deterministic deployment proxy (unless it exists), the admin
// operations the chain hasn't applied (each signed by the admin key), and the enrolment of the
// browser's key tree for the Safe (signed by the slot's key). Nothing in it needs the relayer's
// trust: anyone could send the same calls.
//
// Its gas becomes the Safe's debt, which the Safe's next transaction through the relayer pays with
// its refund (quote.ts). Against abuse: the Safe lists the owner and holds some ETH; one setup per
// owner and chain; a number of setups a day; and it must execute at the latest block.

import { type Address, type Hex, concat, encodeFunctionData, getAddress, isAddressEqual, keccak256, parseAbi, size, slice, toHex, zeroAddress } from 'viem'
import { DEPLOYER, MULTICALL3, SELECTOR, createOwnerData, enrollSafe, isAdminOwnerCode, ownerAddress } from './admin-owner.ts'
import { explain, pinned, readSafe, revertReason } from './chain.ts'
import { Refused } from './errors.ts'
import * as p from './parse.ts'
import { type Relayer, chainOf } from './relayer.ts'
import type { SetupRecord } from './store.ts'

export const MULTICALL3_ABI = parseAbi(['struct Call3 { address target; bool allowFailure; bytes callData; }', 'function aggregate3(Call3[] calls) payable returns ((bool success, bytes returnData)[] returnData)'])

const DAY_MS = 24 * 3600 * 1000

/** The transaction's data: Multicall3's aggregate3 of the calls, none allowed to fail. */
export function setupData(owner: Address, create: Hex | null, operations: Hex[], enroll: Hex): Hex {
  const calls = [...(create ? [{ target: DEPLOYER, allowFailure: false, callData: create }] : []), ...operations.map((d) => ({ target: owner, allowFailure: false, callData: d })), { target: owner, allowFailure: false, callData: enroll }]
  return encodeFunctionData({ abi: MULTICALL3_ABI, functionName: 'aggregate3', args: [calls] })
}

export const setupId = (chain: number, data: Hex): Hex => keccak256(concat([toHex(chain, { size: 32 }), data]))

export async function setup(r: Relayer, body: unknown, now = Date.now()): Promise<SetupRecord> {
  const b = p.obj(body)
  const chain = chainOf(r, p.chainId(b.chainId))
  const { config: c } = chain
  const terms = r.config.setup
  if (terms.perDay <= 0) throw new Refused('this relayer pays for no setups')

  const safe = p.address(b.safe, 'safe')
  const fa = p.obj(b.firstAdmin, 'firstAdmin')
  const first = { verifier: p.address(fa.verifier, 'firstAdmin.verifier'), key: p.hex(fa.key, 'firstAdmin.key') }
  if (size(first.key) !== 32 || BigInt(first.key) === 0n || isAddressEqual(first.verifier, zeroAddress)) throw new Refused('firstAdmin must be a verifier and a 32-byte key')
  const owner = ownerAddress(first)

  if (!Array.isArray(b.operations)) throw new Refused('operations must be a list of the admin operations’ calls (none is a list too)')
  if (b.operations.length > terms.maxOperations) throw new Refused(`at most ${terms.maxOperations} admin operations in a setup`)
  const operations = b.operations.map((x, i) => p.hex(x, `operations[${i}]`))
  for (const [i, d] of operations.entries()) {
    const sel = size(d) >= 4 ? slice(d, 0, 4) : '0x'
    if (sel !== SELECTOR.setSlot && sel !== SELECTOR.update) throw new Refused(`operations[${i}] is neither setSlot nor update`)
  }
  const enroll = p.hex(b.enroll, 'enroll')
  const named = enrollSafe(enroll)
  if (!named) throw new Refused('enroll is not an enroll call')
  if (!isAddressEqual(named, safe)) throw new Refused(`the enroll call is for ${named}, not for the Safe ${safe}`)

  const known = r.store.setupOf(c.id, owner)
  if (known) {
    if (isAddressEqual(known.safe, safe)) return known
    throw new Refused(`this relayer has set up ${owner} on ${c.name} already, for ${known.safe}: it pays for one setup per owner and chain`)
  }
  if (r.store.setupsSince(now - DAY_MS) >= terms.perDay) throw new Refused('this relayer has paid for as many setups today as it does: try again tomorrow', 429)

  // every read sees one block
  const { view: client } = await pinned(chain.client)
  const s = await readSafe(client, safe)
  if (!s) throw new Refused(`${safe} is not a Safe on ${c.name}`)
  if (!s.owners.some((o) => isAddressEqual(o.address, owner))) throw new Refused(`the Safe doesn’t list ${owner} as an owner yet: its owners add it first`)
  const balance = await client.getBalance({ address: safe })
  if (balance < terms.minSafeBalance) throw new Refused(`the Safe holds less than ${terms.minSafeBalance} wei in ETH: the relayer pays for setups of Safes that hold at least that`)

  const code = await client.getCode({ address: owner })
  const exists = !!code && code !== '0x'
  if (exists && !isAdminOwnerCode(code)) throw new Refused(`${owner} holds other code than a member’s owner`)

  const data = setupData(owner, exists ? null : createOwnerData(first), operations, enroll)
  let gas: bigint
  try {
    gas = await client.estimateGas({ account: r.sender.address, to: MULTICALL3, data })
  } catch (e) {
    throw new Refused(`it would fail: ${explain(revertReason(e))}`)
  }
  if (gas > terms.maxGas) throw new Refused(`it takes ${gas} gas, more than the ${terms.maxGas} a setup may`)

  const id = setupId(c.id, data)
  const again = r.store.getSetup(id)
  if (again && again.status !== 'refused') return again
  return r.store.putSetup({ id, chain: c.id, owner: getAddress(owner), safe: s.address, data, gas }, now)
}

/** A setup as the API shows it. */
export function setupView(rec: SetupRecord) {
  return {
    id: rec.id,
    chainId: rec.chain,
    owner: rec.owner,
    safe: rec.safe,
    status: rec.status,
    reason: rec.reason || undefined,
    txHash: rec.txHashes.at(-1),
    gasCost: rec.gasCost?.toString(),
    paid: rec.paidBy ? true : rec.status === 'included' ? false : undefined,
    createdAt: new Date(rec.createdAt).toISOString(),
    updatedAt: new Date(rec.updatedAt).toISOString(),
  }
}
