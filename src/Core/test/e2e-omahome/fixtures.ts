import { test as base, expect, type Page } from '@playwright/test'
import { mkdirSync } from 'node:fs'
import path from 'node:path'

/** What the fake laptop was sent (omashu-dev.ts's DEV_CONTROL door). */
export interface LaptopState { typed: unknown[]; swaps: number; searched: string[]; mouse: number; ah: boolean; win: string | null; typing: boolean; game: string | null }

export const laptop = {
  async state(): Promise<LaptopState> { return (await fetch(`${process.env.E2E_CONTROL}/state`)).json() },
  async set(v: { ah?: boolean; win?: 'improved' | 'game' | null; typing?: boolean }) { await fetch(`${process.env.E2E_CONTROL}/set`, { method: 'POST', body: JSON.stringify(v) }) },
  /** Chat lines as WoW would log them ("[Guild] Hadrik Stone: hi"); the page sees them at its next poll. */
  async say(...lines: string[]) { await fetch(`${process.env.E2E_CONTROL}/say`, { method: 'POST', body: JSON.stringify({ lines }) }) },
}

const LOCAL = /^https?:\/\/(127\.0\.0\.1|localhost)(:\d+)?\//
const SHOTS = path.join(import.meta.dirname, 'shots')

/**
 * A stand-in for the OmaHome app's bridge (omahome CONTRACT.md), for the talk tests: window.Capacitor with only
 * OmaSpeech, which "hears" window.__speech.say a word at a time once start() is called. Shaped like the fake in
 * ../omatalk.test.ts. No other plugin: haptics, keyboard, fast mouse and the lock card stay off, as in Safari.
 */
export const FAKE_SPEECH = `(() => {
  const ls = {}; let text = '', timer = 0;
  const fire = (ev, e) => (ls[ev] || []).forEach(f => f(e));
  window.__speech = { say: 'see you there in five', started: 0, stopped: 0, cancelled: 0 };
  const OmaSpeech = {
    available: async () => ({ ok: true, onDevice: true, engine: 'sf' }),
    prepare: async () => ({}),
    setWords: async () => ({}),
    start: async () => {
      window.__speech.started++; text = ''; let i = 0; const words = window.__speech.say.split(' ');
      clearInterval(timer);
      timer = setInterval(() => { if (i < words.length) { text = words.slice(0, ++i).join(' '); fire('partial', { text }); } fire('level', { db: -20 }); }, 120);
      return {};
    },
    stop: async () => { clearInterval(timer); window.__speech.stopped++; return { text, ms: 40 }; },
    cancel: async () => { clearInterval(timer); window.__speech.cancelled++; return {}; },
    addListener: (ev, fn) => { (ls[ev] = ls[ev] || []).push(fn); return { remove() { ls[ev] = (ls[ev] || []).filter(f => f !== fn); } }; },
  };
  window.Capacitor = { isNativePlatform: () => true, Plugins: { OmaSpeech } };
})()`

export const test = base.extend<{ errors: string[]; guard: void; shot: (name: string) => Promise<void> }>({
  errors: async ({}, use) => { await use([]) },
  // Every test: nothing leaves the machine (fonts, Wowhead), and any console error or page error fails it.
  guard: [async ({ page, context, errors }, use) => {
    await context.route(url => !LOCAL.test(url.toString()) && /^https?:/.test(url.toString()), route => route.abort('blockedbyclient'))
    page.on('pageerror', e => errors.push(`[pageerror] ${e.message}`))
    page.on('console', m => {
      if (m.type() !== 'error') return
      const at = m.location()?.url ?? ''
      if (/^Failed to load resource/.test(m.text()) && at && !LOCAL.test(at)) return   // a blocked font or picture from the internet
      errors.push(`[console] ${m.text()} ${at}`)
    })
    await use()
    expect(errors, 'console errors or page errors').toEqual([])
  }, { auto: true }],
  shot: async ({ page }, use, info) => {
    mkdirSync(SHOTS, { recursive: true })
    await use(async name => { await page.screenshot({ path: path.join(SHOTS, `${path.basename(info.file, '.spec.ts')}-${name}.png`) }) })
  },
})

/** Pair (the /pair/<key> link sets the cookie and is the remote) and wait for WoW's coin. */
export async function pair(page: Page) {
  await page.goto(process.env.E2E_PAIR!)
  await expect(page.locator('.wowcoin.on')).toBeVisible({ timeout: 20_000 })
}

/** The WoW home on a page of it: 'now' | 'chat' | 'pad' | 'book'. */
export async function openHome(page: Page, p?: 'now' | 'chat' | 'pad' | 'book') {
  await pair(page)
  await page.locator('.wowcoin.on').click()
  await expect(page.locator('.wh')).toBeVisible()
  if (p) {
    await page.locator(`.wh .hbar .bk[data-p="${p}"]`).click()
    await expect(page.locator(`.wh .hbar .bk.on[data-p="${p}"]`)).toBeVisible()
  }
}

/** A chat tab: all, whispers, guild, party, trade, gen. */
export async function tab(page: Page, t: string) {
  await page.locator(`.ctabs .ctab[data-t="${t}"]`).click()
  await expect(page.locator(`.ctabs .ctab.on[data-t="${t}"]`)).toBeVisible()
}

export { expect }
