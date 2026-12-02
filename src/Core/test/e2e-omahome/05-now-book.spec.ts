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
  // the book draws in its own shadow root (Playwright's locators look inside it)
  await expect(page.locator('.wh .well .bhost .btabs span')).toHaveText(['Fight', 'Talents'])
  await expect(page.locator('.wh .well .bhost .bw')).not.toBeEmpty()
  await page.waitForTimeout(1500)
  await shot('book')
})
