// Settings: the RPC per chain, the relayer, the outside services this browser talks to, and
// this browser's storage.

import { useEffect, useState } from 'preact/hooks'
import { useApp } from '../app'
import { ctxFor, forgetContexts, rpcUrlFor, short } from '../lib/chain'
import { CHAINS, safeUrl } from '../lib/chains'
import { putSetting } from '../lib/db'
import { persisted } from '../lib/platform'
import { putRelayerUrl, relayerUrl } from '../lib/relayer'
import { type OutsideService, SERVICES, serviceOn, setServiceOn } from '../lib/services'
import { ErrorLine, Panel, Progress, Screen, useAction } from '../ui'
import { LockSettings } from './lock'
import { AddressBookSetting } from './recipients'
import { WarningListsSetting } from './warning-lists'

export function Settings() {
  const app = useApp()
  const [k, setK] = useState(0)
  const [urls, setUrls] = useState<Record<number, string>>({})
  const [editing, setEditing] = useState<number | null>(null)
  const [draft, setDraft] = useState('')
  const [stored, setStored] = useState<boolean | undefined>()
  const act = useAction()

  useEffect(() => {
    ;(async () => {
      const u: Record<number, string> = {}
      for (const c of CHAINS) u[c.id] = await rpcUrlFor(app.env.db, c.id)
      setUrls(u)
      setStored(await persisted())
    })()
  }, [k])

  async function save(chainId: number, value: string | null) {
    const r = await act.run(async (step) => {
      if (value !== null) {
        const u = new URL(value.trim())
        if (u.protocol !== 'https:' && !['localhost', '127.0.0.1'].includes(u.hostname)) throw new Error('Use an https:// URL.')
      }
      await putSetting(app.env.db, `rpc:${chainId}`, value?.trim() ?? null)
      forgetContexts()
      step('Checking the RPC')
      await ctxFor(app.env.db, chainId)
      return true
    })
    if (r) {
      setEditing(null)
      setDraft('')
      setK(k + 1)
    }
  }

  return (
    <Screen title="Settings" back="/" testid="settings">
      <Panel title="Networks">
        {CHAINS.map((c) => (
          <div key={c.id} class="kv" data-testid={`rpc-${c.id}`}>
            <dt>{c.name}</dt>
            <dd>
              {c.enabled ? <span class="state-mark state-mark--chip state-mark--protected">on</span> : <span class="state-mark state-mark--chip">off for now</span>}{' '}
              <span class="t-small">
                RPC <code data-testid={`rpc-host-${c.id}`}>{urls[c.id] ? safeUrl(urls[c.id]) : '…'}</code>
              </span>{' '}
              {editing === c.id ? null : (
                <button type="button" class="btn btn--quiet" data-testid={`rpc-edit-${c.id}`} onClick={() => setEditing(c.id)}>
                  Change
                </button>
              )}
              {editing === c.id && (
                <form
                  class="actions"
                  onSubmit={(e) => {
                    e.preventDefault()
                    save(c.id, draft)
                  }}
                >
                  <input class="input" type="url" data-testid={`rpc-input-${c.id}`} autocomplete="off" value={draft} onInput={(e) => setDraft((e.target as HTMLInputElement).value)} placeholder="https://…" />
                  <div class="actions row">
                    <button class="btn btn--primary" type="submit" data-testid={`rpc-save-${c.id}`}>
                      Save
                    </button>
                    <button type="button" class="btn btn--secondary" onClick={() => save(c.id, null)}>
                      Use the public default
                    </button>
                  </div>
                </form>
              )}
            </dd>
          </div>
        ))}
        <p class="t-muted t-small">An RPC URL may hold an API key: the app shows only its host.</p>
        <ErrorLine error={act.error} />
        <Progress step={act.step} />
      </Panel>
      <RelayerSetting />
      <OutsideServices />
      <LockSettings />
      <AddressBookSetting />
      <WarningListsSetting />
      <Panel title="This browser">
        <p class="t-small">
          Storage: {stored === true ? 'kept (persistent)' : stored === false ? 'not marked persistent: the browser may delete it under pressure' : 'unknown'}
        </p>
      </Panel>
    </Screen>
  )
}

const host = (u: string) => {
  try {
    return new URL(u).host
  } catch {
    return u
  }
}

/** The relayer that sets up the owner on a chain (lib/relayer.ts), and keeps the queue that
 * signatures reach first (lib/queues.ts). */
function RelayerSetting() {
  const app = useApp()
  const [url, setUrl] = useState('')
  const [draft, setDraft] = useState('')
  const [editing, setEditing] = useState(false)
  const [error, setError] = useState<string | null>(null)
  useEffect(() => {
    relayerUrl(app.env.db).then(setUrl)
  }, [editing])
  async function save(v: string | null) {
    try {
      await putRelayerUrl(app.env.db, v)
      setError(null)
      setEditing(false)
    } catch (e) {
      setError(short(e))
    }
  }
  return (
    <Panel title="Relayer" testid="relayer-panel">
      <p class="t-small">
        It sets up your Winterlock signer on a chain and sends transactions; the Safe pays it back. It also keeps your admin operations, which a browser reads before it pairs. <code data-testid="relayer-url">{url}</code>{' '}
        {!editing && (
          <button type="button" class="btn btn--quiet" data-testid="relayer-edit" onClick={() => (setDraft(url), setEditing(true))}>
            Change
          </button>
        )}
      </p>
      <p class="t-small" data-testid="queue-hosts">
        Proposals and confirmations go to two queues: first the relayer’s, at <code>{host(url)}/queue/…</code>, which must record each signature before this browser gives it out; then a copy to Safe’s Transaction Service,
        at <code>api.safe.global</code>, for co-signers who use Safe’s app. Before it signs, this browser reads both and the chain for signatures it doesn’t know of.
      </p>
      {editing && (
        <form
          class="actions"
          onSubmit={(e) => {
            e.preventDefault()
            save(draft)
          }}
        >
          <input class="input" type="url" data-testid="relayer-input" autocomplete="off" value={draft} onInput={(e) => setDraft((e.target as HTMLInputElement).value)} />
          <div class="actions row">
            <button class="btn btn--primary" type="submit" data-testid="relayer-save">
              Save
            </button>
            <button type="button" class="btn btn--secondary" onClick={() => save(null)}>
              Use the default
            </button>
          </div>
        </form>
      )}
      <ErrorLine error={error} />
    </Panel>
  )
}

/** Every service outside this browser that the app talks to (lib/services.ts): what it learns, when,
 * and a switch where the member may turn it off. */
function OutsideServices() {
  const app = useApp()
  const [on, setOn] = useState<Record<string, boolean>>({})
  const [error, setError] = useState<string | null>(null)
  useEffect(() => {
    ;(async () => {
      const o: Record<string, boolean> = {}
      for (const s of SERVICES) o[s.id] = await serviceOn(app.env.db, s.id)
      setOn(o)
    })()
  }, [])
  async function flip(s: OutsideService, value: boolean) {
    try {
      await setServiceOn(app.env.db, s.id, value)
      setOn((o) => ({ ...o, [s.id]: value }))
      setError(null)
    } catch (e) {
      setError(short(e))
    }
  }
  return (
    <Panel title="Outside services" testid="services-panel">
      <p class="t-small">
        These are all the services outside this browser that Winterlock sends anything to. Besides them, a site you connect gets what you approve for it, and your board or phone gets requests over USB or QR codes. Links to a block explorer or to Safe’s app open only when you click them.
      </p>
      {SERVICES.map((s) => (
        <div key={s.id} class="service" data-testid={`service-${s.id}`}>
          <p>
            <strong>{s.name}</strong>
            {s.switchable && on[s.id] !== undefined && (
              <label class="t-small row-label">
                {' '}
                <input type="checkbox" data-testid={`service-switch-${s.id}`} checked={on[s.id]} onChange={(e) => flip(s, (e.target as HTMLInputElement).checked)} /> {on[s.id] ? 'on' : 'off'}
              </label>
            )}
          </p>
          <p class="t-small">
            It learns {s.learns} {s.when}
          </p>
          {!s.switchable && s.instead && <p class="t-small t-muted">{s.instead}</p>}
          {s.switchable && on[s.id] === false && s.whenOff && (
            <p class="t-small" data-testid={`service-off-${s.id}`}>
              While it is off: {s.whenOff}
            </p>
          )}
        </div>
      ))}
      <ErrorLine error={error} />
    </Panel>
  )
}
