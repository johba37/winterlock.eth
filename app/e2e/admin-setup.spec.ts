// The AdminOwner setup screens in the app (screens/setup.tsx), with the phone played by
// android/testtool's `phone` example: the admin device chosen, its setup code pasted, the owner's
// 8 + 8 characters shown, this browser's key made, the request shown, the phone's animated answer
// pasted part by part, and the status screen. The chain is a bare anvil with Sepolia's chain id, so
// the owner is on no chain yet. Spends nothing.
//
// Needs the phone (cargo build --release -p winterlock-admin-tool --example phone) and anvil.

import { expect, test } from '@playwright/test'
import { type ChildProcess, execFileSync, spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { getAddress } from 'viem'
import { ANVIL, freePort, useLocalRpc } from './local'

const here = dirname(fileURLToPath(import.meta.url))
const PHONE = join(here, '..', '..', 'target', 'release', 'examples', 'phone')
// a throwaway admin seed, new each run: its owner exists on no chain
const SEED = Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, '0')).join('')

function phone(what: 'setup' | 'sign', input = ''): string[] {
  return execFileSync(PHONE, [what], { env: { PATH: process.env.PATH, ADMIN_SEED: SEED }, input }).toString().trim().split('\n')
}

const tid = (p: import('@playwright/test').Page, id: string) => p.getByTestId(id)

test.describe('AdminOwner setup', () => {
  let anvil: ChildProcess | undefined
  let rpc = ''

  test.beforeAll(async () => {
    test.skip(!existsSync(PHONE) || !existsSync(ANVIL), 'needs the phone example and anvil')
    const port = await freePort()
    anvil = spawn(ANVIL, ['--port', String(port), '--chain-id', '11155111', '--silent'], { stdio: 'ignore' })
    rpc = `http://127.0.0.1:${port}`
    for (let i = 0; ; i++) {
      const ok = await fetch(rpc, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"jsonrpc":"2.0","id":1,"method":"eth_chainId","params":[]}' }).then(
        (r) => r.ok,
        () => false,
      )
      if (ok) break
      if (i > 100) throw new Error('anvil didn’t start')
      await new Promise((r) => setTimeout(r, 100))
    }
  })

  test.afterAll(() => anvil?.kill())

  test('choose, read the admin key, pair, status', async ({ page, baseURL }) => {
    await useLocalRpc(page, baseURL!, rpc)
    await page.goto(`${baseURL}/#/`)
    await tid(page, 'go-setup').click()
    await tid(page, 'admin-phone').click()

    // the setup code, pasted; another kind of code first is refused
    const setup = phone('setup')[0]
    const reader = tid(page, 'key-reader')
    await reader.locator('summary').click()
    await tid(page, 'reader-paste').fill('UR:WINTERLOCK-ADMIN-REQUEST/AEAE')
    await tid(page, 'reader-paste-read').click()
    await expect(tid(page, 'reader-refused')).toContainText('setup code')
    await tid(page, 'reader-paste').fill(setup)
    await tid(page, 'reader-paste-read').click()
    await expect(tid(page, 'owner-read')).toBeVisible()
    const owner = getAddress((await tid(page, 'owner-address').getAttribute('data-value'))!)
    // as the phone shows it: the first and last 8 characters after 0x in bold
    await expect(tid(page, 'owner-address').locator('strong').first()).toHaveText(owner.slice(2, 10))
    await expect(tid(page, 'owner-address').locator('strong').last()).toHaveText(owner.slice(-8))
    await tid(page, 'key-next').click()

    // the device key, then the request: operation 1, slot 1
    await expect(tid(page, 'request-qr')).toBeVisible({ timeout: 120_000 })
    await expect(page.getByText('Operation 1: slot 1 holds this browser’s key')).toBeVisible()
    await expect(tid(page, 'check-code')).not.toBeEmpty()
    const request = (await tid(page, 'request-qr').getAttribute('data-value'))!
    const parts = phone('sign', request)
    expect(parts.length).toBeGreaterThan(10)

    // the answer, pasted all at once (the reader takes the parts in turn)
    const answer = tid(page, 'answer-reader')
    await answer.locator('summary').click()
    await tid(page, 'reader-paste').fill(parts.join('\n'))
    await tid(page, 'reader-paste-read').click()

    // set up: the status screen, the owner on no chain yet
    await expect(tid(page, 'admin-home')).toBeVisible({ timeout: 30_000 })
    await expect(tid(page, 'owner-address')).toHaveAttribute('data-value', owner)
    await expect(tid(page, 'chain-11155111-status')).toHaveAttribute('data-status', 'not-created')
    await expect(page.getByText('This browser’s key is in slot 1, put there by operation 1')).toBeVisible()
    await expect(page.getByText('The app keeps 1 signed admin operation.')).toBeVisible()

    // what the app keeps: the operation with its call, and the device record
    const kept = await page.evaluate(
      () =>
        new Promise<any>((res) => {
          const r = indexedDB.open('winterlock')
          r.onsuccess = () => {
            const db = r.result
            const t = db.transaction(['ops', 'device'], 'readonly')
            const o = t.objectStore('ops').getAll()
            const d = t.objectStore('device').get('this')
            t.oncomplete = () => res({ ops: o.result, device: d.result })
          }
        }),
    )
    expect(kept.ops).toHaveLength(1)
    expect(kept.ops[0]).toMatchObject({ number: 1, op: { kind: 'set', slot: 1 } })
    expect(kept.ops[0].call.slice(0, 10)).toBe('0xc9e164a0')
    expect(kept.device).toMatchObject({ kind: 'admin', slot: 1, setting: 1, owner })
  })
})
