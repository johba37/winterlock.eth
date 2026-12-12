import { defineConfig } from '@playwright/test'

// End-to-end tests in headless Chromium against the dev server. The live runs (e2e/*-live.spec.ts)
// need E2E_DIR (a scratch directory for their state, browser profiles and screenshots) and
// WINTERLOCK_ENV_FILE (the git-ignored .env with the test keys); see README.md. No traces or
// videos: they would record what is typed, RPC keys included.
const port = Number(process.env.E2E_PORT ?? 5190)
// With E2E_PREVIEW=1 the runs use the production build (its Content Security Policy included),
// built outside dist/ and the repository's tracked files.
const out = process.env.E2E_DIR ? `${process.env.E2E_DIR}/preview-dist` : 'node_modules/.cache/preview-dist'
// The specs on Sepolia run on a copy of it for anvil (e2e/sepolia-state.ts, built by the global setup
// when missing or out of date), without the network. An RPC URL in E2E_FORK_URL has anvil fork
// Sepolia there instead, at its latest block.
process.env.E2E_FORK_URL ||= 'state'

export default defineConfig({
  testDir: 'e2e',
  timeout: 15 * 60_000,
  // Spec files run side by side, each in one worker: its tests share its chain and relayer. Each
  // spec starts its own anvil and relayer on free ports and keeps its files apart; --workers=1 runs
  // them one at a time.
  workers: 4,
  fullyParallel: false,
  projects: [
    // the extension's test runs its own browser: playwright.extension.config.ts
    { name: 'local', testIgnore: [/extension(-dapp|-walletconnect|-firefox)?\.spec\.ts$/, /-live\.spec\.ts$/] },
    // the live runs on Sepolia, one at a time: they pay from one funding key and share E2E_DIR
    { name: 'live', testMatch: /-live\.spec\.ts$/, workers: 1 },
  ],
  reporter: 'list',
  globalSetup: './e2e/sepolia-state.ts',
  // scrubs the run's own files of the .env's values, whatever wrote them
  globalTeardown: './e2e/scrub.ts',
  outputDir: process.env.E2E_DIR ? `${process.env.E2E_DIR}/test-results` : 'test-results',
  use: {
    baseURL: `http://localhost:${port}`,
    trace: 'off',
    video: 'off',
    screenshot: 'off',
  },
  webServer: {
    command: process.env.E2E_PREVIEW ? `npx vite build --outDir ${out} --emptyOutDir && npx vite preview --outDir ${out} --port ${port} --strictPort` : `npx vite --port ${port} --strictPort`,
    // the relayer a build uses by default: none here (nothing listens on port 9), so a test reaches
    // only the relayer it names in Settings, never one running on this machine; RELAYER_URL names one
    env: { RELAYER_URL: process.env.RELAYER_URL ?? 'http://127.0.0.1:9' },
    url: `http://localhost:${port}`,
    reuseExistingServer: true,
    timeout: 180_000,
  },
})
