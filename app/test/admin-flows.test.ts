// The browser's signing flows (lib/admin-flows.ts) end to end, up to the signature and the queues
// that take it: adminConfirm, adminProposeTx, adminReject, and the last key at a nonce. They run as
// in the app, on stand-ins for the chain, the relayer and Safe's service (admin-world.ts): their own
// client through ctxFor, the browser's transaction key and key tree (the admin key path with the
// transaction key in this browser), the core's WebAssembly signing, the key log in fake-indexeddb.
// The owner contract's check is the core's verification of the WOTS signature against the tree the
// owner holds (chain-stand-in.ts). A refusal before signing leaves the key log empty and the queues
// as they were; the two refusals after it (the owner contract's check, the relayer's queue) leave
// the key's use recorded and the signature with no one.

import { type Hex, decodeFunctionData, getAddress, hexToBytes, parseAbi, toHex } from 'viem'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { adminConfirm, adminProposeTx, adminReject, quoteTransfer } from '../src/lib/admin-flows'
import { putSetting, putTree } from '../src/lib/db'
import { collect } from '../src/lib/flows'
import { Refused } from '../src/lib/keylog'
import { readKeysAt, signStep } from '../src/lib/last-key'
import { cancelTx, parseSignature, safeTx } from '../src/lib/safe'
import { StaleLog } from '../src/lib/stale'
import { type World, adminWorld } from './admin-world'
import { freshDb, randAddress } from './helpers'
import { listing } from './queue-stand-in'

afterEach(() => vi.unstubAllGlobals())

const SIGNING = 'Recording the one-time key’s use, then signing'

/** What the queues hold, to compare before and after a refusal. */
const queues = (w: World) => JSON.stringify([[...w.relayer.queue.rows.values()], [...w.service.rows.values()], w.relayer.queue.writes, w.service.writes])

/** This browser's owner's confirmation of `h` at `q`, if it has one. */
const mineAt = (w: World, q: World['service'], h: Hex) => q.get(h)?.confirmations?.find((c) => getAddress(c.owner) === getAddress(w.dev.owner))

/** Runs `f`, which must refuse (`Refused`, with `re`) before the key is used: no use recorded, no
 * signing step, nothing new at either queue. */
async function refusedBeforeSigning(w: World, f: () => Promise<unknown>, re: RegExp) {
  const before = queues(w)
  const e = await f().then(
    () => null,
    (x) => x as Error,
  )
  expect(e).toBeInstanceOf(Refused)
  expect(e?.message).toMatch(re)
  expect(await w.uses()).toEqual([])
  expect(w.steps).not.toContain(SIGNING)
  expect(queues(w)).toBe(before)
}

const transfer = (nonce: bigint, value = 10n ** 15n) => safeTx({ to: randAddress(), value, nonce })

describe('adminConfirm', () => {
  it('confirms another owner’s proposal: checked, recorded, signed, checked by the owner contract, in the relayer’s queue and then Safe’s service', async () => {
    const w = await adminWorld()
    const h = await w.propose(w.others[0], transfer(5n))
    expect(await adminConfirm(w.env, w.dev, w.chain.id, w.address, h, w.step)).toEqual({ note: undefined, slot: 0 })
    expect(w.steps).toEqual([
      'Fetching the proposal',
      'Checking what the transaction can change in the Safe',
      'Checking the Safe and this browser’s key',
      'Checking for signatures this browser doesn’t know (the stale-log check)',
      SIGNING,
      'Your owner contract checks the signature',
      'Recording the confirmation in the relayer’s queue',
      'Sending it to Safe’s Transaction Service too',
    ])
    expect((await w.uses()).map((u) => [u.keyIndex, u.nonce, u.hash])).toEqual([[0, 5, h]])
    // the owner's contract signature: the relayer's queue first, then Safe's service, which didn't
    // hold the proposal and took it as one in this owner's name
    const mine = mineAt(w, w.relayer.queue, h)!
    expect(parseSignature(mine.signature!)).toMatchObject({ owner: getAddress(w.dev.owner), contract: true })
    expect(w.service.get(h)).toMatchObject({ proposer: getAddress(w.dev.owner), confirmations: [{ signature: mine.signature }] })
    // the Safe counts it with the other owner's: two of two
    const c = await collect(w.env, w.chain.id, w.address, h)
    expect(c.sigs.map((s) => s.owner).sort()).toEqual([getAddress(w.dev.owner), w.others[0].address].sort())
  })

  it('a second time: the queue holds this owner’s confirmation that counts, and no key is used', async () => {
    const w = await adminWorld()
    const h = await w.propose(w.others[0], transfer(5n))
    await adminConfirm(w.env, w.dev, w.chain.id, w.address, h, w.step)
    const writes = w.relayer.queue.writes.length
    expect(await adminConfirm(w.env, w.dev, w.chain.id, w.address, h, w.step)).toEqual({ note: 'You already confirmed it from this browser.' })
    expect(await w.uses()).toHaveLength(1)
    expect(w.relayer.queue.writes).toHaveLength(writes)
  })

  it('a confirmation of this owner from its key in another slot: the note names that slot, and no key is used', async () => {
    const w = await adminWorld()
    const h = await w.propose(w.others[0], transfer(5n))
    await adminConfirm(w.env, w.dev, w.chain.id, w.address, h, w.step)
    // the queue's confirmation of this owner, its slot word (the data's second, after the contract
    // signature's 97 bytes) made 3, and the owner contract made to take it
    const mine = mineAt(w, w.relayer.queue, h)!
    const b = hexToBytes(mine.signature!)
    b[97 + 63] = 3
    mine.signature = toHex(b)
    w.chain.ownerCheck(w.owner.address, () => true)
    expect(await adminConfirm(w.env, w.dev, w.chain.id, w.address, h, w.step)).toEqual({ note: 'Your owner already confirmed it with the key in slot 3: the Safe counts each owner once.' })
    expect(await w.uses()).toHaveLength(1)
  })

  describe('the relayer’s queue has no room at the nonce (roomAt): refused before anything is signed', () => {
    it('a proposal only Safe’s service holds, at a nonce where the relayer’s queue holds its most', async () => {
      const w = await adminWorld({ others: 3 })
      const [alice, bob, carol] = w.others
      // five at nonce 5, two of a proposer at most
      for (const who of [alice, alice, bob, bob, carol]) await w.propose(who, transfer(5n))
      const h = await w.propose(alice, transfer(5n, 7n), w.service)
      await refusedBeforeSigning(w, () => adminConfirm(w.env, w.dev, w.chain.id, w.address, h, w.step), /^The relayer’s queue holds 5 transactions at nonce 5, its most for one nonce\. Confirm one of them, or reject them all: a rejection still has room\.$/)
      // the checks before it ran: the takeover rule, the chain, the stale-log check
      expect(w.steps.some((s) => s.includes('stale-log check'))).toBe(true)
    })

    it('one the relayer’s queue holds has room, the nonce full or not: a confirmation', async () => {
      const w = await adminWorld({ others: 3 })
      const [alice, bob, carol] = w.others
      const hashes: Hex[] = []
      for (const who of [alice, alice, bob, bob, carol]) hashes.push(await w.propose(who, transfer(5n)))
      await adminConfirm(w.env, w.dev, w.chain.id, w.address, hashes[4], w.step)
      expect(mineAt(w, w.relayer.queue, hashes[4])).toBeDefined()
    })

    it('this owner’s own proposals at the nonce, as many as the relayer keeps of one owner', async () => {
      const w = await adminWorld()
      // listed as this owner's: the queue takes the proposer from the signer
      for (const v of [1n, 2n]) {
        const t = transfer(5n, v)
        w.relayer.queue.put(listing(w.address, t, w.hash(t), { proposer: getAddress(w.dev.owner) }))
      }
      const h = await w.propose(w.others[0], transfer(5n, 3n), w.service)
      await refusedBeforeSigning(w, () => adminConfirm(w.env, w.dev, w.chain.id, w.address, h, w.step), /^The relayer’s queue holds 2 proposals of yours at nonce 5, its most for one owner\./)
    })

    it('a relayer whose terms name no limits: five at a nonce', async () => {
      const w = await adminWorld({ others: 3, limits: null })
      w.relayer.queue.limits = { perNonce: 5 }
      for (const who of [...w.others, ...w.others.slice(0, 2)]) await w.propose(who, transfer(5n))
      const h = await w.propose(w.others[0], transfer(5n, 9n), w.service)
      await refusedBeforeSigning(w, () => adminConfirm(w.env, w.dev, w.chain.id, w.address, h, w.step), /^The relayer’s queue holds 5 transactions at nonce 5, its most for one nonce\. Confirm one of them, or reject them all\.$/)
    })
  })

  describe('the other checks before the key is used', () => {
    it('a queue that lists other fields under the hash: refused, unless the other queue lists the fields that hash to it', async () => {
      const w = await adminWorld()
      const t = transfer(5n)
      const h = await w.propose(w.others[0], t)
      w.relayer.queue.rewrite = (x) => ({ ...x, value: (10n ** 18n).toString() })
      await refusedBeforeSigning(w, () => adminConfirm(w.env, w.dev, w.chain.id, w.address, h, w.step), /^The fields hash to 0x[0-9a-f]{64}, not 0x[0-9a-f]{64}: refusing\.$/)
      // Safe's service lists it as it is: its fields are the ones signed
      await w.propose(w.others[0], t, w.service)
      await adminConfirm(w.env, w.dev, w.chain.id, w.address, h, w.step)
      expect((await w.uses()).map((u) => u.hash)).toEqual([h])
    })

    it('the Safe computes another hash for the fields', async () => {
      const w = await adminWorld()
      const h = await w.propose(w.others[0], transfer(5n))
      const GET_HASH = parseAbi(['function getTransactionHash(address, uint256, bytes, uint8, uint256, uint256, uint256, address, address, uint256) view returns (bytes32)'])
      w.chain.intercept((m, p) => {
        if (m !== 'eth_call' || getAddress(p[0].to) !== w.address) return undefined
        try {
          decodeFunctionData({ abi: GET_HASH, data: p[0].data })
          return toHex(new Uint8Array(32).fill(9))
        } catch {
          return undefined
        }
      })
      await refusedBeforeSigning(w, () => adminConfirm(w.env, w.dev, w.chain.id, w.address, h, w.step), /^The Safe computes 0x0909.* for these fields, not 0x[0-9a-f]{64}: refusing\.$/)
    })

    it('the chain, the owner and its tree as this browser expects them, or nothing is signed', async () => {
      const cases: [bigint, (w: World) => void, RegExp][] = [
        // the Safe's nonce moved past it
        [5n, (w) => (w.safe.nonce = 6), /^Nonce 5 is used already \(the Safe is at nonce 6\)\.$/],
        // the browser's owner taken out of the Safe
        [5n, (w) => (w.safe.owners = w.others.map((a) => a.address)), /isn’t an owner of this Safe\.$/],
        // an admin operation this browser knows, not applied on the chain
        [5n, (w) => (w.owner.counter = 2), /^Sepolia has applied 2 of the 3 admin operations this browser knows\./],
        // the slot holds another key now
        [5n, (w) => (w.owner.slots[w.dev.slot]!.key = toHex(new Uint8Array(32).fill(7))), /^Slot 2 of your owner no longer holds this browser’s key on Sepolia/],
        // the owner holds no tree for the Safe
        [5n, (w) => (w.owner.trees = []), /^This browser has no key tree for this Safe on this chain: join the Safe first\.$/],
        // a nonce past the tree's (5 to 12)
        [13n, (w) => (w.safe.nonce = 13), /^Nonce 13 is outside this browser’s key tree for the Safe \(nonces 5 to 12\)\.$/],
      ]
      for (const [nonce, change, re] of cases) {
        const w = await adminWorld()
        const h = await w.propose(w.others[0], transfer(nonce))
        change(w)
        await refusedBeforeSigning(w, () => adminConfirm(w.env, w.dev, w.chain.id, w.address, h, w.step), re)
      }
    })

    it('the relayer doesn’t answer: the stale-log check needs its queue, and refuses', async () => {
      const w = await adminWorld()
      const t = transfer(5n)
      const h = await w.propose(w.others[0], t, w.service)
      w.relayer.down = true
      await refusedBeforeSigning(w, () => adminConfirm(w.env, w.dev, w.chain.id, w.address, h, w.step), /didn’t answer \(fetch failed\)\. This browser checks for signatures it doesn’t know of in the relayer’s queue before it signs/)
    })

    it('a copy of this browser with an older key log: the queue shows a signature its log doesn’t record (StaleLog)', async () => {
      const w = await adminWorld()
      const h1 = await w.propose(w.others[0], transfer(5n))
      const h2 = await w.propose(w.others[0], transfer(5n, 3n))
      // the browser as it was backed up: its key tree, none of its uses
      const { db: copy } = await freshDb()
      await putTree(copy, w.tree)
      await putSetting(copy, `rpc:${w.chain.id}`, w.chain.rpcUrl)
      await putSetting(copy, 'relayer', w.relayer.url)
      await adminConfirm(w.env, w.dev, w.chain.id, w.address, h1, w.step)
      const before = queues(w)
      const steps: string[] = []
      const e = await adminConfirm({ ...w.env, db: copy }, w.dev, w.chain.id, w.address, h2, (s) => void steps.push(s)).catch((x) => x)
      expect(e).toBeInstanceOf(StaleLog)
      // exact words: the refusal names where this browser's one-time key was used already
      expect(e.message).toMatch(/one-time key 0, nonce 5, signed .* in a confirmation in the relayer’s queue/)
      expect(steps).not.toContain(SIGNING)
      expect(queues(w)).toBe(before)
    })
  })

  it('the owner contract refuses the signature: the key’s use is recorded, the signature goes nowhere', async () => {
    const w = await adminWorld()
    const h = await w.propose(w.others[0], transfer(5n))
    w.chain.ownerCheck(w.owner.address, () => false)
    const before = queues(w)
    // exact words: the refusal to send a signature the owner contract refuses
    await expect(adminConfirm(w.env, w.dev, w.chain.id, w.address, h, w.step)).rejects.toThrow('Your owner contract refuses the signature (isValidSignature): not sending it.')
    expect((await w.uses()).map((u) => u.hash)).toEqual([h])
    expect(queues(w)).toBe(before)
  })
})

describe('adminProposeTx', () => {
  it('a quoted transfer: signed at the next free nonce, recorded in the relayer’s queue as this owner’s, then proposed at Safe’s service', async () => {
    const w = await adminWorld()
    const to = randAddress()
    const q = await quoteTransfer(w.env, w.chain.id, w.address, { to, amount: 10n ** 15n })
    expect(q.tx).toMatchObject({ to, value: 10n ** 15n, nonce: 5n, refundReceiver: w.relayer.feeAccount })
    expect(q.most).toBe('0.00022 ETH')
    const p = await adminProposeTx(w.env, w.dev, w.chain.id, w.address, q.tx, w.step)
    expect(p).toEqual({ hash: w.hash(q.tx), nonce: 5, slot: 0, note: undefined })
    for (const queue of [w.relayer.queue, w.service]) {
      expect(queue.get(p.hash)).toMatchObject({ proposer: getAddress(w.dev.owner), nonce: '5' })
      expect(queue.get(p.hash)!.confirmations).toHaveLength(1)
    }
    expect(w.relayer.queue.writes.map((x) => x.path)).toEqual([`/v2/safes/${w.address}/multisig-transactions/`])
    expect((await w.uses()).map((u) => [u.keyIndex, u.hash])).toEqual([[0, p.hash]])
  })

  it('Safe’s service switched off: only the relayer’s queue, and a note that says so', async () => {
    const w = await adminWorld({ safeService: false })
    const q = await quoteTransfer(w.env, w.chain.id, w.address, { to: randAddress(), amount: 1n })
    const p = await adminProposeTx(w.env, w.dev, w.chain.id, w.address, q.tx, w.step)
    // exact words: what Safe's Transaction Service got (switched off: no copy)
    expect(p.note).toMatch(/^Safe’s Transaction Service is switched off in Settings: it got no copy/)
    expect(w.relayer.queue.get(p.hash)).toBeDefined()
    expect([w.service.reads, w.service.writes]).toEqual([[], []])
  })

  it('Safe’s service refuses the copy: a note; the relayer’s queue holds it', async () => {
    const w = await adminWorld()
    const q = await quoteTransfer(w.env, w.chain.id, w.address, { to: randAddress(), amount: 1n })
    w.service.failWrites = 500
    const p = await adminProposeTx(w.env, w.dev, w.chain.id, w.address, q.tx, w.step)
    // exact words: what Safe's Transaction Service got (it refused the copy)
    expect(p.note).toMatch(/^Safe’s Transaction Service didn’t take it \(.*HTTP 500.*\)\. The relayer’s queue holds it/)
    expect(w.relayer.queue.get(p.hash)).toBeDefined()
  })

  it('no room for another proposal of this owner at the nonce: refused before signing', async () => {
    const w = await adminWorld()
    for (const v of [1n, 2n]) {
      const t = transfer(5n, v)
      w.relayer.queue.put(listing(w.address, t, w.hash(t), { proposer: getAddress(w.dev.owner) }))
    }
    const t = safeTx({ to: randAddress(), value: 3n, nonce: 5n })
    await refusedBeforeSigning(w, () => adminProposeTx(w.env, w.dev, w.chain.id, w.address, t, w.step), /^The relayer’s queue holds 2 proposals of yours at nonce 5/)
  })

  it('the relayer’s queue refuses the write after signing: the key is used, and the signature went to no one', async () => {
    const w = await adminWorld()
    const t = safeTx({ to: randAddress(), value: 3n, nonce: 5n })
    w.relayer.queue.failWrites = 409
    // exact words: the refusal says the signature went to no one else
    await expect(adminProposeTx(w.env, w.dev, w.chain.id, w.address, t, w.step)).rejects.toThrow(/This browser gave the signature to no one else\.$/)
    expect(await w.uses()).toHaveLength(1)
    expect([w.relayer.queue.rows.size, w.service.writes]).toEqual([0, []])
  })
})

describe('adminReject', () => {
  it('a queued cancel whose refund this browser wouldn’t sign is left; the member’s own, paying the relayer, is proposed', async () => {
    const w = await adminWorld({ others: 2 })
    const [, bob] = w.others
    // bob's cancel at nonce 5 pays its refund to bob
    const theirs = safeTx({ to: w.address, nonce: 5n, gasPrice: 1n, baseGas: 50_000n, refundReceiver: bob.address })
    const hb = await w.propose(bob, theirs)
    const r = await adminReject(w.env, w.dev, w.chain.id, w.address, 5, w.step)
    expect(r).toMatchObject({ nonce: 5, slot: 0, confirmed: false, refund: 'It pays the relayer at most 0.00022 ETH if it is executed.' })
    expect(r.hash).not.toBe(hb)
    const mine = w.relayer.queue.get(r.hash)!
    expect(mine).toMatchObject({ to: w.address, value: '0', data: null, proposer: getAddress(w.dev.owner), refundReceiver: w.relayer.feeAccount })
    // two cancels at the nonce, the relayer's queue counting each proposer's apart
    expect(w.relayer.queue.atNonce(w.address, 5).map((t) => t.safeTxHash)).toEqual([hb, r.hash])
    expect(mineAt(w, w.relayer.queue, hb)).toBeUndefined()
    expect((await w.uses()).map((u) => u.hash)).toEqual([r.hash])
  })

  it('a queued cancel it would sign is confirmed, with no quote asked', async () => {
    const w = await adminWorld({ others: 2 })
    const hb = await w.propose(w.others[1], cancelTx(w.address, 5n))
    const r = await adminReject(w.env, w.dev, w.chain.id, w.address, 5, w.step)
    expect(r).toMatchObject({ hash: hb, nonce: 5, slot: 0, confirmed: true })
    expect(w.relayer.quotes).toEqual([])
    expect(mineAt(w, w.relayer.queue, hb)).toBeDefined()
  })

  it('this owner’s cancel at the nonce already in the queue: confirmed again, not a second one', async () => {
    const w = await adminWorld()
    const first = await adminReject(w.env, w.dev, w.chain.id, w.address, 5, w.step)
    const again = await adminReject(w.env, w.dev, w.chain.id, w.address, 5, w.step)
    expect(again).toMatchObject({ hash: first.hash, confirmed: true, note: 'You already confirmed it from this browser.' })
    expect(await w.uses()).toHaveLength(1)
  })
})

describe('the last key at a nonce', () => {
  it('two keys a nonce: a click, then a hold for the last, then none; a third transaction there is refused before anything is given out', async () => {
    const w = await adminWorld({ others: 2 })
    const [alice, bob] = w.others
    const [t1, t2, t3] = [transfer(5n, 1n), transfer(5n, 2n), transfer(5n, 3n)]
    const h1 = await w.propose(alice, t1)
    const h2 = await w.propose(bob, t2)
    const h3 = await w.propose(alice, t3)
    const keys = () => readKeysAt(w.env, w.dev, w.chain.id, w.address, 5)

    expect(signStep(await keys(), h1)).toBe('click')
    expect(await adminConfirm(w.env, w.dev, w.chain.id, w.address, h1, w.step)).toMatchObject({ slot: 0 })
    let k = await keys()
    expect(k).toEqual({ nonce: 5, left: 1, signed: [h1.toLowerCase()] })
    expect([signStep(k, h2), signStep(k, h1), signStep(k)]).toEqual(['hold', 'click', 'hold'])

    expect(await adminConfirm(w.env, w.dev, w.chain.id, w.address, h2, w.step)).toMatchObject({ slot: 1 })
    k = await keys()
    expect(k?.left).toBe(0)
    expect([signStep(k, h3), signStep(k, h2)]).toEqual(['none', 'click'])

    // the core refuses a third hash at the nonce: nothing recorded, nothing given out
    const before = queues(w)
    await expect(adminConfirm(w.env, w.dev, w.chain.id, w.address, h3, () => {})).rejects.toThrow(Refused)
    expect((await w.uses()).map((u) => u.hash)).toEqual([h1, h2])
    expect(queues(w)).toBe(before)
    expect(mineAt(w, w.relayer.queue, h3)).toBeUndefined()

    // the next nonce has both of its keys
    expect((await readKeysAt(w.env, w.dev, w.chain.id, w.address, 6))?.left).toBe(2)
  })

  it('the last key signed, and the relayer’s queue refused the write: the same hash again uses no key, and goes out', async () => {
    const w = await adminWorld({ others: 2 })
    const h1 = await w.propose(w.others[0], transfer(5n, 1n))
    const h2 = await w.propose(w.others[1], transfer(5n, 2n))
    await adminConfirm(w.env, w.dev, w.chain.id, w.address, h1, w.step)
    w.relayer.queue.failWrites = 409
    // exact words: the refusal says the signature went to no one else
    await expect(adminConfirm(w.env, w.dev, w.chain.id, w.address, h2, w.step)).rejects.toThrow(/This browser gave the signature to no one else\.$/)
    const k = await readKeysAt(w.env, w.dev, w.chain.id, w.address, 5)
    expect([k?.left, signStep(k, h2)]).toEqual([0, 'click'])
    w.relayer.queue.failWrites = undefined
    await adminConfirm(w.env, w.dev, w.chain.id, w.address, h2, w.step)
    expect(await w.uses()).toHaveLength(2)
    const c = await collect(w.env, w.chain.id, w.address, h2)
    expect(c.sigs.map((s) => s.owner)).toContain(getAddress(w.dev.owner))
  })
})
