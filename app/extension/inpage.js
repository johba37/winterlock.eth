// Winterlock's provider in the page (EIP-1193), announced through EIP-6963. It runs in the page's
// own world, as the page's scripts do, and holds nothing: each request goes, through
// window.postMessage, to the extension's content script (content.js), which carries it to the side
// panel, where the member approves it (src/lib/dapp-ext.ts). It doesn't take window.ethereum, so it
// sits next to other wallets; a site finds it in its list of wallets.
//
// The build (scripts/build-extension.mjs) puts the extension's icon in place of __WINTERLOCK_ICON__.
;(() => {
  if (window.__winterlockProvider) return
  const TO_CONTENT = 'winterlock:to-content'
  const TO_PAGE = 'winterlock:to-page'
  const info = Object.freeze({ uuid: crypto.randomUUID(), name: 'Winterlock', icon: '__WINTERLOCK_ICON__', rdns: 'eth.winterlock' })
  const listeners = new Map()
  const waiting = new Map()
  let next = 1
  let chainId = null
  let accounts = []

  const emit = (event, data) => {
    for (const f of [...(listeners.get(event) ?? [])]) {
      try {
        f(data)
      } catch (e) {
        console.error(e)
      }
    }
  }
  const failure = (e) => Object.assign(new Error(e?.message ?? 'Winterlock refused it'), { code: e?.code ?? -32603, data: e?.data })
  const same = (a, b) => a.length === b.length && a.every((x, i) => typeof x === 'string' && x.toLowerCase() === String(b[i]).toLowerCase())

  /** What the provider knows changed: `connect` once it first learns the chain, then the events. */
  function update(c, a) {
    if (typeof c === 'string' && c !== chainId) {
      const first = chainId === null
      chainId = c
      emit(first ? 'connect' : 'chainChanged', first ? { chainId: c } : c)
    }
    if (Array.isArray(a) && !same(a, accounts)) {
      accounts = a
      emit('accountsChanged', a)
    }
  }

  window.addEventListener('message', (ev) => {
    if (ev.source !== window || ev.data?.target !== TO_PAGE) return
    const m = ev.data
    if (typeof m.id === 'number') {
      const w = waiting.get(m.id)
      if (!w) return
      waiting.delete(m.id)
      if (m.error) w.fail(failure(m.error))
      else w.ok(m.result)
      return
    }
    if (m.event === 'state') update(m.chainId, m.accounts)
  })

  const provider = {
    isWinterlock: true,
    request(args) {
      if (!args || typeof args !== 'object' || typeof args.method !== 'string') return Promise.reject(failure({ code: -32600, message: 'a request is { method, params }' }))
      const { method, params } = args
      const id = next++
      return new Promise((ok, fail) => {
        waiting.set(id, {
          ok: (r) => {
            if (method === 'eth_accounts' || method === 'eth_requestAccounts') update(undefined, r)
            if (method === 'eth_chainId') update(r)
            ok(r)
          },
          fail,
        })
        try {
          window.postMessage({ target: TO_CONTENT, id, method, params }, location.origin)
        } catch (e) {
          waiting.delete(id)
          fail(failure({ code: -32602, message: `the request's params can't be sent: ${e?.message ?? e}` }))
        }
      })
    },
    on(event, f) {
      if (!listeners.has(event)) listeners.set(event, new Set())
      listeners.get(event).add(f)
      return provider
    },
    removeListener(event, f) {
      listeners.get(event)?.delete(f)
      return provider
    },
  }
  provider.off = provider.removeListener
  window.__winterlockProvider = true

  const announce = () => window.dispatchEvent(new CustomEvent('eip6963:announceProvider', { detail: Object.freeze({ info, provider }) }))
  window.addEventListener('eip6963:requestProvider', announce)
  announce()
})()
