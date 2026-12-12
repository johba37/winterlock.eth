// What a transaction's calls or a typed message are meant to do, beyond the app's own decoder
// (safe.ts, Describe): the bundled ERC-7730 registry's description where one binds the contract
// (lib/erc7730.ts), else names for the function's selector (lib/selectors.ts), and the names of
// the addresses it shows (lib/ens.ts over the member's RPC, and the registry). Read once per screen
// (useReadable): each call's description or guess goes with the call in the decoded list
// (CallReading, from Describe), and one block under the list says once where descriptions come
// from, with the names of the addresses and a typed message's description (ReadableBlock). It says
// nothing where it has nothing to add.

import { Fragment } from 'preact'
import { useEffect, useMemo, useState } from 'preact/hooks'
import { type Address, getAddress } from 'viem'
import { useApp } from '../app'
import { ctxFor, short } from '../lib/chain'
import { ENS_RESOLVER, ensName } from '../lib/ens'
import { type Line, type NotRead, type Reading, type Registry, type Result, type Shown, type TokenMeta, type TypedData, readTyped, registry, registryName, registryOwner } from '../lib/erc7730'
import { printable } from '../lib/dapp'
import { tokenInfo } from '../lib/flows'
import { type CallName, type Part, addressesIn, addressesOfTx, callKey, callNames, namedInline, parts, selectorOf, tokensIn } from '../lib/readable'
import { type Guess, bundledSelectors, guesses, lookUpNames } from '../lib/selectors'
import { type SafeTx, formatUnits } from '../lib/safe'
import { SELECTOR_SERVICE_ID, serviceOn } from '../lib/services'
import { isSoloSafe } from '../lib/solo'
import { ShortAddr, Term } from '../ui'

/** The sentences #78 and #80 changed here, in one place (wl-market reads them). */
export const TEXTS = {
  /** the tag before a description's intent (data-testid="readable-reading"), explained by `source` */
  tag: 'description',
  /** once per screen, under the calls (data-testid="readable-source") */
  source:
    'A “description” comes from the contract descriptions that ship with this version of Winterlock (the ERC-7730 registry): what a call or message is meant to do, in the words of whoever described the contract. It doesn’t show that the contract does that.',
  /** why a call has no description (data-testid="readable-why", data-why) */
  none: 'No description of this contract comes with Winterlock.',
  noFormat: 'The description of this contract doesn’t cover this function.',
  noFit: (detail: string) => `The description of this contract doesn’t fit this call (${detail}).`,
  delegatecall: (it: string) => `A delegatecall: the contract’s code runs as ${it} itself, so a description of calls to it doesn’t apply.`,
  /** after a registry's name for an address (data-testid="readable-name"): the contract's name
   * only, its owner in words beside it (#80) */
  inRegistry: (owner?: string) => (owner ? ` (in the registry, which names ${owner} as its owner)` : ' (in the registry)'),
  /** the tip of a registry's name beside its address (data-testid="readable-registry-name"): the
   * same, where the name shows with its address */
  registryTip: (owner?: string) =>
    owner ? `Its name in the registry that comes with Winterlock, which names ${owner} as its owner.` : 'Its name in the registry that comes with Winterlock.',
  /** an address that is the Safe the screen is about: "your wallet" for the member's own (#76) */
  self: (wallet: boolean) => (wallet ? ' (your wallet)' : ' (this Safe)'),
  /** a guess at the function's name (data-testid="readable-guess"), before and after its signatures */
  guessFits: (n: number) => (n === 1 ? 'The call’s first four bytes, the function’s selector, fit' : 'The call’s first four bytes, the function’s selector, fit each of'),
  guessFrom: (from: string) => `, from ${from}. Other functions can have the same selector, and a function of this name can do anything: this is a guess at the function’s name, not what the contract does.`,
  /** a guessed function's values (data-testid="guess-value"): "Value 1: 3 (a number, uint256)" */
  value: (i: number) => `Value ${i}`,
  kind: (type: string) =>
    /^u?int\d*$/.test(type) ? `a number, ${type}` : type === 'address' ? 'an address' : type === 'bool' ? 'true or false' : type === 'string' ? 'text' : /^bytes\d*$/.test(type) ? `bytes, ${type}` : type,
}

interface Found {
  parts: Part[]
  /** a typed message's reading, or why there is none */
  typed: Result | null
  /** every address shown, for names */
  addresses: Address[]
  /** the addresses whose names show beside them already (lib/readable.ts, namedInline) */
  inline: { ens: Set<string>; registry: Set<string> }
  tokens: Address[]
}

interface Ctx {
  safe: Address
  /** the Safe is the member's own wallet */
  wallet: boolean
  chain: number
  reg: Registry
  tokens: Record<string, TokenMeta | null>
  names: Record<string, string>
}

/** What a screen read of a transaction or a typed message: for the calls in its list and the block
 * under it. */
export interface Reads {
  found: Found
  ctx: Ctx
  /** the lookups' answers by the call's data (4byte.directory, once switched on) */
  looked: Record<string, Guess[] | string>
  /** what it says of each raw call, by callKey (lib/readable.ts): a description or a guess wins
   * over "can't say what it does" in the list, and a description drops "Not decoded" (#76, #78) */
  names: Map<string, CallName>
  /** each raw call's part, by callKey */
  byKey: Map<string, Part>
}

/** Reads a Safe transaction (`tx`) or a typed message (`typed`) of `safe` on `chain`, once per
 * screen: null until the registry is loaded. */
export function useReadable(chain: number, safe: Address, tx?: SafeTx, typed?: TypedData): Reads | null {
  const app = useApp()
  const [reg, setReg] = useState<Registry | null>(null)
  const [found, setFound] = useState<Found | null>(null)
  const [tokens, setTokens] = useState<Record<string, TokenMeta | null>>({})
  const [names, setNames] = useState<Record<string, string>>({})
  const [looked, setLooked] = useState<Record<string, Guess[] | string>>({})
  // the screens make a new object on each render: the effect follows the content
  const txKey = tx ? `${tx.to} ${tx.value} ${tx.operation} ${tx.data}` : ''

  useEffect(() => {
    let live = true
    setFound(null)
    ;(async () => {
      const [r, list] = await Promise.all([registry(), bundledSelectors()])
      const ps = tx ? parts(r, list, chain, safe, tx) : []
      const t = typed ? readTyped(r, chain, safe, typed) : null
      const readings = [...ps.map((p) => p.result), ...(t ? [t] : [])].flatMap((x) => ('reading' in x ? [x.reading] : []))
      const addresses = new Set<Address>([...(tx ? addressesOfTx(tx, safe) : []), ...ps.map((p) => p.to), ...readings.flatMap(addressesIn)])
      const f: Found = {
        parts: ps,
        typed: t,
        addresses: [...addresses].filter((a) => a.toLowerCase() !== safe.toLowerCase()),
        inline: namedInline(tx, safe, readings),
        tokens: [...new Set(readings.flatMap(tokensIn))],
      }
      if (!live) return
      setReg(r)
      setFound(f)
      // tokens and ENS names over the member's RPC; a failure leaves the value unnamed
      const ctx = await ctxFor(app.env.db, chain).catch(() => null)
      if (!ctx && live) setTokens(Object.fromEntries(f.tokens.map((x) => [x.toLowerCase(), null])))
      if (ctx) {
        for (const x of f.tokens)
          tokenInfo(ctx, x).then(
            (m) => live && setTokens((y) => ({ ...y, [x.toLowerCase()]: m })),
            () => live && setTokens((y) => ({ ...y, [x.toLowerCase()]: null })),
          )
        if (ENS_RESOLVER[chain])
          for (const a of f.addresses)
            ensName(ctx, a).then((n) => {
              if (live && n) setNames((y) => ({ ...y, [a.toLowerCase()]: n }))
            })
      }
      // names for selectors nothing bundled names, once the member has switched the lookup on
      const unnamed = ps.filter((p) => !('reading' in p.result) && !p.guesses.length && selectorOf(p.data))
      if (unnamed.length && (await serviceOn(app.env.db, SELECTOR_SERVICE_ID))) {
        for (const p of unnamed)
          lookUpNames(app.env.db, p.data).then(
            (list) => live && setLooked((y) => ({ ...y, [p.data]: guesses(list, p.data) })),
            (e) => live && setLooked((y) => ({ ...y, [p.data]: e instanceof Error ? e.message : String(e) })),
          )
      }
    })()
    return () => {
      live = false
    }
  }, [chain, safe, txKey, typed])

  return useMemo(() => {
    if (!found || !reg) return null
    return {
      found,
      ctx: { safe, wallet: !!app.adminDevice && isSoloSafe(safe, getAddress(app.adminDevice.owner)), tokens, names, reg, chain },
      looked,
      names: callNames(found.parts, looked),
      byKey: new Map(found.parts.map((p) => [callKey(p.to, p.value, p.data), p])),
    }
  }, [found, reg, tokens, names, looked])
}

/** A typed message's block, read here (screens/dapp-ask.tsx's MessageAsk). */
export function Readable(props: { chain: number; safe: Address; typed: TypedData }) {
  return <ReadableBlock reads={useReadable(props.chain, props.safe, undefined, props.typed)} />
}

/** What the screen read says of one raw call (`k`, its callKey), shown with the call: its
 * description, or why there is none and a guess at its function's name. */
export function CallReading(props: { reads?: Reads | null; k: string }) {
  const r = props.reads
  const p = r?.byKey.get(props.k)
  if (!r || !p) return null
  return <PartView p={p} ctx={r.ctx} looked={r.looked[p.data]} />
}

/** Under the list of calls, once per screen: where descriptions come from, a typed message's
 * description, and the names of the addresses shown that don't show beside them already. */
export function ReadableBlock(props: { reads: Reads | null }) {
  const r = props.reads
  if (!r) return null
  const { found, ctx } = r
  const named = found.addresses.flatMap((a) => {
    const k = a.toLowerCase()
    const ens = found.inline.ens.has(k) ? undefined : ctx.names[k]
    const n = found.inline.registry.has(k) ? null : registryName(ctx.reg, ctx.chain, a)
    return ens || n ? [{ a, ens, r: n, owner: registryOwner(ctx.reg, ctx.chain, a) }] : []
  })
  const typed = found.typed
  // the note on descriptions only where the screen shows one (#87)
  const described = found.parts.some((p) => 'reading' in p.result) || (typed && 'reading' in typed)
  if (!described && !(typed && 'why' in typed && typed.why === 'no-fit') && !named.length) return null
  return (
    <div class="readable" data-testid="readable">
      {typed && 'reading' in typed && (
        <div data-testid="readable-message">
          <ReadingView r={typed.reading} ctx={ctx} />
        </div>
      )}
      {typed && 'why' in typed && typed.why === 'no-fit' && (
        <p class="t-small" data-testid="readable-why">
          The registry describes this contract’s messages, but its description doesn’t fit this one ({typed.detail}).
        </p>
      )}
      {described && (
        <p class="t-muted t-small" data-testid="readable-source">
          {TEXTS.source}
        </p>
      )}
      {named.length > 0 && (
        <div class="t-small" data-testid="readable-names">
          <p class="t-muted">Names of the addresses:</p>
          <ul>
            {named.map(({ a, ens, r, owner }) => (
              <li key={a} data-testid="readable-name" data-address={a}>
                <ShortAddr value={a} />
                {ens && (
                  <>
                    {' '}
                    <Term tip="Its ENS name, chosen by whoever controls the address.">
                      <strong>{ens}</strong>
                    </Term>
                  </>
                )}
                {r && (
                  <>
                    {' '}
                    <strong>{r}</strong>
                    <span class="t-muted">{TEXTS.inRegistry(owner)}</span>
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

/** Why a call has no description, in the member's words (TEXTS). */
function whyNot(r: NotRead): string {
  if (r.why === 'none') return TEXTS.none
  if (r.why === 'no-format') return TEXTS.noFormat
  return TEXTS.noFit(r.detail ?? 'unknown')
}

function PartView(props: { p: Part; ctx: Ctx; looked?: Guess[] | string }) {
  const { p, ctx } = props
  const sel = selectorOf(p.data)
  return (
    <div class="readable-part" data-testid="readable-part" data-read={'reading' in p.result ? 'yes' : 'no'}>
      {'reading' in p.result ? (
        <ReadingView r={p.result.reading} ctx={ctx} />
      ) : (
        <>
          <p class="t-small" data-testid="readable-why" data-why={p.operation === 1 ? 'delegatecall' : p.result.why}>
            {p.operation === 1 ? TEXTS.delegatecall(ctx.wallet ? 'your wallet' : 'the Safe') : whyNot(p.result)}
          </p>
          {p.guesses.length > 0 && <GuessView guesses={p.guesses} from="the list that comes with Winterlock" />}
          {Array.isArray(props.looked) && props.looked.length > 0 && <GuessView guesses={props.looked} from="4byte.directory, where anyone can add a name" />}
          {Array.isArray(props.looked) && props.looked.length === 0 && (
            <p class="t-small t-muted" data-testid="readable-lookup-none">
              4byte.directory has no name for <code>{sel}</code> that fits this call.
            </p>
          )}
          {typeof props.looked === 'string' && (
            <p class="t-small error" data-testid="readable-lookup-error">
              {props.looked}
            </p>
          )}
          {!p.guesses.length && props.looked === undefined && sel && (
            <p class="t-small t-muted" data-testid="readable-unnamed">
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
    <div class="t-small" data-testid="readable-guess">
      <p>
        <span class="state-mark state-mark--chip state-mark--pending">guess</span> {TEXTS.guessFits(props.guesses.length)}{' '}
        {props.guesses.map((g, i) => (
          <Fragment key={g.signature}>
            {i > 0 && ', '}
            <code>{g.signature}</code>
          </Fragment>
        ))}
        {TEXTS.guessFrom(props.from)}
      </p>
      {props.guesses.length === 1 && props.guesses[0].args.length > 0 && (
        <dl class="kv">
          {props.guesses[0].args.map((a, i) => (
            <Fragment key={i}>
              <dt>{TEXTS.value(i + 1)}</dt>
              <dd data-testid="guess-value" data-type={a.type}>
                <code>{a.value}</code> <span class="t-muted">({TEXTS.kind(a.type)})</span>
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
        <span class="state-mark state-mark--chip">{TEXTS.tag}</span> <strong data-testid="readable-intent">{r.intent || 'No intent given'}</strong>,{' '}
        {r.who ? <RegistryName name={r.who} owner={registryOwner(ctx.reg, ctx.chain, r.to)} /> : 'the contract'} at{' '}
        <code>{short(r.to)}</code>
      </p>
      {r.lines.length > 0 && (
        <dl class="kv t-small">
          {r.lines.map((l, i) => (
            <LineView key={i} l={l} ctx={ctx} />
          ))}
        </dl>
      )}
      {r.warnings.length > 0 && (
        <ul class="warnings t-small">
          {r.warnings.map((w) => (
            <li key={w}>{w}</li>
          ))}
        </ul>
      )}
    </div>
  )
}

/** The registry's name for a contract, beside its address: who the registry names as its owner in
 * the tip. */
function RegistryName(props: { name: string; owner?: string }) {
  return (
    <Term tip={TEXTS.registryTip(props.owner)} testid="readable-registry-name">
      <strong>{props.name}</strong>
    </Term>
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
              {r && (
                <>
                  {' '}
                  (registry: <RegistryName name={r} owner={registryOwner(ctx.reg, ctx.chain, s.address)} />)
                </>
              )}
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
          <span class="t-muted">
            {s.over ?? formatUnits(s.amount, 0)} units of <code>{s.token}</code>, reading the token…
          </span>
        )
      return (
        <span data-testid="readable-unknown-token">
          {s.over ?? formatUnits(s.amount, 0)} {s.token ? <>units of the token <code>{s.token}</code></> : 'units of a token the description doesn’t name'}{' '}
          <span class="state-mark state-mark--chip state-mark--danger">unknown token</span>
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
          <code>{s.token}</code> <span class="state-mark state-mark--chip state-mark--danger">unknown token</span>
        </>
      )
    }
    case 'call':
      return (
        <div class="note">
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
          <code class="t-small">{s.data}</code>
        </details>
      )
  }
}
