// WalletConnect's state as the screens see it, without the SDK: lib/walletconnect.ts (Reown's
// WalletKit, a separate chunk) loads only once the member pairs with a dapp, or at the start while
// a session lasts, and writes here.

import { useEffect, useState } from 'preact/hooks'
import type { Address } from 'viem'
import type { DappInfo } from './dapp'
import { setting } from './db'
import type { Env } from './flows'

/** The build's WalletConnect project ID (VITE_WALLETCONNECT_PROJECT_ID at build time). A published
 * build contains it, as every dapp's does. Without one the app offers no WalletConnect. */
export const PROJECT_ID: string | undefined = import.meta.env.VITE_WALLETCONNECT_PROJECT_ID || undefined

/** A dapp connected through WalletConnect, to one of the member's Safes. */
export interface WcSession {
  topic: string
  chain: number
  safe: Address
  /** as the dapp describes itself */
  dapp: DappInfo
  /** seconds */
  expiry: number
}

/** Something the app did by itself that the member should see: a refusal, a disconnection. */
export interface WcEvent {
  at: number
  dapp: string
  text: string
}

export interface WcState {
  /** elsewhere: another page of the app runs it (one page at a time) */
  status: 'off' | 'starting' | 'on' | 'elsewhere' | 'failed'
  error?: string
  /** since when a link waits for the dapp's request to connect */
  pairing?: number
  sessions: WcSession[]
  log: WcEvent[]
}

let state: WcState = { status: 'off', sessions: [], log: [] }
const subs = new Set<() => void>()

export function wcState(): WcState {
  return state
}

export function setWc(f: (s: WcState) => WcState) {
  state = f(state)
  for (const s of subs) s()
}

export function logWc(e: Omit<WcEvent, 'at'>) {
  setWc((s) => ({ ...s, log: [{ ...e, at: Date.now() }, ...s.log].slice(0, 20) }))
}

export function useWc(): WcState {
  const [, tick] = useState(0)
  useEffect(() => {
    const f = () => tick((x) => x + 1)
    subs.add(f)
    return () => {
      subs.delete(f)
    }
  }, [])
  return state
}

export const NOT_A_LINK = 'That isn’t a WalletConnect link: copy it again from the dapp (it starts with wc: and holds @2).'

/** A WalletConnect v2 pairing link (wc:<topic>@2?…symKey=…). */
export function isWcLink(text: string): boolean {
  const m = text.trim().match(/^wc:([0-9a-f]{64})@2\?(.*)$/i)
  return !!m && /(^|&)symKey=[0-9a-f]{64}(&|$)/i.test(m[2])
}

/** The SDK's module, loaded on first use. */
export const wcModule = () => import('./walletconnect')

/** At the app's start: WalletConnect runs again while a session lasts. */
export async function resumeWc(env: Env): Promise<void> {
  if (!PROJECT_ID || !(await setting<boolean>(env.db, 'wc:on'))) return
  await (await wcModule()).start(env)
}
