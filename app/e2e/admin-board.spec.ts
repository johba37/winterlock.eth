// The board as AdminOwner's admin device (firmware 0.2.0), in the AdminOwner setup screens
// (screens/setup.tsx), with the virtual board: the board's own code in the page. It is set up with
// 12 words; the app reads its admin key; the board shows the pairing operation and signs it; the app
// checks the answer as the phone's. The chain is a bare anvil with Sepolia's chain id, so the owner
// is on no chain yet. Spends nothing. Needs anvil and a development build (the virtual board).

import { expect, test } from '@playwright/test'
import { type ChildProcess, spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { getAddress } from 'viem'
import { relayerList, tid } from './admin'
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
    // no relayer runs here: a stand-in for its list, which takes the pairing
    await relayerList(page)
    await page.goto(`${baseURL}/#/`)
    await tid(page, 'go-setup').click()
    await tid(page, 'admin-board').click()
    await tid(page, 'connect-virtual').click()
    await expect(tid(page, 'board-admin-state')).toHaveAttribute('data-state', 'blank')

    // 12 words on the board
    await tid(page, 'board-setup').click()
    const words = await vb.setup()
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
    await expect(tid(page, 'home-slot')).toHaveAttribute('data-slot', '1')
    await expect(tid(page, 'home-slot')).toHaveAttribute('data-setting', '1')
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

  test('the board signed an earlier request under the number: it refuses the pairing, signs that one again, then the pairing', async ({ page, baseURL }) => {
    const vb = new VBoard(page)
    await useLocalRpc(page, baseURL!, rpc)
    // no relayer runs here: a stand-in for its list, which takes what is handed in
    const handedIn = await relayerList(page)
    await page.goto(`${baseURL}/#/`)
    await tid(page, 'go-setup').click()
    await tid(page, 'admin-board').click()
    await tid(page, 'connect-virtual').click()
    await tid(page, 'board-setup').click()
    await vb.setup()
    await expect(tid(page, 'owner-read')).toBeVisible({ timeout: 60_000 })
    const owner = getAddress((await tid(page, 'owner-address').getAttribute('data-value'))!)
    await vb.dismiss('Owner address')
    await vb.dismiss('Ready')
    await tid(page, 'key-next').click()
    await expect(tid(page, 'board-sign')).toBeVisible({ timeout: 120_000 })

    // operation 1 is this browser's key into slot 1. Before it, this browser had asked the board for
    // another operation under 1 (a key into slot 2), the board signed it, and its answer never came
    // back: in the list it is the request the pairing replaced. (The app's own modules, as the
    // development server serves them: the page's board link is the one the app uses.)
    const earlier = await page.evaluate(async (o) => {
      const { requestText, requestCbor } = await import('/src/lib/admin.ts' as string)
      const { link } = await import('/src/board/link.ts' as string)
      const db = await new Promise<IDBDatabase>((res) => {
        const r = indexedDB.open('winterlock')
        r.onsuccess = () => res(r.result)
      })
      const rec = await new Promise<any>((res) => {
        const g = db.transaction('ops', 'readonly').objectStore('ops').get([o, 1])
        g.onsuccess = () => res(g.result)
      })
      const op = { kind: 'set', slot: 2, key: { verifier: rec.op.key.verifier, key: `0x${'44'.repeat(32)}` } }
      const request = await requestText(o, 1, op as any)
      ;(window as any).signed = link.need().adminSign(await requestCbor(request))
      await new Promise<void>((res) => {
        const t = db.transaction('ops', 'readwrite')
        // planned on the same owner as the pairing, under the same number
        t.objectStore('ops').put({ ...rec, replaced: [{ op, request, basis: rec.basis }] })
        t.oncomplete = () => res()
      })
      return op
    }, owner.toLowerCase())
    await vb.confirm()
    await page.evaluate(() => (window as any).signed)
    await vb.dismiss('Signed')
    // the pairing screen again (the list read afresh)
    await page.evaluate(() => (location.hash = '#/settings'))
    await page.evaluate(() => (location.hash = '#/setup/pair'))
    await expect(tid(page, 'board-sign')).toBeVisible({ timeout: 120_000 })

    // the board refuses operation 1 for this browser's key; the app asks it for the earlier one
    await tid(page, 'board-sign').click()
    await expect(tid(page, 'board-earlier-why')).toHaveAttribute('data-op', 'set', { timeout: 60_000 })
    await expect(tid(page, 'board-earlier-why')).toHaveAttribute('data-slot', '2')
    await vb.dismiss(/Refused|already used/)
    await tid(page, 'board-sign-earlier').click()
    await vb.confirm()
    await vb.dismiss('Signed')
    // kept and handed in; the pairing then planned again, as operation 2
    await expect(tid(page, 'board-sign')).toBeVisible({ timeout: 120_000 })
    await expect(page.getByTestId('board-sign-panel')).toHaveAttribute('data-number', '2', { timeout: 60_000 })
    expect(handedIn[0]).toMatchObject([{ number: 1 }])
    await tid(page, 'board-sign').click()
    await vb.confirm()
    await expect(tid(page, 'admin-home')).toBeVisible({ timeout: 60_000 })
    await vb.dismiss('Signed')
    await expect(tid(page, 'home-slot')).toHaveAttribute('data-slot', '1')
    await expect(tid(page, 'home-slot')).toHaveAttribute('data-setting', '2')
    // the relayer's list holds 1, so the pairing's hand-in carries 2 alone
    expect(handedIn.map((h) => h.map((o) => o.number))).toEqual([[1], [2]])
    const list = await page.evaluate(
      () =>
        new Promise<any[]>((res) => {
          const r = indexedDB.open('winterlock')
          r.onsuccess = () => {
            const g = r.result.transaction('ops', 'readonly').objectStore('ops').getAll()
            g.onsuccess = () => res(g.result)
          }
        }),
    )
    expect(list.map((o) => [o.number, o.op.slot, !!o.call, o.replaced])).toEqual([
      [1, 2, true, undefined],
      [2, 1, true, undefined],
    ])
    expect(list[0].op).toEqual(earlier)
  })
})
