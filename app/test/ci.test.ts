// Keep the live suites out of automated browser runs. Require every selected file, even when
// the private relayer or an optional piece disappeared on an otherwise green worker.
import { describe, expect, it } from 'vitest'
import local from '../playwright.config'
import packages from '../playwright.extension.config'
import { preflight, results, specs, summary } from '../e2e/ci'

const ignore = [local.projects!.find((p) => p.name === 'local')!.testIgnore!].flat() as RegExp[]
const files = (tier: Parameters<typeof specs>[0]) => specs(tier, ignore, packages.testMatch as RegExp)

describe('browser regression coverage', () => {
  it('keeps the public run explicit, and the offline web and installed-extension suites disjoint', () => {
    const partial = files('public')
    const smoke = files('smoke')
    const full = files('full')
    const extension = files('extension')
    expect(partial).toHaveLength(6)
    expect(partial).not.toContain('e2e/admin-queues.spec.ts')
    expect(smoke).toEqual(expect.arrayContaining([...partial, 'e2e/admin-queues.spec.ts', 'e2e/companion.spec.ts']))
    expect(full).toEqual(expect.arrayContaining([...smoke, 'e2e/admin-ops.spec.ts', 'e2e/admin-move.spec.ts']))
    expect(extension).toEqual(expect.arrayContaining(['e2e/extension.spec.ts', 'e2e/extension-dapp.spec.ts', 'e2e/extension-firefox.spec.ts', 'e2e/extension-again.spec.ts', 'e2e/extension-companion.spec.ts']))
    expect(extension.filter((file) => full.includes(file))).toEqual([])
    expect([...full, ...extension].filter((file) => /-live|walletconnect|store-shots/.test(file))).toEqual([])
    expect(summary('public', partial, new Map()).markdown).toContain('Partial check')
  })

  it.each(['smoke', 'full', 'extension'] as const)('requires the private relayer for %s', (tier) => {
    expect(() => preflight(tier, {})).toThrow('RELAYER_BUILD')
  })

  it('fails on missing files, flaky cases and skips within a passing file', () => {
    const report = results({
      suites: [
        {
          file: 'setup.spec.ts',
          suites: [
            {
              file: 'setup.spec.ts',
              specs: [
                { tests: [{ projectName: 'local', status: 'expected' }] },
                { tests: [{ projectName: 'local', status: 'skipped', annotations: [{ type: 'skip', description: 'missing capability' }] }] },
              ],
            },
          ],
        },
        { file: 'lock.spec.ts', specs: [{ tests: [{ projectName: 'local', status: 'flaky' }] }] },
        { file: 'send.spec.ts', specs: [{ tests: [{ projectName: 'local', status: 'expected' }] }] },
      ],
    })
    const check = summary('full', ['e2e/setup.spec.ts', 'e2e/lock.spec.ts', 'e2e/send.spec.ts', 'e2e/absent.spec.ts'], report)
    expect(check.incomplete).toEqual(['setup', 'lock', 'absent'])
    expect(check.markdown).toContain('missing capability')
    expect(summary('full', ['e2e/send.spec.ts'], report).incomplete).toEqual([])
  })
})
