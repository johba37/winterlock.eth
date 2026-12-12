// A dapp through WalletConnect (lib/walletconnect.ts) with the extension as its wallet: Chromium with
// the package loaded (built with VITE_WALLETCONNECT_PROJECT_ID), a local fork of Sepolia with the
// relayer's build running against it, Safe's service played by fake-service.ts, and the dapp on the
// official SDK (@walletconnect/sign-client) in this test process, paired through Reown's live relay.
// WalletConnect runs in an extension tab here: the side panel runs the same page.
//
//   the admin key in the tab (12 new words), the fork's RPC and the relayer in Settings; no
//   WalletConnect server reached yet;
//   the dapp's link pasted on the home: the member connects it to the Winterlock Wallet (not on the
//   chain yet); the session has that address on Sepolia, without the batch methods;
//   the chain and reads answered, another chain refused;
//   the wallet funded; the dapp's eth_sendTransaction: the relayer creates the wallet and quotes the
//   call, the member signs it and the relayer sends it; the dapp gets the transaction's hash;
//   personal_sign and eth_signTypedData_v4, each checked with the Safe's isValidSignature (EIP-1271);
//   a request waiting while the page reloads shows again and is signed once; one rejected;
//   the member disconnects on the home: the dapp hears session_delete;
//   the page reached no WalletConnect or Reown server but the relay.
//
// Needs EXTENSION_DIR (a package built with VITE_WALLETCONNECT_PROJECT_ID, as extension/README.md
// says), WINTERLOCK_ENV_FILE with WALLETCONNECT_PROJECT_ID (never printed), E2E_FORK_URL, anvil and
// the relayer's build. Spends nothing: nothing is sent to Sepolia itself.
//
//   npx --no-install playwright test -c playwright.extension.config.ts extension-walletconnect

import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { type Page, chromium, expect, test } from '@playwright/test'
import { SignClient } from '@walletconnect/sign-client'
import { type Address, type Hex, encodeFunctionData, hashMessage, hashTypedData, parseAbi, parseEther, toHex } from 'viem'
import { soloSafe } from '../src/lib/solo'
import { newWords, pairHere, tid, useRelayer } from './admin'
import { projectId } from './env'
import { idOf } from './ext'
import { FakeService } from './fake-service'
import { BOB, LocalChain, useLocalRpc } from './local'
import { TestRelayer, haveRelayerBuild } from './relayer'

const here = dirname(fileURLToPath(import.meta.url))
const DIR = process.env.EXTENSION_DIR ?? ''
const FORK = process.env.E2E_FORK_URL
const OUT = join(process.env.E2E_DIR ?? join(here, '..', 'test-results'), 'extension-walletconnect')
const HEADED = !!process.env.DISPLAY
const CAIP = 'eip155:11155111'
const RELAY_HOST = 'relay.walletconnect.org'
const SAFE_1271 = parseAbi(['function isValidSignature(bytes32, bytes) view returns (bytes4)', 'function nonce() view returns (uint256)'])
// what the dapp offers: the methods a dapp on wagmi lists, and reads
const METHODS = ['eth_sendTransaction', 'personal_sign', 'eth_signTypedData_v4', 'wallet_sendCalls', 'wallet_getCallsStatus', 'wallet_getCapabilities', 'wallet_switchEthereumChain', 'eth_chainId', 'eth_accounts', 'eth_getBalance', 'eth_getTransactionReceipt']

const TYPED = (safe: Address) => ({
  types: {
    EIP712Domain: [
      { name: 'name', type: 'string' },
      { name: 'version', type: 'string' },
      { name: 'chainId', type: 'uint256' },
    ],
    Mail: [
      { name: 'to', type: 'address' },
      { name: 'contents', type: 'string' },
    ],
  },
  primaryType: 'Mail',
  domain: { name: 'A dapp', version: '1', chainId: 11155111 },
  message: { to: safe, contents: 'Hello through WalletConnect' },
})

test('a dapp connects through WalletConnect, sends a transaction and has messages signed', async () => {
  const pid = projectId()
  test.skip(
    !DIR || !existsSync(join(DIR, 'manifest.json')) || !FORK || !haveRelayerBuild() || !pid,
    'needs EXTENSION_DIR (built with VITE_WALLETCONNECT_PROJECT_ID), WINTERLOCK_ENV_FILE with WALLETCONNECT_PROJECT_ID, E2E_FORK_URL and the relayer’s build',
  )
  test.setTimeout(15 * 60_000)
  mkdirSync(OUT, { recursive: true })
  const log = (...a: unknown[]) => console.log('  ', ...a)
  const manifest = JSON.parse(readFileSync(join(DIR, 'manifest.json'), 'utf8'))
  expect(manifest.content_security_policy.extension_pages).toContain(`wss://${RELAY_HOST}`)
  const chain = new LocalChain()
  const relayer = new TestRelayer()
  await chain.fork(FORK!)
  await relayer.start(chain)
  const svc = new FakeService(chain.client() as any, await chain.client().getBlockNumber())
  const profile = mkdtempSync(join(tmpdir(), 'winterlock-wc-'))
  const ctx = await chromium.launchPersistentContext(profile, {
    channel: 'chromium',
    headless: !HEADED,
    viewport: { width: 430, height: 820 },
    args: [`--disable-extensions-except=${DIR}`, `--load-extension=${DIR}`],
  })
  const problems: string[] = []
  const hosts = new Set<string>()
  let dapp: Awaited<ReturnType<typeof SignClient.init>> | undefined
  let tab: Page | undefined
  let passed = false
  const shot = (name: string) => tab!.screenshot({ path: join(OUT, `${name}.png`), fullPage: true })
  try {
    const sw = ctx.serviceWorkers()[0] ?? (await ctx.waitForEvent('serviceworker'))
    const id = new URL(sw.url()).host
    // the store's upload has no key: the store gives it an ID of its own
    if (manifest.key) expect(id).toBe(idOf(manifest.key))
    // the helpers open `${base}/#/…`: the query keeps that on the app's page
    const base = `chrome-extension://${id}/index.html?`
    log(`extension ${id}, ${manifest.version_name}`)

    // the member's setup: words, this browser's key in slot 1, the fork, the relayer
    tab = ctx.pages()[0] ?? (await ctx.newPage())
    const t = tab
    t.on('pageerror', (e) => problems.push(e.message))
    t.on('request', (r) => hosts.add(new URL(r.url()).host))
    t.on('websocket', (w) => hosts.add(new URL(w.url()).host))
    await svc.install(t)
    await useLocalRpc(t, base, chain.url)
    await useRelayer(t, base, relayer.url)
    const { owner } = await newWords(t, base)
    await pairHere(t, 1)
    const wallet = soloSafe(owner)
    log(`signer ${owner}, Winterlock Wallet ${wallet}`)
    const wcHosts = () => [...hosts].filter((h) => /(^|\.)(walletconnect\.(org|com)|reown\.com)$/.test(h))
    expect(wcHosts(), 'no WalletConnect before a dapp’s link').toEqual([])

    // the dapp
    dapp = await SignClient.init({
      projectId: pid!,
      telemetryEnabled: false,
      logger: 'silent',
      customStoragePrefix: 'e2e-wc-dapp',
      storageOptions: { database: ':memory:' },
      metadata: { name: 'Winterlock e2e dapp', description: 'a scripted dapp', url: 'https://dapp.example.org', icons: [] },
    })
    const deleted: string[] = []
    dapp.on('session_delete', ({ topic }) => deleted.push(topic))
    const { uri, approval } = await dapp.connect({ optionalNamespaces: { eip155: { chains: [CAIP, 'eip155:1'], methods: METHODS, events: ['chainChanged', 'accountsChanged'] } } })

    // its link, pasted on the home; the member connects it to the Winterlock Wallet
    const t0 = Date.now()
    await t.goto(`${base}#/`)
    await tid(t, 'home-sites').locator('summary').click()
    await expect(tid(t, 'wc-none')).toBeVisible()
    await tid(t, 'wc-add').click()
    const reader = tid(t, 'wc-reader')
    await reader.getByTestId('reader-paste').fill(uri!)
    await tid(t, 'wc').scrollIntoViewIfNeeded()
    await shot('0-home-link')
    await reader.getByTestId('reader-paste-read').click()
    await expect(tid(t, 'dapp-connect')).toBeVisible({ timeout: 60_000 })
    await expect(tid(t, 'dapp-origin')).toHaveText('Winterlock e2e dapp')
    await expect(tid(t, 'dapp-url')).toHaveText('https://dapp.example.org')
    await expect(tid(t, 'dapp-claim')).toBeVisible()
    await expect(tid(t, 'dapp-safe').first()).toHaveAttribute('data-value', wallet)
    await expect(tid(t, 'dapp-safe').first()).toHaveAttribute('data-picked', 'yes')
    await shot('1-connect')
    await tid(t, 'dapp-connect').click()
    const session = await approval()
    log(`paired in ${Date.now() - t0} ms`)
    const topic = session.topic
    expect(session.namespaces.eip155.accounts).toEqual([`${CAIP}:${wallet}`])
    expect(session.namespaces.eip155.methods).not.toContain('wallet_sendCalls')
    expect(session.namespaces.eip155.methods).toContain('eth_sendTransaction')
    await expect(tid(t, 'wc-session')).toHaveCount(1)
    await expect(tid(t, 'wc-session')).toContainText('Winterlock e2e dapp')
    await expect(tid(t, 'wc-session')).toContainText('your Winterlock Wallet')

    /** A request from the dapp; its promise has a handler at once (an early refusal isn't unhandled). */
    const ask = <T = any>(method: string, params: unknown[]) => {
      const p = dapp!.request<T>({ topic, chainId: CAIP, request: { method, params } })
      p.catch(() => {})
      return p
    }
    const refusal = async (p: Promise<unknown>) => {
      try {
        await p
      } catch (e: any) {
        return { code: e?.code, message: String(e?.message ?? e) }
      }
      throw new Error('the request was answered, not refused')
    }

    // the chain and reads; another chain refused
    expect(await ask('eth_chainId', [])).toBe('0xaa36a7')
    expect(await ask('eth_accounts', [])).toEqual([wallet])
    expect(await refusal(ask('wallet_switchEthereumChain', [{ chainId: '0x1' }]))).toMatchObject({ code: 4902 })
    await chain.setBalance(wallet, parseEther('0.05'))
    expect(BigInt(await ask<Hex>('eth_getBalance', [wallet, 'latest']))).toBe(parseEther('0.05'))

    // a transaction from the wallet, which isn't on the chain yet: the relayer creates it first
    const before = await chain.client().getBalance({ address: BOB })
    const sending = ask<Hex>('eth_sendTransaction', [{ from: wallet, to: BOB, value: toHex(parseEther('0.01')) }])
    await expect(tid(t, 'create-safe')).toBeVisible({ timeout: 60_000 })
    await expect(tid(t, 'dapp-origin')).toHaveText('Winterlock e2e dapp')
    await shot('2-tx-create-first')
    await tid(t, 'create-safe').click()
    await expect(tid(t, 'sign-send')).toBeVisible({ timeout: 300_000 })
    await expect(tid(t, 'relayer-cost')).toContainText('creating your Winterlock Wallet')
    await shot('3-tx-quoted')
    await tid(t, 'sign-send').click()
    const hash = await sending
    log(`transaction ${hash}`)
    expect((await chain.client().getTransactionReceipt({ hash })).status).toBe('success')
    expect(await chain.client().getBalance({ address: BOB })).toBe(before + parseEther('0.01'))
    expect(await chain.client().readContract({ address: wallet, abi: SAFE_1271, functionName: 'nonce' })).toBe(1n)
    expect((await ask<{ status: Hex }>('eth_getTransactionReceipt', [hash])).status).toBe('0x1')
    expect(svc.txs.size).toBe(0)

    /** The Safe's own word on a signature (EIP-1271): its magic value, or undefined. */
    const accepts = (h: Hex, sig: Hex) =>
      chain
        .client()
        .call({ to: wallet, data: encodeFunctionData({ abi: SAFE_1271, functionName: 'isValidSignature', args: [h, sig] }) })
        .then(
          (r) => r.data?.slice(0, 10),
          () => undefined,
        )

    // personal_sign: shown as text, signed, checked by the Safe
    const text = 'Sign in to dapp.example.org\nNonce: 7'
    const signing = ask<Hex>('personal_sign', [toHex(text), wallet])
    await expect(tid(t, 'dapp-message')).toHaveText(text, { timeout: 60_000 })
    await shot('4-message')
    await tid(t, 'dapp-sign').click()
    const signed = await signing
    expect(await accepts(hashMessage(text), signed)).toBe('0x1626ba7e')
    expect(await accepts(hashMessage(`${text}!`), signed)).not.toBe('0x1626ba7e')

    // eth_signTypedData_v4
    const typed = TYPED(wallet)
    const signingTyped = ask<Hex>('eth_signTypedData_v4', [wallet, JSON.stringify(typed)])
    await expect(tid(t, 'dapp-message')).toContainText('Hello through WalletConnect', { timeout: 60_000 })
    await shot('5-typed')
    await tid(t, 'dapp-sign').click()
    expect(await accepts(hashTypedData(typed as any), await signingTyped)).toBe('0x1626ba7e')

    // a request waiting while the page reloads: it shows again, and is signed once
    const again = 'Still here after a reload'
    const signingAgain = ask<Hex>('personal_sign', [toHex(again), wallet])
    await expect(tid(t, 'dapp-message')).toHaveText(again, { timeout: 60_000 })
    await t.reload()
    await expect(tid(t, 'dapp-message')).toHaveText(again, { timeout: 60_000 })
    await tid(t, 'dapp-sign').click()
    expect(await accepts(hashMessage(again), await signingAgain)).toBe('0x1626ba7e')

    // one rejected
    const refused = ask('personal_sign', [toHex('Do not sign this'), wallet])
    await expect(tid(t, 'dapp-message')).toHaveText('Do not sign this', { timeout: 60_000 })
    await tid(t, 'dapp-reject').click()
    expect(await refusal(refused)).toMatchObject({ code: 4001 })

    // the member disconnects on the home: the dapp hears it
    await t.goto(`${base}#/`)
    await expect(tid(t, 'wc-session')).toHaveCount(1)
    await tid(t, 'home-sites').locator('summary').click()
    await tid(t, 'wc').scrollIntoViewIfNeeded()
    await shot('6-home-session')
    await tid(t, 'wc-disconnect').click()
    await expect(tid(t, 'wc-none')).toBeVisible()
    await expect.poll(() => deleted, { message: 'session_delete at the dapp', timeout: 30_000 }).toEqual([topic])

    // the page reached no WalletConnect or Reown server but the relay
    log(`WalletConnect hosts the page reached: ${wcHosts().join(', ') || 'none seen'}; fetches the guard refused: ${JSON.stringify(await t.evaluate(() => (globalThis as any).__winterlockRefused ?? []))}`)
    expect(wcHosts().filter((h) => h !== RELAY_HOST)).toEqual([])
    expect(problems, 'page errors').toEqual([])
    passed = true
  } catch (e) {
    await tab?.screenshot({ path: join(OUT, 'failed.png'), fullPage: true }).catch(() => {})
    throw e
  } finally {
    if (!passed && relayer.log) console.log(`the relayer said:\n${relayer.log}`)
    await (dapp?.core.relayer as any)?.transportClose?.().catch(() => {})
    await ctx.close()
    relayer.stop()
    chain.stop()
    rmSync(profile, { recursive: true, force: true })
  }
})
