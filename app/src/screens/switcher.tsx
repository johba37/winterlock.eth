// The Safe switcher at the top of every screen, once the browser has an owner: it names the chosen
// Safe (lib/current.ts) and opens a menu of the member's Safes, with making their own Winterlock
// Wallet (as the home does) and joining one, the owner's screen, the settings and the lock (what
// Settings' "Lock now" does). Not while a site's request is open (#/dapp): it decides for one Safe.

import { useEffect, useState } from 'preact/hooks'
import { type Address, getAddress } from 'viem'
import { useApp } from '../app'
import { type JoinedSafe, addOwnSafe, joinedSafes } from '../lib/admin-join'
import { blockie } from '../lib/blockie'
import { chainById } from '../lib/chains'
import { type Chosen, currentSafe, watchChosen } from '../lib/current'
import { isSoloSafe } from '../lib/solo'
import { lock, vaultView } from '../lib/vault'
import { safeName } from '../lib/wallet-view'
import { Chevron, Glyph, ShortAddr, go } from '../ui'

const TEXTS = {
  /** the menu's entry that locks Winterlock, as Settings' "Lock now" does */
  lock: 'Lock',
}

/** An address's blockie, as Etherscan and Safe's app draw it. */
export function Blockie(props: { address: string; size?: number }) {
  const b = blockie(props.address)
  const path = (v: number) =>
    b.cells.reduce((d, c, i) => (c === v ? `${d}M${i % 8} ${Math.floor(i / 8)}h1v1h-1z` : d), '')
  const size = props.size ?? 24
  return (
    <svg class="switcher__picture" width={size} height={size} viewBox="0 0 8 8" shape-rendering="crispEdges" aria-hidden="true">
      <rect width="8" height="8" fill={b.bgcolor} />
      <path d={path(1)} fill={b.color} />
      <path d={path(2)} fill={b.spotcolor} />
    </svg>
  )
}

export function SafeSwitch() {
  const app = useApp()
  const owner = app.adminDevice ? getAddress(app.adminDevice.owner) : null
  const [list, setList] = useState<JoinedSafe[] | null>(null)
  const [chosen, setChosen] = useState<Chosen | null>(null)
  const [open, setOpen] = useState(false)
  const [hash, setHash] = useState(location.hash)

  useEffect(() => {
    const on = () => {
      setHash(location.hash)
      setOpen(false)
    }
    addEventListener('hashchange', on)
    const stop = watchChosen(setChosen)
    return () => {
      removeEventListener('hashchange', on)
      stop()
    }
  }, [])
  // read again on each screen and each opening: a Safe joined or made meanwhile shows
  useEffect(() => {
    ;(async () => {
      const l = await joinedSafes(app.env.db)
      setList(l)
      setChosen(await currentSafe(app.env.db, l))
    })().catch(() => {})
  }, [hash, open])
  useEffect(() => {
    if (!open) return
    const close = (e: MouseEvent) => {
      if (!(e.target as Element | null)?.closest?.('.switcher')) setOpen(false)
    }
    document.addEventListener('click', close)
    return () => document.removeEventListener('click', close)
  }, [open])

  if (!owner || list === null || hash === '#/dapp') return null
  // a team Safe's name carries its short address (#69): its line under the name would repeat it
  const own = (s: { safe: Address }) => isSoloSafe(s.safe, owner)
  // a team Safe's name is its address cut short, both ends stressed (lib/wallet-view.ts, safeName)
  const name = (s: { safe: Address }) =>
    own(s) ? (
      safeName(true, s.safe)
    ) : (
      <>
        Safe <ShortAddr value={getAddress(s.safe)} />
      </>
    )
  const haveOwn = list.some((s) => isSoloSafe(s.safe, owner))
  /** The member's own Safe, as the home's "Make my Winterlock Wallet" makes it: its screen next. */
  async function makeOwn(e: Event) {
    e.preventDefault()
    const o = await addOwnSafe(app.env.db, owner!)
    go(`/safe/${o.chain}/${o.safe}`)
  }
  return (
    <div class="switcher">
      <button type="button" class="switcher__toggle" data-testid="safe-switch" data-safe={chosen?.safe ?? ''} aria-expanded={open} onClick={() => setOpen(!open)}>
        {chosen ? (
          <>
            <Blockie address={chosen.safe} />
            <span class="switcher__who">
              <span class="switcher__name">{name(chosen)}</span>
              <span class="switcher__meta">
                {chainById(chosen.chain).name}
                {own(chosen) && (
                  <>
                    {' · '}
                    <ShortAddr value={getAddress(chosen.safe)} />
                  </>
                )}
              </span>
            </span>
          </>
        ) : (
          <span class="switcher__who">
            <span class="switcher__name">No wallet or Safe yet</span>
          </span>
        )}
        <Chevron class="switcher__chevron" />
      </button>
      {open && (
        // a choice closes it, also the one already chosen (the address doesn't change then)
        <div class="switcher__menu" data-testid="safe-menu" onClick={() => setOpen(false)}>
          <p class="switcher__label">Your wallet and Safes</p>
          {list.length === 0 && <p class="switcher__label">None yet.</p>}
          <ul class="list">
            {list.map((s) => {
              const here = !!chosen && chosen.chain === s.chain && chosen.safe.toLowerCase() === s.safe.toLowerCase()
              return (
                <li key={`${s.chain}:${s.safe}`}>
                  <a class="list-row list-row--link" href={`#/safe/${s.chain}/${getAddress(s.safe)}`} data-testid="safe-option" data-safe={getAddress(s.safe)} aria-current={here}>
                    <Blockie address={s.safe} size={20} />
                    <span class="list-row__main">
                      <span class="list-row__title">{name(s)}</span>
                      <span class="list-row__meta">
                        {chainById(s.chain).name}
                        {own(s) && (
                          <>
                            {' · '}
                            <ShortAddr value={getAddress(s.safe)} />
                          </>
                        )}
                      </span>
                    </span>
                    {here ? (
                      <span class="state-mark state-mark--protected">
                        <Glyph id="state-yes" />
                        Open
                      </span>
                    ) : (
                      <Chevron />
                    )}
                  </a>
                </li>
              )
            })}
            {!haveOwn && !app.earlierOwner && (
              <li>
                <a class="list-row list-row--link" href="#/owner" data-testid="menu-make-own" onClick={makeOwn}>
                  <span class="list-row__title">Make my Winterlock Wallet</span>
                  <Chevron />
                </a>
              </li>
            )}
            <li>
              <a class="list-row list-row--link" href="#/join" data-testid="menu-join">
                <span class="list-row__title">Join a team’s Safe</span>
                <Chevron />
              </a>
            </li>
            <li>
              <a class="list-row list-row--link" href="#/owner" data-testid="menu-owner">
                <span class="list-row__title">Your Winterlock signer and keys</span>
                <Chevron />
              </a>
            </li>
            <li>
              <a class="list-row list-row--link" href="#/settings" data-testid="menu-settings">
                <span class="list-row__title">Settings</span>
                <Chevron />
              </a>
            </li>
            {vaultView(app.env.db).status === 'unlocked' && (
              <li>
                <button type="button" class="list-row list-row--link" data-testid="menu-lock" onClick={() => lock(app.env.db)}>
                  <span class="list-row__title">{TEXTS.lock}</span>
                </button>
              </li>
            )}
          </ul>
        </div>
      )}
    </div>
  )
}
