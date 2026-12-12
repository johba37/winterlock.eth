// A site using the extension as its wallet (lib/dapp-ext.ts, extension/inpage.js and content.js):
// Chromium with the package loaded, a local fork of Sepolia with the relayer's build running against
// it, Safe's service played by fake-service.ts (in the side panel too, over the DevTools protocol),
// and a test page on localhost that finds Winterlock through EIP-6963.
//
//   the admin key in an extension tab (12 new words), the fork's RPC and the relayer in Settings;
//   the page, with no side panel open: Sepolia, no accounts; asking to connect opens the panel,
//   where the member connects the site to the Winterlock Wallet (not on the chain yet, which the
//   screen says);
//   the wallet funded; the page's eth_sendTransaction: the panel has the relayer create the wallet,
//   quotes the call, signs it and hands it to the relayer; the page gets the transaction's hash;
//   the page's personal_sign and eth_signTypedData_v4: the page checks each signature with the
//   Safe's isValidSignature (EIP-1271), through the provider; one rejected by the member;
//   the page asks to remove a module from the wallet: refused at once (4001), and the panel says so
//   on the wallet's screen until the member dismisses it;
//   the member disconnects the site in the panel: the page hears accountsChanged([]).
//
// Needs EXTENSION_DIR (a package, as extension/README.md builds it), E2E_FORK_URL, anvil and the
// relayer's build. Spends nothing: nothing is sent to Sepolia itself.
//
//   npx --no-install playwright test -c playwright.extension.config.ts extension-dapp

import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { type Server, createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { type Page, chromium, expect, test } from '@playwright/test'
import { type Address, type Hex, encodeFunctionData, getAddress, hashMessage, hashTypedData, parseAbi, parseEther, toHex } from 'viem'
import { soloSafe } from '../src/lib/solo'
import { newWords, pairHere, useRelayer } from './admin'
import { Raw, idOf } from './ext'
import { FakeService } from './fake-service'
import { BOB, LocalChain, useLocalRpc } from './local'
import { TestRelayer, haveRelayerBuild } from './relayer'

const here = dirname(fileURLToPath(import.meta.url))
const DIR = process.env.EXTENSION_DIR ?? ''
const FORK = process.env.E2E_FORK_URL
const OUT = join(process.env.E2E_DIR ?? join(here, '..', 'test-results'), 'extension-dapp')
const HEADED = !!process.env.DISPLAY
const SAFE_1271 = parseAbi(['function isValidSignature(bytes32, bytes) view returns (bytes4)', 'function nonce() view returns (uint256)'])

/** The site: finds wallets through EIP-6963, and lets the test ask Winterlock's provider. */
const PAGE = `<!doctype html><meta charset="utf-8"><title>A dapp</title><h1>A dapp</h1><script>
window.found = []
window.events = []
addEventListener('eip6963:announceProvider', (e) => window.found.push(e.detail))
dispatchEvent(new Event('eip6963:requestProvider'))
window.wl = () => window.found.find((d) => d.info.rdns === 'eth.winterlock')
window.req = async (method, params) => {
  try { return { result: await wl().provider.request({ method, params }) } } catch (e) { return { error: { code: e.code, message: e.message } } }
}
window.listen = () => { for (const ev of ['connect', 'accountsChanged', 'chainChanged']) wl().provider.on(ev, (d) => events.push([ev, d])) }
</script>`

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
  message: { to: safe, contents: 'Hello from a test page' },
})

type Answer = { result?: any; error?: { code: number; message: string } }

test('a site connects, sends a transaction and has messages signed, through the extension', async () => {
  test.skip(!DIR || !existsSync(join(DIR, 'manifest.json')) || !FORK || !haveRelayerBuild(), 'needs EXTENSION_DIR, E2E_FORK_URL and the relayer’s build')
  test.setTimeout(15 * 60_000)
  mkdirSync(OUT, { recursive: true })
  const log = (...a: unknown[]) => console.log('  ', ...a)
  const manifest = JSON.parse(readFileSync(join(DIR, 'manifest.json'), 'utf8'))
  const chain = new LocalChain()
  const relayer = new TestRelayer()
  await chain.fork(FORK!)
  await relayer.start(chain)
  const svc = new FakeService(chain.client() as any, await chain.client().getBlockNumber())
  const server: Server = createServer((_q, r) => {
    r.setHeader('content-type', 'text/html; charset=utf-8')
    r.end(PAGE)
  })
  await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok))
  const site = `http://localhost:${(server.address() as AddressInfo).port}`
  const profile = mkdtempSync(join(tmpdir(), 'winterlock-dapp-'))
  const ctx = await chromium.launchPersistentContext(profile, {
    channel: 'chromium',
    headless: !HEADED,
    viewport: null,
    args: [`--disable-extensions-except=${DIR}`, `--load-extension=${DIR}`, '--window-size=1400,880', '--remote-debugging-port=0'],
  })
  const problems: string[] = []
  const watch = (p: Page, name: string) => p.on('pageerror', (e) => problems.push(`${name}: ${e.message}`))
  let panel: Raw | null = null
  let passed = false
  try {
    const sw = ctx.serviceWorkers()[0] ?? (await ctx.waitForEvent('serviceworker'))
    const id = new URL(sw.url()).host
    // the store's upload has no key: the store gives it an ID of its own
    if (manifest.key) expect(id).toBe(idOf(manifest.key))
    // the helpers open `${base}/#/…`: the query keeps that on the app's page
    const base = `chrome-extension://${id}/index.html?`
    log(`extension ${id}, ${manifest.version_name}; the site at ${site}`)

    // the member's setup, in an extension tab: words, this browser's key in slot 1, the fork, the relayer
    const tab = ctx.pages()[0] ?? (await ctx.newPage())
    watch(tab, 'extension tab')
    await svc.install(tab)
    await useLocalRpc(tab, base, chain.url)
    await useRelayer(tab, base, relayer.url)
    const { owner } = await newWords(tab, base)
    await pairHere(tab, 1)
    const wallet = soloSafe(owner)
    log(`signer ${owner}, Winterlock Wallet ${wallet}`)

    // the site, with no side panel open
    const page = await ctx.newPage()
    watch(page, 'site')
    await page.goto(site)
    await expect.poll(() => page.evaluate(() => !!(window as any).wl()), { message: 'Winterlock announced through EIP-6963' }).toBe(true)
    const info = await page.evaluate(() => (window as any).wl().info)
    expect(info).toMatchObject({ name: 'Winterlock', rdns: 'eth.winterlock' })
    expect(info.icon).toMatch(/^data:image\/png;base64,/)
    expect(await page.evaluate(() => typeof (window as any).ethereum)).toBe('undefined')
    await page.evaluate(() => (window as any).listen())
    const req = (method: string, params?: unknown): Promise<Answer> => page.evaluate(([m, p]) => (window as any).req(m, p), [method, params] as const)
    expect(await req('eth_chainId')).toEqual({ result: '0xaa36a7' })
    expect(await req('eth_accounts')).toEqual({ result: [] })

    // asking to connect opens the panel, which asks the member
    const connecting = req('eth_requestAccounts')
    const port = readFileSync(join(profile, 'DevToolsActivePort'), 'utf8').split('\n')[0]
    const tabTarget = (await (await ctx.newCDPSession(tab)).send('Target.getTargetInfo')).targetInfo.targetId
    let ws = ''
    await expect
      .poll(
        async () => {
          const list: { id: string; type: string; url: string; webSocketDebuggerUrl: string }[] = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()
          ws = list.find((x) => x.type === 'page' && x.id !== tabTarget && x.url.startsWith(`chrome-extension://${id}/index.html`))?.webSocketDebuggerUrl ?? ''
          return ws
        },
        { timeout: 20_000, message: 'the side panel, opened for the site' },
      )
      .not.toBe('')
    panel = await Raw.open(ws)
    const p = panel
    await p.route('https://api.safe.global/*', (r) => svc.handle(r))
    const testid = (t: string) => `document.querySelector('[data-testid="${t}"]')`
    await p.until(`${testid('dapp-connect')} && ${testid('dapp-origin')}.textContent === ${JSON.stringify(site)}`, 'the site asking to connect', 60_000)
    expect(await p.eval(`${testid('dapp-safe')}.dataset.value`)).toBe(wallet)
    expect(await p.eval(`${testid('dapp-safe')}.dataset.picked`)).toBe('yes')
    // one wallet: nothing to choose, no radio (#79), named as yours
    expect(await p.eval(`document.querySelectorAll('[data-testid="dapp-safes"] input[type="radio"]').length`)).toBe(0)
    expect(await p.eval(`${testid('dapp-safe')}.querySelector('strong').textContent`)).toBe('Your wallet')
    // the wallet isn't made on the chain yet: the screen says so, and what the site can do until then
    await p.until(`${testid('dapp-not-made')}?.dataset.chain === '11155111'`, 'the note that the wallet isn’t made yet', 30_000)
    await p.screenshot(join(OUT, '1-connect.png'))
    await p.click('dapp-connect')
    expect(await connecting).toEqual({ result: [wallet] })
    expect(await req('eth_accounts')).toEqual({ result: [wallet] })
    expect(await req('wallet_switchEthereumChain', [{ chainId: '0x1' }])).toMatchObject({ error: { code: 4902 } })
    // an L2 this app knows (Arbitrum Sepolia, off in this build): refused with why, and the side
    // panel says so until the member clicks OK (#64, lib/site-chains.ts)
    expect(await req('wallet_switchEthereumChain', [{ chainId: '0x66eee' }])).toMatchObject({ error: { code: 4902, message: 'Winterlock connects sites on Sepolia only: it doesn’t serve Arbitrum Sepolia yet.' } })
    await p.until(`${testid('site-chain-refused')}?.textContent.includes('asked to use Arbitrum Sepolia, and was refused')`, 'the panel’s word on the refused L2', 20_000)
    await p.click('site-chain-ok')
    await p.until(`!${testid('site-chain-refused')}`, 'the word gone once read', 20_000)

    // a transaction from the wallet, which isn't on the chain yet: the relayer creates it first
    await chain.setBalance(wallet, parseEther('0.05'))
    const before = await chain.client().getBalance({ address: BOB })
    const sending = req('eth_sendTransaction', [{ from: wallet, to: BOB, value: toHex(parseEther('0.01')) }])
    await p.until(`${testid('create-safe')}`, 'the transaction, to create the wallet first', 60_000)
    await p.screenshot(join(OUT, '2-tx-create-first.png'))
    await p.click('create-safe')
    await p.until(`${testid('relayer-cost')}?.dataset.debt === 'create' && ${testid('sign-send')}`, 'the quote', 300_000)
    await p.screenshot(join(OUT, '3-tx-quoted.png'))
    await p.click('sign-send')
    const sent = await sending
    expect(sent.error).toBeUndefined()
    const hash = sent.result as Hex
    log(`transaction ${hash}`)
    // the panel says it was sent, with its hash, as the batch's screen does (#79)
    await p.until(`${testid('dapp-done')}?.dataset.kind === 'sent' && ${testid('dapp-done')}.dataset.tx === ${JSON.stringify(hash)}`, 'the panel’s word that it was sent', 60_000)
    await p.screenshot(join(OUT, '3b-tx-sent.png'))
    const receipt = await chain.client().getTransactionReceipt({ hash })
    expect(receipt.status).toBe('success')
    expect(await chain.client().getBalance({ address: BOB })).toBe(before + parseEther('0.01'))
    expect(await chain.client().readContract({ address: wallet, abi: SAFE_1271, functionName: 'nonce' })).toBe(1n)
    // the page sees it through its provider too
    expect((await req('eth_getTransactionReceipt', [hash])).result?.status).toBe('0x1')
    expect(svc.txs.size).toBe(0)

    /** The page checks a signature with the Safe itself (EIP-1271), through its provider. */
    const accepts = async (h: Hex, sig: Hex) => (await req('eth_call', [{ to: wallet, data: encodeFunctionData({ abi: SAFE_1271, functionName: 'isValidSignature', args: [h, sig] }) }, 'latest'])).result?.slice(0, 10)

    // personal_sign: the message shown as text, signed, checked by the Safe
    const text = `Sign in to ${site}\nNonce: 7`
    const signing = req('personal_sign', [toHex(text), wallet])
    await p.until(`${testid('dapp-sign')} && ${testid('dapp-message')}?.textContent === ${JSON.stringify(text)}`, 'the message to sign', 60_000)
    await p.screenshot(join(OUT, '4-message.png'))
    await p.click('dapp-sign')
    const signed = await signing
    expect(signed.error).toBeUndefined()
    // the panel says it was signed (#79)
    await p.until(`${testid('dapp-done')}?.dataset.kind === 'signed'`, 'the panel’s word that it was signed', 60_000)
    await p.screenshot(join(OUT, '4b-signed.png'))
    log(`personal_sign: ${(signed.result.length - 2) / 2} bytes`)
    expect(await accepts(hashMessage(text), signed.result)).toBe('0x1626ba7e')
    // the signature is for this message only
    expect(await accepts(hashMessage(`${text}!`), signed.result)).not.toBe('0x1626ba7e')

    // eth_signTypedData_v4
    const typed = TYPED(wallet)
    const signingTyped = req('eth_signTypedData_v4', [wallet, JSON.stringify(typed)])
    await p.until(`${testid('dapp-sign')} && ${testid('dapp-message')}?.textContent.includes('Hello from a test page')`, 'the typed data to sign', 60_000)
    await p.screenshot(join(OUT, '5-typed.png'))
    await p.click('dapp-sign')
    const signedTyped = await signingTyped
    expect(signedTyped.error).toBeUndefined()
    expect(await accepts(hashTypedData(typed as any), signedTyped.result)).toBe('0x1626ba7e')

    // the member rejects one, which arrives while the panel shows a Safe and nothing is being
    // filled in there: it opens by itself (#90), and the screen is kept
    await p.eval(`location.hash = '#/safe/11155111/${wallet}'`)
    await p.until(`${testid('safe-balance')}`, 'the wallet’s screen')
    // a mark on the screen, to see it kept while the request is answered (#76)
    await p.eval(`${testid('safe')}.dataset.mark = 'kept'`)
    const refused = req('personal_sign', [toHex('Do not sign this'), wallet])
    await p.until(`${testid('dapp-reject')} && ${testid('dapp-message')}?.textContent === 'Do not sign this'`, 'the message to reject, opened by itself', 60_000)
    expect(await p.eval('location.hash')).toBe('#/dapp')
    await p.click('dapp-reject')
    expect(await refused).toEqual({ error: { code: 4001, message: 'The user rejected the request.' } })
    // the panel says it was rejected, and what the site was told (#92)
    await p.until(`${testid('dapp-answered')}?.dataset.kind === 'rejected' && ${testid('dapp-done')}?.dataset.kind === 'rejected' && !!${testid('dapp-site-got')}`, 'the rejection’s screen')
    await p.screenshot(join(OUT, '6-rejected.png'))
    expect(await p.eval(`${testid('dapp-leave')}.dataset.to`)).toBe('safe')
    await p.click('dapp-leave')
    // answered: back on the screen it came from, the same screen as it was
    await p.until(`location.hash === '#/safe/11155111/${wallet}' && ${testid('safe')}?.dataset.mark === 'kept'`, 'the wallet’s screen again, kept')

    // one that arrives while the member is filling in a form waits: the bar says so, the form stays
    await p.eval(`location.hash = '#/safe/11155111/${wallet}/send'`)
    await p.until(`${testid('to-input')}`, 'the send form')
    await p.eval(`${testid('to-input')}.focus()`)
    const waiting = req('personal_sign', [toHex('Not now'), wallet])
    await p.until(`${testid('dapp-bar')}`, 'the bar for the waiting site')
    expect(await p.eval('location.hash')).toBe(`#/safe/11155111/${wallet}/send`)
    // the bar names the site, under the screen's title and back arrow, not over them (#76)
    expect(await p.eval(`${testid('dapp-bar')}.dataset.origin`)).toBe(site)
    expect(await p.eval(`!!document.querySelector('.screen-bar [data-testid="dapp-bar"]') && !!document.querySelector('.screen-bar h1')`)).toBe(true)
    await p.screenshot(join(OUT, '6a-bar.png'))
    await p.click('dapp-bar')
    await p.until(`${testid('dapp-reject')} && ${testid('dapp-message')}?.textContent === 'Not now'`, 'the message, opened from the bar', 60_000)
    await p.click('dapp-reject')
    expect(await waiting).toMatchObject({ error: { code: 4001 } })
    await p.until(`${testid('dapp-leave')}?.dataset.to === 'back'`, 'the rejection’s screen, back to the form')
    await p.click('dapp-leave')
    await p.until(`location.hash === '#/safe/11155111/${wallet}/send' && !!${testid('to-input')}`, 'the send form again')

    // a call to the wallet itself, refused before it waits: the panel says so, on the wallet's screen
    await p.eval(`location.hash = '#/safe/11155111/${wallet}'`)
    await p.until(`${testid('safe-balance')}`, 'the wallet’s screen')
    const removal = encodeFunctionData({ abi: parseAbi(['function disableModule(address prevModule, address module)']), functionName: 'disableModule', args: ['0x0000000000000000000000000000000000000001', BOB] })
    expect(await req('eth_sendTransaction', [{ from: wallet, to: wallet, data: removal }])).toMatchObject({ error: { code: 4001 } })
    await p.until(`${testid('dapp-refused')}?.dataset.self === 'disableModule' && ${testid('dapp-refused')}.dataset.origin === ${JSON.stringify(site)}`, 'the refused request, in the panel')
    expect(await p.eval('location.hash')).toBe(`#/safe/11155111/${wallet}`)
    // the reason is folded, closed at first: the bar stays short in the header
    expect(await p.eval(`${testid('dapp-refused-fold')}.open`)).toBe(false)
    const sticky = await p.eval<number[]>(`[document.querySelector('.screen-bar').getBoundingClientRect().height, innerWidth, innerHeight].map(Math.round)`)
    console.log(`the header with one refusal: ${sticky[0]} px of a ${sticky[1]}×${sticky[2]} panel`)
    await p.screenshot(join(OUT, '6b-refused.png'))
    await p.eval(`${testid('dapp-refused-fold')}.querySelector('summary').click()`, true)
    await p.until(`${testid('dapp-refused-fold')}.open && ${testid('dapp-refused-why')}.dataset.why === 'self' && ${testid('dapp-refused-why')}.checkVisibility()`, 'the reason, unfolded')
    await p.screenshot(join(OUT, '6c-refused-why.png'))
    await p.click('dapp-refused-dismiss')
    await p.until(`!${testid('dapp-refused')}`, 'the refusal dismissed')

    // the member disconnects the site on the home: the page hears it
    await p.eval(`location.hash = '#/'`)
    await p.until(`${testid('dapp-site')}?.dataset.origin === ${JSON.stringify(site)}`, 'the connected site on the home')
    await p.eval(`${testid('dapp-site')}.scrollIntoView()`)
    await p.screenshot(join(OUT, '7-home-sites.png'))
    await p.click('dapp-disconnect')
    await p.until(`${testid('dapp-sites-none')}`, 'no site connected')
    await expect.poll(() => page.evaluate(() => (window as any).events.at(-1)), { message: 'accountsChanged([])' }).toEqual(['accountsChanged', []])
    expect(await req('eth_accounts')).toEqual({ result: [] })
    const events: [string, unknown][] = await page.evaluate(() => (window as any).events)
    expect(events.map(([e]) => e)).toContain('connect')
    expect(events).toContainEqual(['accountsChanged', [getAddress(wallet)]])

    expect([...problems, ...p.problems], 'page errors').toEqual([])
    passed = true
  } catch (e) {
    await (panel as Raw | null)?.screenshot(join(OUT, 'failed-panel.png')).catch(() => {})
    throw e
  } finally {
    if (!passed && relayer.log) console.log(`the relayer said:\n${relayer.log}`)
    ;(panel as Raw | null)?.close()
    await ctx.close()
    server.close()
    relayer.stop()
    chain.stop()
    rmSync(profile, { recursive: true, force: true })
  }
})
