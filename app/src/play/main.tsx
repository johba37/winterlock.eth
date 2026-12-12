// The play page (npm run play, vite.play.config.ts): the app at the side panel's size in a frame,
// and a bar to pick a named state (states.ts), a look (ui.tsx, LOOKS), or jump to a screen. The
// frame is this page again with ?state= (and ?look=): it empties this origin's storage, seeds the
// state, and opens the real app as the extension's side panel, on stand-ins for the chain, the
// relayer and Safe's service, in the look asked for.

import { render } from 'preact'
import { useEffect, useRef, useState } from 'preact/hooks'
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
.play .notes { width: 300px; flex: none; }
.play .notes textarea { box-sizing: border-box; width: 100%; height: 320px; font: inherit; padding: 8px; border: 1px solid #888; border-radius: 4px; resize: vertical; }
.play .notes button { width: auto; margin-top: 8px; border-color: #888; background: #fff; }
.play .has-note::after { content: " •"; color: #b36f05; }
`

/** Notes typed beside the frame, one for each state in each look, with the screen they were typed
 * on; the play server keeps them (vite.play.config.ts, /__play-notes), as the frame empties this
 * origin's storage. */
type Note = { text: string; screen: string }
type Notes = Record<string, Note>
const noteKey = (state: string, look: Look) => `${state}|${look}`

function notesMd(notes: Notes): string {
  const out = [`# Play notes`, ``, `Saved ${new Date().toISOString().slice(0, 16).replace('T', ' ')} UTC. One section per state and look; "screen" is the frame's route when the note was last typed.`]
  for (const s of STATES)
    for (const l of LOOKS) {
      const n = notes[noteKey(s.id, l)]
      if (n?.text.trim()) out.push(``, `## ${s.label} (\`${s.id}\`), look: ${l}, screen: \`${n.screen}\``, ``, n.text.trim())
    }
  return out.join('\n') + '\n'
}

function NotesPad(props: { state: string; look: Look; frame: { current: HTMLIFrameElement | null }; onNotes: (n: Notes) => void }) {
  const [notes, setNotes] = useState<Notes | null>(null)
  const [status, setStatus] = useState('')
  const timer = useRef<ReturnType<typeof setTimeout>>()
  useEffect(() => {
    fetch('/__play-notes').then((r) => r.json()).then((n: Notes) => { setNotes(n); props.onNotes(n) }).catch(() => setNotes({}))
  }, [])
  async function save(n: Notes) {
    const r = await fetch('/__play-notes', { method: 'POST', body: JSON.stringify({ notes: n, md: notesMd(n) }) })
    setStatus(r.ok ? `Sent ${new Date().toTimeString().slice(0, 5)}: ${Object.keys(n).length} notes in app/play-notes.md` : 'Not saved: is the play server running?')
  }
  function type(text: string) {
    const key = noteKey(props.state, props.look)
    const next = { ...notes }
    if (text.trim()) next[key] = { text, screen: props.frame.current?.contentWindow?.location.hash.slice(1) || '/' }
    else delete next[key]
    setNotes(next)
    props.onNotes(next)
    setStatus('Typing…')
    clearTimeout(timer.current)
    timer.current = setTimeout(() => save(next).catch(() => setStatus('Not saved: is the play server running?')), 800)
  }
  if (!notes) return null
  return (
    <div class="notes">
      <h2>Notes on this state, in this look</h2>
      <textarea value={notes[noteKey(props.state, props.look)]?.text ?? ''} onInput={(e) => type((e.target as HTMLTextAreaElement).value)} placeholder="What to change here" />
      <button type="button" onClick={() => save(notes).catch(() => setStatus('Not saved: is the play server running?'))}>Send notes</button>
      <p>{status || 'Saved as you type. A dot in the list marks a state with a note in this look.'}</p>
    </div>
  )
}

/** The bar and the frame. The chosen state is in this page's #, and the look in its ?look=, so a
 * reload keeps both. */
function Bar(props: { look: Look }) {
  const [state, setState] = useState(location.hash.slice(1) || STATES[0].id)
  const [look, setLook] = useState(props.look)
  // each pick starts the frame afresh, the same state again included
  const [n, setN] = useState(0)
  const frameRef = useRef<HTMLIFrameElement>(null)
  const [noted, setNoted] = useState<Notes>({})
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
          <button key={s.id} type="button" class={`${s.id === state ? 'on' : ''} ${noted[noteKey(s.id, look)] ? 'has-note' : ''}`} onClick={() => pick(s.id)}>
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
      <NotesPad state={state} look={look} frame={frameRef} onNotes={setNoted} />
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
