// Joining a Safe under an AdminOwner (screens/admin-join.tsx), on a local fork of Sepolia with
// AdminOwner's code, its key verifier, the deployment proxy, Multicall3 and Safe v1.4.1 as deployed
// there, and the relayer's build (RELAYER_BUILD: e2e/relayer.ts) running against
// the fork. The phone is the `phone` example. A Safe that doesn't list the owner waits; one that does is joined: the browser
// makes its tree, the relayer creates the owner, applies operation 1 and enrols the tree, and the
// Safe owes the setup's gas. The screen says it in plain words, the key tree under Details, the
// Safe's balance beside the ETH the setup needs, and what its settings mean; once the Safe is read
// it leads the screen, the address field folded away; setting up is the main action, then opening
// the Safe; the title follows, and the switcher names the Safe as soon as it is joined.
// Spends nothing: nothing is sent to Sepolia itself.
//
// Runs only with E2E_FORK_URL (e.g. https://ethereum-sepolia-rpc.publicnode.com), the phone, anvil
// and the relayer's build.

import { expect, test } from './fixtures'
import { type Address, getAddress } from 'viem'
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts'
import { deviceRecord, havePhone, newAdminSeed, paste, phone, setUpBrowser, tid, useRelayer } from './admin'
import { LocalChain, useLocalRpc } from './local'
import { TestRelayer, haveRelayerBuild } from './relayer'

const FORK = process.env.E2E_FORK_URL

test.describe('AdminOwner: joining a Safe', () => {
  const chain = new LocalChain()
  const relayer = new TestRelayer()
  let relayerUrl = ''

  /** The relayer's own view of a setup (GET /setup/{id}). */
  const relayerGet = (path: string) => relayer.get(path)

  test.beforeAll(async () => {
    test.skip(!FORK || !havePhone() || !haveRelayerBuild(), 'needs E2E_FORK_URL, the phone example and the relayer’s build')
    await chain.fork(FORK!)
    await relayer.start(chain)
    relayerUrl = relayer.url
  })

  test.afterAll(async ({}, info) => {
    if (info.status !== 'passed' && relayer.log) console.log(`the relayer said:\n${relayer.log}`)
    relayer.stop()
    chain.stop()
  })

  test('waits for the signers, then the relayer sets it up', async ({ page, baseURL }) => {
    await useLocalRpc(page, baseURL!, chain.url)
    // the relayer: this run's, on the fork; before the pairing, which it must hold
    await page.goto(`${baseURL}/#/settings`)
    await tid(page, 'relayer-edit').click()
    await tid(page, 'relayer-input').fill(relayerUrl)
    await tid(page, 'relayer-save').click()
    await expect(tid(page, 'relayer-url')).toHaveText(relayerUrl)
    const owner = await setUpBrowser(page, baseURL!, newAdminSeed())
    await expect(tid(page, 'chain-11155111-status')).toHaveAttribute('data-status', 'not-created')

    // a Safe whose owners haven't added the owner yet
    const other = await chain.createSafe([privateKeyToAccount(generatePrivateKey()).address], 1n)
    await page.goto(`${baseURL}/#/join/${other}`)
    await expect(tid(page, 'join-state')).toHaveAttribute('data-state', 'not-listed', { timeout: 30_000 })
    await expect(tid(page, 'owner-address')).toHaveAttribute('data-value', owner)

    // a Safe that lists it and holds a little ETH, entered by hand
    // (createSafe gives it 1 ETH)
    const safe: Address = await chain.createSafe([owner], 2n)
    await page.goto(`${baseURL}/#/owner`)
    await tid(page, 'go-join').click()
    await tid(page, 'join-safe-input').fill(safe.toLowerCase())
    await expect(tid(page, 'join-check')).not.toHaveClass(/secondary/)
    await expect(page.locator('.screen-bar h1')).toHaveText('Join a Safe')
    await tid(page, 'join-check').click()
    await expect(tid(page, 'join-state')).toHaveAttribute('data-state', 'ready', { timeout: 30_000 })
    // the Safe leads the screen; the field and "Check" folded away under it
    await expect(tid(page, 'join-target')).toHaveAttribute('data-safe', getAddress(safe))
    await expect(tid(page, 'join-safe-input')).toBeHidden()
    await expect(tid(page, 'join-another')).not.toHaveAttribute('open')
    await expect(tid(page, 'join-another').locator('summary')).toHaveText('Check another Safe')
    await expect(tid(page, 'join-check')).toHaveClass(/secondary/)
    await expect(tid(page, 'join-keys')).toHaveAttribute('data-count', '512')
    await expect(tid(page, 'join-cost')).toHaveAttribute('data-balance', (10n ** 18n).toString())
    await expect(tid(page, 'join-details')).not.toHaveAttribute('open')
    await expect(tid(page, 'safe-settings')).toHaveAttribute('data-state', 'default', { timeout: 30_000 })
    await expect(tid(page, 'safe-settings-means')).toBeVisible()
    await expect(tid(page, 'safe-switch')).toHaveAttribute('data-safe', '')
    await tid(page, 'join-ask').click()
    await expect(tid(page, 'join-state')).toHaveAttribute('data-state', 'joined', { timeout: 300_000 })
    await expect(tid(page, 'join-tree')).toHaveAttribute('data-start', '0')
    await expect(tid(page, 'join-tree')).toHaveAttribute('data-end', '511')
    // the way on is the main action, and the switcher names the Safe already
    await expect(tid(page, 'open-safe')).toHaveClass(/\bbutton\b/)
    await expect(tid(page, 'open-safe')).not.toHaveClass(/secondary/)
    await expect(tid(page, 'safe-switch')).toHaveAttribute('data-safe', getAddress(safe))
    await expect(page.locator('.screen-bar h1')).toHaveText('Safe joined')
    await expect(tid(page, 'join-safe-input')).toBeHidden()
    // exact words: the fold over the field, once joined
    await expect(tid(page, 'join-another').locator('summary')).toHaveText('Join another Safe')

    // the relayer's side: the setup, included, its gas owed by the Safe
    const id = await page.evaluate((k) => new Promise<string>((res) => {
      const r = indexedDB.open('winterlock')
      r.onsuccess = () => {
        const g = r.result.transaction('settings', 'readonly').objectStore('settings').get(k)
        g.onsuccess = () => res(g.result.value.id)
      }
    }), `adminSetup:11155111:${safe.toLowerCase()}`)
    // the app reads the chain; the relayer notices at its next look (every 6 s on Sepolia)
    await expect.poll(async () => (await relayerGet(`/setup/${id}`)).status, { timeout: 60_000 }).toBe('included')
    const setup = await relayerGet(`/setup/${id}`)
    expect(setup).toMatchObject({ status: 'included', owner, safe: getAddress(safe), paid: false })
    expect(BigInt(setup.gasCost)).toBeGreaterThan(0n)

    // the status screen: this browser signs on the chain; the Safe listed
    await page.goto(`${baseURL}/#/owner`)
    await expect(tid(page, 'chain-11155111-status')).toHaveAttribute('data-status', 'active', { timeout: 30_000 })
    await expect(tid(page, 'joined-safe')).toHaveCount(1)

    // a second Safe on the same chain: set up by the relayer like the first (the owner exists: only
    // the enrolment), its gas owed by that Safe
    const safe2: Address = await chain.createSafe([owner], 3n)
    await page.goto(`${baseURL}/#/join/${safe2}`)
    await expect(tid(page, 'join-state')).toHaveAttribute('data-state', 'ready', { timeout: 30_000 })
    await tid(page, 'join-ask').click()
    await expect(tid(page, 'join-state')).toHaveAttribute('data-state', 'joined', { timeout: 300_000 })
    await page.goto(`${baseURL}/#/owner`)
    await expect(tid(page, 'joined-safe')).toHaveCount(2, { timeout: 30_000 })
  })

  // #27: going back from the pairing screen made a new key for this browser, and the second try took
  // operation 2 while operation 1 stayed unsigned, so every join was refused. Now this browser's key
  // stays: a second try is the same operation under the same number, and another owner's numbers
  // (other words, tried first) don't count.
  test('back from pairing, other words, back again: operation 1 all along, then a join', async ({ page, baseURL }) => {
    await useLocalRpc(page, baseURL!, chain.url)
    await useRelayer(page, baseURL!, relayerUrl)
    const [a, b] = [newAdminSeed(), newAdminSeed()]
    await page.goto(`${baseURL}/#/`)
    await tid(page, 'go-setup').click()
    await tid(page, 'admin-phone').click()
    const tryPairing = async (seed: string) => {
      await paste(page, 'key-reader', phone(seed, 'setup')[0])
      await expect(tid(page, 'owner-read')).toBeVisible()
      const owner = getAddress((await tid(page, 'owner-address').getAttribute('data-value'))!)
      await tid(page, 'key-next').click()
      await expect(tid(page, 'request-qr')).toBeVisible({ timeout: 120_000 })
      await expect(page.getByText('Operation 1: slot 1 holds this browser’s key')).toBeVisible()
      return { owner, request: (await tid(page, 'request-qr').getAttribute('data-value'))! }
    }
    const back = async () => {
      await page.locator('a.screen-bar__back').click()
      await expect(tid(page, 'key-reader')).toBeVisible()
    }
    const first = await tryPairing(a)
    await back()
    const second = await tryPairing(b)
    expect(second.owner).not.toBe(first.owner)
    // the phone signs the second try's request, but the member goes back before reading its answer
    const answer = phone(b, 'sign', second.request).join('\n')
    await back()
    const third = await tryPairing(b)
    expect(third.request).toBe(second.request)
    await paste(page, 'answer-reader', answer)
    await expect(tid(page, 'admin-home')).toBeVisible({ timeout: 30_000 })
    const dev = await deviceRecord(page)
    expect([getAddress(dev.owner), dev.slot, dev.setting]).toEqual([third.owner, 1, 1])

    const safe: Address = await chain.createSafe([third.owner], 27n)
    await page.goto(`${baseURL}/#/join/${safe}`)
    await expect(tid(page, 'join-state')).toHaveAttribute('data-state', 'ready', { timeout: 30_000 })
    await tid(page, 'join-ask').click()
    await expect(tid(page, 'join-state')).toHaveAttribute('data-state', 'joined', { timeout: 300_000 })
  })
})
