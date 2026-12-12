// A forgotten password in the extension (screens/lock.tsx, lib/again.ts): the deleted record's owner
// and slot go into the extension's storage.session at the delete, so that a side panel closed
// between "Keys deleted" and the setup doesn't lose them. The setup that follows from the panel's
// first page, with no route to carry them, still compares the owner the 12 words give with them.
// In a tab of the extension, which runs the same page as the panel; a page loaded anew stands for
// the panel opened again. No chain, and nothing leaves the machine.
//
// Needs EXTENSION_DIR (a package, as extension/README.md builds it).
//
//   npx --no-install playwright test -c playwright.extension.config.ts extension-again

import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { type Page, chromium, expect, test } from '@playwright/test'
import { PASSWORD } from './admin'

const DIR = process.env.EXTENSION_DIR ?? ''
const t = (p: Page, id: string) => p.getByTestId(id)
const OWNER = '0x1111111111111111111111111111111111111111'
/** 12 words of an admin key: another owner than OWNER */
const WORDS = 'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about'

async function setPassword(p: Page) {
  await t(p, 'password-new').fill(PASSWORD)
  await t(p, 'password-again').fill(PASSWORD)
  await t(p, 'password-set').click()
}

test('a panel closed after "Keys deleted": the owner still compared, from storage.session', async () => {
  test.skip(!DIR || !existsSync(join(DIR, 'manifest.json')), 'needs EXTENSION_DIR')
  const profile = mkdtempSync(join(tmpdir(), 'winterlock-again-'))
  const ctx = await chromium.launchPersistentContext(profile, {
    channel: 'chromium',
    headless: true,
    args: [`--disable-extensions-except=${DIR}`, `--load-extension=${DIR}`],
  })
  try {
    await ctx.route(/^https?:\/\/(?!localhost|127\.0\.0\.1)/, (r) => r.abort())
    const sw = ctx.serviceWorkers()[0] ?? (await ctx.waitForEvent('serviceworker'))
    const app = `chrome-extension://${new URL(sw.url()).host}/index.html`
    const tab = ctx.pages()[0] ?? (await ctx.newPage())
    const errors: string[] = []
    tab.on('pageerror', (e) => errors.push(e.message))
    await tab.goto(`${app}#/`)
    await expect(t(tab, 'go-setup')).toBeVisible({ timeout: 30_000 })

    // this browser set up as slot 1 of OWNER, by a record of the first version (its screens read no
    // chain); its password, then locked and forgotten
    await tab.evaluate(
      (owner) =>
        new Promise<void>((res, rej) => {
          const o = indexedDB.open('winterlock')
          o.onsuccess = () => {
            const tx = o.result.transaction('device', 'readwrite')
            tx.objectStore('device').put({
              id: 'this',
              kind: 'admin',
              keys: 'erc-8499/winterlock.eth/admin-owner-1',
              owner,
              firstAdmin: { verifier: '0x065259C4799A415065184B1e4d622517859A2adf', key: `0x${'42'.repeat(32)}` },
              adminDevice: 'browser',
              txDevice: 'browser',
              adminSeed: `0x${'44'.repeat(16)}`,
              seed: `0x${'22'.repeat(32)}`,
              publicKey: `0x${'33'.repeat(32)}`,
              keptLeaves: '0x',
              slot: 1,
              setting: 1,
              createdAt: 0,
            })
            tx.oncomplete = () => (o.result.close(), res())
            tx.onerror = () => rej(tx.error)
          }
        }),
      OWNER,
    )
    await tab.reload()
    await setPassword(tab)
    await expect(t(tab, 'first-version-owner')).toBeVisible({ timeout: 30_000 })
    await t(tab, 'safe-switch').click()
    await t(tab, 'menu-lock').click()
    await t(tab, 'forgot').locator(':scope > summary').click()
    await t(tab, 'forget-all').hover()
    await tab.mouse.down()
    await tab.waitForTimeout(1_900)
    await tab.mouse.up()
    await expect(t(tab, 'keys-deleted-restore')).toHaveAttribute('data-to', `/setup/words/again/1/${OWNER}`, { timeout: 30_000 })
    // the note of the delete, in storage.session only
    const note = await tab.evaluate(async () => (await (globalThis as any).chrome.storage.session.get(['winterlock-again:winterlock']))['winterlock-again:winterlock'])
    expect(note).toMatchObject({ owner: OWNER, slot: 1 })
    expect(await tab.evaluate(async () => Object.keys(await (globalThis as any).chrome.storage.local.get(null)).filter((k) => k.includes('again')))).toEqual([])

    // the panel closed and opened again: its first page, no route. The setup from there, with the
    // 12 words moved in: the owner they give is compared with the deleted record's
    await tab.goto(app)
    await t(tab, 'go-setup').click({ timeout: 30_000 })
    await t(tab, 'admin-browser').click({ timeout: 30_000 })
    await setPassword(tab)
    await t(tab, 'browser-have').click({ timeout: 30_000 })
    await t(tab, 'admin-phrase-input').fill(WORDS)
    await t(tab, 'admin-words-nowhere-else').check()
    await t(tab, 'admin-phrase-submit').click()
    await expect(t(tab, 'owner-again')).toHaveAttribute('data-same', 'no', { timeout: 60_000 })
    await expect(t(tab, 'owner-again')).toContainText('0x1111…1111')
    expect(errors).toEqual([])
  } finally {
    await ctx.close()
    rmSync(profile, { recursive: true, force: true })
  }
})
