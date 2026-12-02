import { expect, openHome, test } from './fixtures'

// Now and Book open with something on them and nothing in the console (the guard fails a test on any error).
test('Now opens', async ({ page, shot }) => {
  await openHome(page, 'now')
  await expect(page.locator('.wh .well')).not.toBeEmpty()
  await page.waitForTimeout(1500)
  await shot('now')
})

test('Book opens', async ({ page, shot }) => {
  await openHome(page, 'book')
  await expect(page.locator('.wh .well')).not.toBeEmpty()
  await page.waitForTimeout(1500)
  await shot('book')
})
