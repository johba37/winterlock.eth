// Every service outside this browser that Winterlock talks to, with what it learns and whether the
// member can switch it off (Settings, "Outside services"). A feature that talks to a new service
// adds it here first, with a switch, and asks `serviceOn` before each request: nothing reaches a
// service the list doesn't name. The extension's page and its privacy page (extension/) name the
// same services.

import { putSetting, setting } from './db'

export interface OutsideService {
  id: string
  name: string
  /** what it learns from this browser, in the member's words: starts lower-case, after "It learns" */
  learns: string
  /** when this browser asks it: a sentence of its own */
  when: string
  /** whether the member can switch it off here; if not, `instead` says where it is chosen */
  switchable: boolean
  /** a switchable service is on until switched off (true), or off until switched on (false) */
  defaultOn: boolean
  /** a service that can't be switched off: says so, and where it is chosen instead */
  instead?: string
  /** what stops working while it is off: starts lower-case, after "While it is off:" */
  whenOff?: string
}

export const SAFE_SERVICE_ID = 'safe-service'
/** 4byte.directory, for names of functions no bundled list names (lib/selectors.ts) */
export const SELECTOR_SERVICE_ID = 'selector-names'

export const SERVICES: OutsideService[] = [
  {
    id: 'rpc',
    name: 'The RPC endpoint of each chain',
    learns: 'the addresses this browser reads (your Winterlock signer, your Safes, tokens), the transactions it checks, the addresses whose ENS names it looks up and what a connected site asks to read, with your IP address.',
    when: 'Asked whenever the app reads a chain. On a chain with ENS, also for the names of the addresses a transaction or message shows. When you click “Search the chain” under Find your Safes, it also searches past blocks for your Winterlock signer’s address.',
    switchable: false,
    defaultOn: true,
    instead: 'It can’t be switched off. Choose your own endpoint under Networks.',
  },
  {
    id: 'relayer',
    name: 'The relayer',
    learns:
      'your Winterlock signer’s admin operations, your Safes’ addresses and transactions and their signatures, with your IP address. It sends them and keeps them in its queue, most of which anyone can read. When you click “Ask the relayer” under Find your Safes, it gets your Winterlock signer’s address and answers with the Safes it knows for it.',
    when: 'Asked when you set up your Winterlock signer on a chain, when you propose, confirm or send a transaction, when the app reads the queue, and when you click “Ask the relayer” under Find your Safes.',
    switchable: false,
    defaultOn: true,
    instead: 'It can’t be switched off. Choose another relayer under Relayer.',
  },
  {
    id: SAFE_SERVICE_ID,
    name: 'Safe’s Transaction Service',
    learns:
      'your Safes’ addresses, and the transactions you propose and confirm with their signatures (a copy of what the relayer’s queue gets), with your IP address. What it keeps is public. When you click “Ask Safe’s service” under Find your Safes, it is asked which Safes have your Winterlock signer as a signer, so it gets your Winterlock signer’s address even if you sent it no proposal or confirmation.',
    when: 'Asked when the app reads a Safe’s queue, after you propose or confirm a transaction in a Safe that needs more than one signer’s signature, and when you click “Ask Safe’s service” under Find your Safes.',
    switchable: true,
    defaultOn: true,
    whenOff:
      'co-signers who use Safe’s app don’t see your proposals and confirmations, and you don’t see theirs. A key tree from before the relayer kept a queue signs nothing while it is off, because some of its earlier signatures may be only at Safe’s service.',
  },
  {
    id: 'walletconnect',
    name: 'WalletConnect’s relay',
    learns: 'that this browser is connected to a site, with your IP address. It carries the requests between the two, encrypted so that it can’t read them. Its telemetry and its Verify service are off.',
    when: 'Used only while a site is connected over WalletConnect.',
    switchable: false,
    defaultOn: true,
    instead: 'It has no switch: it is used only when you connect a site with a WalletConnect code. Disconnect the site to stop it.',
  },
  {
    id: SELECTOR_SERVICE_ID,
    name: '4byte.directory, a public list of function names where anyone can add one',
    learns:
      'the first two bytes of a function’s selector, when nothing that comes with the app names the function, with your IP address. Not the whole selector: it answers with the names whose selectors start with those bytes, and the app picks the call’s own.',
    when: 'Off until you switch it on. Then asked when a transaction or a site’s request calls such a function; this browser keeps an answer for 30 days.',
    switchable: true,
    defaultOn: false,
    whenOff: 'a function that nothing coming with the app names shows only its selector.',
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
