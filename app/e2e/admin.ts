// The AdminOwner screens' shared steps: the phone, played by android/testtool's `phone` example
// (cargo build --release -p winterlock-admin-tool --example phone) with a throwaway admin seed, and
// this browser set up under the phone's admin key (screens/setup.tsx).

import { type Page, expect } from '@playwright/test'
import { execFileSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { type Address, getAddress } from 'viem'

const here = dirname(fileURLToPath(import.meta.url))
export const PHONE = join(here, '..', '..', 'target', 'release', 'examples', 'phone')
export const havePhone = () => existsSync(PHONE)

export const newAdminSeed = () => Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, '0')).join('')

/** The phone with `seed`: `setup` gives its setup code; `sign` reads a request and gives the answer's parts. */
export function phone(seed: string, what: 'setup' | 'sign', input = ''): string[] {
  return execFileSync(PHONE, [what], { env: { PATH: process.env.PATH, ADMIN_SEED: seed }, input }).toString().trim().split('\n')
}

export const tid = (p: Page, id: string) => p.getByTestId(id)

/** Pastes `text` into a code reader's paste box. */
export async function paste(p: Page, reader: string, text: string) {
  await tid(p, reader).locator('summary').click()
  await tid(p, 'reader-paste').fill(text)
  await tid(p, 'reader-paste-read').click()
}

/** The welcome screen to the status screen: the phone's admin key read, this browser paired in slot 1. */
export async function setUpBrowser(p: Page, baseURL: string, seed: string): Promise<Address> {
  await p.goto(`${baseURL}/#/`)
  await tid(p, 'go-setup').click()
  await tid(p, 'admin-phone').click()
  await paste(p, 'key-reader', phone(seed, 'setup')[0])
  await expect(tid(p, 'owner-read')).toBeVisible()
  const owner = getAddress((await tid(p, 'owner-address').getAttribute('data-value'))!)
  await tid(p, 'key-next').click()
  await expect(tid(p, 'request-qr')).toBeVisible({ timeout: 120_000 })
  const request = (await tid(p, 'request-qr').getAttribute('data-value'))!
  await paste(p, 'answer-reader', phone(seed, 'sign', request).join('\n'))
  await expect(tid(p, 'admin-home')).toBeVisible({ timeout: 30_000 })
  return owner
}
