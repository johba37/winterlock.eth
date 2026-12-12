// The outside services in Settings: every service the app talks to, what it learns, and the
// switch for Safe's Transaction Service, kept across a reload.

import { expect, test } from '@playwright/test'
import { tid } from './admin'

test('Settings lists the outside services; Safe’s service switched off stays off', async ({ page, baseURL }) => {
  await page.goto(`${baseURL}/#/settings`)
  await expect(tid(page, 'services-panel')).toBeVisible()
  for (const id of ['rpc', 'relayer', 'safe-service', 'walletconnect']) await expect(tid(page, `service-${id}`)).toBeVisible()
  // the services that can't be switched off have no switch
  for (const id of ['rpc', 'relayer', 'walletconnect']) await expect(tid(page, `service-switch-${id}`)).toHaveCount(0)
  // what the relayer learns from Find your Safes
  await expect(tid(page, 'service-relayer')).toContainText('When you click “Ask the relayer” under Find your Safes, it gets your Winterlock signer’s address')
  // 4byte.directory is off until switched on
  await expect(tid(page, 'service-switch-selector-names')).not.toBeChecked()
  await expect(tid(page, 'service-selector-names')).toContainText('Off until you switch it on.')
  await expect(tid(page, 'service-switch-safe-service')).toBeChecked()
  await tid(page, 'service-switch-safe-service').uncheck()
  await expect(tid(page, 'service-off-safe-service')).toContainText('co-signers who use Safe’s app don’t see your proposals')
  await page.reload()
  await expect(tid(page, 'service-switch-safe-service')).not.toBeChecked()
  await expect(tid(page, 'service-off-safe-service')).toBeVisible()
})
