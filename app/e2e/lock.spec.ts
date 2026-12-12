// The password and the lock (screens/lock.tsx, lib/vault.ts) in the web app, whose unlocked key is
// in page memory only: a reload locks. No chain: spends nothing. The pages here don't use `tid`, so
// the password's screens stay for the test to fill in (e2e/admin.ts, unlockWhenAsked).

import { type Page, expect, test } from '@playwright/test'
import { PASSWORD, deviceRecord } from './admin'

const t = (p: Page, id: string) => p.getByTestId(id)
const OWNER = '0x1111111111111111111111111111111111111111'
const SEED = `0x${'22'.repeat(32)}`
const ADMIN_SEED = `0x${'44'.repeat(16)}`
const SALT = `0x${'55'.repeat(32)}`

/** A record of IndexedDB 'winterlock', as stored. */
function raw(p: Page, store: string, key: string) {
  return p.evaluate(
    ([s, k]) =>
      new Promise<any>((res, rej) => {
        const o = indexedDB.open('winterlock')
        o.onsuccess = () => {
          const g = o.result.transaction(s, 'readonly').objectStore(s).get(k)
          g.onsuccess = () => {
            o.result.close()
            res(g.result)
          }
          g.onerror = () => rej(g.error)
        }
      }),
    [store, key],
  )
}

function put(p: Page, store: string, rec: unknown) {
  return p.evaluate(
    ([s, r]) =>
      new Promise<void>((res, rej) => {
        const o = indexedDB.open('winterlock')
        o.onsuccess = () => {
          const tx = o.result.transaction(s as string, 'readwrite')
          tx.objectStore(s as string).put(r)
          tx.oncomplete = () => {
            o.result.close()
            res()
          }
          tx.onerror = () => rej(tx.error)
        }
      }),
    [store, rec] as const,
  )
}

/** Nothing leaves for a service outside this machine (the default RPC, say). */
test.beforeEach(async ({ page }) => {
  await page.route(/^https?:\/\/(?!localhost|127\.0\.0\.1)/, (r) => r.abort())
})

async function setPassword(p: Page, password: string) {
  await t(p, 'password-new').fill(password)
  await t(p, 'password-again').fill(password)
  await t(p, 'password-set').click()
}

async function unlockWith(p: Page, password: string) {
  await t(p, 'password').fill(password)
  await t(p, 'unlock').click()
}

test('a password before the setup; a reload locks; a wrong password; lock now; starting again without it', async ({ page, baseURL }) => {
  await page.setViewportSize({ width: 430, height: 760 })
  await page.goto(`${baseURL}/#/`)
  await expect(t(page, 'welcome')).toBeVisible()
  // no password yet: settings shows no lock
  await page.goto(`${baseURL}/#/settings`)
  await expect(t(page, 'settings')).toBeVisible()
  await expect(t(page, 'lock-panel')).toHaveCount(0)
  await page.goto(`${baseURL}/#/`)

  await t(page, 'go-setup').click()
  await expect(t(page, 'vault-create')).toBeVisible()
  await expect(t(page, 'vault-create-about')).toHaveAttribute('data-migrate', 'no')
  // exact words: what the password doesn't protect against
  await expect(t(page, 'vault-create')).toContainText('The password doesn’t stop malware on this computer')
  await t(page, 'password-forget-note').locator('summary').click()
  // exact words: what the 12 words don't give back
  await expect(t(page, 'password-forget-note')).toContainText('They don’t give back this browser’s own key or its one-time keys')
  await setPassword(page, 'short')
  await expect(t(page, 'error')).toBeVisible()
  expect(await raw(page, 'settings', 'vault')).toBeUndefined()
  await t(page, 'password-new').fill('a good password')
  await t(page, 'password-again').fill('a good passw0rd')
  await t(page, 'password-set').click()
  await expect(t(page, 'error')).toBeVisible()
  await expect(t(page, 'setup-choose')).toHaveCount(0)
  expect(await raw(page, 'settings', 'vault')).toBeUndefined()
  await setPassword(page, 'a good password')
  await expect(t(page, 'setup-choose')).toBeVisible({ timeout: 30_000 })
  const vault = (await raw(page, 'settings', 'vault')).value
  expect(vault).toMatchObject({ v: 1, kdf: 'PBKDF2-SHA-256', iterations: 600_000 })
  expect(vault.salt).toMatch(/^0x[0-9a-f]{32}$/)

  // the admin key in this browser: its words' seed goes into the setup under way, sealed
  await t(page, 'admin-browser').click()
  await t(page, 'browser-new').click()
  const words = (await t(page, 'admin-words').getAttribute('data-value'))!.split(' ')
  await t(page, 'admin-words-written').click()
  for (let i = 0; i < 3; i++) await t(page, `check-word-${i}`).fill(words[Number(await t(page, `check-word-${i}`).getAttribute('data-position')) - 1])
  await t(page, 'check-submit').click()
  await expect(t(page, 'owner-read')).toBeVisible({ timeout: 60_000 })
  await t(page, 'key-next').click()
  await expect.poll(async () => (await raw(page, 'settings', 'adminSetup'))?.sealed, { timeout: 30_000 }).toBeTruthy()
  const pending = await raw(page, 'settings', 'adminSetup')
  expect(pending.value).toBeUndefined()
  expect(JSON.stringify(pending)).not.toContain('adminSeed')

  // a reload locks; a wrong password is told
  await page.reload()
  await expect(t(page, 'vault-unlock')).toBeVisible()
  await expect(t(page, 'setup-pair')).toHaveCount(0)
  await unlockWith(page, 'a wrong password')
  await expect(t(page, 'error')).toBeVisible()
  await expect(t(page, 'vault-unlock')).toBeVisible()
  await expect(t(page, 'setup-pair')).toHaveCount(0)
  await unlockWith(page, 'a good password')
  await expect(t(page, 'setup-pair')).toBeVisible({ timeout: 30_000 })

  // settings: the auto-lock kept, a new password, lock now
  await page.goto(`${baseURL}/#/settings`)
  await expect(t(page, 'lock-panel')).toBeVisible()
  await expect(t(page, 'auto-lock')).toHaveValue('60')
  await t(page, 'auto-lock').selectOption('10')
  await t(page, 'password-change').locator('summary').click()
  await t(page, 'password-current').fill('a wrong password')
  await t(page, 'password-next').fill('another good password')
  await t(page, 'password-next-again').fill('another good password')
  await t(page, 'password-change-submit').click()
  await expect(t(page, 'lock-panel').getByTestId('error')).toBeVisible()
  await expect(t(page, 'password-changed')).toHaveCount(0)
  await t(page, 'password-current').fill('a good password')
  await t(page, 'password-change-submit').click()
  await expect(t(page, 'password-changed')).toBeVisible({ timeout: 30_000 })
  await t(page, 'lock-now').click()
  await expect(t(page, 'vault-unlock')).toBeVisible()
  await unlockWith(page, 'a good password')
  await expect(t(page, 'error')).toBeVisible()
  await expect(t(page, 'lock-panel')).toHaveCount(0)
  await unlockWith(page, 'another good password')
  await expect(t(page, 'lock-panel')).toBeVisible({ timeout: 30_000 })
  await expect(t(page, 'auto-lock')).toHaveValue('10')

  // forgotten: the way out deletes everything, after a hold
  await page.reload()
  await expect(t(page, 'vault-unlock')).toBeVisible()
  await t(page, 'forgot').locator('summary').click()
  // exact words: what the 12 words give back when the password is lost
  await expect(t(page, 'forgot')).toContainText('Your 12 words give back your admin key')
  const hold = t(page, 'forget-all')
  await hold.click()
  await expect(t(page, 'vault-unlock')).toBeVisible()
  await hold.hover()
  await page.mouse.down()
  await page.waitForTimeout(1_900)
  await page.mouse.up()
  await expect(t(page, 'welcome')).toBeVisible({ timeout: 30_000 })
  expect(await raw(page, 'settings', 'vault')).toBeUndefined()
  expect(await raw(page, 'settings', 'adminSetup')).toBeUndefined()
})

test('a browser set up before keys were encrypted: its keys are sealed once it has a password', async ({ page, baseURL }) => {
  await page.setViewportSize({ width: 430, height: 760 })
  await page.goto(`${baseURL}/#/`)
  await expect(t(page, 'welcome')).toBeVisible()
  // an owner of the first version: its screens read no chain
  await put(page, 'device', {
    id: 'this',
    kind: 'admin',
    keys: 'erc-8499/winterlock.eth/admin-owner-1',
    owner: OWNER,
    firstAdmin: { verifier: '0x065259C4799A415065184B1e4d622517859A2adf', key: `0x${'42'.repeat(32)}` },
    adminDevice: 'browser',
    txDevice: 'browser',
    adminSeed: ADMIN_SEED,
    seed: SEED,
    publicKey: `0x${'33'.repeat(32)}`,
    keptLeaves: '0x',
    slot: 1,
    setting: 1,
    createdAt: 0,
  })
  const tree = { id: `11155111:${OWNER}:0x${'66'.repeat(32)}`, chain: 11155111, safe: OWNER, safeLower: OWNER, owner: OWNER, device: 1, generation: 1, start: 0, height: 4, salt: SALT, root: `0x${'66'.repeat(32)}`, cache: '0x', createdAt: 0 }
  await put(page, 'trees', tree)
  await page.reload()
  await expect(t(page, 'vault-create')).toBeVisible()
  await expect(t(page, 'vault-create-about')).toHaveAttribute('data-migrate', 'yes')
  // every route waits for the password
  await page.goto(`${baseURL}/#/settings`)
  await expect(t(page, 'vault-create')).toBeVisible()
  await setPassword(page, PASSWORD)
  await expect(t(page, 'settings')).toBeVisible({ timeout: 30_000 })
  await expect(t(page, 'vault-plain-left')).toHaveCount(0)

  // at rest: sealed, nothing in the clear; the public fields as they were
  const dev = await raw(page, 'device', 'this')
  expect(dev).toMatchObject({ kind: 'admin', owner: OWNER, adminDevice: 'browser', slot: 1, setting: 1 })
  expect(dev.seed).toBeUndefined()
  expect(dev.adminSeed).toBeUndefined()
  expect(dev.sealed).toMatchObject({ v: 1 })
  const kept = await raw(page, 'trees', tree.id)
  expect(kept.salt).toBeUndefined()
  expect(kept).toMatchObject({ root: tree.root, start: 0, height: 4 })
  expect(JSON.stringify([dev, kept])).not.toMatch(/2222222222|4444444444|5555555555/)
  // the password opens them to what they were
  expect(await deviceRecord(page)).toMatchObject({ seed: SEED, adminSeed: ADMIN_SEED })

  // the app with them, after a reload and the password
  await page.goto(`${baseURL}/#/`)
  await page.reload()
  await expect(t(page, 'vault-unlock')).toBeVisible()
  await unlockWith(page, PASSWORD)
  await expect(t(page, 'first-version-owner')).toBeVisible({ timeout: 30_000 })
})

test('the auto-lock: an hour without input locks; input keeps it open', async ({ page, baseURL }) => {
  await page.clock.install()
  await page.goto(`${baseURL}/#/setup`)
  await expect(t(page, 'vault-create')).toBeVisible()
  await setPassword(page, PASSWORD)
  await expect(t(page, 'setup-choose')).toBeVisible({ timeout: 30_000 })
  await page.clock.fastForward('50:00')
  // input: a click on the screen's title (the screen's middle is a button that goes on)
  await page.getByRole('heading', { name: 'Your admin key' }).click()
  await page.clock.fastForward('50:00')
  await expect(t(page, 'setup-choose')).toBeVisible()
  await page.clock.fastForward('11:00')
  await expect(t(page, 'vault-unlock')).toBeVisible()
})
