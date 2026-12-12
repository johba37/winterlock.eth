// The extension in Firefox (scripts/manifests.mjs, firefoxManifest): Playwright's Firefox with the
// package loaded as a temporary add-on (e2e/firefox.ts).
//   - A site sees Winterlock's provider (EIP-6963) through the content scripts; with the app not
//     open, the provider answers the chain itself, and a request for accounts is told to open
//     Winterlock from the toolbar (Firefox opens its sidebar only on the member's action).
//   - The app, in a tab of the add-on's, driven over Marionette (e2e/marionette.ts): setup with 12
//     new words, this browser paired, its storage kept (unlimitedStorage), the member's own Safe
//     made and a transfer signed and sent, on a local fork of Sepolia with the relayer's build
//     running against it (Safe's service isn't needed for a Safe of one owner). Its WebAssembly,
//     its storage and its Content Security Policy are Firefox's here. Then the sidebar, opened as
//     the toolbar button opens it, takes a site's request for accounts (the member would approve it
//     there; the sidebar's page is browser chrome's, which the test doesn't click in).
//
// Runs only with FIREFOX_EXTENSION_DIR (node scripts/manifests.mjs firefox dist-extension <dir>);
// the second test also with E2E_FORK_URL, anvil and the relayer's build.

import { createServer } from 'node:http'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { type Browser, expect, test } from '@playwright/test'
import { getAddress, parseEther } from 'viem'
import { FIREFOX_BASE, FIREFOX_ID, FIREFOX_UUID, firefoxWithExtension } from './firefox'
import { Marionette } from './marionette'
import { PASSWORD } from './admin'
import { BOB, LocalChain } from './local'
import { TestRelayer, haveRelayerBuild } from './relayer'

const DIR = process.env.FIREFOX_EXTENSION_DIR
const FORK = process.env.E2E_FORK_URL

test.describe.configure({ mode: 'serial' })

test.describe('the extension in Firefox', () => {
  let browser: Browser
  test.beforeAll(async () => {
    test.skip(!DIR || !existsSync(join(DIR, 'manifest.json')), 'needs FIREFOX_EXTENSION_DIR')
    browser = await firefoxWithExtension(DIR!)
  })
  test.afterAll(async () => {
    await browser?.close()
  })

  test('a site finds the provider; with the app closed it says the chain and asks to open Winterlock', async () => {
    const site = createServer((_req, res) => {
      res.writeHead(200, { 'content-type': 'text/html' })
      res.end('<!doctype html><title>a site</title><p>a site</p>')
    })
    await new Promise<void>((ok) => site.listen(0, '127.0.0.1', ok))
    const port = (site.address() as { port: number }).port
    try {
      const ctx = await browser.newContext()
      const p = await ctx.newPage()
      await p.goto(`http://127.0.0.1:${port}/`)
      const found = await p.evaluate(
        () =>
          new Promise<{ name: string; rdns: string; icon: boolean } | null>((ok) => {
            window.addEventListener('eip6963:announceProvider', (e: any) => ok({ name: e.detail.info.name, rdns: e.detail.info.rdns, icon: e.detail.info.icon.startsWith('data:image/png') }))
            window.dispatchEvent(new Event('eip6963:requestProvider'))
            setTimeout(() => ok(null), 5000)
          }),
      )
      expect(found).toEqual({ name: 'Winterlock', rdns: 'eth.winterlock', icon: true })
      const answers = await p.evaluate(async () => {
        const provider: any = await new Promise((ok) => {
          window.addEventListener('eip6963:announceProvider', (e: any) => ok(e.detail.provider))
          window.dispatchEvent(new Event('eip6963:requestProvider'))
        })
        const chainId = await provider.request({ method: 'eth_chainId' })
        const accounts = await provider.request({ method: 'eth_accounts' })
        let asked: unknown
        try {
          await provider.request({ method: 'eth_requestAccounts' })
        } catch (e: any) {
          asked = { code: e.code, message: e.message }
        }
        return { chainId, accounts, asked }
      })
      expect(answers.chainId).toBe('0xaa36a7')
      expect(answers.accounts).toEqual([])
      expect(answers.asked).toEqual({ code: 4900, message: 'Winterlock isn’t open: open it with Winterlock’s button in the toolbar, then try again.' })
      await ctx.close()
    } finally {
      site.close()
    }
  })

  test('the app: setup, the member’s own Safe, and a transfer through the relayer', async () => {
    test.skip(!FORK || !haveRelayerBuild(), 'needs E2E_FORK_URL and the relayer’s build')
    test.setTimeout(600_000)
    const chain = new LocalChain()
    const relayer = new TestRelayer()
    await chain.fork(FORK!)
    await relayer.start(chain)
    // Playwright's Firefox opens no add-on page: Marionette does (e2e/marionette.ts)
    const ff = await Marionette.launch({ 'extensions.webextensions.uuids': JSON.stringify({ [FIREFOX_ID]: FIREFOX_UUID }) })
    try {
      expect(await ff.installAddon(DIR!)).toBe(FIREFOX_ID)
      const app = `${FIREFOX_BASE}/index.html`

      // Settings: the local chain and the test relayer
      await ff.openTab(`${app}#/settings`)
      await ff.run(
        `await wl.click('rpc-edit-11155111'); await wl.fill('rpc-input-11155111', args[0]); await wl.click('rpc-save-11155111')
         await wl.until(async () => (await wl.text('rpc-host-11155111')) === new URL(args[0]).origin, 10000, 'the RPC saved')
         await wl.click('relayer-edit'); await wl.fill('relayer-input', args[1]); await wl.click('relayer-save')
         await wl.until(async () => (await wl.text('relayer-url')) === args[1], 10000, 'the relayer saved')`,
        chain.url,
        relayer.url,
      )

      // setup: 12 new words, the owner, this browser's key paired into slot 1 (at once: the words
      // were made here)
      await ff.go('#/')
      const owner = await ff.run<string>(
        `await wl.click('go-setup')
         await wl.fill('password-new', args[0]); await wl.fill('password-again', args[0]); await wl.click('password-set')
         await wl.click('admin-browser'); await wl.click('browser-new')
         const words = (await wl.attr('admin-words', 'data-value')).split(' ')
         if (words.length !== 12) throw new Error('not 12 words')
         await wl.click('admin-words-written')
         for (let i = 0; i < 3; i++) {
           const at = Number(await wl.attr('check-word-' + i, 'data-position'))
           document.querySelector('[data-testid="check-word-' + i + '"] [data-testid="check-choice"][value="' + words[at - 1] + '"]').click()
         }
         await wl.click('check-submit')
         const signer = await wl.attr('signer-address', 'data-value', 60000)
         await wl.click('key-next')
         await wl.el('admin-in-browser', 120000)
         return signer`,
        PASSWORD,
      )
      expect(getAddress(owner)).toBe(owner)
      // the keys' storage is kept (unlimitedStorage)
      expect(await ff.run<boolean>('return navigator.storage.persisted()')).toBe(true)

      // the member's own Safe, funded at its address
      await ff.go('#/')
      const own = getAddress(await ff.run<string>(`await wl.click('make-own'); await wl.el('to-create'); return wl.attr('safe-address', 'data-value')`))
      await chain.setBalance(own, parseEther('0.05'))
      await ff.reload()
      await ff.run(`await wl.until(async () => (await wl.attr('safe-balance', 'data-wei')) === args[0], 30000, 'the balance')`, parseEther('0.05').toString())

      // a transfer: the relayer creates the Safe, quotes, and sends what this browser signed
      const before = await chain.client().getBalance({ address: BOB })
      await ff.run(
        `await wl.click('new-transfer'); await wl.fill('to-input', args[0]); await wl.fill('amount-input', '0.01'); await wl.click('review')
         await wl.click('create-safe', 60000)
         await wl.el('relayer-cost', 300000)
         await wl.click('sign-send')
         await wl.until(() => (document.querySelector('[data-testid="done"]')?.textContent ?? '').includes('The relayer sent it: executed'), 300000, 'the transfer sent')`,
        BOB,
      )
      expect(await chain.client().getBalance({ address: BOB })).toBe(before + parseEther('0.01'))

      // the sidebar, opened as the toolbar button opens it, answers a site in its window: a request
      // for accounts waits there for the member, where with no sidebar it fails at once (above)
      await ff.openSidebar(FIREFOX_ID)
      const site = createServer((_req, res) => {
        res.writeHead(200, { 'content-type': 'text/html' })
        res.end('<!doctype html><title>a site</title><p>a site</p>')
      })
      await new Promise<void>((ok) => site.listen(0, '127.0.0.1', ok))
      try {
        await ff.openSite(`http://127.0.0.1:${(site.address() as { port: number }).port}/`)
        const asked = await ff.run<string>(
          `const provider = await new Promise((ok) => {
             window.addEventListener('eip6963:announceProvider', (e) => ok(e.detail.provider))
             window.dispatchEvent(new Event('eip6963:requestProvider'))
           })
           return Promise.race([
             provider.request({ method: 'eth_requestAccounts' }).then((a) => 'accounts ' + JSON.stringify(a), (e) => 'error ' + e.code + ' ' + e.message),
             new Promise((ok) => setTimeout(() => ok('waiting'), 5000)),
           ])`,
        )
        expect(asked).toBe('waiting')
      } finally {
        site.close()
      }
    } catch (e) {
      if (process.env.E2E_DIR) await ff.screenshot(join(process.env.E2E_DIR, 'firefox-failed.png')).catch(() => {})
      throw e
    } finally {
      await ff.close()
      relayer.stop()
      chain.stop()
    }
  })
})
