// The outside services in Settings (#20): every service the app talks to, what it learns, and the
// switch for Safe's Transaction Service, kept across a reload.

import { expect, test } from '@playwright/test'
import { tid } from './admin'

test('Settings lists the outside services; Safe’s service switched off stays off', async ({ page, baseURL }) => {
  await page.goto(`${baseURL}/#/settings`)
  await expect(tid(page, 'services-panel')).toBeVisible()
  for (const id of ['rpc', 'relayer', 'safe-service', 'walletconnect']) await expect(tid(page, `service-${id}`)).toBeVisible()
  // only Safe's service has a switch
  await expect(page.locator('[data-testid^="service-switch-"]')).toHaveCount(1)
  await expect(tid(page, 'service-switch-safe-service')).toBeChecked()
  await tid(page, 'service-switch-safe-service').uncheck()
  await expect(tid(page, 'service-off-safe-service')).toContainText('Co-owners who use Safe’s app don’t see your proposals')
  await page.reload()
  await expect(tid(page, 'service-switch-safe-service')).not.toBeChecked()
  await expect(tid(page, 'service-off-safe-service')).toBeVisible()
})
