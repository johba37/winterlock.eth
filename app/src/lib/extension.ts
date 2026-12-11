// The app as a browser extension (extension/): every page of the extension is a chrome-extension://
// page (moz-extension:// in Firefox) of one origin, the side panel (Firefox's sidebar) one of them.
// Only the extension's pages see the extension's APIs; in the web app these all answer "no".
//
// Chrome shows no port chooser for a side panel: requestPort there fails at once with NotFoundError
// ("No port selected by the user"), even on the member's own click (Chrome for Testing 159,
// 2026-12-07; e2e/extension.spec.ts). Web Serial's permissions belong to the origin, so the panel
// opens a small window of the extension's (CHOOSE_ROUTE), whose page asks the browser for the port
// and tells the panel which one the member chose; the panel then finds that port among those the
// extension may use, and opens it itself. A normal window: in a popup-type one the chooser failed
// the same way (on a virtual display without a window manager; a tab or a normal window showed it).

/** The window's route: the page shows only the chooser's button (main.tsx), not the app. */
export const CHOOSE_ROUTE = '/choose-port'
/** The window's message to the panel: the chosen port's USB IDs. */
export const PORT_CHOSEN = 'winterlock:port-chosen'

export type PortChosen = { type: typeof PORT_CHOSEN; info: SerialPortInfo }

/** The protocols of an extension's pages: Chromium's and Firefox's. */
const EXTENSION_PROTOCOLS = ['chrome-extension:', 'moz-extension:']

/** Whether this page is one of the extension's. */
export const inExtension = () => typeof location !== 'undefined' && EXTENSION_PROTOCOLS.includes(location.protocol)

/** The extension's APIs, in its pages only (their types aren't a dependency): Firefox's `browser`,
 * whose calls answer with promises, or Chromium's `chrome`, whose calls do too in Manifest V3. */
export function ext(): any {
  if (!inExtension()) return undefined
  const g = globalThis as any
  return g.browser?.runtime ? g.browser : g.chrome
}

/** In the extension, outside a tab: the side panel (or a popup), where no chooser shows. */
export async function inPanel(): Promise<boolean> {
  const c = ext()
  if (!c?.tabs?.getCurrent) return false
  return !(await c.tabs.getCurrent())
}

/**
 * Opens the extension's chooser window and waits for the port the member chose there; fails with
 * `notChosen` when the member closes the window without choosing one.
 */
export function chooseInWindow(all: boolean, notChosen: string): Promise<SerialPortInfo> {
  const c = ext()
  return new Promise((ok, fail) => {
    let win: number | undefined
    const end = (f: () => void) => {
      c.runtime.onMessage.removeListener(onMessage)
      c.windows.onRemoved.removeListener(onRemoved)
      f()
    }
    const onMessage = (m: PortChosen, _from: unknown, reply: (r: unknown) => void) => {
      if (m?.type !== PORT_CHOSEN) return
      reply(true)
      end(() => ok(m.info))
    }
    const onRemoved = (id: number) => {
      if (id === win) end(() => fail(new Error(notChosen)))
    }
    c.runtime.onMessage.addListener(onMessage)
    c.windows.onRemoved.addListener(onRemoved)
    c.windows
      .create({ url: c.runtime.getURL(`index.html#${CHOOSE_ROUTE}${all ? '?all=1' : ''}`), type: 'normal', width: 560, height: 640, focused: true })
      .then(
        (w: { id: number }) => (win = w.id),
        (e: Error) => end(() => fail(e)),
      )
  })
}

/** The chooser window closes itself (window.close() may be refused to a page it didn't open). */
export async function closeThisWindow(): Promise<void> {
  const c = ext()
  const w = await c.windows.getCurrent()
  await c.windows.remove(w.id)
}

/** In the chooser window: tells the panel which port the member chose. */
export async function tellPanel(info: SerialPortInfo): Promise<void> {
  await ext().runtime.sendMessage({ type: PORT_CHOSEN, info } satisfies PortChosen)
}

/** The camera window's route: a side panel shows no permission prompt, so this page asks once. */
export const CAMERA_ROUTE = '/allow-camera'
/** The camera window's message to the panel: the extension may use the camera now. */
export const CAMERA_ALLOWED = 'winterlock:camera-allowed'

/** Opens the extension's camera window and waits until the member allowed the camera there; fails
 * when the window closes first. Camera permission belongs to the origin, so the panel then has it. */
export function allowCameraInWindow(): Promise<void> {
  const c = ext()
  return new Promise((ok, fail) => {
    let win: number | undefined
    const end = (f: () => void) => {
      c.runtime.onMessage.removeListener(onMessage)
      c.windows.onRemoved.removeListener(onRemoved)
      f()
    }
    const onMessage = (m: { type?: string }, _from: unknown, reply: (r: unknown) => void) => {
      if (m?.type !== CAMERA_ALLOWED) return
      reply(true)
      end(ok)
    }
    const onRemoved = (id: number) => {
      if (id === win) end(() => fail(new Error('The window closed before the camera was allowed.')))
    }
    c.runtime.onMessage.addListener(onMessage)
    c.windows.onRemoved.addListener(onRemoved)
    c.windows.create({ url: c.runtime.getURL(`index.html#${CAMERA_ROUTE}`), type: 'normal', width: 560, height: 520, focused: true }).then(
      (w: { id: number }) => (win = w.id),
      (e: Error) => end(() => fail(e)),
    )
  })
}

/** In the camera window: tells the panel the camera is allowed. */
export async function tellCameraAllowed(): Promise<void> {
  await ext().runtime.sendMessage({ type: CAMERA_ALLOWED })
}
