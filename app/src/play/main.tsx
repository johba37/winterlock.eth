// The play page (npm run play, vite.play.config.ts): the app at the side panel's size in a frame,
// and a bar to pick a named state (states.ts) or jump to a screen. The frame is this page again
// with ?state=: it empties this origin's storage, seeds the state, and opens the real app as the
// extension's side panel, on stand-ins for the chain, the relayer and Safe's service.

import { render } from 'preact'
import { useRef, useState } from 'preact/hooks'
import { openDb } from '../lib/db'
import { installPanel } from './chrome'
import { SCREENS, STATES } from './states'
import { network, standIns } from './world'
// the design system's helpers, as the app's entry loads them (src/main.tsx): the terms' tips
import '../../../design/visuals/kit.js'

async function frame(id: string) {
  const state = STATES.find((s) => s.id === id) ?? STATES[0]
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

/** The bar and the frame. The chosen state is in this page's #, so a reload keeps it. */
function Bar() {
  const [state, setState] = useState(location.hash.slice(1) || STATES[0].id)
  // each pick starts the frame afresh, the same state again included
  const [n, setN] = useState(0)
  const frameRef = useRef<HTMLIFrameElement>(null)
  function pick(id: string) {
    history.replaceState(null, '', `#${id}`)
    setState(id)
    setN((x) => x + 1)
  }
  return (
    <div class="play">
      <style>{CSS}</style>
      <nav>
        <h1>Winterlock: screens and states</h1>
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
        <iframe key={`${state}/${n}`} ref={frameRef} src={`/?state=${encodeURIComponent(state)}`} title="Winterlock side panel" />
      </div>
    </div>
  )
}

// last: the bar reads CSS above as it renders
const root = document.getElementById('app')!
const asked = new URLSearchParams(location.search).get('state')
if (asked === null) render(<Bar />, root)
else
  frame(asked).catch((e) => {
    console.error(e)
    root.textContent = `play: ${e instanceof Error ? e.message : String(e)}`
  })
