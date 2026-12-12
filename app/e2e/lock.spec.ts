// The password and the lock (screens/lock.tsx, lib/vault.ts) in the web app, whose unlocked key is
// in page memory only: a reload locks. No chain: spends nothing. The pages here don't use `tid`, so
// the password's screens stay for the test to fill in (e2e/admin.ts, unlockWhenAsked).

import { type Page, expect, test } from './fixtures'
import { PASSWORD, deviceRecord, pickWord } from './admin'

const t = (p: Page, id: string) => p.getByTestId(id)
const OWNER = '0x1111111111111111111111111111111111111111'
const SEED = `0x${'22'.repeat(32)}`
const ADMIN_SEED = `0x${'44'.repeat(16)}`
const SALT = `0x${'55'.repeat(32)}`
/** 12 words of an admin key, the same in every run */
const WORDS = 'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about'
/** A record of the first version (its screens read no chain): this browser set up as `slot` of `owner`. */
const firstVersion = (owner: string, slot: number) => ({
  id: 'this',
  kind: 'admin',
  keys: 'erc-8499/winterlock.eth/admin-owner-1',
  owner,
  firstAdmin: { verifier: '0x065259C4799A415065184B1e4d622517859A2adf', key: `0x${'42'.repeat(32)}` },
  adminDevice: 'browser',
  txDevice: 'browser',
  adminSeed: ADMIN_SEED,
  seed: SEED,
  publicKey: `0x${'33'.repeat(32)}`,
  keptLeaves: '0x',
  slot,
  setting: 1,
  createdAt: 0,
})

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

/** Both fields at once, as a password manager fills them: one input event after the other, no
 * render between. */
async function fillBothAtOnce(p: Page, password: string) {
  await p.evaluate((pw) => {
    for (const id of ['password-new', 'password-again']) {
      const e = document.querySelector(`[data-testid="${id}"]`) as HTMLInputElement
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(e, pw)
      e.dispatchEvent(new Event('input', { bubbles: true }))
    }
  }, password)
}

async function unlockWith(p: Page, password: string) {
  await t(p, 'password').fill(password)
  await t(p, 'unlock').click()
}

/** The hold that deletes Winterlock's keys, on the locked screen's "Forgot your password?". */
async function holdToDelete(p: Page) {
  await t(p, 'forget-all').hover()
  await p.mouse.down()
  await p.waitForTimeout(1_900)
  await p.mouse.up()
}

/** The words entered on the words screen after the delete, which has a lead of its own; its box
 * sits beside its sentence, on the sentence's first line. */
async function wordsAgain(p: Page, words: string) {
  await expect(t(p, 'admin-words-again')).toBeVisible({ timeout: 30_000 })
  const at = await t(p, 'admin-words-nowhere-else').evaluate((box) => {
    const text = [...box.parentElement!.childNodes].find((n) => n.nodeType === Node.TEXT_NODE && n.textContent!.trim())!
    const range = document.createRange()
    range.selectNodeContents(text)
    const a = box.getBoundingClientRect()
    const b = range.getClientRects()[0]
    return { beside: b.left >= a.right, sameLine: b.top < a.bottom && a.top < b.bottom }
  })
  expect(at).toEqual({ beside: true, sameLine: true })
  await t(p, 'admin-phrase-input').fill(words)
  await t(p, 'admin-words-nowhere-else').check()
  await t(p, 'admin-phrase-submit').click()
  await expect(t(p, 'owner-read')).toBeVisible({ timeout: 60_000 })
}

test('a password before the setup; a reload locks; a wrong password; lock now; starting again without it, from the 12 words', async ({ page, baseURL }) => {
  await page.setViewportSize({ width: 430, height: 760 })
  await page.goto(`${baseURL}/#/`)
  await expect(t(page, 'welcome')).toBeVisible()
  // no password yet: settings shows no lock
  await page.goto(`${baseURL}/#/settings`)
  await expect(t(page, 'settings')).toBeVisible()
  await expect(t(page, 'lock-panel')).toHaveCount(0)
  await page.goto(`${baseURL}/#/`)

  // More options opens in place; a choice there asks for the password first
  await t(page, 'go-setup').click()
  await t(page, 'admin-browser').click()
  await expect(t(page, 'vault-create')).toBeVisible()
  // one sentence first; what the password protects and doesn't (the malware), behind a fold
  await expect(t(page, 'password-lead')).toBeVisible()
  await expect(t(page, 'password-what')).not.toHaveAttribute('open')
  await t(page, 'password-what').locator(':scope > summary').click()
  await expect(t(page, 'password-what')).toHaveAttribute('open')
  // if you forget it, in the same fold: before this browser holds keys, what forgetting it would
  // mean later; the details behind a fold of their own
  await expect(t(page, 'password-forget-note')).toBeVisible()
  await expect(t(page, 'forgot-later')).toBeVisible()
  await expect(t(page, 'forgot-lead')).toHaveCount(0)
  await expect(t(page, 'forgot-details')).not.toHaveAttribute('open')
  // too short: told on "Set the password", gone as soon as what is typed is long enough
  await setPassword(page, 'short')
  await expect(t(page, 'password-problem')).toHaveAttribute('data-problem', 'short')
  await t(page, 'password-new').fill('a good password')
  await expect(t(page, 'password-problem')).toHaveCount(0)
  await t(page, 'password-again').fill('a good passw0rd')
  await t(page, 'password-set').click()
  await expect(t(page, 'password-problem')).toHaveAttribute('data-problem', 'differ')
  await t(page, 'password-again').fill('a good password')
  await expect(t(page, 'password-problem')).toHaveCount(0)
  await fillBothAtOnce(page, 'a good password')
  await t(page, 'password-set').click()
  await expect(t(page, 'setup-key')).toBeVisible({ timeout: 30_000 })
  const vault = (await raw(page, 'settings', 'vault')).value
  expect(vault).toMatchObject({ v: 1, kdf: 'PBKDF2-SHA-256', iterations: 600_000 })
  expect(vault.salt).toMatch(/^0x[0-9a-f]{32}$/)

  // the admin key in this browser: its words' seed goes into the setup under way, sealed
  await t(page, 'browser-new').click()
  const words = (await t(page, 'admin-words').getAttribute('data-value'))!.split(' ')
  await t(page, 'admin-words-written').click()
  for (let i = 0; i < 3; i++) await pickWord(page, i, words)
  await t(page, 'check-submit').click()
  await expect(t(page, 'owner-read')).toBeVisible({ timeout: 60_000 })
  const owner = await t(page, 'owner-address').getAttribute('data-value')
  await t(page, 'key-next').click()
  await expect.poll(async () => (await raw(page, 'settings', 'adminSetup'))?.sealed, { timeout: 30_000 }).toBeTruthy()
  const pending = await raw(page, 'settings', 'adminSetup')
  expect(pending.value).toBeUndefined()
  expect(JSON.stringify(pending)).not.toContain('adminSeed')

  // a reload locks, and the locked screen says why; a wrong password is told
  await page.reload()
  await expect(t(page, 'vault-unlock')).toBeVisible()
  await expect(t(page, 'lock-reason')).toHaveAttribute('data-reason', 'restart')
  await expect(t(page, 'setup-pair')).toHaveCount(0)
  await unlockWith(page, 'a wrong password')
  await expect(t(page, 'error')).toHaveText('That password is wrong.')
  await unlockWith(page, 'a good password')
  await expect(t(page, 'setup-pair')).toBeVisible({ timeout: 30_000 })

  // settings: the auto-lock kept, a new password, lock now
  await page.goto(`${baseURL}/#/settings`)
  await expect(t(page, 'lock-panel')).toBeVisible()
  await expect(t(page, 'auto-lock')).toHaveValue('60')
  await expect(t(page, 'auto-lock-saved')).toHaveCount(0)
  await t(page, 'auto-lock').selectOption('10')
  await expect(t(page, 'auto-lock-saved')).toHaveAttribute('data-value', '10')
  await t(page, 'password-change').locator('summary').click()
  await t(page, 'password-current').fill('a wrong password')
  await t(page, 'password-next').fill('another good password')
  await t(page, 'password-next-again').fill('another good password')
  await t(page, 'password-change-submit').click()
  await expect(t(page, 'lock-panel').getByTestId('error')).toHaveText('That password is wrong.')
  await t(page, 'password-current').fill('a good password')
  await t(page, 'password-change-submit').click()
  await expect(t(page, 'password-changed')).toBeVisible({ timeout: 30_000 })
  await t(page, 'lock-now').click()
  await expect(t(page, 'vault-unlock')).toBeVisible()
  await expect(t(page, 'lock-reason')).toHaveAttribute('data-reason', 'now')
  await unlockWith(page, 'a good password')
  await expect(t(page, 'error')).toHaveText('That password is wrong.')
  await unlockWith(page, 'another good password')
  await expect(t(page, 'lock-panel')).toBeVisible({ timeout: 30_000 })
  await expect(t(page, 'auto-lock')).toHaveValue('10')

  // forgotten: the way out deletes everything, after a hold
  await page.reload()
  await expect(t(page, 'vault-unlock')).toBeVisible()
  await t(page, 'forgot').locator(':scope > summary').click()
  await expect(t(page, 'forgot-lead')).toBeVisible()
  // no record says where the admin key is yet: the lead names the words, the phone and the board
  await expect(t(page, 'forgot-lead')).toHaveAttribute('data-admin', '')
  await t(page, 'forgot-details').locator('summary').click()
  await expect(t(page, 'forgot-details')).toHaveAttribute('open')
  const hold = t(page, 'forget-all')
  await hold.click()
  await expect(t(page, 'vault-unlock')).toBeVisible()
  await hold.hover()
  await page.mouse.down()
  await page.waitForTimeout(1_900)
  await page.mouse.up()
  // the next screen says what went and what is needed now; this browser wasn't paired yet: no slot known
  await expect(t(page, 'keys-deleted')).toBeVisible({ timeout: 30_000 })
  await expect(t(page, 'keys-deleted-what')).toBeVisible()
  // the settings went too, the relayer's and the RPC endpoints' among them: a link to set them again
  await expect(t(page, 'keys-deleted-settings-link')).toHaveAttribute('href', '#/settings')
  await expect(t(page, 'keys-deleted-need')).toHaveAttribute('data-admin', '')
  await expect(t(page, 'keys-deleted-slot')).toHaveAttribute('data-slot', '')
  expect(await raw(page, 'settings', 'vault')).toBeUndefined()
  expect(await raw(page, 'settings', 'adminSetup')).toBeUndefined()

  // set up again from the 12 words: a new password first, then the words, which give the same owner
  await expect(t(page, 'keys-deleted-restore')).toHaveAttribute('data-to', '/setup/words/again')
  await t(page, 'keys-deleted-restore').click()
  await expect(t(page, 'vault-create')).toBeVisible()
  await setPassword(page, 'a third good password')
  await wordsAgain(page, words.join(' '))
  await expect(t(page, 'owner-address')).toHaveAttribute('data-value', owner!)
  // no record was deleted (this browser wasn't paired yet): no owner to compare with
  await expect(t(page, 'owner-again')).toHaveCount(0)
})

test('a browser set up before keys were encrypted: its keys are sealed once it has a password', async ({ page, baseURL }) => {
  await page.setViewportSize({ width: 430, height: 760 })
  await page.goto(`${baseURL}/#/`)
  await expect(t(page, 'welcome')).toBeVisible()
  // an owner of the first version: its screens read no chain
  await put(page, 'device', firstVersion(OWNER, 1))
  const tree = { id: `11155111:${OWNER}:0x${'66'.repeat(32)}`, chain: 11155111, safe: OWNER, safeLower: OWNER, owner: OWNER, device: 1, generation: 1, start: 0, height: 4, salt: SALT, root: `0x${'66'.repeat(32)}`, cache: '0x', createdAt: 0 }
  await put(page, 'trees', tree)
  await page.reload()
  await expect(t(page, 'vault-create')).toBeVisible()
  await expect(t(page, 'vault-create')).toContainText('Winterlock now encrypts the keys it keeps in this browser.')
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

  // the screen after this browser is paired again with the same owner: the old key's slot, and the
  // way to it (here an owner of the first version, whose slot screen says so)
  await page.goto(`${baseURL}/#/again-done/1`)
  await expect(t(page, 'again-slot')).toHaveAttribute('data-slot', '1')
  await expect(t(page, 'again-take-out')).toHaveAttribute('data-to', '/slot/1')
  await t(page, 'again-take-out').click()
  await expect(page).toHaveURL(/#\/slot\/1$/)
  await page.goto(`${baseURL}/#/`)
  await expect(t(page, 'first-version-owner')).toBeVisible()

  // "Lock" in the switcher's menu, next to Settings: as "Lock now"
  await t(page, 'safe-switch').click()
  await expect(t(page, 'menu-settings')).toBeVisible()
  await t(page, 'menu-lock').click()
  await expect(t(page, 'vault-unlock')).toBeVisible()
  await expect(t(page, 'lock-reason')).toHaveAttribute('data-reason', 'now')

  // forgotten, for a browser that was set up: the lead names its admin key, the next screen its slot
  await t(page, 'forgot').locator(':scope > summary').click()
  await expect(t(page, 'forgot-lead')).toHaveAttribute('data-admin', 'browser')
  await holdToDelete(page)
  await expect(t(page, 'keys-deleted')).toBeVisible({ timeout: 30_000 })
  await expect(t(page, 'keys-deleted-need')).toHaveAttribute('data-admin', 'browser')
  await expect(t(page, 'keys-deleted-slot')).toHaveAttribute('data-slot', '1')
  // the words' screen gets the deleted record's slot and owner in its route: the delete keeps neither
  await expect(t(page, 'keys-deleted-restore')).toHaveAttribute('data-to', `/setup/words/again/1/${OWNER}`)
  expect(await raw(page, 'device', 'this')).toBeUndefined()

  // words that give another owner than the deleted record's: said, and the first setup's request stays
  await t(page, 'keys-deleted-restore').click()
  await setPassword(page, PASSWORD)
  await wordsAgain(page, WORDS)
  await expect(t(page, 'owner-again')).toHaveAttribute('data-same', 'no')
  await expect(t(page, 'owner-what')).toBeVisible()
  await expect(t(page, 'key-next')).toHaveText('I wrote them down')

  // a phone (or a board) held the admin key: the slot and the owner go on through the choice of
  // device to the reading of its key
  await page.goto(`${baseURL}/#/`)
  await page.goto(`${baseURL}/#/keys-deleted/phone/1/${OWNER}`)
  await expect(t(page, 'keys-deleted-restore')).toHaveAttribute('data-to', `/setup/again/1/${OWNER}`)
  await t(page, 'keys-deleted-restore').click()
  await t(page, 'admin-phone').click()
  await expect(t(page, 'setup-key')).toBeVisible()
  await expect(page).toHaveURL(new RegExp(`#/setup/key/again/1/${OWNER}$`))
})

test('set up again from the 12 words after the delete: the same owner, said; its old slot goes on to the pairing', async ({ page, baseURL, browser }) => {
  // the owner the words give, read in a browser of its own
  const other = await browser.newContext()
  const o = await other.newPage()
  await o.route(/^https?:\/\/(?!localhost|127\.0\.0\.1)/, (r) => r.abort())
  await o.goto(`${baseURL}/#/setup`)
  await setPassword(o, PASSWORD)
  await t(o, 'admin-browser').click({ timeout: 30_000 })
  await t(o, 'browser-have').click()
  await t(o, 'admin-phrase-input').fill(WORDS)
  await t(o, 'admin-words-nowhere-else').check()
  await t(o, 'admin-phrase-submit').click()
  await expect(t(o, 'owner-read')).toBeVisible({ timeout: 60_000 })
  const owner = (await t(o, 'owner-address').getAttribute('data-value'))!
  await other.close()

  // this browser, set up as slot 2 of that owner; locked, and the password forgotten
  await page.setViewportSize({ width: 430, height: 760 })
  await page.goto(`${baseURL}/#/`)
  await expect(t(page, 'welcome')).toBeVisible()
  await put(page, 'device', firstVersion(owner, 2))
  await page.reload()
  await setPassword(page, PASSWORD)
  await expect(t(page, 'first-version-owner')).toBeVisible({ timeout: 30_000 })
  await t(page, 'safe-switch').click()
  await t(page, 'menu-lock').click()
  await t(page, 'forgot').locator(':scope > summary').click()
  await holdToDelete(page)
  await expect(t(page, 'keys-deleted-restore')).toHaveAttribute('data-to', `/setup/words/again/2/${owner}`, { timeout: 30_000 })
  await t(page, 'keys-deleted-restore').click()
  await setPassword(page, PASSWORD)

  // the words give the owner it had: said in place of the first setup's request to note it
  await wordsAgain(page, WORDS)
  await expect(t(page, 'owner-address')).toHaveAttribute('data-value', owner)
  await expect(t(page, 'owner-again')).toHaveAttribute('data-same', 'yes')
  await expect(t(page, 'owner-what')).toHaveCount(0)
  await expect(t(page, 'key-next')).toHaveText('Continue')
  // on to the pairing with the old key's slot, which comes next once paired (screens/lock.tsx, AgainDone)
  await t(page, 'key-next').click()
  await expect(t(page, 'setup-pair')).toBeVisible({ timeout: 30_000 })
  await expect(page).toHaveURL(/#\/setup\/pair\/again\/2$/)
})

test('the auto-lock: an hour without input locks; input keeps it open', async ({ page, baseURL }) => {
  await page.clock.install()
  await page.goto(`${baseURL}/#/setup`)
  await expect(t(page, 'vault-create')).toBeVisible()
  await setPassword(page, PASSWORD)
  await expect(t(page, 'setup-choose')).toBeVisible({ timeout: 30_000 })
  await page.clock.fastForward('50:00')
  // input: a click on the screen's title (the screen's middle is a button that goes on)
  await page.getByRole('heading', { name: 'More options' }).click()
  await page.clock.fastForward('50:00')
  await expect(t(page, 'setup-choose')).toBeVisible()
  await page.clock.fastForward('11:00')
  await expect(t(page, 'vault-unlock')).toBeVisible()
  await expect(t(page, 'lock-reason')).toHaveAttribute('data-reason', 'idle')
})
