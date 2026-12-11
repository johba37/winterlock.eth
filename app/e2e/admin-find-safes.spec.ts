// Find your Safes on the owner's screen (screens/find-safes.tsx), on a local fork of Sepolia with
// the relayer's build running against it and Safe's service played by fake-service.ts:
//   - before any click, the panel names who gets the owner's address, and nothing is asked;
//   - "Ask Safe's service": its owners list names two Safes; the one whose owners on chain include
//     the owner is offered and added, the other (the owner removed) isn't;
//   - "Search the chain": Safe v1.4.1's AddedOwner event finds the team Safe that added the owner,
//     with the blocks searched said;
//   - Safe's service switched off: it isn't offered, and the panel says why.
// Spends nothing: nothing is sent to Sepolia itself.
//
// Runs only with E2E_FORK_URL (e.g. https://ethereum-sepolia-rpc.publicnode.com), anvil and the
// relayer's build.

import { expect, test } from '@playwright/test'
import { type Address, createPublicClient, encodeFunctionData, http, parseAbi } from 'viem'
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts'
import { execCalldata, safeTx } from '../src/lib/safe'
import { newWords, pairHere, tid, useRelayer } from './admin'
import { FakeService } from './fake-service'
import { LocalChain, useLocalRpc } from './local'
import { TestRelayer, haveRelayerBuild } from './relayer'

const FORK = process.env.E2E_FORK_URL
const SERVICE = 'https://api.safe.global/tx-service/sep/api'
const OWNERS = parseAbi(['function addOwnerWithThreshold(address owner, uint256 threshold)'])

test.describe('AdminOwner: find your Safes', () => {
  const chain = new LocalChain()
  const relayer = new TestRelayer()

  test.beforeAll(async () => {
    test.skip(!FORK || !haveRelayerBuild(), 'needs E2E_FORK_URL and the relayer’s build')
    await chain.fork(FORK!)
    await relayer.start(chain)
  })

  test.afterAll(async ({}, info) => {
    if (info.status !== 'passed' && relayer.log) console.log(`the relayer said:\n${relayer.log}`)
    relayer.stop()
    chain.stop()
  })

  test('only on a click: Safe’s service’s list and the chain’s AddedOwner events, each checked on chain', async ({ browser, baseURL }) => {
    test.setTimeout(600_000)
    const svc = new FakeService(chain.client() as any, await chain.client().getBlockNumber())
    const p = await (await browser.newContext()).newPage()
    await svc.install(p)
    await useLocalRpc(p, baseURL!, chain.url)
    await useRelayer(p, baseURL!, relayer.url)
    const { owner } = await newWords(p, baseURL!)
    await pairHere(p, 1)

    // past the fork's first block by more than the narrowest search: the fork's own blocks are
    // searched here, whatever Sepolia's public endpoint takes
    await createPublicClient({ transport: http(chain.url, { timeout: 300_000 }) }).request({ method: 'anvil_mine' as any, params: ['0x258'] as any })
    // a team Safe of alice's that adds the owner (AddedOwner), and one that doesn't list it
    const alice = privateKeyToAccount(generatePrivateKey())
    const team: Address = await chain.createSafe([alice.address], 61n)
    const add = encodeFunctionData({ abi: OWNERS, functionName: 'addOwnerWithThreshold', args: [owner, 1n] })
    const signed = await alice.sign({ hash: await chain.hashOf(team, team, 0n, add, 0, 0) })
    await chain.send(team, execCalldata(safeTx({ to: team, data: add, nonce: 0n }), signed))
    const other: Address = await chain.createSafe([alice.address], 62n)

    // Safe's service's owners list names both
    const asked: string[] = []
    await p.route(`${SERVICE}/v2/owners/**`, (r) => {
      asked.push(r.request().url())
      return r.fulfill({ status: 200, contentType: 'application/json', headers: { 'access-control-allow-origin': '*' }, body: JSON.stringify({ count: 2, next: null, previous: null, results: [{ address: team }, { address: other }] }) })
    })

    // before a click: who gets what, and nothing asked
    await p.goto(`${baseURL}/#/owner`)
    await expect(tid(p, 'find-safes')).toBeVisible()
    await expect(tid(p, 'find-service-says')).toContainText(owner.slice(0, 10))
    await expect(tid(p, 'find-chain-says')).toContainText('127.0.0.1')
    expect(asked).toEqual([])

    // Safe's service: the team Safe offered and added, the other one not offered
    await tid(p, 'find-service').click()
    await expect(tid(p, 'find-results')).toHaveAttribute('data-way', 'service', { timeout: 60_000 })
    expect(asked).toEqual([`${SERVICE}/v2/owners/${owner}/safes/?limit=100`])
    await expect(p.locator(`[data-testid="found-safe"][data-safe="${other}"]`)).toHaveAttribute('data-listed', 'false')
    await expect(p.locator(`[data-testid="found-safe"][data-safe="${other}"]`).getByTestId('found-not-offered')).toContainText('doesn’t list your owner now')
    const found = p.locator(`[data-testid="found-safe"][data-safe="${team}"]`)
    await expect(found).toHaveAttribute('data-listed', 'true')
    const before = await tid(p, 'joined-safe').count()
    await found.getByTestId('found-add').click()
    await expect(found.getByTestId('found-open')).toBeVisible()
    await expect(tid(p, 'joined-safe')).toHaveCount(before + 1)

    // the chain: the AddedOwner event finds it too, already in the list
    await tid(p, 'find-chain').click()
    await expect(tid(p, 'find-results')).toHaveAttribute('data-way', 'chain', { timeout: 300_000 })
    const onChain = p.locator(`[data-testid="found-safe"][data-safe="${team}"]`)
    await expect(onChain).toContainText('it added your owner')
    await expect(onChain).toHaveAttribute('data-have', 'true')
    await expect(tid(p, 'searched-added')).toBeVisible()
    await expect(tid(p, 'searched-enrolled')).toBeVisible()
    expect(asked).toHaveLength(1)

    // Safe's service switched off: not offered, and said why
    await p.goto(`${baseURL}/#/settings`)
    await tid(p, 'service-switch-safe-service').uncheck()
    await p.goto(`${baseURL}/#/owner`)
    await expect(tid(p, 'find-service-off')).toBeVisible()
    await expect(tid(p, 'find-service')).toHaveCount(0)
    expect(asked).toHaveLength(1)
  })
})
