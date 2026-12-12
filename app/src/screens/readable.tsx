// What a transaction's calls or a typed message are meant to do, beyond the app's own decoder
// (safe.ts, Describe): the bundled ERC-7730 registry's description where one binds the contract
// (lib/erc7730.ts), else names for the function's selector (lib/selectors.ts), and the names of
// the addresses it shows (lib/ens.ts over the member's RPC, and the registry). One block, under
// the decoded transaction on the transaction screen and on a site's request
// (screens/transaction.tsx, screens/dapp-ask.tsx). It says nothing where it has nothing to add.

import { Fragment } from 'preact'
import { useEffect, useState } from 'preact/hooks'
import type { Address } from 'viem'
import { useApp } from '../app'
import { ctxFor, short } from '../lib/chain'
import { ENS_RESOLVER, ensName } from '../lib/ens'
import { type Line, type Reading, type Registry, type Result, type Shown, type TokenMeta, type TypedData, notReadWhy, readTyped, registry, registryName, registryOwner } from '../lib/erc7730'
import { printable } from '../lib/dapp'
import { tokenInfo } from '../lib/flows'
import { type CallName, type Part, addressesIn, addressesOfTx, callNames, parts, selectorOf, tokensIn } from '../lib/readable'
import { type Guess, bundledSelectors, guesses, lookUpNames } from '../lib/selectors'
import { type SafeTx, formatUnits } from '../lib/safe'
import { SELECTOR_SERVICE_ID, serviceOn } from '../lib/services'
import { isSoloSafe } from '../lib/solo'

/** The sentences #80 changed here, in one place (wl-market reads them). */
export const TEXTS = {
  /** after a registry's name for an address (data-testid="readable-name"): the contract's name
   * only, its owner in words beside it */
  inRegistry: (owner?: string) => (owner ? ` (in the registry, which names ${owner} as its owner)` : ' (in the registry)'),
  /** the Safe the block is for, in a reading's values (data-testid="readable-value") */
  self: (wallet: boolean) => (wallet ? ' (your wallet)' : ' (this Safe)'),
}

interface Found {
  parts: Part[]
  /** a typed message's reading, or why there is none */
  typed: Result | null
  /** every address shown, for names */
  addresses: Address[]
  tokens: Address[]
}

/** The block for a Safe transaction (`tx`) or a typed message (`typed`) of `safe` on `chain`.
 * `onNames`: what it says of each raw call (lib/readable.ts, callNames), for the decoded list above
 * it and its warnings: a description or a guess wins over "can't say what it does" (#76, #78). */
export function Readable(props: { chain: number; safe: Address; tx?: SafeTx; typed?: TypedData; onNames?: (names: Map<string, CallName>) => void }) {
  const app = useApp()
  const [reg, setReg] = useState<Registry | null>(null)
  const [found, setFound] = useState<Found | null>(null)
  const [tokens, setTokens] = useState<Record<string, TokenMeta | null>>({})
  const [names, setNames] = useState<Record<string, string>>({})
  const [looked, setLooked] = useState<Record<string, Guess[] | string>>({})
  // the screens make a new object on each render: the effect follows the content
  const txKey = props.tx ? `${props.tx.to} ${props.tx.value} ${props.tx.operation} ${props.tx.data}` : ''

  useEffect(() => {
    let live = true
    ;(async () => {
      const [r, list] = await Promise.all([registry(), bundledSelectors()])
      const ps = props.tx ? parts(r, list, props.chain, props.safe, props.tx) : []
      const typed = props.typed ? readTyped(r, props.chain, props.safe, props.typed) : null
      const readings = [...ps.map((p) => p.result), ...(typed ? [typed] : [])].flatMap((x) => ('reading' in x ? [x.reading] : []))
      const addresses = new Set<Address>([...(props.tx ? addressesOfTx(props.tx, props.safe) : []), ...ps.map((p) => p.to), ...readings.flatMap(addressesIn)])
      const f: Found = { parts: ps, typed, addresses: [...addresses].filter((a) => a.toLowerCase() !== props.safe.toLowerCase()), tokens: [...new Set(readings.flatMap(tokensIn))] }
      if (!live) return
      setReg(r)
      setFound(f)
      // tokens and ENS names over the member's RPC; a failure leaves the value unnamed
      const ctx = await ctxFor(app.env.db, props.chain).catch(() => null)
      if (!ctx && live) setTokens(Object.fromEntries(f.tokens.map((t) => [t.toLowerCase(), null])))
      if (ctx) {
        for (const t of f.tokens)
          tokenInfo(ctx, t).then(
            (m) => live && setTokens((x) => ({ ...x, [t.toLowerCase()]: m })),
            () => live && setTokens((x) => ({ ...x, [t.toLowerCase()]: null })),
          )
        if (ENS_RESOLVER[props.chain])
          for (const a of f.addresses)
            ensName(ctx, a).then((n) => {
              if (live && n) setNames((x) => ({ ...x, [a.toLowerCase()]: n }))
            })
      }
      // names for selectors nothing bundled names, once the member has switched the lookup on
      const unnamed = ps.filter((p) => !('reading' in p.result) && !p.guesses.length && selectorOf(p.data))
      if (unnamed.length && (await serviceOn(app.env.db, SELECTOR_SERVICE_ID))) {
        for (const p of unnamed)
          lookUpNames(app.env.db, p.data).then(
            (list) => live && setLooked((x) => ({ ...x, [p.data]: guesses(list, p.data) })),
            (e) => live && setLooked((x) => ({ ...x, [p.data]: e instanceof Error ? e.message : String(e) })),
          )
      }
    })()
    return () => {
      live = false
    }
  }, [props.chain, props.safe, txKey, props.typed])

  // the list of calls above says what this block says of them
  useEffect(() => {
    if (found) props.onNames?.(callNames(found.parts, looked))
  }, [found, looked])

  if (!found || !reg) return null
  const named = found.addresses.flatMap((a) => {
    const ens = names[a.toLowerCase()]
    const r = registryName(reg, props.chain, a)
    return ens || r ? [{ a, ens, r, owner: registryOwner(reg, props.chain, a) }] : []
  })
  const typed = found.typed
  const readings = found.parts.some((p) => 'reading' in p.result) || (typed && 'reading' in typed)
  if (!found.parts.length && !(typed && ('reading' in typed || typed.why === 'no-fit')) && !named.length) return null
  const owner = app.adminDevice?.owner
  const ctx: Ctx = { safe: props.safe, wallet: !!owner && isSoloSafe(props.safe, owner as Address), tokens, names, reg, chain: props.chain }
  return (
    <div class="readable" data-testid="readable">
      {found.parts.map((p, i) => (
        <PartView key={i} p={p} ctx={ctx} looked={looked[p.data]} />
      ))}
      {typed && 'reading' in typed && (
        <div data-testid="readable-message">
          <ReadingView r={typed.reading} ctx={ctx} />
        </div>
      )}
      {typed && 'why' in typed && typed.why === 'no-fit' && (
        <p class="small" data-testid="readable-why">
          The registry describes this contract’s messages, but its description doesn’t fit this one ({typed.detail}).
        </p>
      )}
      {readings && (
        <p class="muted small" data-testid="readable-source">
          From the ERC-7730 registry that comes with this version of Winterlock: what the call or message is meant to do, in the words of its description. It doesn’t show that the contract does that.
        </p>
      )}
      {named.length > 0 && (
        <div class="small" data-testid="readable-names">
          <p class="muted">Names of the addresses:</p>
          <ul>
            {named.map(({ a, ens, r, owner }) => (
              <li key={a} data-testid="readable-name" data-address={a}>
                <code>{a}</code>
                {ens && (
                  <>
                    {' '}
                    <strong>{ens}</strong> (its ENS name, chosen by whoever controls the address)
                  </>
                )}
                {r && (
                  <>
                    {' '}
                    <strong>{r}</strong>
                    <span class="muted">{TEXTS.inRegistry(owner)}</span>
                  </>
                )}
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  )
}

interface Ctx {
  safe: Address
  /** the Safe is the member's own: "your wallet" */
  wallet: boolean
  chain: number
  reg: Registry
  tokens: Record<string, TokenMeta | null>
  names: Record<string, string>
}

function PartView(props: { p: Part; ctx: Ctx; looked?: Guess[] | string }) {
  const { p, ctx } = props
  const sel = selectorOf(p.data)
  return (
    <div class="readable-part" data-testid="readable-part" data-read={'reading' in p.result ? 'yes' : 'no'}>
      {p.where && <p class="small mono">{p.where}</p>}
      {'reading' in p.result ? (
        <ReadingView r={p.result.reading} ctx={ctx} />
      ) : (
        <>
          <p class="small" data-testid="readable-why">
            {p.operation === 1 ? 'A delegatecall: the contract’s code runs as the Safe itself, so a description of calls to it doesn’t apply.' : notReadWhy(p.result)}
          </p>
          {p.guesses.length > 0 && <GuessView guesses={p.guesses} from="the list that comes with Winterlock" />}
          {Array.isArray(props.looked) && props.looked.length > 0 && <GuessView guesses={props.looked} from="4byte.directory, where anyone can add a name" />}
          {Array.isArray(props.looked) && props.looked.length === 0 && (
            <p class="small muted" data-testid="readable-lookup-none">
              4byte.directory has no name for <code>{sel}</code> that fits this call.
            </p>
          )}
          {typeof props.looked === 'string' && (
            <p class="small error" data-testid="readable-lookup-error">
              {props.looked}
            </p>
          )}
          {!p.guesses.length && props.looked === undefined && sel && (
            <p class="small muted" data-testid="readable-unnamed">
              No list that comes with Winterlock names the function <code>{sel}</code>.
            </p>
          )}
        </>
      )}
    </div>
  )
}

function GuessView(props: { guesses: Guess[]; from: string }) {
  return (
    <div class="small" data-testid="readable-guess">
      <p>
        <span class="tag amber">guess</span> {props.guesses.length === 1 ? 'Its selector fits' : 'Its selector fits each of'}{' '}
        {props.guesses.map((g, i) => (
          <Fragment key={g.signature}>
            {i > 0 && ', '}
            <code>{g.signature}</code>
          </Fragment>
        ))}
        , from {props.from}. A different function can have the same selector, and a function of this name can do anything: this is a guess at the function’s name, not what the contract does.
      </p>
      {props.guesses.length === 1 && props.guesses[0].args.length > 0 && (
        <dl class="kv">
          {props.guesses[0].args.map((a, i) => (
            <Fragment key={i}>
              <dt>{a.type}</dt>
              <dd>
                <code>{a.value}</code>
              </dd>
            </Fragment>
          ))}
        </dl>
      )}
    </div>
  )
}

function ReadingView(props: { r: Reading; ctx: Ctx }) {
  const { r, ctx } = props
  return (
    <div data-testid="readable-reading">
      <p>
        <span class="tag">ERC-7730</span> <strong data-testid="readable-intent">{r.intent || 'No intent given'}</strong>, {r.who ? <strong>{r.who}</strong> : 'the contract'} at{' '}
        <code>{short(r.to)}</code>
      </p>
      {r.lines.length > 0 && (
        <dl class="kv small">
          {r.lines.map((l, i) => (
            <LineView key={i} l={l} ctx={ctx} />
          ))}
        </dl>
      )}
      {r.warnings.length > 0 && (
        <ul class="warnings small">
          {r.warnings.map((w) => (
            <li key={w}>{w}</li>
          ))}
        </ul>
      )}
    </div>
  )
}

function LineView(props: { l: Line; ctx: Ctx }) {
  const { l, ctx } = props
  const pad = l.depth ? { paddingLeft: `${l.depth}rem` } : undefined
  if (l.shown.kind === 'text' && l.shown.text === '')
    return (
      <>
        <dt style={pad}>
          <strong>{l.label}</strong>
        </dt>
        <dd />
      </>
    )
  return (
    <>
      <dt style={pad}>{l.label}</dt>
      <dd data-testid="readable-value">
        <ShownView s={l.shown} ctx={ctx} />
      </dd>
    </>
  )
}

function ShownView(props: { s: Shown; ctx: Ctx }) {
  const { s, ctx } = props
  switch (s.kind) {
    case 'text':
      return <>{s.text}</>
    case 'address': {
      const self = s.address.toLowerCase() === ctx.safe.toLowerCase()
      const ens = ctx.names[s.address.toLowerCase()]
      const r = registryName(ctx.reg, ctx.chain, s.address)
      return (
        <>
          <code>{s.address}</code>
          {self ? (
            TEXTS.self(ctx.wallet)
          ) : (
            <>
              {ens && <> (ENS: {ens})</>}
              {r && <> (registry: {r})</>}
            </>
          )}
        </>
      )
    }
    case 'amount': {
      // the chain's own currency: ETH on every chain the app has today; a chain with another currency needs its name here
      if (s.token === null) return <strong>{s.over ?? `${formatUnits(s.amount, 18)} ETH`}</strong>
      const known = s.token ? ctx.tokens[s.token.toLowerCase()] : null
      // a symbol from the description stays bare; one read from the token is the token's own claim, so the token is named beside it
      if (s.meta) return <strong>{s.over ? `${s.over} ${s.meta.symbol}` : `${formatUnits(s.amount, s.meta.decimals)} ${s.meta.symbol}`}</strong>
      if (known && s.token) {
        const symbol = printable(known.symbol, 20)
        return (
          <span data-testid="readable-token-own">
            <strong>{s.over ? `${s.over} ${symbol}` : `${formatUnits(s.amount, known.decimals)} ${symbol}`}</strong> (token <code>{s.token}</code>, the token’s own symbol)
          </span>
        )
      }
      if (s.token && known === undefined)
        return (
          <span class="muted">
            {s.over ?? formatUnits(s.amount, 0)} units of <code>{s.token}</code>, reading the token…
          </span>
        )
      return (
        <span data-testid="readable-unknown-token">
          {s.over ?? formatUnits(s.amount, 0)} {s.token ? <>units of the token <code>{s.token}</code></> : 'units of a token the description doesn’t name'}{' '}
          <span class="tag red">unknown token</span>
        </span>
      )
    }
    case 'ticker': {
      const known = ctx.tokens[s.token.toLowerCase()]
      const meta = s.meta ?? known
      if (!meta && known === undefined) return <code>{s.token}</code>
      return meta ? (
        <>
          {s.meta ? meta.symbol : printable(meta.symbol, 20)} <code>{s.token}</code>
        </>
      ) : (
        <>
          <code>{s.token}</code> <span class="tag red">unknown token</span>
        </>
      )
    }
    case 'call':
      return (
        <div style={{ paddingLeft: '0.75rem', borderLeft: '2px solid var(--frost)' }}>
          <ReadingView r={s.reading} ctx={ctx} />
        </div>
      )
    case 'raw-call':
      return (
        <details>
          <summary>
            Calls {s.to ? <code>{short(s.to)}</code> : 'a contract'}, function <code>{selectorOf(s.data) ?? 'none'}</code>: not read
          </summary>
          <p>{s.why}</p>
          <code class="small wrap">{s.data}</code>
        </details>
      )
  }
}
