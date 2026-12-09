// The owners' lists of admin operations (admin-ops.ts, #28), on a local fork of Sepolia: AdminOwner's
// code, its key verifier, the deterministic deployment proxy and Multicall3 as deployed there. An
// operation is kept once it would apply after the chain's counter and the list's earlier ones;
// another operation under a kept number is refused, by the list and by a setup; a setup's own
// operations join the list; the list is served over HTTP. The relayer sends an owner's operations
// alone at once (apply-ops.ts, #39), and the owner's next transaction pays them back.
// Runs only with RELAYER_FORK_URL (e.g. https://ethereum-sepolia-rpc.publicnode.com) and the phone
// example; nothing is sent to Sepolia itself.

import type { AddressInfo } from 'node:net'
import { type Hex, getAddress, parseEther, toHex, zeroAddress } from 'viem'
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { pack } from '../../app/src/lib/safe.ts'
import { COUNTER_WORD, low24, slotWord } from '../src/admin-owner.ts'
import { adminOps, opContent, putAdminOps } from '../src/admin-ops.ts'
import { applyOps } from '../src/apply-ops.ts'
import { handIn } from '../src/handin.ts'
import * as p from '../src/parse.ts'
import { quote } from '../src/quote.ts'
import { type Config, DEFAULT_LIMITS, DEFAULT_SETUP, KNOWN_CHAINS, MAINNET_RULES, SEPOLIA_RULES } from '../src/config.ts'
import { Refused } from '../src/errors.ts'
import { type Relayer, relayer } from '../src/relayer.ts'
import { Sender } from '../src/sender.ts'
import { server } from '../src/server.ts'
import { setup } from '../src/setup.ts'
import { ANVIL_KEYS, AdminMember, LocalChain } from './local.ts'

const FORK = process.env.RELAYER_FORK_URL
const HARDFORK = process.env.RELAYER_FORK_HARDFORK ?? 'osaka'
const someKey = (): Hex => toHex(crypto.getRandomValues(new Uint8Array(32)))

describe.skipIf(!FORK || !AdminMember.available())('admin operations on a fork of Sepolia', () => {
  let chain: LocalChain
  let r: Relayer
  let chainId: number

  beforeAll(async () => {
    chain = await LocalChain.fork(FORK!, HARDFORK)
    chainId = await chain.client.getChainId()
    const sepolia = KNOWN_CHAINS.find((c) => c.id === 11155111)!
    const config: Config = {
      host: '127.0.0.1',
      port: 0,
      db: ':memory:',
      senderKey: ANVIL_KEYS[1],
      feeAccount: privateKeyToAccount(generatePrivateKey()).address,
      pricing: { feeUsd: 500_000n, gasFactorPercent: 200n },
      keepUsd: 500_000n,
      maxWaitSeconds: 3600,
      trustProxy: false,
      limits: DEFAULT_LIMITS,
      setup: DEFAULT_SETUP,
      chains: new Map([[chainId, { ...sepolia, rpcUrl: chain.url, pollMs: 50, gasRules: HARDFORK === 'osaka' ? MAINNET_RULES : SEPOLIA_RULES }]]),
    }
    r = relayer(config)
  }, 600_000)

  afterAll(() => {
    r?.store.close()
    chain?.stop()
  })

  const refused = (p: Promise<unknown>, what: RegExp, status?: number) =>
    expect(p).rejects.toSatisfy((e: unknown) => e instanceof Refused && what.test(e.message) && (status === undefined || e.status === status))

  it('keeps an operation once it would apply, and refuses another under its number', async () => {
    const m = new AdminMember()
    const hand = (operations: { number: number; call: Hex }[]) => putAdminOps(r, { chainId, firstAdmin: m.firstAdmin, operations })
    const op1 = m.setSlotCall()
    // nothing handed in yet: no list, and no first admin key
    expect(adminOps(r, m.owner)).toEqual({ owner: m.owner, operations: [] })
    // no owner on the chain yet: its creation and operation 1 are simulated
    const list = await hand([{ number: 1, call: op1 }])
    expect(list.owner).toBe(m.owner)
    // the owner's first admin key is served with its list from now on (#14)
    expect(list.firstAdmin).toEqual({ verifier: getAddress(m.firstAdmin.verifier), key: m.firstAdmin.key.toLowerCase() })
    expect(list.operations.map((o) => [o.number, o.call, o.chainId])).toEqual([[1, op1, chainId]])
    // the same operation again (a browser handing it in once more): the list stays
    expect((await hand([{ number: 1, call: op1 }])).operations).toHaveLength(1)
    // another operation under 1, signed by the same admin key: the first keeps the number
    const other1 = m.operationCall(1, 2, someKey())
    await refused(hand([{ number: 1, call: other1 }]), /operation 1 of 0x[0-9a-fA-F]{40} is already another operation here/, 409)
    // 3 with nothing under 2: refused
    const key2 = someKey()
    const op2 = m.operationCall(2, 2, key2)
    await refused(hand([{ number: 3, call: m.operationCall(3, 3, someKey()) }]), /operation 2 is missing/)
    // 2, alone: simulated after the list's 1
    expect((await hand([{ number: 2, call: op2 }])).operations.map((o) => o.number)).toEqual([1, 2])
    // an operation signed for 4, handed in as 3: it wouldn't apply
    await refused(hand([{ number: 3, call: m.operationCall(4, 3, someKey()) }]), /operations 1 to 3 wouldn’t apply/)
    // a call that isn't an admin operation
    await refused(hand([{ number: 3, call: '0x811adf4f' }]), /neither setSlot nor update/)
    expect(r.store.adminOps(m.owner).map((o) => o.number)).toEqual([1, 2])
    expect(opContent(op1)).not.toBe(opContent(other1))
  })

  it('a setup refuses an operation the list holds another one for, and adds its own', async () => {
    const m = new AdminMember()
    const safe = await chain.safe([m.owner], 1)
    await chain.send(chain.deployer, safe, '0x', parseEther('0.01'))
    // another browser of this owner handed in operation 1 first
    await putAdminOps(r, { chainId, firstAdmin: m.firstAdmin, operations: [{ number: 1, call: m.operationCall(1, 2, someKey()) }] })
    await refused(setup(r, m.setupRequest(chainId, safe)), /operation 1 of 0x[0-9a-fA-F]{40} is another one at this relayer/, 409)

    // a member whose list is empty: the setup's operation joins it, and is sent
    const n = new AdminMember()
    const safe2 = await chain.safe([n.owner], 1)
    await chain.send(chain.deployer, safe2, '0x', parseEther('0.01'))
    const req = n.setupRequest(chainId, safe2)
    const rec = await setup(r, req)
    expect(r.store.adminOps(n.owner).map((o) => [o.number, o.call])).toEqual([[1, req.operations[0]]])
    const sender = new Sender(r, r.chains.get(chainId)!, { log: () => {} })
    for (let i = 0; i < 6 && r.store.getSetup(rec.id)!.status !== 'included'; i++) await sender.tick()
    expect(r.store.getSetup(rec.id)!.status).toBe('included')
    // the chain has applied 1: handing it in again keeps nothing new; 2 is simulated from the chain
    const op2 = n.operationCall(2, 2, someKey())
    const list = await putAdminOps(r, { chainId, firstAdmin: n.firstAdmin, operations: [{ number: 1, call: req.operations[0] }, { number: 2, call: op2 }] })
    expect(list.operations.map((o) => o.number)).toEqual([1, 2])
  })

  it('sends an owner’s operations at once, and the owner’s next transaction pays them back', async () => {
    const sender = new Sender(r, r.chains.get(chainId)!, { log: () => {} })
    const done = async (id: Hex) => {
      for (let i = 0; i < 6 && r.store.getSetup(id)!.status !== 'included'; i++) await sender.tick()
      const rec = r.store.getSetup(id)!
      expect(rec.status, rec.reason).toBe('included')
      return rec
    }
    const word = async (owner: Hex, key: Hex) => BigInt((await chain.client.getStorageAt({ address: getAddress(owner), slot: key })) ?? 0)
    const m = new AdminMember('browser')
    const safe = await chain.safe([m.owner], 1)
    await chain.send(chain.deployer, safe, '0x', parseEther('0.01'))
    // no owner on the chain yet: its operations go with its first setup
    await refused(applyOps(r, { chainId, owner: m.owner }), /isn’t on .* yet/)
    const first = await done((await setup(r, m.setupRequest(chainId, safe))).id)
    await refused(applyOps(r, { chainId, owner: m.owner }), /has applied every operation of 0x[0-9a-fA-F]{40} that this relayer holds \(1\)/)

    // a second device's key into slot 2, then that slot emptied: the lost device's case
    await putAdminOps(r, { chainId, firstAdmin: m.firstAdmin, operations: [{ number: 2, call: m.operationCall(2, 2, someKey()) }] })
    await putAdminOps(r, { chainId, firstAdmin: m.firstAdmin, operations: [{ number: 3, call: m.emptyCall(3, 2) }] })
    const asked = await applyOps(r, { chainId, owner: m.owner })
    expect(asked).toMatchObject({ status: 'waiting', owner: m.owner, safe: zeroAddress })
    // asked again before it is sent: the same record
    expect((await applyOps(r, { chainId, owner: m.owner })).id).toBe(asked.id)
    // a setup of the owner in another Safe meanwhile: its operations would clash on the chain
    const safe2 = await chain.safe([m.owner], 1)
    await chain.send(chain.deployer, safe2, '0x', parseEther('0.01'))
    await refused(setup(r, m.setupRequest(chainId, safe2)), /admin operations are on their way/, 409)
    const applied = await done(asked.id)
    expect(low24(await word(m.owner, COUNTER_WORD))).toBe(3)
    expect([await word(m.owner, slotWord(2)), await word(m.owner, toHex(5, { size: 32 }))]).toEqual([0n, 0n])
    const receipt = await chain.client.getTransactionReceipt({ hash: applied.txHashes.at(-1)! })
    console.log(`operations 2 and 3 sent alone (setSlot, then empty): ${receipt.gasUsed} gas`)

    // the owner owes both: its setup in the Safe, and its operations sent alone
    expect(r.store.debtFor(chainId, safe, [m.owner]).wei).toBe(first.gasCost! + applied.gasCost!)
    const q = await quote(r, { chainId, safe, to: '0x000000000000000000000000000000000000bEEF', value: '1000', currency: 'ETH' })
    expect(BigInt(q.debt)).toBe(first.gasCost! + applied.gasCost!)
    const tx = p.safeTx(q.safeTx)
    const t = await handIn(r, { chainId, safe, safeTx: q.safeTx, signatures: pack([{ owner: m.owner, data: m.sign(chainId, safe, tx), contract: true }]) })
    expect(new Set(t.debtSetups)).toEqual(new Set([first.id, applied.id]))
    // while it is on its way, nothing more is owed: a second transaction wouldn't pay the same again
    expect(r.store.debtFor(chainId, safe, [m.owner]).wei).toBe(0n)
    for (let i = 0; i < 6 && r.store.get(t.id)!.status !== 'included'; i++) await sender.tick()
    expect(r.store.get(t.id)!.status, r.store.get(t.id)!.reason).toBe('included')
    expect([r.store.getSetup(first.id)!.paidBy, r.store.getSetup(applied.id)!.paidBy]).toEqual([t.id, t.id])
    expect(r.store.debtFor(chainId, safe, [m.owner]).wei).toBe(0n)
  })

  it('sends operations only for an owner it has set up in a Safe', async () => {
    // an owner made and enrolled by someone else's transactions, not by this relayer
    const n = new AdminMember('browser')
    const safe = await chain.safe([n.owner], 1)
    await n.enrol(chain, safe)
    await putAdminOps(r, { chainId, firstAdmin: n.firstAdmin, operations: [{ number: 2, call: n.emptyCall(2, 1) }] })
    await refused(applyOps(r, { chainId, owner: n.owner }), /hasn’t set 0x[0-9a-fA-F]{40} up in a Safe/)
    await refused(applyOps(r, { chainId: 1, owner: n.owner }), /chain/)
  })

  it('serves an owner’s list, and takes operations over HTTP', async () => {
    const m = new AdminMember()
    const http = server(r, () => {})
    await new Promise<void>((res) => http.listen(0, '127.0.0.1', res))
    const url = `http://127.0.0.1:${(http.address() as AddressInfo).port}`
    try {
      expect(await (await fetch(`${url}/admin-operations/${m.owner}`)).json()).toEqual({ owner: m.owner, operations: [] })
      const op1 = m.setSlotCall()
      const post = (body: object) => fetch(`${url}/admin-operations`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
      const ok = await post({ chainId, firstAdmin: m.firstAdmin, operations: [{ number: 1, call: op1 }] })
      expect(ok.status).toBe(200)
      const got = await (await fetch(`${url}/admin-operations/${m.owner.toLowerCase()}`)).json()
      expect(got.operations).toMatchObject([{ number: 1, call: op1, chainId }])
      const clash = await post({ chainId, firstAdmin: m.firstAdmin, operations: [{ number: 1, call: m.operationCall(1, 2, someKey()) }] })
      expect(clash.status).toBe(409)
      expect((await clash.json()).error).toMatch(/already another operation here/)
    } finally {
      http.close()
    }
  })
})
