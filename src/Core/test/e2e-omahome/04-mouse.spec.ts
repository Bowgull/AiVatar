import { expect, laptop, openHome, test } from './fixtures'

// The Mouse page (the fake laptop has the auction house open with Improved's window up): the pad, the search field and
// the window lever, and the typing slot when WoW says a text box has the cursor.
test.describe('mouse', () => {
  test.afterEach(async () => { await laptop.set({ ah: true, win: 'improved', typing: false }) })

  test('the pad is there', async ({ page, shot }) => {
    await openHome(page, 'pad')
    await expect(page.locator('.tpad .surf')).toBeVisible()
    await expect(page.locator('.tpad .bars .bar')).toHaveCount(2)
    await shot('pad')
  })

  test('at the AH: search field and lever; the lever swaps and the lit side follows WoW', async ({ page, shot }) => {
    await openHome(page, 'pad')
    const lev = page.locator('.tpad .lev')
    await expect(page.locator('.tpad')).toHaveClass(/\bat-ah\b/)
    await expect(page.locator('.tpad .slot input')).toBeVisible()
    await expect(lev).toBeVisible()
    await expect(lev.locator('.ic.a')).toHaveClass(/\blit\b/)
    await shot('ah-improved')
    const swaps = (await laptop.state()).swaps
    await lev.click()
    await expect.poll(async () => (await laptop.state()).swaps).toBe(swaps + 1)
    await expect(lev).toHaveClass(/\bb\b/)                       // the arm swings at once
    await laptop.set({ win: 'game' })                           // WoW says the game's window is up
    await expect(lev.locator('.ic.b')).toHaveClass(/\blit\b/)
    await expect(lev.locator('.ic.a')).not.toHaveClass(/\blit\b/)
    await shot('ah-game')
    const searched = (await laptop.state()).searched.length
    await page.locator('.tpad .slot input').fill('Copper Ore')
    await page.locator('.tpad .slot input').press('Enter')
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
