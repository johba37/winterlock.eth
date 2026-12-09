// The owners' lists of admin operations (admin-ops.ts, #28), on a local fork of Sepolia: AdminOwner's
// code, its key verifier, the deterministic deployment proxy and Multicall3 as deployed there. An
// operation is kept once it would apply after the chain's counter and the list's earlier ones;
// another operation under a kept number is refused, by the list and by a setup; a setup's own
// operations join the list; the list is served over HTTP.
// Runs only with RELAYER_FORK_URL (e.g. https://ethereum-sepolia-rpc.publicnode.com) and the phone
// example; nothing is sent to Sepolia itself.

import type { AddressInfo } from 'node:net'
import { type Hex, parseEther, toHex } from 'viem'
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { opContent, putAdminOps } from '../src/admin-ops.ts'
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
    // no owner on the chain yet: its creation and operation 1 are simulated
    const list = await hand([{ number: 1, call: op1 }])
    expect(list.owner).toBe(m.owner)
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
