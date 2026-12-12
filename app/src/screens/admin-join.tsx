// Joining a Safe with this browser's key under an AdminOwner (lib/admin-join.ts): the Safe's owners
// add the member's owner; then this browser makes a key tree for the Safe, and the relayer sets the
// owner up on the chain and enrols the tree, paid back by the Safe's next transaction through it.
// #/join/{safe}/{chain} names the chain (Find your Safes does); #/join/{safe} is on the first
// enabled chain.

import { useEffect, useState } from 'preact/hooks'
import { type Address, formatUnits, getAddress, isAddress } from 'viem'
import { useApp } from '../app'
import { type JoinState, askToJoin, joinState } from '../lib/admin-join'
import { ctxFor, short } from '../lib/chain'
import { type ChainConfig, chainById, enabledChains } from '../lib/chains'
import { type ChainOffer, chainOffer, relayerUrl } from '../lib/relayer'
import { isSoloSafe } from '../lib/solo'
import { ErrorLine, Explorer, Panel, Progress, Screen, go, useAction } from '../ui'
import { useAdminDevice } from './admin'
import { SafeSettingsCheck } from './guards'
import { OwnerAddress, setupRoute } from './setup'

const POLL_MS = { listed: 15_000, setup: 5_000 }

/** `first`: the first screen after a setup that came from the welcome's "I have a Safe": the
 * setup's route, its last step at hand. */
export function AdminJoin(props: { safe?: string; chain?: string; first?: boolean }) {
  const chain = props.chain === undefined ? enabledChains()[0] : enabledChains().find((c) => String(c.id) === props.chain)
  if (!chain)
    return (
      <Screen title="Join a Safe" back="/" testid="admin-join">
        <p class="error" data-testid="join-chain-unknown">
          This wallet doesn’t use chain {props.chain}.
        </p>
      </Screen>
    )
  return <JoinOn safe={props.safe} chain={chain} first={props.first} />
}

function JoinOn(props: { safe?: string; chain: ChainConfig; first?: boolean }) {
  const { env } = useApp()
  const dev = useAdminDevice()
  const { chain } = props
  const [draft, setDraft] = useState(props.safe ?? '')
  const [safe, setSafe] = useState<Address | null>(props.safe && isAddress(props.safe) ? getAddress(props.safe) : null)
  const [state, setState] = useState<JoinState | null>(null)
  const [readError, setReadError] = useState<string | null>(null)
  const [relayer, setRelayer] = useState('')
  const act = useAction()

  async function read(at: Address) {
    try {
      setState(await joinState(env, dev, await ctxFor(env.db, chain.id), at))
      setReadError(null)
    } catch (e) {
      setReadError(short(e))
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
    const r = await act.run(async (step) => askToJoin(env, dev, await ctxFor(env.db, chain.id), safe!, step))
    if (r) setState({ kind: 'setup', setup: r })
  }

  // the member's own Safe, their Winterlock Wallet (its screen links here without a key tree):
  // "your wallet" in the lines
  const wallet = !!safe && isSoloSafe(safe, getAddress(dev.owner))
  const it = wallet ? 'your wallet' : 'the Safe'

  return (
    <Screen
      title={wallet ? 'Keys for your wallet' : 'Join a Safe'}
      back="/"
      testid="admin-join"
      route={props.first ? setupRoute('last', { intent: 'safe', newWords: dev.adminDevice === 'browser' && !dev.wordsMovedIn }) : null}
    >
      <form class="actions" onSubmit={check}>
        <label class="t-small" for="join-safe">
          {wallet ? 'Your wallet’s' : 'The Safe’s'} address on {chain.name}
        </label>
        <input class="input" id="join-safe" data-testid="join-safe-input" autocomplete="off" placeholder="0x…" value={draft} onInput={(e) => setDraft((e.target as HTMLInputElement).value)} />
        <button class="btn btn--primary" type="submit" data-testid="join-check">
          Check
        </button>
      </form>
      <ErrorLine error={readError} />
      {safe && !state && !readError && <p class="t-muted">Reading {it}…</p>}
      {safe && state && (
        <div data-testid="join-state" data-state={state.kind === 'setup' ? `setup-${state.setup.status}` : state.kind}>
          {state.kind === 'not-listed' && (
            <Panel title="Your Safe’s signers add your Winterlock signer first">
              <OwnerAddress address={dev.owner} />
              <p>
                In their wallet, one of the Safe’s signers adds this address as a signer (in Safe{'{'}Wallet{'}'}: Settings, then Setup, then Add new signer), and as many signers as the Safe needs sign that. <strong>Compare the first and last 8 characters</strong> with the ones you wrote down.
              </p>
              <p class="t-muted t-small">This page looks again every 15 seconds.</p>
              <button type="button" class="btn btn--secondary" onClick={() => read(safe)}>
                Look again now
              </button>
            </Panel>
          )}
          {state.kind === 'removed' && (
            <Panel title="This browser’s key isn’t in its slot" tone="danger">
              <p>
                On {chain.name}, slot {dev.slot} no longer holds this browser’s key. {wallet ? 'It can’t be set up for your wallet there.' : 'It can’t join Safes there.'}
              </p>
            </Panel>
          )}
          {state.kind === 'ready' && (
            <Panel title={wallet ? 'This browser has no key tree for your wallet yet' : 'Your Winterlock signer is a signer of this Safe'}>
              <p>This browser makes a key tree for {it}: one-time keys for its next 512 transactions. The relayer then sets up your Winterlock signer on {chain.name} and enrols the tree.</p>
              <p class="t-muted t-small" data-testid="join-cost">
                {offer?.freeSetups
                  ? `On ${chain.name} setups are free: the relayer pays for them, and ${it} pays nothing back and needs no ETH for one.${
                      offer.grantUsdc
                        ? wallet
                          ? ` Your wallet’s first setup also gives it ${formatUnits(offer.grantUsdc, 6)} test USDC, once for each signer, while the relayer’s supply lasts.`
                          : ` A Safe’s first setup also gives it ${formatUnits(offer.grantUsdc, 6)} test USDC, once for each Safe and signer, while the relayer has some.`
                        : ''
                    }`
                  : wallet
                    ? 'The relayer pays for this first setup. Your wallet pays it back with its next transaction through the relayer. Your wallet needs at least 0.001 ETH for that.'
                    : 'The relayer pays for this first setup. The Safe pays it back with its next transaction through the relayer. The Safe needs at least 0.001 ETH for that.'}{' '}
                Relayer: <code>{relayer}</code>
              </p>
              <button class="btn btn--primary" type="button" data-testid="join-ask" disabled={act.busy} onClick={ask}>
                Set up this browser for {it}
              </button>
            </Panel>
          )}
          {state.kind === 'setup' && <SetupPanel state={state} explorer={chainById(chain.id).explorer} onAgain={ask} busy={act.busy} />}
          {state.kind === 'joined' && (
            <Panel title={wallet ? 'This browser signs for your wallet' : 'This browser signs for this Safe'} tone="ok">
              <p>
                Its key tree covers {wallet ? 'your wallet’s' : 'the Safe’s'} nonces {state.tree.start} to {state.tree.start + 2 ** (state.tree.height - 1) - 1}.
              </p>
              <p>
                <a href={`#/safe/${chain.id}/${safe}`} data-testid="open-safe">
                  {wallet ? 'Open your wallet' : 'Open the Safe'}
                </a>
              </p>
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
      <Panel title="The relayer didn’t set it up" tone="danger">
        <p data-testid="setup-reason">{s.reason}</p>
        <button class="btn btn--primary" type="button" data-testid="join-ask" disabled={props.busy} onClick={props.onAgain}>
          Ask again
        </button>
      </Panel>
    )
  return (
    <Panel title={s.status === 'included' ? 'Set up: reading the chain' : 'The relayer is setting up your Winterlock signer'}>
      <p>
        {s.status === 'waiting' && 'It sends the transaction shortly.'}
        {s.status === 'sent' && 'Its transaction is waiting to be included.'}
        {s.status === 'included' && 'Its transaction is included.'} {s.txHash && <Explorer base={props.explorer} tx={s.txHash} />}
      </p>
    </Panel>
  )
}
