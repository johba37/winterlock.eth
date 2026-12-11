// A browser set up the earlier way (before AdminOwner): a member's device key from a 24-word
// recovery phrase, or a board as the member key. This version says it no longer supports that
// setup, on every route, names the earlier owner and the last release that signs for it, and only
// starts again once asked twice. No chain: spends nothing.

import { type Page, expect, test } from '@playwright/test'
import { unlockWhenAsked } from './admin'
import { shot } from './local'
// the admin device record's keys (lib/db.ts ADMIN_KEYS)
const ADMIN_KEYS = 'erc-8499/winterlock.eth/admin-owner-1'

const t = (page: Page, id: string) => page.getByTestId(id)
const OWNER = '0x1111111111111111111111111111111111111111'
// the last release with the earlier setup (screens/onboarding.tsx, EARLIER_RELEASE)
const EARLIER_RELEASE = 'https://github.com/winterlock-eth/winterlock/releases/tag/extension-v0.1.0'

/** What the earlier builds stored under 'this' (the fields this version reads: kind and owner). */
const EARLIER = {
  device: { id: 'this', keys: 'erc-8499/winterlock.eth/owners-4', owner: OWNER, memberKey: `0x${'22'.repeat(32)}`, gasKey: `0x${'33'.repeat(32)}`, device: 2, how: 'pair', createdAt: 0 },
  board: { id: 'this', kind: 'board', link: 'virtual', owner: OWNER, memberKey: `0x${'22'.repeat(32)}`, gasKey: `0x${'33'.repeat(32)}`, how: 'setup', createdAt: 0 },
}

// with E2E_DIR: screenshots, at the side panel's size
const snap = async (p: Page, name: string) => {
  if (process.env.E2E_DIR) await shot(p, `${process.env.E2E_DIR}/shots`, `earlier-${name}`)
}

function putDevice(page: Page, rec: unknown) {
  return page.evaluate(
    (r) =>
      new Promise<void>((res, rej) => {
        const o = indexedDB.open('winterlock')
        o.onsuccess = () => {
          const tx = o.result.transaction('device', 'readwrite')
          tx.objectStore('device').put(r)
          tx.oncomplete = () => {
            o.result.close()
            res()
          }
          tx.onerror = () => rej(tx.error)
        }
      }),
    rec,
  )
}

function deviceCount(page: Page) {
  return page.evaluate(
    () =>
      new Promise<number>((res, rej) => {
        const o = indexedDB.open('winterlock')
        o.onsuccess = () => {
          const q = o.result.transaction('device').objectStore('device').count()
          q.onsuccess = () => {
            o.result.close()
            res(q.result)
          }
          q.onerror = () => rej(q.error)
        }
      }),
  )
}

for (const [kind, rec] of Object.entries(EARLIER)) {
  test(`the earlier setup with ${kind === 'board' ? 'a board' : 'a recovery phrase'}: no longer supported, only started again`, async ({ page, baseURL }) => {
    await page.setViewportSize({ width: 430, height: 690 })
    await page.goto(`${baseURL}/#/`)
    await expect(t(page, 'welcome')).toBeVisible()
    await snap(page, 'welcome')
    await putDevice(page, rec)
    await page.reload()
    await expect(t(page, 'earlier-setup')).toBeVisible()
    await expect(t(page, 'earlier-setup')).toContainText(kind === 'board' ? 'with a board as your member key' : 'with a 24-word recovery phrase')
    await expect(t(page, 'earlier-owner')).toHaveAttribute('data-value', OWNER)
    await expect(t(page, 'earlier-release')).toHaveAttribute('href', EARLIER_RELEASE)
    await snap(page, kind)
    // every route leads here
    for (const route of ['settings', 'setup', `safe/11155111/${OWNER}`]) {
      await page.goto(`${baseURL}/#/${route}`)
      await expect(t(page, 'earlier-setup')).toBeVisible()
    }
    // the first click only asks
    await t(page, 'earlier-forget').click()
    expect(await deviceCount(page)).toBe(1)
    await snap(page, `${kind}-confirm`)
    await t(page, 'earlier-forget-confirm').click()
    await expect(t(page, 'welcome')).toBeVisible()
    expect(await deviceCount(page)).toBe(0)
    await page.reload()
    await expect(t(page, 'welcome')).toBeVisible()
  })
}

// A browser set up with 0.2 for an owner of AdminOwner's first version: its address doesn't follow
// from its first admin key under the second version's code. The home says so, and the admin screens
// show that in place of their forms. Nothing is read from a chain for it. Its record holds its seed in
// the clear, so the app asks for a password first (screens/lock.tsx), which the helper sets.
test('an owner of the first version (set up with 0.2): the home says this version doesn’t handle it, and the admin screens show that in place of their forms', async ({ page, baseURL }) => {
  await unlockWhenAsked(page)
  await page.setViewportSize({ width: 430, height: 690 })
  await page.goto(`${baseURL}/#/`)
  await expect(t(page, 'welcome')).toBeVisible()
  await putDevice(page, {
    id: 'this',
    kind: 'admin',
    keys: ADMIN_KEYS,
    owner: OWNER,
    firstAdmin: { verifier: '0x065259C4799A415065184B1e4d622517859A2adf', key: `0x${'42'.repeat(32)}` },
    adminDevice: 'board',
    txDevice: 'browser',
    seed: `0x${'22'.repeat(32)}`,
    publicKey: `0x${'33'.repeat(32)}`,
    keptLeaves: '0x',
    slot: 1,
    setting: 1,
    createdAt: 0,
  })
  await page.reload()
  await expect(t(page, 'first-version-owner')).toContainText('An owner from an earlier version', { timeout: 30_000 })
  await expect(t(page, 'first-version-owner')).toContainText('set Winterlock up again with new words in a new browser profile')
  await snap(page, 'first-version-owner')
  // the owner's home offers nothing that ends at the relayer's refusal: no Winterlock Wallet, no join
  await expect(page.getByText('None yet.')).toBeVisible()
  await expect(t(page, 'make-own')).toHaveCount(0)
  await expect(t(page, 'go-join')).toHaveCount(0)
  for (const route of ['slot/2', 'admin-key/move', 'join']) {
    await page.goto(`${baseURL}/#/${route}`)
    await expect(t(page, 'first-version-owner-screen')).toBeVisible()
    await expect(t(page, 'first-version-owner')).toBeVisible()
  }
})

