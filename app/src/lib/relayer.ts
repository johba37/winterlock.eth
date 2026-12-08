// The relayer as the app uses it (relayer/README.md): for now, the first setup of a member's owner
// on a chain, which the relayer pays and adds to the Safe's next transaction through it.

import type { Address, Hex } from 'viem'
import { putSetting, setting } from './db'

/** The relayer while it runs on this machine only; Settings names another. */
export const DEFAULT_RELAYER = 'http://127.0.0.1:8547'

export async function relayerUrl(db: IDBDatabase): Promise<string> {
  return (await setting<string | null>(db, 'relayer')) ?? DEFAULT_RELAYER
}

export async function putRelayerUrl(db: IDBDatabase, url: string | null) {
  if (url !== null) {
    const u = new URL(url.trim())
    if (u.protocol !== 'https:' && !['localhost', '127.0.0.1'].includes(u.hostname)) throw new Error('Use an https:// URL.')
    url = u.origin
  }
  await putSetting(db, 'relayer', url)
}

export interface SetupRequest {
  chainId: number
  safe: Address
  firstAdmin: { verifier: Address; key: Hex }
  /** the admin operations' calls the chain hasn't applied, in order */
  operations: Hex[]
  enroll: Hex
}

export interface SetupView {
  id: Hex
  chainId: number
  owner: Address
  safe: Address
  status: 'waiting' | 'sent' | 'included' | 'refused'
  reason?: string
  txHash?: Hex
  gasCost?: string
}

async function call<T>(url: string, path: string, body?: unknown): Promise<T> {
  let res: Response
  try {
    res = await fetch(`${url}${path}`, body === undefined ? {} : { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
  } catch {
    throw new Error(`The relayer at ${url} doesn’t answer.`)
  }
  const json = await res.json().catch(() => ({}))
  if (!res.ok) throw new Error(json.error ? `The relayer: ${json.error}` : `The relayer answered ${res.status}.`)
  return json as T
}

export const askSetup = (url: string, req: SetupRequest) => call<SetupView>(url, '/setup', req)
export const setupStatus = (url: string, id: Hex) => call<SetupView>(url, `/setup/${id}`)
