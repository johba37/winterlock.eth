// The play page (npm run play, vite.play.config.ts): the app at the side panel's size in a frame,
// and a bar to pick a named state (states.ts), a look (ui.tsx, LOOKS), or jump to a screen. The
// frame is this page again with ?state= (and ?look=): it empties this origin's storage, seeds the
// state, and opens the real app as the extension's side panel, on stand-ins for the chain, the
// relayer and Safe's service, in the look asked for.

import { render } from 'preact'
import { useRef, useState } from 'preact/hooks'
import { openDb } from '../lib/db'
import { LOOKS, type Look, lookOf } from '../ui'
import { installPanel } from './chrome'
import { SCREENS, STATES } from './states'
import { network, standIns } from './world'
// the design system's helpers, as the app's entry loads them (src/main.tsx): the terms' tips
import '../../../design/visuals/kit.js'
// the turning # mark (V-42), which the rich look's welcome shows
import '../../../design/visuals/turn.js'

/** What the bar calls each look. */
const LOOK_NAMES: Record<Look, string> = { current: 'Current', lean: 'Lean: even less text', rich: 'Rich: more of the design system' }

async function frame(id: string, look: Look) {
  const state = STATES.find((s) => s.id === id) ?? STATES[0]
  if (look !== 'current') document.documentElement.dataset.look = look
  installPanel()
  const w = standIns()
  network(w)
  // every database of this origin goes: the state starts from an empty browser
  for (const d of await indexedDB.databases())
    if (d.name)
      await new Promise((done) => {
        const r = indexedDB.deleteDatabase(d.name!)
        r.onsuccess = r.onerror = r.onblocked = done
      })
  const db = await openDb()
  await state.seed?.(db, w)
  db.close()
  history.replaceState(null, '', `#${state.route}`)
  await import('../styles.css')
  // the other looks' styles: only here, never in the app's build
  await import('../looks.css')
  const { App } = await import('../app')
  render(<App />, root)
  state.then?.(w).catch((e) => console.error('play:', e))
}

const CSS = `
body { margin: 0; font: 14px/1.4 system-ui, sans-serif; background: #d9dcdb; color: #1b1d1f; }
.play { display: flex; gap: 24px; padding: 16px; align-items: flex-start; }
.play nav { width: 260px; flex: none; }
.play h1 { font-size: 15px; margin: 0 0 12px; }
.play h2 { font-size: 12px; text-transform: uppercase; letter-spacing: .04em; color: #555; margin: 16px 0 6px; }
.play button { display: block; width: 100%; text-align: left; margin: 2px 0; padding: 5px 8px; font: inherit; border: 1px solid transparent; border-radius: 4px; background: none; cursor: pointer; }
.play button:hover { background: #c9cccb; }
.play button.on { background: #fff; border-color: #999; }
.play .panel { resize: both; overflow: hidden; width: 360px; height: 690px; min-width: 280px; min-height: 300px; border: 1px solid #888; background: #fff; flex: none; }
.play iframe { width: 100%; height: 100%; border: 0; display: block; }
.play p { color: #555; font-size: 12px; }
`

/** The bar and the frame. The chosen state is in this page's #, and the look in its ?look=, so a
 * reload keeps both. */
function Bar(props: { look: Look }) {
  const [state, setState] = useState(location.hash.slice(1) || STATES[0].id)
  const [look, setLook] = useState(props.look)
  // each pick starts the frame afresh, the same state again included
  const [n, setN] = useState(0)
  const frameRef = useRef<HTMLIFrameElement>(null)
  function pick(id: string) {
    history.replaceState(null, '', `${location.search}#${id}`)
    setState(id)
    setN((x) => x + 1)
  }
  function pickLook(l: Look) {
    history.replaceState(null, '', `${l === 'current' ? location.pathname : `?look=${l}`}${location.hash}`)
    setLook(l)
    setN((x) => x + 1)
  }
  return (
    <div class="play">
      <style>{CSS}</style>
      <nav>
        <h1>Winterlock: screens and states</h1>
        <h2>Look</h2>
        {LOOKS.map((l) => (
          <button key={l} type="button" class={l === look ? 'on' : ''} aria-pressed={l === look} onClick={() => pickLook(l)}>
            {LOOK_NAMES[l]}
          </button>
        ))}
        <h2>States</h2>
        {STATES.map((s) => (
          <button key={s.id} type="button" class={s.id === state ? 'on' : ''} onClick={() => pick(s.id)}>
            {s.label}
          </button>
        ))}
        <h2>Screens</h2>
        {SCREENS.map(([label, route]) => (
          <button key={route} type="button" onClick={() => (frameRef.current!.contentWindow!.location.hash = route)}>
            {label}
          </button>
        ))}
        <p>A state starts from its sample data each time it is picked. What you do in the panel stays until the next pick. Drag the panel’s corner to resize it.</p>
      </nav>
      <div class="panel">
        <iframe key={`${state}/${look}/${n}`} ref={frameRef} src={`/?state=${encodeURIComponent(state)}${look === 'current' ? '' : `&look=${look}`}`} title="Winterlock side panel" />
      </div>
    </div>
  )
}

// last: the bar reads CSS above as it renders
const root = document.getElementById('app')!
const params = new URLSearchParams(location.search)
const asked = params.get('state')
if (asked === null) render(<Bar look={lookOf(params.get('look'))} />, root)
else
  frame(asked, lookOf(params.get('look'))).catch((e) => {
    console.error(e)
    root.textContent = `play: ${e instanceof Error ? e.message : String(e)}`
  })
