// The app's shell: storage, the device worker, this device's record, and a hash router.

import { createContext } from 'preact'
import { useContext, useEffect, useRef, useState } from 'preact/hooks'
import { link, useLink } from './board/link'
import { core } from './core/client'
import { short } from './lib/chain'
import { type AdminDeviceRecord, type BoardRecord, DB_NAME, type DeviceRecord, KEYS, getAdminDevice, getBoard, getDevice, openDb } from './lib/db'
import type { Env } from './lib/flows'
import { resumeWc } from './lib/wc-state'
import { BoardDock, BoardHome, BoardInfo, BoardStart } from './screens/board'
import { Create, EarlierKeys, Install, Pair, Welcome } from './screens/onboarding'
import { Devices, Home, Join, Revoke, Settings } from './screens/member'
import { DappBar, DappsScreen } from './screens/dapps'
import { AskBar, DappAskScreen } from './screens/dapp-ask'
import { startDapps } from './lib/dapp-ext'
import { SafeScreen, Send, TxScreen } from './screens/safe'
import { AdminHome } from './screens/admin'
import { AdminJoin } from './screens/admin-join'
import { ChooseAdminDevice, PairDevice, ReadAdminKey } from './screens/setup'
import { Screen } from './ui'

export interface AppState {
  env: Env
  /** this browser's device key (without a board) */
  device: DeviceRecord | null
  /** the member's board (decision 7), if the app uses one */
  board: BoardRecord | null
  /** this browser's device key under an AdminOwner, once set up */
  adminDevice: AdminDeviceRecord | null
  reload(): Promise<void>
}

const AppContext = createContext<AppState | null>(null)

export function useApp(): AppState {
  const s = useContext(AppContext)
  if (!s) throw new Error('no app state')
  return s
}

export function useDevice(): DeviceRecord {
  const d = useApp().device
  if (!d) throw new Error('no device')
  return d
}

export function useBoard(): BoardRecord {
  const b = useApp().board
  if (!b) throw new Error('no board')
  return b
}

/** The member, with a device key or a board: its owner and gas account. */
export function useMember(): DeviceRecord | BoardRecord {
  const a = useApp()
  const m = a.device ?? a.board
  if (!m) throw new Error('no member')
  return m
}

function route(): string {
  return decodeURIComponent(location.hash.replace(/^#/, '')) || '/'
}

export function App() {
  const [env, setEnv] = useState<Env | null>(null)
  const [device, setDevice] = useState<DeviceRecord | null | undefined>(undefined)
  const [board, setBoard] = useState<BoardRecord | null>(null)
  const [adminDevice, setAdminDevice] = useState<AdminDeviceRecord | null>(null)
  const linkState = useLink()
  const [path, setPath] = useState(route())
  const [fatal, setFatal] = useState<string | null>(null)
  // the AdminOwner record as it is now, for the dapps' requests (lib/dapp-ext.ts)
  const adminNow = useRef<AdminDeviceRecord | null>(null)
  adminNow.current = adminDevice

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
        const db = await openDb(indexedDB, DB_NAME, () => setFatal('A newer version of the app opened in another tab: reload this page to use it.'))
        const e = { db, core: core() }
        setEnv(e)
        const b = (await getBoard(db)) ?? null
        setBoard(b)
        setAdminDevice((await getAdminDevice(db)) ?? null)
        const d = (await getDevice(db)) ?? null
        setDevice(d)
        // the member's board: the virtual one starts by itself, a USB one opens if this site may
        // use its port already (otherwise the board bar's Connect asks)
        if (__VIRTUAL_BOARD__ && b?.link === 'virtual') link.connectVirtual().catch(() => {})
        else if (b?.link === 'serial') link.connectGranted().catch(() => {})
        // a dapp session from before: reconnect, so its requests reach the app
        if (d?.keys === KEYS || b) resumeWc(e, !!b).catch(() => {})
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
  if (!env || device === undefined)
    return (
      <Screen title="Winterlock">
        <p class="muted">Opening…</p>
      </Screen>
    )

  const state: AppState = {
    env,
    device,
    board,
    adminDevice,
    reload: async () => {
      setBoard((await getBoard(env.db)) ?? null)
      setAdminDevice((await getAdminDevice(env.db)) ?? null)
      setDevice((await getDevice(env.db)) ?? null)
    },
  }
  // a device from a build before ERC-8499: this build can't use its keys
  if (device && device.keys !== KEYS)
    return (
      <AppContext.Provider value={state}>
        <EarlierKeys device={device} />
      </AppContext.Provider>
    )
  const dock = board !== null || linkState.phase !== 'none'
  return (
    <AppContext.Provider value={state}>
      <div class={dock ? 'with-dock' : ''}>
        {(device || board) && <DappBar />}
        {adminDevice && <AskBar />}
        {page(path, device, board, adminDevice)}
        {dock && <BoardDock />}
      </div>
    </AppContext.Provider>
  )
}

function page(path: string, device: DeviceRecord | null, board: BoardRecord | null, adminDevice: AdminDeviceRecord | null) {
  const p = path.split('/').filter(Boolean)
  if (p[0] === 'install') return <Install />
  if (adminDevice) {
    if (p[0] === 'settings') return <Settings />
    if (p[0] === 'join') return <AdminJoin key={p[1] ?? ''} safe={p[1]} />
    // dapps reach a browser under an AdminOwner through the extension (lib/dapp-ext.ts), not WalletConnect
    if (p[0] === 'dapp') return <DappAskScreen />
    if (p[0] === 'safe' && p[1] && p[2] && p[3] !== 'dapps') return safePage(p)
    return <AdminHome />
  }
  if (!device && !board) {
    if (p[0] === 'setup' && p[1] === 'key') return <ReadAdminKey />
    if (p[0] === 'setup' && p[1] === 'pair') return <PairDevice />
    if (p[0] === 'setup') return <ChooseAdminDevice />
    if (p[0] === 'create') return <Create />
    if (p[0] === 'pair') return <Pair />
    if (p[0] === 'board') return <BoardStart />
    if (p[0] === 'settings') return <Settings />
    return <Welcome />
  }
  if (board) {
    // with a board: no device pairing or revoking, no messages; dapps send transactions only
    if (p[0] === 'join') return <Join />
    if (p[0] === 'board') return <BoardInfo />
    if (p[0] === 'settings') return <Settings />
    if (p[0] === 'safe' && p[1] && p[2]) return safePage(p)
    return <BoardHome />
  }
  if (p[0] === 'join') return <Join />
  if (p[0] === 'devices') return <Devices />
  if (p[0] === 'revoke' && p[1]) return <Revoke target={Number(p[1])} />
  if (p[0] === 'settings') return <Settings />
  if (p[0] === 'safe' && p[1] && p[2]) return safePage(p)
  return <Home />
}

function safePage(p: string[]) {
  const chain = Number(p[1])
  const safe = p[2] as `0x${string}`
  // keyed, so going from one transaction or Safe to another starts the screen afresh
  if (p[3] === 'tx' && p[4]) return <TxScreen key={`${chain}/${safe}/${p[4]}`} chain={chain} safe={safe} hash={p[4] as `0x${string}`} />
  if (p[3] === 'send') return <Send key={`${chain}/${safe}/send`} chain={chain} safe={safe} />
  if (p[3] === 'dapps') return <DappsScreen key={`${chain}/${safe}/dapps`} chain={chain} safe={safe} />
  return <SafeScreen key={`${chain}/${safe}`} chain={chain} safe={safe} />
}
