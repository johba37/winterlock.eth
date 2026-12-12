// This browser under an AdminOwner, after setup: the owner, its three slots, and the owner's state
// on each chain against its list of admin operations (this browser's and the relayer's). A chain
// that hasn't applied every operation in the list is behind, and the relayer sends them on request
// (#39); one where this browser's slot no longer holds its key, at the setting that put it there,
// has removed this browser.

import { useEffect, useState } from 'preact/hooks'
import { getAddress } from 'viem'
import { useApp } from '../app'
import { type ApplyState, applyOn, ownerList } from '../lib/admin-apply'
import { type OwnerState, catchUp, ownerSlots, readOwner, sameKey } from '../lib/admin-chain'
import { ctxFor, short } from '../lib/chain'
import { type ChainConfig, chainById, enabledChains } from '../lib/chains'
import { type JoinedSafe, addOwnSafe, joinedSafes } from '../lib/admin-join'
import { soloSafe } from '../lib/solo'
import type { AdminDeviceRecord, OpRecord } from '../lib/db'
import { Chevron, ErrorLine, Panel, Progress, Screen, go, useAction } from '../ui'
import { OwnerAddress } from './setup'
import { ConnectedSites } from './dapp-ask'
import { WalletConnectPanel } from './walletconnect'
import { ApplyRow, OwnerSlots } from './slots'
import { FindSafes } from './find-safes'
import { ChainPicker } from './l2'
import { Blockie } from './switcher'
import { useChainOffer } from './safe-shared'

/** The owner panel's sentences on this browser, in one place (wl-market reads them). */
const TEXTS = {
  /** owner-device: data-slot, data-setting, data-admin and data-kept hold the numbers */
  thisBrowser: 'This browser signs for your Winterlock signer, with a key of its own.',
  adminKey: {
    browser: 'Your admin key, which adds and takes out your browsers’ keys, is in this browser too.',
    phone: 'Your admin key, which adds and takes out your browsers’ keys, is on your phone.',
    board: 'Your admin key, which adds and takes out your browsers’ keys, is on your board.',
  } satisfies Record<AdminDeviceRecord['adminDevice'], string>,
  /** the fold under it (owner-device-details) */
  details: 'Details',
  slot: (slot: number, setting: number) => `This browser’s key is in your Winterlock signer’s slot ${slot}, put there by admin operation ${setting}.`,
  kept: (n: number) =>
    n === 0
      ? 'This browser keeps no signed admin operation.'
      : n === 1
        ? 'This browser keeps 1 signed admin operation, to send it to a chain that hasn’t applied it yet.'
        : `This browser keeps ${n} signed admin operations, to send them to a chain that hasn’t applied them yet.`,
}

export function useAdminDevice(): AdminDeviceRecord {
  const d = useApp().adminDevice
  if (!d) throw new Error('no admin device')
  return d
}

/** What a chain says about this browser's slot. */
export type SlotStatus = 'not-created' | 'waiting' | 'active' | 'removed'

export function slotStatus(dev: AdminDeviceRecord, st: OwnerState): SlotStatus {
  if (!st.exists) return 'not-created'
  const s = st.slots[dev.slot]
  if (s && s.setting === dev.setting && sameKey(s.key, { verifier: s.key.verifier, key: dev.publicKey })) return 'active'
  // the operation that puts this browser in its slot hasn't reached this chain yet
  if (st.counter < dev.setting) return 'waiting'
  // past it, and the slot doesn't hold this key under it: taken out since, or another operation
  // took the number before this browser's reached the relayer
  return 'removed'
}

interface ChainRow {
  chain: ChainConfig
  state?: OwnerState
  error?: string
}

/** The owner's screen: its address, slots and chains, the Safes it joined. The home while it has no
 * Safe, with making the member's own Safe at its top; after that one step away (#/owner, the
 * switcher's "Your Winterlock signer and keys"), led by the member's Safes, each an entry as in the switcher,
 * and making their own Winterlock Wallet only a secondary step. */
export function AdminHome(props: { back?: string }) {
  const { env, earlierOwner } = useApp()
  const dev = useAdminDevice()
  const [rows, setRows] = useState<ChainRow[]>(enabledChains().map((chain) => ({ chain })))
  const [list, setList] = useState<OpRecord[]>([])
  // null while the list is read
  const [safes, setSafes] = useState<JoinedSafe[] | null>(null)

  const readChain = (chain: ChainConfig) =>
    ctxFor(env.db, chain.id)
      .then((ctx) => readOwner(ctx, env.core, dev.owner))
      .then(
        (state) => setRows((rs) => rs.map((r) => (r.chain.id === chain.id ? { chain, state } : r))),
        (e) => setRows((rs) => rs.map((r) => (r.chain.id === chain.id ? { chain, error: short(e) } : r))),
      )

  useEffect(() => {
    ownerList(env, getAddress(dev.owner)).then((l) => setList(l.list))
    joinedSafes(env.db).then(setSafes)
    for (const chain of enabledChains()) void readChain(chain)
  }, [])

  const answered = list.filter((o) => o.call).length
  const read = rows.every((r) => r.state || r.error)
  const slots = read ? ownerSlots(list, rows.flatMap((r) => (r.state ? [r.state] : []))) : null
  const own = soloSafe(dev.owner)
  // the chains whose list lacks the member's own Safe: the first of them, unless the member picks
  // another where more than one chain is on (the chain picker)
  const missing = enabledChains().filter((c) => !safes?.some((s) => s.chain === c.id && s.safe.toLowerCase() === own.toLowerCase()))
  const [picked, setPicked] = useState<number | null>(null)
  const chain = missing.find((c) => c.id === picked) ?? missing[0] ?? enabledChains()[0]
  const haveOwn = missing.length === 0
  const offer = useChainOffer(chain.id)
  /** The member's own Safe: its address is known before it exists, the same on every chain. */
  async function makeOwn() {
    const o = await addOwnSafe(env.db, dev.owner, chain.id)
    go(`/safe/${o.chain}/${o.safe}`)
  }
  const makeOwnOffer = !haveOwn && !earlierOwner && (
    <>
      <p class="t-small" data-testid="make-own-text" data-free={offer === undefined ? undefined : offer?.freeSetups ? 'yes' : 'no'}>
        {missing.length < enabledChains().length
          ? 'Your Winterlock Wallet has the same address on every network: add it on another one too. Your Winterlock signer is its only signer there as well.'
          : 'Make a Winterlock Wallet: your own wallet, which you use from here. Your Winterlock signer is its only signer.'}
        {offer === undefined ? '' : offer?.freeSetups ? ` On ${chain.name}, creating it is free.` : ' Its address is known at once, so it can receive funds before it exists. Your first transfer creates it.'}
      </p>
      <ChainPicker chains={missing} value={chain.id} onChange={setPicked} whose="wallet" />
      <button type="button" class={`btn ${safes?.length ? 'btn--secondary' : 'btn--primary'}`} data-testid="make-own" onClick={makeOwn}>
        Make my Winterlock Wallet
      </button>
    </>
  )
  // no Safe yet: making the member's own is the next step, at the top
  const first = safes?.length === 0 && !earlierOwner
  // the member's Safes, at the top once there is one
  const safesPanel = (
    <Panel title="Your wallet and Safes" testid="your-safes">
      {safes?.length === 0 && <p class="t-muted t-small">None yet.</p>}
      {!!safes?.length && (
        <ul class="list">
          {safes.map((s) => (
            <li key={`${s.chain}:${s.safe}`}>
              <a class="list-row list-row--link" href={`#/safe/${s.chain}/${getAddress(s.safe)}`} data-testid="joined-safe" data-solo={s.solo ? 'yes' : 'no'} data-safe={getAddress(s.safe)} data-chain={s.chain}>
                <Blockie address={s.safe} size={20} />
                <span class="list-row__main">
                  <span class="list-row__title">{s.solo ? 'Winterlock Wallet' : 'Safe'}</span>
                  <span class="list-row__meta">
                    {chainById(s.chain).name} · <span class="mono">{`${s.safe.slice(0, 10)}…${s.safe.slice(-8)}`}</span>
                  </span>
                </span>
                <Chevron />
              </a>
            </li>
          ))}
        </ul>
      )}
      {safes && !first && makeOwnOffer}
      {!earlierOwner && (
        <p>
          <a href="#/join" data-testid="go-join">
            Join a team’s Safe
          </a>
        </p>
      )}
    </Panel>
  )
  const lead = !!safes?.length
  return (
    <Screen title={props.back !== undefined ? 'Your Winterlock signer and keys' : 'Winterlock'} back={props.back} testid="admin-home">
      {first && <Panel testid="make-own-first">{makeOwnOffer}</Panel>}
      {lead && safesPanel}
      <Panel title="Your Winterlock signer">
        <OwnerAddress address={dev.owner} />
        <p class="t-small" data-testid="owner-device" data-slot={dev.slot} data-setting={dev.setting} data-admin={dev.adminDevice} data-kept={answered}>
          {TEXTS.thisBrowser} {TEXTS.adminKey[dev.adminDevice]}
        </p>
        <details data-testid="owner-device-details">
          <summary class="t-small t-muted">{TEXTS.details}</summary>
          <div class="fold">
            <p class="t-muted t-small">
              {TEXTS.slot(dev.slot, dev.setting)} {TEXTS.kept(answered)}
            </p>
          </div>
        </details>
        {dev.adminDevice !== 'browser' && (
          <p class="t-small">
            <a href="#/admin-key/move" data-testid="go-move-admin">
              Move your admin key to new words
            </a>{' '}
            <span class="t-muted">(recommended after the phone’s app data was cleared, or a board was set up again from its words)</span>
          </p>
        )}
      </Panel>
      {dev.adminDevice === 'browser' && (
        <Panel tone="warn" testid="admin-in-browser">
          <p>Your admin key and this browser’s key are in one place: anything that takes over this browser controls your Winterlock signer. Your 12 words are the way back; removing the extension deletes both keys.</p>
          <p data-testid="admin-one-place">
            Keep these words in this browser only, and don’t copy or restore this browser’s profile elsewhere. To add another browser, move the admin key to a phone or the board first.
          </p>
          {dev.wordsMovedIn && (
            <p data-testid="admin-moved-in">
              Your words were moved here, so this browser doesn’t know what they signed before. As the next step, move your admin key to a phone or the board: it makes new words there, and the words you moved here control nothing after that.
            </p>
          )}
          <p>
            <a href="#/admin-key/move" data-testid="go-move-admin">
              Move your admin key to an offline device
            </a>
          </p>
        </Panel>
      )}
      <OwnerSlots dev={dev} slots={slots} onChain={rows.some((r) => r.state?.exists)} />
      {rows.map((r) => (
        <ChainStatus key={r.chain.id} row={r} dev={dev} list={list} reread={() => readChain(r.chain)} />
      ))}
      {!lead && safesPanel}
      {!earlierOwner && <FindSafes owner={getAddress(dev.owner)} onAdded={() => joinedSafes(env.db).then(setSafes)} />}
      <ConnectedSites />
      <WalletConnectPanel />
      <p class="t-small">
        <a href="#/settings">Settings</a>
      </p>
    </Screen>
  )
}

function ChainStatus(props: { row: ChainRow; dev: AdminDeviceRecord; list: OpRecord[]; reread: () => Promise<void> }) {
  const { env, earlierOwner } = useApp()
  const { chain, state, error } = props.row
  const apply = useAction()
  const [sent, setSent] = useState<ApplyState | null>(null)
  const offer = useChainOffer(chain.id)
  if (error)
    return (
      <Panel title={chain.name} tone="danger" testid={`chain-${chain.id}`}>
        <p class="error">{error}</p>
      </Panel>
    )
  if (!state)
    return (
      <Panel title={chain.name} testid={`chain-${chain.id}`}>
        <p class="t-muted">Reading…</p>
      </Panel>
    )
  const status = slotStatus(props.dev, state)
  const free = !!offer?.freeSetups
  const behind = catchUp(props.list, state.counter).length
  /** The relayer sends the operations this chain lacks (#39), followed until it has applied them. */
  const sendNow = () =>
    apply.run(async (step, signal) => {
      step(`The relayer sends them on ${chain.name}`)
      await applyOn(env, chain, getAddress(props.dev.owner), props.dev.firstAdmin, state.counter + behind, setSent, signal)
      await props.reread()
    })
  return (
    <Panel title={chain.name} tone={status === 'removed' ? 'warn' : 'plain'} testid={`chain-${chain.id}`}>
      <p data-testid={`chain-${chain.id}-status`} data-status={status}>
        {status === 'not-created' &&
          (free
            ? 'Your Winterlock signer isn’t on this chain yet. The relayer sets it up, for free here, when you create your Winterlock Wallet or first join a Safe.'
            : 'Your Winterlock signer isn’t on this chain yet. It is created when you first join a Safe here, or send from your Winterlock Wallet.')}
        {status === 'waiting' && `Your Winterlock signer is here, but hasn’t applied operation ${props.dev.setting} yet, which puts this browser in its slot. It is sent when you next use this chain.`}
        {status === 'active' && `This browser signs here: slot ${props.dev.slot} holds its key.`}
        {status === 'removed' && `Slot ${props.dev.slot} doesn’t hold this browser’s key here: it doesn’t sign for your wallet or your Safes on ${chain.name}.`}
      </p>
      {state.exists && (
        <p class="t-muted t-small" data-testid={`chain-${chain.id}-counter`}>
          {state.counter} admin operation{state.counter === 1 ? '' : 's'} applied
          {behind > 0 ? `; ${behind} more signed, not sent here yet` : ''}.
        </p>
      )}
      {state.exists && behind > 0 && (
        <>
          {sent && <ApplyRow chain={chain} state={sent} />}
          <ErrorLine error={apply.error} />
          {apply.busy ? (
            <Progress step={apply.step} started={apply.started} onCancel={apply.cancel} />
          ) : earlierOwner ? null : (
            <button type="button" class="btn btn--secondary" data-testid={`apply-now-${chain.id}`} onClick={sendNow}>
              Send them now
            </button>
          )}
        </>
      )}
    </Panel>
  )
}
