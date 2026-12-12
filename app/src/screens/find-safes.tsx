// Find your Safes, on the owner's screen (lib/find-safes.ts): three ways, the relayer's first, each
// run only on its click, each led by one line on what it gets, the rest under a fold. The answers
// make one list, under the button pressed last: each Safe once, with every way that found it, and
// what the chain says of it (owners, threshold, ETH balance), read after the click. An earlier
// answer stays until its way is asked again. A found Safe is offered only once the chain shows it
// lists the owner, under the warning that anyone can add the owner to a Safe. "Add" puts it in
// this browser's list (addSafe) where this browser's keys are enrolled for it already; otherwise it
// opens the join flow for it, on its chain (screens/admin-join.tsx), which asks for a signature
// only on the member's click there. An endpoint's refusal is shown as a known reason
// (lib/rpc-errors.ts), never in its own words.

import type { ComponentChildren } from 'preact'
import { useEffect, useState } from 'preact/hooks'
import { type Address, isAddressEqual } from 'viem'
import { useApp } from '../app'
import { addSafe } from '../lib/admin-join'
import { rpcUrlFor } from '../lib/chain'
import { fmtBalance } from '../lib/safe'
import { type ChainConfig, enabledChains, safeUrl } from '../lib/chains'
import { type ChainResult, type Found, type How, type Searched, addChoice, findByRelayer, findByService, findOnChain, joinPath, serviceChains } from '../lib/find-safes'
import { type BookEntry, addressBook } from '../lib/recipients'
import { relayerUrl } from '../lib/relayer'
import { type RpcReason, plainErrors } from '../lib/rpc-errors'
import { SAFE_SERVICE_ID, serviceOn } from '../lib/services'
import { ErrorLine, Panel, Progress, go, useAction } from '../ui'
import { Blockie } from './switcher'

type Way = 'relayer' | 'service' | 'chain'

const TEXTS = {
  /** the only place the owner's address is named (find-intro) */
  intro: (owner: string) => `Look for the Safes that list your owner, to add them here. Each way below gets your owner’s address, ${owner}, and your IP address, only when you click it.`,
  /** each way's one line (find-relayer-says, find-service-says, find-chain-says) */
  relayerGets: (host: string, chains: string) => `The relayer (${host}) gets your owner’s address, and answers for ${chains}.`,
  serviceGets: (chains: string) => `Safe’s Transaction Service gets your owner’s address, and answers for ${chains}.`,
  chainGets: (hosts: string) => `Your RPC endpoint (${hosts}) gets your owner’s address in searches of past blocks.`,
  /** the fold under each line (find-relayer-more, find-service-more, find-chain-more) */
  more: 'What it finds',
  relayerMore: 'The Safes it knows with your owner: those it set up your owner in, or queued or sent a transaction for. Each one is then checked on the chain through your RPC endpoint.',
  serviceMore: 'The Safes it knows with your owner, whichever app made them. Each one is then checked on the chain through your RPC endpoint.',
  chainMore:
    'The Safes your owner joined from any device, and the Safes that added your owner. It looks back only as far as your endpoint keeps records: on a public endpoint, that can be only the last hours. It misses a Safe that had your owner from the start, and a Safe of the older version 1.3.0, unless your owner joined it.',
  /** where a way's answer found no Safe on a chain (relayer-none, service-none, chain-none) */
  relayerNone: (chain: string) =>
    `The relayer knows no Safe with your owner on ${chain}. It knows only the Safes it set up your owner in, or queued or sent a transaction for: a Safe made and used elsewhere may still list your owner.`,
  /** after the relayer's none or trouble, before the buttons to the other two ways (other-ways) */
  otherWays: 'The other two ways may know more.',
  serviceNone: (chain: string) => `Safe’s service lists no Safe with your owner on ${chain}.`,
  /** the chain: `period` from searchedPeriod */
  chainNone: (period: string) => `No Safe found. No Safe added your owner in ${period}, but one that added it before that isn’t found by this search.`,
  chainNoneWhole: 'No Safe found. No Safe on this chain ever added your owner.',
  chainNoneUnsearched: 'No Safe found. Your endpoint didn’t search for Safes that added your owner, so one may still list it.',
  /** a search of the chain (searched-enrolled, searched-added) */
  searchedFor: { enrolled: 'Safes your owner joined', added: 'Safes that added your owner' },
  searched: (period: string, what: string) => `Searched ${period} for ${what}.`,
  notSearched: (what: string) => `Didn’t search for ${what}.`,
  /** why a search stopped where it did, by reason, then where to go */
  stopped: {
    'too-old': 'Your RPC endpoint keeps no older logs.',
    range: 'Your RPC endpoint refused even small ranges of blocks.',
    'needs-address': 'Your RPC endpoint refused a search across all contracts.',
    'rate-limited': 'Your RPC endpoint limited the requests.',
    unreachable: 'Your RPC endpoint stopped answering.',
    other: 'Your RPC endpoint refused the next search.',
  } satisfies Record<RpcReason, string>,
  stoppedPointer: {
    'too-old': 'An endpoint that keeps older logs (Settings → Networks) can search further back.',
    range: 'An endpoint that takes larger ranges (Settings → Networks) can search further back.',
    'needs-address': 'An endpoint that takes such searches (Settings → Networks) can search further back.',
    'rate-limited': 'Try again in a minute, or set another endpoint in Settings → Networks.',
    unreachable: 'Check it in Settings → Networks.',
    other: 'Another endpoint (Settings → Networks) may search further back.',
  } satisfies Record<RpcReason, string>,
  capped: (requests: string) => `The search stops after ${requests}: an endpoint that takes larger ranges (Settings → Networks) can search further back.`,
  /** a time searched */
  whole: 'the whole chain',
  last: (span: string) => `the last ${span}`,
  blocks: (from: bigint, to: bigint) => `blocks ${from} to ${to}`,
  /** a found Safe (found-safe) */
  anyoneAdds: 'Anyone can add your owner to a Safe of theirs without asking you. Add only a Safe you know.',
  wallet: 'Your Winterlock Wallet',
  foundBy: (sources: string) => `Found by ${sources}.`,
  source: { relayer: 'the relayer', service: 'Safe’s service', chain: 'the chain' } satisfies Record<Way, string>,
  /** what the chain's events say, after "the chain" */
  onChain: { enrolled: 'your owner joined it', added: 'it added your owner', own: 'your own wallet' } as Partial<Record<How, string>>,
  /** found-owners: `names` are "you", address-book names and short addresses */
  signers: (threshold: number, count: number, names: string) => (count === 1 ? `Needs its one owner to sign: ${names}.` : `Needs ${threshold} of its ${count} owners to sign: ${names}.`),
  you: 'you',
  holds: (eth: string) => `Holds ${eth} ETH.`,
  add: 'Add',
  have: 'In your Safes: open it',
  notOffered: (why: string) => `Not offered: ${lowerFirst(why)}`,
}

/** A sentence after a colon: its first word in lower case, where that word isn't a name. */
function lowerFirst(s: string): string {
  return s.replace(/^(It|Its|Your|There|The|This|That|No)\b/, (w) => w.toLowerCase())
}

/** A list in words: "a", "a and b", "a, b and c". */
const inWords = (l: string[]) => (l.length < 2 ? (l[0] ?? '') : `${l.slice(0, -1).join(', ')} and ${l.at(-1)}`)

/** A time in words, rounded: "minute", "25 minutes", "2 hours", "3 days". */
function span(seconds: number): string {
  if (seconds < 90 * 60) {
    const m = Math.max(1, Math.round(seconds / 60))
    return m === 1 ? 'minute' : `${m} minutes`
  }
  if (seconds < 48 * 3600) {
    const h = Math.round(seconds / 3600)
    return h === 1 ? 'hour' : `${h} hours`
  }
  return `${Math.round(seconds / 86400)} days`
}

/** The time a search of the chain covered, in words. */
const searchedPeriod = (s: Searched) => (s.complete ? TEXTS.whole : s.seconds !== undefined ? TEXTS.last(span(s.seconds)) : TEXTS.blocks(s.from, s.to))

/** One way's answer: kept until the same way is asked again. */
interface Answer {
  way: Way
  at: number
  chains: ChainResult[]
}

/** A Safe in the one list: every way and event that found it, and its latest check. */
interface Row {
  chain: ChainConfig
  f: Found
  ways: Way[]
  how: How[]
  at: number
}

/** The answers as one list: each Safe once, in the order first found, chain by chain. */
function combine(answers: Answer[]): Row[] {
  const rows = new Map<string, Row>()
  for (const a of answers)
    for (const r of a.chains)
      for (const f of r.found) {
        const k = `${r.chain.id}:${f.safe.toLowerCase()}`
        const had = rows.get(k)
        if (!had) {
          rows.set(k, { chain: r.chain, f, ways: [a.way], how: [...f.how], at: a.at })
          continue
        }
        if (!had.ways.includes(a.way)) had.ways.push(a.way)
        for (const h of f.how) if (!had.how.includes(h)) had.how.push(h)
        if (a.at > had.at) Object.assign(had, { f, at: a.at })
      }
  return [...rows.values()]
}

export function FindSafes(props: { owner: Address; onAdded: () => void }) {
  const { env, adminDevice } = useApp()
  const chains = enabledChains()
  const names = chains.map((c) => c.name).join(', ')
  // Safe's service only where it runs (not on the L2 test networks)
  const served = serviceChains()
  const serviceNames = served.map((c) => c.name).join(', ')
  const [service, setService] = useState<boolean | null>(null)
  const [rpcHosts, setRpcHosts] = useState<string[]>([])
  const [relayerHost, setRelayerHost] = useState('')
  const [answers, setAnswers] = useState<Answer[]>([])
  // the way whose button was pressed last: the list shows under it
  const [pressed, setPressed] = useState<Way | null>(null)
  const [added, setAdded] = useState<string[]>([])
  const [book, setBook] = useState<BookEntry[]>([])
  const act = useAction()

  useEffect(() => {
    serviceOn(env.db, SAFE_SERVICE_ID).then(setService)
    Promise.all(chains.map(async (c) => `${c.name}: ${safeUrl(await rpcUrlFor(env.db, c.id))}`)).then(setRpcHosts)
    relayerUrl(env.db).then((u) => setRelayerHost(safeUrl(u)))
    addressBook(env.db).then(setBook, () => {})
  }, [])

  async function run(way: Way) {
    setPressed(way)
    const find = { relayer: findByRelayer, service: findByService, chain: findOnChain }[way]
    const r = await act.run((step) => find(env, props.owner, step))
    if (!r) return
    const a: Answer = { way, at: Date.now(), chains: r }
    setAnswers((l) => (l.some((x) => x.way === way) ? l.map((x) => (x.way === way ? a : x)) : [...l, a]))
  }

  async function addOne(chain: number, f: Found) {
    // the owner's screen shows this panel only to a browser under an AdminOwner
    const choice = await act.run(() => plainErrors(() => addChoice(env, adminDevice!, chain, f.safe)))
    if (!choice) return
    if (choice === 'join') return go(joinPath(chain, f.safe))
    await addSafe(env.db, chain, f.safe, f.solo)
    setAdded((l) => [...l, `${chain}:${f.safe.toLowerCase()}`])
    props.onAdded()
  }

  const serviceAsked = service === true
  const rows = combine(answers)
  const have = (r: Row) => r.f.have || added.includes(`${r.chain.id}:${r.f.safe.toLowerCase()}`)
  const latest = answers.reduce<Answer | null>((a, b) => (!a || b.at > a.at ? b : a), null)
  const nameOf = (o: Address) => (isAddressEqual(o, props.owner) ? TEXTS.you : (book.find((e) => isAddressEqual(e.address, o))?.name ?? `${o.slice(0, 6)}…${o.slice(-4)}`))

  /** The other two ways, after the relayer's none or trouble, while the list is under its button. */
  const otherWays = pressed === 'relayer' && (
    <div data-testid="other-ways">
      <p class="small">{TEXTS.otherWays}</p>
      <p class="small">
        {serviceAsked && (
          <button type="button" class="link" data-testid="other-way-service" disabled={act.busy} onClick={() => run('service')}>
            Ask Safe’s service
          </button>
        )}{' '}
        <button type="button" class="link" data-testid="other-way-chain" disabled={act.busy} onClick={() => run('chain')}>
          Search the chain
        </button>
      </p>
    </div>
  )

  const results = (
    <div class="found-list" data-testid="find-results" data-way={latest?.way} data-ways={answers.map((a) => a.way).join(' ')}>
      {act.busy && <Progress step={act.step} started={act.started} />}
      <ErrorLine error={act.error} />
      {rows.some((r) => r.f.listed && !have(r)) && (
        <p class="small" data-testid="find-anyone-adds">
          {TEXTS.anyoneAdds}
        </p>
      )}
      {chains.map((c) => {
        const here = rows.filter((r) => r.chain.id === c.id)
        const notes = answers.flatMap((a) => a.chains.filter((r) => r.chain.id === c.id).map((r) => ({ way: a.way, r })))
        if (!here.length && !notes.length) return null
        const last = latest?.chains.find((r) => r.chain.id === c.id)
        return (
          <div key={c.id} data-testid={`find-chain-${c.id}`} data-state={last ? (last.error ? 'error' : last.found.length ? 'found' : 'none') : undefined}>
            <p class="small">
              <strong>{c.name}</strong>
            </p>
            {here.map((r) => (
              <FoundSafe key={r.f.safe} row={r} have={have(r)} busy={act.busy} nameOf={nameOf} onAdd={() => addOne(c.id, r.f)} />
            ))}
            {notes.map(({ way, r }) => (
              <WayNote key={way} way={way} r={r} otherWays={otherWays} />
            ))}
          </div>
        )
      })}
    </div>
  )
  const short = `${props.owner.slice(0, 10)}…${props.owner.slice(-8)}`
  return (
    <Panel title="Find your Safes" testid="find-safes">
      <p class="small" data-testid="find-intro">
        {TEXTS.intro(short)}
      </p>
      <div class="actions">
        <WayLine testid="find-relayer" says={TEXTS.relayerGets(relayerHost, names)} more={TEXTS.relayerMore} />
        <button type="button" class="secondary" data-testid="find-relayer" disabled={act.busy || !relayerHost} onClick={() => run('relayer')}>
          Ask the relayer
        </button>
        {pressed === 'relayer' && results}
      </div>
      {!served.length ? null : service === false ? (
        <p class="small muted" data-testid="find-service-off">
          Safe’s Transaction Service is{' '}
          <a href={`#/settings/${SAFE_SERVICE_ID}`} data-testid="find-service-switch">
            switched off in Settings
          </a>
          , so it isn’t asked.
        </p>
      ) : (
        <div class="actions">
          <WayLine testid="find-service" says={TEXTS.serviceGets(serviceNames)} more={TEXTS.serviceMore} />
          <button type="button" class="secondary" data-testid="find-service" disabled={act.busy || service === null} onClick={() => run('service')}>
            Ask Safe’s service
          </button>
          {pressed === 'service' && results}
        </div>
      )}
      <div class="actions">
        <WayLine testid="find-chain" says={TEXTS.chainGets(rpcHosts.join('; '))} more={TEXTS.chainMore} />
        <button type="button" class="secondary" data-testid="find-chain" disabled={act.busy} onClick={() => run('chain')}>
          Search the chain
        </button>
        {pressed === 'chain' && results}
      </div>
    </Panel>
  )
}

/** A way's one line on what it gets, and the rest under a fold. */
function WayLine(props: { testid: string; says: string; more: string }) {
  return (
    <div>
      <p class="small" data-testid={`${props.testid}-says`}>
        {props.says}
      </p>
      <details data-testid={`${props.testid}-more`}>
        <summary class="small muted">{TEXTS.more}</summary>
        <p class="small muted">{props.more}</p>
      </details>
    </div>
  )
}

/** A Safe in the one list: who found it, what the chain says of it, and Add at the right. */
function FoundSafe(props: { row: Row; have: boolean; busy: boolean; nameOf: (o: Address) => string; onAdd: () => void }) {
  const { row, have } = props
  const { f } = row
  const chainHow = row.how.flatMap((h) => TEXTS.onChain[h] ?? [])
  const sources = row.ways.map((w) => (w === 'chain' && chainHow.length ? `${TEXTS.source.chain} (${chainHow.join('; ')})` : TEXTS.source[w]))
  const known = f.listed && f.owners && f.threshold !== undefined
  return (
    <div
      class="found"
      data-testid="found-safe"
      data-safe={f.safe}
      data-listed={String(f.listed)}
      data-have={String(have)}
      data-how={row.how.join(' ')}
      data-sources={row.ways.join(' ')}
      data-threshold={known ? f.threshold : undefined}
      data-owners={known ? f.owners!.join(' ') : undefined}
      data-balance={f.balance?.toString()}
    >
      <div class="found-head">
        <Blockie address={f.safe} />
        <span class="who">
          {f.solo && <strong>{TEXTS.wallet}</strong>}
          <code>{`${f.safe.slice(0, 10)}…${f.safe.slice(-8)}`}</code>
        </span>
        {!have && f.listed && (
          <button type="button" class="secondary" data-testid="found-add" disabled={props.busy} onClick={props.onAdd}>
            {TEXTS.add}
          </button>
        )}
      </div>
      <p class="small muted" data-testid="found-by">
        {TEXTS.foundBy(inWords(sources))}
      </p>
      {known && (
        <p class="small" data-testid="found-owners">
          {TEXTS.signers(f.threshold!, f.owners!.length, f.owners!.map(props.nameOf).join(', '))}
        </p>
      )}
      {f.listed && f.balance !== undefined && (
        <p class="small" data-testid="found-balance">
          {TEXTS.holds(fmtBalance(f.balance, 18))}
        </p>
      )}
      {have && (
        <p class="small">
          <a href={`#/safe/${row.chain.id}/${f.safe}`} data-testid="found-open">
            {TEXTS.have}
          </a>
        </p>
      )}
      {!have && !f.listed && (
        <p class="small muted" data-testid="found-not-offered">
          {TEXTS.notOffered(f.problem ?? '')}
        </p>
      )}
    </div>
  )
}

/** What a way's answer says on a chain beyond its Safes: its trouble, a none, the blocks searched. */
function WayNote(props: { way: Way; r: ChainResult; otherWays: ComponentChildren }) {
  const { way, r } = props
  const none = !r.error && r.found.length === 0
  return (
    <div data-testid="find-note" data-way={way} data-state={r.error ? 'error' : none ? 'none' : 'found'}>
      {r.error && <p class="small error">{r.error}</p>}
      {none && way === 'relayer' && (
        <p class="small" data-testid="relayer-none">
          {TEXTS.relayerNone(r.chain.name)}
        </p>
      )}
      {none && way === 'service' && (
        <p class="small" data-testid="service-none">
          {TEXTS.serviceNone(r.chain.name)}
        </p>
      )}
      {none && way === 'chain' && (
        <p class="small" data-testid="chain-none">
          {!r.added || r.added.refused ? TEXTS.chainNoneUnsearched : r.added.complete ? TEXTS.chainNoneWhole : TEXTS.chainNone(searchedPeriod(r.added))}
        </p>
      )}
      {way === 'relayer' && (none || r.error) && props.otherWays}
      {r.enrolled && <SearchLine what="enrolled" s={r.enrolled} testid="searched-enrolled" />}
      {r.added && <SearchLine what="added" s={r.added} testid="searched-added" />}
    </div>
  )
}

/** The time a search of the chain covered, and why it stopped there. */
function SearchLine(props: { what: 'enrolled' | 'added'; s: Searched; testid: string }) {
  const { s } = props
  const what = TEXTS.searchedFor[props.what]
  const reason = !s.complete && !s.capped ? (s.stopped as RpcReason) : undefined
  const stop = reason ? ` ${TEXTS.stopped[reason] ?? TEXTS.stopped.other} ${TEXTS.stoppedPointer[reason] ?? TEXTS.stoppedPointer.other}` : s.capped ? ` ${TEXTS.capped(s.stopped ?? '')}` : ''
  return (
    <p
      class="small muted"
      data-testid={props.testid}
      data-from={s.from.toString()}
      data-complete={String(s.complete)}
      data-refused={s.refused ? 'true' : undefined}
      data-seconds={s.seconds}
      data-reason={reason ?? (s.capped ? 'capped' : undefined)}
    >
      {s.refused ? TEXTS.notSearched(what) : TEXTS.searched(searchedPeriod(s), what)}
      {stop}
    </p>
  )
}
