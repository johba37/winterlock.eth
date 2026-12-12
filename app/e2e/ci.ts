// The browser specs in CI (.github/workflows/tests.yml and e2e.yml; issue #59), in one of two tiers:
//   smoke  the main paths and the quick specs, on every push and pull request that changes the app;
//   full   every spec of the `local` project, nightly and by hand.
// The `live` project (Sepolia, keys) and the extension's specs (their own build) are not run here;
// store-shots.spec.ts records the store's screenshots and is no test. Specs that need what the run
// lacks skip, as they do locally: without the relayer's build (RELAYER_BUILD, from the private
// relayer repository) most of them do. A run says which skipped and why, in the job's summary
// (GITHUB_STEP_SUMMARY) and as a notice, so a green run without the relayer doesn't read as "the
// main paths passed".
//
// usage, in app/: node e2e/ci.ts smoke|full [more playwright arguments]
// Writes the HTML report to playwright-report/ and Playwright's JSON report to
// test-results/ci-report.json.

import { spawnSync } from 'node:child_process'
import { appendFileSync, existsSync, readFileSync, readdirSync } from 'node:fs'
import { basename, dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const app = join(here, '..')

// The issue's list, then the quick ones, among them every spec that runs without the relayer.
const SMOKE = [
  'lock',
  'admin-solo',
  'admin-queues',
  'replace-cancel',
  'recipient-checks',
  'approval-guards',
  'admin-find-safes',
  'services',
  'earlier-setup',
  'message-guards',
  'admin-board',
  'admin-setup',
  'readable-calls',
  'admin-checked-queue',
  'admin-switcher',
  'queue-trust',
]
const NOT_IN_CI = ['store-shots']

/** The spec files of a tier, as paths from app/; `ignore`: the `local` project's testIgnore. */
export function specs(tier: string, ignore: RegExp[]): string[] {
  const all = readdirSync(here)
    .filter((f) => f.endsWith('.spec.ts') && !ignore.some((r) => r.test(f)))
    .map((f) => f.slice(0, -'.spec.ts'.length))
    .filter((f) => !NOT_IN_CI.includes(f))
  const names = tier === 'smoke' ? SMOKE : all
  for (const n of names) if (!all.includes(n)) throw new Error(`no spec e2e/${n}.spec.ts`)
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

/** The summary's Markdown and the notice's one line. */
export function summary(tier: string, files: string[], res: Map<string, FileResult>, haveRelayer: boolean): { markdown: string; notice?: string } {
  const name = (f: string) => basename(f, '.spec.ts')
  const ran = files.filter((f) => {
    const r = res.get(basename(f))
    return r && r.passed + r.flaky + r.failed > 0
  })
  const skippedWhole = files.filter((f) => !ran.includes(f))
  // a spec skipped whole whose reasons name the relayer's build, on a run without it
  const noRelayer = haveRelayer ? [] : skippedWhole.filter((f) => [...(res.get(basename(f))?.reasons ?? [])].some((x) => /relayer/i.test(x)))
  const lines: string[] = [`### Browser specs, ${tier} tier`, '']
  if (!haveRelayer) {
    lines.push(
      `**This run had no relayer build** (its repository is private: only e2e.yml builds it, with the \`RELAYER_REPO_KEY\` secret): ` +
        `${noRelayer.length} of ${files.length} spec files skipped for lack of it, ` +
        `the main paths among them. A green run checks only the ${ran.length} that ran: ${ran.map(name).join(', ') || 'none'}.`,
      '',
      `Skipped for lack of the relayer (${noRelayer.length}): ${noRelayer.map(name).join(', ') || 'none'}.`,
      '',
    )
  } else {
    lines.push(`With the relayer's build. ${ran.length} of ${files.length} spec files ran.`, '')
  }
  lines.push('| Spec file | Passed | Flaky | Failed | Skipped | Why skipped |', '|---|---:|---:|---:|---:|---|')
  for (const f of files) {
    const r = res.get(basename(f))
    if (!r) {
      lines.push(`| ${name(f)} | | | | | not run |`)
      continue
    }
    lines.push(`| ${name(f)} | ${r.passed} | ${r.flaky} | ${r.failed} | ${r.skipped} | ${[...r.reasons].join('; ')} |`)
  }
  const notice = haveRelayer
    ? undefined
    : `No relayer build on this run: ${noRelayer.length} of ${files.length} spec files skipped for lack of it (${noRelayer.map(name).join(', ')}); only ${ran.map(name).join(', ') || 'none'} ran.`
  return { markdown: lines.join('\n') + '\n', notice }
}

async function main() {
  const [tier, ...rest] = process.argv.slice(2)
  if (tier !== 'smoke' && tier !== 'full') throw new Error('usage: node e2e/ci.ts smoke|full [playwright arguments]')
  // the files the `local` project leaves out (the extension's and the live runs) aren't counted
  const config = (await import(pathToFileURL(join(app, 'playwright.config.ts')).href)).default
  const ignore = config.projects.find((p: { name: string }) => p.name === 'local')?.testIgnore ?? []
  const files = specs(tier, [ignore].flat())
  const json = join(app, 'test-results', 'ci-report.json')
  const run = spawnSync('npx', ['--no-install', 'playwright', 'test', '--project=local', '--reporter=list,html,json', ...rest, ...files], {
    cwd: app,
    stdio: 'inherit',
    env: { ...process.env, PLAYWRIGHT_JSON_OUTPUT_FILE: json, PLAYWRIGHT_HTML_OPEN: 'never' },
  })
  // where relayer.ts looks for the build
  const haveRelayer = existsSync(process.env.RELAYER_BUILD || join(app, '..', '..', 'relayer', 'dist', 'relayer.js'))
  if (existsSync(json)) {
    const { markdown, notice } = summary(tier, files, results(JSON.parse(readFileSync(json, 'utf8'))), haveRelayer)
    if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, markdown)
    else console.log(markdown)
    if (notice) console.log(`::notice title=Browser specs without the relayer::${notice}`)
  } else {
    console.log('::warning::no JSON report from Playwright')
  }
  process.exit(run.status ?? 1)
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) await main()
