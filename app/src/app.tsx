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
import { BatchBar, BatchScreen } from './screens/batch'
import { WalletConnectPanel } from './screens/walletconnect'
import { startDapps } from './lib/dapp-ext'
import { resumeWc } from './lib/wc-state'
import { SafeScreen, Send, TxScreen } from './screens/safe'
import { Receive } from './screens/receive'
import { AdminHome } from './screens/admin'
import { EmptySlot } from './screens/slots'
import { OwnersScreen } from './screens/owners'
import { MoveAdminKey } from './screens/admin-move'
import { AdminJoin } from './screens/admin-join'
import { ChooseAdminDevice, PairDevice, ReadAdminKey, StartSetup } from './screens/setup'
import { HeaderExtra, Screen } from './ui'
import { joinedSafes } from './lib/admin-join'
import { type Chosen, currentSafe } from './lib/current'
import { SafeSwitch } from './screens/switcher'
import { EarlierOwnerNotice, EarlierOwnerScreen } from './screens/earlier-owner'
import { resumeVault } from './lib/vault'
import { VaultGate } from './screens/lock'
import { bytesToHex, hexToBytes } from 'viem'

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

  useEffect(() => {
    const on = () => {
      setPath(route())
      window.scrollTo(0, 0)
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
  return (
    <AppContext.Provider value={state}>
      <HeaderExtra.Provider value={adminDevice ? <SafeSwitch /> : null}>
        <div class={dock ? 'with-dock' : ''}>
          <VaultGate path={path}>
            {adminDevice && <AskBar />}
            {adminDevice && <BatchBar />}
            {earlierOwner && (path === '/' || path === '/owner') && <EarlierOwnerNotice />}
            {page(path, adminDevice, earlierOwner)}
          </VaultGate>
          {dock && <BoardDock />}
        </div>
      </HeaderExtra.Provider>
    </AppContext.Provider>
  )
}

function page(path: string, adminDevice: AdminDeviceRecord | null, earlierOwner = false) {
  const p = path.split('/').filter(Boolean)
  if (p[0] === 'install') return <Install />
  if (p[0] === 'settings') return <Settings />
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
    return <Home />
  }
  if (p[0] === 'setup' && p[1] === 'start') return <StartSetup intent={p[2]} />
  if (p[0] === 'setup' && p[1] === 'key') return <ReadAdminKey />
  if (p[0] === 'setup' && p[1] === 'pair') return <PairDevice />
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
  if (p[3] === 'send') return <Send key={`${chain}/${safe}/send/${p[4] ?? ''}`} chain={chain} safe={safe} nonce={/^\d+$/.test(p[4] ?? '') ? Number(p[4]) : undefined} />
  if (p[3] === 'owners') return <OwnersScreen key={`${chain}/${safe}/owners`} chain={chain} safe={safe} />
  if (p[3] === 'batch') return <BatchScreen key={`${chain}/${safe}/batch`} chain={chain} safe={safe} />
  if (p[3] === 'receive') return <Receive key={`${chain}/${safe}/receive/${p[4] ?? ''}`} chain={chain} safe={safe} move={p[4] === 'move'} />
  if (p[3] === 'waiting') return <SafeScreen key={`${chain}/${safe}/waiting`} chain={chain} safe={safe} view="waiting" />
  return <SafeHome key={`${chain}/${safe}`} chain={chain} safe={safe} />
}
