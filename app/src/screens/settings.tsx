// Settings: the RPC per chain, the relayer, the outside services this browser talks to, and
// this browser's storage.

import type { ComponentChildren } from 'preact'
import { useEffect, useRef, useState } from 'preact/hooks'
import { useApp } from '../app'
import { chainsInUse } from '../lib/admin-join'
import { type RunsAhead, runsAhead } from '../lib/balance-changes'
import { ctxFor, forgetContexts, monotonicClient, rpcUrlFor, short } from '../lib/chain'
import { CHAINS, type ChainConfig, chainOn, enabledChains, safeUrl } from '../lib/chains'
import { putSetting } from '../lib/db'
import { persisted } from '../lib/platform'
import { queueHosts } from '../lib/queues'
import { DEFAULT_RELAYER, putRelayerUrl, relayerUrl } from '../lib/relayer'
import { CONNECTED_SITES, type OutsideService, PRIVACY_PAGE, SAFE_SERVICE_ID, SERVICES, serviceOn, setServiceOn } from '../lib/services'
import { holdsTreeBeforeRule } from '../lib/stale'
import { ErrorLine, Panel, Progress, Screen, Switch, Term, useAction } from '../ui'
import { LockSettings } from './lock'
import { BrowserStorage } from './browser-storage'
import { AddressBookSetting } from './recipients'
import { WarningListsSetting } from './warning-lists'

/** The sentences #83 and #85 added, in one place (wl-market reads them); the Relayer panel's
 * queues are lib/queues.ts's QUEUE_TEXTS. */
export const TEXTS = {
  /** the relayer's fold, at its top, where the member named another relayer (data-testid="service-other-relayer") */
  otherRelayer: (host: string) => `You chose another relayer (${host}). What it keeps, and for how long, is its operator’s to say: the lines below describe the default relayer.`,
  /** the relayer's fold: the heading of what any relayer does (data-testid="service-does-relayer") */
  relayerDoes: 'What it does',
  /** the heading of what the default relayer keeps (data-testid="service-keeps-relayer") */
  relayerKeeps: (host: string) => `What the default relayer (${host}) keeps`,
  /** under a chain's RPC, while its endpoint is tested (data-testid="rpc-runs-<chain>", data-runs="checking") */
  runsChecking: 'Testing whether it can run a transaction ahead of time…',
  /** data-runs="eth_simulateV1" or "debug_traceCall" */
  runsYes: 'It can run a transaction ahead of time.',
  /** data-runs="no" */
  runsNo: 'It can’t run a transaction ahead of time.',
  /** data-runs="unknown": it didn't answer the test */
  runsUnknown: 'It didn’t answer the test, so whether it can run a transaction ahead of time isn’t known.',
  /** a link under a chain's RPC that this browser doesn't use yet, which tests its endpoint (data-testid="rpc-test-<chain>") */
  runsTest: 'Test whether it can run a transaction ahead of time',
  /** under a chain's result where the member's own endpoint can't run ahead or didn't answer: a link
   * that tests the public default, which is asked nothing before it is clicked (data-testid=
   * "rpc-test-default-<chain>", #96). `host`: the default's host */
  defaultTest: (host: string) => `Test whether the public default, ${host}, can`,
  /** what the default's test found, after the click (data-testid="rpc-default-<chain>", data-runs) */
  defaultChecking: (host: string) => `Testing the public default, ${host}…`,
  defaultCan: (host: string) => `The public default, ${host}, can.`,
  /** `either`: the endpoint in use can't either (not: it didn't answer) */
  defaultCant: (host: string, either: boolean) => `The public default, ${host}, can’t${either ? ' either' : ''}.`,
  defaultUnknown: (host: string) => `The public default, ${host}, didn’t answer the test.`,
  /** the button beside defaultCan (data-testid="rpc-use-default-<chain>"), and in the Change form */
  useDefault: 'Use the public default',
  /** under the chains (data-testid="rpc-runs-means") */
  runsMeans:
    'Running a transaction ahead of time lets the app show the balance changes it would make before you sign it. Without it, the app can only check that its call doesn’t fail. An endpoint that answers eth_simulateV1 or debug_traceCall can.',
}

/** Whether a chain's endpoint can run a transaction ahead of time, as Networks says it (runsAhead). */
function runsText(r: RunsAhead | 'checking'): string {
  return r === 'checking' ? TEXTS.runsChecking : r === 'no' ? TEXTS.runsNo : r === 'unknown' ? TEXTS.runsUnknown : TEXTS.runsYes
}

/** What the public default's test found, as Networks says it under the endpoint's (#96). */
function defaultText(r: RunsAhead | 'checking', host: string, either: boolean): string {
  return r === 'checking' ? TEXTS.defaultChecking(host) : r === 'no' ? TEXTS.defaultCant(host, either) : r === 'unknown' ? TEXTS.defaultUnknown(host) : TEXTS.defaultCan(host)
}

/** Whether two endpoint URLs are the same, a trailing slash aside. */
const sameEndpoint = (a: string, b: string) => a.trim().replace(/\/+$/, '') === b.trim().replace(/\/+$/, '')

/** `at`: the part of Settings a link names (#/settings/networks, #/settings/safe-service), shown
 * once the page is laid out. */
export function Settings(props: { at?: string }) {
  const app = useApp()
  const [k, setK] = useState(0)
  const [urls, setUrls] = useState<Record<number, string>>({})
  // whether each chain's endpoint can run a transaction ahead of time (lib/balance-changes.ts,
  // runsAhead): one test as Settings opens for the chains this browser uses (chainsInUse), and for
  // another chain only when the member asks on its line; again once an endpoint is changed
  const [runs, setRuns] = useState<Record<number, RunsAhead | 'checking'>>({})
  // the public default's, where the endpoint in use on a chain in use can't and isn't it (#96)
  const [defaults, setDefaults] = useState<Record<number, RunsAhead | 'checking'>>({})
  const [inUse, setInUse] = useState<Set<number> | null>(null)
  const shown = useRef(true)
  useEffect(
    () => () => {
      shown.current = false
    },
    [],
  )
  /** Tests the endpoint in use on `chainId`. The public default is tested only when the member asks
   * (testDefault): one who chose their own endpoint may have chosen it to keep away from it. */
  function testEndpoint(chainId: number) {
    setRuns((x) => ({ ...x, [chainId]: 'checking' }))
    setDefaults((x) => {
      const y = { ...x }
      delete y[chainId]
      return y
    })
    ctxFor(app.env.db, chainId)
      .then(runsAhead)
      .catch((): RunsAhead => 'unknown')
      .then((r) => shown.current && setRuns((x) => ({ ...x, [chainId]: r })))
  }
  /** Tests the chain's public default, at its own client (not the endpoint in use), on the member's
   * click only. */
  function testDefault(c: ChainConfig) {
    setDefaults((x) => ({ ...x, [c.id]: 'checking' }))
    runsAhead({ chain: c, rpcUrl: c.defaultRpc, client: monotonicClient(c.defaultRpc) })
      .catch((): RunsAhead => 'unknown')
      .then((r) => shown.current && setDefaults((x) => ({ ...x, [c.id]: r })))
  }
  useEffect(() => {
    chainsInUse(app.env.db)
      .catch(() => new Set<number>())
      .then((used) => {
        if (!shown.current) return
        setInUse(used)
        for (const c of enabledChains()) if (used.has(c.id)) testEndpoint(c.id)
      })
  }, [])
  // Safe's service switched on or off (Outside services, below), which the Relayer panel's queues follow
  const [safeOn, setSafeOn] = useState<boolean | undefined>()
  useEffect(() => {
    serviceOn(app.env.db, SAFE_SERVICE_ID).then(setSafeOn, () => {})
  }, [])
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
      // the endpoint now in use there, tested again
      testEndpoint(chainId)
    }
  }

  return (
    <Screen title="Settings" back="/" testid="settings">
      <Panel title="Networks" testid="networks-panel">
        {enabledChains().map((c) => (
          <div key={c.id} class="kv" data-testid={`rpc-${c.id}`}>
            <dt>{c.name}</dt>
            <dd>
              {/* the endpoint with Change beside it; what its test found under them (#96) */}
              <div class="rpc-line">
                <span class="t-small">
                  {chainOn(c) ? <span class="state-mark state-mark--chip state-mark--protected">on</span> : <span class="state-mark state-mark--chip">off for now</span>} RPC{' '}
                  <code data-testid={`rpc-host-${c.id}`}>{urls[c.id] ? safeUrl(urls[c.id]) : '…'}</code>
                </span>
                {editing === c.id ? null : (
                  <button type="button" class="btn btn--quiet" data-testid={`rpc-edit-${c.id}`} onClick={() => setEditing(c.id)}>
                    Change
                  </button>
                )}
              </div>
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
                      {TEXTS.useDefault}
                    </button>
                  </div>
                </form>
              )}
              {runs[c.id] ? (
                <p class="t-small rpc-result" data-testid={`rpc-runs-${c.id}`} data-runs={runs[c.id]}>
                  {runsText(runs[c.id])}
                </p>
              ) : (
                inUse && (
                  <p class="t-small rpc-more">
                    <button type="button" class="btn btn--quiet" data-testid={`rpc-test-${c.id}`} onClick={() => testEndpoint(c.id)}>
                      {TEXTS.runsTest}
                    </button>
                  </p>
                )
              )}
              {/* the member's own endpoint can't, or didn't answer: the public default, tested on a click (#96) */}
              {(runs[c.id] === 'no' || runs[c.id] === 'unknown') && urls[c.id] && !sameEndpoint(urls[c.id], c.defaultRpc) && !defaults[c.id] && (
                <p class="t-small rpc-more">
                  <button type="button" class="btn btn--quiet" data-testid={`rpc-test-default-${c.id}`} onClick={() => testDefault(c)}>
                    {TEXTS.defaultTest(host(c.defaultRpc))}
                  </button>
                </p>
              )}
              {defaults[c.id] && (runs[c.id] === 'no' || runs[c.id] === 'unknown') && (
                <p class="t-small rpc-more" data-testid={`rpc-default-${c.id}`} data-runs={defaults[c.id]}>
                  {defaultText(defaults[c.id], host(c.defaultRpc), runs[c.id] === 'no')}
                  {defaults[c.id] !== 'checking' && defaults[c.id] !== 'no' && defaults[c.id] !== 'unknown' && editing !== c.id && (
                    <>
                      {' '}
                      <button type="button" class="btn btn--quiet" data-testid={`rpc-use-default-${c.id}`} onClick={() => save(c.id, null)} disabled={act.busy}>
                        {TEXTS.useDefault}
                      </button>
                    </>
                  )}
                </p>
              )}
            </dd>
          </div>
        ))}
        <p class="t-muted t-small" data-testid="rpc-runs-means">
          <Term tip={TEXTS.runsMeans}>Why run it ahead of time?</Term>
          {' · '}
          <Term tip="An RPC URL may hold an API key: the app shows only its host.">Only its host shows</Term>
        </p>
        <ErrorLine error={act.error} />
        <Progress step={act.step} />
      </Panel>
      <RelayerSetting safeService={safeOn} />
      <OutsideServices at={props.at} ready={Object.keys(urls).length > 0} onFlip={(id, on) => id === SAFE_SERVICE_ID && setSafeOn(on)} />
      <LockSettings />
      <AddressBookSetting />
      <WarningListsSetting />
      <BrowserStorage stored={stored} />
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
const origin = (u: string) => {
  try {
    return new URL(u).origin
  } catch {
    return u
  }
}

/** `text` with each of `codes` in it set as code: a host in the queues' sentences. */
function withCode(text: string, codes: string[]) {
  const parts: ComponentChildren[] = []
  let rest = text
  for (;;) {
    const at = codes.map((c) => ({ c, i: c ? rest.indexOf(c) : -1 })).filter((x) => x.i >= 0).sort((a, b) => a.i - b.i)[0]
    if (!at) break
    parts.push(rest.slice(0, at.i), <code key={parts.length}>{at.c}</code>)
    rest = rest.slice(at.i + at.c.length)
  }
  parts.push(rest)
  return parts
}

/** Where proposals and confirmations go, as the queues do it (lib/queues.ts, queueHosts): the
 * relayer's queue, and Safe's Transaction Service while it is switched on (`safeService`), on the
 * chains it runs on. */
function QueueHosts(props: { relayer: string; safeService: boolean | undefined }) {
  const q = queueHosts(enabledChains(), props.relayer, props.safeService)
  return (
    <p class="t-small" data-testid="queue-hosts" data-queues={q.two ? 'two' : 'one'}>
      <Term tip={withCode(q.text, q.codes)}>{q.two ? 'Signatures go to two queues' : 'Signatures go to its queue'}</Term>
    </p>
  )
}

/** The relayer that sets up the owner on a chain (lib/relayer.ts), and keeps the queue that
 * signatures reach first (lib/queues.ts). `safeService`: whether Safe's service is switched on. */
function RelayerSetting(props: { safeService: boolean | undefined }) {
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
        <Term tip="It sets up your Winterlock signer on a chain and sends transactions; the Safe pays it back. It also keeps your admin operations, which a browser reads before it pairs.">What it does</Term>:{' '}
        <code data-testid="relayer-url">{url}</code>{' '}
        {!editing && (
          <button type="button" class="btn btn--quiet" data-testid="relayer-edit" onClick={() => (setDraft(url), setEditing(true))}>
            Change
          </button>
        )}
      </p>
      {url && <QueueHosts relayer={url} safeService={props.safeService} />}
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

/** Scrolls to a part of Settings, `networks`, `relayer` or an outside service's id, and marks it for
 * a moment; a service's switch takes the focus. */
function reveal(at: string) {
  const el = document.querySelector<HTMLElement>(`[data-testid="${at === 'networks' || at === 'relayer' ? `${at}-panel` : `service-${at}`}"]`)
  if (!el) return
  el.scrollIntoView({ block: 'center' })
  el.querySelector<HTMLElement>('[role="switch"]')?.focus({ preventScroll: true })
  el.removeAttribute('data-shown')
  void el.offsetWidth
  el.setAttribute('data-shown', '')
  setTimeout(() => el.removeAttribute('data-shown'), 2000)
}

/** Every service outside this browser that the app talks to (lib/services.ts), in the privacy
 * page's order: what it gets and when, the rest behind a fold, and a switch where the member may
 * turn it off. Once it and the panels above it are `ready`, it scrolls to the part `at` names. */
function OutsideServices(props: { at?: string; ready: boolean; onFlip?: (id: string, on: boolean) => void }) {
  const app = useApp()
  const [on, setOn] = useState<Record<string, boolean>>({})
  const [saved, setSaved] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  // the relayer this browser uses, read again when a fold opens (Relayer, above, can change it)
  const [relayer, setRelayer] = useState<string | null>(null)
  const [beforeRule, setBeforeRule] = useState(false)
  const readRelayer = () => relayerUrl(app.env.db).then(setRelayer, () => {})
  useEffect(() => {
    ;(async () => {
      const o: Record<string, boolean> = {}
      for (const s of SERVICES) o[s.id] = await serviceOn(app.env.db, s.id)
      setOn(o)
    })()
    readRelayer()
    holdsTreeBeforeRule(app.env.db).then(setBeforeRule, () => {})
  }, [])
  const otherRelayer = relayer !== null && origin(relayer) !== origin(DEFAULT_RELAYER)
  const loaded = Object.keys(on).length > 0
  useEffect(() => {
    if (props.at && props.ready && loaded) reveal(props.at)
  }, [props.at, props.ready, loaded])
  useEffect(() => {
    if (!saved) return
    const t = setTimeout(() => setSaved(null), 2500)
    return () => clearTimeout(t)
  }, [saved, on])
  async function flip(s: OutsideService, value: boolean) {
    try {
      await setServiceOn(app.env.db, s.id, value)
      setOn((o) => ({ ...o, [s.id]: value }))
      props.onFlip?.(s.id, value)
      setSaved(s.id)
      setError(null)
    } catch (e) {
      setError(short(e))
    }
  }
  const whenOff = (s: OutsideService) => (beforeRule && s.whenOffBeforeRule ? `${s.whenOff} ${s.whenOffBeforeRule}` : s.whenOff)
  const entry = (s: OutsideService) => {
    const isOn = on[s.id] ?? s.defaultOn
    return (
      <div key={s.id} class="service" data-testid={`service-${s.id}`} data-on={String(isOn)}>
        <h3>{s.name}</h3>
        <p class="t-small" data-testid={`service-gets-${s.id}`}>
          {s.switchable && !isOn && s.getsOff ? s.getsOff : s.gets}
        </p>
        {s.switchable && on[s.id] !== undefined && (
          <div class="switch-row">
            <Switch testid={`service-switch-${s.id}`} checked={isOn} onChange={(on) => flip(s, on)}>
              Use {s.name}
            </Switch>
            <span class="saved t-small" role="status" data-testid={`service-saved-${s.id}`}>
              {saved === s.id ? 'Saved' : ''}
            </span>
          </div>
        )}
        {s.instead && (
          <p class="t-small t-muted">
            {s.instead}
            {s.chosenAt && (
              <>
                {' '}
                <button type="button" class="btn btn--quiet" data-testid={`service-to-${s.chosenAt.at}`} onClick={() => reveal(s.chosenAt!.at)}>
                  {s.chosenAt.label}
                </button>
              </>
            )}
          </p>
        )}
        {s.switchable && !isOn && s.whenOff && (
          <p class="t-small" data-testid={`service-off-${s.id}`}>
            While it is off: {whenOff(s)}
          </p>
        )}
        <details class="t-small" data-testid={`service-more-${s.id}`} onToggle={s.defaultKeeps ? readRelayer : undefined}>
          <summary aria-label={`More about ${s.name}`}>More</summary>
          {s.defaultKeeps ? (
            // the relayer's: what it does, then what the default one keeps, each a list; another
            // relayer named in Settings is said first
            <>
              {otherRelayer && <p data-testid="service-other-relayer">{TEXTS.otherRelayer(host(relayer!))}</p>}
              <h4 data-testid={`service-does-${s.id}`}>{TEXTS.relayerDoes}</h4>
              <ul>
                {s.more.map((m) => (
                  <li key={m}>{m}</li>
                ))}
              </ul>
              <h4 data-testid={`service-keeps-${s.id}`}>{TEXTS.relayerKeeps(host(DEFAULT_RELAYER))}</h4>
              <ul>
                {s.defaultKeeps.map((m) => (
                  <li key={m}>{m}</li>
                ))}
              </ul>
            </>
          ) : (
            s.more.map((m) => <p key={m}>{m}</p>)
          )}
          {s.switchable && isOn && s.whenOff && <p>While it is off: {whenOff(s)}</p>}
        </details>
      </div>
    )
  }
  return (
    <Panel title="Outside services" testid="services-panel">
      <p class="t-small" data-testid="services-intro">
        Everything Winterlock sends outside this browser.{' '}
        <Term tip="These are all the services outside this browser that Winterlock sends anything to, and what the sites you connect get. Each service sees your IP address when it is asked.">
          Each sees your IP address
        </Term>
      </p>
      <p class="t-small" data-testid="services-privacy">
        This list, and what stays in this browser, is also on the{' '}
        <a href={PRIVACY_PAGE} target="_blank" rel="noopener noreferrer" data-testid="privacy-link">
          privacy page
        </a>
        .
      </p>
      {SERVICES.map(entry)}
      {entry(CONNECTED_SITES)}
      <p class="t-small t-muted" data-testid="services-besides">
        Besides them, your board or phone gets requests over USB or QR codes, not over the internet, and links to a block explorer or to Safe’s app open only when you click them.
      </p>
      <ErrorLine error={error} />
    </Panel>
  )
}
