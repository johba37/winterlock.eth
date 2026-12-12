// A Safe's batch of dapp calls (lib/batch.ts, screens/batch.tsx), on a local fork of Sepolia with
// the relayer's build running against it and Safe's service played by fake-service.ts. The sites'
// requests reach the panel's queue through lib/dapp-ext.ts's answerSite, as the extension's
// listener hands them over: the dev server serves that module to the page, and the test calls it
// there. The extension's own run (extension-dapp.spec.ts) needs a package.
//
//   a site's two transactions put in the batch; its wallet_sendCalls (EIP-5792) with two calls and
//   an id of its own put in too; another site's transaction added only by holding past the warning;
//   a third site rejected three times is refused without asking, until the member allows it again;
//   on the batch's screen the other site's call removed (that site is told no), the member's own
//   Safe created by the relayer, the batch quoted, signed once and sent: one delegatecall to
//   MultiSendCallOnly at nonce 0; each site gets its answer, and wallet_getCallsStatus says 200;
//   a call put in the batch is still there after a reload, its site no longer waiting; discarded.
//
// Runs only with E2E_FORK_URL (e.g. https://ethereum-sepolia-rpc.publicnode.com), anvil and the
// relayer's build. Spends nothing: nothing is sent to Sepolia itself.

import { type Page, expect, test } from './fixtures'
import { type Address, type Hex, decodeFunctionData, encodeFunctionData, getAddress, keccak256, parseAbi, parseEther, toHex } from 'viem'
import { PERMIT2 } from '../src/lib/approvals'
import { MULTISEND, SAFE_ABI } from '../src/lib/safe'
import { soloSafe } from '../src/lib/solo'
import { newWords, pairHere, tid, useRelayer } from './admin'
import { FakeService } from './fake-service'
import { BOB, LocalChain, shot, useLocalRpc } from './local'
import { TestRelayer, haveRelayerBuild } from './relayer'

const FORK = process.env.E2E_FORK_URL
const CAROL = getAddress(keccak256(toHex('batch run: second recipient')).slice(0, 42))
const ONE = 'https://one.example'
const TWO = 'https://two.example'
const THREE = 'https://three.example'
const snap = async (p: Page, name: string) => {
  if (process.env.E2E_DIR) await shot(p, `${process.env.E2E_DIR}/shots`, `batch-${name}`)
}

type Asked = { state: 'waiting' } | { state: 'answered'; result: any } | { state: 'failed'; error: { code: number; message: string } }

/** A site's request, handed to the panel as the extension's listener does; its answer lands in
 * window.__asked[name]. */
async function ask(p: Page, name: string, origin: string, safe: Address, method: string, params: unknown[]) {
  const args = JSON.stringify({ name, origin, safe, method, params })
  await p.evaluate(`(async () => {
    const a = ${args}
    const m = await import('/src/lib/dapp-ext.ts')
    const { activeProfile } = await import('/src/lib/profiles.ts')
    const { openDb } = await import('/src/lib/db.ts')
    const db = await openDb(indexedDB, (await activeProfile(indexedDB)).db)
    window.__asked = window.__asked || {}
    window.__asked[a.name] = { state: 'waiting' }
    const site = { origin: a.origin, chain: 11155111, safe: a.safe, at: 0 }
    m.answerSite({ db }, { origin: a.origin, tabId: null }, site, a.method, a.params).then(
      (result) => (window.__asked[a.name] = { state: 'answered', result }),
      (e) => (window.__asked[a.name] = { state: 'failed', error: { code: e.code, message: e.message } }),
    )
  })()`)
}

const asked = (p: Page, name: string): Promise<Asked> => p.evaluate(`window.__asked[${JSON.stringify(name)}]`) as Promise<Asked>

/** Holds a "hold to continue" button until it acts. */
async function hold(p: Page, id: string) {
  // in view first: at the side panel's width the button may be below the fold
  await tid(p, id).scrollIntoViewIfNeeded()
  const box = (await tid(p, id).boundingBox())!
  await p.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
  await p.mouse.down()
  await p.waitForTimeout(2000)
  await p.mouse.up()
}

const transfer = (to: Address, eth: string) => ({ to, value: toHex(parseEther(eth)) })

test.describe('a Safe’s batch of dapp calls', () => {
  const chain = new LocalChain()
  const relayer = new TestRelayer()

  test.beforeAll(async () => {
    test.skip(!FORK || !haveRelayerBuild(), 'needs E2E_FORK_URL and the relayer’s build')
    await chain.fork(FORK!)
    await relayer.start(chain)
  })

  test.afterAll(async ({}, info) => {
    if (info.status !== 'passed' && relayer.log) console.log(`the relayer said:\n${relayer.log}`)
    relayer.stop()
    chain.stop()
  })

  test('sites’ calls put in one batch, signed once and sent; answers, limits and floods', async ({ page, baseURL }) => {
    test.setTimeout(600_000)
    // the side panel's width (#79)
    await page.setViewportSize({ width: 360, height: 760 })
    const problems: string[] = []
    page.on('pageerror', (e) => problems.push(e.message))
    const svc = new FakeService(chain.client() as any, await chain.client().getBlockNumber())
    await svc.install(page)
    await useLocalRpc(page, baseURL!, chain.url)
    await useRelayer(page, baseURL!, relayer.url)
    const { owner } = await newWords(page, baseURL!)
    await pairHere(page, 1)
    const safe = soloSafe(owner)
    await chain.setBalance(safe, parseEther('0.05'))
    await page.goto(`${baseURL}/#/`)
    const bob = await chain.client().getBalance({ address: BOB })

    // the first site's transaction: on its screen, put in the batch; the panel says so (#79)
    await ask(page, 'a1', ONE, safe, 'eth_sendTransaction', [transfer(BOB, '0.001')])
    await expect(tid(page, 'dapp-origin')).toHaveText(ONE)
    await expect(tid(page, 'batch-add-panel')).toHaveAttribute('data-count', '0')
    // "Add to batch" among the request's buttons, before Reject (#79)
    await expect(tid(page, 'dapp-ask').locator('.actions [data-testid="batch-add"] ~ [data-testid="dapp-reject"]')).toHaveCount(1)
    await snap(page, '1-ask')
    await tid(page, 'batch-add').click()
    await expect(tid(page, 'dapp-done')).toHaveAttribute('data-kind', 'batched')
    await expect(tid(page, 'dapp-done')).toHaveAttribute('data-calls', '1')
    await expect(tid(page, 'dapp-open-batch')).toBeVisible()
    await snap(page, '1-batched')
    expect(await asked(page, 'a1')).toEqual({ state: 'waiting' })
    // "Go to your wallet": there, where nothing is being filled in, the next request opens by itself (#90)
    await expect(tid(page, 'dapp-leave')).toHaveAttribute('data-to', 'safe')
    await tid(page, 'dapp-leave').click()
    await expect(tid(page, 'safe')).toBeVisible()
    expect(page.url()).toContain(`#/safe/11155111/${safe}`)
    await ask(page, 'a2', ONE, safe, 'eth_sendTransaction', [transfer(BOB, '0.002')])
    await expect(tid(page, 'dapp-origin')).toHaveText(ONE)
    expect(page.url()).toMatch(/#\/dapp$/)
    // the note still says what the button does, and what the batch holds (#79), and that the batch
    // is quoted once (#90)
    await expect(tid(page, 'batch-add-panel')).toHaveAttribute('data-count', '1')
    // it came up by itself, maybe under the pointer: a click at once does nothing, Reject alone
    // isn't greyed; a moment later the button acts (lib/click-guard.ts, #90)
    await expect(tid(page, 'dapp-guard')).toHaveAttribute('data-guard', 'on')
    await expect(tid(page, 'batch-add')).toHaveCSS('opacity', '0.5')
    await expect(tid(page, 'dapp-reject')).toHaveCSS('opacity', '1')
    await tid(page, 'batch-add').click({ force: true })
    await page.keyboard.press('Enter')
    await expect(tid(page, 'dapp-done')).toHaveCount(0)
    expect(await asked(page, 'a2')).toEqual({ state: 'waiting' })
    await expect(tid(page, 'dapp-guard')).toHaveAttribute('data-guard', 'off')
    await expect(tid(page, 'batch-add')).toHaveCSS('opacity', '1')
    await expect(tid(page, 'dapp-done')).toHaveCount(0)
    await tid(page, 'batch-add').click()
    await expect(tid(page, 'dapp-done')).toHaveAttribute('data-calls', '2')

    // its wallet_sendCalls: two calls asked for together, with an id of its own
    await ask(page, 'a3', ONE, safe, 'wallet_getCapabilities', [safe])
    await expect.poll(() => asked(page, 'a3')).toEqual({ state: 'answered', result: { '0xaa36a7': { atomic: { status: 'supported' }, atomicBatch: { supported: true } } } })
    await ask(page, 'a4', ONE, safe, 'wallet_sendCalls', [
      { version: '2.0.0', id: 'e2e-batch-1', chainId: '0xaa36a7', from: safe, atomicRequired: true, calls: [transfer(BOB, '0.0001'), transfer(CAROL, '0.0002')] },
    ])
    await expect(tid(page, 'dapp-ask')).toContainText('A site asks for 2 calls in one transaction')
    await expect(tid(page, 'ask-call')).toHaveCount(2)
    // the last answer in one line above it, the rest folded (#90, #92, #94)
    await expect(tid(page, 'dapp-answered-last')).toHaveAttribute('data-kind', 'batched')
    await expect(tid(page, 'dapp-answered-last').locator('summary')).toBeVisible()
    await expect(tid(page, 'dapp-answered-last').getByTestId('dapp-done')).toBeHidden()
    await snap(page, '2-calls')
    await tid(page, 'batch-add').click()
    await expect(tid(page, 'dapp-done')).toHaveAttribute('data-calls', '4')
    // the same id again: refused at once
    await ask(page, 'a5', ONE, safe, 'wallet_sendCalls', [{ version: '2.0.0', id: 'e2e-batch-1', chainId: '0xaa36a7', atomicRequired: true, calls: [transfer(BOB, '0.0001')] }])
    await expect.poll(() => asked(page, 'a5')).toMatchObject({ state: 'failed', error: { code: 5720 } })

    // another site's transaction joins only by holding past the warning
    await ask(page, 'b1', TWO, safe, 'eth_sendTransaction', [transfer(BOB, '0.003')])
    await expect(tid(page, 'batch-other-sites')).toContainText(ONE)
    await expect(tid(page, 'batch-add')).toHaveCount(0)
    await snap(page, '3-other-site')
    await hold(page, 'batch-add-shared')
    await expect(tid(page, 'dapp-done')).toHaveAttribute('data-calls', '5')

    // a third site, rejected three times: its next request is refused without asking
    for (let i = 0; i < 3; i++) {
      await ask(page, `c${i}`, THREE, safe, 'eth_sendTransaction', [transfer(BOB, '0.004')])
      await expect(tid(page, 'dapp-origin')).toHaveText(THREE)
      await tid(page, 'dapp-reject').click()
      await expect.poll(() => asked(page, `c${i}`)).toMatchObject({ state: 'failed', error: { code: 4001 } })
      // the panel says it was rejected, and what the site was told (#92)
      await expect(tid(page, 'dapp-answered')).toHaveAttribute('data-kind', 'rejected')
      await expect(tid(page, 'dapp-done')).toHaveAttribute('data-kind', 'rejected')
      if (i === 0) await snap(page, '3b-rejected')
    }
    await ask(page, 'c3', THREE, safe, 'eth_sendTransaction', [transfer(BOB, '0.004')])
    await expect.poll(() => asked(page, 'c3')).toMatchObject({ state: 'failed', error: { code: 4001, message: expect.stringContaining('refuses its requests') } })
    await expect(tid(page, 'dapp-ask')).toHaveCount(0)
    await expect(tid(page, 'quiet-bar')).toHaveAttribute('data-origin', THREE)
    await snap(page, '4-quiet')
    await tid(page, 'quiet-allow').click()
    await expect(tid(page, 'quiet-bar')).toHaveCount(0)
    // from the last rejection's screen to the wallet, where the batch's bar is
    await tid(page, 'dapp-leave').click()

    // the batch: the requests grouped by site (#79); the other site's call removed, and that site told no
    await tid(page, 'batch-bar').click()
    await expect(tid(page, 'batch')).toBeVisible()
    await expect(tid(page, 'batch-site')).toHaveCount(2)
    await expect(tid(page, 'batch-site-name')).toHaveText([ONE, TWO])
    await expect(tid(page, 'batch-item')).toHaveCount(4)
    await expect(tid(page, 'batch-site').nth(0).getByTestId('batch-item')).toHaveCount(3)
    await expect(tid(page, 'batch-call')).toHaveCount(5)
    await expect(tid(page, 'batch-together')).toHaveCount(1)
    // the jargon folded (#79)
    await expect(tid(page, 'batch-how').locator('p')).toBeHidden()
    await expect(tid(page, 'batch-sites-warning')).toBeVisible()
    await expect(tid(page, 'create-first')).toBeVisible({ timeout: 60_000 })
    await snap(page, '5-batch')
    await tid(page, 'batch-item').nth(3).getByTestId('batch-remove').click()
    await expect(tid(page, 'batch-item')).toHaveCount(3)
    await expect(tid(page, 'batch-sites-warning')).toHaveCount(0)
    await expect.poll(() => asked(page, 'b1')).toMatchObject({ state: 'failed', error: { code: 4001, message: 'the member took the call out of the batch' } })

    // the member's own Safe created first, then the batch quoted at nonce 0, signed once and sent
    await expect(tid(page, 'create-first')).toBeVisible({ timeout: 60_000 })
    await tid(page, 'create-safe').click()
    await expect(tid(page, 'batch-cost')).toHaveAttribute('data-nonce', '0', { timeout: 300_000 })
    // the cost and Sign in view without scrolling, at the foot, at the side panel's size (#90)
    await page.evaluate(() => window.scrollTo(0, 0))
    await expect(tid(page, 'batch-foot')).toBeInViewport()
    await expect(tid(page, 'batch-sign-send')).toBeInViewport()
    await expect(tid(page, 'batch-cost')).toBeInViewport()
    // what the member sees, the panel's height only (snap takes the whole page)
    if (process.env.E2E_DIR) await page.screenshot({ path: `${process.env.E2E_DIR}/shots/batch-6-quoted-view.png` })
    // the nonce in Details, folded (#79)
    await expect(tid(page, 'tx-nonce')).toHaveText('0')
    await expect(tid(page, 'tx-nonce')).toBeHidden()
    await snap(page, '6-quoted')
    await tid(page, 'batch-sign-send').click()
    await expect(tid(page, 'batch-done')).toHaveAttribute('data-tx', /^0x[0-9a-f]{64}$/, { timeout: 300_000 })
    await expect(tid(page, 'batch-done')).toHaveAttribute('data-status', /^(included|sent)$/)
    await snap(page, '7-sent')
    const hash = (await tid(page, 'batch-done').getAttribute('data-hash')) as Hex
    const tx = (await tid(page, 'batch-done').getAttribute('data-tx')) as Hex
    expect(tx).toMatch(/^0x[0-9a-f]{64}$/)

    // each site its answer: the transaction's hash, or {id} under its own id
    await expect.poll(() => asked(page, 'a1')).toEqual({ state: 'answered', result: tx })
    expect(await asked(page, 'a2')).toEqual({ state: 'answered', result: tx })
    expect(await asked(page, 'a4')).toEqual({ state: 'answered', result: { id: 'e2e-batch-1' } })
    // on the chain: one execTransaction, a delegatecall to MultiSendCallOnly, at nonce 0
    const r = await chain.client().waitForTransactionReceipt({ hash: tx })
    expect(r.status).toBe('success')
    const exec = decodeFunctionData({ abi: SAFE_ABI, data: (await chain.client().getTransaction({ hash: tx })).input })
    expect(exec.functionName).toBe('execTransaction')
    expect(getAddress(exec.args[0] as Address)).toBe(MULTISEND.address)
    expect(exec.args[3]).toBe(1)
    expect(await chain.client().readContract({ address: safe, abi: parseAbi(['function nonce() view returns (uint256)']), functionName: 'nonce' })).toBe(1n)
    expect(await chain.client().getBalance({ address: BOB })).toBe(bob + parseEther('0.0031'))
    expect(await chain.client().getBalance({ address: CAROL })).toBe(parseEther('0.0002'))
    // nothing went to Safe's service
    expect(svc.txs.size).toBe(0)
    expect((await relayer.get(`/transactions/${hash}`)).status).toBe('included')

    // the site follows its calls by its id: 200, with the receipt
    await ask(page, 'a6', ONE, safe, 'wallet_getCallsStatus', ['e2e-batch-1'])
    await expect.poll(() => asked(page, 'a6')).toMatchObject({ state: 'answered', result: { id: 'e2e-batch-1', status: 200, atomic: true, receipts: [{ transactionHash: tx, status: '0x1' }] } })
    // another site doesn't know it
    await ask(page, 'b2', TWO, safe, 'wallet_getCallsStatus', ['e2e-batch-1'])
    await expect.poll(() => asked(page, 'b2')).toMatchObject({ state: 'failed', error: { code: 5730 } })

    // a call put in the batch outlives the page; its site no longer waits; discarded
    await page.goto(`${baseURL}/#/`)
    await ask(page, 'a7', ONE, safe, 'eth_sendTransaction', [transfer(BOB, '0.0005')])
    await tid(page, 'batch-add').click()
    await expect(tid(page, 'dapp-done')).toHaveAttribute('data-calls', '1')
    await page.reload()
    await expect(tid(page, 'batch-bar')).toHaveAttribute('data-count', '1', { timeout: 30_000 })
    await tid(page, 'batch-bar').click()
    await expect(tid(page, 'batch-not-waiting')).toBeVisible()
    await snap(page, '8-after-reload')
    await tid(page, 'batch-discard').click()
    await expect(tid(page, 'batch-bar')).toHaveCount(0)
    expect(problems).toEqual([])
  })

  test('a Permit2 allowance above the token supply is flagged in the request and in the saved batch', async ({ page, baseURL }) => {
    const svc = new FakeService(chain.client() as any, await chain.client().getBlockNumber())
    await svc.install(page)
    await useLocalRpc(page, baseURL!, chain.url)
    await useRelayer(page, baseURL!, relayer.url)
    const { owner } = await newWords(page, baseURL!)
    await pairHere(page, 1)
    const safe = soloSafe(owner)
    await page.goto(`${baseURL}/#/`)
    const usdc = getAddress('0x1c7D4B196Cb0C7B01d743Fbc6116a902379C7238')
    const data = encodeFunctionData({
      abi: parseAbi(['function approve(address token, address spender, uint160 amount, uint48 expiration)']),
      functionName: 'approve',
      args: [usdc, BOB, 10n ** 40n, 1_893_456_000],
    })
    await ask(page, 'permit', ONE, safe, 'wallet_sendCalls', [
      { version: '2.0.0', chainId: '0xaa36a7', from: safe, atomicRequired: true, calls: [{ to: PERMIT2, data }] },
    ])
    const check = async (id: string) => {
      const row = tid(page, id)
      await expect(row.locator('[data-approval="permit2"]')).toHaveAttribute('data-unlimited-by', 'supply')
      await expect(row.getByTestId('decode-warning')).toHaveCount(1)
    }
    await check('ask-call')
    await tid(page, 'batch-add').click()
    await expect(tid(page, 'dapp-done')).toHaveAttribute('data-kind', 'batched')
    await page.reload()
    await tid(page, 'batch-bar').click()
    await check('batch-call')
    await tid(page, 'batch-discard').click()
  })
})
