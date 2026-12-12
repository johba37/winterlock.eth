// Settings, "This browser": whether the browser has promised to keep Winterlock's data (the
// Storage API's persisted()), what would be lost if it deleted it, and a button that asks it to keep
// it (persist()), with its answer. Browsers decide that answer themselves: Chrome by how much a site
// is used, bookmarked or installed, Firefox by asking you. An extension with unlimitedStorage, as
// Winterlock's is, may be kept without the browser saying so (Chrome's docs: "exempts extensions
// from both quota restrictions and eviction").

import { useEffect, useState } from 'preact/hooks'
import { persist, persisted } from '../lib/platform'
import { Panel } from '../ui'

export const TEXTS = {
  kept: 'The browser has promised to keep Winterlock’s data: it deletes it only if you do, for example by removing Winterlock from the browser.',
  notKept: 'The browser hasn’t promised to keep Winterlock’s data. If it deletes it, for example to free up space, this browser’s keys, your address book and your connected sites are gone.',
  unknown: 'This browser doesn’t say whether it keeps Winterlock’s data. If it deletes it, this browser’s keys, your address book and your connected sites are gone.',
  ask: 'Ask the browser to keep it',
  yes: 'The browser said yes: it keeps Winterlock’s data.',
  no: 'The browser said no. It decides for itself, for example by how often you use Winterlock: you can ask again later.',
  cannot: 'This browser can’t be asked.',
}

/** `stored`: persisted()'s answer as Settings read it (undefined: unknown or not read yet). */
export function BrowserStorage(props: { stored: boolean | undefined }) {
  const [stored, setStored] = useState(props.stored)
  const [answer, setAnswer] = useState<'yes' | 'no' | 'cannot' | null>(null)
  const [asking, setAsking] = useState(false)
  useEffect(() => setStored(props.stored), [props.stored])
  async function ask() {
    setAsking(true)
    try {
      if (!navigator.storage?.persist) return setAnswer('cannot')
      const ok = await persist()
      setAnswer(ok ? 'yes' : 'no')
      setStored((await persisted()) ?? ok)
    } catch {
      setAnswer('cannot')
    } finally {
      setAsking(false)
    }
  }
  return (
    <Panel title="This browser" testid="browser-storage">
      <p class="small" data-testid="storage-state" data-state={stored === true ? 'kept' : stored === false ? 'not-kept' : 'unknown'}>
        {stored === true ? TEXTS.kept : stored === false ? TEXTS.notKept : TEXTS.unknown}
      </p>
      {stored !== true && (
        <div class="actions row">
          <button type="button" class="secondary" data-testid="storage-ask" disabled={asking} onClick={ask}>
            {TEXTS.ask}
          </button>
        </div>
      )}
      {answer && (
        <p class={answer === 'yes' ? 'okline small' : 'small'} data-testid="storage-answer" data-answer={answer}>
          {TEXTS[answer]}
        </p>
      )}
    </Panel>
  )
}
