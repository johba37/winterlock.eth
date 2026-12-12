// Find your Safes on the owner's screen (screens/find-safes.tsx), on a local fork of Sepolia with
// the relayer's build running against it and Safe's service played by fake-service.ts:
//   - before any click, the panel names who gets the owner's address, and nothing is asked;
//   - "Ask the relayer", before the relayer has served the owner: a build without the list says it
//     doesn't list Safes by owner (404), one with it finds none; the panel goes on working;
//   - "Ask Safe's service": its owners list names two Safes; the one whose owners on chain include
//     the owner is offered, under the warning that anyone can add the owner, the other (the owner
//     removed) isn't;
//   - "Add" on it, with no keys of this browser enrolled there: the join flow for it, its address
//     and chain filled in, and nothing asked of the relayer until the member's click there; joined,
//     it is in the list;
//   - "Search the chain": Safe v1.4.1's AddedOwner event finds the team Safe that added the owner,
//     and the owner's Enrolled event too, with the blocks searched said;
//   - the list without it, this browser's keys still enrolled there: "Add" adds it, as before;
//   - Safe's service switched off: it isn't offered, and the panel says why.
// With a relayer build that lists Safes by owner, a second test:
//   - a browser joins a team Safe through the relayer, and another Safe's other owner queues a
//     transaction there at the relayer: "Ask the relayer" finds both, labelled as its, each checked
//     on chain; "Add" on the one where this browser has no keys opens the join flow;
//   - the list emptied, this browser's keys still enrolled in the team Safe: "Add" adds it.
// Spends nothing: nothing is sent to Sepolia itself.
//
// Runs only with E2E_FORK_URL (e.g. https://ethereum-sepolia-rpc.publicnode.com), anvil and the
// relayer's build.

import { type Page, expect, test } from '@playwright/test'
import { type Address, createPublicClient, encodeFunctionData, http, parseAbi, zeroAddress } from 'viem'
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts'
import { execCalldata, safeTx } from '../src/lib/safe'
import { newWords, pairHere, tid, useRelayer } from './admin'
import { FakeService } from './fake-service'
import { LocalChain, useLocalRpc } from './local'
import { TestRelayer, haveRelayerBuild } from './relayer'

const FORK = process.env.E2E_FORK_URL
const SERVICE = 'https://api.safe.global/tx-service/sep/api'
const OWNERS = parseAbi(['function addOwnerWithThreshold(address owner, uint256 threshold)'])
const OWNERS_LIST = '/queue/11155111/api/v2/owners/'

/** Whether the relayer's build lists Safes by owner: one without the list answers 404. */
async function listsByOwner(url: string) {
  return (await fetch(`${url}${OWNERS_LIST}${privateKeyToAccount(generatePrivateKey()).address}/safes/`)).status === 200
}

/** This browser's list of Safes emptied, as if it hadn't added any. */
const emptyList = (p: Page) =>
  p.evaluate(
    () =>
      new Promise<void>((ok, no) => {
        const r = indexedDB.open('winterlock')
        r.onsuccess = () => {
          const t = r.result.transaction('settings', 'readwrite')
          t.objectStore('settings').put({ key: 'adminSafes', value: [] })
          t.oncomplete = () => (r.result.close(), ok())
          t.onerror = () => no(t.error)
        }
      }),
  )

test.describe('AdminOwner: find your Safes', () => {
  const chain = new LocalChain()
  const relayer = new TestRelayer()
  let lists = false

  test.beforeAll(async () => {
    test.skip(!FORK || !haveRelayerBuild(), 'needs E2E_FORK_URL and the relayer’s build')
    await chain.fork(FORK!)
    await relayer.start(chain)
    lists = await listsByOwner(relayer.url)
  })

  test.afterAll(async ({}, info) => {
    if (info.status !== 'passed' && relayer.log) console.log(`the relayer said:\n${relayer.log}`)
    relayer.stop()
    chain.stop()
  })

  test('only on a click: Safe’s service’s list and the chain’s events, each checked on chain; Add opens the join flow', async ({ browser, baseURL }) => {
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

    // what this browser asks of the relayer's list
    const listed: string[] = []
    p.on('request', (r) => {
      if (r.url().startsWith(`${relayer.url}${OWNERS_LIST}`)) listed.push(r.url())
    })

    // before a click: who gets what, and nothing asked
    await p.goto(`${baseURL}/#/owner`)
    await expect(tid(p, 'find-safes')).toBeVisible()
    await expect(tid(p, 'find-relayer-says')).toContainText(owner.slice(0, 10))
    await expect(tid(p, 'find-relayer-says')).toContainText(relayer.url)
    await expect(tid(p, 'find-service-says')).toContainText(owner.slice(0, 10))
    await expect(tid(p, 'find-chain-says')).toContainText('127.0.0.1')
    expect(asked).toEqual([])
    expect(listed).toEqual([])

    // the relayer, offered first, hasn't served this owner: a build without the list says so (404),
    // one with it finds nothing; Safe's service isn't asked
    await tid(p, 'find-relayer').click()
    await expect(tid(p, 'find-results')).toHaveAttribute('data-way', 'relayer', { timeout: 60_000 })
    expect(listed).toEqual([`${relayer.url}${OWNERS_LIST}${owner}/safes/?limit=100`])
    await expect(tid(p, 'find-chain-11155111')).toContainText(lists ? 'No Safe found.' : 'This relayer doesn’t list Safes by owner.')
    await expect(tid(p, 'found-safe')).toHaveCount(0)
    expect(asked).toEqual([])

    // what this browser asks of the relayer's setups
    const setups: string[] = []
    p.on('request', (r) => {
      if (r.method() === 'POST' && r.url().startsWith(`${relayer.url}/setup`)) setups.push(r.url())
    })

    // Safe's service: the team Safe offered under the warning, the other one not offered
    await tid(p, 'find-service').click()
    await expect(tid(p, 'find-results')).toHaveAttribute('data-way', 'service', { timeout: 60_000 })
    expect(asked).toEqual([`${SERVICE}/v2/owners/${owner}/safes/?limit=100`])
    await expect(p.locator(`[data-testid="found-safe"][data-safe="${other}"]`)).toHaveAttribute('data-listed', 'false')
    await expect(p.locator(`[data-testid="found-safe"][data-safe="${other}"]`).getByTestId('found-not-offered')).toContainText('doesn’t list your owner now')
    const found = p.locator(`[data-testid="found-safe"][data-safe="${team}"]`)
    await expect(found).toHaveAttribute('data-listed', 'true')
    await expect(tid(p, 'find-anyone-adds')).toHaveText('Anyone can add your owner to a Safe of theirs without asking you. Add only a Safe you know.')
    const before = await tid(p, 'joined-safe').count()

    // "Add", no keys of this browser there: the join flow for it, on its chain, nothing asked yet
    await found.getByTestId('found-add').click()
    await expect(tid(p, 'admin-join')).toBeVisible()
    expect(new URL(p.url()).hash).toBe(`#/join/${team}/11155111`)
    await expect(tid(p, 'join-safe-input')).toHaveValue(team)
    await expect(tid(p, 'join-state')).toHaveAttribute('data-state', 'ready', { timeout: 30_000 })
    expect(setups).toEqual([])
    // the member's click there: set up, and then in the list
    await tid(p, 'join-ask').click()
    await expect(tid(p, 'join-state')).toHaveAttribute('data-state', 'joined', { timeout: 300_000 })
    expect(setups).toHaveLength(1)
    await p.goto(`${baseURL}/#/owner`)
    await expect(tid(p, 'joined-safe')).toHaveCount(before + 1)

    // the chain: the AddedOwner event finds it too, and the owner's Enrolled event; in the list
    await tid(p, 'find-chain').click()
    await expect(tid(p, 'find-results')).toHaveAttribute('data-way', 'chain', { timeout: 300_000 })
    const onChain = p.locator(`[data-testid="found-safe"][data-safe="${team}"]`)
    await expect(onChain).toContainText('it added your owner')
    await expect(onChain).toContainText('your owner has keys enrolled there')
    await expect(onChain).toHaveAttribute('data-have', 'true')
    await expect(tid(p, 'searched-added')).toBeVisible()
    await expect(tid(p, 'searched-enrolled')).toBeVisible()
    expect(asked).toHaveLength(1)

    // this browser's list without it, its keys there still enrolled: "Add" adds it, as before
    await emptyList(p)
    await p.reload()
    await expect(tid(p, 'joined-safe')).toHaveCount(0)
    await tid(p, 'find-service').click()
    await expect(tid(p, 'find-results')).toHaveAttribute('data-way', 'service', { timeout: 60_000 })
    const again = p.locator(`[data-testid="found-safe"][data-safe="${team}"]`)
    await expect(again).toHaveAttribute('data-have', 'false')
    await again.getByTestId('found-add').click()
    await expect(again.getByTestId('found-open')).toBeVisible({ timeout: 30_000 })
    expect(new URL(p.url()).hash).toBe('#/owner')
    await expect(tid(p, 'joined-safe')).toHaveCount(1)
    expect(setups).toHaveLength(1)
    expect(asked).toHaveLength(2)

    // Safe's service switched off: not offered, and said why
    await p.goto(`${baseURL}/#/settings`)
    await tid(p, 'service-switch-safe-service').uncheck()
    await p.goto(`${baseURL}/#/owner`)
    await expect(tid(p, 'find-service-off')).toBeVisible()
    await expect(tid(p, 'find-service')).toHaveCount(0)
    expect(asked).toHaveLength(2)
    expect(listed).toHaveLength(1)
    // "switched off in Settings" leads to the switch
    await tid(p, 'find-service-switch').click()
    await expect(tid(p, 'service-switch-safe-service')).toBeInViewport()
  })

  test('“Ask the relayer”: the Safes it served with the owner, each checked on chain; Add as before', async ({ browser, baseURL }) => {
    test.skip(!lists, 'needs a relayer build that lists Safes by owner')
    test.setTimeout(600_000)
    const svc = new FakeService(chain.client() as any, await chain.client().getBlockNumber())
    const p = await (await browser.newContext()).newPage()
    await svc.install(p)
    await useLocalRpc(p, baseURL!, chain.url)
    await useRelayer(p, baseURL!, relayer.url)
    const { owner } = await newWords(p, baseURL!)
    await pairHere(p, 1)

    // Safes of bob's that add the owner
    const bob = privateKeyToAccount(generatePrivateKey())
    const withOwner = async (salt: bigint) => {
      const safe: Address = await chain.createSafe([bob.address], salt)
      const add = encodeFunctionData({ abi: OWNERS, functionName: 'addOwnerWithThreshold', args: [owner, 1n] })
      await chain.send(safe, execCalldata(safeTx({ to: safe, data: add, nonce: 0n }), await bob.sign({ hash: await chain.hashOf(safe, safe, 0n, add, 0, 0) })))
      return safe
    }
    const team = await withOwner(71n)

    const listed: string[] = []
    const setups: string[] = []
    p.on('request', (r) => {
      if (r.url().startsWith(`${relayer.url}${OWNERS_LIST}`)) listed.push(r.url())
      if (r.method() === 'POST' && r.url().startsWith(`${relayer.url}/setup`)) setups.push(r.url())
    })

    // joined through the relayer: it sets the owner up in the team Safe
    await p.goto(`${baseURL}/#/join/${team}/11155111`)
    await expect(tid(p, 'join-state')).toHaveAttribute('data-state', 'ready', { timeout: 30_000 })
    await tid(p, 'join-ask').click()
    await expect(tid(p, 'join-state')).toHaveAttribute('data-state', 'joined', { timeout: 300_000 })
    expect(setups).toHaveLength(1)
    // the relayer keeps the owner for the Safe once its sender has followed the setup to its
    // receipt, a moment after the browser sees it on chain
    await expect.poll(async () => (await relayer.get(`${OWNERS_LIST}${owner}/safes/`)).count, { timeout: 60_000 }).toBe(1)

    // a second Safe adds the owner, and bob queues a transaction there at the relayer: it knows that
    // Safe now too, where this browser has no keys enrolled
    const second = await withOwner(72n)
    const hash = await chain.hashOf(second, second, 0n, '0x', 0, 1)
    const fields = { to: second, value: '0', data: null, operation: 0, safeTxGas: '0', baseGas: '0', gasPrice: '0', gasToken: zeroAddress, refundReceiver: zeroAddress, nonce: '1' }
    await relayer.post(`/queue/11155111/api/v2/safes/${second}/multisig-transactions/`, { ...fields, contractTransactionHash: hash, sender: bob.address, signature: await bob.sign({ hash }) })

    // both listed by the relayer, each checked on chain; the joined one is in this browser's list
    await p.goto(`${baseURL}/#/owner`)
    await tid(p, 'find-relayer').click()
    await expect(tid(p, 'find-results')).toHaveAttribute('data-way', 'relayer', { timeout: 60_000 })
    expect(listed).toEqual([`${relayer.url}${OWNERS_LIST}${owner}/safes/?limit=100`])
    await expect(tid(p, 'found-safe')).toHaveCount(2)
    const joined = p.locator(`[data-testid="found-safe"][data-safe="${team}"]`)
    const other = p.locator(`[data-testid="found-safe"][data-safe="${second}"]`)
    await expect(joined).toContainText('listed by the relayer')
    await expect(joined).toHaveAttribute('data-have', 'true')
    await expect(other).toContainText('listed by the relayer')
    await expect(other).toHaveAttribute('data-listed', 'true')
    await expect(other).toHaveAttribute('data-have', 'false')
    await expect(tid(p, 'find-anyone-adds')).toBeVisible()

    // "Add" where this browser has no keys enrolled: the join flow for it, nothing asked yet
    await other.getByTestId('found-add').click()
    await expect(tid(p, 'admin-join')).toBeVisible()
    expect(new URL(p.url()).hash).toBe(`#/join/${second}/11155111`)
    await expect(tid(p, 'join-safe-input')).toHaveValue(second)
    expect(setups).toHaveLength(1)

    // the list emptied, this browser's keys still enrolled in the team Safe: "Add" adds it
    await p.goto(`${baseURL}/#/owner`)
    await emptyList(p)
    await p.reload()
    await expect(tid(p, 'joined-safe')).toHaveCount(0)
    await tid(p, 'find-relayer').click()
    await expect(tid(p, 'find-results')).toHaveAttribute('data-way', 'relayer', { timeout: 60_000 })
    const again = p.locator(`[data-testid="found-safe"][data-safe="${team}"]`)
    await expect(again).toHaveAttribute('data-have', 'false')
    await again.getByTestId('found-add').click()
    await expect(again.getByTestId('found-open')).toBeVisible({ timeout: 30_000 })
    expect(new URL(p.url()).hash).toBe('#/owner')
    await expect(tid(p, 'joined-safe')).toHaveCount(1)
    expect(setups).toHaveLength(1)
    expect(listed).toHaveLength(2)
  })
})
