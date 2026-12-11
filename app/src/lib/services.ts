// Every service outside this browser that Winterlock talks to, with what it learns and whether the
// member can switch it off (Settings, "Outside services"). A feature that talks to a new service
// adds it here first, with a switch, and asks `serviceOn` before each request: nothing reaches a
// service the list doesn't name. The extension's page and its privacy page (extension/) name the
// same services.

import { putSetting, setting } from './db'

export interface OutsideService {
  id: string
  name: string
  /** what it learns from this browser, in the member's words */
  learns: string
  /** when this browser asks it */
  when: string
  /** whether the member can switch it off here; if not, `instead` says where it is chosen */
  switchable: boolean
  /** a switchable service is on until switched off (true), or off until switched on (false) */
  defaultOn: boolean
  /** a service that can't be switched off: where it is chosen instead */
  instead?: string
  /** what stops working while it is off */
  whenOff?: string
}

export const SAFE_SERVICE_ID = 'safe-service'

export const SERVICES: OutsideService[] = [
  {
    id: 'rpc',
    name: 'The RPC endpoint of each chain',
    learns: 'The addresses this browser reads (your owner, your Safes, tokens) and the transactions it checks, with your IP address.',
    when: 'Whenever the app reads a chain.',
    switchable: false,
    defaultOn: true,
    instead: 'Choose your own endpoint under Networks.',
  },
  {
    id: 'relayer',
    name: 'The relayer',
    learns: 'Your owner’s admin operations, your Safes’ transactions and their signatures, which it sends and keeps in its queue, with your IP address.',
    when: 'When you set up your owner on a chain, propose, confirm or send a transaction, and when the app reads the queue.',
    switchable: false,
    defaultOn: true,
    instead: 'Choose another relayer under Relayer.',
  },
  {
    id: SAFE_SERVICE_ID,
    name: 'Safe’s Transaction Service',
    learns: 'Your Safes’ addresses, the transactions you propose and confirm and their signatures (a copy of what the relayer’s queue gets), with your IP address.',
    when: 'When the app reads a Safe’s queue, and after you propose or confirm a transaction.',
    switchable: true,
    defaultOn: true,
    whenOff:
      'Co-owners who use Safe’s app don’t see your proposals and confirmations, and you don’t see theirs unless they reach the relayer’s queue. A key tree made before the relayer kept a queue signs nothing while it is off: its earlier signatures may be only at Safe’s service.',
  },
  {
    id: 'walletconnect',
    name: 'WalletConnect’s relay',
    learns: 'That this browser is connected to a site, and the encrypted requests between them, with your IP address. Its telemetry and its Verify service are off.',
    when: 'Only while a site is connected over WalletConnect.',
    switchable: false,
    defaultOn: true,
    instead: 'Used only when you connect a site with a WalletConnect code; disconnect the site to stop it.',
  },
]

const key = (id: string) => `service:${id}`

export function serviceById(id: string): OutsideService {
  const s = SERVICES.find((x) => x.id === id)
  if (!s) throw new Error(`no outside service ${id} is named in the list (services.ts)`)
  return s
}

/** Whether this browser may talk to the service: always for one that can't be switched off. */
export async function serviceOn(db: IDBDatabase, id: string): Promise<boolean> {
  const s = serviceById(id)
  if (!s.switchable) return true
  return (await setting<boolean>(db, key(id))) ?? s.defaultOn
}

export async function setServiceOn(db: IDBDatabase, id: string, on: boolean): Promise<void> {
  if (!serviceById(id).switchable) throw new Error('This service can’t be switched off here.')
  await putSetting(db, key(id), on)
}

/** A request to a service the member switched off: refused before anything leaves the browser. */
export class ServiceOff extends Error {
  constructor(readonly id: string) {
    super(`${serviceById(id).name} is switched off in Settings (Outside services): this browser didn’t ask it.`)
  }
}

/** Throws `ServiceOff` unless the service is on. */
export async function needService(db: IDBDatabase, id: string): Promise<void> {
  if (!(await serviceOn(db, id))) throw new ServiceOff(id)
}
