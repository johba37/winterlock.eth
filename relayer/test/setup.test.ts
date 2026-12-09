// A member's first setup, paid by the relayer, on a local fork of Sepolia: AdminOwner's code, its
// key verifier, the deterministic deployment proxy and Multicall3 as deployed there. The owner is
// created, its first admin operation applied and the device's tree enrolled in one transaction; the
// Safe's first transaction through the relayer pays the setup back. A Safe that isn't deployed yet,
// funded at its address, is created in the same transaction (Safe's v1.4.1 factory on Sepolia). And
// what the relayer refuses.
// Runs only with RELAYER_FORK_URL (e.g. https://ethereum-sepolia-rpc.publicnode.com) and the phone
// example; nothing is sent to Sepolia itself.

import { type Address, type Hex, encodeFunctionData, getAddress, parseAbi, parseEther, zeroAddress } from 'viem'
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { ERC20_ABI, pack } from '../../app/src/lib/safe.ts'
import { OWNER_CODE, isAdminOwnerCode, readTree, treeWord } from '../src/admin-owner.ts'
import { type Config, DEFAULT_LIMITS, DEFAULT_SETUP, KNOWN_CHAINS, MAINNET_RULES, SEPOLIA_RULES } from '../src/config.ts'
import { Refused } from '../src/errors.ts'
import { handIn } from '../src/handin.ts'
import * as p from '../src/parse.ts'
import { quote } from '../src/quote.ts'
import { type Relayer, relayer } from '../src/relayer.ts'
import { Sender } from '../src/sender.ts'
import { SAFE_141, type SafeCreation, createSafeData, initializer, proxyCreationCode, safeAddress } from '../src/safe-create.ts'
import { setup, setupView } from '../src/setup.ts'
import { USDC_3009_ABI, grantFor, grantNonce } from '../src/grant.ts'
import { ANVIL_KEYS, AdminMember, LocalChain } from './local.ts'

const FORK = process.env.RELAYER_FORK_URL
const HARDFORK = process.env.RELAYER_FORK_HARDFORK ?? 'osaka'
const RECIPIENT = getAddress('0x000000000000000000000000000000000000bEEF')
const USDC = (dollars: number) => BigInt(Math.round(dollars * 1e6))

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

  /** A Safe to create: its parameters as a setup gives them, and its address, which the factory's own
   * simulation confirms. Funded with `wei` at that address, before it exists. */
  let salt = BigInt(Date.now()) << 16n
  async function toCreate(owners: Address[], threshold = 1, wei = parseEther('0.01')) {
    const c: SafeCreation = { owners, threshold, saltNonce: salt++ }
    const safe = safeAddress(c, (await proxyCreationCode(chain.client, chainId))!)
    const { result } = await chain.client.simulateContract({
      address: SAFE_141.factory,
      abi: parseAbi(['function createProxyWithNonce(address, bytes, uint256) returns (address)']),
      functionName: 'createProxyWithNonce',
      args: [SAFE_141.singletonL2, initializer(c), c.saltNonce],
    })
    expect(getAddress(result)).toBe(safe)
    expect(await chain.client.getCode({ address: safe })).toBeUndefined()
    if (wei) await chain.send(chain.deployer, safe, '0x', wei)
    const body = { singleton: SAFE_141.singletonL2, owners, threshold, fallbackHandler: SAFE_141.fallbackHandler, saltNonce: c.saltNonce.toString() }
    return { safe, body, c }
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
    expect(r.store.debtFor(chainId, safe, []).wei).toBe(done.gasCost)

    // the next transaction through the relayer: the quote adds the debt, the refund pays it
    const q = await quote(r, { chainId, safe, to: RECIPIENT, value: '1000', currency: 'ETH' })
    expect(BigInt(q.debt)).toBe(done.gasCost)
    const tx = p.safeTx(q.safeTx)
    const signatures = pack([{ owner: m.owner, data: m.sign(chainId, safe, tx), contract: true }])
    // a transaction quoted without the debt is refused at hand-in
    const cheap = { ...tx, baseGas: tx.baseGas - BigInt(q.debt) }
    await expect(handIn(r, { chainId, safe, safeTx: p.safeTxJson(cheap), signatures: pack([{ owner: m.owner, data: m.sign(chainId, safe, cheap), contract: true }]) })).rejects.toThrow(/setups it paid for/)
    const t = await handIn(r, { chainId, safe, safeTx: q.safeTx, signatures })
    expect(t.debt).toBe(done.gasCost)
    for (let i = 0; i < 6 && r.store.get(t.id)!.status !== 'included'; i++) await sender.tick()
    const paid = r.store.get(t.id)!
    expect(paid.status, paid.reason).toBe('included')
    expect(paid.callSuccess).toBe(true)
    expect(paid.payment!).toBeGreaterThanOrEqual(done.gasCost! + paid.gasCost!)
    expect(r.store.debtFor(chainId, safe, []).wei).toBe(0n)
    expect(r.store.getSetup(rec.id)!.paidBy).toBe(t.id)
    const used = (await chain.client.getTransactionReceipt({ hash: paid.txHash! })).gasUsed
    console.log(`AdminOwner transfer at height 4: quoted ${q.estimate.gas} gas, used ${used}`)
    expect(used).toBeLessThanOrEqual(BigInt(q.estimate.gas))

    // a second Safe of the same owner: paid like the first (the owner exists, no operation now)
    const other = await funded([m.owner])
    const second = await setup(r, { chainId, safe: other, firstAdmin: m.firstAdmin, operations: [], enroll: m.enrollCall(chainId, other) })
    for (let i = 0; i < 6 && r.store.getSetup(second.id)!.status !== 'included'; i++) await sender.tick()
    const done2 = r.store.getSetup(second.id)!
    expect(done2.status, done2.reason).toBe('included')
    console.log(`a second Safe's setup (enroll only): ${(await chain.client.getTransactionReceipt({ hash: done2.txHashes.at(-1)! })).gasUsed} gas`)
    expect(r.store.debtFor(chainId, other, []).wei).toBe(done2.gasCost)
    expect(r.store.debtFor(chainId, safe, []).wei).toBe(0n)
  }, 600_000)

  it('creates a funded Safe and its owner in one transaction, and the Safe’s first transaction pays for both', async () => {
    const m = new AdminMember()
    const { safe, body } = await toCreate([m.owner])
    const req = { ...m.setupRequest(chainId, safe), safeCreation: body }
    // without its parameters, a Safe that doesn't exist yet is refused (the same request: a new one
    // would make the member a new tree)
    await refused({ ...req, safeCreation: undefined }, /is not a Safe on .*give its parameters \(safeCreation\)/)

    const rec = await setup(r, req)
    expect(rec).toMatchObject({ status: 'waiting', owner: m.owner, safe })
    expect(rec.data).toContain(createSafeData({ owners: [m.owner], threshold: 1, saltNonce: BigInt(body.saltNonce) }).slice(2))
    for (let i = 0; i < 6 && r.store.getSetup(rec.id)!.status !== 'included'; i++) await sender.tick()
    const done = r.store.getSetup(rec.id)!
    expect(done.status, done.reason).toBe('included')
    // one transaction made the Safe, the owner, the slot and the tree
    expect(done.txHashes).toHaveLength(1)
    const receipt = await chain.client.getTransactionReceipt({ hash: done.txHashes[0] })
    console.log(`setup with the Safe's creation (Safe, owner, setSlot, enroll at height 4): ${receipt.gasUsed} gas`)
    const safeAbi = parseAbi(['function getOwners() view returns (address[])', 'function getThreshold() view returns (uint256)', 'function VERSION() view returns (string)', 'function nonce() view returns (uint256)'])
    const read = (functionName: 'getOwners' | 'getThreshold' | 'VERSION' | 'nonce') => chain.client.readContract({ address: safe, abi: safeAbi, functionName })
    expect(await read('getOwners')).toEqual([m.owner])
    expect(await read('getThreshold')).toBe(1n)
    expect(await read('VERSION')).toBe('1.4.1')
    expect(isAdminOwnerCode(await chain.client.getCode({ address: m.owner }))).toBe(true)
    expect(readTree(BigInt((await chain.client.getStorageAt({ address: m.owner, slot: treeWord(safe, m.slot) }))!))).toMatchObject({ setting: 1, start: 0n, height: 4 })
    expect(r.store.debtFor(chainId, safe, []).wei).toBe(done.gasCost)
    // asked again with the creation: the same setup; and once the Safe exists, its parameters are only read past
    expect((await setup(r, req)).id).toBe(rec.id)

    // the Safe's first transaction pays the whole setup back, its creation included
    const q = await quote(r, { chainId, safe, to: RECIPIENT, value: '1000', currency: 'ETH' })
    expect(BigInt(q.debt)).toBe(done.gasCost)
    const t = await handIn(r, { chainId, safe, safeTx: q.safeTx, signatures: pack([{ owner: m.owner, data: m.sign(chainId, safe, p.safeTx(q.safeTx)), contract: true }]) })
    for (let i = 0; i < 6 && r.store.get(t.id)!.status !== 'included'; i++) await sender.tick()
    const paid = r.store.get(t.id)!
    expect(paid.status, paid.reason).toBe('included')
    expect(paid.callSuccess).toBe(true)
    expect(paid.payment!).toBeGreaterThanOrEqual(done.gasCost! + paid.gasCost!)
    expect(r.store.debtFor(chainId, safe, []).wei).toBe(0n)
    expect(await read('nonce')).toBe(1n)
  }, 600_000)

  it('refuses a Safe to create that isn’t Safe’s release, isn’t at the address, doesn’t list the owner or holds too little; one creation at a time', async () => {
    const m = new AdminMember()
    const { safe, body } = await toCreate([m.owner])
    const req = { ...m.setupRequest(chainId, safe), safeCreation: body }
    await refused({ ...req, safeCreation: { ...body, singleton: '0x41675C099F32341bf84BFc5382aF534df5C7461a' } }, /SafeL2 v1\.4\.1 only/)
    await refused({ ...req, safeCreation: { ...body, fallbackHandler: zeroAddress } }, /fallback handler only/)
    await refused({ ...req, safeCreation: { ...body, saltNonce: (BigInt(body.saltNonce) + 1n).toString() } }, new RegExp(`give the Safe 0x[0-9a-fA-F]{40}, not ${safe}`))
    await refused({ ...req, safeCreation: { ...body, threshold: 2 } }, /threshold must be 1 to 1/)
    await refused({ ...req, safeCreation: { ...body, owners: [m.owner, m.owner] } }, /lists an owner twice/)
    await refused({ ...req, safeCreation: { ...body, owners: [] } }, /must list 1 to 10 owners/)
    // a Safe whose owners don't include this member's owner
    const other = await toCreate([privateKeyToAccount(generatePrivateKey()).address])
    await refused({ ...m.setupRequest(chainId, other.safe), safeCreation: other.body }, /doesn’t list .* as an owner/)
    // not funded at its address
    const poor = await toCreate([m.owner], 1, 0n)
    await refused({ ...m.setupRequest(chainId, poor.safe), safeCreation: poor.body }, /holds less than/)

    // two members of one Safe to create: the first setup creates it, the second waits for it, then
    // goes ahead against the Safe as it exists
    const a = new AdminMember()
    const b = new AdminMember()
    const shared = await toCreate([a.owner, b.owner], 1)
    const first = await setup(r, { ...a.setupRequest(chainId, shared.safe), safeCreation: shared.body })
    await refused({ ...b.setupRequest(chainId, shared.safe), safeCreation: shared.body }, /another setup creates this Safe/)
    for (let i = 0; i < 6 && r.store.getSetup(first.id)!.status !== 'included'; i++) await sender.tick()
    expect(r.store.getSetup(first.id)!.status).toBe('included')
    const second = await setup(r, { ...b.setupRequest(chainId, shared.safe), safeCreation: shared.body })
    expect(second.data).not.toContain(SAFE_141.factory.slice(2).toLowerCase())
    for (let i = 0; i < 6 && r.store.getSetup(second.id)!.status !== 'included'; i++) await sender.tick()
    expect(r.store.getSetup(second.id)!.status).toBe('included')
  }, 600_000)

  it('on a test network: free setups, and a first balance in USDC for a Safe and an owner once, while the relayer holds it, at most so many a day', async () => {
    const sepolia = config.chains.get(chainId)!
    const free = relayer({ ...config, chains: new Map([[chainId, { ...sepolia, freeSetups: true, grant: { usdc: USDC(2), perDay: 3 } }]]) })
    const fsender = new Sender(free, free.chains.get(chainId)!, { log: () => {} })
    const relayerUsdc = () => chain.tokenBalance(free.sender.address)
    const usdcOf = (a: Address) => chain.tokenBalance(a)
    const done = async (id: Hex) => {
      for (let i = 0; i < 6 && free.store.getSetup(id)!.status !== 'included'; i++) await fsender.tick()
      const rec = free.store.getSetup(id)!
      expect(rec.status, rec.reason).toBe('included')
      return rec
    }
    const m0 = new AdminMember()
    try {
      // the sending account holds 5 USDC (and whatever it held before): room for two first balances.
      // Anvil's public key holds an EIP-7702 delegation on Sepolia, so USDC would check its
      // signature as a contract's (ERC-1271) and the relayer gives none: here it is a plain account
      // again, as the relayer's own is
      expect(await grantFor(free, free.chains.get(chainId)!, chain.client, m0.owner, m0.owner)).toBeNull()
      await chain.client.request({ method: 'anvil_setCode' as never, params: [free.sender.address, '0x'] as never })
      const start = await relayerUsdc()
      await chain.tokens(free.sender.address, USDC(5))

      // a Winterlock Wallet that holds nothing: created, free, and given 2 USDC
      const m = new AdminMember()
      const wallet = await toCreate([m.owner], 1, 0n)
      const rec = await setup(free, { ...m.setupRequest(chainId, wallet.safe), safeCreation: wallet.body })
      expect(rec).toMatchObject({ free: true, grantUsdc: USDC(2) })
      expect(setupView(rec)).toMatchObject({ free: true, grant: { usdc: '2000000' }, paid: undefined })
      const got = await done(rec.id)
      expect(got.granted).toBe(true)
      expect(setupView(got).grant).toEqual({ usdc: '2000000', given: true })
      expect(await usdcOf(wallet.safe)).toBe(USDC(2))
      expect(await chain.client.readContract({ address: chain.contracts.token, abi: USDC_3009_ABI, functionName: 'authorizationState', args: [free.sender.address, grantNonce(wallet.safe)] })).toBe(true)
      // its gas is nobody's debt: the first transfer pays only its own, in the USDC it was given
      expect(free.store.debtFor(chainId, wallet.safe, [m.owner]).wei).toBe(0n)
      const q = await quote(free, { chainId, safe: wallet.safe, to: chain.contracts.token, data: encodeFunctionData({ abi: ERC20_ABI, functionName: 'transfer', args: [RECIPIENT, USDC(0.25)] }), currency: 'USDC' })
      expect(q.debt).toBe('0')
      const t = await handIn(free, { chainId, safe: wallet.safe, safeTx: q.safeTx, signatures: pack([{ owner: m.owner, data: m.sign(chainId, wallet.safe, p.safeTx(q.safeTx)), contract: true }]) })
      for (let i = 0; i < 6 && free.store.get(t.id)!.status !== 'included'; i++) await fsender.tick()
      const sent = free.store.get(t.id)!
      expect(sent.status, sent.reason).toBe('included')
      expect(sent.callSuccess).toBe(true)
      expect(await usdcOf(RECIPIENT)).toBeGreaterThanOrEqual(USDC(0.25))
      console.log(`first transfer from a given balance: ${Number(sent.payment!) / 1e6} USDC to the relayer, ${Number(await usdcOf(wallet.safe)) / 1e6} USDC left`)

      // the same owner's second Safe: free, but no second balance for the owner
      const second = await toCreate([m.owner], 1, 0n)
      const rec2 = await setup(free, { chainId, safe: second.safe, firstAdmin: m.firstAdmin, operations: [], enroll: m.enrollCall(chainId, second.safe), safeCreation: second.body })
      expect(rec2).toMatchObject({ free: true, grantUsdc: 0n })
      expect((await done(rec2.id)).granted).toBeUndefined()
      expect(await usdcOf(second.safe)).toBe(0n)

      // a second member: the second balance; a third: the sending account holds too little (1 USDC
      // and what it held before)
      const m2 = new AdminMember()
      const w2 = await toCreate([m2.owner], 1, 0n)
      const r2 = await setup(free, { ...m2.setupRequest(chainId, w2.safe), safeCreation: w2.body })
      expect(r2.grantUsdc).toBe(USDC(2))
      const m3 = new AdminMember()
      const w3 = await toCreate([m3.owner], 1, 0n)
      if (start < USDC(1)) {
        // the one on its way counts: 5 − 2 − 2 leaves 1
        const r3 = await setup(free, { ...m3.setupRequest(chainId, w3.safe), safeCreation: w3.body })
        expect(r3.grantUsdc).toBe(0n)
        await done(r3.id)
      }
      expect((await done(r2.id)).granted).toBe(true)

      // a balance whose call fails (the sending account gave its USDC away meanwhile): the setup
      // still goes in, and the Safe may get one with its next setup
      await chain.tokens(free.sender.address, USDC(10))
      const m4 = new AdminMember()
      const w4 = await toCreate([m4.owner], 1, 0n)
      const r4 = await setup(free, { ...m4.setupRequest(chainId, w4.safe), safeCreation: w4.body })
      expect(r4.grantUsdc).toBe(USDC(2))
      const all = await relayerUsdc()
      await chain.send(chain.wallets[1], chain.contracts.token, encodeFunctionData({ abi: ERC20_ABI, functionName: 'transfer', args: [chain.deployer.account!.address, all] }))
      const g4 = await done(r4.id)
      expect(g4.granted).toBe(false)
      expect(await usdcOf(w4.safe)).toBe(0n)
      expect(free.store.grantedTo(chainId, m4.owner, w4.safe)).toBe(false)

      // the day's three: m, m2 and m4's (a failed one doesn't count) leave one more today
      await chain.tokens(free.sender.address, USDC(10))
      const m5 = new AdminMember()
      const w5 = await toCreate([m5.owner], 1, 0n)
      const r5 = await setup(free, { ...m5.setupRequest(chainId, w5.safe), safeCreation: w5.body })
      expect(r5.grantUsdc).toBe(USDC(2))
      const m6 = new AdminMember()
      const w6 = await toCreate([m6.owner], 1, 0n)
      const r6 = await setup(free, { ...m6.setupRequest(chainId, w6.safe), safeCreation: w6.body })
      expect(r6.grantUsdc).toBe(0n)
      await done(r5.id)
      await done(r6.id)
      expect(await usdcOf(w5.safe)).toBe(USDC(2))
      expect(await usdcOf(w6.safe)).toBe(0n)

      // a first balance that would take a setup past the gas limit: the setup goes without it
      const tight = relayer({ ...config, setup: { ...config.setup, maxGas: r6.gas + 20_000n }, chains: new Map([[chainId, { ...sepolia, freeSetups: true, grant: { usdc: USDC(2), perDay: 3 } }]]) })
      try {
        const m7 = new AdminMember()
        const w7 = await toCreate([m7.owner], 1, 0n)
        const r7 = await setup(tight, { ...m7.setupRequest(chainId, w7.safe), safeCreation: w7.body })
        expect(r7.grantUsdc).toBe(0n)
        expect(r7.gas).toBeLessThanOrEqual(r6.gas + 20_000n)
      } finally {
        tight.store.close()
      }

      // where setups aren't free (the relayer `r`), a Safe without ETH is still refused
      const pm = new AdminMember()
      const poor = await toCreate([pm.owner], 1, 0n)
      await refused({ ...pm.setupRequest(chainId, poor.safe), safeCreation: poor.body }, /holds less than/)
    } finally {
      free.store.close()
    }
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
    expect(r.store.debtFor(chainId, safe, []).wei).toBe(r.store.getSetup(first.id)!.gasCost! + r.store.getSetup(renewed.id)!.gasCost!)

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
