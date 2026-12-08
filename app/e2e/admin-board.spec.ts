// The board as AdminOwner's admin device (firmware 0.2.0), in the AdminOwner setup screens
// (screens/setup.tsx), with the virtual board: the board's own code in the page. It is set up with
// 12 words; the app reads its admin key; the board shows the pairing operation and signs it; the app
// checks the answer as the phone's. The chain is a bare anvil with Sepolia's chain id, so the owner
// is on no chain yet. Spends nothing. Needs anvil and a development build (the virtual board).

import { expect, test } from '@playwright/test'
import { type ChildProcess, spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { getAddress } from 'viem'
import { tid } from './admin'
import { ANVIL, freePort, useLocalRpc } from './local'
import { VBoard } from './vboard'

test.describe('AdminOwner setup with the board', () => {
  let anvil: ChildProcess | undefined
  let rpc = ''

  test.beforeAll(async () => {
    test.skip(!existsSync(ANVIL) || !!process.env.E2E_PREVIEW, 'needs anvil and the development build')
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

  test('set up with 12 words, the key read, the pairing signed on the board', async ({ page, baseURL }) => {
    const vb = new VBoard(page)
    await useLocalRpc(page, baseURL!, rpc)
    await page.goto(`${baseURL}/#/`)
    await tid(page, 'go-setup').click()
    await tid(page, 'admin-board').click()
    await tid(page, 'connect-virtual').click()
    await expect(tid(page, 'board-admin-state')).toContainText('A new or erased board')

    // 12 words on the board
    await tid(page, 'board-setup').click()
    const words = await vb.setup(undefined, 12)
    expect(words).toHaveLength(12)
    await expect(tid(page, 'owner-read')).toBeVisible({ timeout: 60_000 })
    const owner = getAddress((await tid(page, 'owner-address').getAttribute('data-value'))!)
    // the board shows the same owner, in full
    await vb.until('Owner address')
    expect((await vb.lines()).slice(1, 4).join('').replace(/ /g, '')).toBe(owner)
    await vb.press('R')
    await vb.until('Ready')
    await vb.press('R')
    await vb.until('Winterlock')
    expect((await vb.lines())[1].trim()).toBe('Admin device.')
    await tid(page, 'key-next').click()

    // the pairing, shown and signed on the board
    await expect(tid(page, 'board-sign')).toBeVisible({ timeout: 120_000 })
    const code = (await tid(page, 'check-code').textContent())!.trim()
    await tid(page, 'board-sign').click()
    const pages = await vb.confirm()
    expect(pages[0]).toMatch(/^Admin operation/)
    await expect(tid(page, 'admin-home')).toBeVisible({ timeout: 60_000 })
    await vb.dismiss('Signed')
    await expect(page.getByText('This browser’s key is in slot 1, put there by operation 1')).toBeVisible()
    await expect(tid(page, 'chain-11155111-status')).toHaveAttribute('data-status', 'not-created')
    expect(code.split(/\s+/)).toHaveLength(5)

    const kept = await page.evaluate(
      () =>
        new Promise<any>((res) => {
          const r = indexedDB.open('winterlock')
          r.onsuccess = () => {
            const t = r.result.transaction(['device'], 'readonly')
            const d = t.objectStore('device').get('this')
            t.oncomplete = () => res(d.result)
          }
        }),
    )
    expect(kept).toMatchObject({ kind: 'admin', adminDevice: 'board', slot: 1, setting: 1, owner })
  })
})
