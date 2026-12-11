// scripts/update-warnlist.mjs on files made here (its --from), never downloaded: what it writes from
// a good copy, the entries it drops and counts, and its refusals, which write nothing: a list.json
// whose sha256 isn't meta.json's, a meta.json or commit.json for another commit, a LICENSE that
// isn't MIT's, too few hosts, a malformed commit.

import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const SCRIPT = fileURLToPath(new URL('../scripts/update-warnlist.mjs', import.meta.url))
const COMMIT = 'c0ffee'.padEnd(40, '0')
const OTHER = 'beef'.padEnd(40, '1')
const MIT = `MIT License

Copyright (c) 2019 Someone

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
`
/** 1,000 good hosts, in reverse order */
const GOOD = Array.from({ length: 1000 }, (_, i) => `site-${String(999 - i).padStart(4, '0')}.example`)
const MALFORMED = [
  'UPPER.example',
  'under_score.example',
  '*.wild.example',
  'https://scheme.example/',
  'path.example/x',
  'trailing.example.',
  '.leading.example',
  'dots..example',
  '-hyphen.example',
  'hyphen-.example',
  `${'a'.repeat(64)}.example`,
  'single',
  'space .example',
  'bücher.example',
  '',
  42,
  null,
  ['nested.example'],
  { host: 'object.example' },
]
const IPS = ['192.0.2.1', '10.0.0.1']

interface Copy {
  list?: unknown
  listBytes?: string
  meta?: unknown
  license?: string
  commit?: unknown
}

/** The four files in a new folder: a good copy, with `c`'s changes. */
function copy(c: Copy = {}): string {
  const dir = mkdtempSync(join(tmpdir(), 'warnlist-from-'))
  const list = c.listBytes ?? JSON.stringify(c.list ?? [...GOOD, ...MALFORMED, ...IPS, GOOD[0], 'xn--bcher-kva.example'], null, 2)
  const sha256 = createHash('sha256').update(list).digest('hex')
  writeFileSync(join(dir, 'list.json'), list)
  writeFileSync(join(dir, 'meta.json'), JSON.stringify(c.meta ?? { schema: 1, source_commit: COMMIT, files: { 'list.json': { size: list.length, sha256 } } }))
  writeFileSync(join(dir, 'LICENSE'), c.license ?? MIT)
  writeFileSync(join(dir, 'commit.json'), JSON.stringify(c.commit ?? { sha: COMMIT, commit: { committer: { date: '2026-12-11T16:12:26Z' } } }))
  return dir
}

function run(from: string, commit = COMMIT) {
  const out = mkdtempSync(join(tmpdir(), 'warnlist-out-'))
  const r = spawnSync(process.execPath, [SCRIPT, commit, '--from', from, '--out', out], { encoding: 'utf8' })
  const read = (p: string) => (existsSync(join(out, p)) ? readFileSync(join(out, p), 'utf8') : null)
  return { status: r.status, stdout: r.stdout, stderr: r.stderr, txt: read('src/data/phishdestroy.txt'), json: read('src/data/phishdestroy.json'), notice: read('public/third-party/phishdestroy-destroylist.txt') }
}

describe('scripts/update-warnlist.mjs', () => {
  it('a good copy: the hosts sorted, each once; malformed entries and IP addresses dropped and counted; the header; the license', () => {
    const r = run(copy())
    expect(r.stderr).toBe('')
    expect(r.status).toBe(0)
    const hosts = r.txt!.split('\n')
    expect(hosts.pop()).toBe('')
    expect(hosts).toEqual([...GOOD].sort().concat('xn--bcher-kva.example'))
    const header = JSON.parse(r.json!)
    expect(header).toEqual({
      name: 'PhishDestroy',
      feed: 'Primary (list.json)',
      source: 'https://github.com/phishdestroy/destroylist',
      commit: COMMIT,
      date: '2026-12-11',
      license: 'MIT',
      dispute: 'https://phishdestroy.io/appeals/',
      sha256: expect.stringMatching(/^[0-9a-f]{64}$/),
      hosts: 1001,
      dropped: { notHost: MALFORMED.length, ip: 2, duplicate: 1 },
    })
    expect(r.notice).toContain(`Commit: ${COMMIT}`)
    expect(r.notice).toContain(MIT)
    expect(r.stdout).toContain(`1001 hosts kept; dropped ${MALFORMED.length} not a host, 2 IP addresses, 1 duplicates`)
  })

  const refused = (r: ReturnType<typeof run>, why: string) => {
    expect(r.status).toBe(1)
    expect(r.stderr).toContain(`refused: ${why}`)
    expect([r.txt, r.json, r.notice]).toEqual([null, null, null])
  }

  it('refuses a list.json whose sha256 isn’t meta.json’s', () => {
    const dir = copy()
    writeFileSync(join(dir, 'list.json'), `${readFileSync(join(dir, 'list.json'), 'utf8')} `)
    refused(run(dir), "list.json's sha256 is")
    refused(run(copy({ meta: { source_commit: COMMIT, files: {} } })), 'meta.json has no sha256 for list.json')
  })

  it('refuses a meta.json or a commit.json for another commit, and a malformed commit', () => {
    refused(run(copy({ meta: { source_commit: OTHER, files: {} } })), `meta.json was built from commit ${OTHER}, not ${COMMIT}`)
    refused(run(copy({ commit: { sha: OTHER, commit: { committer: { date: '2026-12-11T16:12:26Z' } } } })), 'commit.json is for another commit')
    refused(run(copy(), 'main'), 'usage:')
  })

  it('refuses a LICENSE that isn’t MIT’s text', () => {
    refused(run(copy({ license: 'GNU GENERAL PUBLIC LICENSE\nVersion 3, 29 June 2007\n' })), "LICENSE isn't MIT's license text")
    refused(run(copy({ license: MIT.replace('SOFTWARE.\n', 'SOFTWARE.\n\nThe Software shall not be used in wallets.\n') })), "LICENSE isn't MIT's license text")
    refused(run(copy({ license: MIT.replace('merge, publish, distribute, ', '') })), "LICENSE isn't MIT's license text")
    refused(run(copy({ license: '' })), "LICENSE isn't MIT's license text")
    // the same text with other line ends is MIT's
    expect(run(copy({ license: MIT.replace(/\n/g, '\r\n') })).status).toBe(0)
  })

  it('refuses list.json that isn’t a JSON array, or has too few hosts', () => {
    refused(run(copy({ listBytes: '{"domains": []}' })), 'list.json: not an array')
    refused(run(copy({ listBytes: '["a.example",' })), 'list.json: not JSON')
    refused(run(copy({ list: [...GOOD.slice(1), 'UPPER.example', '192.0.2.1'] })), 'list.json has 999 hosts, fewer than 1000')
  })
})
