import { expect, FAKE_SPEECH, laptop, openHome, tab, test } from './fixtures'

// Talk (sheet 76, calm talk) with a stand-in OmaSpeech: a tap on the mic opens the listening panel, the words write
// live, ✕ throws them away (nothing reaches the laptop), ✓ sends them to the chat on screen (they reach the laptop).
const sentTo = async (prefix: string) => (await laptop.state()).typed.filter(t => typeof t === 'string' && t.startsWith(prefix)) as string[]

test.describe('talk', () => {
  test.beforeEach(async ({ page }) => { await page.addInitScript(FAKE_SPEECH) })

  test('a tap on the mic listens; ✕ sends nothing', async ({ page, shot }) => {
    await openHome(page, 'chat')
    await tab(page, 'guild')
    await expect(page.locator('.cwrap .talk2')).toBeVisible()
    await expect(page.locator('.cwrap .send')).toBeHidden()
    const before = await sentTo('/g ')
    await page.locator('.cwrap .talk2 .plainmic').click()
    await expect(page.locator('.cwrap .talk2')).toHaveClass(/\bon\b/)
    await expect(page.locator('.cwrap .liveb .tx')).toContainText('see you')
    await shot('listening')
    await page.locator('.cwrap .listen .x').click()
    await expect(page.locator('.cwrap .talk2')).not.toHaveClass(/\bon\b/)
    expect(await page.evaluate(() => (window as any).__speech.cancelled)).toBeGreaterThan(0)
    await page.waitForTimeout(2000)
    expect(await sentTo('/g ')).toEqual(before)
    await shot('cancelled')
  })

  test('✓ sends what was said to the chat on screen', async ({ page, shot }) => {
    await openHome(page, 'chat')
    await tab(page, 'guild')
    const before = (await sentTo('/g ')).length
    await page.locator('.cwrap .talk2 .plainmic').click()
    await expect(page.locator('.cwrap .liveb .tx')).toContainText('five')
    await page.locator('.cwrap .listen .ok').click()
    await expect(page.locator('.cwrap .talk2')).not.toHaveClass(/\bon\b/)
    await expect.poll(async () => (await sentTo('/g ')).length).toBe(before + 1)
    expect((await sentTo('/g ')).at(-1)).toMatch(/there/)
    await expect(page.locator('.cwrap .page .feed')).toContainText('there')
    await shot('sent')
  })
})
