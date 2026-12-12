// The extension's chooser window (lib/extension.ts): the side panel opens it because the browser
// shows no port chooser there. Only this page, not the app: it asks for the port on the member's
// click, tells the panel which one, and closes.

import { useState } from 'preact/hooks'
import { chipName, requestPort } from '../board/serial'
import { closeThisWindow, tellPanel } from '../lib/extension'

export function ChoosePort() {
  const all = /[?&]all=1\b/.test(location.hash)
  const [err, setErr] = useState<string | null>(null)
  const [chosen, setChosen] = useState<string | null>(null)
  async function choose() {
    setErr(null)
    try {
      const port = await requestPort(all)
      const info = port.getInfo()
      await tellPanel(info)
      setChosen(chipName(info))
      await closeThisWindow()
    } catch (e) {
      setErr((e as Error).message)
    }
  }
  return (
    <main class="screen" data-testid="choose-port">
      <h1>Connect your board</h1>
      <p>The browser asks which serial port is your board’s. Choose it, then Connect: the side panel opens it, and this window closes.</p>
      <button class="btn btn--primary" type="button" data-testid="choose-port-button" onClick={choose}>
        Choose the board’s port
      </button>
      {chosen && <p class="t-muted t-small">{chosen}: the side panel connects to it.</p>}
      {err && (
        <p class="error" role="alert" data-testid="error">
          {err}
        </p>
      )}
    </main>
  )
}
