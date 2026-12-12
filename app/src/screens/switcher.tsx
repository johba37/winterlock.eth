// The Safe switcher at the top of every screen, once the browser has an owner: it names the chosen
// Safe (lib/current.ts) and opens a menu of the member's Safes, with joining one, the owner's
// screen, the settings and the lock (what Settings' "Lock now" does). The member's own Winterlock
// Wallet is named before it is in the list, by its address, which is known before the relayer
// creates it with its first transaction (#99): choosing it puts it in the list and opens its screen,
// as the home's "Make my Winterlock Wallet" does. Not while a site's request is open (#/dapp): it
// decides for one Safe.

import { useEffect, useState } from 'preact/hooks'
import { type Address, getAddress } from 'viem'
import { useApp } from '../app'
import { type JoinedSafe, addOwnSafe, joinedSafes } from '../lib/admin-join'
import { blockie } from '../lib/blockie'
import { ctxFor } from '../lib/chain'
import { chainById, enabledChains } from '../lib/chains'
import { type Chosen, currentSafe, watchChosen } from '../lib/current'
import { isMade, isSoloSafe, soloSafe } from '../lib/solo'
import { lock, vaultView } from '../lib/vault'
import { safeName, shortAddress } from '../lib/wallet-view'
import { go } from '../ui'

const TEXTS = {
  /** the menu's entry that locks Winterlock, as Settings' "Lock now" does */
  lock: 'Lock',
  /** switcher-uncreated: the member's own wallet before its first transaction creates it on the
   * chain (#99), as "{name} · {chain} · {note}", with its short address under it */
  uncreated: { name: 'Your wallet', note: 'not created yet' },
}

/** The member's own wallets seen created, by chain and address: created stays created, so they
 * aren't read again. */
const seenMade = new Set<string>()
const madeKey = (s: { chain: number; safe: string }) => `${s.chain}:${s.safe.toLowerCase()}`
/** While the switcher names a wallet not created yet, how often it looks again (the relayer
 * creates it with its first transaction). */
const MADE_POLL_MS = 20_000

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
  /** whether the member's own wallets the switcher names are created (madeKey); missing: not read */
  const [made, setMade] = useState<{ [key: string]: boolean }>({})
  const [tick, setTick] = useState(0)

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
      if (!owner) return
      // whether the member's own wallets are created: those in the list, or the one not in it yet
      const mine = l.filter((s) => isSoloSafe(s.safe, owner))
      const wallets = mine.length ? mine : app.earlierOwner ? [] : [{ chain: enabledChains()[0].id, safe: soloSafe(owner) }]
      for (const w of wallets) {
        const k = madeKey(w)
        if (seenMade.has(k)) {
          setMade((m) => (m[k] ? m : { ...m, [k]: true }))
          continue
        }
        ctxFor(app.env.db, w.chain)
          .then((ctx) => isMade(ctx, getAddress(w.safe)))
          .then(
            (yes) => {
              if (yes) seenMade.add(k)
              setMade((m) => (m[k] === yes ? m : { ...m, [k]: yes }))
            },
            () => {},
          )
      }
    })().catch(() => {})
  }, [hash, open, tick])
  // a wallet named as not created yet: looked at again now and then while the page is in view
  const waiting = Object.values(made).includes(false)
  useEffect(() => {
    if (!waiting) return
    const t = setInterval(() => {
      if (document.visibilityState === 'visible') setTick((n) => n + 1)
    }, MADE_POLL_MS)
    return () => clearInterval(t)
  }, [waiting])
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
  /** the member's own wallet while it isn't in the list: its address is known before it is created
   * (lib/solo.ts), and the home offers to make it on this chain */
  const wallet = !haveOwn && !app.earlierOwner ? { chain: enabledChains()[0].id, safe: soloSafe(owner) } : null
  /** The member's own Safe, as the home's "Make my Winterlock Wallet" makes it: its screen next. */
  async function makeOwn(e: Event) {
    e.preventDefault()
    const o = await addOwnSafe(app.env.db, owner!)
    go(`/safe/${o.chain}/${o.safe}`)
  }
  /** A Safe's name and chain; the member's own wallet before it is created says so (#99). */
  const label = (s: { chain: number; safe: Address }, testid?: string) => {
    const uncreated = own(s) && made[madeKey(s)] === false
    return (
      <strong data-testid={uncreated ? testid : undefined}>
        {uncreated ? TEXTS.uncreated.name : name(s)}{' '}
        <span class="dim">
          · {chainById(s.chain).name}
          {uncreated ? ` · ${TEXTS.uncreated.note}` : ''}
        </span>
      </strong>
    )
  }
  const shown = chosen ?? wallet
  return (
    <div class="safeswitch">
      <button type="button" class="safechip" data-testid="safe-switch" data-safe={chosen?.safe ?? ''} aria-expanded={open} onClick={() => setOpen(!open)}>
        {shown ? (
          <>
            <Blockie address={shown.safe} />
            <span class="who">
              {label(shown, 'switcher-uncreated')}
              {own(shown) && <code data-testid="switcher-address">{shortAddress(getAddress(shown.safe))}</code>}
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
          {list.length === 0 && !wallet && <p class="label">None yet.</p>}
          {wallet && (
            // the member's own wallet, not in the list yet: chosen, it is put there and its screen opens
            <a class="opt" href={`#/safe/${wallet.chain}/${wallet.safe}`} data-testid="menu-wallet" data-safe={wallet.safe} data-made={madeKey(wallet) in made ? (made[madeKey(wallet)] ? 'yes' : 'no') : ''} onClick={makeOwn}>
              <Blockie address={wallet.safe} size={20} />
              <span class="who">
                {label(wallet, 'menu-uncreated')}
                <code>{shortAddress(wallet.safe)}</code>
              </span>
            </a>
          )}
          {list.map((s) => {
            const here = !!chosen && chosen.chain === s.chain && chosen.safe.toLowerCase() === s.safe.toLowerCase()
            return (
              <a key={`${s.chain}:${s.safe}`} class="opt" href={`#/safe/${s.chain}/${getAddress(s.safe)}`} data-testid="safe-option" data-safe={getAddress(s.safe)} aria-current={here}>
                <Blockie address={s.safe} size={20} />
                <span class="who">
                  {label(s, 'menu-uncreated')}
                  {own(s) && <code>{shortAddress(getAddress(s.safe))}</code>}
                </span>
                {here && <span aria-label="chosen">✓</span>}
              </a>
            )
          })}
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
