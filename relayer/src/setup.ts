// POST /setup: a device's key tree for a Safe, enrolled at the relayer's cost: the device's first
// tree for that Safe, or a new one when its tree is nearly used. One transaction to Multicall3
// makes, all or nothing, the calls a member's browser can't pay for:
// the Safe's creation through Safe's proxy factory, if it isn't deployed yet and the request gives
// its parameters (safe-create.ts); the owner's creation through the deterministic deployment proxy (unless it exists), the admin
// operations the chain hasn't applied (each signed by the admin key), and the enrolment of the
// browser's key tree for the Safe (signed by the slot's key). Nothing in it needs the relayer's
// trust: anyone could send the same calls.
//
// Its gas becomes the Safe's debt, which the Safe's next transaction through the relayer pays with
// its refund (quote.ts); the Safe's creation is part of that gas. On a test network whose setups are
// free (config.ts) it never does, and the same transaction may give the Safe a first balance in USDC
// (grant.ts). Against abuse: the Safe lists the
// owner (a Safe to create: its owners do) and holds some ETH (at its address, before it exists),
// unless setups are free; a device's tree
// for a Safe is paid once per setting, and again only when fewer than `renewWithin` of its nonces
// are left; one setup at a time for an owner and a Safe; a number of setups a day, and fewer for
// one Safe; one creation of a Safe at a time; and it must execute at the latest block.

import { type Address, type Hex, concat, encodeFunctionData, getAddress, isAddressEqual, keccak256, size, slice, toHex, zeroAddress } from 'viem'
import { COUNTER_WORD, DEPLOYER, MULTICALL3, MULTICALL3_ABI, SELECTOR, createOwnerData, enrollSafe, enrollSlot, enrollTree, isAdminOwnerCode, low24, ownerAddress, readTree, setSlotSlot, slotWord, treeWord } from './admin-owner.ts'
import { opContent } from './admin-ops.ts'
import { explain, nodeFailed, pinned, readSafe, revertReason } from './chain.ts'
import { type Grant, grantFor } from './grant.ts'
import { SAFE_141, createSafeData, parseCreation, proxyCreationCode, safeAddress } from './safe-create.ts'
import { Refused } from './errors.ts'
import * as p from './parse.ts'
import { type Relayer, chainOf } from './relayer.ts'
import type { SetupRecord } from './store.ts'

const DAY_MS = 24 * 3600 * 1000

/** The transaction's data: Multicall3's aggregate3 of the calls, none allowed to fail: the Safe's
 * creation first, then the owner's, its operations and the enrolment; and last the Safe's first
 * balance (`grant`, USDC's call at `usdc`), which alone may fail. */
export function setupData(owner: Address, create: Hex | null, operations: Hex[], enroll: Hex, createSafe: Hex | null = null, grant: { usdc: Address; call: Hex } | null = null): Hex {
  const calls = [
    ...(createSafe ? [{ target: SAFE_141.factory, allowFailure: false, callData: createSafe }] : []),
    ...(create ? [{ target: DEPLOYER, allowFailure: false, callData: create }] : []),
    ...operations.map((d) => ({ target: owner, allowFailure: false, callData: d })),
    { target: owner, allowFailure: false, callData: enroll },
    ...(grant ? [{ target: grant.usdc, allowFailure: true, callData: grant.call }] : []),
  ]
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
  const creation = b.safeCreation === undefined || b.safeCreation === null ? null : parseCreation(b.safeCreation)

  // the same enrolment asked again (a retry): its setup, whatever calls come with it
  const mine = r.store.setupsFor(c.id, owner, safe)
  const same = mine.find((x) => x.data.toLowerCase().includes(enroll.slice(2).toLowerCase()))
  if (same) return same
  if (mine.some((x) => x.status === 'waiting' || x.status === 'sent')) throw new Refused('a setup for this owner and Safe is on its way: wait until it is included', 409)
  // the owner's operations sent alone (apply-ops.ts): this setup's would clash with them on the chain
  if (r.store.setupsOfOwnerInFlight(c.id, owner).some((x) => isAddressEqual(x.safe, zeroAddress)))
    throw new Refused('this owner’s admin operations are on their way here: wait until they are included', 409)
  if (r.store.setupsSince(now - DAY_MS) >= terms.perDay) throw new Refused('this relayer has paid for as many setups today as it does: try again tomorrow', 429)
  if (r.store.setupsOfSafeSince(c.id, safe, now - DAY_MS) >= terms.perSafePerDay) throw new Refused(`this relayer pays for ${terms.perSafePerDay} setups a day for one Safe: try again tomorrow`, 429)

  // every read sees one block
  const { view: client } = await pinned(chain.client)
  const safeCode = await client.getCode({ address: safe })
  // a Safe that exists: whatever creation the request gives, it is read as it is
  const createSafe = !!creation && (!safeCode || safeCode === '0x')
  let s: { address: Address; nonce: bigint }
  if (createSafe) {
    const code = await proxyCreationCode(client, c.id)
    if (!code) throw new Refused(`Safe’s proxy factory v1.4.1 isn’t on ${c.name}`)
    const at = safeAddress(creation, code)
    if (!isAddressEqual(at, safe)) throw new Refused(`those parameters give the Safe ${at}, not ${safe}`)
    if (!creation.owners.some((o) => isAddressEqual(o, owner))) throw new Refused(`the Safe to create doesn’t list ${owner} as an owner`)
    if (r.store.setupsOfSafeInFlight(c.id, safe) > 0) throw new Refused('another setup creates this Safe: wait until it is included', 409)
    s = { address: getAddress(safe), nonce: 0n }
  } else {
    const read = await readSafe(client, safe, chain.config.safes)
    if (!read) throw new Refused(`${safe} is not a Safe on ${c.name}${creation ? '' : ': to have the relayer create it, give its parameters (safeCreation)'}`)
    if (!read.owners.some((o) => isAddressEqual(o.address, owner))) throw new Refused(`the Safe doesn’t list ${owner} as an owner yet: its owners add it first`)
    s = read
  }
  const balance = await client.getBalance({ address: safe })
  if (!c.freeSetups && balance < terms.minSafeBalance) throw new Refused(`the Safe holds less than ${terms.minSafeBalance} wei in ETH: the relayer pays for setups of Safes that hold at least that`)

  const code = await client.getCode({ address: owner })
  const exists = !!code && code !== '0x'
  if (exists && !isAdminOwnerCode(code)) throw new Refused(`${owner} holds other code than a member’s owner`)

  // the setting the enrolment runs under: the last of the operations that sets its slot (they are
  // numbered on from the counter), or the slot's own. A tree under that setting is renewed only
  // when nearly used; a device's first tree for the Safe is paid like the owner's first.
  const slot = enrollSlot(enroll)
  const word = async (key: Hex) => (exists ? BigInt((await client.getStorageAt({ address: owner, slot: key })) ?? 0) : 0n)
  const counter = low24(await word(COUNTER_WORD))
  let setting = slot >= 1 && slot <= 3 ? low24(await word(slotWord(slot))) : 0
  for (const [i, d] of operations.entries()) if (slice(d, 0, 4) === SELECTOR.setSlot && setSlotSlot(d) === slot) setting = counter + i + 1
  const had = slot >= 1 && slot <= 3 ? readTree(await word(treeWord(safe, slot))) : null
  if (had && setting && had.setting === setting) {
    const left = had.end - s.nonce
    if (left >= BigInt(terms.renewWithin))
      throw new Refused(
        `this device’s tree for the Safe covers nonces ${had.start} to ${had.end - 1n} and the Safe is at ${s.nonce}: the relayer pays for a new tree when fewer than ${terms.renewWithin} are left`,
      )
    if (enrollTree(enroll).start <= had.start) throw new Refused(`a new tree starts after the old one’s first nonce ${had.start}`)
  }

  // an operation under a number the owner's list holds for another one: the browser that handed its
  // operation in first keeps the number (admin-ops.ts)
  const listed = new Map(r.store.adminOps(owner).map((o) => [o.number, o.call]))
  for (const [i, d] of operations.entries()) {
    const k = listed.get(counter + i + 1)
    if (k && opContent(k) !== opContent(d)) throw new Refused(`operation ${counter + i + 1} of ${owner} is another one at this relayer: this browser was paired as that number after another, so pair it again`, 409)
  }

  let grant: Grant | null = await grantFor(r, chain, client, owner, s.address, now)
  const build = () => setupData(owner, exists ? null : createOwnerData(first), operations, enroll, createSafe ? createSafeData(creation!) : null, grant && { usdc: c.usdc, call: grant.call })
  const estimate = async (d: Hex) => {
    try {
      return await client.estimateGas({ account: r.sender.address, to: MULTICALL3, data: d })
    } catch (e) {
      if (nodeFailed(e)) throw e
      throw new Refused(`it would fail: ${explain(revertReason(e))}`)
    }
  }
  let data = build()
  let gas = await estimate(data)
  // a first balance never costs a member the setup: past the limit with it, the setup goes without
  if (gas > terms.maxGas && grant) {
    grant = null
    data = build()
    gas = await estimate(data)
  }
  if (gas > terms.maxGas) throw new Refused(`it takes ${gas} gas, more than the ${terms.maxGas} a setup may`)

  // its operations apply from the counter on: the owner's list keeps them (admin-ops.ts), a number
  // it holds keeping its operation
  for (const [i, call] of operations.entries()) r.store.putAdminOp({ owner, number: counter + i + 1, call, chain: c.id }, now)

  r.store.putFirstAdmin(owner, first)
  const id = setupId(c.id, data)
  const again = r.store.getSetup(id)
  if (again && again.status !== 'refused') return again
  return r.store.putSetup({ id, chain: c.id, owner: getAddress(owner), safe: s.address, data, gas, free: !!c.freeSetups, grantUsdc: grant?.usdc ?? 0n }, now)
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
    paid: rec.free ? undefined : rec.paidBy ? true : rec.status === 'included' ? false : undefined,
    free: rec.free || undefined,
    // the first balance it gives, in USDC's millionths, and once included whether the Safe got it
    grant: rec.grantUsdc ? { usdc: rec.grantUsdc.toString(), given: rec.granted } : undefined,
    createdAt: new Date(rec.createdAt).toISOString(),
    updatedAt: new Date(rec.updatedAt).toISOString(),
  }
}
