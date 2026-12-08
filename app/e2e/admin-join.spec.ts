// Joining a Safe under an AdminOwner (screens/admin-join.tsx), on a local fork of Sepolia with
// AdminOwner's code, its key verifier, the deployment proxy, Multicall3 and Safe v1.4.1 as deployed
// there, and the relayer's build (relayer/dist/relayer.js: npm run build in relayer/) running against
// the fork. The phone is the `phone` example. A Safe that doesn't list the owner waits; one that does is joined: the browser
// makes its tree, the relayer creates the owner, applies operation 1 and enrols the tree, and the
// Safe owes the setup's gas. Spends nothing: nothing is sent to Sepolia itself.
//
// Runs only with E2E_FORK_URL (e.g. https://ethereum-sepolia-rpc.publicnode.com), the phone, anvil
// and the relayer's build.

import { expect, test } from '@playwright/test'
import { type ChildProcess, spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { type Address, getAddress } from 'viem'
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts'
import { havePhone, newAdminSeed, setUpBrowser, tid } from './admin'
import { LocalChain, freePort, useLocalRpc } from './local'

const FORK = process.env.E2E_FORK_URL
const here = dirname(fileURLToPath(import.meta.url))
const RELAYER = join(here, '..', '..', 'relayer', 'dist', 'relayer.js')
// anvil's second default account sends the relayer's transactions (a public test key, local chains only)
const SENDER_KEY = '0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d'

test.describe('AdminOwner: joining a Safe', () => {
  const chain = new LocalChain()
  let relayer: ChildProcess | undefined
  let relayerUrl = ''
  let log = ''

  /** The relayer's own view of a setup (GET /setup/{id}). */
  const relayerGet = async (path: string) => (await fetch(`${relayerUrl}${path}`)).json()

  test.beforeAll(async () => {
    test.skip(!FORK || !havePhone() || !existsSync(RELAYER), 'needs E2E_FORK_URL, the phone example and the relayer’s build')
    await chain.fork(FORK!)
    const feeAccount = privateKeyToAccount(generatePrivateKey()).address
    await chain.send(feeAccount, '0x', 1n)
    const port = await freePort()
    relayerUrl = `http://127.0.0.1:${port}`
    relayer = spawn(process.execPath, [RELAYER, 'serve'], {
      env: {
        PATH: process.env.PATH,
        RELAYER_ENV_FILE: '/nonexistent',
        RELAYER_SENDER_KEY: SENDER_KEY,
        RELAYER_FEE_ACCOUNT: feeAccount,
        RELAYER_RPC_11155111: chain.url,
        RELAYER_DB: ':memory:',
        RELAYER_HOST: '127.0.0.1',
        RELAYER_PORT: String(port),
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    relayer.stdout!.on('data', (d) => (log += d))
    relayer.stderr!.on('data', (d) => (log += d))
    for (let i = 0; ; i++) {
      if (await fetch(`${relayerUrl}/`).then((r) => r.ok, () => false)) break
      if (i > 100) throw new Error(`the relayer didn’t start: ${log}`)
      await new Promise((r) => setTimeout(r, 100))
    }
  })

  test.afterAll(async ({}, info) => {
    if (info.status !== 'passed' && log) console.log(`the relayer said:\n${log}`)
    relayer?.kill()
    chain.stop()
  })

  test('waits for the owners, then the relayer sets it up', async ({ page, baseURL }) => {
    await useLocalRpc(page, baseURL!, chain.url)
    const owner = await setUpBrowser(page, baseURL!, newAdminSeed())
    await expect(tid(page, 'chain-11155111-status')).toHaveAttribute('data-status', 'not-created')

    // the relayer: this run's, on the fork
    await page.goto(`${baseURL}/#/settings`)
    await tid(page, 'relayer-edit').click()
    await tid(page, 'relayer-input').fill(relayerUrl)
    await tid(page, 'relayer-save').click()
    await expect(tid(page, 'relayer-url')).toHaveText(relayerUrl)

    // a Safe whose owners haven't added the owner yet
    const other = await chain.createSafe([privateKeyToAccount(generatePrivateKey()).address], 1n)
    await page.goto(`${baseURL}/#/join/${other}`)
    await expect(tid(page, 'join-state')).toHaveAttribute('data-state', 'not-listed', { timeout: 30_000 })
    await expect(tid(page, 'owner-address')).toHaveAttribute('data-value', owner)

    // a Safe that lists it and holds a little ETH, entered by hand
    // (createSafe gives it 1 ETH)
    const safe: Address = await chain.createSafe([owner], 2n)
    await page.goto(`${baseURL}/#/`)
    await tid(page, 'go-join').click()
    await tid(page, 'join-safe-input').fill(safe.toLowerCase())
    await tid(page, 'join-check').click()
    await expect(tid(page, 'join-state')).toHaveAttribute('data-state', 'ready', { timeout: 30_000 })
    await tid(page, 'join-ask').click()
    await expect(tid(page, 'join-state')).toHaveAttribute('data-state', 'joined', { timeout: 300_000 })
    await expect(page.getByText('Its key tree covers the Safe’s nonces 0 to 511.')).toBeVisible()

    // the relayer's side: the setup, included, its gas owed by the Safe
    const id = await page.evaluate((k) => new Promise<string>((res) => {
      const r = indexedDB.open('winterlock')
      r.onsuccess = () => {
        const g = r.result.transaction('settings', 'readonly').objectStore('settings').get(k)
        g.onsuccess = () => res(g.result.value.id)
      }
    }), `adminSetup:11155111:${safe.toLowerCase()}`)
    // the app reads the chain; the relayer notices at its next look (every 6 s on Sepolia)
    await expect.poll(async () => (await relayerGet(`/setup/${id}`)).status, { timeout: 60_000 }).toBe('included')
    const setup = await relayerGet(`/setup/${id}`)
    expect(setup).toMatchObject({ status: 'included', owner, safe: getAddress(safe), paid: false })
    expect(BigInt(setup.gasCost)).toBeGreaterThan(0n)

    // the status screen: this browser signs on the chain; the Safe listed
    await page.goto(`${baseURL}/#/`)
    await expect(tid(page, 'chain-11155111-status')).toHaveAttribute('data-status', 'active', { timeout: 30_000 })
    await expect(tid(page, 'joined-safe')).toHaveCount(1)

    // a second Safe on the same chain: set up by the relayer like the first (the owner exists: only
    // the enrolment), its gas owed by that Safe
    const safe2: Address = await chain.createSafe([owner], 3n)
    await page.goto(`${baseURL}/#/join/${safe2}`)
    await expect(tid(page, 'join-state')).toHaveAttribute('data-state', 'ready', { timeout: 30_000 })
    await tid(page, 'join-ask').click()
    await expect(tid(page, 'join-state')).toHaveAttribute('data-state', 'joined', { timeout: 300_000 })
    await page.goto(`${baseURL}/#/`)
    await expect(tid(page, 'joined-safe')).toHaveCount(2, { timeout: 30_000 })
  })
})
