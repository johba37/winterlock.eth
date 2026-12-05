// The finding pages (findings/*.html): one per finding, linked to each other, and worded by the
// same rules as the result (test/explain.test.ts, "wording").

import { readdirSync, readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { FINDING_ORDER } from '../src/lib'

const dir = new URL('../findings/', import.meta.url)
// the check's own page: its static text follows the same rules
const front = readFileSync(new URL('../index.html', import.meta.url), 'utf8')
const pages = readdirSync(dir).filter((f) => f.endsWith('.html'))
const html = (f: string) => readFileSync(new URL(f, dir), 'utf8')
const text = (f: string) =>
  html(f)
    .replace(/<(script|style)[^>]*>[\s\S]*?<\/\1>/g, '')
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')

describe('finding pages', () => {
  it('one page per finding, and the page for what the check can’t see', () => {
    expect(new Set(pages)).toEqual(new Set([...FINDING_ORDER, 'cant-see'].map((id) => `${id}.html`)))
  })

  it('each links to all the others, and to nothing in its folder that is missing', () => {
    for (const f of pages) {
      const local = [...html(f).matchAll(/href="([a-z-]+\.html)"/g)].map((m) => m[1])
      expect(new Set(local)).toEqual(new Set(pages.filter((p) => p !== f)))
    }
  })

  it('never calls anything safe or secure', () => {
    for (const f of pages) {
      const t = text(f).replace(/Safe’s|Safes?\b/g, '')
      expect(t, f).not.toMatch(/\bsafe\b|\bsecure\b|\bquantum-proof\b|\bquantum-safe\b|quantum-vulnerable/i)
    }
  })

  it('no score, no countdown, no urgency', () => {
    // cant-see.html lists what the check never says: "A score, a percentage or a date."
    for (const f of pages) expect(text(f).replace('A score, a percentage or a date.', ''), f).not.toMatch(/\bscore\b|\d+\s*%|\byears?\b|\bdays? left\b|\bby 20\d\d\b|\bnow\b|\burgent|\bimmediately\b|\bbefore it’s too late\b/i)
  })

  it('doesn’t say whether an attacker exists', () => {
    for (const f of pages) expect(text(f), f).not.toMatch(/exists today|no computer|nobody can|attackers? (?:will|are coming)/i)
  })

  it('the check’s page: the same wording rules, and its links to the finding pages exist', () => {
    const t = front.replace(/<(script|style)[^>]*>[\s\S]*?<\/\1>/g, '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ')
    expect(t.replace(/Safe’s|Safes?\b/g, '')).not.toMatch(/\bsafe\b|\bsecure\b|\bquantum-proof\b|\bquantum-safe\b|quantum-vulnerable/i)
    expect(t).not.toMatch(/\bscore\b|\d+\s*%|\byears?\b|\bdays? left\b|\bby 20\d\d\b|\bnow\b/i)
    for (const [, f] of front.matchAll(/href="findings\/([a-z-]+\.html)"/g)) expect(pages).toContain(f)
  })

  it('the pages say what the check detects', () => {
    expect(text('same-key.html')).not.toMatch(/yet\./)
    expect(text('same-key.html')).toMatch(/lists them under “Signs for”/)
    expect(text('private-key-known.html')).not.toMatch(/doesn’t detect these keys yet/)
    expect(text('private-key-known.html')).toMatch(/Hardhat’s and Anvil’s default accounts/)
  })

  it('loads nothing from other servers', () => {
    for (const f of pages) {
      expect(html(f), f).not.toMatch(/<(?:script|link|img)[^>]+(?:src|href)="https?:/)
      expect(html(f), f).not.toMatch(/\sstyle="/)
    }
  })
})
