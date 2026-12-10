// node dist/relayer.js [serve]   the API and a sender per chain (settings from .env, or RELAYER_ENV_FILE)
// node dist/relayer.js keys      a new sending key and fee account, written to .env and fee-account.env
//
// Keys are never printed: only their addresses.

import { existsSync, writeFileSync } from 'node:fs'
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts'
import { configFromEnv } from './config.ts'
import { tokenBalance } from './chain.ts'
import type { Relayer } from './relayer.ts'
import { relayer } from './relayer.ts'
import { backfill, prune } from './queue.ts'
import { Sender } from './sender.ts'
import { server } from './server.ts'

function keys() {
  const env = process.env.RELAYER_ENV_FILE ?? '.env'
  const fee = 'fee-account.env'
  for (const f of [env, fee]) if (existsSync(f)) throw new Error(`${f} exists: not overwritten`)
  const senderKey = generatePrivateKey()
  const feeKey = generatePrivateKey()
  const feeAccount = privateKeyToAccount(feeKey).address
  writeFileSync(
    fee,
    ['# The fee account: refunds are paid to it. The relayer does not read this file: keep the key', '# away from the relayer, so that its sending key alone reaches no fees.', `RELAYER_FEE_KEY=${feeKey}`, ''].join('\n'),
    { mode: 0o600, flag: 'wx' },
  )
  writeFileSync(
    env,
    ['# The relayer: see relayer.env.example for the other settings.', `RELAYER_SENDER_KEY=${senderKey}`, `RELAYER_FEE_ACCOUNT=${feeAccount}`, ''].join('\n'),
    { mode: 0o600, flag: 'wx' },
  )
  console.log(`sending account ${privateKeyToAccount(senderKey).address} (key in ${env})`)
  console.log(`fee account     ${feeAccount} (key in ${fee})`)
}

/** A fee account with no ETH or no USDC makes its first refund in that currency create state (an account, a
 * token balance): the quote counts it, but it costs the first Safe several times a usual transaction on Sepolia
 * (about 184k and 98k gas). One wei and one unit of USDC, sent once, avoid it. */
async function feeAccountWarnings(r: Relayer) {
  for (const c of r.chains.values()) {
    try {
      const [eth, usdc] = await Promise.all([c.client.getBalance({ address: r.config.feeAccount }), tokenBalance(c.client, c.config.usdc, r.config.feeAccount)])
      if (eth === 0n) console.log(`  warning: the fee account holds no ETH on ${c.config.name}: send it 1 wei once, or the first refund in ETH pays for creating it`)
      if (usdc === 0n) console.log(`  warning: the fee account holds no USDC on ${c.config.name}: send it 1 unit once, or the first refund in USDC pays for its token balance`)
    } catch (e) {
      console.log(`  warning: couldn't read the fee account's balances on ${c.config.name}: ${e instanceof Error ? e.message : e}`)
    }
  }
}

/**
 * The queue's files, watched: a line starting "ALERT:" each time a chain's file passes half, 80%
 * or 95% of its room, or the Safes not yet served pass 80% of their share. Nothing in the queue is
 * dropped, so a full file stays full until someone acts; the host's watcher sends these lines on.
 */
function watchQueues(r: Relayer, everyMs = 5 * 60_000) {
  const said = new Map<string, number>()
  const say = (key: string, level: number, line: string) => {
    if ((said.get(key) ?? 0) >= level) return
    said.set(key, level)
    console.log(`ALERT: ${line}`)
  }
  const check = () => {
    for (const c of r.chains.values()) {
      try {
        const u = r.store.queueUsage(c.config.id)
        const pct = (100 * u.used) / u.max
        const level = [95, 80, 50].find((x) => pct >= x)
        if (level) say(`file:${c.config.id}`, level, `the queue on ${c.config.name} is ${pct.toFixed(0)}% full (${u.used} of ${u.max} bytes)`)
        const share = (u.max * r.config.limits.queueNewSafesPercent) / 100
        if (share > 0 && u.unserved >= 0.8 * share) say(`new:${c.config.id}`, 80, `Safes not yet served hold ${u.unserved} of their ${share.toFixed(0)} bytes in the queue on ${c.config.name}`)
      } catch (e) {
        console.log(`ALERT: couldn't read the queue's file on ${c.config.name}: ${e instanceof Error ? e.message : e}`)
      }
    }
  }
  check()
  setInterval(check, everyMs).unref()
}

async function serve() {
  const envFile = process.env.RELAYER_ENV_FILE ?? '.env'
  if (existsSync(envFile)) process.loadEnvFile(envFile)
  const config = configFromEnv()
  const r = relayer(config)
  // hand-ins from before the queue, into it, before it answers anyone (queue.ts)
  await backfill(r, (m) => console.log(m))
  const senders = [...r.chains.values()].map((c) => new Sender(r, c))
  const http = server(r)
  await new Promise<void>((resolve) => http.listen(config.port, config.host, resolve))
  console.log(`relayer on http://${config.host}:${config.port}`)
  console.log(`  sending account ${r.sender.address}, fee account ${config.feeAccount}`)
  for (const c of r.chains.values()) console.log(`  ${c.config.name} (${c.config.id}), USDC ${c.config.usdc}`)
  await feeAccountWarnings(r)
  watchQueues(r)
  // the queue's old data, let go once an hour (queue.ts, prune)
  const pruning = () => prune(r, (m) => console.log(m)).catch((e) => console.log(`queue: prune failed: ${e instanceof Error ? e.message : e}`))
  void pruning()
  setInterval(pruning, 3_600_000).unref()
  for (const s of senders) s.start()
  const stop = async () => {
    http.close()
    await Promise.all(senders.map((s) => s.stop()))
    r.store.close()
    process.exit(0)
  }
  process.on('SIGINT', stop)
  process.on('SIGTERM', stop)
}

const cmd = process.argv[2] ?? 'serve'
const run = cmd === 'keys' ? async () => keys() : cmd === 'serve' ? serve : null
if (!run) {
  console.error('usage: relayer.js [serve | keys]')
  process.exit(2)
}
run().catch((e) => {
  console.error(e instanceof Error ? e.message : e)
  process.exit(1)
})
