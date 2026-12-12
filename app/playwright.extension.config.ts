import { defineConfig } from '@playwright/test'

// The extension's tests (e2e/extension.spec.ts, e2e/extension-dapp.spec.ts,
// e2e/extension-walletconnect.spec.ts, e2e/extension-firefox.spec.ts, e2e/extension-again.spec.ts):
// their own Chromium (Firefox)
// with the package loaded (EXTENSION_DIR, FIREFOX_EXTENSION_DIR),
// no dev server. No traces or videos.
export default defineConfig({
  testDir: 'e2e',
  testMatch: /extension(-dapp|-walletconnect|-firefox|-again)?\.spec\.ts$/,
  timeout: 10 * 60_000,
  workers: 1,
  reporter: 'list',
  outputDir: process.env.E2E_DIR ? `${process.env.E2E_DIR}/test-results` : 'test-results',
  use: { trace: 'off', video: 'off', screenshot: 'off' },
})
