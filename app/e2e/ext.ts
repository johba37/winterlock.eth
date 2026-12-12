// The extension's tests (extension.spec.ts, extension-dapp.spec.ts): its ID, and its side panel,
// which Playwright doesn't attach to, driven over the DevTools protocol directly (a debugging port
// and a WebSocket). Clicks there count as the member's (userGesture).

import { createHash } from 'node:crypto'
import { writeFileSync } from 'node:fs'
import { expect } from '@playwright/test'

/** What FakeService needs of a route: Playwright's Route, or a request the side panel made. */
export interface RouteLike {
  request(): { method(): string; url(): string; postData(): string | null }
  fulfill(o: { status: number; headers?: Record<string, string>; body?: string }): Promise<void>
}

/** The ID Chromium gives an extension with this manifest key: the first 16 bytes of the key's SHA-256, in letters a to p. */
export function idOf(key: string): string {
  const h = createHash('sha256').update(Buffer.from(key, 'base64')).digest('hex').slice(0, 32)
  return [...h].map((c) => String.fromCharCode(97 + Number.parseInt(c, 16))).join('')
}

/** A page driven over the DevTools protocol directly: the side panel's. */
export class Raw {
  private next = 1
  private waiting = new Map<number, { ok: (v: any) => void; fail: (e: Error) => void }>()
  readonly problems: string[] = []
  /** the requests it intercepts (route): DevTools' URL patterns ("*" for any characters) */
  private routes: { glob: string; pattern: RegExp; handle: (r: RouteLike) => unknown }[] = []
  private constructor(private ws: WebSocket) {
    ws.onmessage = (ev) => {
      const m = JSON.parse(String(ev.data))
      if (m.method === 'Fetch.requestPaused') {
        this.paused(m.params)
        return
      }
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

  /** Clicks an element once it is enabled, as Playwright waits for: a request's buttons wait a
   * moment after it appears by itself (lib/click-guard.ts, #90). */
  async click(testid: string) {
    const el = `document.querySelector('[data-testid="${testid}"]')`
    await this.until(`${el} && !${el}.disabled && !${el}.closest('[aria-disabled="true"]')`, `${testid}, enabled`)
    return this.eval(`${el}.click()`, true)
  }

  async screenshot(file: string) {
    const { data } = await this.send('Page.captureScreenshot', { format: 'png' })
    writeFileSync(file, Buffer.from(data, 'base64'))
  }

  /** The page's requests to URLs that match `glob` ("*" for any characters) go to `handle`, as
   * Playwright's page.route does; the rest go out untouched. */
  async route(glob: string, handle: (r: RouteLike) => unknown) {
    const pattern = new RegExp(`^${glob.split('*').map((x) => x.replace(/[.+?^${}()|[\]\\/]/g, '\\$&')).join('.*')}$`)
    this.routes.push({ glob, pattern, handle })
    await this.send('Fetch.enable', { patterns: this.routes.map((r) => ({ urlPattern: r.glob, requestStage: 'Request' })) })
  }

  private paused(p: { requestId: string; request: { url: string; method: string; postData?: string } }) {
    const r = this.routes.find((x) => x.pattern.test(p.request.url))
    if (!r) {
      this.send('Fetch.continueRequest', { requestId: p.requestId }).catch(() => {})
      return
    }
    r.handle({
      request: () => ({ method: () => p.request.method, url: () => p.request.url, postData: () => p.request.postData ?? null }),
      fulfill: async (o) => {
        await this.send('Fetch.fulfillRequest', {
          requestId: p.requestId,
          responseCode: o.status,
          responseHeaders: Object.entries(o.headers ?? {}).map(([name, value]) => ({ name, value })),
          body: Buffer.from(o.body ?? '').toString('base64'),
        })
      },
    })
  }

  close() {
    this.ws.close()
  }
}

