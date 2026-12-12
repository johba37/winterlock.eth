// Browser regression gates. Public branches and PRs run an explicit subset without the private
// relayer. Trusted runs require the relayer and run all the requested tests without skips.
// The extension tier excludes live WalletConnect. Live Sepolia and store screenshots are separate.
//
// In app/: node e2e/ci.ts public|smoke|full|extension [--workers=N]
// For all offline browser checks together, see scripts/regression.sh.

import { spawnSync } from 'node:child_process'
import { appendFileSync, existsSync, readFileSync, readdirSync, rmSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const app = join(here, '..')

const PUBLIC = ['lock', 'services', 'earlier-setup', 'message-guards', 'admin-board', 'admin-setup']
const SMOKE = [
  ...PUBLIC,
  'companion',
  'admin-solo',
  'admin-queues',
  'replace-cancel',
  'recipient-checks',
  'approval-guards',
  'admin-find-safes',
  'readable-calls',
  'admin-checked-queue',
  'admin-switcher',
  'queue-trust',
]
type Tier = 'public' | 'smoke' | 'full' | 'extension'

/** Use the Playwright configs for discovery. Non-extension files may be added without editing CI. */
export function specs(tier: Tier, ignore: RegExp[], extension: RegExp): string[] {
  const all = readdirSync(here)
    .filter((f) => f.endsWith('.spec.ts') && !f.endsWith('-live.spec.ts'))
    .filter((f) => f !== 'store-shots.spec.ts' && f !== 'extension-walletconnect.spec.ts')
    .filter((f) => (tier === 'extension' ? extension.test(f) : !ignore.some((r) => r.test(f))))
    .map((f) => f.slice(0, -'.spec.ts'.length))
  const names = tier === 'public' ? PUBLIC : tier === 'smoke' ? SMOKE : all
  if (!names.length) throw new Error(`No specs for ${tier}`)
  for (const n of names) if (!all.includes(n)) throw new Error(`No spec e2e/${n}.spec.ts in ${tier}`)
  return names.map((n) => `e2e/${n}.spec.ts`)
}

interface JsonTest {
  projectName: string
  status: 'expected' | 'unexpected' | 'flaky' | 'skipped'
  annotations?: { type: string; description?: string }[]
  results?: { annotations?: { type: string; description?: string }[] }[]
}
interface JsonSuite {
  file: string
  specs?: { tests: JsonTest[] }[]
  suites?: JsonSuite[]
}

interface FileResult {
  passed: number
  flaky: number
  failed: number
  skipped: number
  reasons: Set<string>
}

/** Per spec file: its tests' outcomes and why the skipped ones skipped. */
export function results(report: { suites?: JsonSuite[] }): Map<string, FileResult> {
  const out = new Map<string, FileResult>()
  const visit = (s: JsonSuite) => {
    const file = basename(s.file)
    for (const spec of s.specs ?? []) {
      for (const t of spec.tests) {
        let r = out.get(file)
        if (!r) out.set(file, (r = { passed: 0, flaky: 0, failed: 0, skipped: 0, reasons: new Set() }))
        if (t.status === 'expected') r.passed++
        else if (t.status === 'flaky') r.flaky++
        else if (t.status === 'unexpected') r.failed++
        else {
          r.skipped++
          const notes = [...(t.annotations ?? []), ...(t.results ?? []).flatMap((x) => x.annotations ?? [])]
          for (const a of notes) if (a.type === 'skip' && a.description) r.reasons.add(a.description)
        }
      }
    }
    for (const c of s.suites ?? []) visit(c)
  }
  for (const s of report.suites ?? []) visit(s)
  return out
}

/** A skipped test can hide behind passing tests in the same file. Check both cases and files. */
export function summary(tier: Tier, files: string[], res: Map<string, FileResult>) {
  const lines = [`### Browser specs, ${tier}`, '']
  if (tier === 'public') {
    lines.push(
      `**Partial check.** ${PUBLIC.length} of ${SMOKE.length} smoke files. No private relayer or packaged extension tests.`,
      '',
      `Requires trusted smoke coverage: ${SMOKE.filter((name) => !PUBLIC.includes(name)).join(', ')}.`,
      '',
    )
  }
  if (tier === 'extension') lines.push('Chromium and Firefox on the local chain. Live WalletConnect runs separately.', '')
  lines.push('| Spec file | Passed | Flaky | Failed | Skipped | Why skipped |', '|---|---:|---:|---:|---:|---|')
  const incomplete: string[] = []
  for (const f of files) {
    const name = basename(f, '.spec.ts')
    const r = res.get(basename(f))
    if (!r || !r.passed || r.failed || r.skipped || r.flaky) incomplete.push(name)
    if (!r) {
      lines.push(`| ${name} | | | | | not run |`)
      continue
    }
    lines.push(`| ${name} | ${r.passed} | ${r.flaky} | ${r.failed} | ${r.skipped} | ${[...r.reasons].join('; ')} |`)
  }
  return { markdown: lines.join('\n') + '\n', incomplete }
}

function requireFile(path: string | undefined, what: string) {
  if (!path || !statSync(path, { throwIfNoEntry: false })?.isFile()) throw new Error(`Missing ${what}`)
}

export function preflight(tier: Tier, env: NodeJS.ProcessEnv) {
  if (tier !== 'public') requireFile(env.RELAYER_BUILD, 'RELAYER_BUILD. Set it to the private relayer’s dist/relayer.js.')
  requireFile(env.ANVIL ?? join(homedir(), '.foundry/bin/anvil'), 'anvil. Install Foundry or set ANVIL.')
  if (tier === 'extension') {
    for (const key of ['EXTENSION_DIR', 'FIREFOX_EXTENSION_DIR']) {
      const dir = env[key]
      requireFile(dir && join(dir, 'manifest.json'), `${key}/manifest.json`)
    }
  } else {
    requireFile(join(app, '../target/release/examples/phone'), 'phone example. Run cargo build --release -p winterlock-admin-tool --example phone.')
  }
}

async function main() {
  const [tier, ...args] = process.argv.slice(2)
  if (!['public', 'smoke', 'full', 'extension'].includes(tier) || args.some((a) => !/^--workers=[1-9]\d*$/.test(a))) {
    throw new Error('usage: node e2e/ci.ts public|smoke|full|extension [--workers=N]')
  }
  const mode = tier as Tier
  preflight(mode, process.env)
  const config = (await import(pathToFileURL(join(app, 'playwright.config.ts')).href)).default
  const packages = (await import(pathToFileURL(join(app, 'playwright.extension.config.ts')).href)).default
  const ignore = config.projects.find((p: { name: string }) => p.name === 'local').testIgnore
  const files = specs(mode, [ignore].flat(), packages.testMatch)
  const selector = mode === 'extension' ? ['--config=playwright.extension.config.ts'] : ['--project=local']
  const json = join(app, 'test-results', `ci-${tier}.json`)
  rmSync(json, { force: true })
  const run = spawnSync(
    process.execPath,
    [join(app, 'node_modules/@playwright/test/cli.js'), 'test', ...selector, '--forbid-only', '--reporter=list,html,json', `--output=test-results/${tier}`, ...args, ...files],
    {
      cwd: app,
      stdio: 'inherit',
      env: {
        ...process.env,
        WINTERLOCK_REGRESSION: '1',
        E2E_FORK_URL: 'state',
        PLAYWRIGHT_JSON_OUTPUT_FILE: json,
        PLAYWRIGHT_HTML_OUTPUT_DIR: join(app, 'playwright-report', tier),
        PLAYWRIGHT_HTML_OPEN: 'never',
      },
    },
  )
  if (run.error) throw run.error
  if (!existsSync(json)) throw new Error('No JSON report from Playwright')
  const report = JSON.parse(readFileSync(json, 'utf8'))
  const { markdown, incomplete } = summary(mode, files, results(report))
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, markdown)
  else console.log(markdown)
  if (incomplete.length) console.error(`::error::Missing, skipped, flaky or failed tests in ${incomplete.join(', ')}`)
  process.exitCode = run.status === 0 && !incomplete.length && !report.errors?.length ? 0 : 1
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) await main()
