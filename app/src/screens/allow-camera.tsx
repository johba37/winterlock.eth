// The extension's camera window (lib/extension.ts): a side panel shows no permission prompt, so the
// panel opens this page, which asks for the camera on the member's click, tells the panel, and closes.

import { useState } from 'preact/hooks'
import { closeThisWindow, tellCameraAllowed } from '../lib/extension'

export function AllowCamera() {
  const [err, setErr] = useState<string | null>(null)
  async function allow() {
    setErr(null)
    try {
      const s = await navigator.mediaDevices.getUserMedia({ video: true, audio: false })
      for (const t of s.getTracks()) t.stop()
      await tellCameraAllowed()
      await closeThisWindow()
    } catch (e) {
      setErr((e as Error).message)
    }
  }
  return (
    <main class="screen" data-testid="allow-camera">
      <h1>Allow the camera</h1>
      <p>The side panel reads the admin phone’s QR codes with the camera. The browser asks here whether the extension may use it; this window closes after.</p>
      <button class="btn btn--primary" type="button" data-testid="allow-camera-button" onClick={allow}>
        Allow the camera
      </button>
      {err && (
        <p class="error" role="alert" data-testid="error">
          {err}
        </p>
      )}
    </main>
  )
}
