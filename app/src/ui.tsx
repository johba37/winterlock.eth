// Small shared pieces of the screens.

import { type ComponentChildren, createContext } from 'preact'
import { useContext, useEffect, useId, useRef, useState } from 'preact/hooks'
import qrcode from 'qrcode-generator'
import { type Rounding, amountAttrs, exactUnits, feeUnits, outUnits, roundUnits } from './lib/amounts'
import { short } from './lib/chain'
import { addressGroups } from './lib/recipients'
import icons from '../../design/icons.svg'

export function go(path: string) {
  location.hash = path
}

/** What the app puts under each screen's title: the Safe switcher once the browser has an owner. */
export const HeaderExtra = createContext<ComponentChildren>(null)

/** What the app puts in each screen's bar, under its row and over the switcher: a site's request
 * waiting, and the requests refused. Never in the row, also where the switcher takes the title's
 * place. */
export const HeaderAlerts = createContext<ComponentChildren>(null)

/** The screens' looks. The app has one, `current`; the play page (src/play/main.tsx) sets
 * data-look="lean" or "rich" on the root element to compare two more: `lean` with even less text,
 * `rich` with more of the design system's styles (src/looks.css). */
export const LOOKS = ['current', 'lean', 'rich'] as const
export type Look = (typeof LOOKS)[number]

/** A look by its name: an unknown name, or none, is `current`. */
export function lookOf(name: string | null | undefined): Look {
  return LOOKS.find((l) => l === name) ?? 'current'
}

/** The look the screens show: `current`, unless the play page chose another. */
export const look = (): Look => lookOf(typeof document === 'undefined' ? null : document.documentElement.dataset.look)
export const lean = () => look() === 'lean'
export const rich = () => look() === 'rich'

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

/** The chevron at the end of a row that opens, and the back control's (icons.svg: nav-next, nav-back). */
export function Chevron(props: { back?: boolean; class?: string }) {
  return (
    <svg class={props.class ?? 'list-row__chevron'} aria-hidden="true" focusable="false">
      <use href={icon(props.back ? 'nav-back' : 'nav-next')} />
    </svg>
  )
}

/** A stop of a route: its label, and a line where the step needs one. */
export interface Stop {
  label: string
  text?: ComponentChildren
}

/** A flow's route (design/components.css, "Route"): its stops, and the step at hand, `at` (the
 * stops before it are done; `at` past the last stop: all done). */
export interface RouteSpec {
  label: string
  stops: Stop[]
  at: number
}

/** A route whose stops keep their line only at the step at hand, `at`. */
export function routeAt(label: string, stops: Stop[], at: number): RouteSpec {
  return { label, at, stops: stops.map((s, i) => (i === at ? s : { label: s.label })) }
}

/** The route on sky under the screen bar: the steps of the flow, the one at hand marked. */
export function Route(props: RouteSpec) {
  return (
    <div class={`stratum stratum--sky stratum--panel stratum--flush${rich() ? ' stratum--grain' : ''}`} data-testid="route" data-at={props.at}>
      <ol class="route" aria-label={props.label}>
        {props.stops.map((s, i) => {
          const state = i < props.at ? 'done' : i === props.at ? 'now' : 'next'
          return (
            <li key={i} class="route__stop" data-state={state} aria-current={state === 'now' ? 'step' : undefined}>
              <span class="route__mark" aria-hidden="true" />
              <span class="route__body">
                <span class="route__label">
                  {state === 'done' && <span class="sr-only">Done: </span>}
                  {state === 'next' && <span class="sr-only">Next: </span>}
                  {s.label}
                </span>
                {s.text && <span class="route__text">{s.text}</span>}
              </span>
            </li>
          )
        })}
      </ol>
    </div>
  )
}

/** Where a screen's route comes from when a part inside it decides the stops (useRoute). */
const RouteSlot = createContext<((r: RouteSpec | null) => void) | null>(null)

/** The route of the screen this part is in, set from the part: for a step whose stops depend on
 * what it has read. Gone when the part goes. */
export function useRoute(spec: RouteSpec | null, deps: unknown[]) {
  const set = useContext(RouteSlot)
  useEffect(() => {
    set?.(spec)
  }, deps)
  useEffect(() => () => set?.(null), [])
}

/** The last call on a request or a signing screen, pinned to the bottom while the details scroll
 * (design/components.css, "The screen's foot"). Only there. */
export function ScreenFoot(props: { children: ComponentChildren; testid?: string }) {
  return (
    <div class={`screen-foot stratum--conifer${rich() ? ' stratum--grain' : ''}`} data-testid={props.testid}>
      {props.children}
    </div>
  )
}

/** A screen: the sticky screen bar (the mark or a back control, the title) with the switcher
 * under it, the route of a flow, then the body. `switcher`: the switcher takes the title's place in
 * the bar, as on the home; the title is still there for screen readers. `data`: data-* attributes
 * for the screen's element, as tests read them. */
export function Screen(props: { title: string; back?: string; children: ComponentChildren; testid?: string; switcher?: boolean; route?: RouteSpec | null; data?: Record<string, string> }) {
  const extra = useContext(HeaderExtra)
  const alerts = useContext(HeaderAlerts)
  const inBar = !!props.switcher && !!extra
  const [nested, setNested] = useState<RouteSpec | null>(null)
  // lean: the title says where the member is, without the route
  const route = lean() ? null : (props.route ?? nested)
  const data = Object.fromEntries(Object.entries(props.data ?? {}).map(([k, v]) => [`data-${k}`, v]))
  return (
    <RouteSlot.Provider value={setNested}>
    <main class="screen" data-testid={props.testid} {...data}>
      <div class={`screen-bar screen-bar--sticky${rich() ? ' stratum--sky' : ''}`}>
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
        {alerts}
        {!inBar && extra}
      </div>
      {route && <Route {...route} />}
      <div class="body">{props.children}</div>
    </main>
    </RouteSlot.Provider>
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
      <button type="button" class={`btn btn--secondary addr__copy${done ? ' is-done' : ''}`} data-testid={props.testid} onClick={copy}>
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

/** An address with a Copy button: `full`, whole in blocks of four (AddrBlocks), where the member
 * acts on it; else cut short with both ends (ShortAddr). */
export function Addr(props: { value: string; label?: ComponentChildren; testid?: string; full?: boolean }) {
  const v = props.value
  return (
    <div class="addr">
      {props.label && <span class="addr__label">{props.label}</span>}
      <div class="addr__row">
        {props.full ? (
          <AddrBlocks value={v} testid={props.testid} />
        ) : (
          <span class="addr__value" data-testid={props.testid} data-value={v}>
            <ShortAddr value={v} />
          </span>
        )}
        <CopyButton text={v} />
      </div>
    </div>
  )
}

/** An address whole, where the member acts on it (design/components.css, "Addresses"): DM Mono in
 * blocks of four, five a line, the first and last eight characters after 0x stressed. Its text is
 * the address itself. */
export function AddrBlocks(props: { value: string; testid?: string }) {
  const groups = addressGroups(props.value)
  return (
    <p class="addr-blocks" data-testid={props.testid} data-value={props.value}>
      {groups.map((g, i) => (
        <span key={g.at} class={g.bold ? 'addr-blocks__group addr-blocks__group--end' : 'addr-blocks__group'}>
          {i === 0 && <span class="addr-blocks__prefix">0x</span>}
          {g.text}
        </span>
      ))}
    </p>
  )
}

/** A name over its address, never in its place: an ENS name or the address book's. */
export function Named(props: { name: string; address: string; testid?: string }) {
  return (
    <span class="named" data-testid={props.testid} data-address={props.address}>
      <span class="named__name">{props.name}</span>
      <span class="named__addr">
        <ShortAddr value={props.address} />
      </span>
    </span>
  )
}

/** A word with its explanation in a tip (design/components.css, "Terms"; visuals/kit.js places it in
 * the panel): a dotted underline that opens one or two sentences on hover, focus or a tap, closed by
 * Escape. Its label is a button: never inside a link, a button or a summary. */
export function Term(props: { tip: ComponentChildren; children: ComponentChildren; testid?: string }) {
  const id = useId()
  return (
    <span class="term" data-testid={props.testid}>
      <button type="button" class="term__label" aria-describedby={id}>
        {props.children}
      </button>
      <span class="term__tip" role="tooltip" id={id}>
        {props.tip}
      </span>
    </span>
  )
}

/** A round action of an account's home (design/components.css, "Wallet home"): its disc and icon
 * over its word. A link with `href`, else a button. */
export function RoundAction(props: { icon: 'action-send' | 'action-receive'; label: string; href?: string; onClick?: () => void; primary?: boolean; disabled?: boolean; testid?: string }) {
  const cls = `wallet-action${props.primary ? ' wallet-action--primary' : ''}`
  const inner = (
    <>
      <span class="wallet-action__disc">
        <svg class="wallet-action__icon" aria-hidden="true" focusable="false">
          <use href={icon(props.icon)} />
        </svg>
      </span>
      {props.label}
    </>
  )
  return props.href && !props.disabled ? (
    <a class={cls} href={props.href} data-testid={props.testid}>
      {inner}
    </a>
  ) : (
    <button type="button" class={cls} data-testid={props.testid} disabled={props.disabled} onClick={props.onClick}>
      {inner}
    </button>
  )
}

/** A setting on or off that takes effect at once (design/components.css, "Switch"). */
export function Switch(props: { checked: boolean; onChange: (on: boolean) => void; children: ComponentChildren; testid?: string }) {
  return (
    <label class="switch">
      <input class="switch__input" type="checkbox" role="switch" data-testid={props.testid} data-on={String(props.checked)} checked={props.checked} onChange={(e) => props.onChange((e.target as HTMLInputElement).checked)} />
      {props.children}
    </label>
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

/** How long "hold to continue" is held, in milliseconds: the design system's --duration-hold, which
 * the fill takes (design/tokens.css). */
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
 * and the label then says how long to hold (#81). While held it carries .is-holding, and the light
 * fills it (design/components.css, "Hold to confirm"). Its label says what it does ("Hold to send
 * anyway"); `data-testid` is on the button.
 */
export function HoldButton(props: { label: string; onDone: () => void; disabled?: boolean; testid?: string; tone?: 'danger' | 'secondary' }) {
  const [holding, setHolding] = useState(false)
  // let go before the hold was done: the label says how long to hold, until the next press
  const [hint, setHint] = useState(false)
  const t = useRef<ReturnType<typeof setTimeout> | null>(null)
  const stop = () => {
    if (t.current) {
      clearTimeout(t.current)
      setHint(true)
    }
    t.current = null
    setHolding(false)
  }
  const start = () => {
    if (props.disabled || t.current) return
    setHint(false)
    setHolding(true)
    t.current = setTimeout(() => {
      t.current = null
      setHolding(false)
      props.onDone()
    }, HOLD_MS)
  }
  useEffect(() => stop, [])
  return (
    <button
      type="button"
      class={`btn ${props.tone === 'danger' ? 'btn--danger' : props.tone === 'secondary' ? 'btn--secondary' : 'btn--primary'} btn--hold${holding ? ' is-holding' : ''}`}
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
      <span class="btn__labels">
        <span data-s="rest" aria-live="polite">
          {hint ? TEXTS.holdHint(String(HOLD_MS / 1000)) : props.label}
        </span>
        <span data-s="hold">Keep holding</span>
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

/** An address cut short, whole in its title: "0x47550C…308cEb", both ends stressed, kept on one
 * line (#82; design/components.css, "Addresses"). Never fewer than six characters at each end. */
export function ShortAddr(props: { value: string }) {
  return (
    <code class="addr-short" title={props.value} data-address={props.value}>
      <span class="addr-short__end">{props.value.slice(0, 8)}</span>…<span class="addr-short__end">{props.value.slice(-6)}</span>
    </code>
  )
}
