// Small shared pieces of the screens.

import { type ComponentChildren, createContext } from 'preact'
import { useContext, useEffect, useRef, useState } from 'preact/hooks'
import qrcode from 'qrcode-generator'
import { short } from './lib/chain'
import icons from '../../design/icons.svg'

export function go(path: string) {
  location.hash = path
}

/** What the app puts under each screen's title: the Safe switcher once the browser has an owner. */
export const HeaderExtra = createContext<ComponentChildren>(null)

/** The sprite of the design system's icons (design/icons.svg): `<use href={icon('state-yes')}>`. */
export const icon = (id: string) => `${icons}#${id}`

/** A state's glyph from the sprite, beside its word (design/README.md, "Icons"). */
export function Glyph(props: { id: 'state-yes' | 'state-part' | 'state-no' | 'state-unknown' }) {
  return (
    <svg class="state-mark__glyph" aria-hidden="true" focusable="false">
      <use href={icon(props.id)} />
    </svg>
  )
}

/** The chevron at the end of a row that opens, and the back control's (as on the E-1 screens). */
export function Chevron(props: { back?: boolean; class?: string }) {
  return (
    <svg class={props.class ?? 'list-row__chevron'} viewBox="0 0 16 16" aria-hidden="true" focusable="false">
      <path
        fill="currentColor"
        d={
          props.back
            ? 'M10.3 2.5a.75.75 0 0 1 0 1.06L5.86 8l4.44 4.44a.75.75 0 1 1-1.06 1.06l-5-5a.75.75 0 0 1 0-1.06l5-5a.75.75 0 0 1 1.06 0Z'
            : 'M5.7 2.5a.75.75 0 0 1 1.06 0l5 5a.75.75 0 0 1 0 1.06l-5 5a.75.75 0 1 1-1.06-1.06L10.14 8 5.7 3.56a.75.75 0 0 1 0-1.06Z'
        }
      />
    </svg>
  )
}

/** A screen: the sticky screen bar (the mark or a back control, the title) with the switcher
 * under it, then the body. `switcher`: the switcher takes the title's place in the bar, as on the
 * home; the title is still there for screen readers. */
export function Screen(props: { title: string; back?: string; children: ComponentChildren; testid?: string; switcher?: boolean }) {
  const extra = useContext(HeaderExtra)
  const inBar = !!props.switcher && !!extra
  return (
    <main class="screen" data-testid={props.testid}>
      <div class="screen-bar screen-bar--sticky">
        <header class="screen-bar__row">
          {props.back !== undefined ? (
            <a class="screen-bar__back" href={`#${props.back}`} aria-label="Back">
              <Chevron back class="screen-bar__icon" />
            </a>
          ) : (
            <Mark />
          )}
          {inBar ? (
            <>
              <h1 class="sr-only">{props.title}</h1>
              {extra}
            </>
          ) : (
            <div class="screen-bar__heading">
              <h1 class="screen-bar__title">{props.title}</h1>
            </div>
          )}
        </header>
        {!inBar && extra}
      </div>
      <div class="body">{props.children}</div>
    </main>
  )
}

/** The # mark (design/components.css, "The # mark"): two bars and the slanted strokes, one cell of light. */
export function Mark() {
  return (
    <svg class="screen-bar__mark" viewBox="0 0 32 32" aria-hidden="true" focusable="false">
      <path class="mark__ink" d="M1 8.5H31V12.5H1ZM1 19.5H31V23.5H1ZM11.82 2H16.02L14.3 7.2H10.1ZM7.93 13.8H12.13L10.67 18.2H6.47ZM4.3 24.8H8.5L6.78 30H2.58ZM21.22 2H25.42L23.7 7.2H19.5ZM13.7 24.8H17.9L16.18 30H11.98Z" />
      <path class="mark__light" d="M17.33 13.8H21.53L20.07 18.2H15.87Z" />
    </svg>
  )
}

/** A section of a screen: ruled above, a heading at the panel's size. A caution is a pending note,
 * a failure or a security warning a danger note, a success a protected one. */
export function Panel(props: { title?: string; children: ComponentChildren; tone?: 'warn' | 'danger' | 'ok' | 'plain'; testid?: string }) {
  const note = { warn: ' note note--pending', danger: ' note note--danger', ok: ' note note--protected', plain: '' }[props.tone ?? 'plain']
  return (
    <section class={`panel${note}`} data-testid={props.testid}>
      {props.title && <h2 class="panel__title">{props.title}</h2>}
      {props.children}
    </section>
  )
}

/** Copies `text`; true for 1.6 s after it worked (the button's done state). */
export function useCopy(text: string): [boolean, () => Promise<void>] {
  const [done, setDone] = useState(false)
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text)
      setDone(true)
      setTimeout(() => setDone(false), 1600)
    } catch {
      /* no clipboard: the text is selectable */
    }
  }
  return [done, copy]
}

/** A Copy button with its done state, said in a polite live region. */
export function CopyButton(props: { text: string; testid?: string; label?: string }) {
  const [done, copy] = useCopy(props.text)
  return (
    <>
      <button type="button" class={`btn btn--secondary addr__copy${done ? 'is-done' : ''}`} data-testid={props.testid} onClick={copy}>
        <span class="btn__labels">
          <span data-s="rest">{props.label ?? 'Copy'}</span>
          <span data-s="done">Copied</span>
        </span>
      </button>
      <span class="sr-only" aria-live="polite">
        {done ? 'Copied' : ''}
      </span>
    </>
  )
}

/** An address in DM Mono, its first and last characters stressed, with a Copy button. */
export function Addr(props: { value: string; label?: string; testid?: string; full?: boolean }) {
  const v = props.value
  return (
    <div class="addr">
      {props.label && <span class="addr__label">{props.label}</span>}
      <div class="addr__row">
        <span class="addr__value" data-testid={props.testid} data-value={v}>
          {props.full ? (
            <>
              <span class="addr__head">{v.slice(0, 6)}</span>
              <span class="addr__mid">{v.slice(6, -4)}</span>
              <span class="addr__tail">{v.slice(-4)}</span>
            </>
          ) : (
            <>
              <span class="addr__head">{v.slice(0, 8)}</span>
              <span class="addr__mid">…</span>
              <span class="addr__tail">{v.slice(-6)}</span>
            </>
          )}
        </span>
        <CopyButton text={v} />
      </div>
    </div>
  )
}

/** A QR code on the QR frame's white stage, in the frame's ink. */
export function Qr(props: { text: string; label?: string; children?: ComponentChildren }) {
  const q = qrcode(0, 'M')
  q.addData(props.text)
  q.make()
  const n = q.getModuleCount()
  const cells: string[] = []
  for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) if (q.isDark(r, c)) cells.push(`M${c + 4} ${r + 4}h1v1h-1z`)
  return (
    <div class="qr-frame">
      <div class="qr-frame__inner">
        <div class="qr-frame__stage">
          <svg class="qr-frame__svg" viewBox={`0 0 ${n + 8} ${n + 8}`} role="img" aria-label={props.label ?? props.text} shape-rendering="crispEdges">
            <path d={cells.join('')} />
          </svg>
        </div>
        {props.children && <div class="qr-frame__aside">{props.children}</div>}
      </div>
    </div>
  )
}

export interface StepState {
  label: string
  done?: number
  total?: number
}

/** Signer bands while something works (V-36), or filling as it goes (V-39), with its words. */
export function Progress(props: { step: StepState | null; started?: number; onCancel?: () => void }) {
  const [, tick] = useState(0)
  useEffect(() => {
    const t = setInterval(() => tick((x) => x + 1), 500)
    return () => clearInterval(t)
  }, [])
  if (!props.step) return null
  const { label, done, total } = props.step
  const pct = total ? Math.round((100 * (done ?? 0)) / total) : undefined
  const secs = props.started ? Math.floor((Date.now() - props.started) / 1000) : undefined
  const lit = pct === undefined ? 0 : Math.round((pct / 100) * BANDS)
  return (
    <div class="progress" role="status" aria-live="polite" data-testid="progress">
      <p class="progress__line">
        <span class={`bands bands--small ${pct === undefined ? 'bands--loading' : 'bands--fill'}`} aria-hidden="true">
          {Array.from({ length: BANDS }, (_, i) => (
            <span key={i} class="band" data-state={i < lit ? 'signed' : undefined} />
          ))}
        </span>
        <span>
          {label}
          {pct !== undefined ? ` (${pct}%)` : '…'}
        </span>
      </p>
      {secs !== undefined && secs > 1 && <p class="t-muted t-small">{secs} s</p>}
      {props.onCancel && (
        <div class="actions row">
          <button type="button" class="btn btn--secondary" data-testid="cancel" onClick={props.onCancel}>
            Cancel
          </button>
        </div>
      )}
    </div>
  )
}

/** How many bands a progress line has. */
const BANDS = 5

/** Runs an action with progress and an error line. The action gets an AbortSignal: cancel()
 * aborts it (a board then gets CANCEL). */
export function useAction() {
  const [step, setStep] = useState<StepState | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [started, setStarted] = useState<number | undefined>()
  const [ctl, setCtl] = useState<AbortController | null>(null)
  async function run<T>(f: (step: (label: string, p?: { done: number; total: number }) => void, signal: AbortSignal) => Promise<T>): Promise<T | undefined> {
    setError(null)
    setBusy(true)
    setStarted(Date.now())
    const c = new AbortController()
    setCtl(c)
    try {
      return await f((label, p) => setStep({ label, done: p?.done, total: p?.total }), c.signal)
    } catch (e) {
      setError(short(e))
      return undefined
    } finally {
      setBusy(false)
      setStep(null)
      setCtl(null)
    }
  }
  const cancel = () => ctl?.abort()
  return { step, error, busy, run, started, setError, cancel }
}

export function ErrorLine(props: { error: string | null }) {
  return props.error ? (
    <p class="error" role="alert" data-testid="error">
      {props.error}
    </p>
  ) : null
}

export function Explorer(props: { base: string; tx?: string; address?: string }) {
  const href = props.tx ? `${props.base}/tx/${props.tx}` : `${props.base}/address/${props.address}`
  const v = (props.tx ?? props.address)!
  return (
    <a href={href} target="_blank" rel="noreferrer noopener">
      <code>{`${v.slice(0, 10)}…${v.slice(-6)}`}</code>
    </a>
  )
}

/** How long "hold to continue" is held, in milliseconds. */
export const HOLD_MS = 1500

/**
 * A button that acts only after it is held down for HOLD_MS: for going on past a warning, where a
 * single click is too easy. Pointer or keyboard (Space or Enter held); letting go early cancels.
 * Its label says what it does ("Hold to send anyway"); `data-testid` is on the button.
 */
export function HoldButton(props: { label: string; onDone: () => void; disabled?: boolean; testid?: string; tone?: 'danger' | 'secondary' }) {
  const [p, setP] = useState(0)
  const t = useRef<{ start: number; raf: number } | null>(null)
  const stop = () => {
    if (t.current) cancelAnimationFrame(t.current.raf)
    t.current = null
    setP(0)
  }
  const start = () => {
    if (props.disabled || t.current) return
    const begin = performance.now()
    const tick = () => {
      if (!t.current) return
      const f = Math.min(1, (performance.now() - begin) / HOLD_MS)
      setP(f)
      if (f >= 1) {
        t.current = null
        setP(0)
        props.onDone()
        return
      }
      t.current.raf = requestAnimationFrame(tick)
    }
    t.current = { start: begin, raf: requestAnimationFrame(tick) }
  }
  useEffect(() => stop, [])
  return (
    <button
      type="button"
      class={`btn ${props.tone === 'danger' ? 'btn--danger' : props.tone === 'secondary' ? 'btn--secondary' : 'btn--primary'} hold`}
      data-testid={props.testid}
      disabled={props.disabled}
      aria-label={`${props.label} (press and hold)`}
      onPointerDown={start}
      onPointerUp={stop}
      onPointerLeave={stop}
      onPointerCancel={stop}
      onKeyDown={(e) => {
        if ((e.key === ' ' || e.key === 'Enter') && !e.repeat) {
          e.preventDefault()
          start()
        }
      }}
      onKeyUp={(e) => (e.key === ' ' || e.key === 'Enter') && stop()}
      onClick={(e) => e.preventDefault()}
    >
      <span class="hold-fill" style={{ width: `${p * 100}%` }} />
      <span class="hold-label">{props.label}</span>
    </button>
  )
}
