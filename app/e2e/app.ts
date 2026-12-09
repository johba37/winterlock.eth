// The app in a persistent Chromium profile per browser, for the live runs (E2E_DIR).

import { type BrowserContext, type Page, chromium } from '@playwright/test'
import { mkdirSync } from 'node:fs'
import { join as path } from 'node:path'
import { log, redact } from './env'

const PHONE = { width: 390, height: 844 }

export interface Device {
  name: string
  ctx: BrowserContext
  page: Page
}

export function dir(): string {
  const d = process.env.E2E_DIR
  if (!d) throw new Error('set E2E_DIR to a scratch directory for the live run')
  return d
}

export function profile(name: string) {
  return path(dir(), 'profiles', name)
}

export async function open(name: string, baseURL: string): Promise<Device> {
  mkdirSync(profile(name), { recursive: true })
  const ctx = await chromium.launchPersistentContext(profile(name), { headless: true, viewport: PHONE, baseURL })
  const page = ctx.pages()[0] ?? (await ctx.newPage())
  page.on('pageerror', (e) => log(`  [${name}] page error: ${e.message}`))
  page.on('console', (m) => {
    if (m.type() === 'error') log(`  [${name}] console: ${redact(m.text()).slice(0, 300)}`)
  })
  await page.goto('/')
  return { name, ctx, page }
}

export async function close(d: Device) {
  await d.ctx.close()
}
