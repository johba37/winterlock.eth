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
import { safeName, shortAddress } from '../lib/wallet-view'
import { go } from '../ui'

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
    <svg class="blk" width={size} height={size} viewBox="0 0 8 8" shape-rendering="crispEdges" aria-hidden="true">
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
      if (!(e.target as Element | null)?.closest?.('.safeswitch')) setOpen(false)
    }
    document.addEventListener('click', close)
    return () => document.removeEventListener('click', close)
  }, [open])

  if (!owner || list === null || hash === '#/dapp') return null
  // a team Safe's name carries its short address (#69): its line under the name would repeat it
  const own = (s: { safe: Address }) => isSoloSafe(s.safe, owner)
  const name = (s: { safe: Address }) => safeName(own(s), getAddress(s.safe))
  const haveOwn = list.some((s) => isSoloSafe(s.safe, owner))
  /** The member's own Safe, as the home's "Make my Winterlock Wallet" makes it: its screen next. */
  async function makeOwn(e: Event) {
    e.preventDefault()
    const o = await addOwnSafe(app.env.db, owner!)
    go(`/safe/${o.chain}/${o.safe}`)
  }
  return (
    <div class="safeswitch">
      <button type="button" class="safechip" data-testid="safe-switch" data-safe={chosen?.safe ?? ''} aria-expanded={open} onClick={() => setOpen(!open)}>
        {chosen ? (
          <>
            <Blockie address={chosen.safe} />
            <span class="who">
              <strong>
                {name(chosen)} <span class="dim">· {chainById(chosen.chain).name}</span>
              </strong>
              {own(chosen) && <code>{shortAddress(chosen.safe)}</code>}
            </span>
          </>
        ) : (
          <span class="who">
            <strong>No wallet or Safe yet</strong>
          </span>
        )}
        <span class="caret" aria-hidden="true">
          ▾
        </span>
      </button>
      {open && (
        // a choice closes it, also the one already chosen (the address doesn't change then)
        <div class="safemenu" data-testid="safe-menu" onClick={() => setOpen(false)}>
          <p class="label">Your wallet and Safes</p>
          {list.length === 0 && <p class="label">None yet.</p>}
          {list.map((s) => {
            const here = !!chosen && chosen.chain === s.chain && chosen.safe.toLowerCase() === s.safe.toLowerCase()
            return (
              <a key={`${s.chain}:${s.safe}`} class="opt" href={`#/safe/${s.chain}/${getAddress(s.safe)}`} data-testid="safe-option" data-safe={getAddress(s.safe)} aria-current={here}>
                <Blockie address={s.safe} size={20} />
                <span class="who">
                  <strong>
                    {name(s)} <span class="dim">· {chainById(s.chain).name}</span>
                  </strong>
                  {own(s) && <code>{shortAddress(getAddress(s.safe))}</code>}
                </span>
                {here && <span aria-label="chosen">✓</span>}
              </a>
            )
          })}
          {!haveOwn && !app.earlierOwner && (
            <a class="opt" href="#/owner" data-testid="menu-make-own" onClick={makeOwn}>
              + Make my Winterlock Wallet
            </a>
          )}
          <a class="opt" href="#/join" data-testid="menu-join">
            + Join a team’s Safe
          </a>
          <hr />
          <a class="opt" href="#/owner" data-testid="menu-owner">
            Your owner and keys
          </a>
          <a class="opt" href="#/settings" data-testid="menu-settings">
            Settings
          </a>
          {vaultView(app.env.db).status === 'unlocked' && (
            <button type="button" class="opt" data-testid="menu-lock" onClick={() => lock(app.env.db)}>
              {TEXTS.lock}
            </button>
          )}
        </div>
      )}
    </div>
  )
}
