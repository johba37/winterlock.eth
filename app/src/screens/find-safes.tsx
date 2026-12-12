// Find your Safes, on the owner's screen (lib/find-safes.ts): three ways, the relayer's first, each
// run only on its click, what each gets and finds under a fold over its button. The answers
// make one list, under the button pressed last: each Safe once, with every way that found it, and
// what the chain says of it (owners, threshold, ETH balance), read after the click; the member's
// own Safes first, marked, with "Open" where the others have "Add". Each way's answer beyond its
// Safes (a none, a trouble, the time the chain search covered) is labelled with the way, so an
// earlier "none" doesn't read as one about the later list; after every answer, links to the ways
// not asked yet. The answers stay while the panel is open (in memory only), until a way is asked
// again: its button says "again" once it has answered, since a kept answer may be minutes old. A
// found Safe is offered only once the chain shows it lists the owner, under the warning
// that anyone can add the owner to a Safe. "Add" puts it in this browser's list (addSafe) where
// this browser's keys are enrolled for it already; otherwise it opens the join flow for it, on its
// chain (screens/admin-join.tsx), which asks for a signature only on the member's click there. An
// endpoint's refusal is shown as a known reason (lib/rpc-errors.ts), never in its own words; the
// chain search is said once for both its searches, in time where the endpoint gives it, and in
// words with something to do where it doesn't.

import { type ComponentChildren, Fragment } from 'preact'
import { useEffect, useState } from 'preact/hooks'
import { type Address, isAddressEqual } from 'viem'
import { useApp } from '../app'
import { type JoinedSafe, addSafe, joinedSafes } from '../lib/admin-join'
import { rpcUrlFor } from '../lib/chain'
import { fmtBalance } from '../lib/safe'
import { type ChainConfig, enabledChains, safeUrl } from '../lib/chains'
import { type ChainResult, type Found, type How, type Searched, addChoice, findByRelayer, findByService, findOnChain, joinPath, serviceChains } from '../lib/find-safes'
import { type BookEntry, addressBook } from '../lib/recipients'
import { relayerUrl } from '../lib/relayer'
import { type RpcReason, plainErrors } from '../lib/rpc-errors'
import { SAFE_SERVICE_ID, serviceOn } from '../lib/services'
import { ErrorLine, Panel, Progress, ShortAddr, Term, go, useAction } from '../ui'
import { Blockie } from './switcher'

type Way = 'relayer' | 'service' | 'chain'
const WAYS: Way[] = ['relayer', 'service', 'chain']

/** Why a chain search stopped before block 0: the endpoint's refusal, or its own limit of requests. */
type Stop = RpcReason | 'capped'

/** A sentence with a link in it: the words before, the link's words, the words after. */
type Linked = readonly [string, string, string]

const TEXTS = {
  /** the panel's one line (find-intro), and a term after it whose tip is the only place the
   * owner's address is named */
  intro: 'Look for the Safes that list your Winterlock signer, to add them here.',
  onClick: 'Nothing is asked until you click',
  privacy: (owner: string) => `Each way below gets your Winterlock signer’s address, ${owner}, and your IP address, only when you click it.`,
  /** each way's one line (find-relayer-says, find-service-says, find-chain-says) */
  relayerGets: (host: string, chains: string) => `The relayer (${host}) gets your Winterlock signer’s address, and answers for ${chains}.`,
  serviceGets: (chains: string) => `Safe’s Transaction Service gets your Winterlock signer’s address, and answers for ${chains}.`,
  chainGets: (hosts: string) => `Your RPC endpoint (${hosts}) gets your Winterlock signer’s address in searches of past blocks.`,
  /** each way's button (find-relayer, find-service, find-chain), and its link after another way's
   * answer (other-way-relayer, other-way-service, other-way-chain) */
  ask: { relayer: 'Ask the relayer', service: 'Ask Safe’s service', chain: 'Search the chain' } satisfies Record<Way, string>,
  /** the same button once its way has answered (data-asked="yes"): the answer, kept while the
   * panel is open, may be minutes old */
  askAgain: { relayer: 'Ask the relayer again', service: 'Ask Safe’s service again', chain: 'Search the chain again' } satisfies Record<Way, string>,
  /** the fold over each way's button (find-relayer-more, find-service-more, find-chain-more): who
   * gets the address (find-relayer-says, …), then what it finds */
  more: 'What it gets and finds',
  relayerMore: 'The Safes it knows with your Winterlock signer: those it set up your Winterlock signer in, or queued or sent a transaction for. Each one is then checked on the chain through your RPC endpoint.',
  serviceMore: 'The Safes it knows with your Winterlock signer, whichever app made them. Each one is then checked on the chain through your RPC endpoint.',
  chainMore:
    'The Safes your Winterlock signer joined from any device, and the Safes that added your Winterlock signer. It looks back only as far as your endpoint keeps records: on a public endpoint, that can be only the last hours. It misses a Safe that had your Winterlock signer from the start, and a Safe of the older version 1.3.0, unless your Winterlock signer joined it.',
  /** the label before a way's answer beyond its Safes (find-note): its none, its trouble, the
   * time the chain search covered. The answer follows with its first word in lower case. */
  answerFrom: { relayer: 'Answer from the relayer', service: 'Answer from Safe’s service', chain: 'Answer from the chain' } satisfies Record<Way, string>,
  /** where a way's answer found no Safe on a chain (relayer-none, service-none, chain-none) */
  relayerNone: (chain: string) =>
    `It knows no Safe with your Winterlock signer on ${chain}. It knows only the Safes it set up your Winterlock signer in, or queued or sent a transaction for: a Safe made and used elsewhere may still list your Winterlock signer.`,
  serviceNone: (chain: string) => `It lists no Safe with your Winterlock signer on ${chain}.`,
  chainNone: 'No Safe found.',
  chainNoneWhole: 'No Safe found. No Safe on this chain ever added your Winterlock signer.',
  /** after every answer, before the links to the ways not asked yet (other-ways) */
  otherWays: (count: number) => (count === 2 ? 'The other two ways may know more.' : 'Another way may know more.'),
  /** the chain search, said once for its two searches (searched): `period` is whole, last or
   * recent */
  searched: (period: string) => `Searched ${period}.`,
  searchedEach: (joined: string, added: string) => `Searched ${joined} for Safes your Winterlock signer joined, and ${added} for Safes that added your Winterlock signer.`,
  searchedJoinedOnly: (period: string) => `Searched ${period} for Safes your Winterlock signer joined, but not for Safes that added your Winterlock signer.`,
  searchedAddedOnly: (period: string) => `Searched ${period} for Safes that added your Winterlock signer, but not for Safes your Winterlock signer joined.`,
  notSearched: 'Your RPC endpoint ran no search.',
  /** a time searched: all of it, a time from the blocks' own times, or neither known */
  whole: 'the whole chain',
  last: (span: string) => `the last ${span}`,
  recent: 'only the recent part of the chain',
  /** why a search stopped where it did, once for both searches (after searched) */
  stopped: {
    capped: 'The search stops there: Winterlock limits how many requests one search makes.',
    'too-old': 'Your RPC endpoint keeps no older records.',
    range: 'Your RPC endpoint refused to search further back.',
    'needs-address': 'Your RPC endpoint refuses that kind of search.',
    'rate-limited': 'Your RPC endpoint limited the requests.',
    unreachable: 'Your RPC endpoint stopped answering.',
    other: 'Your RPC endpoint refused to search further back.',
  } satisfies Record<Stop, string>,
  /** what the member can do about it, each once, with its link (search-pointer-{kind}): another
   * endpoint (Settings → Networks), or the address of a Safe not found (the join flow) */
  pointer: {
    endpoint: ['Another RPC endpoint may search further back: set one in ', 'Settings → Networks', '.'],
    rate: ['Try again in a minute, or set another RPC endpoint in ', 'Settings → Networks', '.'],
    check: ['Check your RPC endpoint in ', 'Settings → Networks', '.'],
    address: ['If you know the address of a Safe that isn’t found here, enter it under ', 'Join a team’s Safe', '.'],
  } satisfies Record<string, Linked>,
  /** a found Safe (found-safe) */
  anyoneAdds: 'Anyone can add your Winterlock signer to a Safe of theirs without asking you. Add only a Safe you know.',
  wallet: 'Your Winterlock Wallet',
  foundBy: (sources: string) => `Found by ${sources}.`,
  source: { relayer: 'the relayer', service: 'Safe’s service', chain: 'the chain' } satisfies Record<Way, string>,
  /** what the chain's events say, after "the chain" */
  onChain: { enrolled: 'your Winterlock signer joined it', added: 'it added your Winterlock signer', own: 'your own wallet' } as Partial<Record<How, string>>,
  /** found-owners: followed by "you", address-book names and short addresses (ShortAddr), each
   * kept on one line, and a full stop */
  signers: (threshold: number, count: number) => (count === 1 ? 'Needs its one signer to sign:' : `Needs ${threshold} of its ${count} signers to sign:`),
  you: 'you',
  holds: (eth: string) => `Holds ${eth} ETH.`,
  add: 'Add',
  /** a found Safe already in this browser's list: first, marked (found-have), "Open" at the right
   * (found-open) */
  have: 'Already in your Safes.',
  open: 'Open',
  notOffered: (why: string) => `Not offered: ${lowerFirst(why)}`,
}

/** A sentence after a colon: its first word in lower case, where that word isn't a name. */
function lowerFirst(s: string): string {
  return s.replace(/^(It|Its|Your|There|The|This|That|No|Searched)\b/, (w) => w.toLowerCase())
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

/** The time a search of the chain covered, in words; null where the endpoint took none of it. */
const periodOf = (s?: Searched): string | null => (!s || s.refused ? null : s.complete ? TEXTS.whole : s.seconds !== undefined ? TEXTS.last(span(s.seconds)) : TEXTS.recent)

/** Why a search stopped before block 0; undefined where it reached it. */
const stopOf = (s?: Searched): Stop | undefined => (!s || s.complete ? undefined : s.capped ? 'capped' : s.stopped && s.stopped in TEXTS.stopped ? (s.stopped as RpcReason) : 'other')

/** The chain search in one sentence: once for both searches where they covered the same. */
function searchedSentence(joined?: Searched, added?: Searched): string {
  const [j, a] = [periodOf(joined), periodOf(added)]
  if (j === a) return j ? TEXTS.searched(j) : TEXTS.notSearched
  if (j && a) return TEXTS.searchedEach(j, a)
  return j ? TEXTS.searchedJoinedOnly(j) : TEXTS.searchedAddedOnly(a!)
}

/** What the member can do where a search stopped for `stop`. */
const POINTER: Record<Stop, keyof typeof TEXTS.pointer | null> = {
  capped: null,
  'too-old': 'endpoint',
  range: 'endpoint',
  'needs-address': 'endpoint',
  other: 'endpoint',
  'rate-limited': 'rate',
  unreachable: 'check',
}

/** One way's answer: kept until the same way is asked again. */
interface Answer {
  way: Way
  at: number
  chains: ChainResult[]
}

/** The answers and the way pressed last, by owner: kept while the panel is open (in memory only),
 * so they are still there after the join flow or another screen. */
const kept = new Map<string, { answers: Answer[]; pressed: Way | null }>()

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
  const key = props.owner.toLowerCase()
  const [service, setService] = useState<boolean | null>(null)
  const [rpcHosts, setRpcHosts] = useState<string[]>([])
  const [relayerHost, setRelayerHost] = useState('')
  const [answers, setAnswers] = useState<Answer[]>(() => kept.get(key)?.answers ?? [])
  // the way whose button was pressed last: the list shows under it
  const [pressed, setPressed] = useState<Way | null>(() => kept.get(key)?.pressed ?? null)
  // this browser's list of Safes, read now: a kept answer's own mark may be out of date
  const [mine, setMine] = useState<JoinedSafe[] | null>(null)
  const [added, setAdded] = useState<string[]>([])
  const [book, setBook] = useState<BookEntry[]>([])
  const act = useAction()

  useEffect(() => {
    serviceOn(env.db, SAFE_SERVICE_ID).then(setService)
    Promise.all(chains.map(async (c) => `${c.name}: ${safeUrl(await rpcUrlFor(env.db, c.id))}`)).then(setRpcHosts)
    relayerUrl(env.db).then((u) => setRelayerHost(safeUrl(u)))
    addressBook(env.db).then(setBook, () => {})
    joinedSafes(env.db).then(setMine, () => {})
  }, [])

  useEffect(() => {
    kept.set(key, { answers, pressed })
  }, [answers, pressed])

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
  const have = (r: Row) =>
    added.includes(`${r.chain.id}:${r.f.safe.toLowerCase()}`) || (mine ? mine.some((s) => s.chain === r.chain.id && isAddressEqual(s.safe, r.f.safe)) : r.f.have)
  const latest = answers.reduce<Answer | null>((a, b) => (!a || b.at > a.at ? b : a), null)
  // "you", an address-book name, or the address cut short (whole in its title)
  const nameOf = (o: Address): ComponentChildren => (isAddressEqual(o, props.owner) ? TEXTS.you : (book.find((e) => isAddressEqual(e.address, o))?.name ?? <ShortAddr value={o} />))
  const asked = (w: Way) => answers.some((a) => a.way === w)
  /** A way's button: "again" once it has answered. */
  const label = (w: Way) => (asked(w) ? TEXTS.askAgain[w] : TEXTS.ask[w])
  const askable = (w: Way) => (w === 'relayer' ? !!relayerHost : w === 'service' ? served.length > 0 && serviceAsked : true)

  /** After every answer: links to the ways not asked yet, under the list. */
  const others = WAYS.filter((w) => w !== pressed && !asked(w) && askable(w))
  const otherWays = latest && !act.busy && others.length > 0 && (
    <div data-testid="other-ways" data-ways={others.join(' ')}>
      <p class="t-small">{TEXTS.otherWays(others.length)}</p>
      <p class="t-small">
        {others.map((w) => (
          <Fragment key={w}>
            <button type="button" class="btn btn--quiet" data-testid={`other-way-${w}`} disabled={act.busy} onClick={() => run(w)}>
              {TEXTS.ask[w]}
            </button>{' '}
          </Fragment>
        ))}
      </p>
    </div>
  )

  const results = (
    <div class="found-list" data-testid="find-results" data-way={latest?.way} data-ways={answers.map((a) => a.way).join(' ')}>
      {act.busy && <Progress step={act.step} started={act.started} />}
      <ErrorLine error={act.error} />
      {rows.some((r) => r.f.listed && !have(r)) && (
        <p class="t-small" data-testid="find-anyone-adds">
          {TEXTS.anyoneAdds}
        </p>
      )}
      {chains.map((c) => {
        // the member's own Safes first, then the rest in the order found
        const here = rows.filter((r) => r.chain.id === c.id).sort((a, b) => Number(have(b)) - Number(have(a)))
        const notes = answers.flatMap((a) => a.chains.filter((r) => r.chain.id === c.id).map((r) => ({ way: a.way, r })))
        if (!here.length && !notes.length) return null
        const last = latest?.chains.find((r) => r.chain.id === c.id)
        return (
          <div key={c.id} data-testid={`find-chain-${c.id}`} data-state={last ? (last.error ? 'error' : last.found.length ? 'found' : 'none') : undefined}>
            <p class="t-small">
              <strong>{c.name}</strong>
            </p>
            {here.map((r) => (
              <FoundSafe key={r.f.safe} row={r} have={have(r)} busy={act.busy} nameOf={nameOf} onAdd={() => addOne(c.id, r.f)} />
            ))}
            {notes.map(({ way, r }) => (
              <WayNote key={way} way={way} r={r} />
            ))}
          </div>
        )
      })}
      {otherWays}
    </div>
  )
  const short = `${props.owner.slice(0, 10)}…${props.owner.slice(-8)}`
  return (
    <Panel title="Find your Safes" testid="find-safes">
      <p class="t-small" data-testid="find-intro">
        {TEXTS.intro} <Term tip={TEXTS.privacy(short)}>{TEXTS.onClick}</Term>.
      </p>
      <div class="actions">
        <WayLine testid="find-relayer" says={TEXTS.relayerGets(relayerHost, names)} more={TEXTS.relayerMore} />
        <button type="button" class="btn btn--secondary" data-testid="find-relayer" data-asked={asked('relayer') ? 'yes' : undefined} disabled={act.busy || !relayerHost} onClick={() => run('relayer')}>
          {label('relayer')}
        </button>
        {pressed === 'relayer' && results}
      </div>
      {!served.length ? null : service === false ? (
        <p class="t-small t-muted" data-testid="find-service-off">
          Safe’s Transaction Service is{' '}
          <a href={`#/settings/${SAFE_SERVICE_ID}`} data-testid="find-service-switch">
            switched off in Settings
          </a>
          , so it isn’t asked.
        </p>
      ) : (
        <div class="actions">
          <WayLine testid="find-service" says={TEXTS.serviceGets(serviceNames)} more={TEXTS.serviceMore} />
          <button type="button" class="btn btn--secondary" data-testid="find-service" data-asked={asked('service') ? 'yes' : undefined} disabled={act.busy || service === null} onClick={() => run('service')}>
            {label('service')}
          </button>
          {pressed === 'service' && results}
        </div>
      )}
      <div class="actions">
        <WayLine testid="find-chain" says={TEXTS.chainGets(rpcHosts.join('; '))} more={TEXTS.chainMore} />
        <button type="button" class="btn btn--secondary" data-testid="find-chain" data-asked={asked('chain') ? 'yes' : undefined} disabled={act.busy} onClick={() => run('chain')}>
          {label('chain')}
        </button>
        {pressed === 'chain' && results}
      </div>
    </Panel>
  )
}

/** Under a fold over a way's button: who gets the address, then what it finds. */
function WayLine(props: { testid: string; says: string; more: string }) {
  return (
    <details data-testid={`${props.testid}-more`}>
      <summary class="t-small t-muted">{TEXTS.more}</summary>
      <p class="t-small t-muted" data-testid={`${props.testid}-says`}>
        {props.says}
      </p>
      <p class="t-small t-muted">{props.more}</p>
    </details>
  )
}

/** A sentence with its link. */
function WithLink(props: { text: Linked; href: string; testid?: string }) {
  const [before, link, after] = props.text
  return (
    <>
      {before}
      <a href={props.href} data-testid={props.testid}>
        {link}
      </a>
      {after}
    </>
  )
}

/** A Safe in the one list: who found it, what the chain says of it, and Add (or Open, for one of
 * the member's own) at the right. */
function FoundSafe(props: { row: Row; have: boolean; busy: boolean; nameOf: (o: Address) => ComponentChildren; onAdd: () => void }) {
  const { row, have } = props
  const { f } = row
  const chainHow = row.how.flatMap((h) => TEXTS.onChain[h] ?? [])
  const sources = row.ways.map((w) => (w === 'chain' && chainHow.length ? `${TEXTS.source.chain} (${chainHow.join('; ')})` : TEXTS.source[w]))
  const known = f.listed && f.owners && f.threshold !== undefined
  return (
    <div
      class={have ? 'found mine' : 'found'}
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
          <code data-testid="found-address">{`${f.safe.slice(0, 10)}…${f.safe.slice(-8)}`}</code>
        </span>
        {have ? (
          <a class="btn btn--secondary" href={`#/safe/${row.chain.id}/${f.safe}`} data-testid="found-open">
            {TEXTS.open}
          </a>
        ) : (
          f.listed && (
            <button type="button" class="btn btn--secondary" data-testid="found-add" disabled={props.busy} onClick={props.onAdd}>
              {TEXTS.add}
            </button>
          )
        )}
      </div>
      {have && (
        <p class="t-small" data-testid="found-have">
          <strong>{TEXTS.have}</strong>
        </p>
      )}
      <p class="t-small t-muted" data-testid="found-by">
        {TEXTS.foundBy(inWords(sources))}
      </p>
      {known && (
        <p class="t-small" data-testid="found-owners">
          {TEXTS.signers(f.threshold!, f.owners!.length)}{' '}
          {f.owners!.map((o, i) => (
            <Fragment key={o}>
              {i > 0 && ', '}
              <span class="nowrap">{props.nameOf(o)}</span>
            </Fragment>
          ))}
          .
        </p>
      )}
      {f.listed && f.balance !== undefined && (
        <p class="t-small" data-testid="found-balance">
          {TEXTS.holds(fmtBalance(f.balance, 18))}
        </p>
      )}
      {!have && !f.listed && (
        <p class="t-small t-muted" data-testid="found-not-offered">
          {TEXTS.notOffered(f.problem ?? '')}
        </p>
      )}
    </div>
  )
}

/** What a way's answer says on a chain beyond its Safes, labelled with the way: its trouble, a
 * none, the time the chain search covered and what to do about the rest. Nothing for an answer
 * whose Safes say it all. */
function WayNote(props: { way: Way; r: ChainResult }) {
  const { way, r } = props
  const none = !r.error && r.found.length === 0
  const search = way === 'chain' && !r.error && (r.enrolled || r.added)
  if (!r.error && !none && !search) return null
  const noneText = way === 'relayer' ? TEXTS.relayerNone(r.chain.name) : way === 'service' ? TEXTS.serviceNone(r.chain.name) : r.added?.complete ? TEXTS.chainNoneWhole : TEXTS.chainNone
  return (
    <div class="answer" data-testid="find-note" data-way={way} data-state={r.error ? 'error' : none ? 'none' : 'found'}>
      <p class={r.error ? 't-small error' : 't-small'}>
        <strong>{TEXTS.answerFrom[way]}:</strong> {r.error && lowerFirst(r.error)}
        {none && <span data-testid={`${way}-none`}>{lowerFirst(noneText)}</span>}
        {search && (
          <>
            {none ? ' ' : ''}
            <SearchLine joined={r.enrolled} added={r.added} lower={!none} />
          </>
        )}
      </p>
      {search && <SearchPointers joined={r.enrolled} added={r.added} />}
    </div>
  )
}

/** The time the chain search covered, once for both its searches, and why it stopped there.
 * data-{enrolled,added}-*: each search's first block, whether it reached block 0, the seconds it
 * covered, whether the endpoint took none of it, and why it stopped. */
function SearchLine(props: { joined?: Searched; added?: Searched; lower: boolean }) {
  const { joined, added } = props
  const stops = [...new Set([stopOf(joined), stopOf(added)].filter((s): s is Stop => !!s))]
  const sentence = searchedSentence(joined, added)
  const data: Record<string, string | undefined> = {}
  for (const [name, s] of [
    ['enrolled', joined],
    ['added', added],
  ] as const) {
    if (!s) continue
    data[`data-${name}-from`] = s.from.toString()
    data[`data-${name}-complete`] = String(s.complete)
    data[`data-${name}-seconds`] = s.seconds?.toString()
    data[`data-${name}-refused`] = s.refused ? 'true' : undefined
    data[`data-${name}-reason`] = stopOf(s)
  }
  return (
    <span data-testid="searched" {...data}>
      {props.lower ? lowerFirst(sentence) : sentence}
      {stops.map((s) => ` ${TEXTS.stopped[s]}`).join('')}
    </span>
  )
}

/** What the member can do where the chain search stopped short: each once, with its link. */
function SearchPointers(props: { joined?: Searched; added?: Searched }) {
  const stops = [props.joined, props.added].map(stopOf).filter((s): s is Stop => !!s)
  if (!stops.length) return null
  const kinds = [...new Set(stops.map((s) => POINTER[s]).filter((k) => k !== null))]
  const lines: ComponentChildren[] = kinds.map((k) => (
    <p key={k} class="t-small t-muted" data-testid={`search-pointer-${k}`}>
      <WithLink text={TEXTS.pointer[k]} href="#/settings/networks" testid="search-settings" />
    </p>
  ))
  lines.push(
    <p key="address" class="t-small t-muted" data-testid="search-pointer-address">
      <WithLink text={TEXTS.pointer.address} href="#/join" testid="search-join" />
    </p>,
  )
  return <>{lines}</>
}
