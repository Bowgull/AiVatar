import { expect, laptop, openHome, test } from './fixtures'

// The Mouse page (the fake laptop has the auction house open with Improved's window up): the pad, the search field and
// the window switch, and the typing slot when WoW says a text box has the cursor.
test.describe('mouse', () => {
  test.afterEach(async () => { await laptop.set({ ah: true, win: 'improved', typing: false }) })

  test('the pad is there', async ({ page, shot }) => {
    await openHome(page, 'pad')
    await expect(page.locator('.tpad .surf')).toBeVisible()
    await expect(page.locator('.tpad .bars .bar')).toHaveCount(2)
    await shot('pad')
  })

  test('at the AH: search field and switch; a tap swaps and the lit key follows WoW', async ({ page, shot }) => {
    await openHome(page, 'pad')
    const sw = page.locator('.tpad .sw'), key = (w: string) => sw.locator(`.key[data-w="${w}"]`)
    await expect(page.locator('.tpad')).toHaveClass(/\bat-ah\b/)
    await expect(page.locator('.tpad .sf input')).toBeVisible()
    await expect(sw).toBeVisible()
    await expect(key('improved')).toHaveClass(/\bon\b/)
    await shot('ah-improved')
    const swaps = (await laptop.state()).swaps
    await key('game').click()
    await expect.poll(async () => (await laptop.state()).swaps).toBe(swaps + 1)
    await expect(key('game')).toHaveClass(/\bon\b/)              // it lights at once
    await laptop.set({ win: 'game' })                           // WoW says the game's window is up
    await expect(key('game')).not.toHaveClass(/\bwait\b/)
    await expect(key('improved')).not.toHaveClass(/\bon\b/)
    await shot('ah-game')
    const searched = (await laptop.state()).searched.length
    await page.locator('.tpad .sf input').fill('Copper Ore')
    await page.locator('.tpad .sf input').press('Enter')
    await expect.poll(async () => (await laptop.state()).searched.length).toBe(searched + 1)
  })

  test('the typing slot shows when WoW has a text box, and letters reach it', async ({ page, shot }) => {
    await openHome(page, 'pad')
    await expect(page.locator('.tpad')).not.toHaveClass(/\btyping\b/)
    await laptop.set({ typing: true })
    await expect(page.locator('.tpad')).toHaveClass(/\btyping\b/)
    const slot = page.locator('.tpad .tslot input')
    await expect(slot).toBeVisible()
    const n = (await laptop.state()).typed.length
    await slot.pressSequentially('hello')
    await expect.poll(async () => (await laptop.state()).typed.slice(n).map(t => (t as { t?: string }).t ?? '').join('')).toBe('hello')
    await shot('typing')
  })
})
