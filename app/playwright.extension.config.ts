import { defineConfig } from '@playwright/test'

// The extension's test (e2e/extension.spec.ts): its own Chromium with the package loaded
// (EXTENSION_DIR), no dev server. No traces or videos.
export default defineConfig({
  testDir: 'e2e',
  testMatch: 'extension.spec.ts',
  timeout: 10 * 60_000,
  workers: 1,
  reporter: 'list',
  outputDir: process.env.E2E_DIR ? `${process.env.E2E_DIR}/test-results` : 'test-results',
  use: { trace: 'off', video: 'off', screenshot: 'off' },
})
