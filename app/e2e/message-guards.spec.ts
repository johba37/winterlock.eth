// The message screen's guards (screens/message-guards.tsx, lib/message-guards.ts), in the app on the
// development server: the admin key and this browser's key made here; the chain a bare anvil with
// Sepolia's chain id, so the owner and its Safe are on no chain; no relayer (a stand-in for its list
// takes the pairing). A site's requests reach the panel's queue through the app's own module
// (lib/dapp-ext.ts, answerSite), as the extension's listener passes them:
//   - 32 bytes: the warning and no Sign button, Reject the first (#94); a click signs nothing, and
//     the button says how long to hold; holding signs (which then stops at the chain: the member's Safe isn't there yet), and
//     the member rejects it: the site hears EIP-1193's words;
//   - a SafeTx as typed data: it opens as a refusal, the reason and Close in view at the panel's
//     size, the request folded under them, the title and the bar saying it won't be signed (#94);
//     the site hears the reason;
//   - typed data addressed to the member's own wallet: refused in plain words, and the site hears
//     why with the same code as for the SafeTx (#81);
//   - an unlimited permit asked as a message: no Sign button, a hold that is a secondary button,
//     Reject first; its fields named, the typed data in full folded (#80, #81); one line before
//     the buttons, what a permit is folded with the EIP-1271 note (#92, #94);
//   - a dapp on Winterlock's list of those that don't take a Safe's signature (one put there for
//     the test): the note with its source, and the ordinary Sign button.
// Needs anvil. Spends nothing.

import { type ChildProcess, spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { type Page, expect, test } from './fixtures'
import { type Address, toHex, zeroAddress } from 'viem'
import { soloSafe } from '../src/lib/solo'
import { newWords, pairHere, relayerList, tid } from './admin'
import { ANVIL, freePort, shot, useLocalRpc } from './local'

const snap = async (p: Page, name: string) => {
  if (!process.env.E2E_DIR) return
  // from the top: a full-page shot of a scrolled page shows the sticky title in its middle
  await p.evaluate(() => scrollTo(0, 0))
  await shot(p, `${process.env.E2E_DIR}/shots`, `message-guards-${name}`)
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

  test('32 bytes held to sign, a SafeTx and the own wallet refused, an unlimited permit held, a listed dapp noted', async ({ page, baseURL }) => {
    test.setTimeout(300_000)
    // the side panel's own size
    await page.setViewportSize({ width: 360, height: 864 })
    await useLocalRpc(page, baseURL!, rpc)
    await relayerList(page)
    const { owner } = await newWords(page, baseURL!)
    await pairHere(page, 1)
    const safe = soloSafe(owner)
    const site = 'https://app.example'

    // 32 bytes: warned, held to sign
    const h = await ask(page, site, safe, 'personal_sign', [toHex(crypto.getRandomValues(new Uint8Array(32))), safe])
    await toPanel(page)
    await expect(tid(page, 'dapp-ask').locator('h1')).toHaveText('A site asks for a signature')
    await expect(tid(page, 'dapp-hash-like')).toContainText('This message is 32 bytes long, the length of a hash.')
    await expect(tid(page, 'dapp-sign')).toHaveCount(0)
    await expect(tid(page, 'dapp-no-1271')).toHaveCount(0)
    // the EIP-1271 note: one line in view, the rest folded (#94, point 3)
    const signatureNote = tid(page, 'dapp-signature-note')
    await expect(signatureNote.locator('summary')).toHaveText('The site gets your wallet’s signature (EIP-1271)')
    await expect(signatureNote).not.toHaveAttribute('open')
    await expect(tid(page, 'dapp-signature-more')).toBeHidden()
    await snap(page, '1-hash-like')
    await signatureNote.locator('summary').click()
    await expect(tid(page, 'dapp-signature-more')).toHaveText(
      'Anyone the site shows it to can check that your wallet signed this message. This browser’s key signs it. Before the site gets it, Winterlock asks your wallet’s contract whether the signature holds: a read that costs nothing and sends no transaction.',
    )
    await signatureNote.locator('summary').click()
    const hold = tid(page, 'dapp-sign-hold')
    await expect(hold.locator('[data-s="rest"]')).toHaveText('Hold to sign anyway')
    // Reject is the black button, the hold the outlined one, as on an unlimited permit (#94, point 5)
    await expect(tid(page, 'dapp-buttons')).toHaveAttribute('data-hold', 'hash')
    await expect(hold).toHaveClass(/secondary/)
    await expect(tid(page, 'dapp-reject')).not.toHaveClass(/secondary/)
    // a click is too short: nothing starts, and the button says how long to hold (#81)
    await hold.click()
    await page.waitForTimeout(500)
    await expect(tid(page, 'error')).toHaveCount(0)
    expect(await answer(page, h)).toBeNull()
    await expect(hold).toHaveAttribute('data-hint', 'yes')
    await expect(hold.locator('[data-s="rest"]')).toHaveText('Keep it pressed for 1.5 seconds')
    await snap(page, '1-hash-like-clicked')
    // held: it signs, and the chain stops it before the key is used (the Safe isn't there yet)
    await hold.hover()
    await page.mouse.down()
    await page.waitForTimeout(2000)
    await page.mouse.up()
    await expect(tid(page, 'error')).toContainText('Your Winterlock Wallet isn’t on Sepolia yet', { timeout: 60_000 })
    await tid(page, 'dapp-reject').click()
    await expect.poll(() => answer(page, h)).toEqual({ error: { code: 4001, message: 'The user rejected the request.' } })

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
    // asked while the member types on another screen: the request waits under the bar, which says
    // it won't be signed (#94, point 1)
    await page.evaluate(() => (location.hash = '#/settings'))
    await tid(page, 'book-address-input').click()
    const t = await ask(page, site, safe, 'eth_signTypedData_v4', [safe, JSON.stringify(tx)])
    await expect(tid(page, 'dapp-bar')).toContainText(`${site} asked for a signature Winterlock doesn’t give`)
    await toPanel(page)
    await expect(tid(page, 'dapp-ask').locator('h1')).toHaveText('A site asked for a signature Winterlock doesn’t give')
    // a refusal from the start: its heading, reason and Close in view, the request folded (#81)
    const refusal = tid(page, 'dapp-refusal')
    await expect(refusal.locator('h2')).toHaveText('Winterlock doesn’t sign this')
    // in plain words, with "your wallet" (#94, point 2)
    await expect(tid(page, 'dapp-refusal-reason')).toHaveText(
      'It is a Safe transaction in the form of a message (SafeTx). If your wallet is a signer of another Safe, this signature could approve a transaction of that Safe. Winterlock signs transactions only as transactions.',
    )
    await expect(tid(page, 'dapp-refusal-next')).toHaveAttribute('data-told', 'yes')
    await expect(tid(page, 'dapp-refusal-next')).toContainText('Nothing was signed. Close it, and the site is told why.')
    await expect(tid(page, 'dapp-close')).toBeInViewport()
    await expect(page.getByText('Sign as your wallet')).toHaveCount(0)
    await expect(tid(page, 'dapp-refusal-request')).not.toHaveAttribute('open')
    await expect(tid(page, 'dapp-message')).toBeHidden()
    await expect(tid(page, 'dapp-message')).toContainText('SafeTx')
    for (const id of ['dapp-sign', 'dapp-sign-hold', 'dapp-reject', 'dapp-hash-like']) await expect(tid(page, id)).toHaveCount(0)
    await expect(tid(page, 'dapp-signature-note')).toHaveCount(0)
    await snap(page, '2-refused')
    // the request, unfolded: its fields named, the JSON whole, with no scroll box of its own
    await tid(page, 'dapp-refusal-request').locator('summary').click()
    await expect(tid(page, 'dapp-message')).toBeVisible()
    await expect(tid(page, 'dapp-refusal-request').getByTestId('dapp-account')).toContainText('Asked of your wallet')
    await expect(tid(page, 'dapp-message').locator('[data-testid="typed-value"][data-field="chainId"]')).toHaveText('Sepolia')
    await expect(tid(page, 'dapp-message').locator('[data-testid="typed-value"][data-field="operation"]')).toHaveText('1')
    const pre = tid(page, 'dapp-message').locator('pre.message')
    expect(await pre.evaluate((e) => e.scrollHeight <= e.clientHeight + 1)).toBe(true)
    await snap(page, '2-refused-open')
    await tid(page, 'dapp-close').click()
    await expect.poll(async () => (await answer(page, t))?.error?.code).toBe(-32602)
    expect((await answer(page, t))!.error!.message).toMatch(/^Winterlock doesn’t sign this: It is a Safe transaction in the form of a message \(SafeTx\)/)
    await expect(tid(page, 'dapp-refusal')).toHaveCount(0)
    // refused in the panel, not before it: the bar of requests refused without asking stays empty
    await expect(tid(page, 'dapp-refused')).toHaveCount(0)

    // typed data addressed to the member's own wallet: refused in plain words, and the site hears
    // why with the SafeTx refusal's code, not a rejection (#81)
    const order = {
      types: {
        EIP712Domain: [
          { name: 'name', type: 'string' },
          { name: 'chainId', type: 'uint256' },
          { name: 'verifyingContract', type: 'address' },
        ],
        Order: [
          { name: 'maker', type: 'address' },
          { name: 'amount', type: 'uint256' },
        ],
      },
      primaryType: 'Order',
      domain: { name: 'An exchange', chainId: 11155111, verifyingContract: safe },
      message: { maker: safe, amount: '5' },
    }
    const o = await ask(page, site, safe, 'eth_signTypedData_v4', [safe, JSON.stringify(order)])
    await toPanel(page)
    await expect(tid(page, 'dapp-refusal-reason')).toHaveText(
      'It names your wallet as the contract that checks it (its verifyingContract). A signature on it could be used as your wallet’s own approval, of a transaction for example. Winterlock gives such a signature only on its own screens, never to a site.',
    )
    await expect(tid(page, 'dapp-refusal-next')).toHaveAttribute('data-told', 'yes')
    await expect(tid(page, 'dapp-close')).toBeInViewport()
    await snap(page, '3-own-wallet')
    await tid(page, 'dapp-close').click()
    await expect.poll(async () => (await answer(page, o))?.error?.code).toBe(-32602)
    expect((await answer(page, o))!.error!.message).toBe('The typed data names the connected account as its verifyingContract. Winterlock doesn’t sign such data for a site.')
    await expect(tid(page, 'dapp-refused')).toHaveCount(0)

    // an unlimited permit asked as a message: held to sign, with Sign not the first button (#80, #81)
    const TOKEN = '0x1c7D4B196Cb0C7B01d743Fbc6116a902379C7238'
    const SPENDER = '0x1FD721fE2C564fFcf6Ef60ac7514fca1FeA056A2'
    const permit = {
      types: {
        EIP712Domain: [
          { name: 'name', type: 'string' },
          { name: 'version', type: 'string' },
          { name: 'chainId', type: 'uint256' },
          { name: 'verifyingContract', type: 'address' },
        ],
        Permit: [
          { name: 'owner', type: 'address' },
          { name: 'spender', type: 'address' },
          { name: 'value', type: 'uint256' },
          { name: 'nonce', type: 'uint256' },
          { name: 'deadline', type: 'uint256' },
        ],
      },
      primaryType: 'Permit',
      domain: { name: 'USDC', version: '2', chainId: 11155111, verifyingContract: TOKEN },
      message: { owner: safe, spender: SPENDER, value: (2n ** 256n - 1n).toString(), nonce: '0', deadline: '1893456000' },
    }
    const pm = await ask(page, site, safe, 'eth_signTypedData_v4', [safe, JSON.stringify(permit)])
    await toPanel(page)
    await expect(tid(page, 'permit')).toHaveAttribute('data-unlimited', 'yes')
    await expect(tid(page, 'permit')).toContainText('from your wallet')
    await expect(tid(page, 'permit-signature-until')).toHaveText('until 2030-01-01 00:00 UTC')
    await expect(tid(page, 'permit-allowance-ends')).toHaveText('never on its own (it stays until it is changed)')
    await expect(tid(page, 'permit-no-change')).toHaveText(
      'The site uses the signature with the amount it asked for, so the amount can’t be changed here. If you don’t want to allow an unlimited amount, reject it.',
    )
    // that is its one line before the buttons: what a permit is, folded with the EIP-1271 note (#92, point 3)
    await expect(tid(page, 'permit-line')).toHaveCount(0)
    await expect(tid(page, 'permit-facts')).toBeHidden()
    await expect(tid(page, 'permit-facts')).toHaveText(
      'A permit is a signature, not a transaction: once signed, it can be used until its deadline without asking you again. No queue shows it, since it isn’t a transaction. Many tokens take a permit only from an ordinary account’s key and refuse a Safe’s signature.',
    )
    await expect(tid(page, 'dapp-signature-note').locator('summary')).toHaveText('The site gets your wallet’s signature (EIP-1271)')
    await expect(tid(page, 'dapp-buttons')).toHaveAttribute('data-hold', 'unlimited')
    await expect(tid(page, 'dapp-sign')).toHaveCount(0)
    const permitHold = tid(page, 'dapp-sign-hold')
    await expect(permitHold).toHaveText('Hold to sign anyway')
    await expect(permitHold).toHaveClass(/secondary/)
    await expect(tid(page, 'dapp-reject')).not.toHaveClass(/secondary/)
    // the typed data in full is folded; unfolded, its fields are named
    await expect(tid(page, 'typed-raw')).not.toHaveAttribute('open')
    await expect(tid(page, 'typed-raw').locator('pre.message')).toBeHidden()
    await snap(page, '4-unlimited-permit')
    await tid(page, 'typed-raw').locator('summary').click()
    const value = (f: string) => tid(page, 'typed-raw').locator(`[data-testid="typed-value"][data-field="${f}"]`)
    await expect(value('value')).toHaveAttribute('data-kind', 'unlimited')
    await expect(value('owner')).toContainText('your wallet')
    await expect(value('deadline')).toHaveText('2030-01-01 00:00 UTC')
    await expect(value('chainId')).toHaveText('Sepolia')
    await snap(page, '4-unlimited-permit-open')
    // a click signs nothing
    await permitHold.click()
    await page.waitForTimeout(500)
    expect(await answer(page, pm)).toBeNull()
    await expect(permitHold).toHaveAttribute('data-hint', 'yes')
    await tid(page, 'dapp-reject').click()
    await expect.poll(() => answer(page, pm)).toEqual({ error: { code: 4001, message: 'The user rejected the request.' } })

    // a dapp on the list (an entry put there for this test): the note, and the ordinary Sign
    await page.evaluate(async () => {
      const { NO_1271 } = await import('/src/lib/no-1271.ts' as string)
      NO_1271.push({ name: 'A test dapp', hosts: ['dapp.example'], note: 'its own docs say so', source: 'https://docs.dapp.example/wallets', lastChecked: '2026-12-11' })
    })
    const m = await ask(page, 'https://swap.dapp.example', safe, 'personal_sign', ['Sign in to swap.dapp.example', safe])
    await toPanel(page)
    const note = tid(page, 'dapp-no-1271')
    await expect(note).toContainText('A test dapp is on Winterlock’s list of dapps that don’t take a Safe’s signature (EIP-1271): its own docs say so (last checked 2026-12-11, source)')
    await expect(note.getByRole('link', { name: 'source' })).toHaveAttribute('href', 'https://docs.dapp.example/wallets')
    await expect(tid(page, 'dapp-sign')).toBeVisible()
    await expect(tid(page, 'dapp-hash-like')).toHaveCount(0)
    await snap(page, '5-listed')
    await tid(page, 'dapp-reject').click()
    await expect.poll(async () => (await answer(page, m))?.error?.code).toBe(4001)
  })
})
