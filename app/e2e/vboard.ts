// The member's hands on the virtual board in the page, an admin device: its buttons (clicks, or the
// keyboard), and its screen read from the drawn OLED's text (data-text), as qemu_flows.py reads a
// test build's.

import { type Page, expect } from '@playwright/test'

export const PIN = [2, 0, 2, 6]

export class VBoard {
  constructor(readonly page: Page) {}

  private oled() {
    return this.page.getByTestId('oled')
  }

  async seq(): Promise<number> {
    return Number(await this.oled().getAttribute('data-seq'))
  }

  async lines(): Promise<string[]> {
    return ((await this.oled().getAttribute('data-text')) ?? '').split('\n')
  }

  async title(): Promise<string> {
    return (await this.lines())[0].replace(/ \[.*\]$/, '')
  }

  /** Waits for a title (string or pattern). */
  async until(t: string | RegExp, timeout = 60_000) {
    await expect
      .poll(async () => await this.title(), { timeout, message: `the virtual board's screen to show ${t}` })
      .toMatch(typeof t === 'string' ? new RegExp(`^${t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`) : t)
  }

  /** One press: L, R or B (both held), by click or by key; waits until the board drew after it. */
  async press(keys: string, via: 'click' | 'key' = 'click') {
    for (const k of keys) {
      const before = await this.seq()
      if (via === 'key') await this.page.keyboard.press(k === 'L' ? 'ArrowLeft' : k === 'R' ? 'ArrowRight' : 'ArrowDown')
      else await this.page.getByTestId(k === 'L' ? 'vb-left' : k === 'R' ? 'vb-right' : 'vb-both').click()
      await expect.poll(() => this.seq(), { timeout: 30_000 }).toBeGreaterThan(before)
    }
  }

  async pin(digits: number[], via: 'click' | 'key' = 'click') {
    await this.press(digits.map((d) => 'R'.repeat(d) + 'B').join('') + 'L', via)
    await this.press('B', via)
  }

  /** Setup on the board as an admin device: reads the 12 words (four a page), picks the three
   * asked, sets the PIN twice. */
  async setup(pin = PIN): Promise<string[]> {
    await this.until('New board')
    await this.press('R')
    const words: string[] = []
    for (let p = 0; p < 3; p++) {
      expect(await this.title()).toBe('Your words')
      for (const l of (await this.lines()).slice(1, 5)) words.push(l.trim().split(/\s+/)[1])
      await this.press('R', p % 2 ? 'key' : 'click')
    }
    expect(await this.title()).toBe('All written?')
    await this.press('B', 'key')
    for (let i = 0; i < 3; i++) {
      const pos = Number((await this.title()).match(/^Word (\d+)\?/)![1])
      const choices = (await this.lines()).slice(1, 5).map((l) => l.slice(2))
      const at = choices.indexOf(words[pos - 1])
      expect(at, `word ${pos} among the choices`).toBeGreaterThanOrEqual(0)
      await this.press('R'.repeat(at) + 'B')
    }
    expect(await this.title()).toBe('Choose a PIN')
    await this.press('R')
    await this.pin(pin, 'key')
    expect(await this.title()).toBe('PIN again')
    await this.pin(pin)
    return words
  }

  /** Recovery on the board (the app asked for it): the 12 words typed on its wheel, letter by
   * letter, then the PIN twice, then its two pages after (the owner its words make, "Recovered"). */
  async recover(words: string[], pin = PIN) {
    await this.until('Recover')
    await this.press('R')
    for (const w of words) await this.typeWord(w)
    await this.until('Choose a PIN')
    await this.press('R')
    await this.pin(pin, 'key')
    expect(await this.title()).toBe('PIN again')
    await this.pin(pin)
    await this.until('Owner address')
    await this.press('R')
    await this.until('Recovered')
    await this.press('R')
    await this.until('Winterlock')
  }

  /** One word on the recovery wheel: each letter stepped to and taken (both), then the word. */
  private async typeWord(word: string) {
    let typed = ''
    for (let guard = 0; guard < 400; guard++) {
      const lines = await this.lines()
      if (lines.at(-1)!.endsWith('both: ok')) {
        expect(lines[2].trim(), 'the word the board picked').toBe(word)
        await this.press('B', 'key')
        return
      }
      const shown = lines[2].match(/\[(.*)\]$/)![1]
      const want = typed === word ? `=${word}` : word[typed.length]
      if (shown === want) {
        await this.press('B', 'key')
        if (want.length === 1) typed += want
      } else await this.press('R', 'key')
    }
    throw new Error(`couldn't type ${word} on the board`)
  }

  /** Erases the board from its menu (home → menu → "Erase this board" → hold both), back to blank. */
  async erase() {
    await this.until('Winterlock')
    await this.press('R')
    await this.until('Menu')
    // the second item
    await this.press('R')
    await this.press('B')
    await this.until('Erase board?')
    await this.press('B')
    await this.until('Erased')
    await this.press('R')
    await this.until('Winterlock')
  }

  async unlock(pin = PIN) {
    await this.until('Enter PIN')
    await this.pin(pin)
    await this.until('Winterlock')
  }

  /** Steps through an admin operation's pages (or a move's, "New admin key", #14) and holds both on
   * the last ("Sign it?"). Returns each page's first line. */
  async confirm(first: string = 'Admin operation'): Promise<string[]> {
    await this.until(first)
    const seen = [(await this.lines())[0]]
    for (let i = 0; i < 20 && !/hold both: sign$/.test((await this.lines()).at(-1)!); i++) {
      await this.press('R')
      seen.push((await this.lines())[0])
    }
    await this.press('B')
    return seen
  }

  /** A move to new words the board makes (ADMIN_NEW_WORDS): the operation's pages, the 12 new words
   * (four a page), three of them picked back, then "Sign it?" held once the key is made. Returns the
   * words. */
  async newWords(): Promise<string[]> {
    await this.until('New admin words')
    while (!(await this.lines())[1].trim().startsWith('1.')) await this.press('R')
    const words: string[] = []
    while ((await this.title()) === 'New words') {
      for (const l of (await this.lines()).slice(1, 5)) words.push(l.trim().split(/\s+/)[1])
      await this.press('R')
    }
    expect([await this.title(), words.length]).toEqual(['All written?', 12])
    await this.press('B')
    for (let i = 0; i < 3; i++) {
      const pos = Number((await this.title()).match(/^Word (\d+)\?/)![1])
      const at = (await this.lines()).slice(1, 5).map((l) => l.slice(2)).indexOf(words[pos - 1])
      expect(at, `word ${pos} among the choices`).toBeGreaterThanOrEqual(0)
      await this.press('R'.repeat(at) + 'B')
    }
    await this.until('Sign it?', 300_000)
    await this.press('B')
    return words
  }

  /** Steps through a finish's or an abandonment's pages and holds both on the last ("hold both:
   * yes"). Returns each page's first line. */
  async yes(first: string): Promise<string[]> {
    await this.until(first)
    const seen = [(await this.lines())[0]]
    for (let i = 0; i < 10 && !/hold both: yes$/.test((await this.lines()).at(-1)!); i++) {
      await this.press('R')
      seen.push((await this.lines())[0])
    }
    await this.press('B')
    return seen
  }

  /** Leaves a result screen ("Signed", "Refused") for home. */
  async dismiss(title: string | RegExp, timeout = 120_000) {
    await this.until(title, timeout)
    await this.press('R')
  }
}
