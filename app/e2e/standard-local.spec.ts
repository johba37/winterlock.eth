// The standard owner (D16; decisions.md, "2026-12-05: the standard owner in the app") on the local chain (local.ts,
// fake-service.ts): set up on a device with the phrase typed again, deployed by the gas account, the only owner of a
// Safe whose transfer it signs and the app executes; a Safe with both of the member's owners warns; a device paired
// later from the phrase gets the key, since the owner is deployed. Spends nothing.

import { type Page, expect, test } from '@playwright/test'
import { type Address, getAddress } from 'viem'
import { FakeService, SIGNATURE_CAP } from './fake-service'
import { BOB, LocalChain, boardRecord, haveChainTools, tid as t, useLocalRpc, waitDone } from './local'

const chain = new LocalChain()
const SIG_F = 4660 // a leanSphincs-f signature

test.beforeAll(async () => {
  test.skip(!haveChainTools(), 'needs anvil and the Python signer’s virtualenv (WINTERLOCK_PYTHON)')
  await chain.start()
})

test.afterAll(() => chain.stop())

async function joinStandard(p: Page, baseURL: string, safe: Address) {
  await p.goto(`${baseURL}/#/join`)
  await t(p, 'safe-input').fill(`sep:${safe}`)
  await t(p, 'join-submit').click()
  await expect(t(p, 'safe-state')).toBeVisible({ timeout: 60_000 })
}

test('the standard owner, on a local chain', async ({ page, baseURL, browser }) => {
  test.setTimeout(8 * 60_000)
  const svc = new FakeService(chain.client() as any)
  await svc.install(page)
  await useLocalRpc(page, baseURL!, chain.url)

  // a member, its device certified (which creates its Winterlock owner)
  await page.goto(`${baseURL}/#/`)
  await t(page, 'go-create').click()
  await t(page, 'show-phrase').click()
  await t(page, 'phrase-words').waitFor()
  const words = await t(page, 'phrase-words').locator('li').allTextContents()
  await t(page, 'written-down').click()
  const labels = await page.locator('form label').allTextContents()
  for (let i = 0; i < 3; i++) await t(page, `check-word-${i}`).fill(words[Number(labels[i].match(/Word (\d+)/)![1]) - 1])
  await t(page, 'check-submit').click()
  await t(page, 'create-done').waitFor({ timeout: 120_000 })
  const owner = getAddress((await t(page, 'owner-address').getAttribute('data-value'))!) as Address
  await t(page, 'done-home').click()
  await expect(t(page, 'standard-panel')).toBeVisible()
  await expect(t(page, 'standard-address')).toHaveCount(0)
  await page.goto(`${baseURL}/#/settings`)
  const gas = (await t(page, 'gas-address').getAttribute('data-value')) as Address
  await chain.setBalance(gas, 10n ** 19n)
  await page.goto(`${baseURL}/#/`)
  await t(page, 'send-certificate').click()
  await waitDone(page, t(page, 'certificate-report'))

  // another member's phrase sets up nothing
  await t(page, 'go-standard').click()
  await t(page, 'phrase-input').fill(`${'abandon '.repeat(23)}art`)
  await t(page, 'standard-submit').click()
  await expect(t(page, 'error')).toContainText('That phrase gives another member', { timeout: 120_000 })
  expect((await boardRecord(page)).standard).toBeUndefined()

  // the member's own phrase: the key, then the owner deployed on the chain
  await t(page, 'phrase-input').fill(words.join(' '))
  await t(page, 'standard-submit').click()
  await waitDone(page, t(page, 'standard-report'))
  await expect(t(page, 'standard-report')).toContainText('deployed your standard owner')
  const rec = await boardRecord(page)
  const standard = getAddress(rec.standard.address) as Address
  expect(standard).not.toBe(owner)
  expect(rec.standard.keptLeaves.length).toBe(2 + 2 * 1024 * 16)
  const code = await chain.client().getCode({ address: standard })
  expect(code && code.length > 2).toBe(true)
  await page.goto(`${baseURL}/#/`)
  await expect(t(page, 'standard-address')).toHaveAttribute('data-value', standard)
  await expect(t(page, 'standard-11155111')).toHaveAttribute('data-deployed', 'true', { timeout: 60_000 })

  // a Safe whose only owner is the standard owner: no key tree, its key signs
  const safe = await chain.createSafe([standard], 31n)
  await joinStandard(page, baseURL!, safe)
  await expect(t(page, 'standard-here')).toBeVisible({ timeout: 60_000 })
  await expect(t(page, 'tree-panel')).toHaveCount(0)
  await expect(t(page, 'both-owners')).toHaveCount(0)
  await page.goto(`${baseURL}/#/safe/11155111/${safe}/send`)
  await t(page, 'to-input').fill(BOB)
  await t(page, 'amount-input').fill('0.0625')
  await t(page, 'review').click()
  await t(page, 'sign-propose').click()
  await waitDone(page, t(page, 'done'))
  await expect(t(page, 'done')).toContainText('signed with your standard owner’s key')
  const hash = (await t(page, 'done').getAttribute('data-hash'))!
  const sig = svc.txs.get(hash.toLowerCase())!.confirmations[0]
  expect(getAddress(sig.owner)).toBe(standard)
  // a contract signature: its static part, the length word, the raw leanSphincs-f signature; under the service's cap
  expect((sig.signature.length - 2) / 2).toBe(65 + 32 + SIG_F)
  expect(65 + 32 + SIG_F).toBeLessThan(SIGNATURE_CAP)
  await page.goto(`${baseURL}/#/safe/11155111/${safe}/tx/${hash}`)
  await expect(t(page, 'signatures')).toContainText('you, standard owner')
  const before = await chain.client().getBalance({ address: BOB })
  await t(page, 'execute').click()
  await waitDone(page, page.locator('[data-testid="done"][data-tx^="0x"]'))
  expect((await chain.client().getBalance({ address: BOB })) - before).toBe(625n * 10n ** 14n)
  expect(await chain.nonceOf(safe)).toBe(1)

  // a Safe with both of the member's owners: the app warns, and signs with the Winterlock owner
  const both = await chain.createSafe([owner, standard], 32n)
  await joinStandard(page, baseURL!, both)
  await expect(t(page, 'both-owners')).toBeVisible({ timeout: 60_000 })
  await expect(t(page, 'standard-here')).toHaveCount(0)
  await expect(t(page, 'tree-panel')).toBeVisible()

  // a second browser paired from the phrase: the standard owner is deployed, so it gets the key
  const other = await browser.newContext({ baseURL })
  const p2 = await other.newPage()
  await new FakeService(chain.client() as any).install(p2)
  await useLocalRpc(p2, baseURL!, chain.url)
  await p2.goto(`${baseURL}/#/pair`)
  await t(p2, 'phrase-input').fill(words.join(' '))
  await t(p2, 'pair-submit').click()
  await t(p2, 'pair-owner').waitFor({ timeout: 120_000 })
  await t(p2, 'pair-confirm').click()
  await waitDone(p2, t(p2, 'pair-done'))
  const rec2 = await boardRecord(p2)
  expect(rec2.device).toBe(2)
  expect(getAddress(rec2.standard.address)).toBe(standard)
  expect(rec2.standard.publicKey).toBe(rec.standard.publicKey)
  await other.close()
})
