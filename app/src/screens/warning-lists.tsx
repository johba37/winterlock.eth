// The warning lists on the screens (lib/warning-lists.ts): the warning, which names the list and its
// date; "hold to continue" for a site's request; a short note next to a connected site; and the
// lists and the allowlist in Settings.

import type { ComponentChildren } from 'preact'
import { useEffect, useState } from 'preact/hooks'
import { useApp } from '../app'
import { type Ask, reject } from '../lib/dapp-ext'
import { decode, safeTx } from '../lib/safe'
import { type Allowed, type Hit, type ListMeta, SECURITY_CONTACT, activeLists, allow, allowlist, indexLists, listHits, targetsOf, unallow } from '../lib/warning-lists'
import { HoldButton, Panel } from '../ui'

/** The listings of a site and of addresses, read again when they change; null until read. */
export function useListHits(site: string | null | undefined, addresses: string[]): { hits: Hit[] | null; refresh: () => void } {
  const app = useApp()
  const [hits, setHits] = useState<Hit[] | null>(null)
  const [n, setN] = useState(0)
  const key = `${site ?? ''}|${addresses.join(',')}`
  useEffect(() => {
    let live = true
    listHits(app.env.db, { site, addresses })
      .then((h) => live && setHits(h))
      .catch(() => live && setHits([]))
    return () => {
      live = false
    }
  }, [key, n])
  return { hits, refresh: () => setN((x) => x + 1) }
}

/** The warnings for `hits`, each with where to report a false listing and a way to stop it here. */
export function ListWarning(props: { hits: Hit[]; onAllowed: (h: Hit) => void }) {
  const app = useApp()
  if (!props.hits.length) return null
  return (
    <div data-testid="listed-warnings">
      {props.hits.map((h) => (
        <div key={`${h.kind}${h.value}${h.entry}${h.list.name}`} data-testid="listed" data-kind={h.kind} data-value={h.value}>
          <p class="error small">
            <code>{h.value}</code> is on the {h.list.name} warning list
            {h.entry !== h.value && (
              <>
                , under <code>{h.entry}</code>
              </>
            )}{' '}
            (updated {h.list.date}). Winterlock hasn’t checked this listing itself.
          </p>
          <p class="small" data-testid="listed-report">
            Listed by mistake? Report it{' '}
            {h.list.dispute && (
              <>
                <a href={h.list.dispute} target="_blank" rel="noreferrer noopener">
                  to {h.list.name}
                </a>{' '}
                or{' '}
              </>
            )}
            <a href={SECURITY_CONTACT} target="_blank" rel="noreferrer noopener">
              to Winterlock’s security contact
            </a>
            .
          </p>
          <div class="actions row">
            <HoldButton
              label={`Hold to stop warning about this ${h.kind === 'site' ? 'site' : 'address'}`}
              tone="secondary"
              testid="listed-allow"
              onDone={() => {
                allow(app.env.db, h)
                  .then(() => props.onAllowed(h))
                  .catch(() => {})
              }}
            />
          </div>
        </div>
      ))}
    </div>
  )
}

/** A site's request with listings: the warning, then "hold to continue" or reject, before `children`
 * (the request) show. Without listings, `children` straight away. */
function ListGate(props: { site: string | null; addresses: string[]; onReject: () => void; children: ComponentChildren }) {
  const { hits, refresh } = useListHits(props.site, props.addresses)
  const [passed, setPassed] = useState(false)
  if (hits === null) return null
  if (!hits.length) return <>{props.children}</>
  return (
    <>
      <Panel title="On a warning list" tone="warn" testid="listed-panel">
        <ListWarning hits={hits} onAllowed={refresh} />
        {!passed && (
          <div class="actions row">
            <HoldButton label="Hold to continue anyway" tone="danger" testid="listed-continue" onDone={() => setPassed(true)} />
            <button type="button" class="secondary" data-testid="dapp-reject" onClick={props.onReject}>
              Reject
            </button>
          </div>
        )}
      </Panel>
      {passed && props.children}
    </>
  )
}

/** The addresses in typed data the member is asked to sign: its domain and message, as shown. */
const ADDRESS = /0x[0-9a-fA-F]{40}(?![0-9a-fA-F])/g
function typedAddresses(a: Ask): string[] {
  if (a.want.kind !== 'message' || !a.want.view.typed) return []
  const t = a.want.view.typed
  return `${t.domain.map(([, v]) => v).join(' ')} ${t.message}`.match(ADDRESS) ?? []
}

/** A site's request (dapp-ask.tsx), checked against the lists: the site, and the addresses its
 * transaction's decoded calls name or its typed data shows. A dapp through WalletConnect is checked
 * by the URL it gives for itself. */
export function AskListGate(props: { a: Ask; children: ComponentChildren }) {
  const a = props.a
  let addresses: string[] = []
  if (a.want.kind === 'tx' && a.site) addresses = targetsOf(decode(safeTx({ ...a.want.call, nonce: 0n }), a.site.safe).decoded)
  else addresses = typedAddresses(a)
  return (
    <ListGate site={a.origin} addresses={addresses} onReject={() => reject(a)}>
      {props.children}
    </ListGate>
  )
}

/** A short note next to a connected site that a list names. */
export function ListedNote(props: { site: string }) {
  const { hits } = useListHits(props.site, [])
  if (!hits?.length) return null
  return (
    <span class="error small" data-testid="listed-note">
      {' '}
      On the {hits[0].list.name} warning list (updated {hits[0].list.date}).
    </span>
  )
}

/** Settings: the lists this browser checks against, and the sites and addresses it doesn't warn about. */
export function WarningListsSetting() {
  const app = useApp()
  const [lists, setLists] = useState<ListMeta[] | null>(null)
  const [allowed, setAllowed] = useState<Allowed[]>([])
  const [k, setK] = useState(0)
  useEffect(() => {
    ;(async () => {
      setLists(indexLists(await activeLists(app.env.db)).lists)
      setAllowed(await allowlist(app.env.db))
    })().catch(() => {})
  }, [k])
  return (
    <Panel title="Warning lists" testid="warning-lists">
      <p class="small">
        A site that connects, the address you send to, and the addresses a transaction calls are checked against the warning lists Winterlock carries. The check runs in this browser: nothing is
        sent anywhere for it. A warning names its list; Winterlock hasn’t checked the listings itself.
      </p>
      {lists?.length === 0 && (
        <p class="muted small" data-testid="warning-lists-none">
          This version carries no list yet, and it downloads none.
        </p>
      )}
      {lists?.map((l) => (
        <p key={l.name + l.date} class="small" data-testid="warning-list">
          <strong>{l.name}</strong>, updated {l.date}: {l.domainCount} {l.domainCount === 1 ? 'site' : 'sites'} and {l.addressCount} {l.addressCount === 1 ? 'address' : 'addresses'}
          {l.license ? `, ${l.license}` : ''}
          {l.source && (
            <>
              {' '}
              (
              <a href={l.source} target="_blank" rel="noreferrer noopener">
                source
              </a>
              )
            </>
          )}
          .
        </p>
      ))}
      {allowed.length > 0 && (
        <>
          <p class="small">Not warned about in this browser:</p>
          {allowed.map((x) => (
            <p key={x.kind + x.value} class="small row" data-testid="allowed" data-value={x.value}>
              <code>{x.value}</code>{' '}
              <button
                type="button"
                class="secondary"
                data-testid="unallow"
                onClick={async () => {
                  await unallow(app.env.db, x.kind, x.value)
                  setK(k + 1)
                }}
              >
                Warn again
              </button>
            </p>
          ))}
        </>
      )}
    </Panel>
  )
}
