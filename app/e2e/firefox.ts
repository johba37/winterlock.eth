// Firefox with the extension: Playwright's Firefox, started with its remote debugging server, and the
// extension loaded as a temporary add-on over that server's protocol (Firefox's Remote Debugging
// Protocol, as web-ext does it): Playwright itself loads no extension into Firefox. The add-on's
// pages get a fixed address (extensions.webextensions.uuids), so a test opens them in a tab.

import { createServer, connect } from 'node:net'
import { type Browser, firefox } from '@playwright/test'

/** The add-on's ID (scripts/manifests.mjs, GECKO) and the address its pages get here. */
export const FIREFOX_ID = 'winterlock@citizentech.de'
export const FIREFOX_UUID = '6f1f2a7e-3c4b-4d5e-8f90-1a2b3c4d5e6f'
export const FIREFOX_BASE = `moz-extension://${FIREFOX_UUID}`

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

/** One request to the debugging server's actor `to`, and its answer (packets are `length:json`). */
class Rdp {
  private buf = Buffer.alloc(0)
  private waiting: ((m: any) => void)[] = []
  private constructor(private sock: ReturnType<typeof connect>) {
    sock.on('data', (d) => {
      this.buf = Buffer.concat([this.buf, d])
      for (;;) {
        const colon = this.buf.indexOf(':')
        if (colon < 0) return
        const len = Number(this.buf.subarray(0, colon).toString())
        if (this.buf.length < colon + 1 + len) return
        const m = JSON.parse(this.buf.subarray(colon + 1, colon + 1 + len).toString())
        this.buf = this.buf.subarray(colon + 1 + len)
        this.waiting.shift()?.(m)
      }
    })
  }

  static async open(port: number): Promise<Rdp> {
    for (let i = 0; ; i++) {
      try {
        const sock = await new Promise<ReturnType<typeof connect>>((ok, fail) => {
          const s = connect(port, '127.0.0.1', () => ok(s))
          s.on('error', fail)
        })
        const r = new Rdp(sock)
        await r.next() // the server's greeting
        return r
      } catch (e) {
        if (i > 100) throw e
        await new Promise((r) => setTimeout(r, 100))
      }
    }
  }

  private next(): Promise<any> {
    return new Promise((ok) => this.waiting.push(ok))
  }

  async request(to: string, type: string, body: Record<string, unknown> = {}): Promise<any> {
    const json = Buffer.from(JSON.stringify({ to, type, ...body }))
    const answer = this.next()
    this.sock.write(Buffer.concat([Buffer.from(`${json.length}:`), json]))
    const m = await answer
    if (m.error) throw new Error(`${type}: ${m.error} ${m.message ?? ''}`)
    return m
  }

  close() {
    this.sock.end()
  }
}

/** Playwright's Firefox with the extension in `dir` loaded as a temporary add-on. */
export async function firefoxWithExtension(dir: string): Promise<Browser> {
  const port = await freePort()
  const browser = await firefox.launch({
    args: ['-start-debugger-server', String(port)],
    firefoxUserPrefs: {
      'devtools.debugger.remote-enabled': true,
      'devtools.chrome.enabled': true,
      'devtools.debugger.prompt-connection': false,
      'extensions.webextensions.uuids': JSON.stringify({ [FIREFOX_ID]: FIREFOX_UUID }),
    },
  })
  const rdp = await Rdp.open(port)
  try {
    const root = await rdp.request('root', 'getRoot')
    const { addon } = await rdp.request(root.addonsActor, 'installTemporaryAddon', { addonPath: dir, openDevTools: false })
    if (addon?.id !== FIREFOX_ID) throw new Error(`Firefox loaded ${addon?.id}, not ${FIREFOX_ID}`)
  } finally {
    rdp.close()
  }
  return browser
}
