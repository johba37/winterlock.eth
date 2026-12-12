// The play page (npm run play, vite.play.config.ts): the app at the side panel's size in a frame,
// and a bar to pick a named state (states.ts) or jump to a screen. The frame is this page again
// with ?state=: it empties this origin's storage, seeds the state, and opens the real app as the
// extension's side panel, on stand-ins for the chain, the relayer and Safe's service.

import { render } from 'preact'
import { useEffect, useRef, useState } from 'preact/hooks'
import { openDb } from '../lib/db'
import { installPanel } from './chrome'
import { SCREENS, STATES } from './states'
import { network, standIns } from './world'
// the design system's helpers, as the app's entry loads them (src/main.tsx): the terms' tips
import '../../../design/visuals/kit.js'
// the turning # mark (V-42), which the welcome shows
import '../../../design/visuals/turn.js'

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
.play .notes { width: 300px; flex: none; }
.play .notes textarea { box-sizing: border-box; width: 100%; height: 320px; font: inherit; padding: 8px; border: 1px solid #888; border-radius: 4px; resize: vertical; }
.play .notes button { width: auto; margin-top: 8px; border-color: #888; background: #fff; }
.play .has-note::after { content: " •"; color: #b36f05; }
`

/** Notes typed beside the frame, one for each state, with the screen they were typed on; the play
 * server keeps them (vite.play.config.ts, /__play-notes), as the frame empties this origin's
 * storage. Each is under its state's id. */
type Note = { text: string; screen: string }
type Notes = Record<string, Note>

/** Notes as they were saved: those of the play page's earlier looks under "state|look", the rich
 * and the lean look's read as the state's (a state's own first, then rich's, then lean's). */
function byState(saved: Notes): Notes {
  const rank = (look: string | undefined) => ['', 'rich', 'lean'].indexOf(look ?? '')
  const out: Notes = {}
  const at: Record<string, number> = {}
  for (const [key, n] of Object.entries(saved)) {
    const [state, look] = key.split('|')
    const r = rank(look)
    if (r < 0 || (state in at && at[state] <= r)) continue
    out[state] = n
    at[state] = r
  }
  return out
}

function notesMd(notes: Notes): string {
  const out = [`# Play notes`, ``, `Saved ${new Date().toISOString().slice(0, 16).replace('T', ' ')} UTC. One section per state; "screen" is the frame's route when the note was last typed.`]
  for (const s of STATES) {
    const n = notes[s.id]
    if (n?.text.trim()) out.push(``, `## ${s.label} (\`${s.id}\`), screen: \`${n.screen}\``, ``, n.text.trim())
  }
  return out.join('\n') + '\n'
}

function NotesPad(props: { state: string; frame: { current: HTMLIFrameElement | null }; onNotes: (n: Notes) => void }) {
  const [notes, setNotes] = useState<Notes | null>(null)
  const [status, setStatus] = useState('')
  const timer = useRef<ReturnType<typeof setTimeout>>()
  useEffect(() => {
    fetch('/__play-notes').then((r) => r.json()).then((saved: Notes) => { const n = byState(saved); setNotes(n); props.onNotes(n) }).catch(() => setNotes({}))
  }, [])
  async function save(n: Notes) {
    const r = await fetch('/__play-notes', { method: 'POST', body: JSON.stringify({ notes: n, md: notesMd(n) }) })
    setStatus(r.ok ? `Sent ${new Date().toTimeString().slice(0, 5)}: ${Object.keys(n).length} notes in app/play-notes.md` : 'Not saved: is the play server running?')
  }
  function type(text: string) {
    const key = props.state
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
      <h2>Notes on this state</h2>
      <textarea value={notes[props.state]?.text ?? ''} onInput={(e) => type((e.target as HTMLTextAreaElement).value)} placeholder="What to change here" />
      <button type="button" onClick={() => save(notes).catch(() => setStatus('Not saved: is the play server running?'))}>Send notes</button>
      <p>{status || 'Saved as you type. A dot in the list marks a state with a note.'}</p>
    </div>
  )
}

/** The bar and the frame. The chosen state is in this page's #, so a reload keeps it. */
function Bar() {
  const [state, setState] = useState(location.hash.slice(1) || STATES[0].id)
  // each pick starts the frame afresh, the same state again included
  const [n, setN] = useState(0)
  const frameRef = useRef<HTMLIFrameElement>(null)
  const [noted, setNoted] = useState<Notes>({})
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
          <button key={s.id} type="button" class={`${s.id === state ? 'on' : ''} ${noted[s.id] ? 'has-note' : ''}`} onClick={() => pick(s.id)}>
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
      <NotesPad state={state} frame={frameRef} onNotes={setNoted} />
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
