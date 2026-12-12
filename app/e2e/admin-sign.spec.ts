// Transactions under an AdminOwner (lib/admin-flows.ts) on a local fork of Sepolia, with the
// relayer's build running against it (relayer.ts) and Safe's service played by fake-service.ts.
// A Safe of two owners, threshold 2: this browser's owner and an ordinary key. The browser joins it,
// the relayer paying the setup; it proposes a transfer with the relayer's refund, which the other
// owner confirms; the browser hands it to the relayer, which sends it, and the refund pays the setup
// back. Then the other owner proposes a transfer the relayer quoted; the browser confirms it and
// hands it in. Spends nothing: nothing is sent to Sepolia itself.
//
// Runs only with E2E_FORK_URL (e.g. https://ethereum-sepolia-rpc.publicnode.com), the phone
// example, anvil and the relayer's build.

import { expect, test } from './fixtures'
import { type Address, type Hex, parseEther } from 'viem'
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts'
import { havePhone, newAdminSeed, setUpBrowser, tid } from './admin'
import { FakeService } from './fake-service'
import { BOB, LocalChain, useLocalRpc } from './local'
import { TestRelayer, haveRelayerBuild } from './relayer'

const FORK = process.env.E2E_FORK_URL
const SEPOLIA = 11155111

test.describe('AdminOwner: transactions through the relayer', () => {
  const chain = new LocalChain()
  const relayer = new TestRelayer()

  test.beforeAll(async () => {
    test.skip(!FORK || !havePhone() || !haveRelayerBuild(), 'needs E2E_FORK_URL, the phone example and the relayer’s build')
    await chain.fork(FORK!)
    await relayer.start(chain)
  })

  test.afterAll(async ({}, info) => {
    if (info.status !== 'passed' && relayer.log) console.log(`the relayer said:\n${relayer.log}`)
    relayer.stop()
    chain.stop()
  })

  test('propose, confirm, and send through the relayer', async ({ page, baseURL }) => {
    test.setTimeout(600_000)
    const svc = new FakeService(chain.client() as any, await chain.client().getBlockNumber())
    await svc.install(page)
    await useLocalRpc(page, baseURL!, chain.url)
    // the relayer before the pairing: a browser is paired once the relayer holds its operation
    await page.goto(`${baseURL}/#/settings`)
    await tid(page, 'relayer-edit').click()
    await tid(page, 'relayer-input').fill(relayer.url)
    await tid(page, 'relayer-save').click()
    await expect(tid(page, 'relayer-url')).toHaveText(relayer.url)
    const owner = await setUpBrowser(page, baseURL!, newAdminSeed())

    // a Safe of the browser's owner and an ordinary key, both needed
    const other = privateKeyToAccount(generatePrivateKey())
    const safe: Address = await chain.createSafe([owner, other.address], 7n, 2n)
    const confirmAs = (hash: Hex, signature: Hex) =>
      svc.txs.get(hash.toLowerCase())!.confirmations.push({ owner: other.address, signature, signatureType: 'EOA', submissionDate: new Date().toISOString() })

    // joined: the relayer sets the owner up and enrols the tree
    await page.goto(`${baseURL}/#/join/${safe}`)
    await expect(tid(page, 'join-state')).toHaveAttribute('data-state', 'ready', { timeout: 30_000 })
    await tid(page, 'join-ask').click()
    await expect(tid(page, 'join-state')).toHaveAttribute('data-state', 'joined', { timeout: 300_000 })
    const setupId = await page.evaluate(
      (k) =>
        new Promise<string>((res) => {
          const r = indexedDB.open('winterlock')
          r.onsuccess = () => {
            const g = r.result.transaction('settings', 'readonly').objectStore('settings').get(k)
            g.onsuccess = () => res(g.result.value.id)
          }
        }),
      `adminSetup:${SEPOLIA}:${safe.toLowerCase()}`,
    )
    // the relayer counts the setup as the Safe's debt once it has seen it included
    await expect.poll(async () => (await relayer.get(`/setup/${setupId}`)).status, { timeout: 60_000 }).toBe('included')
    await tid(page, 'open-safe').click()
    await expect(tid(page, 'tree-state')).toHaveAttribute('data-left', '512', { timeout: 30_000 })
    // a team Safe's key tree: under Details, folded (#69)
    await expect(tid(page, 'safe-details').getByTestId('tree-state')).toBeHidden()
    await expect(tid(page, 'tree-panel')).toHaveCount(0)

    // a transfer of 0.01 ETH, with the relayer's refund, which pays the setup back too
    const before = await chain.client().getBalance({ address: BOB })
    await tid(page, 'new-transfer').click()
    await tid(page, 'to-input').fill(BOB)
    await tid(page, 'amount-input').fill('0.01')
    await tid(page, 'review').click()
    await expect(tid(page, 'relayer-cost')).toContainText('including the first set-up of your Winterlock signer on this Safe.', { timeout: 60_000 })
    await expect(tid(page, 'relayer-cost')).toHaveAttribute('data-nonce', '0')
    // the nonce and the setup's gas under Details (#93)
    await expect(tid(page, 'relayer-cost')).not.toContainText('Nonce')
    await expect(tid(page, 'tx-nonce')).toBeHidden()
    await tid(page, 'sign-propose').click()
    await expect(tid(page, 'done')).toBeVisible({ timeout: 120_000 })
    const h1 = (await tid(page, 'done').getAttribute('data-hash')) as Hex
    expect(svc.txs.get(h1.toLowerCase())!.refundReceiver.toLowerCase()).toBe(relayer.feeAccount.toLowerCase())

    // the other owner confirms; the browser hands it to the relayer
    confirmAs(h1, await other.sign({ hash: h1 }))
    await page.goto(`${baseURL}/#/safe/${SEPOLIA}/${safe}/tx/${h1}`)
    await expect(tid(page, 'sig-count')).toHaveAttribute('data-valid', '2', { timeout: 60_000 })
    await expect(tid(page, 'tx-refund')).toContainText('The Safe pays the relayer at most')
    await tid(page, 'execute').click()
    await expect(tid(page, 'done')).toContainText('The relayer sent it: executed', { timeout: 300_000 })
    expect(await chain.client().getBalance({ address: BOB })).toBe(before + parseEther('0.01'))
    await expect.poll(async () => (await relayer.get(`/setup/${setupId}`)).paid, { timeout: 60_000 }).toBe(true)

    // the other owner proposes a transfer the relayer quoted; the browser confirms it and hands it in
    const q = await relayer.post('/quote', { chainId: SEPOLIA, safe, to: BOB, value: parseEther('0.02').toString(), data: '0x', operation: 0 })
    const h2 = q.safeTxHash as Hex
    const f = q.safeTx
    svc.add(
      safe,
      { to: f.to, value: f.value, data: null, operation: 0, safeTxGas: f.safeTxGas, baseGas: f.baseGas, gasPrice: f.gasPrice, gasToken: f.gasToken, refundReceiver: f.refundReceiver, nonce: Number(f.nonce) },
      h2,
    )
    confirmAs(h2, await other.sign({ hash: h2 }))
    await page.goto(`${baseURL}/#/safe/${SEPOLIA}/${safe}/waiting`)
    await expect(page.locator(`[data-testid="queue-item"][data-hash="${h2}"]`)).toBeVisible({ timeout: 30_000 })
    await page.goto(`${baseURL}/#/safe/${SEPOLIA}/${safe}/tx/${h2}`)
    // every listed signature valid: no warning before Confirm (#69)
    await expect(tid(page, 'signature')).toHaveAttribute('data-valid', 'true', { timeout: 60_000 })
    await expect(tid(page, 'forged-warning')).toHaveCount(0)
    await tid(page, 'confirm').click()
    await expect(tid(page, 'sig-count')).toHaveAttribute('data-valid', '2', { timeout: 120_000 })
    await tid(page, 'execute').click()
    await expect(tid(page, 'done')).toContainText('The relayer sent it: executed', { timeout: 300_000 })
    expect(await chain.client().getBalance({ address: BOB })).toBe(before + parseEther('0.03'))
    await page.goto(`${baseURL}/#/safe/${SEPOLIA}/${safe}`)
    await expect(tid(page, 'tree-state')).toHaveAttribute('data-left', '510', { timeout: 30_000 })
  })
})
