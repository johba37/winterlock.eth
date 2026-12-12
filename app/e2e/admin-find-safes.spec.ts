// Find your Safes on the owner's screen (screens/find-safes.tsx), on a local fork of Sepolia with
// the relayer's build running against it and Safe's service played by fake-service.ts:
//   - before any click, the panel names who gets the owner's address (the address once, each way's
//     details folded), and nothing is asked;
//   - "Ask the relayer", before the relayer has served the owner: a build without the list says it
//     doesn't list Safes by owner (404), one with it finds none and says what it knows; either way
//     the answer sits under its button, labelled as the relayer's, with links to the other two ways;
//   - "Ask Safe's service", from there: its owners list names two Safes; the one whose owners on
//     chain include the owner is offered, under the warning that anyone can add the owner, with its
//     owners (each kept on one line), threshold and balance as the chain says; the other (the owner
//     removed) isn't; the list moves under the service's button, the relayer's answer stays,
//     labelled, and a link to the chain search, the way not asked yet, follows;
//   - "Add" on it, with no keys of this browser enrolled there: the join flow for it, its address
//     and chain filled in, the screen led by the Safe with the address field folded away, setting up
//     the main action and "Check" a secondary one, and nothing asked of the relayer until the
//     member's click there; joined, the title says so, the switcher names it at once, it is in the
//     list, at the top of the owner's screen, and making the member's own wallet is a secondary step;
//   - back on the owner's screen, the earlier answers are still there, the joined Safe first and
//     marked as the member's own, with "Open" for "Add";
//   - "Search the chain": Safe v1.4.1's AddedOwner event finds the team Safe that added the owner,
//     and the owner's Enrolled event too, the time searched said once for both searches, with no
//     block numbers, numbers of requests or endpoint's own words, and what to do about older Safes
//     with its link; with a relayer that lists Safes by owner, asking it next lists the team Safe
//     once, with every way;
//   - at 360 px, the panel's width, and at 320 px, nothing is wider than the page wherever Safes
//     are listed, and each listed Safe's short address is whole: never cut by its row, the button
//     beside it going under it where there is no room (#97);
//   - the list without it, this browser's keys still enrolled there: "Add" adds it, as before;
//   - Safe's service switched off: it isn't offered, and the panel says why.
// With a relayer build that lists Safes by owner, a second test:
//   - a browser joins a team Safe through the relayer, and another Safe's other owner queues a
//     transaction there at the relayer: "Ask the relayer" finds both, labelled as its, each checked
//     on chain; "Add" on the one where this browser has no keys opens the join flow;
//   - the list emptied, this browser's keys still enrolled in the team Safe: "Add" adds it.
// Spends nothing: nothing is sent to Sepolia itself. E2E_SHOTS=<dir> keeps pictures at 360 and
// 320 px.
//
// Runs only with E2E_FORK_URL (e.g. https://ethereum-sepolia-rpc.publicnode.com), anvil and the
// relayer's build.

import { mkdirSync } from 'node:fs'
import { join as joinPath } from 'node:path'
import { type Page, expect, test } from './fixtures'
import { type Address, createPublicClient, encodeFunctionData, http, parseAbi, zeroAddress } from 'viem'
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts'
import { execCalldata, safeTx } from '../src/lib/safe'
import { newWords, pairHere, tid, useRelayer } from './admin'
import { FakeService } from './fake-service'
import { LocalChain, useLocalRpc } from './local'
import { TestRelayer, haveRelayerBuild } from './relayer'

const FORK = process.env.E2E_FORK_URL
const SHOTS = process.env.E2E_SHOTS
/** The side panel's width. */
const PANEL = { width: 360, height: 800 }

/** The widths checked: the side panel's 360 px, and 320 px. The side panel loses about 15 px to
 * its own scroll bar, which the test's browser hides, and 320 px is the narrowest Chrome lets it be. */
const WIDTHS = [PANEL.width, 320]

/** Pictures of Find your Safes, or of the whole page where it isn't shown, at each width, where
 * E2E_SHOTS names a folder: {name}-360.png and {name}-320.png. */
async function shot(p: Page, name: string) {
  if (!SHOTS) return
  mkdirSync(SHOTS, { recursive: true })
  for (const width of WIDTHS) {
    await p.setViewportSize({ ...PANEL, width })
    const find = p.getByTestId('find-safes')
    const path = joinPath(SHOTS, `${name}-${width}.png`)
    if (await find.count()) await find.screenshot({ path })
    else await p.screenshot({ path, fullPage: true })
  }
  await p.setViewportSize(PANEL)
}

/** At each width: nothing on the page is wider than the panel, so no scroll bar across it (before
 * #82 a listed Safe kept the page at 345 px); and each listed Safe's short address is whole (#97):
 * not cut by its own box, ending in the address's last characters, inside its row. */
async function noSideScroll(p: Page) {
  for (const width of WIDTHS) {
    await p.setViewportSize({ ...PANEL, width })
    await expect.poll(() => p.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width)
    const cut = await p.getByTestId('found-address').evaluateAll((l) =>
      l.flatMap((e) => {
        const row = e.closest('[data-testid="found-safe"]')!
        const safe = row.getAttribute('data-safe')!
        const [a, r] = [e.getBoundingClientRect(), row.getBoundingClientRect()]
        const whole = e.scrollWidth <= e.clientWidth
        const ends = (e.textContent ?? '').endsWith(safe.slice(-8))
        const inside = a.left >= r.left - 0.5 && a.right <= r.right + 0.5
        return whole && ends && inside ? [] : [{ safe, text: e.textContent, scrollWidth: e.scrollWidth, clientWidth: e.clientWidth, ends, inside }]
      }),
    )
    expect(cut, `short addresses cut at ${width} px`).toEqual([])
  }
  await p.setViewportSize(PANEL)
}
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
    const p = await (await browser.newContext({ viewport: PANEL })).newPage()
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

    // before a click: who gets what, the owner's address named once, each way's details folded;
    // nothing asked
    await p.goto(`${baseURL}/#/owner`)
    await expect(tid(p, 'find-safes')).toBeVisible()
    await expect(tid(p, 'find-intro')).toContainText(owner.slice(0, 10))
    await expect(tid(p, 'find-relayer-says')).toContainText(relayer.url)
    await expect(tid(p, 'find-chain-says')).toContainText('127.0.0.1')
    for (const way of ['relayer', 'service', 'chain']) {
      await expect(tid(p, `find-${way}-says`)).not.toContainText(owner.slice(0, 10))
      await expect(tid(p, `find-${way}-more`)).not.toHaveAttribute('open')
    }
    await expect(tid(p, 'find-results')).toHaveCount(0)
    expect(asked).toEqual([])
    expect(listed).toEqual([])

    // the relayer, offered first, hasn't served this owner: a build without the list says so (404),
    // one with it finds nothing and says what it knows; under its button, with the other two ways;
    // Safe's service isn't asked
    await tid(p, 'find-relayer').click()
    await expect(tid(p, 'find-results')).toHaveAttribute('data-way', 'relayer', { timeout: 60_000 })
    expect(listed).toEqual([`${relayer.url}${OWNERS_LIST}${owner}/safes/?limit=100`])
    await expect(tid(p, 'find-chain-11155111')).toHaveAttribute('data-state', lists ? 'none' : 'error')
    await expect(tid(p, 'relayer-none')).toHaveCount(lists ? 1 : 0)
    await expect(p.locator('[data-testid="find-relayer"] ~ [data-testid="find-results"]')).toHaveCount(1)
    await expect(tid(p, 'other-ways')).toHaveAttribute('data-ways', 'service chain')
    await expect(tid(p, 'other-way-service')).toBeVisible()
    await expect(tid(p, 'other-way-chain')).toBeVisible()
    await expect(tid(p, 'found-safe')).toHaveCount(0)
    expect(asked).toEqual([])
    await shot(p, '01-relayer-answer')

    // what this browser asks of the relayer's setups
    const setups: string[] = []
    p.on('request', (r) => {
      if (r.method() === 'POST' && r.url().startsWith(`${relayer.url}/setup`)) setups.push(r.url())
    })

    // Safe's service, from the relayer's answer: the team Safe offered under the warning, with what
    // the chain says of it; the other one not offered; the one list now under the service's button,
    // the relayer's answer still there
    await tid(p, 'other-way-service').click()
    await expect(tid(p, 'find-results')).toHaveAttribute('data-way', 'service', { timeout: 60_000 })
    expect(asked).toEqual([`${SERVICE}/v2/owners/${owner}/safes/?limit=100`])
    await expect(p.locator('[data-testid="find-service"] ~ [data-testid="find-results"]')).toHaveCount(1)
    await expect(p.locator('[data-testid="find-relayer"] ~ [data-testid="find-results"]')).toHaveCount(0)
    await expect(tid(p, 'find-results')).toHaveAttribute('data-ways', 'relayer service')
    // the relayer's earlier answer, labelled as its own; the chain search, not asked yet, linked
    await expect(p.locator('[data-testid="find-note"][data-way="relayer"]')).toHaveCount(1)
    await expect(p.locator('[data-testid="find-note"][data-way="relayer"] strong').first()).toHaveText('Answer from the relayer:')
    await expect(tid(p, 'other-ways')).toHaveAttribute('data-ways', 'chain')
    await expect(tid(p, 'other-way-chain')).toBeVisible()
    await expect(tid(p, 'other-way-relayer')).toHaveCount(0)
    await expect(p.locator(`[data-testid="found-safe"][data-safe="${other}"]`)).toHaveAttribute('data-listed', 'false')
    await expect(p.locator(`[data-testid="found-safe"][data-safe="${other}"]`).getByTestId('found-not-offered')).toBeVisible()
    await expect(p.locator(`[data-testid="found-safe"][data-safe="${other}"]`).getByTestId('found-add')).toHaveCount(0)
    const found = p.locator(`[data-testid="found-safe"][data-safe="${team}"]`)
    await expect(found).toHaveAttribute('data-listed', 'true')
    await expect(found).toHaveAttribute('data-sources', 'service')
    await expect(found).toHaveAttribute('data-threshold', '1')
    await expect(found).toHaveAttribute('data-owners', new RegExp(`${owner}.*${alice.address}|${alice.address}.*${owner}`))
    await expect(found).toHaveAttribute('data-balance', (10n ** 18n).toString())
    await expect(found.getByTestId('found-owners')).toBeVisible()
    // each owner on one line, at 360 px and at 320 px: "you", and alice's address cut short, whole
    // in its title
    const owners = found.locator('[data-testid="found-owners"] > .nowrap')
    await expect(owners).toHaveCount(2)
    await expect(owners.locator('code')).toHaveAttribute('title', alice.address)
    for (const width of [PANEL.width, 320]) {
      await p.setViewportSize({ ...PANEL, width })
      expect(await owners.evaluateAll((l) => l.map((e) => e.getClientRects().length))).toEqual([1, 1])
    }
    await p.setViewportSize(PANEL)
    await expect(found.getByTestId('found-balance')).toBeVisible()
    await noSideScroll(p)
    await shot(p, '02-service-answer')
    // exact words: the warning before adding a Safe found for the owner
    await expect(tid(p, 'find-anyone-adds')).toHaveText('Anyone can add your Winterlock signer to a Safe of theirs without asking you. Add only a Safe you know.')
    const before = await tid(p, 'joined-safe').count()

    // "Add", no keys of this browser there: the join flow for it, on its chain, nothing asked yet
    await found.getByTestId('found-add').click()
    await expect(tid(p, 'admin-join')).toBeVisible()
    expect(new URL(p.url()).hash).toBe(`#/join/${team}/11155111`)
    await expect(tid(p, 'join-safe-input')).toHaveValue(team)
    await expect(tid(p, 'join-state')).toHaveAttribute('data-state', 'ready', { timeout: 30_000 })
    // the screen leads with the Safe, its address field folded away under it
    await expect(tid(p, 'join-target')).toHaveAttribute('data-safe', team)
    await expect(tid(p, 'join-safe-input')).toBeHidden()
    await expect(p.locator('.screen-bar h1')).toHaveText('Join a Safe')
    // setting up is the main action, "Check" a secondary one; the Safe's balance beside its need
    await expect(tid(p, 'join-check')).toHaveClass(/secondary/)
    await expect(tid(p, 'join-ask')).not.toHaveClass(/secondary/)
    await expect(tid(p, 'join-cost')).toHaveAttribute('data-balance', (10n ** 18n).toString())
    await expect(tid(p, 'join-details')).not.toHaveAttribute('open')
    expect(setups).toEqual([])
    await noSideScroll(p)
    await shot(p, '03-join-ready')
    // the member's click there: set up; the switcher names it at once, and it is in the list
    await tid(p, 'join-ask').click()
    await expect(tid(p, 'join-state')).toHaveAttribute('data-state', 'joined', { timeout: 300_000 })
    expect(setups).toHaveLength(1)
    await expect(tid(p, 'safe-switch')).toHaveAttribute('data-safe', team)
    await expect(tid(p, 'open-safe')).toHaveClass(/\bbutton\b/)
    // the title follows: joined; the field stays folded
    await expect(p.locator('.screen-bar h1')).toHaveText('Safe joined')
    await expect(tid(p, 'join-safe-input')).toBeHidden()
    await noSideScroll(p)
    await shot(p, '04-joined')
    await p.goto(`${baseURL}/#/owner`)
    await expect(tid(p, 'joined-safe')).toHaveCount(before + 1)
    // the owner's screen leads with the member's Safes; their own wallet a secondary step
    await expect(p.locator('[data-testid="admin-home"] .panel').first()).toHaveAttribute('data-testid', 'your-safes')
    await expect(p.locator(`[data-testid="joined-safe"][data-safe="${team}"]`)).toBeVisible()
    await expect(tid(p, 'make-own')).toHaveClass(/secondary/)
    // this browser in plain words, the slot and operation numbers under Details
    await expect(tid(p, 'owner-device')).toHaveAttribute('data-slot', '1')
    await expect(tid(p, 'owner-device')).not.toContainText(/slot|operation/)
    await expect(tid(p, 'owner-device-details')).not.toHaveAttribute('open')
    // the earlier answers still there: the joined Safe first, marked as the member's own, "Open"
    // where "Add" was
    await expect(tid(p, 'find-results')).toHaveAttribute('data-ways', 'relayer service')
    await expect(tid(p, 'found-safe').first()).toHaveAttribute('data-safe', team)
    // the ways that answered say "again": their answers may be minutes old; the chain's doesn't yet
    await expect(tid(p, 'find-relayer')).toHaveAttribute('data-asked', 'yes')
    await expect(tid(p, 'find-service')).toHaveAttribute('data-asked', 'yes')
    await expect(tid(p, 'find-chain')).not.toHaveAttribute('data-asked', /./)
    await expect(found).toHaveAttribute('data-have', 'true')
    await expect(found.getByTestId('found-have')).toBeVisible()
    await expect(found.getByTestId('found-open')).toBeVisible()
    await expect(found.getByTestId('found-add')).toHaveCount(0)
    await noSideScroll(p)
    await shot(p, '05-owner-after-join')
    if (SHOTS) await p.screenshot({ path: joinPath(SHOTS, '05-owner-top.png') })

    // the chain: the AddedOwner event finds it too, and the owner's Enrolled event; in the list;
    // the time searched said, never the endpoint's own words
    await tid(p, 'find-chain').click()
    await expect(tid(p, 'find-results')).toHaveAttribute('data-way', 'chain', { timeout: 300_000 })
    const onChain = p.locator(`[data-testid="found-safe"][data-safe="${team}"]`)
    await expect(onChain).toHaveAttribute('data-how', /\badded\b/)
    await expect(onChain).toHaveAttribute('data-how', /\benrolled\b/)
    await expect(onChain).toHaveAttribute('data-have', 'true')
    await expect(onChain.getByTestId('found-add')).toHaveCount(0)
    // the chain search said once, for both its searches, labelled as the chain's answer
    await expect(tid(p, 'searched')).toHaveCount(1)
    await expect(tid(p, 'searched')).toHaveAttribute('data-added-from', /^\d+$/)
    await expect(tid(p, 'searched')).toHaveAttribute('data-enrolled-from', /^\d+$/)
    await expect(p.locator('[data-testid="find-note"][data-way="chain"] strong').first()).toHaveText('Answer from the chain:')
    // a fork serves the blocks it searched, so the time they cover is said; the saved chain state
    // (the default) has no blocks before its own, so there the time is left out, never made up
    if (FORK !== 'state') await expect(tid(p, 'searched')).toHaveAttribute('data-added-seconds', /^\d+$/)
    else await expect(tid(p, 'searched')).not.toHaveAttribute('data-added-seconds', /./)
    // stopped short of the chain's start: what to do about an older Safe, with its link
    if ((await tid(p, 'searched').getAttribute('data-added-complete')) === 'false') {
      await expect(tid(p, 'search-pointer-address')).toBeVisible()
      await expect(tid(p, 'search-join')).toHaveAttribute('href', '#/join')
    }
    await expect(tid(p, 'find-safes')).not.toContainText(/allnodes|Please specify|pruned history/i)
    // no block numbers or numbers of requests (wl-market's "limits how many requests" says neither)
    await expect(tid(p, 'find-safes')).not.toContainText(/\d+ requests|larger ranges|blocks \d/)
    // every way asked: no more links to other ways
    await expect(tid(p, 'other-ways')).toHaveCount(0)
    await noSideScroll(p)
    await shot(p, '06-chain-answer')
    expect(asked).toHaveLength(1)

    // a relayer that lists Safes by owner, once it has recorded the join: asked next, it lists the
    // team Safe too, which shows once, with both ways, under the relayer's button
    if (lists) {
      await expect.poll(async () => (await relayer.get(`${OWNERS_LIST}${owner}/safes/`)).count, { timeout: 60_000 }).toBe(1)
      await tid(p, 'find-relayer').click()
      await expect(tid(p, 'find-results')).toHaveAttribute('data-way', 'relayer', { timeout: 60_000 })
      await expect(onChain).toHaveCount(1)
      await expect(onChain).toHaveAttribute('data-sources', 'relayer service chain')
      await expect(tid(p, 'found-safe').first()).toHaveAttribute('data-safe', team)
      await expect(p.locator('[data-testid="find-relayer"] ~ [data-testid="find-results"]')).toHaveCount(1)
      expect(listed).toHaveLength(2)
      await noSideScroll(p)
      await shot(p, '07-relayer-again')
    }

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
    expect(listed).toHaveLength(lists ? 2 : 1)
    // "switched off in Settings" leads to the switch
    await tid(p, 'find-service-switch').click()
    await expect(tid(p, 'service-switch-safe-service')).toBeInViewport()
  })

  test('“Ask the relayer”: the Safes it served with the signer, each checked on chain; Add as before', async ({ browser, baseURL }) => {
    test.skip(!lists, 'needs a relayer build that lists Safes by signer')
    test.setTimeout(600_000)
    const svc = new FakeService(chain.client() as any, await chain.client().getBlockNumber())
    const p = await (await browser.newContext({ viewport: PANEL })).newPage()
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
    // the member's own Safe first, marked, whatever order the relayer gave
    await expect(tid(p, 'found-safe').first()).toHaveAttribute('data-safe', team)
    await expect(joined.getByTestId('found-have')).toBeVisible()
    await noSideScroll(p)
    const other = p.locator(`[data-testid="found-safe"][data-safe="${second}"]`)
    await expect(joined).toHaveAttribute('data-sources', 'relayer')
    await expect(joined).toHaveAttribute('data-have', 'true')
    await expect(joined.getByTestId('found-open')).toBeVisible()
    await expect(other).toHaveAttribute('data-sources', 'relayer')
    await expect(other).toHaveAttribute('data-listed', 'true')
    await expect(other).toHaveAttribute('data-have', 'false')
    // what the chain says of bob's Safe: bob and the owner, one signature
    await expect(other).toHaveAttribute('data-threshold', '1')
    await expect(other).toHaveAttribute('data-owners', new RegExp(`${owner}.*${bob.address}|${bob.address}.*${owner}`))
    await expect(other).toHaveAttribute('data-balance', (10n ** 18n).toString())
    await expect(tid(p, 'relayer-none')).toHaveCount(0)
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
