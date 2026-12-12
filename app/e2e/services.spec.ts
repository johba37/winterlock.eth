// The outside services in Settings: every service the app talks to, what it learns, and the
// switch for Safe's Transaction Service, kept across a reload. And around them: the privacy
// page's link, the labelled switches, the links to other parts of Settings, and Networks.

import { expect, test } from '@playwright/test'
import { tid } from './admin'

const PRIVACY_PAGE = 'https://winterlock.eth.limo/extension/privacy/'

test('Settings lists the outside services; Safe’s service switched off stays off', async ({ page, baseURL }) => {
  await page.goto(`${baseURL}/#/settings`)
  await expect(tid(page, 'services-panel')).toBeVisible()
  for (const id of ['rpc', 'relayer', 'safe-service', 'walletconnect']) await expect(tid(page, `service-${id}`)).toBeVisible()
  // the services that can't be switched off have no switch
  for (const id of ['rpc', 'relayer', 'walletconnect']) await expect(tid(page, `service-switch-${id}`)).toHaveCount(0)
  // what the relayer learns from Find your Safes
  await expect(tid(page, 'service-relayer')).toContainText('When you click “Ask the relayer” under Find your Safes, it gets your owner’s address')
  // 4byte.directory is off until switched on
  await expect(tid(page, 'service-switch-selector-names')).not.toBeChecked()
  await expect(tid(page, 'service-selector-names')).toContainText('Off until you switch it on.')
  await expect(tid(page, 'service-switch-safe-service')).toBeChecked()
  await tid(page, 'service-switch-safe-service').uncheck()
  await expect(tid(page, 'service-off-safe-service')).toContainText('co-owners who use Safe’s app don’t see your proposals')
  await page.reload()
  await expect(tid(page, 'service-switch-safe-service')).not.toBeChecked()
  await expect(tid(page, 'service-off-safe-service')).toBeVisible()
})

test('the privacy page is linked from Outside services and from the welcome screen, in a new tab', async ({ page, baseURL }) => {
  await page.goto(`${baseURL}/#/settings`)
  const link = tid(page, 'services-panel').getByTestId('privacy-link')
  await expect(link).toHaveAttribute('href', PRIVACY_PAGE)
  await expect(link).toHaveAttribute('target', '_blank')
  // at the panel's top: before the first service
  const [linkY, firstY] = await Promise.all([link.boundingBox(), tid(page, 'service-rpc').boundingBox()])
  expect(linkY!.y).toBeLessThan(firstY!.y)

  await page.goto(`${baseURL}/#/`)
  await expect(tid(page, 'welcome')).toBeVisible()
  await expect(tid(page, 'welcome-privacy')).toHaveAttribute('href', PRIVACY_PAGE)
  await expect(tid(page, 'welcome-privacy')).toHaveAttribute('target', '_blank')
})

test('labelled switches say “Saved”; 4byte.directory’s text follows its switch', async ({ page, baseURL }) => {
  await page.goto(`${baseURL}/#/settings`)
  const fourByte = page.getByRole('switch', { name: 'Use 4byte.directory' })
  await expect(fourByte).toHaveAttribute('data-testid', 'service-switch-selector-names')
  await expect(page.getByRole('switch', { name: 'Use Safe’s Transaction Service' })).toHaveAttribute('data-on', 'true')
  await expect(tid(page, 'service-selector-names')).toHaveAttribute('data-on', 'false')
  await expect(tid(page, 'service-gets-selector-names')).toContainText('Off until you switch it on.')
  await expect(tid(page, 'service-saved-selector-names')).toHaveText('')

  await fourByte.check()
  await expect(fourByte).toHaveAttribute('data-on', 'true')
  await expect(tid(page, 'service-selector-names')).toHaveAttribute('data-on', 'true')
  await expect(tid(page, 'service-saved-selector-names')).toHaveText('Saved')
  await expect(tid(page, 'service-gets-selector-names')).not.toContainText('Off until')
  await expect(tid(page, 'service-gets-selector-names')).toContainText('Gets the first two bytes of a function’s selector')
  await expect(tid(page, 'service-off-selector-names')).toHaveCount(0)
  // the "Saved" goes after a moment
  await expect(tid(page, 'service-saved-selector-names')).toHaveText('', { timeout: 5_000 })

  await fourByte.uncheck()
  await expect(tid(page, 'service-saved-selector-names')).toHaveText('Saved')
  await expect(tid(page, 'service-gets-selector-names')).toContainText('Off until you switch it on.')
  await expect(tid(page, 'service-off-selector-names')).toContainText('shows only its selector')
  await page.reload()
  await expect(fourByte).not.toBeChecked()
  await expect(fourByte).toHaveAttribute('data-on', 'false')
})

test('links to the parts of Settings scroll there; Networks lists only the chains the app can use', async ({ page, baseURL }) => {
  await page.setViewportSize({ width: 360, height: 640 })
  await page.goto(`${baseURL}/#/settings`)
  // Networks: Sepolia, not Arbitrum One, which is off
  await expect(tid(page, 'rpc-11155111')).toBeVisible()
  await expect(tid(page, 'rpc-42161')).toHaveCount(0)

  // "Choose your own endpoint" and "Choose another relayer", from far down the page
  await tid(page, 'service-walletconnect').scrollIntoViewIfNeeded()
  await expect(tid(page, 'networks-panel')).not.toBeInViewport()
  await tid(page, 'service-to-networks').click()
  await expect(tid(page, 'rpc-11155111')).toBeInViewport()
  await tid(page, 'service-walletconnect').scrollIntoViewIfNeeded()
  await tid(page, 'service-to-relayer').click()
  await expect(tid(page, 'relayer-edit')).toBeInViewport()

  // a link from elsewhere to a switch (Find your Safes' "switched off in Settings")
  await page.goto(`${baseURL}/#/`)
  await page.goto(`${baseURL}/#/settings/safe-service`)
  await expect(tid(page, 'service-switch-safe-service')).toBeInViewport()
  await expect(tid(page, 'service-switch-safe-service')).toBeFocused()
})

test('another relayer: Settings says whose the kept-data lines are; the joined-before sentence only with an old key tree', async ({ page, baseURL }) => {
  await page.goto(`${baseURL}/#/settings`)
  const more = tid(page, 'service-more-relayer')
  await more.locator('summary').click()
  await expect(more).toContainText('When the relayer or its node fails on a request')
  await expect(tid(page, 'service-other-relayer')).toHaveCount(0)
  // named in Relayer, above: said once the fold opens again
  await tid(page, 'relayer-edit').click()
  await tid(page, 'relayer-input').fill('https://relayer.example')
  await tid(page, 'relayer-save').click()
  await expect(tid(page, 'relayer-url')).toHaveText('https://relayer.example')
  await more.locator('summary').click()
  await more.locator('summary').click()
  await expect(tid(page, 'service-other-relayer')).toHaveText(
    'You chose another relayer (relayer.example). What it keeps, and for how long, is its operator’s to say: the lines below describe the default relayer.',
  )
  await tid(page, 'relayer-edit').click()
  await page.getByRole('button', { name: 'Use the default' }).click()
  await more.locator('summary').click()
  await more.locator('summary').click()
  await expect(tid(page, 'service-other-relayer')).toHaveCount(0)

  // no key tree from before the relayer-first rule: Safe's service off says nothing of one
  await tid(page, 'service-switch-safe-service').uncheck()
  await expect(tid(page, 'service-off-safe-service')).toContainText('and you don’t see theirs.')
  await expect(tid(page, 'service-off-safe-service')).not.toContainText('joined a Safe before')
  // one made before it (relayerFirst unset); no salt, which would hold a secret in the clear and
  // ask for a password first
  await page.evaluate(
    () =>
      new Promise<void>((done, fail) => {
        const open = indexedDB.open('winterlock')
        open.onerror = () => fail(open.error)
        open.onsuccess = () => {
          const t = open.result.transaction('trees', 'readwrite')
          const safe = '0x00000000000000000000000000000000000000aa'
          t.objectStore('trees').put({ id: 'old', chain: 11155111, safe, safeLower: safe, owner: safe, device: 1, generation: 1, start: 0, height: 2, root: '0x02', cache: '0x', createdAt: 0 })
          t.oncomplete = () => (open.result.close(), done())
          t.onerror = () => fail(t.error)
        }
      }),
  )
  await page.reload()
  await expect(tid(page, 'service-off-safe-service')).toContainText(
    'If this browser joined a Safe before 10 December 2026 (Winterlock 0.2.1 or older), it signs nothing for that Safe while the service is off',
  )
})
