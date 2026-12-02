import { expect, openHome, test } from './fixtures'

// The fire remote with WoW up: the coin opens the WoW home, its bar has Now, Chat, Mouse and Book (the Paladin's save).
test('the WoW home opens from the coin', async ({ page, shot }) => {
  await openHome(page)
  await shot('home')
  await expect(page.locator('.wh .hbar .bk')).toHaveText([/Now/, /Chat/, /Mouse/, /Book/])
  await expect(page.locator('.wh .head')).toContainText(/Bunji|World of Warcraft/)
})
