// The message screen's guards (screens/message-guards.tsx, lib/message-guards.ts), in the app on the
// development server: the admin key and this browser's key made here; the chain a bare anvil with
// Sepolia's chain id, so the owner and its Safe are on no chain; no relayer (a stand-in for its list
// takes the pairing). A site's requests reach the panel's queue through the app's own module
// (lib/dapp-ext.ts, answerSite), as the extension's listener passes them:
//   - 32 bytes: the warning and no Sign button; a click does nothing, holding signs (which then
//     stops at the chain: the member's Safe isn't there yet), and the member rejects it;
//   - a SafeTx as typed data: the reason and only Close; the site hears the reason;
//   - a dapp on Winterlock's list of those that don't take a Safe's signature (one put there for
//     the test): the note with its source, and the ordinary Sign button.
// Needs anvil. Spends nothing.

import { type ChildProcess, spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { type Page, expect, test } from '@playwright/test'
import { type Address, toHex, zeroAddress } from 'viem'
import { soloSafe } from '../src/lib/solo'
import { newWords, pairHere, relayerList, tid } from './admin'
import { ANVIL, freePort, shot, useLocalRpc } from './local'

const snap = async (p: Page, name: string) => {
  if (process.env.E2E_DIR) await shot(p, `${process.env.E2E_DIR}/shots`, `message-guards-${name}`)
}

type Answer = { result?: unknown; error?: { code: number; message: string } } | null

/** A site's request to the panel, from `origin`, connected to `safe`: its number, for `answer`. */
function ask(p: Page, origin: string, safe: Address, method: string, params: unknown[]): Promise<number> {
  return p.evaluate(
    async ([o, s, m, ps]) => {
      const { answerSite, rpcError } = await import('/src/lib/dapp-ext.ts' as string)
      const { openDb } = await import('/src/lib/db.ts' as string)
      const w = window as any
      w.answers ??= []
      const i = w.answers.length
      w.answers.push(null)
      answerSite({ db: await openDb() }, { origin: o, tabId: null }, { origin: o, chain: 11155111, safe: s, at: 0 }, m, ps).then(
        (r: unknown) => (w.answers[i] = { result: r }),
        (e: unknown) => (w.answers[i] = { error: rpcError(e) }),
      )
      return i
    },
    [origin, safe, method, params] as const,
  )
}

const answer = (p: Page, i: number): Promise<Answer> => p.evaluate((n) => (window as any).answers[n], i)

const toPanel = (p: Page) => p.evaluate(() => (location.hash = '#/dapp'))

test.describe('the message screen’s guards', () => {
  let anvil: ChildProcess | undefined
  let rpc = ''

  test.beforeAll(async () => {
    test.skip(!existsSync(ANVIL), 'needs anvil')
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

  test('32 bytes held to sign, a SafeTx refused, a listed dapp noted', async ({ page, baseURL }) => {
    test.setTimeout(300_000)
    await page.setViewportSize({ width: 430, height: 760 })
    await useLocalRpc(page, baseURL!, rpc)
    await relayerList(page)
    const { owner } = await newWords(page, baseURL!)
    await pairHere(page, 1)
    const safe = soloSafe(owner)
    const site = 'https://app.example'

    // 32 bytes: warned, held to sign
    const h = await ask(page, site, safe, 'personal_sign', [toHex(crypto.getRandomValues(new Uint8Array(32))), safe])
    await toPanel(page)
    // exact words: the warning before signing 32 bytes
    await expect(tid(page, 'dapp-hash-like')).toContainText('This message is 32 bytes long, the length of a hash.')
    await expect(tid(page, 'dapp-sign')).toHaveCount(0)
    await expect(tid(page, 'dapp-no-1271')).toHaveCount(0)
    await snap(page, '1-hash-like')
    const hold = tid(page, 'dapp-sign-hold')
    await expect(hold).toHaveText('Hold to sign anyway')
    // a click is too short: nothing starts
    await hold.click()
    await page.waitForTimeout(500)
    await expect(tid(page, 'error')).toHaveCount(0)
    expect(await answer(page, h)).toBeNull()
    // held: it signs, and the chain stops it before the key is used (the Safe isn't there yet)
    await hold.hover()
    await page.mouse.down()
    await page.waitForTimeout(2000)
    await page.mouse.up()
    await expect(tid(page, 'error')).toBeVisible({ timeout: 60_000 })
    expect(await answer(page, h)).toBeNull()
    await tid(page, 'dapp-reject').click()
    await expect.poll(() => answer(page, h)).toEqual({ error: { code: 4001, message: 'the member rejected the request' } })

    // a Safe transaction as typed data: refused, only closed
    const tx = {
      types: {
        EIP712Domain: [
          { name: 'chainId', type: 'uint256' },
          { name: 'verifyingContract', type: 'address' },
        ],
        SafeTx: [
          { name: 'to', type: 'address' },
          { name: 'value', type: 'uint256' },
          { name: 'data', type: 'bytes' },
          { name: 'operation', type: 'uint8' },
          { name: 'safeTxGas', type: 'uint256' },
          { name: 'baseGas', type: 'uint256' },
          { name: 'gasPrice', type: 'uint256' },
          { name: 'gasToken', type: 'address' },
          { name: 'refundReceiver', type: 'address' },
          { name: 'nonce', type: 'uint256' },
        ],
      },
      primaryType: 'SafeTx',
      domain: { chainId: 11155111, verifyingContract: '0x1FD721fE2C564fFcf6Ef60ac7514fca1FeA056A2' },
      message: { to: owner, value: '0', data: '0x', operation: 1, safeTxGas: '0', baseGas: '0', gasPrice: '0', gasToken: zeroAddress, refundReceiver: zeroAddress, nonce: '0' },
    }
    const t = await ask(page, site, safe, 'eth_signTypedData_v4', [safe, JSON.stringify(tx)])
    await toPanel(page)
    // exact words: the refusal to sign a Safe transaction as a message
    await expect(tid(page, 'dapp-refused')).toContainText('Winterlock doesn’t sign this. It is a Safe transaction (SafeTx) in the form of a message.')
    await expect(tid(page, 'dapp-message')).toContainText('SafeTx')
    for (const id of ['dapp-sign', 'dapp-sign-hold', 'dapp-reject', 'dapp-hash-like']) await expect(tid(page, id)).toHaveCount(0)
    await expect(tid(page, 'dapp-gets-signature')).toHaveCount(0)
    await snap(page, '2-refused')
    await tid(page, 'dapp-close').click()
    await expect.poll(async () => (await answer(page, t))?.error?.code).toBe(-32602)
    // exact words: the refusal the site is told
    expect((await answer(page, t))!.error!.message).toMatch(/^Winterlock doesn’t sign this: It is a Safe transaction \(SafeTx\)/)
    await expect(tid(page, 'dapp-refused')).toHaveCount(0)

    // a dapp on the list (an entry put there for this test): the note, and the ordinary Sign
    await page.evaluate(async () => {
      const { NO_1271 } = await import('/src/lib/no-1271.ts' as string)
      NO_1271.push({ name: 'A test dapp', hosts: ['dapp.example'], note: 'its own docs say so', source: 'https://docs.dapp.example/wallets', lastChecked: '2026-12-11' })
    })
    const m = await ask(page, 'https://swap.dapp.example', safe, 'personal_sign', ['Sign in to swap.dapp.example', safe])
    await toPanel(page)
    const note = tid(page, 'dapp-no-1271')
    await expect(note).toHaveAttribute('data-name', 'A test dapp')
    await expect(note).toHaveAttribute('data-checked', '2026-12-11')
    await expect(note.getByRole('link', { name: 'source' })).toHaveAttribute('href', 'https://docs.dapp.example/wallets')
    await expect(tid(page, 'dapp-sign')).toBeVisible()
    await expect(tid(page, 'dapp-hash-like')).toHaveCount(0)
    await snap(page, '3-listed')
    await tid(page, 'dapp-reject').click()
    await expect.poll(async () => (await answer(page, m))?.error?.code).toBe(4001)
  })
})
