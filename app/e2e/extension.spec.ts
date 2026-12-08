// The app as a Chromium extension (extension/): Chromium with the package loaded, and the app in
// its side panel. What the spike has to show:
//
//   the extension's ID comes from the manifest's key, and the toolbar button opens the side panel;
//   the app runs in an extension page under the extension's Content Security Policy: Web Serial is
//   there, and the virtual board's setup runs (the core and the board's logic in WebAssembly, a
//   worker); a click opens the side panel with the app in it; "Connect a board by USB" in the panel
//   opens the extension's chooser window (the browser shows no chooser for a side panel), whose
//   button opens the browser's port chooser, and closing it without a port tells the panel; the
//   panel's page stays the same document while the member switches tabs (so a port it opened stays
//   open); and after a reload it reads the board's record from the extension's storage and starts
//   the virtual board again from its saved flash (set up, so locked).
//
// Choosing a port needs a real one: the member's test with the board (extension/README.md).
//
// Playwright doesn't attach to a side panel's page, so the test drives the panel over the
// DevTools protocol itself (a debugging port and a WebSocket): its clicks there count as the
// member's (userGesture), as the port chooser needs.
//
// Needs EXTENSION_DIR: a package with the virtual board (VIRTUAL_BOARD=1), built as
// extension/README.md says. With a display (xvfb-run), the browser runs headed and ffmpeg takes
// pictures of the whole window, the side panel and the port chooser included; without one it runs
// in Chromium's headless mode, where the chooser can't be seen.
//
//   npx --no-install playwright test -c playwright.extension.config.ts

import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { type Page, chromium, expect, test } from '@playwright/test'
import { VBoard } from './vboard'

const here = dirname(fileURLToPath(import.meta.url))
const DIR = process.env.EXTENSION_DIR ?? ''
const OUT = join(process.env.E2E_DIR ?? join(here, '..', 'test-results'), 'extension')
const HEADED = !!process.env.DISPLAY
const W = 1400
const H = 880
const t = (p: Page, id: string) => p.getByTestId(id)

/** The ID Chromium gives an extension with this manifest key: the first 16 bytes of the key's SHA-256, in letters a to p. */
function idOf(key: string): string {
  const h = createHash('sha256').update(Buffer.from(key, 'base64')).digest('hex').slice(0, 32)
  return [...h].map((c) => String.fromCharCode(97 + Number.parseInt(c, 16))).join('')
}

/** The whole screen (the browser's window, side panel and choosers), when there is a display. */
function screen(name: string) {
  if (!HEADED) return
  execFileSync('ffmpeg', ['-loglevel', 'error', '-y', '-f', 'x11grab', '-video_size', `${W}x${H}`, '-i', process.env.DISPLAY!, '-frames:v', '1', join(OUT, `${name}.png`)])
}

/** A page driven over the DevTools protocol directly: the side panel's. */
class Raw {
  private next = 1
  private waiting = new Map<number, { ok: (v: any) => void; fail: (e: Error) => void }>()
  readonly problems: string[] = []
  private constructor(private ws: WebSocket) {
    ws.onmessage = (ev) => {
      const m = JSON.parse(String(ev.data))
      if (m.id) {
        const w = this.waiting.get(m.id)
        this.waiting.delete(m.id)
        if (m.error) w?.fail(new Error(`${m.error.message} (${m.error.code})`))
        else w?.ok(m.result)
      } else if (m.method === 'Runtime.exceptionThrown') this.problems.push(`panel: ${m.params.exceptionDetails.exception?.description ?? m.params.exceptionDetails.text}`)
      else if (m.method === 'Log.entryAdded' && m.params.entry.level === 'error' && /Content Security Policy|Refused to/i.test(m.params.entry.text))
        this.problems.push(`panel: ${m.params.entry.text}`)
      else if (m.method === 'Runtime.consoleAPICalled' && m.params.type === 'error') {
        const text = m.params.args.map((a: any) => a.value ?? a.description ?? '').join(' ')
        if (/Content Security Policy|Refused to/i.test(text)) this.problems.push(`panel: ${text}`)
      }
    }
  }

  static async open(url: string): Promise<Raw> {
    const ws = new WebSocket(url)
    await new Promise((ok, fail) => {
      ws.onopen = ok
      ws.onerror = () => fail(new Error(`no DevTools connection to ${url}`))
    })
    const r = new Raw(ws)
    await r.send('Runtime.enable')
    await r.send('Log.enable')
    await r.send('Page.enable')
    return r
  }

  send(method: string, params: object = {}): Promise<any> {
    const id = this.next++
    this.ws.send(JSON.stringify({ id, method, params }))
    return new Promise((ok, fail) => this.waiting.set(id, { ok, fail }))
  }

  /** An expression's value in the page; with gesture, as if the member had acted (a click). */
  async eval<T = unknown>(expression: string, gesture = false): Promise<T> {
    const r = await this.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true, userGesture: gesture })
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text)
    return r.result.value as T
  }

  /** Waits until an expression is truthy. */
  async until(expression: string, what: string, timeout = 30_000) {
    await expect.poll(async () => await this.eval(expression).catch(() => false), { timeout, message: `the side panel: ${what}` }).toBeTruthy()
  }

  click(testid: string) {
    return this.eval(`document.querySelector('[data-testid="${testid}"]').click()`, true)
  }

  async screenshot(file: string) {
    const { data } = await this.send('Page.captureScreenshot', { format: 'png' })
    writeFileSync(file, Buffer.from(data, 'base64'))
  }

  close() {
    this.ws.close()
  }
}

test('the app in the extension’s side panel', async () => {
  test.skip(!DIR || !existsSync(join(DIR, 'manifest.json')), 'needs EXTENSION_DIR (a package built with VIRTUAL_BOARD=1)')
  test.setTimeout(10 * 60_000)
  mkdirSync(OUT, { recursive: true })
  const log = (...a: unknown[]) => console.log('  ', ...a)
  const manifest = JSON.parse(readFileSync(join(DIR, 'manifest.json'), 'utf8'))
  const profile = mkdtempSync(join(tmpdir(), 'winterlock-extension-'))
  const ctx = await chromium.launchPersistentContext(profile, {
    channel: 'chromium',
    headless: !HEADED,
    viewport: null,
    args: [`--disable-extensions-except=${DIR}`, `--load-extension=${DIR}`, `--window-size=${W},${H}`, '--window-position=0,0', '--remote-debugging-port=0'],
  })
  // the tab's errors, and anything the Content Security Policy refused
  const problems: string[] = []
  const watch = (p: Page, name: string) => {
    p.on('pageerror', (e) => problems.push(`${name}: ${e.message}`))
    p.on('console', (m) => {
      if (m.type() === 'error' && /Content Security Policy|Refused to/i.test(m.text())) problems.push(`${name}: ${m.text()}`)
    })
  }
  let panel: Raw | null = null
  try {
    let id = ''
    await test.step('the service worker, under the ID the manifest’s key gives', async () => {
      const sw = ctx.serviceWorkers()[0] ?? (await ctx.waitForEvent('serviceworker'))
      id = new URL(sw.url()).host
      expect(id).toBe(idOf(manifest.key))
      expect(await sw.evaluate(() => (globalThis as any).chrome.sidePanel.getPanelBehavior())).toEqual({ openPanelOnActionClick: true })
      log(`extension ${id}, ${manifest.version_name}`)
    })
    const app = `chrome-extension://${id}/index.html`

    const tab = ctx.pages()[0] ?? (await ctx.newPage())
    watch(tab, 'tab')
    await test.step('the app in a tab of the extension: Web Serial is there', async () => {
      await tab.goto(`${app}#/`)
      await expect(t(tab, 'go-board')).toBeVisible({ timeout: 30_000 })
      expect(await tab.evaluate(async () => ({ serial: 'serial' in navigator, ports: (await navigator.serial!.getPorts()).length }))).toEqual({ serial: true, ports: 0 })
    })

    await test.step('a click opens the side panel, with the app in it', async () => {
      const tabTarget = (await (await ctx.newCDPSession(tab)).send('Target.getTargetInfo')).targetInfo.targetId
      // the toolbar button can't be clicked from a test: a button in the tab does what it does, on a click
      await tab.evaluate(async () => {
        const c = (globalThis as any).chrome
        const w = await c.windows.getCurrent()
        const b = document.createElement('button')
        b.id = 'open-panel'
        b.textContent = 'Open the side panel'
        b.onclick = () => c.sidePanel.open({ windowId: w.id })
        document.body.prepend(b)
      })
      await tab.click('#open-panel')
      const port = readFileSync(join(profile, 'DevToolsActivePort'), 'utf8').split('\n')[0]
      let ws = ''
      await expect
        .poll(
          async () => {
            const list: { id: string; type: string; url: string; webSocketDebuggerUrl: string }[] = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()
            ws = list.find((x) => x.type === 'page' && x.id !== tabTarget && x.url.startsWith(app))?.webSocketDebuggerUrl ?? ''
            return ws
          },
          { timeout: 15_000, message: 'the side panel’s page' },
        )
        .not.toBe('')
      panel = await Raw.open(ws)
      await panel.until(`!!document.querySelector('[data-testid="go-board"]')`, 'the app')
      await panel.until('innerWidth > 0', 'its layout')
      const size = await panel.eval<{ w: number; h: number }>('({ w: innerWidth, h: innerHeight })')
      log(`side panel ${size.w}×${size.h}`)
      await panel.screenshot(join(OUT, '01-panel-home.png'))
      screen('01-window')
    })
    const p = panel!

    await test.step('“Connect a board by USB” in the panel: the extension’s window asks for the port', async () => {
      await p.click('go-board')
      await p.until(`!!document.querySelector('[data-testid="connect-usb"]:not([disabled])')`, 'the board screen')
      const opened = ctx.waitForEvent('page', { timeout: 15_000 })
      await p.click('connect-usb')
      const win = await opened
      watch(win, 'chooser window')
      expect(win.url()).toBe(`${app}#/choose-port`)
      await expect(t(win, 'choose-port-button')).toBeVisible({ timeout: 30_000 })
      await new Promise((r) => setTimeout(r, 500))
      screen('02-chooser-window')
      await t(win, 'choose-port-button').click()
      // the browser's chooser, over the window: no port here to choose
      await new Promise((r) => setTimeout(r, 2_000))
      screen('03-port-chooser')
      expect(await t(win, 'error').count()).toBe(0)
      // the member closes the window: the panel says no port was chosen
      await win.close()
      await p.until(`[...document.querySelectorAll('.error')].some((e) => e.textContent.startsWith('No port was chosen'))`, 'no port chosen')
      await p.screenshot(join(OUT, '04-panel-no-port.png'))
      // the window's message reaches the panel: here a port the extension wasn't allowed, which the panel says
      const again = ctx.waitForEvent('page', { timeout: 15_000 })
      await p.click('connect-usb')
      const win2 = await again
      await expect(t(win2, 'choose-port-button')).toBeVisible({ timeout: 30_000 })
      expect(await win2.evaluate(() => (globalThis as any).chrome.runtime.sendMessage({ type: 'winterlock:port-chosen', info: { usbVendorId: 0x10c4, usbProductId: 0xea60 } }))).toBe(true)
      await win2.close()
      await p.until(`[...document.querySelectorAll('.error')].some((e) => e.textContent.startsWith('The port chosen in the window isn’t among'))`, 'the chosen port, not found')
    })

    let owner = ''
    await test.step('the virtual board’s setup, in the extension’s tab', async () => {
      const vb = new VBoard(tab)
      await t(tab, 'go-board').click()
      await t(tab, 'connect-virtual').click()
      await expect(t(tab, 'board-state')).toContainText('A new or erased board')
      await t(tab, 'board-setup').click()
      const words = await vb.setup()
      expect(words).toHaveLength(24)
      await expect(t(tab, 'board-done')).toBeVisible({ timeout: 60_000 })
      owner = (await t(tab, 'owner-address').getAttribute('data-value'))!
      await vb.until('Owner address')
      expect((await vb.lines()).slice(1, 4).join('').replace(/ /g, '')).toBe(owner)
      screen('05-window-board-ready')
      log(`owner ${owner}`)
    })

    await test.step('the panel stays the same page across tabs, and reads the board from the extension’s storage', async () => {
      await p.eval('window.__sameDocument = true')
      const other = await ctx.newPage()
      await other.goto('data:text/html,<title>Another tab</title><h1>Another tab</h1>')
      await other.bringToFront()
      await new Promise((r) => setTimeout(r, 1_000))
      screen('06-another-tab')
      expect(await p.eval('window.__sameDocument')).toBe(true)
      // the tab holds the virtual board: it closes before the panel reads the record
      await tab.close()
      await p.eval(`location.hash = '#/board'`)
      await p.send('Page.reload')
      // the board's record, read from the extension's storage by the panel's own page
      const stored = await p.eval<{ kind: string; link: string; owner: string }>(`new Promise((ok, fail) => {
        const r = indexedDB.open('winterlock')
        r.onerror = () => fail(r.error)
        r.onsuccess = () => {
          const g = r.result.transaction('device').objectStore('device').get('this')
          g.onsuccess = () => ok({ kind: g.result?.kind, link: g.result?.link, owner: g.result?.owner })
          g.onerror = () => fail(g.error)
        }
      })`)
      expect(stored).toEqual({ kind: 'board', link: 'virtual', owner })
      // the app found it too: it started the virtual board from its saved flash, set up, so locked
      await p.until(`document.querySelector('[data-testid="link-state"]')?.dataset.state === 'locked'`, 'the virtual board, locked')
      await p.screenshot(join(OUT, '07-panel-board.png'))
      screen('07-window-panel-board')
    })

    expect([...problems, ...p.problems], 'page errors and refusals by the Content Security Policy').toEqual([])
  } catch (e) {
    // what the panel and the window showed when it failed
    await (panel as Raw | null)?.screenshot(join(OUT, 'failed-panel.png')).catch(() => {})
    screen('failed-window')
    throw e
  } finally {
    ;(panel as Raw | null)?.close()
    await ctx.close()
    rmSync(profile, { recursive: true, force: true })
  }
})
