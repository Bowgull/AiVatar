import { expect, openHome, test } from './fixtures'

// The fire remote with WoW up: the WoW home opens by itself on the page that fits (the auction house is open: Mouse).
test('the WoW home opens by itself, on Mouse at the auction house', async ({ page, shot }) => {
  await openHome(page)
  await shot('home')
  await expect(page.locator('.wh .hbar .bk')).toHaveText([/Now/, /Chat/, /Gold/, /Mouse/])
  await expect(page.locator('.wh .hbar .bk.on')).toHaveText(/Mouse/)
  await expect(page.locator('.wh .head')).toContainText(/Bunji|World of Warcraft/)
})
