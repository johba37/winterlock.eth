// safu's own leanSPHINCS signer: its SDK's wasm through sdk/src/lean-sphincs.ts, imported from the clone given.
//   node safu-sign.mjs <safu sdk/src> pub  <seed: 32 bytes hex>                 -> 0x public key (32 bytes)
//   node safu-sign.mjs <safu sdk/src> sign <seed: 32 bytes hex> <digest: 32 bytes hex>  -> 0x signature (7,740 bytes)
import { pathToFileURL } from 'node:url'

const [dir, cmd, seedHex, digest] = process.argv.slice(2)
const ls = await import(pathToFileURL(`${dir}/lean-sphincs.ts`).href)
ls.initSync()
const seed = Uint8Array.from(Buffer.from(seedHex.replace(/^0x/, ''), 'hex'))
if (seed.length !== 32) throw new Error('the seed is 32 bytes')
if (cmd === 'pub') {
  process.stdout.write(ls.keyGen(seed))
} else if (cmd === 'sign') {
  const signer = new ls.Signer(seed)
  const sig = signer.sign(digest)
  if (!ls.verify(signer.publicKey, digest, sig)) throw new Error('the signature does not verify')
  signer.dispose()
  process.stdout.write(sig)
} else {
  throw new Error(`unknown command ${cmd}`)
}
