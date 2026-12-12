// Joining a Safe with this browser's key under an AdminOwner (lib/admin-join.ts): the Safe's owners
// add the member's owner; then this browser makes a key tree for the Safe, and the relayer sets the
// owner up on the chain and enrols the tree, paid back by the Safe's next transaction through it.
// #/join/{safe}/{chain} names the chain (Find your Safes does); #/join/{safe} is on the first
// enabled chain, or on the one the member picks where more than one is on. Once a Safe is named
// and read, the screen leads with it (its picture, chain and address), the address field and
// "Check" folded away under it; setting up this browser is the main action; once joined, opening
// the Safe is, and the Safe is the chosen one (lib/current.ts), so the switcher names it at once.
// The title follows: joining, then joined. The chain's errors are shown as known reasons
// (lib/rpc-errors.ts), never in the endpoint's own words.

import { useEffect, useState } from 'preact/hooks'
import { type Address, getAddress, isAddress } from 'viem'
import { useApp } from '../app'
import { type JoinState, addSafe, askToJoin, joinState } from '../lib/admin-join'
import { ctxFor } from '../lib/chain'
import { type ChainConfig, chainById, enabledChains } from '../lib/chains'
import { chooseSafe } from '../lib/current'
import { TREE_HEIGHT } from '../lib/flows'
import { type ChainOffer, chainOffer, relayerUrl } from '../lib/relayer'
import { chainTrouble, plainErrors } from '../lib/rpc-errors'
import { isSoloSafe } from '../lib/solo'
import { fmtBalance } from '../lib/safe'
import { ErrorLine, Explorer, Panel, Progress, Screen, go, useAction } from '../ui'
import { Blockie } from './switcher'
import { useAdminDevice } from './admin'
import { SafeSettingsCheck } from './guards'
import { ChainPicker, NoSafeApp } from './l2'
import { OwnerAddress } from './setup'

const POLL_MS = { listed: 15_000, setup: 5_000 }

/** The transactions a new key tree covers. */
const LEAVES = 2 ** (TREE_HEIGHT - 1)

const TEXTS = {
  /** the main line before the setup (join-keys); `whose`: "this Safe’s" or "your wallet’s" */
  makesKeys: (whose: string) => `This browser makes its keys for ${whose} next ${LEAVES} transactions.`,
  /** under Details (join-details) */
  keysDetail: (whose: string, chain: string) =>
    `The keys are one-time keys, two for each of ${whose} next ${LEAVES} nonces, so that a transaction can be replaced or cancelled once, in a key tree. The relayer then sets up your owner on ${chain} and enrols the tree, so that your owner accepts this browser’s signatures there.`,
  /** after the 0.001 ETH it needs (join-cost) */
  holds: (eth: string) => `It holds ${eth} ETH now.`,
  /** once joined (join-tree) */
  joined: (count: number, whose: string) => `Its keys are enough for ${count} of ${whose} transactions.`,
  /** under Details once joined */
  joinedDetail: (whose: string, from: number, to: number) => `Its key tree covers ${whose} nonces ${from} to ${to}.`,
  details: 'Details',
  /** the screen's title, by where the join is (a team's Safe, or the member's own wallet) */
  title: {
    safe: { join: 'Join a Safe', joining: 'Joining the Safe', joined: 'Safe joined' },
    wallet: { join: 'Keys for your wallet', joining: 'Making keys for your wallet', joined: 'Your wallet’s keys are made' },
  },
  /** the Safe named, at the top once read (join-target) */
  safeName: 'Safe',
  walletName: 'Your wallet',
  /** the fold over the address field once a Safe is read (join-another): for a team's Safe, before
   * and after the join; for the member's own wallet, both */
  another: { safe: 'Check another Safe', safeJoined: 'Join another Safe', wallet: 'Check another address' },
}

export function AdminJoin(props: { safe?: string; chain?: string }) {
  const [picked, setPicked] = useState<number | null>(null)
  const chain = props.chain === undefined ? (enabledChains().find((c) => c.id === picked) ?? enabledChains()[0]) : enabledChains().find((c) => String(c.id) === props.chain)
  if (!chain)
    return (
      <Screen title="Join a Safe" back="/" testid="admin-join">
        <p class="error" data-testid="join-chain-unknown">
          This wallet doesn’t use chain {props.chain}.
        </p>
      </Screen>
    )
  return <JoinOn key={chain.id} safe={props.safe} chain={chain} pick={props.chain === undefined ? setPicked : undefined} />
}

/** `pick`: the member may pick the chain here (no chain in the path). */
function JoinOn(props: { safe?: string; chain: ChainConfig; pick?: (id: number) => void }) {
  const { env } = useApp()
  const dev = useAdminDevice()
  const { chain } = props
  const [draft, setDraft] = useState(props.safe ?? '')
  const [safe, setSafe] = useState<Address | null>(props.safe && isAddress(props.safe) ? getAddress(props.safe) : null)
  const [state, setState] = useState<JoinState | null>(null)
  const [readError, setReadError] = useState<string | null>(null)
  const [relayer, setRelayer] = useState('')
  // the Safe's ETH, read with its state while it is ready to join: next to what the setup needs
  const [balance, setBalance] = useState<bigint | null>(null)
  const act = useAction()

  async function read(at: Address) {
    try {
      const ctx = await ctxFor(env.db, chain.id)
      const st = await joinState(env, dev, ctx, at)
      setState(st)
      if (st.kind === 'ready') ctx.client.getBalance({ address: at }).then(setBalance, () => setBalance(null))
      setReadError(null)
    } catch (e) {
      setReadError(chainTrouble(e))
    }
  }

  const [offer, setOffer] = useState<ChainOffer | null>(null)

  useEffect(() => {
    relayerUrl(env.db).then(setRelayer)
    chainOffer(env.db, chain.id)
      .then(setOffer)
      .catch(() => setOffer(null))
  }, [])

  // read on arrival, then again while something is under way elsewhere: the Safe's owners adding
  // the owner, or the relayer's setup
  useEffect(() => {
    if (!safe) return
    if (!state) {
      read(safe)
      return
    }
    const wait = state.kind === 'not-listed' ? POLL_MS.listed : state.kind === 'setup' && (state.setup.status === 'waiting' || state.setup.status === 'sent' || state.setup.status === 'included') ? POLL_MS.setup : 0
    if (!wait) return
    const t = setTimeout(() => read(safe), wait)
    return () => clearTimeout(t)
  }, [safe, state])

  function check(e: Event) {
    e.preventDefault()
    const v = draft.trim()
    if (!isAddress(v, { strict: false })) {
      setReadError('That isn’t an address.')
      return
    }
    setState(null)
    setSafe(getAddress(v))
    go(`/join/${getAddress(v)}/${chain.id}`)
  }

  async function ask() {
    const r = await act.run((step) => plainErrors(async () => askToJoin(env, dev, await ctxFor(env.db, chain.id), safe!, step)))
    if (r) setState({ kind: 'setup', setup: r })
  }

  // joined: the Safe is in the list and the chosen one, so the switcher names it at once
  const joined = state?.kind === 'joined'
  useEffect(() => {
    if (!joined || !safe) return
    addSafe(env.db, chain.id, safe, isSoloSafe(safe, getAddress(dev.owner)))
      .then(() => chooseSafe(env.db, chain.id, safe))
      .catch(() => {})
  }, [joined, safe])

  // the member's own Safe, their Winterlock Wallet (its screen links here without a key tree):
  // "your wallet" in the lines
  const wallet = !!safe && isSoloSafe(safe, getAddress(dev.owner))
  const it = wallet ? 'your wallet' : 'the Safe'
  const whose = wallet ? 'your wallet’s' : 'this Safe’s'

  // where the join is, for the title: joining once the relayer has it, joined once the chain says so
  const stage = state?.kind === 'joined' ? 'joined' : state?.kind === 'setup' ? 'joining' : 'join'
  // a Safe named and not refused: the screen leads with it, the field folded away under it
  const named = !!safe && !readError
  const form = (
    <form class="actions" onSubmit={check}>
      <label class="small" for="join-safe">
        {wallet ? 'Your wallet’s' : 'The Safe’s'} address on {chain.name}
      </label>
      <input id="join-safe" data-testid="join-safe-input" autocomplete="off" placeholder="0x…" value={draft} onInput={(e) => setDraft((e.target as HTMLInputElement).value)} />
      <button type="submit" class={safe ? 'secondary' : undefined} data-testid="join-check">
        Check
      </button>
    </form>
  )

  return (
    <Screen title={TEXTS.title[wallet ? 'wallet' : 'safe'][stage]} back="/" testid="admin-join">
      {props.pick && <ChainPicker chains={enabledChains()} value={chain.id} onChange={props.pick} whose={wallet ? 'wallet' : 'safe'} />}
      {named ? (
        <div class="actions">
          <div class="entry" data-testid="join-target" data-safe={safe} data-chain={chain.id}>
            <Blockie address={safe} />
            <span class="who">
              <strong>
                {wallet ? TEXTS.walletName : TEXTS.safeName} <span class="dim">· {chain.name}</span>
              </strong>
              <code>{`${safe.slice(0, 10)}…${safe.slice(-8)}`}</code>
            </span>
          </div>
          <details data-testid="join-another">
            <summary class="small muted">{TEXTS.another[wallet ? 'wallet' : stage === 'joined' ? 'safeJoined' : 'safe']}</summary>
            <div class="fold">{form}</div>
          </details>
        </div>
      ) : (
        form
      )}
      {!wallet && <NoSafeApp chain={chain} />}
      <ErrorLine error={readError} />
      {safe && !state && !readError && <p class="muted">Reading {it}…</p>}
      {safe && state && (
        <div data-testid="join-state" data-state={state.kind === 'setup' ? `setup-${state.setup.status}` : state.kind}>
          {state.kind === 'not-listed' && (
            <Panel title="Your Safe’s owners add your owner first">
              <OwnerAddress address={dev.owner} />
              <p>
                In their wallet, one of the Safe’s owners adds this address as an owner{chain.safeApp ? <> (in Safe{'{'}Wallet{'}'}: Settings, then Setup, then Add new signer)</> : null}, and as many owners as the Safe needs sign that. <strong>Compare the first and last 8 characters</strong> with the ones you wrote down.
              </p>
              <p class="muted small">This page looks again every 15 seconds.</p>
              <button type="button" class="secondary" onClick={() => read(safe)}>
                Look again now
              </button>
            </Panel>
          )}
          {state.kind === 'removed' && (
            <Panel title="This browser’s key isn’t in its slot" tone="warn">
              <p>
                On {chain.name}, slot {dev.slot} no longer holds this browser’s key. {wallet ? 'It can’t be set up for your wallet there.' : 'It can’t join Safes there.'}
              </p>
            </Panel>
          )}
          {state.kind === 'ready' && (
            <Panel title={wallet ? 'This browser has no key tree for your wallet yet' : 'Your owner is an owner of this Safe'}>
              <p data-testid="join-keys" data-count={LEAVES}>
                {dev.txDevice === 'phone' ? `Your phone makes the next ${LEAVES} pairs of one-time keys.` : TEXTS.makesKeys(whose)}
              </p>
              <p class="muted small" data-testid="join-cost" data-balance={balance?.toString()}>
                {offer?.freeSetups
                  ? `On ${chain.name} setups are free: the relayer pays for them, and ${it} pays nothing back and needs no ETH for one.${
                      offer.grantUsdc
                        ? wallet
                          ? ` Your wallet’s first setup also gives it ${fmtBalance(offer.grantUsdc, 6)} test USDC, once for each owner, while the relayer’s supply lasts.`
                          : ` A Safe’s first setup also gives it ${fmtBalance(offer.grantUsdc, 6)} test USDC, once for each Safe and owner, while the relayer has some.`
                        : ''
                    }`
                  : wallet
                    ? 'The relayer pays for this first setup. Your wallet pays it back with its next transaction through the relayer. Your wallet needs at least 0.001 ETH for that.'
                    : 'The relayer pays for this first setup. The Safe pays it back with its next transaction through the relayer. The Safe needs at least 0.001 ETH for that.'}
                {!offer?.freeSetups && balance !== null && ` ${TEXTS.holds(fmtBalance(balance, 18))}`}
              </p>
              <button type="button" data-testid="join-ask" disabled={act.busy} onClick={ask}>
                Set up this browser for {it}
              </button>
              <details data-testid="join-details">
                <summary class="small muted">{TEXTS.details}</summary>
                <p class="muted small">
                  {dev.txDevice === 'phone' ? 'The phone keeps the keys and signs the public tree.' : TEXTS.keysDetail(whose, chain.name)} Relayer: <code>{relayer}</code>
                </p>
              </details>
            </Panel>
          )}
          {state.kind === 'setup' && <SetupPanel state={state} explorer={chainById(chain.id).explorer} onAgain={ask} busy={act.busy} />}
          {state.kind === 'joined' && (
            <Panel title={dev.txDevice === 'phone' ? 'Your phone signs transactions' : wallet ? 'This browser signs for your wallet' : 'This browser signs for this Safe'} tone="ok">
              <p data-testid="join-tree" data-start={state.tree.start} data-end={state.tree.start + 2 ** (state.tree.height - 1) - 1}>
                {TEXTS.joined(2 ** (state.tree.height - 1), whose)}
              </p>
              <a class="button" href={`#/safe/${chain.id}/${safe}`} data-testid="open-safe">
                {wallet ? 'Open your wallet' : 'Open the Safe'}
              </a>
              <details>
                <summary class="small muted">{TEXTS.details}</summary>
                <p class="muted small">{TEXTS.joinedDetail(whose, state.tree.start, state.tree.start + 2 ** (state.tree.height - 1) - 1)}</p>
              </details>
            </Panel>
          )}
        </div>
      )}
      {safe && state && state.kind !== 'removed' && <SafeSettingsCheck chain={chain.id} safe={safe} framed />}
      <Progress step={act.step} started={act.started} />
      <ErrorLine error={act.error} />
    </Screen>
  )
}

function SetupPanel(props: { state: Extract<JoinState, { kind: 'setup' }>; explorer: string; onAgain: () => void; busy: boolean }) {
  const s = props.state.setup
  if (s.status === 'refused')
    return (
      <Panel title="The relayer didn’t set it up" tone="warn">
        <p data-testid="setup-reason">{s.reason}</p>
        <button type="button" data-testid="join-ask" disabled={props.busy} onClick={props.onAgain}>
          Ask again
        </button>
      </Panel>
    )
  return (
    <Panel title={s.status === 'included' ? 'Set up: reading the chain' : 'The relayer is setting up your owner'}>
      <p>
        {s.status === 'waiting' && 'It sends the transaction shortly.'}
        {s.status === 'sent' && 'Its transaction is waiting to be included.'}
        {s.status === 'included' && 'Its transaction is included.'} {s.txHash && <Explorer base={props.explorer} tx={s.txHash} />}
      </p>
    </Panel>
  )
}
