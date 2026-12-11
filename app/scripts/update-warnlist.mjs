// Updates the warning list that comes with the app (src/lib/warnlist-bundled.ts): PhishDestroy's
// "Primary" feed, list.json in https://github.com/phishdestroy/destroylist (MIT), domains only. Not
// their "Community" feed or any other file of theirs: those merge lists under other licenses.
//
//   node scripts/update-warnlist.mjs <commit>               download, check, write
//   node scripts/update-warnlist.mjs <commit> --from <dir>  check and write files downloaded before
//
// <commit> is a commit of destroylist's main branch, 40 hex digits; the latest is
//   git ls-remote https://github.com/phishdestroy/destroylist refs/heads/main
// Downloaded into a new, empty folder (--download <dir>; by default a new temporary one), nothing
// else, and nothing in it is run:
//   list.json    raw.githubusercontent.com, at <commit>
//   LICENSE      raw.githubusercontent.com, at <commit>
//   meta.json    raw.githubusercontent.com, on their branch dist (--dist <ref>), which they rebuild
//                after every update: the commit it was built from, and a sha256 for each file
//   commit.json  api.github.com, the commit itself: its date
// Refused, with nothing written: a meta.json for another commit, a list.json whose sha256 isn't
// meta.json's, a LICENSE that isn't MIT's text, a commit.json for another commit, fewer than 1,000
// hosts. Every entry must be a plain host in lower case: labels of letters, digits and hyphens
// (an IDN in punycode), two labels or more, the last not all digits (no IP addresses). Any other
// entry is dropped and counted.
//
// Written (--out <dir>, by default this app's folder; the build reads only these, offline):
//   src/data/phishdestroy.txt   the hosts, one per line, in byte order, each once
//   src/data/phishdestroy.json  the source, commit, date of the commit, license, sha256 of
//                               list.json, and how many hosts were kept and dropped
//   public/third-party/phishdestroy-destroylist.txt   their LICENSE, which the app ships

import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const REPO = 'phishdestroy/destroylist'
const SOURCE = `https://github.com/${REPO}`
const DISPUTE = 'https://phishdestroy.io/appeals/'
const MIN_HOSTS = 1000
/** The largest download taken, per file. */
const MAX_BYTES = { 'list.json': 64 << 20, 'LICENSE': 64 << 10, 'meta.json': 1 << 20, 'commit.json': 1 << 20 }

/** MIT's license text after its copyright line, spaces collapsed. */
const MIT = `Permission is hereby granted, free of charge, to any person obtaining a copy of this software and associated documentation files (the "Software"), to deal in the Software without restriction, including without limitation the rights to use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies of the Software, and to permit persons to whom the Software is furnished to do so, subject to the following conditions: The above copyright notice and this permission notice shall be included in all copies or substantial portions of the Software. THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.`

const LABEL = '[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?'
const HOST = new RegExp(`^(?=.{1,253}$)(?:${LABEL}\\.)+${LABEL}$`)

class Refused extends Error {}
const refuse = (why) => {
  throw new Refused(why)
}

function args(argv) {
  const [commit, ...rest] = argv
  const opts = { commit, from: null, download: null, out: join(here, '..'), dist: 'dist' }
  for (let i = 0; i < rest.length; i += 2) {
    const k = rest[i].replace(/^--/, '')
    if (!['from', 'download', 'out', 'dist'].includes(k) || rest[i + 1] === undefined) refuse(`unknown option ${rest[i]}`)
    opts[k] = rest[i + 1]
  }
  if (!/^[0-9a-f]{40}$/.test(commit ?? '')) refuse('usage: node scripts/update-warnlist.mjs <commit, 40 hex digits> [--from <dir>] [--download <dir>] [--dist <ref>] [--out <dir>]')
  if (!/^[A-Za-z0-9._/-]{1,100}$/.test(opts.dist) || opts.dist.includes('..')) refuse(`--dist ${opts.dist}: not a ref`)
  return opts
}

/** A download, at most `max` bytes. */
async function get(url, max) {
  const r = await fetch(url, { redirect: 'error', headers: { accept: url.startsWith('https://api.github.com/') ? 'application/vnd.github+json' : '*/*' } })
  if (!r.ok) refuse(`${url}: HTTP ${r.status}`)
  const chunks = []
  let n = 0
  for await (const c of r.body) {
    n += c.length
    if (n > max) refuse(`${url}: larger than ${max} bytes`)
    chunks.push(c)
  }
  return Buffer.concat(chunks)
}

/** Downloads the four files into `dir`, a new or empty folder. */
async function download(commit, dist, dir) {
  if (existsSync(dir) && readdirSync(dir).length) refuse(`${dir} isn't empty`)
  mkdirSync(dir, { recursive: true })
  const raw = (ref, path) => `https://raw.githubusercontent.com/${REPO}/${ref}/${path}`
  const urls = {
    'list.json': raw(commit, 'list.json'),
    'LICENSE': raw(commit, 'LICENSE'),
    'meta.json': raw(dist, 'meta.json'),
    'commit.json': `https://api.github.com/repos/${REPO}/commits/${commit}`,
  }
  for (const [name, url] of Object.entries(urls)) {
    writeFileSync(join(dir, name), await get(url, MAX_BYTES[name]))
    console.log(`downloaded ${url}`)
  }
}

/** JSON from bytes that must be UTF-8. */
function json(name, bytes) {
  try {
    return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes))
  } catch (e) {
    refuse(`${name}: not JSON (${e.message})`)
  }
}

const isObject = (x) => x !== null && typeof x === 'object' && !Array.isArray(x)

/** The checked list and what to write, from the downloaded files' bytes; refuses on any check. */
export function build(commit, files) {
  for (const [name, max] of Object.entries(MAX_BYTES)) {
    if (!files[name]) refuse(`${name} is missing`)
    if (files[name].length > max) refuse(`${name}: larger than ${max} bytes`)
  }
  // the commit, and its date
  const c = json('commit.json', files['commit.json'])
  if (!isObject(c) || c.sha !== commit) refuse(`commit.json is for another commit than ${commit}`)
  const when = c.commit?.committer?.date
  if (typeof when !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/.test(when)) refuse('commit.json has no date')
  const date = when.slice(0, 10)
  // meta.json: built from this commit, and list.json's sha256
  const meta = json('meta.json', files['meta.json'])
  if (!isObject(meta)) refuse('meta.json: not an object')
  if (meta.source_commit !== commit) {
    const other = typeof meta.source_commit === 'string' && /^[0-9a-f]{40}$/.test(meta.source_commit) ? meta.source_commit : 'unknown'
    refuse(`meta.json was built from commit ${other}, not ${commit}: run again with that commit, or name a dist commit built from this one (--dist)`)
  }
  const want = meta.files?.['list.json']?.sha256
  if (typeof want !== 'string' || !/^[0-9a-f]{64}$/.test(want)) refuse('meta.json has no sha256 for list.json')
  const sha256 = createHash('sha256').update(files['list.json']).digest('hex')
  if (sha256 !== want) refuse(`list.json's sha256 is ${sha256}, meta.json says ${want}`)
  // LICENSE: MIT's text, with a copyright line
  const license = new TextDecoder('utf-8').decode(files.LICENSE)
  const words = license.replace(/^﻿/, '').replace(/\s+/g, ' ').trim()
  const m = /^MIT License Copyright \(c\) [^"]{1,200}? (Permission is hereby granted.*)$/.exec(words)
  if (!m || m[1] !== MIT) refuse("LICENSE isn't MIT's license text")
  // the hosts
  const list = json('list.json', files['list.json'])
  if (!Array.isArray(list)) refuse('list.json: not an array')
  const dropped = { notHost: 0, ip: 0, duplicate: 0 }
  const seen = new Set()
  for (const e of list) {
    if (typeof e !== 'string' || !HOST.test(e)) dropped.notHost++
    else if (/^[0-9]+$/.test(e.slice(e.lastIndexOf('.') + 1))) dropped.ip++
    else if (seen.has(e)) dropped.duplicate++
    else seen.add(e)
  }
  if (seen.size < MIN_HOSTS) refuse(`list.json has ${seen.size} hosts, fewer than ${MIN_HOSTS}`)
  // byte order: the hosts are ASCII, so JavaScript's order of code units
  const hosts = [...seen].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))
  const header = {
    name: 'PhishDestroy',
    feed: 'Primary (list.json)',
    source: SOURCE,
    commit,
    date,
    license: 'MIT',
    dispute: DISPUTE,
    sha256,
    hosts: hosts.length,
    dropped,
  }
  const notice = `A copy of PhishDestroy's destroylist, its "Primary" feed (list.json), comes with Winterlock
as a warning list (app/src/data/phishdestroy.txt).
Source: ${SOURCE}
Commit: ${commit}
Their LICENSE file at that commit:

${license.replace(/^﻿/, '')}`
  return {
    header,
    files: {
      'src/data/phishdestroy.txt': `${hosts.join('\n')}\n`,
      'src/data/phishdestroy.json': `${JSON.stringify(header, null, 2)}\n`,
      'public/third-party/phishdestroy-destroylist.txt': notice.endsWith('\n') ? notice : `${notice}\n`,
    },
  }
}

async function main() {
  const o = args(process.argv.slice(2))
  let dir = o.from
  if (!dir) {
    dir = o.download ?? mkdtempSync(join(tmpdir(), 'destroylist-'))
    await download(o.commit, o.dist, dir)
  }
  const files = {}
  for (const name of Object.keys(MAX_BYTES)) {
    const p = join(dir, name)
    if (existsSync(p)) files[name] = readFileSync(p)
  }
  const { header, files: out } = build(o.commit, files)
  for (const [path, text] of Object.entries(out)) {
    mkdirSync(dirname(join(o.out, path)), { recursive: true })
    writeFileSync(join(o.out, path), text)
  }
  const d = header.dropped
  console.log(`PhishDestroy at ${o.commit} (${header.date}): ${header.hosts} hosts kept; dropped ${d.notHost} not a host, ${d.ip} IP addresses, ${d.duplicate} duplicates`)
  console.log(`written: ${Object.keys(out).join(', ')} under ${o.out}`)
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  main().catch((e) => {
    console.error(e instanceof Refused ? `refused: ${e.message}` : e)
    process.exitCode = 1
  })
}
