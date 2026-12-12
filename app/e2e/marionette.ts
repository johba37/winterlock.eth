// Firefox driven over Marionette, its own automation protocol, for the add-on's pages: Playwright's
// Firefox opens no moz-extension:// page (its navigation there never commits), Marionette does. The
// browser is Playwright's Firefox build, started here with a profile of our own; the extension is
// installed as a temporary add-on, under a fixed address (extensions.webextensions.uuids).
//
// Marionette's messages: [0, id, command, parameters] out, [1, id, error, result] back, each
// framed as `length:json`. The page is driven with small scripts run in it (WebDriver:ExecuteScript
// waits for a returned promise): find an element by its data-testid, click it, type into it the
// way Preact hears it (the value set, then an input event).

import { type ChildProcess, spawn } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { connect, createServer, type Socket } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { firefox } from '@playwright/test'

async function freePort(): Promise<number> {
  return new Promise((ok, fail) => {
    const s = createServer()
    s.on('error', fail)
    s.listen(0, '127.0.0.1', () => {
      const port = (s.address() as { port: number }).port
      s.close(() => ok(port))
    })
  })
}

/** The helpers a step's script finds in the page: `wl.click(id)`, `wl.fill(id, text)`, `wl.attr(id, name)`,
 * `wl.text(id)`, `wl.until(f, ms)`; each waits up to `ms` for the element. */
const HELPERS = `
const wl = {
  async el(id, ms = 30000) {
    const end = Date.now() + ms
    for (;;) {
      const e = document.querySelector('[data-testid="' + id + '"]')
      // enabled, as Playwright waits for: a request's buttons wait a moment after it appears (#90)
      if (e && !e.disabled && !e.closest('[aria-disabled="true"]')) return e
      if (Date.now() > end) throw new Error('no element ' + id + ' within ' + ms + ' ms on ' + location.hash + ': ' + document.body.innerText.slice(0, 400))
      await new Promise((r) => setTimeout(r, 100))
    }
  },
  async click(id, ms) { (await wl.el(id, ms)).click() },
  async fill(id, text, ms) {
    const e = await wl.el(id, ms)
    const proto = e instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype
    Object.getOwnPropertyDescriptor(proto, 'value').set.call(e, text)
    e.dispatchEvent(new Event('input', { bubbles: true }))
    e.dispatchEvent(new Event('change', { bubbles: true }))
  },
  async attr(id, name, ms) { return (await wl.el(id, ms)).getAttribute(name) },
  async text(id, ms) { return (await wl.el(id, ms)).textContent },
  async until(f, ms = 30000, what = 'a condition') {
    const end = Date.now() + ms
    for (;;) {
      const v = await f()
      if (v) return v
      if (Date.now() > end) throw new Error('waited ' + ms + ' ms for ' + what + ' on ' + location.hash + ': ' + document.body.innerText.slice(0, 400))
      await new Promise((r) => setTimeout(r, 200))
    }
  },
}
`

export class Marionette {
  private next = 1
  private buf = Buffer.alloc(0)
  private waiting = new Map<number, { ok: (v: any) => void; fail: (e: Error) => void }>()
  private greeted: Promise<void>
  private constructor(
    private sock: Socket,
    private proc: ChildProcess,
    private profile: string,
  ) {
    let greet: () => void
    this.greeted = new Promise((ok) => (greet = ok))
    sock.on('data', (d) => {
      this.buf = Buffer.concat([this.buf, d])
      for (;;) {
        const colon = this.buf.indexOf(':')
        if (colon < 0) return
        const len = Number(this.buf.subarray(0, colon).toString())
        if (this.buf.length < colon + 1 + len) return
        const m = JSON.parse(this.buf.subarray(colon + 1, colon + 1 + len).toString())
        this.buf = this.buf.subarray(colon + 1 + len)
        if (!Array.isArray(m)) {
          greet()
          continue
        }
        const [, id, error, result] = m
        const w = this.waiting.get(id)
        this.waiting.delete(id)
        if (error) w?.fail(new Error(`${error.error}: ${error.message}`))
        else w?.ok(result)
      }
    })
  }

  /** Playwright's Firefox, headless, with Marionette on and these preferences. */
  static async launch(prefs: Record<string, string | number | boolean> = {}): Promise<Marionette> {
    const port = await freePort()
    const profile = mkdtempSync(join(tmpdir(), 'wl-firefox-'))
    const all = {
      'marionette.port': port,
      'browser.shell.checkDefaultBrowser': false,
      'datareporting.policy.dataSubmissionEnabled': false,
      'toolkit.telemetry.reportingpolicy.firstRun': false,
      'browser.aboutwelcome.enabled': false,
      ...prefs,
    }
    writeFileSync(join(profile, 'user.js'), Object.entries(all).map(([k, v]) => `user_pref(${JSON.stringify(k)}, ${JSON.stringify(v)});`).join('\n'))
    // system access: Marionette's chrome context, which opens the add-on's page (openTab)
    const proc = spawn(firefox.executablePath(), ['-marionette', '-headless', '-no-remote', '-profile', profile], {
      stdio: 'ignore',
      env: { ...process.env, MOZ_REMOTE_ALLOW_SYSTEM_ACCESS: '1' },
    })
    for (let i = 0; ; i++) {
      try {
        const sock = await new Promise<Socket>((ok, fail) => {
          const s = connect(port, '127.0.0.1', () => ok(s))
          s.on('error', fail)
        })
        const m = new Marionette(sock, proc, profile)
        await m.greeted
        await m.send('WebDriver:NewSession', { capabilities: {} })
        await m.send('WebDriver:SetTimeouts', { script: 600_000, pageLoad: 60_000 })
        return m
      } catch (e) {
        if (i > 300) {
          proc.kill()
          throw e
        }
        await new Promise((r) => setTimeout(r, 100))
      }
    }
  }

  send(command: string, params: Record<string, unknown> = {}): Promise<any> {
    const id = this.next++
    const json = Buffer.from(JSON.stringify([0, id, command, params]))
    return new Promise((ok, fail) => {
      this.waiting.set(id, { ok, fail })
      this.sock.write(Buffer.concat([Buffer.from(`${json.length}:`), json]))
    })
  }

  /** Installs the extension in `dir` as a temporary add-on: its ID. */
  async installAddon(dir: string): Promise<string> {
    return (await this.send('Addon:Install', { path: dir, temporary: true })).value
  }

  /** Opens `url` in a new tab and drives that tab from now on. Marionette's navigation refuses an
   * add-on's page; the browser's own chrome opens it, with the system's principal. */
  async openTab(url: string) {
    const before: string[] = await this.send('WebDriver:GetWindowHandles')
    await this.send('Marionette:SetContext', { value: 'chrome' })
    try {
      await this.send('WebDriver:ExecuteScript', {
        script: `const t = gBrowser.addTab(arguments[0], { triggeringPrincipal: Services.scriptSecurityManager.getSystemPrincipal() }); gBrowser.selectedTab = t; return true`,
        args: [url],
      })
    } finally {
      await this.send('Marionette:SetContext', { value: 'content' })
    }
    for (let i = 0; ; i++) {
      const now: string[] = await this.send('WebDriver:GetWindowHandles')
      const added = now.find((h) => !before.includes(h))
      if (added) {
        await this.send('WebDriver:SwitchToWindow', { handle: added })
        break
      }
      if (i > 100) throw new Error(`no tab opened for ${url}`)
      await new Promise((r) => setTimeout(r, 100))
    }
    await this.loaded()
  }

  /** Opens the add-on's sidebar in the current window, as its toolbar button does, and waits for its page. */
  async openSidebar(addonId: string) {
    const id = `${addonId.toLowerCase().replace(/[^a-z0-9_-]/g, '_')}-sidebar-action`
    await this.send('Marionette:SetContext', { value: 'chrome' })
    try {
      await this.send('WebDriver:ExecuteScript', {
        script: `const id = arguments[0]
          return (async () => {
            const s = window.SidebarController ?? window.SidebarUI
            await s.show(id)
            for (let i = 0; i < 200; i++) {
              // the sidebar's page is Firefox's wrapper; the add-on's page is in its inner browser
              const inner = s.browser?.contentDocument?.getElementById('webext-panels-browser')
              if (inner?.currentURI?.spec?.startsWith('moz-extension:')) return inner.currentURI.spec
              await new Promise((r) => setTimeout(r, 100))
            }
            throw new Error('the sidebar opened no add-on page: ' + s.browser?.currentURI?.spec)
          })()`,
        args: [id],
      })
    } finally {
      await this.send('Marionette:SetContext', { value: 'content' })
    }
  }

  /** Opens a new tab at a web address and drives it from now on. */
  async openSite(url: string) {
    const { handle } = await this.send('WebDriver:NewWindow', { type: 'tab' })
    await this.send('WebDriver:SwitchToWindow', { handle })
    await this.send('WebDriver:Navigate', { url })
  }

  /** Waits until the page has loaded (after opening it or reloading it). */
  async loaded() {
    for (let i = 0; ; i++) {
      try {
        const state = (await this.send('WebDriver:ExecuteScript', { script: 'return document.readyState + " " + location.href', args: [] })).value
        if (String(state).startsWith('complete') && !String(state).includes('about:blank')) return
      } catch {
        /* the page isn't there yet */
      }
      if (i > 300) throw new Error('the page didn’t load')
      await new Promise((r) => setTimeout(r, 100))
    }
  }

  /** The app's route: its hash, in the same page. */
  async go(hash: string) {
    await this.send('WebDriver:ExecuteScript', { script: 'location.hash = arguments[0]; return true', args: [hash] })
    await new Promise((r) => setTimeout(r, 300))
  }

  /** Reloads the page and waits for it. */
  async reload() {
    await this.send('WebDriver:ExecuteScript', { script: 'setTimeout(() => location.reload(), 0); return true', args: [] })
    await new Promise((r) => setTimeout(r, 1000))
    await this.loaded()
  }

  /** Runs `body` (an async function's body, with the helpers as `wl` and the arguments as `args`) in the page. */
  async run<T = unknown>(body: string, ...args: unknown[]): Promise<T> {
    const script = `${HELPERS}\nconst args = arguments;\nreturn (async () => {\n${body}\n})()`
    return (await this.send('WebDriver:ExecuteScript', { script, args })).value as T
  }

  async screenshot(path: string) {
    const r = await this.send('WebDriver:TakeScreenshot', { full: false })
    writeFileSync(path, Buffer.from(r.value, 'base64'))
  }

  async close() {
    try {
      await Promise.race([this.send('Marionette:Quit', { flags: ['eForceQuit'] }), new Promise((r) => setTimeout(r, 5000))])
    } catch {
      /* it quit */
    }
    this.sock.destroy()
    this.proc.kill()
    rmSync(this.profile, { recursive: true, force: true })
  }
}
