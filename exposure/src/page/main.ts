// The lookup page: a form, the hash route (#/eth:0x...) and the report, in plain DOM. All the
// checking is the library's (../lib); this file only asks it and shows the answer. Text goes in
// with textContent, never as markup.

import './styles.css'
import { type Address, createPublicClient, getAddress, http, isAddress } from 'viem'
import { CHAINS, type Chain, chainByShortName } from '../lib/chains'
import * as explain from '../lib/explain'
import { parseSafeInput, routeFor } from '../lib/input'
import { CheckError, checkAddress } from '../lib/read'
import type { AddressReport, OwnerClass } from '../lib/types'
import { $, h } from './dom'
import { type Signal, SIGNAL_OF_CLASS, blockieEl, keyGlyph, signalEl } from './draw'
import { renderResult } from './result'

declare global {
  interface Window {
    WLV?: {
      mountAll?: (root?: ParentNode) => void
    }
  }
}

const form = $<HTMLFormElement>('lookup')
const input = $<HTMLInputElement>('safe')
const select = $<HTMLSelectElement>('chain')
const rpcInput = $<HTMLInputElement>('rpc')
const formError = $<HTMLParagraphElement>('form-error')
const result = $<HTMLElement>('result')
const go = $<HTMLButtonElement>('go')

// --- signer bands (V-36 loading, V-38 failed) ---

function bandsEl(variant: 'loading' | 'failed' | 'idle', small = false): HTMLElement {
  const classes = ['bands']
  if (small) classes.push('bands--small')
  else classes.push('check-bands')
  if (variant === 'loading') classes.push('bands--loading')
  else if (variant === 'failed') classes.push('bands--failed')
  return h(
    small ? 'span' : 'div',
    { class: classes.join(' '), 'aria-hidden': 'true' },
    ...Array.from({ length: 5 }, () => h('span', { class: 'band' })),
  )
}

// --- the RPC endpoint, per network, kept in this browser only ---

const rpcKey = (c: Chain) => `winterlock-exposure.rpc.${c.shortName}`

function rpcFor(c: Chain): string {
  try {
    return localStorage.getItem(rpcKey(c)) || c.rpc
  } catch {
    return c.rpc
  }
}

function storeRpc(c: Chain, url: string) {
  try {
    if (!url || url === c.rpc) localStorage.removeItem(rpcKey(c))
    else localStorage.setItem(rpcKey(c), url)
  } catch {
    /* private window: the endpoint lasts for this page only */
  }
}

/** scheme://host only: an RPC URL may carry an API key in its path. */
function host(url: string): string {
  try {
    const u = new URL(url)
    return `${u.protocol}//${u.host}`
  } catch {
    return 'an invalid URL'
  }
}

function validRpc(url: string): boolean {
  try {
    const u = new URL(url)
    return u.protocol === 'https:' || (u.protocol === 'http:' && (u.hostname === 'localhost' || u.hostname === '127.0.0.1'))
  } catch {
    return false
  }
}

const chosen = (): Chain => chainByShortName(select.value) ?? CHAINS[0]

function showPeers() {
  const c = chosen()
  $('rpc-chain').textContent = c.name
  rpcInput.value = rpcFor(c)
  const peers = $('peers')
  peers.replaceChildren(
    'The address you check goes to two places only: the RPC endpoint, ',
    h('code', null, host(rpcFor(c))),
    ', and, for a Safe or a key, Safe’s Transaction Service, ',
    h('code', null, host(c.service)),
    '. Each of them sees which address you looked up. The page sends nothing else, has no analytics, and never asks you to connect a wallet or to sign.',
  )
}

/** Brings the result into view when it starts below the fold: on a small screen the form fills it. */
function reveal() {
  const top = result.getBoundingClientRect().top
  if (top >= 0 && top < window.innerHeight * 0.6) return
  const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches
  result.scrollIntoView({ behavior: reduce ? 'auto' : 'smooth', block: 'start' })
}

function failure(e: unknown, chain: Chain, address: Address, bands?: HTMLElement): HTMLElement {
  const lines: string[] = []
  if (e instanceof CheckError) {
    if (e.code === 'no-contract') lines.push(`There is no contract at ${address} on ${chain.name}.`, 'Is the Safe on another network?')
    else if (e.code === 'not-a-safe') lines.push(`${address} on ${chain.name} doesn’t answer as a Safe.`, 'This check reads Safes only.')
    else if (e.code === 'wrong-chain') lines.push(`${e.message}.`, 'Check the RPC endpoint for this network.')
    else lines.push(`${e.message}.`, 'Try again, or set another RPC endpoint for this network.')
  } else {
    lines.push(`The check stopped: ${(e as Error)?.message ?? String(e)}`)
  }
  return h('div', { class: 'error', role: 'alert' }, bands, ...lines.map((l) => h('p', null, l)))
}

// --- running a check ---

let current = 0
/** The last result, so that stepping through its signers needs no new reads. */
let last: { key: string; report: AddressReport } | null = null

function show(r: AddressReport, path: Address[], chain: Chain) {
  result.replaceChildren(h('div', { class: 'wrap result-inner stack stack--lg' }, ...renderResult(r, path, chain)))
}

async function run(chain: Chain, address: Address, path: Address[]) {
  const key = `${chain.shortName}:${address}:${rpcFor(chain)}`
  if (last && last.key === key) {
    show(last.report, path, chain)
    reveal()
    return
  }
  const id = ++current
  const status = h('p', { class: 'status', role: 'status' }, 'Starting')
  result.replaceChildren(h('div', { class: 'wrap check-state stack stack--sm' }, bandsEl('loading'), status))
  window.WLV?.mountAll?.(result)
  result.setAttribute('aria-busy', 'true')
  reveal()
  go.disabled = true
  go.setAttribute('aria-busy', 'true')
  go.setAttribute('aria-disabled', 'true')
  go.replaceChildren(bandsEl('loading', true), 'Checking')
  window.WLV?.mountAll?.(go)
  try {
    const client = createPublicClient({ transport: http(rpcFor(chain), { batch: { batchSize: 40 }, retryCount: 1, timeout: 20_000 }) })
    const r = await checkAddress(address, {
      client,
      chainId: chain.id,
      service: { url: chain.service },
      tokens: chain.tokens,
      onProgress: (s) => {
        if (id === current) status.textContent = s
      },
    })
    if (id !== current) return
    last = { key, report: r }
    show(r, path, chain)
  } catch (e) {
    if (id !== current) return
    const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches
    const bands = bandsEl(reduce ? 'failed' : 'idle')
    result.replaceChildren(h('div', { class: 'wrap' }, failure(e, chain, address, bands)))
    if (!reduce) {
      void bands.offsetWidth
      bands.classList.add('bands--failed')
    }
  } finally {
    if (id === current) {
      result.setAttribute('aria-busy', 'false')
      go.disabled = false
      go.removeAttribute('aria-busy')
      go.removeAttribute('aria-disabled')
      go.textContent = 'Check'
    }
  }
}

function fromHash() {
  const route = decodeURIComponent(location.hash)
  if (!/^#\/?[a-z0-9-]+:/i.test(route)) {
    document.body.classList.remove('showing')
    return
  }
  // #/sep:0xTop/0xOwner/0xOwner...: the address looked up, then the way down its signers
  const [head, ...rest] = route.replace(/^#\/?/, '').split('/')
  const p = parseSafeInput(head)
  if (!p.ok) {
    formError.textContent = p.error
    formError.hidden = false
    input.setAttribute('aria-invalid', 'true')
    return
  }
  const path = rest.filter((x) => isAddress(x, { strict: false })).map((x) => getAddress(x))
  formError.hidden = true
  input.removeAttribute('aria-invalid')
  document.body.classList.add('showing')
  input.value = `${p.chain.shortName}:${p.address}`
  select.value = p.chain.shortName
  showPeers()
  void run(p.chain, p.address, path)
}

// --- the page ---

$('background').textContent = explain.BACKGROUND
// the legend: each state a signer can show, with its signal
const legend = (signal: Signal, label: string, meaning: string) => h('div', null, h('dt', null, signalEl(signal, 24, ''), label), h('dd', null, meaning))
$('classes').replaceChildren(
  legend('known', explain.classLabel('exposed'), explain.classMeaning('exposed')),
  legend('private', explain.PRIVATE_KEY_KNOWN.label, explain.PRIVATE_KEY_KNOWN.meaning),
  ...(['not-known', 'unknown', 'hash-based'] as OwnerClass[]).map((c) => legend(SIGNAL_OF_CLASS[c], explain.classLabel(c), explain.classMeaning(c))),
)
// the drawings the static text refers to
for (const el of document.querySelectorAll<HTMLElement>('[data-signal]')) el.replaceWith(signalEl(el.dataset.signal as Signal, Number(el.dataset.size ?? 24), ''))
for (const el of document.querySelectorAll<HTMLElement>('[data-glyph]')) el.replaceWith(keyGlyph(el.dataset.glyph as 'ec' | 'hash'))
for (const el of document.querySelectorAll<HTMLElement>('[data-blockie]')) el.replaceWith(blockieEl(el.dataset.blockie ?? '', Number(el.dataset.size ?? 20)))
$('rotation-kinds').replaceChildren(...explain.ROTATION_LEGEND.map((k) => h('div', null, h('dt', null, explain.rotationTitle(k)), h('dd', null, explain.rotationMeaning(k)))))
for (const c of CHAINS) select.append(h('option', { value: c.shortName }, c.testnet ? `${c.name} (testnet)` : c.name))
select.value = CHAINS[0].shortName
showPeers()

select.addEventListener('change', () => {
  if (rpcInput.getAttribute('aria-invalid') === 'true') {
    rpcInput.removeAttribute('aria-invalid')
    formError.hidden = true
  }
  showPeers()
})
rpcInput.addEventListener('change', () => {
  const url = rpcInput.value.trim()
  if (url && !validRpc(url)) {
    formError.textContent = 'The RPC endpoint must start with https:// (or http://localhost for a local node).'
    formError.hidden = false
    rpcInput.setAttribute('aria-invalid', 'true')
    return
  }
  formError.hidden = true
  rpcInput.removeAttribute('aria-invalid')
  storeRpc(chosen(), url)
  showPeers()
})
$('rpc-reset').addEventListener('click', () => {
  formError.hidden = true
  rpcInput.removeAttribute('aria-invalid')
  storeRpc(chosen(), '')
  showPeers()
})

form.addEventListener('submit', (e) => {
  e.preventDefault()
  const p = parseSafeInput(input.value, chosen())
  if (!p.ok) {
    formError.textContent = p.error
    formError.hidden = false
    input.setAttribute('aria-invalid', 'true')
    input.focus()
    return
  }
  formError.hidden = true
  input.removeAttribute('aria-invalid')
  const route = routeFor(p.chain, p.address)
  if (location.hash === route) fromHash()
  else location.hash = route
})
window.addEventListener('hashchange', fromHash)
fromHash()
