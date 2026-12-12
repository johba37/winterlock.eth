// The board's bar while a board is connected (the board as an AdminOwner's admin device), and the
// virtual board's screen and buttons.

import { useEffect, useRef, useState } from 'preact/hooks'
import { type LinkState, link, useLink } from '../board/link'
import { BOTH, LEFT, RIGHT } from '../board/runner'
import type { Screen as OledScreen, VirtualTransport } from '../board/virtual'

// --- the virtual board: its screen and buttons ---

const AMBER = [255, 196, 64]
const ICE = [176, 226, 255]

/** The 128x64 frame (one bit a pixel, row-major), drawn as the two-colour OLED modules show it:
 * the top 16 rows yellow, the rest blue-white. */
function Oled(props: { screen: OledScreen | null }) {
  const ref = useRef<HTMLCanvasElement>(null)
  useEffect(() => {
    const c = ref.current
    const g = c?.getContext('2d')
    if (!c || !g) return
    const img = g.createImageData(128, 64)
    const px = props.screen?.pixels
    for (let y = 0; y < 64; y++) {
      for (let x = 0; x < 128; x++) {
        const on = px ? (px[y * 16 + (x >> 3)] & (0x80 >> (x & 7))) !== 0 : false
        const i = 4 * (y * 128 + x)
        const col = y < 16 ? AMBER : ICE
        img.data[i] = on ? col[0] : 6
        img.data[i + 1] = on ? col[1] : 8
        img.data[i + 2] = on ? col[2] : 10
        img.data[i + 3] = 255
      }
    }
    g.putImageData(img, 0, 0)
  }, [props.screen])
  return (
    <canvas
      ref={ref}
      class="oled"
      width={128}
      height={64}
      role="img"
      aria-label={props.screen?.text.replace(/\n/g, ' / ') ?? 'the board’s screen, off'}
      data-testid="oled"
      data-text={props.screen?.text ?? ''}
      data-seq={props.screen?.seq ?? 0}
    />
  )
}

function typing(e: KeyboardEvent): boolean {
  const t = e.target as HTMLElement | null
  return !!t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable)
}

function VirtualBoardPanel(props: { t: VirtualTransport }) {
  const [screen, setScreen] = useState<OledScreen | null>(props.t.screen)
  const [busy, setBusy] = useState(false)
  useEffect(() => props.t.onScreen(setScreen), [props.t])
  useEffect(() => {
    const on = (e: KeyboardEvent) => {
      if (typing(e) || e.altKey || e.ctrlKey || e.metaKey) return
      const ev = e.key === 'ArrowLeft' ? LEFT : e.key === 'ArrowRight' ? RIGHT : e.key === 'ArrowDown' || e.key === 'b' ? BOTH : 0
      if (!ev) return
      e.preventDefault()
      props.t.button(ev as 1 | 2 | 3)
    }
    addEventListener('keydown', on)
    return () => removeEventListener('keydown', on)
  }, [props.t])
  return (
    <div class="vboard" data-testid="virtual-board">
      <p class="vboard-label">
        <strong>Development board.</strong> Its keys live in this browser.
      </p>
      <Oled screen={screen} />
      <div class="vboard-buttons">
        <button type="button" class="btn btn--secondary" data-testid="vb-left" onClick={() => props.t.button(LEFT)} title="Left (←): back, no">
          ◀ Left
        </button>
        <button type="button" class="btn btn--secondary" data-testid="vb-both" onClick={() => props.t.button(BOTH)} title="Both held (↓ or B): confirm">
          Both
        </button>
        <button type="button" class="btn btn--secondary" data-testid="vb-right" onClick={() => props.t.button(RIGHT)} title="Right (→): next, yes">
          Right ▶
        </button>
      </div>
      <p class="t-muted t-small">
        Keys: ← and → for the buttons, ↓ or B for both held.{' '}
        <button
          type="button"
          class="btn btn--quiet"
          data-testid="vb-restart"
          disabled={busy}
          onClick={async () => {
            setBusy(true)
            try {
              await props.t.restart()
            } finally {
              setBusy(false)
            }
          }}
        >
          Restart it
        </button>
      </p>
    </div>
  )
}

// --- the board's bar ---

export function linkLine(s: LinkState): { text: string; tone: 'ok' | 'warn' | 'plain' } {
  if (s.phase === 'none') return { text: 'No board connected.', tone: 'warn' }
  if (s.phase === 'connecting') return { text: 'Connecting to the board…', tone: 'plain' }
  if (s.phase === 'disconnected') return { text: `The board is disconnected: ${s.why}`, tone: 'warn' }
  const st = s.status
  if (!st) return { text: `${s.label}: connected.`, tone: 'plain' }
  if (st.state === 'locked') return { text: 'The board is locked: enter your PIN on the board.', tone: 'warn' }
  if (st.state === 'blank') return { text: 'The board is blank: set it up or recover it.', tone: 'warn' }
  if (st.state === 'damaged') return { text: 'The board’s storage is damaged: erase it from its menu.', tone: 'warn' }
  return { text: `Board unlocked: ${s.label}.`, tone: 'ok' }
}

/** On every screen while a board is connected: the link, and the virtual board itself. */
export function BoardDock() {
  const s = useLink()
  const [open, setOpen] = useState(true)
  const vt = s.phase === 'connected' || s.phase === 'connecting' ? link.virtual : undefined
  const line = linkLine(s)
  return (
    <aside class={`dock ${vt ? 'with-board' : ''} ${open ? '' : 'closed'}`} data-testid="board-dock">
      <div class={`dock-bar ${line.tone}`}>
        <span data-testid="link-state" data-phase={s.phase} data-state={s.phase === 'connected' ? (s.status?.state ?? '') : ''}>
          {line.text}
        </span>
        {vt && (
          <button type="button" class="btn btn--quiet" onClick={() => setOpen(!open)}>
            {open ? 'Hide' : 'Show the board'}
          </button>
        )}
      </div>
      {vt && open && <VirtualBoardPanel t={vt} />}
    </aside>
  )
}
