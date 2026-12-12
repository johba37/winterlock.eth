// "Balance changes, estimated on the chain as it is now" (screens/balance-changes.tsx, lib/balance-changes.ts)
// on each screen that shows a SafeTx, on a local fork of Sepolia with the relayer's build running
// against it and Safe's service played by fake-service.ts:
//   - a new transfer of a 1-of-1 Safe: ETH out, with the red warning at 60% of its ETH, the
//     relayer's fee in ETH counted at its most (up to 61% or more), and none at 1%; a test token's
//     transfer, 40% of it, without the warning (the fee is in ETH); how it was estimated, folded;
//   - a site's request (the panel's queue, as the extension fills it): all of the token out, red;
//     a site's wrap of ETH into WETH: the WETH coming in is listed too (#76);
//   - the relayer's fee: a line of its own in the list, at its most (#76);
//   - a batch that wraps ETH and pays with the WETH: no warning for WETH, which comes in on balance (#78);
//   - a new transfer where the RPC can't run it: the box links to Settings' Networks, which says the
//     endpoint can't (#83), and the button says it signs without an estimate (#76);
//   - a 2-of-2 Safe's proposal, waiting for the second signature: the transaction's screen runs it
//     with eth_simulateV1; with the RPC refusing that, with debug_traceCall; refusing both, it says
//     it couldn't simulate and only checks whether the call fails; once the Safe holds too little
//     for it, the call fails and the fee's line stays: executed, it would still pay it (#75).
// Spends nothing: nothing is sent to Sepolia itself.
//
// Runs only with E2E_FORK_URL (e.g. https://ethereum-sepolia-rpc.publicnode.com), anvil and the
// relayer's build.

import { type Page, expect, test } from './fixtures'
import { type Address, type Hex, encodeFunctionData, getAddress, parseAbi, parseEther, toHex, zeroAddress } from 'viem'
import { batchTx } from '../src/lib/safe'
import { newWords, pairHere, settingOf, tid, useRelayer } from './admin'
import { FakeService } from './fake-service'
import { BOB, LocalChain, shot, useLocalRpc } from './local'
import { TestRelayer, haveRelayerBuild } from './relayer'
import { TEST_TOKEN_CODE } from './test-token'

const FORK = process.env.E2E_FORK_URL
// the panel's title, as the guardrails word it (screens/balance-changes.tsx)
const TITLE = 'Balance changes, estimated on the chain as it is now'
const SEPOLIA = 11155111
// anvil's first default account, unlocked on the fork
const FUNDER = getAddress('0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266')
const ERC20 = parseAbi(['function transfer(address to, uint256 amount) returns (bool)'])
// Sepolia's WETH (lib/balance-changes.ts, WETH): real on the fork
const WETH = getAddress('0xfFf9976782d46CC05630D1f6eBAb18b2324d6B14')
const WRAP = '0xd0e30db0' as Hex
const snap = async (p: Page, name: string) => {
  if (process.env.E2E_DIR) await shot(p, `${process.env.E2E_DIR}/shots`, `balance-changes-${name}`)
}

test.describe('Estimated balance changes before signing', () => {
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

  /** A transaction from anvil's unlocked account, waited for. */
  async function fund(tx: { to?: Address; data: Hex; value?: Hex }) {
    const c = chain.client()
    const hash = (await c.request({ method: 'eth_sendTransaction', params: [{ from: FUNDER, ...tx }] } as never)) as Hex
    return c.waitForTransactionReceipt({ hash })
  }

  async function join(p: Page, baseURL: string, safe: Address) {
    await p.goto(`${baseURL}/#/join/${safe}`)
    await expect(tid(p, 'join-state')).toHaveAttribute('data-state', 'ready', { timeout: 30_000 })
    await tid(p, 'join-ask').click()
    await expect(tid(p, 'join-state')).toHaveAttribute('data-state', 'joined', { timeout: 300_000 })
    const id = (await settingOf(p, `adminSetup:${SEPOLIA}:${safe.toLowerCase()}`)).id
    await expect.poll(async () => (await relayer.get(`/setup/${id}`)).status, { timeout: 60_000 }).toBe('included')
  }

  /** A transfer to BOB on the Safe's screen, up to the relayer's quote. */
  async function quote(p: Page, baseURL: string, safe: Address, amount: string, token?: Address) {
    await p.goto(`${baseURL}/#/safe/${SEPOLIA}/${safe}`)
    await tid(p, 'new-transfer').click()
    if (token) {
      await tid(p, 'asset').selectOption('token')
      await tid(p, 'token-input').fill(token)
    }
    await tid(p, 'to-input').fill(BOB)
    await tid(p, 'amount-input').fill(amount)
    await tid(p, 'review').click()
    await expect(tid(p, 'relayer-cost')).toBeVisible({ timeout: 60_000 })
  }

  /** The panel, once its run is done. */
  async function ran(p: Page, state = 'ran') {
    const panel = tid(p, 'balance-changes')
    await expect(panel).toHaveAttribute('data-state', state, { timeout: 60_000 })
    await expect(panel).toContainText(TITLE)
    return panel
  }

  /** The RPC answers `methods` as a node without them does (JSON-RPC's -32601); none: as it is. */
  let atRpc: ((u: URL) => boolean) | null = null
  async function refuse(p: Page, methods: string[]) {
    if (atRpc) await p.unroute(atRpc)
    atRpc = null
    if (!methods.length) return
    const origin = new URL(chain.url).origin
    atRpc = (u) => u.origin === origin
    await p.route(
      atRpc,
      async (r) => {
        const body = r.request().method() === 'POST' ? r.request().postDataJSON() : null
        if (!body || Array.isArray(body) || !methods.includes(body.method)) return r.fallback()
        await r.fulfill({
          status: 200,
          contentType: 'application/json',
          headers: { 'access-control-allow-origin': '*' },
          body: JSON.stringify({ jsonrpc: '2.0', id: body.id, error: { code: -32601, message: `the method ${body.method} does not exist/is not available` } }),
        })
      },
    )
  }

  test('a transfer, a site’s request and a waiting transaction show what they move; a refused method falls back', async ({ browser, baseURL }) => {
    test.setTimeout(900_000)
    const svc = new FakeService(chain.client() as any, await chain.client().getBlockNumber())
    const ctx = await browser.newContext()
    const p = await ctx.newPage()
    await p.setViewportSize({ width: 430, height: 900 })
    await svc.install(p)
    await useLocalRpc(p, baseURL!, chain.url)
    await useRelayer(p, baseURL!, relayer.url)
    const { owner } = await newWords(p, baseURL!)
    await pairHere(p, 1)

    // a 1-of-1 Safe with 1 ETH and 1 TST (6 decimals)
    const safe = await chain.createSafe([owner], 41n)
    const token = getAddress((await fund({ data: TEST_TOKEN_CODE })).contractAddress!)
    await fund({ to: token, data: encodeFunctionData({ abi: ERC20, functionName: 'transfer', args: [safe, 1_000_000n] }) })
    await join(p, baseURL!, safe)

    await test.step('the Safe’s screen names the WETH it holds, which this browser never saw it deal with (#83)', async () => {
      await fund({ to: WETH, data: WRAP, value: toHex(parseEther('0.02')) })
      await fund({ to: WETH, data: encodeFunctionData({ abi: ERC20, functionName: 'transfer', args: [safe, parseEther('0.02')] }) })
      await p.goto(`${baseURL}/#/safe/${SEPOLIA}/${safe}`)
      const holds = tid(p, 'safe-balance')
      await expect(holds.locator(`[data-testid="held-token"][data-token="${WETH}"]`)).toContainText('0.02 WETH', { timeout: 30_000 })
      // a token the app doesn't know, which no transaction here has named yet, isn't
      await expect(holds.locator(`[data-testid="held-token"][data-token="${token}"]`)).toHaveCount(0)
      await snap(p, 'safe-holds')
    })

    await test.step('a new transfer of 60% of its ETH: listed, and red', async () => {
      await quote(p, baseURL!, safe, '0.6')
      const panel = await ran(p)
      await expect(panel).toHaveAttribute('data-method', 'eth_simulateV1')
      const rows = panel.getByTestId('balance-change')
      await expect(rows).toHaveCount(1)
      await expect(rows.first()).toHaveAttribute('data-dir', 'out')
      await expect(rows.first()).toHaveAttribute('data-asset', 'eth')
      await expect(rows.first()).toHaveAttribute('data-amount', '600000000000000000')
      await expect(rows.first()).toContainText('−0.6 ETH')
      // the relayer's fee is paid in ETH: the share counts it at its most, rounded up
      const warning = panel.getByTestId('large-outflow')
      await expect(warning).toHaveAttribute('data-asset', 'eth')
      const fee = BigInt((await warning.getAttribute('data-refund'))!)
      expect(fee).toBeGreaterThan(0n)
      const most = 600_000_000_000_000_000n + fee
      await expect(warning).toHaveAttribute('data-percent', String((most * 100n + 10n ** 18n - 1n) / 10n ** 18n))
      // the relayer's fee: a line of its own, at its most, exact in data-value (#76)
      const feeLine = panel.getByTestId('balance-change-fee')
      await expect(feeLine).toHaveAttribute('data-to', 'relayer')
      await expect(feeLine).toHaveAttribute('data-asset', 'eth')
      await expect(feeLine).toHaveAttribute('data-amount', String(fee))
      await expect(feeLine.locator('[data-value]')).toHaveAttribute('data-value', String(fee))
      // the relayer's "at most" line: the same, three digits, exact in its title and data-value (#83)
      const atMost = tid(p, 'relayer-cost').locator('strong[data-value]')
      await expect(atMost).toHaveAttribute('data-value', String(fee))
      await expect(atMost).toHaveText(await feeLine.locator('[data-value]').innerText())
      // how it was estimated: folded
      const how = panel.getByTestId('balance-changes-how')
      await expect(how.getByTestId('balance-changes-listed')).toBeHidden()
      // opened: what is listed and what isn't; the rest in a fold of its own (#96)
      await how.locator('summary').first().click()
      await expect(how.getByTestId('balance-changes-listed')).toHaveText(/^Listed: ETH and token transfers.*Not listed: owner changes.*\(wrapping and unwrapping WETH are listed\)\.$/)
      await expect(how.getByTestId('balance-changes-run').locator('p')).toBeHidden()
      await snap(p, 'send-eth-how')
      await how.getByTestId('balance-changes-run').locator('summary').click()
      await expect(how.getByTestId('balance-changes-run').locator('p')).toContainText('How: the Safe’s own execTransaction, run with eth_simulateV1')
      await how.locator('summary').first().click()
      // exact words: the panel never says a transaction is safe
      await expect(panel).not.toContainText(/\bsafe to\b|is safe/i)
      await snap(p, 'send-eth')
      // signing stays open: the warning doesn't stop it
      await expect(tid(p, 'sign-send')).toBeEnabled()
    })

    await test.step('1% of its ETH, then 40% of its token: listed, no warning', async () => {
      await quote(p, baseURL!, safe, '0.01')
      let panel = await ran(p)
      await expect(panel.getByTestId('balance-change')).toHaveAttribute('data-amount', '10000000000000000')
      await expect(panel.getByTestId('large-outflow')).toHaveCount(0)
      await quote(p, baseURL!, safe, '0.4', token)
      panel = await ran(p)
      const row = panel.getByTestId('balance-change')
      await expect(row).toHaveAttribute('data-asset', `erc20:${token.toLowerCase()}`)
      await expect(row).toHaveAttribute('data-amount', '400000')
      await expect(row).toContainText('−0.4 TST')
      // the token's address, short, whole in its title (#76)
      await expect(row.locator(`[data-address="${token}"]`)).toHaveAttribute('title', token)
      // the fee is in ETH: the token's share is its own, and the fee has its own line
      await expect(panel.getByTestId('large-outflow')).toHaveCount(0)
      await expect(panel.getByTestId('balance-change-fee')).toHaveAttribute('data-asset', 'eth')
      await snap(p, 'send-token')
    })

    await test.step('a site’s request for all of the token: red; rejected', async () => {
      await p.goto(`${baseURL}/#/`)
      const call = { to: token, value: '0', data: encodeFunctionData({ abi: ERC20, functionName: 'transfer', args: [BOB, 1_000_000n] }) }
      // the request as the extension's panel queues it (lib/dapp-ext.ts), in the app's own module
      await p.evaluate(
        async ({ safe, call }) => {
          const { enqueue } = await import('/src/lib/dapp-ext.ts' as string)
          const site = { origin: 'https://dapp.example', chain: 11155111, safe, at: Date.now() }
          ;(window as any).asked = enqueue({ origin: site.origin, tabId: null }, site, { kind: 'tx', call: { ...call, value: BigInt(call.value) } }).catch((e: Error) => e.message)
        },
        { safe, call },
      )
      await expect(tid(p, 'dapp-ask')).toBeVisible()
      await expect(tid(p, 'relayer-cost')).toBeVisible({ timeout: 60_000 })
      // "Add to batch" is offered too: the quote is for sending it alone (#90)
      await expect(tid(p, 'relayer-cost')).toHaveAttribute('data-alone', 'yes')
      await expect(tid(p, 'batch-add')).toBeVisible()
      const panel = await ran(p)
      await expect(panel.getByTestId('balance-change')).toHaveAttribute('data-amount', '1000000')
      await expect(panel.getByTestId('large-outflow')).toHaveAttribute('data-percent', '100')
      await expect(panel.getByTestId('large-outflow')).not.toHaveAttribute('data-refund', /./)
      await snap(p, 'dapp')
      await tid(p, 'dapp-reject').click()
      expect(await p.evaluate(() => (window as any).asked)).toContain('rejected')
    })

    await test.step('a site’s wrap of 0.01 ETH: the WETH coming in is listed, and its description wins (#76)', async () => {
      await p.goto(`${baseURL}/#/`)
      await p.evaluate(
        async ({ safe, weth, wrap }) => {
          const { enqueue } = await import('/src/lib/dapp-ext.ts' as string)
          const site = { origin: 'https://dapp.example', chain: 11155111, safe, at: Date.now() }
          ;(window as any).asked = enqueue({ origin: site.origin, tabId: null }, site, { kind: 'tx', call: { to: weth, value: 10n ** 16n, data: wrap } }).catch((e: Error) => e.message)
        },
        { safe, weth: WETH, wrap: WRAP },
      )
      await expect(tid(p, 'relayer-cost')).toBeVisible({ timeout: 60_000 })
      const panel = await ran(p)
      const rows = panel.getByTestId('balance-change')
      await expect(rows).toHaveCount(2)
      await expect(rows.nth(0)).toHaveAttribute('data-asset', 'eth')
      await expect(rows.nth(0)).toHaveAttribute('data-dir', 'out')
      await expect(rows.nth(1)).toHaveAttribute('data-asset', `erc20:${WETH.toLowerCase()}`)
      await expect(rows.nth(1)).toHaveAttribute('data-dir', 'in')
      await expect(rows.nth(1)).toHaveAttribute('data-amount', String(10n ** 16n))
      // the ERC-7730 description wins: no "can't say what it does", no "Not decoded"
      await expect(tid(p, 'tx-summary')).toHaveAttribute('data-named', 'described', { timeout: 30_000 })
      await expect(p.locator('[data-testid="decode-warning"][data-not-decoded="yes"]')).toHaveCount(0)
      // the description leads; the raw call, with its ETH, is in a fold; no line of its own for the ETH (#83)
      await expect(tid(p, 'tx-summary').locator('> :first-child')).toHaveAttribute('data-testid', 'readable-part')
      await expect(tid(p, 'tx-summary').getByTestId('raw-call').locator('p')).toBeHidden()
      await expect(tid(p, 'dapp-value')).toHaveCount(0)
      await snap(p, 'dapp-wrap')
      await tid(p, 'dapp-reject').click()
    })

    await test.step('a 2-of-2 Safe’s proposal, on its transaction’s screen: eth_simulateV1, debug_traceCall, then only the check', async () => {
      const other = getAddress('0x00000000000000000000000000000000000c0ffe')
      const shared = await chain.createSafe([owner, other], 42n, 2n)
      await join(p, baseURL!, shared)
      await quote(p, baseURL!, shared, '0.1')
      await tid(p, 'sign-propose').click()
      await expect(tid(p, 'done')).toContainText('Proposed at nonce 0', { timeout: 120_000 })
      const hash = (await tid(p, 'done').getAttribute('data-hash')) as Hex
      const txUrl = `${baseURL}/#/safe/${SEPOLIA}/${shared}/tx/${hash}`
      await p.goto(txUrl)
      let panel = await ran(p)
      await expect(panel).toHaveAttribute('data-method', 'eth_simulateV1')
      await expect(panel.getByTestId('balance-change')).toHaveAttribute('data-amount', '100000000000000000')
      await expect(panel.getByTestId('large-outflow')).toHaveCount(0)
      await snap(p, 'tx')

      await refuse(p, ['eth_simulateV1'])
      await p.goto(`${baseURL}/#/`)
      await p.goto(txUrl)
      panel = await ran(p)
      await expect(panel).toHaveAttribute('data-method', 'debug_traceCall')
      await expect(panel.getByTestId('balance-change')).toHaveAttribute('data-amount', '100000000000000000')

      await refuse(p, ['eth_simulateV1', 'debug_traceCall'])
      await p.goto(`${baseURL}/#/`)
      await p.goto(txUrl)
      panel = await ran(p, 'checked')
      // the endpoint can't run it: plain words, a way to Settings, the methods only in the fold (#76)
      const notRun = panel.getByTestId('balance-changes-not-run')
      await expect(notRun).toHaveAttribute('data-endpoint', 'no-methods')
      await expect(notRun).toHaveAttribute('data-checked', 'passes')
      await expect(notRun.getByTestId('balance-changes-settings')).toHaveAttribute('href', '#/settings/networks')
      await expect(panel.getByTestId('balance-changes-answered')).toHaveCount(1)
      await expect(panel.getByTestId('balance-changes-fails')).toHaveCount(0)
      await expect(panel.getByTestId('balance-change')).toHaveCount(0)
      await snap(p, 'tx-checked')
      // the link goes to Networks, which says the endpoint in use can't run it ahead of time (#83),
      // and on a click whether the public default can, played here as one that can: no request
      // leaves (#96)
      const cors = { 'access-control-allow-origin': '*', 'access-control-allow-methods': 'POST, OPTIONS', 'access-control-allow-headers': 'content-type' }
      const atDefault = (u: URL) => u.host === 'ethereum-sepolia-rpc.publicnode.com'
      let toDefault = 0
      await p.route(atDefault, async (r) => {
        if (r.request().method() === 'OPTIONS') return r.fulfill({ status: 204, headers: cors })
        toDefault++
        const body = r.request().postDataJSON()
        const result = { eth_chainId: '0xaa36a7', eth_blockNumber: '0x10', eth_simulateV1: [{ calls: [{ status: '0x1', returnData: '0x', logs: [] }] }] }[body.method as string]
        await r.fulfill({ status: 200, contentType: 'application/json', headers: cors, body: JSON.stringify({ jsonrpc: '2.0', id: body.id, ...(result ? { result } : { error: { code: -32601, message: 'no' } }) }) })
      })
      await notRun.getByTestId('balance-changes-settings').click()
      await expect(tid(p, 'rpc-runs-11155111')).toHaveAttribute('data-runs', 'no', { timeout: 30_000 })
      await expect(tid(p, 'rpc-runs-11155111')).toBeInViewport()
      await expect(tid(p, 'rpc-runs-means')).toBeVisible()
      // the public default is asked nothing until the member clicks to test it
      await expect(tid(p, 'rpc-test-default-11155111')).toBeVisible()
      expect(toDefault).toBe(0)
      await snap(p, 'settings-networks')
      await tid(p, 'rpc-test-default-11155111').click()
      await expect(tid(p, 'rpc-default-11155111')).toHaveAttribute('data-runs', 'eth_simulateV1', { timeout: 30_000 })
      await expect(tid(p, 'rpc-use-default-11155111')).toBeVisible()
      await snap(p, 'settings-networks-default')
      await p.unroute(atDefault)

      // a new transfer the RPC can't run: the button says it signs without an estimate
      await quote(p, baseURL!, safe, '0.01')
      panel = await ran(p, 'checked')
      await expect(tid(p, 'sign-send')).toHaveAttribute('data-estimate', 'none')
      await snap(p, 'send-checked')
      await refuse(p, [])
      await quote(p, baseURL!, safe, '0.01')
      await ran(p)
      await expect(tid(p, 'sign-send')).not.toHaveAttribute('data-estimate', /./)

      // the 2-of-2 Safe now holds less than the 0.1 ETH it sends: its call fails, and executed like
      // this, execTransaction doesn't revert, so the fee is still paid and the nonce used (#75)
      await chain.setBalance(shared, 5n * 10n ** 16n)
      await p.goto(`${baseURL}/#/`)
      await p.goto(txUrl)
      panel = await ran(p, 'fails')
      await expect(panel.getByTestId('balance-changes-fails')).toHaveAttribute('data-fee', /^(relayer|refund)$/)
      await expect(panel.getByTestId('balance-change-fee')).toHaveCount(1)
      await expect(panel.getByTestId('balance-change')).toHaveCount(0)
      await expect(panel.getByTestId('balance-changes-none')).toHaveCount(0)
      await snap(p, 'tx-fails')
    })

    await test.step('a batch that wraps 0.01 ETH, then pays 0.005 WETH: the WETH comes in on balance, no warning for it (#78)', async () => {
      const other = getAddress('0x00000000000000000000000000000000000c0ffe')
      const shared = getAddress(await chain.createSafe([owner, other], 43n, 2n))
      await join(p, baseURL!, shared)
      const t = batchTx(
        [
          { to: WETH, value: parseEther('0.01'), data: WRAP },
          { to: WETH, value: 0n, data: encodeFunctionData({ abi: ERC20, functionName: 'transfer', args: [BOB, parseEther('0.005')] }) },
        ],
        0n,
      )
      const hash = await chain.hashOf(shared, t.to, t.value, t.data, t.operation, 0)
      svc.add(shared, { to: t.to, value: '0', data: t.data, operation: 1, safeTxGas: '0', baseGas: '0', gasPrice: '0', gasToken: zeroAddress, refundReceiver: zeroAddress, nonce: 0 }, hash)
      await p.goto(`${baseURL}/#/safe/${SEPOLIA}/${shared}/tx/${hash}`)
      const panel = await ran(p)
      const weth = `erc20:${WETH.toLowerCase()}`
      await expect(panel.locator(`[data-testid="balance-change"][data-asset="${weth}"][data-dir="in"]`)).toHaveAttribute('data-amount', String(parseEther('0.01')))
      await expect(panel.locator(`[data-testid="balance-change"][data-asset="${weth}"][data-dir="out"]`)).toHaveAttribute('data-amount', String(parseEther('0.005')))
      // 0.01 of its 1 ETH: no warning at all, and none for the WETH it didn't hold before
      await expect(panel.getByTestId('large-outflow')).toHaveCount(0)
      await snap(p, 'tx-wrap-pay')
    })

    await test.step('a site asks to connect: what connecting to each one means (#78)', async () => {
      await p.setViewportSize({ width: 360, height: 900 })
      await p.goto(`${baseURL}/#/`)
      await p.evaluate(async () => {
        const { enqueue } = await import('/src/lib/dapp-ext.ts' as string)
        ;(window as any).asked = enqueue({ origin: 'https://dapp.example', tabId: null }, null, { kind: 'connect' }).catch((e: Error) => e.message)
      })
      await expect(tid(p, 'dapp-connect')).toBeVisible()
      // the wallet, the 1-of-1 Safe and the two 2-of-2 Safes
      await expect(tid(p, 'dapp-means')).toHaveCount(4, { timeout: 30_000 })
      await expect(p.locator('[data-testid="dapp-means"][data-means="wallet"]')).toHaveCount(1)
      await expect(p.locator('[data-testid="dapp-means"][data-means="alone"]')).toHaveCount(1)
      await expect(p.locator('[data-testid="dapp-means"][data-means="shared"]')).toHaveCount(2)
      // the switcher's Safe stays the one picked
      await expect(p.locator('[data-testid="dapp-safe"][data-picked="yes"]')).toHaveCount(1)
      await snap(p, 'connect')
      await tid(p, 'dapp-reject').click()
      expect(await p.evaluate(() => (window as any).asked)).toContain('rejected')
    })
    await ctx.close()
  })
})
