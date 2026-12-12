// Extracts the subset of the ERC-7730 clear-signing registry that the app bundles
// (src/data/erc7730.json), and the list of function selectors named anywhere in it
// (src/data/selectors.json). The app reads both offline: nothing is fetched at run time
// (src/lib/erc7730.ts, src/lib/selectors.ts).
//
//   node scripts/erc7730-extract.mjs <registry checkout> <commit> [chain ids, comma-separated]
//
// The checkout is ethereum/clear-signing-erc7730-registry at <commit> (a tarball from GitHub, say).
// The script refuses a checkout whose LICENSE.md isn't CC0 1.0, and writes the URL, the commit and
// the license into both files. Chains default to Sepolia and the L2 test networks in
// src/lib/chains.ts, the L2s while they are still off; a test checks that they cover every enabled
// chain (test/erc7730.test.ts), so switching on another chain means running this again.
//
// Kept, for each descriptor with a deployment on those chains (its `includes` merged in, as ERC-7730
// says): the display formats and the definitions they use, the EIP-712 domain constraints, and the
// metadata a field can refer to. Left out to keep it small:
//   - deployments on other chains, and descriptors with none on these chains;
//   - descriptors bound only through a factory (`context.contract.factory`): checking one needs a
//     scan of the factory's logs, which the app doesn't do;
//   - what the app doesn't show: interpolated intents, `metadata.info`, address types, separators,
//     keys starting with `$` other than `$ref`, deprecated ABIs and EIP-712 schemas, unused
//     definitions, constants, maps and enums, and `"visible": "always"` (the default);
//   - the registry's tests and attestations.
// The selector list takes the function signatures of every calldata descriptor on every chain, the
// generic ERC files included, without their parameter names (half the size): a name for a
// selector, not a binding.

import { createHash } from 'node:crypto'
import { existsSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs'
import { dirname, join, normalize, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import { getAddress, parseAbiItem, toFunctionSelector, toFunctionSignature } from 'viem'

const here = dirname(fileURLToPath(import.meta.url))
const OUT = join(here, '..', 'src', 'data')
const SOURCE = 'https://github.com/ethereum/clear-signing-erc7730-registry'
/** Sepolia and the L2 test networks in src/lib/chains.ts: Arbitrum Sepolia and OP Sepolia are off
 * until the relayer serves them, and bundled already, so that switching them on needs no new run. */
const CHAINS = [11155111, 421614, 11155420]

const [root, commit, chainArg] = process.argv.slice(2)
if (!root || !commit || !/^[0-9a-f]{40}$/.test(commit)) throw new Error('usage: node scripts/erc7730-extract.mjs <registry checkout> <commit, 40 hex digits> [chain ids]')
const chains = chainArg ? chainArg.split(',').map(Number) : CHAINS
const license = readFileSync(join(root, 'LICENSE.md'), 'utf8')
if (!/^Creative Commons Legal Code\s+CC0 1\.0 Universal/.test(license)) throw new Error(`${root}/LICENSE.md isn't CC0 1.0: refused`)

/** Every JSON file under `dir`, but tests and attestations. */
function files(dir) {
  const out = []
  for (const name of readdirSync(dir).sort()) {
    const p = join(dir, name)
    if (statSync(p).isDirectory()) {
      if (!['tests', 'testsv2', 'sigs'].includes(name)) out.push(...files(p))
    } else if (name.endsWith('.json')) out.push(p)
  }
  return out
}

const isObject = (x) => x !== null && typeof x === 'object' && !Array.isArray(x)

/** ERC-7730's merge of an included file: the including file's keys win; `fields` arrays merge by
 * `path`, appending the ones the included file hasn't. */
function merge(base, over) {
  if (over === undefined) return base
  if (!isObject(base) || !isObject(over)) return over
  const out = { ...base }
  for (const [k, v] of Object.entries(over)) out[k] = k === 'fields' && Array.isArray(out[k]) && Array.isArray(v) ? mergeFields(out[k], v) : merge(out[k], v)
  return out
}

function mergeFields(a, b) {
  const out = [...a]
  for (const f of b) {
    const i = f.path === undefined ? -1 : out.findIndex((x) => x.path === f.path)
    if (i >= 0) out[i] = merge(out[i], f)
    else out.push(f)
  }
  return out
}

/** A descriptor with its `includes` merged in. */
function load(file, depth = 0) {
  if (depth > 4) throw new Error(`${file}: includes nest too deep`)
  const d = JSON.parse(readFileSync(file, 'utf8'))
  if (typeof d.includes !== 'string') return d
  const { includes, ...rest } = d
  return merge(load(normalize(join(dirname(file), includes)), depth + 1), rest)
}

const all = files(join(root, 'registry'))
const ercs = files(join(root, 'ercs'))
const base = (f) => f.split('/').pop()

// --- the descriptors on these chains ---

const descriptors = []
const byText = new Map()
const calldata = {}
const eip712 = {}
const skipped = { otherChains: 0, factory: [] }

/** The string paths in `x` that point into the descriptor ("$.metadata.…", "$.display.…"). */
function refs(x, out = new Set()) {
  if (typeof x === 'string' && x.startsWith('$.')) out.add(x)
  else if (Array.isArray(x)) x.forEach((v) => refs(v, out))
  else if (isObject(x)) Object.values(x).forEach((v) => refs(v, out))
  return out
}

/** Without keys starting with `$` (but `$ref`), interpolated intents, separators, address types and
 * the default visibility. */
function strip(x) {
  if (Array.isArray(x)) return x.map(strip)
  if (!isObject(x)) return x
  const out = {}
  for (const [k, v] of Object.entries(x)) {
    if (k.startsWith('$') && k !== '$ref') continue
    if (['interpolatedIntent', 'separator', 'screens', 'required', 'excluded', 'types'].includes(k)) continue
    if (k === 'visible' && v === 'always') continue
    out[k] = strip(v)
  }
  return out
}

/** What the app keeps of a merged descriptor. */
function compact(d) {
  const display = { formats: strip(d.display?.formats ?? {}) }
  // the definitions, constants, maps and enums that the formats use (a definition may use more)
  const used = refs(display)
  const defs = d.display?.definitions ?? {}
  for (const todo = [...used]; todo.length; ) {
    const m = /^\$\.display\.definitions\.([^.]+)$/.exec(todo.pop())
    if (!m || !defs[m[1]]) continue
    for (const x of refs(defs[m[1]])) {
      if (used.has(x)) continue
      used.add(x)
      todo.push(x)
    }
  }
  const pick = (section, obj) => {
    if (!isObject(obj)) return undefined
    const out = {}
    for (const [k, v] of Object.entries(obj)) if ([...used].some((r) => r === `$.${section}.${k}` || r.startsWith(`$.${section}.${k}.`))) out[k] = strip(v)
    return Object.keys(out).length ? out : undefined
  }
  const definitions = pick('display.definitions', defs)
  if (definitions) display.definitions = definitions
  const md = d.metadata ?? {}
  const metadata = {}
  for (const k of ['owner', 'contractName']) if (typeof md[k] === 'string') metadata[k] = md[k]
  if (isObject(md.token)) metadata.token = strip(md.token)
  for (const k of ['constants', 'maps', 'enums']) {
    const v = pick(`metadata.${k}`, md[k])
    if (v) metadata[k] = v
  }
  const out = { metadata, display }
  const e = d.context?.eip712
  if (e) {
    const ctx = {}
    if (isObject(e.domain)) ctx.domain = e.domain
    if (typeof e.domainSeparator === 'string') ctx.domainSeparator = e.domainSeparator
    out.context = { eip712: ctx }
  }
  return out
}

function add(d) {
  const text = JSON.stringify(d)
  if (!byText.has(text)) {
    byText.set(text, descriptors.length)
    descriptors.push(d)
  }
  return byText.get(text)
}

for (const file of all) {
  const kind = base(file).startsWith('calldata-') ? 'calldata' : base(file).startsWith('eip712-') ? 'eip712' : null
  if (!kind) continue
  const d = load(file)
  const ctx = kind === 'calldata' ? d.context?.contract : d.context?.eip712
  if (kind === 'calldata' && ctx?.factory && !ctx.deployments?.length) {
    skipped.factory.push(relative(root, file))
    continue
  }
  const on = (ctx?.deployments ?? []).filter((x) => chains.includes(Number(x.chainId)))
  if (!on.length) {
    skipped.otherChains++
    continue
  }
  const i = add(compact(d))
  for (const x of on) {
    const key = `${Number(x.chainId)}:${getAddress(x.address).toLowerCase()}`
    if (kind === 'calldata') {
      if (key in calldata && calldata[key] !== i) throw new Error(`${relative(root, file)}: a second calldata descriptor for ${key}`)
      calldata[key] = i
    } else (eip712[key] ??= []).includes(i) || eip712[key].push(i)
  }
}

// --- the selector list ---

/** A signature as ERC-7730 writes its keys: one space between a type and its name, none after a comma. */
const tidy = (s) =>
  s
    .replace(/\s+/g, ' ')
    .replace(/\s*([(,])\s*/g, '$1')
    .replace(/\s+([)[\]])/g, '$1')
    .replace(/([)\]])(?=[A-Za-z_$])/g, '$1 ')
    .trim()

const selectors = {}
let unparsed = 0
for (const file of [...all, ...ercs]) {
  if (!base(file).startsWith('calldata-')) continue
  for (const key of Object.keys(load(file).display?.formats ?? {})) {
    let sel
    let sig
    try {
      const item = parseAbiItem(`function ${tidy(key)}`)
      sel = toFunctionSelector(item).slice(2)
      sig = toFunctionSignature(item)
    } catch {
      unparsed++
      continue
    }
    const list = (selectors[sel] ??= [])
    if (!list.includes(sig)) list.push(sig)
  }
}
const sorted = Object.fromEntries(Object.entries(selectors).sort(([a], [b]) => a.localeCompare(b)))

const source = { source: SOURCE, commit, license: 'CC0-1.0' }
const write = (name, data) => {
  const text = `${JSON.stringify(data)}\n`
  writeFileSync(join(OUT, name), text)
  return { name, bytes: Buffer.byteLength(text), sha256: createHash('sha256').update(text).digest('hex') }
}
if (!existsSync(OUT)) throw new Error(`${OUT} is missing`)
const mainnets = chains.some((id) => [1, 10, 42161].includes(id))
if (mainnets && !chains.every((id) => [1, 10, 42161].includes(id))) throw new Error('Extract testnets and production networks separately.')
const a = write(mainnets ? 'erc7730-mainnets.json' : 'erc7730.json', { ...source, chains, calldata, eip712, descriptors })
const b = write('selectors.json', { ...source, selectors: sorted })
console.log(
  JSON.stringify(
    {
      written: [a, b],
      descriptors: descriptors.length,
      calldataDeployments: Object.keys(calldata).length,
      eip712Deployments: Object.keys(eip712).length,
      selectors: Object.keys(sorted).length,
      unparsedSignatures: unparsed,
      skippedOtherChains: skipped.otherChains,
      skippedFactoryOnly: skipped.factory,
    },
    null,
    2,
  ),
)
