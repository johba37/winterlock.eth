// A member's first setup, paid by the relayer, on a local fork of Sepolia: AdminOwner's code, its
// key verifier, the deterministic deployment proxy and Multicall3 as deployed there. The owner is
// created, its first admin operation applied and the device's tree enrolled in one transaction; the
// Safe's first transaction through the relayer pays the setup back. And what the relayer refuses.
// Runs only with RELAYER_FORK_URL (e.g. https://ethereum-sepolia-rpc.publicnode.com) and the phone
// example; nothing is sent to Sepolia itself.

import { type Address, getAddress, parseEther, zeroAddress } from 'viem'
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { pack } from '../../app/src/lib/safe.ts'
import { OWNER_CODE, isAdminOwnerCode, readTree, treeWord } from '../src/admin-owner.ts'
import { type Config, DEFAULT_LIMITS, DEFAULT_SETUP, KNOWN_CHAINS, MAINNET_RULES, SEPOLIA_RULES } from '../src/config.ts'
import { Refused } from '../src/errors.ts'
import { handIn } from '../src/handin.ts'
import * as p from '../src/parse.ts'
import { quote } from '../src/quote.ts'
import { type Relayer, relayer } from '../src/relayer.ts'
import { Sender } from '../src/sender.ts'
import { setup } from '../src/setup.ts'
import { ANVIL_KEYS, AdminMember, LocalChain } from './local.ts'

const FORK = process.env.RELAYER_FORK_URL
const HARDFORK = process.env.RELAYER_FORK_HARDFORK ?? 'osaka'
const RECIPIENT = getAddress('0x000000000000000000000000000000000000bEEF')

describe.skipIf(!FORK || !AdminMember.available())('setups on a fork of Sepolia', () => {
  let chain: LocalChain
  let r: Relayer
  let sender: Sender
  let chainId: number
  let config: Config
  const feeAccount = privateKeyToAccount(generatePrivateKey()).address

  beforeAll(async () => {
    chain = await LocalChain.fork(FORK!, HARDFORK)
    chainId = await chain.client.getChainId()
    const sepolia = KNOWN_CHAINS.find((c) => c.id === 11155111)!
    config = {
      host: '127.0.0.1',
      port: 0,
      db: ':memory:',
      senderKey: ANVIL_KEYS[1],
      feeAccount,
      pricing: { feeUsd: 500_000n, gasFactorPercent: 200n },
      keepUsd: 500_000n,
      maxWaitSeconds: 3600,
      trustProxy: false,
      limits: { ...DEFAULT_LIMITS, quotesPerSafe: 1000, handInsPerSafe: 1000 },
      setup: DEFAULT_SETUP,
      chains: new Map([[chainId, { ...sepolia, rpcUrl: chain.url, pollMs: 50, gasRules: HARDFORK === 'osaka' ? MAINNET_RULES : SEPOLIA_RULES }]]),
    }
    r = relayer(config)
    sender = new Sender(r, r.chains.get(chainId)!, { log: () => {} })
    // a fee account that exists, as the relayer's own does (main.ts warns otherwise)
    await chain.send(chain.deployer, feeAccount, '0x', 1n)
  }, 600_000)

  afterAll(() => {
    r?.store.close()
    chain?.stop()
  })

  async function funded(owners: Address[], wei = parseEther('0.01')): Promise<Address> {
    const safe = await chain.safe(owners, 1)
    if (wei) await chain.send(chain.deployer, safe, '0x', wei)
    return safe
  }

  async function refused(body: object, what: RegExp, rr = r) {
    await expect(setup(rr, body)).rejects.toSatisfy((e: unknown) => e instanceof Refused && what.test(e.message))
  }

  it('pays for a first setup, and the Safe’s first transaction pays it back', async () => {
    const m = new AdminMember()
    const safe = await funded([m.owner])
    expect(await chain.client.getCode({ address: m.owner })).toBeUndefined()

    const req = m.setupRequest(chainId, safe)
    const rec = await setup(r, req)
    expect(rec).toMatchObject({ status: 'waiting', owner: m.owner, safe })
    // asked again, even with other calls: the owner's setup on this chain, for this Safe
    expect((await setup(r, { ...req, operations: [] })).id).toBe(rec.id)
    for (let i = 0; i < 6 && r.store.getSetup(rec.id)!.status !== 'included'; i++) await sender.tick()
    const done = r.store.getSetup(rec.id)!
    expect(done.status, done.reason).toBe('included')
    expect(isAdminOwnerCode(await chain.client.getCode({ address: m.owner }))).toBe(true)
    const receipt = await chain.client.getTransactionReceipt({ hash: done.txHashes.at(-1)! })
    console.log(`setup (create, setSlot, enroll at height 4): ${receipt.gasUsed} gas; owner code ${OWNER_CODE}`)
    expect(r.store.debtOf(chainId, safe)).toBe(done.gasCost)

    // the next transaction through the relayer: the quote adds the debt, the refund pays it
    const q = await quote(r, { chainId, safe, to: RECIPIENT, value: '1000', currency: 'ETH' })
    expect(BigInt(q.debt)).toBe(done.gasCost)
    const tx = p.safeTx(q.safeTx)
    const signatures = pack([{ owner: m.owner, data: m.sign(chainId, safe, tx), contract: true }])
    // a transaction quoted without the debt is refused at hand-in
    const cheap = { ...tx, baseGas: tx.baseGas - BigInt(q.debt) }
    await expect(handIn(r, { chainId, safe, safeTx: p.safeTxJson(cheap), signatures: pack([{ owner: m.owner, data: m.sign(chainId, safe, cheap), contract: true }]) })).rejects.toThrow(/setup, which the relayer paid for/)
    const t = await handIn(r, { chainId, safe, safeTx: q.safeTx, signatures })
    expect(t.debt).toBe(done.gasCost)
    for (let i = 0; i < 6 && r.store.get(t.id)!.status !== 'included'; i++) await sender.tick()
    const paid = r.store.get(t.id)!
    expect(paid.status, paid.reason).toBe('included')
    expect(paid.callSuccess).toBe(true)
    expect(paid.payment!).toBeGreaterThanOrEqual(done.gasCost! + paid.gasCost!)
    expect(r.store.debtOf(chainId, safe)).toBe(0n)
    expect(r.store.getSetup(rec.id)!.paidBy).toBe(t.id)
    const used = (await chain.client.getTransactionReceipt({ hash: paid.txHash! })).gasUsed
    console.log(`AdminOwner transfer at height 4: quoted ${q.estimate.gas} gas (its signature counted as a combined owner's), used ${used}`)
    expect(used).toBeLessThanOrEqual(BigInt(q.estimate.gas))

    // a second Safe of the same owner: paid like the first (the owner exists, no operation now)
    const other = await funded([m.owner])
    const second = await setup(r, { chainId, safe: other, firstAdmin: m.firstAdmin, operations: [], enroll: m.enrollCall(chainId, other) })
    for (let i = 0; i < 6 && r.store.getSetup(second.id)!.status !== 'included'; i++) await sender.tick()
    const done2 = r.store.getSetup(second.id)!
    expect(done2.status, done2.reason).toBe('included')
    console.log(`a second Safe's setup (enroll only): ${(await chain.client.getTransactionReceipt({ hash: done2.txHashes.at(-1)! })).gasUsed} gas`)
    expect(r.store.debtOf(chainId, other)).toBe(done2.gasCost)
    expect(r.store.debtOf(chainId, safe)).toBe(0n)
  }, 600_000)

  it('a new tree only when the old one is nearly used; one setup at a time for a Safe; a limit a day per Safe', async () => {
    const m = new AdminMember()
    const safe = await funded([m.owner])
    const first = await setup(r, m.setupRequest(chainId, safe))
    const firstEnroll = m.enrollCall(chainId, safe) // the member's next tree, not the one on its way
    await refused({ chainId, safe, firstAdmin: m.firstAdmin, operations: [], enroll: firstEnroll }, /on its way/)
    for (let i = 0; i < 6 && r.store.getSetup(first.id)!.status !== 'included'; i++) await sender.tick()
    expect(r.store.getSetup(first.id)!.status).toBe('included')

    // the tree (height 4) covers nonces 0 to 7, the Safe is at 0: 8 left
    const strict = relayer({ ...config, db: ':memory:', setup: { ...DEFAULT_SETUP, renewWithin: 2 } }, new Map([[chainId, chain.client]]))
    await refused({ chainId, safe, firstAdmin: m.firstAdmin, operations: [], enroll: m.enrollCall(chainId, safe, 4, 1) }, /covers nonces 0 to 7 and the Safe is at 0: the relayer pays for a new tree when fewer than 2/, strict)
    strict.store.close()
    // with fewer than 32 left (the default): a new tree, which must start after the old one's start
    await refused({ chainId, safe, firstAdmin: m.firstAdmin, operations: [], enroll: m.enrollCall(chainId, safe, 4, 0) }, /starts after/)
    const renewed = await setup(r, { chainId, safe, firstAdmin: m.firstAdmin, operations: [], enroll: m.enrollCall(chainId, safe, 4, 1) })
    for (let i = 0; i < 6 && r.store.getSetup(renewed.id)!.status !== 'included'; i++) await sender.tick()
    expect(r.store.getSetup(renewed.id)!.status).toBe('included')
    const word = BigInt((await chain.client.getStorageAt({ address: m.owner, slot: treeWord(safe, m.slot) }))!)
    expect(readTree(word)).toMatchObject({ setting: 1, start: 1n, height: 4, end: 9n })
    // both are this Safe's debt
    expect(r.store.debtOf(chainId, safe)).toBe(r.store.getSetup(first.id)!.gasCost! + r.store.getSetup(renewed.id)!.gasCost!)

    // a limit per Safe: two members of one Safe, one setup a day for it
    const a = new AdminMember()
    const b = new AdminMember()
    const shared = await funded([a.owner, b.owner])
    const once = relayer({ ...config, db: ':memory:', setup: { ...DEFAULT_SETUP, perSafePerDay: 1 } }, new Map([[chainId, chain.client]]))
    await setup(once, a.setupRequest(chainId, shared))
    await refused(b.setupRequest(chainId, shared), /1 setups a day for one Safe/, once)
    once.store.close()
  }, 600_000)

  it('refuses what it doesn’t pay for', async () => {
    const m = new AdminMember()
    const listed = await funded([m.owner])
    const req = m.setupRequest(chainId, listed)
    // a Safe that doesn't list the owner
    const notListed = await funded([privateKeyToAccount(generatePrivateKey()).address])
    await refused({ ...m.setupRequest(chainId, notListed) }, /doesn’t list/)
    // a Safe with too little ETH
    const poor = await funded([m.owner], 0n)
    await refused({ ...req, safe: poor, enroll: m.enrollCall(chainId, poor) }, /holds less than/)
    // an enrolment for another Safe than the one named
    await refused({ ...req, safe: poor }, /is for/)
    // calls that aren't admin operations
    await refused({ ...req, operations: [req.enroll] }, /neither setSlot nor update/)
    // calls that fail: the enrolment without the operation that puts the key in its slot
    await refused({ ...req, operations: [] }, /it would fail/)
    // a key that isn't one
    await refused({ ...req, firstAdmin: { verifier: zeroAddress, key: req.firstAdmin.key } }, /verifier and a 32-byte key/)
    // the daily limit
    const once = relayer({ ...config, db: ':memory:', setup: { ...DEFAULT_SETUP, perDay: 1 } }, new Map([[chainId, chain.client]]))
    await setup(once, req)
    const n = new AdminMember()
    const second = await funded([n.owner])
    await refused(n.setupRequest(chainId, second), /as many setups today/, once)
    once.store.close()
  }, 600_000)
})
