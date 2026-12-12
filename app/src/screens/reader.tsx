// Reading what the admin phone shows: its setup code (one QR code) or its animated answer (many),
// by the camera, from a photo or a video of its screen, or as pasted text. The QR reader is the
// admin crate's (rqrr, lib/admin.ts). Ported from the admin app's test page (android/testtool/www).
//
// A video's frames are scanned as it plays; the phone shows each part for a quarter of a second,
// several frames, and if scanning is slow the video plays slower, so each part gets about two scans.
// Firefox on Android gives a page blank frames of a video (and of a camera); the note says so.

import { useEffect, useRef, useState } from 'preact/hooks'
import { adminWasm } from '../lib/admin'
import { allowCameraInWindow, inPanel } from '../lib/extension'

interface Seen {
  frames: number
  blank: number
  coded: number
}

function seenText(s: Seen) {
  return `${s.frames} frames read, ${s.coded} with a QR code${s.blank ? `, ${s.blank} blank` : ''}`
}

/** `onText` takes each code's text and says whether it has all it needs; it throws for a code it
 * refuses (the reader then shows why and goes on). `progress` is the caller's own line. `paste`
 * words the paste box for text other than the admin phone's (open: shown at once), and empties it
 * once it is read. */
export function CodeReader(props: { what: string; onText: (text: string) => boolean; progress?: string; testid?: string; paste?: { label: string; placeholder: string; open?: boolean } }) {
  const video = useRef<HTMLVideoElement>(null)
  const files = useRef<HTMLInputElement>(null)
  const [mode, setMode] = useState<'none' | 'camera' | 'file'>('none')
  const [note, setNote] = useState<string | null>(null)
  const [refused, setRefused] = useState<string | null>(null)
  const [pasted, setPasted] = useState('')
  const [needWindow, setNeedWindow] = useState(false)
  const live = useRef<{ stream?: MediaStream; timer?: number; url?: string; seen: Seen }>({ seen: { frames: 0, blank: 0, coded: 0 } })
  const canvas = useRef<HTMLCanvasElement | null>(null)

  useEffect(() => () => stop(), [])

  function take(text: string): boolean {
    try {
      const done = props.onText(text)
      setRefused(null)
      return done
    } catch (e) {
      setRefused((e as Error).message)
      return false
    }
  }

  /** One picture through the reader, at most `max` pixels a side; true once `onText` has all it needs. */
  function scanPicture(scan: (g: Uint8Array, w: number, h: number) => string[], source: CanvasImageSource, w: number, h: number, max: number): boolean {
    const c = (canvas.current ??= document.createElement('canvas'))
    const g = c.getContext('2d', { willReadFrequently: true })!
    const s = Math.min(1, max / Math.max(w, h))
    c.width = Math.max(1, Math.round(w * s))
    c.height = Math.max(1, Math.round(h * s))
    g.drawImage(source, 0, 0, c.width, c.height)
    const rgba = g.getImageData(0, 0, c.width, c.height).data
    const grey = new Uint8Array(c.width * c.height)
    let lo = 255
    let hi = 0
    for (let i = 0, j = 0; j < grey.length; i += 4, j++) {
      const v = (rgba[i] * 77 + rgba[i + 1] * 150 + rgba[i + 2] * 29) >> 8
      grey[j] = v
      if (v < lo) lo = v
      if (v > hi) hi = v
    }
    const seen = live.current.seen
    seen.frames++
    if (hi - lo < 24) seen.blank++
    const texts = scan(grey, c.width, c.height)
    if (texts.length) seen.coded++
    for (const t of texts) if (take(t)) return true
    return false
  }

  function stop() {
    const l = live.current
    clearTimeout(l.timer)
    for (const t of l.stream?.getTracks() ?? []) t.stop()
    l.stream = undefined
    if (l.url) URL.revokeObjectURL(l.url)
    l.url = undefined
    const v = video.current
    if (v) {
      v.onended = null
      v.onerror = null
      v.pause()
      v.removeAttribute('src')
      v.srcObject = null
      v.load()
    }
    setMode('none')
  }

  async function camera() {
    stop()
    setNote('Starting the camera…')
    setNeedWindow(false)
    live.current.seen = { frames: 0, blank: 0, coded: 0 }
    const { scan } = await adminWasm()
    let stream: MediaStream
    try {
      stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment', width: { ideal: 1280 } }, audio: false })
    } catch (e) {
      // a side panel shows no permission prompt: a window of the extension's asks once for the origin
      if ((e as Error).name === 'NotAllowedError' && (await inPanel())) {
        setNeedWindow(true)
        setNote('The browser asks for the camera in a window of the extension’s: allow it there, then use the camera again.')
      } else setNote(`No camera: ${(e as Error).message}. Open a photo or video of the phone’s screen, or paste the text.`)
      return
    }
    live.current.stream = stream
    setMode('camera')
    const v = video.current!
    v.srcObject = stream
    await v.play()
    setNote(`Hold the phone’s screen in front of the camera: ${props.what}.`)
    const tick = () => {
      if (!live.current.stream) return
      if (v.videoWidth && scanPicture(scan, v, v.videoWidth, v.videoHeight, 800)) {
        stop()
        setNote(null)
        return
      }
      live.current.timer = window.setTimeout(tick, 50)
    }
    tick()
  }

  async function file(f: File) {
    stop()
    live.current.seen = { frames: 0, blank: 0, coded: 0 }
    const { scan } = await adminWasm()
    const seen = live.current.seen
    if (f.type.startsWith('image/')) {
      try {
        const img = await createImageBitmap(f)
        if (scanPicture(scan, img, img.width, img.height, 1600)) return setNote(null)
        setNote(seen.blank ? `${f.name} came out blank: this browser can’t read it.` : `No code read in ${f.name}.`)
      } catch (e) {
        setNote(`This browser can’t open ${f.name}: ${(e as Error).message}`)
      }
      return
    }
    const url = URL.createObjectURL(f)
    live.current.url = url
    setMode('file')
    const v = video.current!
    v.src = url
    setNote(`Reading ${f.name}…`)
    let ms = 0
    const current = () => live.current.url === url
    const one = () => {
      if (!current()) return false
      const t = performance.now()
      if (scanPicture(scan, v, v.videoWidth, v.videoHeight, 1280)) {
        stop()
        setNote(null)
        return false
      }
      ms = ms ? 0.8 * ms + 0.2 * (performance.now() - t) : performance.now() - t
      if (seen.frames % 15 === 0) setNote(`Reading ${f.name}: ${seenText(seen)}`)
      const rate = Math.max(0.1, Math.min(1, 100 / ms))
      if (Math.abs(rate - v.playbackRate) > 0.1 * v.playbackRate) v.playbackRate = rate
      return true
    }
    v.onended = () => {
      if (!current()) return
      stop()
      setNote(
        seen.frames && seen.blank > 0.9 * seen.frames
          ? `This browser gave the page blank frames: it plays the video but doesn’t let the page read it (${seenText(seen)}). Chrome reads it.`
          : `The video ended before every part was in: ${seenText(seen)}. ` + (seen.coded ? 'Film the code for longer.' : 'No QR code was found: film the screen from closer, without glare.'),
      )
    }
    v.onerror = () => {
      if (!current()) return
      stop()
      setNote(`This browser can’t play ${f.name}: ${v.error?.message || 'it can’t decode it'}`)
    }
    if ('requestVideoFrameCallback' in v) {
      const onFrame = () => {
        if (one()) v.requestVideoFrameCallback(onFrame)
      }
      v.requestVideoFrameCallback(onFrame)
    } else {
      const tick = () => {
        if (one()) live.current.timer = window.setTimeout(tick, 20)
      }
      live.current.timer = window.setTimeout(tick, 20)
    }
    // a stop interrupts this play() (an AbortError): only a format it can't play counts
    ;(v as HTMLVideoElement).play().catch((e) => e.name === 'NotSupportedError' && current() && (stop(), setNote(`This browser can’t play ${f.name}: ${e.message}`)))
  }

  function paste() {
    const lines = pasted
      .split(/\s+/)
      .map((l) => l.trim())
      .filter(Boolean)
    if (!lines.length) return
    for (const l of lines) {
      if (take(l)) {
        if (props.paste) setPasted('')
        break
      }
    }
  }

  return (
    <div class="reader" data-testid={props.testid ?? 'reader'}>
      <div class="actions row">
        <button class="btn btn--primary" type="button" data-testid="reader-camera" onClick={camera}>
          Use the camera
        </button>
        <button type="button" class="btn btn--secondary" data-testid="reader-file" onClick={() => files.current?.click()}>
          Open a photo or video
        </button>
        {mode !== 'none' && (
          <button type="button" class="btn btn--secondary" onClick={stop}>
            Stop
          </button>
        )}
      </div>
      <input class="input"
        ref={files}
        type="file"
        accept="video/*,image/*"
        hidden
        onChange={(e) => {
          const f = (e.target as HTMLInputElement).files?.[0]
          ;(e.target as HTMLInputElement).value = ''
          if (f) file(f)
        }}
      />
      {needWindow && (
        <div class="actions">
          <button class="btn btn--primary" type="button" data-testid="reader-allow-camera" onClick={() => allowCameraInWindow().then(camera, (e) => setNote((e as Error).message))}>
            Allow the camera
          </button>
        </div>
      )}
      <video ref={video} class="reader-video" muted playsInline hidden={mode === 'none'} />
      {props.progress && (
        <p data-testid="reader-progress" role="status">
          {props.progress}
        </p>
      )}
      {note && <p class="t-muted t-small">{note}</p>}
      {refused && (
        <p class="error" role="alert" data-testid="reader-refused">
          {refused}
        </p>
      )}
      <details open={props.paste?.open}>
        <summary class="t-small">{props.paste?.label ?? 'Paste the text instead'}</summary>
        <textarea class="input" data-testid="reader-paste" rows={4} value={pasted} onInput={(e) => setPasted((e.target as HTMLTextAreaElement).value)} placeholder={props.paste?.placeholder ?? 'UR:WINTERLOCK-…'} />
        <div class="actions row">
          <button type="button" class="btn btn--secondary" data-testid="reader-paste-read" onClick={paste}>
            Read the text
          </button>
        </div>
      </details>
    </div>
  )
}
