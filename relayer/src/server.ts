// The HTTP API, open to any tool: no accounts, no keys. The relayer knows its transactions by the
// refund receiver; the owners' signatures fix its terms.
//
//   GET  /                    the chains served, the fee account, the currencies and the fee
//   POST /quote               → the refund fields, the SafeTx hash to sign, the total
//   POST /transactions        a signed SafeTx → its id (the SafeTx hash) and status
//   GET  /transactions/{id}   waiting, sent, included or refused, with the reason
//   POST /setup               a device's key tree for a Safe (and the owner's creation and admin
//                             operations it needs), paid by the relayer → its id
//   GET  /setup/{id}          waiting, sent, included or refused
//   /queue/{chainId}/api/…    a queue of proposals and confirmations per chain and Safe, in the
//                             shapes of Safe's Transaction Service (queue.ts)

import { type IncomingMessage, type Server, type ServerResponse, createServer } from 'node:http'
import { type Address, getAddress, isAddress } from 'viem'
import { adminOps, putAdminOps } from './admin-ops.ts'
import { nodeFailed, overBudget } from './chain.ts'
import { Refused, Unavailable } from './errors.ts'
import { handIn } from './handin.ts'
import { RateLimit } from './limits.ts'
import { setup, setupView } from './setup.ts'
import { applyOps } from './apply-ops.ts'
import { chainId as chainIdOf, safeTxJson } from './parse.ts'
import { confirm, propose, queueLimits, queueList, queueOne, queueView } from './queue.ts'
import { chainOf } from './relayer.ts'
import { quote } from './quote.ts'
import type { Relayer } from './relayer.ts'
import type { Record } from './store.ts'

const MAX_BODY = 256 * 1024

/** A transaction's record as the API shows it. */
export function view(rec: Record) {
  return {
    id: rec.id,
    chainId: rec.chain,
    safe: rec.safe,
    nonce: rec.tx.nonce.toString(),
    status: rec.status,
    reason: rec.reason || undefined,
    currency: rec.currency,
    safeTx: safeTxJson(rec.tx),
    txHash: rec.txHash,
    callSuccess: rec.callSuccess,
    payment: rec.payment?.toString(),
    sentByOthers: rec.elsewhere || undefined,
    createdAt: new Date(rec.createdAt).toISOString(),
    updatedAt: new Date(rec.updatedAt).toISOString(),
  }
}

function send(res: ServerResponse, status: number, body: unknown, headers: { [k: string]: string } = {}) {
  const text = JSON.stringify(body, (_, v) => (typeof v === 'bigint' ? v.toString() : v))
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...headers })
  res.end(text)
}

function readBody(req: IncomingMessage): Promise<unknown> {
  return new Promise((resolve, reject) => {
    let size = 0
    const parts: Buffer[] = []
    req.on('data', (c: Buffer) => {
      size += c.length
      if (size > MAX_BODY) {
        reject(new Refused('the request is too large', 413))
        req.destroy()
      } else parts.push(c)
    })
    req.on('end', () => {
      try {
        resolve(JSON.parse(Buffer.concat(parts).toString('utf8')))
      } catch {
        reject(new Refused('the request is not JSON'))
      }
    })
    req.on('error', reject)
  })
}

/** The client's address, for the limits. Behind our own proxy (one hop: nginx on the droplet,
 * through the SSH tunnel) it is the last X-Forwarded-For entry, the one that proxy saw: entries
 * before it come from the client and can say anything. */
export function clientIp(req: Pick<IncomingMessage, 'headers' | 'socket'>, trustProxy: boolean): string {
  if (trustProxy) {
    const f = req.headers['x-forwarded-for']
    const last = (Array.isArray(f) ? f.join(',') : f)?.split(',').at(-1)?.trim()
    if (last) return last
  }
  return req.socket.remoteAddress ?? 'unknown'
}

/** The Safe a request names, for its limit. */
function safeOf(body: unknown): Address | undefined {
  const s = (body as { safe?: unknown } | null)?.safe
  return typeof s === 'string' && isAddress(s, { strict: false }) ? getAddress(s) : undefined
}

/** The chain a request names, for the ceiling on Safes not yet served. */
function chainOfBody(body: unknown): number | undefined {
  const c = (body as { chainId?: unknown } | null)?.chainId
  const n = typeof c === 'string' ? Number(c) : c
  return typeof n === 'number' && Number.isSafeInteger(n) ? n : undefined
}

export function server(r: Relayer, log: (m: string) => void = (m) => console.log(m)): Server {
  const limit = new RateLimit()
  // a ceiling that answers 503 says so in the log, at most once per five minutes each: the host's
  // relayer watch sends "ALERT:" lines on
  const alerted = new Map<string, number>()
  const alert = (kind: string, line: string) => {
    const now = Date.now()
    if (now - (alerted.get(kind) ?? 0) < 300_000) return
    alerted.set(kind, now)
    log(`ALERT: ${line}`)
  }
  const sweep = setInterval(() => limit.sweep(), 60_000)
  sweep.unref()
  const L = r.config.limits

  const handle = async (req: IncomingMessage, res: ServerResponse) => {
    const url = new URL(req.url ?? '/', 'http://relayer')
    const ip = clientIp(req, r.config.trustProxy)
    const cors = { 'access-control-allow-origin': '*' }
    const over = () => send(res, 429, { error: 'too many requests: try again in a minute' }, { ...cors, 'retry-after': '60' })
    // a Safe this relayer hasn't served costs reads of the chain that nothing has paid for: all of
    // them together have a ceiling, so that many clients can't use up the node; served Safes pass
    const busy = (chainId: number | undefined, safe: Address | undefined) =>
      safe !== undefined && chainId !== undefined && !r.store.knowsSafe(chainId, safe) && !limit.take('unknown-safes', L.unknownSafesPerMinute)
    const tooBusy = () => {
      alert('unknown-safes', `requests for Safes not yet served passed ${L.unknownSafesPerMinute} a minute: they are answered 503`)
      return send(res, 503, { error: 'the relayer is busy with Safes it hasn’t served before: try again in a minute' }, { ...cors, 'retry-after': '60' })
    }

    if (req.method === 'OPTIONS') {
      res.writeHead(204, { ...cors, 'access-control-allow-methods': 'GET, POST, OPTIONS', 'access-control-allow-headers': 'content-type', 'access-control-max-age': '86400' })
      res.end()
      return
    }
    if (req.method === 'GET' && url.pathname === '/') {
      if (!limit.take(`read:${ip}`, L.readsPerIp)) return over()
      return send(
        res,
        200,
        {
          chains: [...r.chains.values()].map((c) => ({
            chainId: c.config.id,
            name: c.config.name,
            currencies: { USDC: c.config.usdc, ETH: null },
            queue: `/queue/${c.config.id}/api`,
            // a test network's free setups, and the first balance a Safe gets with its first setup
            ...(c.config.freeSetups ? { freeSetups: true } : {}),
            ...(c.config.grant ? { grant: { usdc: c.config.grant.usdc.toString(), perDay: c.config.grant.perDay } } : {}),
          })),
          feeAccount: r.config.feeAccount,
          feeUsd: r.config.pricing.feeUsd.toString(),
          usdDecimals: 6,
          // the queue's limits, for clients to check before they sign (queue.ts)
          queueLimits: queueLimits(r.config.limits),
          setup: { perDay: r.config.setup.perDay, perSafePerDay: r.config.setup.perSafePerDay, renewWithin: r.config.setup.renewWithin, minSafeBalance: r.config.setup.minSafeBalance.toString() },
        },
        cors,
      )
    }
    const m = /^\/transactions\/(0x[0-9a-fA-F]{64})$/.exec(url.pathname)
    if (req.method === 'GET' && m) {
      if (!limit.take(`read:${ip}`, L.readsPerIp)) return over()
      const rec = r.store.get(m[1] as `0x${string}`)
      return rec ? send(res, 200, view(rec), cors) : send(res, 404, { error: 'no such transaction here' }, cors)
    }
    const ms = /^\/setup\/(0x[0-9a-fA-F]{64})$/.exec(url.pathname)
    if (req.method === 'GET' && ms) {
      if (!limit.take(`read:${ip}`, L.readsPerIp)) return over()
      const rec = r.store.getSetup(ms[1] as `0x${string}`)
      return rec ? send(res, 200, setupView(rec), cors) : send(res, 404, { error: 'no such setup here' }, cors)
    }
    const mo = /^\/admin-operations\/(0x[0-9a-fA-F]{40})$/.exec(url.pathname)
    if (req.method === 'GET' && mo) {
      if (!limit.take(`read:${ip}`, L.readsPerIp)) return over()
      return send(res, 200, adminOps(r, getAddress(mo[1])), cors)
    }
    const mq = /^\/queue\/(\d{1,16})\/api(\/.*)$/.exec(url.pathname)
    if (mq) {
      const chainId = chainIdOf(mq[1])
      chainOf(r, chainId) // a chain this relayer serves, before its queue is looked at
      const path = mq[2].endsWith('/') ? mq[2] : `${mq[2]}/`
      const one = /^\/v2\/multisig-transactions\/(0x[0-9a-fA-F]{64})\/$/.exec(path)
      const list = /^\/v2\/safes\/(0x[0-9a-fA-F]{40})\/multisig-transactions\/$/.exec(path)
      const confirmation = /^\/v1\/multisig-transactions\/(0x[0-9a-fA-F]{64})\/confirmations\/$/.exec(path)
      if (req.method === 'GET' && (one || list)) {
        if (!limit.take(`read:${ip}`, L.readsPerIp)) return over()
        if (one) return send(res, 200, queueOne(r, chainId, one[1]), cors)
        const self = new URL(req.url ?? '/', r.config.publicUrl ?? `http://${req.headers.host ?? 'relayer'}`)
        return send(res, 200, queueList(r, chainId, list![1], self), cors)
      }
      if (req.method === 'POST' && (list || confirmation)) {
        if (!limit.take(`queue:${ip}`, L.queueWritesPerIp)) return over()
        // a Safe's limit counts only writes that are taken, so that nobody else can use it up
        // (a repeat of what is kept doesn't count either: kept signatures are public)
        const safe = list ? getAddress(list[1]) : r.store.queueTx(chainId, confirmation![1] as `0x${string}`)?.safe
        if (safe && !limit.room(`queue-safe:${safe}`, L.queueWritesPerSafe)) return over()
        if (busy(chainId, safe)) return tooBusy()
        const body = await readBody(req)
        let stored: boolean
        let answer: unknown
        if (list) {
          const p = await propose(r, chainId, list[1], body)
          ;[stored, answer] = [p.stored, queueView(r, p.tx)]
        } else {
          const c = await confirm(r, chainId, confirmation![1], body)
          ;[stored, answer] = [c.stored, { signature: c.signature }]
        }
        if (safe && stored) limit.take(`queue-safe:${safe}`, L.queueWritesPerSafe)
        return send(res, 201, answer, cors)
      }
      return send(res, 404, { error: 'not found in the queue’s API' }, cors)
    }
    if (req.method === 'POST' && url.pathname === '/admin-operations/apply') {
      if (!limit.take(`apply:${ip}`, L.appliesPerIp)) return over()
      return send(res, 200, setupView(await applyOps(r, await readBody(req))), cors)
    }
    if (req.method === 'POST' && url.pathname === '/admin-operations') {
      if (!limit.take(`admin-ops:${ip}`, L.adminOpsPerIp)) return over()
      return send(res, 200, await putAdminOps(r, await readBody(req)), cors)
    }
    if (req.method === 'POST' && url.pathname === '/setup') {
      if (!limit.take(`setup:${ip}`, L.setupsPerIp)) return over()
      return send(res, 200, setupView(await setup(r, await readBody(req))), cors)
    }
    if (req.method === 'POST' && (url.pathname === '/quote' || url.pathname === '/transactions')) {
      const isQuote = url.pathname === '/quote'
      if (!limit.take(`${isQuote ? 'quote' : 'handin'}:${ip}`, isQuote ? L.quotesPerIp : L.handInsPerIp)) return over()
      const body = await readBody(req)
      const safe = safeOf(body)
      // a quote asks nothing of the owners, so its Safe's limit is per client; a hand-in's counts
      // only when it is taken, so that nobody else can use it up
      if (isQuote && safe && !limit.take(`quote-safe:${safe}:${ip}`, L.quotesPerSafe)) return over()
      if (!isQuote && safe && !limit.room(`handin-safe:${safe}`, L.handInsPerSafe)) return over()
      if (busy(chainOfBody(body), safe)) return tooBusy()
      if (isQuote) return send(res, 200, await quote(r, body), cors)
      // a hand-in already known (its fields are public) doesn't count for the Safe
      const taken = { stored: false }
      const rec = await handIn(r, body, taken)
      if (safe && taken.stored) limit.take(`handin-safe:${safe}`, L.handInsPerSafe)
      return send(res, 200, view(rec), cors)
    }
    send(res, 404, { error: 'not found' }, cors)
  }

  return createServer((req, res) => {
    handle(req, res).catch((e) => {
      const cors = { 'access-control-allow-origin': '*' }
      if (e instanceof Refused) return send(res, e.status, { error: e.message }, cors)
      if (e instanceof Unavailable) return send(res, 503, { error: e.message }, { ...cors, 'retry-after': '30' })
      if (overBudget(e)) {
        alert('calls', `requests used the node calls the relayer allows them (${r.config.limits.chainCallsPerMinute} a minute, ${r.config.limits.chainCallsPerDay} a day): they are answered 503`)
        return send(res, 503, { error: 'the relayer is busy: try again in a minute' }, { ...cors, 'retry-after': '60' })
      }
      if (nodeFailed(e)) {
        log(`node failed on ${req.method} ${req.url}: ${e instanceof Error ? e.message.split('\n')[0] : e}`)
        return send(res, 503, { error: 'the relayer’s node didn’t answer: try again shortly' }, { ...cors, 'retry-after': '30' })
      }
      log(`error on ${req.method} ${req.url}: ${e instanceof Error ? (e.stack ?? e.message) : e}`)
      send(res, 500, { error: 'the relayer failed on this request' }, cors)
    })
  })
}
