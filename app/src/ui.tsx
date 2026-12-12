// Small shared pieces of the screens.

import { type ComponentChildren, createContext } from 'preact'
import { useContext, useEffect, useRef, useState } from 'preact/hooks'
import qrcode from 'qrcode-generator'
import { type Rounding, amountAttrs, exactUnits, feeUnits, outUnits, roundUnits } from './lib/amounts'
import { short } from './lib/chain'

export function go(path: string) {
  location.hash = path
}

/** What the app puts under each screen's title: the Safe switcher once the browser has an owner. */
export const HeaderExtra = createContext<ComponentChildren>(null)

/** A screen: its title bar (a back arrow to `back`), and its body. `data`: data-* attributes for the
 * screen's element, as tests read them. */
export function Screen(props: { title: string; back?: string; children: ComponentChildren; testid?: string; data?: Record<string, string> }) {
  const extra = useContext(HeaderExtra)
  const data = Object.fromEntries(Object.entries(props.data ?? {}).map(([k, v]) => [`data-${k}`, v]))
  return (
    <main class="screen" data-testid={props.testid} {...data}>
      <div class="top">
        <header class="bar">
          {props.back !== undefined ? (
            <a class="back" href={`#${props.back}`} aria-label="Back">
              ‹
            </a>
          ) : (
            <Mark />
          )}
          <h1>{props.title}</h1>
        </header>
        {extra}
      </div>
      <div class="body">{props.children}</div>
    </main>
  )
}

/** The Permanent Way mark (docs/brand/mark.svg). */
export function Mark() {
  return (
    <svg class="mark" viewBox="0 0 32 32" aria-hidden="true">
      <path class="ink" d="M1 8.5H31V12.5H1ZM1 19.5H31V23.5H1ZM11.82 2H16.02L14.3 7.2H10.1ZM7.93 13.8H12.13L10.67 18.2H6.47ZM4.3 24.8H8.5L6.78 30H2.58ZM21.22 2H25.42L23.7 7.2H19.5ZM13.7 24.8H17.9L16.18 30H11.98Z" />
      <path class="lamp" d="M17.33 13.8H21.53L20.07 18.2H15.87Z" />
    </svg>
  )
}

export function Panel(props: { title?: string; children: ComponentChildren; tone?: 'warn' | 'ok' | 'plain'; testid?: string }) {
  return (
    <section class={`panel ${props.tone ?? 'plain'}`} data-testid={props.testid}>
      {props.title && <h2>{props.title}</h2>}
      {props.children}
    </section>
  )
}

export function Addr(props: { value: string; label?: string; testid?: string; full?: boolean }) {
  const [copied, setCopied] = useState(false)
  const v = props.value
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(v)
      setCopied(true)
      setTimeout(() => setCopied(false), 1500)
    } catch {
      /* no clipboard: the text is selectable */
    }
  }
  return (
    <div class="addr">
      {props.label && <span class="label">{props.label}</span>}
      <code data-testid={props.testid} data-value={v} class={props.full ? 'full' : ''}>
        {props.full ? v : `${v.slice(0, 8)}…${v.slice(-6)}`}
      </code>
      <button type="button" class="link" onClick={copy}>
        {copied ? 'Copied' : 'Copy'}
      </button>
    </div>
  )
}

export function Qr(props: { text: string; size?: number }) {
  const q = qrcode(0, 'M')
  q.addData(props.text)
  q.make()
  const n = q.getModuleCount()
  const cells: string[] = []
  for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) if (q.isDark(r, c)) cells.push(`M${c + 4} ${r + 4}h1v1h-1z`)
  return (
    <svg class="qr" viewBox={`0 0 ${n + 8} ${n + 8}`} width={props.size ?? 200} height={props.size ?? 200} role="img" aria-label={props.text}>
      <rect width={n + 8} height={n + 8} fill="#fff" />
      <path d={cells.join('')} fill="#000" />
    </svg>
  )
}

export interface StepState {
  label: string
  done?: number
  total?: number
}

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
  return (
    <div class="progress" role="status" aria-live="polite" data-testid="progress">
      <p>
        {label}
        {pct !== undefined ? ` (${pct}%)` : '…'}
      </p>
      <div class={`track ${pct === undefined ? 'busy' : ''}`}>
        <div class="fill" style={{ width: pct !== undefined ? `${pct}%` : undefined }} />
      </div>
      {secs !== undefined && secs > 1 && <p class="muted small">{secs} s</p>}
      {props.onCancel && (
        <div class="actions row">
          <button type="button" class="secondary" data-testid="cancel" onClick={props.onCancel}>
            Cancel
          </button>
        </div>
      )}
    </div>
  )
}

/** Runs an action with progress and an error line. The action gets an AbortSignal: cancel()
 * aborts it (a board then gets CANCEL). */
/** the steps running now (useAction), on any screen */
let running = 0

/** Whether the member is in the middle of something on the screen shown: a step running, or a field
 * the cursor is in or something is typed in. A site's request then waits under the bar rather than
 * taking the panel; else it opens by itself, and the screen is kept for afterwards (lib/dapp-ext.ts,
 * #90). */
export function panelBusy(): boolean {
  if (running > 0) return true
  if (typeof document === 'undefined') return false
  const typed = (e: Element) => e instanceof HTMLTextAreaElement || (e instanceof HTMLInputElement && !['checkbox', 'radio', 'hidden', 'button', 'submit', 'range', 'file', 'color'].includes(e.type))
  const at = document.activeElement
  if (at && (typed(at) || at instanceof HTMLSelectElement)) return true
  return [...document.querySelectorAll('main.screen input, main.screen textarea')].some((e) => typed(e) && (e as HTMLInputElement).value !== '' && (e as HTMLElement).offsetParent !== null)
}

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
    running++
    try {
      return await f((label, p) => setStep({ label, done: p?.done, total: p?.total }), c.signal)
    } catch (e) {
      setError(short(e))
      return undefined
    } finally {
      running--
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

/** The sentences #81 added here, in one place (wl-market reads them). */
export const TEXTS = {
  /** a hold button let go too early, a click say: its label until it is pressed again
   * (data-testid of the button, data-hint="yes") */
  holdHint: (seconds: string) => `Keep it pressed for ${seconds} seconds`,
}

/**
 * A button that acts only after it is held down for HOLD_MS: for going on past a warning, where a
 * single click is too easy. Pointer or keyboard (Space or Enter held); letting go early cancels,
 * and the label then says how long to hold (#81). Its label says what it does ("Hold to send
 * anyway"); `data-testid` is on the button.
 */
export function HoldButton(props: { label: string; onDone: () => void; disabled?: boolean; testid?: string; tone?: 'danger' | 'secondary' }) {
  const [p, setP] = useState(0)
  // let go before the hold was done: the label says how long to hold, until the next press
  const [hint, setHint] = useState(false)
  const t = useRef<{ start: number; raf: number } | null>(null)
  const stop = () => {
    if (t.current) {
      cancelAnimationFrame(t.current.raf)
      setHint(true)
    }
    t.current = null
    setP(0)
  }
  const start = () => {
    if (props.disabled || t.current) return
    setHint(false)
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
      class={`hold ${props.tone ?? ''}`}
      data-testid={props.testid}
      data-hint={hint ? 'yes' : undefined}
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
      <span class="hold-label" aria-live="polite">
        {hint ? TEXTS.holdHint(String(HOLD_MS / 1000)) : props.label}
      </span>
    </button>
  )
}

/** An amount rounded for reading (lib/amounts.ts), exact in its title, shown on hover, and in
 * data-value, in the smallest unit. `round`: 'up' for what leaves (a transfer out; "less than
 * 0.000001" below that), 'fee' for a fee and the most a transaction pays for its sending (three
 * significant digits, up), 'down' for what comes in or is held, 'exact' for an
 * amount the member typed. `unit`: "ETH", a token's symbol; `title`: the title in place of the
 * exact amount alone. */
export function Amount(props: { value: bigint; decimals: number; unit: string; round?: Rounding | 'exact' | 'fee'; testid?: string; title?: string }) {
  const a = amountAttrs(props.value, props.decimals, props.unit)
  const r = props.round ?? 'near'
  return (
    <span data-testid={props.testid} {...a} title={props.title ?? a.title}>
      {r === 'exact'
        ? exactUnits(props.value, props.decimals)
        : r === 'fee'
          ? feeUnits(props.value, props.decimals)
          : r === 'up'
            ? outUnits(props.value, props.decimals)
            : roundUnits(props.value, props.decimals, r)}
      {props.unit ? ` ${props.unit}` : ''}
    </span>
  )
}

/** An address cut short, whole in its title: "0x47550C…308cEb", kept on one line (#82). */
export function ShortAddr(props: { value: string }) {
  return (
    <code class="nowrap" title={props.value} data-address={props.value}>
      {props.value.slice(0, 8)}…{props.value.slice(-6)}
    </code>
  )
}
