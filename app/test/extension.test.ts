// The extension's side panel takes the port the extension's chooser window asked for
// (lib/extension.ts, board/serial.ts): a fake `chrome` and Web Serial, in Node.

import { afterEach, describe, expect, it } from 'vitest'
import { NOT_LISTED, choosePort } from '../src/board/serial'
import { PORT_CHOSEN, inPanel } from '../src/lib/extension'

type Listener = (...a: any[]) => unknown
const CP2102 = { usbVendorId: 0x10c4, usbProductId: 0xea60 }

function port(info: object) {
  return { getInfo: () => info } as unknown as SerialPort
}

/** The extension around a page: in a tab or not, a window that the test answers for. */
function fakeExtension(opts: { inTab: boolean; ports: SerialPort[]; then: (w: { send: (m: unknown) => unknown; remove: () => void; url: string }) => void }) {
  const messages: Listener[] = []
  const removed: Listener[] = []
  const created: unknown[] = []
  const chrome = {
    runtime: {
      getURL: (p: string) => `chrome-extension://test/${p}`,
      onMessage: { addListener: (f: Listener) => messages.push(f), removeListener: (f: Listener) => messages.splice(messages.indexOf(f), 1) },
    },
    tabs: { getCurrent: async () => (opts.inTab ? { id: 1 } : undefined) },
    windows: {
      onRemoved: { addListener: (f: Listener) => removed.push(f), removeListener: (f: Listener) => removed.splice(removed.indexOf(f), 1) },
      create: async (o: { url: string }) => {
        created.push(o)
        setTimeout(() =>
          opts.then({
            url: o.url,
            send: (m) => {
              let r: unknown
              for (const f of [...messages]) f(m, {}, (x: unknown) => (r = x))
              return r
            },
            remove: () => {
              for (const f of [...removed]) f(7)
            },
          }),
        )
        return { id: 7 }
      },
    },
  }
  ;(globalThis as any).chrome = chrome
  ;(globalThis as any).location = { protocol: 'chrome-extension:', hash: '' }
  Object.defineProperty(globalThis, 'navigator', { value: { serial: { getPorts: async () => opts.ports } }, configurable: true })
  return { created, listeners: () => messages.length + removed.length }
}

afterEach(() => {
  delete (globalThis as any).chrome
  delete (globalThis as any).location
})

describe('the extension’s side panel and its chooser window', () => {
  it('is the web app outside the extension', async () => {
    expect(await inPanel()).toBe(false)
  })

  it('takes the port the window chose: the one allowed just now, of two with the same chip', async () => {
    const old = port(CP2102)
    const fresh = port(CP2102)
    const ports = [old]
    const x = fakeExtension({
      inTab: false,
      ports,
      then: (w) => {
        expect(w.url).toBe('chrome-extension://test/index.html#/choose-port?all=1')
        ports.push(fresh)
        expect(w.send({ type: PORT_CHOSEN, info: CP2102 })).toBe(true)
        w.remove()
      },
    })
    expect(await inPanel()).toBe(true)
    expect(await choosePort(true)).toBe(fresh)
    expect(x.created).toHaveLength(1)
    expect(x.listeners()).toBe(0)
  })

  it('says no port was chosen when the window closes without one; other messages pass by', async () => {
    const x = fakeExtension({
      inTab: false,
      ports: [],
      then: (w) => {
        expect(w.send({ type: 'something else' })).toBeUndefined()
        w.remove()
      },
    })
    await expect(choosePort()).rejects.toThrow(NOT_LISTED)
    expect(x.listeners()).toBe(0)
  })

  it('refuses a port the extension may not use', async () => {
    fakeExtension({ inTab: false, ports: [], then: (w) => w.send({ type: PORT_CHOSEN, info: CP2102 }) })
    await expect(choosePort()).rejects.toThrow('isn’t among this extension’s ports')
  })

  it('asks in the page itself in a tab of the extension', async () => {
    let asked = 0
    const x = fakeExtension({ inTab: true, ports: [], then: () => {} })
    ;(navigator as any).serial.requestPort = async () => (asked++, port(CP2102))
    await choosePort()
    expect(asked).toBe(1)
    expect(x.created).toHaveLength(0)
  })
})
