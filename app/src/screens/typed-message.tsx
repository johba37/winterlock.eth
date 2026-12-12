// A site's typed data (EIP-712) on the message screen (screens/dapp-ask.tsx), #80 and #81: one plain
// summary, then the rest folded. A permit's summary is its approval (screens/approvals.tsx,
// PermitView); other typed data shows its fields with their values named (lib/typed-view.ts). The
// typed data as the site sent it, and the bundled ERC-7730 registry's reading of it, are in one
// fold under that, whole, with no scroll box of their own inside the panel.

import { type ComponentChildren, Fragment } from 'preact'
import { useEffect, useState } from 'preact/hooks'
import type { Address } from 'viem'
import { readTyped, registry, registryName } from '../lib/erc7730'
import type { MessageView } from '../lib/dapp-ext'
import { MAX_ROWS, type Row, type Value, cut, domainRows, messageRows } from '../lib/typed-view'
import { ShortAddr } from '../ui'
import { type PermitReads, PermitView } from './approvals'
import { Readable } from './readable'

type Typed = NonNullable<MessageView['typed']>

/** The sentences #80 and #81 added here, in one place (wl-market reads them). */
export const TEXTS = {
  /** above the fields (data-testid="typed-kind") */
  kind: 'Typed data (EIP-712),',
  /** the fields' two groups (data-testid="typed-fields") */
  domain: 'Who checks it (domain)',
  message: (primaryType: string) => `The message (${primaryType})`,
  /** values named (data-testid="typed-value", data-kind) */
  ownWallet: 'your wallet',
  ownSafe: 'this Safe',
  unlimited: 'unlimited (the largest number it can hold)',
  /** more fields than the list shows (data-testid="typed-cut") */
  cut: `More fields than the ${MAX_ROWS} shown: all of them are in the typed data in full, below.`,
  /** the fold (data-testid="typed-raw") */
  fold: 'The typed data in full',
  foldRead: 'The typed data in full, and the ERC-7730 registry’s reading of it',
  /** above the JSON, in the fold (data-testid="typed-json") */
  raw: 'As the site sent it',
}

/** One value as the list shows it; the value as sent in its title. */
function ValueView(props: { v: Value; wallet: boolean; name?: (a: Address) => string | undefined }) {
  const v = props.v
  switch (v.kind) {
    case 'text':
      return <>{v.text}</>
    case 'number':
      return <code>{v.raw}</code>
    case 'unlimited':
      return <strong title={v.raw}>{TEXTS.unlimited}</strong>
    case 'date':
      return <span title={v.raw}>{v.date}</span>
    case 'chain':
      return <span title={v.raw}>{v.name}</span>
    case 'address': {
      const name = v.own ? (props.wallet ? TEXTS.ownWallet : TEXTS.ownSafe) : (v.name ?? props.name?.(v.address))
      return (
        <>
          {name && <strong>{name}</strong>} <ShortAddr value={v.address} />
        </>
      )
    }
    case 'bytes':
      return v.size > 32 ? (
        <code title={v.hex}>
          {v.hex.slice(0, 18)}…{v.hex.slice(-8)} ({v.size} bytes)
        </code>
      ) : (
        <code>{v.hex}</code>
      )
    case 'bool':
      return <code>{String(v.value)}</code>
    case 'odd':
      return <code>{v.raw}</code>
  }
}

/** A heading across both columns: a group, a struct or an array, its fields under it. */
function Heading(props: { children: ComponentChildren; depth?: number }) {
  return <dt style={{ gridColumn: '1 / -1', paddingLeft: props.depth && props.depth > 1 ? `${props.depth - 1}rem` : undefined }}>{props.children}</dt>
}

function Rows(props: { rows: Row[]; wallet: boolean; name?: (a: Address) => string | undefined }) {
  return (
    <>
      {props.rows.map((r, i) =>
        r.value ? (
          <Fragment key={i}>
            <dt style={r.depth > 1 ? { paddingLeft: `${r.depth - 1}rem` } : undefined}>{r.label}</dt>
            <dd data-testid="typed-value" data-field={r.label} data-kind={r.value.kind}>
              <ValueView v={r.value} wallet={props.wallet} name={props.name} />
            </dd>
          </Fragment>
        ) : (
          <Heading key={i} depth={r.depth}>
            {r.label}
          </Heading>
        ),
      )}
    </>
  )
}

/** The typed data's domain and message, their values named. */
export function TypedFields(props: { typed: Typed; safe: Address; wallet: boolean; name?: (a: Address) => string | undefined }) {
  const td = props.typed.data
  if (!td) return null
  const domain = domainRows(td.domain as Record<string, unknown>, props.safe)
  const message = messageRows(td.types as Record<string, unknown>, td.primaryType, td.message, props.safe)
  return (
    <>
      <dl class="kv t-small" data-testid="typed-fields">
        {domain.length > 0 && (
          <>
            <Heading>
              <strong>{TEXTS.domain}</strong>
            </Heading>
            <Rows rows={domain} wallet={props.wallet} name={props.name} />
          </>
        )}
        <Heading>
          <strong>{TEXTS.message(props.typed.primaryType)}</strong>
        </Heading>
        <Rows rows={message} wallet={props.wallet} name={props.name} />
      </dl>
      {cut(message) && (
        <p class="t-muted t-small" data-testid="typed-cut">
          {TEXTS.cut}
        </p>
      )}
    </>
  )
}

/**
 * A site's typed data on the message screen: the summary (a permit's approval, or the fields named),
 * and the fold with the typed data in full and the registry's reading. `open`: everything shown,
 * nothing folded (a refused request's data, itself in a fold).
 */
export function TypedMessage(props: { typed: Typed; chain: number; safe: Address; wallet: boolean; who: 'site' | 'dapp'; reads: PermitReads; open?: boolean }) {
  const t = props.typed
  // the registry: names of contracts in the fields, and whether it reads this message (the fold says so)
  const [reg, setReg] = useState<Awaited<ReturnType<typeof registry>> | null>(null)
  useEffect(() => {
    let live = true
    registry().then(
      (r) => live && setReg(r),
      () => {},
    )
    return () => {
      live = false
    }
  }, [])
  const name = reg ? (a: Address) => registryName(reg, props.chain, a) : undefined
  const read = !!reg && !!t.data && 'reading' in readTyped(reg, props.chain, props.safe, t.data)
  const kind = (
    <p class="t-small" data-testid="typed-kind">
      {TEXTS.kind} <strong>{t.primaryType}</strong>
    </p>
  )
  const fields = <TypedFields typed={t} safe={props.safe} wallet={props.wallet} name={name} />
  const raw = <pre class="sign-msg__body whole">{t.message}</pre>
  if (props.open)
    return (
      <>
        {kind}
        {fields}
        <p class="t-muted t-small" data-testid="typed-json">
          {TEXTS.raw}
        </p>
        {raw}
      </>
    )
  return (
    <>
      {t.permit ? (
        <PermitView permit={t.permit} chain={props.chain} safe={props.safe} reads={props.reads} wallet={props.wallet} who={props.who} />
      ) : (
        <>
          {kind}
          {fields}
        </>
      )}
      <details data-testid="typed-raw" data-read={read ? 'yes' : 'no'}>
        <summary class="t-small">{read ? TEXTS.foldRead : TEXTS.fold}</summary>
        <div class="fold">
          {t.permit && (
            <>
              {kind}
              {fields}
            </>
          )}
          <p class="t-muted t-small" data-testid="typed-json">
          {TEXTS.raw}
        </p>
          {raw}
          {t.data && <Readable chain={props.chain} safe={props.safe} typed={t.data} />}
        </div>
      </details>
    </>
  )
}
