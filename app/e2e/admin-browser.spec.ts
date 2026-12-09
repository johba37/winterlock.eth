// The admin key in this browser (screens/setup.tsx, BrowserKey), on a local fork of Sepolia with the
// relayer's build running against it (relayer.ts) and Safe's service played by fake-service.ts:
//   - 12 new words, shown once and three of them checked; the owner they give; this browser
//     paired as slot 1, signed by the admin key here
//   - a 1-of-1 Safe of the owner joined through the relayer, and a transfer sent through it
//   - the same words in a fresh browser: the same owner, and that browser paired as slot 2
// Spends nothing: nothing is sent to Sepolia itself.
//
// Runs only with E2E_FORK_URL (e.g. https://ethereum-sepolia-rpc.publicnode.com), anvil and the
// relayer's build.

import { type Page, expect, test } from '@playwright/test'
import { type Address, getAddress, parseEther } from 'viem'
import { tid } from './admin'
import { FakeService } from './fake-service'
import { BOB, LocalChain, shot, useLocalRpc } from './local'
import { TestRelayer, haveRelayerBuild } from './relayer'

const FORK = process.env.E2E_FORK_URL
const SEPOLIA = 11155111
// with E2E_DIR: screenshots of the new screens, at the side panel's size
const snap = async (p: Page, name: string) => {
  if (process.env.E2E_DIR) await shot(p, `${process.env.E2E_DIR}/shots`, `browser-admin-${name}`)
}

/** The device record this browser keeps (IndexedDB, store 'device'). */
function deviceRecord(p: Page) {
  return p.evaluate(
    () =>
      new Promise<any>((res) => {
        const r = indexedDB.open('winterlock')
        r.onsuccess = () => {
          const g = r.result.transaction('device', 'readonly').objectStore('device').get('this')
          g.onsuccess = () => res(g.result)
        }
      }),
  )
}

/** Setup with the admin key in this browser, from 12 new words: the words and the owner. */
async function newWords(p: Page, baseURL: string): Promise<{ words: string[]; owner: Address }> {
  await p.goto(`${baseURL}/#/`)
  await tid(p, 'go-setup').click()
  await expect(tid(p, 'admin-browser-note')).toBeVisible()
  await snap(p, '1-choose')
  await tid(p, 'admin-browser').click()
  await snap(p, '2-words-or-new')
  await tid(p, 'browser-new').click()
  await expect(tid(p, 'admin-words')).toBeVisible()
  await snap(p, '3-words')
  const words = (await tid(p, 'admin-words').getAttribute('data-value'))!.split(' ')
  expect(words).toHaveLength(12)
  await tid(p, 'admin-words-written').click()
  // a wrong word first: refused, nothing kept
  const first = Number(await tid(p, 'check-word-0').getAttribute('data-position'))
  await tid(p, 'check-word-0').fill(words[first - 1] === 'zoo' ? 'abandon' : 'zoo')
  for (let i = 1; i < 3; i++) await tid(p, `check-word-${i}`).fill(words[Number(await tid(p, `check-word-${i}`).getAttribute('data-position')) - 1])
  await tid(p, 'check-submit').click()
  await expect(p.getByText(`Word ${first} doesn’t match your words.`)).toBeVisible()
  await snap(p, '4-check-wrong')
  await tid(p, 'check-word-0').fill(words[first - 1])
  await tid(p, 'check-submit').click()
  await expect(tid(p, 'owner-read')).toBeVisible({ timeout: 60_000 })
  await snap(p, '5-owner')
  const owner = getAddress((await tid(p, 'owner-address').getAttribute('data-value'))!)
  return { words, owner }
}

/** The pairing, signed by the admin key in this browser. */
async function pairHere(p: Page, slot: number) {
  await tid(p, 'key-next').click()
  await expect(tid(p, 'browser-sign-panel')).toBeVisible({ timeout: 120_000 })
  await expect(tid(p, 'browser-sign-panel')).toContainText(`slot ${slot} holds this browser’s key`)
  await snap(p, `6-sign-slot-${slot}`)
  await tid(p, 'browser-sign').click()
  await expect(tid(p, 'admin-home')).toBeVisible({ timeout: 120_000 })
  await expect(tid(p, 'admin-in-browser')).toBeVisible()
  await snap(p, `7-home-slot-${slot}`)
}

test.describe('AdminOwner: the admin key in this browser', () => {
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

  test('new words, a Safe joined and a transfer sent; the words again in a fresh browser', async ({ page, baseURL, browser }) => {
    test.setTimeout(600_000)
    await page.setViewportSize({ width: 430, height: 690 })
    const svc = new FakeService(chain.client() as any, await chain.client().getBlockNumber())
    await svc.install(page)
    await useLocalRpc(page, baseURL!, chain.url)

    const { words, owner } = await newWords(page, baseURL!)
    await pairHere(page, 1)
    const dev = await deviceRecord(page)
    expect(dev.adminDevice).toBe('browser')
    expect(dev.adminSeed).toMatch(/^0x[0-9a-f]{32}$/)
    expect(dev.slot).toBe(1)
    expect(getAddress(dev.owner)).toBe(owner)

    await page.goto(`${baseURL}/#/settings`)
    await tid(page, 'relayer-edit').click()
    await tid(page, 'relayer-input').fill(relayer.url)
    await tid(page, 'relayer-save').click()
    await expect(tid(page, 'relayer-url')).toHaveText(relayer.url)

    // a 1-of-1 Safe of the owner (createSafe gives it 1 ETH), joined: the relayer deploys the
    // owner, applies the pairing and enrols the tree
    const safe: Address = await chain.createSafe([owner], 11n)
    await page.goto(`${baseURL}/#/join/${safe}`)
    await expect(tid(page, 'join-state')).toHaveAttribute('data-state', 'ready', { timeout: 30_000 })
    await tid(page, 'join-ask').click()
    await expect(tid(page, 'join-state')).toHaveAttribute('data-state', 'joined', { timeout: 300_000 })
    const setupId = await page.evaluate(
      (k) =>
        new Promise<string>((res) => {
          const r = indexedDB.open('winterlock')
          r.onsuccess = () => {
            const g = r.result.transaction('settings', 'readonly').objectStore('settings').get(k)
            g.onsuccess = () => res(g.result.value.id)
          }
        }),
      `adminSetup:${SEPOLIA}:${safe.toLowerCase()}`,
    )
    await expect.poll(async () => (await relayer.get(`/setup/${setupId}`)).status, { timeout: 60_000 }).toBe('included')

    // a transfer, proposed and sent through the relayer
    const before = await chain.client().getBalance({ address: BOB })
    await tid(page, 'open-safe').click()
    await expect(tid(page, 'tree-state')).toHaveAttribute('data-left', '512', { timeout: 30_000 })
    await tid(page, 'new-transfer').click()
    await tid(page, 'to-input').fill(BOB)
    await tid(page, 'amount-input').fill('0.01')
    await tid(page, 'review').click()
    await expect(tid(page, 'relayer-cost')).toBeVisible({ timeout: 60_000 })
    await tid(page, 'sign-propose').click()
    await expect(tid(page, 'done')).toBeVisible({ timeout: 120_000 })
    const h = (await tid(page, 'done').getAttribute('data-hash'))!
    await page.goto(`${baseURL}/#/safe/${SEPOLIA}/${safe}/tx/${h}`)
    await expect(tid(page, 'sig-count')).toHaveAttribute('data-valid', '1', { timeout: 60_000 })
    await tid(page, 'execute').click()
    await expect(tid(page, 'done')).toContainText('The relayer sent it: executed', { timeout: 300_000 })
    expect(await chain.client().getBalance({ address: BOB })).toBe(before + parseEther('0.01'))

    // the same words in a fresh browser: the same owner; slot 1 holds the first browser's key on
    // chain, so this one pairs as slot 2
    const ctx2 = await browser.newContext()
    const p2 = await ctx2.newPage()
    await useLocalRpc(p2, baseURL!, chain.url)
    await p2.goto(`${baseURL}/#/`)
    await tid(p2, 'go-setup').click()
    await tid(p2, 'admin-browser').click()
    await tid(p2, 'browser-have').click()
    await tid(p2, 'admin-phrase-input').fill('not twelve words')
    await tid(p2, 'admin-phrase-submit').click()
    await expect(p2.getByText('Those aren’t 12 words of an admin key')).toBeVisible()
    await tid(p2, 'admin-phrase-input').fill(words.join(' '))
    await tid(p2, 'admin-phrase-submit').click()
    await expect(tid(p2, 'owner-read')).toBeVisible({ timeout: 60_000 })
    expect(getAddress((await tid(p2, 'owner-address').getAttribute('data-value'))!)).toBe(owner)
    await pairHere(p2, 2)
    const dev2 = await deviceRecord(p2)
    expect(dev2.slot).toBe(2)
    expect(dev2.adminSeed).toBe(dev.adminSeed)
    expect(dev2.publicKey).not.toBe(dev.publicKey)
    await ctx2.close()
  })
})
