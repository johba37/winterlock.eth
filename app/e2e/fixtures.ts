// Playwright's `test` for the specs, with every browser context a test opens closed when the test
// ends. A worker runs one spec file after another in the same browser: a context left open keeps its
// pages running, reading a relayer or a chain its spec has stopped, into the next spec's test
// (queue-trust.spec.ts failed that way, 2026-12-11). The contexts a test finds open, such as one a
// beforeAll made for the tests after it, are left alone.

import { test as base } from '@playwright/test'

export * from '@playwright/test'

export const test = base.extend<{ closeContexts: void }>({
  closeContexts: [
    async ({ browser }, use) => {
      const before = new Set(browser.contexts())
      await use()
      for (const c of browser.contexts()) if (!before.has(c)) await c.close().catch(() => {})
    },
    { auto: true },
  ],
})
