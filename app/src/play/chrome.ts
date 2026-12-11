// The extension's APIs as the side panel sees them, in a normal tab: enough for the app to run as
// the panel (lib/extension.ts's inExtension answers yes on the play server, vite.play.config.ts).
// storage.session keeps the unlocked key in this page's memory, as the extension does; a site's
// request comes in through runtime.onMessage, as content.js passes one on.

import { DAPP } from '../lib/dapp-ext'

type Listener = (...args: any[]) => unknown

function event() {
  const listeners = new Set<Listener>()
  return {
    listeners,
    addListener: (f: Listener) => void listeners.add(f),
    removeListener: (f: Listener) => void listeners.delete(f),
    hasListener: (f: Listener) => listeners.has(f),
  }
}

const onMessage = event()

/** Installs the stand-in `chrome`; the app's lib/extension.ts then takes this page for the panel. */
export function installPanel() {
  const session = new Map<string, unknown>()
  const onChanged = event()
  const changed = (changes: Record<string, { oldValue?: unknown; newValue?: unknown }>) =>
    queueMicrotask(() => {
      for (const f of onChanged.listeners) f(changes, 'session')
    })
  const keys = (k: string | string[] | null | undefined) => (k == null ? [...session.keys()] : Array.isArray(k) ? k : [k])
  const chrome = {
    runtime: { id: 'winterlock-play', onMessage, sendMessage: async () => undefined, getURL: (p: string) => new URL(p, location.href).href },
    storage: {
      session: {
        get: async (k?: string | string[]) => Object.fromEntries(keys(k).filter((x) => session.has(x)).map((x) => [x, session.get(x)])),
        set: async (o: Record<string, unknown>) => {
          const c = Object.fromEntries(Object.entries(o).map(([k, v]) => [k, { oldValue: session.get(k), newValue: v }]))
          for (const [k, v] of Object.entries(o)) session.set(k, v)
          changed(c)
        },
        remove: async (k: string | string[]) => {
          const c = Object.fromEntries(keys(k).map((x) => [x, { oldValue: session.get(x) }]))
          for (const x of keys(k)) session.delete(x)
          changed(c)
        },
      },
      onChanged,
    },
    alarms: { create: async () => undefined, clear: async () => true },
    // undefined: this page is in no tab, so it is the side panel (lib/extension.ts, inPanel)
    tabs: { getCurrent: async () => undefined, query: async () => [], sendMessage: async () => undefined, onRemoved: event(), onUpdated: event() },
    windows: {
      getCurrent: async () => ({ id: 1 }),
      create: async () => {
        throw new Error('The play page opens no windows.')
      },
      remove: async () => undefined,
      onRemoved: event(),
    },
  }
  // an assignment: Chrome's own window.chrome is writable but may not be configurable
  Object.assign(globalThis, { chrome, __WINTERLOCK_PLAY_PANEL__: true })
}

/** A page of `origin` in this window's tab 7 asks the panel, as content.js passes it on. Waits
 * until the panel listens (lib/dapp-ext.ts, startDapps); resolves with the panel's answer. */
export async function siteAsks(origin: string, method: string, params: unknown[] = []): Promise<unknown> {
  for (let i = 0; !onMessage.listeners.size; i++) {
    if (i > 200) throw new Error('the panel never listened for sites')
    await new Promise((r) => setTimeout(r, 50))
  }
  const sender = { tab: { id: 7, windowId: 1 }, frameId: 0, origin, url: `${origin}/` }
  return new Promise((resolve) => {
    for (const f of onMessage.listeners) f({ type: DAPP, method, params }, sender, resolve)
  })
}
