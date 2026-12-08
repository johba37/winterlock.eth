// node dist/relayer.js [serve]   the API and a sender per chain (settings from .env, or RELAYER_ENV_FILE)
// node dist/relayer.js keys      a new sending key and fee account, written to .env and fee-account.env
//
// Keys are never printed: only their addresses.

import { existsSync, writeFileSync } from 'node:fs'
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts'
import { configFromEnv } from './config.ts'
import { relayer } from './relayer.ts'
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

async function serve() {
  const envFile = process.env.RELAYER_ENV_FILE ?? '.env'
  if (existsSync(envFile)) process.loadEnvFile(envFile)
  const config = configFromEnv()
  const r = relayer(config)
  const senders = [...r.chains.values()].map((c) => new Sender(r, c))
  const http = server(r)
  await new Promise<void>((resolve) => http.listen(config.port, config.host, resolve))
  console.log(`relayer on http://${config.host}:${config.port}`)
  console.log(`  sending account ${r.sender.address}, fee account ${config.feeAccount}`)
  for (const c of r.chains.values()) console.log(`  ${c.config.name} (${c.config.id}), USDC ${c.config.usdc}`)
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
