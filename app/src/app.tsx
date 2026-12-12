// The app's shell: storage, the device worker, this browser's record under an AdminOwner, and a
// hash router.

import { createContext } from 'preact'
import { useContext, useEffect, useRef, useState } from 'preact/hooks'
import { useLink } from './board/link'
import { core } from './core/client'
import { short } from './lib/chain'
import { type AdminDeviceRecord, type Earlier, getAdminDevice, getEarlier, openDb } from './lib/db'
import { activeProfile } from './lib/profiles'
import type { Env } from './lib/flows'
import { BoardDock } from './screens/board'
import { EarlierSetup, Install, Welcome } from './screens/onboarding'
import { Settings } from './screens/settings'
import { AskBar, ConnectedSites, DappAskScreen } from './screens/dapp-ask'
import { RefusedBar } from './screens/dapp-refused'
import { BatchBar, BatchScreen } from './screens/batch'
import { WalletConnectPanel } from './screens/walletconnect'
import { setBusyCheck, startDapps } from './lib/dapp-ext'
import { watchPointerDowns } from './lib/click-guard'
import { resumeWc } from './lib/wc-state'
import { SafeScreen } from './screens/safe-home'
import { TxScreen } from './screens/transaction'
import { Send } from './screens/send'
import { Receive } from './screens/receive'
import { AdminHome } from './screens/admin'
import { EmptySlot } from './screens/slots'
import { OwnersScreen } from './screens/owners'
import { MoveAdminKey } from './screens/admin-move'
import { AdminJoin } from './screens/admin-join'
import { ChooseAdminDevice, PairDevice, ReadAdminKey, StartSetup } from './screens/setup'
import { HeaderAlerts, HeaderExtra, Screen, panelBusy } from './ui'
import { joinedSafes } from './lib/admin-join'
import { type Chosen, currentSafe } from './lib/current'
import { SafeSwitch } from './screens/switcher'
import { EarlierOwnerNotice, EarlierOwnerScreen } from './screens/earlier-owner'
import { resumeVault } from './lib/vault'
import { AgainDone, KeysDeleted, VaultGate } from './screens/lock'
import { bytesToHex, hexToBytes, isAddress } from 'viem'

export interface AppState {
  env: Env
  /** this browser's device key under an AdminOwner, once set up */
  adminDevice: AdminDeviceRecord | null
  /** the owner is of AdminOwner's first version (set up with 0.2): this version can't manage it */
  earlierOwner?: boolean
  reload(): Promise<void>
}

const AppContext = createContext<AppState | null>(null)

export function useApp(): AppState {
  const s = useContext(AppContext)
  if (!s) throw new Error('no app state')
  return s
}

function route(): string {
  return decodeURIComponent(location.hash.replace(/^#/, '')) || '/'
}

export function App() {
  const [env, setEnv] = useState<Env | null>(null)
  const [adminDevice, setAdminDevice] = useState<AdminDeviceRecord | null | undefined>(undefined)
  // a record of the earlier setup (a 24-word phrase, or a board as the member key)
  const [earlier, setEarlier] = useState<Earlier | null>(null)
  const linkState = useLink()
  const [path, setPath] = useState(route())
  const [fatal, setFatal] = useState<string | null>(null)
  // the AdminOwner record as it is now, for the dapps' requests (lib/dapp-ext.ts)
  const adminNow = useRef<AdminDeviceRecord | null>(null)
  adminNow.current = adminDevice ?? null

  // a site's request opens by itself unless the member is in the middle of something (#90); the
  // presses before it appears are noted, so that they don't act on it (lib/click-guard.ts)
  useEffect(() => setBusyCheck(panelBusy), [])
  useEffect(() => watchPointerDowns(), [])

  // in the extension's side panel: pages ask it through the content scripts
  useEffect(() => {
    if (!env) return
    let stop: (() => void) | null = null
    let gone = false
    startDapps(env, () => adminNow.current).then(
      (s) => (gone ? s() : (stop = s)),
      () => {},
    )
    return () => {
      gone = true
      stop?.()
    }
  }, [env])

  // an owner of AdminOwner's first version (set up with 0.2): its address doesn't follow from its
  // first admin key under the code this version knows
  const [earlierOwner, setEarlierOwner] = useState(false)
  useEffect(() => {
    if (!env || !adminDevice) return setEarlierOwner(false)
    const f = adminDevice.firstAdmin
    env.core
      .call<Uint8Array>('adminOwnerAddress', { verifier: hexToBytes(f.verifier), key: hexToBytes(f.key) })
      .then(
        (a) => setEarlierOwner(bytesToHex(a).toLowerCase() !== adminDevice.owner.toLowerCase()),
        () => setEarlierOwner(false),
      )
  }, [env, adminDevice])

  // WalletConnect's dapps (lib/walletconnect.ts): again at the start while a session lasts
  const haveAdmin = !!adminDevice
  useEffect(() => {
    if (env && haveAdmin) resumeWc(env).catch(() => {})
  }, [env, haveAdmin])

  // the screen the member left for a site's request (#/dapp), and how far down it was: kept,
  // hidden, while the request is open, so that it is as it was when the panel comes back
  const left = useRef<{ path: string; y: number } | null>(null)
  useEffect(() => {
    let prev = route()
    const on = () => {
      const next = route()
      if (next === '/dapp' && prev !== '/dapp') left.current = keptUnder(prev) ? { path: prev, y: window.scrollY } : null
      const back = prev === '/dapp' && left.current?.path === next ? left.current.y : 0
      prev = next
      setPath(next)
      window.scrollTo(0, 0)
      if (back) setTimeout(() => window.scrollTo(0, back))
    }
    addEventListener('hashchange', on)
    return () => removeEventListener('hashchange', on)
  }, [])

  useEffect(() => {
    ;(async () => {
      try {
        if (!globalThis.indexedDB) throw new Error('This browser has no IndexedDB (a private window?): the app can’t keep a device key here.')
        if (!navigator.locks) throw new Error('This browser has no Web Locks: update it to use the app.')
        // the active profile's database (lib/profiles.ts): the first profile's is the one the app always used
        const profile = await activeProfile(indexedDB)
        const db = await openDb(indexedDB, profile.db, () => setFatal('A newer version of the app opened in another tab: reload this page to use it.'))
        // the keys' lock (lib/vault.ts): unlocked still if this browser session kept the key
        await resumeVault(db)
        setEnv({ db, core: core(), profile })
        setEarlier((await getEarlier(db)) ?? null)
        setAdminDevice((await getAdminDevice(db)) ?? null)
      } catch (err) {
        setFatal(short(err))
      }
    })()
  }, [])

  if (fatal)
    return (
      <Screen title="Winterlock">
        <p class="error">{fatal}</p>
      </Screen>
    )
  if (!env || adminDevice === undefined)
    return (
      <Screen title="Winterlock">
        <p class="t-muted">Opening…</p>
      </Screen>
    )

  const state: AppState = {
    env,
    adminDevice,
    earlierOwner,
    reload: async () => {
      setEarlier((await getEarlier(env.db)) ?? null)
      setAdminDevice((await getAdminDevice(env.db)) ?? null)
    },
  }
  // a browser set up the earlier way: this version says so, and can start it again
  if (earlier)
    return (
      <AppContext.Provider value={state}>
        <EarlierSetup earlier={earlier} />
      </AppContext.Provider>
    )
  // the board's bar while a board is connected (the board as the admin device, during setup)
  const dock = linkState.phase !== 'none'
  // the screen kept under a site's request, if the member left one for it
  const kept = path === '/dapp' && adminDevice && left.current ? left.current.path : null
  return (
    <AppContext.Provider value={state}>
      <HeaderExtra.Provider value={adminDevice ? <SafeSwitch /> : null}>
      <HeaderAlerts.Provider
        value={
          adminDevice ? (
            <>
              <AskBar />
              <RefusedBar />
            </>
          ) : null
        }
      >
        <div class={dock ? 'with-dock' : ''}>
          <VaultGate path={path}>
            {adminDevice && <BatchBar />}
            {earlierOwner && (path === '/' || path === '/owner') && <EarlierOwnerNotice />}
            {/* a site's request over the screen the member left for it (keptUnder), first in the page */}
            {kept && page(path, adminDevice, earlierOwner)}
            <div class="kept" hidden={!!kept}>
              {page(kept ?? path, adminDevice, earlierOwner)}
            </div>
          </VaultGate>
          {dock && <BoardDock />}
        </div>
      </HeaderAlerts.Provider>
      </HeaderExtra.Provider>
    </AppContext.Provider>
  )
}

/** Whether a screen stays, hidden, while the member answers a site's request: not the home, which
 * reads everything again anyway, nor the request's own screen. */
function keptUnder(path: string): boolean {
  return path !== '/' && path !== '/dapp' && path !== ''
}

/** A route's slot and owner after a forgotten password's delete (screens/setup.tsx, Again). */
const againOf = (slot?: string, owner?: string) => ({ slot: Number(slot) || undefined, owner: owner && isAddress(owner, { strict: false }) ? owner : undefined })

function page(path: string, adminDevice: AdminDeviceRecord | null, earlierOwner = false) {
  const p = path.split('/').filter(Boolean)
  if (p[0] === 'install') return <Install />
  if (p[0] === 'settings') return <Settings at={p[1]} />
  if (adminDevice) {
    // an owner this version can't manage: its admin screens say so in place of their forms
    if (earlierOwner && p[0] === 'join') return <EarlierOwnerScreen title="Join a Safe" />
    if (earlierOwner && p[0] === 'slot') return <EarlierOwnerScreen title={`Take the key out of slot ${p[1] ?? ''}`} />
    if (earlierOwner && p[0] === 'admin-key') return <EarlierOwnerScreen title="Move your admin key" />
    // the first screen after a setup that came from the welcome's "I have a Safe"
    if (p[0] === 'join' && p[1] === 'first') return <AdminJoin key="first" first />
    if (p[0] === 'join') return <AdminJoin key={p.slice(1).join('/')} safe={p[1]} chain={p[2]} />
    // dapps reach a browser under an AdminOwner through the extension (lib/dapp-ext.ts)
    if (p[0] === 'dapp') return <DappAskScreen />
    if (p[0] === 'safe' && p[1] && p[2]) return safePage(p)
    if (p[0] === 'slot' && p[1]) return <EmptySlot key={p[1]} slot={Number(p[1])} chosen={p[2] as `0x${string}` | undefined} />
    if (p[0] === 'admin-key' && p[1] === 'move') return <MoveAdminKey />
    if (p[0] === 'owner') return <AdminHome back="/" />
    // paired again after a forgotten password's delete, with the same owner: the old key's slot
    if (p[0] === 'again-done' && Number(p[1]) > 0) return <AgainDone slot={Number(p[1])} />
    return <Home />
  }
  if (p[0] === 'setup' && p[1] === 'start') return <StartSetup intent={p[2]} />
  if (p[0] === 'setup' && p[1] === 'device') return <StartSetup device={p[2]} />
  // after a forgotten password's hold-to-delete (screens/lock.tsx), and the setup from 12 words it leads to
  if (p[0] === 'keys-deleted') return <KeysDeleted admin={p[1]} slot={Number(p[2]) || undefined} owner={p[3]} />
  if (p[0] === 'setup' && p[1] === 'words') return <ReadAdminKey words again={p[2] === 'again' ? againOf(p[3], p[4]) : undefined} />
  if (p[0] === 'setup' && p[1] === 'key') return <ReadAdminKey again={p[2] === 'again' ? againOf(p[3], p[4]) : undefined} />
  if (p[0] === 'setup' && p[1] === 'pair') return <PairDevice again={p[2] === 'again' ? Number(p[3]) || undefined : undefined} />
  if (p[0] === 'setup' && p[1] === 'again') return <ChooseAdminDevice again={againOf(p[2], p[3])} />
  if (p[0] === 'setup') return <ChooseAdminDevice />
  return <Welcome />
}

/** The home: the chosen Safe (lib/current.ts), or the owner's screen while there is none. */
function Home() {
  const app = useApp()
  const [chosen, setChosen] = useState<Chosen | null | undefined>(undefined)
  useEffect(() => {
    joinedSafes(app.env.db)
      .then((l) => currentSafe(app.env.db, l))
      .then(setChosen, () => setChosen(null))
  }, [])
  if (chosen === undefined)
    return (
      <Screen title="Winterlock">
        <p class="t-muted">Opening…</p>
      </Screen>
    )
  return chosen ? <SafeHome chain={chosen.chain} safe={chosen.safe} /> : <AdminHome />
}

/** A Safe's home, with the sites connected to it and WalletConnect in a row that opens. */
function SafeHome(props: { chain: number; safe: `0x${string}` }) {
  return (
    <SafeScreen key={`${props.chain}/${props.safe}`} chain={props.chain} safe={props.safe}>
      <details class="disclosure" data-testid="home-sites">
        <summary class="disclosure__summary">Sites and dapps</summary>
        <div class="disclosure__body">
          <ConnectedSites here={{ chain: props.chain, safe: props.safe }} />
          <WalletConnectPanel />
        </div>
      </details>
    </SafeScreen>
  )
}

function safePage(p: string[]) {
  const chain = Number(p[1])
  const safe = p[2] as `0x${string}`
  // keyed, so going from one transaction or Safe to another starts the screen afresh
  if (p[3] === 'tx' && p[4]) return <TxScreen key={`${chain}/${safe}/${p[4]}`} chain={chain} safe={safe} hash={p[4] as `0x${string}`} />
  if (p[3] === 'send')
    return (
      <Send
        key={`${chain}/${safe}/send/${p[4] ?? ''}/${p[5] ?? ''}`}
        chain={chain}
        safe={safe}
        nonce={/^\d+$/.test(p[4] ?? '') ? Number(p[4]) : undefined}
        replaces={/^0x[0-9a-fA-F]{64}$/.test(p[5] ?? '') ? (p[5] as `0x${string}`) : undefined}
      />
    )
  if (p[3] === 'owners') return <OwnersScreen key={`${chain}/${safe}/owners`} chain={chain} safe={safe} />
  if (p[3] === 'batch') return <BatchScreen key={`${chain}/${safe}/batch`} chain={chain} safe={safe} />
  if (p[3] === 'receive') return <Receive key={`${chain}/${safe}/receive/${p[4] ?? ''}`} chain={chain} safe={safe} move={p[4] === 'move'} />
  if (p[3] === 'waiting') return <SafeScreen key={`${chain}/${safe}/waiting`} chain={chain} safe={safe} view="waiting" />
  return <SafeHome key={`${chain}/${safe}`} chain={chain} safe={safe} />
}
